import { extractKeywords, normalizeText } from '../../utils/textNormalization.js';

const FALLBACK_MESSAGE =
  'Xin lỗi, mình chưa có thông tin về câu hỏi này. Bạn có muốn dạy mình không? Hãy gõ: /learn [câu hỏi] | [câu trả lời]';

const MEDIUM_MATCH_MESSAGE =
  'Mình tìm thấy nội dung tương tự nhưng chưa đủ chắc chắn để trả lời chính xác. Bạn có thể diễn đạt rõ hơn hoặc thêm ngữ cảnh không?';

export const GENERIC_KEYWORD_TOKENS = new Set([
  'a', 'an', 'the', 'is', 'are', 'was', 'were', 'be', 'been', 'being',
  'what', 'which', 'who', 'whom', 'whose', 'when', 'where', 'why', 'how',
  'do', 'does', 'did', 'can', 'could', 'should', 'would', 'will',
  'in', 'on', 'at', 'to', 'for', 'of', 'with', 'by', 'from', 'and', 'or',
  'la', 'là', 'gì', 'gi', 'nào', 'nao', 'sao', 'của', 'cua', 'và', 'va',
  'có', 'co', 'không', 'khong', 'cách', 'cach', 'thế', 'the', 'như', 'nhu',
  'về', 've', 'cho', 'tại', 'tai', 'vì', 'vi', 'khi', 'nếu', 'neu',
  'ai', 'đâu', 'dau', 'bao', 'nhiêu', 'nhieu', 'mấy', 'may',
  'tôi', 'toi', 'bạn', 'ban', 'mình', 'minh', 'này', 'nay', 'đó', 'do', 'kia',
  'được', 'duoc', 'trong', 'ngoài', 'ngoai', 'trên', 'tren', 'dưới', 'duoi',
  'với', 'voi', 'hay', 'thì', 'thi', 'mà', 'ma', 'nên', 'nen', 'phải', 'phai',
  'làm', 'lam', 'một', 'hai', 'ba', 'các', 'những', 'nói', 'biết', 'xem', 'dùng',
  'tìm', 'hỏi', 'trả', 'lời',
]);

const CONFLICT_STOPWORD_TOKENS = new Set([
  ...GENERIC_KEYWORD_TOKENS,
  'i', 'me', 'my', 'you', 'your', 'we', 'our', 'they', 'their', 'it', 'its', 'this', 'that',
]);

export function hasConflictingTopicTokens(preparedA, preparedB) {
  if (!preparedA?.normalized || !preparedB?.normalized) return false;
  if (preparedA.normalized === preparedB.normalized) return false;

  const numsA = [];
  const numsB = [];
  const specA = [];
  const specB = [];

  for (const token of preparedA.tokens) {
    if (/\d/.test(token)) numsA.push(token);
    if (!CONFLICT_STOPWORD_TOKENS.has(token)) specA.push(token);
  }
  for (const token of preparedB.tokens) {
    if (/\d/.test(token)) numsB.push(token);
    if (!CONFLICT_STOPWORD_TOKENS.has(token)) specB.push(token);
  }

  if (numsA.length > 0 && numsB.length > 0) {
    const numSetB = new Set(numsB);
    const sameNumericSet = numsA.length === numsB.length && numsA.every((n) => numSetB.has(n));
    if (!sameNumericSet) return true;
  }

  if (specA.length === 0 || specB.length === 0) return false;

  const specSetA = new Set(specA);
  const specSetB = new Set(specB);
  const sharedSpecific = specA.filter((token) => specSetB.has(token));
  const onlyA = specA.filter((token) => !specSetB.has(token));
  const onlyB = specB.filter((token) => !specSetA.has(token));

  if (sharedSpecific.length === 0) return true;

  if (onlyA.length >= 1 && onlyB.length >= 1) {
    if (sharedSpecific.length <= 1) return true;
    if (onlyA.length === 1 && onlyB.length === 1 && sharedSpecific.length <= 3) return true;
    if (
      sharedSpecific.length <= 3 &&
      onlyA.length <= 2 &&
      onlyB.length <= 2 &&
      (onlyA.length === 1 || onlyB.length === 1)
    ) {
      return true;
    }
  }

  return false;
}

const preparedEntryCache = new WeakMap();

