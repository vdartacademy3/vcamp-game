/**
 * VCamp Companion Action Control Panel
 * Complete Movement Controls (14) + Animation Controls (8) mapped cleanly
 * to CompanionMovementController + existing GLB animation states.
 */
import React, { useState } from 'react';
import {
  ArrowDown,
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  ArrowUpLeft,
  ArrowUpRight,
  FastForward,
  Hand,
  Laugh,
  MessageSquare,
  MessagesSquare,
  MoveHorizontal,
  Music2,
  Pause,
  Play,
  ShieldAlert,
  Square,
  User,
  X,
  Zap,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import { companionMovementController } from '../services/companionMovementController';
import { useDesktopStore } from '../stores/desktopStore';
import { set_native_animation_paused } from '../services/tauriHelpers';

export interface CompanionActionPanelProps {
  onClose?: () => void;
  className?: string;
}

interface ActionButtonDef {
  id: string;
  label: string;
  icon: React.ReactNode;
  accent?: string;
  onClick: () => void;
}

export const CompanionActionPanel: React.FC<CompanionActionPanelProps> = ({
  onClose,
  className = '',
}) => {
  const [lastTriggered, setLastTriggered] = useState<string | null>(null);
  const { physics, isAnimationPaused, setAnimationPaused } = useDesktopStore();

  const trigger = (id: string, fn: () => void) => {
    setLastTriggered(id);
    fn();
  };

  const togglePause = () => {
    const next = !isAnimationPaused;
    setAnimationPaused(next);
    void set_native_animation_paused(next);
  };

  const movementButtons: ActionButtonDef[] = [
    {
      id: 'walk_left',
      label: 'Walk Left',
      icon: <ArrowLeft className="w-3.5 h-3.5" />,
      onClick: () => companionMovementController.walkLeft(),
    },
    {
      id: 'walk_right',
      label: 'Walk Right',
      icon: <ArrowRight className="w-3.5 h-3.5" />,
      onClick: () => companionMovementController.walkRight(),
    },
    {
      id: 'run_left',
      label: 'Run Left',
      icon: (
        <span className="flex items-center gap-0.5">
          <ArrowLeft className="w-3 h-3" />
          <Zap className="w-3 h-3" />
        </span>
      ),
      accent: 'text-orange-600',
      onClick: () => companionMovementController.runLeft(),
    },
    {
      id: 'run_right',
      label: 'Run Right',
      icon: (
        <span className="flex items-center gap-0.5">
          <Zap className="w-3 h-3" />
          <ArrowRight className="w-3 h-3" />
        </span>
      ),
      accent: 'text-orange-600',
      onClick: () => companionMovementController.runRight(),
    },
    {
      id: 'walk_across',
      label: 'Walk Across Screen',
      icon: <MoveHorizontal className="w-3.5 h-3.5" />,
      onClick: () => companionMovementController.walkAcrossScreen(),
    },
    {
      id: 'run_across',
      label: 'Run Across Screen',
      icon: <FastForward className="w-3.5 h-3.5" />,
      accent: 'text-orange-600',
      onClick: () => companionMovementController.runAcrossScreen(),
    },
    {
      id: 'move_up',
      label: 'Move Up',
      icon: <ArrowUp className="w-3.5 h-3.5" />,
      onClick: () => companionMovementController.moveUp(),
    },
    {
      id: 'move_down',
      label: 'Move Down',
      icon: <ArrowDown className="w-3.5 h-3.5" />,
      onClick: () => companionMovementController.moveDown(),
    },
    {
      id: 'jump',
      label: 'Jump',
      icon: <ArrowUp className="w-3.5 h-3.5" />,
      accent: 'text-purple-600',
      onClick: () => companionMovementController.jump(),
    },
    {
      id: 'jump_left',
      label: 'Jump Left',
      icon: <ArrowUpLeft className="w-3.5 h-3.5" />,
      accent: 'text-purple-600',
      onClick: () => companionMovementController.jumpLeft(),
    },
    {
      id: 'jump_right',
      label: 'Jump Right',
      icon: <ArrowUpRight className="w-3.5 h-3.5" />,
      accent: 'text-purple-600',
      onClick: () => companionMovementController.jumpRight(),
    },
    {
      id: 'jump_forward',
      label: 'Jump Forward',
      icon: <ZoomIn className="w-3.5 h-3.5" />,
      accent: 'text-purple-600',
      onClick: () => companionMovementController.jumpForward(),
    },
    {
      id: 'jump_backward',
      label: 'Jump Backward',
      icon: <ZoomOut className="w-3.5 h-3.5" />,
      accent: 'text-purple-600',
      onClick: () => companionMovementController.jumpBackward(),
    },
    {
      id: 'stop_movement',
      label: 'Stop Movement',
      icon: <Square className="w-3.5 h-3.5" />,
      accent: 'text-red-600',
      onClick: () => companionMovementController.stop(),
    },
  ];

  const animationButtons: ActionButtonDef[] = [
    {
      id: 'idle',
      label: 'Idle',
      icon: <User className="w-3.5 h-3.5" />,
      onClick: () => companionMovementController.idle(),
    },
    {
      id: 'dance',
      label: 'Dance',
      icon: <Music2 className="w-3.5 h-3.5" />,
      accent: 'text-pink-600',
      onClick: () => companionMovementController.dance(),
    },
    {
      id: 'wave',
      label: 'Wave',
      icon: <Hand className="w-3.5 h-3.5" />,
      accent: 'text-emerald-600',
      onClick: () => companionMovementController.wave(),
    },
    {
      id: 'laugh',
      label: 'Laugh',
      icon: <Laugh className="w-3.5 h-3.5" />,
      accent: 'text-amber-600',
      onClick: () => companionMovementController.laugh(),
    },
    {
      id: 'talk',
      label: 'Talk',
      icon: <MessageSquare className="w-3.5 h-3.5" />,
      accent: 'text-blue-600',
      onClick: () => companionMovementController.talkOnly(),
    },
    {
      id: 'talk_gesture',
      label: 'Talk Gesture',
      icon: <MessagesSquare className="w-3.5 h-3.5" />,
      accent: 'text-blue-600',
      onClick: () => companionMovementController.talkGesture(),
    },
    {
      id: 'knockdown',
      label: 'Knockdown',
      icon: <ShieldAlert className="w-3.5 h-3.5" />,
      accent: 'text-rose-600',
      onClick: () => companionMovementController.knockdown(),
    },
    {
      id: 'jump_running',
      label: 'Jump Running',
      icon: <Zap className="w-3.5 h-3.5" />,
      accent: 'text-purple-600',
      onClick: () => companionMovementController.jumpRunning(),
    },
  ];

  const surfaceText = physics.standingPlatformTitle
    ? `On: ${physics.standingPlatformTitle.slice(0, 22)}`
    : physics.onGround
      ? 'Desktop Ground'
      : physics.state;

  const renderGrid = (items: ActionButtonDef[], colsClass = 'grid-cols-4') => (
    <div className={`grid ${colsClass} gap-1.5`}>
      {items.map((btn) => {
        const isActive = lastTriggered === btn.id && physics.state !== 'IDLE';
        return (
          <button
            key={btn.id}
            type="button"
            data-testid={`action-btn-${btn.id}`}
            title={btn.label}
            onClick={() => trigger(btn.id, btn.onClick)}
            className={`flex flex-col items-center justify-center gap-0.5 py-1.5 px-1 rounded-xl border text-[9px] font-semibold transition-all duration-150 cursor-pointer ${
              isActive
                ? 'bg-vcamp-primary text-white border-vcamp-primary shadow-sm'
                : 'bg-white border-vcamp-border hover:bg-vcamp-secondary hover:border-vcamp-primary'
            } ${!isActive ? btn.accent || 'text-vcamp-text' : ''}`}
          >
            {btn.icon}
            <span className="leading-[1.15] text-center break-words w-full">{btn.label}</span>
          </button>
        );
      })}
    </div>
  );

  return (
    <div
      data-testid="companion-action-panel"
      className={`vcamp-card rounded-2xl p-2.5 w-[356px] max-h-[395px] overflow-y-auto shadow-2xl border border-vcamp-border select-none ${className}`}
      onClick={(e) => e.stopPropagation()}
    >
      <div className="flex items-center justify-between mb-2 pb-1.5 border-b border-vcamp-border">
        <div className="min-w-0">
          <span className="text-[10px] font-bold text-vcamp-primary uppercase tracking-wider block">
            Companion Control Panel
          </span>
          <span className="text-[9px] text-vcamp-muted truncate block">
            {physics.state} • {surfaceText}
          </span>
        </div>
        <div className="flex items-center gap-1 shrink-0">
          <button
            type="button"
            onClick={togglePause}
            title={isAnimationPaused ? 'Resume Animation' : 'Pause Animation'}
            className={`p-1 rounded-lg text-[10px] border transition-colors ${
              isAnimationPaused
                ? 'bg-amber-50 border-amber-300 text-amber-700'
                : 'bg-white border-vcamp-border text-vcamp-muted hover:text-vcamp-primary'
            }`}
          >
            {isAnimationPaused ? <Play className="w-3 h-3" /> : <Pause className="w-3 h-3" />}
          </button>
          {onClose && (
            <button
              type="button"
              onClick={onClose}
              className="p-1 rounded-lg text-vcamp-muted hover:text-vcamp-text hover:bg-slate-100 transition-colors"
              title="Close Panel"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          )}
        </div>
      </div>

      <div className="space-y-2">
        <div>
          <p className="text-[9px] font-bold uppercase tracking-wider text-vcamp-muted mb-1">
            Movement Controls
          </p>
          {renderGrid(movementButtons, 'grid-cols-4')}
        </div>

        <div>
          <p className="text-[9px] font-bold uppercase tracking-wider text-vcamp-muted mb-1">
            GLB Animation Controls
          </p>
          {renderGrid(animationButtons, 'grid-cols-4')}
        </div>
      </div>
    </div>
  );
};
