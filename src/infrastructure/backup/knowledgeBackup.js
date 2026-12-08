import {
  KNOWLEDGE_METADATA_STORE,
  KNOWLEDGE_REVIEWS_STORE,
  KNOWLEDGE_RESTORE_STAGING_STORE,
  KNOWLEDGE_STORE,
  KNOWLEDGE_VERSIONS_STORE,
  getGenerationCutoverConfig,
  getKnowledgePage,
  getKnowledgeReviewPage,
  getKnowledgeVersionPage,
  normalizeKnowledgeRecord,
  openKnowledgeDatabase,
  requestResult,
  transactionResult,
} from '../database/knowledgeDatabase.js';
import {
  GENERATION_STORE_NAMES,
  GenerationKnowledgeRepository,
  GenerationLifecycleManager,
} from '../database/generationIndexing.js';
import {
  GENERATION_CLEANUP_PREFIX,
  GENERATION_MIGRATION_PREFIX,
  LEGACY_KNOWLEDGE_DUAL_WRITE_KEY,
  abortIdbTransactionSafely,
  checkStorageQuotaForBytes,
  createLegacyKnowledgeWriteTransaction,
  createUniqueId,
  sha256Hex,
} from '../database/legacyKnowledgeWriteBarrier.js';
import {
  KNOWLEDGE_SOURCES,
  formatErrorMessage,
  isValidReviewProposal,
  isValidVersionRecord,
} from '../../utils/textNormalization.js';

const KNOWLEDGE_BACKUP_FORMAT = 'demi-knowledge-stream';
const KNOWLEDGE_BACKUP_VERSION = 2;
const KNOWLEDGE_BACKUP_CHUNK_SIZE = 1000;
const BACKUP_CRYPTO_ERROR = 'Trình duyệt cần Web Crypto API để kiểm tra checksum backup.';

function validateStreamBackupHeader(item) {
  if (item.type !== 'header' || item.format !== KNOWLEDGE_BACKUP_FORMAT ||
    ![1, KNOWLEDGE_BACKUP_VERSION].includes(item.version) ||
    !Array.isArray(item.sources) ||
    KNOWLEDGE_SOURCES.some((source) => !item.sources.includes(source))) {
    throw new Error('Định dạng hoặc phiên bản backup không được hỗ trợ.');
  }
  if (item.version === KNOWLEDGE_BACKUP_VERSION && item.includesHistory !== true) {
    throw new Error('Backup streaming thiếu lịch sử phiên bản và rà soát.');
  }
  return item;
}

function line(value) {
  return new TextEncoder().encode(`${JSON.stringify(value)}\n`);
}

async function* backupLines({ chunkSize = KNOWLEDGE_BACKUP_CHUNK_SIZE, onProgress } = {}) {
  if (!Number.isInteger(chunkSize) || chunkSize < 1 || chunkSize > 1000) {
    throw new RangeError('chunkSize phải nằm trong khoảng 1–1.000.');
  }

  const initialCutover = await getGenerationCutoverConfig().catch(() => ({ mode: 'legacy' }));
  let pinnedGenerationId = initialCutover?.mode === 'generation' ? (initialCutover.activeGenerationId || null) : null;
  let pinnedPointerRevision = null;
  const assertSameSnapshot = (page) => {
    if (initialCutover?.mode !== 'generation') {
      if (page?.generationId) {
        const error = new Error('Active storage switched to generation mode during backup export.');
        error.code = 'GENERATION_CHANGED';
        throw error;
      }
      return;
    }
    if (pinnedGenerationId === null && page?.generationId) {
      pinnedGenerationId = page.generationId;
    }
    if (pinnedPointerRevision === null && page?.pointerRevision != null) {
      pinnedPointerRevision = page.pointerRevision;
    }
  };
  const pinOptions = () => (pinnedGenerationId
    ? { expectedGenerationId: pinnedGenerationId, expectedPointerRevision: pinnedPointerRevision }
    : {});

  yield line({
    type: 'header',
    format: KNOWLEDGE_BACKUP_FORMAT,
    version: KNOWLEDGE_BACKUP_VERSION,
    createdAt: new Date().toISOString(),
    chunkSize,
    sources: KNOWLEDGE_SOURCES,
    includesHistory: true,
  });

  let chunkIndex = 0;
  let totalRecords = 0;
  let chain = '0'.repeat(64);
  let batch = [];

  const emitChunk = async function* (records) {
    const payload = JSON.stringify(records);
    const checksum = await sha256Hex(payload, BACKUP_CRYPTO_ERROR);
    chain = await sha256Hex(`${chain}:${chunkIndex}:${checksum}`, BACKUP_CRYPTO_ERROR);
    yield line({ type: 'chunk', index: chunkIndex, count: records.length, checksum, chain, records });
    chunkIndex += 1;
    totalRecords += records.length;
    onProgress?.({ stage: 'export', processed: totalRecords, chunks: chunkIndex });
  };

  const iterateExportEntries = async function* () {
    for (const source of KNOWLEDGE_SOURCES) {
      let afterId = null;
      while (true) {
        const page = await getKnowledgePage({ source, afterId, limit: 200, ...pinOptions() });
        assertSameSnapshot(page);
        for (const record of page.records) yield record;
        if (!page.hasMore) break;
        afterId = page.nextCursor;
      }
    }
    for (const { fetchPage, mapItem } of [
      {
        fetchPage: (cursor) => getKnowledgeVersionPage({ afterKey: cursor, limit: 1000, ...pinOptions() }),
        mapItem: (version) => ({
          backupType: 'knowledge-version',
          source: 'version',
          id: JSON.stringify([version.source, version.recordId, version.versionId]),
          version,
        }),
      },
      {
        fetchPage: (cursor) => getKnowledgeReviewPage({ afterId: cursor, limit: 1000, ...pinOptions() }),
        mapItem: (proposal) => ({
          backupType: 'knowledge-review',
          source: 'review',
          id: proposal.proposalId,
          proposal,
        }),
      },
    ]) {
      let cursor = null;
      while (true) {
        const page = await fetchPage(cursor);
        assertSameSnapshot(page);
        for (const entry of page.records) yield mapItem(entry);
        if (!page.hasMore) break;
        cursor = page.nextCursor;
      }
    }
  };

  for await (const entry of iterateExportEntries()) {
    batch.push(entry);
    if (batch.length >= chunkSize) {
      yield* emitChunk(batch);
      batch = [];
    }
  }
  if (batch.length) yield* emitChunk(batch);
  yield line({ type: 'end', chunks: chunkIndex, records: totalRecords, rootChecksum: chain });
}

