import React, { useState, useEffect } from 'react';
import { apiClient } from '../services/apiClient';
import { useAuthStore } from '../stores/authStore';
import {
  Sparkles,
  Users,
  User,
  Lock,
  LogOut,
  CheckCircle2,
  AlertCircle,
  ShieldCheck,
} from 'lucide-react';

const AVAILABLE_AVATARS = [
  {
    id: 'sheru_bhai',
    name: 'Sheru Bhai',
    subtitle: 'Default Desktop Companion (6 Actions)',
    description: 'Default VDart stylized 3D companion with Mixamo skeletal animations.',
  },
  {
    id: 'athletic_women',
    name: 'Athletic Women',
    subtitle: 'Rigged 3D Humanoid (13 Actions)',
    description: 'Athletic female 164-bone humanoid GLB avatar with natural gestures and animations.',
  },
  {
    id: 'athletic_man',
    name: 'Athletic Man',
    subtitle: 'Rigged 3D Humanoid (13 Actions)',
    description: 'Realistic 164-bone humanoid GLB avatar with natural gestures and animations.',
  },
  {
    id: 'vcamp_robot',
    name: 'VCamp Robot',
    subtitle: 'Procedural PBR Companion',
    description: 'Clean white & Technology Blue robotics companion with expressive digital visor.',
  },
];

const DEFAULT_AVATAR_ID = 'sheru_bhai';

