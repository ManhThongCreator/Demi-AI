import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  areQuestionsEquivalent,
  computeTextDiff,
  formatErrorMessage,
  formatLocaleCount,
  getRecordCategory,
  getRecordDisplayQuestion,
  matchesRecordCategory,
  normalizeRecordKeywords,
  normalizeSearchText,
  stripDerivedRecordFields,
} from '../../utils/textNormalization.js';
import { LLM_MODEL_CATALOG } from '../../engines/llm/modelCatalog.js';
import {
  getAllLearnedKnowledge,
  getKnowledgeBrowserPage,
  getLearnedKnowledgeCandidates,
  getLearnedKnowledgeCount,
  getLearnedKnowledgePage,
  getLearnedKnowledgeRecord,
  getLearnedKnowledgeVersions,
  getPendingLearnedKnowledgeReviews,
  createLearnedKnowledgeReviewProposal,
  removeLearnedKnowledgeRecord,
  replaceAllLearnedKnowledge,
  resolveLearnedKnowledgeReview,
  saveLearnedKnowledgeRecord,
} from '../../infrastructure/database/repositories.js';
import {
  clearLearnedKnowledge,
  clearLearningHistory,
  createLearningSnapshot,
  deleteLearningHistoryEntry,
  loadLearnedKnowledge,
  loadLearningHistory,
  loadLearningSettings,
  loadUnknownQuestions,
  recordLearningHistory,
  restoreLearningSnapshot,
  saveLearnedKnowledge,
  saveLearningSettings,
} from '../../utils/chatStorage.js';
import {
  findNearDuplicateKnowledge,
  learnFromCommand,
  parseLearnCommandPayload,
  validateLearnedKnowledge,
} from '../../engines/learning/learningEngine.js';
import {
  AlertTriangle,
  BookOpen,
  Check,
  Clock3,
  Download,
  Eye,
  HelpCircle,
  Loader2,
  Pencil,
  RotateCcw,
  Search,
  ShieldAlert,
  Trash2,
  X,
} from 'lucide-react';

const TABS = [
  { id: 'knowledge', label: 'Kiến thức', Icon: BookOpen },
  { id: 'review', label: 'Rà soát', Icon: AlertTriangle },
  { id: 'unknown', label: 'Chưa biết', Icon: HelpCircle },
  { id: 'history', label: 'Lịch sử', Icon: Clock3 },
];

const EMPTY_PAGE_RECORDS = [];

const EXPORT_STAT_LABELS = [
  ['Gốc', 'original'],
  ['Đã học', 'learned'],
  ['Mới thêm', 'added'],
  ['Trùng xử lý', 'duplicates'],
  ['Xung đột', 'conflicts'],
  ['Bỏ qua', 'skipped'],
  ['Tổng hợp nhất', 'total'],
];

const SOURCE_FILTER_OPTIONS = [
  { id: 'learned', label: 'Đã học' },
  { id: 'all', label: 'Tất cả' },
  { id: 'custom', label: 'Tùy chỉnh' },
  { id: 'pack', label: 'Gói mở rộng' },
  { id: 'bundled', label: 'Đóng gói' },
];

const CATEGORY_LABELS = {
  general: 'Tổng hợp',
  programming: 'Lập trình',
  communication: 'Giao tiếp',
  traffic: 'Giao thông',
  science: 'Khoa học',
  language: 'Ngôn ngữ',
};

const BASE_CATEGORIES = ['general', 'programming', 'communication', 'traffic'];

function formatCategoryLabel(categoryId) {
  return CATEGORY_LABELS[categoryId] || categoryId;
}

function formatSourceLabel(source) {
  switch (source) {
    case 'custom':
      return 'Tùy chỉnh';
    case 'pack':
      return 'Gói mở rộng';
    case 'bundled':
      return 'Đóng gói';
    case 'learned':
    case 'user_learning':
    default:
      return 'Đã học';
  }
}

function isRecordEditable(item) {
  return !item?.source || item.source === 'learned' || item.source === 'user_learning';
}

function matchesSourceFilter(item, sourceFilter) {
  if (sourceFilter === 'all') return true;
  if (sourceFilter === 'learned') return isRecordEditable(item);
  return item?.source === sourceFilter;
}

function DiffTextSegments({ segments, mode }) {
  let offset = 0;
  return segments.map((segment) => {
    const segKey = `${segment.type}-${offset}-${segment.text.length}`;
    offset += segment.text.length;
    if (segment.type === 'removed' && (mode === 'before' || mode === 'unified')) {
      return (
        <mark
          key={segKey}
          className="rounded bg-[var(--danger-soft)] px-0.5 text-[var(--danger)] line-through decoration-[var(--danger)]"
        >
          {segment.text}
        </mark>
      );
    }
    if (segment.type === 'added' && (mode === 'after' || mode === 'unified')) {
      return (
        <mark
          key={segKey}
          className="rounded bg-[var(--success-soft)] px-0.5 font-medium text-[var(--success)]"
        >
          {segment.text}
        </mark>
      );
    }
    return <span key={segKey}>{segment.text}</span>;
  });
}

function buildUnifiedDiffSegments(beforeText, afterText) {
  const { beforeSegments, afterSegments } = computeTextDiff(beforeText, afterText);
  const unified = [];
  let bi = 0;
  let ai = 0;
  while (bi < beforeSegments.length || ai < afterSegments.length) {
    const b = beforeSegments[bi];
    const a = afterSegments[ai];
    if (b && b.type === 'removed') {
      unified.push(b);
      bi += 1;
      continue;
    }
    if (a && a.type === 'added') {
      unified.push(a);
      ai += 1;
      continue;
    }
    if (b && a && b.type === 'same' && a.type === 'same') {
      unified.push(b);
      bi += 1;
      ai += 1;
      continue;
    }
    if (b) {
      unified.push(b);
      bi += 1;
    }
    if (a) {
      unified.push(a);
      ai += 1;
    }
  }
  return unified;
}

function formatDate(value) {
  if (!value) return '';
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? '' : date.toLocaleString('vi-VN');
}

function historyActionLabel(action) {
  switch (action) {
    case 'learn':
      return 'Học mới';
    case 'update':
      return 'Cập nhật';
    case 'edit':
      return 'Chỉnh sửa';
    case 'delete':
      return 'Xóa kiến thức';
    case 'clear':
      return 'Xóa toàn bộ';
    case 'restore':
      return 'Khôi phục';
    default:
      return 'Thay đổi';
  }
}