export function createKnowledgeBackupStream(options) {
  const iterator = backupLines(options);
  return new ReadableStream({
    async pull(controller) {
      try {
        const next = await iterator.next();
        if (next.done) controller.close();
        else controller.enqueue(next.value);
      } catch (error) {
        controller.error(error);
      }
    },
    async cancel() {
      await iterator.return?.();
    },
  });
}

/** @returns {Promise<never>} */
async function discardAfterRestoreFailure(restoreId, originalError) {
  try {
    await discardStagedKnowledgeRestore(restoreId);
  } catch (cleanupError) {
    const originalMessage = formatErrorMessage(originalError, String(originalError));
    const cleanupMessage = formatErrorMessage(cleanupError, String(cleanupError));
    throw new Error(
      `Khôi phục thất bại (${originalMessage}) và không thể dọn staging (${cleanupMessage}).`,
      { cause: cleanupError }
    );
  }
  throw originalError;
}

async function putStagedBatch(database, restoreId, startIndex, records) {
  const transaction = database.transaction(KNOWLEDGE_RESTORE_STAGING_STORE, 'readwrite');
  const done = transactionResult(transaction);
  const store = transaction.objectStore(KNOWLEDGE_RESTORE_STAGING_STORE);
  let requestError = null;
  records.forEach((record, index) => {
    const request = store.add({
      restoreId,
      source: record.source,
      id: record.id,
      index: startIndex + index,
      record,
    });
    request.onerror = () => {
      requestError ||= request.error;
    };
  });
  try {
    await done;
  } catch (error) {
    const cause = requestError || error;
    if (cause?.name === 'ConstraintError') {
      throw new Error('Backup chứa bản ghi hoặc lịch sử bị trùng.', { cause: error });
    }
    if (cause?.name === 'QuotaExceededError') {
      throw new Error('Không đủ dung lượng IndexedDB để staging backup.', { cause: error });
    }
    throw cause;
  }
}

async function* readLines(file) {
  if (file?.stream && typeof file.stream === 'function') {
    const reader = file.stream().getReader();
    const decoder = new TextDecoder();
    let pending = '';
    let finished = false;
    try {
      while (true) {
        const { value, done } = await reader.read();
        pending += decoder.decode(value || new Uint8Array(), { stream: !done });
        let newline;
        while ((newline = pending.indexOf('\n')) >= 0) {
          const current = pending.slice(0, newline);
          pending = pending.slice(newline + 1);
          if (current.trim()) yield current;
        }
        if (done) {
          finished = true;
          break;
        }
      }
      if (pending.trim()) yield pending;
    } finally {
      if (!finished) {
        await reader.cancel?.().catch(() => {});
      }
      reader.releaseLock();
    }
    return;
  }
  if (typeof file?.text === 'function') {
    // Compatibility fallback for environments without File.stream().
    const text = await file.text();
    for (const entry of text.split(/\r?\n/)) if (entry.trim()) yield entry;
    return;
  }
  throw new TypeError('Tệp backup không hỗ trợ đọc dạng stream.');
}

async function* iterateVerifiedStreamRecords(file, { allowedSources = KNOWLEDGE_SOURCES } = {}) {
  if (Number.isFinite(file?.size) && file.size <= 0) {
    throw new Error('Tệp backup streaming rỗng hoặc không có dữ liệu.');
  }

  let header = null;
  let end = null;
  let chunkIndex = 0;
  let totalItems = 0;
  let chain = '0'.repeat(64);
  let sawAnyLine = false;

  for await (const rawLine of readLines(file)) {
    sawAnyLine = true;
    let item;
    try { item = JSON.parse(rawLine); }
    catch { throw new Error('Backup chứa dòng JSON không hợp lệ.'); }

    if (!header) {
      header = validateStreamBackupHeader(item);
      continue;
    }

    if (item.type === 'chunk') {
      if (end || item.index !== chunkIndex || !Array.isArray(item.records) ||
        item.count !== item.records.length || item.records.length < 1 ||
        item.records.length > 1000) {
        throw new Error('Cấu trúc chunk backup không hợp lệ.');
      }
      const payload = JSON.stringify(item.records);
      const checksum = await sha256Hex(payload, BACKUP_CRYPTO_ERROR);
      if (checksum !== item.checksum) throw new Error(`Checksum chunk ${chunkIndex} không khớp.`);
      chain = await sha256Hex(`${chain}:${chunkIndex}:${checksum}`, BACKUP_CRYPTO_ERROR);
      if (chain !== item.chain) throw new Error(`Chuỗi checksum chunk ${chunkIndex} không khớp.`);

      for (const rawRecord of item.records) {
        totalItems += 1;
        if (rawRecord?.backupType === 'knowledge-version' && header.version >= 2) {
          if (rawRecord.source !== 'version' || !isValidVersionRecord(rawRecord.version) ||
            rawRecord.id !== JSON.stringify([
              rawRecord.version.source,
              rawRecord.version.recordId,
              rawRecord.version.versionId,
            ])) {
            throw new Error('Backup chứa phiên bản kiến thức không hợp lệ.');
          }
          yield { type: 'version', rawRecord, version: rawRecord.version };
        } else if (rawRecord?.backupType === 'knowledge-review' && header.version >= 2) {
          if (rawRecord.source !== 'review' || !isValidReviewProposal(rawRecord.proposal) ||
            rawRecord.id !== rawRecord.proposal.proposalId) {
            throw new Error('Backup chứa đề xuất rà soát không hợp lệ.');
          }
          yield { type: 'review', rawRecord, proposal: rawRecord.proposal };
        } else {
          const source = rawRecord?.source;
          if (!KNOWLEDGE_SOURCES.includes(source)) throw new Error('Backup chứa nguồn kiến thức không hợp lệ.');
          if (!allowedSources.includes(source)) {
            throw new Error(`Backup chứa nguồn "${source}" không nằm trong danh sách thay thế.`);
          }
          yield { type: 'record', source, record: normalizeKnowledgeRecord(rawRecord, source) };
        }
      }
      chunkIndex += 1;
      continue;
    }

    if (item.type === 'end') {
      if (end) throw new Error('Backup chứa nhiều manifest kết thúc.');
      end = item;
      continue;
    }
    throw new Error('Backup chứa loại dòng không được hỗ trợ.');
  }

  if (!sawAnyLine) {
    throw new Error('Tệp backup streaming rỗng hoặc không có dữ liệu.');
  }
  if (!header || !end || end.chunks !== chunkIndex || end.records !== totalItems ||
    end.rootChecksum !== chain) {
    throw new Error('Manifest cuối backup không khớp; dữ liệu có thể bị thiếu hoặc bị sửa đổi.');
  }

  yield {
    type: 'complete',
    version: header.version,
    chunks: chunkIndex,
    records: totalItems,
    rootChecksum: chain,
  };
}

