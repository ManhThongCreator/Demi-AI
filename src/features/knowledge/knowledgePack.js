import {
  deleteKnowledgeRecords,
  getKnowledgeMetadata,
  getKnowledgeRecordsByIds,
  putKnowledgeRecords,
  replaceKnowledgePack,
  setKnowledgeMetadata,
} from '../../infrastructure/database/knowledgeDatabase.js';
import {
  getAllCustomKnowledge,
  getAllLearnedKnowledge,
  replaceAllCustomKnowledge,
  replaceAllLearnedKnowledge,
} from '../../infrastructure/database/repositories.js';
import {
  createKnowledgeExportReportAsync,
  downloadJsonFileAsync,
  getKnowledgeOverrides,
  parseKnowledgeFile,
  resolveKnowledgeExportConflicts,
  saveFileImportBookmark,
} from '../../utils/chatStorage.js';
import {
  assertValidUploadFile,
  formatErrorMessage,
  formatLocaleCount,
  getRecordDisplayQuestion,
  isSkipConflictResolution,
  makeCompositeKey,
  normalizeRecordVerification,
  normalizeText,
  pickRecordVerification,
  readFileUtf8Text,
  stampVerifiedRecord,
  yieldToMainThread,
} from '../../utils/textNormalization.js';
import { sha256Hex } from '../../infrastructure/database/legacyKnowledgeWriteBarrier.js';
export { sha256Hex };

const EXPORT_RESOLUTIONS_METADATA_KEY = 'knowledge-export-resolutions-v1';

const KNOWLEDGE_RESOLUTION_SCHEMA_VERSION = 1;
const RESOLUTION_ACTIONS = ['replace', 'keep_separate', 'keep_existing', 'skip'];

function normalizeResolutionRecord(item) {
  const rawAction = item?.action === 'keep_learned' ? 'replace' : (item?.action || 'replace');
  const record = {
    action: rawAction,
    recordId: item.recordId,
    ...(typeof item.learnedId === 'string' && item.learnedId.trim() ? { learnedId: item.learnedId.trim() } : {}),
    question: item.question,
    ...(typeof item.previousQuestion === 'string' && item.previousQuestion.trim()
      ? { previousQuestion: item.previousQuestion.trim() }
      : {}),
    previousAnswer: item.previousAnswer,
    selectedAnswer: item.selectedAnswer ?? null,
    ...(item.deleteOld ? { deleteOld: true } : {}),
    ...(typeof item.deletedRecordId === 'string' && item.deletedRecordId.trim()
      ? { deletedRecordId: item.deletedRecordId.trim() }
      : {}),
  };
  return record;
}

function buildExportVerificationOptions(baseData, entries) {
  const baseIds = new Set(
    Array.isArray(baseData?.qaData)
      ? baseData.qaData.map((item) => item?.id).filter((id) => typeof id === 'string' && id.trim())
      : [],
  );
  const learnedIds = new Set(
    Array.isArray(entries)
      ? entries.map((item) => item?.id).filter((id) => typeof id === 'string' && id.trim())
      : [],
  );
  return { baseIds, learnedIds };
}

function stampExportedEntry(entry, resolutionActionById, baseIds, learnedIds) {
  if (!entry || typeof entry !== 'object') return entry;
  const { verified, conflictResolution } = normalizeRecordVerification(entry);
  if (verified && conflictResolution) {
    return entry.verified === true && entry.conflictResolution === conflictResolution
      ? entry
      : stampVerifiedRecord(entry, conflictResolution);
  }

  const id = typeof entry.id === 'string' ? entry.id.trim() : '';
  const resolvedAction = id ? resolutionActionById.get(id) : null;
  if (resolvedAction) {
    return stampVerifiedRecord(entry, resolvedAction);
  }
  if (learnedIds?.has(id)) {
    return stampVerifiedRecord(entry, conflictResolution || 'replace');
  }
  if (baseIds?.has(id)) {
    return stampVerifiedRecord(entry, conflictResolution || 'keep_existing');
  }
  return stampVerifiedRecord(entry, conflictResolution || 'replace');
}

async function stampExportedQaDataAsync(
  qaData,
  resolutions = [],
  { baseIds = null, learnedIds = null, chunkSize = 2000 } = {},
) {
  const resolutionActionById = new Map();
  if (Array.isArray(resolutions)) {
    for (const item of resolutions) {
      if (item && typeof item.recordId === 'string' && item.recordId.trim() && item.action) {
        resolutionActionById.set(item.recordId.trim(), item.action);
      }
    }
  }

  const stamped = new Array(qaData.length);
  for (let index = 0; index < qaData.length; index += 1) {
    stamped[index] = stampExportedEntry(qaData[index], resolutionActionById, baseIds, learnedIds);
    if ((index + 1) % chunkSize === 0 && index + 1 < qaData.length) {
      await yieldToMainThread();
    }
  }
  return stamped;
}

/**
 * @param {Record<string, any>} data
 * @param {Array<Record<string, any>>} [resolutions]
 * @param {{ baseIds?: Set<string> | null, learnedIds?: Set<string> | null }} [options]
 */
export async function createVerifiedKnowledgeExport(data, resolutions = [], options = {}) {
  const stampedQaData = Array.isArray(data?.qaData)
    ? await stampExportedQaDataAsync(data.qaData, resolutions, options)
    : data?.qaData;
  const output = { ...data, qaData: stampedQaData };
  delete output.demiResolution;
  if (!Array.isArray(resolutions) || resolutions.length === 0) return output;
  const records = resolutions.map(normalizeResolutionRecord);
  const payload = JSON.stringify({ qaData: output.qaData, resolutions: records });
  const checksum = await sha256Hex(payload);
  return {
    ...output,
    demiResolution: {
      schemaVersion: KNOWLEDGE_RESOLUTION_SCHEMA_VERSION,
      algorithm: 'SHA-256',
      checksum,
      resolutions: records,
    },
  };
}