export default function LearningManager({
  learned = [],
  unknown = [],
  history = [],
  reviewProposals = [],
  onResolveReview,
  onLoadVersions,
  onRestoreVersion,
  learningCount = 0,
  originalCount = 0,
  exportReview = null,
  exportProgress = null,
  pendingExportConfirm = null,
  onEdit,
  onDelete,
  onClearAll,
  onExport,
  onResolveExport,
  onCancelExport,
  onCancelExportJob,
  onConfirmPendingExport,
  onCancelPendingExport,
  onRestore,
  onDeleteHistoryEntry,
  onClearHistory,
  onExportBackup,
  onImportBackup,
  onExportStreamingBackup,
  onImportStreamingBackup,
  onLoadPage,
  learnedTotal,
  onInstallEmbeddingModel,
  onRemoveEmbeddingModel,
  embeddingState = { status: 'not-installed', progress: null, error: '' },
  llmState = { status: 'not-loaded', progress: null, error: '' },
  onLoadLLM,
  onUnloadLLM,
  onRemoveLLM,
  searchInputRef = null,
  focusSearchSignal = 0,
  backupProgress = null,
  backupNotice = null,
  onDismissBackupNotice = null,
  pendingBackupConfirm = null,
  onConfirmPendingBackup = null,
  onCancelPendingBackup = null,
}) {
  const [tab, setTab] = useState('knowledge');
  const [query, setQuery] = useState('');
  const [sourceFilter, setSourceFilter] = useState('learned');
  const [categoryFilter, setCategoryFilter] = useState('all');
  const [editing, setEditing] = useState(null);
  const [question, setQuestion] = useState('');
  const [answer, setAnswer] = useState('');
  const [showEditPreview, setShowEditPreview] = useState(true);
  const [pageState, setPageState] = useState({
    key: null,
    records: [],
    nextCursor: null,
    hasMore: false,
    loading: false,
    error: '',
  });
  const [pageRevision, setPageRevision] = useState(0);
  const pageRequestRef = useRef(0);
  const localSearchInputRef = useRef(null);
  const activeSearchInputRef = searchInputRef || localSearchInputRef;
  const legacyItemKeysRef = useRef(new WeakMap());
  const legacyItemKeySequenceRef = useRef(0);
  const getLegacyItemKey = (item, prefix) => {
    if (!item || typeof item !== 'object') return `${prefix}-${String(item)}`;
    let key = legacyItemKeysRef.current.get(item);
    if (!key) {
      key = `${prefix}-${++legacyItemKeySequenceRef.current}`;
      legacyItemKeysRef.current.set(item, key);
    }
    return key;
  };
  const [versionRecords, setVersionRecords] = useState({});
  const [versionLoading, setVersionLoading] = useState({});
  const [versionErrors, setVersionErrors] = useState({});
  const PAGE_SIZE = 50;

  const pageKey = `${query}::${sourceFilter}::${categoryFilter}`;
  const buildPageRequest = useCallback((afterId = null) => {
    const params = { query, limit: PAGE_SIZE, afterId };
    if (sourceFilter !== 'learned') params.source = sourceFilter;
    if (categoryFilter !== 'all') params.categoryId = categoryFilter;
    return params;
  }, [query, sourceFilter, categoryFilter]);

  const pageStateMatchesQuery = pageState.key === pageKey;
  const pageRecords = pageStateMatchesQuery ? pageState.records : EMPTY_PAGE_RECORDS;
  const pageCursor = pageStateMatchesQuery ? pageState.nextCursor : null;
  const pageHasMore = pageStateMatchesQuery && pageState.hasMore;
  const pageLoading = Boolean(onLoadPage) &&
    (!pageStateMatchesQuery || pageState.loading);
  const pageError = pageStateMatchesQuery ? pageState.error : '';

  const [lastFocusSignal, setLastFocusSignal] = useState(0);
  if (focusSearchSignal !== lastFocusSignal) {
    setLastFocusSignal(focusSearchSignal);
    if (focusSearchSignal > 0) {
      setTab('knowledge');
      setEditing(null);
    }
  }

  useEffect(() => {
    if (!focusSearchSignal) return undefined;
    if (typeof requestAnimationFrame === 'function') {
      const id = requestAnimationFrame(() => activeSearchInputRef.current?.focus());
      return () => cancelAnimationFrame(id);
    }
    activeSearchInputRef.current?.focus();
    return undefined;
  }, [focusSearchSignal, activeSearchInputRef]);

  useEffect(() => {
    if (!onLoadPage) return undefined;
    const requestId = ++pageRequestRef.current;

    onLoadPage(buildPageRequest(null))
      .then((page) => {
        if (pageRequestRef.current !== requestId) return;
        setPageState({
          key: pageKey,
          records: page.records || [],
          nextCursor: page.nextCursor || null,
          hasMore: Boolean(page.hasMore),
          loading: false,
          error: '',
        });
      })
      .catch((error) => {
        if (pageRequestRef.current !== requestId) return;
        setPageState({
          key: pageKey,
          records: [],
          nextCursor: null,
          hasMore: false,
          loading: false,
          error: formatErrorMessage(error, 'Không tải được kiến thức.'),
        });
      });

    return () => { pageRequestRef.current += 1; };
  }, [pageKey, buildPageRequest, onLoadPage, pageRevision]);

  const loadMore = async () => {
    if (!onLoadPage || !pageHasMore || pageLoading || !pageCursor) return;
    const requestId = pageRequestRef.current;
    setPageState((current) => current.key === pageKey
      ? { ...current, loading: true, error: '' }
      : current);
    try {
      const page = await onLoadPage(buildPageRequest(pageCursor));
      if (pageRequestRef.current !== requestId) return;
      setPageState((current) => {
        if (current.key !== pageKey) return current;
        const knownIds = new Set(current.records.map((item) => item.id));
        return {
          ...current,
          records: [...current.records, ...(page.records || []).filter((item) => !knownIds.has(item.id))],
          nextCursor: page.nextCursor || null,
          hasMore: Boolean(page.hasMore),
          loading: false,
          error: '',
        };
      });
    } catch (error) {
      if (pageRequestRef.current !== requestId) return;
      setPageState((current) => current.key === pageKey
        ? {
          ...current,
          loading: false,
          error: formatErrorMessage(error, 'Không tải thêm được kiến thức.'),
        }
        : current);
    }
  };

  const filtered = useMemo(() => {
    if (onLoadPage) return pageRecords;

    const normalizedQuery = normalizeSearchText(query);
    return learned.filter((item) => {
      if (!matchesSourceFilter(item, sourceFilter)) return false;
      if (categoryFilter !== 'all' && !matchesRecordCategory(item, categoryFilter)) return false;
      if (!normalizedQuery) return true;
      const searchableText = [
        item.question,
        item.answer,
        ...(Array.isArray(item.keywords) ? item.keywords : []),
      ].join(' ');
      return normalizeSearchText(searchableText).includes(normalizedQuery);
    });
  }, [learned, query, sourceFilter, categoryFilter, onLoadPage, pageRecords]);

  const availableCategories = useMemo(() => {
    const categories = new Set(BASE_CATEGORIES);
    for (const item of pageRecords) categories.add(getRecordCategory(item));
    for (const item of learned) categories.add(getRecordCategory(item));
    if (categoryFilter !== 'all') categories.add(categoryFilter);
    return [...categories];
  }, [pageRecords, learned, categoryFilter]);

  const hasActiveFilter = Boolean(query.trim()) || sourceFilter !== 'learned' || categoryFilter !== 'all';

  const previewKeywords = useMemo(
    () => normalizeRecordKeywords([], { fallbackText: question }),
    [question],
  );

  const startEdit = (item) => {
    setEditing(item.id);
    setQuestion(item.question);
    setAnswer(item.answer);
  };

  const refreshActivePage = () => {
    if (onLoadPage) setPageRevision((revision) => revision + 1);
  };

  const saveEdit = async () => {
    if (!question.trim() || !answer.trim()) return;

    const saved = await onEdit(editing, {
      question: question.trim(),
      answer: answer.trim(),
    });

    if (saved === false) return;
    setEditing(null);
    refreshActivePage();
  };

  const deleteItem = async (id) => {
    if (window.confirm('Xóa kiến thức này?')) {
      await onDelete(id);
      refreshActivePage();
    }
  };

  const clearAll = async () => {
    if (window.confirm('Xóa toàn bộ kiến thức đã học và câu hỏi chưa biết? Lịch sử học được giữ lại để có thể xem và khôi phục.')) {
      await onClearAll();
      refreshActivePage();
    }
  };

  const removeEmbeddingModel = async () => {
    if (window.confirm('Gỡ mô hình embedding và chỉ mục vector pretrained? Kiến thức của bạn vẫn được giữ nguyên.')) {
      await onRemoveEmbeddingModel?.();
    }
  };

  const toggleVersions = async (recordId) => {
    if (versionRecords[recordId]) {
      setVersionRecords((current) => ({ ...current, [recordId]: null }));
      return;
    }
    if (!onLoadVersions) return;
    setVersionLoading((current) => ({ ...current, [recordId]: true }));
    setVersionErrors((current) => ({ ...current, [recordId]: '' }));
    try {
      const versions = await onLoadVersions(recordId);
      setVersionRecords((current) => ({ ...current, [recordId]: versions }));
    } catch (error) {
      setVersionErrors((current) => ({
        ...current,
        [recordId]: formatErrorMessage(error, 'Không tải được lịch sử phiên bản.'),
      }));
    } finally {
      setVersionLoading((current) => ({ ...current, [recordId]: false }));
    }
  };

  useEffect(() => {
    if (!onCancelExport) return undefined;
    const handleKeyDown = (event) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        onCancelExport();
      }
    };
    document.addEventListener('keydown', handleKeyDown);
    return () => document.removeEventListener('keydown', handleKeyDown);
  }, [onCancelExport]);

  return (
    <section
      className="demi-learning-overlay fixed inset-0 z-[60] flex items-stretch justify-end"
      role="dialog"
      aria-modal="true"
      aria-label="Quản lý kiến thức học được"
      onClick={(event) => {
        if (event.target === event.currentTarget) onCancelExport?.();
      }}
    >
      <div className="demi-learning-panel flex h-full w-full max-w-2xl flex-col overflow-hidden shadow-2xl">
        <header className="flex shrink-0 items-center justify-between border-b border-[var(--border)] bg-[var(--surface-panel)] px-4 py-3 sm:px-6 sm:py-4">
          <div>
            <h2 className="font-display text-lg font-bold tracking-tight text-[var(--text-primary)]">
              Quản lý học tập
            </h2>
            <p className="text-xs text-[var(--text-muted)]">
              Kho kiến thức, mô hình AI và sao lưu cục bộ trên thiết bị
            </p>
          </div>
          <button
            type="button"
            onClick={onCancelExport}
            aria-label="Đóng"
            className="inline-flex h-9 w-9 items-center justify-center rounded-lg border border-[var(--border)] bg-[var(--surface-raised)] text-[var(--text-secondary)] transition-colors hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent)]"
          >
            <X size={18} />
          </button>
        </header>

        <nav
          aria-label="Các mục quản lý học tập"
          className="flex gap-1.5 overflow-x-auto border-b border-[var(--border)] bg-[var(--surface-panel)]/45 px-3 py-2.5 [scrollbar-width:none] sm:px-5 [&::-webkit-scrollbar]:hidden"
        >
          {TABS.map(({ id, label, Icon }) => (
            <button
              key={id}
              type="button"
              aria-current={tab === id ? 'page' : undefined}
              onClick={() => {
                setTab(id);
                setEditing(null);
              }}
              className={
                'flex min-h-10 min-w-[4.5rem] shrink-0 flex-1 items-center justify-center gap-1.5 whitespace-nowrap rounded-lg px-2.5 py-2 text-xs font-semibold transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent)] sm:px-3 sm:text-sm ' +
                (tab === id
                  ? 'border border-[var(--accent-border)] bg-[var(--accent-soft)] text-[var(--text-primary)]'
                  : 'border border-transparent text-[var(--text-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)]')
              }
            >
              <Icon size={15} className="shrink-0" />
              <span>{label}</span>
              <span className="font-mono-num shrink-0 text-[11px] opacity-75">
                {id === 'knowledge'
                  ? (learnedTotal ?? learned.length)
                  : id === 'review'
                    ? reviewProposals.length
                  : id === 'unknown'
                    ? unknown.length
                    : history.length}
              </span>
            </button>
          ))}
        </nav>

        <div className="chat-scroll min-h-0 flex-1 overflow-y-auto p-4 pb-[max(1rem,env(safe-area-inset-bottom))] sm:p-6">
          {tab === 'knowledge' && (
            <>
              <section className="mb-4 rounded-xl border border-[var(--accent-border)] bg-[var(--accent-soft)] p-4" aria-label="Quản lý mô hình AI sinh văn bản">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="min-w-[min(100%,15rem)] flex-1">
                    <h3 className="flex items-center gap-2 text-sm font-semibold text-[var(--text-primary)]">
                      <span>Mô hình AI hội thoại</span>
                      {(llmState.status === 'loading' || llmState.status === 'generating') && (
                        <Loader2 size={14} className="animate-spin text-[var(--accent-light)]" aria-hidden="true" />
                      )}
                    </h3>
                    <p className="mt-1 text-xs text-[var(--text-secondary)]">{LLM_MODEL_CATALOG[0].label} · sinh câu trả lời · WebGPU hoặc WASM</p>
                  </div>
                  <div className="flex flex-wrap gap-2">
                    {llmState.status === 'loaded' || llmState.status === 'generating' ? (
                      <button type="button" onClick={onUnloadLLM} disabled={llmState.status === 'generating'} className="rounded-lg border border-[var(--accent-border)] bg-[var(--surface-panel)] px-3 py-2 text-xs font-semibold text-[var(--text-primary)] transition-colors hover:bg-[var(--surface-hover)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent)] disabled:opacity-50">Giải phóng RAM</button>
                    ) : (
                      <button type="button" onClick={onLoadLLM} disabled={!onLoadLLM || ['loading', 'removing'].includes(llmState.status)} className="rounded-lg bg-[var(--accent-strong)] px-3 py-2 text-xs font-semibold text-white transition-colors hover:bg-[var(--accent)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent)] disabled:cursor-not-allowed disabled:opacity-50">{llmState.status === 'loading' ? 'Đang nạp…' : 'Nạp mô hình AI'}</button>
                    )}
                    <button type="button" onClick={() => { if (window.confirm('Xóa mô hình Qwen2.5-0.5B-Instruct khỏi trình duyệt? Mô hình tìm kiếm và kho kiến thức sẽ được giữ nguyên.')) onRemoveLLM?.(); }} disabled={!onRemoveLLM || ['loading', 'generating', 'removing'].includes(llmState.status)} className="rounded-lg border border-[var(--danger-border)] bg-[var(--surface-panel)] px-3 py-2 text-xs font-semibold text-[var(--danger)] transition-colors hover:bg-[var(--danger-soft)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--danger)] disabled:cursor-not-allowed disabled:opacity-50">Xóa mô hình Qwen2.5-0.5B-Instruct</button>
                  </div>
                </div>
                <p className="mt-2.5 text-xs leading-relaxed text-[var(--text-muted)]">{LLM_MODEL_CATALOG[0].description} Model chỉ được nạp khi bạn yêu cầu. Xóa mô hình không xóa kho kiến thức hay mô hình tìm kiếm.</p>
                <div className="mt-2.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-[var(--text-secondary)]">
                  <span>Trạng thái: {({ 'not-loaded': 'Chưa nạp', loading: 'Đang nạp', loaded: 'Sẵn sàng', generating: 'Đang trả lời', removing: 'Đang xóa', error: 'Có lỗi' })[llmState.status] || llmState.status}</span>
                  {llmState.device && <span>Backend: {llmState.device === 'webgpu' ? 'WebGPU' : 'WASM'}</span>}
                  {llmState.dtype && <span>Định dạng: {llmState.dtype}</span>}
                  {llmState.cached !== null && <span>{llmState.cached ? 'Nguồn: cache trình duyệt' : 'Nguồn: tải mới'}</span>}
                </div>
                {llmState.progress && (
                  <div className="mt-3">
                    <div className="mb-1 flex justify-between text-xs text-[var(--text-secondary)]">
                      <span>{llmState.progress.status || 'Đang xử lý model'}</span>
                      <span className="font-mono-num">{Number.isFinite(llmState.progress.progress) ? Math.round(llmState.progress.progress) + '%' : '…'}</span>
                    </div>
                    {Number.isFinite(llmState.progress.progress) && (
                      <ProgressBar value={llmState.progress.progress} fillClassName="bg-[var(--accent)] transition-all duration-200" />
                    )}
                  </div>
                )}
                {llmState.error && <p role="alert" className="mt-2 text-xs text-[var(--danger)]">{llmState.error}</p>}
              </section>
              <div className="mb-4 rounded-xl border border-[var(--accent-alt-border)] bg-[var(--accent-alt-soft)] p-4">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="min-w-[min(100%,15rem)] flex-1">
                    <h3 className="flex items-center gap-2 text-sm font-semibold text-[var(--text-primary)]">
                      <span>Mô hình tìm kiếm ngữ nghĩa</span>
                      {['downloading', 'indexing'].includes(embeddingState.status) && (
                        <Loader2 size={14} className="animate-spin text-[var(--accent-alt)]" aria-hidden="true" />
                      )}
                    </h3>
                    <p className="mt-1 text-xs text-[var(--text-secondary)]">
                      Granite Multilingual R2 · ONNX INT8 · 384 chiều · tải khoảng 98 MB
                    </p>
                  </div>
                  <div className="flex flex-wrap gap-2">
                    <button
                      type="button"
                      onClick={onInstallEmbeddingModel}
                      disabled={!onInstallEmbeddingModel || ['downloading', 'indexing', 'removing'].includes(embeddingState.status)}
                      className="rounded-lg bg-[var(--accent-alt-strong)] px-3 py-2 text-xs font-semibold text-white transition-colors hover:bg-[var(--accent-alt)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent-alt)] disabled:cursor-not-allowed disabled:opacity-50"
                    >
                      {embeddingState.status === 'ready'
                        ? 'Cập nhật / lập lại chỉ mục'
                        : embeddingState.status === 'downloading'
                          ? 'Đang tải mô hình…'
                          : embeddingState.status === 'indexing'
                            ? 'Đang tạo chỉ mục…'
                            : embeddingState.status === 'removing'
                              ? 'Đang gỡ mô hình…'
                              : 'Tải và cài mô hình'}
                    </button>
                    {['ready', 'error'].includes(embeddingState.status) && (
                      <button
                        type="button"
                        onClick={removeEmbeddingModel}
                        disabled={!onRemoveEmbeddingModel}
                        className="flex items-center gap-1 rounded-lg border border-[var(--danger-border)] bg-[var(--surface-panel)] px-3 py-2 text-xs font-semibold text-[var(--danger)] transition-colors hover:bg-[var(--danger-soft)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--danger)] disabled:cursor-not-allowed disabled:opacity-50"
                      >
                        <Trash2 size={14} />
                        Gỡ mô hình
                      </button>
                    )}
                  </div>
                </div>
                {embeddingState.progress?.stage === 'download' && Number.isFinite(embeddingState.progress.progress) && (
                  <div className="mt-3">
                    <div className="mb-1 flex justify-between text-xs text-[var(--text-secondary)]">
                      <span>Đang tải tài nguyên mô hình</span>
                      <span className="font-mono-num">{Math.round(embeddingState.progress.progress)}%</span>
                    </div>
                    <ProgressBar value={embeddingState.progress.progress} fillClassName="bg-[var(--accent-alt)]" />
                  </div>
                )}
                {embeddingState.progress?.stage === 'index' && (
                  <p className="font-mono-num mt-2 text-xs text-[var(--text-secondary)]">
                    Đã lập chỉ mục {formatLocaleCount(embeddingState.progress?.processed)} / {formatLocaleCount(embeddingState.progress?.total)} bản ghi
                  </p>
                )}
                {embeddingState.progress?.stage === 'remove-index' && (
                  <p className="font-mono-num mt-2 text-xs text-[var(--text-secondary)]">
                    Đang gỡ chỉ mục {formatLocaleCount(embeddingState.progress?.processed)} / {formatLocaleCount(embeddingState.progress?.total)} bản ghi
                  </p>
                )}
                {embeddingState.status === 'ready' && (
                  <p className="mt-2 text-xs text-[var(--success)]">
                    Đã lưu mô hình trong cache trình duyệt và lập chỉ mục vector pretrained.
                  </p>
                )}
                {embeddingState.error && (
                  <p role="alert" className="mt-2 text-xs text-[var(--danger)]">{embeddingState.error}</p>
                )}
              </div>

              <div className="mb-4 grid grid-cols-2 gap-3 sm:grid-cols-4">
                <StatCard label="Kiến thức gốc" value={originalCount} />
                <StatCard label="Đã học" value={learnedTotal ?? learned.length} />
                <StatCard label="Câu hỏi chưa biết" value={unknown.length} />
                <StatCard label="Tổng lượt học" value={learningCount} />
              </div>

              <div className="mb-3 space-y-2.5">
                <label htmlFor="learning-knowledge-search" className="demi-learning-card flex items-center gap-2 rounded-xl border px-3 transition-colors focus-within:border-[var(--accent-border)] focus-within:ring-2 focus-within:ring-[var(--accent)]/20">
                  <Search size={16} className="text-[var(--accent-light)]" />
                  <input
                    ref={activeSearchInputRef}
                    id="learning-knowledge-search"
                    name="learningKnowledgeSearch"
                    type="search"
                    value={query}
                    onChange={(event) => setQuery(event.target.value)}
                    placeholder="Tìm câu hỏi, câu trả lời, từ khóa..."
                    aria-label="Tìm kiếm kiến thức"
                    className="h-10 min-w-0 flex-1 bg-transparent text-sm text-[var(--text-primary)] placeholder:text-[var(--text-muted)] outline-none"
                  />
                  {query && (
                    <button
                      type="button"
                      onClick={() => setQuery('')}
                      aria-label="Xóa từ khóa tìm kiếm"
                      className="rounded p-1 text-[var(--text-muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)]"
                    >
                      <X size={14} />
                    </button>
                  )}
                </label>

                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap gap-1" role="group" aria-label="Lọc theo nguồn kiến thức">
                    {SOURCE_FILTER_OPTIONS.map((option) => (
                      <button
                        key={option.id}
                        type="button"
                        aria-pressed={sourceFilter === option.id}
                        onClick={() => {
                          setSourceFilter(option.id);
                          setEditing(null);
                        }}
                        className={
                          'rounded-lg border px-2.5 py-1 text-xs font-medium transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent)] ' +
                          (sourceFilter === option.id
                            ? 'border-[var(--accent-border)] bg-[var(--accent-soft)] text-[var(--text-primary)]'
                            : 'border-[var(--border)] bg-[var(--surface-raised)]/50 text-[var(--text-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)]')
                        }
                      >
                        {option.label}
                      </button>
                    ))}
                  </div>

                  <div className="flex items-center gap-2">
                    <select
                      id="learning-category-filter"
                      name="learningCategoryFilter"
                      aria-label="Lọc theo danh mục"
                      value={categoryFilter}
                      onChange={(event) => {
                        setCategoryFilter(event.target.value);
                        setEditing(null);
                      }}
                      className="h-8 rounded-lg border border-[var(--border-strong)] bg-[var(--surface-main)] px-2.5 text-xs text-[var(--text-primary)] focus:border-[var(--accent)] focus:outline-none"
                    >
                      <option value="all">Tất cả danh mục</option>
                      {availableCategories.map((categoryId) => (
                        <option key={categoryId} value={categoryId}>
                          {formatCategoryLabel(categoryId)}
                        </option>
                      ))}
                    </select>
                    {hasActiveFilter && (
                      <button
                        type="button"
                        onClick={() => {
                          setQuery('');
                          setSourceFilter('learned');
                          setCategoryFilter('all');
                        }}
                        className="rounded-lg border border-[var(--border)] px-2 py-1 text-xs text-[var(--text-muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)]"
                      >
                        Đặt lại
                      </button>
                    )}
                  </div>
                </div>
              </div>

              {pageError && <p role="alert" className="mb-3 rounded-lg border border-[var(--danger-border)] bg-[var(--danger-soft)] p-3 text-sm text-[var(--danger)]">{pageError}</p>}
              {pageLoading && filtered.length === 0 ? (
                <EmptyState>Đang tải kiến thức...</EmptyState>
              ) : filtered.length === 0 ? (
                <EmptyState>Chưa có kiến thức phù hợp.</EmptyState>
              ) : (
                <div className="space-y-3">
                  {filtered.map((item) => {
                    const editable = isRecordEditable(item);
                    const categoryLabel = formatCategoryLabel(getRecordCategory(item));
                    const sourceLabel = formatSourceLabel(item.source);
                    const versions = versionRecords[item.id];
                    const activeVersionContent = versions?.find((v) => v.status === 'active')?.content || {
                      question: item.question,
                      answer: item.answer,
                    };
                    const editValidationError = editing === item.id
                      ? (!question.trim() ? 'Câu hỏi không được để trống.' : !answer.trim() ? 'Câu trả lời không được để trống.' : '')
                      : '';

                    return (
                    <article
                      key={item.id}
                      className="demi-learning-card rounded-xl border p-4"
                    >
                      <div className="flex items-start justify-between gap-3">
                        <div className="min-w-0">
                          <h3 className="font-semibold text-[var(--text-primary)]">
                            {getRecordDisplayQuestion(item)}
                          </h3>
                          <p className="mt-2 whitespace-pre-wrap text-sm text-[var(--text-secondary)]">
                            {item.answer}
                          </p>
                          <p className="mt-2 break-words text-[11px] text-[var(--text-muted)]">
                            {sourceLabel} · {categoryLabel}
                            {(item.keywords || []).length > 0 ? ` · ${(item.keywords || []).join(', ')}` : ''}
                            {` · ${item.status || 'approved'}`}
                            {item.source === 'user_learning' ? ' · Người dùng dạy' : ''}
                          </p>
                        </div>

                        {editable && (
                          <div className="flex shrink-0 gap-1">
                            <button
                              type="button"
                              onClick={() => startEdit(item)}
                              title="Sửa"
                              aria-label={`Sửa: ${item.question}`}
                              className="rounded-lg p-2 text-[var(--accent)] transition-colors hover:bg-[var(--accent-soft)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent)]"
                            >
                              <Pencil size={16} />
                            </button>
                            <button
                              type="button"
                              onClick={() => deleteItem(item.id)}
                              title="Xóa"
                              aria-label={`Xóa: ${item.question}`}
                              className="rounded-lg p-2 text-[var(--danger)] transition-colors hover:bg-[var(--danger-soft)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--danger)]"
                            >
                              <Trash2 size={16} />
                            </button>
                          </div>
                        )}
                      </div>

                      {editing === item.id && (
                        <div className="mt-3 space-y-2.5 border-t border-[var(--border)] pt-3">
                          <div className="flex items-center justify-between text-xs text-[var(--text-muted)]">
                            <span className="font-semibold text-[var(--text-secondary)]">Chỉnh sửa kiến thức</span>
                            <button
                              type="button"
                              onClick={() => setShowEditPreview((prev) => !prev)}
                              aria-expanded={showEditPreview}
                              className="inline-flex items-center gap-1 rounded px-2 py-0.5 text-xs font-medium text-[var(--accent-light)] hover:bg-[var(--accent-soft)]"
                            >
                              <Eye size={13} />
                              <span>{showEditPreview ? 'Ẩn xem trước' : 'Xem trước trực tiếp'}</span>
                            </button>
                          </div>
                          <label htmlFor="learning-edit-question" className="block">
                            <span className="sr-only">Câu hỏi</span>
                            <input
                              id="learning-edit-question"
                              name="learningEditQuestion"
                              type="text"
                              value={question}
                              onChange={(event) => setQuestion(event.target.value)}
                              aria-label="Câu hỏi"
                              maxLength={500}
                              className="w-full rounded-lg border border-[var(--border-strong)] bg-[var(--surface-main)] px-3 py-2 text-sm text-[var(--text-primary)] focus:border-[var(--accent)] focus:outline-none focus:ring-2 focus:ring-[var(--accent)]/20"
                            />
                            <span className="font-mono-num mt-1 block text-right text-[11px] text-[var(--text-muted)]">
                              {question.trim().length}/500 ký tự
                            </span>
                          </label>
                          <label htmlFor="learning-edit-answer" className="block">
                            <span className="sr-only">Câu trả lời</span>
                            <textarea
                              id="learning-edit-answer"
                              name="learningEditAnswer"
                              value={answer}
                              onChange={(event) => setAnswer(event.target.value)}
                              aria-label="Câu trả lời"
                              maxLength={10000}
                              rows={4}
                              className="w-full rounded-lg border border-[var(--border-strong)] bg-[var(--surface-main)] px-3 py-2 text-sm text-[var(--text-primary)] focus:border-[var(--accent)] focus:outline-none focus:ring-2 focus:ring-[var(--accent)]/20"
                            />
                            <span className="font-mono-num mt-1 block text-right text-[11px] text-[var(--text-muted)]">
                              {answer.trim().length}/10.000 ký tự
                            </span>
                          </label>
                          {showEditPreview && (
                            <div
                              role="region"
                              aria-label="Xem trước bản ghi đang sửa"
                              className="rounded-lg border border-[var(--accent-border)] bg-[var(--surface-raised)] p-3 text-xs"
                            >
                              <p className="font-semibold text-[var(--accent-light)]">Xem trước hiển thị</p>
                              <p className="mt-1.5 text-sm font-semibold text-[var(--text-primary)]">
                                {question.trim() || '(Chưa có câu hỏi)'}
                              </p>
                              <p className="mt-1 whitespace-pre-wrap text-sm text-[var(--text-secondary)]">
                                {answer.trim() || '(Chưa có câu trả lời)'}
                              </p>
                              {previewKeywords.length > 0 && (
                                <p className="mt-2 text-[11px] text-[var(--text-muted)]">
                                  Từ khóa gợi ý: {previewKeywords.join(' · ')}
                                </p>
                              )}
                            </div>
                          )}
                          {editValidationError && (
                            <p className="text-xs text-[var(--warning)]">{editValidationError}</p>
                          )}
                          <div className="flex justify-end gap-2">
                            <button
                              type="button"
                              onClick={() => setEditing(null)}
                              className="rounded-lg border border-[var(--border)] px-3 py-2 text-sm text-[var(--text-secondary)] hover:bg-[var(--surface-hover)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent)]"
                            >
                              Hủy
                            </button>
                            <button
                              type="button"
                              onClick={saveEdit}
                              disabled={Boolean(editValidationError)}
                              className="rounded-lg bg-[var(--accent-strong)] px-3 py-2 text-sm font-semibold text-white hover:bg-[var(--accent)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent)] disabled:cursor-not-allowed disabled:opacity-50"
                            >
                              Lưu thay đổi
                            </button>
                          </div>
                        </div>
                      )}
                      {editable && (
                        <div className="mt-3 border-t border-[var(--border)] pt-3">
                          <button
                            type="button"
                            onClick={() => toggleVersions(item.id)}
                            disabled={!onLoadVersions || versionLoading[item.id]}
                            className="rounded-lg border border-[var(--border)] bg-[var(--surface-raised)] px-3 py-1.5 text-xs font-semibold text-[var(--text-secondary)] transition-colors hover:bg-[var(--surface-hover)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent)] disabled:opacity-50"
                          >
                            {versionLoading[item.id]
                              ? 'Đang tải phiên bản…'
                              : versions
                                ? 'Ẩn lịch sử phiên bản'
                                : 'Lịch sử phiên bản'}
                          </button>
                          {versionErrors[item.id] && <p role="alert" className="mt-2 text-xs text-[var(--danger)]">{versionErrors[item.id]}</p>}
                          {versions && (
                            <ol className="mt-3 space-y-2">
                              {versions.map((version) => {
                                const isActive = version.status === 'active';
                                const hasAnswerChange = !isActive &&
                                  (version.content.answer || '') !== (activeVersionContent.answer || '');
                                const unifiedAnswerDiff = hasAnswerChange
                                  ? buildUnifiedDiffSegments(version.content.answer || '', activeVersionContent.answer || '')
                                  : null;
                                return (
                                <li key={version.versionId} className="rounded-lg border border-[var(--border)] bg-[var(--surface-raised)] p-3">
                                  <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                                    <span className="font-semibold text-[var(--text-secondary)]">
                                      {isActive ? 'Phiên bản hiện hành' : 'Phiên bản cũ'}
                                    </span>
                                    <time className="font-mono-num text-[var(--text-muted)]">{formatDate(version.createdAt)}</time>
                                  </div>
                                  <p className="mt-2 text-sm font-medium text-[var(--text-primary)]">{version.content.question}</p>
                                  <p className="mt-1 whitespace-pre-wrap text-sm text-[var(--text-secondary)]">{version.content.answer}</p>
                                  {unifiedAnswerDiff && (
                                    <div className="mt-2 rounded-md border border-[var(--border)] bg-[var(--surface-main)]/65 px-2.5 py-1.5 text-xs text-[var(--text-secondary)]">
                                      <span className="font-semibold text-[var(--text-muted)]">Thay đổi so với hiện hành: </span>
                                      <DiffTextSegments segments={unifiedAnswerDiff} mode="unified" />
                                    </div>
                                  )}
                                  {!isActive && onRestoreVersion && (
                                    <button
                                      type="button"
                                      onClick={async () => {
                                        if (window.confirm('Khôi phục nội dung này thành một phiên bản mới? Các phiên bản hiện có vẫn được giữ lại.')) {
                                          const restored = await onRestoreVersion(version);
                                          if (restored) {
                                            const nextVersions = await onLoadVersions(item.id);
                                            setVersionRecords((current) => ({ ...current, [item.id]: nextVersions }));
                                            refreshActivePage();
                                          }
                                        }
                                      }}
                                      className="mt-2 rounded-lg border border-[var(--accent-border)] bg-[var(--accent-soft)] px-3 py-1.5 text-xs font-semibold text-[var(--text-primary)] hover:brightness-110 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent)]"
                                    >
                                      Khôi phục phiên bản này
                                    </button>
                                  )}
                                </li>
                                );
                              })}
                            </ol>
                          )}
                        </div>
                      )}
                    </article>
                    );
                  })}
                </div>
              )}
              {onLoadPage && pageHasMore && (
                <div className="mt-4 flex justify-center">
                  <button type="button" onClick={loadMore} disabled={pageLoading} className="rounded-lg border border-[var(--border)] bg-[var(--surface-panel)] px-4 py-2 text-sm font-semibold text-[var(--text-secondary)] hover:bg-[var(--surface-hover)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent)] disabled:opacity-50">
                    {pageLoading ? 'Đang tải...' : 'Tải thêm kiến thức'}
                  </button>
                </div>
              )}

              <div className="mt-5 flex flex-wrap gap-2">
                <button
                  type="button"
                  onClick={onExport}
                  disabled={Boolean(exportProgress?.active || backupProgress?.active)}
                  className="inline-flex items-center gap-2 rounded-lg bg-[var(--accent-strong)] px-4 py-2.5 text-sm font-semibold text-white transition-colors hover:bg-[var(--accent)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent)] disabled:cursor-not-allowed disabled:opacity-60"
                >
                  <Download size={16} />
                  {exportProgress?.active ? 'Đang xuất JSON...' : 'Export JSON'}
                </button>
                <button type="button" onClick={onExportBackup} disabled={Boolean(backupProgress?.active)} className="inline-flex items-center gap-2 rounded-lg border border-[var(--accent-border)] bg-[var(--accent-soft)] px-4 py-2.5 text-sm font-semibold text-[var(--text-primary)] transition-colors hover:brightness-110 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent)] disabled:opacity-60">Export Backup</button>
                <button type="button" onClick={onImportBackup} disabled={Boolean(backupProgress?.active)} className="inline-flex items-center gap-2 rounded-lg border border-[var(--accent-border)] bg-[var(--surface-panel)] px-4 py-2.5 text-sm font-semibold text-[var(--text-secondary)] transition-colors hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent)] disabled:opacity-60">Import Backup</button>
                <button type="button" onClick={onExportStreamingBackup} disabled={Boolean(backupProgress?.active)} className="inline-flex items-center gap-2 rounded-lg border border-[var(--success-border)] bg-[var(--success-soft)] px-4 py-2.5 text-sm font-semibold text-[var(--success)] transition-colors hover:brightness-110 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--success)] disabled:opacity-60">Export Streaming</button>
                <button type="button" onClick={onImportStreamingBackup} disabled={Boolean(backupProgress?.active)} className="inline-flex items-center gap-2 rounded-lg border border-[var(--success-border)] bg-[var(--surface-panel)] px-4 py-2.5 text-sm font-semibold text-[var(--success)] transition-colors hover:bg-[var(--success-soft)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--success)] disabled:opacity-60">Import Streaming</button>
                <button
                  type="button"
                  onClick={clearAll}
                  className="inline-flex items-center gap-2 rounded-lg border border-[var(--danger-border)] bg-[var(--surface-panel)] px-4 py-2.5 text-sm font-semibold text-[var(--danger)] transition-colors hover:bg-[var(--danger-soft)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--danger)]"
                >
                  <Trash2 size={16} />
                  Xóa toàn bộ
                </button>
              </div>

              {backupNotice && (
                <section
                  role="status"
                  aria-live="polite"
                  aria-label="Thông báo cảnh báo backup"
                  className="mt-4 flex items-start gap-2.5 rounded-xl border border-[var(--warning-border)] bg-[var(--warning-soft)] px-3.5 py-3 text-xs text-[var(--text-primary)]"
                >
                  <AlertTriangle size={16} className="mt-0.5 shrink-0 text-[var(--warning)]" aria-hidden="true" />
                  <div className="min-w-0 flex-1">
                    <p className="font-semibold text-[var(--warning)]">
                      {backupNotice.title || 'Lưu ý nhẹ khi xuất backup'}
                    </p>
                    <p className="mt-0.5 leading-relaxed text-[var(--text-secondary)]">
                      {backupNotice.message}
                    </p>
                  </div>
                  {onDismissBackupNotice && (
                    <button
                      type="button"
                      onClick={onDismissBackupNotice}
                      aria-label="Đóng thông báo backup"
                      className="rounded p-1 text-[var(--text-muted)] transition-colors hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent)]"
                    >
                      <X size={14} />
                    </button>
                  )}
                </section>
              )}
            </>
          )}

          {tab === 'review' && (
            <div className="space-y-3">
              {reviewProposals.length ? reviewProposals.map((proposal) => {
                const questionChanged = (proposal.originalRecord.question || '') !== (proposal.proposedRecord.question || '');
                const answerChanged = (proposal.originalRecord.answer || '') !== (proposal.proposedRecord.answer || '');
                const unifiedQuestionDiff = questionChanged
                  ? buildUnifiedDiffSegments(proposal.originalRecord.question || '', proposal.proposedRecord.question || '')
                  : null;
                const unifiedAnswerDiff = answerChanged
                  ? buildUnifiedDiffSegments(proposal.originalRecord.answer || '', proposal.proposedRecord.answer || '')
                  : null;
                const similarityPercent = Number.isFinite(proposal.similarity)
                  ? Math.round(proposal.similarity * 100)
                  : null;
                return (
                <article key={proposal.proposalId} className="demi-learning-card rounded-xl border p-4">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <h3 className="font-semibold text-[var(--text-primary)]">Đề xuất cập nhật knowledge</h3>
                    <span className="font-mono-num text-xs text-[var(--text-muted)]">{formatDate(proposal.createdAt)}</span>
                  </div>
                  <div className="mt-1.5 flex items-center gap-3">
                    <p className="font-mono-num text-xs text-[var(--text-muted)]">
                      Mức tương đồng: {similarityPercent !== null ? `${similarityPercent}%` : 'chưa xác định'}
                    </p>
                    {similarityPercent !== null && (
                      <div className="h-1.5 w-24 overflow-hidden rounded-full bg-[var(--surface-panel)]">
                        <div className="h-full rounded-full bg-[var(--warning)]" style={{ width: `${similarityPercent}%` }} />
                      </div>
                    )}
                  </div>
                  <div className="mt-3 grid gap-3 sm:grid-cols-2">
                    <section className="rounded-lg border border-[var(--border)] bg-[var(--surface-raised)] p-3">
                      <h4 className="text-xs font-semibold text-[var(--text-muted)]">Đang lưu</h4>
                      <p className="mt-2 text-sm font-semibold text-[var(--text-primary)]">{proposal.originalRecord.question}</p>
                      <p className="mt-1 whitespace-pre-wrap text-sm text-[var(--text-secondary)]">{proposal.originalRecord.answer}</p>
                    </section>
                    <section className="rounded-lg border border-[var(--warning-border)] bg-[var(--warning-soft)] p-3">
                      <h4 className="text-xs font-semibold text-[var(--warning)]">Đề xuất</h4>
                      <p className="mt-2 text-sm font-semibold text-[var(--text-primary)]">{proposal.proposedRecord.question}</p>
                      <p className="mt-1 whitespace-pre-wrap text-sm text-[var(--text-secondary)]">{proposal.proposedRecord.answer}</p>
                    </section>
                  </div>
                  {(unifiedQuestionDiff || unifiedAnswerDiff) && (
                    <div
                      aria-label="So sánh thay đổi đề xuất"
                      className="mt-3 rounded-lg border border-[var(--border)] bg-[var(--surface-raised)] px-3 py-2 text-xs text-[var(--text-secondary)]"
                    >
                      <p className="font-semibold text-[var(--text-muted)]">So sánh thay đổi</p>
                      {unifiedQuestionDiff && (
                        <p className="mt-1 font-medium text-[var(--text-primary)]">
                          <DiffTextSegments segments={unifiedQuestionDiff} mode="unified" />
                        </p>
                      )}
                      {unifiedAnswerDiff && (
                        <p className="mt-1 whitespace-pre-wrap">
                          <DiffTextSegments segments={unifiedAnswerDiff} mode="unified" />
                        </p>
                      )}
                    </div>
                  )}
                  <div className="mt-3 flex justify-end gap-2">
                    <button
                      type="button"
                      onClick={() => onResolveReview?.(proposal.proposalId, 'reject')}
                      className="rounded-lg border border-[var(--border)] px-3 py-2 text-xs font-semibold text-[var(--text-secondary)] hover:bg-[var(--surface-hover)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent)]"
                    >
                      Từ chối
                    </button>
                    <button
                      type="button"
                      onClick={async () => {
                        const resolved = await onResolveReview?.(proposal.proposalId, 'accept');
                        if (resolved) refreshActivePage();
                      }}
                      className="inline-flex items-center gap-1 rounded-lg bg-[var(--accent-strong)] px-3 py-2 text-xs font-semibold text-white hover:bg-[var(--accent)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent)]"
                    >
                      <Check size={14} />
                      Chấp thuận phiên bản mới
                    </button>
                  </div>
                </article>
                );
              }) : <EmptyState>Không có đề xuất nào đang chờ rà soát.</EmptyState>}
            </div>
          )}

          {tab === 'unknown' && (
            <div className="space-y-3">
              {unknown.length ? (
                unknown.map((item) => (
                  <article
                    key={getLegacyItemKey(item, 'unknown')}
                    className="demi-learning-card rounded-xl border p-4"
                  >
                    <p className="font-medium text-[var(--text-primary)]">{item.question}</p>
                    <p className="font-mono-num mt-1 text-xs text-[var(--text-muted)]">
                      {formatDate(item.createdAt)}
                    </p>
                  </article>
                ))
              ) : (
                <EmptyState>Chưa ghi nhận câu hỏi chưa biết.</EmptyState>
              )}
            </div>
          )}

          {tab === 'history' && (
            <div className="space-y-3">
              {history.length > 0 && (
                <div className="flex justify-end">
                  <button
                    type="button"
                    onClick={() => {
                      if (window.confirm('Xóa toàn bộ lịch sử học? Kiến thức đã học và câu hỏi chưa biết sẽ không bị ảnh hưởng.')) {
                        onClearHistory?.();
                      }
                    }}
                    className="inline-flex items-center gap-2 rounded-lg border border-[var(--danger-border)] bg-[var(--surface-panel)] px-3 py-2 text-xs font-semibold text-[var(--danger)] hover:bg-[var(--danger-soft)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--danger)]"
                  >
                    <Trash2 size={14} />
                    Xóa toàn bộ lịch sử
                  </button>
                </div>
              )}
              {history.length ? (
                history.map((item, index) => (
                  <article
                    key={getLegacyItemKey(item, 'history')}
                    className="demi-learning-card rounded-xl border p-4"
                  >
                    <div className="flex items-center justify-between gap-3">
                      <div className="flex items-center gap-2 text-xs font-semibold text-[var(--accent)]">
                        <Clock3 size={14} />
                        {historyActionLabel(item.action)}
                      </div>
                      <button
                        type="button"
                        aria-label={`Xóa lịch sử: ${item.question || item.id || index + 1}`}
                        onClick={() => {
                          if (window.confirm('Xóa mục lịch sử này? Dữ liệu kiến thức hiện tại không bị ảnh hưởng.')) {
                            onDeleteHistoryEntry?.(index);
                          }
                        }}
                        className="rounded-lg p-1.5 text-[var(--danger)] hover:bg-[var(--danger-soft)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--danger)]"
                        title="Xóa mục lịch sử"
                      >
                        <Trash2 size={15} />
                      </button>
                    </div>
                    <p className="mt-1 text-sm text-[var(--text-primary)]">
                      {item.question || item.id || 'Thay đổi dữ liệu'}
                    </p>
                    <p className="font-mono-num mt-1 text-xs text-[var(--text-muted)]">
                      {formatDate(item.at)}
                    </p>
                    {item.before && (
                      <button
                        type="button"
                        onClick={async () => {
                          if (window.confirm('Khôi phục trạng thái kiến thức trước thay đổi này?')) {
                            await onRestore(item.before);
                            refreshActivePage();
                          }
                        }}
                        className="mt-2 inline-flex items-center gap-1 rounded-lg border border-[var(--accent-border)] bg-[var(--accent-soft)] px-3 py-1.5 text-xs font-semibold text-[var(--text-primary)] hover:brightness-110 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent)]"
                      >
                        <RotateCcw size={13} />
                        Khôi phục trước thay đổi
                      </button>
                    )}
                  </article>
                ))
              ) : (
                <EmptyState>Lịch sử học đã được xóa hoặc chưa có thao tác nào.</EmptyState>
              )}
            </div>
          )}

          {(exportProgress?.active || backupProgress?.active) && (
            <ExportProgressBanner
              progress={exportProgress?.active ? exportProgress : backupProgress}
              onCancel={exportProgress?.active ? onCancelExportJob : undefined}
            />
          )}

          {pendingBackupConfirm && (
            <PendingBackupConfirmCard
              pending={pendingBackupConfirm}
              busy={Boolean(backupProgress?.active)}
              onConfirm={onConfirmPendingBackup}
              onCancel={onCancelPendingBackup}
            />
          )}

          {pendingExportConfirm && !exportReview && (
            <PendingExportConfirmCard
              pending={pendingExportConfirm}
              busy={Boolean(exportProgress?.active)}
              onConfirm={onConfirmPendingExport}
              onCancel={onCancelPendingExport}
            />
          )}

          {exportReview && (
            <ExportConflictReview
              key={exportReview.reviewSessionId || 'default'}
              review={exportReview}
              busy={Boolean(exportProgress?.active)}
              onResolve={onResolveExport}
              onCancel={onCancelExport}
            />
          )}
        </div>
      </div>
    </section>
  );
}