async function startStagedRestore(database, restoreId) {
  const now = new Date().toISOString();
  const receiving = database.transaction(KNOWLEDGE_METADATA_STORE, 'readwrite');
  const receivingDone = transactionResult(receiving);
  receiving.objectStore(KNOWLEDGE_METADATA_STORE).put({
    key: `restore:${restoreId}`,
    value: { restoreId, state: 'receiving', startedAt: now },
    updatedAt: now,
  });
  await receivingDone;
}

async function finalizeStagedRestore(database, restoreId, totalRecords, metadataValue) {
  const readTx = database.transaction(KNOWLEDGE_RESTORE_STAGING_STORE, 'readonly');
  const readDone = transactionResult(readTx);
  const stagedCount = await requestResult(
    readTx.objectStore(KNOWLEDGE_RESTORE_STAGING_STORE).index('restoreId')
      .count(IDBKeyRange.only(restoreId))
  );
  await readDone;
  if (stagedCount !== totalRecords) {
    throw new Error('Backup chứa bản ghi hoặc lịch sử bị trùng.');
  }

  const metaTx = database.transaction(KNOWLEDGE_METADATA_STORE, 'readwrite');
  const metaDone = transactionResult(metaTx);
  metaTx.objectStore(KNOWLEDGE_METADATA_STORE).put({
    key: `restore:${restoreId}`,
    value: { restoreId, state: 'staged', records: totalRecords, ...metadataValue },
    updatedAt: new Date().toISOString(),
  });
  await metaDone;
}

/**
 * @returns {Promise<{ restoreId: string, records: number, chunks: number, rootChecksum: string, state: 'staged' }>}
 */
export async function stageKnowledgeRestore(file, { batchSize = 250, onProgress } = {}) {
  if (!Number.isInteger(batchSize) || batchSize < 1 || batchSize > 1000) {
    throw new RangeError('batchSize phải nằm trong khoảng 1–1.000.');
  }
  const database = await openKnowledgeDatabase();
  const restoreId = createUniqueId('restore');
  let totalRecords = 0;
  let staged = [];
  let summary = null;
  let currentChunk = 0;

  await startStagedRestore(database, restoreId);
  onProgress?.({ stage: 'verify', processed: 0, total: 0, chunks: 0 });

  try {
    for await (const entry of iterateVerifiedStreamRecords(file)) {
      if (entry.type === 'complete') {
        summary = entry;
        break;
      }
      staged.push(entry.type === 'record' ? entry.record : entry.rawRecord);
      if (staged.length >= batchSize) {
        await putStagedBatch(database, restoreId, totalRecords, staged);
        totalRecords += staged.length;
        currentChunk += 1;
        staged = [];
        onProgress?.({ stage: 'stage', processed: totalRecords, total: 0, chunks: currentChunk });
      }
    }
    if (staged.length) {
      await putStagedBatch(database, restoreId, totalRecords, staged);
      totalRecords += staged.length;
      staged = [];
      onProgress?.({ stage: 'stage', processed: totalRecords, total: totalRecords, chunks: currentChunk });
    }

    await finalizeStagedRestore(database, restoreId, totalRecords, {
      version: summary.version,
      chunks: summary.chunks,
      rootChecksum: summary.rootChecksum,
    });
    return {
      restoreId,
      records: totalRecords,
      chunks: summary.chunks,
      rootChecksum: summary.rootChecksum,
      state: 'staged',
    };
  } catch (error) {
    await discardAfterRestoreFailure(restoreId, error);
  }
}

/**
 * @param {{ records: Record<string, unknown>[], history?: { versions?: Record<string, unknown>[], reviews?: Record<string, unknown>[] } }} snapshot
 * @param {{ batchSize?: number, onProgress?: (progress: { stage: string, processed: number, total: number }) => void }} [options]
 * @returns {Promise<{ restoreId: string, records: number, chunks: number, state: 'staged' }>}
 */
