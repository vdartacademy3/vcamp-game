import React, { useEffect, useMemo, useState } from 'react';
import { apiClient } from '../services/apiClient';
import { useAuthStore } from '../stores/authStore';
import {
  Users,
  UserPlus,
  Shield,
  Key,
  AlertCircle,
  CheckCircle2,
  RefreshCw,
  Search,
  BadgeCheck,
  Briefcase,
  FolderKanban,
  Clock,
  Pencil,
} from 'lucide-react';

interface EmployeeRecord {
  id: number;
  employee_code?: string | null;
  email: string;
  username: string;
  full_name: string;
  role: 'SUPER_ADMIN' | 'ADMIN' | 'EMPLOYEE';
  team?: string | null;
  project?: string | null;
  attendance_status?: string | null;
  last_activity?: string | null;
  is_active: boolean;
  created_at: string;
}

const ATTENDANCE_OPTIONS = ['Present', 'Remote', 'In Meeting', 'On Leave', 'Active'];

function formatLastActivity(iso?: string | null): string {
  if (!iso) return 'No activity recorded';
  try {
    return new Date(iso).toLocaleString([], {
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    });
  } catch {
    return 'No activity recorded';
  }
}

export const EmployeeManagementModule: React.FC = () => {
  const { employee: currentUser } = useAuthStore();
  const isAdmin = currentUser?.role === 'ADMIN' || currentUser?.role === 'SUPER_ADMIN';

  const [employees, setEmployees] = useState<EmployeeRecord[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);
  const [searchTerm, setSearchTerm] = useState('');
  const [attendanceFilter, setAttendanceFilter] = useState<string>('all');

  const [showAddModal, setShowAddModal] = useState(false);
  const [newForm, setNewForm] = useState({
    email: '',
    username: '',
    full_name: '',
    password: '',
    role: 'EMPLOYEE',
    employee_code: '',
    team: '',
    project: '',
    attendance_status: 'Present',
  });

  const [editTarget, setEditTarget] = useState<EmployeeRecord | null>(null);
  const [editForm, setEditForm] = useState({
    full_name: '',
    employee_code: '',
    team: '',
    project: '',
    attendance_status: 'Present',
  });

  const [resetTargetId, setResetTargetId] = useState<number | null>(null);
  const [newPassword, setNewPassword] = useState('');

  const fetchEmployees = async () => {
    if (!isAdmin) return;
    setLoading(true);
    setError(null);
    try {
      const data = await apiClient.get('/employees');
      setEmployees(Array.isArray(data) ? data : []);
    } catch (err: any) {
      setError(err.message || 'Failed to fetch employees');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (isAdmin) {
      fetchEmployees();
    }
  }, [isAdmin]);

  const handleCreateEmployee = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    try {
      await apiClient.post('/employees', {
        ...newForm,
        employee_code: newForm.employee_code.trim() || null,
        team: newForm.team.trim() || null,
        project: newForm.project.trim() || null,
      });
      setSuccess(`Employee "${newForm.full_name}" registered successfully.`);
      setShowAddModal(false);
      setNewForm({
        email: '',
        username: '',
        full_name: '',
        password: '',
        role: 'EMPLOYEE',
        employee_code: '',
        team: '',
        project: '',
        attendance_status: 'Present',
      });
      fetchEmployees();
      setTimeout(() => setSuccess(null), 3000);
    } catch (err: any) {
      setError(err.message || 'Failed to create employee');
    }
  };

  const openEditModal = (emp: EmployeeRecord) => {
    setEditTarget(emp);
    setEditForm({
      full_name: emp.full_name || '',
      employee_code: emp.employee_code || '',
      team: emp.team || '',
      project: emp.project || '',
      attendance_status: emp.attendance_status || 'Active',
    });
  };

  const handleUpdateEmployee = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editTarget) return;
    setError(null);
    try {
      await apiClient.put(`/employees/${editTarget.id}`, {
        full_name: editForm.full_name.trim(),
        employee_code: editForm.employee_code.trim(),
        team: editForm.team.trim(),
        project: editForm.project.trim(),
        attendance_status: editForm.attendance_status,
      });
      setSuccess(`Updated employee record for "${editForm.full_name}".`);
      setEditTarget(null);
      fetchEmployees();
      setTimeout(() => setSuccess(null), 3000);
    } catch (err: any) {
      setError(err.message || 'Failed to update employee');
    }
  };

  const handleToggleStatus = async (emp: EmployeeRecord) => {
    if (emp.is_active && !window.confirm(`Deactivate "${emp.full_name}"? Their active sessions will be blocked from signing in.`)) {
      return;
    }
    try {
      await apiClient.put(`/employees/${emp.id}`, {
        is_active: !emp.is_active,
      });
      fetchEmployees();
      setSuccess('Employee account status updated.');
      setTimeout(() => setSuccess(null), 2500);
    } catch (err: any) {
      setError(err.message || 'Failed to update employee status');
    }
  };

  const handleResetPassword = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!resetTargetId || !newPassword) return;
    try {
      await apiClient.post(`/employees/${resetTargetId}/reset-password`, {
        new_password: newPassword,
      });
      setSuccess('Password updated successfully.');
      setResetTargetId(null);
      setNewPassword('');
      setTimeout(() => setSuccess(null), 2500);
    } catch (err: any) {
      setError(err.message || 'Failed to reset password');
    }
  };

  if (!isAdmin) {
    return (
      <div className="p-8 rounded-xl bg-white border border-slate-200 text-center space-y-3 shadow-sm">
        <div className="inline-flex p-3 rounded-full bg-amber-50 border border-amber-200 text-amber-600">
          <Shield className="w-7 h-7" />
        </div>
        <h3 className="text-base font-bold text-[#172B4D]">Administrator Access Required</h3>
        <p className="text-xs text-[#64748B] max-w-md mx-auto">
          The employee directory and allocation module is restricted to Administrators and Super Admins.
        </p>
      </div>
    );
  }

  const filteredEmployees = useMemo(() => {
    const term = searchTerm.trim().toLowerCase();
    return employees.filter((e) => {
      const matchesAttendance =
        attendanceFilter === 'all' ||
        (e.attendance_status || '').toLowerCase() === attendanceFilter.toLowerCase();
      if (!matchesAttendance) return false;
      if (!term) return true;
      return (
        e.full_name?.toLowerCase().includes(term) ||
        e.email?.toLowerCase().includes(term) ||
        e.username?.toLowerCase().includes(term) ||
        (e.employee_code || '').toLowerCase().includes(term) ||
        (e.team || '').toLowerCase().includes(term) ||
        (e.project || '').toLowerCase().includes(term) ||
        (e.attendance_status || '').toLowerCase().includes(term)
      );
    });
  }, [employees, attendanceFilter, searchTerm]);

  const attendanceBadgeClass = (status?: string | null) => {
    const s = (status || '').toLowerCase();
    if (s === 'present' || s === 'active') return 'bg-emerald-50 text-emerald-700 border-emerald-200';
    if (s === 'remote') return 'bg-[#EAF3FF] text-[#1769D2] border-[#1769D2]/20';
    if (s === 'in meeting') return 'bg-amber-50 text-amber-700 border-amber-200';
    if (s === 'on leave') return 'bg-slate-100 text-[#64748B] border-slate-200';
    return 'bg-slate-100 text-[#64748B] border-slate-200';
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h2 className="text-lg font-bold text-[#172B4D] flex items-center gap-2">
            <Users className="w-5 h-5 text-[#1769D2]" /> Employee Directory & Allocation
          </h2>
          <p className="text-xs text-[#64748B]">
            Search and manage employees by Employee ID, team, project assignment, and attendance status.
          </p>
        </div>

        <div className="flex items-center gap-2">
          <button
            onClick={() => setShowAddModal(true)}
            className="flex items-center gap-2 px-3.5 py-2 rounded-lg bg-[#1769D2] hover:bg-[#1255AC] text-white font-semibold text-xs transition-colors shadow-sm"
          >
            <UserPlus className="w-4 h-4" /> Add Employee
          </button>
          <button
            onClick={fetchEmployees}
            disabled={loading}
            className="p-2 rounded-lg bg-white border border-slate-200 hover:bg-slate-50 text-[#64748B]"
            title="Refresh Employee Directory"
          >
            <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
          </button>
        </div>
      </div>

      {success && (
        <div className="flex items-center gap-2 p-3 rounded-lg bg-emerald-50 border border-emerald-200 text-emerald-800 text-xs">
          <CheckCircle2 className="w-4 h-4 shrink-0 text-emerald-600" />
          <span>{success}</span>
        </div>
      )}
      {error && (
        <div className="flex items-center gap-2 p-3 rounded-lg bg-red-50 border border-red-200 text-red-700 text-xs">
          <AlertCircle className="w-4 h-4 shrink-0 text-red-600" />
          <span>{error}</span>
        </div>
      )}

      <div className="flex flex-wrap items-center gap-3">
        <div className="relative flex-1 min-w-[240px]">
          <Search className="w-4 h-4 text-[#64748B] absolute left-3.5 top-3" />
          <input
            type="text"
            value={searchTerm}
            onChange={(e) => setSearchTerm(e.target.value)}
            placeholder="Search by Employee ID, name, team, project, or email..."
            className="w-full pl-10 pr-4 py-2.5 rounded-lg bg-white border border-slate-200 focus:border-[#1769D2] text-xs text-[#172B4D] placeholder-slate-400 outline-none shadow-sm"
          />
        </div>

        <select
          value={attendanceFilter}
          onChange={(e) => setAttendanceFilter(e.target.value)}
          aria-label="Filter by Attendance Status"
          className="px-3 py-2.5 rounded-lg bg-white border border-slate-200 focus:border-[#1769D2] text-xs text-[#172B4D] outline-none shadow-sm"
        >
          <option value="all">All Attendance Statuses</option>
          {ATTENDANCE_OPTIONS.map((opt) => (
            <option key={opt} value={opt}>
              {opt}
            </option>
          ))}
        </select>
      </div>

      <div className="rounded-xl border border-slate-200 bg-white overflow-hidden shadow-sm">
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="bg-slate-50 text-[#64748B] uppercase tracking-wider text-[10px] border-b border-slate-200">
              <tr>
                <th className="p-3.5">Employee Name</th>
                <th className="p-3.5">Employee ID</th>
                <th className="p-3.5">Team</th>
                <th className="p-3.5">Project</th>
                <th className="p-3.5">Attendance Status</th>
                <th className="p-3.5">Last Activity</th>
                <th className="p-3.5 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {filteredEmployees.map((emp) => (
                <tr key={emp.id} className="hover:bg-[#EAF3FF]/40 transition-colors">
                  <td className="p-3.5">
                    <div className="flex items-center gap-2">
                      <span className="font-semibold text-[#172B4D]">{emp.full_name}</span>
                      <span
                        className={`px-1.5 py-0.5 rounded text-[9px] font-bold uppercase border ${
                          emp.role === 'SUPER_ADMIN'
                            ? 'bg-indigo-50 text-indigo-700 border-indigo-200'
                            : emp.role === 'ADMIN'
                            ? 'bg-[#EAF3FF] text-[#1769D2] border-[#1769D2]/20'
                            : 'bg-slate-100 text-[#64748B] border-slate-200'
                        }`}
                      >
                        {emp.role}
                      </span>
                    </div>
                    <div className="text-[11px] text-[#64748B]">
                      {emp.email} (@{emp.username})
                    </div>
                  </td>
                  <td className="p-3.5">
                    {emp.employee_code ? (
                      <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md bg-[#EAF3FF] text-[#1769D2] border border-[#1769D2]/20 font-mono text-[11px] font-semibold">
                        <BadgeCheck className="w-3.5 h-3.5" />
                        {emp.employee_code}
                      </span>
                    ) : (
                      <span className="text-[11px] text-[#64748B] italic">Not Assigned</span>
                    )}
                  </td>
                  <td className="p-3.5 text-[#172B4D]">
                    <span className="inline-flex items-center gap-1.5">
                      <Briefcase className="w-3.5 h-3.5 text-[#64748B]" />
                      {emp.team || '—'}
                    </span>
                  </td>
                  <td className="p-3.5 text-[#172B4D]">
                    <span className="inline-flex items-center gap-1.5">
                      <FolderKanban className="w-3.5 h-3.5 text-[#1769D2]" />
                      {emp.project || '—'}
                    </span>
                  </td>
                  <td className="p-3.5">
                    <div className="flex items-center gap-1.5">
                      <span
                        className={`px-2 py-0.5 rounded-full text-[10px] font-semibold border ${attendanceBadgeClass(
                          emp.attendance_status
                        )}`}
                      >
                        {emp.attendance_status || 'Unrecorded'}
                      </span>
                      {!emp.is_active && (
                        <span className="px-1.5 py-0.5 rounded bg-red-50 text-red-600 border border-red-200 text-[9px] font-semibold">
                          Suspended
                        </span>
                      )}
                    </div>
                  </td>
                  <td className="p-3.5 text-[#64748B] text-[11px]">
                    <span className="inline-flex items-center gap-1">
                      <Clock className="w-3 h-3" />
                      {formatLastActivity(emp.last_activity)}
                    </span>
                  </td>
                  <td className="p-3.5 text-right whitespace-nowrap space-x-1.5">
                    <button
                      onClick={() => openEditModal(emp)}
                      className="px-2.5 py-1 rounded-md bg-[#EAF3FF] hover:bg-[#1769D2] text-[#1769D2] hover:text-white text-[11px] font-medium transition-colors"
                    >
                      <Pencil className="w-3 h-3 inline mr-1" />
                      Edit
                    </button>
                    <button
                      onClick={() => setResetTargetId(emp.id)}
                      className="px-2.5 py-1 rounded-md bg-slate-100 hover:bg-slate-200 text-[#172B4D] text-[11px] font-medium transition-colors"
                    >
                      <Key className="w-3 h-3 inline mr-1 text-amber-600" />
                      Password
                    </button>
                    <button
                      onClick={() => handleToggleStatus(emp)}
                      className={`px-2.5 py-1 rounded-md text-[11px] font-medium transition-colors border ${
                        emp.is_active
                          ? 'bg-red-50 hover:bg-red-100 text-red-700 border-red-200'
                          : 'bg-emerald-50 hover:bg-emerald-100 text-emerald-700 border-emerald-200'
                      }`}
                    >
                      {emp.is_active ? 'Suspend' : 'Activate'}
                    </button>
                  </td>
                </tr>
              ))}
              {filteredEmployees.length === 0 && !loading && (
                <tr>
                  <td colSpan={7} className="p-6 text-center text-[#64748B]">
                    No employees matching your Employee ID, team, project, or search criteria.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>

      {showAddModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 backdrop-blur-xs p-4">
          <div className="w-full max-w-lg bg-white border border-slate-200 rounded-xl p-6 space-y-4 shadow-xl">
            <h3 className="text-base font-bold text-[#172B4D] flex items-center gap-2">
              <UserPlus className="w-5 h-5 text-[#1769D2]" /> Register Employee
            </h3>
            <p className="text-xs text-[#64748B]">
              Create an isolated employee account with stored organizational Employee ID, team, and project allocation.
            </p>

            <form onSubmit={handleCreateEmployee} className="space-y-3">
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-[11px] font-semibold text-[#172B4D] mb-1">Full Name</label>
                  <input
                    type="text"
                    required
                    value={newForm.full_name}
                    onChange={(e) => setNewForm({ ...newForm, full_name: e.target.value })}
                    placeholder="e.g. Priyan Kumar"
                    className="w-full p-2 rounded-lg bg-white border border-slate-300 text-xs text-[#172B4D] outline-none focus:border-[#1769D2]"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-semibold text-[#172B4D] mb-1">Employee ID</label>
                  <input
                    type="text"
                    value={newForm.employee_code}
                    onChange={(e) => setNewForm({ ...newForm, employee_code: e.target.value })}
                    placeholder="e.g. VD-1042"
                    className="w-full p-2 rounded-lg bg-white border border-slate-300 text-xs font-mono text-[#172B4D] outline-none focus:border-[#1769D2]"
                  />
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-[11px] font-semibold text-[#172B4D] mb-1">Username</label>
                  <input
                    type="text"
                    required
                    value={newForm.username}
                    onChange={(e) => setNewForm({ ...newForm, username: e.target.value })}
                    placeholder="priyan.k"
                    className="w-full p-2 rounded-lg bg-white border border-slate-300 text-xs text-[#172B4D] outline-none focus:border-[#1769D2]"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-semibold text-[#172B4D] mb-1">Email Address</label>
                  <input
                    type="email"
                    required
                    value={newForm.email}
                    onChange={(e) => setNewForm({ ...newForm, email: e.target.value })}
                    placeholder="priyan@company.com"
                    className="w-full p-2 rounded-lg bg-white border border-slate-300 text-xs text-[#172B4D] outline-none focus:border-[#1769D2]"
                  />
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-[11px] font-semibold text-[#172B4D] mb-1">Team</label>
                  <input
                    type="text"
                    value={newForm.team}
                    onChange={(e) => setNewForm({ ...newForm, team: e.target.value })}
                    placeholder="e.g. Platform AI"
                    className="w-full p-2 rounded-lg bg-white border border-slate-300 text-xs text-[#172B4D] outline-none focus:border-[#1769D2]"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-semibold text-[#172B4D] mb-1">Project</label>
                  <input
                    type="text"
                    value={newForm.project}
                    onChange={(e) => setNewForm({ ...newForm, project: e.target.value })}
                    placeholder="e.g. VCamp v3"
                    className="w-full p-2 rounded-lg bg-white border border-slate-300 text-xs text-[#172B4D] outline-none focus:border-[#1769D2]"
                  />
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-[11px] font-semibold text-[#172B4D] mb-1">Initial Password</label>
                  <input
                    type="password"
                    required
                    value={newForm.password}
                    onChange={(e) => setNewForm({ ...newForm, password: e.target.value })}
                    placeholder="Minimum 8 characters"
                    className="w-full p-2 rounded-lg bg-white border border-slate-300 text-xs text-[#172B4D] outline-none focus:border-[#1769D2]"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-semibold text-[#172B4D] mb-1">Attendance Status</label>
                  <select
                    value={newForm.attendance_status}
                    onChange={(e) => setNewForm({ ...newForm, attendance_status: e.target.value })}
                    className="w-full p-2 rounded-lg bg-white border border-slate-300 text-xs text-[#172B4D] outline-none focus:border-[#1769D2]"
                  >
                    {ATTENDANCE_OPTIONS.map((opt) => (
                      <option key={opt} value={opt}>
                        {opt}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div>
                <label className="block text-[11px] font-semibold text-[#172B4D] mb-1">Role Permission</label>
                <select
                  value={newForm.role}
                  onChange={(e) => setNewForm({ ...newForm, role: e.target.value })}
                  className="w-full p-2 rounded-lg bg-white border border-slate-300 text-xs text-[#172B4D] outline-none focus:border-[#1769D2]"
                >
                  <option value="EMPLOYEE">Employee (Personal Companion & Privacy)</option>
                  <option value="ADMIN">Administrator (HR Directory & Question Management)</option>
                  <option value="SUPER_ADMIN">Super Admin (Full Control)</option>
                </select>
              </div>

              <div className="flex justify-end gap-2 pt-3">
                <button
                  type="button"
                  onClick={() => setShowAddModal(false)}
                  className="px-3.5 py-1.5 rounded-lg text-xs text-[#64748B] hover:text-[#172B4D]"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="px-4 py-1.5 rounded-lg bg-[#1769D2] hover:bg-[#1255AC] text-white font-semibold text-xs shadow-sm"
                >
                  Register Account
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {editTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 backdrop-blur-xs p-4">
          <div className="w-full max-w-md bg-white border border-slate-200 rounded-xl p-6 space-y-4 shadow-xl">
            <h3 className="text-sm font-bold text-[#172B4D] flex items-center gap-2">
              <Pencil className="w-4 h-4 text-[#1769D2]" /> Edit Employee Details
            </h3>
            <form onSubmit={handleUpdateEmployee} className="space-y-3">
              <div>
                <label className="block text-[11px] font-semibold text-[#172B4D] mb-1">Full Name</label>
                <input
                  type="text"
                  required
                  value={editForm.full_name}
                  onChange={(e) => setEditForm({ ...editForm, full_name: e.target.value })}
                  className="w-full p-2 rounded-lg bg-white border border-slate-300 text-xs text-[#172B4D] outline-none focus:border-[#1769D2]"
                />
              </div>
              <div>
                <label className="block text-[11px] font-semibold text-[#172B4D] mb-1">Employee ID</label>
                <input
                  type="text"
                  value={editForm.employee_code}
                  onChange={(e) => setEditForm({ ...editForm, employee_code: e.target.value })}
                  placeholder="e.g. VD-1042"
                  className="w-full p-2 rounded-lg bg-white border border-slate-300 text-xs font-mono text-[#172B4D] outline-none focus:border-[#1769D2]"
                />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-[11px] font-semibold text-[#172B4D] mb-1">Team</label>
                  <input
                    type="text"
                    value={editForm.team}
                    onChange={(e) => setEditForm({ ...editForm, team: e.target.value })}
                    className="w-full p-2 rounded-lg bg-white border border-slate-300 text-xs text-[#172B4D] outline-none focus:border-[#1769D2]"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-semibold text-[#172B4D] mb-1">Project</label>
                  <input
                    type="text"
                    value={editForm.project}
                    onChange={(e) => setEditForm({ ...editForm, project: e.target.value })}
                    className="w-full p-2 rounded-lg bg-white border border-slate-300 text-xs text-[#172B4D] outline-none focus:border-[#1769D2]"
                  />
                </div>
              </div>
              <div>
                <label className="block text-[11px] font-semibold text-[#172B4D] mb-1">Attendance Status</label>
                <select
                  value={editForm.attendance_status}
                  onChange={(e) => setEditForm({ ...editForm, attendance_status: e.target.value })}
                  className="w-full p-2 rounded-lg bg-white border border-slate-300 text-xs text-[#172B4D] outline-none focus:border-[#1769D2]"
                >
                  {ATTENDANCE_OPTIONS.map((opt) => (
                    <option key={opt} value={opt}>
                      {opt}
                    </option>
                  ))}
                </select>
              </div>
              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setEditTarget(null)}
                  className="px-3.5 py-1.5 rounded-lg text-xs text-[#64748B] hover:text-[#172B4D]"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="px-4 py-1.5 rounded-lg bg-[#1769D2] hover:bg-[#1255AC] text-white font-semibold text-xs shadow-sm"
                >
                  Save Changes
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {resetTargetId && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 backdrop-blur-xs p-4">
          <div className="w-full max-w-sm bg-white border border-slate-200 rounded-xl p-5 space-y-4 shadow-xl">
            <h3 className="text-sm font-bold text-[#172B4D] flex items-center gap-2">
              <Key className="w-4 h-4 text-amber-600" /> Reset Employee Password
            </h3>
            <p className="text-[11px] text-[#64748B]">
              Enter a secure new password. It will be hashed immediately with Argon2id.
            </p>
            <form onSubmit={handleResetPassword} className="space-y-3">
              <input
                type="password"
                required
                value={newPassword}
                onChange={(e) => setNewPassword(e.target.value)}
                placeholder="Enter new password"
                className="w-full p-2 rounded-lg bg-white border border-slate-300 text-xs text-[#172B4D] outline-none focus:border-[#1769D2]"
              />
              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => {
                    setResetTargetId(null);
                    setNewPassword('');
                  }}
                  className="px-3 py-1.5 text-xs text-[#64748B] hover:text-[#172B4D]"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="px-4 py-1.5 rounded-lg bg-[#1769D2] hover:bg-[#1255AC] text-white font-semibold text-xs shadow-sm"
                >
                  Update Password
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};
