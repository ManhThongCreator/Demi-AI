import {
  hasConflictingTopicTokens,
  isSpecificKeywordComparable,
  prepareComparableText,
  scorePreparedPair,
} from '../engines/retrieval/chatbotEngine.js';
import {
  KNOWLEDGE_RECORD_LIMITS,
  areQuestionsEquivalent,
  createAbortError,
  extractKeywords,
  getRecordDisplayQuestion,
  getRecordSearchableText,
  isPrimaryKeywordList,
  isSkipConflictResolution,
  isValidReviewProposal,
  isValidVersionRecord,
  normalizeRecordKeywords,
  normalizeRecordVerification,
  pickRecordVerification,
  sanitizeWellFormedString,
  sliceTextHeadSafe,
  stampVerifiedRecord,
  yieldToMainThread,
} from './textNormalization.js';

export const CHAT_STORAGE_KEY = 'demi_atgt_chat_history_v1';
export const CUSTOM_KNOWLEDGE_KEY = 'demi_atgt_custom_knowledge_v1';
export const CUSTOM_KNOWLEDGE_BASE_KEY = 'demi_atgt_custom_knowledge_base_v1';

const KNOWLEDGE_LIMITS = Object.freeze({
  // IndexedDB is authoritative; these limits validate legacy JSON imports/backups.
  // Keep them high enough to avoid silently rejecting large local knowledge stores.
  maxFileEntries: KNOWLEDGE_RECORD_LIMITS.maxEntries,
  maxCustomEntries: KNOWLEDGE_RECORD_LIMITS.maxEntries,
  maxKeywordsPerEntry: KNOWLEDGE_RECORD_LIMITS.maxKeywordsPerEntry,
  maxKeywordLength: KNOWLEDGE_RECORD_LIMITS.maxKeywordLength,
  maxQuestionLength: KNOWLEDGE_RECORD_LIMITS.maxQuestionLength,
  maxAnswerLength: KNOWLEDGE_RECORD_LIMITS.maxAnswerLength,
});

function resolveStorage(customStorage) {
  if (customStorage) {
    return customStorage;
  }
  if (typeof window !== 'undefined') {
    try {
      return window.localStorage;
    } catch (error) {
      console.error('Không thể truy cập localStorage:', error);
    }
  }
  return null;
}

function validateKnowledgeEntries(
  entries,
  maxEntries = KNOWLEDGE_LIMITS.maxFileEntries,
  { clone = true } = {},
) {
  if (!Array.isArray(entries) || entries.length > maxEntries) {
    throw new Error(`Kho dữ liệu phải có tối đa ${maxEntries} mục.`);
  }

  const ids = new Set();
  const validated = clone ? new Array(entries.length) : entries;
  for (let index = 0; index < entries.length; index += 1) {
    const entry = entries[index];
    const id = typeof entry?.id === 'string' ? entry.id.trim() : '';
    if (!entry || !id || id.length > 120 || ids.has(id)) {
      throw new Error(`Mục dữ liệu ${index + 1} có mã không hợp lệ hoặc bị trùng.`);
    }

    if (
      !Array.isArray(entry.keywords) ||
      entry.keywords.length === 0 ||
      entry.keywords.length > KNOWLEDGE_LIMITS.maxKeywordsPerEntry ||
      entry.keywords.some(
        (keyword) =>
          typeof keyword !== 'string' ||
          !keyword.trim() ||
          keyword.length > KNOWLEDGE_LIMITS.maxKeywordLength
      )
    ) {
      throw new Error(
        `Mục "${id}" cần từ khóa hợp lệ (tối đa ${KNOWLEDGE_LIMITS.maxKeywordsPerEntry}).`
      );
    }

    if (
      typeof entry.answer !== 'string' ||
      !entry.answer.trim() ||
      entry.answer.length > KNOWLEDGE_LIMITS.maxAnswerLength
    ) {
      throw new Error(
        `Mục "${id}" cần câu trả lời tối đa ${KNOWLEDGE_LIMITS.maxAnswerLength} ký tự.`
      );
    }

    ids.add(id);
    if (clone) validated[index] = { ...entry };
  }
  return validated;
}

function validateNamedEntries(entries, requiredFields, collectionName) {
  const ids = new Set();
  for (const [index, entry] of entries.entries()) {
    if (
      !entry ||
      typeof entry !== 'object' ||
      requiredFields.some(
        (field) =>
          typeof entry[field] !== 'string' || !entry[field].trim()
      )
    ) {
      throw new Error(
        `${collectionName} mục ${index + 1} không đúng cấu trúc.`
      );
    }

    if (ids.has(entry.id)) {
      throw new Error(`${collectionName} có mã bị trùng: "${entry.id}".`);
    }
    ids.add(entry.id);
  }
}

function areKeywordArraysEqual(left, right) {
  if (left === right) return true;
  if (!Array.isArray(left) || !Array.isArray(right) || left.length !== right.length) {
    return false;
  }
  for (let index = 0; index < left.length; index += 1) {
    if (left[index] !== right[index]) return false;
  }
  return true;
}

function isValidHttpUrl(value) {
  return typeof value === 'string' && /^https?:\/\//i.test(value);
}

function isValidIsoDateOnly(value) {
  return (
    typeof value === 'string' &&
    /^\d{4}-\d{2}-\d{2}$/.test(value) &&
    !Number.isNaN(Date.parse(value))
  );
}

function validateLegalSources(legalSources) {
  validateNamedEntries(
    legalSources,
    ['id', 'title', 'url', 'effectiveDate'],
    'Nguồn pháp lý'
  );
  for (const [index, source] of legalSources.entries()) {
    if (!isValidHttpUrl(source.url)) {
      throw new Error(`Nguồn pháp lý mục ${index + 1} cần URL HTTP(S) hợp lệ.`);
    }
    if (!isValidIsoDateOnly(source.effectiveDate)) {
      throw new Error(`Nguồn pháp lý mục ${index + 1} có ngày hiệu lực không hợp lệ.`);
    }
  }
}

function validateKnowledgeFilePayload(parsed, { cloneEntries = true } = {}) {
  const requiredKeys = ['suggestedQuestions', 'legalSources', 'qaData'];
  if (
    !parsed ||
    typeof parsed !== 'object' ||
    Array.isArray(parsed) ||
    !requiredKeys.every((key) =>
      Object.prototype.hasOwnProperty.call(parsed, key)
    ) ||
    !Array.isArray(parsed.suggestedQuestions) ||
    !Array.isArray(parsed.legalSources) ||
    !Array.isArray(parsed.qaData)
  ) {
    throw new Error(
      'Tệp cần có cùng cấu trúc với demi-knowledge.json.'
    );
  }

  validateNamedEntries(
    parsed.suggestedQuestions,
    ['id', 'topic', 'question'],
    'Câu hỏi gợi ý'
  );
  validateLegalSources(parsed.legalSources);

  return {
    ...parsed,
    qaData: validateKnowledgeEntries(
      parsed.qaData,
      KNOWLEDGE_LIMITS.maxFileEntries,
      { clone: cloneEntries },
    ),
  };
}

export function parseKnowledgeFile(jsonText) {
  if (typeof jsonText !== 'string' || !jsonText.trim()) {
    throw new Error('Tệp JSON rỗng hoặc không có dữ liệu.');
  }
  let parsed;
  try {
    parsed = JSON.parse(jsonText);
  } catch {
    throw new Error('Tệp không phải JSON hợp lệ.');
  }

  return validateKnowledgeFilePayload(parsed, { cloneEntries: false });
}

export function parseKnowledgeImport(jsonText) {
  return parseKnowledgeFile(jsonText).qaData;
}

export function mergeKnowledgeEntries(currentEntries, incomingEntries) {
  const merged = new Map(
    validateKnowledgeEntries(currentEntries).map((entry) => [entry.id, entry])
  );

  for (const entry of validateKnowledgeEntries(incomingEntries)) {
    const existing = merged.get(entry.id);
    merged.set(entry.id, existing ? { ...existing, ...entry } : entry);
  }

  return [...merged.values()];
}

export function getKnowledgeOverrides(baseEntries, importedEntries, { skipValidation = false } = {}) {
  const validatedBase = skipValidation
    ? (Array.isArray(baseEntries) ? baseEntries : [])
    : validateKnowledgeEntries(baseEntries, KNOWLEDGE_LIMITS.maxFileEntries, { clone: false });
  const validatedImported = skipValidation
    ? (Array.isArray(importedEntries) ? importedEntries : [])
    : validateKnowledgeEntries(importedEntries, KNOWLEDGE_LIMITS.maxFileEntries, { clone: false });
  const baseById = new Map();
  for (let index = 0; index < validatedBase.length; index += 1) {
    const entry = validatedBase[index];
    if (entry?.id) baseById.set(entry.id, entry);
  }

  return validatedImported.filter((entry) => {
    const baseEntry = baseById.get(entry.id);
    return (
      !baseEntry ||
      baseEntry.answer !== entry.answer ||
      !areKeywordArraysEqual(baseEntry.keywords, entry.keywords)
    );
  });
}

export function createKnowledgeExport(baseData, customEntries) {
  if (!baseData || !Array.isArray(baseData.qaData)) {
    throw new Error('Dữ liệu gốc không có cấu trúc demi-knowledge.json.');
  }

  return {
    ...baseData,
    qaData: mergeKnowledgeEntries(baseData.qaData, customEntries),
  };
}

function isValidChatMessage(item) {
  return Boolean(
    item &&
    typeof item.id === 'string' &&
    (item.sender === 'user' || item.sender === 'bot') &&
    typeof item.text === 'string'
  );
}

function sanitizeStoredCitations(citations) {
  if (!Array.isArray(citations)) return undefined;
  const normalized = citations
    .filter((item) => item && typeof item === 'object' && typeof item.question === 'string')
    .slice(0, 5)
    .map((item) => ({
      ...(typeof item.id === 'string' && item.id ? { id: item.id } : {}),
      question: item.question,
      ...(typeof item.answer === 'string' ? { answer: sliceTextHeadSafe(item.answer, 400) } : {}),
      ...(typeof item.source === 'string' && item.source ? { source: item.source } : {}),
      ...(typeof item.categoryId === 'string' && item.categoryId ? { categoryId: item.categoryId } : {}),
      ...(Number.isFinite(item.score) ? { score: item.score } : {}),
    }));
  return normalized.length ? normalized : undefined;
}

function serializeChatMetadata(item) {
  const citations = sanitizeStoredCitations(item.citations);
  return {
    ...(typeof item.unknownQuestion === 'string' ? { unknownQuestion: item.unknownQuestion } : {}),
    ...(item.knowledgeOrigin === 'user_learning' ? { knowledgeOrigin: 'user_learning' } : {}),
    ...(item.aiMode === 'llm' || item.aiMode === 'knowledge' ? { aiMode: item.aiMode } : {}),
    ...(typeof item.knowledgeSource === 'string' && item.knowledgeSource
      ? { knowledgeSource: item.knowledgeSource }
      : {}),
    ...(Number.isFinite(item.tokensPerSec) && item.tokensPerSec > 0
      ? { tokensPerSec: item.tokensPerSec }
      : {}),
    ...(Number.isInteger(item.tokenCount) && item.tokenCount > 0
      ? { tokenCount: item.tokenCount }
      : {}),
    ...(item.stopped ? { stopped: true } : {}),
    ...(citations ? { citations } : {}),
    ...(item.isError ? { isError: true } : {}),
  };
}