export async function stageKnowledgeRecordsRestore({
  records,
  history = {},
}, { batchSize = 250, onProgress } = {}) {
  if (!Array.isArray(records) || !Number.isInteger(batchSize) ||
    batchSize < 1 || batchSize > 1000) {
    throw new TypeError('Dữ liệu hoặc batchSize khôi phục không hợp lệ.');
  }
  const versions = history.versions ?? [];
  const reviews = history.reviews ?? [];
  if (!Array.isArray(versions) || !versions.every(isValidVersionRecord) ||
    !Array.isArray(reviews) || !reviews.every(isValidReviewProposal)) {
    throw new TypeError('Lịch sử kiến thức trong backup không hợp lệ.');
  }

  const expectedTotal = records.length + versions.length + reviews.length;
  const database = await openKnowledgeDatabase();
  const restoreId = createUniqueId('restore');
  await startStagedRestore(database, restoreId);
  onProgress?.({ stage: 'stage', processed: 0, total: expectedTotal });

  let totalRecords = 0;
  let batch = [];
  const stage = async (record) => {
    batch.push(record);
    if (batch.length < batchSize) return;
    await putStagedBatch(database, restoreId, totalRecords, batch);
    totalRecords += batch.length;
    batch = [];
    onProgress?.({ stage: 'stage', processed: totalRecords, total: expectedTotal });
  };

  try {
    for (const rawRecord of records) {
      if (!KNOWLEDGE_SOURCES.includes(rawRecord?.source)) {
        throw new Error('Backup chứa nguồn kiến thức không hợp lệ.');
      }
      await stage(normalizeKnowledgeRecord(rawRecord, rawRecord.source));
    }
    for (const version of versions) {
      await stage({
        source: 'version',
        id: JSON.stringify([version.source, version.recordId, version.versionId]),
        backupType: 'knowledge-version',
        version,
      });
    }
    for (const proposal of reviews) {
      await stage({
        source: 'review',
        id: proposal.proposalId,
        backupType: 'knowledge-review',
        proposal,
      });
    }
    if (batch.length) {
      await putStagedBatch(database, restoreId, totalRecords, batch);
      totalRecords += batch.length;
      batch = [];
    }

    const chunks = Math.ceil(totalRecords / batchSize);
    await finalizeStagedRestore(database, restoreId, totalRecords, { chunks });
    return {
      restoreId,
      records: totalRecords,
      chunks,
      state: 'staged',
    };
  } catch (error) {
    await discardAfterRestoreFailure(restoreId, error);
  }
}

async function deleteStagedRestoreRows(database, restoreId, batchSize = 1000) {
  let deleted = 0;
  let afterKey = null;
  while (true) {
    const transaction = database.transaction(KNOWLEDGE_RESTORE_STAGING_STORE, 'readwrite');
    const done = transactionResult(transaction);
    const store = transaction.objectStore(KNOWLEDGE_RESTORE_STAGING_STORE);
    const range = afterKey
      ? IDBKeyRange.bound(afterKey, [restoreId, '\uffff', '\uffff'], true, false)
      : IDBKeyRange.bound([restoreId, '', ''], [restoreId, '\uffff', '\uffff']);
    const request = store.getAllKeys(range, batchSize);
    let keys = [];
    request.onsuccess = () => {
      keys = request.result;
      for (const key of keys) store.delete(key);
    };
    await done;
    deleted += keys.length;
    if (keys.length < batchSize) break;
    afterKey = keys[keys.length - 1];
  }
  return deleted;
}

async function cleanupCommittedRestore(database, restoreId) {
  await deleteStagedRestoreRows(database, restoreId);
  const transaction = database.transaction(KNOWLEDGE_METADATA_STORE, 'readwrite');
  const done = transactionResult(transaction);
  transaction.objectStore(KNOWLEDGE_METADATA_STORE).delete('restore:cleanup:' + restoreId);
  await done;
}

export async function discardStagedKnowledgeRestore(restoreId) {
  if (typeof restoreId !== 'string' || !restoreId.startsWith('restore-')) return false;
  const database = await openKnowledgeDatabase();
  await deleteStagedRestoreRows(database, restoreId);
  const transaction = database.transaction(KNOWLEDGE_METADATA_STORE, 'readwrite');
  const done = transactionResult(transaction);
  transaction.objectStore(KNOWLEDGE_METADATA_STORE).delete('restore:' + restoreId);
  await done;
  return true;
}

async function readUnreplacedSourceBatch(database, source, afterId, limit = 200) {
  const transaction = database.transaction(KNOWLEDGE_STORE, 'readonly');
  const completed = transactionResult(transaction);
  const store = transaction.objectStore(KNOWLEDGE_STORE);
  const range = IDBKeyRange.bound(
    afterId === null ? [source, ''] : [source, afterId],
    [source, '\uffff'],
    afterId !== null,
    false,
  );
  const records = await requestResult(store.getAll(range, limit + 1));
  await completed;
  const hasMore = records.length > limit;
  const pageRecords = hasMore ? records.slice(0, limit) : records;
  return {
    records: pageRecords,
    nextCursor: hasMore ? pageRecords.at(-1)?.id ?? null : null,
    hasMore,
  };
}

async function preserveUnreplacedSourcesAndLocalHistory({
  database,
  repo,
  replaceSources,
  sourceCounts,
  pinnedGenerationId,
  pinnedPointerRevision,
}) {
  const bypassGenerationRouting = !pinnedGenerationId;
  const pinOpts = pinnedGenerationId
    ? { expectedGenerationId: pinnedGenerationId, expectedPointerRevision: pinnedPointerRevision }
    : { bypassGenerationRouting: true };
  const pinnedRepo = pinnedGenerationId
    ? new GenerationKnowledgeRepository(database, pinnedGenerationId, {
        metadataStore: KNOWLEDGE_METADATA_STORE,
        expectedPointerRevision: pinnedPointerRevision,
      })
    : null;

  let preservedRecords = 0;
  for (const source of KNOWLEDGE_SOURCES) {
    if (replaceSources.includes(source)) continue;
    let afterId = null;
    while (true) {
      const page = pinnedRepo
        ? await pinnedRepo.getPage({ source, afterId, limit: 200, approvedOnly: false })
        : await readUnreplacedSourceBatch(database, source, afterId, 200);
      if (page.records.length) {
        const res = await repo.putRecords(page.records, {
          source,
          conflictPolicy: 'skip',
          batchSize: Math.max(200, page.records.length),
        });
        preservedRecords += res.written;
        sourceCounts[source] = (sourceCounts[source] || 0) + res.written;
      }
      if (!page.hasMore) break;
      afterId = page.nextCursor;
    }
  }

  let preservedVersions = 0;
  let afterKey = null;
  while (true) {
    const page = await getKnowledgeVersionPage({ afterKey, limit: 500, ...pinOpts });
    if (page.records.length) {
      const res = await repo.putVersions(page.records, { ignoreConflicts: true });
      preservedVersions += res.written;
    }
    if (!page.hasMore) break;
    afterKey = page.nextCursor;
  }

  let preservedReviews = 0;
  let afterReviewId = null;
  while (true) {
    const page = await getKnowledgeReviewPage({ afterId: afterReviewId, limit: 500, ...pinOpts });
    if (page.records.length) {
      const res = await repo.putReviewProposals(page.records, { ignoreConflicts: true });
      preservedReviews += res.written;
    }
    if (!page.hasMore) break;
    afterReviewId = page.nextCursor;
  }

  return { preservedRecords, preservedVersions, preservedReviews, bypassGenerationRouting };
}

