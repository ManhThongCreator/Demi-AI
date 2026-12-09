import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import ChatWindow, { ChatSidebar } from '../features/chat/ChatComponents.jsx';
import LearningManager from '../features/learning/learningFeature.jsx';
import demiKnowledgeData from '../data/demi-knowledge.json';
import { useModelRuntime } from '../features/models/useModelRuntime.js';
import { useDemiBootstrap } from './bootstrap/useDemiBootstrap.js';
import { useChatConversation } from '../features/chat/chatRuntime.js';
import { createBackupManagement } from '../features/backup/backupService.js';
import { createKnowledgeController } from '../features/knowledge/knowledgePack.js';
import { createChatController } from '../features/chat/chatRuntime.js';
import { useLearningManagement } from '../features/learning/learningFeature.jsx';
import { createKnowledgeSignature } from '../utils/textNormalization.js';

const EMPTY_SUGGESTED_QUESTIONS = Object.freeze([]);

export default function App() {
  const [theme, setTheme] = useState(() => {
    try {
      return window.localStorage.getItem('demi_theme') === 'light' ? 'light' : 'dark';
    } catch {
      return 'dark';
    }
  });
  useEffect(() => {
    document.documentElement.setAttribute('data-theme', theme);
  }, [theme]);
  const handleToggleTheme = useCallback(() => {
    setTheme((currentTheme) => {
      const nextTheme = currentTheme === 'dark' ? 'light' : 'dark';
      try {
        window.localStorage.setItem('demi_theme', nextTheme);
      } catch {
        // Theme vẫn hoạt động trong phiên hiện tại nếu storage bị chặn.
      }
      return nextTheme;
    });
  }, []);
  const [knowledgeSnapshot, setKnowledgeSnapshot] = useState(() => {
    return {
      data: demiKnowledgeData,
      signature: createKnowledgeSignature(demiKnowledgeData),
    };
  });
  const { data: knowledgeData, signature: baseDataSignature } =
    knowledgeSnapshot;
  const [inputDraft, setInputDraft] = useState('');
  const [showLearningManager, setShowLearningManager] = useState(false);
  const [learningFocusSignal, setLearningFocusSignal] = useState(0);
  const [exportReview, setExportReview] = useState(null);
  const [exportProgress, setExportProgress] = useState(null);
  const [pendingExportConfirm, setPendingExportConfirm] = useState(null);
  const [backupProgress, setBackupProgress] = useState(null);
  const [backupNotice, setBackupNotice] = useState(null);
  const [pendingBackupConfirm, setPendingBackupConfirm] = useState(null);
  const pendingBackupConfirmRef = useRef(pendingBackupConfirm);
  useEffect(() => {
    pendingBackupConfirmRef.current = pendingBackupConfirm;
  }, [pendingBackupConfirm]);
  const [mobileSidebarOpen, setMobileSidebarOpen] = useState(false);
  const [desktopSidebarCollapsed, setDesktopSidebarCollapsed] = useState(false);
  const closeMobileSidebar = useCallback(() => setMobileSidebarOpen(false), []);
  const openMobileSidebar = useCallback(() => setMobileSidebarOpen(true), []);
  const toggleDesktopSidebar = useCallback(() => setDesktopSidebarCollapsed((collapsed) => !collapsed), []);
  const expandDesktopSidebar = useCallback(() => setDesktopSidebarCollapsed(false), []);

  const knowledgeImportInputRef = useRef(null);
  const backupImportInputRef = useRef(null);
  const streamBackupInputRef = useRef(null);
  const knowledgePackInputRef = useRef(null);
  const searchClientRef = useRef(null);
  const indexReadyRef = useRef(false);
  const {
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
    loadLLM: handleLoadLLM,
    unloadLLM: handleUnloadLLM,
    removeLLM: handleRemoveLLM,
    installEmbeddingModel: handleInstallEmbeddingModel,
    removeEmbeddingModel: handleRemoveEmbeddingModel,
  } = useModelRuntime({ searchClientRef });

  const {
    messages,
    setMessages,
    isTyping,
    setIsTyping,
    isStreaming,
    setIsStreaming,
    thinkingTimerRef,
    activeBotIdRef,
    streamFlushRef,
    streamRafCancelRef,
    clearAllTimers,
    stopStreamingCleanly,
    startTypewriterReply,
    appendBotReply,
    clearConversation,
    beginConversationTurn,
    isCurrentConversationTurn,
  } = useChatConversation({
    llmState,
    llmClientRef,
    invalidateLLMGeneration,
    clearLLMIdleUnload,
    stopLLMGeneration,
    scheduleLLMIdleUnload,
  });
  const messagesRef = useRef(messages);
  useEffect(() => {
    messagesRef.current = messages;
  }, [messages]);

  const clearExportReview = useCallback(() => setExportReview(null), []);

  const learning = useLearningManagement({
    appendBotReply,
    clearExportReview,
  });
  const {
    learnedKnowledge,
    learnedTotal,
    reviewProposals,
    unknownQuestions,
    setUnknownQuestions,
    learningHistory,
    learningCount,
    handleBootstrapInitialized: initializeLearningState,
    handleBootstrapFailure,
    refreshLearnedKnowledge,
    refreshReviewProposals,
    refreshAfterFullRestore,
    handleLearnCommand,
    handleResolveReviewProposal,
    handleLoadLearnedVersions,
    handleRestoreLearnedVersion,
    handleRestoreLearning,
    handleDeleteHistoryEntry,
    handleClearLearningHistory,
    handleEditLearned,
    handleDeleteLearned,
    handleClearLearned,
    loadLearnedKnowledgePage,
  } = learning;
  const backupManagement = useMemo(() => createBackupManagement({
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
  }), [
    knowledgeData,
    setKnowledgeSnapshot,
    setMessages,
    refreshAfterFullRestore,
    refreshLearnedKnowledge,
    refreshReviewProposals,
    clearExportReview,
    appendBotReply,
  ]);
  const {
    handleBackupExport,
    handleStreamingBackupExport,
    handleStreamingBackupImport,
    handleBackupImport,
    confirmPendingBackup,
    cancelPendingBackup,
  } = backupManagement;

  const handleBootstrapInitialized = useCallback((result) => {
    initializeLearningState(result);
    if (result.embeddingMetadata?.ready) {
      setEmbeddingState({
        status: 'ready',
        progress: {
          stage: 'complete',
          processed: result.embeddingMetadata.indexed || 0,
          total: result.embeddingMetadata.indexed || 0,
        },
        error: '',
      });
    }
  }, [initializeLearningState, setEmbeddingState]);

  const {
    isDataLoading,
    setIsDataLoading,
    bootstrapProgress,
    dataLoadError,
    retryBootstrap,
  } = useDemiBootstrap({
    knowledgeData,
    baseDataSignature,
    searchClientRef,
    indexReadyRef,
    onInitialized: handleBootstrapInitialized,
    onFailure: handleBootstrapFailure,
  });

  const isTypingRef = useRef(isTyping);
  const isStreamingRef = useRef(isStreaming);
  const isDataLoadingRef = useRef(isDataLoading);
  useEffect(() => {
    isTypingRef.current = isTyping;
    isStreamingRef.current = isStreaming;
    isDataLoadingRef.current = isDataLoading;
  }, [isTyping, isStreaming, isDataLoading]);

  const knowledgeController = useMemo(() => createKnowledgeController({
    knowledgeData,
    baseDataSignature,
    searchClientRef,
    indexReadyRef,
    setIsDataLoading,
    setExportReview,
    setShowLearningManager,
    appendBotReply,
    refreshLearnedKnowledge,
    setExportProgress,
    setPendingExportConfirm,
  }), [
    knowledgeData,
    baseDataSignature,
    searchClientRef,
    indexReadyRef,
    setIsDataLoading,
    setExportReview,
    setShowLearningManager,
    appendBotReply,
    refreshLearnedKnowledge,
  ]);
  const {
    handleKnowledgeImport,
    handleKnowledgePackImport,
    handleExportButtonClick,
    resolveExport,
    cancelExport,
    confirmPendingExportDownload,
    cancelPendingExportConfirm,
  } = knowledgeController;

  const handleStreamingBackupImportButtonClick = useCallback(() => streamBackupInputRef.current?.click(), []);

  const handleBackupImportButtonClick = useCallback(() => backupImportInputRef.current?.click(), []);

  const handleKnowledgePackImportButtonClick = useCallback(() => {
    knowledgePackInputRef.current?.click();
  }, []);

  const handleImportButtonClick = useCallback(() => {
    appendBotReply(
      'Chọn tệp JSON kho kiến thức Demi có đủ suggestedQuestions và qaData để nhập.'
    );
    knowledgeImportInputRef.current?.click();
  }, [appendBotReply]);

  const getMessages = useCallback(() => messagesRef.current, []);

  const chatController = useMemo(() => createChatController({
    isTypingRef,
    isStreamingRef,
    isDataLoadingRef,
    setMessages,
    getMessages,
    knowledgeData,
    searchClientRef,
    indexReadyRef,
    clearAllTimers,
    setIsTyping,
    setIsStreaming,
    appendBotReply,
    handleLearnCommand,
    handleImportButtonClick,
    handleExportButtonClick,
    clearLLMIdleUnload,
    thinkingTimerRef,
    llmStatusRef,
    llmClientRef,
    setUnknownQuestions,
    startTypewriterReply,
    scheduleLLMIdleUnload,
    beginLLMGeneration,
    activeBotIdRef,
    setLLMState,
    isCurrentLLMGeneration,
    stopStreamingCleanly,
    clearConversation,
    beginConversationTurn,
    isCurrentConversationTurn,
    streamFlushRef,
    streamRafCancelRef,
  }), [
    setMessages,
    getMessages,
    knowledgeData,
    searchClientRef,
    indexReadyRef,
    clearAllTimers,
    setIsTyping,
    setIsStreaming,
    appendBotReply,
    handleLearnCommand,
    handleImportButtonClick,
    handleExportButtonClick,
    clearLLMIdleUnload,
    thinkingTimerRef,
    llmStatusRef,
    llmClientRef,
    setUnknownQuestions,
    startTypewriterReply,
    scheduleLLMIdleUnload,
    beginLLMGeneration,
    activeBotIdRef,
    streamFlushRef,
    streamRafCancelRef,
    setLLMState,
    isCurrentLLMGeneration,
    stopStreamingCleanly,
    clearConversation,
    beginConversationTurn,
    isCurrentConversationTurn,
  ]);
  const { handleSendMessage, handleClearHistory } = chatController;

  const handleConfirmPendingExport = useCallback(
    () => confirmPendingExportDownload(pendingExportConfirm),
    [confirmPendingExportDownload, pendingExportConfirm]
  );

  const handleConfirmPendingBackup = useCallback(
    () => confirmPendingBackup(pendingBackupConfirm),
    [confirmPendingBackup, pendingBackupConfirm]
  );

  const handleCancelPendingBackup = useCallback(
    () => cancelPendingBackup(pendingBackupConfirm),
    [cancelPendingBackup, pendingBackupConfirm]
  );

  const handleCancelExport = useCallback(() => {
    cancelExport();
    cancelPendingExportConfirm();
    void cancelPendingBackup(pendingBackupConfirmRef.current);
    setShowLearningManager(false);
    setLearningFocusSignal(0);
    clearExportReview();
  }, [cancelExport, cancelPendingExportConfirm, cancelPendingBackup, clearExportReview]);

  useEffect(() => {
    const handleGlobalKeyDown = (event) => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault();
        setShowLearningManager(true);
        setLearningFocusSignal((signal) => signal + 1);
        return;
      }
      if (event.key === 'Escape' && !event.defaultPrevented) {
        if (showLearningManager || mobileSidebarOpen) return;
        if (isTyping || isStreaming) {
          event.preventDefault();
          stopStreamingCleanly();
        }
      }
    };
    document.addEventListener('keydown', handleGlobalKeyDown);
    return () => document.removeEventListener('keydown', handleGlobalKeyDown);
  }, [showLearningManager, mobileSidebarOpen, isTyping, isStreaming, stopStreamingCleanly]);

  const handleDismissBackupNotice = useCallback(() => setBackupNotice(null), []);

  const originalCount = knowledgeData?.qaData?.length ?? 0;

  const learningManagerProps = useMemo(() => ({
    llmState,
    onLoadLLM: handleLoadLLM,
    onUnloadLLM: handleUnloadLLM,
    onRemoveLLM: handleRemoveLLM,
    learned: learnedKnowledge,
    unknown: unknownQuestions,
    history: learningHistory,
    reviewProposals,
    onResolveReview: handleResolveReviewProposal,
    onLoadVersions: handleLoadLearnedVersions,
    onRestoreVersion: handleRestoreLearnedVersion,
    learningCount,
    originalCount,
    exportReview,
    onEdit: handleEditLearned,
    onDelete: handleDeleteLearned,
    onClearAll: handleClearLearned,
    onExport: handleExportButtonClick,
    onResolveExport: resolveExport,
    exportProgress,
    pendingExportConfirm,
    onCancelExportJob: cancelExport,
    onConfirmPendingExport: handleConfirmPendingExport,
    onCancelPendingExport: cancelPendingExportConfirm,
    backupProgress,
    backupNotice,
    onDismissBackupNotice: handleDismissBackupNotice,
    pendingBackupConfirm,
    onConfirmPendingBackup: handleConfirmPendingBackup,
    onCancelPendingBackup: handleCancelPendingBackup,
    onRestore: handleRestoreLearning,
    onDeleteHistoryEntry: handleDeleteHistoryEntry,
    onClearHistory: handleClearLearningHistory,
    onExportBackup: handleBackupExport,
    onImportBackup: handleBackupImportButtonClick,
    onExportStreamingBackup: handleStreamingBackupExport,
    onImportStreamingBackup: handleStreamingBackupImportButtonClick,
    onLoadPage: loadLearnedKnowledgePage,
    learnedTotal,
    onInstallEmbeddingModel: handleInstallEmbeddingModel,
    onRemoveEmbeddingModel: handleRemoveEmbeddingModel,
    embeddingState,
    onCancelExport: handleCancelExport,
    focusSearchSignal: learningFocusSignal,
  }), [
    llmState,
    handleLoadLLM,
    handleUnloadLLM,
    handleRemoveLLM,
    learnedKnowledge,
    unknownQuestions,
    learningHistory,
    reviewProposals,
    handleResolveReviewProposal,
    handleLoadLearnedVersions,
    handleRestoreLearnedVersion,
    learningCount,
    originalCount,
    exportReview,
    exportProgress,
    pendingExportConfirm,
    backupProgress,
    backupNotice,
    handleDismissBackupNotice,
    pendingBackupConfirm,
    handleEditLearned,
    handleDeleteLearned,
    handleClearLearned,
    handleExportButtonClick,
    resolveExport,
    cancelExport,
    handleConfirmPendingExport,
    cancelPendingExportConfirm,
    handleConfirmPendingBackup,
    handleCancelPendingBackup,
    handleRestoreLearning,
    handleDeleteHistoryEntry,
    handleClearLearningHistory,
    handleBackupExport,
    handleBackupImportButtonClick,
    handleStreamingBackupExport,
    handleStreamingBackupImportButtonClick,
    loadLearnedKnowledgePage,
    learnedTotal,
    handleInstallEmbeddingModel,
    handleRemoveEmbeddingModel,
    embeddingState,
    handleCancelExport,
    learningFocusSignal,
  ]);

  const handleOpenLearningManager = useCallback(() => setShowLearningManager(true), []);
  const handleTeachQuestion = useCallback((question) => {
    setInputDraft(`/learn ${String(question ?? '').trim()} | `);
  }, []);
  const lastUserQuestion = useMemo(() => {
    for (let index = messages.length - 1; index >= 0; index -= 1) {
      if (messages[index]?.sender === 'user') return messages[index].text;
    }
    return '';
  }, [messages]);

  const suggestedQuestions = knowledgeData?.suggestedQuestions || EMPTY_SUGGESTED_QUESTIONS;
  const activeTransferProgress = exportProgress?.active ? exportProgress : backupProgress;
  const activeCancelTransfer = exportProgress?.active ? cancelExport : undefined;
  const reviewCount = reviewProposals.length;
  const isChatBusy = isTyping || isStreaming || isDataLoading;
  const isKnowledgeActionsDisabled = isChatBusy || Boolean(exportProgress?.active || backupProgress?.active);

  return (
    <div data-theme={theme} className="demi-shell flex h-dvh min-h-0 min-w-0 overflow-hidden text-[var(--text-primary)]">
      <ChatSidebar
        onSelectQuestion={handleSendMessage}
        onNewChat={handleClearHistory}
        onOpenLearningManager={handleOpenLearningManager}
        suggestedQuestions={suggestedQuestions}
        activeQuestion={lastUserQuestion}
        learnedTotal={learnedTotal}
        originalCount={originalCount}
        reviewCount={reviewCount}
        embeddingStatus={embeddingState.status}
        disabled={isChatBusy}
        mobileOpen={mobileSidebarOpen}
        onCloseMobile={closeMobileSidebar}
        desktopCollapsed={desktopSidebarCollapsed}
        onToggleDesktopCollapse={toggleDesktopSidebar}
      />

      <ChatWindow
        messages={messages}
        onOpenLearningManager={handleOpenLearningManager}
        onTeachQuestion={handleTeachQuestion}
        suggestedQuestions={suggestedQuestions}
        isTyping={isTyping}
        isStreaming={isStreaming}
        onSendMessage={handleSendMessage}
        inputDraft={inputDraft}
        onInputDraftChange={setInputDraft}
        onStopGenerating={stopStreamingCleanly}
        onClearHistory={handleClearHistory}
        onOpenMobileSidebar={openMobileSidebar}
        onImportKnowledge={handleImportButtonClick}
        onImportKnowledgePack={handleKnowledgePackImportButtonClick}
        onExportKnowledge={handleExportButtonClick}
        knowledgeActionsDisabled={isKnowledgeActionsDisabled}
        isDataLoading={isDataLoading}
        dataLoadError={dataLoadError}
        dataLoadingStatus={bootstrapProgress?.label}
        onRetryDataLoad={retryBootstrap}
        llmStatus={llmState.status}
        reviewCount={reviewCount}
        theme={theme}
        onToggleTheme={handleToggleTheme}
        operationProgress={activeTransferProgress}
        onCancelTransfer={activeCancelTransfer}
        desktopSidebarCollapsed={desktopSidebarCollapsed}
        onExpandDesktopSidebar={expandDesktopSidebar}
      />
      {showLearningManager && <LearningManager {...learningManagerProps} />}
      <input
        ref={backupImportInputRef}
        id="demi-backup-import-input"
        name="demiBackupImport"
        type="file"
        accept=".json,application/json"
        aria-label="Nhập backup Demi"
        className="hidden"
        onChange={handleBackupImport}
      />
      <input
        ref={streamBackupInputRef}
        id="demi-stream-backup-import-input"
        name="demiStreamBackupImport"
        type="file"
        accept=".ndjson,application/x-ndjson"
        aria-label="Nhập backup kiến thức streaming"
        className="hidden"
        onChange={handleStreamingBackupImport}
      />
      <input
        ref={knowledgePackInputRef}
        id="demi-knowledge-pack-import-input"
        name="demiKnowledgePackImport"
        type="file"
        multiple
        accept=".json,.jsonl,application/json,application/x-ndjson"
        aria-label="Nhập gói kiến thức Demi"
        className="hidden"
        onChange={handleKnowledgePackImport}
      />
      <input
        ref={knowledgeImportInputRef}
        id="demi-knowledge-import-input"
        name="demiKnowledgeImport"
        type="file"
        accept=".json,application/json"
        aria-label="Nhập tệp dữ liệu JSON"
        className="hidden"
        onChange={handleKnowledgeImport}
      />
    </div>
  );
}
