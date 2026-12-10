import {
  useCallback,
  useEffect,
  useRef,
  useState,
} from 'react';

import {
  createKnowledgeSearchClient,
  createLLMClient,
} from '../../infrastructure/workers/workerClients.js';

import {
  DEFAULT_LLM_MODEL,
  DEFAULT_LLM_MODEL_ID,
  LLM_IDLE_UNLOAD_MS,
} from '../../engines/llm/modelCatalog.js';

import {
  formatErrorMessage,
} from '../../utils/textNormalization.js';

const EMBEDDING_BUSY_STATES = [
  'downloading',
  'indexing',
  'removing',
];

const LLM_BUSY_STATES = [
  'loading',
  'generating',
  'removing',
];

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
  const embeddingOpSeqRef = useRef(0);

  const generationRef = useRef(0);

  const llmStatusRef = useRef(llmState.status);
  const embeddingStatusRef = useRef(embeddingState.status);

  const mountedRef = useRef(false);

  llmStatusRef.current = llmState.status;
  embeddingStatusRef.current = embeddingState.status;

  // ============================================
  // CLIENT INITIALIZATION AND CLEANUP
  // ============================================

  useEffect(() => {
    mountedRef.current = true;

    const client = createLLMClient({
      onRuntimeChanged: ({ device, dtype }) => {
        if (!mountedRef.current) return;

        setLLMState((current) => {
          if (
            ['not-loaded', 'removing'].includes(
              current.status
            )
          ) {
            return current;
          }

          return {
            ...current,
            device,
            dtype,
          };
        });
      },
    });

    llmClientRef.current = client;

    return () => {
      mountedRef.current = false;

      llmOpSeqRef.current += 1;
      embeddingOpSeqRef.current += 1;
      generationRef.current += 1;

      if (llmIdleTimerRef.current) {
        clearTimeout(llmIdleTimerRef.current);
        llmIdleTimerRef.current = null;
      }

      llmClientRef.current = null;

      try {
        client.dispose();
      } catch (error) {
        console.warn(
          'Demi: không thể dispose LLM client.',
          error
        );
      }

      const ownedClient = ownedSearchClientRef.current;

      if (ownedClient) {
        ownedSearchClientRef.current = null;

        if (searchClientRef.current === ownedClient) {
          searchClientRef.current = null;
        }

        try {
          ownedClient.dispose();
        } catch (error) {
          console.warn(
            'Demi: không thể dispose Search Client.',
            error
          );
        }
      }
    };
  }, [searchClientRef]);

  // ============================================
  // LLM TIMER
  // ============================================

  const clearLLMIdleUnload = useCallback(() => {
    if (llmIdleTimerRef.current !== null) {
      clearTimeout(llmIdleTimerRef.current);
      llmIdleTimerRef.current = null;
    }
  }, []);

  const scheduleLLMIdleUnload = useCallback(() => {
    clearLLMIdleUnload();

    const scheduledSeq = llmOpSeqRef.current;

    llmIdleTimerRef.current = setTimeout(async () => {
      llmIdleTimerRef.current = null;

      if (
        !mountedRef.current ||
        llmOpSeqRef.current !== scheduledSeq ||
        llmStatusRef.current !== 'loaded'
      ) {
        return;
      }

      const client = llmClientRef.current;

      if (!client) return;

      const unloadSeq = ++llmOpSeqRef.current;

      try {
        await client.unload();

        if (
          !mountedRef.current ||
          llmOpSeqRef.current !== unloadSeq
        ) {
          return;
        }

        setLLMState((current) => {
          if (current.status !== 'loaded') {
            return current;
          }

          return {
            ...current,
            status: 'not-loaded',
            progress: null,
          };
        });
      } catch (error) {
        if (
          mountedRef.current &&
          llmOpSeqRef.current === unloadSeq
        ) {
          console.warn(
            'Demi: không thể tự giải phóng bộ nhớ mô hình.',
            error
          );
        }
      }
    }, LLM_IDLE_UNLOAD_MS);
  }, [clearLLMIdleUnload]);

  // ============================================
  // GENERATION CONTROL
  // ============================================

  const beginLLMGeneration = useCallback(() => {
    generationRef.current += 1;

    return generationRef.current;
  }, []);

  const invalidateLLMGeneration = useCallback(() => {
    generationRef.current += 1;
  }, []);

  const isCurrentLLMGeneration = useCallback(
    (generation) => {
      return generation === generationRef.current;
    },
    []
  );

  const stopLLMGeneration = useCallback(async () => {
    const client = llmClientRef.current;

    if (
      !client ||
      llmStatusRef.current !== 'generating'
    ) {
      return;
    }

    try {
      await client.stop();
    } catch (error) {
      console.warn(
        'Demi: không thể dừng generation.',
        error
      );
    } finally {
      if (mountedRef.current) {
        setLLMState((current) => {
          if (current.status !== 'generating') {
            return current;
          }

          return {
            ...current,
            status: 'loaded',
            progress: null,
          };
        });
      }
    }
  }, []);

  // ============================================
  // ERROR HANDLERS
  // ============================================

  const setLLMError = useCallback((error, fallback) => {
    if (!mountedRef.current) return;

    setLLMState((current) => ({
      ...current,
      status: 'error',
      progress: null,
      error: formatErrorMessage(error, fallback),
    }));
  }, []);

  const setEmbeddingError = useCallback(
    (error, fallback) => {
      if (!mountedRef.current) return;

      setEmbeddingState((current) => ({
        ...current,
        status: 'error',
        progress: null,
        error: formatErrorMessage(error, fallback),
      }));
    },
    []
  );

  // ============================================
  // LLM LOAD
  // ============================================

  const loadLLM = useCallback(async () => {
    const client = llmClientRef.current;

    if (
      !client ||
      !mountedRef.current ||
      LLM_BUSY_STATES.includes(llmStatusRef.current)
    ) {
      return;
    }

    clearLLMIdleUnload();

    const opSeq = ++llmOpSeqRef.current;

    setLLMState((current) => ({
      ...current,
      status: 'loading',
      progress: null,
      error: '',
    }));

    try {
      const result = await client.load(
        DEFAULT_LLM_MODEL,
        {
          onProgress: (progress) => {
            if (
              !mountedRef.current ||
              llmOpSeqRef.current !== opSeq
            ) {
              return;
            }

            setLLMState((current) => ({
              ...current,
              status: 'loading',
              progress,
              error: '',
            }));
          },
        }
      );

      if (
        !mountedRef.current ||
        llmOpSeqRef.current !== opSeq
      ) {
        return;
      }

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
      if (
        !mountedRef.current ||
        llmOpSeqRef.current !== opSeq
      ) {
        return;
      }

      setLLMError(
        error,
        'Không thể nạp mô hình AI.'
      );
    }
  }, [
    clearLLMIdleUnload,
    scheduleLLMIdleUnload,
    setLLMError,
  ]);

  // ============================================
  // LLM UNLOAD
  // ============================================

  const unloadLLM = useCallback(async () => {
    const client = llmClientRef.current;

    if (
      !client ||
      !mountedRef.current ||
      ['loading', 'removing'].includes(
        llmStatusRef.current
      )
    ) {
      return;
    }

    clearLLMIdleUnload();
    invalidateLLMGeneration();

    const opSeq = ++llmOpSeqRef.current;

    try {
      await client.unload();

      if (
        !mountedRef.current ||
        llmOpSeqRef.current !== opSeq
      ) {
        return;
      }

      setLLMState((current) => ({
        ...current,
        status: 'not-loaded',
        progress: null,
        error: '',
      }));
    } catch (error) {
      if (
        !mountedRef.current ||
        llmOpSeqRef.current !== opSeq
      ) {
        return;
      }

      setLLMError(
        error,
        'Không thể giải phóng mô hình.'
      );
    }
  }, [
    clearLLMIdleUnload,
    invalidateLLMGeneration,
    setLLMError,
  ]);

  // ============================================
  // LLM REMOVE
  // ============================================

  const removeLLM = useCallback(async () => {
    const client = llmClientRef.current;

    if (
      !client ||
      !mountedRef.current ||
      llmStatusRef.current === 'removing'
    ) {
      return;
    }

    clearLLMIdleUnload();
    invalidateLLMGeneration();

    const opSeq = ++llmOpSeqRef.current;

    setLLMState((current) => ({
      ...current,
      status: 'removing',
      error: '',
      progress: null,
    }));

    try {
      await client.unload();

      if (
        !mountedRef.current ||
        llmOpSeqRef.current !== opSeq
      ) {
        return;
      }

      await client.removeCache(DEFAULT_LLM_MODEL);

      if (
        !mountedRef.current ||
        llmOpSeqRef.current !== opSeq
      ) {
        return;
      }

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
      if (
        !mountedRef.current ||
        llmOpSeqRef.current !== opSeq
      ) {
        return;
      }

      setLLMError(
        error,
        'Không thể gỡ dữ liệu mô hình.'
      );
    }
  }, [
    clearLLMIdleUnload,
    invalidateLLMGeneration,
    setLLMError,
  ]);

  // ============================================
  // EMBEDDING INSTALL
  // ============================================

  const installEmbeddingModel = useCallback(async () => {
    const client = searchClientRef.current;

    if (
      !client ||
      !mountedRef.current ||
      EMBEDDING_BUSY_STATES.includes(
        embeddingStatusRef.current
      )
    ) {
      return;
    }

    const opSeq = ++embeddingOpSeqRef.current;

    setEmbeddingState({
      status: 'downloading',
      progress: null,
      error: '',
    });

    try {
      const result = await client.installEmbeddingModel(
        (progress) => {
          if (
            !mountedRef.current ||
            embeddingOpSeqRef.current !== opSeq
          ) {
            return;
          }

          setEmbeddingState({
            status:
              progress.stage === 'index'
                ? 'indexing'
                : 'downloading',
            progress,
            error: '',
          });
        }
      );

      if (
        !mountedRef.current ||
        embeddingOpSeqRef.current !== opSeq
      ) {
        return;
      }

      setEmbeddingState({
        status: 'ready',
        progress: {
          stage: 'complete',
          processed:
            Number(result?.index?.processed) || 0,
          total:
            Number(result?.index?.total) || 0,
        },
        error: '',
      });
    } catch (error) {
      if (
        !mountedRef.current ||
        embeddingOpSeqRef.current !== opSeq
      ) {
        return;
      }

      setEmbeddingError(
        error,
        'Không thể cài đặt mô hình embedding.'
      );
    }
  }, [
    searchClientRef,
    setEmbeddingError,
  ]);

  // ============================================
  // EMBEDDING REMOVE
  // ============================================

  const removeEmbeddingModel = useCallback(async () => {
    const client = searchClientRef.current;

    if (
      !client ||
      !mountedRef.current ||
      EMBEDDING_BUSY_STATES.includes(
        embeddingStatusRef.current
      )
    ) {
      return;
    }

    const opSeq = ++embeddingOpSeqRef.current;

    setEmbeddingState({
      status: 'removing',
      progress: null,
      error: '',
    });

    let removed = false;

    try {
      await client.removeEmbeddingModel(
        (progress) => {
          if (
            !mountedRef.current ||
            embeddingOpSeqRef.current !== opSeq
          ) {
            return;
          }

          setEmbeddingState({
            status: 'removing',
            progress,
            error: '',
          });
        }
      );

      if (
        !mountedRef.current ||
        embeddingOpSeqRef.current !== opSeq
      ) {
        return;
      }

      removed = true;

      setEmbeddingState({
        status: 'not-installed',
        progress: null,
        error: '',
      });
    } catch (error) {
      if (
        !mountedRef.current ||
        embeddingOpSeqRef.current !== opSeq
      ) {
        return;
      }

      setEmbeddingError(
        error,
        'Không thể gỡ mô hình embedding.'
      );
    } finally {
      if (
        removed &&
        mountedRef.current &&
        embeddingOpSeqRef.current === opSeq
      ) {
        // Only dispose clients owned by this hook.
        if (ownedSearchClientRef.current === client) {
          ownedSearchClientRef.current = null;

          if (searchClientRef.current === client) {
            searchClientRef.current = null;
          }

          try {
            client.dispose();
          } catch (error) {
            console.warn(
              'Demi: không thể dispose Search Client.',
              error
            );
          }

          // Create a replacement only while mounted.
          const replacement = createKnowledgeSearchClient();

          ownedSearchClientRef.current = replacement;
          searchClientRef.current = replacement;
        }
      }
    }
  }, [
    searchClientRef,
    setEmbeddingError,
  ]);

  // ============================================
  // RETURN API
  // ============================================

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
