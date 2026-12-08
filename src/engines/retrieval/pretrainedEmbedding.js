import { configureTransformersEnv } from '../../utils/textNormalization.js';

let transformersPromise = null;

async function getTransformers() {
  transformersPromise ??= import('@huggingface/transformers').then((transformers) =>
    configureTransformersEnv(transformers, {
      device: 'wasm',
      allowRemoteModels: true,
      allowLocalModels: false,
    })
  ).catch((error) => {
    transformersPromise = null;
    throw error;
  });
  return transformersPromise;
}

const PRETRAINED_EMBEDDING_MODEL =
  'onnx-community/granite-embedding-97m-multilingual-r2-ONNX';
const PRETRAINED_EMBEDDING_DTYPE = 'q8';
import {
  PRETRAINED_EMBEDDING_DIMENSIONS,
  normalizeL2Vector,
} from './pretrainedEmbeddingMath.js';
export {
  PRETRAINED_EMBEDDING_DIMENSIONS,
  PRETRAINED_EMBEDDING_VERSION,
  quantizePretrainedEmbedding,
  pretrainedEmbeddingKeys,
  cosineQuantizedEmbedding,
} from './pretrainedEmbeddingMath.js';

let extractorPromise = null;
let cacheCheckPromise = null;

async function createExtractor({ onProgress } = {}) {
  const { pipeline } = await getTransformers();
  return pipeline('feature-extraction', PRETRAINED_EMBEDDING_MODEL, {
    dtype: PRETRAINED_EMBEDDING_DTYPE,
    progress_callback: typeof onProgress === 'function' ? onProgress : undefined,
  });
}

async function getExtractor({ allowDownload = false, onProgress } = {}) {
  const { ModelRegistry } = await getTransformers();
  if (!allowDownload && !extractorPromise) {
    cacheCheckPromise ??= ModelRegistry.is_pipeline_cached(
      'feature-extraction',
      PRETRAINED_EMBEDDING_MODEL,
      { dtype: PRETRAINED_EMBEDDING_DTYPE }
    ).catch(() => {
      cacheCheckPromise = null;
      return false;
    });
    const isCached = await cacheCheckPromise;
    if (!isCached) {
      cacheCheckPromise = null;
      return null;
    }
  }
  if (!extractorPromise) {
    cacheCheckPromise = null;
    extractorPromise = createExtractor({ onProgress }).catch((error) => {
      extractorPromise = null;
      cacheCheckPromise = null;
      throw error;
    });
  }
  return extractorPromise;
}

export async function embedTextsPretrained(texts, { allowDownload = false, onProgress } = {}) {
  if (!Array.isArray(texts) || texts.some((text) => typeof text !== 'string')) {
    throw new TypeError('Danh sách văn bản embedding không hợp lệ.');
  }
  if (!texts.length) return [];
  const extractor = await getExtractor({ allowDownload, onProgress });
  if (!extractor) return null;
  const output = await extractor(texts, {
    pooling: 'cls',
    normalize: true,
    truncation: true,
    max_length: 512,
  });
  const data = output?.data;
  const dims = output?.dims;
  if (!data || !dims?.length) throw new Error('Không đọc được tensor embedding.');
  const dimension = dims[dims.length - 1];
  if (dimension !== PRETRAINED_EMBEDDING_DIMENSIONS) {
    throw new Error(`Kích thước embedding không đúng: ${dimension}.`);
  }
  if (dims.length >= 2 && dims[0] !== texts.length) {
    throw new Error(`Số lượng vector embedding không khớp (${dims[0]}/${texts.length}).`);
  }
  const rows = dims.length > 2 ? dims[dims.length - 2] : 1;
  const stride = dimension * rows;
  const requiredLength = (texts.length - 1) * stride + dimension;
  if (!Number.isFinite(data.length) || data.length < requiredLength) {
    throw new Error('Dữ liệu tensor embedding bị thiếu hoặc không hợp lệ.');
  }
  return texts.map((_, index) => {
    const offset = index * stride;
    const vector = new Float32Array(dimension);
    for (let item = 0; item < dimension; item += 1) {
      vector[item] = data[offset + item];
    }
    return normalizeL2Vector(
      vector,
      'Mô hình embedding trả về vector rỗng hoặc không hữu hạn.'
    );
  });
}

export async function installPretrainedEmbeddingModel(onProgress) {
  const vectors = await embedTextsPretrained(
    ['Demi kiểm tra mô hình embedding tiếng Việt chạy ngoại tuyến.'],
    { allowDownload: true, onProgress }
  );
  if (!vectors?.[0]) throw new Error('Không thể khởi tạo mô hình embedding.');
  return {
    model: PRETRAINED_EMBEDDING_MODEL,
    dtype: PRETRAINED_EMBEDDING_DTYPE,
    dimensions: PRETRAINED_EMBEDDING_DIMENSIONS,
    ready: true,
  };
}

export async function removePretrainedEmbeddingModel() {
  const { ModelRegistry } = await getTransformers();
  extractorPromise = null;
  cacheCheckPromise = Promise.resolve(false);
  return ModelRegistry.clear_pipeline_cache(
    'feature-extraction',
    PRETRAINED_EMBEDDING_MODEL,
    { dtype: PRETRAINED_EMBEDDING_DTYPE }
  );
}