/**
 * @param {Record<string, any>} baseData
 * @param {Array<Record<string, any>>} entries
 * @param {Record<string, any>} [options]
 */
export async function prepareVerifiedExportReport(baseData, entries, options = {}) {
  const report = await createKnowledgeExportReportAsync(baseData, entries, options);
  let verifiedData = null;
  if (!report.conflicts.length) {
    options.onProgress?.({ stage: 'sign', processed: entries.length, total: entries.length });
    verifiedData = await createVerifiedKnowledgeExport(
      report.data,
      report.resolutions,
      buildExportVerificationOptions(baseData, entries),
    );
  }
  return { report, verifiedData };
}

/**
 * @param {Record<string, any>} baseData
 * @param {Array<Record<string, any>>} entries
 * @param {Array<string | Record<string, any>>} choices
 * @param {Record<string, any> | null} [precomputedReport]
 * @param {((progress: Record<string, any>) => void) | null} [onProgress]
 */
export async function resolveVerifiedExportReport(
  baseData,
  entries,
  choices,
  precomputedReport = null,
  onProgress = null,
) {
  const total = Array.isArray(entries) ? entries.length : 0;
  onProgress?.({ stage: 'resolve', processed: 0, total });
  const report = resolveKnowledgeExportConflicts(baseData, entries, choices, precomputedReport);
  let verifiedData = null;
  if (!report.conflicts.length) {
    onProgress?.({ stage: 'sign', processed: total, total });
    verifiedData = await createVerifiedKnowledgeExport(
      report.data,
      report.resolutions,
      buildExportVerificationOptions(baseData, entries),
    );
  }
  return { report, verifiedData };
}

export async function verifyKnowledgeExportResolution(data) {
  const manifest = data?.demiResolution;
  if (manifest === undefined) return { verified: false, legacy: true, resolutions: [] };
  if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest) ||
    manifest.schemaVersion !== KNOWLEDGE_RESOLUTION_SCHEMA_VERSION ||
    manifest.algorithm !== 'SHA-256' ||
    !/^[a-f0-9]{64}$/i.test(manifest.checksum || '') ||
    !Array.isArray(manifest.resolutions) || manifest.resolutions.length > 100000) {
    throw new Error('Thông tin xác minh quyết định xung đột trong demi-knowledge.json không hợp lệ.');
  }
  if (!Array.isArray(data?.qaData)) {
    throw new Error('Dữ liệu qaData không hợp lệ để xác minh chữ ký SHA-256.');
  }
  const ids = new Map(data.qaData.map((entry) => [entry.id, entry]));
  const deletedRecordIds = new Set(
    manifest.resolutions
      .filter((entry) => entry && entry.action !== 'skip' && entry.deleteOld &&
        typeof entry.deletedRecordId === 'string' && entry.deletedRecordId.trim())
      .map((entry) => entry.deletedRecordId)
  );
  const finalResolutionByRecordId = new Map();
  for (const item of manifest.resolutions) {
    if (!item || !RESOLUTION_ACTIONS.includes(item.action) ||
      typeof item.recordId !== 'string' || !item.recordId.trim() ||
      typeof item.question !== 'string' || !item.question.trim() ||
      typeof item.previousAnswer !== 'string' ||
      (item.learnedId !== undefined && (typeof item.learnedId !== 'string' || !item.learnedId.trim())) ||
      (item.previousQuestion !== undefined && (typeof item.previousQuestion !== 'string' || !item.previousQuestion.trim())) ||
      (item.deleteOld !== undefined && item.deleteOld !== true) ||
      (item.deletedRecordId !== undefined && (typeof item.deletedRecordId !== 'string' || !item.deletedRecordId.trim())) ||
      (item.action === 'skip'
        ? (item.selectedAnswer !== null || Boolean(item.deleteOld) || Boolean(item.deletedRecordId))
        : (typeof item.selectedAnswer !== 'string' || !item.selectedAnswer.trim()))) {
      throw new Error('Bản ghi xác minh xung đột bị sai cấu trúc.');
    }
    if (item.action !== 'skip') {
      if (deletedRecordIds.has(item.recordId)) {
        if (ids.has(item.recordId)) {
          throw new Error('Bản ghi cũ được đánh dấu xóa vẫn tồn tại trong tệp; tệp có thể đã bị sửa hoặc hỏng.');
        }
        finalResolutionByRecordId.delete(item.recordId);
      } else {
        finalResolutionByRecordId.set(item.recordId, item);
      }
      if (item.deletedRecordId && item.deletedRecordId !== item.recordId && ids.has(item.deletedRecordId)) {
        throw new Error('Bản ghi cũ được đánh dấu xóa vẫn tồn tại trong tệp; tệp có thể đã bị sửa hoặc hỏng.');
      }
    }
  }
  for (const [recordId, item] of finalResolutionByRecordId.entries()) {
    const selected = ids.get(recordId);
    if (!selected || selected.answer !== item.selectedAnswer) {
      throw new Error('Câu trả lời đã chọn không khớp dữ liệu trong tệp; tệp có thể đã bị sửa hoặc hỏng.');
    }
  }
  const payload = JSON.stringify({ qaData: data.qaData, resolutions: manifest.resolutions });
  const actual = await sha256Hex(payload);
  if (actual.toLowerCase() !== manifest.checksum.toLowerCase()) {
    throw new Error('Checksum SHA-256 của quyết định xung đột không khớp; từ chối nhập tệp.');
  }
  return { verified: true, legacy: false, resolutions: manifest.resolutions };
}

export const KNOWLEDGE_PACK_SCHEMA_VERSION = 1;
export const MAX_KNOWLEDGE_PACK_BYTES = 32 * 1024 * 1024;
const MAX_KNOWLEDGE_PACK_RECORDS = 20000;