/**
 * Tải lịch sử tin nhắn đã lưu từ localStorage (chuẩn hóa trạng thái isStreaming về false).
 */
export function loadChatHistory(customStorage) {
  const storage = resolveStorage(customStorage);
  if (!storage) {
    return [];
  }

  try {
    const raw = storage.getItem(CHAT_STORAGE_KEY);
    if (!raw) {
      return [];
    }

    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) {
      return [];
    }

    return parsed
      .filter(isValidChatMessage)
      .map((item) => ({
        id: item.id,
        sender: item.sender,
        text: item.text,
        time: typeof item.time === 'string' ? item.time : '00:00',
        ...serializeChatMetadata(item),
        isStreaming: false,
      }));
  } catch {
    return [];
  }
}

/**
 * Lưu danh sách tin nhắn vào localStorage.
 */
export function saveChatHistory(messages, customStorage) {
  const storage = resolveStorage(customStorage);
  if (!storage || !Array.isArray(messages) ||
    !canReplaceStoredValue(storage, CHAT_STORAGE_KEY, (value) =>
      Array.isArray(value) && value.every(isValidChatMessage)
    )) return false;

  try {
    const serializable = messages.map((msg) => ({
      id: msg.id,
      sender: msg.sender,
      text: msg.text,
      time: msg.time,
      ...serializeChatMetadata(msg),
    }));
    storage.setItem(CHAT_STORAGE_KEY, JSON.stringify(serializable));
    return true;
  } catch {
    return false;
  }
}

/**
 * Xóa toàn bộ lịch sử trò chuyện khỏi localStorage.
 */
export function clearChatHistory(customStorage) {
  const storage = resolveStorage(customStorage);
  if (!storage) {
    return false;
  }

  try {
    storage.removeItem(CHAT_STORAGE_KEY);
    return true;
  } catch {
    return false;
  }
}

export const LEARNED_KEY = 'custom_learned';
export const UNKNOWN_QUESTIONS_KEY = 'custom_unknown_questions';
const LEARNING_HISTORY_KEY = 'custom_learning_history';
export const LEARNING_SETTINGS_KEY = 'custom_learning_settings';
const BACKUP_FORMAT = 'demi-backup';
const BACKUP_SCHEMA_VERSION = 2;

export const ACTIVE_LOCAL_STORAGE_KEYS = [
  CHAT_STORAGE_KEY,
  UNKNOWN_QUESTIONS_KEY,
  LEARNING_HISTORY_KEY,
  LEARNING_SETTINGS_KEY,
];

export const DEPRECATED_KNOWLEDGE_STORAGE_KEYS = [
  CUSTOM_KNOWLEDGE_KEY,
  CUSTOM_KNOWLEDGE_BASE_KEY,
  LEARNED_KEY,
];

const BACKUP_STORAGE_KEYS = [
  CHAT_STORAGE_KEY,
  CUSTOM_KNOWLEDGE_KEY,
  CUSTOM_KNOWLEDGE_BASE_KEY,
  LEARNED_KEY,
  UNKNOWN_QUESTIONS_KEY,
  LEARNING_HISTORY_KEY,
  LEARNING_SETTINGS_KEY,
];

const MAX_UNKNOWN_QUESTIONS = 1000;
const MAX_LEARNING_HISTORY = 100;
const MAX_RESTORABLE_SNAPSHOTS = 10;
const MAX_LEARNED_ENTRIES = 1000000;
const MAX_KNOWLEDGE_HISTORY_RECORDS = 1000000;

function safeRead(storage, key, fallback) {
  try { const raw = storage?.getItem(key); return raw ? JSON.parse(raw) : fallback; }
  catch { return fallback; }
}
function safeWrite(storage, key, value) {
  try { if (!storage) return false; storage.setItem(key, JSON.stringify(value)); return true; }
  catch { return false; }
}
function rollbackStorageWrites(storage, previous) {
  try {
    previous?.forEach((value, key) => {
      if (value === null) storage.removeItem(key);
      else storage.setItem(key, value);
    });
  } catch {
    // Best-effort rollback if storage remains unavailable.
  }
}
function writeStorageAtomically(storage, writes, { previous, onError } = {}) {
  try {
    previous ??= new Map([...writes.keys()].map((key) => [key, storage.getItem(key)]));
    writes.forEach((value, key) => {
      if (value === null) storage.removeItem(key);
      else storage.setItem(key, value);
    });
    return true;
  } catch (error) {
    rollbackStorageWrites(storage, previous);
    onError?.(error);
    return false;
  }
}
function canReplaceStoredValue(storage, key, validator) {
  try {
    const raw = storage?.getItem(key);
    if (raw === null || raw === undefined) return true;
    return Boolean(validator(JSON.parse(raw)));
  } catch {
    return false;
  }
}
function validateLearnedEntries(entries) {
  if (!Array.isArray(entries) || entries.length > MAX_LEARNED_ENTRIES) return null;
  const ids = new Set();

  for (const item of entries) {
    const invalidKeywords = item?.keywords !== undefined &&
      (!Array.isArray(item.keywords) ||
        item.keywords.length > KNOWLEDGE_LIMITS.maxKeywordsPerEntry ||
        item.keywords.some((word) => typeof word !== 'string' || !word.trim()));

    if (!item || typeof item !== 'object' ||
      typeof item.id !== 'string' || !item.id.trim() || ids.has(item.id) ||
      typeof item.question !== 'string' || !item.question.trim() || item.question.length > KNOWLEDGE_LIMITS.maxQuestionLength ||
      typeof item.answer !== 'string' || !item.answer.trim() || item.answer.length > KNOWLEDGE_LIMITS.maxAnswerLength ||
      (item.status !== undefined && item.status !== 'approved') ||
      (item.source !== undefined && typeof item.source !== 'string') ||
      (item.createdAt !== undefined && (typeof item.createdAt !== 'string' || Number.isNaN(Date.parse(item.createdAt)))) ||
      (item.updatedAt !== undefined && (typeof item.updatedAt !== 'string' || Number.isNaN(Date.parse(item.updatedAt)))) ||
      invalidKeywords) return null;

    ids.add(item.id);
  }

  return entries.map((item) => ({
    ...item,
    keywords: Array.isArray(item.keywords)
      ? [...new Set(item.keywords.map((word) => word.trim()))]
      : [],
  }));
}

function validateUnknownQuestions(items) {
  if (!Array.isArray(items) || items.length > MAX_UNKNOWN_QUESTIONS) return null;
  if (items.some((item) => !item || typeof item.question !== 'string' ||
    !item.question.trim() || (item.createdAt !== undefined && typeof item.createdAt !== 'string'))) return null;
  return items;
}
function validateLearningHistory(items) {
  if (!Array.isArray(items) || items.length > MAX_LEARNING_HISTORY) return null;
  if (items.some((item) => !item || typeof item !== 'object' || typeof item.action !== 'string')) return null;
  return items;
}
export function purgeDeprecatedKnowledgeLocalStorage(customStorage) {
  const storage = resolveStorage(customStorage);
  if (!storage) return 0;
  let removed = 0;
  for (const key of DEPRECATED_KNOWLEDGE_STORAGE_KEYS) {
    try {
      if (storage.getItem(key) !== null) {
        storage.removeItem(key);
        removed += 1;
      }
    } catch {
      // Ignore inaccessible storage keys during cleanup.
    }
  }
  return removed;
}

export function recordUnknownQuestion(question, customStorage) {
  const storage = resolveStorage(customStorage);
  if (!storage || typeof question !== 'string' || !question.trim() ||
    !canReplaceStoredValue(storage, UNKNOWN_QUESTIONS_KEY, validateUnknownQuestions)) return false;
  const items = validateUnknownQuestions(safeRead(storage, UNKNOWN_QUESTIONS_KEY, []));
  if (!items) return false;
  if (items.some((item) => areQuestionsEquivalent(item.question, question))) return true;
  return safeWrite(storage, UNKNOWN_QUESTIONS_KEY, [
    { question: question.trim(), createdAt: new Date().toISOString() }, ...items,
  ].slice(0, MAX_UNKNOWN_QUESTIONS));
}
export function loadUnknownQuestions(customStorage) {
  return validateUnknownQuestions(safeRead(resolveStorage(customStorage), UNKNOWN_QUESTIONS_KEY, [])) || [];
}
export function loadLearningHistory(customStorage) {
  const value = safeRead(resolveStorage(customStorage), LEARNING_HISTORY_KEY, []);
  return validateLearningHistory(value) || [];
}
export function recordLearningHistory(event, customStorage) {
  const storage = resolveStorage(customStorage);
  if (!storage || !event || typeof event.action !== 'string' ||
    !canReplaceStoredValue(storage, LEARNING_HISTORY_KEY, validateLearningHistory)) return false;
  const history = [
    { ...event, at: new Date().toISOString() },
    ...loadLearningHistory(storage),
  ].slice(0, MAX_LEARNING_HISTORY);
  let snapshotsKept = 0;
  const boundedHistory = history.map((item) => {
    if (!item.before) return item;
    snapshotsKept += 1;
    if (snapshotsKept <= MAX_RESTORABLE_SNAPSHOTS) return item;
    const { before, ...withoutSnapshot } = item;
    return withoutSnapshot;
  });
  return safeWrite(storage, LEARNING_HISTORY_KEY, boundedHistory);
}

export function deleteLearningHistoryEntry(index, customStorage) {
  const storage = resolveStorage(customStorage);
  const history = loadLearningHistory(storage);
  if (!storage || !Number.isInteger(index) || index < 0 || index >= history.length ||
    !canReplaceStoredValue(storage, LEARNING_HISTORY_KEY, validateLearningHistory)) return false;
  history.splice(index, 1);
  return safeWrite(storage, LEARNING_HISTORY_KEY, history);
}

export function clearLearningHistory(customStorage) {
  const storage = resolveStorage(customStorage);
  if (!storage || !canReplaceStoredValue(storage, LEARNING_HISTORY_KEY, validateLearningHistory)) return false;
  return safeWrite(storage, LEARNING_HISTORY_KEY, []);
}
export function clearUnknownQuestions(customStorage) {
  const storage = resolveStorage(customStorage);
  if (!storage) return false;
  return writeStorageAtomically(storage, new Map([
    [UNKNOWN_QUESTIONS_KEY, null],
  ]));
}
export function loadLearningSettings(customStorage) {
  const value = safeRead(resolveStorage(customStorage), LEARNING_SETTINGS_KEY, {});
  return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
}
export function saveLearningSettings(settings, customStorage) {
  const storage = resolveStorage(customStorage);
  const validExisting = (value) => value && typeof value === 'object' && !Array.isArray(value);
  const validCount = settings?.learningCount === undefined ||
    (Number.isSafeInteger(settings.learningCount) && settings.learningCount >= 0);
  return Boolean(storage && settings && typeof settings === 'object' &&
    !Array.isArray(settings) && validCount &&
    canReplaceStoredValue(storage, LEARNING_SETTINGS_KEY, validExisting) &&
    safeWrite(storage, LEARNING_SETTINGS_KEY, settings));
}
export function createLearningSnapshot(customStorage) {
  const history = loadLearningHistory(customStorage).map(({ before, ...event }) => event);
  return { learned: [], unknown: loadUnknownQuestions(customStorage), history };
}
export function validateLearningRestoreSnapshot(snapshot) {
  return Boolean(
    snapshot &&
    validateLearnedEntries(snapshot.learned) &&
    validateUnknownQuestions(snapshot.unknown) &&
    validateLearningHistory(snapshot.history)
  );
}
export function restoreLearningSnapshot(snapshot, customStorage) {
  if (!validateLearningRestoreSnapshot(snapshot)) return false;
  const storage = resolveStorage(customStorage);
  if (!storage) return false;
  const values = new Map([
    [UNKNOWN_QUESTIONS_KEY, JSON.stringify(snapshot.unknown)],
    [LEARNING_HISTORY_KEY, JSON.stringify(snapshot.history)],
  ]);
  return writeStorageAtomically(storage, values);
}

