import { memo, useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { DEFAULT_LLM_MODEL } from '../../engines/llm/modelCatalog.js';
import { formatLocaleCount } from '../../utils/textNormalization.js';
import {
  AlertCircle,
  ArrowRight,
  BookOpen,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Clock,
  Code2,
  Copy,
  Cpu,
  Database,
  Download,
  GraduationCap,
  HelpCircle,
  Lightbulb,
  Loader2,
  Menu,
  Moon,
  MoreHorizontal,
  PackageOpen,
  Paperclip,
  Plus,
  Send,
  Sparkles,
  Square,
  Sun,
  Trash2,
  Upload,
  User,
  X,
} from 'lucide-react';

const DemiBrandMark = memo(function DemiBrandMark({ size = 32, shape = 'square' }) {
  const coreId = useId();
  const depthId = useId();
  const rimId = useId();
  const crestId = useId();
  const glowLeftId = useId();
  const glowRightId = useId();
  const badgeBgId = useId();
  const badgeRimId = useId();
  const isPlain = shape === 'plain';
  const isCircle = shape === 'circle';

  const starPath =
    'M18.2 10.6 C19.1 7.8 20.9 7.8 21.8 10.6 C22.8 14.4 25.6 17.2 29.4 18.2 C32.2 19.1 32.2 20.9 29.4 21.8 C25.6 22.8 22.8 25.6 21.8 29.4 C20.9 32.2 19.1 32.2 18.2 29.4 C17.2 25.6 14.4 22.8 10.6 21.8 C7.8 20.9 7.8 19.1 10.6 18.2 C14.4 17.2 17.2 14.4 18.2 10.6 Z';

  return (
    <svg
      width={size}
      height={size}
      viewBox={isPlain ? '6 6 28 28' : '0 0 40 40'}
      fill="none"
      aria-hidden="true"
      className={`demi-brand-mark shrink-0 ${isPlain ? '' : 'demi-brand-badge'}`}
    >
      <defs>
        <linearGradient id={badgeBgId} x1="0" y1="6" x2="40" y2="34" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="var(--brand-bg-start)" />
          <stop offset="55%" stopColor="var(--brand-bg-mid)" />
          <stop offset="100%" stopColor="var(--brand-bg-end)" />
        </linearGradient>
        <linearGradient id={badgeRimId} x1="2" y1="2" x2="38" y2="38" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="var(--brand-rim-start)" stopOpacity="0.62" />
          <stop offset="55%" stopColor="var(--brand-rim-mid)" stopOpacity="0.42" />
          <stop offset="100%" stopColor="var(--brand-rim-end)" stopOpacity="0.54" />
        </linearGradient>
        <radialGradient id={glowLeftId} cx="38%" cy="54%" r="44%">
          <stop offset="0%" stopColor="var(--brand-glow-left)" stopOpacity="0.42" />
          <stop offset="55%" stopColor="#2563EB" stopOpacity="0.16" />
          <stop offset="100%" stopColor="#1E3A8A" stopOpacity="0" />
        </radialGradient>
        <radialGradient id={glowRightId} cx="65%" cy="54%" r="42%">
          <stop offset="0%" stopColor="var(--brand-glow-right)" stopOpacity="0.44" />
          <stop offset="55%" stopColor="#7C3AED" stopOpacity="0.18" />
          <stop offset="100%" stopColor="#4C1D95" stopOpacity="0" />
        </radialGradient>
        <linearGradient id={coreId} x1="9" y1="11" x2="31" y2="23" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#38BDF8" />
          <stop offset="35%" stopColor="#2563EB" />
          <stop offset="70%" stopColor="#4F46E5" />
          <stop offset="100%" stopColor="#9333EA" />
        </linearGradient>
        <radialGradient id={depthId} cx="50%" cy="50%" r="46%">
          <stop offset="0%" stopColor="var(--brand-depth)" stopOpacity="0.52" />
          <stop offset="68%" stopColor="#312E81" stopOpacity="0.16" />
          <stop offset="100%" stopColor="#312E81" stopOpacity="0" />
        </radialGradient>
        <linearGradient id={rimId} x1="9" y1="11" x2="31" y2="23" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#67E8F9" />
          <stop offset="30%" stopColor="#BAE6FD" />
          <stop offset="60%" stopColor="#818CF8" />
          <stop offset="86%" stopColor="#C084FC" />
          <stop offset="100%" stopColor="#E879F9" />
        </linearGradient>
        <linearGradient id={crestId} x1="9" y1="11" x2="31" y2="23" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#E0F2FE" />
          <stop offset="45%" stopColor="#C7D2FE" />
          <stop offset="100%" stopColor="#F5D0FE" />
        </linearGradient>
      </defs>
      {!isPlain && isCircle && (
        <>
          <circle cx="20" cy="20" r="19" fill={`url(#${badgeBgId})`} />
          <circle cx="20" cy="20" r="19" fill={`url(#${glowLeftId})`} />
          <circle cx="20" cy="20" r="19" fill={`url(#${glowRightId})`} />
          <circle
            cx="20"
            cy="20"
            r="19"
            stroke={`url(#${badgeRimId})`}
            strokeWidth="1.2"
          />
        </>
      )}
      {!isPlain && !isCircle && (
        <>
          <rect x="0.5" y="0.5" width="39" height="39" rx="11.5" fill={`url(#${badgeBgId})`} />
          <rect x="0.5" y="0.5" width="39" height="39" rx="11.5" fill={`url(#${glowLeftId})`} />
          <rect x="0.5" y="0.5" width="39" height="39" rx="11.5" fill={`url(#${glowRightId})`} />
          <rect
            x="0.75"
            y="0.75"
            width="38.5"
            height="38.5"
            rx="11.25"
            stroke={`url(#${badgeRimId})`}
            strokeWidth="1.2"
          />
        </>
      )}
      <g className="demi-brand-star">
        <path
          d={starPath}
          stroke={`url(#${rimId})`}
          strokeOpacity="0.34"
          strokeWidth="3.6"
          strokeLinejoin="round"
        />
        <path d={starPath} fill={`url(#${coreId})`} />
        <path d={starPath} fill={`url(#${depthId})`} />
        <path
          d={starPath}
          stroke={`url(#${rimId})`}
          strokeOpacity="0.92"
          strokeWidth="2.1"
          strokeLinejoin="round"
        />
        <path
          d={starPath}
          stroke={`url(#${crestId})`}
          strokeOpacity="0.78"
          strokeWidth="0.75"
          strokeLinejoin="round"
        />
      </g>
    </svg>
  );
});

const AuroraWavesBackdrop = memo(function AuroraWavesBackdrop() {
  const waveAId = useId();
  const waveBId = useId();
  const waveCId = useId();

  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 1200 800"
      preserveAspectRatio="none"
      className="demi-aurora-waves pointer-events-none absolute inset-0 z-0 h-full w-full select-none"
    >
      <defs>
        <linearGradient id={waveAId} x1="0%" y1="100%" x2="100%" y2="0%">
          <stop offset="0%" stopColor="var(--aurora-a-mid)" stopOpacity="0" />
          <stop offset="42%" stopColor="var(--aurora-a-mid)" stopOpacity="0.28" />
          <stop offset="76%" stopColor="var(--aurora-a-end)" stopOpacity="0.32" />
          <stop offset="100%" stopColor="var(--aurora-b-end)" stopOpacity="0.10" />
        </linearGradient>
        <linearGradient id={waveBId} x1="10%" y1="90%" x2="95%" y2="10%">
          <stop offset="0%" stopColor="var(--aurora-a-mid)" stopOpacity="0" />
          <stop offset="48%" stopColor="var(--aurora-b-mid)" stopOpacity="0.24" />
          <stop offset="100%" stopColor="var(--aurora-b-end)" stopOpacity="0.22" />
        </linearGradient>
        <linearGradient id={waveCId} x1="0%" y1="80%" x2="100%" y2="20%">
          <stop offset="0%" stopColor="var(--aurora-a-mid)" stopOpacity="0.08" />
          <stop offset="55%" stopColor="var(--aurora-line)" stopOpacity="0.24" />
          <stop offset="100%" stopColor="var(--aurora-b-end)" stopOpacity="0.14" />
        </linearGradient>
      </defs>
      <path
        d="M-40 620 C 260 520, 520 340, 860 120 C 1010 25, 1130 -10, 1260 -30 L 1260 840 L -40 840 Z"
        fill={`url(#${waveAId})`}
      />
      <path
        d="M120 820 C 390 610, 660 440, 1020 330 C 1110 302, 1190 292, 1260 288 L 1260 840 Z"
        fill={`url(#${waveBId})`}
      />
      <path
        d="M-60 440 C 240 270, 540 160, 920 110 C 1070 90, 1180 60, 1260 20"
        stroke={`url(#${waveCId})`}
        strokeWidth="2.2"
        fill="none"
      />
      <path
        d="M180 820 C 460 590, 740 430, 1240 320"
        stroke={`url(#${waveCId})`}
        strokeWidth="1.8"
        fill="none"
      />
    </svg>
  );
});

