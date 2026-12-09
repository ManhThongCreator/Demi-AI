export function normalizeText(text) {
  if (typeof text !== 'string') return '';
  return text
    .normalize('NFC')
    .toLowerCase()
    .replace(/[\p{P}\p{S}]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function normalizeSearchText(text) {
  return normalizeText(text)
    .normalize('NFD')
    .replace(/(\p{Script=Latin})\p{M}+/gu, '$1')
    .normalize('NFC');
}

export function extractKeywords(text) {
  const value = normalizeText(text);
  if (!value) return [];
  return [...new Set(value.match(/[\p{L}\p{M}\p{N}]+/gu) || [])];
}

export function uniqueTrimmedStrings(values, maxItems = Infinity) {
  if (!Array.isArray(values)) return [];
  const result = [];
  const seen = new Set();
  for (const value of values) {
    if (typeof value !== 'string') continue;
    const trimmed = value.trim();
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    result.push(trimmed);
    if (result.length >= maxItems) break;
  }
  return result;
}

/**
 * @param {unknown} keywordSources
 * @param {{ fallbackText?: string, maxItems?: number, maxLength?: number, truncateLong?: boolean }} [options]
 */
export function normalizeRecordKeywords(
  keywordSources = [],
  {
    fallbackText = '',
    maxItems = KNOWLEDGE_RECORD_LIMITS.maxKeywordsPerEntry,
    maxLength = KNOWLEDGE_RECORD_LIMITS.maxKeywordLength,
    truncateLong = false,
  } = {},
) {
  const result = [];
  const seenLower = new Set();
  const tryAdd = (rawValue) => {
    if (result.length >= maxItems || typeof rawValue !== 'string') return;
    let trimmed = rawValue.trim();
    if (!trimmed) return;
    if (trimmed.length > maxLength) {
      if (!truncateLong) return;
      trimmed = sliceTextHeadSafe(trimmed, maxLength).trim();
      if (!trimmed) return;
    }
    const dedupeKey = trimmed.normalize('NFC').toLowerCase();
    if (seenLower.has(dedupeKey)) return;
    seenLower.add(dedupeKey);
    result.push(trimmed);
  };

  if (Array.isArray(keywordSources)) {
    for (const item of keywordSources) {
      tryAdd(item);
      if (result.length >= maxItems) break;
    }
  }

  if (result.length === 0 && typeof fallbackText === 'string' && fallbackText.trim()) {
    for (const token of extractKeywords(fallbackText)) {
      tryAdd(token);
      if (result.length >= maxItems) break;
    }
    if (result.length === 0) {
      const bounded = sliceTextHeadSafe(fallbackText.trim(), maxLength).trim();
      tryAdd(bounded);
    }
  }

  return result;
}

export function areQuestionsEquivalent(left, right) {
  const normLeft = normalizeText(left);
  const normRight = normalizeText(right);
  if (normLeft || normRight) return normLeft === normRight;
  return String(left ?? '').trim() === String(right ?? '').trim();
}

export function getRecordDisplayQuestion(record) {
  if (!record || typeof record !== 'object') return '';
  const keywords = Array.isArray(record.keywords)
    ? record.keywords
        .filter((word) => typeof word === 'string' && word.trim())
        .map((word) => word.trim())
    : [];
  const rawQuestion = typeof record.question === 'string' ? record.question.trim() : '';
  if (rawQuestion) {
    // Heal records whose stored question was previously synthesized by joining all keywords.
    if (keywords.length > 1 && rawQuestion === keywords.join(' ')) {
      return keywords[0];
    }
    return rawQuestion;
  }
  const rawTitle = typeof record.title === 'string' ? record.title.trim() : '';
  if (rawTitle) return rawTitle;
  return keywords[0] || '';
}

export function sliceTextHeadSafe(text, maxLength) {
  if (typeof text !== 'string' || maxLength <= 0) return '';
  if (text.length <= maxLength) {
    return typeof text.toWellFormed === 'function' ? text.toWellFormed() : text;
  }
  let sliced = text.slice(0, maxLength);
  if (sliced.length > 0) {
    const lastCode = sliced.charCodeAt(sliced.length - 1);
    if (lastCode >= 0xd800 && lastCode <= 0xdbff) {
      sliced = sliced.slice(0, -1);
    }
  }
  return typeof sliced.toWellFormed === 'function' ? sliced.toWellFormed() : sliced;
}

export function sliceTextTailSafe(text, maxLength) {
  if (typeof text !== 'string' || maxLength <= 0) return '';
  if (text.length <= maxLength) {
    return typeof text.toWellFormed === 'function' ? text.toWellFormed() : text;
  }
  let sliced = text.slice(-maxLength);
  if (sliced.length > 0) {
    const firstCode = sliced.charCodeAt(0);
    if (firstCode >= 0xdc00 && firstCode <= 0xdfff) {
      sliced = sliced.slice(1);
    }
  }
  return typeof sliced.toWellFormed === 'function' ? sliced.toWellFormed() : sliced;
}

export function getSurrogateSafeSliceIndex(text, index) {
  if (typeof text !== 'string' || index <= 0) return 0;
  if (index >= text.length) return text.length;
  const prevCode = text.charCodeAt(index - 1);
  if (prevCode >= 0xd800 && prevCode <= 0xdbff) {
    return index + 1;
  }
  return index;
}

export function createKnowledgeSignature(data) {
  const qaData = Array.isArray(data?.qaData) ? data.qaData : [];
  const suggestedQuestions = Array.isArray(data?.suggestedQuestions) ? data.suggestedQuestions : [];
  if (qaData.length <= 100 && suggestedQuestions.length <= 50) {
    return JSON.stringify(data);
  }
  const firstQa = qaData[0];
  const midQa = qaData[Math.floor(qaData.length / 2)];
  const lastQa = qaData[qaData.length - 1];
  const firstSuggested = suggestedQuestions[0];
  const lastSuggested = suggestedQuestions[suggestedQuestions.length - 1];
  return JSON.stringify({
    version: data?.version ?? data?.schemaVersion ?? null,
    qaLength: qaData.length,
    suggestedLength: suggestedQuestions.length,
    qaSamples: [firstQa, midQa, lastQa].map((item) => ({
      id: item?.id ?? null,
      question: item?.question ?? null,
      answerLength: typeof item?.answer === 'string' ? item.answer.length : 0,
    })),
    suggestedSamples: [firstSuggested, lastSuggested].map((item) => item?.id ?? item?.question ?? null),
  });
}

export function canonicalizeValue(value) {
  if (Array.isArray(value)) return value.map(canonicalizeValue);
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(
    Object.keys(value)
      .filter((key) => key !== '__proto__')
      .sort()
      .map((key) => [key, canonicalizeValue(value[key])])
  );
}

export function formatErrorMessage(error, fallback = 'Lỗi không xác định.') {
  return error instanceof Error ? error.message : fallback;
}

export function formatLocaleCount(value, locale = 'vi-VN') {
  const numeric = Number(value);
  return (Number.isFinite(numeric) ? numeric : 0).toLocaleString(locale);
}

export function createAbortError(message = 'Thao tác đã bị hủy.') {
  const error = new Error(message);
  error.name = 'AbortError';
  return error;
}

export const KNOWLEDGE_SOURCES = Object.freeze(['bundled', 'custom', 'learned', 'pack']);
export const KNOWLEDGE_VERSION_STATUSES = Object.freeze(['active', 'superseded']);
export const KNOWLEDGE_REVIEW_STATUSES = Object.freeze(['pending_review', 'accepted', 'rejected', 'stale']);

export const KNOWLEDGE_RECORD_LIMITS = Object.freeze({
  maxEntries: 1000000,
  maxKeywordsPerEntry: 30,
  maxKeywordLength: 120,
  maxQuestionLength: 500,
  maxAnswerLength: 10000,
});

export function isValidKnowledgeSource(source) {
  return typeof source === 'string' && KNOWLEDGE_SOURCES.includes(source);
}

export function assertValidKnowledgeSource(source, message = `Invalid knowledge source: ${source}.`) {
  if (!isValidKnowledgeSource(source)) {
    throw new Error(message);
  }
  return source;
}

export function validateKnowledgeQuestionAndAnswer(entry) {
  if (!entry || typeof entry.question !== 'string' || !entry.question.trim()) {
    return { valid: false, error: 'Câu hỏi không được để trống.' };
  }
  if (entry.question.trim().length > KNOWLEDGE_RECORD_LIMITS.maxQuestionLength) {
    return { valid: false, error: `Câu hỏi tối đa ${KNOWLEDGE_RECORD_LIMITS.maxQuestionLength} ký tự.` };
  }
  if (typeof entry.answer !== 'string' || !entry.answer.trim()) {
    return { valid: false, error: 'Câu trả lời không được để trống.' };
  }
  if (entry.answer.trim().length > KNOWLEDGE_RECORD_LIMITS.maxAnswerLength) {
    return { valid: false, error: 'Câu trả lời tối đa 10.000 ký tự.' };
  }
  return { valid: true };
}

export function isValidVersionRecord(version) {
  return Boolean(
    version &&
    isValidKnowledgeSource(version.source) &&
    typeof version.recordId === 'string' && version.recordId.trim() &&
    typeof version.versionId === 'string' && version.versionId.trim() &&
    version.content && typeof version.content === 'object' &&
    version.content.id === version.recordId &&
    typeof version.content.question === 'string' &&
    typeof version.content.answer === 'string' &&
    KNOWLEDGE_VERSION_STATUSES.includes(version.status) &&
    typeof version.createdAt === 'string' && !Number.isNaN(Date.parse(version.createdAt)) &&
    typeof version.recordedAt === 'string' && !Number.isNaN(Date.parse(version.recordedAt))
  );
}

export function isValidReviewProposal(proposal) {
  return Boolean(
    proposal &&
    typeof proposal.proposalId === 'string' && proposal.proposalId.trim() &&
    isValidKnowledgeSource(proposal.source) &&
    typeof proposal.recordId === 'string' && proposal.recordId.trim() &&
    proposal.originalRecord && proposal.proposedRecord &&
    proposal.originalRecord.id === proposal.recordId &&
    typeof proposal.originalRecord.question === 'string' &&
    typeof proposal.originalRecord.answer === 'string' &&
    proposal.proposedRecord.id === proposal.recordId &&
    typeof proposal.proposedRecord.question === 'string' &&
    typeof proposal.proposedRecord.answer === 'string' &&
    typeof proposal.basedOnVersionId === 'string' && proposal.basedOnVersionId &&
    KNOWLEDGE_REVIEW_STATUSES.includes(proposal.status) &&
    typeof proposal.createdAt === 'string' && !Number.isNaN(Date.parse(proposal.createdAt))
  );
}

export function getRecordEmbeddingInput(record) {
  return [
    record?.question || '',
    record?.answer || '',
    ...(Array.isArray(record?.aliases) ? record.aliases : []),
    ...(Array.isArray(record?.keywords) ? record.keywords : []),
  ].join(' ');
}

export function stripDerivedRecordFields(record, extraKeys = []) {
  const snapshot = { ...record };
  delete snapshot.tokens;
  delete snapshot.sourceTokenIds;
  for (const key of extraKeys) {
    delete snapshot[key];
  }
  return snapshot;
}

const DERIVED_VERSION_SNAPSHOT_FIELDS = new Set([
  'normalizedQuestion',
  'normalizedAliases',
  'tokens',
  'sourceTokenIds',
  'vectorKeys',
  'pretrainedVector',
  'pretrainedEmbedding',
  'updatedAt',
]);

export function createRecordVersionSnapshot(record, extraDerivedKeys = []) {
  if (!record || typeof record !== 'object' || Array.isArray(record)) return record;
  const ignoredKeys = extraDerivedKeys.length
    ? new Set([...DERIVED_VERSION_SNAPSHOT_FIELDS, ...extraDerivedKeys])
    : DERIVED_VERSION_SNAPSHOT_FIELDS;
  return canonicalizeValue(Object.fromEntries(
    Object.entries(record).filter(([key]) => !ignoredKeys.has(key))
  ));
}

export function hasValidKnowledgeHistoryEntries(versions = [], reviews = []) {
  const validVersions = Array.isArray(versions) && versions.every((version) =>
    version && typeof version.source === 'string' &&
    typeof version.recordId === 'string' && typeof version.versionId === 'string'
  );
  const validReviews = Array.isArray(reviews) && reviews.every((proposal) =>
    proposal && typeof proposal.proposalId === 'string'
  );
  return validVersions && validReviews;
}

export function collectUniqueApprovedRecords(groups, source = null, predicate = null) {
  const unique = new Map();
  for (const group of groups) {
    for (const record of group) {
      if (!record || record.status !== 'approved' || (source && record.source !== source)) continue;
      if (predicate && !predicate(record)) continue;
      unique.set(JSON.stringify([record.source, record.id]), record);
    }
  }
  return [...unique.values()];
}

const SOURCE_PRIORITY = Object.freeze({ learned: 3, custom: 2, bundled: 1, pack: 0 });

export async function collectPaginatedRecords(fetchPage, { initialCursor = null } = {}) {
  const records = [];
  let cursor = initialCursor;
  while (true) {
    const page = await fetchPage(cursor);
    records.push(...page.records);
    if (!page.hasMore) return records;
    cursor = page.nextCursor;
  }
}

export function buildRecordSearchTokens(record, source, id) {
  const aliases = uniqueTrimmedStrings([
    ...(Array.isArray(record.aliases) ? record.aliases : []),
    ...(Array.isArray(record.keywords) ? record.keywords : []),
  ], 100);
  const normalizedQuestion = normalizeText(record.question || '');
  const normalizedAliases = uniqueTrimmedStrings(
    aliases.map(normalizeText).filter((value) => value && value !== normalizedQuestion),
    100,
  );
  const tokenText = [
    record.question || '',
    record.answer || '',
    ...aliases,
    record.title || '',
    ...(Array.isArray(record.tags) ? record.tags : []),
  ].join(' ');
  const tokens = uniqueTrimmedStrings([
    ...normalizeText(tokenText).split(' '),
    ...normalizeSearchText(tokenText).split(' '),
  ].filter(Boolean), 160);
  return {
    aliases,
    normalizedQuestion,
    normalizedAliases,
    tokens,
    sourceTokenIds: tokens.map((token) => `${source}|${token}|${encodeURIComponent(id)}`),
  };
}

export function matchesRecordSearchQuery(
  record,
  normalizedQuery,
  foldedQuery = normalizeSearchText(normalizedQuery),
) {
  const searchable = [
    record.question,
    record.answer,
    ...(Array.isArray(record.keywords) ? record.keywords : []),
    ...(Array.isArray(record.aliases) ? record.aliases : []),
  ].join(' ');
  return normalizeText(searchable).includes(normalizedQuery) ||
    normalizeSearchText(searchable).includes(foldedQuery);
}

export function getRecordCategory(record) {
  const raw = typeof record?.categoryId === 'string' && record.categoryId.trim()
    ? record.categoryId.trim()
    : (typeof record?.category === 'string' && record.category.trim() ? record.category.trim() : 'general');
  return raw;
}

export function normalizeCategoryFilter(categoryId = '') {
  if (typeof categoryId !== 'string') return '';
  const trimmed = categoryId.trim();
  return trimmed && trimmed !== 'all' ? trimmed : '';
}

export function matchesRecordCategory(record, categoryId = '') {
  const normalized = normalizeCategoryFilter(categoryId);
  if (!normalized) return true;
  return getRecordCategory(record) === normalized;
}

function tokenizeForDiff(text) {
  if (typeof text !== 'string' || !text) return [];
  return text.match(/\S+\s*|\s+/g) || [];
}

function pushDiffSegment(segments, type, text) {
  if (!text) return;
  const previous = segments[segments.length - 1];
  if (previous && previous.type === type) {
    previous.text += text;
  } else {
    segments.push({ type, text });
  }
}

export function computeTextDiff(beforeText = '', afterText = '') {
  const safeBefore = typeof beforeText === 'string' ? beforeText : '';
  const safeAfter = typeof afterText === 'string' ? afterText : '';
  if (safeBefore === safeAfter) {
    return {
      changed: false,
      beforeSegments: safeBefore ? [{ type: 'same', text: safeBefore }] : [],
      afterSegments: safeAfter ? [{ type: 'same', text: safeAfter }] : [],
    };
  }
  const left = tokenizeForDiff(safeBefore);
  const right = tokenizeForDiff(safeAfter);
  if (!left.length) {
    return {
      changed: Boolean(right.length),
      beforeSegments: [],
      afterSegments: safeAfter ? [{ type: 'added', text: safeAfter }] : [],
    };
  }
  if (!right.length) {
    return {
      changed: true,
      beforeSegments: safeBefore ? [{ type: 'removed', text: safeBefore }] : [],
      afterSegments: [],
    };
  }

  let prefix = 0;
  while (prefix < left.length && prefix < right.length && left[prefix] === right[prefix]) {
    prefix += 1;
  }
  let suffix = 0;
  while (
    suffix < left.length - prefix &&
    suffix < right.length - prefix &&
    left[left.length - 1 - suffix] === right[right.length - 1 - suffix]
  ) {
    suffix += 1;
  }

  const midLeft = left.slice(prefix, left.length - suffix);
  const midRight = right.slice(prefix, right.length - suffix);
  const prefixText = left.slice(0, prefix).join('');
  const suffixText = suffix > 0 ? left.slice(left.length - suffix).join('') : '';

  const beforeSegments = [];
  const afterSegments = [];
  if (prefixText) {
    pushDiffSegment(beforeSegments, 'same', prefixText);
    pushDiffSegment(afterSegments, 'same', prefixText);
  }

  if (midLeft.length * midRight.length <= 24000) {
    const rows = midLeft.length + 1;
    const cols = midRight.length + 1;
    const dp = new Uint16Array(rows * cols);
    for (let i = midLeft.length - 1; i >= 0; i -= 1) {
      for (let j = midRight.length - 1; j >= 0; j -= 1) {
        dp[i * cols + j] = midLeft[i] === midRight[j]
          ? 1 + dp[(i + 1) * cols + (j + 1)]
          : Math.max(dp[(i + 1) * cols + j], dp[i * cols + (j + 1)]);
      }
    }
    let i = 0;
    let j = 0;
    while (i < midLeft.length && j < midRight.length) {
      if (midLeft[i] === midRight[j]) {
        pushDiffSegment(beforeSegments, 'same', midLeft[i]);
        pushDiffSegment(afterSegments, 'same', midRight[j]);
        i += 1;
        j += 1;
      } else if (dp[(i + 1) * cols + j] >= dp[i * cols + (j + 1)]) {
        pushDiffSegment(beforeSegments, 'removed', midLeft[i]);
        i += 1;
      } else {
        pushDiffSegment(afterSegments, 'added', midRight[j]);
        j += 1;
      }
    }
    while (i < midLeft.length) {
      pushDiffSegment(beforeSegments, 'removed', midLeft[i]);
      i += 1;
    }
    while (j < midRight.length) {
      pushDiffSegment(afterSegments, 'added', midRight[j]);
      j += 1;
    }
  } else {
    if (midLeft.length) pushDiffSegment(beforeSegments, 'removed', midLeft.join(''));
    if (midRight.length) pushDiffSegment(afterSegments, 'added', midRight.join(''));
  }

  if (suffixText) {
    pushDiffSegment(beforeSegments, 'same', suffixText);
    pushDiffSegment(afterSegments, 'same', suffixText);
  }

  return { changed: true, beforeSegments, afterSegments };
}

export function selectRarestKeys(counts, maxKeys = 6, keyField = 'key') {
  return counts
    .filter((item) => item.count > 0)
    .sort((left, right) => left.count - right.count || left[keyField].localeCompare(right[keyField]))
    .slice(0, maxKeys);
}

export function rankLexicalCandidates(
  rawRecords,
  { queryTokens, normalizedQuery, source = null, maxCandidates = 1200 },
) {
  const byIdentity = new Map();
  for (const record of rawRecords) {
    if (!record || record.status !== 'approved' || (source && record.source !== source)) continue;
    const identity = `${record.id}::${record.normalizedQuestion}`;
    const existing = byIdentity.get(identity);
    if (!existing || (SOURCE_PRIORITY[record.source] ?? 0) > (SOURCE_PRIORITY[existing.source] ?? 0)) {
      byIdentity.set(identity, record);
    }
  }
  return [...byIdentity.values()]
    .map((record) => {
      const recordTokens = new Set(record.tokens || []);
      const matchedTokenCount = queryTokens.reduce(
        (count, token) => count + Number(recordTokens.has(token)),
        0,
      );
      return {
        record,
        exactQuestion: Number(record.normalizedQuestion === normalizedQuery),
        exactAlias: Number(record.normalizedAliases?.includes(normalizedQuery)),
        matchedTokenCount,
        tokenCoverage: matchedTokenCount / Math.max(1, queryTokens.length),
      };
    })
    .sort((left, right) =>
      right.exactQuestion - left.exactQuestion ||
      right.exactAlias - left.exactAlias ||
      right.tokenCoverage - left.tokenCoverage ||
      right.matchedTokenCount - left.matchedTokenCount ||
      (SOURCE_PRIORITY[right.record.source] ?? 0) - (SOURCE_PRIORITY[left.record.source] ?? 0) ||
      left.record.id.localeCompare(right.record.id)
    )
    .slice(0, maxCandidates)
    .map(({ record }) => record);
}

export function rankVectorMatches(records, scoreFn, { limit = 20, minScore = 0.05 } = {}) {
  return records
    .map((record) => ({ record, score: scoreFn(record) }))
    .filter((item) => item.score >= minScore)
    .sort((left, right) =>
      right.score - left.score ||
      String(left.record.source || '').localeCompare(String(right.record.source || '')) ||
      String(left.record.id || '').localeCompare(String(right.record.id || ''))
    )
    .slice(0, limit);
}

export function mergeHybridRankedCandidates(vectorResults, lexicalRecords, maxCandidates) {
  const merged = new Map();
  for (const item of vectorResults) {
    const record = item.record;
    merged.set(JSON.stringify([record.source, record.id]), record);
  }
  for (const record of lexicalRecords) {
    const identity = JSON.stringify([record.source, record.id]);
    if (!merged.has(identity)) merged.set(identity, record);
  }
  return [...merged.values()].slice(0, maxCandidates);
}

export function isWasmMultiThreadingSupported() {
  const isolated = typeof self !== 'undefined'
    ? Boolean(self.crossOriginIsolated)
    : Boolean(typeof globalThis !== 'undefined' && globalThis.crossOriginIsolated);
  return isolated && typeof SharedArrayBuffer !== 'undefined';
}

export function resolveOptimalWasmThreads() {
  if (!isWasmMultiThreadingSupported()) return 1;
  const cores = typeof navigator !== 'undefined'
    ? (Number(navigator.hardwareConcurrency) || 4)
    : 4;
  if (cores <= 2) return Math.max(1, cores);
  return Math.min(8, cores - 1);
}

export function configureOnnxWasmPaths(transformers, device = 'wasm') {
  const wasmEnv = transformers?.env?.backends?.onnx?.wasm;
  if (!wasmEnv) return;
  wasmEnv.proxy = false;
  wasmEnv.simd = true;
  wasmEnv.numThreads = device === 'webgpu' ? 1 : resolveOptimalWasmThreads();
  // @huggingface/transformers defaults wasmPaths to the WebGPU .asyncify build,
  // which omits CPU GatherBlockQuantized needed by quantized models on WASM.
  const suffix = device === 'webgpu' ? '.asyncify' : '';
  const current = wasmEnv.wasmPaths;
  if (typeof current === 'string') {
    wasmEnv.wasmPaths = {
      mjs: `${current}ort-wasm-simd-threaded${suffix}.mjs`,
      wasm: `${current}ort-wasm-simd-threaded${suffix}.wasm`,
    };
    return;
  }
  if (typeof current?.mjs === 'string' && typeof current?.wasm === 'string') {
    wasmEnv.wasmPaths = {
      mjs: current.mjs.replace(
        /ort-wasm-simd-threaded(?:\.(?:asyncify|jsep|jspi))?\.mjs/,
        `ort-wasm-simd-threaded${suffix}.mjs`
      ),
      wasm: current.wasm.replace(
        /ort-wasm-simd-threaded(?:\.(?:asyncify|jsep|jspi))?\.wasm/,
        `ort-wasm-simd-threaded${suffix}.wasm`
      ),
    };
    return;
  }
  const version = transformers?.env?.backends?.onnx?.versions?.web;
  if (version) {
    const prefix = `https://cdn.jsdelivr.net/npm/onnxruntime-web@${version}/dist/`;
    wasmEnv.wasmPaths = {
      mjs: `${prefix}ort-wasm-simd-threaded${suffix}.mjs`,
      wasm: `${prefix}ort-wasm-simd-threaded${suffix}.wasm`,
    };
  }
}

export function configureTransformersEnv(transformers, {
  device = null,
  cacheKey = null,
  allowRemoteModels = undefined,
  allowLocalModels = undefined,
  clearWebGpuPowerPreference = false,
} = {}) {
  const env = transformers?.env;
  if (!env) return transformers;
  env.useBrowserCache = true;
  env.useWasmCache = true;
  if (cacheKey) env.cacheKey = cacheKey;
  if (allowRemoteModels !== undefined) env.allowRemoteModels = allowRemoteModels;
  if (allowLocalModels !== undefined) env.allowLocalModels = allowLocalModels;
  if (clearWebGpuPowerPreference && env.backends?.onnx?.webgpu) {
    env.backends.onnx.webgpu.powerPreference = undefined;
  }
  if (device !== null) {
    configureOnnxWasmPaths(transformers, device);
  }
  return transformers;
}

export function normalizeRecordVerification(record) {
  const verified = record?.verified === true;
  const rawResolution = record?.conflictResolution;
  const conflictResolution =
    typeof rawResolution === 'string' && rawResolution.trim()
      ? rawResolution.trim()
      : null;
  return { verified, conflictResolution };
}

export function isSkipConflictResolution(resolution) {
  return resolution === 'keep_existing' || resolution === 'skip';
}

export function pickRecordVerification(record) {
  const { verified, conflictResolution } = normalizeRecordVerification(record);
  if (!verified) return {};
  return { verified: true, conflictResolution };
}

export function stampVerifiedRecord(record, conflictResolution) {
  return {
    ...record,
    verified: true,
    conflictResolution,
  };
}

export function resolveRecordConflictPolicy(record, fallbackPolicy = 'replace') {
  if (record?.verified === true) {
    if (isSkipConflictResolution(record.conflictResolution)) {
      return 'skip';
    }
    if (record.conflictResolution === 'replace' || record.conflictResolution === 'keep_separate') {
      return 'replace';
    }
    return fallbackPolicy === 'skip' ? 'skip' : 'replace';
  }
  return fallbackPolicy;
}

export function getNextMonotonicVersionTimestamp(versions = [], referenceIso = new Date().toISOString()) {
  const latestTimestamp = versions.reduce((latest, version) => {
    const timestamp = Date.parse(version?.recordedAt || '');
    return Number.isFinite(timestamp) ? Math.max(latest, timestamp) : latest;
  }, 0);
  const referenceMs = Date.parse(referenceIso);
  const baselineMs = Number.isFinite(referenceMs) ? referenceMs : Date.now();
  return new Date(Math.max(baselineMs, latestTimestamp + 1)).toISOString();
}

export function mergePretrainedEmbeddingSnapshot(current, indexedSnapshot, embeddingFields) {
  if (!current || !indexedSnapshot ||
    getRecordEmbeddingInput(current) !== getRecordEmbeddingInput(indexedSnapshot)) {
    return null;
  }
  return { ...current, ...embeddingFields };
}

export function normalizeKnowledgeRecordBase(record, source = 'pack', {
  fallbackId = undefined,
  messages = {},
} = {}) {
  if (!record || typeof record !== 'object' || Array.isArray(record)) {
    throw new TypeError(messages.invalidObject || 'Bản ghi kiến thức phải là một object.');
  }
  assertValidKnowledgeSource(source, messages.invalidSource);

  const candidateId = record.id ?? fallbackId;
  const rawId = typeof candidateId === 'string' ? candidateId.trim() : '';
  if (!rawId) {
    throw new Error(messages.emptyId || 'Bản ghi kiến thức cần ID không được để trống.');
  }
  const packId = source === 'pack' && typeof record.packId === 'string' ? record.packId : null;
  const packPrefix = packId ? `${packId}:` : '';
  const id = source === 'pack' && packId
    ? (rawId.startsWith(packPrefix) ? rawId : `${packId}:${rawId}`)
    : rawId;
  if (!id || id.length > 160) {
    throw new Error(messages.invalidId || 'Bản ghi kiến thức cần ID hợp lệ (tối đa 160 ký tự).');
  }

  const question = typeof record.question === 'string' && record.question.trim()
    ? record.question.trim()
    : (typeof record.title === 'string' && record.title.trim()
      ? record.title.trim()
      : (Array.isArray(record.keywords) ? record.keywords.join(' ').trim() : ''));
  const answer = typeof record.answer === 'string'
    ? record.answer.trim()
    : (typeof record.content === 'string' ? record.content.trim() : '');
  if (!question || question.length > 5000) {
    throw new Error(
      messages.invalidQuestion?.(id) || `Bản ghi "${id}" cần câu hỏi hoặc tiêu đề (tối đa 5.000 ký tự).`,
    );
  }
  if (!answer || answer.length > 100000) {
    throw new Error(
      messages.invalidAnswer?.(id) || `Bản ghi "${id}" cần nội dung trả lời (tối đa 100.000 ký tự).`,
    );
  }

  const tokenFields = buildRecordSearchTokens({
    ...record,
    id,
    source,
    question,
    answer,
  }, source, id);

  return {
    normalized: {
      ...record,
      id,
      source,
      packId,
      question,
      answer,
      keywords: uniqueTrimmedStrings(record.keywords || tokenFields.aliases, 100),
      aliases: tokenFields.aliases,
      normalizedQuestion: tokenFields.normalizedQuestion,
      normalizedAliases: tokenFields.normalizedAliases,
      tokens: tokenFields.tokens,
      sourceTokenIds: tokenFields.sourceTokenIds,
      locale: typeof record.locale === 'string' ? record.locale : 'vi',
      categoryId: typeof record.categoryId === 'string'
        ? record.categoryId
        : (typeof record.category === 'string' ? record.category : 'general'),
      status: record.status === undefined || record.status === 'approved' || record.status === 'published'
        ? 'approved'
        : 'pending',
      trustLevel: ['user_provided', 'curated', 'source_verified'].includes(record.trustLevel)
        ? record.trustLevel
        : 'user_provided',
      ...normalizeRecordVerification(record),
      updatedAt: typeof record.updatedAt === 'string'
        ? record.updatedAt
        : new Date().toISOString(),
    },
    aliases: tokenFields.aliases,
  };
}