export const KNOWLEDGE_BOOKMARK_KEY = 'demi_knowledge_browser_bookmarks_v1';
export const FILE_IMPORT_BOOKMARK_KEY = 'demi_knowledge_file_bookmarks_v1';
const MAX_STORED_BOOKMARKS = 30;

function readBookmarkMap(storageKey, customStorage) {
  const storage = resolveStorage(customStorage);
  if (!storage) return {};
  const value = safeRead(storage, storageKey, {});
  return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
}

function writeBookmarkEntry(storageKey, entryKey, payload, customStorage) {
  const storage = resolveStorage(customStorage);
  if (!storage || typeof entryKey !== 'string' || !entryKey) return false;
  const current = readBookmarkMap(storageKey, storage);
  const next = {
    ...current,
    [entryKey]: {
      ...payload,
      updatedAt: new Date().toISOString(),
    },
  };
  const keys = Object.keys(next);
  if (keys.length > MAX_STORED_BOOKMARKS) {
    keys.sort((left, right) => {
      const leftTime = Date.parse(next[left]?.updatedAt || '') || 0;
      const rightTime = Date.parse(next[right]?.updatedAt || '') || 0;
      return leftTime - rightTime;
    });
    for (let index = 0; index < keys.length - MAX_STORED_BOOKMARKS; index += 1) {
      delete next[keys[index]];
    }
  }
  return safeWrite(storage, storageKey, next);
}

function deleteBookmarkEntry(storageKey, entryKey, customStorage) {
  const storage = resolveStorage(customStorage);
  if (!storage || typeof entryKey !== 'string' || !entryKey) return false;
  const current = readBookmarkMap(storageKey, storage);
  if (!Object.prototype.hasOwnProperty.call(current, entryKey)) return true;
  delete current[entryKey];
  if (Object.keys(current).length === 0) {
    try {
      storage.removeItem(storageKey);
      return true;
    } catch {
      return false;
    }
  }
  return safeWrite(storage, storageKey, current);
}

export function listKnowledgeBookmarks(customStorage) {
  return readBookmarkMap(KNOWLEDGE_BOOKMARK_KEY, customStorage);
}

/**
 * @param {string} pageKey
 * @param {Storage} [customStorage]
 */
export function loadKnowledgeBookmark(pageKey, customStorage) {
  if (typeof pageKey !== 'string' || !pageKey) return null;
  const map = readBookmarkMap(KNOWLEDGE_BOOKMARK_KEY, customStorage);
  const bookmark = map[pageKey];
  if (!bookmark || typeof bookmark !== 'object') return null;
  return {
    nextCursor: typeof bookmark.nextCursor === 'string' && bookmark.nextCursor ? bookmark.nextCursor : null,
    hasMore: Boolean(bookmark.hasMore),
    loadedCount: Number.isSafeInteger(bookmark.loadedCount) && bookmark.loadedCount > 0 ? bookmark.loadedCount : 0,
    lastId: typeof bookmark.lastId === 'string' ? bookmark.lastId : null,
    scrollTop: Number.isFinite(bookmark.scrollTop) && bookmark.scrollTop >= 0 ? bookmark.scrollTop : 0,
    updatedAt: typeof bookmark.updatedAt === 'string' ? bookmark.updatedAt : '',
  };
}

/**
 * @param {string} pageKey
 * @param {Record<string, any>} bookmark
 * @param {Storage} [customStorage]
 */
export function saveKnowledgeBookmark(pageKey, bookmark, customStorage) {
  if (!bookmark || typeof bookmark !== 'object') return false;
  const loadedCount = Number.isSafeInteger(bookmark.loadedCount) && bookmark.loadedCount > 0
    ? bookmark.loadedCount
    : 0;
  return writeBookmarkEntry(KNOWLEDGE_BOOKMARK_KEY, pageKey, {
    nextCursor: typeof bookmark.nextCursor === 'string' && bookmark.nextCursor ? bookmark.nextCursor : null,
    hasMore: Boolean(bookmark.hasMore),
    loadedCount,
    lastId: typeof bookmark.lastId === 'string' ? bookmark.lastId : null,
    scrollTop: Number.isFinite(bookmark.scrollTop) && bookmark.scrollTop >= 0 ? Math.round(bookmark.scrollTop) : 0,
  }, customStorage);
}

/**
 * @param {string | null} [pageKey]
 * @param {Storage} [customStorage]
 */
export function clearKnowledgeBookmark(pageKey = null, customStorage = undefined) {
  const storage = resolveStorage(customStorage);
  if (!storage) return false;
  if (pageKey === null) {
    try {
      storage.removeItem(KNOWLEDGE_BOOKMARK_KEY);
      return true;
    } catch {
      return false;
    }
  }
  return deleteBookmarkEntry(KNOWLEDGE_BOOKMARK_KEY, pageKey, storage);
}

export function getFileBookmarkSignature(file) {
  if (!file || typeof file.name !== 'string' || !Number.isFinite(file.size)) return '';
  const lastModified = Number.isFinite(file.lastModified) ? file.lastModified : 0;
  return `${file.name}|${file.size}|${lastModified}`;
}

/**
 * @param {string | { name: string, size: number, lastModified?: number }} file
 * @param {Storage} [customStorage]
 */
export function loadFileImportBookmark(file, customStorage) {
  const signature = typeof file === 'string' ? file : getFileBookmarkSignature(file);
  if (!signature) return null;
  const map = readBookmarkMap(FILE_IMPORT_BOOKMARK_KEY, customStorage);
  const bookmark = map[signature];
  if (!bookmark || typeof bookmark !== 'object') return null;
  return {
    signature,
    byteOffset: Number.isSafeInteger(bookmark.byteOffset) && bookmark.byteOffset >= 0 ? bookmark.byteOffset : 0,
    recordsLoaded: Number.isSafeInteger(bookmark.recordsLoaded) && bookmark.recordsLoaded >= 0 ? bookmark.recordsLoaded : 0,
    fileSize: Number.isSafeInteger(bookmark.fileSize) && bookmark.fileSize >= 0 ? bookmark.fileSize : 0,
    completed: Boolean(bookmark.completed),
    updatedAt: typeof bookmark.updatedAt === 'string' ? bookmark.updatedAt : '',
  };
}

/**
 * @param {string | { name: string, size: number, lastModified?: number }} file
 * @param {Record<string, any>} state
 * @param {Storage} [customStorage]
 */
export function saveFileImportBookmark(file, state, customStorage) {
  const signature = typeof file === 'string' ? file : getFileBookmarkSignature(file);
  if (!signature || !state || typeof state !== 'object') return false;
  return writeBookmarkEntry(FILE_IMPORT_BOOKMARK_KEY, signature, {
    byteOffset: Number.isSafeInteger(state.byteOffset) && state.byteOffset >= 0 ? state.byteOffset : 0,
    recordsLoaded: Number.isSafeInteger(state.recordsLoaded) && state.recordsLoaded >= 0 ? state.recordsLoaded : 0,
    fileSize: Number.isSafeInteger(state.fileSize) && state.fileSize >= 0 ? state.fileSize : 0,
    completed: Boolean(state.completed),
  }, customStorage);
}

/**
 * @param {string | { name: string, size: number, lastModified?: number } | null} [file]
 * @param {Storage} [customStorage]
 */
export function clearFileImportBookmark(file = null, customStorage = undefined) {
  const storage = resolveStorage(customStorage);
  if (!storage) return false;
  if (file === null) {
    try {
      storage.removeItem(FILE_IMPORT_BOOKMARK_KEY);
      return true;
    } catch {
      return false;
    }
  }
  const signature = typeof file === 'string' ? file : getFileBookmarkSignature(file);
  return deleteBookmarkEntry(FILE_IMPORT_BOOKMARK_KEY, signature, storage);
}

function validateBackupPayload(payload) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload) ||
    payload.format !== BACKUP_FORMAT ||
    ![1, BACKUP_SCHEMA_VERSION].includes(payload.schemaVersion)) {
    throw new Error('Định dạng hoặc phiên bản backup Demi không được hỗ trợ.');
  }
  if (!payload.bundledKnowledge || typeof payload.bundledKnowledge !== 'object') {
    throw new Error('Backup thiếu dữ liệu kiến thức gốc.');
  }
  const bundledKnowledge = validateKnowledgeFilePayload(payload.bundledKnowledge, { cloneEntries: false });
  if (!payload.storage || typeof payload.storage !== 'object' || Array.isArray(payload.storage)) {
    throw new Error('Backup thiếu vùng dữ liệu cá nhân.');
  }

  const storage = {};
  for (const key of BACKUP_STORAGE_KEYS) {
    if (!Object.prototype.hasOwnProperty.call(payload.storage, key)) {
      throw new Error(`Backup thiếu trường lưu trữ: ${key}.`);
    }
    const value = payload.storage[key];
    if (value === null) {
      storage[key] = null;
      continue;
    }
    let valid;
    switch (key) {
      case CHAT_STORAGE_KEY:
        valid = Array.isArray(value) && value.every(isValidChatMessage);
        break;
      case CUSTOM_KNOWLEDGE_KEY:
        valid = Boolean(validateKnowledgeEntries(value, KNOWLEDGE_LIMITS.maxCustomEntries, { clone: false }));
        break;
      case CUSTOM_KNOWLEDGE_BASE_KEY:
        valid = typeof value === 'string';
        break;
      case LEARNED_KEY:
        valid = Boolean(validateLearnedEntries(value));
        break;
      case UNKNOWN_QUESTIONS_KEY:
        valid = Boolean(validateUnknownQuestions(value));
        break;
      case LEARNING_HISTORY_KEY:
        valid = Boolean(validateLearningHistory(value));
        break;
      case LEARNING_SETTINGS_KEY:
        valid = Boolean(value && typeof value === 'object' && !Array.isArray(value) &&
          (value.learningCount === undefined ||
            (Number.isSafeInteger(value.learningCount) && value.learningCount >= 0)));
        break;
      default:
        valid = false;
    }
    if (!valid) throw new Error(`Dữ liệu backup không hợp lệ tại trường ${key}.`);
    storage[key] = value;
  }

  const rawHistory = payload.knowledgeHistory ?? { versions: [], reviews: [] };
  const validVersions = Array.isArray(rawHistory.versions) &&
    rawHistory.versions.length <= MAX_KNOWLEDGE_HISTORY_RECORDS &&
    rawHistory.versions.every(isValidVersionRecord);
  const validReviews = Array.isArray(rawHistory.reviews) &&
    rawHistory.reviews.length <= MAX_KNOWLEDGE_HISTORY_RECORDS &&
    rawHistory.reviews.every(isValidReviewProposal);
  if (!rawHistory || typeof rawHistory !== 'object' ||
    !validVersions || !validReviews) {
    throw new Error('Dữ liệu lịch sử kiến thức trong backup không hợp lệ.');
  }

  return {
    format: BACKUP_FORMAT,
    schemaVersion: BACKUP_SCHEMA_VERSION,
    app: 'Demi',
    exportedAt: typeof payload.exportedAt === 'string' ? payload.exportedAt : '',
    bundledKnowledge,
    storage,
    knowledgeHistory: {
      versions: rawHistory.versions,
      reviews: rawHistory.reviews,
    },
  };
}