const DemiOrbHero = memo(function DemiOrbHero() {
  const coreId = useId();
  const swirlId = useId();
  const accentId = useId();
  const rimId = useId();
  return (
    <div aria-hidden="true" className="demi-orb-halo">
      <div className="demi-orb-ring flex h-18 w-18 items-center justify-center rounded-full">
        <svg width="72" height="72" viewBox="0 0 72 72" fill="none">
          <defs>
            <radialGradient id={coreId} cx="32%" cy="24%" r="74%">
              <stop offset="0%" stopColor="#F0F9FF" />
              <stop offset="22%" stopColor="#7DD3FC" />
              <stop offset="56%" stopColor="#3B82F6" />
              <stop offset="84%" stopColor="#4338CA" />
              <stop offset="100%" stopColor="#1E103C" />
            </radialGradient>
            <linearGradient id={swirlId} x1="12" y1="60" x2="60" y2="12" gradientUnits="userSpaceOnUse">
              <stop offset="0%" stopColor="#38BDF8" stopOpacity="0.95" />
              <stop offset="50%" stopColor="#A5B4FC" stopOpacity="0.95" />
              <stop offset="100%" stopColor="#8B5CF6" stopOpacity="0.55" />
            </linearGradient>
            <linearGradient id={accentId} x1="16" y1="14" x2="56" y2="58" gradientUnits="userSpaceOnUse">
              <stop offset="0%" stopColor="#E0F2FE" stopOpacity="0.92" />
              <stop offset="100%" stopColor="#7C3AED" stopOpacity="0.25" />
            </linearGradient>
            <radialGradient id={rimId} cx="50%" cy="50%" r="50%">
              <stop offset="68%" stopColor="#60A5FA" stopOpacity="0" />
              <stop offset="100%" stopColor="#DDD6FE" stopOpacity="0.72" />
            </radialGradient>
          </defs>
          <circle cx="36" cy="36" r="35" fill={`url(#${coreId})`} />
          <g className="demi-orb-orbit-a">
            <ellipse
              cx="36"
              cy="36"
              rx="27"
              ry="12"
              transform="rotate(-24 36 36)"
              stroke={`url(#${swirlId})`}
              strokeWidth="2.4"
              strokeOpacity="0.88"
            />
          </g>
          <g className="demi-orb-orbit-b">
            <ellipse
              cx="36"
              cy="37"
              rx="22"
              ry="9.5"
              transform="rotate(28 36 37)"
              stroke={`url(#${accentId})`}
              strokeWidth="1.7"
              strokeOpacity="0.74"
            />
          </g>
          <circle cx="36" cy="36" r="34.5" fill={`url(#${rimId})`} />
          <ellipse
            cx="27"
            cy="22"
            rx="11"
            ry="5.5"
            transform="rotate(-20 27 22)"
            fill="#FFFFFF"
            fillOpacity="0.34"
          />
        </svg>
      </div>
    </div>
  );
});

function StarterIcon({ id }) {
  if (id === 'sug-programming') return <Code2 className="h-4 w-4 text-[var(--accent-light)]" aria-hidden="true" />;
  if (id === 'sug-ideas') return <Lightbulb className="h-4 w-4 text-[var(--accent-alt)]" aria-hidden="true" />;
  return <BookOpen className="h-4 w-4 text-[var(--accent-light)]" aria-hidden="true" />;
}

function llmStatusSummary(llmStatus) {
  const modelName = DEFAULT_LLM_MODEL.shortLabel;
  switch (llmStatus) {
    case 'loaded':
      return `${modelName} · Sẵn sàng`;
    case 'generating':
      return `${modelName} · Đang trả lời`;
    case 'loading':
      return `${modelName} · Đang nạp`;
    case 'error':
      return `${modelName} · Lỗi nạp`;
    default:
      return `${modelName} · Cục bộ`;
  }
}

const COMPOSER_CHIP_CLASS =
  'demi-composer-chip inline-flex h-8.5 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full border px-3.5 text-xs font-medium transition-[transform,opacity,border-color,background-color] duration-150 active:scale-[0.98] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent)] disabled:cursor-not-allowed disabled:opacity-45';

const MENU_ITEM_CLASS =
  'flex w-full items-center gap-2.5 rounded-lg px-3 py-2 text-left text-xs font-medium text-[var(--text-secondary)] transition-[transform,opacity] duration-150 hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)] active:scale-[0.99] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent)] disabled:cursor-not-allowed disabled:opacity-45';

function formatSourceOriginLabel(source) {
  switch (source) {
    case 'learned':
    case 'user_learning':
      return 'Người dùng dạy';
    case 'custom':
      return 'Kho tùy chỉnh';
    case 'pack':
      return 'Gói kiến thức';
    case 'bundled':
      return 'Kho đóng gói';
    default:
      return 'Kho tri thức';
  }
}

