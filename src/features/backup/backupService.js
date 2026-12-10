import {
  getGenerationCutoverConfig,
  getKnowledgePage,
  getKnowledgeReviewPage,
  getKnowledgeVersionPage,
  rollbackActiveGeneration,
} from '../../infrastructure/database/knowledgeDatabase.js';
import {
  commitStagedKnowledgeRestore,
  createKnowledgeBackupStream,
  discardStagedKnowledgeRestore,
  restoreKnowledgeStreamToGeneration,
  stageKnowledgeRecordsRestore,
  stageKnowledgeRestore,
} from '../../infrastructure/backup/knowledgeBackup.js';
import { MAX_KNOWLEDGE_PACK_BYTES } from '../knowledge/knowledgePack.js';
import {
  CHAT_STORAGE_KEY,
  CUSTOM_KNOWLEDGE_BASE_KEY,
  CUSTOM_KNOWLEDGE_KEY,
  captureLocalBackupSnapshot,
  createFullBackup,
  downloadJsonFileAsync,
  LEARNED_KEY,
  loadChatHistory,
  parseFullBackup,
  restoreFullBackup,
  restoreLocalBackupSnapshot,
  UNKNOWN_QUESTIONS_KEY,
} from '../../utils/chatStorage.js';
import {
  assertValidUploadFile,
  collectPaginatedRecords,
  createKnowledgeSignature,
  formatErrorMessage,
  formatLocaleCount,
  readFileUtf8Text,
} from '../../utils/textNormalization.js';

async function loadKnowledgeHistory() {
  const [versions, reviews] = await Promise.all([
    collectPaginatedRecords((afterKey) => getKnowledgeVersionPage({ afterKey, limit: 500 })),
    collectPaginatedRecords((afterId) => getKnowledgeReviewPage({ afterId, limit: 500 })),
  ]);
  return { versions, reviews };
}

const BACKUP_EXPORT_PAGE_SIZE = 200;

async function readKnowledgeSourceRecords(source) {
  return collectPaginatedRecords((afterId) => getKnowledgePage({
    source,
    afterId,
    limit: BACKUP_EXPORT_PAGE_SIZE,
  }));
}

/**
 * @param {Record<string, unknown>} knowledgeData
 * @param {Storage} [storage]
 * @param {{ onProgress?: (progress: Record<string, unknown>) => void, onWarnings?: (warnings: string[]) => void }} [options]
 */
export async function exportFullBackup(knowledgeData, storage, { onProgress, onWarnings } = {}) {
  let completed = 0;
  const totalSteps = 3;
  const track = async (label, task) => {
    onProgress?.({ stage: 'load', processed: completed, total: totalSteps, label });
    const value = await task;
    completed += 1;
    onProgress?.({ stage: 'load', processed: completed, total: totalSteps, label });
    return value;
  };
  const [customRecords, learnedRecords, history] = await Promise.all([
    track('Đang đọc kho tùy chỉnh...', readKnowledgeSourceRecords('custom')),
    track('Đang đọc kiến thức đã học...', readKnowledgeSourceRecords('learned')),
    track('Đang đọc lịch sử phiên bản và rà soát...', loadKnowledgeHistory()),
  ]);
  onProgress?.({ stage: 'pack', processed: totalSteps, total: totalSteps, label: 'Đang đóng gói tệp backup...' });
  const storageOverrides = {
    [CUSTOM_KNOWLEDGE_KEY]: customRecords,
    [CUSTOM_KNOWLEDGE_BASE_KEY]: null,
    [LEARNED_KEY]: learnedRecords,
  };
  const warnings = [];
  const backup = createFullBackup(knowledgeData, storage, storageOverrides, history, {
    onWarning: (warning) => warnings.push(warning),
  });
  if (warnings.length) {
    onWarnings?.(warnings);
  }
  return backup;
}

export function exportStreamingBackup(options) {
  return createKnowledgeBackupStream(options);
}

export function stageStreamingBackup(file, options) {
  return stageKnowledgeRestore(file, options);
}

export async function commitStreamingBackup(restoreId, options) {
  return commitStagedKnowledgeRestore(restoreId, options);
}

export function discardStreamingBackup(restoreId) {
  return discardStagedKnowledgeRestore(restoreId);
}

export function restoreStreamingToGeneration(file, options) {
  return restoreKnowledgeStreamToGeneration(file, options);
}

