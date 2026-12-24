import React, { useEffect, useState } from 'react';
import {
  User,
  Lock,
  LogOut,
  CheckCircle2,
  AlertCircle,
  ShieldCheck,
  Laptop,
  RefreshCw,
  Download,
  FolderOpen,
  Wifi,
} from 'lucide-react';
import { useAuthStore } from '../../stores/authStore';
import { useCompanionStore } from '../../stores/companionStore';
import { apiClient, CloudHealthResult } from '../../services/apiClient';
import { attendanceService } from '../../services/attendanceService';
import { invokeDesktopCommand, isDesktopApp, listenDesktopEvent } from '../../services/desktopBridge';

export const EmployeeAccountTab: React.FC = () => {
  const { employee, authMode, logout } = useAuthStore();
  const { setIsDashboardOpen } = useCompanionStore();

  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);
  const [deviceInfo, setDeviceInfo] = useState<{
    has_active_device: boolean;
    active_device: { device_registration_id: string; device_label: string; status: string } | null;
    pending_device: { device_registration_id: string; device_label: string; status: string } | null;
  } | null>(null);
  const [registeringDevice, setRegisteringDevice] = useState(false);
  const [replaceReason, setReplaceReason] = useState('');
  const [otInfo, setOtInfo] = useState<{
    weekly_potential_ot_minutes: number;
    weekly_approved_ot_minutes: number;
    latest_ot_status: string;
  } | null>(null);
  const [cloudHealth, setCloudHealth] = useState<CloudHealthResult | null>(null);
  const [updateInfo, setUpdateInfo] = useState<{
    status: string;
    currentVersion?: string;
    latestVersion?: string;
    updateAvailable?: boolean;
    message?: string;
    readyToInstall?: boolean;
  } | null>(null);
  const [checkingUpdate, setCheckingUpdate] = useState(false);

  const loadDeviceStatus = async () => {
    const h = await apiClient.checkCloudHealth();
    setCloudHealth(h);
    if (authMode !== 'enterprise') return;
    try {
      const [res, ot] = await Promise.all([
        apiClient.get<{
          has_active_device: boolean;
          active_device: { device_registration_id: string; device_label: string; status: string } | null;
          pending_device: { device_registration_id: string; device_label: string; status: string } | null;
        }>('/attendance/device/status'),
        apiClient.get<any>('/attendance/my-ot').catch(() => null),
      ]);
      setDeviceInfo(res);
      if (ot) setOtInfo(ot);
    } catch {}
  };

  useEffect(() => {
    void loadDeviceStatus();
    if (!isDesktopApp()) return;
    let unlisten: (() => void) | null = null;
    void listenDesktopEvent<any>('vcamp:update-status', (payload) => {
      if (payload) setUpdateInfo(payload);
    }).then((fn) => {
      unlisten = fn;
    });
    return () => unlisten?.();
  }, [authMode, employee?.id]);

  const handleCheckUpdates = async () => {
    setCheckingUpdate(true);
    const res = await invokeDesktopCommand<any>('check_for_updates', undefined, {
      status: 'error',
      message: 'Desktop runtime required for automatic updates.',
    });
    setUpdateInfo(res);
    setCheckingUpdate(false);
  };

  const handleDownloadAndInstallUpdate = async () => {
    setCheckingUpdate(true);
    const dl = await invokeDesktopCommand<any>('download_update', undefined, {
      ok: false,
      message: 'Download unavailable.',
    });
    setCheckingUpdate(false);
    if (dl?.ok) {
      setUpdateInfo({ status: 'ready', readyToInstall: true, message: dl.message });
    } else {
      setUpdateInfo({ status: 'error', message: dl?.message || 'Update download failed' });
    }
  };

  const handleRestartToInstall = async () => {
    await invokeDesktopCommand('install_update', undefined, undefined);
  };

  const handleRegisterDevice = async (isReplacement = false) => {
    if (!employee) return;
    setError(null);
    setSuccess(null);
    setRegisteringDevice(true);
    try {
      const result = await attendanceService.registerThisDevice(employee.id, {
        isReplacement,
        reason: replaceReason.trim() || undefined,
      });
      setSuccess(result.message);
      setReplaceReason('');
      await loadDeviceStatus();
    } catch (err: any) {
      setError(err.message || 'Device registration failed');
    } finally {
      setRegisteringDevice(false);
    }
  };

  const handleChangePassword = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setSuccess(null);

    if (newPassword.length < 8) {
      setError('New password must be at least 8 characters long.');
      return;
    }
    if (newPassword !== confirmPassword) {
      setError('New password and confirmation do not match.');
      return;
    }

    setSaving(true);
    try {
      await apiClient.post('/auth/reset-password', {
        current_password: currentPassword,
        new_password: newPassword,
      });
      setCurrentPassword('');
      setNewPassword('');
      setConfirmPassword('');
      setSuccess('Password updated successfully.');
      setTimeout(() => setSuccess(null), 3500);
    } catch (err: any) {
      setError(err.message || 'Unable to update password.');
    } finally {
      setSaving(false);
    }
  };

  const handleLogout = async () => {
    await attendanceService.shutdownSession('logout');
    await logout();
    setIsDashboardOpen(false);
  };

  return (
    <div className="space-y-5 max-w-3xl">
      <div>
        <h3 className="text-base font-bold text-vcamp-text flex items-center gap-2">
          <User className="w-5 h-5 text-vcamp-primary" />
          Account Settings
        </h3>
        <p className="text-xs text-vcamp-muted mt-0.5">
          View your login session status, basic profile details, and password security.
        </p>
      </div>

      {success && (
        <div className="p-3 rounded-xl bg-emerald-50 border border-emerald-200 text-emerald-800 text-xs flex items-center gap-2">
          <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
          <span>{success}</span>
        </div>
      )}
      {error && (
        <div className="p-3 rounded-xl bg-red-50 border border-red-200 text-vcamp-error text-xs flex items-center gap-2">
          <AlertCircle className="w-4 h-4 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      {/* Account Information Card */}
      <div className="bg-white border border-vcamp-border rounded-2xl p-5 shadow-card space-y-4">
        <div className="flex items-center justify-between border-b border-vcamp-border pb-3">
          <span className="text-sm font-bold text-vcamp-text">Session & Profile</span>
          <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-[11px] font-semibold bg-emerald-50 text-emerald-700 border border-emerald-200">
            <ShieldCheck className="w-3.5 h-3.5" />
            {authMode === 'enterprise' ? 'Signed In (Enterprise)' : 'Signed In (Local Desktop)'}
          </span>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 text-xs">
          <div>
            <span className="text-[11px] text-vcamp-muted block">Full Name</span>
            <span className="font-semibold text-vcamp-text">{employee?.full_name || 'Employee'}</span>
          </div>
          <div>
            <span className="text-[11px] text-vcamp-muted block">Email Address</span>
            <span className="font-semibold text-vcamp-text">{employee?.email || '—'}</span>
          </div>
          <div>
            <span className="text-[11px] text-vcamp-muted block">Username</span>
            <span className="font-mono text-vcamp-text">@{employee?.username || 'user'}</span>
          </div>
          <div>
            <span className="text-[11px] text-vcamp-muted block">Access Role</span>
            <span className="font-semibold text-vcamp-primary">{employee?.role || 'EMPLOYEE'}</span>
          </div>
        </div>
      </div>

      {/* Registered Workstation & Attendance Privacy Policy */}
      {authMode === 'enterprise' && (
        <div className="bg-white border border-vcamp-border rounded-2xl p-5 shadow-card space-y-3">
          <div className="flex items-center justify-between border-b border-vcamp-border pb-3">
            <h4 className="text-sm font-bold text-vcamp-text flex items-center gap-2">
              <Laptop className="w-4 h-4 text-vcamp-primary" /> Registered Workstation
            </h4>
            <button
              type="button"
              onClick={() => void loadDeviceStatus()}
              className="p-1.5 rounded-lg text-vcamp-muted hover:text-vcamp-primary hover:bg-slate-50"
              title="Refresh Device Status"
            >
              <RefreshCw className="w-3.5 h-3.5" />
            </button>
          </div>

          {deviceInfo?.active_device ? (
            <div className="p-3 rounded-xl bg-emerald-50 border border-emerald-200 text-xs space-y-1">
              <div className="font-semibold text-emerald-800">
                Active Device: {deviceInfo.active_device.device_label}
              </div>
              <div className="text-[11px] font-mono text-emerald-700">
                ID: {deviceInfo.active_device.device_registration_id}
              </div>
              <div className="text-[11px] text-emerald-700 pt-1">
                Queued offline events: {attendanceService.getPendingQueueLength()}
              </div>
            </div>
          ) : deviceInfo?.pending_device ? (
            <div className="p-3 rounded-xl bg-amber-50 border border-amber-200 text-xs text-amber-800">
              Pending HR approval for <b>{deviceInfo.pending_device.device_label}</b> ({deviceInfo.pending_device.device_registration_id}).
            </div>
          ) : (
            <div className="flex flex-wrap items-center justify-between gap-2 p-3 rounded-xl bg-slate-50 border border-vcamp-border text-xs">
              <span className="text-vcamp-muted">No computer is currently linked for automatic attendance.</span>
              <button
                type="button"
                disabled={registeringDevice}
                onClick={() => void handleRegisterDevice(false)}
                className="px-3 py-1.5 rounded-xl bg-vcamp-primary hover:bg-vcamp-primaryHover text-white font-semibold text-xs"
              >
                {registeringDevice ? 'Registering...' : 'Register This Computer'}
              </button>
            </div>
          )}

          {deviceInfo?.active_device && (
            <div className="flex flex-wrap items-center gap-2 pt-1">
              <input
                type="text"
                value={replaceReason}
                onChange={(e) => setReplaceReason(e.target.value)}
                placeholder="Reason for replacement laptop (requires HR approval)"
                className="flex-1 min-w-[200px] px-3 py-1.5 rounded-xl border border-vcamp-border text-xs outline-none focus:border-vcamp-primary"
              />
              <button
                type="button"
                disabled={registeringDevice}
                onClick={() => void handleRegisterDevice(true)}
                className="px-3 py-1.5 rounded-xl bg-vcamp-secondary hover:bg-blue-100 text-vcamp-primary border border-blue-200 font-semibold text-xs"
              >
                Request Device Replacement
              </button>
            </div>
          )}

          <p className="text-[11px] text-vcamp-muted leading-relaxed">
            Privacy Policy: VCamp tracks only verified hardware device status, system startup/shutdown, sleep/lock, and OS idle duration thresholds. It never collects keystrokes, screenshots, files, or browser history.
          </p>

          {otInfo && (
            <div className="pt-3 border-t border-vcamp-border flex flex-wrap items-center justify-between gap-3 text-xs">
              <div>
                <span className="text-[10px] uppercase font-bold text-vcamp-muted block">Weekly Potential OT</span>
                <span className="font-bold text-vcamp-primary">
                  {Math.floor((otInfo.weekly_potential_ot_minutes || 0) / 60)}h {(otInfo.weekly_potential_ot_minutes || 0) % 60}m
                </span>
              </div>
              <div>
                <span className="text-[10px] uppercase font-bold text-vcamp-muted block">OT Approval Status</span>
                <span className="font-semibold text-vcamp-text">{otInfo.latest_ot_status}</span>
              </div>
              <div>
                <span className="text-[10px] uppercase font-bold text-vcamp-muted block">Approved OT</span>
                <span className="font-bold text-emerald-600">
                  {Math.floor((otInfo.weekly_approved_ot_minutes || 0) / 60)}h {(otInfo.weekly_approved_ot_minutes || 0) % 60}m
                </span>
              </div>
            </div>
          )}
        </div>
      )}

      {/* Password Management */}
      {authMode === 'enterprise' ? (
        <div className="bg-white border border-vcamp-border rounded-2xl p-5 shadow-card space-y-4">
          <h4 className="text-sm font-bold text-vcamp-text flex items-center gap-2">
            <Lock className="w-4 h-4 text-vcamp-primary" /> Change Password
          </h4>

          <form onSubmit={handleChangePassword} className="space-y-3 max-w-sm">
            <div>
              <label className="block text-[11px] font-semibold text-vcamp-text mb-1">Current Password</label>
              <input
                type="password"
                required
                value={currentPassword}
                onChange={(e) => setCurrentPassword(e.target.value)}
                className="w-full px-3 py-2 rounded-xl bg-white border border-vcamp-border focus:border-vcamp-primary text-xs outline-none"
              />
            </div>
            <div>
              <label className="block text-[11px] font-semibold text-vcamp-text mb-1">New Password</label>
              <input
                type="password"
                required
                minLength={8}
                value={newPassword}
                onChange={(e) => setNewPassword(e.target.value)}
                placeholder="Minimum 8 characters"
                className="w-full px-3 py-2 rounded-xl bg-white border border-vcamp-border focus:border-vcamp-primary text-xs outline-none"
              />
            </div>
            <div>
              <label className="block text-[11px] font-semibold text-vcamp-text mb-1">Confirm New Password</label>
              <input
                type="password"
                required
                minLength={8}
                value={confirmPassword}
                onChange={(e) => setConfirmPassword(e.target.value)}
                className="w-full px-3 py-2 rounded-xl bg-white border border-vcamp-border focus:border-vcamp-primary text-xs outline-none"
              />
            </div>
            <button
              type="submit"
              disabled={saving}
              className="px-4 py-2 rounded-xl bg-vcamp-primary hover:bg-vcamp-primaryHover disabled:opacity-50 text-white text-xs font-semibold shadow-sm"
            >
              {saving ? 'Updating...' : 'Update Password'}
            </button>
          </form>
        </div>
      ) : (
        <div className="bg-white border border-vcamp-border rounded-2xl p-4 shadow-card text-xs text-vcamp-muted">
          Running in local offline desktop mode. Sign in with an Enterprise account to manage passwords and server sessions.
        </div>
      )}

      {/* Cloud Backend, Updates & Diagnostics */}
      <div className="bg-white border border-vcamp-border rounded-2xl p-5 shadow-card space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-vcamp-border pb-3">
          <h4 className="text-sm font-bold text-vcamp-text flex items-center gap-2">
            <Wifi className="w-4 h-4 text-vcamp-primary" /> Cloud Connection &amp; App Updates
          </h4>
          <span className="text-[11px] font-mono text-vcamp-muted">
            v{typeof window !== 'undefined' && window.vcampDesktop?.appVersion ? window.vcampDesktop.appVersion : '1.0.0'}
          </span>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
          <span className="text-vcamp-muted truncate">
            Server: <span className="font-mono text-vcamp-text">{apiClient.getOriginUrl()}</span>
            {cloudHealth ? ` • ${cloudHealth.reachable ? `Online (${cloudHealth.latencyMs ?? 0}ms)` : 'Offline'}` : ''}
          </span>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => void loadDeviceStatus()}
              className="px-3 py-1.5 rounded-xl bg-slate-50 hover:bg-slate-100 border border-vcamp-border text-vcamp-text font-medium text-xs"
            >
              Verify Connection
            </button>
            {isDesktopApp() && (
              <>
                <button
                  type="button"
                  disabled={checkingUpdate}
                  onClick={() => void handleCheckUpdates()}
                  className="px-3 py-1.5 rounded-xl bg-vcamp-secondary hover:bg-blue-100 text-vcamp-primary border border-blue-200 font-semibold text-xs flex items-center gap-1"
                >
                  <Download className="w-3.5 h-3.5" />
                  {checkingUpdate ? 'Checking...' : 'Check Updates'}
                </button>
                <button
                  type="button"
                  onClick={() => void invokeDesktopCommand('open_logs_folder', undefined, undefined)}
                  className="px-3 py-1.5 rounded-xl bg-slate-50 hover:bg-slate-100 border border-vcamp-border text-vcamp-text font-medium text-xs flex items-center gap-1"
                >
                  <FolderOpen className="w-3.5 h-3.5" />
                  Logs
                </button>
              </>
            )}
          </div>
        </div>

        {updateInfo?.message && (
          <div className="p-2.5 rounded-xl bg-slate-50 border border-vcamp-border text-xs flex flex-wrap items-center justify-between gap-2">
            <span className="text-vcamp-text">{updateInfo.message}</span>
            {updateInfo.updateAvailable && !updateInfo.readyToInstall && (
              <button
                type="button"
                disabled={checkingUpdate}
                onClick={() => void handleDownloadAndInstallUpdate()}
                className="px-3 py-1 rounded-lg bg-vcamp-primary text-white font-semibold"
              >
                Download Update
              </button>
            )}
            {updateInfo.readyToInstall && (
              <button
                type="button"
                onClick={() => void handleRestartToInstall()}
                className="px-3 py-1 rounded-lg bg-emerald-600 text-white font-semibold"
              >
                Restart &amp; Install
              </button>
            )}
          </div>
        )}
      </div>

      {/* Logout Card */}
      <div className="bg-white border border-vcamp-border rounded-2xl p-5 shadow-card flex items-center justify-between gap-4">
        <div>
          <h4 className="text-sm font-bold text-vcamp-text">Sign Out</h4>
          <p className="text-xs text-vcamp-muted">
            End your active VCamp session on this device.
          </p>
        </div>
        <button
          type="button"
          onClick={handleLogout}
          className="px-4 py-2 rounded-xl bg-red-50 hover:bg-red-100 text-vcamp-error border border-red-200 text-xs font-semibold flex items-center gap-1.5 transition-colors"
        >
          <LogOut className="w-3.5 h-3.5" /> Logout
        </button>
      </div>
    </div>
  );
};