export const ChatInput = memo(function ChatInput({
  onSendMessage,
  onStopGenerating,
  isStreaming,
  isTyping = false,
  disabled,
  draft,
  onDraftChange,
  promptHistory = [],
  onImportKnowledge,
  onImportKnowledgePack,
  knowledgeActionsDisabled,
}) {
  const [inputState, setInputState] = useState(() => ({
    draft,
    value: typeof draft === 'string' ? draft : '',
  }));
  const [historyCursor, setHistoryCursor] = useState(-1);
  const savedDraftRef = useRef('');
  const inputRef = useRef(null);
  const selectionRafRef = useRef(null);
  const inputValue =
    typeof draft === 'string' && draft !== inputState.draft
      ? draft
      : inputState.value;
  const trimmedInput = inputValue.trim();
  const canStop = Boolean(isStreaming || isTyping);
  const canSubmit = trimmedInput.length > 0 && !disabled && !canStop;

  useEffect(() => () => {
    if (selectionRafRef.current !== null && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(selectionRafRef.current);
      selectionRafRef.current = null;
    }
  }, []);

  const applyComposerValue = useCallback((nextValue) => {
    setInputState({ draft, value: nextValue });
    onDraftChange?.(nextValue);
  }, [draft, onDraftChange]);

  const handleSubmit = useCallback((event) => {
    event.preventDefault();
    if (!canSubmit) return;
    onSendMessage(trimmedInput);
    setHistoryCursor(-1);
    savedDraftRef.current = '';
    applyComposerValue('');
  }, [canSubmit, onSendMessage, trimmedInput, applyComposerValue]);

  const handlePrefillLearn = useCallback(() => {
    setHistoryCursor(-1);
    applyComposerValue('/learn ');
    inputRef.current?.focus();
  }, [applyComposerValue]);

  const handleInputChange = useCallback((event) => {
    setHistoryCursor(-1);
    applyComposerValue(event.target.value);
  }, [applyComposerValue]);

  const handleInputKeyDown = useCallback((event) => {
    if (event.key === 'ArrowUp' && promptHistory.length > 0) {
      if (historyCursor === -1 && inputValue.trim().length > 0) return;
      event.preventDefault();
      if (historyCursor === -1) {
        savedDraftRef.current = inputValue;
      }
      const nextIndex = historyCursor === -1
        ? promptHistory.length - 1
        : Math.max(0, historyCursor - 1);
      const recalled = promptHistory[nextIndex] || '';
      setHistoryCursor(nextIndex);
      applyComposerValue(recalled);
      if (typeof requestAnimationFrame === 'function') {
        if (selectionRafRef.current !== null && typeof cancelAnimationFrame === 'function') {
          cancelAnimationFrame(selectionRafRef.current);
        }
        selectionRafRef.current = requestAnimationFrame(() => {
          selectionRafRef.current = null;
          const el = inputRef.current;
          if (el) el.setSelectionRange(recalled.length, recalled.length);
        });
      }
      return;
    }

    if (event.key === 'ArrowDown' && historyCursor >= 0) {
      event.preventDefault();
      if (historyCursor < promptHistory.length - 1) {
        const nextIndex = historyCursor + 1;
        const recalled = promptHistory[nextIndex] || '';
        setHistoryCursor(nextIndex);
        applyComposerValue(recalled);
      } else {
        setHistoryCursor(-1);
        applyComposerValue(savedDraftRef.current);
      }
    }
  }, [historyCursor, inputValue, promptHistory, applyComposerValue]);

  return (
    <div className="relative z-10 shrink-0 px-3 pt-2 pb-[max(0.85rem,env(safe-area-inset-bottom))] sm:px-6 sm:pb-5">
      <form
        onSubmit={handleSubmit}
        className="demi-composer mx-auto flex max-w-3xl flex-col gap-3 rounded-[22px] border p-3.5 transition-[transform,opacity] duration-150 focus-within:border-[var(--accent-border)] focus-within:ring-2 focus-within:ring-[var(--accent)]/20 sm:px-4.5 sm:py-3.5"
      >
        <label htmlFor="chat-message-input" className="sr-only">
          Nhập câu hỏi cho trợ lý AI Demi
        </label>
        <div className="flex items-center gap-2.5 px-1">
          <Paperclip className="h-4 w-4 shrink-0 text-[var(--text-muted)]" aria-hidden="true" />
          <input
            ref={inputRef}
            id="chat-message-input"
            name="chatMessage"
            type="text"
            value={inputValue}
            onChange={handleInputChange}
            onKeyDown={handleInputKeyDown}
            placeholder="Nhập câu hỏi của bạn..."
            autoComplete="off"
            className="h-10 w-full min-w-0 bg-transparent text-base text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none sm:text-sm"
          />
        </div>

        <div className="flex items-end justify-between gap-2 pt-0.5 sm:items-center">
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            {onImportKnowledge && (
              <button
                type="button"
                onClick={onImportKnowledge}
                disabled={knowledgeActionsDisabled}
                className={COMPOSER_CHIP_CLASS}
              >
                <Upload className="h-3.5 w-3.5 text-[var(--accent-light)]" aria-hidden="true" />
                <span>Import JSON</span>
              </button>
            )}
            {onImportKnowledgePack && (
              <button
                type="button"
                onClick={onImportKnowledgePack}
                disabled={knowledgeActionsDisabled}
                className={COMPOSER_CHIP_CLASS}
              >
                <PackageOpen className="h-3.5 w-3.5 text-[var(--accent-alt)]" aria-hidden="true" />
                <span>Gói kiến thức</span>
              </button>
            )}
            {onDraftChange && (
              <button
                type="button"
                onClick={handlePrefillLearn}
                disabled={disabled || canStop}
                className={COMPOSER_CHIP_CLASS}
              >
                <Sparkles className="h-3.5 w-3.5 text-[var(--accent-light)]" aria-hidden="true" />
                <span>Dạy /learn</span>
              </button>
            )}
          </div>

          {canStop ? (
            <button
              type="button"
              onClick={onStopGenerating}
              aria-label="Dừng phản hồi"
              title="Dừng phản hồi (Esc)"
              className="inline-flex h-9.5 shrink-0 items-center justify-center gap-1.5 whitespace-nowrap rounded-full border border-[var(--danger-border)] bg-[var(--danger-soft)] px-4 text-xs font-semibold text-[var(--danger)] transition-colors duration-150 hover:bg-[var(--danger)] hover:text-white focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--danger)]"
            >
              <Square className="h-3.5 w-3.5 fill-current" aria-hidden="true" />
              <span>Dừng</span>
            </button>
          ) : (
            <button
              type="submit"
              disabled={!canSubmit}
              aria-label="Gửi tin nhắn"
              className="demi-send-button inline-flex h-9.5 w-9.5 shrink-0 items-center justify-center rounded-full text-sm font-semibold focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent)] sm:w-auto sm:gap-2 sm:px-5"
            >
              <Send className="h-4 w-4" aria-hidden="true" />
              <span className="hidden sm:inline">Gửi</span>
            </button>
          )}
        </div>
      </form>
    </div>
  );
});

