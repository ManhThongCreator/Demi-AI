export const PRETRAINED_EMBEDDING_DIMENSIONS = 384;
export const PRETRAINED_EMBEDDING_VERSION = 1;

function validateFloat32Embedding(vector) {
  if (!(vector instanceof Float32Array) || vector.length !== PRETRAINED_EMBEDDING_DIMENSIONS) {
    throw new TypeError('Vector pretrained không hợp lệ.');
  }
  let maxAbs = 0;
  for (const value of vector) {
    if (!Number.isFinite(value)) {
      throw new TypeError('Vector pretrained chứa giá trị không hữu hạn.');
    }
    const abs = Math.abs(value);
    if (abs > maxAbs) maxAbs = abs;
  }
  if (maxAbs === 0) {
    throw new RangeError('Vector pretrained không được rỗng.');
  }
  let scaledSumSquares = 0;
  for (const value of vector) {
    const scaled = value / maxAbs;
    scaledSumSquares += scaled * scaled;
  }
  const norm = maxAbs * Math.sqrt(scaledSumSquares);
  if (!Number.isFinite(norm)) {
    throw new TypeError('Vector pretrained chứa giá trị không hữu hạn.');
  }
  if (norm === 0) throw new RangeError('Vector pretrained không được rỗng.');
}

export function normalizeL2Vector(vector, emptyErrorMessage = '') {
  let norm = 0;
  for (const value of vector) norm += value * value;
  norm = Math.sqrt(norm);
  if (emptyErrorMessage && (!Number.isFinite(norm) || norm === 0)) {
    throw new Error(emptyErrorMessage);
  }
  if (norm > 0) {
    for (let index = 0; index < vector.length; index += 1) vector[index] /= norm;
  }
  return vector;
}

function isBetterTopKey(candidate, current) {
  return candidate.abs > current.abs ||
    (candidate.abs === current.abs && candidate.index < current.index);
}

export function selectTopVectorKeys(vector, count) {
  if (!vector || typeof vector.length !== 'number') {
    throw new TypeError('Vector không hợp lệ.');
  }
  if (!Number.isInteger(count) || count < 1) {
    throw new RangeError('Số khóa embedding không hợp lệ.');
  }
  const limit = Math.min(count, vector.length);
  if (limit === 0) return [];

  /** @type {Array<{ index: number, abs: number }>} */
  const heap = [];
  const siftUp = (startIndex) => {
    let index = startIndex;
    while (index > 0) {
      const parentIndex = (index - 1) >> 1;
      if (!isBetterTopKey(heap[parentIndex], heap[index])) break;
      const tmp = heap[parentIndex];
      heap[parentIndex] = heap[index];
      heap[index] = tmp;
      index = parentIndex;
    }
  };
  const siftDown = (startIndex) => {
    let index = startIndex;
    const length = heap.length;
    while (true) {
      const leftIndex = index * 2 + 1;
      if (leftIndex >= length) break;
      const rightIndex = leftIndex + 1;
      const worstChildIndex =
        rightIndex < length && isBetterTopKey(heap[leftIndex], heap[rightIndex])
          ? rightIndex
          : leftIndex;
      if (!isBetterTopKey(heap[index], heap[worstChildIndex])) break;
      const tmp = heap[index];
      heap[index] = heap[worstChildIndex];
      heap[worstChildIndex] = tmp;
      index = worstChildIndex;
    }
  };

  for (let index = 0; index < vector.length; index += 1) {
    const value = vector[index];
    if (value === 0) continue;
    const abs = Math.abs(value);
    const entry = { index, abs };
    if (heap.length < limit) {
      heap.push(entry);
      siftUp(heap.length - 1);
    } else if (isBetterTopKey(entry, heap[0])) {
      heap[0] = entry;
      siftDown(0);
    }
  }

  heap.sort((left, right) => right.abs - left.abs || left.index - right.index);
  return heap.map(({ index }) => index + ':' + (vector[index] < 0 ? '-' : '+'));
}

export function quantizePretrainedEmbedding(vector) {
  validateFloat32Embedding(vector);
  const quantized = new Int8Array(vector.length);
  for (let index = 0; index < vector.length; index += 1) {
    quantized[index] = Math.max(-127, Math.min(127, Math.round(vector[index] * 127)));
  }
  return quantized;
}

export function pretrainedEmbeddingKeys(vector, count = 8) {
  validateFloat32Embedding(vector);
  if (!Number.isInteger(count) || count < 1 || count > PRETRAINED_EMBEDDING_DIMENSIONS) {
    throw new RangeError('Số khóa embedding không hợp lệ.');
  }
  return selectTopVectorKeys(vector, count);
}

/**
 * Tính cosine similarity giữa vector đã lượng tử hóa Int8 và vector truy vấn Float32.
 *
 * @param {Int8Array} left Vector đã lượng tử hóa (Int8Array, 384 chiều).
 * @param {Float32Array} right Vector truy vấn chuẩn hóa/chưa chuẩn hóa (Float32Array, 384 chiều).
 * @returns {number} Giá trị cosine trong khoảng [-1, 1].
 */
export function cosineQuantizedEmbedding(left, right) {
  if (!(left instanceof Int8Array) || !(right instanceof Float32Array) ||
    left.length !== PRETRAINED_EMBEDDING_DIMENSIONS || right.length !== left.length) {
    throw new TypeError('Không thể so sánh hai vector embedding khác kích thước.');
  }
  let score = 0;
  let leftNorm = 0;
  let rightNorm = 0;
  for (let index = 0; index < left.length; index += 1) {
    const rightValue = right[index];
    if (!Number.isFinite(rightValue)) {
      throw new TypeError('Vector truy vấn chứa giá trị không hữu hạn.');
    }
    score += left[index] * rightValue;
    leftNorm += left[index] * left[index];
    rightNorm += rightValue * rightValue;
  }
  if (leftNorm === 0 || rightNorm === 0) {
    throw new RangeError('Không thể tính cosine với vector rỗng.');
  }
  return Math.max(-1, Math.min(1, score / Math.sqrt(leftNorm * rightNorm)));
}