export function rollbackGenerationRestore(targetGenerationId = null) {
  return rollbackActiveGeneration(targetGenerationId);
}

export { getGenerationCutoverConfig };

/**
 * @param {{
 *   storage: Record<string, unknown>,
 *   bundledKnowledge: { qaData: Record<string, unknown>[] },
 *   knowledgeHistory: { versions: Record<string, unknown>[], reviews: Record<string, unknown>[] },
 * }} backup
 * @param {Record<string, unknown>} currentKnowledge
 * @param {{ storage?: Storage, onProgress?: (progress: Record<string, unknown>) => void }} [options]
 */
export async function restoreFullBackupData(backup, currentKnowledge, { storage, onProgress } = {}) {
  void currentKnowledge;
  const previousLocalSnapshot = captureLocalBackupSnapshot(storage);
  if (!previousLocalSnapshot) {
    throw new Error('Không thể truy cập localStorage để chuẩn bị khôi phục backup.');
  }
  const restoredCustom = backup.storage[CUSTOM_KNOWLEDGE_KEY] ?? [];
  const restoredLearned = backup.storage[LEARNED_KEY] ?? [];
  if (!Array.isArray(restoredCustom) || !Array.isArray(restoredLearned)) {
    throw new TypeError('Backup thiếu danh sách kiến thức cần khôi phục.');
  }
  const stagedRecords = new Array(
    backup.bundledKnowledge.qaData.length + restoredCustom.length + restoredLearned.length,
  );
  let writeCursor = 0;
  for (const [source, list] of [
    ['bundled', backup.bundledKnowledge.qaData],
    ['custom', restoredCustom],
    ['learned', restoredLearned],
  ]) {
    for (let index = 0; index < list.length; index += 1) {
      const record = list[index];
      stagedRecords[writeCursor] = record.source === source ? record : { ...record, source };
      writeCursor += 1;
    }
  }
  const staged = await stageKnowledgeRecordsRestore({
    records: stagedRecords,
    history: backup.knowledgeHistory,
    onProgress,
  });

  let committedResult = null;
  try {
    onProgress?.({
      stage: 'commit',
      processed: staged.records,
      total: staged.records,
      label: 'Đang áp dụng dữ liệu khôi phục vào IndexedDB...',
    });
    committedResult = await commitStagedKnowledgeRestore(staged.restoreId, {
      replaceSources: ['bundled', 'custom', 'learned'],
      retainCount: 1,
    });
    if (!restoreFullBackup(backup, storage)) {
      throw new Error('Không thể ghi dữ liệu hội thoại/cài đặt vào localStorage.');
    }
    return {
      committed: true,
      stagedRecords: staged.records,
      generationId: committedResult.generationId,
    };
  } catch (restoreError) {
    const rollbackFailures = [];
    if (!restoreLocalBackupSnapshot(previousLocalSnapshot, storage)) {
      rollbackFailures.push('không thể khôi phục localStorage');
    }
    if (committedResult?.committed) {
      if (committedResult.previousGenerationId) {
        await rollbackActiveGeneration(committedResult.previousGenerationId).catch((error) => {
          rollbackFailures.push(formatErrorMessage(error, 'không thể hoàn tác Generation IndexedDB'));
        });
      }
    } else {
      await discardStagedKnowledgeRestore(staged.restoreId).catch((error) => {
        rollbackFailures.push(formatErrorMessage(error, 'không thể dọn dữ liệu staging'));
      });
    }
    if (rollbackFailures.length) {
      throw new Error(
        `Khôi phục backup thất bại; ${rollbackFailures.join('; ')}. ` +
        `Lỗi gốc: ${formatErrorMessage(restoreError)}`,
        { cause: restoreError }
      );
    }
    throw restoreError;
  }
}