export const ChatSidebar = memo(function ChatSidebar({
  onSelectQuestion,
  suggestedQuestions,
  onNewChat,
  onOpenLearningManager,
  learnedTotal = 0,
  originalCount = 0,
  reviewCount = 0,
  embeddingStatus = 'not-installed',
  disabled,
  mobileOpen,
  onCloseMobile,
  desktopCollapsed = false,
  onToggleDesktopCollapse,
  activeQuestion = '',
}) {
  const handlePickQuestion = useCallback((question) => {
    onCloseMobile();
    onSelectQuestion(question);
  }, [onCloseMobile, onSelectQuestion]);
  const handleReset = useCallback(() => {
    onCloseMobile();
    onNewChat();
  }, [onCloseMobile, onNewChat]);
  const handleOpenManager = useCallback(() => {
    onCloseMobile();
    onOpenLearningManager?.();
  }, [onCloseMobile, onOpenLearningManager]);
  const handlePickHelp = useCallback(() => {
    handlePickQuestion('/help');
  }, [handlePickQuestion]);
  const mobileDialogRef = useRef(null);

  useEffect(() => {
    if (!mobileOpen) return undefined;
    const previousFocus = document.activeElement;
    const dialog = mobileDialogRef.current;
    const getFocusableElements = () => {
      if (!dialog) return [];
      return [...dialog.querySelectorAll(
        'button:not([disabled]), a[href], input:not([disabled]), [tabindex]:not([tabindex="-1"])'
      )].filter((element) => {
        const style = window.getComputedStyle(element);
        return style.display !== 'none' &&
          style.visibility !== 'hidden' &&
          element.getClientRects().length > 0;
      });
    };
    getFocusableElements()[0]?.focus();

    const handleDialogKeyDown = (event) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        onCloseMobile();
        return;
      }
      if (event.key !== 'Tab' || !dialog) return;
      const focusable = getFocusableElements();
      if (!focusable.length) return;
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    };

    document.addEventListener('keydown', handleDialogKeyDown, true);
    return () => {
      document.removeEventListener('keydown', handleDialogKeyDown, true);
      if (previousFocus instanceof HTMLElement && previousFocus.isConnected) {
        previousFocus.focus();
      }
    };
  }, [mobileOpen, onCloseMobile]);

  const sidebarContent = (
    <div className="demi-sidebar-content flex h-full flex-col">
      <div className="px-4 pt-4.5 pb-3">
        <div className="flex items-center justify-between gap-2">
          <div className="flex min-w-0 items-center gap-3">
            <DemiBrandMark size={42} shape="square" />
            <div className="min-w-0">
              <div className="font-display truncate text-[15px] font-bold tracking-tight text-[var(--text-primary)]">
                Demi AI
              </div>
              <div className="truncate text-[11px] text-[var(--text-muted)]">
                Trợ lý AI thông minh của bạn
              </div>
            </div>
          </div>
          {onToggleDesktopCollapse && (
            <button
              type="button"
              onClick={onToggleDesktopCollapse}
              aria-label="Thu gọn thanh bên"
              title="Thu gọn thanh bên"
              className="hidden h-7 w-7 shrink-0 items-center justify-center rounded-full border border-[var(--border-strong)] bg-[var(--surface-panel)]/70 text-[var(--text-secondary)] transition-colors hover:border-[var(--accent-border)] hover:text-[var(--text-primary)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent)] lg:inline-flex"
            >
              <ChevronLeft className="h-3.5 w-3.5" />
            </button>
          )}
          <button
            type="button"
            onClick={onCloseMobile}
            aria-label="Đóng thanh bên"
            className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-lg text-[var(--text-secondary)] transition-colors hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent)] lg:hidden"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <button
          type="button"
          onClick={handleReset}
          className="demi-new-chat-btn mt-4.5 flex h-10.5 w-full items-center justify-center gap-2 whitespace-nowrap rounded-full px-4 text-sm font-semibold text-white focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent)]"
        >
          <Plus className="h-4 w-4 shrink-0" aria-hidden="true" />
          <span>Cuộc trò chuyện mới</span>
        </button>
      </div>

      <div className="chat-scroll flex-1 overflow-y-auto px-3 py-2">
        <div className="flex items-center justify-between gap-2 px-2 py-1.5">
          <span className="inline-flex items-center gap-2 text-xs font-medium text-[var(--text-secondary)]">
            <Clock className="h-3.5 w-3.5 text-[var(--text-muted)]" aria-hidden="true" />
            <span>Chủ đề gợi ý</span>
          </span>
          {onOpenLearningManager && (
            <button
              type="button"
              onClick={handleOpenManager}
              className="inline-flex items-center gap-1 rounded-md px-1 py-0.5 text-[11px] font-medium text-[var(--text-muted)] transition-colors hover:text-[var(--text-primary)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent)]"
            >
              <span>Xem tất cả</span>
              <ArrowRight className="h-3 w-3" aria-hidden="true" />
            </button>
          )}
        </div>
        <div className="mt-1.5 space-y-1">
          {suggestedQuestions.map((item) => {
            const isActive = Boolean(activeQuestion && item.question === activeQuestion);
            return (
              <button
                key={item.id}
                type="button"
                disabled={disabled}
                onClick={() => handlePickQuestion(item.question)}
                className={`group flex w-full items-stretch gap-2.5 rounded-xl border px-2.5 py-2 text-left transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent)] disabled:cursor-not-allowed disabled:opacity-50 ${
                  isActive ? 'demi-topic-item-active' : 'demi-topic-item'
                }`}
              >
                <span
                  aria-hidden="true"
                  className={`my-0.5 w-[3px] shrink-0 rounded-full transition-colors ${
                    isActive
                      ? 'bg-sky-400 shadow-[0_0_8px_rgba(56,189,248,0.65)]'
                      : 'bg-indigo-400/45 group-hover:bg-sky-400'
                  }`}
                />
                <span className="flex min-w-0 flex-1 flex-col">
                  <span
                    className={`truncate text-[13px] font-medium transition-colors group-hover:text-[var(--text-primary)] ${
                      isActive ? 'text-[var(--text-primary)]' : 'text-[var(--text-secondary)]'
                    }`}
                  >
                    {item.question}
                  </span>
                  <span className="mt-0.5 text-[11px] text-[var(--text-muted)]">
                    {item.topic}
                  </span>
                </span>
              </button>
            );
          })}
        </div>
      </div>

      <div className="border-t border-[var(--border)] p-3">
        <div className="space-y-0.5">
          {onOpenLearningManager && (
            <button
              type="button"
              onClick={handleOpenManager}
              className="flex h-9 w-full items-center justify-between gap-2 rounded-lg px-2.5 text-xs font-medium text-[var(--text-secondary)] transition-colors hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent)]"
            >
              <span className="flex items-center gap-2">
                <BookOpen className="h-3.5 w-3.5 text-[var(--accent-light)]" aria-hidden="true" />
                <span>Kho học tập &amp; mô hình</span>
              </span>
              {reviewCount > 0 && (
                <span className="font-mono-num text-[11px] font-semibold text-[var(--warning)]">
                  {reviewCount} rà soát
                </span>
              )}
            </button>
          )}
          <button
            type="button"
            disabled={disabled}
            onClick={handlePickHelp}
            className="flex h-9 w-full items-center gap-2 rounded-lg px-2.5 text-xs font-medium text-[var(--text-secondary)] transition-colors hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent)] disabled:cursor-not-allowed disabled:opacity-50"
          >
            <HelpCircle className="h-3.5 w-3.5 text-[var(--text-muted)]" aria-hidden="true" />
            <span>Hướng dẫn lệnh (/help)</span>
          </button>
        </div>

        <div className="demi-sidebar-card mt-3 rounded-2xl border p-3.5">
          <div className="flex items-center gap-2 text-xs font-semibold text-[var(--text-primary)]">
            <Database className="h-3.5 w-3.5 text-[var(--accent-alt)]" aria-hidden="true" />
            <span>Kho dữ liệu trên thiết bị</span>
          </div>
          <p className="font-mono-num mt-1.5 text-[11px] leading-relaxed text-[var(--text-secondary)]">
            {formatLocaleCount(learnedTotal)} đã học · {formatLocaleCount(originalCount)} kiến thức gốc
            {embeddingStatus === 'ready' ? ' · Vector sẵn sàng' : ''}
          </p>
          {onOpenLearningManager && (
            <button
              type="button"
              onClick={handleOpenManager}
              className="demi-sidebar-card-btn mt-3 flex h-8.5 w-full items-center justify-center rounded-xl text-xs font-semibold focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent)]"
            >
              Mở quản lý tri thức
            </button>
          )}
        </div>
      </div>
    </div>
  );

  return (
    <>
      {!desktopCollapsed && (
        <aside
          aria-label="Thanh điều hướng trợ lý AI"
          className="demi-sidebar hidden w-[272px] shrink-0 lg:block xl:w-[284px]"
        >
          {sidebarContent}
        </aside>
      )}
      {mobileOpen && (
        <div
          className="fixed inset-0 z-50 flex lg:hidden"
          role="dialog"
          aria-modal="true"
          aria-label="Menu gợi ý câu hỏi"
        >
          <button
            type="button"
            aria-label="Đóng menu chủ đề"
            tabIndex={-1}
            className="fixed inset-0 cursor-default bg-black/70 backdrop-blur-xs"
            onClick={onCloseMobile}
          />
          <div
            ref={mobileDialogRef}
            className="relative z-10 h-full w-80 max-w-[86vw] border-r border-[var(--border)] shadow-2xl"
          >
            {sidebarContent}
          </div>
        </div>
      )}
    </>
  );
});

