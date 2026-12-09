import { normalizeConversationHistory } from '../../engines/llm/modelCatalog.js';
import {
  createAbortError,
  formatErrorMessage,
} from '../../utils/textNormalization.js';

const DEFAULT_TIMEOUT_MS = 30_000;
const LONG_OPERATION_TIMEOUT_MS = 10 * 60_000;
const SEARCH_ABORT_MESSAGE = 'Tác vụ tìm kiếm đã bị hủy.';

function validateTimeout(timeoutMs) {
  if (!Number.isInteger(timeoutMs) || timeoutMs < 1) {
    throw new RangeError('Thời gian chờ worker phải là số nguyên dương.');
  }
}

function isRecoverableWorkerStateError(error) {
  if (['CHAT_TEMPLATE_ERROR', 'INVALID_CHAT_MESSAGES', 'NOT_READY'].includes(error?.code)) {
    return true;
  }
  const message = formatErrorMessage(error, '');
  return /Conversation roles must alternate|apply_chat_template|Chưa nạp mô hình AI/i.test(message);
}

function createWorkerBridge({
  createWorker,
  disposedMessage = 'Web Worker đã được đóng.',
  defaultErrorMessage = 'Web Worker gặp lỗi.',
  messageErrorMessage = 'Không thể giải mã phản hồi từ Web Worker.',
  onMessage,
  cleanupEntry,
}) {
  let worker = null;
  let nextRequestId = 0;
  let disposed = false;
  const pending = new Map();

  function clearPendingEntry(requestId, entry) {
    pending.delete(requestId);
    cleanupEntry?.(requestId, entry);
  }

  function rejectPending(error, getErrorForRequest) {
    for (const [requestId, entry] of pending) {
      clearPendingEntry(requestId, entry);
      entry.reject(getErrorForRequest ? getErrorForRequest(requestId, error) : error);
    }
  }

  function terminateWorker(error, getErrorForRequest) {
    worker?.terminate();
    worker = null;
    if (error) rejectPending(error, getErrorForRequest);
  }

  function getWorker() {
    if (disposed) throw new Error(disposedMessage);
    if (worker) return worker;
    if (typeof Worker === 'undefined') {
      throw new Error('Trình duyệt không hỗ trợ Web Worker.');
    }

    worker = createWorker();
    worker.addEventListener('message', (event) => {
      const message = event.data || {};
      const entry = pending.get(message.requestId);
      if (!entry) return;
      onMessage(message, entry);
    });

    const handleFailure = (message) => {
      terminateWorker(new Error(message));
    };
    worker.addEventListener('error', (event) => handleFailure(event.message || defaultErrorMessage));
    worker.addEventListener('messageerror', () => handleFailure(messageErrorMessage));
    return worker;
  }

  function dispatch(payload, createEntry, transfer = undefined) {
    let activeWorker;
    try {
      activeWorker = getWorker();
    } catch (error) {
      return Promise.reject(error);
    }

    const requestId = ++nextRequestId;
    let entry;
    const promise = new Promise((resolve, reject) => {
      entry = createEntry({ requestId, resolve, reject });
      pending.set(requestId, entry);
      try {
        if (transfer !== undefined) {
          activeWorker.postMessage({ ...payload, requestId }, transfer);
        } else {
          activeWorker.postMessage({ requestId, ...payload });
        }
      } catch (error) {
        clearPendingEntry(requestId, entry);
        reject(error);
      }
    });
    entry.promise = promise;
    return promise;
  }

  return {
    pending,
    isDisposed: () => disposed,
    markDisposed: () => {
      disposed = true;
    },
    getCurrentWorker: () => worker,
    clearCurrentWorkerReference: () => {
      worker = null;
    },
    clearPendingEntry,
    rejectPending,
    terminateWorker,
    dispatch,
  };
}

