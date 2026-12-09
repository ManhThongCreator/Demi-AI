import {
  DEFAULT_LLM_MODEL,
  LLM_MODEL_CATALOG,
  buildAlternatingChatMessages,
} from '../../engines/llm/modelCatalog.js';
import {
  configureOnnxWasmPaths,
  configureTransformersEnv,
  formatErrorMessage,
  isWasmMultiThreadingSupported,
} from '../../utils/textNormalization.js';

let transformersPromise = null;
let transformersModule = null;

async function getTransformers() {
  transformersPromise ??= import('@huggingface/transformers').then((transformers) => {
    configureTransformersEnv(transformers, {
      cacheKey: 'demi-transformers-cache',
      clearWebGpuPowerPreference: true,
    });
    transformersModule = transformers;
    return transformers;
  }).catch((error) => {
    transformersPromise = null;
    transformersModule = null;
    throw error;
  });
  return transformersPromise;
}
let generator = null;
let activeModelId = null;
let activeModelRevision = null;
let activeDevice = null;
let activeDtype = null;
let initializedWasmDevice = null;
let interruptCriteria = null;
let generating = false;
let stopRequested = false;
let activeGenerationId = null;
let lifecycleTail = Promise.resolve();
let lifecycleActiveCount = 0;

function runSerializedLifecycle(task) {
  lifecycleActiveCount += 1;
  const next = lifecycleTail.then(async () => {
    try {
      return await task();
    } finally {
      lifecycleActiveCount = Math.max(0, lifecycleActiveCount - 1);
    }
  });
  lifecycleTail = next.catch(() => {});
  return next;
}


function send(requestId, payload) {
  self.postMessage({ requestId, ...payload });
}

function emitStatusProgress(requestId, status, progress = 0) {
  send(requestId, { type: 'progress', progress: { status, progress } });
}

function createWasmRestartError() {
  const error = new Error('Cần khởi động lại Worker để chuyển sang WASM runtime chuẩn.');
  error.code = 'WASM_WORKER_RESTART_REQUIRED';
  return error;
}

function isInputOrTemplateError(error) {
  if (['INVALID_PROMPT', 'INVALID_CHAT_MESSAGES', 'CHAT_TEMPLATE_ERROR'].includes(error?.code)) {
    return true;
  }
  const message = formatErrorMessage(error, '');
  return /Conversation roles must alternate|apply_chat_template|chat template/i.test(message);
}

function resetLoadedModelState() {
  activeModelId = null;
  activeModelRevision = null;
  activeDevice = null;
  activeDtype = null;
}

function emitCancelled(requestId, device = null, dtype = null) {
  send(requestId, {
    type: 'cancelled',
    text: '',
    stopped: true,
    device,
    dtype,
  });
}


function resolveModelDescriptor(candidate) {
  const model = LLM_MODEL_CATALOG.find((item) =>
    typeof candidate === 'string'
      ? item.id === candidate
      : item.id === candidate?.id && item.revision === candidate?.revision
  );
  if (!model) {
    const error = new Error('Model descriptor chưa được xác minh trong danh mục.');
    error.code = 'INVALID_MODEL';
    throw error;
  }
  return model;
}

const WEBGPU_PIPELINE_STALL_MS = 45_000;
const WEBGPU_FIRST_TOKEN_TIMEOUT_MS = 20_000;
const REMOTE_METADATA_TIMEOUT_MS = 12_000;

function withTimeout(promise, timeoutMs, message) {
  let timer = null;
  return Promise.race([
    promise,
    new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error(message)), timeoutMs);
    }),
  ]).finally(() => {
    if (timer !== null) clearTimeout(timer);
  });
}

async function getAvailableDtypes(modelId, options = {}) {
  const { ModelRegistry } = await getTransformers();
  const cached = await ModelRegistry.get_available_dtypes(modelId, {
    ...options,
    local_files_only: true,
  }).catch(() => []);

  if (Array.isArray(cached) && cached.length > 0) {
    return [...new Set(cached)];
  }

  // Khi chưa có bản cache cục bộ, tra cứu metadata từ repository với timeout ngắn để tránh treo vô hạn.
  const remote = await withTimeout(
    ModelRegistry.get_available_dtypes(modelId, {
      ...options,
      local_files_only: false,
    }),
    REMOTE_METADATA_TIMEOUT_MS,
    'Hết thời gian kiểm tra định dạng mô hình từ máy chủ.'
  ).catch(() => []);

  return [...new Set([...(cached || []), ...(remote || [])])];
}

