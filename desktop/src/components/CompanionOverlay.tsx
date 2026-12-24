import React, { Suspense, lazy, useState, useEffect, useCallback, useRef } from 'react';
import { CompanionScene } from '../companion/CompanionScene';
import { ChatWindow } from '../chat/ChatWindow';
import { QuestionBubble } from '../companion/QuestionBubble';
import { ReminderBubble } from '../companion/ReminderBubble';
import { AuthModal } from './AuthModal';
import { MinimalSettingsModal } from './MinimalSettingsModal';
import { CompanionActionPanel } from './CompanionActionPanel';
import { CompanionSettingsPanel } from './CompanionSettingsPanel';
import { CompanionCloseModal } from './CompanionCloseModal';

const DashboardModal = lazy(() =>
  import('../dashboard/DashboardModal').then((m) => ({ default: m.DashboardModal }))
);
import { useCompanionStore } from '../stores/companionStore';
import { useDesktopStore } from '../stores/desktopStore';
import { useAuthStore } from '../stores/authStore';
import { useResponsiveDimensions } from '../hooks/useResponsiveDimensions';
import { reminderService, ReminderItem } from '../services/reminderService';
import { questionEngineService } from '../services/questionEngineService';
import { speechService } from '../services/speechService';
import { companionMovementController } from '../services/companionMovementController';
import { autonomousBehaviorEngine } from '../services/autonomousBehaviorEngine';
import { desktopWindowDetector } from '../services/desktopWindowDetector';
import { attendanceService } from '../services/attendanceService';
import { gameScheduler } from '../games/shared/gameScheduler';
import { BreakInvitePopup } from '../games/shared/BreakInvitePopup';
import { AdventureGame } from '../games/adventure/AdventureGame';
import { useConversationStore } from '../stores/conversationStore';
import {
  exit_vcamp_app,
  hide_companion_window,
  minimize_companion_window,
  set_always_on_top,
  set_native_animation_paused,
  show_companion_window,
} from '../services/tauriHelpers';
import {
  invokeDesktopCommand,
  isDesktopApp,
  isStartedMinimized,
  listenDesktopEvent,
} from '../services/desktopBridge';
import {
  MessageSquare,
  Minimize2,
  Move,
  Mic,
  Moon,
  Bell,
  Check,
  Clock,
  X,
  HelpCircle,
  Power,
  Sliders,
  Maximize2,
  LogOut,
  Users,
  Gamepad2,
  Pause,
  Play,
  Hand,
  Music2,
  Square,
  ArrowUp,
} from 'lucide-react';

