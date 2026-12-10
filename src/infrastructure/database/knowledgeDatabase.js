import {
  assertValidKnowledgeSource,
  hasValidKnowledgeHistoryEntries,
  KNOWLEDGE_SOURCES,
  mergePretrainedEmbeddingSnapshot,
  normalizeCategoryFilter,
  normalizeKnowledgeRecordBase,
  normalizeRecordsChunked,
  normalizeText,
} from '../../utils/textNormalization.js';
import { getOfflineVectorKeys } from '../../engines/retrieval/offlineEmbedding.js';
import {
  createGenerationStores,
  GENERATION_ACTIVE_POINTER_KEY,
  GenerationKnowledgeRepository,
  GenerationLifecycleManager,
} from './generationIndexing.js';
import {
  createUniqueId,
  GENERATION_CUTOVER_KEY,
  idbRequestResult,
  idbTransactionResult,
  isReservedKnowledgeMetadataKey,
} from './legacyKnowledgeWriteBarrier.js';

export const KNOWLEDGE_DB_NAME = 'demi-knowledge';
export const KNOWLEDGE_DB_VERSION = 16;
export const KNOWLEDGE_METADATA_STORE = 'metadata';
export const KNOWLEDGE_RESTORE_STAGING_STORE = 'restoreStaging';

const INITIAL_GENERATION_ID = 'gen-initial';
const DEPRECATED_LEGACY_STORES = ['knowledge', 'knowledgeVersions', 'knowledgeReviews'];
const KNOWLEDGE_BATCH_SIZE = 250;
const MAX_SEARCH_CANDIDATES_PER_TERM = 120;

function assertKnowledgeSource(source) {
  return assertValidKnowledgeSource(source, `Nguồn kiến thức không hợp lệ: ${source}.`);
}

let databasePromise;
let generationBroadcastChannel = null;
const generationChangeListeners = new Set();

export function onGenerationChange(listener) {
  if (typeof listener !== 'function') throw new TypeError('listener must be a function.');
  generationChangeListeners.add(listener);
  return () => generationChangeListeners.delete(listener);
}

function attachGenerationBroadcastListener() {
  if (typeof BroadcastChannel === 'undefined' || generationBroadcastChannel) return;
  try {
    generationBroadcastChannel = new BroadcastChannel('demi-generation');
    generationBroadcastChannel.unref?.();
    generationBroadcastChannel.onmessage = (event) => {
      for (const listener of generationChangeListeners) {
        try { listener(event.data); } catch { /* listener failure must not break sync */ }
      }
    };
  } catch {
    generationBroadcastChannel = null;
  }
}

function closeGenerationBroadcastListener() {
  if (!generationBroadcastChannel) return;
  try {
    generationBroadcastChannel.close();
  } catch {
    // ignore close error
  }
  generationBroadcastChannel = null;
}

function emitGenerationBroadcast(message) {
  for (const listener of generationChangeListeners) {
    try { listener(message); } catch { /* ignore */ }
  }
  if (typeof BroadcastChannel === 'undefined') return;
  try {
    const channel = new BroadcastChannel('demi-generation');
    channel.postMessage(message);
    channel.close();
  } catch {
    // BroadcastChannel unavailable or closing
  }
}

export function requestResult(request) {
  return idbRequestResult(request, 'IndexedDB request failed.');
}

export function transactionResult(transaction) {
  return idbTransactionResult(transaction);
}

export function upgradeKnowledgeDatabase({
  database,
  transaction,
  oldVersion,
  stores = {
    metadata: KNOWLEDGE_METADATA_STORE,
    restoreStaging: KNOWLEDGE_RESTORE_STAGING_STORE,
  },
}) {
  if (!database.objectStoreNames.contains(stores.metadata)) {
    database.createObjectStore(stores.metadata, { keyPath: 'key' });
  }
  if (database.objectStoreNames.contains(stores.restoreStaging) && oldVersion < 8) {
    database.deleteObjectStore(stores.restoreStaging);
  }
  if (!database.objectStoreNames.contains(stores.restoreStaging)) {
    database.createObjectStore(stores.restoreStaging, {
      keyPath: ['restoreId', 'source', 'id'],
    });
  }
  const restoreStaging = transaction.objectStore(stores.restoreStaging);
  if (!restoreStaging.indexNames.contains('restoreId')) {
    restoreStaging.createIndex('restoreId', 'restoreId', { unique: false });
  }

  createGenerationStores({ database, transaction });

  for (const legacyStore of DEPRECATED_LEGACY_STORES) {
    if (database.objectStoreNames.contains(legacyStore)) {
      database.deleteObjectStore(legacyStore);
    }
  }
}

function ensureIndexedDb() {
  if (typeof indexedDB === 'undefined') {
    throw new Error('Trình duyệt không hỗ trợ IndexedDB.');
  }
}