export function createBackupManagement({
  knowledgeData,
  setKnowledgeSnapshot,
  setMessages,
  refreshAfterFullRestore,
  refreshLearnedKnowledge,
  refreshReviewProposals,
  clearExportReview,
  appendBotReply,
  setBackupProgress,
  setBackupNotice,
  setPendingBackupConfirm,
  setShowLearningManager,
}) {
  let activePendingBackup = null;
  let isCommitting = false;

  const reportBackupProgress = (progress) => {
    setBackupProgress?.(progress ? { active: true, ...progress } : null);
  };

  const handleBackupExport = async () => {
    setBackupNotice?.(null);
    reportBackupProgress({
      stage: 'load',
      processed: 0,
      total: 3,
      label: 'Đang chuẩn bị dữ liệu backup...',
    });
    try {
      const exportWarnings = [];
      const backup = await exportFullBackup(knowledgeData, undefined, {
        onProgress: (progress) => reportBackupProgress(progress),
        onWarnings: (warnings) => exportWarnings.push(...warnings),
      });
      await downloadJsonFileAsync(backup, 'demi-backup.json');
      const baseMessage = 'Đã tạo backup Demi đầy đủ: dữ liệu gốc, kiến thức đã học, kho tùy chỉnh, hội thoại, câu hỏi chưa biết, lịch sử và cài đặt.';
      const warningNote = exportWarnings.length
        ? `\n\nLưu ý nhẹ: Một số dữ liệu cũ đã được tự động chuẩn hóa hoặc lọc bỏ khi đóng gói (${exportWarnings.join('; ')}).`
        : '';
      if (exportWarnings.length) {
        setBackupNotice?.({
          type: 'warning',
          title: 'Lưu ý nhẹ khi xuất backup',
          message: `Một số bản ghi lỗi hoặc dữ liệu cũ đã được lọc bỏ/chuẩn hóa trong tệp xuất (${exportWarnings.join('; ')}). Dữ liệu gốc trên thiết bị vẫn được giữ nguyên.`,
          warnings: exportWarnings,
        });
      }
      appendBotReply(`${baseMessage}${warningNote}`);
    } catch (error) {
      appendBotReply(`Không tạo được backup: ${formatErrorMessage(error)}`);
    } finally {
      reportBackupProgress(null);
    }
  };

  const handleStreamingBackupExport = async () => {
    try {
      const filePicker = /** @type {Window & { showSaveFilePicker?: (options: unknown) => Promise<{ createWritable: () => Promise<WritableStream> }> }} */ (window);
      if (typeof filePicker.showSaveFilePicker !== 'function') {
        throw new Error('Trình duyệt chưa hỗ trợ ghi tệp streaming trực tiếp. Hãy dùng Chrome hoặc Edge bản mới.');
      }
      const handle = await filePicker.showSaveFilePicker({
        suggestedName: 'demi-knowledge-backup.ndjson',
        types: [{ description: 'Demi streaming backup', accept: { 'application/x-ndjson': ['.ndjson'] } }],
      });
      reportBackupProgress({
        stage: 'stream-export',
        processed: 0,
        total: 0,
        label: 'Đang xuất backup streaming và tính checksum...',
      });
      const writable = await handle.createWritable();
      await exportStreamingBackup({
        onProgress: (progress) => {
          const processed = Number(progress?.processed) || 0;
          const total = Number(progress?.total) || 0;
          const chunks = Number(progress?.chunks) || 0;
          reportBackupProgress({
            stage: 'stream-export',
            processed,
            total,
            label: `Đang xuất backup streaming (${formatLocaleCount(processed)}${total ? `/${formatLocaleCount(total)}` : ''} bản ghi · ${formatLocaleCount(chunks)} chunk)...`,
          });
        },
      }).pipeTo(writable);
      appendBotReply('Đã xuất backup streaming cho toàn bộ kho kiến thức IndexedDB và xác minh checksum từng chunk.');
    } catch (error) {
      if (error?.name === 'AbortError') return;
      appendBotReply(`Không tạo được backup streaming: ${formatErrorMessage(error)}`);
    } finally {
      reportBackupProgress(null);
    }
  };

  const commitPendingFullBackup = async (pending) => {
    let committed = false;
    reportBackupProgress({
      stage: 'stage',
      processed: 0,
      total: pending.summary.original + pending.summary.learned,
      label: 'Đang chuẩn bị khôi phục backup Demi...',
    });
    try {
      await restoreFullBackupData(pending.backup, knowledgeData, {
        onProgress: (progress) => reportBackupProgress(progress),
      });
      committed = true;
      activePendingBackup = null;
      setPendingBackupConfirm?.(null);
      const signature = pending.signature ?? createKnowledgeSignature(pending.backup.bundledKnowledge);
      setKnowledgeSnapshot({ data: pending.backup.bundledKnowledge, signature });
      setMessages(loadChatHistory());
      await refreshAfterFullRestore();
      clearExportReview();
      appendBotReply('Đã khôi phục backup Demi thành công. Toàn bộ dữ liệu được nạp lại và vẫn có thể sử dụng khi không có kết nối mạng.');
      return true;
    } catch (error) {
      appendBotReply(committed
        ? `Backup đã được khôi phục nhưng không làm mới được giao diện: ${formatErrorMessage(error)}`
        : `Không nhập được backup: ${formatErrorMessage(error)}`);
      return false;
    } finally {
      reportBackupProgress(null);
    }
  };

  const commitPendingStreamingBackup = async (pending) => {
    let committed = false;
    reportBackupProgress({
      stage: 'commit',
      processed: pending.staged.records,
      total: pending.staged.records,
      label: 'Đang áp dụng backup streaming vào kho kiến thức...',
    });
    try {
      await commitStreamingBackup(pending.staged.restoreId);
      committed = true;
      await refreshLearnedKnowledge();
      await refreshReviewProposals();
      activePendingBackup = null;
      setPendingBackupConfirm?.(null);
      appendBotReply('Đã khôi phục kho kiến thức từ backup streaming trong một transaction IndexedDB nguyên tử. Lịch sử phiên bản và đề xuất rà soát được giữ lại hoặc bổ sung, không bị xóa.');
      return true;
    } catch (error) {
      let reportedError = error;
      if (!committed && pending.staged?.restoreId) {
        try {
          await discardStreamingBackup(pending.staged.restoreId);
        } catch (cleanupError) {
          reportedError = new Error(
            `Không thể dọn dữ liệu khôi phục tạm: ${formatErrorMessage(cleanupError)}`,
            { cause: error }
          );
        }
      }
      activePendingBackup = null;
      setPendingBackupConfirm?.(null);
      appendBotReply(committed
        ? `Backup streaming đã được khôi phục nhưng không làm mới được giao diện: ${formatErrorMessage(reportedError)}`
        : `Không khôi phục được backup streaming; dữ liệu đang hoạt động được giữ nguyên: ${formatErrorMessage(reportedError)}`);
      return false;
    } finally {
      reportBackupProgress(null);
    }
  };

  const confirmPendingBackup = async (pendingArg) => {
    if (isCommitting) return false;
    const pending = pendingArg || activePendingBackup;
    if (!pending) return false;
    isCommitting = true;
    try {
      if (pending.kind === 'full-backup') {
        return await commitPendingFullBackup(pending);
      }
      if (pending.kind === 'streaming-backup') {
        return await commitPendingStreamingBackup(pending);
      }
      return false;
    } finally {
      isCommitting = false;
    }
  };

  const cancelPendingBackup = async (pendingArg) => {
    if (isCommitting) return;
    const pending = pendingArg || activePendingBackup;
    activePendingBackup = null;
    setPendingBackupConfirm?.(null);
    if (pending?.kind === 'streaming-backup' && pending.staged?.restoreId) {
      await discardStreamingBackup(pending.staged.restoreId).catch(() => {});
    }
  };

  const discardSupersededPendingBackup = () => {
    if (activePendingBackup?.kind === 'streaming-backup' && activePendingBackup.staged?.restoreId) {
      const staleRestoreId = activePendingBackup.staged.restoreId;
      void discardStreamingBackup(staleRestoreId).catch(() => {});
    }
    activePendingBackup = null;
  };

  const handleStreamingBackupImport = async (event) => {
    const input = event.currentTarget;
    const file = input.files?.[0];
    if (!file || isCommitting) {
      input.value = '';
      return;
    }
    let staged;
    reportBackupProgress({
      stage: 'stage',
      processed: 0,
      total: 0,
      label: 'Đang đọc và xác minh checksum backup streaming...',
    });
    try {
      staged = await stageStreamingBackup(file, {
        onProgress: (progress) => {
          const records = Number(progress?.records ?? progress?.processed) || 0;
          const total = Number(progress?.total) || records;
          const chunks = Number(progress?.chunks) || 0;
          reportBackupProgress({
            stage: 'stage',
            processed: records,
            total,
            label: `Đang xác minh backup streaming (${formatLocaleCount(records)} bản ghi · ${formatLocaleCount(chunks)} chunk)...`,
          });
        },
      });
      const pending = {
        kind: 'streaming-backup',
        fileName: file.name,
        staged,
      };
      if (setPendingBackupConfirm) {
        discardSupersededPendingBackup();
        activePendingBackup = pending;
        setPendingBackupConfirm(pending);
        setShowLearningManager?.(true);
        return;
      }
      const confirmed = window.confirm(
        `Đã kiểm tra backup streaming.\n- Bản ghi và lịch sử: ${staged.records}\n- Chunk: ${staged.chunks}\n- SHA-256 root: ${staged.rootChecksum}\n\nKhôi phục thay bản ghi kiến thức hiện tại; lịch sử phiên bản và rà soát trong backup được bổ sung, còn lịch sử sẵn có được giữ lại. Tiếp tục?`
      );
      if (!confirmed) {
        await discardStreamingBackup(staged.restoreId);
        return;
      }
      await commitPendingStreamingBackup(pending);
    } catch (error) {
      let reportedError = error;
      if (staged?.restoreId) {
        try {
          await discardStreamingBackup(staged.restoreId);
        } catch (cleanupError) {
          reportedError = new Error(
            `Không thể dọn dữ liệu khôi phục tạm: ${formatErrorMessage(cleanupError)}`,
            { cause: error }
          );
        }
      }
      appendBotReply(`Không khôi phục được backup streaming; dữ liệu đang hoạt động được giữ nguyên: ${formatErrorMessage(reportedError)}`);
    } finally {
      reportBackupProgress(null);
      input.value = '';
    }
  };

  const handleBackupImport = async (event) => {
    const input = event.currentTarget;
    const file = input.files?.[0];
    if (!file || isCommitting) {
      input.value = '';
      return;
    }
    reportBackupProgress({
      stage: 'load',
      processed: 0,
      total: 1,
      label: 'Đang đọc và kiểm tra tệp backup JSON...',
    });
    try {
      assertValidUploadFile(file, {
        emptyMessage: 'Tệp backup rỗng hoặc không có dữ liệu.',
        maxBytes: MAX_KNOWLEDGE_PACK_BYTES,
        maxBytesMessage: 'Tệp vượt quá giới hạn 32 MB.',
      });
      const backup = parseFullBackup(await readFileUtf8Text(file));
      const summary = {
        schemaVersion: backup.schemaVersion,
        original: backup.bundledKnowledge.qaData.length,
        learned: Array.isArray(backup.storage[LEARNED_KEY]) ? backup.storage[LEARNED_KEY].length : 0,
        unknown: Array.isArray(backup.storage[UNKNOWN_QUESTIONS_KEY]) ? backup.storage[UNKNOWN_QUESTIONS_KEY].length : 0,
        chat: Array.isArray(backup.storage[CHAT_STORAGE_KEY]) ? backup.storage[CHAT_STORAGE_KEY].length : 0,
        versions: backup.knowledgeHistory.versions.length,
        reviews: backup.knowledgeHistory.reviews.length,
      };
      const pending = {
        kind: 'full-backup',
        fileName: file.name,
        backup,
        summary,
      };
      if (setPendingBackupConfirm) {
        discardSupersededPendingBackup();
        activePendingBackup = pending;
        setPendingBackupConfirm(pending);
        setShowLearningManager?.(true);
        return;
      }
      const confirmed = window.confirm(
        `Khôi phục backup Demi phiên bản ${summary.schemaVersion}?\n- Kiến thức gốc: ${summary.original}\n- Kiến thức đã học: ${summary.learned}\n- Câu hỏi chưa biết: ${summary.unknown}\n- Hội thoại: ${summary.chat}\n- Phiên bản kiến thức: ${summary.versions}\n- Đề xuất rà soát: ${summary.reviews}\n\nDữ liệu hiện tại sẽ được thay bằng dữ liệu trong backup; lịch sử đã có được giữ và gộp. Bạn muốn tiếp tục?`
      );
      if (!confirmed) return;
      await confirmPendingBackup(pending);
    } catch (error) {
      appendBotReply(`Không nhập được backup: ${formatErrorMessage(error)}`);
    } finally {
      reportBackupProgress(null);
      input.value = '';
    }
  };

  return {
    handleBackupExport,
    handleStreamingBackupExport,
    handleStreamingBackupImport,
    handleBackupImport,
    confirmPendingBackup,
    cancelPendingBackup,
  };
}
