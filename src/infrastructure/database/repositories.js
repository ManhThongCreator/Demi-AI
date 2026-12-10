import {
  countKnowledgeRecords,
  createKnowledgeReviewProposal,
  deleteKnowledgeRecord,
  getKnowledgePage,
  getKnowledgeRecordsByIds,
  getKnowledgeReviewProposals,
  getKnowledgeVersions,
  putKnowledgeRecord,
  replaceKnowledgeSource,
  resolveKnowledgeReviewProposal,
  searchKnowledgeCandidates,
} from './knowledgeDatabase.js';
import { collectPaginatedRecords, normalizeCategoryFilter } from '../../utils/textNormalization.js';

function getAllKnowledgeRecords(source, pageSize) {
  return collectPaginatedRecords((afterId) => getKnowledgePage({
    source,
    afterId,
    limit: pageSize,
  }));
}

const CUSTOM_PAGE_SIZE = 200;
const LEARNED_PAGE_SIZE = 200;

export async function getCustomKnowledgeCount() {
  return countKnowledgeRecords('custom');
}

export async function getCustomKnowledgePage({
  afterId = null,
  limit = CUSTOM_PAGE_SIZE,
  query = '',
} = {}) {
  return getKnowledgePage({
    source: 'custom',
    afterId,
    limit,
    query,
  });
}

export async function getAllCustomKnowledge() {
  return getAllKnowledgeRecords('custom', CUSTOM_PAGE_SIZE);
}

export async function replaceAllCustomKnowledge(entries) {
  if (!Array.isArray(entries)) {
    throw new TypeError('Danh sách kiến thức tùy chỉnh phải là một mảng.');
  }
  return replaceKnowledgeSource('custom', entries);
}

export async function getLearnedKnowledgeCount() {
  return countKnowledgeRecords('learned');
}

export async function getLearnedKnowledgePage({
  afterId = null,
  limit = LEARNED_PAGE_SIZE,
  query = '',
  categoryId = '',
} = {}) {
  const normalizedCategory = normalizeCategoryFilter(categoryId);
  return getKnowledgePage({
    source: 'learned',
    afterId,
    limit,
    query,
    ...(normalizedCategory ? { categoryId: normalizedCategory } : {}),
  });
}

const BROWSER_SOURCES = ['learned', 'custom', 'pack', 'bundled'];

function parseBrowserCursor(afterId) {
  if (typeof afterId !== 'string' || !afterId.startsWith('all:')) {
    return { sourceIndex: 0, cursor: null };
  }
  const secondColon = afterId.indexOf(':', 4);
  if (secondColon === -1) return { sourceIndex: 0, cursor: null };
  const sourceIndex = Number(afterId.slice(4, secondColon));
  const cursor = afterId.slice(secondColon + 1) || null;
  if (!Number.isInteger(sourceIndex) || sourceIndex < 0 || sourceIndex >= BROWSER_SOURCES.length) {
    return { sourceIndex: 0, cursor: null };
  }
  return { sourceIndex, cursor };
}

/**
 * @param {{
 *   source?: 'all' | 'bundled' | 'custom' | 'learned' | 'pack',
 *   afterId?: string | null,
 *   limit?: number,
 *   query?: string,
 *   categoryId?: string,
 * }} [options]
 */
export async function getKnowledgeBrowserPage({
  source = 'learned',
  afterId = null,
  limit = 50,
  query = '',
  categoryId = '',
} = {}) {
  const normalizedCategory = normalizeCategoryFilter(categoryId);
  const categoryOption = normalizedCategory
    ? { categoryId: normalizedCategory }
    : {};

  if (!Number.isInteger(limit) || limit <= 0) {
    throw new RangeError('Limit phải là số nguyên dương.');
  }

  if (source !== 'all') {
    return getKnowledgePage({
      source,
      afterId,
      limit,
      query,
      ...categoryOption,
    });
  }

  const parsed = parseBrowserCursor(afterId);
  let sourceIndex = parsed.sourceIndex;
  let cursor = parsed.cursor;

  const records = [];
  let nextCursor = null;
  let hasMore = false;

  while (
    sourceIndex < BROWSER_SOURCES.length &&
    records.length < limit
  ) {
    const activeSource = BROWSER_SOURCES[sourceIndex];
    const remaining = limit - records.length;

    const page = await getKnowledgePage({
      source: activeSource,
      afterId: cursor,
      limit: remaining,
      query,
      ...categoryOption,
    });

    records.push(...page.records);

    // Vẫn còn dữ liệu trong source hiện tại.
    if (page.hasMore) {
      if (!page.nextCursor) {
        throw new Error(
          `Source "${activeSource}" báo hasMore nhưng thiếu nextCursor.`
        );
      }

      nextCursor = `all:${sourceIndex}:${page.nextCursor}`;
      hasMore = true;
      break;
    }

    // Source hiện tại đã hoàn tất.
    sourceIndex += 1;
    cursor = null;

    if (records.length >= limit) {
      // Tìm source tiếp theo thực sự có dữ liệu.
      while (sourceIndex < BROWSER_SOURCES.length) {
        const probe = await getKnowledgePage({
          source: BROWSER_SOURCES[sourceIndex],
          afterId: null,
          limit: 1,
          query,
          ...categoryOption,
        });

        if (probe.records.length > 0) {
          hasMore = true;

          // Chuyển thẳng sang source tiếp theo.
          nextCursor = `all:${sourceIndex}:`;
          break;
        }

        sourceIndex += 1;
      }

      break;
    }
  }

  return {
    records,
    nextCursor,
    hasMore,
    limit,
  };
}

export async function getAllLearnedKnowledge() {
  return getAllKnowledgeRecords('learned', LEARNED_PAGE_SIZE);
}

export async function getLearnedKnowledgeRecord(id) {
  const [record] = await getKnowledgeRecordsByIds([id], { source: 'learned' });
  return record;
}

export async function getLearnedKnowledgeCandidates(query) {
  return searchKnowledgeCandidates(query, { source: 'learned' });
}

export async function saveLearnedKnowledgeRecord(entry) {
  return putKnowledgeRecord(entry, { source: 'learned' });
}

export async function createLearnedKnowledgeReviewProposal({ recordId, proposedRecord, similarity }) {
  return createKnowledgeReviewProposal({
    recordId,
    source: 'learned',
    proposedRecord,
    similarity,
  });
}

export async function getPendingLearnedKnowledgeReviews() {
  return getKnowledgeReviewProposals({ status: 'pending_review' });
}

export async function resolveLearnedKnowledgeReview(proposalId, decision) {
  return resolveKnowledgeReviewProposal(proposalId, decision);
}

export async function getLearnedKnowledgeVersions(recordId) {
  return getKnowledgeVersions(recordId, { source: 'learned' });
}

export async function removeLearnedKnowledgeRecord(id) {
  return deleteKnowledgeRecord(id, { source: 'learned' });
}

export async function replaceAllLearnedKnowledge(entries) {
  if (!Array.isArray(entries)) {
    throw new TypeError('Danh sách kiến thức đã học phải là một mảng.');
  }
  return replaceKnowledgeSource('learned', entries);
}