async function ensureActiveGenerationInitialized(database) {
  const metaTx = database.transaction(KNOWLEDGE_METADATA_STORE, 'readonly');
  const metaDone = transactionResult(metaTx);
  const metaStore = metaTx.objectStore(KNOWLEDGE_METADATA_STORE);
  const [pointer, cutoverEntry] = await Promise.all([
    requestResult(metaStore.get(GENERATION_ACTIVE_POINTER_KEY)),
    requestResult(metaStore.get(GENERATION_CUTOVER_KEY)),
  ]);
  await metaDone;

  if (pointer?.generationId) {
    const existingCutover = cutoverEntry?.value;
    if (!existingCutover || existingCutover.mode !== 'generation' ||
      existingCutover.activeGenerationId !== pointer.generationId ||
      Object.prototype.hasOwnProperty.call(existingCutover, 'dualWriteLegacy')) {
      const now = new Date().toISOString();
      const fixTx = database.transaction(KNOWLEDGE_METADATA_STORE, 'readwrite');
      const fixDone = transactionResult(fixTx);
      fixTx.objectStore(KNOWLEDGE_METADATA_STORE).put({
        key: GENERATION_CUTOVER_KEY,
        value: {
          mode: 'generation',
          activeGenerationId: pointer.generationId,
          reason: 'generation-only',
          updatedAt: now,
        },
        updatedAt: now,
      });
      await fixDone;
    }
    return;
  }

  const lifecycle = new GenerationLifecycleManager(database, { metadataStore: KNOWLEDGE_METADATA_STORE });
  let existingInitialManifest = await lifecycle.getManifest(INITIAL_GENERATION_ID);

  if (existingInitialManifest?.state === 'active') {
    return;
  }

  if (existingInitialManifest?.state === 'ready') {
    await lifecycle.activateGeneration(INITIAL_GENERATION_ID, {
      cutover: { reason: 'initial-generation' },
    });
    return;
  }

  if (existingInitialManifest && ['building', 'validating'].includes(existingInitialManifest.state)) {
    await lifecycle.deleteGeneration(INITIAL_GENERATION_ID).catch(() => {});
    existingInitialManifest = null;
  }

  if (!existingInitialManifest) {
    try {
      await lifecycle.createGeneration({
        generationId: INITIAL_GENERATION_ID,
        reason: 'initial-generation',
      });
    } catch (error) {
      if (error?.name === 'ConstraintError') {
        const racedPointer = await lifecycle.getPointer();
        if (racedPointer?.generationId) return;
      } else {
        throw error;
      }
    }
  }

  await lifecycle.markGenerationReady(INITIAL_GENERATION_ID, {
    expectedRecordCount: 0,
    expectedVersionCount: 0,
    expectedReviewCount: 0,
    sourceCounts: Object.fromEntries(KNOWLEDGE_SOURCES.map((source) => [source, 0])),
  });

  await lifecycle.activateGeneration(INITIAL_GENERATION_ID, {
    cutover: { reason: 'initial-generation' },
  });
}

export function openKnowledgeDatabase() {
  ensureIndexedDb();
  if (databasePromise) return databasePromise;

  let pendingPromise;
  pendingPromise = new Promise((resolve, reject) => {
    const request = indexedDB.open(KNOWLEDGE_DB_NAME, KNOWLEDGE_DB_VERSION);
    let settled = false;

    const fail = (error) => {
      if (settled) return;
      settled = true;
      if (databasePromise === pendingPromise) databasePromise = undefined;
      reject(error);
    };

    request.onupgradeneeded = ({ oldVersion }) => {
      upgradeKnowledgeDatabase({
        database: request.result,
        transaction: request.transaction,
        oldVersion,
        stores: {
          metadata: KNOWLEDGE_METADATA_STORE,
          restoreStaging: KNOWLEDGE_RESTORE_STAGING_STORE,
        },
      });
    };

    request.onsuccess = async () => {
      const database = request.result;
      if (settled) {
        database.close();
        return;
      }

      database.onversionchange = () => {
        closeGenerationBroadcastListener();
        database.close();
        if (databasePromise === pendingPromise) databasePromise = undefined;
      };

      try {
        await ensureActiveGenerationInitialized(database);
      } catch (initError) {
        try {
          database.close();
        } catch {
          // ignore close error
        }
        fail(initError);
        return;
      }

      if (settled) {
        database.close();
        return;
      }

      settled = true;
      attachGenerationBroadcastListener();
      resolve(database);
    };

    request.onerror = () => {
      fail(request.error || new Error('Không thể mở kho kiến thức IndexedDB.'));
    };

    request.onblocked = () => {
      fail(new Error('Không thể nâng cấp kho kiến thức vì một tab khác đang sử dụng phiên bản cũ.'));
    };
  });

  databasePromise = pendingPromise;
  return pendingPromise;
}

export function normalizeKnowledgeRecord(record, source = 'pack') {
  const { normalized, aliases } = normalizeKnowledgeRecordBase(record, source, {
    messages: {
      invalidSource: `Nguồn kiến thức không hợp lệ: ${source}.`,
    },
  });
  return {
    ...normalized,
    vectorKeys: getOfflineVectorKeys([
      normalized.question,
      normalized.answer,
      ...aliases,
    ].join(' ')),
  };
}