async function loadLearnedKnowledgeOverview() {
  const [page, total] = await Promise.all([
    getLearnedKnowledgePage({ limit: 50 }),
    getLearnedKnowledgeCount(),
  ]);
  return { records: page.records, total };
}

function getStoredLearningCount() {
  const count = Number(loadLearningSettings().learningCount);
  return Number.isSafeInteger(count) && count >= 0 ? count : 0;
}

const DERIVED_MIRROR_FIELDS = [
  'normalizedQuestion',
  'normalizedAliases',
  'vectorKeys',
  'pretrainedVector',
  'pretrainedEmbedding',
];

function toLearnedMirrorEntries(records = []) {
  return records.map((record) => stripDerivedRecordFields(record, DERIVED_MIRROR_FIELDS));
}

async function createAuthoritativeLearningSnapshot() {
  const fallback = createLearningSnapshot();
  try {
    const records = await getAllLearnedKnowledge();
    return {
      ...fallback,
      learned: toLearnedMirrorEntries(records),
    };
  } catch {
    return fallback;
  }
}

async function readAuthoritativeLearnedMirror(buildFallback) {
  try {
    return toLearnedMirrorEntries(await getAllLearnedKnowledge());
  } catch {
    return buildFallback();
  }
}

export function useLearningManagement({ appendBotReply, clearExportReview }) {
  const [learnedKnowledge, setLearnedKnowledge] = useState([]);
  const [learnedTotal, setLearnedTotal] = useState(0);
  const [reviewProposals, setReviewProposals] = useState([]);
  const [unknownQuestions, setUnknownQuestions] = useState(() => loadUnknownQuestions());
  const [learningHistory, setLearningHistory] = useState(() => loadLearningHistory());
  const [learningCount, setLearningCount] = useState(getStoredLearningCount);
  const learnedKnowledgeRef = useRef(learnedKnowledge);
  learnedKnowledgeRef.current = learnedKnowledge;

  const handleBootstrapInitialized = useCallback((result) => {
    setLearnedKnowledge(Array.isArray(result?.learnedRecords) ? result.learnedRecords : []);
    setLearnedTotal(Number(result?.learnedTotal) || 0);
    setReviewProposals(Array.isArray(result?.reviewProposals) ? result.reviewProposals : []);
  }, []);

  const handleBootstrapFailure = useCallback(() => {
    setLearnedKnowledge([]);
    setLearnedTotal(0);
  }, []);

  const refreshLearnedKnowledge = useCallback(async () => {
    const { records, total } = await loadLearnedKnowledgeOverview();
    const safeRecords = Array.isArray(records) ? records : [];
    const safeTotal = Number(total) || 0;
    setLearnedKnowledge(safeRecords);
    setLearnedTotal(safeTotal);
    return { records: safeRecords, total: safeTotal };
  }, []);

  const refreshReviewProposals = useCallback(async () => {
    const proposals = await getPendingLearnedKnowledgeReviews();
    setReviewProposals(proposals);
    return proposals;
  }, []);

  const refreshAfterFullRestore = useCallback(async () => {
    await refreshLearnedKnowledge();
    await refreshReviewProposals();
    setUnknownQuestions(loadUnknownQuestions());
    setLearningHistory(loadLearningHistory());
    setLearningCount(getStoredLearningCount());
  }, [refreshLearnedKnowledge, refreshReviewProposals]);

  const commitLearningMirrorAndHistory = useCallback(async ({ action, id, question, before, mirrorEntries }) => {
    const legacyMirrorSaved = saveLearnedKnowledge(mirrorEntries);
    await refreshLearnedKnowledge();
    const historySaved = recordLearningHistory({ action, id, question, before });
    setLearningHistory(loadLearningHistory());
    return { legacyMirrorSaved, historySaved };
  }, [refreshLearnedKnowledge]);

  const incrementPersistedLearningCount = useCallback(() => {
    const nextLearningCount = getStoredLearningCount() + 1;
    const countSaved = saveLearningSettings({
      ...loadLearningSettings(),
      learningCount: nextLearningCount,
    });
    setLearningCount(nextLearningCount);
    return countSaved;
  }, []);

  const handleLearnCommand = useCallback(async (payload) => {
    const parsed = parseLearnCommandPayload(payload);
    if (!parsed.ok) {
      appendBotReply(parsed.error);
      return;
    }

    let candidates;
    try {
      candidates = await getLearnedKnowledgeCandidates(parsed.question);
    } catch (error) {
      appendBotReply(`Không thể kiểm tra kiến thức trùng lặp: ${formatErrorMessage(error)}`);
      return;
    }
    const result = learnFromCommand(payload, candidates);

    if (!result.ok) {
      appendBotReply(result.error);
      return;
    }

    if (result.reviewRequired) {
      try {
        await createLearnedKnowledgeReviewProposal({
          recordId: result.duplicate.id,
          proposedRecord: result.entry,
          similarity: result.similarity,
        });
        await refreshReviewProposals();
        appendBotReply('Đã tạo đề xuất rà soát vì nội dung gần trùng. Kiến thức hiện tại vẫn được giữ nguyên; hãy mở Quản lý học tập để chấp thuận hoặc từ chối.');
      } catch (error) {
        appendBotReply(`Không tạo được đề xuất rà soát: ${formatErrorMessage(error)}`);
      }
      return;
    }

    const before = await createAuthoritativeLearningSnapshot();
    try {
      await saveLearnedKnowledgeRecord(result.entry);
    } catch (error) {
      appendBotReply(`Không lưu được kiến thức vào IndexedDB: ${formatErrorMessage(error)}`);
      return;
    }

    const mirrorEntries = await readAuthoritativeLearnedMirror(() => {
      const legacyLearned = loadLearnedKnowledge();
      return [result.entry, ...legacyLearned.filter((item) => item.id !== result.entry.id)];
    });
    const { legacyMirrorSaved, historySaved } = await commitLearningMirrorAndHistory({
      action: 'learn',
      id: result.entry.id,
      question: result.entry.question,
      before,
      mirrorEntries,
    });
    const countSaved = incrementPersistedLearningCount();
    const successMessage = 'Đã học câu hỏi mới thành công! Kiến thức được sử dụng ngay.';
    const persistenceWarnings = [];
    if (!legacyMirrorSaved) persistenceWarnings.push('bản sao tương thích localStorage chưa cập nhật');
    if (!historySaved) persistenceWarnings.push('không lưu được lịch sử thao tác');
    if (!countSaved) persistenceWarnings.push('không lưu được bộ đếm lượt học');
    appendBotReply(
      persistenceWarnings.length
        ? `${successMessage} Lưu ý: ${persistenceWarnings.join(' và ')}.`
        : successMessage
    );
  }, [appendBotReply, commitLearningMirrorAndHistory, incrementPersistedLearningCount, refreshReviewProposals]);

  const handleResolveReviewProposal = useCallback(async (proposalId, decision) => {
    const before = decision === 'accept' ? await createAuthoritativeLearningSnapshot() : null;
    try {
      const result = await resolveLearnedKnowledgeReview(proposalId, decision);
      await refreshReviewProposals();
      if (result?.status === 'stale') {
        appendBotReply('Đề xuất đã cũ vì kiến thức gốc thay đổi. Không có dữ liệu nào bị ghi đè; hãy tạo đề xuất mới.');
        return false;
      }
      if (result?.status === 'rejected') {
        appendBotReply('Đã từ chối đề xuất. Kiến thức hiện tại không thay đổi.');
        return true;
      }
      if (result?.status !== 'accepted') {
        appendBotReply('Không thể hoàn tất rà soát đề xuất.');
        return false;
      }

      const nextLearned = toLearnedMirrorEntries(await getAllLearnedKnowledge());
      const { legacyMirrorSaved, historySaved } = await commitLearningMirrorAndHistory({
        action: 'update',
        id: result.record.id,
        question: result.record.question,
        before,
        mirrorEntries: nextLearned,
      });
      const countSaved = incrementPersistedLearningCount();
      appendBotReply(
        legacyMirrorSaved && historySaved && countSaved
          ? 'Đã chấp thuận đề xuất. Phiên bản cũ vẫn được giữ trong lịch sử.'
          : 'Đã chấp thuận và lưu phiên bản mới. Một bản sao tương thích, bộ đếm lượt học hoặc lịch sử thao tác chưa được cập nhật.'
      );
      return true;
    } catch (error) {
      appendBotReply(`Không thể xử lý đề xuất: ${formatErrorMessage(error)}`);
      return false;
    }
  }, [appendBotReply, commitLearningMirrorAndHistory, incrementPersistedLearningCount, refreshReviewProposals]);

  const handleRestoreLearnedVersion = useCallback(async (version) => {
    const before = await createAuthoritativeLearningSnapshot();
    try {
      await saveLearnedKnowledgeRecord({
        ...version.content,
        id: version.recordId,
        status: 'approved',
        updatedAt: new Date().toISOString(),
      });
      const nextLearned = toLearnedMirrorEntries(await getAllLearnedKnowledge());
      const { legacyMirrorSaved, historySaved } = await commitLearningMirrorAndHistory({
        action: 'restore',
        id: version.recordId,
        question: version.content.question,
        before,
        mirrorEntries: nextLearned,
      });
      if (!legacyMirrorSaved || !historySaved) {
        appendBotReply('Đã khôi phục thành phiên bản mới; một bản sao tương thích hoặc lịch sử thao tác chưa được cập nhật.');
      }
      return true;
    } catch (error) {
      appendBotReply(`Không thể khôi phục phiên bản: ${formatErrorMessage(error)}`);
      return false;
    }
  }, [appendBotReply, commitLearningMirrorAndHistory]);

  const handleRestoreLearning = useCallback(async (snapshot) => {
    const before = await createAuthoritativeLearningSnapshot();
    if (!restoreLearningSnapshot(snapshot)) {
      appendBotReply('Không thể khôi phục dữ liệu học.');
      return;
    }

    const restoredLearned = loadLearnedKnowledge();
    try {
      await replaceAllLearnedKnowledge(restoredLearned);
    } catch (error) {
      appendBotReply(`Khôi phục localStorage thành công nhưng không đồng bộ được IndexedDB: ${formatErrorMessage(error)}`);
      return;
    }
    await refreshLearnedKnowledge();
    setUnknownQuestions(loadUnknownQuestions());
    recordLearningHistory({
      action: 'restore',
      question: 'Khôi phục bản sao lưu học tập',
      before,
    });
    setLearningHistory(loadLearningHistory());
  }, [appendBotReply, refreshLearnedKnowledge]);

  const handleDeleteHistoryEntry = useCallback((index) => {
    if (!deleteLearningHistoryEntry(index)) {
      appendBotReply('Không thể xóa mục lịch sử. Dữ liệu lưu trữ có thể không hợp lệ.');
      return false;
    }
    setLearningHistory(loadLearningHistory());
    return true;
  }, [appendBotReply]);

  const handleClearLearningHistory = useCallback(() => {
    if (!clearLearningHistory()) {
      appendBotReply('Không thể xóa lịch sử học. Dữ liệu lưu trữ có thể không hợp lệ.');
      return false;
    }
    setLearningHistory([]);
    appendBotReply('Đã xóa toàn bộ lịch sử thao tác. Kiến thức đã học và câu hỏi chưa biết vẫn được giữ nguyên.');
    return true;
  }, [appendBotReply]);

  const handleEditLearned = useCallback(async (id, patch) => {
    const question = typeof patch?.question === 'string' ? patch.question.trim() : '';
    const answer = typeof patch?.answer === 'string' ? patch.answer.trim() : '';
    const validation = validateLearnedKnowledge({ question, answer });
    if (!validation.valid) {
      appendBotReply(validation.error);
      return false;
    }

    const updatedEntry = await getLearnedKnowledgeRecord(id);
    if (!updatedEntry) return false;
    const candidates = await getLearnedKnowledgeCandidates(question);
    const duplicate = findNearDuplicateKnowledge(question, candidates, { excludeId: id })?.item;
    if (duplicate) {
      appendBotReply(`Câu hỏi này gần trùng với kiến thức “${duplicate.question}”. Hãy chỉnh sửa mục đã có để tránh tạo hai câu trả lời cạnh tranh.`);
      return false;
    }

    const before = await createAuthoritativeLearningSnapshot();
    const nextEntry = {
      ...updatedEntry,
      question,
      answer,
      keywords: normalizeRecordKeywords([], { fallbackText: question }),
      updatedAt: new Date().toISOString(),
    };
    try {
      await saveLearnedKnowledgeRecord(nextEntry);
    } catch (error) {
      appendBotReply(`Không lưu được thay đổi vào IndexedDB: ${formatErrorMessage(error)}`);
      return false;
    }
    const nextLearned = await readAuthoritativeLearnedMirror(() => {
      const legacyLearned = loadLearnedKnowledge();
      return legacyLearned.some((item) => item.id === id)
        ? legacyLearned.map((item) => item.id === id ? nextEntry : item)
        : [...legacyLearned, nextEntry];
    });
    const { legacyMirrorSaved, historySaved } = await commitLearningMirrorAndHistory({
      action: 'edit',
      id,
      question,
      before,
      mirrorEntries: nextLearned,
    });
    if (!legacyMirrorSaved) appendBotReply('Đã lưu kiến thức trong IndexedDB nhưng bản sao tương thích localStorage chưa cập nhật.');
    if (!historySaved) appendBotReply('Đã lưu kiến thức nhưng không ghi được lịch sử thao tác.');
    return true;
  }, [appendBotReply, commitLearningMirrorAndHistory]);

  const handleDeleteLearned = useCallback(async (id) => {
    const item = (await getLearnedKnowledgeRecord(id).catch(() => null))
      || learnedKnowledgeRef.current.find((entry) => entry.id === id);
    const before = await createAuthoritativeLearningSnapshot();

    try {
      await removeLearnedKnowledgeRecord(id);
    } catch (error) {
      appendBotReply(`Không thể xóa kiến thức khỏi IndexedDB: ${formatErrorMessage(error)}`);
      return;
    }

    const remainingLearned = await readAuthoritativeLearnedMirror(
      () => loadLearnedKnowledge().filter((entry) => entry.id !== id)
    );
    const { legacyMirrorSaved, historySaved } = await commitLearningMirrorAndHistory({
      action: 'delete',
      id,
      question: item?.question,
      before,
      mirrorEntries: remainingLearned,
    });
    if (!legacyMirrorSaved) appendBotReply('Đã xóa kiến thức trong IndexedDB nhưng bản sao tương thích localStorage chưa cập nhật.');
    if (!historySaved) appendBotReply('Đã xóa kiến thức nhưng không ghi được lịch sử thao tác.');
  }, [appendBotReply, commitLearningMirrorAndHistory]);

  const handleClearLearned = useCallback(async () => {
    const before = await createAuthoritativeLearningSnapshot();
    try {
      await replaceAllLearnedKnowledge([]);
    } catch (error) {
      appendBotReply(`Không thể xóa kho kiến thức trong IndexedDB: ${formatErrorMessage(error)}`);
      return;
    }

    clearLearnedKnowledge();
    setLearnedKnowledge([]);
    setLearnedTotal(0);
    setUnknownQuestions([]);
    clearExportReview();
    const historySaved = recordLearningHistory({
      action: 'clear',
      question: 'Xóa toàn bộ dữ liệu học',
      before,
    });
    setLearningHistory(loadLearningHistory());
    appendBotReply(
      historySaved
        ? 'Đã xóa toàn bộ dữ liệu học trên trình duyệt.'
        : 'Đã xóa dữ liệu học nhưng không lưu được lịch sử thao tác.'
    );
  }, [appendBotReply, clearExportReview]);

  const loadLearnedKnowledgePage = useCallback(
    (options = {}) => getKnowledgeBrowserPage({ source: 'learned', ...options }),
    [],
  );

  return {
    learnedKnowledge,
    learnedTotal,
    reviewProposals,
    unknownQuestions,
    setUnknownQuestions,
    learningHistory,
    learningCount,
    setLearningCount,
    handleBootstrapInitialized,
    handleBootstrapFailure,
    refreshLearnedKnowledge,
    refreshReviewProposals,
    refreshAfterFullRestore,
    handleLearnCommand,
    handleResolveReviewProposal,
    handleLoadLearnedVersions: getLearnedKnowledgeVersions,
    handleRestoreLearnedVersion,
    handleRestoreLearning,
    handleDeleteHistoryEntry,
    handleClearLearningHistory,
    handleEditLearned,
    handleDeleteLearned,
    handleClearLearned,
    loadLearnedKnowledgePage,
  };
}

