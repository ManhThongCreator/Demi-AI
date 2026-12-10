import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createKnowledgeSearchClient } from '../../infrastructure/workers/workerClients.js';
import {
  getGenerationCutoverStatus,
  getKnowledgeMetadata,
  openKnowledgeDatabase,
  replaceKnowledgeSource,
  rollbackActiveGeneration,
  setKnowledgeMetadata,
} from '../../infrastructure/database/knowledgeDatabase.js';
import {
  getCustomKnowledgeCount,
  getLearnedKnowledgeCount,
  getLearnedKnowledgePage,
  getPendingLearnedKnowledgeReviews,
} from '../../infrastructure/database/repositories.js';
import { cleanupIncompleteKnowledgeRestores } from '../../infrastructure/backup/knowledgeBackup.js';
import { purgeDeprecatedKnowledgeLocalStorage } from '../../utils/chatStorage.js';
import { createAbortError } from '../../utils/textNormalization.js';

const DEFAULT_STEP_TIMEOUT_MS = 120_000;
const BOOTSTRAP_ABORT_MESSAGE = 'Tác vụ khởi tạo Demi đã bị hủy.';

function throwIfAborted(signal) {
  if (signal?.aborted) throw createAbortError(BOOTSTRAP_ABORT_MESSAGE);
}

/**
 * Timeout hoặc abort dừng chuỗi khởi tạo; thao tác IndexedDB đang chạy
 * không thể bị hủy an toàn và phải tự hoàn tất trước khi được giải phóng.
 */
async function runStep(name, label, operation, onProgress, timeoutMs, signal) {
  throwIfAborted(signal);
  const reportProgress = (progress) => {
    try {
      onProgress(progress);
    } catch (error) {
      console.warn('Demi: không thể cập nhật tiến độ bootstrap.', error);
    }
  };

  const stepController = new AbortController();
  const { signal: stepSignal } = stepController;
  let timer;
  let resolveAbort;
  const abortPromise = new Promise((resolve) => {
    resolveAbort = resolve;
  });
  abortPromise.catch(() => undefined);

  const abortFromParent = () => {
    resolveAbort();
    stepController.abort();
  };

  signal?.addEventListener('abort', abortFromParent, { once: true });
  if (signal?.aborted) abortFromParent();
  reportProgress({ name, label, status: 'running' });

  const operationPromise = Promise.resolve().then(() => {
    throwIfAborted(stepSignal);
    return operation(stepSignal);
  });
  operationPromise.catch(() => undefined);

  const timeoutPromise = new Promise((resolve) => {
    timer = setTimeout(() => {
      resolve();
      // Hủy signal của bước để các đoạn code sau await không tiếp tục ghi dữ liệu.
      stepController.abort();
    }, timeoutMs);
  });
  timeoutPromise.catch(() => undefined);

  try {
    const outcome = await Promise.race([
      operationPromise.then(
        (value) => ({ kind: 'ok', value }),
        (error) => ({ kind: 'error', error })
      ),
      timeoutPromise.then(() => ({ kind: 'timeout' })),
      abortPromise.then(() => ({ kind: 'abort' })),
    ]);

    if (outcome.kind === 'ok') {
      reportProgress({ name, label, status: 'complete' });
      return outcome.value;
    }

    let error;
    if (outcome.kind === 'timeout') {
      error = new Error('Quá thời gian khi thực hiện bước: ' + label + '.');
      error.name = 'TimeoutError';
    } else if (outcome.kind === 'abort') {
      error = createAbortError(BOOTSTRAP_ABORT_MESSAGE);
    } else {
      error = outcome.error;
    }

    const interrupted = outcome.kind === 'abort' ||
      outcome.kind === 'timeout' ||
      error?.name === 'AbortError' ||
      error?.name === 'TimeoutError';

    if (interrupted) {
      stepController.abort();
      // IndexedDB requests cannot always be cancelled. Drain the active operation
      // before allowing a retry to start, preventing overlapping bootstrap writes.
      await operationPromise.catch(() => undefined);
    }

    reportProgress({
      name,
      label,
      status: error?.name === 'AbortError' ? 'cancelled' : 'error',
    });
    throw error;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', abortFromParent);
  }
}