function hasShaderF16(adapter) {
  return Boolean(adapter?.features && adapter.features.has('shader-f16'));
}

function getRuntimePreferences(model) {
  const quantization = model.quantization || 'runtime-selected';
  const flexible = quantization === 'auto' || quantization === 'runtime-selected';
  return {
    expectedDevices: model.runtimeCompatibility?.expectedDevices || ['webgpu', 'wasm'],
    quantization,
    flexible,
    preferredDtypes: flexible ? ['q4f16', 'q4', 'q8', 'int8'] : [quantization],
  };
}

function selectWasmDtype(model, dtypes, notFoundMessage) {
  const { quantization, flexible } = getRuntimePreferences(model);
  const preferences = flexible ? ['q4', 'q8', 'int8'] : [quantization];
  const dtype = preferences.find((item) => dtypes.includes(item));
  if (!dtype) throw new Error(notFoundMessage);
  return dtype;
}

async function chooseRuntime(model) {
  const { expectedDevices, quantization, flexible } = getRuntimePreferences(model);
  const dtypes = await getAvailableDtypes(model.id, { revision: model.revision });
  const canUseWebGPU = expectedDevices.includes('webgpu');
  const adapter = canUseWebGPU && typeof navigator !== 'undefined' && navigator.gpu
    ? await navigator.gpu.requestAdapter().catch(() => null)
    : null;
  const supportsF16 = hasShaderF16(adapter);

  // Chỉ chọn q4f16 khi adapter công bố shader-f16.
  if (adapter && supportsF16 && dtypes.includes('q4f16') &&
    (flexible || quantization === 'q4f16')) {
    return { device: 'webgpu', dtype: 'q4f16', reason: 'webgpu-shader-f16', adapter };
  }

  // Với model yêu cầu dtype cố định, không âm thầm đổi lượng tử hóa.
  if (!flexible && quantization !== 'q4f16') {
    if (adapter && dtypes.includes(quantization)) {
      return { device: 'webgpu', dtype: quantization, reason: 'webgpu-fixed-dtype', adapter };
    }
    if (!dtypes.includes(quantization)) {
      throw new Error('Model không cung cấp dtype đã cấu hình: ' + quantization);
    }
  }

  if (!expectedDevices.includes('wasm')) {
    throw new Error(
      supportsF16
        ? 'Model yêu cầu WebGPU nhưng không có dtype WebGPU tương thích.'
        : 'Model yêu cầu WebGPU với shader-f16, nhưng GPU hiện tại không hỗ trợ tính năng này.'
    );
  }

  const dtype = selectWasmDtype(
    model,
    dtypes,
    'Model không có định dạng lượng tử hóa tương thích với WASM.',
  );

  return {
    device: 'wasm',
    dtype,
    reason: adapter ? 'webgpu-incompatible-use-wasm' : 'webgpu-unavailable',
  };
}

async function chooseWasmRuntime(model) {
  const { expectedDevices } = getRuntimePreferences(model);
  if (!expectedDevices.includes('wasm')) {
    throw new Error('Model không cho phép chuyển sang WASM khi WebGPU gặp lỗi.');
  }

  const dtypes = await getAvailableDtypes(model.id, { revision: model.revision });
  const dtype = selectWasmDtype(
    model,
    dtypes,
    'Model không có dtype WASM tương thích với cấu hình hiện tại.',
  );
  return { device: 'wasm', dtype, reason: 'wasm-fallback' };
}

async function checkStorage(modelId, options, cached = false) {
  if (cached) return { supported: true, cached: true, sufficient: true };
  if (typeof navigator === 'undefined' || !navigator.storage?.estimate) {
    return { supported: false, sufficient: true };
  }

  try {
    const estimate = await navigator.storage.estimate();
    const quota = Number(estimate.quota);
    if (!Number.isFinite(quota) || quota <= 0) {
      return { supported: true, known: false, sufficient: true };
    }

    const { ModelRegistry } = await getTransformers();
    const files = await ModelRegistry.get_pipeline_files(
      'text-generation', modelId, options
    );
    const metadata = await Promise.all(
      files.map((file) => ModelRegistry.get_file_metadata(
        modelId, file, { revision: options.revision }
      ))
    );
    const downloadBytes = metadata.reduce(
      (sum, item) => sum + (Number(item?.size) || 0),
      0
    );
    const remaining = Math.max(0, quota - Number(estimate.usage || 0));
    const required = Math.ceil(downloadBytes * 1.5);
    return {
      supported: true,
      known: true,
      downloadBytes,
      remaining,
      required,
      sufficient: remaining >= required,
    };
  } catch (error) {
    return {
      supported: true,
      known: false,
      sufficient: true,
      warning: formatErrorMessage(error, 'Không thể ước lượng dung lượng.'),
    };
  }
}