export const mergePretrainedEmbeddingIntoCurrentRecord = mergePretrainedEmbeddingSnapshot;

async function resolveGenerationRepositories(database, {
  expectedGenerationId = null,
  expectedPointerRevision = null,
} = {}) {
  if (!database.objectStoreNames.contains(KNOWLEDGE_METADATA_STORE)) {
    throw new Error('Kho metadata IndexedDB chưa được khởi tạo.');
  }
  const tx = database.transaction(KNOWLEDGE_METADATA_STORE, 'readonly');
  const done = transactionResult(tx);
  const pointer = await requestResult(
    tx.objectStore(KNOWLEDGE_METADATA_STORE).get(GENERATION_ACTIVE_POINTER_KEY)
  );
  await done;

  if (!pointer?.generationId) {
    throw new Error('Không tìm thấy generation đang hoạt động trong IndexedDB.');
  }
  if (expectedGenerationId != null && pointer.generationId !== expectedGenerationId) {
    const error = new Error(
      `Active generation changed (expected ${expectedGenerationId}, got ${pointer.generationId}).`
    );
    error.code = 'GENERATION_CHANGED';
    throw error;
  }
  if (expectedPointerRevision != null && pointer.revision !== expectedPointerRevision) {
    const error = new Error(
      `Active generation snapshot changed (expected revision ${expectedPointerRevision}, got ${pointer.revision}).`
    );
    error.code = 'GENERATION_CHANGED';
    throw error;
  }
  const pinRevision = expectedPointerRevision ?? pointer.revision;
  return {
    pointer,
    readRepo: new GenerationKnowledgeRepository(database, pointer.generationId, {
      metadataStore: KNOWLEDGE_METADATA_STORE,
      expectedPointerRevision: pinRevision,
    }),
    writeRepo: new GenerationKnowledgeRepository(database, pointer.generationId, {
      metadataStore: KNOWLEDGE_METADATA_STORE,
      allowActiveWrites: true,
      expectedPointerRevision: pointer.revision,
    }),
  };
}

/**
 * Writes records in bounded transactions via GenerationKnowledgeRepository.
 * @param {Array<Record<string, unknown>>} records
 * @param {{
 *   source?: string,
 *   batchSize?: number,
 *   conflictPolicy?: 'replace' | 'skip',
 *   respectVerified?: boolean,
 *   prenormalized?: boolean,
 *   onProgress?: (progress: {
 *     written: number,
 *     skipped: number,
 *     total: number,
 *     batchesCompleted: number,
 *     nextOffset: number,
 *   }) => void | Promise<void>,
 * }} [options]
 */
export async function putKnowledgeRecords(records, {
  source = 'pack',
  batchSize = KNOWLEDGE_BATCH_SIZE,
  conflictPolicy = 'replace',
  respectVerified = true,
  onProgress,
  prenormalized = false,
} = {}) {
  if (!Array.isArray(records)) {
    throw new TypeError('Danh sách kiến thức phải là một mảng.');
  }
  if (!Number.isInteger(batchSize) || batchSize < 1 || batchSize > 2000) {
    throw new RangeError('batchSize phải nằm trong khoảng 1–2.000.');
  }
  if (!['replace', 'skip'].includes(conflictPolicy)) {
    throw new Error('conflictPolicy phải là "replace" hoặc "skip".');
  }
  if (onProgress !== undefined && typeof onProgress !== 'function') {
    throw new TypeError('onProgress phải là một hàm.');
  }

  const normalized = prenormalized
    ? records
    : await normalizeRecordsChunked(records, (record) => normalizeKnowledgeRecord(record, source), {
      chunkSize: 200,
    });
  if (!prenormalized) {
    const ids = new Set();
    for (const record of normalized) {
      if (ids.has(record.id)) {
        throw new Error(`ID bị trùng trong dữ liệu: ${record.id}.`);
      }
      ids.add(record.id);
    }
  }

  const database = await openKnowledgeDatabase();
  const { writeRepo } = await resolveGenerationRepositories(database);
  return writeRepo.putKnowledgeRecords(normalized, {
    source,
    batchSize,
    conflictPolicy,
    respectVerified,
    onProgress,
    prenormalized: true,
  });
}

export async function getKnowledgeRecordsByIds(ids, {
  source = 'learned',
  expectedGenerationId = null,
  expectedPointerRevision = null,
} = {}) {
  assertKnowledgeSource(source);
  if (!Array.isArray(ids) || ids.some((id) => typeof id !== 'string' || !id.trim())) {
    throw new TypeError('Danh sách ID kiến thức không hợp lệ.');
  }

  const database = await openKnowledgeDatabase();
  const { readRepo } = await resolveGenerationRepositories(database, {
    expectedGenerationId,
    expectedPointerRevision,
  });
  return readRepo.getKnowledgeRecordsByIds(ids, { source });
}