function sanitizeBaseNamedCollection(items, validator, isValidItem) {
  if (!Array.isArray(items)) {
    return { items: [], changed: true, dropped: 1 };
  }
  try {
    validator(items);
    return { items, changed: false, dropped: 0 };
  } catch {
    const validItems = [];
    const seenIds = new Set();
    let dropped = 0;
    for (const item of items) {
      if (!isValidItem(item, seenIds)) {
        dropped += 1;
        continue;
      }
      seenIds.add(item.id.trim());
      validItems.push(item);
    }
    return { items: validItems, changed: dropped > 0, dropped };
  }
}

function isValidBaseSuggestedQuestion(item, seenIds) {
  return Boolean(
    item &&
    typeof item === 'object' &&
    !Array.isArray(item) &&
    typeof item.id === 'string' &&
    item.id.trim() &&
    !seenIds.has(item.id.trim()) &&
    typeof item.topic === 'string' &&
    item.topic.trim() &&
    typeof item.question === 'string' &&
    item.question.trim()
  );
}

function isValidBaseLegalSource(item, seenIds) {
  return Boolean(
    item &&
    typeof item === 'object' &&
    !Array.isArray(item) &&
    typeof item.id === 'string' &&
    item.id.trim() &&
    !seenIds.has(item.id.trim()) &&
    typeof item.title === 'string' &&
    item.title.trim() &&
    isValidHttpUrl(item.url) &&
    isValidIsoDateOnly(item.effectiveDate)
  );
}

function sanitizeBaseQaArray(rawList, maxEntries) {
  if (!Array.isArray(rawList)) {
    return { entries: [], changed: true, dropped: 1, normalized: 0 };
  }
  try {
    validateKnowledgeEntries(rawList, maxEntries, { clone: false });
    return { entries: rawList, changed: false, dropped: 0, normalized: 0 };
  } catch {
    // Fall through to normalize salvageable items and drop corrupted records.
  }
  const collectWarnings = [];
  const sanitized = normalizeBackupCustomEntries(rawList, collectWarnings);
  const dropped = Math.max(0, rawList.length - sanitized.length);
  const normalized = collectWarnings.some((msg) => msg.includes('chuẩn hóa')) ? sanitized.length : 0;
  return {
    entries: sanitized,
    changed: true,
    dropped,
    normalized,
  };
}

function sanitizeBaseKnowledgeContainer(parsed, warnings) {
  if (Array.isArray(parsed)) {
    const result = sanitizeBaseQaArray(parsed, KNOWLEDGE_LIMITS.maxFileEntries);
    if (result.changed) {
      if (result.dropped > 0) {
        warnings.push(`đã lọc bỏ ${result.dropped} bản ghi lỗi trong ${CUSTOM_KNOWLEDGE_BASE_KEY}`);
      } else {
        warnings.push(`đã chuẩn hóa bản ghi cũ trong ${CUSTOM_KNOWLEDGE_BASE_KEY}`);
      }
      return { sanitized: result.entries, modified: true };
    }
    return { sanitized: parsed, modified: false };
  }

  if (!parsed || typeof parsed !== 'object') {
    return { sanitized: parsed, modified: false };
  }

  const hasQaData = Object.prototype.hasOwnProperty.call(parsed, 'qaData');
  const hasSuggested = Object.prototype.hasOwnProperty.call(parsed, 'suggestedQuestions');
  const hasLegalSources = Object.prototype.hasOwnProperty.call(parsed, 'legalSources');
  if (!hasQaData && !hasSuggested && !hasLegalSources) {
    return { sanitized: parsed, modified: false };
  }

  let modified = false;
  let totalDropped = 0;
  let totalNormalized = 0;
  const next = { ...parsed };

  if (hasQaData) {
    const qaResult = sanitizeBaseQaArray(parsed.qaData, KNOWLEDGE_LIMITS.maxFileEntries);
    if (qaResult.changed) {
      next.qaData = qaResult.entries;
      modified = true;
      totalDropped += qaResult.dropped;
      totalNormalized += qaResult.normalized;
    }
  }

  if (hasSuggested) {
    const suggestedResult = sanitizeBaseNamedCollection(
      parsed.suggestedQuestions,
      (list) => validateNamedEntries(list, ['id', 'topic', 'question'], 'Câu hỏi gợi ý'),
      isValidBaseSuggestedQuestion
    );
    if (suggestedResult.changed) {
      next.suggestedQuestions = suggestedResult.items;
      modified = true;
      totalDropped += suggestedResult.dropped;
    }
  }

  if (hasLegalSources) {
    const legalResult = sanitizeBaseNamedCollection(
      parsed.legalSources,
      validateLegalSources,
      isValidBaseLegalSource
    );
    if (legalResult.changed) {
      next.legalSources = legalResult.items;
      modified = true;
      totalDropped += legalResult.dropped;
    }
  }

  if (modified) {
    if (totalDropped > 0) {
      warnings.push(`đã lọc bỏ ${totalDropped} bản ghi lỗi trong ${CUSTOM_KNOWLEDGE_BASE_KEY}`);
    } else if (totalNormalized > 0) {
      warnings.push(`đã chuẩn hóa bản ghi cũ trong ${CUSTOM_KNOWLEDGE_BASE_KEY}`);
    } else {
      warnings.push(`đã chuẩn hóa cấu trúc dữ liệu trong ${CUSTOM_KNOWLEDGE_BASE_KEY}`);
    }
    return { sanitized: next, modified: true };
  }

  return { sanitized: parsed, modified: false };
}

function readBackupStorageValue(target, key, storageOverrides, warnings) {
  if (Object.prototype.hasOwnProperty.call(storageOverrides, key)) {
    return storageOverrides[key];
  }
  if (DEPRECATED_KNOWLEDGE_STORAGE_KEYS.includes(key)) {
    // Live custom/learned/base mirrors are no longer read from localStorage.
    return null;
  }
  let raw;
  try {
    raw = target.getItem(key);
  } catch {
    warnings.push(`không thể đọc trường ${key}`);
    return null;
  }
  if (raw === null || raw === undefined) return null;

  try {
    return JSON.parse(raw);
  } catch {
    warnings.push(`đã bỏ qua dữ liệu JSON lỗi tại ${key}`);
    return key === LEARNING_SETTINGS_KEY ? {} : [];
  }
}

function normalizeBackupBaseSignature(value, warnings) {
  if (value === null || value === undefined) return null;
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
      try {
        const parsed = JSON.parse(value);
        if (parsed === null) return null;
        if (typeof parsed === 'object') {
          const { sanitized, modified } = sanitizeBaseKnowledgeContainer(parsed, warnings);
          return modified ? JSON.stringify(sanitized) : value;
        }
      } catch {
        warnings.push(`đã phát hiện chuỗi JSON không hợp lệ tại ${CUSTOM_KNOWLEDGE_BASE_KEY} và giữ nguyên dạng chuỗi`);
        return value;
      }
    }
    return value;
  }
  if (typeof value === 'object') {
    const { sanitized } = sanitizeBaseKnowledgeContainer(value, warnings);
    warnings.push(`đã chuyển ${CUSTOM_KNOWLEDGE_BASE_KEY} về chuỗi JSON chuẩn`);
    return JSON.stringify(sanitized);
  }
  warnings.push(`đã chuyển ${CUSTOM_KNOWLEDGE_BASE_KEY} về chuỗi`);
  return String(value);
}


function normalizeBackupChatMessages(value, warnings) {
  if (value === null || value === undefined) return null;
  if (!Array.isArray(value)) {
    warnings.push(`đã đặt lại ${CHAT_STORAGE_KEY} do sai định dạng`);
    return [];
  }
  if (value.every(isValidChatMessage)) return value;

  const validMessages = [];
  let dropped = 0;
  for (const item of value) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      dropped += 1;
      continue;
    }
    const id = typeof item.id === 'string'
      ? item.id
      : (typeof item.id === 'number' && Number.isFinite(item.id) ? String(item.id) : null);
    if (!id || (item.sender !== 'user' && item.sender !== 'bot') || typeof item.text !== 'string') {
      dropped += 1;
      continue;
    }
    validMessages.push(id === item.id ? item : { ...item, id });
  }
  if (dropped > 0) {
    warnings.push(`đã lọc ${dropped} tin nhắn hội thoại không hợp lệ`);
  }
  return validMessages;
}

function normalizeBackupCustomEntries(value, warnings) {
  if (value === null || value === undefined) return null;
  if (!Array.isArray(value)) {
    warnings.push(`đã đặt lại ${CUSTOM_KNOWLEDGE_KEY} do sai định dạng`);
    return [];
  }
  try {
    validateKnowledgeEntries(value, KNOWLEDGE_LIMITS.maxCustomEntries, { clone: false });
    return value;
  } catch {
    // Fall through to normalize legacy custom entries and drop corrupted items.
  }

  const normalized = [];
  const seenIds = new Set();
  let normalizedCount = 0;
  let droppedCount = Math.max(0, value.length - KNOWLEDGE_LIMITS.maxCustomEntries);
  const limit = Math.min(value.length, KNOWLEDGE_LIMITS.maxCustomEntries);

  for (let index = 0; index < limit; index += 1) {
    const entry = value[index];
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
      droppedCount += 1;
      continue;
    }
    const rawId = typeof entry.id === 'string'
      ? entry.id.trim()
      : (typeof entry.id === 'number' && Number.isFinite(entry.id) ? String(entry.id) : '');
    if (!rawId || rawId.length > 120 || seenIds.has(rawId)) {
      droppedCount += 1;
      continue;
    }
    const rawAnswer = typeof entry.answer === 'string' && entry.answer.trim()
      ? entry.answer.trim()
      : (typeof entry.content === 'string' ? entry.content.trim() : '');
    if (!rawAnswer) {
      droppedCount += 1;
      continue;
    }
    const answer = rawAnswer.length > KNOWLEDGE_LIMITS.maxAnswerLength
      ? sliceTextHeadSafe(rawAnswer, KNOWLEDGE_LIMITS.maxAnswerLength).trim()
      : rawAnswer;
    if (!answer) {
      droppedCount += 1;
      continue;
    }

    const candidateKeywords = Array.isArray(entry.keywords) && entry.keywords.length
      ? entry.keywords
      : [
          ...(Array.isArray(entry.aliases) ? entry.aliases : []),
          ...(typeof entry.question === 'string' && entry.question.trim() ? [entry.question.trim()] : []),
          ...(typeof entry.title === 'string' && entry.title.trim() ? [entry.title.trim()] : []),
          ...extractKeywords(answer).slice(0, 10),
        ];
    const keywords = normalizeRecordKeywords(candidateKeywords, { truncateLong: true });
    if (!keywords.length) {
      droppedCount += 1;
      continue;
    }

    const nextEntry = { ...entry, id: rawId, keywords, answer };
    if ((typeof nextEntry.categoryId !== 'string' || !nextEntry.categoryId.trim()) &&
      typeof entry.category === 'string' && entry.category.trim()) {
      nextEntry.categoryId = entry.category.trim();
    }
    if (
      rawId !== entry.id ||
      answer !== entry.answer ||
      !areKeywordArraysEqual(keywords, entry.keywords) ||
      nextEntry.categoryId !== entry.categoryId
    ) {
      normalizedCount += 1;
    }
    seenIds.add(rawId);
    normalized.push(nextEntry);
  }

  if (normalizedCount > 0) {
    warnings.push(`đã chuẩn hóa ${normalizedCount} mục kho tùy chỉnh cũ`);
  }
  if (droppedCount > 0) {
    warnings.push(`đã bỏ qua ${droppedCount} mục kho tùy chỉnh bị hỏng`);
  }
  return normalized;
}

