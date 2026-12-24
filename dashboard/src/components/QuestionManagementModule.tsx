import React, { useEffect, useMemo, useRef, useState } from 'react';
import { apiClient } from '../services/apiClient';
import { useAuthStore } from '../stores/authStore';
import {
  HelpCircle,
  Upload,
  Plus,
  Search,
  FolderPlus,
  Pencil,
  Trash2,
  CheckCircle2,
  AlertCircle,
  FileSpreadsheet,
  Sparkles,
  Power,
  Shield,
  History,
  BarChart3,
  Lock,
  X,
} from 'lucide-react';

interface QuestionCategory {
  id: number;
  name: string;
  slug: string;
  description?: string | null;
  is_active: boolean;
  is_default: boolean;
  question_count: number;
  active_question_count: number;
}

interface QuestionReference {
  id: number;
  category_id: number;
  category_name?: string | null;
  question_text: string;
  intent?: string | null;
  keywords?: string | null;
  priority: number;
  source_file?: string | null;
  is_active: boolean;
  created_at: string;
}

interface UploadPreview {
  file_name: string;
  file_format: string;
  category_id: number;
  category_name: string;
  total_rows: number;
  valid_count: number;
  duplicate_count: number;
  invalid_count: number;
  valid_items: Array<{
    row: number;
    question_text: string;
    intent?: string | null;
    keywords?: string | null;
    priority: number;
  }>;
  duplicates: Array<{ row: number; question_text?: string; reason: string }>;
  invalid_rows: Array<{ row: number; raw_text?: string; reason: string }>;
}

interface UploadBatch {
  id: number;
  category_id?: number | null;
  category_name?: string | null;
  file_name: string;
  file_format: string;
  total_rows: number;
  inserted_count: number;
  duplicate_count: number;
  invalid_count: number;
  status: string;
  created_at: string;
}

interface QuestionAnalytics {
  total_categories: number;
  active_categories: number;
  total_references: number;
  active_references: number;
  total_generated_questions: number;
  total_interactions: number;
  overall_completion_rate: number;
  overall_skip_rate: number;
  privacy_note: string;
  categories: Array<{
    category_id: number;
    category_name: string;
    is_active: boolean;
    reference_count: number;
    active_reference_count: number;
    generated_count: number;
    answered_count: number;
    skipped_count: number;
    completion_rate?: number | null;
    skip_rate?: number | null;
    suppressed_for_privacy: boolean;
  }>;
}

