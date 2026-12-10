import { useCallback, useEffect, useRef, useState } from 'react';
import {
  calculateSimilarity,
  findBestAnswer,
} from '../../engines/retrieval/chatbotEngine.js';
import {
  searchKnowledgeCandidates,
  searchKnowledgeHybridCandidates,
} from '../../infrastructure/database/knowledgeDatabase.js';
import {
  clearChatHistory,
  loadChatHistory,
  loadUnknownQuestions,
  recordUnknownQuestion,
  saveChatHistory,
} from '../../utils/chatStorage.js';
import {
  LLM_ERROR_PREFIX,
  normalizeConversationHistory,
} from '../../engines/llm/modelCatalog.js';
import {
  extractKeywords,
  formatErrorMessage,
  getSurrogateSafeSliceIndex,
  normalizeSearchText,
  sliceTextHeadSafe,
} from '../../utils/textNormalization.js';

let messageIdSequence = 0;

export function createMessageId(prefix = 'msg') {
  messageIdSequence += 1;
  return `${prefix}-${Date.now().toString(36)}-${messageIdSequence}`;
}

export function formatMessageTime(date = new Date()) {
  const value = date instanceof Date ? date : new Date(date);
  if (Number.isNaN(value.getTime())) return '00:00';
  return `${String(value.getHours()).padStart(2, '0')}:${String(value.getMinutes()).padStart(2, '0')}`;
}

export function getNextStreamIndex(total, current, step = 3) {
  if (typeof total !== 'number' || total <= 0) return 0;
  return Math.min(total, Math.max(0, current || 0) + Math.max(1, step || 1));
}

export function parseSlashCommand(rawText) {
  if (typeof rawText !== 'string') return null;
  const trimmed = rawText.trim();
  const match = trimmed.match(/^\/([a-z]+)(?:\s+([\s\S]*))?$/i);
  if (!match) return null;
  return {
    name: match[1].toLowerCase(),
    args: (match[2] ?? '').trim(),
  };
}

export const HELP_COMMAND_MESSAGE =
  'Lệnh hỗ trợ:\n' +
  '/learn [câu hỏi] | [câu trả lời] — dạy kiến thức mới\n' +
  '/import — chọn demi-knowledge.json; đồng bộ kho kiến thức\n' +
  '/export — tải dữ liệu kiến thức đã hợp nhất\n' +
  '/clear — xóa cuộc trò chuyện hiện tại\n' +
  '/help — xem hướng dẫn\n\n' +
  'Phím tắt tiện lợi:\n' +
  'Ctrl/Cmd + K — mở Quản lý học tập và tìm nhanh tri thức\n' +
  'Esc — dừng phản hồi ngay hoặc đóng hộp thoại đang mở\n' +
  'Mũi tên lên / xuống (↑/↓) — gọi lại câu hỏi gần nhất khi ô nhập trống\n\n' +
  'Dùng mục Học tập để lọc nguồn/danh mục, xem trước, sao lưu hoặc khôi phục dữ liệu.\n' +
  'Dữ liệu /learn được lưu trong trình duyệt hiện tại. Muốn cập nhật dữ liệu đóng gói, hãy /export, kiểm tra nội dung rồi cập nhật dự án.';

const CONVERSATIONAL_FILLER_TOKENS = new Set([
  'ban', 'minh', 'toi', 'em', 'anh', 'chi',
  'cua', 'la', 'co', 'khong', 'the', 'vay', 'nao', 'gi', 'sao',
  'nhu', 'voi', 'cho', 'duoc', 'hay', 'va', 'nay', 'kia', 'do', 'thi', 'ma',
  'o', 'trong', 'ra', 'vao', 've', 'de', 'khi', 'neu', 'ai', 'dau',
  'nha', 'nhe', 'roi',
  'is', 'are', 'am', 'i', 'me', 'my', 'you', 'it', 'this', 'that',
  'how', 'what', 'why', 'when', 'where', 'who', 'please',
  'a', 'an', 'and', 'or', 'to', 'of', 'in', 'on', 'for', 'with',
]);