function normalizeBackupLearnedEntries(value, warnings) {
  if (value === null || value === undefined) return null;
  if (!Array.isArray(value)) {
    warnings.push(`đã đặt lại ${LEARNED_KEY} do sai định dạng`);
    return [];
  }
  const validatedDirect = validateLearnedEntries(value);
  if (validatedDirect) return value;

  const normalized = [];
  const seenIds = new Set();
  let normalizedCount = 0;
  let droppedCount = Math.max(0, value.length - MAX_LEARNED_ENTRIES);
  const limit = Math.min(value.length, MAX_LEARNED_ENTRIES);

  for (let index = 0; index < limit; index += 1) {
    const entry = value[index];
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
      droppedCount += 1;
      continue;
    }
    const rawId = typeof entry.id === 'string'
      ? entry.id.trim()
      : (typeof entry.id === 'number' && Number.isFinite(entry.id) ? String(entry.id) : '');
    if (!rawId || seenIds.has(rawId)) {
      droppedCount += 1;
      continue;
    }
    const rawQuestion = typeof entry.question === 'string' && entry.question.trim()
      ? entry.question.trim()
      : (typeof entry.title === 'string' && entry.title.trim()
        ? entry.title.trim()
        : (Array.isArray(entry.keywords)
          ? entry.keywords.filter((word) => typeof word === 'string' && word.trim()).join(' ').trim()
          : ''));
    const rawAnswer = typeof entry.answer === 'string' && entry.answer.trim()
      ? entry.answer.trim()
      : (typeof entry.content === 'string' ? entry.content.trim() : '');
    if (!rawQuestion || !rawAnswer) {
      droppedCount += 1;
      continue;
    }

    const question = rawQuestion.length > KNOWLEDGE_LIMITS.maxQuestionLength
      ? sliceTextHeadSafe(rawQuestion, KNOWLEDGE_LIMITS.maxQuestionLength).trim()
      : rawQuestion;
    const answer = rawAnswer.length > KNOWLEDGE_LIMITS.maxAnswerLength
      ? sliceTextHeadSafe(rawAnswer, KNOWLEDGE_LIMITS.maxAnswerLength).trim()
      : rawAnswer;
    if (!question || !answer) {
      droppedCount += 1;
      continue;
    }

    const nextEntry = { ...entry, id: rawId, question, answer };
    let modified = rawId !== entry.id || question !== entry.question || answer !== entry.answer;

    if (nextEntry.status === 'published') {
      nextEntry.status = 'approved';
      modified = true;
    } else if (nextEntry.status !== undefined && nextEntry.status !== 'approved') {
      if (typeof nextEntry.status !== 'string' || !nextEntry.status.trim()) {
        delete nextEntry.status;
        modified = true;
      } else {
        droppedCount += 1;
        continue;
      }
    }

    if (nextEntry.source !== undefined && typeof nextEntry.source !== 'string') {
      delete nextEntry.source;
      modified = true;
    }

    for (const dateField of ['createdAt', 'updatedAt']) {
      const rawDate = nextEntry[dateField];
      if (rawDate === undefined) continue;
      if (typeof rawDate === 'number' && Number.isFinite(rawDate)) {
        nextEntry[dateField] = new Date(rawDate).toISOString();
        modified = true;
      } else if (typeof rawDate !== 'string' || Number.isNaN(Date.parse(rawDate))) {
        delete nextEntry[dateField];
        modified = true;
      }
    }

    if (nextEntry.keywords !== undefined) {
      const normalizedKeywords = Array.isArray(nextEntry.keywords)
        ? normalizeRecordKeywords(nextEntry.keywords, { truncateLong: true })
        : [];
      if (!areKeywordArraysEqual(normalizedKeywords, entry.keywords)) {
        modified = true;
      }
      nextEntry.keywords = normalizedKeywords;
    }

    if ((typeof nextEntry.categoryId !== 'string' || !nextEntry.categoryId.trim()) &&
      typeof entry.category === 'string' && entry.category.trim()) {
      nextEntry.categoryId = entry.category.trim();
      modified = true;
    }

    if (modified) normalizedCount += 1;
    seenIds.add(rawId);
    normalized.push(nextEntry);
  }

  if (normalizedCount > 0) {
    warnings.push(`đã chuẩn hóa ${normalizedCount} mục kiến thức đã học cũ`);
  }
  if (droppedCount > 0) {
    warnings.push(`đã bỏ qua ${droppedCount} mục kiến thức đã học không hợp lệ`);
  }
  return normalized;
}

function normalizeBackupUnknownQuestions(value, warnings) {
  if (value === null || value === undefined) return null;
  if (!Array.isArray(value)) {
    warnings.push(`đã đặt lại ${UNKNOWN_QUESTIONS_KEY} do sai định dạng`);
    return [];
  }
  if (validateUnknownQuestions(value)) return value;

  const normalized = [];
  let droppedCount = Math.max(0, value.length - MAX_UNKNOWN_QUESTIONS);
  let normalizedCount = 0;
  const limit = Math.min(value.length, MAX_UNKNOWN_QUESTIONS);
  for (let index = 0; index < limit; index += 1) {
    const item = value[index];
    if (!item || typeof item !== 'object' || Array.isArray(item) ||
      typeof item.question !== 'string' || !item.question.trim()) {
      droppedCount += 1;
      continue;
    }
    if (item.createdAt !== undefined && typeof item.createdAt !== 'string') {
      const copy = { ...item };
      if (typeof item.createdAt === 'number' && Number.isFinite(item.createdAt)) {
        copy.createdAt = new Date(item.createdAt).toISOString();
      } else {
        delete copy.createdAt;
      }
      normalizedCount += 1;
      normalized.push(copy);
    } else {
      normalized.push(item);
    }
  }
  if (normalizedCount > 0) {
    warnings.push(`đã chuẩn hóa ${normalizedCount} câu hỏi chưa biết`);
  }
  if (droppedCount > 0) {
    warnings.push(`đã bỏ qua ${droppedCount} câu hỏi chưa biết bị hỏng`);
  }
  return normalized;
}

function normalizeBackupLearningHistory(value, warnings) {
  if (value === null || value === undefined) return null;
  if (!Array.isArray(value)) {
    warnings.push(`đã đặt lại ${LEARNING_HISTORY_KEY} do sai định dạng`);
    return [];
  }
  if (validateLearningHistory(value)) return value;

  const filtered = value
    .filter((item) => item && typeof item === 'object' && !Array.isArray(item) && typeof item.action === 'string')
    .slice(0, MAX_LEARNING_HISTORY);
  const dropped = value.length - filtered.length;
  if (dropped > 0) {
    warnings.push(`đã bỏ qua ${dropped} mục lịch sử học bị hỏng`);
  }
  return filtered;
}

function normalizeBackupLearningSettings(value, warnings) {
  if (value === null || value === undefined) return null;
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    warnings.push(`đã đặt lại ${LEARNING_SETTINGS_KEY} do sai định dạng`);
    return {};
  }
  if (value.learningCount === undefined ||
    (Number.isSafeInteger(value.learningCount) && value.learningCount >= 0)) {
    return value;
  }
  const copy = { ...value };
  const parsedCount = Number(value.learningCount);
  if (Number.isSafeInteger(parsedCount) && parsedCount >= 0) {
    copy.learningCount = parsedCount;
  } else {
    delete copy.learningCount;
  }
  warnings.push(`đã chuẩn hóa bộ đếm trong ${LEARNING_SETTINGS_KEY}`);
  return copy;
}

function normalizeBackupKnowledgeHistory(knowledgeHistory, warnings) {
  if (!knowledgeHistory || typeof knowledgeHistory !== 'object' || Array.isArray(knowledgeHistory)) {
    warnings.push('đã đặt lại lịch sử phiên bản/rà soát do sai định dạng');
    return { versions: [], reviews: [] };
  }
  const rawVersions = Array.isArray(knowledgeHistory.versions) ? knowledgeHistory.versions : [];
  const rawReviews = Array.isArray(knowledgeHistory.reviews) ? knowledgeHistory.reviews : [];
  if (!Array.isArray(knowledgeHistory.versions) || !Array.isArray(knowledgeHistory.reviews)) {
    warnings.push('đã đặt lại phần lịch sử kiến thức thiếu danh sách');
  }
  const versions = rawVersions
    .filter(isValidVersionRecord)
    .slice(0, MAX_KNOWLEDGE_HISTORY_RECORDS);
  const reviews = rawReviews
    .filter(isValidReviewProposal)
    .slice(0, MAX_KNOWLEDGE_HISTORY_RECORDS);
  const droppedVersions = rawVersions.length - versions.length;
  const droppedReviews = rawReviews.length - reviews.length;
  if (droppedVersions > 0) {
    warnings.push(`đã bỏ qua ${droppedVersions} bản ghi lịch sử phiên bản không hợp lệ`);
  }
  if (droppedReviews > 0) {
    warnings.push(`đã bỏ qua ${droppedReviews} đề xuất rà soát không hợp lệ`);
  }
  return { versions, reviews };
}

/**
 * @param {{ versions: Record<string, unknown>[], reviews: Record<string, unknown>[] }} [knowledgeHistory]
 * @param {{ onWarning?: (warning: string) => void }} [options]
 */