/**
 * Streaming restore directly into an isolated `'building'` generation without
 * staging double-copies or blocking active reads/writes until atomic pointer switch.
 *
 * @param {Blob | File} file
 * @param {{
 *   batchSize?: number,
 *   replaceSources?: ('bundled' | 'custom' | 'learned' | 'pack')[],
 *   retainCount?: number,
 *   dualWriteLegacy?: boolean,
 *   reason?: string,
 * }} [options]
 */
export async function restoreKnowledgeStreamToGeneration(file, {
  batchSize = 250,
  replaceSources = KNOWLEDGE_SOURCES,
  retainCount = 1,
  dualWriteLegacy = false,
  reason = 'streaming-restore',
} = {}) {
  if (!Number.isInteger(batchSize) || batchSize < 1 || batchSize > 1000) {
    throw new RangeError('batchSize phải nằm trong khoảng 1–1.000.');
  }
  if (!Array.isArray(replaceSources) ||
    replaceSources.some((source) => !KNOWLEDGE_SOURCES.includes(source)) ||
    new Set(replaceSources).size !== replaceSources.length) {
    throw new TypeError('Nguồn kiến thức cần thay thế không hợp lệ.');
  }
  if (!Number.isInteger(retainCount) || retainCount < 0 || retainCount > 10) {
    throw new RangeError('retainCount phải nằm trong khoảng 0–10.');
  }

  if (Number.isFinite(file?.size) && file.size > 0) {
    await checkStorageQuotaForBytes(file.size * 2, { safetyFactor: 1.0 });
  }

  const database = await openKnowledgeDatabase();
  const lifecycle = new GenerationLifecycleManager(database, {
    metadataStore: KNOWLEDGE_METADATA_STORE,
    batchSize: Math.min(batchSize, 500),
  });
  const [currentCutover, currentPointer] = await Promise.all([
    getGenerationCutoverConfig(database),
    lifecycle.getPointer(),
  ]);
  const pinnedGenerationId = currentCutover?.mode === 'generation' ? (currentPointer?.generationId || null) : null;
  const pinnedPointerRevision = pinnedGenerationId ? (currentPointer?.revision ?? null) : null;

  const generationId = createUniqueId('gen-restore');
  await lifecycle.createGeneration({
    generationId,
    parentGenerationId: pinnedGenerationId,
    reason,
  });
  const repo = new GenerationKnowledgeRepository(database, generationId, {
    metadataStore: KNOWLEDGE_METADATA_STORE,
  });

  let recordBatch = [];
  let versionBatch = [];
  let reviewBatch = [];
  let summary = null;
  let expectedRecordCount = 0;
  let expectedVersionCount = 0;
  let expectedReviewCount = 0;
  const expectedSourceCounts = Object.fromEntries(KNOWLEDGE_SOURCES.map((source) => [source, 0]));

  const flushBatches = async () => {
    if (recordBatch.length) {
      const currentBatch = recordBatch;
      recordBatch = [];
      const res = await repo.putRecords(currentBatch, {
        conflictPolicy: 'skip',
        respectVerified: false,
        batchSize: Math.max(batchSize, currentBatch.length),
      });
      if (res.skipped > 0) {
        throw new Error('Backup chứa bản ghi hoặc lịch sử bị trùng.');
      }
      expectedRecordCount += res.written;
    }
    if (versionBatch.length) {
      const currentBatch = versionBatch;
      versionBatch = [];
      const res = await repo.putVersions(currentBatch);
      if (res.skipped > 0) {
        throw new Error('Backup chứa bản ghi hoặc lịch sử bị trùng.');
      }
      expectedVersionCount += res.written;
    }
    if (reviewBatch.length) {
      const currentBatch = reviewBatch;
      reviewBatch = [];
      const res = await repo.putReviewProposals(currentBatch);
      if (res.skipped > 0) {
        throw new Error('Backup chứa bản ghi hoặc lịch sử bị trùng.');
      }
      expectedReviewCount += res.written;
    }
  };

  try {
    for await (const entry of iterateVerifiedStreamRecords(file, { allowedSources: replaceSources })) {
      if (entry.type === 'complete') {
        summary = entry;
        break;
      }
      if (entry.type === 'version') {
        versionBatch.push(entry.version);
      } else if (entry.type === 'review') {
        reviewBatch.push(entry.proposal);
      } else {
        expectedSourceCounts[entry.source] += 1;
        recordBatch.push(entry.record);
      }
      if (recordBatch.length + versionBatch.length + reviewBatch.length >= batchSize) {
        await flushBatches();
      }
    }

    await flushBatches();

    const preserved = await preserveUnreplacedSourcesAndLocalHistory({
      database,
      repo,
      replaceSources,
      sourceCounts: expectedSourceCounts,
      pinnedGenerationId,
      pinnedPointerRevision,
    });
    expectedRecordCount += preserved.preservedRecords;
    expectedVersionCount += preserved.preservedVersions;
    expectedReviewCount += preserved.preservedReviews;

    const ready = await lifecycle.markGenerationReady(generationId, {
      expectedRecordCount,
      expectedVersionCount,
      expectedReviewCount,
      sourceCounts: expectedSourceCounts,
    });

    const completedAt = new Date().toISOString();
    const pointer = await lifecycle.activateGeneration(generationId, {
      activatedAt: completedAt,
      cutover: { dualWriteLegacy, reason },
      extraMetadataPuts: [{
        key: 'restore:last-success',
        value: {
          restoreId: generationId,
          generationId,
          records: summary.records,
          generationRecords: ready.recordCount,
          completedAt,
        },
      }],
    });

    void lifecycle.cleanupOldGenerations({ retainCount }).catch(() => {
      // Retention sweep failures do not roll back an already-activated generation.
    });

    return {
      committed: true,
      generationId,
      pointerRevision: pointer.revision,
      records: ready.recordCount,
      versionCount: ready.versionCount,
      reviewCount: ready.reviewCount,
      chunks: summary.chunks,
      rootChecksum: summary.rootChecksum,
    };
  } catch (error) {
    await lifecycle.deleteGeneration(generationId).catch(() => {});
    throw error;
  }
}