function extractSignificantTokens(text) {
  return extractKeywords(normalizeSearchText(text)).filter(
    (token) => token.length >= 2 && !CONVERSATIONAL_FILLER_TOKENS.has(token)
  );
}

function isCandidateRelevantToQuery(item, query, querySignificantTokens) {
  if (!item || typeof item.answer !== 'string' || !item.answer.trim()) return false;
  const phrases = [
    item.question,
    ...(Array.isArray(item.keywords) ? item.keywords : []),
  ].filter((phrase) => typeof phrase === 'string' && phrase.trim());

  if (!phrases.length) return false;
  if (phrases.some((phrase) => calculateSimilarity(query, phrase) >= 0.30)) {
    return true;
  }
  if (querySignificantTokens.length < 2) {
    return false;
  }

  const candidateTokens = new Set(extractSignificantTokens(phrases.join(' ')));
  let matchedCount = 0;
  for (const token of querySignificantTokens) {
    if (candidateTokens.has(token)) matchedCount += 1;
  }
  return matchedCount >= 2;
}

function selectRelevantContextEntries(result, retrievedContext = [], query = '') {
  const candidates = Array.isArray(retrievedContext) ? retrievedContext : [];
  const hasMatchedEntry = result?.status === 'matched' && Boolean(result?.entry);
  const querySignificantTokens = query ? extractSignificantTokens(query) : [];

  const relevantSecondary = candidates.filter((item) => {
    if (hasMatchedEntry && item.id === result.entry.id) return false;
    return isCandidateRelevantToQuery(item, query, querySignificantTokens);
  });

  return [
    ...(hasMatchedEntry ? [result.entry] : []),
    ...relevantSecondary,
  ].slice(0, 3);
}

export function buildLLMContext(result, retrievedContext = [], query = '') {
  return selectRelevantContextEntries(result, retrievedContext, query).map((item, index) => ({
    title: item.question || item.id || `Tài liệu ${index + 1}`,
    content: item.answer || (Array.isArray(item.keywords) ? item.keywords.join(', ') : ''),
  }));
}

export function buildMessageCitations(result, retrievedContext = [], query = '') {
  const seen = new Set();
  const citations = [];
  const pushItem = (item, score = null) => {
    if (!item || typeof item !== 'object') return;
    const question = typeof item.question === 'string' && item.question.trim()
      ? item.question.trim()
      : (typeof item.title === 'string' && item.title.trim() ? item.title.trim() : '');
    const answer = typeof item.answer === 'string' ? item.answer.trim() : '';
    if (!question || !answer) return;
    const key = `${item.id || ''}::${question}`;
    if (seen.has(key)) return;
    seen.add(key);
    citations.push({
      ...(typeof item.id === 'string' && item.id ? { id: item.id } : {}),
      question,
      answer: sliceTextHeadSafe(answer, 320),
      source: item.source || 'bundled',
      categoryId: item.categoryId || item.category || 'general',
      ...(Number.isFinite(score) ? { score } : {}),
    });
  };

  if ((result?.status === 'matched' || result?.status === 'ambiguous') && result?.entry) {
    pushItem(result.entry, result.score);
  }
  for (const item of selectRelevantContextEntries(result, retrievedContext, query)) {
    if (citations.length >= 3) break;
    pushItem(item, item?.id && item.id === result?.entry?.id ? result.score : null);
  }
  return citations.slice(0, 3);
}

/**
 * @param {{
 *   getSearchClient: () => null | { searchDetailed: (question: string) => Promise<{ result: ReturnType<typeof findBestAnswer>, candidates?: Array<Record<string, unknown>> }> },
 *   isIndexReady: () => boolean,
 *   getBundledKnowledge: () => Array<Record<string, unknown>>,
 *   onSearchError?: (error: unknown) => void,
 *   hybridSearch?: (question: string) => Promise<Array<Record<string, unknown>>>,
 *   lexicalSearch?: (question: string) => Promise<Array<Record<string, unknown>>>,
 * }} dependencies
 */