async function unload() {
  if (interruptCriteria) {
    stopRequested = true;
    interruptCriteria.interrupt();
  }
  interruptCriteria = null;
  if (generator?.dispose) await generator.dispose();
  generator = null;
  resetLoadedModelState();
}

function progressCallback(requestId) {
  let lastEmitAt = 0;
  let lastStatus = '';
  return (event) => {
    const status = event.status || 'loading';
    const progress = Number.isFinite(event.progress) ? event.progress : null;
    const now = Date.now();
    const isProgressTick = status === 'progress' && (progress === null || progress < 100);
    if (isProgressTick && status === lastStatus && now - lastEmitAt < 80) {
      return;
    }
    lastEmitAt = now;
    lastStatus = status;
    send(requestId, {
      type: 'progress',
      progress: {
        status,
        file: event.file || '',
        progress,
        loaded: event.loaded || 0,
        total: event.total || 0,
      },
    });
  };
}

function setOnnxWebGpuAdapter(transformers, adapter) {
  const webgpuEnv = transformers?.env?.backends?.onnx?.webgpu;
  if (!webgpuEnv) return;
  webgpuEnv.powerPreference = undefined;
  webgpuEnv.adapter = adapter || undefined;
}

async function createPipeline(model, options, requestId) {
  const transformers = await getTransformers();
  const { pipeline } = transformers;
  const { adapter, reason: _reason, ...pipelineOptions } = options;
  setOnnxWebGpuAdapter(transformers, pipelineOptions.device === 'webgpu' ? adapter : null);
  if (initializedWasmDevice === null) {
    configureOnnxWasmPaths(transformers, pipelineOptions.device);
    initializedWasmDevice = pipelineOptions.device;
  }

  if (pipelineOptions.device !== 'webgpu') {
    return pipeline('text-generation', model.id, {
      ...pipelineOptions,
      revision: model.revision,
      progress_callback: progressCallback(requestId),
    });
  }

  // Bảo vệ khỏi trường hợp WebGPU shader/session bị treo sau khi tải tệp xong.
  let stallTimer = null;
  let settled = false;
  const baseProgress = progressCallback(requestId);
  const resetStallTimer = (rejectStall) => {
    if (stallTimer !== null) clearTimeout(stallTimer);
    stallTimer = setTimeout(() => {
      if (!settled) {
        settled = true;
        stallTimer = null;
        rejectStall(new Error('Khởi tạo WebGPU vượt quá thời gian chờ; chuyển sang WASM.'));
      }
    }, WEBGPU_PIPELINE_STALL_MS);
  };

  return new Promise((resolve, reject) => {
    resetStallTimer(reject);
    pipeline('text-generation', model.id, {
      ...pipelineOptions,
      revision: model.revision,
      progress_callback: (event) => {
        if (settled) return;
        resetStallTimer(reject);
        baseProgress(event);
      },
    }).then((instance) => {
      if (settled) {
        instance?.dispose?.().catch?.(() => {});
        return;
      }
      settled = true;
      if (stallTimer !== null) {
        clearTimeout(stallTimer);
        stallTimer = null;
      }
      resolve(instance);
    }, (error) => {
      if (settled) return;
      settled = true;
      if (stallTimer !== null) {
        clearTimeout(stallTimer);
        stallTimer = null;
      }
      reject(error);
    });
  });
}

async function checkRuntimeBudget(model, options, budgetErrorPrefix, causeError = undefined) {
  const { ModelRegistry } = await getTransformers();
  const modelOptions = { ...options, revision: model.revision };
  const cached = await ModelRegistry.is_pipeline_cached(
    'text-generation', model.id, modelOptions
  ).catch(() => false);
  const budget = await checkStorage(model.id, modelOptions, cached);
  if (!budget.sufficient) {
    throw new Error(
      `${budgetErrorPrefix}: cần khoảng ` +
      Math.ceil(budget.required / 1048576) +
      ' MiB, còn ' + Math.floor(budget.remaining / 1048576) + ' MiB.',
      causeError ? { cause: causeError } : undefined
    );
  }
  return { options, cached, budget };
}