function validateManifest(manifest) {
  if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest)) {
    throw new Error('Manifest gói kiến thức không hợp lệ.');
  }
  if (manifest.schemaVersion !== KNOWLEDGE_PACK_SCHEMA_VERSION) {
    throw new Error('Phiên bản schema của gói kiến thức không được hỗ trợ.');
  }
  if (typeof manifest.packId !== 'string' ||
    !/^[a-z0-9][a-z0-9._-]{1,100}$/i.test(manifest.packId)) {
    throw new Error('Manifest thiếu packId hợp lệ.');
  }
  if (!Number.isInteger(manifest.recordCount) ||
    manifest.recordCount < 1 ||
    manifest.recordCount > MAX_KNOWLEDGE_PACK_RECORDS) {
    throw new Error(`Số bản ghi trong gói phải từ 1 đến ${MAX_KNOWLEDGE_PACK_RECORDS}.`);
  }
  if (manifest.format !== 'jsonl') {
    throw new Error('Định dạng gói hiện chỉ hỗ trợ JSONL.');
  }
  if (typeof manifest.sha256 !== 'string' || !/^[a-f0-9]{64}$/i.test(manifest.sha256)) {
    throw new Error('Manifest cần checksum SHA-256 hợp lệ.');
  }
  if (typeof manifest.locale !== 'string' || !manifest.locale.trim()) {
    throw new Error('Manifest cần khai báo locale.');
  }
  if (typeof manifest.categoryId !== 'string' || !manifest.categoryId.trim()) {
    throw new Error('Manifest cần khai báo categoryId.');
  }
  return manifest;
}


export function parseKnowledgePackJsonl(text, manifest) {
  validateManifest(manifest);
  if (typeof text !== 'string') throw new TypeError('Nội dung gói phải là văn bản.');

  const records = [];
  const ids = new Set();
  const fingerprints = new Set();
  let cursor = 0;
  let lineIndex = 0;
  while (cursor <= text.length) {
    const nextNewline = text.indexOf('\n', cursor);
    const lineEnd = nextNewline === -1 ? text.length : nextNewline;
    const rawSlice = lineEnd > cursor && text.charCodeAt(lineEnd - 1) === 13
      ? text.slice(cursor, lineEnd - 1)
      : text.slice(cursor, lineEnd);
    const line = rawSlice.trim();
    const index = lineIndex;
    lineIndex += 1;
    cursor = nextNewline === -1 ? text.length + 1 : nextNewline + 1;
    if (!line) continue;
    let record;
    try {
      record = JSON.parse(line);
    } catch {
      throw new Error(`Dòng JSONL số ${index + 1} không hợp lệ.`);
    }
    if (!record || typeof record !== 'object' || Array.isArray(record)) {
      throw new Error(`Dòng JSONL số ${index + 1} phải là một object.`);
    }
    const id = typeof record.id === 'string' ? record.id.trim() : '';
    const title = typeof record.title === 'string' ? record.title.trim() :
      (typeof record.question === 'string' ? record.question.trim() : '');
    const content = typeof record.content === 'string' ? record.content.trim() :
      (typeof record.answer === 'string' ? record.answer.trim() : '');
    const maxRawIdLength = 159 - manifest.packId.length;
    if (!id || id.length > maxRawIdLength || ids.has(id) || !title || !content) {
      throw new Error(`Bản ghi dòng ${index + 1} thiếu ID/tiêu đề/nội dung hoặc có ID trùng.`);
    }

    const fingerprint = `${normalizeText(title)}\n${normalizeText(content)}`;
    if (fingerprints.has(fingerprint)) {
      throw new Error(`Bản ghi dòng ${index + 1} trùng nội dung đã chuẩn hóa.`);
    }

    const provenance = record.provenance;
    const validProvenance = provenance && typeof provenance === 'object' &&
      ['official', 'publication', 'documentation', 'authored', 'expert_review'].includes(provenance.type) &&
      typeof provenance.reference === 'string' && provenance.reference.trim() &&
      typeof provenance.license === 'string' && provenance.license.trim();
    if (!validProvenance) {
      throw new Error(`Bản ghi dòng ${index + 1} thiếu nguồn gốc hoặc giấy phép hợp lệ.`);
    }
    if (record.status !== 'published' ||
      !['curated', 'source_verified'].includes(record.trustLevel)) {
      throw new Error(`Bản ghi dòng ${index + 1} chưa được kiểm duyệt hoặc xác minh.`);
    }

    ids.add(id);
    fingerprints.add(fingerprint);
    records.push({
      ...record,
      locale: record.locale || manifest.locale,
      categoryId: record.categoryId || manifest.categoryId,
    });
    if (records.length > manifest.recordCount) {
      throw new Error('Gói chứa nhiều bản ghi hơn manifest đã khai báo.');
    }
  }

  if (records.length !== manifest.recordCount) {
    throw new Error(`Manifest khai báo ${manifest.recordCount} bản ghi nhưng tệp có ${records.length}.`);
  }
  return records;
}

export async function installKnowledgePack({ manifest, file }) {
  validateManifest(manifest);
  if (!file || typeof file.arrayBuffer !== 'function' || !Number.isFinite(file.size)) {
    throw new TypeError('Cần chọn tệp gói kiến thức hợp lệ.');
  }
  if (file.size <= 0) {
    throw new Error('Tệp gói kiến thức rỗng hoặc không có dữ liệu.');
  }
  if (file.size > MAX_KNOWLEDGE_PACK_BYTES) {
    throw new Error(`Gói vượt giới hạn ${MAX_KNOWLEDGE_PACK_BYTES / 1024 / 1024} MB.`);
  }

  const buffer = await file.arrayBuffer();
  const actualChecksum = await sha256Hex(buffer);
  if (actualChecksum.toLowerCase() !== manifest.sha256.toLowerCase()) {
    throw new Error('Checksum SHA-256 không khớp. Gói có thể đã hỏng hoặc bị thay đổi.');
  }

  let text;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(buffer);
  } catch {
    throw new Error('Tệp JSONL không phải UTF-8 hợp lệ.');
  }
  const records = parseKnowledgePackJsonl(text, manifest);
  const result = await replaceKnowledgePack(manifest.packId, records);
  return {
    ...result,
    checksum: actualChecksum,
    locale: manifest.locale,
    categoryId: manifest.categoryId,
    version: typeof manifest.version === 'string' ? manifest.version : '1',
  };
}