export function createKnowledgeSearchClient() {
  const cleanupEntry = (_requestId, entry) => {
    clearTimeout(entry.timeout);
    entry.signal?.removeEventListener('abort', entry.onAbort);
  };

  const getRejectError = (rejectedRequestId) => (requestId, error) =>
    rejectedRequestId === null || requestId === rejectedRequestId
      ? error
      : new Error('Web Worker đã dừng do một yêu cầu bị hủy.');

  const bridge = createWorkerBridge({
    createWorker: () => new Worker(
      new URL('./knowledgeSearch.worker.js', import.meta.url),
      { type: 'module', name: 'demi-knowledge-search' }
    ),
    defaultErrorMessage: 'Web Worker tìm kiếm gặp lỗi.',
    messageErrorMessage: 'Không thể giải mã phản hồi từ Web Worker.',
    cleanupEntry,
    onMessage: (message, entry) => {
      const { requestId, result, error, progress, candidates } = message;
      if (progress !== undefined) {
        try {
          entry.onProgress?.(progress);
        } catch (progressError) {
          bridge.terminateWorker(
            progressError instanceof Error
              ? progressError
              : new Error('Không thể xử lý tiến độ tác vụ worker.'),
            getRejectError(requestId),
          );
        }
        return;
      }

      bridge.clearPendingEntry(requestId, entry);
      if (error) entry.reject(new Error(String(error)));
      else entry.resolve(entry.includeCandidates
        ? { result, candidates: Array.isArray(candidates) ? candidates : [] }
        : result);
    },
  });

  function request(type, payload = {}, {
    timeoutMs = DEFAULT_TIMEOUT_MS,
    signal,
    onProgress,
    includeCandidates = false,
    transfer = [],
  } = {}) {
    validateTimeout(timeoutMs);
    if (signal?.aborted) return Promise.reject(createAbortError(SEARCH_ABORT_MESSAGE));

    return bridge.dispatch(
      { ...payload, type },
      ({ requestId, resolve, reject }) => {
        const entry = {
          resolve,
          reject,
          onProgress,
          includeCandidates,
          signal,
          timeout: null,
          onAbort: () => bridge.terminateWorker(
            createAbortError(SEARCH_ABORT_MESSAGE),
            getRejectError(requestId),
          ),
        };
        entry.timeout = setTimeout(() => {
          bridge.terminateWorker(
            new Error(`Tác vụ ${type} vượt quá thời gian chờ ${timeoutMs} ms.`),
            getRejectError(requestId),
          );
        }, timeoutMs);
        signal?.addEventListener('abort', entry.onAbort, { once: true });
        return entry;
      },
      transfer,
    );
  }

  return {
    search(query, options = {}) {
      if (typeof query !== 'string' || !query.trim()) {
        return Promise.reject(new TypeError('Câu hỏi tìm kiếm không hợp lệ.'));
      }
      return request('search', { query }, options);
    },

    searchDetailed(query, options = {}) {
      if (typeof query !== 'string' || !query.trim()) {
        return Promise.reject(new TypeError('Câu hỏi tìm kiếm không hợp lệ.'));
      }
      return request('search', { query, includeCandidates: true }, {
        ...options,
        includeCandidates: true,
      });
    },

    installEmbeddingModel(onProgress, options = {}) {
      return request('install-embedding-model', {}, {
        ...options,
        timeoutMs: options.timeoutMs ?? LONG_OPERATION_TIMEOUT_MS,
        onProgress,
      });
    },

    removeEmbeddingModel(onProgress, options = {}) {
      return request('remove-embedding-model', {}, {
        ...options,
        timeoutMs: options.timeoutMs ?? LONG_OPERATION_TIMEOUT_MS,
        onProgress,
      });
    },

    async installPack(manifest, file, options = {}) {
      if (!file || typeof file.arrayBuffer !== 'function') {
        throw new TypeError('Tệp gói kiến thức không hợp lệ.');
      }
      if (options.signal?.aborted) throw createAbortError(SEARCH_ABORT_MESSAGE);
      const buffer = await file.arrayBuffer();
      if (options.signal?.aborted) throw createAbortError(SEARCH_ABORT_MESSAGE);
      if (!(buffer instanceof ArrayBuffer) || buffer.byteLength <= 0) {
        throw new Error('Tệp gói kiến thức rỗng hoặc không hợp lệ.');
      }
      return request('install-pack', { manifest, buffer }, {
        ...options,
        timeoutMs: options.timeoutMs ?? LONG_OPERATION_TIMEOUT_MS,
        transfer: [buffer],
      });
    },

    prepareExportReport({ baseData, entries }, onProgress, options = {}) {
      return request('prepare-export-report', { baseData, entries }, {
        ...options,
        timeoutMs: options.timeoutMs ?? LONG_OPERATION_TIMEOUT_MS,
        onProgress,
      });
    },

    resolveExportReport({ baseData, entries, choices, precomputedReport = null }, onProgress, options = {}) {
      return request('resolve-export-report', { baseData, entries, choices, precomputedReport }, {
        ...options,
        timeoutMs: options.timeoutMs ?? LONG_OPERATION_TIMEOUT_MS,
        onProgress,
      });
    },

    dispose() {
      bridge.markDisposed();
      bridge.terminateWorker(new Error('Bộ tìm kiếm đã được đóng.'), getRejectError(null));
    },
  };
}