export async function getKnowledgeMetadata(key) {
  if (typeof key !== 'string' || !key.trim()) {
    throw new TypeError('Khóa metadata không hợp lệ.');
  }
  const database = await openKnowledgeDatabase();
  const transaction = database.transaction(KNOWLEDGE_METADATA_STORE, 'readonly');
  const completed = transactionResult(transaction);
  const request = transaction.objectStore(KNOWLEDGE_METADATA_STORE).get(key);
  const value = await requestResult(request);
  await completed;
  return value?.value;
}

export async function setKnowledgeMetadata(key, value) {
  if (typeof key !== 'string' || !key.trim()) {
    throw new TypeError('Khóa metadata không hợp lệ.');
  }
  if (isReservedKnowledgeMetadataKey(key)) {
    throw new Error(`Metadata key "${key}" is reserved for database lifecycle management.`);
  }
  const database = await openKnowledgeDatabase();
  const transaction = database.transaction(KNOWLEDGE_METADATA_STORE, 'readwrite');
  const completed = transactionResult(transaction);
  transaction.objectStore(KNOWLEDGE_METADATA_STORE).put({
    key,
    value,
    updatedAt: new Date().toISOString(),
  });
  await completed;
  return true;
}

export async function putKnowledgeRecord(record, { source = 'learned' } = {}) {
  const normalized = normalizeKnowledgeRecord(record, source);
  const database = await openKnowledgeDatabase();
  const { writeRepo } = await resolveGenerationRepositories(database);
  return writeRepo.putKnowledgeRecord(normalized, { source });
}

export async function getKnowledgeVersions(recordId, { source = 'learned' } = {}) {
  if (typeof recordId !== 'string' || !recordId.trim()) {
    throw new TypeError('ID kiến thức cần xem phiên bản không hợp lệ.');
  }
  assertKnowledgeSource(source);
  const database = await openKnowledgeDatabase();
  const { readRepo } = await resolveGenerationRepositories(database);
  return readRepo.getKnowledgeVersions(recordId, { source });
}

export async function getKnowledgeVersionPage({
  afterKey = null,
  limit = 200,
  expectedGenerationId = null,
  expectedPointerRevision = null,
} = {}) {
  if (!Number.isInteger(limit) || limit < 1 || limit > 1000 ||
    (afterKey !== null && (!Array.isArray(afterKey) || afterKey.length !== 3 ||
      afterKey.some((part) => typeof part !== 'string')))) {
    throw new RangeError('Trang phiên bản kiến thức không hợp lệ.');
  }
  const database = await openKnowledgeDatabase();
  const { readRepo } = await resolveGenerationRepositories(database, {
    expectedGenerationId,
    expectedPointerRevision,
  });
  return readRepo.getKnowledgeVersionPage({ afterKey, limit });
}

export async function getKnowledgeReviewProposals({ status = 'pending_review' } = {}) {
  const database = await openKnowledgeDatabase();
  const { readRepo } = await resolveGenerationRepositories(database);
  return readRepo.getKnowledgeReviewProposals({ status });
}

export async function getKnowledgeReviewPage({
  afterId = null,
  limit = 200,
  expectedGenerationId = null,
  expectedPointerRevision = null,
} = {}) {
  if (!Number.isInteger(limit) || limit < 1 || limit > 1000 ||
    (afterId !== null && typeof afterId !== 'string')) {
    throw new RangeError('Trang đề xuất rà soát không hợp lệ.');
  }
  const database = await openKnowledgeDatabase();
  const { readRepo } = await resolveGenerationRepositories(database, {
    expectedGenerationId,
    expectedPointerRevision,
  });
  return readRepo.getKnowledgeReviewPage({ afterId, limit });
}

/**
 * @param {{ versions?: Record<string, unknown>[], reviews?: Record<string, unknown>[] }} [history]
 */
export async function mergeKnowledgeHistory({ versions = [], reviews = [] } = {}) {
  if (!hasValidKnowledgeHistoryEntries(versions, reviews)) {
    throw new TypeError('Lịch sử kiến thức trong backup không hợp lệ.');
  }
  const database = await openKnowledgeDatabase();
  const { writeRepo } = await resolveGenerationRepositories(database);
  return writeRepo.mergeKnowledgeHistory({ versions, reviews });
}

/**
 * @param {{ recordId: string, source?: string, proposedRecord: Record<string, unknown>, similarity?: number }} input
 * @returns {Promise<{
 *   proposalId: string,
 *   source: string,
 *   recordId: string,
 *   originalRecord: Record<string, unknown>,
 *   proposedRecord: Record<string, unknown>,
 *   basedOnVersionId: string,
 *   similarity: number | null,
 *   status: string,
 *   createdAt: string
 * }>}
 */
export async function createKnowledgeReviewProposal({
  recordId,
  source = 'learned',
  proposedRecord,
  similarity,
}) {
  if (typeof recordId !== 'string' || !recordId.trim()) {
    throw new TypeError('ID kiến thức cần rà soát không hợp lệ.');
  }
  assertKnowledgeSource(source);
  normalizeKnowledgeRecord({ ...proposedRecord, id: recordId }, source);
  const database = await openKnowledgeDatabase();
  const { writeRepo } = await resolveGenerationRepositories(database);
  return writeRepo.createKnowledgeReviewProposal({ recordId, source, proposedRecord, similarity });
}

