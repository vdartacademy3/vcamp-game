import React from 'react';
import { Gamepad2, Play, Sparkles, X } from 'lucide-react';
import { HOURLY_BREAK_INVITE_TEXT } from './gameScheduler';
import { getGameTimingConfig } from './gameConfig';

export interface BreakInvitePopupProps {
  busy?: boolean;
  errorMessage?: string | null;
  onPlay: () => void;
  onSkip: () => void;
}

export const BreakInvitePopup: React.FC<BreakInvitePopupProps> = ({
  busy = false,
  errorMessage = null,
  onPlay,
  onSkip,
}) => {
  const { testMode, reminderIntervalSeconds, sessionMaxSeconds } = getGameTimingConfig();
  return (
    <div
      data-testid="break-invite-popup"
      className="vcamp-card rounded-2xl p-4 w-full max-w-[360px] bg-white border border-sky-200 shadow-corporate space-y-3"
    >
      <div className="flex items-start gap-2.5">
        <span className="w-9 h-9 rounded-xl bg-gradient-to-br from-sky-500 to-blue-600 text-white flex items-center justify-center shrink-0 shadow-sm">
          <Gamepad2 className="w-5 h-5" />
        </span>
        <div className="space-y-1 min-w-0">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-sky-50 border border-sky-200 text-[10px] font-bold text-sky-700">
              <Sparkles className="w-2.5 h-2.5" />
              One-Minute Stress Relief
            </span>
            {testMode && (
              <span
                data-testid="break-invite-test-mode-badge"
                className="inline-flex items-center px-2 py-0.5 rounded-full bg-amber-100 border border-amber-300 text-[10px] font-extrabold text-amber-900"
              >
                TEST MODE ({reminderIntervalSeconds}s / {sessionMaxSeconds}s)
              </span>
            )}
          </div>
          <p
            data-testid="break-invite-text"
            className="text-xs font-semibold text-slate-800 whitespace-pre-line leading-relaxed"
          >
            {HOURLY_BREAK_INVITE_TEXT}
          </p>
        </div>
      </div>

      {errorMessage && (
        <div
          data-testid="break-invite-error"
          className="text-[11px] font-medium text-amber-800 bg-amber-50 border border-amber-200 rounded-lg px-2.5 py-1.5"
        >
          {errorMessage}
        </div>
      )}

      <div className="flex items-center gap-2 pt-0.5">
        <button
          type="button"
          data-testid="break-invite-play-btn"
          disabled={busy}
          onClick={onPlay}
          className="flex-1 inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-xl bg-vcamp-primary hover:bg-vcamp-primaryHover disabled:opacity-60 text-white text-xs font-bold shadow-sm transition-colors"
        >
          <Play className="w-3.5 h-3.5 fill-current" />
          <span>PLAY</span>
        </button>

        <button
          type="button"
          data-testid="break-invite-skip-btn"
          disabled={busy}
          onClick={onSkip}
          className="flex-1 inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-xl bg-slate-100 hover:bg-slate-200 disabled:opacity-60 text-slate-700 text-xs font-bold border border-slate-200 transition-colors"
        >
          <X className="w-3.5 h-3.5" />
          <span>SKIP</span>
        </button>
      </div>
    </div>
  );
};