export const CompanionOverlay: React.FC = () => {
  const {
    state,
    currentAction,
    triggerAction,
    isSleeping,
    setIsSleeping,
    isChatOpen,
    setIsChatOpen,
    isDashboardOpen,
    setIsDashboardOpen,
    setActiveDashboardTab,
    openCharacterStudio,
    companionNickname,
    isRecording,
    isSpeaking,
  } = useCompanionStore();

  const {
    isCompanionVisible,
    isAnimationPaused,
    settings,
    setCompanionVisible,
    setAnimationPaused,
    updateSettings,
  } = useDesktopStore();

  const { isAuthenticated, employee, checkAuth, logout } = useAuthStore();

  const [isHovered, setIsHovered] = useState(false);
  const [activeAlert, setActiveAlert] = useState<ReminderItem | null>(null);
  const [isMinimalSettingsOpen, setIsMinimalSettingsOpen] = useState(false);
  const [isCompanionSettingsOpen, setIsCompanionSettingsOpen] = useState(false);
  const [isActionPanelOpen, setIsActionPanelOpen] = useState(false);
  const [isCloseModalOpen, setIsCloseModalOpen] = useState(false);
  const [isQuestionActive, setIsQuestionActive] = useState(false);
  const [isRemindersOpen, setIsRemindersOpen] = useState(false);
  const [pendingReminders, setPendingReminders] = useState<ReminderItem[]>([]);
  const [contextMenuPos, setContextMenuPos] = useState<{ x: number; y: number } | null>(null);
  const [isBreakInviteOpen, setIsBreakInviteOpen] = useState(false);
  const [isGameOverlayOpen, setIsGameOverlayOpen] = useState(false);
  const [activeInviteId, setActiveInviteId] = useState<string | null>(null);
  const [breakInviteBusy, setBreakInviteBusy] = useState(false);
  const [breakInviteError, setBreakInviteError] = useState<string | null>(null);

  const dimensions = useResponsiveDimensions(
    isChatOpen,
    isDashboardOpen,
    isQuestionActive,
    Boolean(activeAlert),
    {
      isAuthOpen: !isAuthenticated,
      isMinimalSettingsOpen,
      isCompanionSettingsOpen,
      isActionPanelOpen,
      isCloseModalOpen,
      isContextMenuOpen: Boolean(contextMenuPos),
      isRemindersOpen,
      isBreakInviteOpen,
      isGameOverlayOpen,
    }
  );

  const isNativeDesktop = isDesktopApp();

  const cleanupResources = useCallback(() => {
    try {
      speechService.stop();
    } catch {}
    autonomousBehaviorEngine.dispose();
    companionMovementController.dispose();
    desktopWindowDetector.clear();
  }, []);

  const handleExitApp = useCallback(async () => {
    setContextMenuPos(null);
    setIsCloseModalOpen(false);
    await attendanceService.shutdownSession('shutdown');
    cleanupResources();
    await exit_vcamp_app();
  }, [cleanupResources]);

  const handleHideCompanion = useCallback(async () => {
    setContextMenuPos(null);
    setIsCloseModalOpen(false);
    setIsActionPanelOpen(false);
    setCompanionVisible(false);
    companionMovementController.stop();
    await hide_companion_window();
  }, [setCompanionVisible]);

  const handleTogglePause = useCallback(async () => {
    const next = !isAnimationPaused;
    setAnimationPaused(next);
    await set_native_animation_paused(next);
  }, [isAnimationPaused, setAnimationPaused]);

  useEffect(() => {
    companionMovementController.updateCompanionDimensions(
      dimensions.windowWidth,
      dimensions.windowHeight
    );
  }, [dimensions.windowWidth, dimensions.windowHeight]);

  useEffect(() => {
    void checkAuth().then((authed) => {
      if (!authed && isNativeDesktop && isStartedMinimized()) {
        void show_companion_window();
      }
    });

    const unsubAlert = reminderService.onAlert((alert) => setActiveAlert(alert));
    const unsubReminders = reminderService.subscribe((items) => {
      setPendingReminders(items.filter((r) => r.status === 'pending' || r.status === 'snoozed'));
    });
    const unsubQuestion = questionEngineService.subscribe((qState) => {
      setIsQuestionActive(Boolean(qState.question || qState.followUp || qState.isThinking));
    });

    const handleOutsideClick = () => setContextMenuPos(null);
    const handleOpenDashboardEvent = () => setIsDashboardOpen(true);
    window.addEventListener('click', handleOutsideClick);
    window.addEventListener('vcamp:open-dashboard', handleOpenDashboardEvent);

    const desktopUnlistens: (() => void)[] = [];
    if (isNativeDesktop) {
      Promise.all([
        listenDesktopEvent<{ visible: boolean }>('vcamp:companion-visibility', (payload) => {
          setCompanionVisible(Boolean(payload?.visible));
        }),
        listenDesktopEvent('vcamp:pause-animation', () => {
          setAnimationPaused(true);
        }),
        listenDesktopEvent('vcamp:resume-animation', () => {
          setAnimationPaused(false);
        }),
        listenDesktopEvent('vcamp:open-settings', () => {
          setCompanionVisible(true);
          setIsCompanionSettingsOpen(true);
        }),
        listenDesktopEvent('vcamp:open-dashboard', () => {
          setCompanionVisible(true);
          setIsDashboardOpen(true);
        }),
        listenDesktopEvent<{ enabled: boolean }>('vcamp:autostart-changed', (payload) => {
          updateSettings({ startWithWindows: Boolean(payload?.enabled) });
        }),
        listenDesktopEvent('vcamp:cleanup-before-exit', async () => {
          try {
            await attendanceService.shutdownSession('shutdown');
          } catch {}
          cleanupResources();
          await invokeDesktopCommand('cleanup_complete', undefined, true);
        }),
      ])
        .then((fns) => {
          desktopUnlistens.push(...fns);
        })
        .catch(() => {});
    }

    return () => {
      unsubAlert();
      unsubReminders();
      unsubQuestion();
      window.removeEventListener('click', handleOutsideClick);
      window.removeEventListener('vcamp:open-dashboard', handleOpenDashboardEvent);
      desktopUnlistens.forEach((fn) => fn());
    };
  }, [isNativeDesktop, cleanupResources]);

  const prevEmployeeIdRef = useRef<number | null>(null);

  useEffect(() => {
    if (!isAuthenticated) {
      prevEmployeeIdRef.current = null;
      setIsBreakInviteOpen(false);
      setIsGameOverlayOpen(false);
      setActiveInviteId(null);
      setBreakInviteBusy(false);
      setBreakInviteError(null);
      gameScheduler.clearActiveAccount();
      return;
    }
    void companionMovementController.initialize();
    autonomousBehaviorEngine.start();
    void set_always_on_top(settings.alwaysOnTop);
    if (employee?.id) {
      void attendanceService.startForEmployee(employee.id);
    }

    // Stop previous account's game/chat state immediately if user switched without intermediate logout
    const accountId = employee?.id ?? null;
    if (prevEmployeeIdRef.current !== null && prevEmployeeIdRef.current !== accountId) {
      useConversationStore.getState().resetForAccount();
      setIsChatOpen(false);
      setIsGameOverlayOpen(false);
      setIsBreakInviteOpen(false);
      setActiveInviteId(null);
      setBreakInviteBusy(false);
      setBreakInviteError(null);
    }
    prevEmployeeIdRef.current = accountId;

    // Bind scheduler strictly to the signed-in employee account
    gameScheduler.setActiveAccount(accountId);

    const handleScheduleSync = () => {
      const s = gameScheduler.getState();
      const remSessionMs = gameScheduler.getRemainingSessionMs(Date.now());
      if (s.sessionStatus === 'active' && remSessionMs > 0) {
        setIsBreakInviteOpen(false);
        setActiveInviteId(s.activeInviteId ?? null);
        setIsGameOverlayOpen(true);
        return;
      }

      const pending = gameScheduler.hasPendingUnhandledInvite();
      if (pending.pending && pending.inviteId) {
        const invite = gameScheduler.shouldAutoShowInvite();
        if (invite.show && invite.inviteId) {
          void gameScheduler.markInviteShown(invite.inviteId);
        }
        setActiveInviteId(pending.inviteId);
        setBreakInviteError(null);
        setIsBreakInviteOpen(true);
        return;
      }

      setIsBreakInviteOpen(false);
      setActiveInviteId(null);
    };

    const unsubSchedule = gameScheduler.subscribe(() => {
      handleScheduleSync();
    });

    void gameScheduler.initialize().then(() => {
      handleScheduleSync();
    });

    const handleVisibilityOrFocus = () => {
      if (document.visibilityState === 'visible') {
        void gameScheduler.tick(Date.now());
      }
    };
    window.addEventListener('focus', handleVisibilityOrFocus);
    document.addEventListener('visibilitychange', handleVisibilityOrFocus);

    let unlistenPower = () => {};
    if (isNativeDesktop) {
      void listenDesktopEvent('vcamp:os-power-event', () => {
        void gameScheduler.tick(Date.now());
      }).then((fn) => {
        unlistenPower = fn;
      });
    }

    return () => {
      autonomousBehaviorEngine.pause();
      unsubSchedule();
      window.removeEventListener('focus', handleVisibilityOrFocus);
      document.removeEventListener('visibilitychange', handleVisibilityOrFocus);
      unlistenPower();
    };
  }, [isAuthenticated, employee?.id]);

  const handleToggleChat = () => {
    setContextMenuPos(null);
    setIsRemindersOpen(false);
    setIsMinimalSettingsOpen(false);
    setIsActionPanelOpen(false);
    setIsChatOpen(!isChatOpen);
  };

  const handleToggleActionPanel = () => {
    setContextMenuPos(null);
    setIsRemindersOpen(false);
    setIsMinimalSettingsOpen(false);
    if (isChatOpen) setIsChatOpen(false);
    setIsActionPanelOpen((prev) => !prev);
  };

  const handleToggleVoice = () => {
    setContextMenuPos(null);
    if (!isChatOpen) setIsChatOpen(true);
    setTimeout(() => {
      document.getElementById('vcamp-mic-button')?.click();
    }, 50);
  };

  const handleRobotClick = () => {
    if (isSpeaking) speechService.stop();
    if (isSleeping) {
      setIsSleeping(false);
      triggerAction('greet', 2000);
      return;
    }
    if (settings.interactionBehavior === 'wave') {
      companionMovementController.wave();
    } else if (settings.interactionBehavior === 'action_panel') {
      handleToggleActionPanel();
    } else {
      handleToggleChat();
    }
  };

  const handleRobotContextMenu = (e: React.MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    setContextMenuPos({ x: e.clientX, y: e.clientY });
  };

  const renderHeader = () => (
    <div
      data-tauri-drag-region
      className={`h-8 flex items-center justify-between px-1 cursor-move z-40 transition-opacity duration-200 select-none ${
        isHovered || activeAlert || isRemindersOpen || isChatOpen || isActionPanelOpen
          ? 'opacity-100'
          : 'opacity-85'
      }`}
      style={{ width: `${Math.max(dimensions.robotWidth, 210)}px` }}
      title="Drag to move companion • Double-click character for Actions • Right-click for menu"
    >
      <div
        data-tauri-drag-region
        className="flex items-center gap-1 px-2 py-0.5 rounded-full vcamp-pill text-[10px] text-vcamp-primary pointer-events-none"
      >
        <Move className="w-2.5 h-2.5" />
        <span className="font-bold truncate max-w-[64px]">{companionNickname}</span>
      </div>

      <div className="flex items-center gap-0.5 vcamp-pill rounded-full px-1 py-0.5">
        <button
          type="button"
          onClick={handleToggleChat}
          className={`p-1 rounded transition-colors ${
            isChatOpen
              ? 'text-vcamp-primary bg-vcamp-secondary'
              : 'text-vcamp-muted hover:text-vcamp-primary'
          }`}
          title="Chat"
        >
          <MessageSquare className="w-3 h-3" />
        </button>

        <button
          type="button"
          onClick={handleToggleActionPanel}
          data-testid="header-action-panel-btn"
          className={`p-1 rounded transition-colors ${
            isActionPanelOpen
              ? 'text-vcamp-primary bg-vcamp-secondary'
              : 'text-vcamp-muted hover:text-vcamp-primary'
          }`}
          title="Action Controls"
        >
          <Gamepad2 className="w-3 h-3" />
        </button>

        <button
          type="button"
          onClick={handleToggleVoice}
          className={`p-1 rounded transition-colors ${
            isRecording ? 'text-vcamp-error bg-red-50' : 'text-vcamp-muted hover:text-vcamp-primary'
          }`}
          title="Voice Input"
        >
          <Mic className="w-3 h-3" />
        </button>

        <button
          type="button"
          onClick={() => void handleTogglePause()}
          data-testid="header-pause-btn"
          className={`p-1 rounded transition-colors ${
            isAnimationPaused
              ? 'text-amber-600 bg-amber-50'
              : 'text-vcamp-muted hover:text-vcamp-primary'
          }`}
          title={isAnimationPaused ? 'Resume Animation' : 'Pause Animation'}
        >
          {isAnimationPaused ? <Play className="w-3 h-3" /> : <Pause className="w-3 h-3" />}
        </button>

        <button
          type="button"
          onClick={() => {
            setIsMinimalSettingsOpen(false);
            setIsRemindersOpen((prev) => !prev);
          }}
          className={`p-1 rounded relative transition-colors ${
            isRemindersOpen
              ? 'text-vcamp-warning bg-amber-50'
              : 'text-vcamp-muted hover:text-vcamp-primary'
          }`}
          title="Reminders"
        >
          <Bell className="w-3 h-3" />
          {pendingReminders.length > 0 && (
            <span className="absolute -top-0.5 -right-0.5 w-1.5 h-1.5 bg-vcamp-primary rounded-full" />
          )}
        </button>

        <button
          type="button"
          onClick={() => openCharacterStudio()}
          data-testid="header-character-studio-btn"
          className="p-1 text-vcamp-muted hover:text-vcamp-primary transition-colors rounded"
          title="Customize Avatar"
        >
          <Users className="w-3 h-3" />
        </button>

        <button
          type="button"
          onClick={() => setIsCompanionSettingsOpen(true)}
          data-testid="header-settings-btn"
          className="p-1 text-vcamp-muted hover:text-vcamp-primary transition-colors rounded"
          title="Desktop Companion Settings"
        >
          <Sliders className="w-3 h-3" />
        </button>

        <button
          type="button"
          onClick={() => {
            setActiveDashboardTab('companion');
            setIsDashboardOpen(true);
          }}
          data-testid="header-workspace-btn"
          className="p-1 text-vcamp-muted hover:text-vcamp-primary transition-colors rounded"
          title="My Companion"
        >
          <Maximize2 className="w-3 h-3" />
        </button>

        {isNativeDesktop && (
          <button
            type="button"
            onClick={() => void minimize_companion_window()}
            className="p-1 text-vcamp-muted hover:text-vcamp-text transition-colors rounded"
            title="Minimize Window"
          >
            <Minimize2 className="w-3 h-3" />
          </button>
        )}

        <button
          type="button"
          onClick={() => void handleHideCompanion()}
          className="p-1 text-vcamp-muted hover:text-vcamp-text transition-colors rounded"
          title="Hide to System Tray"
        >
          <Clock className="w-3 h-3" />
        </button>

        <button
          type="button"
          data-testid="companion-close-btn"
          onClick={() => setIsCloseModalOpen(true)}
          className="p-1 text-vcamp-muted hover:text-vcamp-error hover:bg-red-50 transition-colors rounded"
          title="Hide or Exit VCamp"
        >
          <X className="w-3 h-3" />
        </button>
      </div>
    </div>
  );

  const renderRobotViewport = () => (
    <div
      style={{ width: `${dimensions.robotWidth}px`, height: `${dimensions.robotHeight}px` }}
      className="relative shrink-0 flex items-center justify-center cursor-pointer select-none p-1"
      onClick={handleRobotClick}
      onContextMenu={handleRobotContextMenu}
      title="Click to interact • Double-click for Actions • Right-click for menu"
    >
      {isRemindersOpen && (
        <div
          onClick={(e) => e.stopPropagation()}
          className="fixed top-9 left-1.5 right-1.5 z-50 vcamp-card rounded-xl p-2.5 text-xs space-y-2"
        >
          <div className="flex items-center justify-between pb-1.5 border-b border-vcamp-border">
            <span className="font-semibold text-vcamp-text text-[11px] flex items-center gap-1">
              <Bell className="w-3 h-3 text-vcamp-primary" />
              Reminders ({pendingReminders.length})
            </span>
            <button
              type="button"
              onClick={() => setIsRemindersOpen(false)}
              className="text-vcamp-muted hover:text-vcamp-text"
            >
              <X className="w-3 h-3" />
            </button>
          </div>
          <div className="max-h-32 overflow-y-auto space-y-1.5">
            {pendingReminders.length === 0 ? (
              <p className="text-[10px] text-vcamp-muted text-center py-2">No pending reminders.</p>
            ) : (
              pendingReminders.map((r) => (
                <div
                  key={r.id}
                  className="p-1.5 rounded-lg bg-slate-50 border border-vcamp-border flex items-center justify-between gap-1"
                >
                  <div className="min-w-0 flex-1">
                    <p className="text-vcamp-text text-[10px] truncate font-medium">{r.title}</p>
                    <span className="text-[9px] text-vcamp-primary">
                      {new Date(r.dueTime).toLocaleTimeString([], {
                        hour: '2-digit',
                        minute: '2-digit',
                      })}
                    </span>
                  </div>
                  <div className="flex items-center gap-0.5 shrink-0">
                    <button
                      type="button"
                      onClick={() => reminderService.completeReminder(r.id)}
                      className="p-1 rounded bg-emerald-50 text-vcamp-success hover:bg-emerald-100"
                      title="Complete"
                    >
                      <Check className="w-2.5 h-2.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() => reminderService.snoozeReminder(r.id, 10)}
                      className="p-1 rounded bg-vcamp-secondary text-vcamp-primary hover:bg-blue-100"
                      title="Snooze 10m"
                    >
                      <Clock className="w-2.5 h-2.5" />
                    </button>
                  </div>
                </div>
              ))
            )}
          </div>
        </div>
      )}

      <CompanionScene
        onRobotClick={handleRobotClick}
        onRobotDoubleClick={() => setIsActionPanelOpen((prev) => !prev)}
      />

      <div className="absolute bottom-1 left-1/2 -translate-x-1/2 pointer-events-none z-30 whitespace-nowrap">
        <div
          className={`px-2.5 py-0.5 rounded-full text-[10px] font-semibold flex items-center gap-1.5 vcamp-pill transition-opacity duration-200 ${
            isAnimationPaused
              ? 'text-amber-700 border-amber-200'
              : isRecording
              ? 'text-vcamp-error border-red-200'
              : isSpeaking
              ? 'text-vcamp-primary border-blue-200'
              : isSleeping || state === 'sleep'
              ? 'text-vcamp-muted'
              : state === 'thinking' || currentAction === 'think'
              ? 'text-vcamp-primary'
              : isHovered
              ? 'text-vcamp-text opacity-100'
              : 'opacity-0'
          }`}
        >
          {isAnimationPaused
            ? 'Paused'
            : isRecording
            ? 'Listening...'
            : isSpeaking
            ? 'Speaking...'
            : isSleeping || state === 'sleep'
            ? 'Resting'
            : state === 'thinking' || currentAction === 'think'
            ? 'Thinking...'
            : `${companionNickname} is ready`}
        </div>
      </div>
    </div>
  );

  const handleBreakPlay = useCallback(async () => {
    if (breakInviteBusy || !isAuthenticated || !employee?.id || !activeInviteId) return;
    setBreakInviteBusy(true);
    setBreakInviteError(null);
    try {
      const res = await gameScheduler.startSessionFromInvite(activeInviteId, Date.now());
      if (res.ok) {
        setIsBreakInviteOpen(false);
        setIsGameOverlayOpen(true);
      } else {
        setBreakInviteError('Unable to start your break right now. Please try again.');
      }
    } finally {
      setBreakInviteBusy(false);
    }
  }, [breakInviteBusy, isAuthenticated, employee?.id, activeInviteId]);

  const handleBreakSkip = useCallback(async () => {
    if (breakInviteBusy || !isAuthenticated || !employee?.id || !activeInviteId) return;
    setBreakInviteBusy(true);
    setBreakInviteError(null);
    try {
      await gameScheduler.skipInvite(activeInviteId, Date.now());
      setIsBreakInviteOpen(false);
      setActiveInviteId(null);
    } finally {
      setBreakInviteBusy(false);
    }
  }, [breakInviteBusy, isAuthenticated, employee?.id, activeInviteId]);

  if (!isAuthenticated) {
    return (
      <div className="w-full h-full relative bg-transparent select-none">
        <AuthModal onSuccess={() => useAuthStore.getState().checkAuth()} />
      </div>
    );
  }

  return (
    <div
      className={`w-full h-full relative flex flex-col justify-end select-none ${
        !isNativeDesktop && !isCompanionVisible ? 'hidden' : ''
      }`}
      onMouseEnter={() => setIsHovered(true)}
      onMouseLeave={() => setIsHovered(false)}
    >
      {isCloseModalOpen && (
        <CompanionCloseModal
          companionNickname={companionNickname}
          onHide={handleHideCompanion}
          onExit={handleExitApp}
          onCancel={() => setIsCloseModalOpen(false)}
        />
      )}

      {isCompanionSettingsOpen && (
        <CompanionSettingsPanel
          onClose={() => setIsCompanionSettingsOpen(false)}
          onExitApp={handleExitApp}
        />
      )}

      {isMinimalSettingsOpen && (
        <MinimalSettingsModal
          onClose={() => setIsMinimalSettingsOpen(false)}
          onOpenAdvancedSettings={() => setIsCompanionSettingsOpen(true)}
        />
      )}

      {isDashboardOpen && (
        <Suspense fallback={null}>
          <DashboardModal />
        </Suspense>
      )}

      {isBreakInviteOpen && !isGameOverlayOpen && (
        <div className="fixed bottom-4 right-4 z-[60] max-w-[360px]">
          <BreakInvitePopup
            busy={breakInviteBusy}
            errorMessage={breakInviteError}
            onPlay={() => void handleBreakPlay()}
            onSkip={() => void handleBreakSkip()}
          />
        </div>
      )}

      {isGameOverlayOpen && (
        <div
          data-testid="adventure-game-overlay"
          className="fixed inset-0 z-[70] flex items-center justify-center bg-slate-900/35 backdrop-blur-[2px] p-2.5"
        >
          <div className="w-full max-w-[640px]">
            <AdventureGame
              onExitGame={() => setIsGameOverlayOpen(false)}
              onSessionAutoClose={() => setIsGameOverlayOpen(false)}
            />
          </div>
        </div>
      )}

      {isNativeDesktop ? (
        <div className="w-full h-full flex flex-col justify-end">
          {renderHeader()}
          <div className="flex items-end gap-3 w-full">
            {renderRobotViewport()}
            {isActionPanelOpen && !isChatOpen && (
              <CompanionActionPanel onClose={() => setIsActionPanelOpen(false)} />
            )}
            {activeAlert && !isChatOpen && !isActionPanelOpen && (
              <ReminderBubble reminder={activeAlert} onClose={() => setActiveAlert(null)} />
            )}
            {!activeAlert && isQuestionActive && !isChatOpen && !isActionPanelOpen && (
              <QuestionBubble onClose={() => setIsQuestionActive(false)} />
            )}
            {isChatOpen && (
              <ChatWindow
                style={{ width: `${dimensions.chatWidth}px`, height: `${dimensions.chatHeight}px` }}
              />
            )}
          </div>
        </div>
      ) : (
        <div className="fixed bottom-6 left-6 flex flex-col items-start gap-1 z-40">
          {renderHeader()}
          <div className="flex items-end gap-3">
            {renderRobotViewport()}
            {isActionPanelOpen && !isChatOpen && (
              <CompanionActionPanel onClose={() => setIsActionPanelOpen(false)} />
            )}
            {activeAlert && !isChatOpen && !isActionPanelOpen && (
              <ReminderBubble reminder={activeAlert} onClose={() => setActiveAlert(null)} />
            )}
            {!activeAlert && isQuestionActive && !isChatOpen && !isActionPanelOpen && (
              <QuestionBubble onClose={() => setIsQuestionActive(false)} />
            )}
            {isChatOpen && (
              <ChatWindow
                style={{ width: `${dimensions.chatWidth}px`, height: `${dimensions.chatHeight}px` }}
              />
            )}
          </div>
        </div>
      )}

      {contextMenuPos && (
        <div
          className="fixed z-50 vcamp-card rounded-xl p-1.5 w-52 text-xs text-vcamp-text"
          style={{
            left: `${Math.min(Math.max(contextMenuPos.x, 12), window.innerWidth - 220)}px`,
            top: `${Math.min(Math.max(contextMenuPos.y - 300, 8), window.innerHeight - 360)}px`,
          }}
          onClick={(e) => e.stopPropagation()}
        >
          <div className="px-2.5 py-1.5 text-[10px] font-bold text-vcamp-primary border-b border-vcamp-border uppercase tracking-wider mb-1 flex items-center justify-between">
            <span>VDart Companion</span>
            {employee && <span className="text-vcamp-muted font-medium">{employee.role}</span>}
          </div>

          <div className="grid grid-cols-4 gap-1 px-1 pb-1.5 mb-1 border-b border-vcamp-border">
            <button
              type="button"
              onClick={() => {
                companionMovementController.wave();
                setContextMenuPos(null);
              }}
              className="flex flex-col items-center py-1 rounded-lg hover:bg-vcamp-secondary text-[9px] font-semibold"
              title="Wave"
            >
              <Hand className="w-3 h-3 text-emerald-600" />
              <span>Wave</span>
            </button>
            <button
              type="button"
              onClick={() => {
                companionMovementController.dance();
                setContextMenuPos(null);
              }}
              className="flex flex-col items-center py-1 rounded-lg hover:bg-vcamp-secondary text-[9px] font-semibold"
              title="Dance"
            >
              <Music2 className="w-3 h-3 text-pink-600" />
              <span>Dance</span>
            </button>
            <button
              type="button"
              onClick={() => {
                companionMovementController.jump();
                setContextMenuPos(null);
              }}
              className="flex flex-col items-center py-1 rounded-lg hover:bg-vcamp-secondary text-[9px] font-semibold"
              title="Jump"
            >
              <ArrowUp className="w-3 h-3 text-purple-600" />
              <span>Jump</span>
            </button>
            <button
              type="button"
              onClick={() => {
                companionMovementController.stop();
                setContextMenuPos(null);
              }}
              className="flex flex-col items-center py-1 rounded-lg hover:bg-red-50 text-[9px] font-semibold text-vcamp-error"
              title="Stop"
            >
              <Square className="w-3 h-3" />
              <span>Stop</span>
            </button>
          </div>

          <button
            type="button"
            onClick={handleToggleActionPanel}
            className="w-full flex items-center gap-2 px-2.5 py-1.5 rounded-lg hover:bg-vcamp-secondary hover:text-vcamp-primary text-left"
          >
            <Gamepad2 className="w-3.5 h-3.5 text-vcamp-primary" />
            <span>Action Controls</span>
          </button>

          <button
            type="button"
            onClick={handleToggleChat}
            className="w-full flex items-center gap-2 px-2.5 py-1.5 rounded-lg hover:bg-vcamp-secondary hover:text-vcamp-primary text-left"
          >
            <MessageSquare className="w-3.5 h-3.5 text-vcamp-primary" />
            <span>Open Conversation</span>
          </button>

          <button
            type="button"
            onClick={() => {
              setActiveDashboardTab('companion');
              setIsDashboardOpen(true);
              setContextMenuPos(null);
            }}
            className="w-full flex items-center gap-2 px-2.5 py-1.5 rounded-lg hover:bg-vcamp-secondary hover:text-vcamp-primary text-left"
          >
            <Maximize2 className="w-3.5 h-3.5 text-vcamp-primary" />
            <span>My Companion</span>
          </button>

          <button
            type="button"
            onClick={() => {
              openCharacterStudio();
              setContextMenuPos(null);
            }}
            data-testid="context-character-studio-btn"
            className="w-full flex items-center gap-2 px-2.5 py-1.5 rounded-lg hover:bg-vcamp-secondary hover:text-vcamp-primary text-left"
          >
            <Users className="w-3.5 h-3.5 text-vcamp-primary" />
            <span>Customize Avatar</span>
          </button>

          <button
            type="button"
            onClick={() => {
              setContextMenuPos(null);
              setIsRemindersOpen(false);
              if (isChatOpen) setIsChatOpen(false);
              questionEngineService.triggerQuestion(true);
            }}
            className="w-full flex items-center gap-2 px-2.5 py-1.5 rounded-lg hover:bg-vcamp-secondary hover:text-vcamp-primary text-left"
          >
            <HelpCircle className="w-3.5 h-3.5 text-vcamp-primary" />
            <span>Quick Check-in</span>
          </button>

          <button
            type="button"
            onClick={() => {
              setIsSleeping(!isSleeping);
              setContextMenuPos(null);
            }}
            className="w-full flex items-center gap-2 px-2.5 py-1.5 rounded-lg hover:bg-slate-100 text-left"
          >
            <Moon className="w-3.5 h-3.5 text-vcamp-muted" />
            <span>{isSleeping ? 'Wake Companion' : 'Rest Mode'}</span>
          </button>

          <button
            type="button"
            onClick={() => {
              void handleTogglePause();
              setContextMenuPos(null);
            }}
            className="w-full flex items-center gap-2 px-2.5 py-1.5 rounded-lg hover:bg-slate-100 text-left"
          >
            {isAnimationPaused ? (
              <Play className="w-3.5 h-3.5 text-vcamp-primary" />
            ) : (
              <Pause className="w-3.5 h-3.5 text-vcamp-muted" />
            )}
            <span>{isAnimationPaused ? 'Resume Animation' : 'Pause Animation'}</span>
          </button>

          <button
            type="button"
            onClick={() => {
              setIsCompanionSettingsOpen(true);
              setContextMenuPos(null);
            }}
            className="w-full flex items-center gap-2 px-2.5 py-1.5 rounded-lg hover:bg-slate-100 text-left"
          >
            <Sliders className="w-3.5 h-3.5 text-vcamp-muted" />
            <span>Desktop Settings</span>
          </button>

          <div className="my-1 border-t border-vcamp-border" />

          <button
            type="button"
            onClick={() => void handleHideCompanion()}
            className="w-full flex items-center gap-2 px-2.5 py-1.5 rounded-lg hover:bg-slate-100 text-left"
          >
            <Minimize2 className="w-3.5 h-3.5 text-vcamp-muted" />
            <span>Hide to Tray</span>
          </button>

          <button
            type="button"
            onClick={async () => {
              setContextMenuPos(null);
              await logout();
            }}
            className="w-full flex items-center gap-2 px-2.5 py-1.5 rounded-lg hover:bg-red-50 text-vcamp-error text-left"
          >
            <LogOut className="w-3.5 h-3.5" />
            <span>Sign Out</span>
          </button>

          <button
            type="button"
            onClick={() => void handleExitApp()}
            className="w-full flex items-center gap-2 px-2.5 py-1.5 rounded-lg hover:bg-red-50 text-vcamp-error text-left"
          >
            <Power className="w-3.5 h-3.5" />
            <span>Exit VCamp</span>
          </button>
        </div>
      )}
    </div>
  );
};
