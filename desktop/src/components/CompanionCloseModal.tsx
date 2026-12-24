/**
 * Close Choice Modal
 * Clicking X opens Hide Companion (keep running in system tray) vs Exit VCamp (full shutdown).
 */
import React from 'react';
import { EyeOff, Power, X } from 'lucide-react';

export interface CompanionCloseModalProps {
  companionNickname: string;
  onHide: () => void | Promise<void>;
  onExit: () => void | Promise<void>;
  onCancel: () => void;
}

export const CompanionCloseModal: React.FC<CompanionCloseModalProps> = ({
  companionNickname,
  onHide,
  onExit,
  onCancel,
}) => {
  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-3 bg-slate-900/20 backdrop-blur-[2px]"
      onClick={onCancel}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        data-testid="companion-close-modal"
        className="w-full max-w-[300px] vcamp-card rounded-2xl p-4 text-vcamp-text shadow-2xl border border-vcamp-border space-y-3"
      >
        <div className="flex items-center justify-between pb-2 border-b border-vcamp-border">
          <div className="flex items-center gap-2">
            <div className="w-6 h-6 rounded-lg bg-vcamp-primary text-white flex items-center justify-center font-bold text-xs">
              V
            </div>
            <div>
              <h3 className="text-xs font-bold text-vcamp-text">Close {companionNickname}?</h3>
              <p className="text-[10px] text-vcamp-muted">Choose whether to hide or exit</p>
            </div>
          </div>
          <button
            type="button"
            onClick={onCancel}
            className="p-1 rounded-lg text-vcamp-muted hover:text-vcamp-text hover:bg-slate-100"
            title="Cancel"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>

        <div className="space-y-2">
          <button
            type="button"
            data-testid="close-modal-hide-btn"
            onClick={onHide}
            className="w-full p-2.5 rounded-xl bg-vcamp-secondary hover:bg-blue-100 border border-blue-200 text-left transition-colors group"
          >
            <div className="flex items-center gap-2 text-vcamp-primary font-semibold text-xs">
              <EyeOff className="w-4 h-4 shrink-0" />
              <span>Hide Companion</span>
            </div>
            <p className="text-[10px] text-vcamp-muted mt-0.5 pl-6">
              Keep VCamp running in system tray. Restore anytime.
            </p>
          </button>

          <button
            type="button"
            data-testid="close-modal-exit-btn"
            onClick={onExit}
            className="w-full p-2.5 rounded-xl bg-red-50 hover:bg-red-100 border border-red-200 text-left transition-colors"
          >
            <div className="flex items-center gap-2 text-vcamp-error font-semibold text-xs">
              <Power className="w-4 h-4 shrink-0" />
              <span>Exit VCamp</span>
            </div>
            <p className="text-[10px] text-red-700/80 mt-0.5 pl-6">
              Stop background services and close completely.
            </p>
          </button>
        </div>

        <button
          type="button"
          onClick={onCancel}
          className="w-full py-1.5 rounded-lg text-[11px] font-medium text-vcamp-muted hover:text-vcamp-text hover:bg-slate-100 transition-colors"
        >
          Keep Open
        </button>
      </div>
    </div>
  );
};