export function createFullBackup(
  bundledKnowledge,
  customStorage,
  storageOverrides = {},
  knowledgeHistory = { versions: [], reviews: [] },
  options = {}
) {
  const target = resolveStorage(customStorage);
  if (!target) throw new Error('Không thể truy cập bộ nhớ trình duyệt để tạo backup.');
  const overrideKeys = Object.keys(storageOverrides);
  for (const key of overrideKeys) {
    if (!BACKUP_STORAGE_KEYS.includes(key)) {
      throw new Error(`Trường backup không được hỗ trợ: ${key}.`);
    }
  }

  const warnings = [];
  const storage = {};
  for (const key of BACKUP_STORAGE_KEYS) {
    const rawValue = readBackupStorageValue(target, key, storageOverrides, warnings);
    switch (key) {
      case CHAT_STORAGE_KEY:
        storage[key] = normalizeBackupChatMessages(rawValue, warnings);
        break;
      case CUSTOM_KNOWLEDGE_KEY:
        storage[key] = normalizeBackupCustomEntries(rawValue, warnings);
        break;
      case CUSTOM_KNOWLEDGE_BASE_KEY:
        storage[key] = normalizeBackupBaseSignature(rawValue, warnings);
        break;
      case LEARNED_KEY:
        storage[key] = normalizeBackupLearnedEntries(rawValue, warnings);
        break;
      case UNKNOWN_QUESTIONS_KEY:
        storage[key] = normalizeBackupUnknownQuestions(rawValue, warnings);
        break;
      case LEARNING_HISTORY_KEY:
        storage[key] = normalizeBackupLearningHistory(rawValue, warnings);
        break;
      case LEARNING_SETTINGS_KEY:
        storage[key] = normalizeBackupLearningSettings(rawValue, warnings);
        break;
      default:
        storage[key] = rawValue;
    }
  }

  const normalizedHistory = normalizeBackupKnowledgeHistory(knowledgeHistory, warnings);
  for (const warning of warnings) {
    options?.onWarning?.(warning);
  }

  return validateBackupPayload({
    format: BACKUP_FORMAT,
    schemaVersion: BACKUP_SCHEMA_VERSION,
    app: 'Demi',
    exportedAt: new Date().toISOString(),
    bundledKnowledge,
    storage,
    knowledgeHistory: normalizedHistory,
  });
}

export function parseFullBackup(jsonText) {
  if (typeof jsonText !== 'string' || !jsonText.trim()) {
    throw new Error('Tệp backup rỗng hoặc không có dữ liệu.');
  }
  let parsed;
  try {
    parsed = JSON.parse(jsonText);
  } catch {
    throw new Error('Tệp backup không phải JSON hợp lệ.');
  }
  return validateBackupPayload(parsed);
}

export function captureLocalBackupSnapshot(customStorage) {
  const target = resolveStorage(customStorage);
  if (!target) return null;
  const previous = new Map();
  for (const key of ACTIVE_LOCAL_STORAGE_KEYS) {
    previous.set(key, target.getItem(key));
  }
  return previous;
}

export function restoreLocalBackupSnapshot(previous, customStorage) {
  const target = resolveStorage(customStorage);
  if (!target || !(previous instanceof Map)) return false;
  return writeStorageAtomically(target, previous);
}

export function restoreFullBackup(payload, customStorage) {
  let backup;
  try {
    backup = validateBackupPayload(payload);
  } catch {
    return false;
  }
  const target = resolveStorage(customStorage);
  if (!target) return false;

  const writes = new Map(ACTIVE_LOCAL_STORAGE_KEYS.map((key) => [
    key,
    backup.storage[key] === null ? null : JSON.stringify(backup.storage[key]),
  ]));
  for (const deprecatedKey of DEPRECATED_KNOWLEDGE_STORAGE_KEYS) {
    writes.set(deprecatedKey, null);
  }
  return writeStorageAtomically(target, writes);
}

const SEMANTIC_DUPLICATE_THRESHOLD = 0.45;

function questionText(item) {
  return getRecordSearchableText(item, { includeAnswer: false, includeAliases: false, includeKeywords: true });
}
export function semanticDuplicate(left, right) {
  const a = prepareComparableText(questionText(left));
  const b = prepareComparableText(questionText(right));
  return Boolean(
    a.normalized &&
    b.normalized &&
    !hasConflictingTopicTokens(a, b) &&
    scorePreparedPair(a, b, SEMANTIC_DUPLICATE_THRESHOLD) >= SEMANTIC_DUPLICATE_THRESHOLD,
  );
}

function createSemanticPhraseIndex(initialEntries = []) {
  const phrases = [];
  const entryIndexedNormalized = new Map();
  const tokenPostings = new Map();
  const ngramPostings = new Map();
  let stampSeq = 0;
  let seenPhraseStamp = new Int32Array(256);

  const ensureSeenCapacity = (needed) => {
    if (needed <= seenPhraseStamp.length) return;
    let nextLen = seenPhraseStamp.length;
    while (nextLen < needed) nextLen *= 2;
    const grown = new Int32Array(nextLen);
    grown.set(seenPhraseStamp);
    seenPhraseStamp = grown;
  };

  const addPhrase = (entryIndex, rawPhrase, preparedOverride = null) => {
    const prepared = preparedOverride || (typeof rawPhrase === 'string' && rawPhrase.trim() ? prepareComparableText(rawPhrase) : null);
    if (!prepared?.normalized) return;
    let seenForEntry = entryIndexedNormalized.get(entryIndex);
    if (!seenForEntry) {
      seenForEntry = new Set();
      entryIndexedNormalized.set(entryIndex, seenForEntry);
    }
    if (seenForEntry.has(prepared.normalized)) return;
    seenForEntry.add(prepared.normalized);

    const phraseId = phrases.length;
    phrases.push({ entryIndex, prepared });
    ensureSeenCapacity(phrases.length);

    for (const token of prepared.tokens) {
      let bucket = tokenPostings.get(token);
      if (!bucket) {
        bucket = [];
        tokenPostings.set(token, bucket);
      }
      bucket.push(phraseId);
    }
    for (const gram of prepared.ngrams) {
      let bucket = ngramPostings.get(gram);
      if (!bucket) {
        bucket = [];
        ngramPostings.set(gram, bucket);
      }
      bucket.push(phraseId);
    }
  };

  const addEntry = (entry, entryIndex) => {
    if (!entry) return;
    const primaryQuestion = getRecordDisplayQuestion(entry);
    const preparedPrimary = primaryQuestion ? prepareComparableText(primaryQuestion) : null;
    if (preparedPrimary?.normalized) {
      addPhrase(entryIndex, primaryQuestion, preparedPrimary);
    }
    if (Array.isArray(entry.keywords) && isPrimaryKeywordList(entry.keywords)) {
      for (const kw of entry.keywords) {
        if (typeof kw !== 'string' || !kw.trim()) continue;
        const preparedKw = prepareComparableText(kw);
        if (!preparedKw.normalized) continue;
        if (!isSpecificKeywordComparable(preparedKw, preparedPrimary)) continue;
        addPhrase(entryIndex, kw, preparedKw);
      }
    }
  };

  for (let index = 0; index < initialEntries.length; index += 1) {
    addEntry(initialEntries[index], index);
  }

  const findMatch = (questionValue, entries) => {
    const qPrepared = prepareComparableText(questionValue);
    if (!qPrepared.normalized) return null;

    stampSeq += 1;
    if (stampSeq >= 0x7fffffff) {
      seenPhraseStamp.fill(0);
      stampSeq = 1;
    }
    const stamp = stampSeq;
    const candidatePhraseIds = [];

    for (const token of qPrepared.tokens) {
      const bucket = tokenPostings.get(token);
      if (!bucket) continue;
      for (let i = 0; i < bucket.length; i += 1) {
        const phraseId = bucket[i];
        if (seenPhraseStamp[phraseId] !== stamp) {
          seenPhraseStamp[phraseId] = stamp;
          candidatePhraseIds.push(phraseId);
        }
      }
    }

    const qNgramCount = qPrepared.ngrams.size;
    if (qNgramCount > 0) {
      const ngramBuckets = [];
      for (const gram of qPrepared.ngrams) {
        const bucket = ngramPostings.get(gram);
        if (bucket) ngramBuckets.push(bucket);
      }
      const minSharedNgrams = Math.max(1, Math.ceil((qNgramCount + 1) / 4));
      const maxSkip = Math.min(minSharedNgrams - 1, qNgramCount - 1);
      const missingCount = qNgramCount - ngramBuckets.length;
      const presentBudget = Math.max(0, (qNgramCount - maxSkip) - missingCount);
      if (presentBudget > 0 && ngramBuckets.length > 0) {
        if (ngramBuckets.length > presentBudget) {
          ngramBuckets.sort((a, b) => a.length - b.length);
        }
        const limit = Math.min(presentBudget, ngramBuckets.length);
        for (let bIdx = 0; bIdx < limit; bIdx += 1) {
          const bucket = ngramBuckets[bIdx];
          for (let i = 0; i < bucket.length; i += 1) {
            const phraseId = bucket[i];
            if (seenPhraseStamp[phraseId] !== stamp) {
              seenPhraseStamp[phraseId] = stamp;
              candidatePhraseIds.push(phraseId);
            }
          }
        }
      }
    }

    if (!candidatePhraseIds.length) return null;
    if (candidatePhraseIds.length > 1) {
      candidatePhraseIds.sort((a, b) => phrases[a].entryIndex - phrases[b].entryIndex);
    }

    for (let i = 0; i < candidatePhraseIds.length; i += 1) {
      const { entryIndex, prepared } = phrases[candidatePhraseIds[i]];
      if (hasConflictingTopicTokens(qPrepared, prepared)) continue;
      if (scorePreparedPair(qPrepared, prepared, SEMANTIC_DUPLICATE_THRESHOLD) >= SEMANTIC_DUPLICATE_THRESHOLD) {
        return { index: entryIndex, existing: entries[entryIndex] };
      }
    }
    return null;
  };

  return { addEntry, findMatch };
}

function validateExportCandidate(entry) {
  return Boolean(entry && typeof entry.question === 'string' && entry.question.trim() &&
    entry.question.length <= KNOWLEDGE_LIMITS.maxQuestionLength &&
    typeof entry.answer === 'string' && entry.answer.trim() &&
    entry.answer.length <= KNOWLEDGE_LIMITS.maxAnswerLength &&
    (entry.keywords === undefined || (Array.isArray(entry.keywords) &&
      entry.keywords.every((word) => typeof word === 'string'))));
}

function mergeExportKeywords(existingKeywords, question, entryKeywords) {
  const cleanQuestion = typeof question === 'string' ? question.trim() : '';
  const learnedSources = Array.isArray(entryKeywords) && entryKeywords.length
    ? entryKeywords
    : extractKeywords(cleanQuestion);
  return normalizeRecordKeywords(
    [
      ...(cleanQuestion && cleanQuestion.length <= KNOWLEDGE_LIMITS.maxKeywordLength ? [cleanQuestion] : []),
      ...learnedSources,
      ...(cleanQuestion.length > KNOWLEDGE_LIMITS.maxKeywordLength ? extractKeywords(cleanQuestion) : []),
      ...(Array.isArray(existingKeywords) ? existingKeywords : []),
    ],
    { fallbackText: cleanQuestion },
  );
}

function buildResolutionRecord({
  action,
  recordId,
  learnedId = '',
  question,
  previousQuestion = '',
  previousAnswer,
  selectedAnswer = null,
  deleteOld = false,
  deletedRecordId = '',
}) {
  return {
    action,
    recordId,
    ...(learnedId ? { learnedId } : {}),
    question,
    ...(previousQuestion ? { previousQuestion } : {}),
    previousAnswer,
    selectedAnswer,
    ...(deleteOld ? { deleteOld: true } : {}),
    ...(deletedRecordId ? { deletedRecordId } : {}),
  };
}

