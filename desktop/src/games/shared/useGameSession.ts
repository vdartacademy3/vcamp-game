import React, { useCallback, useEffect, useRef, useState } from 'react';
import { invokeDesktopCommand, isDesktopApp, listenDesktopEvent } from '../../services/desktopBridge';
import {
  GAME_SESSION_MAX_SECONDS,
  gameScheduler,
  PersistentGameScheduleState,
} from './gameScheduler';
import { getGameTimingConfig } from './gameConfig';

export const SESSION_MAX_SECONDS = GAME_SESSION_MAX_SECONDS;
export const AUTO_RETURN_TO_CHAT_SECONDS = 4;

export interface UseGameSessionOptions {
  rootRef: React.RefObject<HTMLDivElement>;
  onSessionExpire: () => void;
  onAutoReturnToChat: () => void;
}

export interface GameSessionController {
  sessionId: string;
  runId: string;
  sessionRemainingSec: number;
  sessionExpired: boolean;
  sessionActive: boolean;
  isFullscreen: boolean;
  autoReturnCountdown: number | null;
  startNewRunWithinSession: () => Promise<string | null>;
  completeSessionNow: () => Promise<void>;
  toggleFullscreen: () => Promise<void>;
  exitFullscreen: () => Promise<void>;
  cancelAutoReturn: () => void;
}

/**
 * Central session hook backed by `gameScheduler` persistent timestamps.
 * Never resets or creates a fresh 2-minute session on remount, reload, pause, or fullscreen.
 */