/**
 * @returns {Promise<
 *   { status: 'rejected' | 'stale' } |
 *   { status: 'accepted', record: Record<string, unknown> } |
 *   undefined
 * >}
 */
export async function resolveKnowledgeReviewProposal(proposalId, decision) {
  if (typeof proposalId !== 'string' || !proposalId.trim() ||
    !['accept', 'reject'].includes(decision)) {
    throw new TypeError('Quyết định rà soát kiến thức không hợp lệ.');
  }
  const database = await openKnowledgeDatabase();
  const { writeRepo } = await resolveGenerationRepositories(database);
  return writeRepo.resolveKnowledgeReviewProposal(proposalId, decision);
}

export async function deleteKnowledgeRecord(id, { source = 'learned' } = {}) {
  if (typeof id !== 'string' || !id.trim()) {
    throw new TypeError('ID kiến thức cần xóa không hợp lệ.');
  }
  assertKnowledgeSource(source);
  const database = await openKnowledgeDatabase();
  const { writeRepo } = await resolveGenerationRepositories(database);
  return writeRepo.deleteKnowledgeRecord(id, { source });
}

export async function deleteKnowledgeRecords(ids, {
  source = 'learned',
  batchSize = KNOWLEDGE_BATCH_SIZE,
} = {}) {
  if (!Array.isArray(ids) || ids.some((id) => typeof id !== 'string' || !id.trim())) {
    throw new TypeError('Danh sách ID kiến thức cần xóa không hợp lệ.');
  }
  assertKnowledgeSource(source);
  if (!ids.length) return 0;
  const database = await openKnowledgeDatabase();
  const { writeRepo } = await resolveGenerationRepositories(database);
  return writeRepo.deleteKnowledgeRecords(ids, { source, batchSize });
}

export async function replaceKnowledgeSource(source, records) {
  assertKnowledgeSource(source);
  if (!Array.isArray(records)) {
    throw new TypeError('Danh sách kiến thức phải là một mảng.');
  }

  const normalized = await normalizeRecordsChunked(
    records,
    (record) => normalizeKnowledgeRecord(record, source),
    { chunkSize: 200 },
  );
  const ids = new Set();
  for (const record of normalized) {
    if (ids.has(record.id)) throw new Error(`ID bị trùng trong nguồn ${source}: ${record.id}.`);
    ids.add(record.id);
  }

  const database = await openKnowledgeDatabase();
  const { writeRepo } = await resolveGenerationRepositories(database);
  return writeRepo.replaceKnowledgeSource(source, normalized, { prenormalized: true });
}

export async function replaceKnowledgePack(packId, records) {
  if (typeof packId !== 'string' || !/^[a-z0-9][a-z0-9._-]{1,100}$/i.test(packId)) {
    throw new Error('Mã gói kiến thức không hợp lệ.');
  }
  if (!Array.isArray(records)) {
    throw new TypeError('Danh sách bản ghi trong gói phải là một mảng.');
  }

  const normalized = await normalizeRecordsChunked(
    records,
    (record) => normalizeKnowledgeRecord({ ...record, packId }, 'pack'),
    { chunkSize: 200 },
  );
  const ids = new Set();
  for (const record of normalized) {
    if (ids.has(record.id)) throw new Error(`ID bị trùng trong gói kiến thức: ${record.id}.`);
    ids.add(record.id);
  }

  const database = await openKnowledgeDatabase();
  const { writeRepo } = await resolveGenerationRepositories(database);
  return writeRepo.replaceKnowledgePack(packId, normalized, { prenormalized: true });
}

export async function removeKnowledgePack(packId) {
  if (typeof packId !== 'string' || !packId.trim()) return false;
  const database = await openKnowledgeDatabase();
  const { writeRepo } = await resolveGenerationRepositories(database);
  return writeRepo.removeKnowledgePack(packId);
}

/**
 * @param {string} query
 * @param {{ limitPerTerm?: number, maxCandidates?: number, maxIndexedTerms?: number, source?: 'bundled' | 'custom' | 'learned' | 'pack' | null }} [options]
 */
export async function searchKnowledgeCandidates(query, options = {}) {
  const {
    limitPerTerm = MAX_SEARCH_CANDIDATES_PER_TERM,
    maxCandidates = 1200,
    maxIndexedTerms = 6,
    source = null,
  } = options;
  const normalizedQuery = normalizeText(query);
  if (!normalizedQuery) return [];
  if (source !== null) assertKnowledgeSource(source);
  if (!Number.isInteger(limitPerTerm) || limitPerTerm < 1 || limitPerTerm > 5000 ||
    !Number.isInteger(maxCandidates) || maxCandidates < 1 || maxCandidates > 10000 ||
    !Number.isInteger(maxIndexedTerms) || maxIndexedTerms < 1 || maxIndexedTerms > 12) {
    throw new RangeError('Giới hạn tìm kiếm không hợp lệ.');
  }

  const database = await openKnowledgeDatabase();
  const { readRepo } = await resolveGenerationRepositories(database);
  return readRepo.searchKnowledgeCandidates(query, {
    limitPerTerm,
    maxCandidates,
    maxIndexedTerms,
    source,
  });
}