export function createChatOrchestrator({
  getSearchClient,
  isIndexReady,
  getBundledKnowledge,
  onSearchError = () => {},
  hybridSearch = searchKnowledgeHybridCandidates,
  lexicalSearch = searchKnowledgeCandidates,
}) {
  return {
    async retrieve(question) {
      try {
        const searchClient = getSearchClient();
        if (isIndexReady() && searchClient) {
          const searchResult = await searchClient.searchDetailed(question);
          return {
            result: searchResult.result,
            retrievedContext: searchResult.candidates || [],
          };
        }

        const candidates = await hybridSearch(question);
        return {
          result: findBestAnswer(question, candidates),
          retrievedContext: candidates.slice(0, 3),
        };
      } catch (error) {
        onSearchError(error);
        try {
          const candidates = await lexicalSearch(question);
          return {
            result: findBestAnswer(question, candidates),
            retrievedContext: candidates.slice(0, 3),
          };
        } catch (fallbackError) {
          onSearchError(fallbackError);
          return {
            result: findBestAnswer(question, getBundledKnowledge()),
            retrievedContext: [],
          };
        }
      }
    },

    shouldUseLLM(result, llmStatus) {
      const category = result.entry?.category ?? result.entry?.categoryId;
      const isNonExactGeneralAnswer =
        result.status === 'matched' &&
        category === 'general' &&
        result.score !== 1;
      return llmStatus === 'loaded' &&
        result.status !== 'ambiguous' &&
        (result.status === 'unknown' || isNonExactGeneralAnswer);
    },
  };
}

/**
 * @param {{
 *   isTyping?: boolean,
 *   isStreaming?: boolean,
 *   isDataLoading?: boolean,
 *   isTypingRef?: { current: boolean } | null,
 *   isStreamingRef?: { current: boolean } | null,
 *   isDataLoadingRef?: { current: boolean } | null,
 *   setMessages: (updater: Array<any> | ((prev: Array<any>) => Array<any>)) => void,
 *   messages?: Array<any>,
 *   getMessages?: () => Array<any>,
 *   knowledgeData: { qaData: Array<any> },
 *   searchClientRef: { current: any },
 *   indexReadyRef: { current: boolean },
 *   clearAllTimers: () => void,
 *   setIsTyping: (value: boolean) => void,
 *   setIsStreaming: (value: boolean) => void,
 *   appendBotReply: (text: string) => void,
 *   handleLearnCommand: (args: string) => void,
 *   handleImportButtonClick: () => void,
 *   handleExportButtonClick: () => void,
 *   clearLLMIdleUnload: () => void,
 *   thinkingTimerRef: { current: any },
 *   llmState?: { status: string, [key: string]: any } | null,
 *   llmStatusRef?: { current: string } | null,
 *   llmClientRef: { current: any },
 *   setUnknownQuestions: (items: any) => void,
 *   startTypewriterReply: (text: string, metadata?: Record<string, any>) => void,
 *   scheduleLLMIdleUnload: () => void,
 *   beginLLMGeneration: () => number,
 *   activeBotIdRef: { current: string | null },
 *   setLLMState: (updater: any) => void,
 *   isCurrentLLMGeneration: (generationId: number) => boolean,
 *   stopStreamingCleanly: () => void,
 *   clearConversation: () => void,
 *   beginConversationTurn?: () => number,
 *   isCurrentConversationTurn?: (turnId: number) => boolean,
 *   streamFlushRef?: { current: any } | null,
 *   streamRafCancelRef?: { current: any } | null,
 * }} config
 */