function normalizeConflictResolutionChoice(choice) {
  if (typeof choice === 'string') {
    const action = choice === 'keep_learned' ? 'replace' : choice;
    return ['replace', 'keep_separate', 'keep_existing', 'skip'].includes(action)
      ? { action, deleteOld: false }
      : null;
  }
  if (!choice || typeof choice !== 'object' || Array.isArray(choice)) return null;
  const rawAction = choice.action === 'keep_learned' ? 'replace' : choice.action;
  if (!['replace', 'keep_separate', 'keep_existing', 'skip'].includes(rawAction)) return null;
  return {
    action: rawAction,
    deleteOld: rawAction !== 'skip' && Boolean(choice.deleteOld),
  };
}

function allocateExportRecordId(ids, preferredId, learnedIndex) {
  let recordId = typeof preferredId === 'string' ? preferredId.trim() : '';
  if (!recordId || ids.has(recordId)) {
    let suffix = 1;
    recordId = `learned-${learnedIndex}-${suffix}`;
    while (ids.has(recordId)) recordId = `learned-${learnedIndex}-${++suffix}`;
  }
  if (typeof ids.add === 'function') ids.add(recordId);
  return recordId;
}

function applyVerifiedExportConflict(state, {
  existingIndex,
  entry,
  candidate,
  learnedId,
  learnedIndex,
  resolution,
}) {
  const { qaData, ids, semanticIndex, added, resolutions } = state;
  const existing = qaData[existingIndex];
  const existingQuestion = getRecordDisplayQuestion(existing);

  if (isSkipConflictResolution(resolution)) {
    qaData[existingIndex] = stampVerifiedRecord(existing, resolution);
    resolutions.push(buildResolutionRecord({
      action: resolution,
      recordId: existing.id,
      learnedId,
      question: candidate.question,
      previousAnswer: candidate.answer,
      selectedAnswer: resolution === 'skip' ? null : existing.answer,
    }));
    state.skipped += 1;
    return;
  }

  if (resolution === 'keep_separate') {
    const separateId = allocateExportRecordId(ids, learnedId, learnedIndex);
    const separateRecord = stampVerifiedRecord({
      id: separateId,
      keywords: mergeExportKeywords(null, candidate.question, entry.keywords),
      answer: candidate.answer,
    }, 'keep_separate');
    ids.set(separateId, qaData.length);
    added.push(separateRecord);
    qaData.push(separateRecord);
    semanticIndex.addEntry(separateRecord, qaData.length - 1);
    resolutions.push(buildResolutionRecord({
      action: 'keep_separate',
      recordId: separateId,
      learnedId,
      question: candidate.question,
      previousAnswer: existing.answer,
      selectedAnswer: candidate.answer,
    }));
    return;
  }

  const nextAction = resolution || 'replace';
  qaData[existingIndex] = stampVerifiedRecord({
    ...existing,
    keywords: mergeExportKeywords(existing.keywords, candidate.question, entry.keywords),
    answer: candidate.answer,
  }, nextAction);
  semanticIndex.addEntry(qaData[existingIndex], existingIndex);
  resolutions.push(buildResolutionRecord({
    action: 'replace',
    recordId: existing.id,
    learnedId,
    question: candidate.question,
    ...(existingQuestion && !areQuestionsEquivalent(existingQuestion, candidate.question)
      ? { previousQuestion: existingQuestion }
      : {}),
    previousAnswer: existing.answer,
    selectedAnswer: candidate.answer,
  }));
}

function initExportReportState(baseData, learnedEntries) {
  if (!baseData || typeof baseData !== 'object' || Array.isArray(baseData) ||
    !Array.isArray(baseData.qaData) || !Array.isArray(learnedEntries)) {
    throw new Error('Dữ liệu gốc hoặc danh sách kiến thức học không hợp lệ.');
  }
  const qaData = [...baseData.qaData];
  const ids = new Map(qaData.map((item, index) => [item?.id, index]).filter(([id]) => id));
  const semanticIndex = createSemanticPhraseIndex(qaData);
  return {
    originalCount: baseData.qaData.length,
    qaData,
    ids,
    semanticIndex,
    added: [],
    duplicates: [],
    conflicts: [],
    resolutions: [],
    skipped: 0,
  };
}

function stepExportReportEntry(state, entry, learnedIndex) {
  const { qaData, ids, semanticIndex, added, duplicates, conflicts, resolutions } = state;
  if (!validateExportCandidate(entry)) {
    conflicts.push({ learnedIndex, entry, reason: 'Câu hỏi, câu trả lời hoặc keywords không hợp lệ.' });
    return;
  }
  const cleanQuestion = getRecordDisplayQuestion(entry) || entry.question.trim();
  const candidate = { question: cleanQuestion, answer: entry.answer.trim() };
  const normalizedEntry = cleanQuestion === entry.question ? entry : { ...entry, question: cleanQuestion };
  const { verified: isVerified, conflictResolution: entryResolution } = normalizeRecordVerification(entry);
  const id = typeof entry.id === 'string' ? entry.id.trim() : '';
  const sameIdIndex = id ? ids.get(id) : undefined;
  if (sameIdIndex !== undefined) {
    const existing = qaData[sameIdIndex];
    const existingQuestion = getRecordDisplayQuestion(existing);
    const isEquivalent = areQuestionsEquivalent(existingQuestion, candidate.question) ||
      semanticDuplicate({ question: candidate.question, keywords: entry.keywords }, existing);
    if (isEquivalent) {
      if (existing.answer === candidate.answer) {
        if (isVerified) {
          qaData[sameIdIndex] = stampVerifiedRecord(existing, entryResolution);
        }
        duplicates.push({ learnedIndex, entry: normalizedEntry, existingIndex: sameIdIndex, existing, sameAnswer: true });
      } else if (isVerified && isSkipConflictResolution(entryResolution)) {
        applyVerifiedExportConflict(state, {
          existingIndex: sameIdIndex,
          entry,
          candidate,
          learnedId: id,
          learnedIndex,
          resolution: entryResolution,
        });
      } else {
        qaData[sameIdIndex] = stampVerifiedRecord({
          ...existing,
          keywords: mergeExportKeywords(existing.keywords, candidate.question, entry.keywords),
          answer: candidate.answer,
        }, entryResolution || 'replace');
        semanticIndex.addEntry(qaData[sameIdIndex], sameIdIndex);
        resolutions.push(buildResolutionRecord({
          action: 'replace',
          recordId: existing.id,
          learnedId: id,
          question: candidate.question,
          previousAnswer: existing.answer,
          selectedAnswer: candidate.answer,
        }));
      }
      return;
    }
    if (isVerified) {
      applyVerifiedExportConflict(state, {
        existingIndex: sameIdIndex,
        entry,
        candidate,
        learnedId: id,
        learnedIndex,
        resolution: entryResolution,
      });
      return;
    }
    conflicts.push({
      learnedIndex,
      entry: normalizedEntry,
      existingIndex: sameIdIndex,
      existing: { ...existing, question: existingQuestion },
      reason: 'Trùng ID với bản ghi hiện có nhưng nội dung câu hỏi khác; cần chọn cách xử lý.',
      sameAnswer: existing.answer === candidate.answer,
    });
    return;
  }
  const match = semanticIndex.findMatch(candidate.question, qaData);
  if (match) {
    if (match.existing.answer === candidate.answer) {
      if (isVerified) {
        qaData[match.index] = stampVerifiedRecord(match.existing, entryResolution);
      }
      duplicates.push({
        learnedIndex,
        entry: normalizedEntry,
        existingIndex: match.index,
        existing: { ...match.existing, question: getRecordDisplayQuestion(match.existing) },
        reason: 'Bản ghi trùng ngữ nghĩa và cùng câu trả lời.',
        sameAnswer: true,
      });
      return;
    }
    if (isVerified && (match.index < state.originalCount || entryResolution === 'keep_separate')) {
      applyVerifiedExportConflict(state, {
        existingIndex: match.index,
        entry,
        candidate,
        learnedId: id,
        learnedIndex,
        resolution: entryResolution,
      });
      return;
    }
    conflicts.push({
      learnedIndex,
      entry: normalizedEntry,
      existingIndex: match.index,
      existing: { ...match.existing, question: getRecordDisplayQuestion(match.existing) },
      reason: 'Câu hỏi gần nghĩa nhưng câu trả lời khác; cần chọn bản ghi giữ lại.',
      sameAnswer: false,
    });
    return;
  }
  if (!id || ids.has(id)) {
    conflicts.push({ learnedIndex, entry, reason: 'ID bị trống hoặc trùng với bản ghi khác.' });
    return;
  }
  ids.set(id, qaData.length);
  const record = {
    id,
    keywords: mergeExportKeywords(null, candidate.question, entry.keywords),
    answer: candidate.answer,
    ...pickRecordVerification(entry),
  };
  added.push(record);
  qaData.push(record);
  semanticIndex.addEntry(record, qaData.length - 1);
}

function finalizeExportReportState(baseData, learnedEntries, state) {
  const { qaData, added, duplicates, conflicts, resolutions, skipped } = state;
  return {
    data: { ...baseData, qaData },
    conflicts,
    duplicates,
    resolutions,
    stats: {
      original: baseData.qaData.length,
      learned: learnedEntries.length,
      added: added.length,
      duplicates: duplicates.length,
      conflicts: conflicts.length,
      skipped,
      total: qaData.length,
    },
  };
}

export function createKnowledgeExportReport(baseData, learnedEntries) {
  const state = initExportReportState(baseData, learnedEntries);
  for (let learnedIndex = 0; learnedIndex < learnedEntries.length; learnedIndex += 1) {
    stepExportReportEntry(state, learnedEntries[learnedIndex], learnedIndex);
  }
  return finalizeExportReportState(baseData, learnedEntries, state);
}

/**
 * @typedef {{
 *   suggestedQuestions?: Array<unknown>,
 *   legalSources?: Array<unknown>,
 *   qaData: Array<Record<string, unknown>>,
 *   [key: string]: unknown,
 * }} KnowledgeBasePayload
 *
 * @typedef {{
 *   data: KnowledgeBasePayload,
 *   conflicts: Array<Record<string, unknown>>,
 *   duplicates: Array<Record<string, unknown>>,
 *   resolutions: Array<Record<string, unknown>>,
 *   stats: Record<string, number>,
 * }} KnowledgeExportReport
 *
 * @param {KnowledgeBasePayload} baseData
 * @param {Array<Record<string, unknown>>} learnedEntries
 * @param {{
 *   onProgress?: (progress: { stage: string, processed: number, total: number }) => void,
 *   signal?: AbortSignal,
 *   chunkSize?: number,
 *   yieldBetweenChunks?: boolean,
 * }} [options]
 */
export async function createKnowledgeExportReportAsync(
  baseData,
  learnedEntries,
  { onProgress, signal, chunkSize = 40, yieldBetweenChunks = true } = {},
) {
  if (signal?.aborted) {
    throw createAbortError('Đã hủy quá trình xuất dữ liệu.');
  }
  const state = initExportReportState(baseData, learnedEntries);
  const total = learnedEntries.length;
  onProgress?.({ stage: 'scan', processed: 0, total });

  for (let learnedIndex = 0; learnedIndex < total; learnedIndex += 1) {
    if (signal?.aborted) {
      throw createAbortError('Đã hủy quá trình xuất dữ liệu.');
    }
    stepExportReportEntry(state, learnedEntries[learnedIndex], learnedIndex);
    const processed = learnedIndex + 1;
    if (processed % chunkSize === 0 || processed === total) {
      onProgress?.({ stage: 'scan', processed, total });
      if (yieldBetweenChunks && processed < total) {
        await yieldToMainThread();
      }
    }
  }
  return finalizeExportReportState(baseData, learnedEntries, state);
}