async function commitStagedRestoreToGeneration(database, restoreId, {
  replaceSources = KNOWLEDGE_SOURCES,
  retainCount = 1,
  dualWriteLegacy = false,
} = {}) {
  const lifecycle = new GenerationLifecycleManager(database, {
    metadataStore: KNOWLEDGE_METADATA_STORE,
    batchSize: 500,
  });
  const [currentCutover, currentPointer] = await Promise.all([
    getGenerationCutoverConfig(database),
    lifecycle.getPointer(),
  ]);
  const pinnedGenerationId = currentCutover?.mode === 'generation' ? (currentPointer?.generationId || null) : null;
  const pinnedPointerRevision = pinnedGenerationId ? (currentPointer?.revision ?? null) : null;

  const readMeta = database.transaction([KNOWLEDGE_METADATA_STORE, KNOWLEDGE_RESTORE_STAGING_STORE], 'readonly');
  const readMetaDone = transactionResult(readMeta);
  const journalEntry = await requestResult(
    readMeta.objectStore(KNOWLEDGE_METADATA_STORE).get(`restore:${restoreId}`)
  );
  const journal = journalEntry?.value;
  if (!journal || journal.state !== 'staged') {
    await readMetaDone.catch(() => {});
    throw new Error('Phiên khôi phục staging không hợp lệ hoặc chưa sẵn sàng.');
  }
  const stagedCount = await requestResult(
    readMeta.objectStore(KNOWLEDGE_RESTORE_STAGING_STORE).index('restoreId').count(IDBKeyRange.only(restoreId))
  );
  await readMetaDone;
  if (stagedCount !== journal.records) {
    throw new Error('Số lượng bản ghi trong staging không khớp với manifest.');
  }

  const generationId = createUniqueId('gen-staged');
  await lifecycle.createGeneration({
    generationId,
    parentGenerationId: pinnedGenerationId,
    reason: 'staged-restore',
  });
  const repo = new GenerationKnowledgeRepository(database, generationId, {
    metadataStore: KNOWLEDGE_METADATA_STORE,
  });

  let expectedRecordCount = 0;
  let expectedVersionCount = 0;
  let expectedReviewCount = 0;
  const expectedSourceCounts = Object.fromEntries(KNOWLEDGE_SOURCES.map((source) => [source, 0]));

  try {
    let range = IDBKeyRange.bound([restoreId, '', ''], [restoreId, '\uffff', '\uffff']);
    while (true) {
      const tx = database.transaction(KNOWLEDGE_RESTORE_STAGING_STORE, 'readonly');
      const done = transactionResult(tx);
      const rows = await requestResult(tx.objectStore(KNOWLEDGE_RESTORE_STAGING_STORE).getAll(range, 500));
      await done;
      if (!rows.length) break;

      const records = [];
      const versions = [];
      const reviews = [];
      for (const row of rows) {
        const stagedRecord = row.record;
        if (stagedRecord.backupType === 'knowledge-version') {
          versions.push(stagedRecord.version);
        } else if (stagedRecord.backupType === 'knowledge-review') {
          reviews.push(stagedRecord.proposal);
        } else {
          if (!replaceSources.includes(stagedRecord.source)) {
            throw new Error(`Staging chứa nguồn "${stagedRecord.source}" không nằm trong danh sách thay thế.`);
          }
          expectedSourceCounts[stagedRecord.source] += 1;
          records.push(stagedRecord);
        }
      }

      if (records.length) {
        const res = await repo.putRecords(records, {
          conflictPolicy: 'skip',
          respectVerified: false,
          batchSize: Math.max(250, records.length),
        });
        if (res.skipped > 0) throw new Error('Staging chứa bản ghi bị trùng.');
        expectedRecordCount += res.written;
      }
      if (versions.length) {
        const res = await repo.putVersions(versions);
        if (res.skipped > 0) throw new Error('Staging chứa phiên bản bị trùng.');
        expectedVersionCount += res.written;
      }
      if (reviews.length) {
        const res = await repo.putReviewProposals(reviews);
        if (res.skipped > 0) throw new Error('Staging chứa đề xuất rà soát bị trùng.');
        expectedReviewCount += res.written;
      }

      const last = rows[rows.length - 1];
      range = IDBKeyRange.bound(
        [restoreId, last.source, last.id],
        [restoreId, '\uffff', '\uffff'],
        true,
        false
      );
    }

    const preserved = await preserveUnreplacedSourcesAndLocalHistory({
      database,
      repo,
      replaceSources,
      sourceCounts: expectedSourceCounts,
      pinnedGenerationId,
      pinnedPointerRevision,
    });
    expectedRecordCount += preserved.preservedRecords;
    expectedVersionCount += preserved.preservedVersions;
    expectedReviewCount += preserved.preservedReviews;

    const ready = await lifecycle.markGenerationReady(generationId, {
      expectedRecordCount,
      expectedVersionCount,
      expectedReviewCount,
      sourceCounts: expectedSourceCounts,
    });
    const completedAt = new Date().toISOString();
    const pointer = await lifecycle.activateGeneration(generationId, {
      activatedAt: completedAt,
      cutover: { dualWriteLegacy, reason: 'staged-restore' },
      extraMetadataPuts: [
        {
          key: 'restore:last-success',
          value: { restoreId, generationId, records: journal.records, completedAt },
        },
        {
          key: `restore:cleanup:${restoreId}`,
          value: { restoreId, state: 'cleanup', completedAt },
        },
      ],
      deleteMetadataKeys: [`restore:${restoreId}`],
    });

    void cleanupCommittedRestore(database, restoreId).catch(() => {});
    void lifecycle.cleanupOldGenerations({ retainCount }).catch(() => {});
    return {
      restoreId,
      committed: true,
      generationId,
      pointerRevision: pointer.revision,
      records: ready.recordCount,
    };
  } catch (error) {
    await lifecycle.deleteGeneration(generationId).catch(() => {});
    throw error;
  }
}

