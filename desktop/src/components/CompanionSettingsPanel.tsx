/**
 * Desktop Companion Settings Panel
 * Full configuration for startup, overlay behavior, movement physics, autonomous AI,
 * native window detection/interaction, multi-monitor behavior, and character selection.
 */
import React, { useEffect, useState } from 'react';
import {
  Activity,
  Bot,
  Eye,
  EyeOff,
  Gauge,
  Layers,
  Monitor,
  Pause,
  Play,
  Pin,
  Power,
  Sliders,
  Sparkles,
  Users,
  X,
} from 'lucide-react';
import { CHARACTER_REGISTRY } from '../characters/characterRegistry';
import { useCompanionStore } from '../stores/companionStore';
import {
  InteractionBehavior,
  MultiMonitorBehavior,
  useDesktopStore,
} from '../stores/desktopStore';
import {
  get_autostart_enabled,
  hide_companion_window,
  set_always_on_top,
  set_autostart_enabled,
  set_native_animation_paused,
  show_companion_window,
} from '../services/tauriHelpers';
import { companionMovementController } from '../services/companionMovementController';

export interface CompanionSettingsPanelProps {
  onClose: () => void;
  onExitApp?: () => void;
}

export const CompanionSettingsPanel: React.FC<CompanionSettingsPanelProps> = ({
  onClose,
  onExitApp,
}) => {
  const { selectedCharacterId, setSelectedCharacterId, openCharacterStudio } = useCompanionStore();
  const {
    isCompanionVisible,
    isAnimationPaused,
    settings,
    availableMonitors,
    detectedWindows,
    setCompanionVisible,
    setAnimationPaused,
    updateSettings,
  } = useDesktopStore();

  const [autostartLoading, setAutostartLoading] = useState(false);

  useEffect(() => {
    void companionMovementController.refreshDisplayBounds();
    void get_autostart_enabled().then((enabled) => {
      updateSettings({ startWithWindows: enabled });
    });
  }, []);

  const handleToggleAutostart = async (enabled: boolean) => {
    setAutostartLoading(true);
    try {
      const actual = await set_autostart_enabled(enabled);
      updateSettings({ startWithWindows: actual });
    } finally {
      setAutostartLoading(false);
    }
  };

  const handleToggleAlwaysOnTop = async (enabled: boolean) => {
    updateSettings({ alwaysOnTop: enabled });
    await set_always_on_top(enabled);
  };

  const handleTogglePaused = async () => {
    const next = !isAnimationPaused;
    setAnimationPaused(next);
    await set_native_animation_paused(next);
  };

  const handleToggleVisibility = async () => {
    if (isCompanionVisible) {
      setCompanionVisible(false);
      await hide_companion_window();
    } else {
      setCompanionVisible(true);
      await show_companion_window();
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-2 bg-slate-900/25 backdrop-blur-[2px]"
      onClick={onClose}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        data-testid="companion-settings-panel"
        className="w-full max-w-[390px] max-h-[calc(100vh-20px)] overflow-y-auto vcamp-card rounded-2xl p-4 text-vcamp-text shadow-2xl border border-vcamp-border space-y-3.5 text-xs"
      >
        {/* Header */}
        <div className="flex items-center justify-between pb-2.5 border-b border-vcamp-border">
          <div className="flex items-center gap-2">
            <div className="w-7 h-7 rounded-lg bg-vcamp-primary text-white flex items-center justify-center">
              <Sliders className="w-3.5 h-3.5" />
            </div>
            <div>
              <h3 className="font-bold text-vcamp-text text-xs">Desktop Companion Settings</h3>
              <p className="text-[10px] text-vcamp-muted">
                Background Execution, Physics & Window Awareness
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1 rounded-lg text-vcamp-muted hover:text-vcamp-text hover:bg-slate-100"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Quick Playback & Visibility Controls */}
        <div className="grid grid-cols-2 gap-2">
          <button
            type="button"
            onClick={handleToggleVisibility}
            className="flex items-center justify-center gap-1.5 py-2 px-2.5 rounded-xl border border-vcamp-border bg-white hover:bg-vcamp-secondary font-semibold text-[11px]"
          >
            {isCompanionVisible ? <EyeOff className="w-3.5 h-3.5 text-vcamp-primary" /> : <Eye className="w-3.5 h-3.5 text-vcamp-primary" />}
            <span>{isCompanionVisible ? 'Hide to Tray' : 'Show Companion'}</span>
          </button>
          <button
            type="button"
            onClick={handleTogglePaused}
            className={`flex items-center justify-center gap-1.5 py-2 px-2.5 rounded-xl border font-semibold text-[11px] ${
              isAnimationPaused
                ? 'bg-amber-50 border-amber-300 text-amber-700'
                : 'bg-white border-vcamp-border hover:bg-vcamp-secondary text-vcamp-text'
            }`}
          >
            {isAnimationPaused ? <Play className="w-3.5 h-3.5" /> : <Pause className="w-3.5 h-3.5 text-vcamp-primary" />}
            <span>{isAnimationPaused ? 'Resume' : 'Pause'}</span>
          </button>
        </div>

        {/* System & Overlay Toggles */}
        <div className="p-3 rounded-xl bg-slate-50 border border-vcamp-border space-y-2.5">
          <div className="text-[10px] font-bold uppercase tracking-wider text-vcamp-primary flex items-center gap-1.5">
            <Pin className="w-3 h-3" /> System & Overlay
          </div>

          <label className="flex items-center justify-between cursor-pointer">
            <span className="font-medium text-vcamp-text">Start with Windows</span>
            <input
              type="checkbox"
              disabled={autostartLoading}
              checked={settings.startWithWindows}
              onChange={(e) => void handleToggleAutostart(e.target.checked)}
              className="accent-vcamp-primary w-3.5 h-3.5"
            />
          </label>

          <label className="flex items-center justify-between cursor-pointer">
            <span className="font-medium text-vcamp-text">Always on Top of Windows</span>
            <input
              type="checkbox"
              checked={settings.alwaysOnTop}
              onChange={(e) => void handleToggleAlwaysOnTop(e.target.checked)}
              className="accent-vcamp-primary w-3.5 h-3.5"
            />
          </label>

          <label className="flex items-center justify-between cursor-pointer">
            <span className="font-medium text-vcamp-text">Autonomous Movement</span>
            <input
              type="checkbox"
              checked={settings.autonomousEnabled}
              onChange={(e) => updateSettings({ autonomousEnabled: e.target.checked })}
              className="accent-vcamp-primary w-3.5 h-3.5"
            />
          </label>

          <div>
            <div className="flex items-center justify-between text-[11px] mb-1">
              <span className="flex items-center gap-1 text-vcamp-text">
                <Bot className="w-3 h-3 text-vcamp-primary" /> Idle Behavior Frequency
              </span>
              <span className="font-mono text-vcamp-primary font-semibold">
                {settings.behaviorFrequency}/10
              </span>
            </div>
            <input
              type="range"
              min={1}
              max={10}
              step={1}
              value={settings.behaviorFrequency}
              onChange={(e) => updateSettings({ behaviorFrequency: Number(e.target.value) })}
              className="w-full accent-vcamp-primary"
            />
          </div>
        </div>

        {/* Physics & Animation Tuning */}
        <div className="p-3 rounded-xl bg-slate-50 border border-vcamp-border space-y-2.5">
          <div className="text-[10px] font-bold uppercase tracking-wider text-vcamp-primary flex items-center gap-1.5">
            <Gauge className="w-3 h-3" /> Movement Physics & Speed
          </div>

          <div>
            <div className="flex justify-between text-[11px] mb-0.5">
              <span>Walk Speed</span>
              <span className="font-mono text-vcamp-primary">{settings.walkSpeed} px/s</span>
            </div>
            <input
              type="range"
              min={50}
              max={240}
              step={10}
              value={settings.walkSpeed}
              onChange={(e) => updateSettings({ walkSpeed: Number(e.target.value) })}
              className="w-full accent-vcamp-primary"
            />
          </div>

          <div>
            <div className="flex justify-between text-[11px] mb-0.5">
              <span>Running Speed</span>
              <span className="font-mono text-vcamp-primary">{settings.runSpeed} px/s</span>
            </div>
            <input
              type="range"
              min={160}
              max={480}
              step={10}
              value={settings.runSpeed}
              onChange={(e) => updateSettings({ runSpeed: Number(e.target.value) })}
              className="w-full accent-vcamp-primary"
            />
          </div>

          <div>
            <div className="flex justify-between text-[11px] mb-0.5">
              <span>Jump Height</span>
              <span className="font-mono text-vcamp-primary">{settings.jumpHeight} px</span>
            </div>
            <input
              type="range"
              min={60}
              max={240}
              step={10}
              value={settings.jumpHeight}
              onChange={(e) => updateSettings({ jumpHeight: Number(e.target.value) })}
              className="w-full accent-vcamp-primary"
            />
          </div>

          <div>
            <div className="flex justify-between text-[11px] mb-0.5">
              <span>Animation Speed</span>
              <span className="font-mono text-vcamp-primary">{settings.animationSpeed.toFixed(1)}x</span>
            </div>
            <input
              type="range"
              min={0.5}
              max={2.0}
              step={0.1}
              value={settings.animationSpeed}
              onChange={(e) => updateSettings({ animationSpeed: Number(e.target.value) })}
              className="w-full accent-vcamp-primary"
            />
          </div>
        </div>

        {/* Application Window Interaction */}
        <div className="p-3 rounded-xl bg-slate-50 border border-vcamp-border space-y-2">
          <div className="flex items-center justify-between">
            <span className="text-[10px] font-bold uppercase tracking-wider text-vcamp-primary flex items-center gap-1.5">
              <Layers className="w-3 h-3" /> Application Window Awareness
            </span>
            <span className="text-[9px] px-1.5 py-0.5 rounded bg-vcamp-secondary text-vcamp-primary font-semibold">
              {detectedWindows.length} detected
            </span>
          </div>

          <label className="flex items-center justify-between cursor-pointer">
            <span className="font-medium text-vcamp-text">Enable Window Detection</span>
            <input
              type="checkbox"
              checked={settings.windowDetectionEnabled}
              onChange={(e) => updateSettings({ windowDetectionEnabled: e.target.checked })}
              className="accent-vcamp-primary w-3.5 h-3.5"
            />
          </label>

          <label className="flex items-center justify-between cursor-pointer">
            <span className="font-medium text-vcamp-text">Enable Window Platform Interaction</span>
            <input
              type="checkbox"
              checked={settings.windowInteractionEnabled}
              onChange={(e) => updateSettings({ windowInteractionEnabled: e.target.checked })}
              className="accent-vcamp-primary w-3.5 h-3.5"
            />
          </label>
        </div>

        {/* Multi-Monitor & Character Interaction */}
        <div className="p-3 rounded-xl bg-slate-50 border border-vcamp-border space-y-2.5">
          <div className="text-[10px] font-bold uppercase tracking-wider text-vcamp-primary flex items-center gap-1.5">
            <Monitor className="w-3 h-3" /> Multi-Monitor & Interaction
          </div>

          <div>
            <label className="block text-[10px] text-vcamp-muted mb-1">Monitor Scope</label>
            <select
              value={settings.multiMonitorBehavior}
              onChange={(e) =>
                updateSettings({ multiMonitorBehavior: e.target.value as MultiMonitorBehavior })
              }
              className="w-full px-2.5 py-1.5 rounded-lg border border-vcamp-border bg-white text-xs text-vcamp-text"
            >
              <option value="current_monitor">Stay on Current Monitor</option>
              <option value="selected_monitor">Pinned Display</option>
              <option value="entire_desktop">Roam All Monitors</option>
            </select>
          </div>

          {settings.multiMonitorBehavior === 'selected_monitor' && availableMonitors.length > 0 && (
            <div>
              <label className="block text-[10px] text-vcamp-muted mb-1">Target Display</label>
              <select
                value={settings.selectedMonitorName ?? ''}
                onChange={(e) => updateSettings({ selectedMonitorName: e.target.value || null })}
                className="w-full px-2.5 py-1.5 rounded-lg border border-vcamp-border bg-white text-xs text-vcamp-text"
              >
                {availableMonitors.map((m, idx) => (
                  <option key={m.name || idx} value={m.name || ''}>
                    {m.name || `Display ${idx + 1}`} ({Math.round(m.width)}x{Math.round(m.height)})
                    {m.is_primary ? ' - Primary' : ''}
                  </option>
                ))}
              </select>
            </div>
          )}

          <div>
            <label className="block text-[10px] text-vcamp-muted mb-1">Single-Click Reaction</label>
            <div className="grid grid-cols-3 gap-1">
              {(
                [
                  { id: 'chat', label: 'Open Chat' },
                  { id: 'wave', label: 'Wave' },
                  { id: 'action_panel', label: 'Actions' },
                ] as { id: InteractionBehavior; label: string }[]
              ).map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => updateSettings({ interactionBehavior: opt.id })}
                  className={`py-1 rounded-lg border text-[10px] font-semibold transition-colors ${
                    settings.interactionBehavior === opt.id
                      ? 'bg-vcamp-secondary border-vcamp-primary text-vcamp-primary'
                      : 'bg-white border-vcamp-border text-vcamp-muted'
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          </div>
        </div>

        {/* Character Selection */}
        <div className="p-3 rounded-xl bg-slate-50 border border-vcamp-border space-y-2">
          <div className="flex items-center justify-between">
            <span className="text-[10px] font-bold uppercase tracking-wider text-vcamp-primary flex items-center gap-1.5">
              <Sparkles className="w-3 h-3" /> Character Selection
            </span>
            <button
              type="button"
              onClick={() => {
                openCharacterStudio();
                onClose();
              }}
              className="text-[10px] text-vcamp-primary font-semibold hover:underline flex items-center gap-1"
            >
              <Users className="w-3 h-3" /> Studio
            </button>
          </div>
          <div className="grid grid-cols-2 gap-1.5">
            {CHARACTER_REGISTRY.map((c) => (
              <button
                key={c.id}
                type="button"
                onClick={() => setSelectedCharacterId(c.id)}
                className={`py-1.5 px-2 rounded-lg border text-[11px] font-semibold text-left truncate transition-colors ${
                  selectedCharacterId === c.id
                    ? 'bg-vcamp-secondary border-vcamp-primary text-vcamp-primary'
                    : 'bg-white border-vcamp-border text-vcamp-text hover:bg-slate-100'
                }`}
              >
                {c.name}
              </button>
            ))}
          </div>
        </div>

        {onExitApp && (
          <button
            type="button"
            onClick={onExitApp}
            className="w-full py-2 px-3 rounded-xl bg-red-50 hover:bg-red-100 border border-red-200 text-vcamp-error font-semibold flex items-center justify-center gap-1.5 text-xs"
          >
            <Power className="w-3.5 h-3.5" />
            <span>Exit VCamp Completely</span>
          </button>
        )}
      </div>
    </div>
  );
};