function resolutionPairKey(question, answer) {
  return makeCompositeKey(normalizeText(question || ''), normalizeText(answer || ''));
}

function collectStoreDeletionsFromResolutions(
  resolutions = [],
  { includePromoted = false, isImport = false } = {},
) {
  const learnedIdsToDelete = new Set();
  const learnedPairsToDelete = new Set();
  const customIdsToDelete = new Set();
  const bundledIdsToDelete = new Set();
  const replacedRecordIds = new Set();
  const rememberedKeepExisting = [];

  const queueLearnedDeletion = (question, id, answer) => {
    if (!answer) return;
    if (id) {
      learnedIdsToDelete.add(makeCompositeKey(id, normalizeText(answer)));
    }
    learnedPairsToDelete.add(resolutionPairKey(question, answer));
  };

  for (const item of resolutions) {
    if (!item || item.action === 'skip') continue;
    const shouldRemovePromoted = includePromoted &&
      (item.action === 'replace' || item.action === 'keep_separate');
    const shouldRemoveByUser = Boolean(item.deleteOld);

    if (item.action === 'replace' && (shouldRemovePromoted || shouldRemoveByUser)) {
      queueLearnedDeletion(item.question, item.learnedId, item.selectedAnswer);
      if (shouldRemoveByUser) {
        if (item.previousAnswer) {
          learnedPairsToDelete.add(resolutionPairKey(item.question, item.previousAnswer));
          if (item.previousQuestion) {
            learnedPairsToDelete.add(resolutionPairKey(item.previousQuestion, item.previousAnswer));
          }
          if (item.recordId) {
            learnedIdsToDelete.add(makeCompositeKey(item.recordId, normalizeText(item.previousAnswer)));
          }
          if (item.learnedId) {
            learnedIdsToDelete.add(makeCompositeKey(item.learnedId, normalizeText(item.previousAnswer)));
          }
        }
        if (item.recordId) {
          bundledIdsToDelete.add(item.recordId);
          replacedRecordIds.add(item.recordId);
        }
        if (item.learnedId && item.learnedId !== item.recordId) {
          customIdsToDelete.add(item.learnedId);
        }
        if (!isImport && item.recordId) {
          customIdsToDelete.add(item.recordId);
        }
      }
    } else if (item.action === 'keep_separate') {
      if (shouldRemovePromoted || shouldRemoveByUser) {
        queueLearnedDeletion(item.question, item.learnedId, item.selectedAnswer);
      }
      if (shouldRemoveByUser && item.deletedRecordId) {
        customIdsToDelete.add(item.deletedRecordId);
        bundledIdsToDelete.add(item.deletedRecordId);
        queueLearnedDeletion(item.question, item.deletedRecordId, item.previousAnswer);
      }
    } else if (item.action === 'keep_existing') {
      if (shouldRemoveByUser) {
        queueLearnedDeletion(item.question, item.learnedId, item.previousAnswer);
      } else if (item.previousAnswer && item.selectedAnswer) {
        rememberedKeepExisting.push({
          recordId: item.recordId,
          question: item.question,
          learnedAnswer: item.previousAnswer,
          existingAnswer: item.selectedAnswer,
        });
      }
    }
  }

  return {
    learnedIdsToDelete,
    learnedPairsToDelete,
    customIdsToDelete,
    bundledIdsToDelete,
    replacedRecordIds,
    rememberedKeepExisting,
  };
}

function filterRemainingLearnedEntries(entries, { learnedIdsToDelete, learnedPairsToDelete }) {
  if (!learnedIdsToDelete.size && !learnedPairsToDelete.size) return entries;
  return entries.filter((entry) => {
    const normalizedAnswer = normalizeText(entry.answer || '');
    const idKey = entry.id ? makeCompositeKey(entry.id, normalizedAnswer) : '';
    const pairKey = resolutionPairKey(entry.question || '', entry.answer || '');
    return !(idKey && learnedIdsToDelete.has(idKey)) && !learnedPairsToDelete.has(pairKey);
  });
}

async function loadRememberedKeepExisting() {
  try {
    const stored = await getKnowledgeMetadata(EXPORT_RESOLUTIONS_METADATA_KEY);
    return Array.isArray(stored?.keepExisting) ? stored.keepExisting : [];
  } catch {
    return [];
  }
}

async function mergeRememberedKeepExisting(entries) {
  if (!entries.length) return;
  try {
    const existing = await loadRememberedKeepExisting();
    const byKey = new Map(existing.map((item) => [
      `${item.recordId}::${resolutionPairKey(item.question, item.learnedAnswer)}`,
      item,
    ]));
    for (const item of entries) {
      byKey.set(`${item.recordId}::${resolutionPairKey(item.question, item.learnedAnswer)}`, item);
    }
    await setKnowledgeMetadata(EXPORT_RESOLUTIONS_METADATA_KEY, {
      keepExisting: [...byKey.values()].slice(-500),
      updatedAt: new Date().toISOString(),
    });
  } catch {
    // Metadata persistence is best-effort when running without an initialized DB.
  }
}