/**
 * @param {string} restoreId
 * @param {{ replaceSources?: ('bundled' | 'custom' | 'learned' | 'pack')[], strategy?: 'auto' | 'legacy' | 'generation', retainCount?: number, dualWriteLegacy?: boolean }} [options]
 */
export async function commitStagedKnowledgeRestore(restoreId, {
  replaceSources = KNOWLEDGE_SOURCES,
  strategy = 'auto',
  retainCount = 1,
  dualWriteLegacy = false,
} = {}) {
  if (typeof restoreId !== 'string' || !restoreId.startsWith('restore-')) {
    throw new TypeError('Mã phiên khôi phục không hợp lệ.');
  }
  if (!Array.isArray(replaceSources) ||
    replaceSources.some((source) => !KNOWLEDGE_SOURCES.includes(source)) ||
    new Set(replaceSources).size !== replaceSources.length) {
    throw new TypeError('Nguồn kiến thức cần thay thế không hợp lệ.');
  }
  const database = await openKnowledgeDatabase();
  const cutover = await getGenerationCutoverConfig(database);
  const useGeneration = strategy === 'generation' ||
    (strategy === 'auto' && cutover?.mode === 'generation');
  if (useGeneration) {
    return commitStagedRestoreToGeneration(database, restoreId, {
      replaceSources,
      retainCount,
      dualWriteLegacy,
    });
  }
  const transaction = createLegacyKnowledgeWriteTransaction(database, [
    KNOWLEDGE_STORE,
    KNOWLEDGE_VERSIONS_STORE,
    KNOWLEDGE_REVIEWS_STORE,
    KNOWLEDGE_RESTORE_STAGING_STORE,
    KNOWLEDGE_METADATA_STORE,
  ], {
    journalMutation: { op: 'commitRestore', restoreId, replaceSources },
  });
  const done = transactionResult(transaction);
  const knowledge = transaction.objectStore(KNOWLEDGE_STORE);
  const versions = transaction.objectStore(KNOWLEDGE_VERSIONS_STORE);
  const reviews = transaction.objectStore(KNOWLEDGE_REVIEWS_STORE);
  const staging = transaction.objectStore(KNOWLEDGE_RESTORE_STAGING_STORE);
  const metadata = transaction.objectStore(KNOWLEDGE_METADATA_STORE);
  const journalRequest = metadata.get(`restore:${restoreId}`);
  let abortRequested = false;
  const abortTransaction = () => {
    if (abortRequested) return;
    abortRequested = true;
    abortIdbTransactionSafely(transaction);
  };

  journalRequest.onsuccess = () => {
    const journal = journalRequest.result?.value;
    if (!journal || journal.state !== 'staged') {
      abortTransaction();
      return;
    }
    const countRequest = staging.index('restoreId').count(IDBKeyRange.only(restoreId));
    countRequest.onerror = abortTransaction;
    countRequest.onsuccess = () => {
      if (countRequest.result !== journal.records) {
        abortTransaction();
        return;
      }
      const restoreStagedRecords = () => {
        // Read staging rows in bounded pages instead of dispatching one cursor event
        // per record. The clear+insert still runs inside this single atomic transaction.
        const firstRange = IDBKeyRange.bound(
          [restoreId, '', ''],
          [restoreId, '\uffff', '\uffff']
        );
        const readNextBatch = (range) => {
          const batchRequest = staging.getAll(range, 1000);
          batchRequest.onerror = abortTransaction;
          batchRequest.onsuccess = () => {
            const rows = batchRequest.result;
            if (!rows.length) {
              const completedAt = new Date().toISOString();
              metadata.put({
                key: 'restore:last-success',
                value: { restoreId, records: journal.records, completedAt },
                updatedAt: completedAt,
              });
              // Persist cleanup intent so a crash after activation cannot orphan staging rows.
              metadata.put({
                key: 'restore:cleanup:' + restoreId,
                value: { restoreId, state: 'cleanup', completedAt },
                updatedAt: completedAt,
              });
              metadata.delete('restore:' + restoreId);
              return;
            }

            let pendingLookups = 0;
            let batchProcessed = false;
            const continueWhenReady = () => {
              if (batchProcessed && pendingLookups === 0) {
                const last = rows[rows.length - 1];
                readNextBatch(IDBKeyRange.bound(
                  [restoreId, last.source, last.id],
                  [restoreId, '\uffff', '\uffff'],
                  true,
                  false
                ));
              }
            };

            for (const stagedRow of rows) {
              const stagedRecord = stagedRow.record;
              if (stagedRecord.backupType === 'knowledge-version') {
                pendingLookups += 1;
                const version = stagedRecord.version;
                const request = versions.get([version.source, version.recordId, version.versionId]);
                request.onsuccess = () => {
                  if (!request.result) versions.add(version);
                  pendingLookups -= 1;
                  continueWhenReady();
                };
                request.onerror = abortTransaction;
              } else if (stagedRecord.backupType === 'knowledge-review') {
                pendingLookups += 1;
                const proposal = stagedRecord.proposal;
                const request = reviews.get(proposal.proposalId);
                request.onsuccess = () => {
                  if (!request.result) reviews.add(proposal);
                  pendingLookups -= 1;
                  continueWhenReady();
                };
                request.onerror = abortTransaction;
              } else {
                if (!replaceSources.includes(stagedRecord.source)) {
                  abortTransaction();
                  return;
                }
                knowledge.put(stagedRecord);
              }
            }
            batchProcessed = true;
            continueWhenReady();
          };
        };
        readNextBatch(firstRange);
      };
      const replacesEverySource = KNOWLEDGE_SOURCES.every((source) => replaceSources.includes(source));
      if (replacesEverySource) {
        // A single clear request avoids a million cursor-delete operations on full restore.
        knowledge.clear();
        restoreStagedRecords();
        return;
      }
      const clearSource = (sourceIndex) => {
        if (sourceIndex >= replaceSources.length) {
          restoreStagedRecords();
          return;
        }
        const clearRequest = knowledge.index('source')
          .openCursor(IDBKeyRange.only(replaceSources[sourceIndex]));
        clearRequest.onsuccess = () => {
          const cursor = clearRequest.result;
          if (!cursor) {
            clearSource(sourceIndex + 1);
            return;
          }
          cursor.delete();
          cursor.continue();
        };
        clearRequest.onerror = abortTransaction;
      };
      clearSource(0);
    };
  };
  journalRequest.onerror = abortTransaction;

  // Keep the visible clear+insert swap atomic. Staging cleanup is not part of activation.
  await done;
  void cleanupCommittedRestore(database, restoreId).catch(() => {
    // The durable cleanup marker is retried by cleanupIncompleteKnowledgeRestores.
  });
  return { restoreId, committed: true };
}

