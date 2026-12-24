import React, { useState, useEffect } from 'react';
import { Sparkles, CheckCircle2, AlertCircle, Users, ArrowRight } from 'lucide-react';
import { CompanionScene } from '../../companion/CompanionScene';
import { getCharacterById } from '../../characters/characterRegistry';
import { useCompanionStore } from '../../stores/companionStore';
import { useAuthStore } from '../../stores/authStore';

const NICKNAME_PATTERN = /^[A-Za-z0-9 _'.-]+$/;

interface MyCompanionTabProps {
  onNavigateAvatar: () => void;
}

export const MyCompanionTab: React.FC<MyCompanionTabProps> = ({ onNavigateAvatar }) => {
  const {
    companionNickname,
    setCompanionNickname,
    selectedCharacterId,
    savePersonalPreferencesToBackend,
  } = useCompanionStore();
  const { authMode } = useAuthStore();

  const [nicknameInput, setNicknameInput] = useState(companionNickname);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);

  useEffect(() => {
    setNicknameInput(companionNickname);
  }, [companionNickname]);

  const activeCharacter = getCharacterById(selectedCharacterId);

  const handleSaveNickname = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setSuccess(null);

    const trimmed = nicknameInput.trim().replace(/\s+/g, ' ');
    if (trimmed.length < 2 || trimmed.length > 30) {
      setError('Nickname must be between 2 and 30 characters.');
      return;
    }
    if (!NICKNAME_PATTERN.test(trimmed)) {
      setError('Use only letters, numbers, spaces, hyphens, underscores, periods, or apostrophes.');
      return;
    }

    setSaving(true);
    try {
      setCompanionNickname(trimmed);
      if (authMode === 'enterprise') {
        await savePersonalPreferencesToBackend({ nickname: trimmed });
      }
      setSuccess(`Saved! "${trimmed}" is ready.`);
      setTimeout(() => setSuccess(null), 3000);
    } catch (err: any) {
      setError(err.message || 'Could not save nickname right now.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-5 max-w-4xl">
      <div>
        <h3 className="text-base font-bold text-vcamp-text flex items-center gap-2">
          <Sparkles className="w-5 h-5 text-vcamp-primary" />
          My Companion
        </h3>
        <p className="text-xs text-vcamp-muted mt-0.5">
          Personalize how your companion appears and introduces itself.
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

      <div className="grid grid-cols-1 md:grid-cols-12 gap-5">
        {/* Live Companion Preview Card */}
        <div className="md:col-span-5 bg-white border border-vcamp-border rounded-2xl p-4 shadow-card flex flex-col items-center justify-between space-y-3">
          <div className="w-full flex items-center justify-between">
            <span className="px-2.5 py-0.5 rounded-full bg-vcamp-secondary text-vcamp-primary text-[11px] font-semibold">
              {companionNickname} is ready
            </span>
            <span className="text-[11px] text-vcamp-muted font-medium">{activeCharacter.name}</span>
          </div>

          <div className="w-full h-56 rounded-xl bg-gradient-to-b from-slate-50 to-white border border-vcamp-border overflow-hidden">
            <CompanionScene />
          </div>

          <button
            type="button"
            onClick={onNavigateAvatar}
            className="w-full py-2 px-3 rounded-xl bg-vcamp-secondary hover:bg-blue-100 text-vcamp-primary border border-blue-200 text-xs font-semibold flex items-center justify-center gap-1.5 transition-colors"
          >
            <Users className="w-3.5 h-3.5" />
            <span>Change 3D Avatar</span>
            <ArrowRight className="w-3.5 h-3.5" />
          </button>
        </div>

        {/* Nickname & Personal Status Card */}
        <div className="md:col-span-7 bg-white border border-vcamp-border rounded-2xl p-5 shadow-card space-y-5">
          <div className="space-y-1">
            <h4 className="text-sm font-bold text-vcamp-text">Companion Nickname</h4>
            <p className="text-xs text-vcamp-muted">
              Give your desktop companion a personal name (e.g., Nova, Buddy, Mitra). This never changes your official employee name.
            </p>
          </div>

          <form onSubmit={handleSaveNickname} className="space-y-3">
            <div>
              <label
                htmlFor="companion-nickname-input"
                className="block text-[11px] font-semibold text-vcamp-text mb-1"
              >
                Nickname
              </label>
              <input
                id="companion-nickname-input"
                type="text"
                value={nicknameInput}
                onChange={(e) => setNicknameInput(e.target.value)}
                maxLength={30}
                placeholder="e.g. Nova"
                className="w-full px-3.5 py-2.5 rounded-xl bg-white border border-vcamp-border focus:border-vcamp-primary text-xs text-vcamp-text outline-none"
              />
              <p className="text-[11px] text-vcamp-muted mt-1">
                Preview: <span className="font-semibold text-vcamp-primary">"{nicknameInput.trim() || 'VCamp'} is ready"</span>
              </p>
            </div>

            <button
              type="submit"
              disabled={saving}
              className="px-4 py-2 rounded-xl bg-vcamp-primary hover:bg-vcamp-primaryHover disabled:opacity-50 text-white text-xs font-semibold transition-colors shadow-sm"
            >
              {saving ? 'Saving...' : 'Save Nickname'}
            </button>
          </form>

          <div className="pt-4 border-t border-vcamp-border flex items-center justify-between text-xs">
            <span className="text-vcamp-muted">Current 3D Avatar</span>
            <span className="font-semibold text-vcamp-text">{activeCharacter.name}</span>
          </div>
        </div>
      </div>
    </div>
  );
};