function calculateLevenshteinFromChars(a, b) {
  if (!a.length) return b.length;
  if (!b.length) return a.length;

  let previous = new Uint32Array(b.length + 1);
  let current = new Uint32Array(b.length + 1);
  for (let index = 0; index <= b.length; index += 1) {
    previous[index] = index;
  }

  for (let row = 1; row <= a.length; row += 1) {
    current[0] = row;
    const charA = a[row - 1];
    for (let column = 1; column <= b.length; column += 1) {
      const substitutionCost = charA === b[column - 1] ? 0 : 1;
      const insertCost = current[column - 1] + 1;
      const deleteCost = previous[column] + 1;
      const replaceCost = previous[column - 1] + substitutionCost;
      current[column] = Math.min(insertCost, deleteCost, replaceCost);
    }
    const swap = previous;
    previous = current;
    current = swap;
  }
  return previous[b.length];
}

export function calculateLevenshtein(left, right) {
  const normalizeComparable = (value) =>
    typeof value === 'string' ? value.normalize('NFC').toLowerCase() : '';
  return calculateLevenshteinFromChars(
    Array.from(normalizeComparable(left)),
    Array.from(normalizeComparable(right)),
  );
}

function buildNgramSet(normalizedText, size = 3) {
  if (!normalizedText) return new Set();
  const characters = Array.from(normalizedText.replace(/\s+/g, ' '));
  const width = Math.max(1, Math.min(5, Math.trunc(size) || 3));
  if (characters.length <= width) return new Set([characters.join('')]);
  const grams = new Set();
  for (let index = 0; index <= characters.length - width; index += 1) {
    const gram = characters.slice(index, index + width).join('');
    if (gram.trim()) grams.add(gram);
  }
  return grams;
}

/**
 * Split normalized text into overlapping character n-grams.
 * This works across Vietnamese accents, Latin alphabets and other scripts
 * without requiring a hand-maintained list of compound keywords.
 */
export function extractCharacterNgrams(text, size = 3) {
  return [...buildNgramSet(normalizeText(text), size)];
}

function diceSimilaritySets(a, b) {
  if (!a.size || !b.size) return 0;
  let overlap = 0;
  const [smaller, larger] = a.size <= b.size ? [a, b] : [b, a];
  for (const gram of smaller) if (larger.has(gram)) overlap += 1;
  return (2 * overlap) / (a.size + b.size);
}

export function calculateCharacterSimilarity(left, right, size = 3) {
  return diceSimilaritySets(
    buildNgramSet(normalizeText(left), size),
    buildNgramSet(normalizeText(right), size),
  );
}

function hasAlignedPhraseContainment(shorter, longer) {
  if (shorter.length >= longer.length) return false;
  const paddedLonger = ` ${longer} `;
  return paddedLonger.includes(` ${shorter} `);
}

function prepareComparableFromNormalized(normalized) {
  if (!normalized) {
    return {
      normalized: '',
      chars: [],
      charLength: 0,
      tokens: new Set(),
      ngrams: new Set(),
    };
  }
  const chars = Array.from(normalized);
  return {
    normalized,
    chars,
    charLength: chars.length,
    tokens: new Set(extractKeywords(normalized)),
    ngrams: buildNgramSet(normalized),
  };
}

export function prepareComparableText(text) {
  return prepareComparableFromNormalized(normalizeText(text));
}

export function scorePreparedPair(a, b, minThreshold = 0) {
  if (!a?.normalized || !b?.normalized) return 0;
  if (a.normalized === b.normalized) return 1;

  let intersectionCount = 0;
  const [smallerTokens, largerTokens] = a.tokens.size <= b.tokens.size
    ? [a.tokens, b.tokens]
    : [b.tokens, a.tokens];
  for (const token of smallerTokens) {
    if (largerTokens.has(token)) intersectionCount += 1;
  }
  const unionSize = a.tokens.size + b.tokens.size - intersectionCount;
  const keywordSimilarity = intersectionCount / Math.max(1, unionSize);
  const characterSimilarity = diceSimilaritySets(a.ngrams, b.ngrams);

  const minTokenCount = Math.min(a.tokens.size, b.tokens.size);
  const phraseContainmentBonus =
    minTokenCount >= 2 &&
    (hasAlignedPhraseContainment(a.normalized, b.normalized) ||
      hasAlignedPhraseContainment(b.normalized, a.normalized))
      ? 0.15
      : 0;

  const baseScore =
    characterSimilarity * 0.5 + keywordSimilarity * 0.3 + phraseContainmentBonus;
  const maxCharLength = Math.max(1, a.charLength, b.charLength);
  const maxEditSimilarity = Math.min(a.charLength, b.charLength) / maxCharLength;
  const upperBound = Math.max(0, Math.min(1, baseScore + maxEditSimilarity * 0.2));
  if (minThreshold > 0 && upperBound < minThreshold) {
    return upperBound;
  }

  const editSimilarity =
    1 - calculateLevenshteinFromChars(a.chars, b.chars) / maxCharLength;

  // Character n-grams provide the language-level signal; token overlap,
  // edit distance, and aligned phrase containment support multi-word matching.
  return Math.max(0, Math.min(1, baseScore + editSimilarity * 0.2));
}