export async function getKnowledgeRestoreStatus(restoreId) {
  const database = await openKnowledgeDatabase();
  const transaction = database.transaction(KNOWLEDGE_METADATA_STORE, 'readonly');
  const done = transactionResult(transaction);
  const request = transaction.objectStore(KNOWLEDGE_METADATA_STORE).get(`restore:${restoreId}`);
  const result = await requestResult(request);
  await done;
  return result?.value || null;
}


export async function cleanupIncompleteKnowledgeRestores({ olderThanMs = 24 * 60 * 60 * 1000 } = {}) {
  if (!Number.isFinite(olderThanMs) || olderThanMs < 0) {
    throw new RangeError('olderThanMs phải là số không âm.');
  }
  const database = await openKnowledgeDatabase();
  const read = database.transaction(KNOWLEDGE_METADATA_STORE, 'readonly');
  const readDone = transactionResult(read);
  const all = await requestResult(read.objectStore(KNOWLEDGE_METADATA_STORE).getAll());
  await readDone;
  const cutoff = Date.now() - olderThanMs;
  const staleIds = new Set(all
    .map((entry) => entry.value)
    .filter((value) => value?.state === 'receiving' &&
      Date.parse(value.startedAt || '') < cutoff)
    .map((value) => value.restoreId)
    .filter(Boolean));
  const cleanupIds = new Set(all
    .map((entry) => entry.value)
    .filter((value) => value?.state === 'cleanup' && value?.restoreId)
    .map((value) => value.restoreId)
    .filter(Boolean));

  for (const restoreId of staleIds) {
    await deleteStagedRestoreRows(database, restoreId);
    const transaction = database.transaction(KNOWLEDGE_METADATA_STORE, 'readwrite');
    const done = transactionResult(transaction);
    transaction.objectStore(KNOWLEDGE_METADATA_STORE).delete('restore:' + restoreId);
    await done;
  }
  for (const restoreId of cleanupIds) {
    await cleanupCommittedRestore(database, restoreId);
  }

  let cleanedGenerations = 0;
  if (database.objectStoreNames.contains(GENERATION_STORE_NAMES.manifests)) {
    const lifecycle = new GenerationLifecycleManager(database, { metadataStore: KNOWLEDGE_METADATA_STORE });
    const [pointer, manifests] = await Promise.all([
      lifecycle.getPointer(),
      lifecycle.listGenerations(),
    ]);
    const dualWriteEntry = all.find((entry) => entry.key === LEGACY_KNOWLEDGE_DUAL_WRITE_KEY)?.value;
    const manifestMap = new Map(manifests.map((m) => [m.generationId, m]));
    const activeId = pointer?.generationId || null;
    const dualWriteTarget = dualWriteEntry?.generationId || null;
    const dualWriteManifest = dualWriteTarget ? manifestMap.get(dualWriteTarget) : null;
    const dualWriteStale = Boolean(
      dualWriteEntry?.active && (
        !dualWriteTarget ||
        !dualWriteManifest ||
        dualWriteManifest.state === 'deleting' ||
        (dualWriteTarget !== activeId && Date.parse(dualWriteEntry.startedAt || dualWriteManifest.createdAt || '') < cutoff)
      )
    );
    if (dualWriteStale) {
      const clearDwTx = database.transaction(KNOWLEDGE_METADATA_STORE, 'readwrite');
      const clearDwDone = transactionResult(clearDwTx);
      clearDwTx.objectStore(KNOWLEDGE_METADATA_STORE).delete(LEGACY_KNOWLEDGE_DUAL_WRITE_KEY);
      if (dualWriteTarget) {
        clearDwTx.objectStore(KNOWLEDGE_METADATA_STORE).delete(`${GENERATION_MIGRATION_PREFIX}${dualWriteTarget}`);
      }
      await clearDwDone;
    }
    const activeDualWriteId = dualWriteEntry?.active && !dualWriteStale ? dualWriteEntry.generationId : null;

    const genCleanupIds = new Set(all
      .filter((entry) => typeof entry.key === 'string' && entry.key.startsWith(GENERATION_CLEANUP_PREFIX))
      .map((entry) => entry.value?.generationId || entry.key.slice(GENERATION_CLEANUP_PREFIX.length))
      .filter(Boolean));

    const staleRestoreGenIds = manifests
      .filter((m) =>
        m.generationId !== activeId &&
        m.generationId !== activeDualWriteId &&
        (
          m.state === 'deleting' ||
          (['building', 'validating'].includes(m.state) &&
            ['streaming-restore', 'staged-restore', 'dual-write-migration'].includes(m.reason) &&
            Date.parse(m.createdAt || '') < cutoff)
        ))
      .map((m) => m.generationId);

    const targets = new Set([...genCleanupIds, ...staleRestoreGenIds]);
    for (const genId of targets) {
      if (genId === activeId || genId === activeDualWriteId) continue;
      if (manifestMap.has(genId)) {
        const deleted = await lifecycle.deleteGeneration(genId).catch(() => false);
        if (deleted) cleanedGenerations += 1;
      } else if (genCleanupIds.has(genId)) {
        const tx = database.transaction(KNOWLEDGE_METADATA_STORE, 'readwrite');
        const done = transactionResult(tx);
        tx.objectStore(KNOWLEDGE_METADATA_STORE).delete(`${GENERATION_CLEANUP_PREFIX}${genId}`);
        await done;
        cleanedGenerations += 1;
      }
    }
  }

  return staleIds.size + cleanupIds.size + cleanedGenerations;
}