export const MessageBubble = memo(function MessageBubble({ message, onTeachQuestion }) {
  const isUser = message.sender === 'user';
  const [copied, setCopied] = useState(false);
  const [showCitations, setShowCitations] = useState(false);
  const copyTimerRef = useRef(null);

  useEffect(() => () => {
    if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
  }, []);

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(message.text);
      setCopied(true);
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
      copyTimerRef.current = setTimeout(() => setCopied(false), 1500);
    } catch {
      // Bỏ qua nếu trình duyệt chặn quyền clipboard
    }
  };

  const citations = !isUser && Array.isArray(message.citations) ? message.citations : [];
  const hasTokenSpeed = !isUser && Number.isFinite(message.tokensPerSec) && message.tokensPerSec > 0;
  const sourceBadgeText = !isUser
    ? message.aiMode === 'llm'
      ? `${DEFAULT_LLM_MODEL.shortLabel} · ${citations.length ? 'AI + Kho tri thức' : 'AI tự sinh'}`
      : message.aiMode === 'knowledge'
        ? message.unknownQuestion
          ? 'Chưa tìm thấy kiến thức phù hợp'
          : `Kho tri thức (${formatSourceOriginLabel(message.knowledgeSource || (message.knowledgeOrigin === 'user_learning' ? 'learned' : 'bundled'))})`
        : ''
    : '';

  return (
    <div
      data-sender={message.sender}
      data-streaming={message.isStreaming ? 'true' : 'false'}
      className={`demi-message-in flex items-start gap-3 ${isUser ? 'justify-end' : 'justify-start'}`}
    >
      {!isUser && (
        <div className="mt-0.5 shrink-0">
          <DemiBrandMark size={36} shape="circle" />
        </div>
      )}
      <div className={`flex min-w-0 max-w-[85%] flex-col sm:max-w-[78%] ${isUser ? 'items-end' : 'items-start'}`}>
        <div
          className={`break-words text-sm leading-[1.65] whitespace-pre-line ${
            isUser
              ? 'demi-message-user rounded-[24px] rounded-br-[6px] px-5 py-3'
              : 'demi-message-assistant rounded-[20px] rounded-tl-[6px] border px-5 py-3.5 text-[var(--text-primary)]'
          }`}
        >
          {!isUser && message.isStreaming && !message.text ? (
            <span className="inline-flex items-center gap-2 text-xs text-[var(--text-secondary)]">
              <Loader2 className="h-3.5 w-3.5 animate-spin text-[var(--accent-light)]" aria-hidden="true" />
              <span>Đang khởi tạo câu trả lời từ mô hình AI…</span>
            </span>
          ) : (
            <span>{message.text}</span>
          )}
          {!isUser && message.knowledgeOrigin === 'user_learning' && !message.isStreaming && (
            <span className="mt-2 block text-[11px] font-medium text-[var(--warning)]">
              Nguồn: Kiến thức người dùng dạy
            </span>
          )}
          {!isUser && message.unknownQuestion && !message.isStreaming && (
            <div className="mt-3">
              <button
                type="button"
                onClick={() => onTeachQuestion?.(message.unknownQuestion)}
                className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--warning-border)] bg-[var(--warning-soft)] px-3 py-1.5 text-xs font-semibold text-[var(--warning)] transition-[transform,opacity] duration-150 hover:opacity-90 active:scale-[0.98] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent)]"
              >
                Dạy bot câu này
              </button>
            </div>
          )}
          {!isUser && message.isStreaming && message.text.length > 0 && (
            <span
              aria-hidden="true"
              className="typing-caret ml-0.5 inline-block h-4 w-1.5 translate-y-0.5 rounded-xs bg-[var(--accent-light)]"
            />
          )}
        </div>
        <div className="mt-2 flex flex-wrap items-center gap-x-2.5 gap-y-1 px-1">
          <span className="font-mono-num inline-flex items-center gap-1.5 text-[11px] text-[var(--text-muted)]">
            {!isUser && <DemiBrandMark size={15} shape="plain" />}
            <span>
              {isUser ? 'Bạn' : 'Demi AI'}
              {sourceBadgeText ? ` · ${sourceBadgeText}` : ''}
              {hasTokenSpeed ? ` · ${message.tokensPerSec.toFixed(1)} tok/s` : ''}
              {!isUser && message.stopped ? ' · Đã dừng' : ''}
              {' · '}
              {message.time}
            </span>
          </span>
          {!isUser && !message.isStreaming && citations.length > 0 && (
            <button
              type="button"
              onClick={() => setShowCitations((open) => !open)}
              aria-expanded={showCitations}
              className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] font-medium text-[var(--accent-light)] transition-colors hover:bg-[var(--accent-soft)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent)]"
            >
              <BookOpen className="h-3 w-3" aria-hidden="true" />
              <span>Nguồn ({citations.length})</span>
              <ChevronDown
                className={`h-3 w-3 transition-transform duration-150 ${showCitations ? 'rotate-180' : ''}`}
                aria-hidden="true"
              />
            </button>
          )}
          {!isUser && !message.isStreaming && message.text.length > 0 && (
            <button
              type="button"
              onClick={handleCopy}
              aria-label="Sao chép câu trả lời"
              className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] font-medium text-[var(--text-muted)] transition-colors hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent)]"
            >
              {copied ? (
                <>
                  <Check className="h-3 w-3 text-[var(--success)]" aria-hidden="true" />
                  <span className="text-[var(--success)]">Đã chép</span>
                </>
              ) : (
                <>
                  <Copy className="h-3 w-3" aria-hidden="true" />
                  <span>Sao chép</span>
                </>
              )}
            </button>
          )}
        </div>
        {!isUser && showCitations && citations.length > 0 && (
          <div
            role="region"
            aria-label="Chi tiết nguồn trích dẫn"
            className="mt-2 w-full space-y-2 rounded-xl border border-[var(--border-strong)] bg-[var(--surface-panel)]/95 p-3 text-xs"
          >
            {citations.map((item) => (
              <div
                key={item.id || `${item.question}::${item.source || ''}::${item.categoryId || ''}`}
                className="first:pt-0 first:border-t-0 border-t border-[var(--border)] pt-2"
              >
                <p className="font-semibold text-[var(--text-primary)]">{item.question}</p>
                <p className="font-mono-num mt-0.5 text-[11px] text-[var(--text-muted)]">
                  {formatSourceOriginLabel(item.source)} · {item.categoryId || 'general'}
                  {Number.isFinite(item.score) ? ` · Khớp ${Math.round(item.score * 100)}%` : ''}
                </p>
                {item.answer && (
                  <p className="mt-1 line-clamp-3 whitespace-pre-wrap text-[var(--text-secondary)]">
                    {item.answer}
                  </p>
                )}
              </div>
            ))}
          </div>
        )}
      </div>
      {isUser && (
        <div
          aria-hidden="true"
          className="demi-user-avatar mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-full border"
        >
          <User className="h-4 w-4" />
        </div>
      )}
    </div>
  );
});