export function calculateSimilarity(left, right) {
  return scorePreparedPair(prepareComparableText(left), prepareComparableText(right));
}

function isApprovedKnowledgeEntry(item) {
  return Boolean(
    item &&
    (!item.status || item.status === 'approved') &&
    typeof item.answer === 'string' &&
    item.answer.trim()
  );
}

export function isSpecificKeywordComparable(preparedKeyword, preparedQuestion) {
  if (!preparedKeyword?.normalized) return false;
  if (preparedKeyword.tokens.size >= 2) return true;
  if (preparedKeyword.tokens.size === 0) {
    return preparedKeyword.charLength >= 2;
  }
  const [singleToken] = preparedKeyword.tokens;
  if (singleToken.length < 2 || GENERIC_KEYWORD_TOKENS.has(singleToken)) {
    return false;
  }
  if (
    preparedQuestion &&
    preparedQuestion.tokens.size >= 2 &&
    preparedQuestion.tokens.has(singleToken)
  ) {
    return false;
  }
  return true;
}

function getPreparedEntryComparables(item) {
  const questionText = typeof item.question === 'string' && item.question.trim()
    ? item.question.trim()
    : '';
  const keywordTexts = Array.isArray(item.keywords)
    ? item.keywords.filter((candidate) => typeof candidate === 'string' && candidate.trim())
    : [];
  const cacheKey = `${questionText}\u0000${keywordTexts.join('\u0000')}`;
  const cached = preparedEntryCache.get(item);
  if (cached && cached.cacheKey === cacheKey) {
    return cached.comparables;
  }

  const preparedQuestion = questionText ? prepareComparableText(questionText) : null;
  const comparables = [];
  if (preparedQuestion?.normalized) {
    comparables.push(preparedQuestion);
  }

  for (const keyword of keywordTexts) {
    const preparedKeyword = prepareComparableText(keyword);
    if (!preparedKeyword.normalized) continue;
    if (preparedQuestion && preparedKeyword.normalized === preparedQuestion.normalized) continue;
    if (!isSpecificKeywordComparable(preparedKeyword, preparedQuestion)) continue;
    comparables.push(preparedKeyword);
  }

  preparedEntryCache.set(item, { cacheKey, comparables });
  return comparables;
}

export function findBestAnswer(question, entries = [], options = {}) {
  if (typeof question !== 'string' || !question.trim() || !Array.isArray(entries)) {
    return { status: 'unknown', answer: FALLBACK_MESSAGE, question };
  }
  // Exact normalized matches must be resolved before semantic filtering.
  // This also covers short questions whose words are all filtered as stopwords,
  // so correctness does not depend on keyword extraction.
  const queryPrepared = prepareComparableText(question);
  const normalizedQuestion = queryPrepared.normalized;
  const preparedEntries = [];

  for (const item of entries) {
    if (!isApprovedKnowledgeEntry(item)) continue;
    const comparables = getPreparedEntryComparables(item);
    if (!comparables.length) continue;
    for (const candidate of comparables) {
      if (candidate.normalized === normalizedQuestion) {
        return {
          status: 'matched',
          answer: item.answer,
          entry: item,
          score: 1,
          question,
        };
      }
    }
    preparedEntries.push({ item, comparables });
  }

  const highThreshold = options.highThreshold ?? 0.62;
  const mediumThreshold = options.mediumThreshold ?? 0.38;
  let bestMatch = null;
  let bestScore = 0;

  for (const { item, comparables } of preparedEntries) {
    let entryBest = 0;
    const minNeeded = Math.max(mediumThreshold, bestScore);
    for (const candidate of comparables) {
      const score = scorePreparedPair(queryPrepared, candidate, minNeeded);
      if (score > entryBest) entryBest = score;
    }
    if (entryBest > bestScore) {
      bestScore = entryBest;
      bestMatch = item;
    }
  }

  if (bestMatch && bestScore >= highThreshold) {
    return {
      status: 'matched',
      answer: bestMatch.answer,
      entry: bestMatch,
      score: bestScore,
      question,
    };
  }

  if (bestMatch && bestScore >= mediumThreshold) {
    return {
      status: 'ambiguous',
      answer: MEDIUM_MATCH_MESSAGE,
      entry: bestMatch,
      score: bestScore,
      question,
    };
  }

  return { status: 'unknown', answer: FALLBACK_MESSAGE, question };
}