const NICKNAME_PATTERN = /^[A-Za-z0-9 _'.-]+$/;

interface EmployeePortalModuleProps {
  activeSection: 'companion' | 'avatar' | 'account';
  onNavigate: (section: 'companion' | 'avatar' | 'account') => void;
}

export const EmployeePortalModule: React.FC<EmployeePortalModuleProps> = ({
  activeSection,
  onNavigate,
}) => {
  const { employee, isAuthenticated, logout } = useAuthStore();

  const [nickname, setNickname] = useState('VCamp');
  const [selectedAvatar, setSelectedAvatar] = useState(DEFAULT_AVATAR_ID);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [otInfo, setOtInfo] = useState<{
    weekly_potential_ot_minutes: number;
    weekly_approved_ot_minutes: number;
    latest_ot_status: string;
    records: Array<{
      id: number;
      calculation_date: string;
      potential_ot_minutes: number;
      approved_ot_minutes: number;
      status: string;
      rejection_reason: string | null;
    }>;
  } | null>(null);

  useEffect(() => {
    if (!isAuthenticated) {
      setError(null);
      return;
    }
    const loadProfile = async () => {
      setLoading(true);
      setError(null);
      try {
        const profile = await apiClient.get<{
          companion_name?: string;
          nickname?: string;
          selected_character_id?: string;
          selected_avatar?: string;
        }>('/companion/profile');
        const nextNick = (profile.nickname || profile.companion_name || 'VCamp').trim();
        const nextAvatar = profile.selected_avatar || profile.selected_character_id || DEFAULT_AVATAR_ID;
        setNickname(nextNick);
        setSelectedAvatar(
          AVAILABLE_AVATARS.some((a) => a.id === nextAvatar) ? nextAvatar : DEFAULT_AVATAR_ID
        );
        try {
          const ot = await apiClient.get<any>('/attendance/my-ot');
          setOtInfo(ot);
        } catch {}
      } catch (err: any) {
        setError(err.message || 'Could not load companion preferences');
      } finally {
        setLoading(false);
      }
    };
    loadProfile();
  }, [isAuthenticated, employee?.id]);

  const showNotice = (msg: string) => {
    setNotice(msg);
    setTimeout(() => setNotice(null), 3500);
  };

  const handleSaveNickname = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    const cleaned = nickname.trim().replace(/\s+/g, ' ');
    if (cleaned.length < 2 || cleaned.length > 30) {
      setError('Nickname must be between 2 and 30 characters.');
      return;
    }
    if (!NICKNAME_PATTERN.test(cleaned)) {
      setError('Nickname may contain only letters, numbers, spaces, hyphens, underscores, periods, and apostrophes.');
      return;
    }
    setSaving(true);
    try {
      await apiClient.put('/companion/profile', {
        nickname: cleaned,
        companion_name: cleaned,
      });
      setNickname(cleaned);
      showNotice(`Saved! "${cleaned} is ready".`);
    } catch (err: any) {
      setError(err.message || 'Failed to save nickname');
    } finally {
      setSaving(false);
    }
  };

  const handleSaveAvatar = async (avatarId: string) => {
    setSaving(true);
    setError(null);
    try {
      await apiClient.put('/companion/profile', {
        selected_avatar: avatarId,
        selected_character_id: avatarId,
      });
      setSelectedAvatar(avatarId);
      const label = AVAILABLE_AVATARS.find((a) => a.id === avatarId)?.name || avatarId;
      showNotice(`Avatar updated to "${label}".`);
    } catch (err: any) {
      setError(err.message || 'Failed to save avatar');
    } finally {
      setSaving(false);
    }
  };

  const handleChangePassword = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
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
      showNotice('Password updated successfully.');
    } catch (err: any) {
      setError(err.message || 'Failed to change password');
    } finally {
      setSaving(false);
    }
  };

  const currentAvatarInfo =
    AVAILABLE_AVATARS.find((a) => a.id === selectedAvatar) || AVAILABLE_AVATARS[0];

  return (
    <div className="space-y-5 max-w-3xl">
      {notice && (
        <div className="p-3 rounded-xl bg-emerald-50 border border-emerald-200 text-emerald-800 text-xs flex items-center gap-2">
          <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
          <span>{notice}</span>
        </div>
      )}
      {error && (
        <div className="p-3 rounded-xl bg-red-50 border border-red-200 text-red-700 text-xs flex items-center gap-2">
          <AlertCircle className="w-4 h-4 shrink-0 text-red-600" />
          <span>{error}</span>
        </div>
      )}

      {activeSection === 'companion' && (
        <div className="space-y-5">
          <div>
            <h2 className="text-lg font-bold text-[#172B4D] flex items-center gap-2">
              <Sparkles className="w-5 h-5 text-[#1769D2]" /> My Companion
            </h2>
            <p className="text-xs text-[#64748B]">
              Personalize your VCamp companion nickname and view your active avatar.
            </p>
          </div>

          <div className="p-5 rounded-2xl bg-white border border-slate-200 shadow-sm space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-slate-100">
              <span className="px-3 py-1 rounded-full bg-[#EAF3FF] text-[#1769D2] text-xs font-semibold">
                {nickname} is ready
              </span>
              <button
                type="button"
                onClick={() => onNavigate('avatar')}
                className="text-xs font-semibold text-[#1769D2] hover:underline"
              >
                Avatar: {currentAvatarInfo.name} →
              </button>
            </div>

            <form onSubmit={handleSaveNickname} className="space-y-3 max-w-md">
              <div>
                <label className="block text-xs font-semibold text-[#172B4D] mb-1">
                  Companion Nickname
                </label>
                <input
                  type="text"
                  value={nickname}
                  disabled={loading}
                  maxLength={30}
                  onChange={(e) => setNickname(e.target.value)}
                  placeholder="e.g. Nova"
                  className="w-full px-3.5 py-2.5 rounded-xl bg-white border border-slate-200 focus:border-[#1769D2] text-xs text-[#172B4D] outline-none"
                />
                <p className="text-[11px] text-[#64748B] mt-1">
                  2–30 characters. Never changes your official employee name or Employee ID.
                </p>
              </div>
              <button
                type="submit"
                disabled={saving || loading}
                className="px-4 py-2 rounded-xl bg-[#1769D2] hover:bg-[#1255AC] disabled:opacity-50 text-white text-xs font-semibold"
              >
                {saving ? 'Saving...' : 'Save Nickname'}
              </button>
            </form>
          </div>
        </div>
      )}

      {activeSection === 'avatar' && (
        <div className="space-y-5">
          <div>
            <h2 className="text-lg font-bold text-[#172B4D] flex items-center gap-2">
              <Users className="w-5 h-5 text-[#1769D2]" /> Avatar Customization
            </h2>
            <p className="text-xs text-[#64748B]">
              Select your preferred VCamp 3D avatar. Your choice loads automatically when you open the desktop companion.
            </p>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            {AVAILABLE_AVATARS.map((av) => {
              const isSelected = selectedAvatar === av.id;
              return (
                <div
                  key={av.id}
                  className={`p-5 rounded-2xl border bg-white shadow-sm space-y-3 transition-all ${
                    isSelected ? 'border-[#1769D2] ring-1 ring-[#1769D2]/20' : 'border-slate-200'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-sm font-bold text-[#172B4D]">{av.name}</span>
                    {isSelected && (
                      <span className="px-2 py-0.5 rounded-full bg-[#EAF3FF] text-[#1769D2] text-[10px] font-bold">
                        Current Avatar
                      </span>
                    )}
                  </div>
                  <p className="text-xs font-medium text-[#1769D2]">{av.subtitle}</p>
                  <p className="text-xs text-[#64748B] leading-relaxed">{av.description}</p>
                  <button
                    type="button"
                    disabled={saving || isSelected}
                    onClick={() => handleSaveAvatar(av.id)}
                    className={`w-full py-2 rounded-xl text-xs font-semibold transition-colors ${
                      isSelected
                        ? 'bg-[#EAF3FF] text-[#1769D2] cursor-default'
                        : 'bg-[#1769D2] hover:bg-[#1255AC] text-white'
                    }`}
                  >
                    {isSelected ? 'Selected' : 'Select & Save Avatar'}
                  </button>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {activeSection === 'account' && (
        <div className="space-y-5">
          <div>
            <h2 className="text-lg font-bold text-[#172B4D] flex items-center gap-2">
              <User className="w-5 h-5 text-[#1769D2]" /> Account Settings
            </h2>
            <p className="text-xs text-[#64748B]">
              View your login status and manage your account password.
            </p>
          </div>

          <div className="p-5 rounded-2xl bg-white border border-slate-200 shadow-sm space-y-4">
            <div className="flex items-center justify-between border-b border-slate-100 pb-3">
              <span className="text-sm font-bold text-[#172B4D]">Account Overview</span>
              <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-emerald-50 text-emerald-700 border border-emerald-200 text-[11px] font-semibold">
                <ShieldCheck className="w-3.5 h-3.5" /> Signed In
              </span>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 text-xs">
              <div>
                <span className="text-[11px] text-[#64748B] block">Name</span>
                <span className="font-semibold text-[#172B4D]">{employee?.full_name}</span>
              </div>
              <div>
                <span className="text-[11px] text-[#64748B] block">Email</span>
                <span className="font-semibold text-[#172B4D]">{employee?.email}</span>
              </div>
              <div>
                <span className="text-[11px] text-[#64748B] block">Username</span>
                <span className="font-mono text-[#172B4D]">@{employee?.username}</span>
              </div>
              <div>
                <span className="text-[11px] text-[#64748B] block">Role</span>
                <span className="font-semibold text-[#1769D2]">{employee?.role}</span>
              </div>
            </div>
          </div>

          <div className="p-5 rounded-2xl bg-white border border-slate-200 shadow-sm space-y-4">
            <h3 className="text-sm font-bold text-[#172B4D] flex items-center gap-2">
              <Lock className="w-4 h-4 text-[#1769D2]" /> Change Password
            </h3>
            <form onSubmit={handleChangePassword} className="space-y-3 max-w-sm">
              <div>
                <label className="block text-[11px] font-semibold text-[#172B4D] mb-1">Current Password</label>
                <input
                  type="password"
                  required
                  value={currentPassword}
                  onChange={(e) => setCurrentPassword(e.target.value)}
                  className="w-full px-3 py-2 rounded-xl border border-slate-200 focus:border-[#1769D2] text-xs outline-none"
                />
              </div>
              <div>
                <label className="block text-[11px] font-semibold text-[#172B4D] mb-1">New Password</label>
                <input
                  type="password"
                  required
                  minLength={8}
                  value={newPassword}
                  onChange={(e) => setNewPassword(e.target.value)}
                  className="w-full px-3 py-2 rounded-xl border border-slate-200 focus:border-[#1769D2] text-xs outline-none"
                />
              </div>
              <div>
                <label className="block text-[11px] font-semibold text-[#172B4D] mb-1">Confirm New Password</label>
                <input
                  type="password"
                  required
                  minLength={8}
                  value={confirmPassword}
                  onChange={(e) => setConfirmPassword(e.target.value)}
                  className="w-full px-3 py-2 rounded-xl border border-slate-200 focus:border-[#1769D2] text-xs outline-none"
                />
              </div>
              <button
                type="submit"
                disabled={saving}
                className="px-4 py-2 rounded-xl bg-[#1769D2] hover:bg-[#1255AC] text-white text-xs font-semibold"
              >
                {saving ? 'Updating...' : 'Update Password'}
              </button>
            </form>
          </div>

          <div className="p-5 rounded-2xl bg-white border border-slate-200 shadow-sm space-y-2">
            <h3 className="text-sm font-bold text-[#172B4D]">Workstation & Attendance Privacy Policy</h3>
            <p className="text-xs text-[#64748B] leading-relaxed">
              Your registered work computer automatically tracks work-session metadata (startup, shutdown, sleep/resume, lock/unlock, and OS idle duration) strictly on HR-approved devices. VCamp never captures keystrokes, screenshots, personal files, audio, video, or browser history.
            </p>
          </div>

          {otInfo && (
            <div className="p-5 rounded-2xl bg-white border border-slate-200 shadow-sm space-y-3" data-testid="employee-minimal-ot-card">
              <div className="flex items-center justify-between border-b border-slate-100 pb-2">
                <h3 className="text-sm font-bold text-[#172B4D]">Overtime Status (This Week)</h3>
                <span className="px-2.5 py-0.5 rounded-full bg-[#EAF3FF] text-[#1769D2] text-[11px] font-semibold">
                  {otInfo.latest_ot_status}
                </span>
              </div>
              <div className="grid grid-cols-2 gap-3 text-xs">
                <div className="p-3 rounded-xl bg-slate-50 border border-slate-200">
                  <span className="text-[10px] uppercase font-bold text-[#64748B] block">Potential OT Duration</span>
                  <span className="text-base font-bold text-[#1769D2]">
                    {Math.floor((otInfo.weekly_potential_ot_minutes || 0) / 60)}h {(otInfo.weekly_potential_ot_minutes || 0) % 60}m
                  </span>
                </div>
                <div className="p-3 rounded-xl bg-slate-50 border border-slate-200">
                  <span className="text-[10px] uppercase font-bold text-[#64748B] block">Approved OT Duration</span>
                  <span className="text-base font-bold text-emerald-600">
                    {Math.floor((otInfo.weekly_approved_ot_minutes || 0) / 60)}h {(otInfo.weekly_approved_ot_minutes || 0) % 60}m
                  </span>
                </div>
              </div>
              {otInfo.records && otInfo.records.length > 0 && (
                <div className="divide-y divide-slate-100 text-[11px]">
                  {otInfo.records.slice(0, 5).map((r) => (
                    <div key={r.id} className="py-1.5 flex items-center justify-between gap-2">
                      <div>
                        <span className="font-semibold text-[#172B4D]">{r.calculation_date}</span>
                        <span className="text-[#64748B] ml-2">
                          Potential {r.potential_ot_minutes}m • Approved {r.approved_ot_minutes}m
                        </span>
                        {r.rejection_reason && r.status === 'Rejected' && (
                          <div className="text-rose-600 text-[10px]">HR Note: {r.rejection_reason}</div>
                        )}
                      </div>
                      <span className="px-2 py-0.5 rounded-full bg-slate-100 text-slate-700 font-semibold text-[10px]">
                        {r.status}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          <div className="p-5 rounded-2xl bg-white border border-slate-200 shadow-sm flex items-center justify-between">
            <div>
              <h3 className="text-sm font-bold text-[#172B4D]">Sign Out</h3>
              <p className="text-xs text-[#64748B]">End your current session safely.</p>
            </div>
            <button
              type="button"
              onClick={() => logout()}
              className="px-4 py-2 rounded-xl bg-red-50 hover:bg-red-100 text-red-700 border border-red-200 text-xs font-semibold flex items-center gap-1.5"
            >
              <LogOut className="w-3.5 h-3.5" /> Logout
            </button>
          </div>
        </div>
      )}
    </div>
  );
};