export function createLLMClient({ onToken, onProgress, onRuntimeChanged } = {}) {
  let activeGenerationId = null;
  let loadedModel = null;
  let lastRuntimeDevice = null;
  let restartState = null;

  function matchesLoadedModel(candidate) {
    if (!loadedModel) return false;
    const candidateId = typeof candidate === 'string' ? candidate : candidate?.id;
    const loadedId = typeof loadedModel === 'string' ? loadedModel : loadedModel?.id;
    return Boolean(candidateId && loadedId && candidateId === loadedId);
  }

  function clearGeneration(requestId) {
    if (activeGenerationId === requestId) activeGenerationId = null;
  }

  const cleanupEntry = (requestId, entry) => {
    clearGeneration(requestId);
    if (entry.cancelTimer) clearTimeout(entry.cancelTimer);
  };

  const bridge = createWorkerBridge({
    createWorker: () => new Worker(
      new URL('./llm.worker.js', import.meta.url),
      { type: 'module', name: 'demi-llm-runtime' }
    ),
    disposedMessage: 'LLM Worker đã được đóng.',
    defaultErrorMessage: 'LLM Worker gặp lỗi.',
    messageErrorMessage: 'Không thể đọc phản hồi từ LLM Worker.',
    cleanupEntry,
    onMessage: (message, entry) => {
      if (message.type === 'token') {
        entry.text += message.token || '';
        entry.onToken?.(message.token);
        onToken?.(message.token, message.requestId);
        return;
      }
      if (message.type === 'reset') {
        entry.text = '';
        entry.onReset?.(message);
        return;
      }
      if (message.type === 'progress') {
        entry.onProgress?.(message.progress);
        onProgress?.(message.progress, message.requestId);
        return;
      }
      if (message.type === 'runtime-changed') {
        if (message.device) lastRuntimeDevice = message.device;
        entry.onRuntimeChanged?.(message);
        onRuntimeChanged?.(message, message.requestId);
        return;
      }
      if (message.type === 'error') {
        bridge.clearPendingEntry(message.requestId, entry);
        const error = new Error(message.error || 'LLM không thể hoàn tất yêu cầu.');
        if (message.code) error.code = message.code;
        entry.reject(error);
        return;
      }
      if (['loaded', 'complete', 'cancelled', 'unloaded', 'cache-removed', 'status'].includes(message.type)) {
        if (message.type === 'loaded' && message.device) {
          lastRuntimeDevice = message.device;
        }
        bridge.clearPendingEntry(message.requestId, entry);
        entry.resolve(message);
      }
    },
  });

  function resetWorker(errorMessage) {
    bridge.terminateWorker(errorMessage ? new Error(errorMessage) : undefined);
  }

  function request(type, payload = {}, callbacks = {}) {
    return bridge.dispatch({ type, ...payload }, ({ requestId, resolve, reject }) => {
      const entry = {
        resolve,
        reject,
        onToken: callbacks.onToken,
        onReset: callbacks.onReset,
        onProgress: callbacks.onProgress,
        onRuntimeChanged: callbacks.onRuntimeChanged,
        text: '',
        isGeneration: type === 'generate',
        cancelSent: false,
        cancelTimer: null,
      };
      if (entry.isGeneration && activeGenerationId === null) activeGenerationId = requestId;
      return entry;
    });
  }

  function cancel(requestId) {
    const entry = bridge.pending.get(requestId);
    if (!entry?.isGeneration || entry.cancelSent) {
      return entry?.isGeneration ? entry.promise : Promise.resolve();
    }
    entry.cancelSent = true;
    entry.cancelTimer = setTimeout(() => {
      if (!bridge.pending.has(requestId)) return;
      bridge.clearPendingEntry(requestId, entry);
      resetWorker('LLM Worker đã được khởi động lại sau khi dừng tác vụ bị treo.');
      entry.resolve({
        requestId,
        type: 'cancelled',
        text: entry.text,
        stopped: true,
        workerReset: true,
      });
    }, 3500);
    try {
      bridge.getCurrentWorker()?.postMessage({ requestId, type: 'cancel' });
    } catch (error) {
      bridge.clearPendingEntry(requestId, entry);
      entry.reject(error);
    }
    return entry.promise;
  }

  function recycleAndRetryGeneration({ payload, callbacks, forceWasm, reason }) {
    const state = { cancelled: false, promise: null };
    restartState = state;
    const runRestart = async () => {
      resetWorker();
      let loaded;
      try {
        loaded = await request(
          'load',
          {
            model: loadedModel,
            ...(forceWasm ? { forceWasm: true } : {}),
            supportsWasmWorkerRestart: !forceWasm,
          },
          { onProgress: callbacks.onProgress }
        );
      } catch (loadError) {
        if (state.cancelled) {
          return { type: 'cancelled', text: '', stopped: true, workerReset: true };
        }
        throw loadError;
      }
      if (state.cancelled || bridge.isDisposed()) {
        return { type: 'cancelled', text: '', stopped: true, workerReset: true };
      }
      const runtimeChange = {
        type: 'runtime-changed',
        device: loaded.device,
        dtype: loaded.dtype,
        reason,
      };
      callbacks.onRuntimeChanged?.(runtimeChange);
      onRuntimeChanged?.(runtimeChange);
      return request(
        'generate',
        forceWasm ? { ...payload, forceWasm: true } : payload,
        callbacks
      );
    };
    state.promise = runRestart().finally(() => {
      if (restartState === state) restartState = null;
    });
    return state.promise;
  }

  return {
    async load(model, callbacks = {}) {
      loadedModel = model;
      const forceWasm = Boolean(callbacks.forceWasm);
      try {
        return await request(
          'load',
          {
            model,
            supportsWasmWorkerRestart: !forceWasm,
            ...(forceWasm ? { forceWasm: true } : {}),
          },
          callbacks
        );
      } catch (error) {
        if (error?.code === 'WASM_WORKER_RESTART_REQUIRED' && !forceWasm && !bridge.isDisposed()) {
          resetWorker();
          return request(
            'load',
            { model, forceWasm: true, supportsWasmWorkerRestart: false },
            callbacks
          );
        }
        throw error;
      }
    },
    async generate(payload, callbacks = {}) {
      if (!payload || typeof payload.prompt !== 'string' || !payload.prompt.trim()) {
        return Promise.reject(new TypeError('Nội dung yêu cầu AI không hợp lệ.'));
      }
      // Tự kiểm tra và chuẩn hóa lịch sử ngay từ phía client trước khi gửi qua Worker.
      const sanitizedPayload = {
        ...payload,
        prompt: payload.prompt.trim(),
        history: normalizeConversationHistory(payload.history),
      };
      const allowWasmRestart = Boolean(loadedModel) && !sanitizedPayload.forceWasm;
      try {
        return await request(
          'generate',
          allowWasmRestart ? { ...sanitizedPayload, supportsWasmWorkerRestart: true } : sanitizedPayload,
          callbacks
        );
      } catch (error) {
        if (bridge.isDisposed() || !loadedModel) {
          throw error;
        }
        if (error?.code === 'WASM_WORKER_RESTART_REQUIRED' && !sanitizedPayload.forceWasm) {
          return recycleAndRetryGeneration({
            payload: sanitizedPayload,
            callbacks,
            forceWasm: true,
            reason: 'webgpu-inference-failed',
          });
        }
        if (isRecoverableWorkerStateError(error)) {
          return recycleAndRetryGeneration({
            payload: sanitizedPayload,
            callbacks,
            forceWasm: Boolean(sanitizedPayload.forceWasm || lastRuntimeDevice === 'wasm'),
            reason: 'worker-state-refreshed',
          });
        }
        throw error;
      }
    },
    cancel,
    stop() {
      if (restartState) {
        restartState.cancelled = true;
        resetWorker('Tác vụ chuyển sang WASM đã bị hủy.');
        return restartState.promise.catch(() => {});
      }
      return activeGenerationId === null
        ? Promise.resolve()
        : cancel(activeGenerationId);
    },
    async unload() {
      loadedModel = null;
      lastRuntimeDevice = null;
      if (restartState) {
        restartState.cancelled = true;
        resetWorker('LLM Worker đã được giải phóng.');
        await restartState.promise.catch(() => {});
      }
      if (activeGenerationId !== null) await cancel(activeGenerationId);
      let unloadTimer = null;
      const result = await Promise.race([
        request('unload'),
        new Promise((resolve) => {
          unloadTimer = setTimeout(() => {
            resetWorker('LLM Worker đã được giải phóng sau khi hết thời gian chờ.');
            resolve({ type: 'unloaded' });
          }, 3000);
        }),
      ]).finally(() => {
        if (unloadTimer !== null) clearTimeout(unloadTimer);
      });
      resetWorker();
      return result;
    },
    async removeCache(model) {
      const result = await request('remove-cache', { model });
      if (matchesLoadedModel(model)) {
        loadedModel = null;
        lastRuntimeDevice = null;
      }
      return result;
    },
    dispose() {
      bridge.markDisposed();
      if (restartState) {
        restartState.cancelled = true;
      }
      const generationId = activeGenerationId;
      const generation = generationId === null ? null : bridge.pending.get(generationId);
      if (generation) {
        try {
          bridge.getCurrentWorker()?.postMessage({ requestId: generationId, type: 'cancel' });
        } catch {
          // The worker is terminated below; settle the request locally either way.
        }
        bridge.clearPendingEntry(generationId, generation);
        generation.resolve({
          requestId: generationId,
          type: 'cancelled',
          text: generation.text,
        });
      }
      resetWorker('LLM Worker đã được đóng.');
    },
  };
}
