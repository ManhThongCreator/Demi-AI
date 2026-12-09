import { useCallback, useEffect, useRef, useState } from 'react';
import {
  createKnowledgeSearchClient,
  createLLMClient,
} from '../../infrastructure/workers/workerClients.js';
import { DEFAULT_LLM_MODEL, DEFAULT_LLM_MODEL_ID, LLM_IDLE_UNLOAD_MS } from '../../engines/llm/modelCatalog.js';
import { formatErrorMessage } from '../../utils/textNormalization.js';

export function useModelRuntime({ searchClientRef }) {
  const [embeddingState, setEmbeddingState] = useState({
    status: 'not-installed',
    progress: null,
    error: '',
  });
  const [llmState, setLLMState] = useState({
    status: 'not-loaded',
    progress: null,
    error: '',
    modelId: DEFAULT_LLM_MODEL_ID,
    device: null,
    dtype: null,
    cached: null,
  });
  const llmClientRef = useRef(null);
  const ownedSearchClientRef = useRef(null);
  const llmIdleTimerRef = useRef(null);
  const llmOpSeqRef = useRef(0);
  const generationRef = useRef(0);
  const llmStatusRef = useRef(llmState.status);
  const embeddingStatusRef = useRef(embeddingState.status);
  const mountedRef = useRef(true);
  llmStatusRef.current = llmState.status;
  embeddingStatusRef.current = embeddingState.status;

  useEffect(() => {
    mountedRef.current = true;
    const client = createLLMClient({
      onRuntimeChanged: ({ device, dtype }) => {
        if (mountedRef.current) {
          setLLMState((current) => (
            ['not-loaded', 'removing'].includes(current.status)
              ? current
              : { ...current, device, dtype }
          ));
        }
      },
    });
    llmClientRef.current = client;
    return () => {
      mountedRef.current = false;
      llmOpSeqRef.current += 1;
      generationRef.current += 1;
      if (llmIdleTimerRef.current) {
        clearTimeout(llmIdleTimerRef.current);
        llmIdleTimerRef.current = null;
      }
      client.dispose();
      llmClientRef.current = null;
      const ownedSearchClient = ownedSearchClientRef.current;
      if (ownedSearchClient) {
        ownedSearchClientRef.current = null;
        if (searchClientRef.current === ownedSearchClient) {
          searchClientRef.current = null;
        }
        ownedSearchClient.dispose();
      }
    };
  }, [searchClientRef]);

  const clearLLMIdleUnload = useCallback(() => {
    if (llmIdleTimerRef.current) {
      clearTimeout(llmIdleTimerRef.current);
      llmIdleTimerRef.current = null;
    }
  }, []);

  const scheduleLLMIdleUnload = useCallback(() => {
    clearLLMIdleUnload();
    const scheduledSeq = llmOpSeqRef.current;
    llmIdleTimerRef.current = setTimeout(async () => {
      llmIdleTimerRef.current = null;
      if (!mountedRef.current || llmOpSeqRef.current !== scheduledSeq) return;
      try {
        await llmClientRef.current?.unload();
        if (!mountedRef.current || llmOpSeqRef.current !== scheduledSeq) return;
        setLLMState((current) => ['loaded', 'error'].includes(current.status)
          ? { ...current, status: 'not-loaded', progress: null }
          : current);
      } catch (error) {
        console.warn('Demi: không thể tự giải phóng bộ nhớ mô hình.', error);
      }
    }, LLM_IDLE_UNLOAD_MS);
  }, [clearLLMIdleUnload]);

  const beginLLMGeneration = useCallback(() => {
    generationRef.current += 1;
    return generationRef.current;
  }, []);

  const invalidateLLMGeneration = useCallback(() => {
    generationRef.current += 1;
  }, []);

  const isCurrentLLMGeneration = useCallback(
    (generation) => generation === generationRef.current,
    [],
  );

  const stopLLMGeneration = useCallback(async () => {
    if (llmClientRef.current && llmStatusRef.current === 'generating') {
      const stopRequest = llmClientRef.current.stop().catch(() => {});
      if (mountedRef.current) {
        setLLMState((current) => current.status === 'generating'
          ? { ...current, status: 'loaded' }
          : current);
      }
      await stopRequest;
    }
  }, []);

  const setLLMError = useCallback((error, fallback) => {
    if (!mountedRef.current) return;
    setLLMState((current) => ({
      ...current,
      status: 'error',
      progress: null,
      error: formatErrorMessage(error, fallback),
    }));
  }, []);

  const setEmbeddingError = useCallback((error, fallback) => {
    if (!mountedRef.current) return;
    setEmbeddingState({
      status: 'error',
      progress: null,
      error: formatErrorMessage(error, fallback),
    });
  }, []);

  const loadLLM = useCallback(async () => {
    const client = llmClientRef.current;
    if (!client || ['loading', 'generating', 'removing'].includes(llmStatusRef.current)) return;
    clearLLMIdleUnload();
    const opSeq = ++llmOpSeqRef.current;
    setLLMState((current) => ({ ...current, status: 'loading', progress: null, error: '' }));
    try {
      const result = await client.load(DEFAULT_LLM_MODEL, {
        onProgress: (progress) => {
          if (!mountedRef.current || llmOpSeqRef.current !== opSeq) return;
          setLLMState((current) => ({
            ...current,
            status: 'loading',
            progress,
            error: '',
          }));
        },
      });
      if (!mountedRef.current || llmOpSeqRef.current !== opSeq) return;
      setLLMState({
        status: 'loaded',
        progress: null,
        error: '',
        modelId: result.modelId,
        device: result.device,
        dtype: result.dtype,
        cached: result.cached,
      });
      scheduleLLMIdleUnload();
    } catch (error) {
      if (llmOpSeqRef.current !== opSeq) return;
      setLLMError(error, 'Không thể nạp mô hình AI.');
    }
  }, [clearLLMIdleUnload, scheduleLLMIdleUnload, setLLMError]);

  const unloadLLM = useCallback(async () => {
    const client = llmClientRef.current;
    if (!client || ['loading', 'removing'].includes(llmStatusRef.current)) return;
    clearLLMIdleUnload();
    invalidateLLMGeneration();
    const opSeq = ++llmOpSeqRef.current;
    try {
      await client.unload();
      if (!mountedRef.current || llmOpSeqRef.current !== opSeq) return;
      setLLMState((current) => ({ ...current, status: 'not-loaded', progress: null, error: '' }));
    } catch (error) {
      if (llmOpSeqRef.current !== opSeq) return;
      setLLMError(error, 'Không thể giải phóng mô hình.');
    }
  }, [clearLLMIdleUnload, invalidateLLMGeneration, setLLMError]);

  const removeLLM = useCallback(async () => {
    const client = llmClientRef.current;
    if (!client || llmStatusRef.current === 'removing') return;
    clearLLMIdleUnload();
    invalidateLLMGeneration();
    const opSeq = ++llmOpSeqRef.current;
    setLLMState((current) => ({ ...current, status: 'removing', error: '', progress: null }));
    try {
      await client.unload();
      if (llmOpSeqRef.current !== opSeq) return;
      await client.removeCache(DEFAULT_LLM_MODEL);
      if (!mountedRef.current || llmOpSeqRef.current !== opSeq) return;
      setLLMState({
        status: 'not-loaded',
        progress: null,
        error: '',
        modelId: DEFAULT_LLM_MODEL_ID,
        device: null,
        dtype: null,
        cached: null,
      });
    } catch (error) {
      if (llmOpSeqRef.current !== opSeq) return;
      setLLMError(error, 'Không thể gỡ dữ liệu mô hình.');
    }
  }, [clearLLMIdleUnload, invalidateLLMGeneration, setLLMError]);

  const installEmbeddingModel = useCallback(async () => {
    const client = searchClientRef.current;
    if (!client || ['downloading', 'indexing', 'removing'].includes(embeddingStatusRef.current)) return;
    setEmbeddingState({ status: 'downloading', progress: null, error: '' });
    try {
      const result = await client.installEmbeddingModel((progress) => {
        if (!mountedRef.current) return;
        setEmbeddingState({
          status: progress.stage === 'index' ? 'indexing' : 'downloading',
          progress,
          error: '',
        });
      });
      if (!mountedRef.current) return;
      setEmbeddingState({
        status: 'ready',
        progress: {
          stage: 'complete',
          processed: Number(result?.index?.processed) || 0,
          total: Number(result?.index?.total) || 0,
        },
        error: '',
      });
    } catch (error) {
      setEmbeddingError(error, 'Không thể cài đặt mô hình embedding.');
    }
  }, [searchClientRef, setEmbeddingError]);

  const removeEmbeddingModel = useCallback(async () => {
    const client = searchClientRef.current;
    if (!client || ['downloading', 'indexing', 'removing'].includes(embeddingStatusRef.current)) return;
    setEmbeddingState({ status: 'removing', progress: null, error: '' });
    try {
      await client.removeEmbeddingModel((progress) => {
        if (!mountedRef.current) return;
        setEmbeddingState({ status: 'removing', progress, error: '' });
      });
      if (!mountedRef.current) return;
      setEmbeddingState({ status: 'not-installed', progress: null, error: '' });
    } catch (error) {
      setEmbeddingError(error, 'Không thể gỡ mô hình embedding.');
    } finally {
      client.dispose();
      if (ownedSearchClientRef.current === client) {
        ownedSearchClientRef.current = null;
      }
      if (mountedRef.current && searchClientRef.current === client) {
        const replacement = createKnowledgeSearchClient();
        ownedSearchClientRef.current = replacement;
        searchClientRef.current = replacement;
      }
    }
  }, [searchClientRef, setEmbeddingError]);

  return {
    embeddingState,
    setEmbeddingState,
    llmState,
    llmStatusRef,
    setLLMState,
    llmClientRef,
    scheduleLLMIdleUnload,
    clearLLMIdleUnload,
    beginLLMGeneration,
    invalidateLLMGeneration,
    isCurrentLLMGeneration,
    stopLLMGeneration,
    loadLLM,
    unloadLLM,
    removeLLM,
    installEmbeddingModel,
    removeEmbeddingModel,
  };
}