/**
 * @param {KnowledgeBasePayload} baseData
 * @param {Array<Record<string, unknown>>} learnedEntries
 * @param {Array<string | { action: string, deleteOld?: boolean }>} resolutions
 * @param {KnowledgeExportReport | null} [precomputedReport]
 */
function stripDeletedRecordId(item) {
  const clone = { ...item };
  delete clone.deletedRecordId;
  return clone;
}

/**
 * @param {Record<string, any>} baseData
 * @param {Array<Record<string, any>>} learnedEntries
 * @param {Array<string | Record<string, any>>} resolutions
 * @param {Record<string, any> | null} [precomputedReport]
 */
export function resolveKnowledgeExportConflicts(baseData, learnedEntries, resolutions, precomputedReport = null) {
  const report = precomputedReport &&
    precomputedReport.data &&
    Array.isArray(precomputedReport.conflicts) &&
    Array.isArray(precomputedReport.resolutions) &&
    precomputedReport.stats?.learned === learnedEntries.length
    ? precomputedReport
    : createKnowledgeExportReport(baseData, learnedEntries);
  if (!report.conflicts.length) return report;

  if (!Array.isArray(resolutions) || resolutions.length !== report.conflicts.length) {
    return report;
  }
  const normalizedChoices = resolutions.map(normalizeConflictResolutionChoice);
  if (normalizedChoices.some((choice) => !choice)) {
    return report;
  }
  if (report.conflicts.some((conflict, index) =>
    ['replace', 'keep_separate'].includes(normalizedChoices[index].action) &&
    !validateExportCandidate(conflict.entry))) {
    return report;
  }

  const qaData = [...report.data.qaData];
  const ids = new Set(qaData.map((item) => item?.id).filter(Boolean));
  const deletedIndices = new Set();
  const resolvedRecords = [...report.resolutions];
  const replacedRecordIds = new Set(
    resolvedRecords
      .filter((item) => item?.action === 'replace' && item.recordId)
      .map((item) => item.recordId),
  );
  let added = report.stats.added;
  let skipped = report.stats.skipped || 0;

  const allocateUniqueId = (preferredId, learnedIndex) => allocateExportRecordId(ids, preferredId, learnedIndex);

  report.conflicts.forEach((conflict, index) => {
    const choice = normalizedChoices[index];
    const { entry, learnedIndex } = conflict;
    if (!validateExportCandidate(entry)) {
      skipped += 1;
      return;
    }
    const cleanQuestion = getRecordDisplayQuestion(entry) || entry.question.trim();
    const candidate = { question: cleanQuestion, answer: entry.answer.trim() };
    const requestedId = typeof entry.id === 'string' ? entry.id.trim() : '';
    const hasExistingTarget = Number.isInteger(conflict.existingIndex) &&
      conflict.existingIndex >= 0 &&
      conflict.existingIndex < qaData.length;

    if (isSkipConflictResolution(choice.action)) {
      if (hasExistingTarget) {
        const target = qaData[conflict.existingIndex];
        const stampedAction = replacedRecordIds.has(target.id) ? 'replace' : choice.action;
        qaData[conflict.existingIndex] = stampVerifiedRecord(target, stampedAction);
        resolvedRecords.push(buildResolutionRecord({
          action: choice.action,
          recordId: target.id,
          learnedId: requestedId,
          question: candidate.question,
          previousAnswer: candidate.answer,
          ...(choice.action === 'keep_existing'
            ? { selectedAnswer: target.answer, deleteOld: choice.deleteOld }
            : {}),
        }));
      }
      skipped += 1;
      return;
    }

    if (choice.action === 'keep_separate') {
      const separateId = allocateUniqueId(requestedId, learnedIndex);
      qaData.push(stampVerifiedRecord({
        id: separateId,
        keywords: mergeExportKeywords(null, candidate.question, entry.keywords),
        answer: candidate.answer,
      }, 'keep_separate'));
      added += 1;
      let deletedRecordId = '';
      if (choice.deleteOld && hasExistingTarget) {
        deletedIndices.add(conflict.existingIndex);
        deletedRecordId = qaData[conflict.existingIndex].id;
      }
      resolvedRecords.push(buildResolutionRecord({
        action: 'keep_separate',
        recordId: separateId,
        learnedId: requestedId,
        question: candidate.question,
        previousAnswer: hasExistingTarget ? qaData[conflict.existingIndex].answer : '',
        selectedAnswer: candidate.answer,
        deleteOld: choice.deleteOld,
        deletedRecordId,
      }));
      return;
    }

    if (hasExistingTarget) {
      deletedIndices.delete(conflict.existingIndex);
      const target = qaData[conflict.existingIndex];
      const previousAnswer = target.answer;
      const previousQuestion = getRecordDisplayQuestion(target);
      qaData[conflict.existingIndex] = stampVerifiedRecord({
        ...target,
        keywords: mergeExportKeywords(target.keywords, candidate.question, entry.keywords),
        answer: candidate.answer,
      }, 'replace');
      replacedRecordIds.add(target.id);
      let deletedRecordId = '';
      if (choice.deleteOld && requestedId && requestedId !== target.id) {
        for (let qIdx = 0; qIdx < qaData.length; qIdx += 1) {
          if (qIdx !== conflict.existingIndex && qaData[qIdx]?.id === requestedId) {
            deletedIndices.add(qIdx);
            deletedRecordId = requestedId;
          }
        }
      }
      resolvedRecords.push(buildResolutionRecord({
        action: 'replace',
        recordId: target.id,
        learnedId: requestedId,
        question: candidate.question,
        ...(previousQuestion && !areQuestionsEquivalent(previousQuestion, candidate.question)
          ? { previousQuestion }
          : {}),
        previousAnswer,
        selectedAnswer: candidate.answer,
        deleteOld: choice.deleteOld,
        deletedRecordId,
      }));
      return;
    }

    const addedId = allocateUniqueId(requestedId, learnedIndex);
    qaData.push(stampVerifiedRecord({
      id: addedId,
      keywords: mergeExportKeywords(null, candidate.question, entry.keywords),
      answer: candidate.answer,
    }, 'replace'));
    added += 1;
    resolvedRecords.push(buildResolutionRecord({
      action: 'replace',
      recordId: addedId,
      learnedId: requestedId,
      question: candidate.question,
      previousAnswer: '',
      selectedAnswer: candidate.answer,
      deleteOld: choice.deleteOld,
    }));
  });

  const finalQaData = deletedIndices.size
    ? qaData.filter((_, index) => !deletedIndices.has(index))
    : qaData;
  const remainingIds = new Set(finalQaData.map((item) => item?.id).filter(Boolean));
  const sanitizedResolutions = resolvedRecords.map((item) => (
    item.deletedRecordId && remainingIds.has(item.deletedRecordId)
      ? stripDeletedRecordId(item)
      : item
  ));

  const data = { ...baseData, qaData: finalQaData };
  return {
    data,
    conflicts: [],
    duplicates: report.duplicates,
    resolutions: sanitizedResolutions,
    stats: {
      ...report.stats,
      added,
      conflicts: 0,
      total: finalQaData.length,
      skipped,
    },
  };
}

function triggerJsonBlobDownload(blob, fileName) {
  const fileUrl = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = fileUrl;
  link.download = fileName;
  document.body.appendChild(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL?.(fileUrl), 60000);
}

function hasLargeArraySubtree(value, threshold, cache = new WeakMap(), visiting = new WeakSet()) {
  if (!value || typeof value !== 'object') return false;
  if (cache.has(value)) return cache.get(value);
  if (visiting.has(value)) return false;
  visiting.add(value);
  let result = false;
  if (Array.isArray(value)) {
    result = value.length > threshold || value.some((item) => hasLargeArraySubtree(item, threshold, cache, visiting));
  } else {
    const keys = Object.keys(value);
    for (let index = 0; index < keys.length; index += 1) {
      if (hasLargeArraySubtree(value[keys[index]], threshold, cache, visiting)) {
        result = true;
        break;
      }
    }
  }
  visiting.delete(value);
  cache.set(value, result);
  return result;
}

function indentMultilineJson(jsonString, indentUnit) {
  return indentUnit ? jsonString.replace(/\n/g, `\n${indentUnit}`) : jsonString;
}

async function appendPrettyJsonParts(parts, value, indentLevel, chunkSize, subtreeCache = new WeakMap()) {
  const indent = '  '.repeat(indentLevel);
  if (!hasLargeArraySubtree(value, chunkSize, subtreeCache)) {
    parts.push(indentMultilineJson(JSON.stringify(value, null, 2), indent));
    return;
  }

  if (Array.isArray(value)) {
    if (value.length === 0) {
      parts.push('[]');
      return;
    }
    const childIndent = '  '.repeat(indentLevel + 1);
    parts.push('[\n');
    for (let index = 0; index < value.length; index += 1) {
      const element = value[index];
      if (index > 0) parts.push(',\n');
      parts.push(childIndent);
      if (element === undefined || typeof element === 'function' || typeof element === 'symbol') {
        parts.push('null');
      } else if (hasLargeArraySubtree(element, chunkSize, subtreeCache)) {
        await appendPrettyJsonParts(parts, element, indentLevel + 1, chunkSize, subtreeCache);
      } else {
        parts.push(indentMultilineJson(JSON.stringify(element, null, 2), childIndent));
      }
      if ((index + 1) % chunkSize === 0) {
        await yieldToMainThread();
      }
    }
    parts.push(`\n${indent}]`);
    return;
  }

  const serializableKeys = Object.keys(value).filter((key) => {
    const prop = value[key];
    return prop !== undefined && typeof prop !== 'function' && typeof prop !== 'symbol';
  });
  if (serializableKeys.length === 0) {
    parts.push('{}');
    return;
  }
  const childIndent = '  '.repeat(indentLevel + 1);
  parts.push('{\n');
  for (let index = 0; index < serializableKeys.length; index += 1) {
    const key = serializableKeys[index];
    if (index > 0) parts.push(',\n');
    parts.push(`${childIndent}${JSON.stringify(key)}: `);
    await appendPrettyJsonParts(parts, value[key], indentLevel + 1, chunkSize, subtreeCache);
  }
  parts.push(`\n${indent}}`);
}

function ensureWellFormedJsonParts(parts) {
  for (let index = 0; index < parts.length; index += 1) {
    parts[index] = sanitizeWellFormedString(parts[index]);
  }
  return parts;
}

export async function serializeJsonBlobAsync(data, { chunkSize = 500 } = {}) {
  const parts = [];
  await appendPrettyJsonParts(parts, data, 0, chunkSize, new WeakMap());
  return new Blob(ensureWellFormedJsonParts(parts), { type: 'application/json;charset=utf-8' });
}

export async function downloadJsonFileAsync(data, fileName, { chunkSize = 500 } = {}) {
  const file = await serializeJsonBlobAsync(data, { chunkSize });
  triggerJsonBlobDownload(file, fileName);
}

export function downloadJsonFile(data, fileName) {
  const jsonText = sanitizeWellFormedString(JSON.stringify(data, null, 2));
  const file = new Blob([jsonText], {
    type: 'application/json;charset=utf-8',
  });
  triggerJsonBlobDownload(file, fileName);
}