export const QuestionManagementModule: React.FC = () => {
  const { employee } = useAuthStore();
  const isAdmin = employee?.role === 'ADMIN' || employee?.role === 'SUPER_ADMIN';

  const [categories, setCategories] = useState<QuestionCategory[]>([]);
  const [references, setReferences] = useState<QuestionReference[]>([]);
  const [batches, setBatches] = useState<UploadBatch[]>([]);
  const [analytics, setAnalytics] = useState<QuestionAnalytics | null>(null);

  const [selectedCategoryId, setSelectedCategoryId] = useState<number | 'all'>('all');
  const [uploadCategoryId, setUploadCategoryId] = useState<number | ''>('');
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<'all' | 'active' | 'inactive'>('all');
  const [loading, setLoading] = useState(false);

  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);

  // Add new category modal
  const [showNewCatModal, setShowNewCatModal] = useState(false);
  const [newCatName, setNewCatName] = useState('');
  const [newCatDesc, setNewCatDesc] = useState('');

  // File upload + preview state
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [previewData, setPreviewData] = useState<UploadPreview | null>(null);
  const [uploading, setUploading] = useState(false);

  // Manual entry with intent, keywords, priority
  const [manualText, setManualText] = useState('');
  const [manualIntent, setManualIntent] = useState('');
  const [manualKeywords, setManualKeywords] = useState('');
  const [manualPriority, setManualPriority] = useState(6);
  const [addingManual, setAddingManual] = useState(false);

  // Inline edit / move modal
  const [editRef, setEditRef] = useState<QuestionReference | null>(null);
  const [editRefText, setEditRefText] = useState('');
  const [editRefIntent, setEditRefIntent] = useState('');
  const [editRefKeywords, setEditRefKeywords] = useState('');
  const [editRefPriority, setEditRefPriority] = useState(5);
  const [editRefCatId, setEditRefCatId] = useState<number>(0);

  // Contextual AI preview
  const [sampleContextInput, setSampleContextInput] = useState('');
  const [aiPreviewResult, setAiPreviewResult] = useState<{
    sourceRef: string;
    intentUsed: string;
    category: string;
    generated: string;
    provider: string;
    model: string;
  } | null>(null);

  const showNotice = (msg: string) => {
    setSuccess(msg);
    setTimeout(() => setSuccess(null), 4000);
  };

  const loadAll = async () => {
    if (!isAdmin) return;
    setLoading(true);
    try {
      const [catsRes, refsRes, batchesRes, analyticsRes] = await Promise.all([
        apiClient.get<QuestionCategory[]>('/questions/categories?include_inactive=true'),
        apiClient.get<QuestionReference[]>('/questions/references'),
        apiClient.get<UploadBatch[]>('/questions/upload/batches?limit=20'),
        apiClient.get<QuestionAnalytics>('/questions/analytics'),
      ]);
      const catList = Array.isArray(catsRes) ? catsRes : [];
      setCategories(catList);
      setReferences(Array.isArray(refsRes) ? refsRes : []);
      setBatches(Array.isArray(batchesRes) ? batchesRes : []);
      setAnalytics(analyticsRes || null);
      if (catList.length > 0 && uploadCategoryId === '') {
        setUploadCategoryId(catList[0].id);
      }
    } catch (err: any) {
      setError(err.message || 'Failed to load AI Question Management data');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (isAdmin) {
      loadAll();
    }
  }, [isAdmin]);

  if (!isAdmin) {
    return (
      <div className="p-8 rounded-xl bg-white border border-slate-200 text-center space-y-3 shadow-sm">
        <div className="inline-flex p-3 rounded-full bg-amber-50 border border-amber-200 text-amber-600">
          <Shield className="w-7 h-7" />
        </div>
        <h3 className="text-base font-bold text-[#172B4D]">Administrator Access Required</h3>
        <p className="text-xs text-[#64748B] max-w-md mx-auto">
          AI Question Management and category reference uploads are restricted to HR and Administrator accounts.
        </p>
      </div>
    );
  }

  const handleCreateCategory = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newCatName.trim()) return;
    setError(null);
    try {
      const created = await apiClient.post<QuestionCategory>('/questions/categories', {
        name: newCatName.trim(),
        description: newCatDesc.trim() || null,
        is_active: true,
      });
      setNewCatName('');
      setNewCatDesc('');
      setShowNewCatModal(false);
      setUploadCategoryId(created.id);
      showNotice(`Created category "${created.name}".`);
      loadAll();
    } catch (err: any) {
      setError(err.message || 'Failed to create category');
    }
  };

  const handleToggleCategoryActive = async (cat: QuestionCategory) => {
    setError(null);
    try {
      await apiClient.patch(`/questions/categories/${cat.id}`, {
        is_active: !cat.is_active,
      });
      showNotice(`Category "${cat.name}" ${cat.is_active ? 'disabled' : 'enabled'}.`);
      loadAll();
    } catch (err: any) {
      setError(err.message || 'Failed to update category status');
    }
  };

  const handleDeleteCategory = async (cat: QuestionCategory) => {
    if (!window.confirm(`Delete category "${cat.name}" and all its reference questions?`)) return;
    setError(null);
    try {
      await apiClient.delete(`/questions/categories/${cat.id}`);
      if (selectedCategoryId === cat.id) setSelectedCategoryId('all');
      if (uploadCategoryId === cat.id) setUploadCategoryId('');
      showNotice(`Removed category "${cat.name}".`);
      loadAll();
    } catch (err: any) {
      setError(err.message || 'Failed to delete category');
    }
  };

  const handleFileChange = async (file: File | null) => {
    setSelectedFile(file);
    setPreviewData(null);
    setError(null);
    if (!file || !uploadCategoryId) return;

    setUploading(true);
    try {
      const fd = new FormData();
      fd.append('category_id', String(uploadCategoryId));
      fd.append('file', file);
      const preview = await apiClient.upload<UploadPreview>('/questions/upload/preview', fd);
      setPreviewData(preview);
    } catch (err: any) {
      setError(err.message || 'File validation failed');
    } finally {
      setUploading(false);
    }
  };

  const handleConfirmUpload = async () => {
    if (!selectedFile || !uploadCategoryId) return;
    setUploading(true);
    setError(null);
    try {
      const fd = new FormData();
      fd.append('category_id', String(uploadCategoryId));
      fd.append('file', selectedFile);
      const batch = await apiClient.upload<UploadBatch>('/questions/upload', fd);
      showNotice(
        `Uploaded "${batch.file_name}": ${batch.inserted_count} saved, ${batch.duplicate_count} duplicates skipped, ${batch.invalid_count} invalid.`
      );
      setSelectedFile(null);
      setPreviewData(null);
      if (fileInputRef.current) fileInputRef.current.value = '';
      loadAll();
    } catch (err: any) {
      setError(err.message || 'Failed to upload question batch');
    } finally {
      setUploading(false);
    }
  };

  const handleAddManualQuestion = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!manualText.trim() || !uploadCategoryId) return;
    setAddingManual(true);
    setError(null);
    try {
      await apiClient.post('/questions/references', {
        category_id: Number(uploadCategoryId),
        question_text: manualText.trim(),
        intent: manualIntent.trim() || null,
        keywords: manualKeywords.trim() || null,
        priority: manualPriority,
        is_active: true,
      });
      setManualText('');
      setManualIntent('');
      setManualKeywords('');
      setManualPriority(6);
      showNotice('Added reference question and inferred intent.');
      loadAll();
    } catch (err: any) {
      setError(err.message || 'Failed to add reference question');
    } finally {
      setAddingManual(false);
    }
  };

  const handleSaveEditRef = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editRef || !editRefText.trim()) return;
    setError(null);
    try {
      await apiClient.patch(`/questions/references/${editRef.id}`, {
        category_id: editRefCatId,
        question_text: editRefText.trim(),
        intent: editRefIntent.trim() || null,
        keywords: editRefKeywords.trim() || null,
        priority: editRefPriority,
      });
      setEditRef(null);
      showNotice('Reference question updated.');
      loadAll();
    } catch (err: any) {
      setError(err.message || 'Failed to update reference question');
    }
  };

  const handleToggleRefActive = async (ref: QuestionReference) => {
    setError(null);
    try {
      await apiClient.patch(`/questions/references/${ref.id}`, {
        is_active: !ref.is_active,
      });
      loadAll();
    } catch (err: any) {
      setError(err.message || 'Failed to update status');
    }
  };

  const handleDeleteRef = async (ref: QuestionReference) => {
    setError(null);
    try {
      await apiClient.delete(`/questions/references/${ref.id}`);
      showNotice('Reference question deleted.');
      loadAll();
    } catch (err: any) {
      setError(err.message || 'Failed to delete question');
    }
  };

  const handleTestIndirectGeneration = async (ref: QuestionReference) => {
    setError(null);
    try {
      const res = await apiClient.post('/questions/preview-generate', {
        category_id: ref.category_id,
        reference_id: ref.id,
        sample_message: sampleContextInput.trim() || undefined,
      });
      setAiPreviewResult({
        sourceRef: ref.question_text,
        intentUsed: res.intent_used || ref.intent || '',
        category: res.category_name || ref.category_name || 'General',
        generated: res.generated_question || res.question_text,
        provider: res.model_provider || 'offline_contextual',
        model: res.model_name || 'vcamp-contextual-engine',
      });
    } catch (err: any) {
      setError(err.message || 'Enable both category and reference question to preview AI generation.');
    }
  };

  const filteredReferences = useMemo(() => {
    const term = search.trim().toLowerCase();
    return references.filter((r) => {
      const matchesCat = selectedCategoryId === 'all' || r.category_id === selectedCategoryId;
      const matchesStatus =
        statusFilter === 'all' ||
        (statusFilter === 'active' && r.is_active) ||
        (statusFilter === 'inactive' && !r.is_active);
      const matchesSearch =
        !term ||
        r.question_text.toLowerCase().includes(term) ||
        (r.intent || '').toLowerCase().includes(term) ||
        (r.keywords || '').toLowerCase().includes(term) ||
        (r.category_name || '').toLowerCase().includes(term);
      return matchesCat && matchesStatus && matchesSearch;
    });
  }, [references, selectedCategoryId, statusFilter, search]);

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h2 className="text-lg font-bold text-[#172B4D] flex items-center gap-2">
            <HelpCircle className="w-5 h-5 text-[#1769D2]" /> AI Question Management
          </h2>
          <p className="text-xs text-[#64748B]">
            Upload category-based reference guidance (CSV, XLSX, JSON). VCamp understands intent and generates unique conversational questions per employee.
          </p>
        </div>

        <button
          onClick={() => setShowNewCatModal(true)}
          className="flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-[#1769D2] hover:bg-[#1255AC] text-white text-xs font-semibold shadow-sm transition-colors"
        >
          <FolderPlus className="w-4 h-4" /> New Category
        </button>
      </div>

      {/* Notices */}
      {success && (
        <div className="p-3 rounded-lg bg-emerald-50 border border-emerald-200 text-emerald-800 text-xs flex items-center gap-2">
          <CheckCircle2 className="w-4 h-4 shrink-0 text-emerald-600" />
          <span>{success}</span>
        </div>
      )}
      {error && (
        <div className="p-3 rounded-lg bg-red-50 border border-red-200 text-red-700 text-xs flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <AlertCircle className="w-4 h-4 shrink-0 text-red-600" />
            <span>{error}</span>
          </div>
          <button onClick={() => setError(null)} className="text-red-500 hover:text-red-700">
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* AI Contextual Generation Preview */}
      {aiPreviewResult && (
        <div className="p-4 rounded-xl bg-[#EAF3FF] border border-[#1769D2]/30 space-y-2.5">
          <div className="flex items-center justify-between">
            <span className="text-xs font-bold text-[#1769D2] flex items-center gap-1.5">
              <Sparkles className="w-4 h-4" /> Personalized AI Delivery Preview ({aiPreviewResult.category})
            </span>
            <button onClick={() => setAiPreviewResult(null)} className="text-[#64748B] hover:text-[#172B4D]">
              <X className="w-4 h-4" />
            </button>
          </div>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-xs">
            <div className="p-3 rounded-lg bg-white border border-slate-200 space-y-1">
              <div className="text-[10px] font-bold uppercase text-[#64748B]">
                HR Reference Guidance (Never Spoken Verbatim)
              </div>
              <p className="text-[#172B4D]">"{aiPreviewResult.sourceRef}"</p>
              {aiPreviewResult.intentUsed && (
                <p className="text-[11px] text-[#64748B]">Intent: {aiPreviewResult.intentUsed}</p>
              )}
            </div>
            <div className="p-3 rounded-lg bg-white border border-[#1769D2]/30 space-y-1">
              <div className="text-[10px] font-bold uppercase text-[#1769D2]">
                Generated Question ({aiPreviewResult.provider} • {aiPreviewResult.model})
              </div>
              <p className="text-[#172B4D] font-semibold">"{aiPreviewResult.generated}"</p>
            </div>
          </div>
        </div>
      )}

      {/* Summary & Privacy-Preserving Engagement Cards */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3.5">
        <div className="p-4 rounded-xl bg-white border border-slate-200 shadow-sm">
          <span className="text-[11px] font-semibold text-[#64748B]">Categories</span>
          <div className="text-2xl font-bold text-[#172B4D] mt-1">
            {analytics?.total_categories ?? categories.length}
          </div>
          <div className="text-[11px] text-[#64748B]">
            {analytics?.active_categories ?? categories.filter((c) => c.is_active).length} active
          </div>
        </div>
        <div className="p-4 rounded-xl bg-white border border-slate-200 shadow-sm">
          <span className="text-[11px] font-semibold text-[#64748B]">Reference Questions</span>
          <div className="text-2xl font-bold text-[#1769D2] mt-1">
            {analytics?.total_references ?? references.length}
          </div>
          <div className="text-[11px] text-[#64748B]">
            {analytics?.active_references ?? references.filter((r) => r.is_active).length} active guidance items
          </div>
        </div>
        <div className="p-4 rounded-xl bg-white border border-slate-200 shadow-sm">
          <span className="text-[11px] font-semibold text-[#64748B]">AI Generated</span>
          <div className="text-2xl font-bold text-[#172B4D] mt-1">
            {analytics?.total_generated_questions ?? 0}
          </div>
          <div className="text-[11px] text-[#64748B]">
            {analytics?.total_interactions ?? 0} total interactions
          </div>
        </div>
        <div className="p-4 rounded-xl bg-white border border-slate-200 shadow-sm">
          <span className="text-[11px] font-semibold text-[#64748B]">Completion / Skip</span>
          <div className="text-xl font-bold text-[#172B4D] mt-1">
            {Math.round((analytics?.overall_completion_rate ?? 0) * 100)}% /{' '}
            {Math.round((analytics?.overall_skip_rate ?? 0) * 100)}%
          </div>
          <div className="text-[11px] text-[#64748B]">Optional employee check-ins</div>
        </div>
      </div>

      {/* Category Management Grid */}
      <div className="p-5 rounded-xl bg-white border border-slate-200 shadow-sm space-y-3">
        <div className="flex items-center justify-between">
          <h3 className="text-sm font-bold text-[#172B4D]">Question Categories ({categories.length})</h3>
          <span className="text-[11px] text-[#64748B]">Click any category card to filter references</span>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
          {categories.map((cat) => {
            const isSelected = selectedCategoryId === cat.id;
            return (
              <div
                key={cat.id}
                onClick={() => setSelectedCategoryId(isSelected ? 'all' : cat.id)}
                className={`p-3.5 rounded-xl border transition-all cursor-pointer space-y-1.5 ${
                  isSelected
                    ? 'bg-[#EAF3FF]/60 border-[#1769D2]'
                    : 'bg-slate-50/70 border-slate-200 hover:border-[#1769D2]/40'
                }`}
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="text-xs font-bold text-[#172B4D] truncate">{cat.name}</div>
                    <div className="text-[10px] text-[#64748B]">
                      {cat.active_question_count} / {cat.question_count} active references
                    </div>
                  </div>
                  <div className="flex items-center gap-1 shrink-0" onClick={(e) => e.stopPropagation()}>
                    <button
                      type="button"
                      onClick={() => handleToggleCategoryActive(cat)}
                      className={`px-2 py-0.5 rounded-full text-[10px] font-semibold border transition-colors ${
                        cat.is_active
                          ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                          : 'bg-slate-100 text-[#64748B] border-slate-300'
                      }`}
                    >
                      {cat.is_active ? 'Enabled' : 'Disabled'}
                    </button>
                    {!cat.is_default && (
                      <button
                        type="button"
                        onClick={() => handleDeleteCategory(cat)}
                        className="p-1 text-[#64748B] hover:text-red-600"
                        title="Delete Custom Category"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    )}
                  </div>
                </div>
                {cat.description && (
                  <p className="text-[11px] text-[#64748B] line-clamp-2">{cat.description}</p>
                )}
              </div>
            );
          })}
        </div>
      </div>

      {/* Upload & Manual Entry */}
      <div className="p-5 rounded-xl bg-white border border-slate-200 shadow-sm space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 pb-3">
          <div>
            <h3 className="text-sm font-bold text-[#172B4D] flex items-center gap-2">
              <FileSpreadsheet className="w-4 h-4 text-[#1769D2]" /> Upload or Add Reference Questions
            </h3>
            <p className="text-[11px] text-[#64748B]">
              Supports CSV, XLSX, JSON (columns: <code>question</code>, optional <code>intent</code>, <code>keywords</code>, <code>priority</code>).
            </p>
          </div>
          <div className="flex items-center gap-2">
            <label className="text-[11px] font-semibold text-[#172B4D]">Target Category:</label>
            <select
              value={uploadCategoryId}
              onChange={(e) => {
                setUploadCategoryId(Number(e.target.value));
                if (selectedFile) {
                  setSelectedFile(null);
                  setPreviewData(null);
                  if (fileInputRef.current) fileInputRef.current.value = '';
                }
              }}
              className="px-3 py-1.5 rounded-lg bg-white border border-slate-300 text-xs text-[#172B4D] outline-none focus:border-[#1769D2]"
            >
              {categories.map((cat) => (
                <option key={cat.id} value={cat.id}>
                  {cat.name} {!cat.is_active ? '(Disabled)' : ''}
                </option>
              ))}
            </select>
          </div>
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          {/* Batch Upload */}
          <div className="p-4 rounded-xl border border-dashed border-[#1769D2]/40 bg-[#EAF3FF]/25 space-y-3">
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold text-[#172B4D]">Batch Import (.csv, .xlsx, .json)</span>
              <span className="text-[10px] text-[#64748B]">Max 2 MB</span>
            </div>
            <input
              ref={fileInputRef}
              type="file"
              accept=".csv,.xlsx,.json"
              onChange={(e) => handleFileChange(e.target.files?.[0] || null)}
              className="block w-full text-xs text-[#64748B] file:mr-3 file:py-1.5 file:px-3 file:rounded-lg file:border file:border-[#1769D2]/30 file:text-xs file:font-semibold file:bg-white file:text-[#1769D2] hover:file:bg-[#EAF3FF] cursor-pointer"
            />
            <p className="text-[11px] text-[#64748B]">
              Uploaded files are validated, sanitized, and checked for duplicates with full preview before saving.
            </p>
          </div>

          {/* Manual Entry */}
          <form onSubmit={handleAddManualQuestion} className="p-4 rounded-xl border border-slate-200 bg-slate-50/60 space-y-2.5">
            <label className="block text-xs font-semibold text-[#172B4D]">
              Add Reference Question Manually
            </label>
            <input
              type="text"
              value={manualText}
              onChange={(e) => setManualText(e.target.value)}
              placeholder='Reference question (e.g. "Are you experiencing too much workload?")'
              className="w-full px-3 py-2 rounded-lg bg-white border border-slate-300 text-xs text-[#172B4D] outline-none focus:border-[#1769D2]"
            />
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
              <input
                type="text"
                value={manualIntent}
                onChange={(e) => setManualIntent(e.target.value)}
                placeholder="Intent / objective (optional)"
                className="sm:col-span-2 px-3 py-1.5 rounded-lg bg-white border border-slate-300 text-xs text-[#172B4D] outline-none focus:border-[#1769D2]"
              />
              <select
                value={manualPriority}
                onChange={(e) => setManualPriority(Number(e.target.value))}
                className="px-2.5 py-1.5 rounded-lg bg-white border border-slate-300 text-xs text-[#172B4D] outline-none focus:border-[#1769D2]"
              >
                {[10, 9, 8, 7, 6, 5, 4, 3, 2, 1].map((p) => (
                  <option key={p} value={p}>
                    Priority {p}
                  </option>
                ))}
              </select>
            </div>
            <div className="flex gap-2">
              <input
                type="text"
                value={manualKeywords}
                onChange={(e) => setManualKeywords(e.target.value)}
                placeholder="Keywords (comma-separated, optional)"
                className="flex-1 px-3 py-1.5 rounded-lg bg-white border border-slate-300 text-xs text-[#172B4D] outline-none focus:border-[#1769D2]"
              />
              <button
                type="submit"
                disabled={addingManual || !manualText.trim() || !uploadCategoryId}
                className="px-3.5 py-1.5 rounded-lg bg-[#1769D2] hover:bg-[#1255AC] disabled:opacity-50 text-white text-xs font-semibold flex items-center gap-1 shrink-0"
              >
                <Plus className="w-3.5 h-3.5" /> Add Question
              </button>
            </div>
          </form>
        </div>

        {/* Upload Preview */}
        {previewData && (
          <div className="p-4 rounded-xl border border-slate-200 bg-slate-50 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="text-xs font-bold text-[#172B4D]">
                Preview: {previewData.file_name} → <span className="text-[#1769D2]">{previewData.category_name}</span>
              </div>
              <div className="flex flex-wrap items-center gap-2 text-[11px]">
                <span className="px-2 py-0.5 rounded bg-white border border-slate-200 text-[#172B4D]">
                  Total: {previewData.total_rows}
                </span>
                <span className="px-2 py-0.5 rounded bg-emerald-50 border border-emerald-200 text-emerald-700 font-semibold">
                  Valid: {previewData.valid_count}
                </span>
                <span className="px-2 py-0.5 rounded bg-amber-50 border border-amber-200 text-amber-700">
                  Duplicates: {previewData.duplicate_count}
                </span>
                <span className="px-2 py-0.5 rounded bg-red-50 border border-red-200 text-red-700">
                  Invalid: {previewData.invalid_count}
                </span>
              </div>
            </div>

            {previewData.valid_items.length > 0 && (
              <div className="max-h-44 overflow-y-auto rounded-lg border border-slate-200 bg-white divide-y divide-slate-100 text-xs">
                {previewData.valid_items.map((item) => (
                  <div key={item.row} className="px-3 py-2 space-y-0.5">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[#172B4D] font-medium">{item.question_text}</span>
                      <span className="text-[10px] text-[#1769D2] font-mono shrink-0">P{item.priority} • Row {item.row}</span>
                    </div>
                    {item.intent && (
                      <div className="text-[10px] text-[#64748B]">Intent: {item.intent}</div>
                    )}
                  </div>
                ))}
              </div>
            )}

            {previewData.invalid_rows.length > 0 && (
              <div className="p-2.5 rounded-lg bg-red-50 border border-red-200 text-[11px] text-red-700 space-y-1">
                <div className="font-semibold">Validation Errors:</div>
                {previewData.invalid_rows.slice(0, 4).map((inv) => (
                  <div key={inv.row}>Row {inv.row}: {inv.reason}</div>
                ))}
              </div>
            )}

            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => {
                  setSelectedFile(null);
                  setPreviewData(null);
                  if (fileInputRef.current) fileInputRef.current.value = '';
                }}
                className="px-3 py-1.5 rounded-lg text-xs text-[#64748B] hover:text-[#172B4D]"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={uploading || previewData.valid_count === 0}
                onClick={handleConfirmUpload}
                className="px-4 py-1.5 rounded-lg bg-[#1769D2] hover:bg-[#1255AC] disabled:opacity-50 text-white text-xs font-semibold flex items-center gap-1.5 shadow-sm"
              >
                <Upload className="w-3.5 h-3.5" /> Save {previewData.valid_count} Questions
              </button>
            </div>
          </div>
        )}
      </div>

      {/* Category-Wise Question References */}
      <div className="p-5 rounded-xl bg-white border border-slate-200 shadow-sm space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h3 className="text-sm font-bold text-[#172B4D]">
            Reference Questions ({filteredReferences.length})
          </h3>

          <div className="flex flex-wrap items-center gap-2">
            <input
              type="text"
              value={sampleContextInput}
              onChange={(e) => setSampleContextInput(e.target.value)}
              placeholder="Optional context for AI preview..."
              className="px-3 py-1.5 rounded-lg bg-slate-50 border border-slate-200 text-xs text-[#172B4D] outline-none focus:border-[#1769D2]"
            />
            <div className="relative">
              <Search className="w-3.5 h-3.5 text-[#64748B] absolute left-3 top-2.5" />
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search question, intent, keywords..."
                className="pl-8 pr-3 py-1.5 rounded-lg bg-white border border-slate-200 text-xs text-[#172B4D] outline-none focus:border-[#1769D2]"
              />
            </div>

            <select
              value={selectedCategoryId}
              onChange={(e) =>
                setSelectedCategoryId(e.target.value === 'all' ? 'all' : Number(e.target.value))
              }
              className="px-2.5 py-1.5 rounded-lg bg-white border border-slate-200 text-xs text-[#172B4D] outline-none focus:border-[#1769D2]"
            >
              <option value="all">All Categories</option>
              {categories.map((cat) => (
                <option key={cat.id} value={cat.id}>
                  {cat.name}
                </option>
              ))}
            </select>

            <select
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value as 'all' | 'active' | 'inactive')}
              className="px-2.5 py-1.5 rounded-lg bg-white border border-slate-200 text-xs text-[#172B4D] outline-none focus:border-[#1769D2]"
            >
              <option value="all">All Statuses</option>
              <option value="active">Active Only</option>
              <option value="inactive">Disabled Only</option>
            </select>
          </div>
        </div>

        <div className="space-y-2.5">
          {filteredReferences.map((ref) => (
            <div
              key={ref.id}
              className={`p-3.5 rounded-xl border transition-colors flex flex-wrap items-center justify-between gap-3 ${
                ref.is_active
                  ? 'bg-white border-slate-200 hover:border-[#1769D2]/40'
                  : 'bg-slate-50 border-slate-200 opacity-65'
              }`}
            >
              <div className="space-y-1 min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-[#EAF3FF] text-[#1769D2] border border-[#1769D2]/20">
                    {ref.category_name || 'Category'}
                  </span>
                  <span className="px-1.5 py-0.5 rounded bg-slate-100 text-[#172B4D] font-mono text-[10px]">
                    Priority {ref.priority}
                  </span>
                  <span className="text-[10px] text-[#64748B] font-mono">
                    {ref.source_file || 'manual_entry'}
                  </span>
                </div>
                <p className="text-xs font-semibold text-[#172B4D]">{ref.question_text}</p>
                {ref.intent && (
                  <p className="text-[11px] text-[#64748B]">Intent: {ref.intent}</p>
                )}
                {ref.keywords && (
                  <p className="text-[10px] text-[#1769D2]/80 font-mono">Keywords: {ref.keywords}</p>
                )}
              </div>

              <div className="flex items-center gap-1.5 shrink-0">
                <button
                  type="button"
                  onClick={() => handleTestIndirectGeneration(ref)}
                  className="px-2.5 py-1 rounded-lg bg-[#EAF3FF] hover:bg-[#1769D2] text-[#1769D2] hover:text-white text-[11px] font-medium transition-colors flex items-center gap-1"
                  title="Preview how VCamp asks this contextually"
                >
                  <Sparkles className="w-3 h-3" /> Preview AI
                </button>
                <button
                  type="button"
                  onClick={() => handleToggleRefActive(ref)}
                  className={`p-1.5 rounded-lg border text-[11px] ${
                    ref.is_active
                      ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                      : 'bg-slate-100 text-[#64748B] border-slate-200'
                  }`}
                  title={ref.is_active ? 'Disable' : 'Enable'}
                >
                  <Power className="w-3.5 h-3.5" />
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setEditRef(ref);
                    setEditRefText(ref.question_text);
                    setEditRefIntent(ref.intent || '');
                    setEditRefKeywords(ref.keywords || '');
                    setEditRefPriority(ref.priority || 5);
                    setEditRefCatId(ref.category_id);
                  }}
                  className="p-1.5 rounded-lg bg-slate-100 hover:bg-slate-200 text-[#172B4D]"
                  title="Edit / Move Category"
                >
                  <Pencil className="w-3.5 h-3.5" />
                </button>
                <button
                  type="button"
                  onClick={() => handleDeleteRef(ref)}
                  className="p-1.5 rounded-lg bg-red-50 hover:bg-red-100 text-red-600"
                  title="Delete Reference"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>
          ))}

          {filteredReferences.length === 0 && !loading && (
            <div className="py-10 text-center text-xs text-[#64748B] bg-slate-50 rounded-xl border border-slate-200">
              No reference questions match your filters.
            </div>
          )}
        </div>
      </div>

      {/* Category Engagement Analytics (Privacy Preserving) */}
      {analytics && (
        <div className="p-5 rounded-xl bg-white border border-slate-200 shadow-sm space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <h3 className="text-sm font-bold text-[#172B4D] flex items-center gap-2">
              <BarChart3 className="w-4 h-4 text-[#1769D2]" /> Category Engagement &amp; Trends
            </h3>
            <span className="inline-flex items-center gap-1.5 text-[10px] font-semibold text-[#1769D2] bg-[#EAF3FF] px-2.5 py-1 rounded-full">
              <Lock className="w-3 h-3" /> Privacy Guarded Aggregate Only
            </span>
          </div>

          <p className="text-[11px] text-[#64748B]">{analytics.privacy_note}</p>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            {analytics.categories.map((item) => (
              <div key={item.category_id} className="p-3.5 rounded-xl bg-slate-50 border border-slate-200 space-y-1.5">
                <div className="flex items-center justify-between text-xs font-bold text-[#172B4D]">
                  <span>{item.category_name}</span>
                  <span className="text-[10px] text-[#64748B] font-mono">
                    {item.generated_count} generated • {item.active_reference_count}/{item.reference_count} refs
                  </span>
                </div>
                {item.suppressed_for_privacy ? (
                  <p className="text-[11px] text-amber-700 bg-amber-50 border border-amber-200 rounded px-2 py-1">
                    Interaction metrics suppressed below k-anonymity minimum employee threshold.
                  </p>
                ) : (
                  <div className="text-[11px] text-[#64748B] flex items-center justify-between">
                    <span>Answered: {item.answered_count} • Skipped: {item.skipped_count}</span>
                    <span className="text-[#1769D2] font-semibold">
                      Completion: {Math.round((item.completion_rate || 0) * 100)}%
                    </span>
                  </div>
                )}
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Upload History */}
      <div className="p-5 rounded-xl bg-white border border-slate-200 shadow-sm space-y-3">
        <h3 className="text-sm font-bold text-[#172B4D] flex items-center gap-2">
          <History className="w-4 h-4 text-[#1769D2]" /> Upload History
        </h3>
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="bg-slate-50 text-[#64748B] uppercase tracking-wider text-[10px] border-b border-slate-200">
              <tr>
                <th className="p-3">File</th>
                <th className="p-3">Format</th>
                <th className="p-3">Category</th>
                <th className="p-3">Inserted / Dup / Invalid</th>
                <th className="p-3">Status</th>
                <th className="p-3">Uploaded</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {batches.map((b) => (
                <tr key={b.id} className="hover:bg-slate-50">
                  <td className="p-3 font-medium text-[#172B4D]">{b.file_name}</td>
                  <td className="p-3">
                    <span className="px-2 py-0.5 rounded bg-[#EAF3FF] text-[#1769D2] font-mono text-[10px] uppercase">
                      {b.file_format}
                    </span>
                  </td>
                  <td className="p-3 text-[#64748B]">{b.category_name || '—'}</td>
                  <td className="p-3 font-mono text-[11px] text-[#172B4D]">
                    {b.inserted_count} / {b.duplicate_count} / {b.invalid_count}
                  </td>
                  <td className="p-3">
                    <span
                      className={`px-2 py-0.5 rounded-full text-[10px] font-semibold capitalize border ${
                        b.status === 'completed'
                          ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                          : b.status === 'partial'
                          ? 'bg-amber-50 text-amber-700 border-amber-200'
                          : 'bg-red-50 text-red-700 border-red-200'
                      }`}
                    >
                      {b.status}
                    </span>
                  </td>
                  <td className="p-3 text-[#64748B] text-[11px]">
                    {new Date(b.created_at).toLocaleString([], {
                      month: 'short',
                      day: 'numeric',
                      hour: '2-digit',
                      minute: '2-digit',
                    })}
                  </td>
                </tr>
              ))}
              {batches.length === 0 && (
                <tr>
                  <td colSpan={6} className="p-5 text-center text-[#64748B]">
                    No question upload batches recorded yet.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Create Category Modal */}
      {showNewCatModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 backdrop-blur-xs p-4">
          <div className="w-full max-w-md bg-white border border-slate-200 rounded-xl p-6 space-y-4 shadow-xl">
            <h3 className="text-sm font-bold text-[#172B4D] flex items-center gap-2">
              <FolderPlus className="w-4 h-4 text-[#1769D2]" /> Create Question Category
            </h3>
            <form onSubmit={handleCreateCategory} className="space-y-3">
              <div>
                <label className="block text-[11px] font-semibold text-[#172B4D] mb-1">Category Name</label>
                <input
                  type="text"
                  required
                  value={newCatName}
                  onChange={(e) => setNewCatName(e.target.value)}
                  placeholder="e.g. Mentoring & Feedback"
                  className="w-full p-2.5 rounded-lg bg-white border border-slate-300 text-xs text-[#172B4D] outline-none focus:border-[#1769D2]"
                />
              </div>
              <div>
                <label className="block text-[11px] font-semibold text-[#172B4D] mb-1">Description</label>
                <textarea
                  rows={3}
                  value={newCatDesc}
                  onChange={(e) => setNewCatDesc(e.target.value)}
                  placeholder="Describe what topics and workplace context map to this category..."
                  className="w-full p-2.5 rounded-lg bg-white border border-slate-300 text-xs text-[#172B4D] outline-none focus:border-[#1769D2]"
                />
              </div>
              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setShowNewCatModal(false)}
                  className="px-3.5 py-1.5 text-xs text-[#64748B] hover:text-[#172B4D]"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="px-4 py-1.5 rounded-lg bg-[#1769D2] hover:bg-[#1255AC] text-white text-xs font-semibold shadow-sm"
                >
                  Create Category
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Edit / Move Reference Question Modal */}
      {editRef && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 backdrop-blur-xs p-4">
          <div className="w-full max-w-lg bg-white border border-slate-200 rounded-xl p-6 space-y-4 shadow-xl">
            <h3 className="text-sm font-bold text-[#172B4D] flex items-center gap-2">
              <Pencil className="w-4 h-4 text-[#1769D2]" /> Edit or Move Reference Question
            </h3>
            <form onSubmit={handleSaveEditRef} className="space-y-3">
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-[11px] font-semibold text-[#172B4D] mb-1">Category</label>
                  <select
                    value={editRefCatId}
                    onChange={(e) => setEditRefCatId(Number(e.target.value))}
                    className="w-full p-2 rounded-lg bg-white border border-slate-300 text-xs text-[#172B4D] outline-none focus:border-[#1769D2]"
                  >
                    {categories.map((cat) => (
                      <option key={cat.id} value={cat.id}>
                        {cat.name}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block text-[11px] font-semibold text-[#172B4D] mb-1">Priority (1-10)</label>
                  <select
                    value={editRefPriority}
                    onChange={(e) => setEditRefPriority(Number(e.target.value))}
                    className="w-full p-2 rounded-lg bg-white border border-slate-300 text-xs text-[#172B4D] outline-none focus:border-[#1769D2]"
                  >
                    {[10, 9, 8, 7, 6, 5, 4, 3, 2, 1].map((p) => (
                      <option key={p} value={p}>
                        Priority {p}
                      </option>
                    ))}
                  </select>
                </div>
              </div>
              <div>
                <label className="block text-[11px] font-semibold text-[#172B4D] mb-1">Reference Question</label>
                <textarea
                  rows={2}
                  required
                  value={editRefText}
                  onChange={(e) => setEditRefText(e.target.value)}
                  className="w-full p-2.5 rounded-lg bg-white border border-slate-300 text-xs text-[#172B4D] outline-none focus:border-[#1769D2]"
                />
              </div>
              <div>
                <label className="block text-[11px] font-semibold text-[#172B4D] mb-1">Intent / Objective</label>
                <input
                  type="text"
                  value={editRefIntent}
                  onChange={(e) => setEditRefIntent(e.target.value)}
                  className="w-full p-2 rounded-lg bg-white border border-slate-300 text-xs text-[#172B4D] outline-none focus:border-[#1769D2]"
                />
              </div>
              <div>
                <label className="block text-[11px] font-semibold text-[#172B4D] mb-1">Keywords</label>
                <input
                  type="text"
                  value={editRefKeywords}
                  onChange={(e) => setEditRefKeywords(e.target.value)}
                  className="w-full p-2 rounded-lg bg-white border border-slate-300 text-xs text-[#172B4D] outline-none focus:border-[#1769D2]"
                />
              </div>
              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setEditRef(null)}
                  className="px-3.5 py-1.5 text-xs text-[#64748B] hover:text-[#172B4D]"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="px-4 py-1.5 rounded-lg bg-[#1769D2] hover:bg-[#1255AC] text-white text-xs font-semibold shadow-sm"
                >
                  Save Changes
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};