function ProgressBar({ value, fillClassName = 'bg-[var(--accent)]' }) {
  const width = Math.max(0, Math.min(100, Number(value) || 0));
  return (
    <div className="h-2 w-full overflow-hidden rounded-full bg-[var(--surface-panel)]">
      <div className={`h-full rounded-full ${fillClassName}`} style={{ width: `${width}%` }} />
    </div>
  );
}

function StatCard({ label, value }) {
  return (
    <div className="demi-learning-card rounded-xl border p-3">
      <p className="text-xs text-[var(--text-muted)]">{label}</p>
      <strong className="font-mono-num mt-1 block text-xl font-bold text-[var(--text-primary)]">{value}</strong>
    </div>
  );
}

function EmptyState({ children }) {
  return (
    <p className="py-10 text-center text-sm text-[var(--text-muted)]">{children}</p>
  );
}

function deleteOldDescription(action) {
  switch (action) {
    case 'replace':
      return 'Xóa bản ghi cũ khỏi tệp JSON và kho lưu trữ cục bộ sau khi ghi đè câu trả lời mới';
    case 'keep_separate':
      return 'Xóa bản ghi cũ ("Đã có") khỏi tệp xuất và kho lưu trữ cục bộ';
    case 'keep_existing':
      return 'Xóa câu hỏi đã học ("Đã học") khỏi kho Học tập sau khi áp dụng';
    case 'skip':
      return 'Bỏ qua mục này (không xóa dữ liệu cũ)';
    default:
      return 'Chọn cách xử lý trước để bật tùy chọn xóa câu hỏi cũ';
  }
}