/**
 * @param {string} query
 * @param {{ source?: 'bundled' | 'custom' | 'learned' | 'pack' | null, limit?: number, candidateLimit?: number, minScore?: number }} [options]
 */
export async function searchPretrainedKnowledgeVectors(query, {
  source = null,
  limit = 20,
  candidateLimit = 500,
  minScore = 0.05,
} = {}) {
  try {
    const database = await openKnowledgeDatabase();
    const { readRepo } = await resolveGenerationRepositories(database);
    return await readRepo.searchPretrainedKnowledgeVectors(query, {
      source,
      limit,
      candidateLimit,
      minScore,
    });
  } catch {
    return null;
  }
}

/**
 * @param {string} query
 * @param {{ source?: 'bundled' | 'custom' | 'learned' | 'pack' | null, limit?: number, candidateLimit?: number, minScore?: number }} [options]
 */
export async function searchKnowledgeVectors(query, {
  source = null,
  limit = 20,
  candidateLimit = 500,
  minScore = 0.05,
} = {}) {
  if (typeof query !== 'string' || !query.trim()) return [];
  if (source !== null) assertKnowledgeSource(source);
  if (!Number.isInteger(limit) || limit < 1 || limit > 200 ||
    !Number.isInteger(candidateLimit) || candidateLimit < 1 || candidateLimit > 5000 ||
    typeof minScore !== 'number' || minScore < -1 || minScore > 1) {
    throw new RangeError('Tham số Vector Search không hợp lệ.');
  }

  const database = await openKnowledgeDatabase();
  const { readRepo } = await resolveGenerationRepositories(database);
  return readRepo.searchKnowledgeVectors(query, {
    source,
    limit,
    candidateLimit,
    minScore,
  });
}

export async function rebuildPretrainedEmbeddingIndex({
  batchSize = 32,
  onProgress,
} = {}) {
  if (!Number.isInteger(batchSize) || batchSize < 1 || batchSize > 128) {
    throw new RangeError('Kích thước lô embedding phải từ 1 đến 128.');
  }
  const database = await openKnowledgeDatabase();
  const { writeRepo } = await resolveGenerationRepositories(database);
  return writeRepo.rebuildPretrainedEmbeddingIndex({ batchSize, onProgress });
}

export async function clearPretrainedEmbeddingIndex({
  batchSize = KNOWLEDGE_BATCH_SIZE,
  onProgress,
} = {}) {
  if (!Number.isInteger(batchSize) || batchSize < 1 || batchSize > 1000) {
    throw new RangeError('Kích thước lô xóa embedding phải từ 1 đến 1000.');
  }
  const database = await openKnowledgeDatabase();
  const { writeRepo } = await resolveGenerationRepositories(database);
  return writeRepo.clearPretrainedEmbeddingIndex({ batchSize, onProgress });
}

export async function searchKnowledgeHybridCandidates(query, options = {}) {
  const database = await openKnowledgeDatabase();
  const { readRepo } = await resolveGenerationRepositories(database);
  return readRepo.searchKnowledgeHybridCandidates(query, options);
}

/**
 * @param {{
 *   source?: 'bundled' | 'custom' | 'learned' | 'pack',
 *   afterId?: string | null,
 *   limit?: number,
 *   query?: string,
 *   categoryId?: string,
 *   expectedGenerationId?: string | null,
 *   expectedPointerRevision?: number | null,
 * }} [options]
 */
export async function getKnowledgePage({
  source = 'learned',
  afterId = null,
  limit = 50,
  query = '',
  categoryId = '',
  expectedGenerationId = null,
  expectedPointerRevision = null,
} = {}) {
  assertKnowledgeSource(source);
  if (afterId !== null && (typeof afterId !== 'string' || !afterId.trim())) {
    throw new TypeError('Con trỏ phân trang không hợp lệ.');
  }
  if (!Number.isInteger(limit) || limit < 1 || limit > 200) {
    throw new RangeError('Kích thước trang phải từ 1 đến 200.');
  }
  const normalizedCategory = normalizeCategoryFilter(categoryId);

  const database = await openKnowledgeDatabase();
  const { readRepo } = await resolveGenerationRepositories(database, {
    expectedGenerationId,
    expectedPointerRevision,
  });
  return readRepo.getKnowledgePage({
    source,
    afterId,
    limit,
    query,
    ...(normalizedCategory ? { categoryId: normalizedCategory } : {}),
  });
}

export async function listKnowledgeRecords({
  source = 'learned',
  offset = 0,
  limit = 50,
  query = '',
} = {}) {
  assertKnowledgeSource(source);
  if (!Number.isInteger(offset) || offset < 0 ||
    !Number.isInteger(limit) || limit < 1 || limit > 200) {
    throw new RangeError('Phân trang yêu cầu offset không âm và limit từ 1 đến 200.');
  }

  const database = await openKnowledgeDatabase();
  const { readRepo } = await resolveGenerationRepositories(database);
  return readRepo.listKnowledgeRecords({ source, offset, limit, query });
}

