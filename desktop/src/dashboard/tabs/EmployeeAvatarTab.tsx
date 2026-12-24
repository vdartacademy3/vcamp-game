import React, { useState, useEffect } from 'react';
import { Users, CheckCircle2, AlertCircle, RotateCcw, Loader2, Sparkles } from 'lucide-react';
import { CompanionScene } from '../../companion/CompanionScene';
import { ActionControlsPanel } from '../../companion/ActionControlsPanel';
import {
  CHARACTER_REGISTRY,
  DEFAULT_CHARACTER_ID,
  getCharacterById,
} from '../../characters/characterRegistry';
import { CanonicalAnimationState } from '../../characters/types';
import { animationController } from '../../services/animationController';
import { useCompanionStore } from '../../stores/companionStore';
import { useAuthStore } from '../../stores/authStore';

export const EmployeeAvatarTab: React.FC = () => {
  const {
    selectedCharacterId,
    setSelectedCharacterId,
    setDefaultCharacterId,
    characterDescriptors,
    characterLoadStatus,
    characterLoadError,
    savePersonalPreferencesToBackend,
  } = useCompanionStore();
  const { authMode } = useAuthStore();

  const [previewId, setPreviewId] = useState(selectedCharacterId);
  const [activeAnimState, setActiveAnimState] = useState<CanonicalAnimationState>(
    animationController.getState().activeState
  );
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setPreviewId(selectedCharacterId);
  }, [selectedCharacterId]);

  useEffect(() => {
    const unsub = animationController.subscribe((s) => setActiveAnimState(s.activeState));
    return () => unsub();
  }, []);

  const activeDef = getCharacterById(selectedCharacterId);

  const handleSelectPreview = (charId: string) => {
    setError(null);
    setNotice(null);
    setPreviewId(charId);
    if (charId === selectedCharacterId && characterLoadStatus === 'ready') {
      return;
    }
    setSelectedCharacterId(charId);
  };

  const handleSaveAvatar = async () => {
    setSaving(true);
    setError(null);
    setNotice(null);
    try {
      const resolved = getCharacterById(previewId).id;
      setSelectedCharacterId(resolved);
      setDefaultCharacterId(resolved);
      if (authMode === 'enterprise') {
        await savePersonalPreferencesToBackend({ selectedCharacterId: resolved });
      }
      setNotice(`Saved "${getCharacterById(resolved).name}" as your startup avatar.`);
      setTimeout(() => setNotice(null), 3000);
    } catch (err: any) {
      setError(err.message || 'Failed to save avatar preference.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-5 max-w-5xl">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h3 className="text-base font-bold text-vcamp-text flex items-center gap-2">
            <Users className="w-5 h-5 text-vcamp-primary" />
            Avatar Customization
          </h3>
          <p className="text-xs text-vcamp-muted mt-0.5">
            Choose and preview your 3D companion character. Your selection loads automatically on launch.
          </p>
        </div>

        <button
          type="button"
          onClick={handleSaveAvatar}
          disabled={saving}
          className="px-4 py-2 rounded-xl bg-vcamp-primary hover:bg-vcamp-primaryHover disabled:opacity-50 text-white text-xs font-semibold shadow-sm transition-colors"
        >
          {saving ? 'Saving...' : 'Save Avatar'}
        </button>
      </div>

      {notice && (
        <div className="p-3 rounded-xl bg-emerald-50 border border-emerald-200 text-emerald-800 text-xs flex items-center gap-2">
          <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
          <span>{notice}</span>
        </div>
      )}

      {(error || (characterLoadStatus === 'error' && characterLoadError)) && (
        <div className="p-3 rounded-xl bg-red-50 border border-red-200 text-vcamp-error text-xs flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <AlertCircle className="w-4 h-4 shrink-0" />
            <span>{error || characterLoadError || 'Avatar asset could not be loaded.'}</span>
          </div>
          <button
            type="button"
            onClick={() => handleSelectPreview(DEFAULT_CHARACTER_ID)}
            className="px-2.5 py-1 rounded-lg bg-white border border-red-200 text-[11px] font-semibold text-vcamp-text flex items-center gap-1"
          >
            <RotateCcw className="w-3 h-3" /> Use Default
          </button>
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
        {/* Character Cards */}
        <div className="lg:col-span-5 space-y-3">
          {CHARACTER_REGISTRY.map((char) => {
            const isSelected = previewId === char.id;
            const isDefault = char.id === DEFAULT_CHARACTER_ID;
            return (
              <button
                key={char.id}
                type="button"
                data-testid={`avatar-card-${char.id}`}
                onClick={() => handleSelectPreview(char.id)}
                className={`w-full text-left p-3.5 rounded-2xl border transition-all flex items-start gap-3 ${
                  isSelected
                    ? 'bg-vcamp-secondary/60 border-vcamp-primary shadow-sm ring-1 ring-vcamp-primary/20'
                    : 'bg-white border-vcamp-border hover:border-blue-300'
                }`}
              >
                <div className="w-14 h-16 rounded-xl border border-vcamp-border bg-gradient-to-b from-slate-50 to-slate-100 shrink-0 overflow-hidden flex items-center justify-center">
                  {char.previewImage ? (
                    <img
                      src={char.previewImage}
                      alt={char.name}
                      className="w-full h-full object-cover object-top"
                    />
                  ) : (
                    <div className="flex flex-col items-center justify-center text-vcamp-primary gap-0.5 px-1 text-center">
                      <Sparkles className="w-5 h-5" />
                      <span className="text-[9px] font-bold uppercase tracking-tight">3D GLB</span>
                    </div>
                  )}
                </div>

                <div className="flex-1 min-w-0 space-y-1">
                  <div className="flex items-center justify-between gap-2 flex-wrap">
                    <span className="text-xs font-bold text-vcamp-text flex items-center gap-1.5">
                      {char.name}
                      {isDefault && (
                        <span className="px-1.5 py-0.5 rounded-md bg-slate-100 text-slate-600 text-[9px] font-semibold">
                          Default
                        </span>
                      )}
                    </span>
                    {isSelected && (
                      <span className="px-2 py-0.5 rounded-full bg-vcamp-primary text-white text-[10px] font-semibold">
                        Selected
                      </span>
                    )}
                  </div>
                  <p className="text-[11px] text-vcamp-primary font-medium">{char.subtitle}</p>
                  <p className="text-[11px] text-vcamp-muted leading-relaxed line-clamp-2">
                    {char.description}
                  </p>
                </div>
              </button>
            );
          })}
        </div>

        {/* Live 3D Avatar Preview & Actions */}
        <div className="lg:col-span-7 bg-white border border-vcamp-border rounded-2xl p-4 shadow-card space-y-3">
          <div className="flex items-center justify-between">
            <span className="text-xs font-bold text-vcamp-text" data-testid="active-avatar-label">
              Live Preview: {activeDef.name}
            </span>
            <span
              className={`text-[11px] flex items-center gap-1.5 font-medium ${
                characterLoadStatus === 'loading' ? 'text-vcamp-primary' : 'text-vcamp-muted'
              }`}
              data-testid="avatar-load-status"
            >
              {characterLoadStatus === 'loading' && <Loader2 className="w-3 h-3 animate-spin" />}
              {characterLoadStatus === 'loading'
                ? 'Loading character...'
                : characterLoadStatus === 'error'
                ? 'Load failed'
                : 'Ready'}
            </span>
          </div>

          <div className="w-full h-72 rounded-xl bg-gradient-to-b from-slate-50 to-white border border-vcamp-border overflow-hidden">
            <CompanionScene forceActive />
          </div>

          <ActionControlsPanel
            compact
            activeState={activeAnimState}
            descriptors={characterDescriptors}
            onSelectAction={(_, actionKey) =>
              animationController.playAction(actionKey, { source: 'studio', force: true })
            }
          />
        </div>
      </div>
    </div>
  );
};