const EXPORT_CONFLICTS_PER_PAGE = 20;

const CONFLICT_ACTION_OPTIONS = Object.freeze([
  { value: 'replace', label: 'Thay thế bản ghi cũ bằng câu trả lời đã học' },
  { value: 'keep_separate', label: 'Giữ riêng thành bản ghi mới (khác phạm vi)' },
  { value: 'keep_existing', label: 'Giữ bản ghi cũ' },
  { value: 'skip', label: 'Bỏ qua mục này' },
]);

function canActionDeleteOld(action) {
  return action === 'replace' || action === 'keep_separate' || action === 'keep_existing';
}

function buildExportResolutionNotice(conflicts, selectedActions, deleteOldFlags) {
  const counts = {
    replaceDelete: 0,
    replaceKeep: 0,
    separateDelete: 0,
    separateKeep: 0,
    existingDelete: 0,
    existingKeep: 0,
    skip: 0,
  };

  for (let idx = 0; idx < conflicts.length; idx += 1) {
    const action = selectedActions[idx];
    if (!action) continue;
    const deleteOld = canActionDeleteOld(action) && Boolean(deleteOldFlags[idx]);
    if (action === 'replace') {
      if (deleteOld) counts.replaceDelete += 1;
      else counts.replaceKeep += 1;
    } else if (action === 'keep_separate') {
      if (deleteOld) counts.separateDelete += 1;
      else counts.separateKeep += 1;
    } else if (action === 'keep_existing') {
      if (deleteOld) counts.existingDelete += 1;
      else counts.existingKeep += 1;
    } else if (action === 'skip') {
      counts.skip += 1;
    }
  }

  const activeGroups = Object.entries(counts).filter(([, count]) => count > 0);
  if (activeGroups.length === 0) return null;

  const isDestructive =
    counts.replaceDelete > 0 || counts.separateDelete > 0 || counts.existingDelete > 0;

  if (activeGroups.length === 1) {
    const [onlyGroup] = activeGroups[0];
    switch (onlyGroup) {
      case 'replaceDelete':
        return {
          isDestructive: true,
          summaryText:
            'Lưu ý: Khi xuất tệp, dữ liệu sẽ được ghi đè trực tiếp bằng câu trả lời mới và loại bỏ hoàn toàn bản ghi cũ khỏi cả tệp JSON xuất ra lẫn kho lưu trữ cục bộ.',
          items: null,
        };
      case 'replaceKeep':
        return {
          isDestructive: false,
          summaryText:
            'Lưu ý: Khi xuất tệp, bản ghi trong tệp JSON sẽ được cập nhật bằng câu trả lời mới; dữ liệu trong kho lưu trữ cục bộ vẫn được giữ nguyên.',
          items: null,
        };
      case 'separateDelete':
        return {
          isDestructive: true,
          summaryText:
            'Lưu ý: Khi xuất tệp, câu trả lời đã học sẽ được lưu thành bản ghi mới và bản ghi cũ sẽ bị xóa khỏi cả tệp JSON xuất ra lẫn kho lưu trữ cục bộ.',
          items: null,
        };
      case 'separateKeep':
        return {
          isDestructive: false,
          summaryText:
            'Lưu ý: Khi xuất tệp, câu trả lời đã học sẽ được thêm thành bản ghi mới trong tệp JSON; bản ghi cũ vẫn được giữ nguyên.',
          items: null,
        };
      case 'existingDelete':
        return {
          isDestructive: true,
          summaryText:
            'Lưu ý: Khi xuất tệp, bản ghi cũ trong tệp JSON được giữ nguyên; câu trả lời đã học sẽ bị xóa khỏi kho Học tập cục bộ.',
          items: null,
        };
      case 'existingKeep':
        return {
          isDestructive: false,
          summaryText:
            'Lưu ý: Khi xuất tệp, bản ghi cũ trong tệp JSON được giữ nguyên; câu trả lời đã học vẫn được lưu trong kho cục bộ.',
          items: null,
        };
      case 'skip':
        return {
          isDestructive: false,
          summaryText:
            'Lưu ý: Các mục được chọn bỏ qua sẽ không đưa thay đổi vào tệp JSON xuất ra và giữ nguyên toàn bộ dữ liệu cục bộ.',
          items: null,
        };
      default:
        return null;
    }
  }

  const groupLabels = {
    replaceDelete: (count) =>
      `${count} mục Thay thế + xóa bản ghi cũ: ghi đè trực tiếp bằng câu trả lời mới và loại bỏ hoàn toàn bản ghi cũ khỏi tệp JSON lẫn kho cục bộ.`,
    replaceKeep: (count) =>
      `${count} mục Thay thế (không xóa bản ghi cục bộ): ghi đè câu trả lời mới trong tệp JSON, giữ nguyên dữ liệu cục bộ.`,
    separateDelete: (count) =>
      `${count} mục Giữ riêng + xóa bản ghi cũ: thêm bản ghi mới vào tệp JSON và xóa bản ghi cũ khỏi tệp xuất lẫn kho cục bộ.`,
    separateKeep: (count) =>
      `${count} mục Giữ riêng: thêm thành bản ghi mới trong tệp JSON, giữ nguyên bản ghi cũ.`,
    existingDelete: (count) =>
      `${count} mục Giữ bản ghi cũ + xóa câu trả lời đã học: giữ bản ghi cũ trong tệp JSON và xóa mục đã học khỏi kho Học tập.`,
    existingKeep: (count) =>
      `${count} mục Giữ bản ghi cũ: giữ nguyên bản ghi cũ trong tệp JSON và kho cục bộ.`,
    skip: (count) =>
      `${count} mục Bỏ qua: không thay đổi tệp JSON và giữ nguyên dữ liệu cục bộ.`,
  };

  return {
    isDestructive,
    summaryText: 'Lưu ý tổng hợp theo các lựa chọn hiện tại:',
    items: activeGroups.map(([key, count]) => groupLabels[key](count)),
  };
}