/**
 * @typedef {{ name: string, label: string, status: string }} BootstrapProgress
 * @typedef {{
 *   knowledgeData: { qaData: unknown[] },
 *   baseDataSignature: string,
 *   searchClient: ReturnType<typeof createKnowledgeSearchClient>,
 *   onProgress?: (progress: BootstrapProgress) => void,
 *   timeoutMs?: number,
 *   signal?: AbortSignal,
 * }} BootstrapOptions
 */

/** @param {BootstrapOptions} options */
export async function initializeDemi(options) {
  const {
    knowledgeData,
    baseDataSignature,
    searchClient,
    onProgress = () => {},
    timeoutMs = DEFAULT_STEP_TIMEOUT_MS,
    signal,
  } = options;
  if (!Number.isInteger(timeoutMs) || timeoutMs < 1) {
    throw new RangeError('Thời hạn khởi tạo phải là số nguyên dương.');
  }
  if (!knowledgeData || !Array.isArray(knowledgeData.qaData)) {
    throw new TypeError('Dữ liệu kiến thức đóng gói không hợp lệ.');
  }
  if (!searchClient || typeof searchClient.searchDetailed !== 'function') {
    throw new TypeError('Knowledge Search client chưa được khởi tạo.');
  }

  await runStep(
    'environment',
    'Kiểm tra môi trường trình duyệt',
    () => {
      if (typeof window === 'undefined' || typeof indexedDB === 'undefined') {
        throw new Error('Demi cần chạy trong trình duyệt có hỗ trợ IndexedDB.');
      }
    },
    onProgress,
    timeoutMs,
    signal
  );

  const database = await runStep(
    'database',
    'Mở cơ sở dữ liệu kiến thức',
    () => openKnowledgeDatabase(),
    onProgress,
    timeoutMs,
    signal
  );

  let generationRolledBack = false;
  await runStep(
    'generation-verify',
    'Kiểm tra toàn vẹn generation đang hoạt động',
    async (stepSignal) => {
      const status = await getGenerationCutoverStatus({ verifyChecksum: false });
      throwIfAborted(stepSignal);

      // Chỉ xét rollback khi thực sự có generation đang active.
      // Nếu chưa có pointer (lần chạy đầu / DB mới), activeHealth là null
      // nhưng đó KHÔNG phải lỗi — bỏ qua để không gọi rollback vô ích.
      if (!status.pointer?.generationId) {
        return;
      }

      if (status.activeHealth?.ok) {
        return;
      }

      console.warn(
        'Demi: generation đang hoạt động gặp lỗi toàn vẹn; đang tự động khôi phục.',
        status.activeHealth?.reason,
      );

      try {
        await rollbackActiveGeneration();
        generationRolledBack = true;
      } catch (rollbackError) {
        // Không có generation dự phòng hoặc rollback thất bại:
        // log cảnh báo nhưng KHÔNG throw, để bootstrap tiếp tục.
        console.warn(
          'Demi: không thể rollback generation; tiếp tục với generation hiện tại.',
          rollbackError,
        );
        onProgress({
          name: 'generation-verify',
          label: 'Không thể rollback generation; tiếp tục với dữ liệu hiện tại',
          status: 'warning',
        });
      }
    },
    onProgress,
    timeoutMs,
    signal
  );

  await runStep(
    'repositories',
    'Đồng bộ kho gốc và dọn bộ nhớ cục bộ cũ',
    async (stepSignal) => {
      purgeDeprecatedKnowledgeLocalStorage();
      const existingSignature = generationRolledBack
        ? null
        : await getKnowledgeMetadata('bundled-signature');
      throwIfAborted(stepSignal);
      if (!existingSignature || existingSignature !== baseDataSignature) {
        await replaceKnowledgeSource('bundled', knowledgeData.qaData);
        throwIfAborted(stepSignal);
        if (baseDataSignature) {
          await setKnowledgeMetadata('bundled-signature', baseDataSignature);
          throwIfAborted(stepSignal);
        }
      }

      await Promise.all([
        getCustomKnowledgeCount(),
        getLearnedKnowledgeCount(),
      ]);
    },
    onProgress,
    timeoutMs,
    signal
  );

  try {
    await runStep(
      'recovery',
      'Dọn các phiên khôi phục bị gián đoạn',
      () => cleanupIncompleteKnowledgeRestores(),
      onProgress,
      timeoutMs,
      signal
    );
  } catch (error) {
    if (signal?.aborted || error?.name === 'TimeoutError') throw error;
    console.warn('Demi: không dọn được phiên restore cũ; dữ liệu đang hoạt động vẫn được giữ nguyên.', error);
    onProgress({
      name: 'recovery',
      label: 'Dọn các phiên khôi phục bị gián đoạn',
      status: 'warning',
    });
  }

  onProgress({
    name: 'search-worker',
    label: 'Khởi tạo client tìm kiếm; worker sẽ chạy khi cần',
    status: 'complete',
  });

  const [learnedPage, learnedTotal, reviewProposals] = await runStep(
    'local-state',
    'Đọc kiến thức và đề xuất rà soát',
    () => Promise.all([
      getLearnedKnowledgePage({ limit: 50 }),
      getLearnedKnowledgeCount(),
      getPendingLearnedKnowledgeReviews(),
    ]),
    onProgress,
    timeoutMs,
    signal
  );

  let embeddingMetadata;
  try {
    embeddingMetadata = await runStep(
      'embedding-metadata',
      'Đọc metadata embedding tùy chọn',
      () => getKnowledgeMetadata('pretrained-embedding-v1'),
      onProgress,
      timeoutMs,
      signal
    );
  } catch (error) {
    if (signal?.aborted || error?.name === 'TimeoutError') throw error;
    console.warn('Demi: không đọc được metadata embedding; tìm kiếm từ khóa vẫn khả dụng.', error);
    onProgress({
      name: 'embedding-metadata',
      label: 'Metadata embedding không khả dụng; tiếp tục với tìm kiếm ngoại tuyến',
      status: 'warning',
    });
  }

  return {
    databaseVersion: database.version,
    learnedRecords: learnedPage.records,
    learnedTotal,
    reviewProposals,
    embeddingMetadata,
  };
}