const ChatWindow = memo(function ChatWindow({
  messages,
  onTeachQuestion,
  inputDraft,
  onInputDraftChange,
  suggestedQuestions,
  isTyping,
  isStreaming,
  onSendMessage,
  onStopGenerating,
  onClearHistory,
  onOpenMobileSidebar,
  onImportKnowledge,
  onImportKnowledgePack,
  onExportKnowledge,
  onOpenLearningManager,
  knowledgeActionsDisabled,
  isDataLoading,
  dataLoadError,
  dataLoadingStatus,
  onRetryDataLoad,
  llmStatus = 'not-loaded',
  reviewCount = 0,
  theme = 'dark',
  onToggleTheme,
  operationProgress = null,
  onCancelTransfer = null,
  desktopSidebarCollapsed = false,
  onExpandDesktopSidebar = null,
}) {
  const scrollContainerRef = useRef(null);
  const actionsMenuRef = useRef(null);
  const isNearBottomRef = useRef(true);
  const scrollRafRef = useRef(null);
  const lastUserMessageIdRef = useRef(null);
  const [actionsMenuOpen, setActionsMenuOpen] = useState(false);

  const promptHistory = useMemo(
    () => messages.filter((item) => item.sender === 'user').map((item) => item.text),
    [messages],
  );
  const starterCards = useMemo(
    () => suggestedQuestions.slice(0, 3),
    [suggestedQuestions],
  );
  const hasHistory = messages.length > 0 || isTyping || isStreaming;
  const lastMessage = messages[messages.length - 1];
  const lastMessageId = lastMessage?.id;
  const lastMessageSender = lastMessage?.sender;
  const lastMessageTextLength = lastMessage?.text?.length ?? 0;

  const handleMessagesScroll = useCallback(() => {
    const container = scrollContainerRef.current;
    if (!container) return;
    const distanceFromBottom = container.scrollHeight - container.scrollTop - container.clientHeight;
    isNearBottomRef.current = distanceFromBottom <= 96;
  }, []);

  const handleToggleActionsMenu = useCallback(() => {
    setActionsMenuOpen((open) => !open);
  }, []);

  const runMenuAction = useCallback((action) => {
    setActionsMenuOpen(false);
    action?.();
  }, []);

  useEffect(() => () => {
    if (scrollRafRef.current !== null && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(scrollRafRef.current);
      scrollRafRef.current = null;
    }
  }, []);

  useEffect(() => {
    if (!hasHistory) {
      isNearBottomRef.current = true;
      lastUserMessageIdRef.current = null;
      return;
    }
    if (lastMessageSender === 'user' && lastMessageId !== lastUserMessageIdRef.current) {
      lastUserMessageIdRef.current = lastMessageId;
      isNearBottomRef.current = true;
    } else if (isTyping) {
      isNearBottomRef.current = true;
    }
    if (!isNearBottomRef.current) return;

    const container = scrollContainerRef.current;
    if (!container) return;

    const syncScroll = () => {
      if (isStreaming) {
        container.scrollTop = container.scrollHeight;
        return;
      }
      if (typeof container.scrollTo === 'function') {
        container.scrollTo({ top: container.scrollHeight, behavior: 'smooth' });
      } else {
        container.scrollTop = container.scrollHeight;
      }
    };

    if (isStreaming && typeof requestAnimationFrame === 'function') {
      if (scrollRafRef.current !== null) return;
      scrollRafRef.current = requestAnimationFrame(() => {
        scrollRafRef.current = null;
        if (isNearBottomRef.current && scrollContainerRef.current) {
          scrollContainerRef.current.scrollTop = scrollContainerRef.current.scrollHeight;
        }
      });
      return;
    }

    syncScroll();
  }, [hasHistory, lastMessageId, lastMessageSender, lastMessageTextLength, isTyping, isStreaming]);

  useEffect(() => {
    if (!actionsMenuOpen) return undefined;
    const handleOutsideClick = (event) => {
      if (actionsMenuRef.current && !actionsMenuRef.current.contains(event.target)) {
        setActionsMenuOpen(false);
      }
    };
    const handleEscape = (event) => {
      if (event.key === 'Escape') {
        event.stopPropagation();
        setActionsMenuOpen(false);
      }
    };
    document.addEventListener('mousedown', handleOutsideClick);
    document.addEventListener('keydown', handleEscape, true);
    return () => {
      document.removeEventListener('mousedown', handleOutsideClick);
      document.removeEventListener('keydown', handleEscape, true);
    };
  }, [actionsMenuOpen]);

  return (
    <div className={`flex min-h-0 min-w-0 flex-1 flex-col ${desktopSidebarCollapsed ? 'lg:p-3' : 'lg:p-3 lg:pl-0'}`}>
      <main className="demi-main-frame relative flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden lg:rounded-[24px] lg:border">
        <AuroraWavesBackdrop />

        <header className="demi-topbar mx-3 mt-3 flex h-14 shrink-0 items-center justify-between gap-2 rounded-2xl border px-3.5 sm:mx-4 sm:mt-3.5 sm:px-4">
          <div className="flex min-w-0 items-center gap-2.5">
            <button
              type="button"
              onClick={onOpenMobileSidebar}
              aria-label="Mở danh sách chủ đề gợi ý"
              className="demi-topbar-pill inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-full border transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent)] lg:hidden"
            >
              <Menu className="h-4 w-4" />
            </button>

            {desktopSidebarCollapsed && onExpandDesktopSidebar && (
              <button
                type="button"
                onClick={onExpandDesktopSidebar}
                aria-label="Mở rộng thanh bên"
                title="Mở rộng thanh bên"
                className="demi-topbar-pill hidden h-8 w-8 shrink-0 items-center justify-center rounded-full border transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent)] lg:inline-flex"
              >
                <ChevronRight className="h-4 w-4" />
              </button>
            )}

            <h1 className="font-display truncate text-sm font-semibold tracking-tight text-[var(--text-primary)] sm:text-base">
              Trợ lý AI đa lĩnh vực - Demi
            </h1>

            <button
              type="button"
              onClick={onOpenLearningManager}
              className="demi-topbar-pill hidden h-8.5 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full border px-3 text-xs font-medium transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent)] md:inline-flex"
            >
              {llmStatus === 'loading' || llmStatus === 'generating' ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin text-[var(--accent-light)]" aria-hidden="true" />
              ) : llmStatus === 'error' ? (
                <AlertCircle className="h-3.5 w-3.5 text-[var(--danger)]" aria-hidden="true" />
              ) : (
                <Cpu className="h-3.5 w-3.5 text-[var(--accent-light)]" aria-hidden="true" />
              )}
              <span>{llmStatusSummary(llmStatus)}</span>
              <ChevronDown className="h-3 w-3 text-[var(--text-muted)]" aria-hidden="true" />
            </button>
          </div>

          <div className="flex shrink-0 items-center gap-2">
            <button
              type="button"
              onClick={onToggleTheme}
              aria-label={theme === 'dark' ? 'Chuyển sang chế độ sáng' : 'Chuyển sang chế độ tối'}
              className="demi-topbar-pill inline-flex h-9 w-9 shrink-0 items-center justify-center gap-1.5 whitespace-nowrap rounded-full border text-xs font-medium transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent)] sm:w-auto sm:px-3.5"
            >
              {theme === 'dark' ? (
                <Sun className="h-3.5 w-3.5 text-[var(--accent-alt)]" aria-hidden="true" />
              ) : (
                <Moon className="h-3.5 w-3.5 text-[var(--accent)]" aria-hidden="true" />
              )}
              <span className="hidden sm:inline">{theme === 'dark' ? 'Sáng' : 'Tối'}</span>
            </button>

            <button
              type="button"
              onClick={onOpenLearningManager}
              aria-label="Quản lý kiến thức đã học"
              title="Quản lý học tập (Ctrl/Cmd + K)"
              className="demi-topbar-pill inline-flex h-9 shrink-0 items-center justify-center gap-1.5 whitespace-nowrap rounded-full border px-3 text-xs font-medium transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent)] sm:px-3.5"
            >
              <GraduationCap className="h-3.5 w-3.5 text-[var(--accent-light)]" aria-hidden="true" />
              <span className="hidden sm:inline">Học tập</span>
              {reviewCount > 0 && (
                <span className="font-mono-num text-[11px] font-semibold text-[var(--warning)]">
                  · {reviewCount}
                </span>
              )}
            </button>

            <div className="relative" ref={actionsMenuRef}>
              <button
                type="button"
                onClick={handleToggleActionsMenu}
                aria-label="Thao tác dữ liệu và hội thoại"
                aria-expanded={actionsMenuOpen}
                aria-haspopup="menu"
                className="demi-topbar-pill inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-full border transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent)]"
              >
                <MoreHorizontal className="h-4 w-4" />
              </button>

              {actionsMenuOpen && (
                <div
                  role="menu"
                  aria-label="Tùy chọn dữ liệu và hội thoại"
                  className="absolute right-0 z-30 mt-2 w-56 rounded-xl border border-[var(--border-strong)] bg-[var(--surface-panel)] p-1.5 shadow-2xl"
                >
                  <button
                    type="button"
                    role="menuitem"
                    disabled={knowledgeActionsDisabled}
                    onClick={() => runMenuAction(onImportKnowledge)}
                    className={MENU_ITEM_CLASS}
                  >
                    <Upload className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>Import dữ liệu JSON</span>
                  </button>
                  {onImportKnowledgePack && (
                    <button
                      type="button"
                      role="menuitem"
                      disabled={knowledgeActionsDisabled}
                      onClick={() => runMenuAction(onImportKnowledgePack)}
                      className={MENU_ITEM_CLASS}
                    >
                      <PackageOpen className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>Cài gói kiến thức</span>
                    </button>
                  )}
                  <button
                    type="button"
                    role="menuitem"
                    disabled={knowledgeActionsDisabled}
                    onClick={() => runMenuAction(onExportKnowledge)}
                    className={MENU_ITEM_CLASS}
                  >
                    <Download className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>Export dữ liệu JSON</span>
                  </button>
                  <div className="my-1 border-t border-[var(--border)]" />
                  <button
                    type="button"
                    role="menuitem"
                    disabled={!hasHistory}
                    onClick={() => runMenuAction(onClearHistory)}
                    className="flex w-full items-center gap-2.5 rounded-lg px-3 py-2 text-left text-xs font-medium text-[var(--danger)] transition-colors hover:bg-[var(--danger-soft)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--danger)] disabled:cursor-not-allowed disabled:opacity-40"
                  >
                    <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>Xóa hội thoại</span>
                  </button>
                </div>
              )}
            </div>
          </div>
        </header>

        {dataLoadError && (
          <div
            role="alert"
            className="relative z-10 mx-3 mt-2 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[var(--warning-border)] bg-[var(--warning-soft)] px-4 py-2 text-xs text-[var(--warning)] sm:mx-4"
          >
            <p>
              Không khởi tạo được dữ liệu cục bộ ({dataLoadError}). Đang dùng kho kiến thức
              được đóng gói trong ứng dụng.
            </p>
            <button
              type="button"
              onClick={onRetryDataLoad}
              className="rounded-lg border border-[var(--warning-border)] px-2.5 py-1 font-semibold transition-colors hover:bg-[var(--warning-soft)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--warning)]"
            >
              Thử lại
            </button>
          </div>
        )}

        {isDataLoading && (
          <p
            role="status"
            className="relative z-10 mx-3 mt-2 rounded-xl border border-[var(--border)] bg-[var(--surface-panel)]/90 px-4 py-2 text-xs text-[var(--text-secondary)] sm:mx-4"
          >
            {dataLoadingStatus || 'Đang khởi tạo kho kiến thức cục bộ...'}
          </p>
        )}

        {operationProgress?.active && (
          <div
            role="status"
            aria-live="polite"
            className="relative z-10 mx-3 mt-2 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[var(--accent-border)] bg-[var(--accent-soft)] px-4 py-2 text-xs text-[var(--text-primary)] sm:mx-4"
          >
            <div className="flex min-w-0 flex-1 items-center gap-2.5">
              <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-[var(--accent-light)]" aria-hidden="true" />
              <span className="truncate font-medium">{operationProgress.label || 'Đang xử lý dữ liệu...'}</span>
              {operationProgress.total > 0 && (
                <span className="font-mono-num shrink-0 text-[var(--text-secondary)]">
                  {Math.min(100, Math.round(((Number(operationProgress.processed) || 0) / operationProgress.total) * 100))}%
                </span>
              )}
            </div>
            {onCancelTransfer && (
              <button
                type="button"
                onClick={onCancelTransfer}
                className="rounded-md border border-[var(--border)] bg-[var(--surface-panel)] px-2 py-0.5 text-[11px] font-semibold text-[var(--text-secondary)] hover:bg-[var(--surface-hover)]"
              >
                Hủy
              </button>
            )}
          </div>
        )}

        <div
          ref={scrollContainerRef}
          onScroll={handleMessagesScroll}
          data-testid="chat-messages-area"
          className="chat-scroll relative z-10 min-h-0 flex-1 overflow-y-auto px-3 py-5 sm:px-6 sm:py-8"
        >
          {messages.length === 0 ? (
            <div className="demi-welcome-stage mx-auto flex min-h-full flex-col items-center justify-center text-center">
              <DemiOrbHero />

              <h2 className="font-display mt-7 text-[32px] font-bold tracking-tight text-[var(--text-primary)] sm:text-[42px] [text-wrap:balance]">
                Bạn muốn bắt đầu từ đâu?
              </h2>
              <p className="mt-3 max-w-lg text-sm leading-relaxed text-[var(--text-secondary)]">
                Tra cứu kho kiến thức cục bộ, dạy kiến thức mới bằng lệnh{' '}
                <code className="font-mono-num rounded bg-[var(--accent-soft)] px-1.5 py-0.5 text-xs text-[var(--accent-light)]">/learn</code>{' '}
                hoặc bật mô hình AI chạy trực tiếp trên trình duyệt.
              </p>

              <div className="mt-9 grid w-full max-w-3xl grid-cols-1 gap-3.5 text-left sm:grid-cols-3">
                {starterCards.map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    disabled={isTyping || isStreaming || isDataLoading}
                    onClick={() => onSendMessage(item.question)}
                    className="demi-prompt-card group flex min-h-[132px] flex-col justify-between rounded-2xl border p-5 hover:-translate-y-0.5 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent)] disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="inline-flex items-center gap-2.5 text-xs font-semibold text-[var(--text-primary)]">
                        <span className="inline-flex h-7 w-7 items-center justify-center rounded-lg border border-[var(--accent-border)]/40 bg-[var(--accent-soft)]">
                          <StarterIcon id={item.id} />
                        </span>
                        <span>{item.topic}</span>
                      </span>
                      <ArrowRight
                        className="h-3.5 w-3.5 shrink-0 text-[var(--accent-light)] opacity-0 transition-[transform,opacity] duration-150 group-hover:translate-x-0.5 group-hover:opacity-100"
                        aria-hidden="true"
                      />
                    </div>
                    <p className="mt-3.5 text-xs leading-relaxed text-[var(--text-secondary)]">
                      {item.question}
                    </p>
                  </button>
                ))}
              </div>
            </div>
          ) : (
            <div className="mx-auto max-w-3xl space-y-6">
              {messages.map((message) => (
                <MessageBubble key={message.id} message={message} onTeachQuestion={onTeachQuestion} />
              ))}

              {isTyping && (
                <div
                  role="status"
                  aria-live="polite"
                  data-testid="typing-indicator"
                  className="flex items-start gap-3"
                >
                  <div className="mt-0.5 shrink-0">
                    <DemiBrandMark size={36} shape="circle" />
                  </div>
                  <div className="demi-message-assistant flex items-center gap-2.5 rounded-[20px] rounded-tl-[6px] border px-5 py-3 text-xs font-medium text-[var(--text-secondary)]">
                    <span className="flex items-center gap-1" aria-hidden="true">
                      <span className="typing-dot h-1.5 w-1.5 rounded-full bg-[var(--accent-light)]" />
                      <span className="typing-dot h-1.5 w-1.5 rounded-full bg-[var(--accent-light)]" />
                      <span className="typing-dot h-1.5 w-1.5 rounded-full bg-[var(--accent-light)]" />
                    </span>
                    <span>Demi đang suy nghĩ...</span>
                  </div>
                </div>
              )}
            </div>
          )}
        </div>

        <ChatInput
          onSendMessage={onSendMessage}
          draft={inputDraft}
          onDraftChange={onInputDraftChange}
          promptHistory={promptHistory}
          onStopGenerating={onStopGenerating}
          isStreaming={isStreaming}
          isTyping={isTyping}
          disabled={isTyping || isDataLoading}
          onImportKnowledge={onImportKnowledge}
          onImportKnowledgePack={onImportKnowledgePack}
          knowledgeActionsDisabled={knowledgeActionsDisabled}
        />
      </main>
    </div>
  );
});

export default ChatWindow;