function ExportProgressBanner({ progress, onCancel }) {
  const total = Number(progress?.total) || 0;
  const processed = Number(progress?.processed) || 0;
  const percent = total > 0 ? Math.min(100, Math.round((processed / total) * 100)) : 0;

  return (
    <section
      aria-label="Tiến trình xuất JSON"
      role="status"
      aria-live="polite"
      className="mt-5 rounded-2xl border border-[var(--accent-border)] bg-[var(--accent-soft)] p-4"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-sm font-semibold text-[var(--text-primary)]">
          {progress?.label || 'Đang xử lý xuất dữ liệu...'}
        </p>
        {onCancel && (
          <button
            type="button"
            onClick={onCancel}
            className="rounded-lg border border-[var(--border)] bg-[var(--surface-panel)] px-3 py-1 text-xs font-semibold text-[var(--text-secondary)] hover:bg-[var(--surface-hover)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent)]"
          >
            Hủy
          </button>
        )}
      </div>
      {total > 0 && (
        <div className="mt-2.5">
          <ProgressBar value={percent} fillClassName="bg-[var(--accent)] transition-all duration-150" />
          <p className="font-mono-num mt-1 text-right text-xs text-[var(--text-muted)]">
            {percent}% ({formatLocaleCount(processed)}/{formatLocaleCount(total)})
          </p>
        </div>
      )}
    </section>
  );
}

