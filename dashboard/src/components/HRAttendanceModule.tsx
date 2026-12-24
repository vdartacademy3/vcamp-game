import React, { useEffect, useState } from 'react';
import { apiClient } from '../services/apiClient';
import { useAuthStore } from '../stores/authStore';
import {
  AlertCircle,
  Briefcase,
  Calendar,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Clock,
  Download,
  FileSpreadsheet,
  Laptop,
  RefreshCw,
  RotateCcw,
  Search,
  ShieldAlert,
  Timer,
  X,
} from 'lucide-react';

interface WeeklySummaryCards {
  total_employees: number;
  present_this_week: number;
  average_weekly_attendance: number;
  employees_with_issues: number;
  pending_ot_approvals: number;
  approved_ot_this_week_hours: number;
  employees_with_potential_ot: number;
}

interface WeeklyEmployeeRow {
  employee_id: number;
  employee_code: string;
  employee_name: string;
  team: string;
  project: string;
  scheduled_hours: number;
  attended_hours: number;
  attendance_days: number;
  attendance_percentage: number;
  weekly_target_percentage: number;
  late_arrival_minutes: number;
  potential_ot_minutes: number;
  approved_ot_minutes: number;
  ot_status: string;
  attendance_status: string;
  has_incomplete_data: boolean;
}

interface WeeklyMatrixResponse {
  week_start: string;
  week_end: string;
  summary: WeeklySummaryCards;
  rows: WeeklyEmployeeRow[];
  pagination: {
    page: number;
    page_size: number;
    total_items: number;
    total_pages: number;
  };
  filter_options: {
    teams: string[];
    projects: string[];
    statuses: string[];
    ot_statuses: string[];
  };
}

interface TeamScheduleItem {
  id: number;
  team_name: string;
  project_name: string | null;
  working_days: number[];
  start_time: string;
  end_time: string;
  grace_period_minutes: number;
  break_duration_minutes: number;
  min_working_minutes: number;
  weekly_target_percentage: number;
  timezone: string;
  holiday_dates: string[];
}

interface DeviceItem {
  id: number;
  employee_id: number;
  employee_name: string | null;
  employee_code: string | null;
  device_registration_id: string;
  device_label: string;
  os_version: string | null;
  status: string;
  is_replacement_request: boolean;
  replacement_reason: string | null;
  registered_at: string;
  last_verified_at: string | null;
}

interface OvertimePolicyItem {
  id: number;
  team_id: number | null;
  team_name: string;
  enabled: boolean;
  minimum_ot_minutes: number;
  rounding_minutes: number;
  ot_start_point: string;
  approval_required: boolean;
  allow_employee_requests: boolean;
  holiday_ot_enabled: boolean;
}

interface OvertimeRecordRow {
  id: number;
  employee_id: number;
  employee_code: string;
  employee_name: string;
  team: string;
  project: string;
  calculation_date: string;
  schedule_label: string;
  scheduled_end_local: string | null;
  actual_end_local: string | null;
  potential_ot_minutes: number;
  requested_ot_minutes: number;
  approved_ot_minutes: number;
  status: string;
  reviewer_name: string | null;
  reviewed_at: string | null;
  rejection_reason: string | null;
  notes: string | null;
}

function statusPillClass(status: string): string {
  switch (status) {
    case 'Good Attendance':
    case 'Approved':
      return 'bg-emerald-50 text-emerald-700 border-emerald-200';
    case 'Below Target':
    case 'Pending Approval':
    case 'Pending':
    case 'Needs Review':
      return 'bg-amber-50 text-amber-700 border-amber-200';
    case 'Incomplete Records':
    case 'Rejected':
      return 'bg-rose-50 text-rose-700 border-rose-200';
    default:
      return 'bg-slate-50 text-slate-600 border-slate-200';
  }
}

function formatDurationMinutes(minutes: number): string {
  if (!minutes || minutes <= 0) return '0m';
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  if (h === 0) return `${m}m`;
  if (m === 0) return `${h}h`;
  return `${h}h ${m}m`;
}

function shiftDaysIso(isoDate: string, deltaDays: number): string {
  const dt = new Date(`${isoDate}T00:00:00Z`);
  dt.setUTCDate(dt.getUTCDate() + deltaDays);
  return dt.toISOString().slice(0, 10);
}