export function createChatController({
  isTyping = false,
  isStreaming = false,
  isDataLoading = false,
  isTypingRef = null,
  isStreamingRef = null,
  isDataLoadingRef = null,
  setMessages,
  messages = [],
  getMessages = undefined,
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
  llmState = null,
  llmStatusRef = null,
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
  beginConversationTurn = () => 1,
  isCurrentConversationTurn = () => true,
  streamFlushRef = null,
  streamRafCancelRef = null,
}) {
  const getLiveLLMStatus = () => llmStatusRef?.current ?? llmState?.status ?? 'not-loaded';
  const isBusy = () => Boolean(
    (isTypingRef ? isTypingRef.current : isTyping) ||
    (isStreamingRef ? isStreamingRef.current : isStreaming) ||
    (isDataLoadingRef ? isDataLoadingRef.current : isDataLoading)
  );
  const orchestrator = createChatOrchestrator({
    getSearchClient: () => searchClientRef.current,
    isIndexReady: () => indexReadyRef.current,
    getBundledKnowledge: () => knowledgeData.qaData,
    onSearchError: (error) => {
      console.warn('Demi: tìm kiếm thất bại; đang dùng phương án dự phòng.', error);
    },
  });

  const handleClearHistory = () => {
    stopStreamingCleanly();
    clearConversation();
  };

  const executeCommand = (command) => {
    clearAllTimers();
    setIsTyping(false);
    setIsStreaming(false);

    switch (command.name) {
      case 'help':
      case 'lenh':
        appendBotReply(HELP_COMMAND_MESSAGE);
        return;
      case 'learn':
        handleLearnCommand(command.args);
        return;
      case 'import':
        handleImportButtonClick();
        return;
      case 'export':
        handleExportButtonClick();
        return;
      case 'clear':
        handleClearHistory();
        return;
      default:
        appendBotReply('Không nhận diện được lệnh. Gõ /help để xem lệnh hỗ trợ.');
    }
  };

  const handleSendMessage = (rawText) => {
    const cleanText = typeof rawText === 'string' ? rawText.trim() : '';
    if (!cleanText || isBusy()) return;

    const command = parseSlashCommand(cleanText);
    if (command && command.name === 'clear') {
      handleClearHistory();
      return;
    }

    const userMsg = {
      id: createMessageId('user'),
      sender: 'user',
      text: cleanText,
      time: formatMessageTime(new Date()),
    };
    setMessages((prev) => [...prev, userMsg]);

    if (command) {
      executeCommand(command);
      return;
    }

    const turnId = beginConversationTurn();
    clearLLMIdleUnload();
    setIsTyping(true);
    clearAllTimers();
    const startDelayMs = getLiveLLMStatus() === 'loaded' ? 0 : 120;
    thinkingTimerRef.current = setTimeout(async () => {
      thinkingTimerRef.current = null;
      if (!isCurrentConversationTurn(turnId)) return;

      let result;
      let retrievedContext;
      try {
        ({ result, retrievedContext } = await orchestrator.retrieve(cleanText));
      } catch (retrieveError) {
        if (!isCurrentConversationTurn(turnId)) return;
        setIsTyping(false);
        setIsStreaming(false);
        appendBotReply(`Không thể tra cứu kiến thức lúc này: ${formatErrorMessage(retrieveError)}`);
        return;
      }
      if (!isCurrentConversationTurn(turnId)) return;

      if (result.status === 'unknown') {
        recordUnknownQuestion(cleanText);
        setUnknownQuestions(loadUnknownQuestions());
      }

      const liveStatus = getLiveLLMStatus();
      const shouldUseLLM = orchestrator.shouldUseLLM(result, liveStatus);
      const citations = result.status === 'unknown'
        ? []
        : buildMessageCitations(result, retrievedContext, cleanText);

      if (!shouldUseLLM || !llmClientRef.current) {
        const entrySource = result.entry?.source || '';
        const isUserLearned = entrySource === 'learned' || entrySource === 'user_learning';
        startTypewriterReply(
          result.answer,
          result.status === 'unknown'
            ? { aiMode: 'knowledge', unknownQuestion: cleanText }
            : {
                aiMode: 'knowledge',
                ...(entrySource ? { knowledgeSource: entrySource } : {}),
                ...(isUserLearned ? { knowledgeOrigin: 'user_learning' } : {}),
                ...(citations.length ? { citations } : {}),
              }
        );
        if (llmClientRef.current && ['loaded', 'error'].includes(liveStatus)) {
          scheduleLLMIdleUnload();
        }
        return;
      }

      const generationId = beginLLMGeneration();
      const botId = createMessageId('bot-llm');
      activeBotIdRef.current = botId;
      setIsTyping(false);
      setIsStreaming(true);
      setLLMState((current) => ({ ...current, status: 'generating', error: '' }));
      setMessages((prev) => [
        ...prev,
        {
          id: botId,
          sender: 'bot',
          text: '',
          time: formatMessageTime(new Date()),
          isStreaming: true,
          aiMode: 'llm',
          ...(citations.length ? { citations } : {}),
        },
      ]);

      const nowMs = () => (typeof performance !== 'undefined' ? performance.now() : Date.now());
      let streamStartedAt = 0;
      let streamedTokenCount = 0;
      const computeSpeedMeta = () => {
        if (streamedTokenCount <= 0 || !streamStartedAt) return {};
        const elapsedSec = Math.max(0.05, (nowMs() - streamStartedAt) / 1000);
        return {
          tokenCount: streamedTokenCount,
          tokensPerSec: Number((streamedTokenCount / elapsedSec).toFixed(1)),
        };
      };

      let pendingTokenBuffer = '';
      let pendingTokenRaf = null;
      const cancelPendingTokenFlush = () => {
        if (pendingTokenRaf !== null && typeof cancelAnimationFrame === 'function') {
          cancelAnimationFrame(pendingTokenRaf);
          pendingTokenRaf = null;
        }
      };
      const takePendingTokens = () => {
        const buffered = pendingTokenBuffer;
        pendingTokenBuffer = '';
        return buffered;
      };
      const flushPendingTokens = () => {
        cancelPendingTokenFlush();
        const buffered = takePendingTokens();
        if (!buffered) return;
        const speedMeta = computeSpeedMeta();
        setMessages((prev) => prev.map((message) =>
          message.id === botId
            ? { ...message, text: message.text + buffered, isStreaming: true, ...speedMeta }
            : message
        ));
      };
      const flushStream = () => {
        cancelPendingTokenFlush();
        const buffered = takePendingTokens();
        const speedMeta = computeSpeedMeta();
        setMessages((prev) => prev.map((message) =>
          message.id === botId
            ? {
                ...message,
                text: message.text + buffered,
                isStreaming: false,
                stopped: true,
                ...speedMeta,
              }
            : message
        ));
      };
      if (streamFlushRef) {
        streamFlushRef.current = flushStream;
      }
      if (streamRafCancelRef) {
        streamRafCancelRef.current = cancelPendingTokenFlush;
      }

      try {
        const rawMessages = typeof getMessages === 'function' ? getMessages() : messages;
        const history = normalizeConversationHistory(rawMessages, {
          excludeIds: [userMsg.id, botId],
        });
        const generationResult = await llmClientRef.current.generate({
          prompt: cleanText,
          history,
          context: buildLLMContext(result, retrievedContext, cleanText),
        }, {
          onToken: (token) => {
            if (!isCurrentLLMGeneration(generationId) || !isCurrentConversationTurn(turnId) || !token) return;
            if (!streamStartedAt) streamStartedAt = nowMs();
            streamedTokenCount += 1;
            pendingTokenBuffer += token;
            if (typeof requestAnimationFrame !== 'function') {
              flushPendingTokens();
              return;
            }
            if (pendingTokenRaf === null) {
              pendingTokenRaf = requestAnimationFrame(() => {
                pendingTokenRaf = null;
                if (!isCurrentLLMGeneration(generationId) || !isCurrentConversationTurn(turnId)) {
                  pendingTokenBuffer = '';
                  return;
                }
                flushPendingTokens();
              });
            }
          },
          onReset: () => {
            cancelPendingTokenFlush();
            pendingTokenBuffer = '';
            streamStartedAt = 0;
            streamedTokenCount = 0;
            if (!isCurrentLLMGeneration(generationId) || !isCurrentConversationTurn(turnId)) return;
            setMessages((prev) => prev.map((message) =>
              message.id === botId ? { ...message, text: '' } : message
            ));
          },
        });

        cancelPendingTokenFlush();
        const remainingTokens = takePendingTokens();
        if (!isCurrentLLMGeneration(generationId) || !isCurrentConversationTurn(turnId)) return;
        const finalSpeedMeta = computeSpeedMeta();
        setMessages((prev) => prev.map((message) =>
          message.id === botId
            ? {
                ...message,
                text: message.text + remainingTokens,
                isStreaming: false,
                ...finalSpeedMeta,
              }
            : message
        ));
        activeBotIdRef.current = null;
        setIsStreaming(false);
        setLLMState((current) => generationResult?.workerReset
          ? {
              ...current,
              status: 'not-loaded',
              device: null,
              dtype: null,
              cached: null,
              error: '',
            }
          : {
              ...current,
              status: 'loaded',
              device: generationResult.device ?? current.device,
              dtype: generationResult.dtype ?? current.dtype,
            });
        scheduleLLMIdleUnload();
      } catch (error) {
        cancelPendingTokenFlush();
        const remainingTokens = takePendingTokens();
        if (!isCurrentLLMGeneration(generationId) || !isCurrentConversationTurn(turnId)) return;
        const message = formatErrorMessage(error, 'Lỗi suy luận không xác định.');
        const finalSpeedMeta = computeSpeedMeta();
        setMessages((prev) => prev.map((item) =>
          item.id === botId
            ? {
                ...item,
                text: (item.text + remainingTokens) || `${LLM_ERROR_PREFIX} ${message}`,
                isError: true,
                isStreaming: false,
                ...finalSpeedMeta,
              }
            : item
        ));
        activeBotIdRef.current = null;
        setIsStreaming(false);
        setLLMState((current) => ({ ...current, status: 'error', error: message }));
        scheduleLLMIdleUnload();
      } finally {
        if (streamFlushRef?.current === flushStream) streamFlushRef.current = null;
        if (streamRafCancelRef?.current === cancelPendingTokenFlush) streamRafCancelRef.current = null;
      }
    }, startDelayMs);
  };

  return { handleSendMessage, handleClearHistory };
}