export function useGameSession(options: UseGameSessionOptions): GameSessionController {
  const { rootRef, onSessionExpire, onAutoReturnToChat } = options;

  const initialSchedule = gameScheduler.getState();
  const initialRemainingMs = gameScheduler.getRemainingSessionMs(Date.now());
  const initiallyActive = initialSchedule.sessionStatus === 'active' && initialRemainingMs > 0;

  const [sessionId, setSessionId] = useState<string>(
    () => initialSchedule.activeSessionId || 'sess-none'
  );
  const [runId, setRunId] = useState<string>(
    () => initialSchedule.activeRunId || 'run-none'
  );
  const [sessionRemainingSec, setSessionRemainingSec] = useState<number>(() =>
    initiallyActive ? Math.ceil(initialRemainingMs / 1000) : 0
  );
  const [sessionExpired, setSessionExpired] = useState<boolean>(() => !initiallyActive);
  const [sessionActive, setSessionActive] = useState<boolean>(() => initiallyActive);
  const [isFullscreen, setIsFullscreen] = useState<boolean>(false);
  const [autoReturnCountdown, setAutoReturnCountdown] = useState<number | null>(null);

  const sessionExpiredRef = useRef<boolean>(!initiallyActive);
  const onSessionExpireRef = useRef(onSessionExpire);
  const onAutoReturnRef = useRef(onAutoReturnToChat);
  const autoReturnTimerRef = useRef<number | null>(null);

  useEffect(() => {
    onSessionExpireRef.current = onSessionExpire;
  }, [onSessionExpire]);

  useEffect(() => {
    onAutoReturnRef.current = onAutoReturnToChat;
  }, [onAutoReturnToChat]);

  const cancelAutoReturn = useCallback(() => {
    if (autoReturnTimerRef.current !== null) {
      window.clearInterval(autoReturnTimerRef.current);
      autoReturnTimerRef.current = null;
    }
    setAutoReturnCountdown(null);
  }, []);

  const exitFullscreen = useCallback(async () => {
    if (isDesktopApp()) {
      try {
        await invokeDesktopCommand('set_window_fullscreen', { enabled: false }, false);
      } catch {}
    } else {
      try {
        if (typeof document !== 'undefined' && document.fullscreenElement) {
          await document.exitFullscreen();
        }
      } catch {}
    }
    setIsFullscreen(false);
  }, []);

  const toggleFullscreen = useCallback(async () => {
    if (isFullscreen) {
      await exitFullscreen();
      return;
    }

    if (isDesktopApp()) {
      try {
        await invokeDesktopCommand('set_window_fullscreen', { enabled: true }, false);
      } catch {}
      setIsFullscreen(true);
      rootRef.current?.focus();
      return;
    }

    let enteredNative = false;
    try {
      const el = rootRef.current;
      if (el && typeof el.requestFullscreen === 'function') {
        await el.requestFullscreen();
        enteredNative = Boolean(document.fullscreenElement);
      }
    } catch {}

    setIsFullscreen(true);
    if (!enteredNative) {
      rootRef.current?.focus();
    }
  }, [exitFullscreen, isFullscreen, rootRef]);

  useEffect(() => {
    const handleFsChange = () => {
      if (isDesktopApp()) return;
      const active = Boolean(document.fullscreenElement);
      setIsFullscreen(active);
    };

    document.addEventListener('fullscreenchange', handleFsChange);

    let unlistenElectron = () => {};
    if (isDesktopApp()) {
      void listenDesktopEvent<{ fullscreen?: boolean }>('vcamp:window-fullscreen-changed', (payload) => {
        setIsFullscreen(Boolean(payload?.fullscreen));
      }).then((fn) => {
        unlistenElectron = fn;
      });
    }

    return () => {
      document.removeEventListener('fullscreenchange', handleFsChange);
      unlistenElectron();
    };
  }, []);

  const triggerSessionCompletedView = useCallback(() => {
    if (autoReturnTimerRef.current !== null) return;
    let remaining = getGameTimingConfig().autoCloseDelaySeconds;
    setAutoReturnCountdown(remaining);

    autoReturnTimerRef.current = window.setInterval(() => {
      remaining -= 1;
      if (remaining <= 0) {
        if (autoReturnTimerRef.current !== null) {
          window.clearInterval(autoReturnTimerRef.current);
          autoReturnTimerRef.current = null;
        }
        setAutoReturnCountdown(0);
        void exitFullscreen().finally(() => {
          onAutoReturnRef.current();
        });
      } else {
        setAutoReturnCountdown(remaining);
      }
    }, 1000);
  }, [exitFullscreen]);

  const handleTransitionToExpired = useCallback(() => {
    if (!sessionExpiredRef.current) {
      sessionExpiredRef.current = true;
      setSessionExpired(true);
      setSessionActive(false);
      setSessionRemainingSec(0);
      onSessionExpireRef.current();
      triggerSessionCompletedView();
    }
  }, [triggerSessionCompletedView]);

  // Subscribe to the single central scheduler ticker (no duplicate interval timers)
  useEffect(() => {
    let active = true;
    gameScheduler.ensureTickerRunning();

    const syncFromSchedule = (s: PersistentGameScheduleState) => {
      if (!active) return;
      if (s.activeSessionId) setSessionId(s.activeSessionId);
      if (s.activeRunId) setRunId(s.activeRunId);

      const now = Date.now();
      const remMs =
        s.sessionStatus === 'active' && s.currentSessionExpiryAt
          ? Math.max(0, s.currentSessionExpiryAt - now)
          : 0;

      if (s.sessionStatus === 'active' && remMs > 0) {
        const sec = Math.ceil(remMs / 1000);
        sessionExpiredRef.current = false;
        setSessionExpired(false);
        setSessionActive(true);
        setSessionRemainingSec(sec);
      } else {
        setSessionRemainingSec(0);
        handleTransitionToExpired();
      }
    };

    syncFromSchedule(gameScheduler.getState());
    const unsub = gameScheduler.subscribe(syncFromSchedule);

    // Lightweight UI second-sync aligned with persistent expiry timestamp (no separate expiry logic)
    const uiTick = window.setInterval(() => {
      if (!active) return;
      const s = gameScheduler.getState();
      if (s.sessionStatus === 'active' && s.currentSessionExpiryAt) {
        const remMs = Math.max(0, s.currentSessionExpiryAt - Date.now());
        setSessionRemainingSec(Math.ceil(remMs / 1000));
        if (remMs <= 0) {
          void gameScheduler.tick(Date.now());
        }
      }
    }, 500);

    return () => {
      active = false;
      unsub();
      window.clearInterval(uiTick);
      cancelAutoReturn();
      if (typeof document !== 'undefined' && document.fullscreenElement) {
        void document.exitFullscreen().catch(() => {});
      }
      if (isDesktopApp()) {
        void invokeDesktopCommand('set_window_fullscreen', { enabled: false }, false).catch(() => {});
      }
    };
  }, [cancelAutoReturn, handleTransitionToExpired]);

  const startNewRunWithinSession = useCallback(async () => {
    if (sessionExpiredRef.current) return null;
    const nextRun = await gameScheduler.startNewRunWithinActiveSession(Date.now());
    if (!nextRun) {
      handleTransitionToExpired();
      return null;
    }
    setRunId(nextRun);
    return nextRun;
  }, [handleTransitionToExpired]);

  const completeSessionNow = useCallback(async () => {
    await gameScheduler.completeOrExpireSession(Date.now());
    handleTransitionToExpired();
  }, [handleTransitionToExpired]);

  return {
    sessionId,
    runId,
    sessionRemainingSec,
    sessionExpired,
    sessionActive,
    isFullscreen,
    autoReturnCountdown,
    startNewRunWithinSession,
    completeSessionNow,
    toggleFullscreen,
    exitFullscreen,
    cancelAutoReturn,
  };
}