function getLocalTodayIso(): string {
  const now = new Date();
  const year = now.getFullYear();
  const month = String(now.getMonth() + 1).padStart(2, '0');
  const day = String(now.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

const WEEKDAY_NAMES = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const DEFAULT_STATUSES = ['All', 'Good Attendance', 'Below Target', 'Incomplete Records'];
const DEFAULT_OT_STATUSES = ['All OT', 'Pending Approval', 'Approved', 'Rejected', 'No OT'];

export const HRAttendanceModule: React.FC = () => {
  const { employee } = useAuthStore();
  const isAdmin = employee?.role === 'ADMIN' || employee?.role === 'SUPER_ADMIN';
  const todayIso = getLocalTodayIso();
  const requestSeqRef = React.useRef(0);

  const [subTab, setSubTab] = useState<'weekly' | 'overtime' | 'schedules' | 'devices'>('weekly');
  const [weekMode, setWeekMode] = useState<'current' | 'previous' | 'custom'>('current');
  const [weekAnchor, setWeekAnchor] = useState<string>(todayIso);
  const [teamFilter, setTeamFilter] = useState<string>('all');
  const [projectFilter, setProjectFilter] = useState<string>('all');
  const [statusFilter, setStatusFilter] = useState<string>('All');
  const [otFilter, setOtFilter] = useState<string>('All OT');
  const [searchTerm, setSearchTerm] = useState<string>('');
  const [debouncedSearch, setDebouncedSearch] = useState<string>('');
  const [page, setPage] = useState<number>(1);
  const pageSize = 20;

  const [weeklyData, setWeeklyData] = useState<WeeklyMatrixResponse | null>(null);
  const [schedules, setSchedules] = useState<TeamScheduleItem[]>([]);
  const [devices, setDevices] = useState<DeviceItem[]>([]);
  const [auditLogs, setAuditLogs] = useState<any[]>([]);
  const [employeesList, setEmployeesList] = useState<any[]>([]);

  // Overtime Tab state
  const [otPolicies, setOtPolicies] = useState<OvertimePolicyItem[]>([]);
  const [otRecords, setOtRecords] = useState<OvertimeRecordRow[]>([]);
  const [otSummary, setOtSummary] = useState<{
    pending_count: number;
    approved_count: number;
    rejected_count: number;
    weekly_approved_ot_hours: number;
    monthly_approved_ot_hours: number;
  } | null>(null);
  const [otRecordStatusFilter, setOtRecordStatusFilter] = useState<string>('All');
  const [otStartDate, setOtStartDate] = useState<string>('');
  const [otEndDate, setOtEndDate] = useState<string>('');
  const [decisionTarget, setDecisionTarget] = useState<OvertimeRecordRow | null>(null);
  const [decisionMode, setDecisionMode] = useState<'Approved' | 'Rejected'>('Approved');
  const [decisionMinutes, setDecisionMinutes] = useState<number>(0);
  const [decisionReason, setDecisionReason] = useState<string>('');

  const [policyForm, setPolicyForm] = useState({
    team_id: '' as string,
    enabled: true,
    minimum_ot_minutes: 30,
    rounding_minutes: 0,
    ot_start_point: 'scheduled_end',
    approval_required: true,
    allow_employee_requests: false,
    holiday_ot_enabled: true,
  });

  const [loading, setLoading] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [detailData, setDetailData] = useState<any | null>(null);

  const [schedForm, setSchedForm] = useState({
    team_name: '',
    project_name: '',
    working_days: [0, 1, 2, 3, 4],
    start_time: '09:00',
    end_time: '18:00',
    grace_period_minutes: 15,
    break_duration_minutes: 60,
    min_working_minutes: 480,
    weekly_target_percentage: 80,
    timezone: 'Asia/Kolkata',
    holiday_dates_text: '',
  });

  const [allocForm, setAllocForm] = useState({
    employee_id: '',
    team_name: '',
    project_name: '',
    effective_from: todayIso,
  });

  const [excForm, setExcForm] = useState({
    employee_id: '',
    exception_date: todayIso,
    exception_type: 'approved_leave',
    start_time: '',
    end_time: '',
    reason: '',
  });

  const showMsg = (msg: string) => {
    setNotice(msg);
    setTimeout(() => setNotice(null), 4000);
  };

  const loadWeeklyAttendance = async (targetPage = page, silent = false) => {
    if (!isAdmin) return;
    const seq = ++requestSeqRef.current;
    if (!silent) {
      setLoading(true);
      setError(null);
    }
    try {
      const qs = new URLSearchParams({
        week_start: weekAnchor,
        page: String(targetPage),
        page_size: String(pageSize),
      });
      if (teamFilter !== 'all') qs.set('team', teamFilter);
      if (projectFilter !== 'all') qs.set('project', projectFilter);
      if (statusFilter !== 'All') qs.set('status', statusFilter);
      if (otFilter !== 'All OT') qs.set('ot_status', otFilter);
      if (debouncedSearch.trim()) qs.set('search', debouncedSearch.trim());

      const res = await apiClient.get<WeeklyMatrixResponse>(`/attendance/hr/weekly?${qs.toString()}`);
      if (seq === requestSeqRef.current) {
        setWeeklyData(res);
      }
    } catch (err: any) {
      if (seq === requestSeqRef.current && !silent) {
        setError(err.message || 'Failed to load weekly attendance');
      }
    } finally {
      if (seq === requestSeqRef.current && !silent) {
        setLoading(false);
      }
    }
  };

  const loadOvertimeSection = async () => {
    if (!isAdmin) return;
    try {
      const qs = new URLSearchParams();
      if (teamFilter !== 'all') qs.set('team', teamFilter);
      if (projectFilter !== 'all') qs.set('project', projectFilter);
      if (debouncedSearch.trim()) qs.set('search', debouncedSearch.trim());
      if (otRecordStatusFilter !== 'All') qs.set('status', otRecordStatusFilter);
      if (otStartDate) qs.set('start_date', otStartDate);
      if (otEndDate) qs.set('end_date', otEndDate);

      const [pols, recs] = await Promise.all([
        apiClient.get<OvertimePolicyItem[]>('/attendance/hr/ot/policies'),
        apiClient.get<{ summary: any; rows: OvertimeRecordRow[] }>(
          `/attendance/hr/ot/records?${qs.toString()}`
        ),
      ]);
      setOtPolicies(Array.isArray(pols) ? pols : []);
      setOtSummary(recs?.summary || null);
      setOtRecords(recs?.rows || []);
    } catch (err: any) {
      setError(err.message || 'Failed to load overtime records');
    }
  };

  const loadAdminMetadata = async () => {
    if (!isAdmin) return;
    try {
      const [sc, dv, aud, emps] = await Promise.all([
        apiClient.get<TeamScheduleItem[]>('/attendance/schedules'),
        apiClient.get<DeviceItem[]>('/attendance/hr/devices'),
        apiClient.get<any[]>('/attendance/hr/audit-logs?limit=40'),
        apiClient.get<any[]>('/employees'),
      ]);
      setSchedules(Array.isArray(sc) ? sc : []);
      setDevices(Array.isArray(dv) ? dv : []);
      setAuditLogs(Array.isArray(aud) ? aud : []);
      setEmployeesList(Array.isArray(emps) ? emps : []);
    } catch (err: any) {
      setError(err.message || 'Failed to load attendance settings');
    }
  };

  useEffect(() => {
    const timer = window.setTimeout(() => {
      setDebouncedSearch(searchTerm);
    }, 250);
    return () => window.clearTimeout(timer);
  }, [searchTerm]);

  useEffect(() => {
    void loadWeeklyAttendance(page);
  }, [isAdmin, weekAnchor, teamFilter, projectFilter, statusFilter, otFilter, debouncedSearch, page]);

  useEffect(() => {
    void loadAdminMetadata();
    void loadOvertimeSection();
  }, [isAdmin]);

  useEffect(() => {
    if (subTab === 'overtime') {
      void loadOvertimeSection();
    } else if (subTab === 'devices' || subTab === 'schedules') {
      void loadAdminMetadata();
    }
  }, [subTab, otRecordStatusFilter, otStartDate, otEndDate, teamFilter, projectFilter, debouncedSearch]);

  // Near real-time dashboard sync (15s poll while tab is visible + instant refresh on focus)
  useEffect(() => {
    if (!isAdmin) return;
    const refreshSilently = () => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      void loadWeeklyAttendance(page, true);
      if (subTab === 'overtime') {
        void loadOvertimeSection();
      } else if (subTab === 'devices') {
        void loadAdminMetadata();
      }
      if (detailData?.employee?.id) {
        void apiClient
          .get(`/attendance/hr/weekly/${detailData.employee.id}?week_start=${weekAnchor}`)
          .then((res) => setDetailData(res))
          .catch(() => {});
      }
    };
    const intervalId = window.setInterval(refreshSilently, 15_000);
    const onVisibleOrFocus = () => refreshSilently();
    window.addEventListener('focus', onVisibleOrFocus);
    document.addEventListener('visibilitychange', onVisibleOrFocus);
    return () => {
      window.clearInterval(intervalId);
      window.removeEventListener('focus', onVisibleOrFocus);
      document.removeEventListener('visibilitychange', onVisibleOrFocus);
    };
  }, [
    isAdmin,
    subTab,
    page,
    weekAnchor,
    teamFilter,
    projectFilter,
    statusFilter,
    otFilter,
    debouncedSearch,
    otRecordStatusFilter,
    otStartDate,
    otEndDate,
    detailData?.employee?.id,
  ]);

  useEffect(() => {
    if (!detailData && !decisionTarget) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (decisionTarget) setDecisionTarget(null);
        else if (detailData) setDetailData(null);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [detailData, decisionTarget]);

  const selectWeekMode = (mode: 'current' | 'previous' | 'custom', customDate?: string) => {
    const freshToday = getLocalTodayIso();
    setWeekMode(mode);
    setPage(1);
    if (mode === 'current') {
      setWeekAnchor(freshToday);
    } else if (mode === 'previous') {
      setWeekAnchor(shiftDaysIso(freshToday, -7));
    } else if (customDate) {
      setWeekAnchor(customDate);
    }
  };

  const handleClearFilters = () => {
    const freshToday = getLocalTodayIso();
    setWeekMode('current');
    setWeekAnchor(freshToday);
    setTeamFilter('all');
    setProjectFilter('all');
    setStatusFilter('All');
    setOtFilter('All OT');
    setSearchTerm('');
    setPage(1);
  };

  const openEmployeeDetail = async (employeeId: number) => {
    try {
      const res = await apiClient.get(
        `/attendance/hr/weekly/${employeeId}?week_start=${weekAnchor}`
      );
      setDetailData(res);
    } catch (err: any) {
      setError(err.message || 'Could not load employee weekly details');
    }
  };

  const handleResolveSession = async (sessionId: number, employeeId: number) => {
    setError(null);
    try {
      await apiClient.post(`/attendance/hr/incomplete-sessions/${sessionId}/resolve`, {
        status: 'completed',
        reason: 'Reviewed and confirmed by HR administrator',
      });
      showMsg('Incomplete session resolved.');
      await Promise.all([loadWeeklyAttendance(page), openEmployeeDetail(employeeId)]);
    } catch (err: any) {
      setError(err.message || 'Could not resolve session');
    }
  };

  const handleSaveOtPolicy = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    try {
      await apiClient.post('/attendance/hr/ot/policies', {
        team_id: policyForm.team_id ? Number(policyForm.team_id) : null,
        enabled: policyForm.enabled,
        minimum_ot_minutes: policyForm.minimum_ot_minutes,
        rounding_minutes: policyForm.rounding_minutes,
        ot_start_point: policyForm.ot_start_point,
        approval_required: policyForm.approval_required,
        allow_employee_requests: policyForm.allow_employee_requests,
        holiday_ot_enabled: policyForm.holiday_ot_enabled,
      });
      showMsg('Overtime policy saved.');
      await Promise.all([loadOvertimeSection(), loadWeeklyAttendance(page)]);
    } catch (err: any) {
      setError(err.message || 'Failed to update OT policy');
    }
  };

  const handleSubmitDecision = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!decisionTarget) return;
    setError(null);
    try {
      await apiClient.post(`/attendance/hr/ot/records/${decisionTarget.id}/decision`, {
        decision: decisionMode,
        approved_minutes: decisionMode === 'Approved' ? decisionMinutes : 0,
        rejection_reason: decisionReason.trim() || undefined,
      });
      showMsg(`Overtime record ${decisionMode.toLowerCase()}.`);
      setDecisionTarget(null);
      setDecisionReason('');
      await Promise.all([loadOvertimeSection(), loadWeeklyAttendance(page), loadAdminMetadata()]);
    } catch (err: any) {
      setError(err.message || 'Failed to submit OT decision');
    }
  };

  const handleExportOt = async (format: 'csv' | 'xlsx') => {
    try {
      const token = apiClient.getToken();
      const baseUrl = apiClient.getBaseUrl();
      const qs = new URLSearchParams({ format });
      if (teamFilter !== 'all') qs.set('team', teamFilter);
      if (projectFilter !== 'all') qs.set('project', projectFilter);
      if (otRecordStatusFilter !== 'All') qs.set('status', otRecordStatusFilter);
      if (searchTerm.trim()) qs.set('search', searchTerm.trim());
      const res = await fetch(`${baseUrl}/attendance/hr/ot/export?${qs.toString()}`, {
        headers: token ? { Authorization: `Bearer ${token}` } : {},
      });
      if (!res.ok) throw new Error('OT export failed');
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `vcamp_overtime_report.${format}`;
      a.click();
      URL.revokeObjectURL(url);
    } catch (err: any) {
      setError(err.message || 'OT export failed');
    }
  };

  const handleSaveSchedule = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    try {
      const holidays = schedForm.holiday_dates_text
        .split(/[,\s]+/)
        .map((s) => s.trim())
        .filter((s) => /^\d{4}-\d{2}-\d{2}$/.test(s));
      await apiClient.post('/attendance/schedules', {
        team_name: schedForm.team_name,
        project_name: schedForm.project_name || null,
        working_days: schedForm.working_days,
        start_time: schedForm.start_time,
        end_time: schedForm.end_time,
        grace_period_minutes: schedForm.grace_period_minutes,
        break_duration_minutes: schedForm.break_duration_minutes,
        min_working_minutes: schedForm.min_working_minutes,
        weekly_target_percentage: schedForm.weekly_target_percentage,
        timezone: schedForm.timezone,
        holiday_dates: holidays,
      });
      showMsg(
        `Weekly schedule saved for "${schedForm.team_name}" (Target: ${schedForm.weekly_target_percentage}%).`
      );
      setSchedForm({ ...schedForm, team_name: '', project_name: '' });
      await Promise.all([loadAdminMetadata(), loadWeeklyAttendance(page)]);
    } catch (err: any) {
      setError(err.message || 'Failed to save schedule');
    }
  };

  const handleAssignTeam = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!allocForm.employee_id || !allocForm.team_name) return;
    setError(null);
    try {
      await apiClient.post('/attendance/allocations', {
        employee_id: Number(allocForm.employee_id),
        team_name: allocForm.team_name,
        project_name: allocForm.project_name || null,
        effective_from: allocForm.effective_from,
      });
      showMsg('Employee team & project allocation updated.');
      await Promise.all([loadAdminMetadata(), loadWeeklyAttendance(page)]);
    } catch (err: any) {
      setError(err.message || 'Failed to assign team');
    }
  };

  const handleCreateException = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!excForm.employee_id) return;
    setError(null);
    try {
      await apiClient.post('/attendance/exceptions', {
        employee_id: Number(excForm.employee_id),
        exception_date: excForm.exception_date,
        exception_type: excForm.exception_type,
        start_time: excForm.start_time || null,
        end_time: excForm.end_time || null,
        reason: excForm.reason,
      });
      showMsg('Attendance exception / approved leave saved.');
      setExcForm({ ...excForm, reason: '' });
      await Promise.all([loadAdminMetadata(), loadWeeklyAttendance(page)]);
    } catch (err: any) {
      setError(err.message || 'Failed to save exception');
    }
  };

  const handleDeviceAction = async (deviceId: number, action: 'approve' | 'deactivate') => {
    setError(null);
    try {
      await apiClient.post(`/attendance/hr/devices/${deviceId}/${action}`, {
        reason: action === 'approve' ? 'Approved via HR Console' : 'Deactivated via HR Console',
      });
      showMsg(`Device ${action === 'approve' ? 'approved' : 'deactivated'}.`);
      await loadAdminMetadata();
    } catch (err: any) {
      setError(err.message || 'Device update failed');
    }
  };

  if (!isAdmin) {
    return (
      <div className="p-6 rounded-2xl bg-red-50 border border-red-200 text-red-700 text-xs flex items-center gap-2">
        <ShieldAlert className="w-4 h-4 shrink-0" />
        <span>Access Restricted: HR Attendance records are accessible to administrators only.</span>
      </div>
    );
  }

  const summary = weeklyData?.summary;
  const weeklyRows = weeklyData?.rows || [];
  const pagination = weeklyData?.pagination || {
    page: 1,
    page_size: pageSize,
    total_items: 0,
    total_pages: 1,
  };
  const availableTeams = weeklyData?.filter_options?.teams || [];
  const availableProjects = weeklyData?.filter_options?.projects || [];
  const availableStatuses = weeklyData?.filter_options?.statuses || DEFAULT_STATUSES;
  const availableOtStatuses = weeklyData?.filter_options?.ot_statuses || DEFAULT_OT_STATUSES;
  const startItem = pagination.total_items === 0 ? 0 : (pagination.page - 1) * pagination.page_size + 1;
  const endItem = Math.min(pagination.total_items, pagination.page * pagination.page_size);

  return (
    <div className="space-y-5">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-lg font-bold text-[#172B4D] flex items-center gap-2">
            <Clock className="w-5 h-5 text-[#1769D2]" />
            HR Weekly Attendance & Overtime
          </h2>
          <p className="text-xs text-[#64748B]">
            Automatic laptop attendance summary for week{' '}
            <span className="font-semibold text-[#172B4D]">
              {weeklyData?.week_start || weekAnchor}
            </span>{' '}
            to{' '}
            <span className="font-semibold text-[#172B4D]">
              {weeklyData?.week_end || weekAnchor}
            </span>
          </p>
        </div>

        <button
          type="button"
          onClick={() => {
            void loadWeeklyAttendance(page);
            void loadOvertimeSection();
          }}
          className="px-3 py-1.5 rounded-xl bg-white hover:bg-slate-50 border border-slate-200 text-xs font-semibold text-[#64748B] hover:text-[#1769D2] flex items-center gap-1.5"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
          Refresh
        </button>
      </div>

      {notice && (
        <div className="p-3 rounded-xl bg-emerald-50 border border-emerald-200 text-emerald-800 text-xs flex items-center gap-2">
          <CheckCircle2 className="w-4 h-4 shrink-0" />
          <span>{notice}</span>
        </div>
      )}
      {error && (
        <div className="p-3 rounded-xl bg-red-50 border border-red-200 text-red-700 text-xs flex items-center gap-2">
          <AlertCircle className="w-4 h-4 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      {/* 4 Attendance Cards + 3 Essential OT Cards */}
      <div className="space-y-3" data-testid="hr-summary-cards">
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
          <div className="bg-white border border-slate-200 rounded-2xl p-4 shadow-sm">
            <div className="text-[11px] font-bold uppercase tracking-wider text-[#64748B]">
              Total Employees
            </div>
            <div className="text-2xl font-extrabold mt-1 text-[#172B4D]">
              {summary?.total_employees ?? 0}
            </div>
          </div>
          <div className="bg-white border border-slate-200 rounded-2xl p-4 shadow-sm">
            <div className="text-[11px] font-bold uppercase tracking-wider text-[#64748B]">
              Present This Week
            </div>
            <div className="text-2xl font-extrabold mt-1 text-emerald-600">
              {summary?.present_this_week ?? 0}
            </div>
          </div>
          <div className="bg-white border border-slate-200 rounded-2xl p-4 shadow-sm">
            <div className="text-[11px] font-bold uppercase tracking-wider text-[#64748B]">
              Average Weekly Attendance
            </div>
            <div className="text-2xl font-extrabold mt-1 text-[#1769D2]">
              {summary?.average_weekly_attendance ?? 0}%
            </div>
          </div>
          <div className="bg-white border border-slate-200 rounded-2xl p-4 shadow-sm">
            <div className="text-[11px] font-bold uppercase tracking-wider text-[#64748B]">
              Employees with Attendance Issues
            </div>
            <div className="text-2xl font-extrabold mt-1 text-amber-600">
              {summary?.employees_with_issues ?? 0}
            </div>
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3" data-testid="hr-ot-summary-cards">
          <div className="bg-white border border-slate-200 rounded-2xl p-3.5 shadow-sm">
            <div className="text-[11px] font-bold uppercase tracking-wider text-[#64748B]">
              Pending OT Approvals
            </div>
            <div className="text-xl font-extrabold mt-0.5 text-amber-600">
              {summary?.pending_ot_approvals ?? 0}
            </div>
          </div>
          <div className="bg-white border border-slate-200 rounded-2xl p-3.5 shadow-sm">
            <div className="text-[11px] font-bold uppercase tracking-wider text-[#64748B]">
              Approved OT This Week
            </div>
            <div className="text-xl font-extrabold mt-0.5 text-emerald-600">
              {summary?.approved_ot_this_week_hours ?? 0}h
            </div>
          </div>
          <div className="bg-white border border-slate-200 rounded-2xl p-3.5 shadow-sm">
            <div className="text-[11px] font-bold uppercase tracking-wider text-[#64748B]">
              Employees with Potential OT
            </div>
            <div className="text-xl font-extrabold mt-0.5 text-[#1769D2]">
              {summary?.employees_with_potential_ot ?? 0}
            </div>
          </div>
        </div>
      </div>

      {/* Sub-navigation */}
      <div className="flex flex-wrap gap-2 border-b border-slate-200 pb-3">
        {[
          { id: 'weekly', label: 'Weekly Attendance', icon: Calendar },
          {
            id: 'overtime',
            label: `OT Approvals (${summary?.pending_ot_approvals ?? 0}) & Settings`,
            icon: Timer,
          },
          { id: 'schedules', label: 'Schedules & Exceptions', icon: Briefcase },
          {
            id: 'devices',
            label: `Registered Devices (${devices.filter((d) => d.status === 'pending').length} pending)`,
            icon: Laptop,
          },
        ].map((tab) => {
          const Icon = tab.icon;
          const active = subTab === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              onClick={() => setSubTab(tab.id as any)}
              className={`px-3.5 py-2 rounded-xl text-xs font-semibold flex items-center gap-1.5 border transition-colors ${
                active
                  ? 'bg-[#EAF3FF] border-[#1769D2] text-[#1769D2]'
                  : 'bg-white border-slate-200 text-[#64748B] hover:text-[#172B4D]'
              }`}
            >
              <Icon className="w-3.5 h-3.5" />
              <span>{tab.label}</span>
            </button>
          );
        })}
      </div>

      {/* TAB 1: WEEKLY ATTENDANCE & OT TABLE */}
      {subTab === 'weekly' && (
        <div className="space-y-4">
          <div
            className="bg-white p-4 rounded-2xl border border-slate-200 shadow-sm space-y-3"
            data-testid="hr-filter-bar"
          >
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-[11px] font-bold uppercase tracking-wider text-[#64748B] mr-1">
                Week:
              </span>
              <button
                type="button"
                onClick={() => selectWeekMode('current')}
                className={`px-3 py-1.5 rounded-xl border text-xs font-semibold transition-colors ${
                  weekMode === 'current'
                    ? 'bg-[#EAF3FF] border-[#1769D2] text-[#1769D2]'
                    : 'bg-white border-slate-200 text-[#172B4D] hover:bg-slate-50'
                }`}
              >
                Current Week
              </button>
              <button
                type="button"
                onClick={() => selectWeekMode('previous')}
                className={`px-3 py-1.5 rounded-xl border text-xs font-semibold transition-colors ${
                  weekMode === 'previous'
                    ? 'bg-[#EAF3FF] border-[#1769D2] text-[#1769D2]'
                    : 'bg-white border-slate-200 text-[#172B4D] hover:bg-slate-50'
                }`}
              >
                Previous Week
              </button>
              <button
                type="button"
                onClick={() => selectWeekMode('custom', weekAnchor)}
                className={`px-3 py-1.5 rounded-xl border text-xs font-semibold transition-colors ${
                  weekMode === 'custom'
                    ? 'bg-[#EAF3FF] border-[#1769D2] text-[#1769D2]'
                    : 'bg-white border-slate-200 text-[#172B4D] hover:bg-slate-50'
                }`}
              >
                Custom Week
              </button>
              <input
                type="date"
                aria-label="Custom Week Date"
                value={weekAnchor}
                onChange={(e) => selectWeekMode('custom', e.target.value)}
                className="px-2.5 py-1.5 rounded-xl border border-slate-200 bg-white text-xs text-[#172B4D] outline-none focus:border-[#1769D2]"
              />
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-6 gap-2.5">
              <div className="relative">
                <Search className="w-3.5 h-3.5 text-[#64748B] absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  aria-label="Search Employee Name or ID"
                  value={searchTerm}
                  onChange={(e) => {
                    setSearchTerm(e.target.value);
                    setPage(1);
                  }}
                  placeholder="Employee Name or ID..."
                  className="w-full pl-8 pr-3 py-2 rounded-xl border border-slate-200 text-xs outline-none focus:border-[#1769D2]"
                />
              </div>

              <select
                aria-label="Filter by Team"
                value={teamFilter}
                onChange={(e) => {
                  setTeamFilter(e.target.value);
                  setPage(1);
                }}
                className="px-3 py-2 rounded-xl border border-slate-200 text-xs bg-white outline-none focus:border-[#1769D2]"
              >
                <option value="all">All Teams</option>
                {availableTeams.map((t) => (
                  <option key={t} value={t}>
                    {t}
                  </option>
                ))}
              </select>

              <select
                aria-label="Filter by Project"
                value={projectFilter}
                onChange={(e) => {
                  setProjectFilter(e.target.value);
                  setPage(1);
                }}
                className="px-3 py-2 rounded-xl border border-slate-200 text-xs bg-white outline-none focus:border-[#1769D2]"
              >
                <option value="all">All Projects</option>
                {availableProjects.map((p) => (
                  <option key={p} value={p}>
                    {p}
                  </option>
                ))}
              </select>

              <select
                aria-label="Filter by Attendance Status"
                value={statusFilter}
                onChange={(e) => {
                  setStatusFilter(e.target.value);
                  setPage(1);
                }}
                className="px-3 py-2 rounded-xl border border-slate-200 text-xs bg-white outline-none focus:border-[#1769D2]"
              >
                {availableStatuses.map((s) => (
                  <option key={s} value={s}>
                    {s === 'All' ? 'All Statuses' : s}
                  </option>
                ))}
              </select>

              <select
                aria-label="Filter by OT Status"
                value={otFilter}
                onChange={(e) => {
                  setOtFilter(e.target.value);
                  setPage(1);
                }}
                className="px-3 py-2 rounded-xl border border-slate-200 text-xs bg-white outline-none focus:border-[#1769D2]"
              >
                {availableOtStatuses.map((s) => (
                  <option key={s} value={s}>
                    {s}
                  </option>
                ))}
              </select>

              <button
                type="button"
                data-testid="clear-filters-btn"
                onClick={() => handleClearFilters()}
                className="px-3 py-2 rounded-xl border border-slate-200 bg-slate-50 hover:bg-slate-100 text-[#172B4D] text-xs font-semibold flex items-center justify-center gap-1.5 cursor-pointer"
              >
                <RotateCcw className="w-3.5 h-3.5 text-[#64748B]" />
                Clear Filters
              </button>
            </div>
          </div>

          <div className="bg-white border border-slate-200 rounded-2xl overflow-x-auto shadow-sm">
            <table className="w-full text-left border-collapse text-xs" data-testid="hr-weekly-table">
              <thead>
                <tr className="bg-slate-50 border-b border-slate-200 text-[10px] uppercase tracking-wider text-[#64748B]">
                  <th className="py-3 px-2.5">Employee ID</th>
                  <th className="py-3 px-2.5">Employee Name</th>
                  <th className="py-3 px-2.5">Team</th>
                  <th className="py-3 px-2.5">Project</th>
                  <th className="py-3 px-2 text-right">Scheduled Hours</th>
                  <th className="py-3 px-2 text-right">Attended Hours</th>
                  <th className="py-3 px-2 text-center">Attendance Days</th>
                  <th className="py-3 px-2 text-right">Attendance %</th>
                  <th className="py-3 px-2 text-right">Late Arrival</th>
                  <th className="py-3 px-2 text-right">Potential OT</th>
                  <th className="py-3 px-2 text-right">Approved OT</th>
                  <th className="py-3 px-2.5">Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {weeklyRows.length === 0 ? (
                  <tr>
                    <td colSpan={12} className="py-8 text-center text-[#64748B]">
                      No employees match the current filters.
                    </td>
                  </tr>
                ) : (
                  weeklyRows.map((row) => (
                    <tr
                      key={row.employee_id}
                      onClick={() => void openEmployeeDetail(row.employee_id)}
                      className="hover:bg-[#EAF3FF]/40 cursor-pointer transition-colors"
                      data-testid={`employee-row-${row.employee_id}`}
                    >
                      <td className="py-2.5 px-2.5 font-mono text-[11px] font-semibold text-[#1769D2]">
                        {row.employee_code}
                      </td>
                      <td className="py-2.5 px-2.5 font-semibold text-[#172B4D]">{row.employee_name}</td>
                      <td className="py-2.5 px-2.5 text-[#172B4D]">{row.team}</td>
                      <td className="py-2.5 px-2.5 text-[#64748B]">{row.project}</td>
                      <td className="py-2.5 px-2 text-right font-mono">{row.scheduled_hours}h</td>
                      <td className="py-2.5 px-2 text-right font-semibold text-[#172B4D]">
                        {row.attended_hours}h
                      </td>
                      <td className="py-2.5 px-2 text-center font-semibold">{row.attendance_days}</td>
                      <td className="py-2.5 px-2 text-right font-bold text-[#1769D2]">
                        {row.attendance_percentage}%
                      </td>
                      <td className="py-2.5 px-2 text-right text-amber-700 font-medium">
                        {formatDurationMinutes(row.late_arrival_minutes)}
                      </td>
                      <td className="py-2.5 px-2 text-right text-[#1769D2] font-medium">
                        {formatDurationMinutes(row.potential_ot_minutes)}
                      </td>
                      <td className="py-2.5 px-2 text-right text-emerald-700 font-semibold">
                        {formatDurationMinutes(row.approved_ot_minutes)}
                      </td>
                      <td className="py-2.5 px-2.5">
                        <span
                          className={`px-2 py-0.5 rounded-full border text-[10px] font-semibold ${statusPillClass(
                            row.attendance_status
                          )}`}
                        >
                          {row.attendance_status}
                        </span>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>

            <div className="px-4 py-3 border-t border-slate-200 bg-slate-50/70 flex flex-wrap items-center justify-between gap-2 text-xs text-[#64748B]">
              <span>
                Showing <b className="text-[#172B4D]">{startItem}</b>–
                <b className="text-[#172B4D]">{endItem}</b> of{' '}
                <b className="text-[#172B4D]">{pagination.total_items}</b> employees
              </span>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={pagination.page <= 1}
                  onClick={() => setPage((p) => Math.max(1, p - 1))}
                  className="px-2.5 py-1 rounded-lg border border-slate-200 bg-white disabled:opacity-40 hover:bg-slate-100 text-[#172B4D] font-semibold flex items-center gap-1"
                >
                  <ChevronLeft className="w-3.5 h-3.5" /> Prev
                </button>
                <span className="font-semibold text-[#172B4D]">
                  Page {pagination.page} of {pagination.total_pages}
                </span>
                <button
                  type="button"
                  disabled={pagination.page >= pagination.total_pages}
                  onClick={() => setPage((p) => Math.min(pagination.total_pages, p + 1))}
                  className="px-2.5 py-1 rounded-lg border border-slate-200 bg-white disabled:opacity-40 hover:bg-slate-100 text-[#172B4D] font-semibold flex items-center gap-1"
                >
                  Next <ChevronRight className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* TAB 2: OT APPROVALS & OVERTIME SETTINGS */}
      {subTab === 'overtime' && (
        <div className="space-y-5 text-xs">
          {/* OT Weekly/Monthly Summary + Export */}
          <div className="flex flex-wrap items-center justify-between gap-3 bg-white border border-slate-200 rounded-2xl p-4 shadow-sm">
            <div className="flex flex-wrap gap-6">
              <div>
                <div className="text-[10px] uppercase font-bold text-[#64748B]">Weekly Approved OT</div>
                <div className="text-base font-bold text-emerald-600">
                  {otSummary?.weekly_approved_ot_hours ?? 0}h
                </div>
              </div>
              <div>
                <div className="text-[10px] uppercase font-bold text-[#64748B]">Monthly Approved OT</div>
                <div className="text-base font-bold text-[#1769D2]">
                  {otSummary?.monthly_approved_ot_hours ?? 0}h
                </div>
              </div>
              <div>
                <div className="text-[10px] uppercase font-bold text-[#64748B]">Pending Review</div>
                <div className="text-base font-bold text-amber-600">{otSummary?.pending_count ?? 0}</div>
              </div>
              <div>
                <div className="text-[10px] uppercase font-bold text-[#64748B]">Rejected OT</div>
                <div className="text-base font-bold text-rose-600">{otSummary?.rejected_count ?? 0}</div>
              </div>
            </div>

            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => void handleExportOt('csv')}
                className="px-3 py-1.5 rounded-xl bg-white hover:bg-slate-50 border border-slate-200 font-semibold text-[#172B4D] flex items-center gap-1"
              >
                <Download className="w-3.5 h-3.5 text-[#1769D2]" /> Export CSV
              </button>
              <button
                type="button"
                onClick={() => void handleExportOt('xlsx')}
                className="px-3 py-1.5 rounded-xl bg-white hover:bg-slate-50 border border-slate-200 font-semibold text-[#172B4D] flex items-center gap-1"
              >
                <FileSpreadsheet className="w-3.5 h-3.5 text-emerald-600" /> Export Excel
              </button>
            </div>
          </div>

          {/* OT Filters */}
          <div className="flex flex-wrap items-center gap-2.5 bg-white border border-slate-200 rounded-2xl p-3 shadow-sm">
            <select
              value={otRecordStatusFilter}
              onChange={(e) => setOtRecordStatusFilter(e.target.value)}
              className="px-3 py-1.5 rounded-xl border border-slate-200 bg-white"
            >
              <option value="All">All OT Records</option>
              <option value="Pending">Pending</option>
              <option value="Needs Review">Needs Review</option>
              <option value="Approved">Approved</option>
              <option value="Rejected">Rejected</option>
              <option value="Cancelled">Cancelled</option>
            </select>
            <input
              type="date"
              value={otStartDate}
              onChange={(e) => setOtStartDate(e.target.value)}
              className="px-2.5 py-1.5 rounded-xl border border-slate-200"
              title="From Date"
            />
            <input
              type="date"
              value={otEndDate}
              onChange={(e) => setOtEndDate(e.target.value)}
              className="px-2.5 py-1.5 rounded-xl border border-slate-200"
              title="To Date"
            />
          </div>

          {/* OT Approval Queue Table */}
          <div className="bg-white border border-slate-200 rounded-2xl overflow-x-auto shadow-sm">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="bg-slate-50 border-b border-slate-200 text-[10px] uppercase text-[#64748B]">
                  <th className="py-2.5 px-3">Employee</th>
                  <th className="py-2.5 px-3">Date & Schedule</th>
                  <th className="py-2.5 px-3">Shift End → Actual End</th>
                  <th className="py-2.5 px-3 text-right">Potential OT</th>
                  <th className="py-2.5 px-3 text-right">Approved OT</th>
                  <th className="py-2.5 px-3">Status / Notes</th>
                  <th className="py-2.5 px-3 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {otRecords.length === 0 ? (
                  <tr>
                    <td colSpan={7} className="py-8 text-center text-[#64748B]">
                      No overtime records found for the current filters.
                    </td>
                  </tr>
                ) : (
                  otRecords.map((r) => (
                    <tr key={r.id} className="hover:bg-slate-50/70">
                      <td className="py-2.5 px-3">
                        <div className="font-semibold text-[#172B4D]">
                          {r.employee_name} ({r.employee_code})
                        </div>
                        <div className="text-[10px] text-[#64748B]">
                          {r.team} • {r.project}
                        </div>
                      </td>
                      <td className="py-2.5 px-3">
                        <div className="font-semibold">{r.calculation_date}</div>
                        <div className="text-[10px] text-[#64748B]">{r.schedule_label}</div>
                      </td>
                      <td className="py-2.5 px-3 font-mono text-[11px]">
                        {(r.scheduled_end_local || '—').slice(11)} → {(r.actual_end_local || '—').slice(11)}
                      </td>
                      <td className="py-2.5 px-3 text-right font-semibold text-[#1769D2]">
                        {formatDurationMinutes(r.potential_ot_minutes)}
                      </td>
                      <td className="py-2.5 px-3 text-right font-bold text-emerald-600">
                        {formatDurationMinutes(r.approved_ot_minutes)}
                      </td>
                      <td className="py-2.5 px-3">
                        <span
                          className={`px-2 py-0.5 rounded-full border text-[10px] font-semibold ${statusPillClass(
                            r.status
                          )}`}
                        >
                          {r.status}
                        </span>
                        {(r.rejection_reason || r.notes) && (
                          <div className="text-[10px] text-[#64748B] mt-1">
                            {r.rejection_reason || r.notes}
                          </div>
                        )}
                      </td>
                      <td className="py-2.5 px-3 text-right space-x-1.5 whitespace-nowrap">
                        {r.status !== 'Cancelled' && (
                          <>
                            <button
                              type="button"
                              onClick={() => {
                                setDecisionTarget(r);
                                setDecisionMode('Approved');
                                setDecisionMinutes(r.potential_ot_minutes || r.requested_ot_minutes || 0);
                                setDecisionReason('');
                              }}
                              className="px-2.5 py-1 rounded-lg bg-[#1769D2] hover:bg-[#1255AC] text-white font-semibold text-[11px]"
                            >
                              Approve
                            </button>
                            <button
                              type="button"
                              onClick={() => {
                                setDecisionTarget(r);
                                setDecisionMode('Rejected');
                                setDecisionMinutes(0);
                                setDecisionReason('');
                              }}
                              className="px-2.5 py-1 rounded-lg bg-rose-50 hover:bg-rose-100 text-rose-700 border border-rose-200 font-semibold text-[11px]"
                            >
                              Reject
                            </button>
                          </>
                        )}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>

          {/* Simple HR Overtime Settings */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
            <form
              onSubmit={handleSaveOtPolicy}
              className="bg-white border border-slate-200 rounded-2xl p-5 shadow-sm space-y-3"
            >
              <h3 className="text-sm font-bold text-[#172B4D]">Overtime Settings (Global / Team Policy)</h3>
              <div className="grid grid-cols-2 gap-2.5">
                <div className="col-span-2">
                  <label className="text-[10px] text-[#64748B] block mb-0.5">Target Policy Scope</label>
                  <select
                    value={policyForm.team_id}
                    onChange={(e) => setPolicyForm({ ...policyForm, team_id: e.target.value })}
                    className="w-full px-3 py-1.5 rounded-xl border border-slate-200 bg-white"
                  >
                    <option value="">Global Default Policy</option>
                    {schedules.map((s) => (
                      <option key={s.id} value={s.id}>
                        Team: {s.team_name}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="text-[10px] text-[#64748B] block mb-0.5">Minimum Eligible OT (min)</label>
                  <input
                    type="number"
                    min={0}
                    max={240}
                    value={policyForm.minimum_ot_minutes}
                    onChange={(e) =>
                      setPolicyForm({ ...policyForm, minimum_ot_minutes: Number(e.target.value) })
                    }
                    className="w-full px-3 py-1.5 rounded-xl border border-slate-200"
                  />
                </div>

                <div>
                  <label className="text-[10px] text-[#64748B] block mb-0.5">OT Rounding Policy</label>
                  <select
                    value={policyForm.rounding_minutes}
                    onChange={(e) =>
                      setPolicyForm({ ...policyForm, rounding_minutes: Number(e.target.value) })
                    }
                    className="w-full px-3 py-1.5 rounded-xl border border-slate-200 bg-white"
                  >
                    <option value={0}>Exact Minutes (No Rounding)</option>
                    <option value={15}>15-Minute Increments</option>
                    <option value={30}>30-Minute Increments</option>
                    <option value={60}>60-Minute Increments</option>
                  </select>
                </div>

                <div className="col-span-2">
                  <label className="text-[10px] text-[#64748B] block mb-0.5">OT Calculation Start Point</label>
                  <select
                    value={policyForm.ot_start_point}
                    onChange={(e) => setPolicyForm({ ...policyForm, ot_start_point: e.target.value })}
                    className="w-full px-3 py-1.5 rounded-xl border border-slate-200 bg-white"
                  >
                    <option value="scheduled_end">After Scheduled Shift End</option>
                    <option value="after_min_hours">After Minimum Daily Working Hours</option>
                  </select>
                </div>

                <label className="flex items-center gap-2 col-span-1 pt-1">
                  <input
                    type="checkbox"
                    checked={policyForm.enabled}
                    onChange={(e) => setPolicyForm({ ...policyForm, enabled: e.target.checked })}
                  />
                  <span>Enable OT Tracking</span>
                </label>

                <label className="flex items-center gap-2 col-span-1 pt-1">
                  <input
                    type="checkbox"
                    checked={policyForm.approval_required}
                    onChange={(e) =>
                      setPolicyForm({ ...policyForm, approval_required: e.target.checked })
                    }
                  />
                  <span>HR Approval Required</span>
                </label>

                <label className="flex items-center gap-2 col-span-1">
                  <input
                    type="checkbox"
                    checked={policyForm.holiday_ot_enabled}
                    onChange={(e) =>
                      setPolicyForm({ ...policyForm, holiday_ot_enabled: e.target.checked })
                    }
                  />
                  <span>Holiday & Weekly-Off OT</span>
                </label>

                <label className="flex items-center gap-2 col-span-1">
                  <input
                    type="checkbox"
                    checked={policyForm.allow_employee_requests}
                    onChange={(e) =>
                      setPolicyForm({ ...policyForm, allow_employee_requests: e.target.checked })
                    }
                  />
                  <span>Allow Employee OT Requests</span>
                </label>
              </div>
              <button
                type="submit"
                className="w-full px-4 py-2 rounded-xl bg-[#1769D2] hover:bg-[#1255AC] text-white font-semibold"
              >
                Save Overtime Policy
              </button>
            </form>

            <div className="bg-white border border-slate-200 rounded-2xl p-5 shadow-sm space-y-2.5">
              <h3 className="text-sm font-bold text-[#172B4D]">Configured OT Policies</h3>
              {otPolicies.map((p) => (
                <div key={p.id} className="p-3 rounded-xl border border-slate-200 bg-slate-50/50 space-y-1">
                  <div className="flex items-center justify-between">
                    <span className="font-bold text-[#172B4D]">{p.team_name}</span>
                    <span
                      className={`px-2 py-0.5 rounded-full text-[10px] font-semibold border ${
                        p.enabled
                          ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                          : 'bg-slate-100 text-slate-600 border-slate-200'
                      }`}
                    >
                      {p.enabled ? 'Enabled' : 'Disabled'}
                    </span>
                  </div>
                  <div className="text-[11px] text-[#64748B]">
                    Min OT: <b>{p.minimum_ot_minutes}m</b> • Rounding:{' '}
                    <b>{p.rounding_minutes ? `${p.rounding_minutes}m` : 'Exact'}</b> • Holiday OT:{' '}
                    <b>{p.holiday_ot_enabled ? 'Yes' : 'No'}</b> • Approval:{' '}
                    <b>{p.approval_required ? 'HR Required' : 'Auto'}</b>
                  </div>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* TAB 3: SCHEDULES & EXCEPTIONS */}
      {subTab === 'schedules' && (
        <div className="space-y-5">
          <div className="grid grid-cols-1 lg:grid-cols-3 gap-5">
            <form
              onSubmit={handleSaveSchedule}
              className="bg-white border border-slate-200 rounded-2xl p-5 shadow-sm space-y-3 text-xs"
            >
              <h3 className="text-sm font-bold text-[#172B4D]">Configure Team Schedule & Target</h3>
              <div className="space-y-2.5">
                <input
                  required
                  placeholder="Team Name (e.g. Core Product)"
                  value={schedForm.team_name}
                  onChange={(e) => setSchedForm({ ...schedForm, team_name: e.target.value })}
                  className="w-full px-3 py-2 rounded-xl border border-slate-200 outline-none focus:border-[#1769D2]"
                />
                <input
                  placeholder="Default Project"
                  value={schedForm.project_name}
                  onChange={(e) => setSchedForm({ ...schedForm, project_name: e.target.value })}
                  className="w-full px-3 py-2 rounded-xl border border-slate-200 outline-none focus:border-[#1769D2]"
                />
                <div>
                  <label className="text-[10px] text-[#64748B] block mb-1">Working Days</label>
                  <div className="flex flex-wrap gap-1">
                    {WEEKDAY_NAMES.map((dayLabel, idx) => {
                      const checked = schedForm.working_days.includes(idx);
                      return (
                        <button
                          key={dayLabel}
                          type="button"
                          onClick={() =>
                            setSchedForm({
                              ...schedForm,
                              working_days: checked
                                ? schedForm.working_days.filter((d) => d !== idx)
                                : [...schedForm.working_days, idx].sort(),
                            })
                          }
                          className={`px-2 py-1 rounded-lg border text-[10px] font-semibold ${
                            checked
                              ? 'bg-[#EAF3FF] border-[#1769D2] text-[#1769D2]'
                              : 'bg-white border-slate-200 text-[#64748B]'
                          }`}
                        >
                          {dayLabel}
                        </button>
                      );
                    })}
                  </div>
                </div>
                <div className="grid grid-cols-2 gap-2">
                  <div>
                    <label className="text-[10px] text-[#64748B] block mb-0.5">Start Time</label>
                    <input
                      type="time"
                      value={schedForm.start_time}
                      onChange={(e) => setSchedForm({ ...schedForm, start_time: e.target.value })}
                      className="w-full px-2.5 py-1.5 rounded-xl border border-slate-200"
                    />
                  </div>
                  <div>
                    <label className="text-[10px] text-[#64748B] block mb-0.5">End Time</label>
                    <input
                      type="time"
                      value={schedForm.end_time}
                      onChange={(e) => setSchedForm({ ...schedForm, end_time: e.target.value })}
                      className="w-full px-2.5 py-1.5 rounded-xl border border-slate-200"
                    />
                  </div>
                  <div>
                    <label className="text-[10px] text-[#64748B] block mb-0.5">Daily Target (min)</label>
                    <input
                      type="number"
                      value={schedForm.min_working_minutes}
                      onChange={(e) =>
                        setSchedForm({ ...schedForm, min_working_minutes: Number(e.target.value) })
                      }
                      className="w-full px-2.5 py-1.5 rounded-xl border border-slate-200"
                    />
                  </div>
                  <div>
                    <label className="text-[10px] text-[#64748B] block mb-0.5">Weekly Target (%)</label>
                    <input
                      type="number"
                      min={10}
                      max={100}
                      value={schedForm.weekly_target_percentage}
                      onChange={(e) =>
                        setSchedForm({
                          ...schedForm,
                          weekly_target_percentage: Number(e.target.value),
                        })
                      }
                      className="w-full px-2.5 py-1.5 rounded-xl border border-slate-200"
                    />
                  </div>
                </div>
                <div>
                  <label className="text-[10px] text-[#64748B] block mb-0.5">Timezone (IANA)</label>
                  <input
                    value={schedForm.timezone}
                    onChange={(e) => setSchedForm({ ...schedForm, timezone: e.target.value })}
                    placeholder="Asia/Kolkata or UTC"
                    className="w-full px-3 py-1.5 rounded-xl border border-slate-200"
                  />
                </div>
                <div>
                  <label className="text-[10px] text-[#64748B] block mb-0.5">Holidays (YYYY-MM-DD)</label>
                  <input
                    value={schedForm.holiday_dates_text}
                    onChange={(e) => setSchedForm({ ...schedForm, holiday_dates_text: e.target.value })}
                    placeholder="2026-12-25, 2027-01-01"
                    className="w-full px-3 py-1.5 rounded-xl border border-slate-200"
                  />
                </div>
              </div>
              <button
                type="submit"
                className="w-full px-4 py-2 rounded-xl bg-[#1769D2] hover:bg-[#1255AC] text-white font-semibold"
              >
                Save Team Schedule
              </button>
            </form>

            <form
              onSubmit={handleAssignTeam}
              className="bg-white border border-slate-200 rounded-2xl p-5 shadow-sm space-y-3 text-xs"
            >
              <h3 className="text-sm font-bold text-[#172B4D]">Assign Employee to Team & Project</h3>
              <div className="space-y-2.5">
                <select
                  required
                  value={allocForm.employee_id}
                  onChange={(e) => setAllocForm({ ...allocForm, employee_id: e.target.value })}
                  className="w-full px-3 py-2 rounded-xl border border-slate-200 bg-white"
                >
                  <option value="">Select Employee...</option>
                  {employeesList.map((e) => (
                    <option key={e.id} value={e.id}>
                      {e.full_name} ({e.employee_code || e.email})
                    </option>
                  ))}
                </select>

                <select
                  required
                  value={allocForm.team_name}
                  onChange={(e) => setAllocForm({ ...allocForm, team_name: e.target.value })}
                  className="w-full px-3 py-2 rounded-xl border border-slate-200 bg-white"
                >
                  <option value="">Select Team Schedule...</option>
                  {schedules.map((s) => (
                    <option key={s.id} value={s.team_name}>
                      {s.team_name} ({s.start_time}-{s.end_time}, Target {s.weekly_target_percentage}%)
                    </option>
                  ))}
                </select>

                <input
                  placeholder="Project Assignment"
                  value={allocForm.project_name}
                  onChange={(e) => setAllocForm({ ...allocForm, project_name: e.target.value })}
                  className="w-full px-3 py-2 rounded-xl border border-slate-200"
                />
                <div>
                  <label className="text-[10px] text-[#64748B] block mb-0.5">Effective From</label>
                  <input
                    type="date"
                    value={allocForm.effective_from}
                    onChange={(e) => setAllocForm({ ...allocForm, effective_from: e.target.value })}
                    className="w-full px-3 py-1.5 rounded-xl border border-slate-200"
                  />
                </div>
              </div>
              <button
                type="submit"
                className="w-full px-4 py-2 rounded-xl bg-[#1769D2] hover:bg-[#1255AC] text-white font-semibold"
              >
                Assign Effective Schedule
              </button>
            </form>

            <form
              onSubmit={handleCreateException}
              className="bg-white border border-slate-200 rounded-2xl p-5 shadow-sm space-y-3 text-xs"
            >
              <h3 className="text-sm font-bold text-[#172B4D]">Approved Leave & Exceptions</h3>
              <div className="space-y-2.5">
                <select
                  required
                  value={excForm.employee_id}
                  onChange={(e) => setExcForm({ ...excForm, employee_id: e.target.value })}
                  className="w-full px-3 py-2 rounded-xl border border-slate-200 bg-white"
                >
                  <option value="">Select Employee...</option>
                  {employeesList.map((e) => (
                    <option key={e.id} value={e.id}>
                      {e.full_name} ({e.employee_code || e.email})
                    </option>
                  ))}
                </select>

                <select
                  value={excForm.exception_type}
                  onChange={(e) => setExcForm({ ...excForm, exception_type: e.target.value })}
                  className="w-full px-3 py-2 rounded-xl border border-slate-200 bg-white"
                >
                  <option value="approved_leave">Approved Leave</option>
                  <option value="holiday">Company Holiday Override</option>
                  <option value="schedule_override">Schedule Override</option>
                  <option value="excused_late">Excused Late Arrival</option>
                </select>

                <input
                  type="date"
                  required
                  value={excForm.exception_date}
                  onChange={(e) => setExcForm({ ...excForm, exception_date: e.target.value })}
                  className="w-full px-3 py-1.5 rounded-xl border border-slate-200"
                />

                <input
                  required
                  minLength={3}
                  placeholder="Reason / Approval Notes"
                  value={excForm.reason}
                  onChange={(e) => setExcForm({ ...excForm, reason: e.target.value })}
                  className="w-full px-3 py-2 rounded-xl border border-slate-200"
                />
              </div>
              <button
                type="submit"
                className="w-full px-4 py-2 rounded-xl bg-[#1769D2] hover:bg-[#1255AC] text-white font-semibold"
              >
                Add Exception / Leave
              </button>
            </form>
          </div>

          <div className="bg-white border border-slate-200 rounded-2xl p-4 shadow-sm text-xs">
            <h3 className="text-sm font-bold text-[#172B4D] mb-2">Active Team Schedules</h3>
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-2.5">
              {schedules.map((s) => (
                <div key={s.id} className="p-3 rounded-xl border border-slate-200 bg-slate-50/50 space-y-1">
                  <div className="flex items-center justify-between">
                    <span className="font-bold text-[#172B4D]">{s.team_name}</span>
                    <span className="px-2 py-0.5 rounded-full bg-[#EAF3FF] text-[#1769D2] font-bold text-[10px]">
                      Target {s.weekly_target_percentage}%
                    </span>
                  </div>
                  <div className="text-[11px] text-[#64748B]">
                    {s.start_time}–{s.end_time} ({s.timezone}) • {s.min_working_minutes}m/day
                  </div>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* TAB 4: REGISTERED DEVICES */}
      {subTab === 'devices' && (
        <div className="space-y-5 text-xs">
          <div className="bg-white border border-slate-200 rounded-2xl p-4 shadow-sm space-y-3">
            <h3 className="text-sm font-bold text-[#172B4D]">
              Employee Registered Computers (1 Active Device per Employee)
            </h3>
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="bg-slate-50 border-b border-slate-200 text-[10px] uppercase text-[#64748B]">
                    <th className="py-2 px-3">Employee</th>
                    <th className="py-2 px-3">Device ID</th>
                    <th className="py-2 px-3">Label / OS</th>
                    <th className="py-2 px-3">Reason</th>
                    <th className="py-2 px-3">Status</th>
                    <th className="py-2 px-3 text-right">Action</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {devices.map((d) => (
                    <tr key={d.id}>
                      <td className="py-2 px-3 font-semibold">
                        {d.employee_name} ({d.employee_code || d.employee_id})
                      </td>
                      <td className="py-2 px-3 font-mono text-[11px]">{d.device_registration_id}</td>
                      <td className="py-2 px-3">
                        {d.device_label} • {d.os_version}
                      </td>
                      <td className="py-2 px-3 text-[#64748B]">{d.replacement_reason || '—'}</td>
                      <td className="py-2 px-3">
                        <span
                          className={`px-2 py-0.5 rounded-full border text-[10px] font-bold uppercase ${
                            d.status === 'active'
                              ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                              : d.status === 'pending'
                                ? 'bg-amber-50 text-amber-700 border-amber-200'
                                : 'bg-slate-100 text-slate-600 border-slate-200'
                          }`}
                        >
                          {d.status}
                        </span>
                      </td>
                      <td className="py-2 px-3 text-right space-x-1.5">
                        {d.status === 'pending' && (
                          <button
                            type="button"
                            onClick={() => void handleDeviceAction(d.id, 'approve')}
                            className="px-2.5 py-1 rounded-lg bg-[#1769D2] text-white font-semibold text-[11px]"
                          >
                            Approve
                          </button>
                        )}
                        {d.status === 'active' && (
                          <button
                            type="button"
                            onClick={() => void handleDeviceAction(d.id, 'deactivate')}
                            className="px-2.5 py-1 rounded-lg bg-red-50 text-red-700 border border-red-200 font-semibold text-[11px]"
                          >
                            Deactivate
                          </button>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>

          {auditLogs.length > 0 && (
            <div className="bg-white border border-slate-200 rounded-2xl p-4 shadow-sm space-y-2">
              <h3 className="text-sm font-bold text-[#172B4D]">Recent Attendance & OT Audit Log</h3>
              <div className="max-h-56 overflow-y-auto divide-y divide-slate-100">
                {auditLogs.map((a) => (
                  <div key={a.id} className="py-2 flex items-start justify-between gap-3">
                    <div>
                      <span className="font-bold text-[#1769D2]">{a.hr_action}</span>{' '}
                      {a.employee_name && <span>• {a.employee_name}</span>}
                      <p className="text-[11px] text-[#64748B]">Reason: {a.reason}</p>
                    </div>
                    <div className="text-[10px] text-[#64748B] whitespace-nowrap">
                      {a.actor_name} • {new Date(a.timestamp).toLocaleString()}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      )}

      {/* EMPLOYEE WEEKLY DETAILS MODAL */}
      {detailData && (
        <div
          className="fixed inset-0 z-50 bg-slate-900/35 flex items-center justify-center p-4"
          onClick={() => setDetailData(null)}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            data-testid="employee-weekly-detail-modal"
            className="bg-white border border-slate-200 rounded-2xl p-5 w-full max-w-3xl max-h-[85vh] overflow-y-auto shadow-2xl space-y-4 text-xs"
          >
            <div className="flex items-center justify-between border-b border-slate-200 pb-3">
              <div>
                <h3 className="text-sm font-bold text-[#172B4D]">
                  {detailData.employee.full_name} ({detailData.employee.employee_code})
                </h3>
                <p className="text-[11px] text-[#64748B]">
                  {detailData.employee.team} • {detailData.employee.project} • Shift{' '}
                  {detailData.schedule?.start_time || '09:00'}–{detailData.schedule?.end_time || '18:00'} (
                  {detailData.schedule?.timezone || 'UTC'})
                </p>
              </div>
              <button
                type="button"
                aria-label="Close Details"
                data-testid="close-detail-modal-btn"
                onClick={(e) => {
                  e.stopPropagation();
                  setDetailData(null);
                }}
                className="p-2 rounded-lg hover:bg-slate-100 cursor-pointer shrink-0"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
              <div className="p-3 rounded-xl bg-slate-50 border border-slate-200">
                <div className="text-[10px] text-[#64748B] uppercase font-bold">Attended / Scheduled</div>
                <div className="text-base font-bold text-[#172B4D]">
                  {detailData.weekly_summary.attended_hours}h / {detailData.weekly_summary.scheduled_hours}h
                </div>
              </div>
              <div className="p-3 rounded-xl bg-slate-50 border border-slate-200">
                <div className="text-[10px] text-[#64748B] uppercase font-bold">Attendance %</div>
                <div className="text-base font-bold text-[#1769D2]">
                  {detailData.weekly_summary.attendance_percentage}%
                </div>
                <div className="text-[10px] text-[#64748B]">
                  Target: {detailData.weekly_summary.weekly_target_percentage}% ({detailData.weekly_summary.attendance_days} days)
                </div>
              </div>
              <div className="p-3 rounded-xl bg-slate-50 border border-slate-200">
                <div className="text-[10px] text-[#64748B] uppercase font-bold">Late Arrival</div>
                <div className="text-base font-bold text-amber-600">
                  {formatDurationMinutes(detailData.weekly_summary.late_arrival_minutes || 0)}
                </div>
              </div>
              <div className="p-3 rounded-xl bg-slate-50 border border-slate-200">
                <div className="text-[10px] text-[#64748B] uppercase font-bold">Potential / Approved OT</div>
                <div className="text-base font-bold text-emerald-600">
                  {formatDurationMinutes(detailData.weekly_summary.potential_ot_minutes || 0)} /{' '}
                  {formatDurationMinutes(detailData.weekly_summary.approved_ot_minutes || 0)}
                </div>
              </div>
            </div>

            {(detailData.daily_breakdown || []).length > 0 && (
              <div className="space-y-2">
                <h4 className="font-bold text-[#172B4D]">Verified Shift & OT Log</h4>
                <div className="border border-slate-200 rounded-xl overflow-x-auto">
                  <table className="w-full text-left border-collapse text-[11px]">
                    <thead>
                      <tr className="bg-slate-50 border-b border-slate-200 text-[#64748B] text-[10px] uppercase">
                        <th className="py-2 px-2.5">Date</th>
                        <th className="py-2 px-2.5">Login → Logout</th>
                        <th className="py-2 px-2 text-right">Worked</th>
                        <th className="py-2 px-2 text-right">Late</th>
                        <th className="py-2 px-2 text-right">Early</th>
                        <th className="py-2 px-2 text-right">Potential OT</th>
                        <th className="py-2 px-2 text-right">Approved OT</th>
                        <th className="py-2 px-2.5">Status</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {detailData.daily_breakdown.map((d: any) => (
                        <tr key={d.id}>
                          <td className="py-2 px-2.5 font-semibold">{d.attendance_date}</td>
                          <td className="py-2 px-2.5 font-mono">
                            {d.actual_login_local ? d.actual_login_local.slice(11) : '—'} →{' '}
                            {d.actual_logout_local ? d.actual_logout_local.slice(11) : '—'}
                          </td>
                          <td className="py-2 px-2 text-right">{d.working_hours}h</td>
                          <td className="py-2 px-2 text-right text-amber-700">{d.late_minutes}m</td>
                          <td className="py-2 px-2 text-right text-[#64748B]">{d.early_departure_minutes}m</td>
                          <td className="py-2 px-2 text-right text-[#1769D2]">{d.potential_ot_minutes}m</td>
                          <td className="py-2 px-2 text-right text-emerald-700 font-semibold">
                            {d.approved_ot_minutes}m
                          </td>
                          <td className="py-2 px-2.5">{d.ot_status !== 'No OT' ? d.ot_status : d.status}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            )}

            {(detailData.incomplete_sessions || []).length > 0 && (
              <div className="space-y-2">
                <h4 className="font-bold text-[#172B4D]">
                  Incomplete / Estimated Sessions ({detailData.incomplete_sessions.length})
                </h4>
                <div className="border border-amber-200 bg-amber-50/50 rounded-xl divide-y divide-amber-100">
                  {detailData.incomplete_sessions.map((s: any) => (
                    <div
                      key={s.id}
                      className="px-3 py-2 flex items-center justify-between gap-2"
                    >
                      <div>
                        <span className="font-semibold text-[#172B4D]">{s.attendance_date}</span>
                        <span className="text-[#64748B] ml-2">
                          {s.active_minutes}m ({s.status}
                          {s.is_estimated ? ', estimated' : ''})
                        </span>
                      </div>
                      <button
                        type="button"
                        onClick={() => void handleResolveSession(s.id, detailData.employee.id)}
                        className="px-2.5 py-1 rounded-lg bg-[#1769D2] hover:bg-[#1255AC] text-white font-semibold text-[11px]"
                      >
                        Mark Reviewed
                      </button>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        </div>
      )}

      {/* OT DECISION MODAL */}
      {decisionTarget && (
        <div
          className="fixed inset-0 z-50 bg-slate-900/35 flex items-center justify-center p-4"
          onClick={() => setDecisionTarget(null)}
        >
          <form
            onClick={(e) => e.stopPropagation()}
            onSubmit={handleSubmitDecision}
            className="bg-white border border-slate-200 rounded-2xl p-5 w-full max-w-md shadow-2xl space-y-3 text-xs"
          >
            <h3 className="text-sm font-bold text-[#172B4D]">
              {decisionMode === 'Approved' ? 'Approve Overtime' : 'Reject Overtime'} —{' '}
              {decisionTarget.employee_name}
            </h3>
            <p className="text-[11px] text-[#64748B]">
              Date: {decisionTarget.calculation_date} • Verified Potential OT:{' '}
              <b>{decisionTarget.potential_ot_minutes}m</b>
            </p>

            {decisionMode === 'Approved' && (
              <div>
                <label className="text-[11px] font-semibold text-[#172B4D] block mb-1">
                  Approved OT Minutes
                </label>
                <input
                  type="number"
                  min={1}
                  max={720}
                  required
                  value={decisionMinutes}
                  onChange={(e) => setDecisionMinutes(Number(e.target.value))}
                  className="w-full px-3 py-2 rounded-xl border border-slate-200"
                />
              </div>
            )}

            <div>
              <label className="text-[11px] font-semibold text-[#172B4D] block mb-1">
                {decisionMode === 'Rejected' ? 'Rejection Reason (Required)' : 'HR Comment (Optional)'}
              </label>
              <textarea
                required={decisionMode === 'Rejected'}
                rows={3}
                value={decisionReason}
                onChange={(e) => setDecisionReason(e.target.value)}
                placeholder={
                  decisionMode === 'Rejected'
                    ? 'Explain reason for rejecting overtime...'
                    : 'Optional approval notes...'
                }
                className="w-full px-3 py-2 rounded-xl border border-slate-200 outline-none focus:border-[#1769D2]"
              />
            </div>

            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setDecisionTarget(null)}
                className="px-3 py-1.5 rounded-xl border border-slate-200 text-[#172B4D] font-semibold"
              >
                Cancel
              </button>
              <button
                type="submit"
                className={`px-4 py-1.5 rounded-xl text-white font-semibold ${
                  decisionMode === 'Approved'
                    ? 'bg-[#1769D2] hover:bg-[#1255AC]'
                    : 'bg-rose-600 hover:bg-rose-700'
                }`}
              >
                Confirm {decisionMode}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
};