/**
 * @param {{
 *   knowledgeData: { qaData: unknown[] },
 *   baseDataSignature: string,
 *   searchClientRef: { current: ReturnType<typeof createKnowledgeSearchClient> | null },
 *   indexReadyRef: { current: boolean },
 *   onInitialized: (result: any) => void,
 *   onFailure: (error: unknown) => void,
 * }} options
 */
export function useDemiBootstrap({
  knowledgeData,
  baseDataSignature,
  searchClientRef,
  indexReadyRef,
  onInitialized,
  onFailure,
}) {
  const [bootstrapProgressState, setBootstrapProgressState] = useState(null);
  const [externalDataLoading, setExternalDataLoading] = useState(false);
  const [bootstrapAttempt, setBootstrapAttempt] = useState(0);
  const activeBootstrapPromiseRef = useRef(Promise.resolve());

  const knowledgeDataRef = useRef(knowledgeData);
  knowledgeDataRef.current = knowledgeData;

  // Mỗi bộ đầu vào có một identity riêng để render đầu tiên đã phản ánh trạng thái
  // loading/error chính xác, không cần setState đồng bộ bên trong useEffect.
  const bootstrapKey = useMemo(() => `${baseDataSignature}::${bootstrapAttempt}`, [baseDataSignature, bootstrapAttempt]);
  const currentBootstrapState = bootstrapProgressState?.key === bootstrapKey
    ? bootstrapProgressState
    : { status: 'loading', progress: null, error: '' };

  const isDataLoading = currentBootstrapState.status === 'loading' || externalDataLoading;
  const bootstrapProgress = currentBootstrapState.progress;
  const dataLoadError = currentBootstrapState.error;

  // App cũng dùng setter này cho các thao tác nhập kho kiến thức ngoài bootstrap.
  const setIsDataLoading = useCallback((nextValue) => {
    setExternalDataLoading((currentValue) => (
      typeof nextValue === 'function'
        ? Boolean(nextValue(currentValue))
        : Boolean(nextValue)
    ));
  }, []);

  // Dùng useRef để lưu callback mới nhất, tránh việc useEffect chạy lại do callback thay đổi
  const onInitializedRef = useRef(onInitialized);
  const onFailureRef = useRef(onFailure);

  useEffect(() => {
    onInitializedRef.current = onInitialized;
    onFailureRef.current = onFailure;
  }, [onInitialized, onFailure]);

  useEffect(() => {
    const abortController = new AbortController();
    const { signal } = abortController;
    let cancelled = false;
    let disposed = false;

    const searchClient = createKnowledgeSearchClient();
    const disposeClient = () => {
      if (disposed) return;
      disposed = true;

      if (searchClient && typeof searchClient.dispose === 'function') {
        try {
          searchClient.dispose();
        } catch (disposeError) {
          console.warn('Demi: không thể giải phóng search worker.', disposeError);
        }
      }
    };

    searchClientRef.current = searchClient;

    const runBootstrap = activeBootstrapPromiseRef.current
      .catch(() => undefined)
      .then(() => {
        if (cancelled || signal.aborted) return null;
        return initializeDemi({
          knowledgeData: knowledgeDataRef.current,
          baseDataSignature,
          searchClient,
          signal, // Truyền signal vào
          onProgress: (progress) => {
            if (!cancelled && !signal.aborted) {
              setBootstrapProgressState((previous) => ({
                key: bootstrapKey,
                status: previous?.key === bootstrapKey ? previous.status : 'loading',
                progress,
                error: previous?.key === bootstrapKey ? previous.error : '',
              }));
            }
          },
        });
      });

    activeBootstrapPromiseRef.current = runBootstrap;

    runBootstrap
      .then((result) => {
        if (cancelled || signal.aborted || !result) return;
        onInitializedRef.current(result);
        setBootstrapProgressState((previous) => ({
          key: bootstrapKey,
          status: 'ready',
          progress: previous?.key === bootstrapKey ? previous.progress : null,
          error: '',
        }));
        indexReadyRef.current = true;
      })
      .catch((error) => {
        if (cancelled || signal.aborted) return;

        indexReadyRef.current = false;
        if (searchClientRef.current === searchClient) {
          searchClientRef.current = null;
        }
        disposeClient();

        console.warn('Demi: IndexedDB chưa sẵn sàng. Chỉ sử dụng dữ liệu gốc đã đóng gói; không nạp kho cá nhân vào RAM.', error);

        onFailureRef.current(error);

        // Cải thiện thông báo lỗi
        let errorMessage = 'Không thể khởi tạo kho dữ liệu cục bộ.';
        if (error instanceof Error) {
          if (error.name === 'SecurityError') {
            errorMessage = 'Trình duyệt đang chặn IndexedDB (có thể do chế độ ẩn danh). Vui lòng tắt ẩn danh để lưu dữ liệu.';
          } else {
            errorMessage = error.message;
          }
        }
        setBootstrapProgressState((previous) => ({
          key: bootstrapKey,
          status: 'error',
          progress: previous?.key === bootstrapKey ? previous.progress : null,
          error: errorMessage,
        }));
      });

    return () => {
      cancelled = true;
      abortController.abort(); // Hủy tác vụ khi unmount hoặc re-run
      indexReadyRef.current = false;

      // Đảm bảo dispose an toàn
      disposeClient();
      if (searchClientRef.current === searchClient) {
        searchClientRef.current = null;
      }
    };
    // Loại bỏ onInitialized, onFailure khỏi dependency array vì đã dùng ref
  }, [baseDataSignature, bootstrapKey, indexReadyRef, searchClientRef]);

  const retryBootstrap = useCallback(() => {
    setExternalDataLoading(false);
    setBootstrapAttempt((attempt) => attempt + 1);
  }, []);

  return {
    isDataLoading,
    setIsDataLoading,
    bootstrapProgress,
    dataLoadError,
    retryBootstrap,
  };
}