async function prepareWasmFallback(model, causeError, budgetErrorPrefix) {
  const options = await chooseWasmRuntime(model);
  return checkRuntimeBudget(model, options, budgetErrorPrefix, causeError);
}

async function load(requestId, candidate, runtimeOptions = {}) {
  const model = resolveModelDescriptor(candidate || DEFAULT_LLM_MODEL);
  const selectedId = model.id;
  const forceWasm = Boolean(runtimeOptions.forceWasm);
  const supportsWasmWorkerRestart = Boolean(runtimeOptions.supportsWasmWorkerRestart);

  if (
    generator &&
    activeModelId === selectedId &&
    activeModelRevision === model.revision &&
    (!forceWasm || activeDevice === 'wasm')
  ) {
    send(requestId, {
      type: 'loaded',
      modelId: activeModelId,
      revision: activeModelRevision,
      device: activeDevice,
      dtype: activeDtype,
      cached: true,
    });
    return;
  }

  await getTransformers();
  await unload();
  emitStatusProgress(requestId, 'checking', 0);

  let options = forceWasm || initializedWasmDevice === 'wasm'
    ? await chooseWasmRuntime(model)
    : await chooseRuntime(model);
  let { cached, budget } = await checkRuntimeBudget(model, options, 'Không đủ dung lượng');

  emitStatusProgress(requestId, cached ? 'loading-cache' : 'downloading', 0);

  try {
    generator = await createPipeline(model, options, requestId);
  } catch (initialError) {
    generator = null;
    if (options.device !== 'webgpu') throw initialError;

    emitStatusProgress(requestId, 'gpu-fallback', null);

    ({ options, cached, budget } = await prepareWasmFallback(
      model,
      initialError,
      'Không đủ dung lượng cho WASM fallback'
    ));

    if (supportsWasmWorkerRestart && initializedWasmDevice === 'webgpu') {
      throw createWasmRestartError();
    }

    emitStatusProgress(requestId, cached ? 'loading-cache' : 'downloading', 0);
    generator = await createPipeline(model, options, requestId);
  }

  activeModelId = selectedId;
  activeModelRevision = model.revision;
  activeDevice = options.device;
  activeDtype = options.dtype;
  send(requestId, {
    type: 'loaded',
    modelId: activeModelId,
    revision: activeModelRevision,
    device: activeDevice,
    dtype: activeDtype,
    cached,
    storage: budget,
    runtimeReason: options.reason,
  });
}

function getInferenceRuntimeProfile(device) {
  if (device === 'webgpu') {
    return {
      maxPairs: 3,
      maxChars: 2800,
      maxItemChars: 1000,
      maxContextItems: 3,
      maxContextChars: 900,
      defaultMaxNewTokens: 256,
      doSample: true,
      topK: 24,
    };
  }
  if (isWasmMultiThreadingSupported()) {
    return {
      maxPairs: 2,
      maxChars: 2000,
      maxItemChars: 800,
      maxContextItems: 2,
      maxContextChars: 800,
      defaultMaxNewTokens: 224,
      doSample: true,
      topK: 20,
    };
  }
  // Khi WASM chạy đơn luồng (!crossOriginIsolated), thu gọn ngữ cảnh và bỏ top-k/softmax trên 262k từ vựng để giảm mạnh độ trễ.
  return {
    maxPairs: 1,
    maxChars: 900,
    maxItemChars: 450,
    maxContextItems: 2,
    maxContextChars: 500,
    defaultMaxNewTokens: 160,
    doSample: false,
    topK: 0,
  };
}

function buildGenerationOptions(payload, streamer, criteria, StoppingCriteriaList, runtimeProfile) {
  const modelDefault =
    LLM_MODEL_CATALOG.find((item) => item.id === activeModelId)?.maxNewTokens || 384;
  const requestedTokens = Number(payload.maxNewTokens);
  const capTokens = runtimeProfile?.defaultMaxNewTokens ?? modelDefault;
  const rawMaxTokens = Number.isFinite(requestedTokens) && requestedTokens > 0
    ? (runtimeProfile?.doSample === false ? Math.min(requestedTokens, capTokens) : requestedTokens)
    : Math.min(modelDefault, capTokens);
  const doSample = runtimeProfile?.doSample ?? true;

  return {
    max_new_tokens: Math.max(32, Math.min(rawMaxTokens, 768)),
    do_sample: doSample,
    ...(doSample
      ? {
          temperature: Math.max(0.1, Math.min(Number(payload.temperature) || 0.65, 1.2)),
          ...(runtimeProfile?.topK ? { top_k: runtimeProfile.topK } : {}),
        }
      : {}),
    repetition_penalty: 1.08,
    streamer,
    stopping_criteria: new StoppingCriteriaList([criteria]),
  };
}

