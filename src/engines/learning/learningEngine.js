import {
  hasConflictingTopicTokens,
  prepareComparableText,
  scorePreparedPair,
} from '../retrieval/chatbotEngine.js';
import {
  extractKeywords,
  normalizeRecordKeywords,
  validateKnowledgeQuestionAndAnswer,
} from '../../utils/textNormalization.js';

export const LEARN_DUPLICATE_THRESHOLD = 0.58;

/**
 * @typedef {{
 *   id: string,
 *   targetId?: string,
 *   question: string,
 *   answer: string,
 *   keywords?: string[],
 *   status?: string,
 *   source?: string,
 *   createdAt?: string,
 *   updatedAt?: string,
 *   [key: string]: unknown,
 * }} LearnedKnowledgeEntry
 */

function createLearnedRecordId(prefix = 'learn') {
  return `${prefix}_${globalThis.crypto?.randomUUID?.() || `${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`}`;
}

/**
 * @param {string} payload
 * @returns {{ ok: true, question: string, answer: string } | { ok: false, error: string }}
 */
export function parseLearnCommandPayload(payload) {
  const raw = String(payload ?? '');
  const separatorIndex = raw.indexOf('|');
  if (separatorIndex < 1) {
    return { ok: false, error: 'Cú pháp: /learn [câu hỏi] | [câu trả lời]' };
  }

  const question = raw.slice(0, separatorIndex).trim();
  const answer = raw.slice(separatorIndex + 1).trim();
  const validation = validateLearnedKnowledge({ question, answer });
  if (!validation.valid) {
    return { ok: false, error: validation.error };
  }
  return { ok: true, question, answer };
}

/**
 * @param {string} question
 * @param {Array<Record<string, unknown>>} [candidates]
 * @param {{ excludeId?: string | null, threshold?: number }} [options]
 * @returns {{ item: Record<string, unknown>, similarity: number } | null}
 */
export function findNearDuplicateKnowledge(
  question,
  candidates = [],
  { excludeId = null, threshold = LEARN_DUPLICATE_THRESHOLD } = {}
) {
  const list = Array.isArray(candidates) ? candidates : [];
  const preparedQuestion = prepareComparableText(question);
  if (!preparedQuestion.normalized) return null;
  let bestMatch = null;
  let bestSimilarity = 0;

  for (const item of list) {
    if (!item?.question || (excludeId !== null && item.id === excludeId)) continue;
    const preparedCandidate = prepareComparableText(item.question);
    if (hasConflictingTopicTokens(preparedQuestion, preparedCandidate)) continue;
    const similarity = scorePreparedPair(preparedQuestion, preparedCandidate, threshold);
    if (similarity >= threshold && similarity > bestSimilarity) {
      bestMatch = item;
      bestSimilarity = similarity;
    }
  }

  return bestMatch ? { item: bestMatch, similarity: bestSimilarity } : null;
}

/**
 * @param {string} payload
 * @param {Array<Record<string, unknown>>} [existing]
 * @returns {
 *   | { ok: false, error: string }
 *   | { ok: true, updated: false, reviewRequired: true, duplicate: Record<string, unknown>, similarity: number, entry: LearnedKnowledgeEntry }
 *   | { ok: true, updated: false, reviewRequired: false, entry: LearnedKnowledgeEntry }
 * }
 */
export function learnFromCommand(payload, existing = []) {
  const parsed = parseLearnCommandPayload(payload);
  if (!parsed.ok) return parsed;

  const { question, answer } = parsed;
  const match = findNearDuplicateKnowledge(question, existing);
  const now = new Date().toISOString();

  if (match) {
    const existingKeywords = Array.isArray(match.item.keywords) ? match.item.keywords : [];
    const mergedKeywords = normalizeRecordKeywords(
      [...existingKeywords, ...extractKeywords(question)],
      { fallbackText: question },
    );
    return {
      ok: true,
      updated: false,
      reviewRequired: true,
      duplicate: match.item,
      similarity: match.similarity,
      entry: {
        id: createLearnedRecordId('learn_review'),
        targetId: typeof match.item.id === 'string' ? match.item.id : String(match.item.id ?? ''),
        question,
        answer,
        keywords: mergedKeywords,
        status: 'pending_review',
        source: typeof match.item.source === 'string' ? match.item.source : 'user_learning',
        createdAt: typeof match.item.createdAt === 'string' ? match.item.createdAt : now,
        updatedAt: now,
      },
    };
  }

  return {
    ok: true,
    updated: false,
    reviewRequired: false,
    entry: {
      id: createLearnedRecordId('learn'),
      question,
      answer,
      keywords: normalizeRecordKeywords([], { fallbackText: question }),
      status: 'approved',
      source: 'user_learning',
      createdAt: now,
      updatedAt: now,
    },
  };
}

/**
 * @param {{ question?: unknown, answer?: unknown } | null | undefined} entry
 * @returns {{ valid: true } | { valid: false, error: string }}
 */
export function validateLearnedKnowledge(entry) {
  return validateKnowledgeQuestionAndAnswer(entry);
}