/**
 * @param {'bundled' | 'custom' | 'learned' | 'pack' | null} [source]
 */
export async function countKnowledgeRecords(source = null) {
  if (source !== null) assertKnowledgeSource(source);
  const database = await openKnowledgeDatabase();
  const { readRepo } = await resolveGenerationRepositories(database);
  return readRepo.countKnowledgeRecords(source);
}

export async function getGenerationCutoverConfig(databaseArg = null) {
  const database = databaseArg || await openKnowledgeDatabase();
  if (!database.objectStoreNames.contains(KNOWLEDGE_METADATA_STORE)) {
    return { mode: 'generation', activeGenerationId: null };
  }
  const tx = database.transaction(KNOWLEDGE_METADATA_STORE, 'readonly');
  const done = transactionResult(tx);
  const store = tx.objectStore(KNOWLEDGE_METADATA_STORE);
  const [entry, pointer] = await Promise.all([
    requestResult(store.get(GENERATION_CUTOVER_KEY)),
    requestResult(store.get(GENERATION_ACTIVE_POINTER_KEY)),
  ]);
  await done;
  const activeGenerationId = pointer?.generationId || entry?.value?.activeGenerationId || null;
  const rest = { ...(entry?.value || {}) };
  delete rest.dualWriteLegacy;
  return {
    ...rest,
    mode: 'generation',
    activeGenerationId,
  };
}

export async function setGenerationCutoverConfig(config) {
  const database = await openKnowledgeDatabase();
  const next = {
    mode: 'generation',
    activeGenerationId: config?.activeGenerationId || null,
    ...(config?.reason ? { reason: config.reason } : {}),
    updatedAt: new Date().toISOString(),
  };
  const tx = database.transaction(KNOWLEDGE_METADATA_STORE, 'readwrite');
  const done = transactionResult(tx);
  tx.objectStore(KNOWLEDGE_METADATA_STORE).put({
    key: GENERATION_CUTOVER_KEY,
    value: next,
    updatedAt: next.updatedAt,
  });
  await done;
  emitGenerationBroadcast({ type: 'generation-cutover-changed', ...next });
  return next;
}

async function cloneActiveGenerationSnapshot(database, lifecycle, targetId, { onProgress } = {}) {
  const pointer = await lifecycle.getPointer();
  await lifecycle.createGeneration({
    generationId: targetId,
    parentGenerationId: pointer?.generationId || null,
    reason: 'generation-snapshot',
  });
  const targetRepo = new GenerationKnowledgeRepository(database, targetId, {
    metadataStore: KNOWLEDGE_METADATA_STORE,
  });
  let expectedRecordCount = 0;
  let expectedVersionCount = 0;
  let expectedReviewCount = 0;
  const sourceCounts = Object.fromEntries(KNOWLEDGE_SOURCES.map((source) => [source, 0]));

  try {
    if (pointer?.generationId) {
      const sourceRepo = new GenerationKnowledgeRepository(database, pointer.generationId, {
        metadataStore: KNOWLEDGE_METADATA_STORE,
        expectedPointerRevision: pointer.revision,
      });
      for (const source of KNOWLEDGE_SOURCES) {
        let afterId = null;
        while (true) {
          const page = await sourceRepo.getPage({
            source,
            afterId,
            limit: 200,
            approvedOnly: false,
          });
          if (page.records.length) {
            const res = await targetRepo.putRecords(page.records, {
              source,
              conflictPolicy: 'skip',
              respectVerified: false,
              prenormalized: true,
              batchSize: Math.max(KNOWLEDGE_BATCH_SIZE, page.records.length),
            });
            expectedRecordCount += res.written;
            sourceCounts[source] = (sourceCounts[source] || 0) + res.written;
            await onProgress?.({
              generationId: targetId,
              phase: 'records',
              copied: expectedRecordCount,
            });
          }
          if (!page.hasMore || !page.nextCursor) break;
          afterId = page.nextCursor;
        }
      }

      let afterKey = null;
      while (true) {
        const page = await sourceRepo.getVersionPage({ afterKey, limit: 500 });
        if (page.records.length) {
          const res = await targetRepo.putVersions(page.records, { ignoreConflicts: true });
          expectedVersionCount += res.written;
          await onProgress?.({
            generationId: targetId,
            phase: 'versions',
            copied: expectedVersionCount,
          });
        }
        if (!page.hasMore || !page.nextCursor) break;
        afterKey = page.nextCursor;
      }

      let afterReviewId = null;
      while (true) {
        const page = await sourceRepo.getReviewPage({ afterId: afterReviewId, limit: 500 });
        if (page.records.length) {
          const res = await targetRepo.putReviewProposals(page.records, { ignoreConflicts: true });
          expectedReviewCount += res.written;
          await onProgress?.({
            generationId: targetId,
            phase: 'reviews',
            copied: expectedReviewCount,
          });
        }
        if (!page.hasMore || !page.nextCursor) break;
        afterReviewId = page.nextCursor;
      }
    }

    await lifecycle.markGenerationReady(targetId, {
      expectedRecordCount,
      expectedVersionCount,
      expectedReviewCount,
      sourceCounts,
    });
  } catch (error) {
    await lifecycle.deleteGeneration(targetId).catch(() => {});
    throw error;
  }
}

