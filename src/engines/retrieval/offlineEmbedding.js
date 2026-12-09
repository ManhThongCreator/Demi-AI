import {
  extractKeywords,
  normalizeSearchText,
  normalizeText,
} from '../../utils/textNormalization.js';
import {
  normalizeL2Vector,
  selectTopVectorKeys,
} from './pretrainedEmbeddingMath.js';

const OFFLINE_EMBEDDING_DIMENSIONS = 128;

function hashFeature(value) {
  let hash = 2166136261;
  for (const character of value) {
    hash ^= character.codePointAt(0);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

/** Deterministic offline subword feature-hashing baseline; not a pretrained neural model. */
export function embedTextOffline(input, dimensions = OFFLINE_EMBEDDING_DIMENSIONS) {
  if (typeof input !== 'string') throw new TypeError('Văn bản embedding phải là chuỗi.');
  if (!Number.isInteger(dimensions) || dimensions < 32 || dimensions > 4096) {
    throw new RangeError('Số chiều embedding phải từ 32 đến 4.096.');
  }

  const accentedText = normalizeText(input);
  const foldedText = normalizeSearchText(input);
  const accentedWords = extractKeywords(accentedText);
  const foldedWords = foldedText === accentedText ? [] : extractKeywords(foldedText);
  const uniqueWords = new Set([...accentedWords, ...foldedWords]);

  const features = [];
  for (const word of uniqueWords) {
    features.push(['w:' + word, 1]);
    const padded = ['^', ...Array.from(word), '$'];
    for (let size = 3; size <= 4; size += 1) {
      for (let index = 0; index <= padded.length - size; index += 1) {
        features.push(['c:' + padded.slice(index, index + size).join(''), 0.35]);
      }
    }
  }

  const seenBigrams = new Set();
  for (const sequence of [accentedWords, foldedWords]) {
    for (let index = 0; index < sequence.length - 1; index += 1) {
      const bigramKey = 'b:' + sequence[index] + '_' + sequence[index + 1];
      if (seenBigrams.has(bigramKey)) continue;
      seenBigrams.add(bigramKey);
      features.push([bigramKey, 0.6]);
    }
  }

  const vector = new Float32Array(dimensions);
  for (const [feature, weight] of features) {
    const hash = hashFeature(feature);
    const slot = hash % dimensions;
    const sign = (hash & 0x80000000) === 0 ? 1 : -1;
    vector[slot] += sign * weight;
  }
  return normalizeL2Vector(vector);
}

export function cosineSimilarity(left, right) {
  if (!left || !right || left.length !== right.length) {
    throw new TypeError('Hai vector phải có cùng số chiều.');
  }
  if (left.length === 0) {
    throw new RangeError('Vector không được rỗng.');
  }
  let score = 0;
  for (let index = 0; index < left.length; index += 1) score += left[index] * right[index];
  return Math.max(-1, Math.min(1, score));
}

export function getOfflineVectorKeys(input, count = 6, dimensions = OFFLINE_EMBEDDING_DIMENSIONS) {
  return selectTopVectorKeys(embedTextOffline(input, dimensions), count);
}