async function generate(requestId, payload) {
  if (generating || lifecycleActiveCount > 0) {
    const error = new Error('Mô hình đang xử lý yêu cầu khác.');
    error.code = 'BUSY';
    throw error;
  }
  if (!generator) {
    const error = new Error('Chưa nạp mô hình AI.');
    error.code = 'NOT_READY';
    throw error;
  }

  generating = true;
  activeGenerationId = requestId;
  stopRequested = false;

  try {
    // A model can only be generated after load(), which initializes this module.
    // The synchronous fast path keeps the existing generation protocol immediate.
    const transformers = transformersModule || await getTransformers();
    const {
      InterruptableStoppingCriteria,
      StoppingCriteriaList,
      TextStreamer,
    } = transformers;
    interruptCriteria = new InterruptableStoppingCriteria();
    const initialProfile = getInferenceRuntimeProfile(activeDevice);
    let messages = buildAlternatingChatMessages(payload, initialProfile);
    let emittedAnyToken = false;
    const run = async ({ firstTokenTimeoutMs = null, runtimeProfile = initialProfile } = {}) => {
      let generatedText = '';
      let firstTokenTimer = null;
      const clearFirstTokenTimer = () => {
        if (firstTokenTimer !== null) {
          clearTimeout(firstTokenTimer);
          firstTokenTimer = null;
        }
      };

      let onFirstTokenTimeout = null;
      const armFirstTokenTimer = (delayMs) => {
        clearFirstTokenTimer();
        if (!onFirstTokenTimeout) return;
        firstTokenTimer = setTimeout(onFirstTokenTimeout, delayMs);
      };

      const streamer = new TextStreamer(generator.tokenizer, {
        skip_prompt: true,
        skip_special_tokens: true,
        token_callback_function: () => {
          if (!stopRequested && !emittedAnyToken && onFirstTokenTimeout) {
            armFirstTokenTimer(firstTokenTimeoutMs);
          }
        },
        callback_function: (chunk) => {
          if (stopRequested || !chunk) return;
          clearFirstTokenTimer();
          generatedText += chunk;
          emittedAnyToken = true;
          send(requestId, { type: 'token', token: chunk });
        },
      });

      const generationPromise = generator(
        messages,
        buildGenerationOptions(payload, streamer, interruptCriteria, StoppingCriteriaList, runtimeProfile)
      );

      if (firstTokenTimeoutMs && firstTokenTimeoutMs > 0) {
        const timeoutPromise = new Promise((_, reject) => {
          onFirstTokenTimeout = () => {
            if (!stopRequested && !emittedAnyToken) {
              interruptCriteria?.interrupt();
              reject(new Error('WebGPU không phản hồi token đầu tiên kịp thời.'));
            }
          };
          armFirstTokenTimer(firstTokenTimeoutMs);
        });
        try {
          await Promise.race([generationPromise, timeoutPromise]);
        } finally {
          onFirstTokenTimeout = null;
          clearFirstTokenTimer();
        }
      } else {
        await generationPromise;
      }
      return generatedText;
    };

    let text;
    try {
      text = await run(
        activeDevice === 'webgpu'
          ? { firstTokenTimeoutMs: WEBGPU_FIRST_TOKEN_TIMEOUT_MS }
          : undefined
      );
    } catch (gpuError) {
      if (stopRequested) {
        emitCancelled(requestId, activeDevice, activeDtype);
        return;
      }
      if (isInputOrTemplateError(gpuError) || activeDevice !== 'webgpu') {
        throw gpuError;
      }

      if (emittedAnyToken) {
        emittedAnyToken = false;
        send(requestId, { type: 'reset' });
      }

      emitStatusProgress(requestId, 'gpu-runtime-fallback', null);

      const failedGenerator = generator;
      generator = null;
      if (failedGenerator?.dispose) {
        await failedGenerator.dispose().catch(() => {});
      }
      activeDevice = null;
      activeDtype = null;

      const model = LLM_MODEL_CATALOG.find((item) => item.id === activeModelId);
      const { options: fallback } = await prepareWasmFallback(
        model,
        gpuError,
        'GPU inference thất bại và không đủ dung lượng để chuyển sang WASM'
      );

      // Người dùng có thể bấm dừng trong lúc kiểm tra dtype/dung lượng.
      if (stopRequested) {
        resetLoadedModelState();
        emitCancelled(requestId);
        return;
      }

      if (payload.supportsWasmWorkerRestart && initializedWasmDevice === 'webgpu') {
        resetLoadedModelState();
        throw createWasmRestartError();
      }

      try {
        generator = await createPipeline(model, fallback, requestId);
      } catch (fallbackError) {
        generator = null;
        resetLoadedModelState();
        throw new Error(
          'WebGPU inference thất bại; WASM fallback cũng không tải được: ' +
          formatErrorMessage(fallbackError, String(fallbackError)),
          { cause: fallbackError }
        );
      }

      // Không chạy lại nếu stop được gửi trong lúc pipeline WASM đang tải.
      if (stopRequested) {
        if (generator?.dispose) await generator.dispose().catch(() => {});
        generator = null;
        resetLoadedModelState();
        emitCancelled(requestId);
        return;
      }

      activeDevice = fallback.device;
      activeDtype = fallback.dtype;
      interruptCriteria = new InterruptableStoppingCriteria();
      send(requestId, {
        type: 'runtime-changed',
        device: activeDevice,
        dtype: activeDtype,
        reason: 'webgpu-inference-failed',
      });
      const fallbackProfile = getInferenceRuntimeProfile(activeDevice);
      messages = buildAlternatingChatMessages(payload, fallbackProfile);
      text = await run({ runtimeProfile: fallbackProfile });
    }

    send(requestId, {
      type: stopRequested ? 'cancelled' : 'complete',
      text,
      stopped: stopRequested,
      device: activeDevice,
      dtype: activeDtype,
    });
  } catch (error) {
    if (stopRequested) {
      emitCancelled(requestId, activeDevice, activeDtype);
      return;
    }
    if (isInputOrTemplateError(error)) {
      error.code = error.code || 'CHAT_TEMPLATE_ERROR';
    } else {
      error.code = error.code || 'GENERATION_FAILED';
    }
    throw error;
  } finally {
    generating = false;
    activeGenerationId = null;
    interruptCriteria = null;
  }
}