/**
 * @param {{
 *   llmState: { status: string },
 *   llmClientRef: { current: { stop: () => Promise<unknown> } | null },
 *   invalidateLLMGeneration: () => void,
 *   clearLLMIdleUnload: () => void,
 *   stopLLMGeneration: () => Promise<void>,
 *   scheduleLLMIdleUnload: () => void,
 * }} runtime
 */
export function useChatConversation({
  llmState,
  llmClientRef,
  invalidateLLMGeneration,
  clearLLMIdleUnload,
  stopLLMGeneration,
  scheduleLLMIdleUnload,
}) {
  const [messages, setMessages] = useState(() => loadChatHistory());
  const [isTyping, setIsTyping] = useState(false);
  const [isStreaming, setIsStreaming] = useState(false);
  const thinkingTimerRef = useRef(null);
  const streamingTimerRef = useRef(null);
  const streamingRafRef = useRef(null);
  const activeBotIdRef = useRef(null);
  const streamFlushRef = useRef(null);
  const streamRafCancelRef = useRef(null);
  const conversationTurnRef = useRef(0);

  const beginConversationTurn = useCallback(() => {
    conversationTurnRef.current += 1;
    return conversationTurnRef.current;
  }, []);

  const isCurrentConversationTurn = useCallback(
    (turnId) => turnId === conversationTurnRef.current,
    []
  );

  const clearAllTimers = useCallback(() => {
    if (thinkingTimerRef.current) {
      clearTimeout(thinkingTimerRef.current);
      thinkingTimerRef.current = null;
    }
    if (streamingTimerRef.current) {
      clearInterval(streamingTimerRef.current);
      streamingTimerRef.current = null;
    }
    if (streamingRafRef.current !== null && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(streamingRafRef.current);
      streamingRafRef.current = null;
    }
    if (streamRafCancelRef.current) {
      streamRafCancelRef.current();
      streamRafCancelRef.current = null;
    }
  }, []);

  useEffect(() => () => clearAllTimers(), [clearAllTimers]);

  useEffect(() => {
    if (isStreaming) return;
    if (messages.length === 0) {
      clearChatHistory();
      return;
    }
    saveChatHistory(messages);
  }, [messages, isStreaming]);

  const llmStatusRef = useRef(llmState.status);
  llmStatusRef.current = llmState.status;

  const stopStreamingCleanly = useCallback(() => {
    beginConversationTurn();
    clearAllTimers();
    invalidateLLMGeneration();
    clearLLMIdleUnload();
    streamFlushRef.current?.();
    streamFlushRef.current = null;
    const status = llmStatusRef.current;
    if (llmClientRef.current && ['loaded', 'generating', 'error'].includes(status)) {
      if (status === 'generating') stopLLMGeneration();
      scheduleLLMIdleUnload();
    }
    const activeId = activeBotIdRef.current;
    if (activeId) {
      setMessages((previous) => previous.map((message) =>
        message.id === activeId ? { ...message, isStreaming: false, stopped: true } : message
      ));
      activeBotIdRef.current = null;
    }
    setIsTyping(false);
    setIsStreaming(false);
  }, [
    beginConversationTurn,
    clearAllTimers,
    clearLLMIdleUnload,
    invalidateLLMGeneration,
    llmClientRef,
    scheduleLLMIdleUnload,
    stopLLMGeneration,
  ]);

  const startTypewriterReply = useCallback((fullText, metadata = {}) => {
    const botId = createMessageId('bot');
    const timestamp = formatMessageTime(new Date());
    activeBotIdRef.current = botId;

    const prefersReducedMotion =
      typeof window !== 'undefined' &&
      window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

    if (prefersReducedMotion) {
      setMessages((previous) => [
        ...previous,
        { id: botId, sender: 'bot', text: fullText, time: timestamp, isStreaming: false, ...metadata },
      ]);
      activeBotIdRef.current = null;
      setIsTyping(false);
      setIsStreaming(false);
      return;
    }

    setIsTyping(false);
    setIsStreaming(true);

    const streamStep = Math.max(2, Math.ceil(fullText.length / 55));
    let cursor = getSurrogateSafeSliceIndex(
      fullText,
      getNextStreamIndex(fullText.length, 0, streamStep),
    );
    setMessages((previous) => [
      ...previous,
      {
        id: botId,
        sender: 'bot',
        text: fullText.slice(0, cursor),
        time: timestamp,
        isStreaming: cursor < fullText.length,
        ...metadata,
      },
    ]);

    if (cursor >= fullText.length) {
      activeBotIdRef.current = null;
      setIsStreaming(false);
      return;
    }

    const advanceFrame = (stepChars) => {
      cursor = getSurrogateSafeSliceIndex(
        fullText,
        getNextStreamIndex(fullText.length, cursor, stepChars),
      );
      const done = cursor >= fullText.length;
      setMessages((previous) => previous.map((message) =>
        message.id === botId
          ? {
              ...message,
              text: fullText.slice(0, cursor),
              isStreaming: !done,
            }
          : message
      ));
      if (done) {
        clearAllTimers();
        activeBotIdRef.current = null;
        setIsStreaming(false);
      }
      return done;
    };

    if (typeof requestAnimationFrame === 'function') {
      let lastTick = typeof performance !== 'undefined' ? performance.now() : Date.now();
      const charsPerMs = Math.max(0.18, fullText.length / 900);
      const tick = (now) => {
        if (activeBotIdRef.current !== botId) return;
        const deltaMs = Math.max(12, Math.min(48, (now || Date.now()) - lastTick));
        lastTick = now || Date.now();
        const stepChars = Math.max(2, Math.round(charsPerMs * deltaMs));
        if (!advanceFrame(stepChars)) {
          streamingRafRef.current = requestAnimationFrame(tick);
        }
      };
      streamingRafRef.current = requestAnimationFrame(tick);
      return;
    }

    streamingTimerRef.current = setInterval(() => {
      advanceFrame(streamStep);
    }, 16);
  }, [clearAllTimers]);

  const appendBotReply = useCallback((text) => {
    setMessages((previous) => [
      ...previous,
      {
        id: createMessageId('bot'),
        sender: 'bot',
        text,
        time: formatMessageTime(new Date()),
        isStreaming: false,
      },
    ]);
  }, []);

  const clearConversation = useCallback(() => {
    clearChatHistory();
    setMessages([]);
  }, []);

  return {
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
  };
}