function PendingBackupConfirmCard({ pending, busy, onConfirm, onCancel }) {
  const isStreaming = pending?.kind === 'streaming-backup';
  const summary = pending?.summary || {};
  const stats = isStreaming
    ? [
      ['Bản ghi & lịch sử', pending?.staged?.records ?? 0],
      ['Số chunk', pending?.staged?.chunks ?? 0],
    ]
    : [
      ['Kiến thức gốc', summary.original ?? 0],
      ['Đã học', summary.learned ?? 0],
      ['Chưa biết', summary.unknown ?? 0],
      ['Hội thoại', summary.chat ?? 0],
      ['Phiên bản', summary.versions ?? 0],
      ['Rà soát', summary.reviews ?? 0],
    ];

  return (
    <section
      aria-label="Xác nhận khôi phục Backup"
      className="mt-5 rounded-2xl border border-[var(--warning-border)] bg-[var(--warning-soft)] p-4"
    >
      <div className="flex items-start gap-2.5">
        <ShieldAlert size={18} className="mt-0.5 shrink-0 text-[var(--warning)]" aria-hidden="true" />
        <div className="min-w-0 flex-1">
          <h3 className="font-bold text-[var(--text-primary)]">
            {isStreaming ? 'Xác nhận khôi phục Backup Streaming' : `Xác nhận khôi phục Backup v${summary.schemaVersion || 1}`}
          </h3>
          {pending?.fileName && (
            <p className="font-mono-num mt-0.5 truncate text-xs text-[var(--text-muted)]">
              Tệp: {pending.fileName}
            </p>
          )}
          <p className="mt-1.5 text-xs leading-relaxed text-[var(--warning)]">
            {isStreaming
              ? 'Bản ghi kiến thức hiện tại sẽ được thay thế nguyên tử bằng dữ liệu từ backup; lịch sử phiên bản và rà soát hiện có được giữ lại và bổ sung.'
              : 'Xung đột dữ liệu sẽ được ghi đè theo bản backup (kiến thức gốc, đã học, tùy chỉnh, hội thoại); lịch sử phiên bản và rà soát hiện có được giữ và gộp.'}
          </p>
        </div>
      </div>

      {isStreaming && pending?.staged?.rootChecksum && (
        <p className="font-mono-num mt-2.5 break-all rounded-lg border border-[var(--border)] bg-[var(--surface-panel)] px-2.5 py-1.5 text-[11px] text-[var(--text-secondary)]">
          SHA-256 root: {pending.staged.rootChecksum}
        </p>
      )}

      <div className="mt-3 grid grid-cols-2 gap-2 text-xs sm:grid-cols-3">
        {stats.map(([label, value]) => (
          <div key={label} className="demi-learning-card rounded-lg border p-2">
            <span className="block text-[var(--text-muted)]">{label}</span>
            <strong className="font-mono-num text-base text-[var(--text-primary)]">
              {formatLocaleCount(value)}
            </strong>
          </div>
        ))}
      </div>

      <div className="mt-4 flex flex-wrap gap-2">
        <button
          type="button"
          onClick={onConfirm}
          disabled={busy}
          className="inline-flex items-center gap-2 rounded-lg bg-[var(--accent-strong)] px-4 py-2.5 text-sm font-semibold text-white transition-colors hover:bg-[var(--accent)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent)] disabled:cursor-not-allowed disabled:opacity-60"
        >
          <Check size={16} />
          {busy ? 'Đang khôi phục...' : 'Xác nhận khôi phục'}
        </button>
        <button
          type="button"
          onClick={onCancel}
          disabled={busy}
          className="rounded-lg border border-[var(--border)] bg-[var(--surface-panel)] px-4 py-2.5 text-sm text-[var(--text-secondary)] hover:bg-[var(--surface-hover)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent)] disabled:opacity-50"
        >
          Hủy
        </button>
      </div>
    </section>
  );
}

function PendingExportConfirmCard({ pending, busy, onConfirm, onCancel }) {
  const stats = pending?.stats || {};
  return (
    <section
      aria-label="Xác nhận tải JSON Export"
      className="mt-5 rounded-2xl border border-[var(--success-border)] bg-[var(--success-soft)] p-4"
    >
      <h3 className="font-bold text-[var(--text-primary)]">
        Sẵn sàng tải tệp demi-knowledge.json
      </h3>
      <p className="mt-1 text-xs text-[var(--text-secondary)]">
        Dữ liệu đã được hợp nhất, kiểm tra trùng lặp và ký xác minh SHA-256.
      </p>
      <div className="mt-3 grid grid-cols-2 gap-2 text-xs sm:grid-cols-3">
        {EXPORT_STAT_LABELS.map(([label, key]) => (
          <div key={key} className="demi-learning-card rounded-lg border p-2">
            <span className="block text-[var(--text-muted)]">{label}</span>
            <strong className="font-mono-num text-base text-[var(--text-primary)]">
              {formatLocaleCount(stats[key])}
            </strong>
          </div>
        ))}
      </div>
      <div className="mt-4 flex flex-wrap gap-2">
        <button
          type="button"
          onClick={onConfirm}
          disabled={busy}
          className="inline-flex items-center gap-2 rounded-lg bg-[var(--accent-strong)] px-4 py-2.5 text-sm font-semibold text-white transition-colors hover:bg-[var(--accent)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent)] disabled:cursor-not-allowed disabled:opacity-60"
        >
          <Download size={16} />
          Tải demi-knowledge.json
        </button>
        <button
          type="button"
          onClick={onCancel}
          disabled={busy}
          className="rounded-lg border border-[var(--border)] bg-[var(--surface-panel)] px-4 py-2.5 text-sm text-[var(--text-secondary)] hover:bg-[var(--surface-hover)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent)] disabled:opacity-50"
        >
          Hủy
        </button>
      </div>
    </section>
  );
}