/**
 * @param {{
 *   knowledgeData: { qaData: Record<string, unknown>[] },
 *   baseDataSignature?: string,
 *   searchClientRef: { current: Record<string, unknown> | null },
 *   indexReadyRef: { current: boolean },
 *   setIsDataLoading: (loading: boolean) => void,
 *   setExportReview: (review: Record<string, unknown> | null) => void,
 *   setShowLearningManager: (open: boolean) => void,
 *   appendBotReply: (message: string) => void,
 *   refreshLearnedKnowledge?: () => Promise<unknown>,
 *   setExportProgress?: (progress: Record<string, unknown> | null) => void,
 *   setPendingExportConfirm?: (pending: Record<string, unknown> | null) => void,
 * }} options
 */
export function createKnowledgeController({
  knowledgeData,
  searchClientRef,
  indexReadyRef,
  setIsDataLoading,
  setExportReview,
  setShowLearningManager,
  appendBotReply,
  refreshLearnedKnowledge,
  setExportProgress,
  setPendingExportConfirm,
}) {
  let exportAbortController = null;
  let lastExportContext = null;
  let reviewSessionSeq = 0;
  let isExportActionBusy = false;
  let isImporting = false;

  const applyResolutionMutations = async (resolutions, {
    importedEntries = null,
    exportedEntries = null,
    includePromoted = false,
  } = {}) => {
    const isImport = importedEntries !== null;
    const {
      learnedIdsToDelete,
      learnedPairsToDelete,
      customIdsToDelete,
      bundledIdsToDelete,
      replacedRecordIds,
      rememberedKeepExisting,
    } = collectStoreDeletionsFromResolutions(resolutions, { includePromoted, isImport });

    const [previousCustomEntries, previousLearnedEntries] = await Promise.all([
      getAllCustomKnowledge(),
      getAllLearnedKnowledge(),
    ]);

    let nextCustomEntries;
    if (isImport) {
      const previousCustomById = new Map(previousCustomEntries.map((entry) => [entry.id, entry]));
      nextCustomEntries = [];
      for (const entry of getKnowledgeOverrides(knowledgeData.qaData, importedEntries, {
        skipValidation: true,
      })) {
        if (customIdsToDelete.has(entry.id)) continue;
        if (
          entry?.verified === true &&
          isSkipConflictResolution(entry.conflictResolution) &&
          previousCustomById.has(entry.id)
        ) {
          nextCustomEntries.push(previousCustomById.get(entry.id));
        } else {
          nextCustomEntries.push(entry);
        }
      }
    } else {
      nextCustomEntries = previousCustomEntries.filter((entry) => !customIdsToDelete.has(entry.id));
    }

    let customReplacedCount = 0;
    if (!isImport && replacedRecordIds.size > 0 && Array.isArray(exportedEntries)) {
      const exportedById = new Map(exportedEntries.map((entry) => [entry.id, entry]));
      const resolutionByRecordId = new Map(
        resolutions
          .filter((item) => item?.action === 'replace' && item.deleteOld && item.recordId)
          .map((item) => [item.recordId, item])
      );
      const upsertedCustom = new Map(nextCustomEntries.map((entry) => [entry.id, entry]));
      for (const recordId of replacedRecordIds) {
        const exportedEntry = exportedById.get(recordId);
        const resolution = resolutionByRecordId.get(recordId);
        if (!exportedEntry) continue;
        upsertedCustom.set(recordId, {
          id: exportedEntry.id,
          question: resolution?.question || getRecordDisplayQuestion(exportedEntry),
          keywords: exportedEntry.keywords || [],
          answer: exportedEntry.answer,
          ...pickRecordVerification(exportedEntry),
        });
        customReplacedCount += 1;
      }
      nextCustomEntries = [...upsertedCustom.values()];
    }

    const resolutionActionByLearnedId = new Map();
    if (!isImport && Array.isArray(resolutions)) {
      for (const item of resolutions) {
        if (item?.learnedId && item.action) {
          resolutionActionByLearnedId.set(item.learnedId, item.action);
        }
      }
    }

    let learnedVerificationUpdated = false;
    const nextLearnedEntries = filterRemainingLearnedEntries(previousLearnedEntries, {
      learnedIdsToDelete,
      learnedPairsToDelete,
    }).map((entry) => {
      const action = entry?.id ? resolutionActionByLearnedId.get(entry.id) : null;
      if (!action) return entry;
      if (entry.verified === true && entry.conflictResolution === action) return entry;
      learnedVerificationUpdated = true;
      return stampVerifiedRecord(entry, action);
    });

    const deletedBundledIds = [...bundledIdsToDelete];
    const previousBundledDeleted = deletedBundledIds.length
      ? await getKnowledgeRecordsByIds(deletedBundledIds, { source: 'bundled' }).catch(() => [])
      : [];

    const customChanged = importedEntries !== null ||
      customReplacedCount > 0 ||
      nextCustomEntries.length !== previousCustomEntries.length;
    const learnedChanged = learnedVerificationUpdated ||
      nextLearnedEntries.length !== previousLearnedEntries.length;

    let customWritten = false;
    let bundledAttempted = false;
    let learnedWritten = false;

    try {
      if (customChanged) {
        await replaceAllCustomKnowledge(nextCustomEntries);
        customWritten = true;
      }
      if (deletedBundledIds.length) {
        bundledAttempted = true;
        await deleteKnowledgeRecords(deletedBundledIds, { source: 'bundled' });
      }
      if (learnedChanged) {
        await replaceAllLearnedKnowledge(nextLearnedEntries);
        learnedWritten = true;
      }
    } catch (writeError) {
      const rollbackTasks = [];
      if (customWritten) {
        rollbackTasks.push(replaceAllCustomKnowledge(previousCustomEntries));
      }
      if (bundledAttempted && previousBundledDeleted.length) {
        rollbackTasks.push(
          putKnowledgeRecords(previousBundledDeleted, { source: 'bundled', conflictPolicy: 'replace' })
        );
      }
      if (learnedWritten) {
        rollbackTasks.push(replaceAllLearnedKnowledge(previousLearnedEntries));
      }
      const rollbackResults = await Promise.allSettled(rollbackTasks);
      const rollbackFailure = rollbackResults.find((result) => result.status === 'rejected');
      if (rollbackFailure) {
        throw new Error(
          `Đồng bộ dữ liệu thất bại và không thể khôi phục hoàn toàn trạng thái trước đó (${formatErrorMessage(rollbackFailure.reason)}). Lỗi gốc: ${formatErrorMessage(writeError)}`,
          { cause: writeError }
        );
      }
      throw writeError;
    }

    await mergeRememberedKeepExisting(rememberedKeepExisting);

    if (learnedChanged || customChanged) {
      await refreshLearnedKnowledge?.();
    }

    return {
      deletedLearnedCount: previousLearnedEntries.length - nextLearnedEntries.length,
      deletedCustomCount: previousCustomEntries.length - nextCustomEntries.length,
    };
  };

  const handleKnowledgeImport = async (event) => {
    const input = event.currentTarget;
    const file = input.files?.[0];
    if (!file || isImporting) {
      input.value = '';
      return;
    }

    isImporting = true;
    reportExportProgress({ stage: 'import-load', processed: 0, total: 3, label: 'Đang đọc tệp JSON kiến thức...' });
    try {
      assertValidUploadFile(file, {
        emptyMessage: 'Tệp JSON rỗng hoặc không có dữ liệu.',
        maxBytes: MAX_KNOWLEDGE_PACK_BYTES,
        maxBytesMessage: 'Tệp vượt quá giới hạn 32 MB.',
      });

      const importText = await readFileUtf8Text(file);
      const parsedImport = parseKnowledgeFile(importText);
      const importedEntries = parsedImport.qaData;
      reportExportProgress({ stage: 'import-verify', processed: 1, total: 3, label: 'Đang xác minh chữ ký SHA-256 dữ liệu nhập...' });
      const verification = await verifyKnowledgeExportResolution(parsedImport);
      reportExportProgress({ stage: 'import-sync', processed: 2, total: 3, label: `Đang đồng bộ ${formatLocaleCount(importedEntries?.length)} mục vào kho cục bộ...` });
      await applyResolutionMutations(
        verification.verified ? verification.resolutions : [],
        { importedEntries, includePromoted: true }
      );
      saveFileImportBookmark(file, {
        byteOffset: file.size,
        recordsLoaded: importedEntries.length,
        fileSize: file.size,
        completed: true,
      });
      appendBotReply(
        `Đã nhập ${importedEntries.length} mục${verification.verified ? ', đã xác minh và khôi phục quyết định xử lý xung đột' : ''} và đồng bộ kho dữ liệu cục bộ; dùng Export Backup để bảo vệ dữ liệu.`
      );
    } catch (error) {
      appendBotReply(`Không nhập được dữ liệu: ${formatErrorMessage(error)}`);
    } finally {
      isImporting = false;
      reportExportProgress(null);
      input.value = '';
    }
  };

  const handleKnowledgePackImport = async (event) => {
    const input = event.currentTarget;
    const files = Array.from(input.files || []);
    if (!files.length || isImporting) {
      input.value = '';
      return;
    }

    isImporting = true;
    try {
      const manifestFile = files.find((file) =>
        /(^|\.)manifest\.json$/i.test(file.name)
      ) || files.find((file) => file.name.toLowerCase().endsWith('.json'));
      const dataFile = files.find((file) => file.name.toLowerCase().endsWith('.jsonl'));

      if (!manifestFile || !dataFile) {
        throw new Error('Chọn đồng thời tệp manifest.json và tệp dữ liệu .jsonl.');
      }
      const maxPackBytesMessage = `Tổng dung lượng gói vượt ${MAX_KNOWLEDGE_PACK_BYTES / 1024 / 1024} MB.`;
      assertValidUploadFile(manifestFile, {
        emptyMessage: 'Tệp manifest.json hoặc dữ liệu .jsonl đang rỗng.',
        maxBytes: MAX_KNOWLEDGE_PACK_BYTES,
        maxBytesMessage: maxPackBytesMessage,
      });
      assertValidUploadFile(dataFile, {
        emptyMessage: 'Tệp manifest.json hoặc dữ liệu .jsonl đang rỗng.',
        maxBytes: MAX_KNOWLEDGE_PACK_BYTES,
        maxBytesMessage: maxPackBytesMessage,
      });
      if (manifestFile.size + dataFile.size > MAX_KNOWLEDGE_PACK_BYTES) {
        throw new Error(maxPackBytesMessage);
      }

      setIsDataLoading(true);
      reportExportProgress({ stage: 'pack-verify', processed: 0, total: 2, label: 'Đang kiểm tra manifest và checksum gói kiến thức...' });
      const manifestText = await readFileUtf8Text(manifestFile);
      if (!manifestText.trim()) {
        throw new Error('Tệp manifest.json rỗng.');
      }
      const manifest = JSON.parse(manifestText);
      if (!indexReadyRef.current || !searchClientRef.current) {
        throw new Error('Kho tìm kiếm cục bộ chưa sẵn sàng. Hãy tải lại ứng dụng trước khi cài gói.');
      }
      reportExportProgress({ stage: 'pack-install', processed: 1, total: 2, label: `Đang cài gói "${manifest.packId || 'kiến thức'}" vào IndexedDB...` });
      const result = await searchClientRef.current.installPack(manifest, dataFile);
      appendBotReply(
        `Đã cài gói kiến thức "${result?.packId || ''}" với ${formatLocaleCount(result?.written)} bản ghi. Gói được lưu cục bộ và có thể tìm kiếm ngay trên thiết bị.`
      );
    } catch (error) {
      appendBotReply(
        `Không cài được gói kiến thức: ${formatErrorMessage(error)}`
      );
    } finally {
      isImporting = false;
      reportExportProgress(null);
      setIsDataLoading(false);
      input.value = '';
    }
  };

  const getExportEntries = async () => {
    const [learnedEntries, customEntries, rememberedKeepExisting] = await Promise.all([
      getAllLearnedKnowledge(),
      getAllCustomKnowledge(),
      loadRememberedKeepExisting(),
    ]);
    const baseAnswerById = new Map(
      (knowledgeData?.qaData || []).map((item) => [item.id, item.answer])
    );
    const rememberedPairs = new Set(
      rememberedKeepExisting
        .filter((item) => baseAnswerById.get(item.recordId) === item.existingAnswer)
        .map((item) => resolutionPairKey(item.question, item.learnedAnswer))
    );
    const entriesById = new Map();
    for (const item of learnedEntries) {
      if (rememberedPairs.has(resolutionPairKey(item.question, item.answer))) continue;
      entriesById.set(item.id, item);
    }
    customEntries.forEach((item) => {
      const existing = entriesById.get(item.id);
      if (existing) {
        const existingMs = Date.parse(existing.updatedAt || '');
        const customMs = Date.parse(item.updatedAt || '');
        if (Number.isFinite(existingMs) && (!Number.isFinite(customMs) || existingMs >= customMs)) {
          return;
        }
      }
      entriesById.set(item.id, {
        id: item.id,
        question: getRecordDisplayQuestion(item),
        keywords: item.keywords || [],
        answer: item.answer,
        ...pickRecordVerification(item),
      });
    });
    return [...entriesById.values()];
  };

  const confirmAndDownloadExport = async (data, confirmMessage) => {
    if (!window.confirm(confirmMessage)) return false;
    await downloadJsonFileAsync(data, 'demi-knowledge.json');
    return true;
  };

  const formatExportProgressLabel = (progress) => {
    const total = Number(progress?.total) || 0;
    const processed = Number(progress?.processed) || 0;
    if (progress?.stage === 'sign') return 'Đang tạo mã kiểm tra toàn vẹn SHA-256...';
    if (progress?.stage === 'resolve') return 'Đang áp dụng lựa chọn xử lý xung đột...';
    if (progress?.stage === 'sync') return 'Đang đồng bộ kho kiến thức cục bộ...';
    if (progress?.stage === 'load' || !total) return 'Đang chuẩn bị dữ liệu xuất...';
    return `Đang kiểm tra trùng lặp (${formatLocaleCount(processed)}/${formatLocaleCount(total)} câu)...`;
  };

  const reportExportProgress = (progress) => {
    setExportProgress?.(
      progress
        ? {
            active: true,
            stage: progress.stage || 'scan',
            processed: Number(progress.processed) || 0,
            total: Number(progress.total) || 0,
            label: progress.label || formatExportProgressLabel(progress),
          }
        : null,
    );
  };

  const isReusableExportContext = (entries) => Boolean(
    lastExportContext &&
    Array.isArray(lastExportContext.entries) &&
    lastExportContext.entries.length === entries.length &&
    entries.every((entry, idx) => {
      const prev = lastExportContext.entries[idx];
      return prev &&
        prev.id === entry.id &&
        prev.question === entry.question &&
        prev.answer === entry.answer &&
        Boolean(prev.verified) === Boolean(entry.verified) &&
        (prev.conflictResolution ?? null) === (entry.conflictResolution ?? null);
    }),
  );

  const cancelExport = () => {
    if (exportAbortController) {
      exportAbortController.abort();
      exportAbortController = null;
    }
    reportExportProgress(null);
  };

  const runWorkerExportTask = async (workerMethod, payload, localFallback, signal) => {
    const client = searchClientRef?.current;
    if (client && typeof client[workerMethod] === 'function') {
      try {
        return await client[workerMethod](payload, reportExportProgress, { signal });
      } catch (error) {
        if (error?.name === 'AbortError') throw error;
        // Fall back to chunked async execution on environments without Worker support.
      }
    }
    return localFallback();
  };

  const runPrepareExport = (entries, signal) => runWorkerExportTask(
    'prepareExportReport',
    { baseData: knowledgeData, entries },
    () => prepareVerifiedExportReport(knowledgeData, entries, {
      chunkSize: 40,
      yieldBetweenChunks: true,
      signal,
      onProgress: reportExportProgress,
    }),
    signal,
  );

  const runResolveExport = (entries, choices, precomputedReport, signal) => runWorkerExportTask(
    'resolveExportReport',
    { baseData: knowledgeData, entries, choices, precomputedReport },
    () => resolveVerifiedExportReport(
      knowledgeData,
      entries,
      choices,
      precomputedReport,
      reportExportProgress,
    ),
    signal,
  );

  const finalizeExportDownload = async (verifiedData, replyMessage) => {
    reportExportProgress({ stage: 'sync', processed: 0, total: 0 });
    await applyResolutionMutations(verifiedData.demiResolution?.resolutions || [], {
      includePromoted: false,
      exportedEntries: verifiedData.qaData,
    });
    lastExportContext = null;
    setExportReview(null);
    setPendingExportConfirm?.(null);
    setShowLearningManager(false);
    appendBotReply(replyMessage);
  };

  const exportKnowledge = async () => {
    exportAbortController?.abort();
    const controller = new AbortController();
    exportAbortController = controller;
    setPendingExportConfirm?.(null);
    reportExportProgress({ stage: 'load', processed: 0, total: 0 });
    try {
      const entries = await getExportEntries();
      if (controller.signal.aborted) return false;
      const { report, verifiedData } = await runPrepareExport(entries, controller.signal);
      if (controller.signal.aborted) return false;

      if (report.conflicts.length > 0) {
        const reviewSessionId = `review-${++reviewSessionSeq}`;
        const reviewWithSession = { ...report, reviewSessionId };
        lastExportContext = { entries, report: reviewWithSession, reviewSessionId };
        setExportReview(reviewWithSession);
        setShowLearningManager(true);
        return false;
      }

      lastExportContext = null;
      const finalData = verifiedData || await createVerifiedKnowledgeExport(
        report.data,
        report.resolutions,
        buildExportVerificationOptions(knowledgeData, entries),
      );

      if (setPendingExportConfirm) {
        setPendingExportConfirm({
          verifiedData: finalData,
          stats: report.stats,
          deletedCount: (finalData.demiResolution?.resolutions || []).filter((item) => item.deleteOld).length,
        });
        setShowLearningManager(true);
        return false;
      }

      const {
        original,
        learned,
        added,
        duplicates,
        conflicts,
        total,
      } = report.stats;
      if (!await confirmAndDownloadExport(
        finalData,
        `Thống kê Export\n- Bản ghi gốc: ${original}\n- Bản ghi đã học: ${learned}\n- Bản ghi mới: ${added}\n- Bản ghi trùng đã xử lý: ${duplicates}\n- Xung đột: ${conflicts}\n- Tổng sau hợp nhất: ${total}\n\nBạn muốn tiếp tục tải JSON?`
      )) return false;

      await applyResolutionMutations(finalData.demiResolution?.resolutions || [], {
        includePromoted: false,
        exportedEntries: finalData.qaData,
      });
      return true;
    } catch (error) {
      if (error?.name === 'AbortError') return false;
      throw error;
    } finally {
      if (exportAbortController === controller) {
        exportAbortController = null;
        reportExportProgress(null);
      }
    }
  };

  const confirmPendingExportDownload = async (pending) => {
    if (!pending?.verifiedData || isExportActionBusy) return false;
    isExportActionBusy = true;
    reportExportProgress({ stage: 'sync', processed: 0, total: 0 });
    try {
      await downloadJsonFileAsync(pending.verifiedData, 'demi-knowledge.json');
      await finalizeExportDownload(
        pending.verifiedData,
        'Đã xuất kho kiến thức Demi. Hãy kiểm tra nội dung trước khi cập nhật dự án.',
      );
      return true;
    } catch (error) {
      appendBotReply(`Không xuất được dữ liệu: ${formatErrorMessage(error)}`);
      return false;
    } finally {
      isExportActionBusy = false;
      reportExportProgress(null);
    }
  };

  const cancelPendingExportConfirm = () => {
    setPendingExportConfirm?.(null);
  };

  const resolveExport = async (choices) => {
    if (isExportActionBusy) return;
    isExportActionBusy = true;
    exportAbortController?.abort();
    const controller = new AbortController();
    exportAbortController = controller;
    reportExportProgress({ stage: 'resolve', processed: 0, total: 0 });
    try {
      const entries = await getExportEntries();
      if (controller.signal.aborted) return;
      const precomputedReport = isReusableExportContext(entries) ? lastExportContext.report : null;
      const { report, verifiedData } = await runResolveExport(
        entries,
        choices,
        precomputedReport,
        controller.signal,
      );
      if (controller.signal.aborted) return;

      if (report.conflicts.length > 0) {
        const reviewSessionId = lastExportContext?.reviewSessionId || `review-${++reviewSessionSeq}`;
        setExportReview({
          ...report,
          reviewSessionId,
          validationError: 'Vui lòng chọn cách xử lý cho tất cả các mục xung đột trước khi tiếp tục.',
        });
        return;
      }

      const { original, learned, added, duplicates, skipped, total } = report.stats;
      const deletedCount = report.resolutions.filter((item) => item.deleteOld).length;
      const finalData = verifiedData || await createVerifiedKnowledgeExport(
        report.data,
        report.resolutions,
        buildExportVerificationOptions(knowledgeData, entries),
      );

      if (setPendingExportConfirm) {
        await downloadJsonFileAsync(finalData, 'demi-knowledge.json');
      } else if (!await confirmAndDownloadExport(
        finalData,
        `Đã xử lý xung đột.\nBản ghi gốc: ${original} · Đã học: ${learned} · Mới: ${added} · Trùng: ${duplicates} · Bỏ qua: ${skipped} · Xóa cũ: ${deletedCount} · Tổng: ${total}\nTải demi-knowledge.json?`
      )) {
        return;
      }

      await finalizeExportDownload(
        finalData,
        deletedCount > 0
          ? `Đã xuất kho kiến thức Demi và đồng bộ xóa ${deletedCount} bản ghi/câu hỏi cũ theo quyết định của bạn.`
          : 'Đã xuất kho kiến thức Demi. Hãy kiểm tra nội dung trước khi cập nhật dự án.',
      );
    } catch (error) {
      if (error?.name === 'AbortError') return;
      appendBotReply(`Không xuất được dữ liệu: ${formatErrorMessage(error)}`);
    } finally {
      isExportActionBusy = false;
      if (exportAbortController === controller) {
        exportAbortController = null;
        reportExportProgress(null);
      }
    }
  };

  const handleExportButtonClick = async () => {
    try {
      if (await exportKnowledge()) {
        appendBotReply(
          'Đã xuất kho kiến thức Demi. Hãy kiểm tra nội dung trước khi cập nhật dự án.'
        );
      }
    } catch (error) {
      appendBotReply(`Không xuất được dữ liệu: ${formatErrorMessage(error)}`);
    }
  };

  return {
    handleKnowledgeImport,
    handleKnowledgePackImport,
    handleExportButtonClick,
    exportKnowledge,
    resolveExport,
    cancelExport,
    confirmPendingExportDownload,
    cancelPendingExportConfirm,
  };
}