/**
 * @param {{
 *   generationId?: string | null,
 *   verifyChecksum?: boolean,
 *   onProgress?: (progress: Record<string, unknown>) => void | Promise<void>,
 * }} [options]
 */
export async function enableGenerationCutover({
  generationId = null,
  verifyChecksum = true,
  onProgress,
} = {}) {
  const database = await openKnowledgeDatabase();
  const lifecycle = new GenerationLifecycleManager(database, { metadataStore: KNOWLEDGE_METADATA_STORE });
  let targetId = generationId;
  if (!targetId) {
    targetId = createUniqueId('gen-cutover');
    await cloneActiveGenerationSnapshot(database, lifecycle, targetId, { onProgress });
  }
  const manifest = await lifecycle.getManifest(targetId);
  if (!manifest) {
    throw new Error(`Không tìm thấy generation "${targetId}" để kích hoạt.`);
  }
  const health = await lifecycle.verifyGenerationIntegrity(targetId, { verifyChecksum });
  if (!health.ok) {
    throw new Error(`Generation "${targetId}" không đạt kiểm tra toàn vẹn: ${health.reason}.`);
  }
  let pointer = await lifecycle.getPointer();
  if (manifest.state === 'ready') {
    pointer = await lifecycle.activateGeneration(targetId, {
      cutover: { reason: 'enable-cutover' },
    });
  } else if (manifest.state === 'retained') {
    pointer = await lifecycle.rollbackGeneration(targetId, {
      cutover: { reason: 'enable-cutover' },
    });
  } else if (manifest.state === 'active' && pointer?.generationId === targetId) {
    await setGenerationCutoverConfig({
      activeGenerationId: targetId,
      reason: 'enable-cutover',
    });
  } else {
    throw new Error(`Không thể kích hoạt generation ở trạng thái "${manifest.state}".`);
  }
  const cutover = await getGenerationCutoverConfig(database);
  return { cutover, pointer, health };
}

/**
 * @param {string | null} [targetGenerationId]
 */
export async function rollbackActiveGeneration(targetGenerationId = null) {
  const database = await openKnowledgeDatabase();
  const lifecycle = new GenerationLifecycleManager(database, { metadataStore: KNOWLEDGE_METADATA_STORE });
  const manifests = await lifecycle.listGenerations();
  const target = targetGenerationId
    ? manifests.find((m) => m.generationId === targetGenerationId)
    : manifests
        .filter((m) => m.state === 'retained')
        .sort((a, b) =>
          String(b.retainedAt || b.activatedAt || b.createdAt || '').localeCompare(
            String(a.retainedAt || a.activatedAt || a.createdAt || '')
          )
        )[0];

  if (!target || target.state !== 'retained') {
    throw new Error('Không có generation dự phòng ở trạng thái retained để rollback.');
  }
  const health = await lifecycle.verifyGenerationIntegrity(target.generationId, { verifyChecksum: true });
  if (!health.ok) {
    throw new Error(`Generation rollback "${target.generationId}" không hợp lệ: ${health.reason}.`);
  }
  const pointer = await lifecycle.rollbackGeneration(target.generationId, {
    cutover: {
      reason: 'generation-rollback',
    },
  });
  const cutover = await getGenerationCutoverConfig(database);
  return { activeGenerationId: target.generationId, pointer, cutover, health };
}

export async function getGenerationCutoverStatus({ verifyChecksum = false } = {}) {
  const database = await openKnowledgeDatabase();
  const lifecycle = new GenerationLifecycleManager(database, { metadataStore: KNOWLEDGE_METADATA_STORE });
  const [cutover, pointer, manifests] = await Promise.all([
    getGenerationCutoverConfig(database),
    lifecycle.getPointer(),
    lifecycle.listGenerations(),
  ]);
  const activeHealth = pointer?.generationId
    ? await lifecycle.verifyGenerationIntegrity(pointer.generationId, { verifyChecksum })
    : null;
  return { cutover, pointer, manifests, activeHealth };
}

export async function deleteKnowledgeDatabase() {
  closeGenerationBroadcastListener();
  if (databasePromise) {
    try {
      (await databasePromise).close();
    } catch {
      // The database may not have been opened successfully.
    }
    databasePromise = undefined;
  }
  ensureIndexedDb();
  await new Promise((resolve, reject) => {
    const request = indexedDB.deleteDatabase(KNOWLEDGE_DB_NAME);
    request.onsuccess = () => resolve();
    request.onerror = () => reject(request.error || new Error('Không thể xóa cơ sở dữ liệu kiểm thử.'));
    request.onblocked = () => reject(new Error('Xóa cơ sở dữ liệu bị chặn bởi tab đang mở.'));
  });
}