function ExportConflictReview({ review, busy = false, onResolve, onCancel }) {
  const [selectedActions, setSelectedActions] = useState({});
  const [deleteOldFlags, setDeleteOldFlags] = useState({});
  const [page, setPage] = useState(0);
  const [bulkAction, setBulkAction] = useState('replace');
  const [bulkDeleteOld, setBulkDeleteOld] = useState(false);

  const totalConflicts = review.conflicts.length;
  const totalPages = Math.max(1, Math.ceil(totalConflicts / EXPORT_CONFLICTS_PER_PAGE));
  const safePage = Math.min(page, totalPages - 1);
  const pageStart = safePage * EXPORT_CONFLICTS_PER_PAGE;
  const pageEnd = Math.min(totalConflicts, pageStart + EXPORT_CONFLICTS_PER_PAGE);
  const visibleConflicts = review.conflicts.slice(pageStart, pageEnd);

  const resolvedCount = review.conflicts.reduce(
    (count, _, index) => (selectedActions[index] ? count + 1 : count),
    0,
  );
  const canBulkDeleteOld = canActionDeleteOld(bulkAction);

  const applyBulkChoice = (onlyUnselected) => {
    const nextActions = { ...selectedActions };
    const nextDeleteFlags = { ...deleteOldFlags };
    const applyDelete = canBulkDeleteOld && bulkDeleteOld;
    for (let index = 0; index < totalConflicts; index += 1) {
      if (onlyUnselected && nextActions[index]) continue;
      nextActions[index] = bulkAction;
      nextDeleteFlags[index] = applyDelete;
    }
    setSelectedActions(nextActions);
    setDeleteOldFlags(nextDeleteFlags);
  };

  const handleResolveClick = () => {
    const choices = review.conflicts.map((_, conflictIndex) => {
      const action = selectedActions[conflictIndex] ?? '';
      const deleteOld = canActionDeleteOld(action) && Boolean(deleteOldFlags[conflictIndex]);
      return deleteOld ? { action, deleteOld: true } : action;
    });
    onResolve?.(choices);
  };

  return (
    <section
      aria-label="Giải quyết xung đột Export"
      className="mt-5 rounded-2xl border border-[var(--warning-border)] bg-[var(--warning-soft)] p-4"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="font-bold text-[var(--text-primary)]">
          Kiểm tra xung đột trước khi Export
        </h3>
        <span className="font-mono-num text-xs font-semibold text-[var(--text-secondary)]">
          Đã chọn {resolvedCount}/{totalConflicts}
        </span>
      </div>
      <p className="mt-1 text-xs text-[var(--warning)]">
        Chọn cách xử lý cho từng trường hợp. Bạn có thể chọn thay thế, giữ riêng khi khác phạm vi, giữ bản ghi cũ hoặc xóa câu hỏi cũ theo quyết định.
      </p>

      <div className="mt-3 grid grid-cols-2 gap-2 text-xs sm:grid-cols-3">
        {EXPORT_STAT_LABELS.map(([label, key]) => (
          <div key={key} className="demi-learning-card rounded-lg border p-2">
            <span className="block text-[var(--text-muted)]">{label}</span>
            <strong className="font-mono-num text-base text-[var(--text-primary)]">
              {review.stats[key] ?? 0}
            </strong>
          </div>
        ))}
      </div>

      {totalConflicts > 1 && (
        <div className="demi-learning-card mt-3 rounded-xl border p-3">
          <p className="text-xs font-semibold text-[var(--text-primary)]">
            Áp dụng nhanh hàng loạt ({totalConflicts} xung đột)
          </p>
          <div className="mt-2 flex flex-col gap-2 sm:flex-row sm:items-center">
            <select
              id="learning-bulk-conflict-action"
              name="learningBulkConflictAction"
              aria-label="Chọn cách xử lý hàng loạt"
              value={bulkAction}
              onChange={(event) => {
                const next = event.target.value;
                setBulkAction(next);
                if (next === 'skip') setBulkDeleteOld(false);
              }}
              className="flex-1 rounded-lg border border-[var(--border-strong)] bg-[var(--surface-main)] px-3 py-1.5 text-xs text-[var(--text-primary)] focus:border-[var(--accent)] focus:outline-none"
            >
              {CONFLICT_ACTION_OPTIONS.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </select>
            <label
              htmlFor="learning-bulk-delete-old"
              className="inline-flex items-center gap-1.5 text-xs text-[var(--text-secondary)]"
            >
              <input
                id="learning-bulk-delete-old"
                name="learningBulkDeleteOld"
                type="checkbox"
                checked={canBulkDeleteOld && bulkDeleteOld}
                disabled={!canBulkDeleteOld}
                onChange={(event) => setBulkDeleteOld(event.target.checked)}
                className="h-4 w-4 rounded border-[var(--border-strong)] accent-[var(--danger)]"
              />
              <span>Xóa cũ</span>
            </label>
          </div>
          <div className="mt-2 flex flex-wrap gap-2">
            <button
              type="button"
              onClick={() => applyBulkChoice(true)}
              className="rounded-lg border border-[var(--accent-border)] bg-[var(--accent-soft)] px-3 py-1.5 text-xs font-semibold text-[var(--text-primary)] hover:brightness-110"
            >
              Áp dụng cho mục chưa chọn
            </button>
            <button
              type="button"
              onClick={() => applyBulkChoice(false)}
              className="rounded-lg border border-[var(--border)] bg-[var(--surface-panel)] px-3 py-1.5 text-xs font-semibold text-[var(--text-secondary)] hover:bg-[var(--surface-hover)]"
            >
              Áp dụng cho tất cả
            </button>
          </div>
        </div>
      )}

      {totalPages > 1 && (
        <div className="mt-3 flex flex-wrap items-center justify-between gap-2 text-xs text-[var(--text-secondary)]">
          <span className="font-mono-num">
            Trang {safePage + 1}/{totalPages} · Mục {pageStart + 1}–{pageEnd} / {totalConflicts}
          </span>
          <div className="flex gap-1.5">
            <button
              type="button"
              disabled={safePage === 0}
              onClick={() => setPage((p) => Math.max(0, p - 1))}
              className="rounded-lg border border-[var(--border)] bg-[var(--surface-panel)] px-2.5 py-1 font-semibold hover:bg-[var(--surface-hover)] disabled:cursor-not-allowed disabled:opacity-45"
            >
              Trang trước
            </button>
            <button
              type="button"
              disabled={safePage >= totalPages - 1}
              onClick={() => setPage((p) => Math.min(totalPages - 1, p + 1))}
              className="rounded-lg border border-[var(--border)] bg-[var(--surface-panel)] px-2.5 py-1 font-semibold hover:bg-[var(--surface-hover)] disabled:cursor-not-allowed disabled:opacity-45"
            >
              Trang sau
            </button>
          </div>
        </div>
      )}

      <div className="mt-3 space-y-3">
        {visibleConflicts.map((conflict, localIndex) => {
          const conflictIndex = pageStart + localIndex;
          const action = selectedActions[conflictIndex] ?? '';
          const canDeleteOld = canActionDeleteOld(action);
          const deleteOld = canDeleteOld && Boolean(deleteOldFlags[conflictIndex]);
          const entryQuestion = getRecordDisplayQuestion(conflict.entry);
          const existingQuestion = getRecordDisplayQuestion(conflict.existing);
          const answerDiff = computeTextDiff(
            conflict.existing?.answer || '',
            conflict.entry?.answer || ''
          );

          return (
            <div
              key={`${conflict.learnedIndex ?? conflictIndex}-${conflict.entry?.id || conflict.entry?.question || 'conflict'}`}
              className="demi-learning-card rounded-xl border p-3"
            >
              <p className="text-xs font-semibold text-[var(--text-muted)]">
                #{conflictIndex + 1} · {conflict.reason}
              </p>
              <p className="mt-2 text-sm font-semibold text-[var(--text-primary)]">
                {entryQuestion || '(Câu hỏi rỗng)'}
              </p>
              {existingQuestion && !areQuestionsEquivalent(existingQuestion, entryQuestion) && (
                <p className="mt-1 text-xs text-[var(--text-muted)]">
                  Câu hỏi đang lưu: {existingQuestion}
                </p>
              )}
              <p className="mt-1 text-xs text-[var(--text-secondary)]">
                Đã có:{' '}
                {conflict.existing?.answer
                  ? <DiffTextSegments segments={answerDiff.beforeSegments} mode="before" />
                  : '(Không có bản ghi hiện tại)'}
              </p>
              <p className="mt-1 text-xs text-[var(--text-secondary)]">
                Đã học:{' '}
                {conflict.entry?.answer
                  ? <DiffTextSegments segments={answerDiff.afterSegments} mode="after" />
                  : '(Trống)'}
              </p>
              <label htmlFor={`learning-conflict-action-${conflictIndex}`} className="mt-3 block">
                <span className="sr-only">Cách xử lý xung đột {conflictIndex + 1}</span>
                <select
                  id={`learning-conflict-action-${conflictIndex}`}
                  name={`learningConflictAction-${conflictIndex}`}
                  data-conflict-index={conflictIndex}
                  value={action}
                  onChange={(event) => {
                    const nextAction = event.target.value;
                    setSelectedActions((current) => ({ ...current, [conflictIndex]: nextAction }));
                    if (nextAction === 'skip' || !nextAction) {
                      setDeleteOldFlags((current) => ({ ...current, [conflictIndex]: false }));
                    }
                  }}
                  className="w-full rounded-lg border border-[var(--border-strong)] bg-[var(--surface-main)] px-3 py-2 text-sm text-[var(--text-primary)] focus:border-[var(--accent)] focus:outline-none focus:ring-2 focus:ring-[var(--accent)]/20"
                >
                  <option value="" disabled>
                    Chọn cách xử lý xung đột
                  </option>
                  {CONFLICT_ACTION_OPTIONS.map((option) => (
                    <option key={option.value} value={option.value}>
                      {option.label}
                    </option>
                  ))}
                </select>
              </label>
              <label
                htmlFor={`learning-conflict-delete-old-${conflictIndex}`}
                className={
                  'mt-2.5 flex items-start gap-2 rounded-lg border border-[var(--border)] px-3 py-2 text-xs ' +
                  (canDeleteOld
                    ? 'cursor-pointer bg-[var(--surface-raised)] text-[var(--text-secondary)]'
                    : 'cursor-not-allowed opacity-60 text-[var(--text-muted)]')
                }
              >
                <input
                  id={`learning-conflict-delete-old-${conflictIndex}`}
                  name={`learningConflictDeleteOld-${conflictIndex}`}
                  type="checkbox"
                  data-conflict-delete-old={conflictIndex}
                  checked={deleteOld}
                  disabled={!canDeleteOld}
                  onChange={(event) => {
                    const checked = event.target.checked;
                    setDeleteOldFlags((current) => ({ ...current, [conflictIndex]: checked }));
                  }}
                  className="mt-0.5 h-4 w-4 rounded border-[var(--border-strong)] accent-[var(--danger)]"
                />
                <span>{deleteOldDescription(action)}</span>
              </label>
            </div>
          );
        })}
      </div>

      {(() => {
        const notice = buildExportResolutionNotice(review.conflicts, selectedActions, deleteOldFlags);
        if (!notice) return null;
        return (
          <div
            role="note"
            className={
              'mt-3 rounded-lg border px-3 py-2 text-xs ' +
              (notice.isDestructive
                ? 'border-[var(--danger-border)] bg-[var(--danger-soft)] text-[var(--danger)]'
                : 'border-[var(--accent-border)] bg-[var(--accent-soft)] text-[var(--text-primary)]')
            }
          >
            <p className="leading-relaxed">{notice.summaryText}</p>
            {notice.items && (
              <ul className="mt-1 list-disc space-y-0.5 pl-4">
                {notice.items.map((itemText) => (
                  <li key={itemText}>{itemText}</li>
                ))}
              </ul>
            )}
          </div>
        );
      })()}

      {review.validationError && (
        <p role="alert" className="mt-3 rounded-lg border border-[var(--danger-border)] bg-[var(--danger-soft)] px-3 py-2 text-xs text-[var(--danger)]">
          {review.validationError}
        </p>
      )}

      <div className="mt-4 flex flex-wrap gap-2">
        <button
          type="button"
          onClick={handleResolveClick}
          disabled={busy}
          className="inline-flex items-center gap-2 rounded-lg bg-[var(--accent-strong)] px-4 py-2.5 text-sm font-semibold text-white transition-colors hover:bg-[var(--accent)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent)] disabled:cursor-not-allowed disabled:opacity-60"
        >
          <Check size={16} />
          {busy ? 'Đang tạo JSON...' : 'Áp dụng và tải JSON'}
        </button>
        <button
          type="button"
          onClick={onCancel}
          className="rounded-lg border border-[var(--border)] bg-[var(--surface-panel)] px-4 py-2.5 text-sm text-[var(--text-secondary)] hover:bg-[var(--surface-hover)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent)]"
        >
          Hủy Export
        </button>
      </div>
    </section>
  );
}