function cancelGeneration(requestId) {
  if (!generating || activeGenerationId !== requestId) return;
  stopRequested = true;
  interruptCriteria?.interrupt();
}

self.addEventListener('message', async (event) => {
  const { requestId, type, ...payload } = event.data || {};
  if (!requestId || !type) return;

  try {
    if (type === 'load') {
      await runSerializedLifecycle(() => load(requestId, payload.model || payload.modelId, {
        forceWasm: payload.forceWasm,
        supportsWasmWorkerRestart: payload.supportsWasmWorkerRestart,
      }));
    } else if (type === 'generate') {
      await generate(requestId, payload);
    } else if (type === 'cancel' || type === 'stop') {
      cancelGeneration(requestId);
    } else if (type === 'unload') {
      await runSerializedLifecycle(async () => {
        await unload();
        send(requestId, { type: 'unloaded' });
      });
    } else if (type === 'remove-cache') {
      await runSerializedLifecycle(async () => {
        const { ModelRegistry } = await getTransformers();
        const model = resolveModelDescriptor(payload.model || DEFAULT_LLM_MODEL);
        const modelId = model.id;
        if (activeModelId === modelId && activeModelRevision === model.revision) {
          await unload();
        }

        const dtypes = await getAvailableDtypes(modelId, {
          revision: model.revision,
        }).catch(() => ['q4f16', 'q4', 'q8', 'int8']);
        const variants = dtypes?.length ? dtypes : [null];
        const results = [];
        for (const dtype of variants) {
          results.push({
            modelId,
            result: await ModelRegistry.clear_pipeline_cache(
              'text-generation',
              modelId,
              { ...(dtype ? { dtype } : {}), revision: model.revision }
            ),
          });
        }

        send(requestId, {
          type: 'cache-removed',
          result: {
            modelsProcessed: 1,
            variants: results.length,
            filesDeleted: results.reduce(
              (sum, item) => sum + (item.result.filesDeleted || 0),
              0
            ),
            details: results,
          },
        });
      });
    }
  } catch (error) {
    send(requestId, {
      type: 'error',
      code: error?.code || 'WORKER_REQUEST_FAILED',
      error: formatErrorMessage(error, 'LLM Worker gặp lỗi.'),
    });
  }
});
