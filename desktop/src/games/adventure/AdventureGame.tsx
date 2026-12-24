import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  Coins,
  Heart,
  Infinity as InfinityIcon,
  LogOut,
  Maximize2,
  Minimize2,
  Music,
  Pause,
  Play,
  RotateCcw,
  Sparkles,
  Timer,
  Volume2,
  VolumeX,
} from 'lucide-react';
import { AdventureCanvas, renderAdventureScene } from './AdventureCanvas';
import {
  AdventureSoundFX,
  createInitialAdventureState,
  ENVIRONMENT_LABELS,
  stepAdventureState,
} from './adventureEngine';
import {
  AdventureGameState,
  EnvironmentTheme,
  InputState,
  TimedPowerUpType,
} from './adventureTypes';
import { formatCountdownMMSS } from '../shared/gameStorage';
import { getGameTimingConfig } from '../shared/gameConfig';
import { gameScheduler } from '../shared/gameScheduler';
import { useGameSession } from '../shared/useGameSession';
import '../shared/sharedGames.css';
import './adventure.css';

function isTypingTarget(el: EventTarget | Element | null): boolean {
  if (!el || !(el instanceof HTMLElement)) return false;
  const tag = el.tagName;
  return (
    tag === 'INPUT' ||
    tag === 'TEXTAREA' ||
    tag === 'SELECT' ||
    el.isContentEditable
  );
}

export interface AdventureGameProps {
  onExitGame?: () => void;
  onSessionAutoClose?: () => void;
}

function buildInitialPlayState(): AdventureGameState {
  const sched = gameScheduler.getState();
  const remMs = gameScheduler.getRemainingSessionMs(Date.now());
  if (sched.sessionStatus !== 'active' || remMs <= 0) {
    const expired = createInitialAdventureState('timeout');
    expired.finishReason = 'session_limit';
    expired.timeLeft = 0;
    expired.player.animState = 'goodbye';
    expired.player.mood = 'goodbye';
    return expired;
  }

  const fresh = createInitialAdventureState('playing');
  fresh.timeLeft = Math.ceil(remMs / 1000);
  return fresh;
}

const POWERUP_BADGE_META: Record<TimedPowerUpType, { icon: string; style: string }> = {
  speed: { icon: '⚡', style: 'bg-sky-100 text-sky-800 border-sky-300' },
  super_jump: { icon: '🚀', style: 'bg-pink-100 text-pink-800 border-pink-300' },
  shield: { icon: '🛡️', style: 'bg-teal-100 text-teal-800 border-teal-300' },
  magnet: { icon: '🧲', style: 'bg-indigo-100 text-indigo-800 border-indigo-300' },
};

export const AdventureGame: React.FC<AdventureGameProps> = ({
  onExitGame,
  onSessionAutoClose,
}) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const stateRef = useRef<AdventureGameState>(buildInitialPlayState());
  const inputRef = useRef<InputState>({
    left: false,
    right: false,
    jump: false,
    jumpJustPressed: false,
  });
  const pointerInputRef = useRef<{ left: boolean; right: boolean; jump: boolean }>({
    left: false,
    right: false,
    jump: false,
  });
  const soundRef = useRef<AdventureSoundFX | null>(null);
  const rafRef = useRef<number | null>(null);
  const lastTimeRef = useRef<number>(0);

  const [hud, setHud] = useState(() => ({
    status: stateRef.current.status,
    coins: stateRef.current.coinsCollected,
    lives: stateRef.current.player.lives,
    maxLives: stateRef.current.player.maxLives,
    theme: stateRef.current.currentTheme as EnvironmentTheme,
    encouragement: stateRef.current.encouragementMessage,
    activePowerUps: { ...stateRef.current.activePowerUps },
  }));

  const [isMuted, setIsMuted] = useState(false);
  const [musicEnabled, setMusicEnabled] = useState(false);

  const sessionRef = useRef<ReturnType<typeof useGameSession> | null>(null);
  const pointerDownAtRef = useRef<{ left: number; right: number }>({ left: 0, right: 0 });
  const tapBoostUntilRef = useRef<{ left: number; right: number }>({ left: 0, right: 0 });

  const clearInputs = useCallback(() => {
    inputRef.current.left = false;
    inputRef.current.right = false;
    inputRef.current.jump = false;
    inputRef.current.jumpJustPressed = false;
    pointerInputRef.current.left = false;
    pointerInputRef.current.right = false;
    pointerInputRef.current.jump = false;
    tapBoostUntilRef.current.left = 0;
    tapBoostUntilRef.current.right = 0;
  }, []);

  const clearPointerInputs = useCallback(() => {
    pointerInputRef.current.left = false;
    pointerInputRef.current.right = false;
    pointerInputRef.current.jump = false;
  }, []);

  /**
   * Bind shared pointer + touch hold/tap handlers for bottom-left movement buttons.
   */
  const bindDirectionHandlers = useCallback((dir: 'left' | 'right') => {
    const startHold = (pointerId?: number, target?: HTMLButtonElement | null) => {
      if (typeof pointerId === 'number' && target) {
        try {
          target.setPointerCapture?.(pointerId);
        } catch {}
      }
      const now = performance.now();
      pointerDownAtRef.current[dir] = now;
      tapBoostUntilRef.current[dir] = Math.max(tapBoostUntilRef.current[dir], now + 140);
      pointerInputRef.current[dir] = true;
    };

    const endHold = (pointerId?: number, target?: HTMLButtonElement | null) => {
      if (typeof pointerId === 'number' && target) {
        try {
          if (target.hasPointerCapture?.(pointerId)) {
            target.releasePointerCapture(pointerId);
          }
        } catch {}
      }
      if (performance.now() - pointerDownAtRef.current[dir] >= 120) {
        tapBoostUntilRef.current[dir] = 0;
      }
      pointerInputRef.current[dir] = false;
    };

    return {
      onPointerDown: (e: React.PointerEvent<HTMLButtonElement>) => {
        e.preventDefault();
        startHold(e.pointerId, e.currentTarget);
      },
      onPointerUp: (e: React.PointerEvent<HTMLButtonElement>) => {
        endHold(e.pointerId, e.currentTarget);
      },
      onPointerLeave: () => {
        pointerInputRef.current[dir] = false;
      },
      onPointerCancel: () => {
        tapBoostUntilRef.current[dir] = 0;
        pointerInputRef.current[dir] = false;
      },
      onTouchStart: () => startHold(),
      onTouchEnd: () => endHold(),
      onTouchCancel: () => {
        tapBoostUntilRef.current[dir] = 0;
        pointerInputRef.current[dir] = false;
      },
    };
  }, []);

  const syncHudFromState = useCallback(() => {
    const s = stateRef.current;
    const spSec = Math.ceil(s.activePowerUps.speed);
    const sjSec = Math.ceil(s.activePowerUps.super_jump);
    const shSec = Math.ceil(s.activePowerUps.shield);
    const mgSec = Math.ceil(s.activePowerUps.magnet);

    setHud((prev) => {
      if (
        prev.status === s.status &&
        prev.coins === s.coinsCollected &&
        prev.lives === s.player.lives &&
        prev.theme === s.currentTheme &&
        prev.encouragement === s.encouragementMessage &&
        Math.ceil(prev.activePowerUps.speed) === spSec &&
        Math.ceil(prev.activePowerUps.super_jump) === sjSec &&
        Math.ceil(prev.activePowerUps.shield) === shSec &&
        Math.ceil(prev.activePowerUps.magnet) === mgSec
      ) {
        return prev;
      }
      return {
        status: s.status,
        coins: s.coinsCollected,
        lives: s.player.lives,
        maxLives: s.player.maxLives,
        theme: s.currentTheme,
        encouragement: s.encouragementMessage,
        activePowerUps: {
          speed: spSec,
          super_jump: sjSec,
          shield: shSec,
          magnet: mgSec,
        },
      };
    });
  }, []);

  const handleSessionExpire = useCallback(() => {
    clearInputs();
    soundRef.current?.stopMusic();
    soundRef.current?.playCelebration();
    const s = stateRef.current;
    s.status = 'timeout';
    s.finishReason = 'session_limit';
    s.timeLeft = 0;
    s.player.mood = 'goodbye';
    s.player.animState = 'goodbye';
    syncHudFromState();
  }, [clearInputs, syncHudFromState]);

  const handleCloseOverlay = useCallback(() => {
    clearInputs();
    soundRef.current?.stopMusic();
    if (rafRef.current !== null) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
    if (sessionRef.current?.sessionExpired && onSessionAutoClose) {
      onSessionAutoClose();
    } else if (onExitGame) {
      onExitGame();
    }
  }, [clearInputs, onExitGame, onSessionAutoClose]);

  const session = useGameSession({
    rootRef: containerRef,
    onSessionExpire: handleSessionExpire,
    onAutoReturnToChat: handleCloseOverlay,
  });
  sessionRef.current = session;

  const handleRestartWithinSession = useCallback(async () => {
    if (session.sessionExpired) return;
    const nextRun = await session.startNewRunWithinSession();
    if (!nextRun) return;

    clearInputs();
    const fresh = createInitialAdventureState('playing');
    fresh.timeLeft = session.sessionRemainingSec;
    stateRef.current = fresh;
    lastTimeRef.current = performance.now();
    syncHudFromState();
    containerRef.current?.focus();
  }, [clearInputs, session, syncHudFromState]);

  const togglePause = useCallback(() => {
    if (session.sessionExpired) return;
    const s = stateRef.current;
    if (s.status === 'playing') {
      s.status = 'paused';
      clearInputs();
      soundRef.current?.stopMusic();
      syncHudFromState();
    } else if (s.status === 'paused') {
      if (gameScheduler.getRemainingSessionMs(Date.now()) <= 0) {
        void session.completeSessionNow();
        return;
      }
      s.status = 'playing';
      if (musicEnabled && !isMuted) {
        soundRef.current?.startMusic();
      }
      lastTimeRef.current = performance.now();
      syncHudFromState();
      containerRef.current?.focus();
    }
  }, [clearInputs, isMuted, musicEnabled, session, syncHudFromState]);

  const handleExit = useCallback(() => {
    session.cancelAutoReturn();
    soundRef.current?.stopMusic();
    void session.exitFullscreen().finally(() => {
      handleCloseOverlay();
    });
  }, [handleCloseOverlay, session]);

  const toggleMute = useCallback(() => {
    setIsMuted((prev) => {
      const next = !prev;
      soundRef.current?.setMuted(next);
      return next;
    });
    containerRef.current?.focus();
  }, []);

  const toggleMusic = useCallback(() => {
    setMusicEnabled((prev) => {
      const next = !prev;
      soundRef.current?.setMusicEnabled(next);
      return next;
    });
    containerRef.current?.focus();
  }, []);

  useEffect(() => {
    soundRef.current = new AdventureSoundFX();
    return () => {
      if (rafRef.current !== null) {
        cancelAnimationFrame(rafRef.current);
        rafRef.current = null;
      }
      soundRef.current?.dispose();
      soundRef.current = null;
    };
  }, []);

  const togglePauseRef = useRef(togglePause);
  useEffect(() => {
    togglePauseRef.current = togglePause;
  }, [togglePause]);

  // Main requestAnimationFrame loop (resilient against per-frame exceptions so physics never stalls)
  useEffect(() => {
    let active = true;
    lastTimeRef.current = performance.now();
    containerRef.current?.focus();

    const tick = (now: number) => {
      if (!active) return;
      try {
        const dt = Math.min(0.05, Math.max(0, (now - lastTimeRef.current) / 1000));
        lastTimeRef.current = now;

        const s = stateRef.current;
        const remMs = gameScheduler.getRemainingSessionMs(Date.now());

        if (s.status === 'playing' && !sessionRef.current?.sessionExpired && remMs > 0) {
          s.timeLeft = Math.max(0.05, remMs / 1000);
          const frameInput: InputState = {
            left:
              inputRef.current.left ||
              pointerInputRef.current.left ||
              now < tapBoostUntilRef.current.left,
            right:
              inputRef.current.right ||
              pointerInputRef.current.right ||
              now < tapBoostUntilRef.current.right,
            jump: inputRef.current.jump || pointerInputRef.current.jump,
            jumpJustPressed: inputRef.current.jumpJustPressed,
          };

          stepAdventureState(s, frameInput, dt, {
            onCoinCollect: (isGolden) => soundRef.current?.playCoin(isGolden),
            onJump: () => soundRef.current?.playJump(),
            onDoubleJump: () => soundRef.current?.playDoubleJump(),
            onBounce: () => soundRef.current?.playBounce(),
            onStomp: () => soundRef.current?.playStomp(),
            onHurt: () => soundRef.current?.playHurt(),
            onPowerUp: () => soundRef.current?.playPowerUp(),
            onGiftReward: () => soundRef.current?.playGiftReward(),
            onCelebration: () => soundRef.current?.playCelebration(),
          });
          inputRef.current.jumpJustPressed = false;
          containerRef.current?.setAttribute('data-player-x', String(Math.round(s.player.x)));
          syncHudFromState();
        }

        const canvas = canvasRef.current;
        if (canvas) {
          const ctx = canvas.getContext('2d');
          if (ctx) {
            renderAdventureScene(ctx, s, now / 1000);
          }
        }
      } catch (err) {
        console.error('[AdventureGame] Physics/render frame error recovered:', err);
      } finally {
        if (active) {
          rafRef.current = requestAnimationFrame(tick);
        }
      }
    };

    rafRef.current = requestAnimationFrame(tick);
    return () => {
      active = false;
      if (rafRef.current !== null) {
        cancelAnimationFrame(rafRef.current);
        rafRef.current = null;
      }
    };
  }, [syncHudFromState]);

  // Keyboard & pointer controls attached to window in capture phase (never torn down by timer ticks)
  useEffect(() => {
    if ((hud.status !== 'playing' && hud.status !== 'paused') || session.sessionExpired) {
      clearInputs();
      return;
    }

    const isLeftKey = (e: KeyboardEvent) =>
      e.code === 'ArrowLeft' || e.key === 'ArrowLeft' || e.code === 'KeyA' || e.key.toLowerCase() === 'a';
    const isRightKey = (e: KeyboardEvent) =>
      e.code === 'ArrowRight' || e.key === 'ArrowRight' || e.code === 'KeyD' || e.key.toLowerCase() === 'd';
    const isJumpKey = (e: KeyboardEvent) =>
      e.code === 'ArrowUp' ||
      e.key === 'ArrowUp' ||
      e.code === 'KeyW' ||
      e.key.toLowerCase() === 'w' ||
      e.code === 'Space' ||
      e.key === ' ';

    const handleKeyDown = (e: KeyboardEvent) => {
      if (isTypingTarget(e.target) || isTypingTarget(document.activeElement)) {
        return;
      }

      if (e.code === 'KeyP' || e.key.toLowerCase() === 'p') {
        e.preventDefault();
        togglePauseRef.current();
        return;
      }

      if (hud.status !== 'playing') {
        return;
      }

      if (isLeftKey(e)) {
        e.preventDefault();
        inputRef.current.left = true;
      } else if (isRightKey(e)) {
        e.preventDefault();
        inputRef.current.right = true;
      } else if (isJumpKey(e)) {
        e.preventDefault();
        if (!inputRef.current.jump) {
          inputRef.current.jumpJustPressed = true;
        }
        inputRef.current.jump = true;
      }
    };

    const handleKeyUp = (e: KeyboardEvent) => {
      if (isLeftKey(e)) {
        e.preventDefault();
        inputRef.current.left = false;
      } else if (isRightKey(e)) {
        e.preventDefault();
        inputRef.current.right = false;
      } else if (isJumpKey(e)) {
        e.preventDefault();
        inputRef.current.jump = false;
      }
    };

    const handleFocusIn = (e: FocusEvent) => {
      if (isTypingTarget(e.target)) {
        clearInputs();
      }
    };

    window.addEventListener('keydown', handleKeyDown, { capture: true, passive: false });
    window.addEventListener('keyup', handleKeyUp, { capture: true, passive: false });
    window.addEventListener('blur', clearInputs);
    window.addEventListener('pointerup', clearPointerInputs);
    window.addEventListener('pointercancel', clearPointerInputs);
    document.addEventListener('focusin', handleFocusIn);

    return () => {
      window.removeEventListener('keydown', handleKeyDown, true);
      window.removeEventListener('keyup', handleKeyUp, true);
      window.removeEventListener('blur', clearInputs);
      window.removeEventListener('pointerup', clearPointerInputs);
      window.removeEventListener('pointercancel', clearPointerInputs);
      document.removeEventListener('focusin', handleFocusIn);
    };
  }, [hud.status, session.sessionExpired, clearInputs, clearPointerInputs]);

  const isPlayingOrPaused =
    (hud.status === 'playing' || hud.status === 'paused') && !session.sessionExpired;
  const isFinished =
    hud.status === 'lost' || hud.status === 'timeout' || session.sessionExpired;

  const displayedTime = session.sessionRemainingSec;
  const { testMode, sessionMaxSeconds } = getGameTimingConfig();
  const envInfo = ENVIRONMENT_LABELS[hud.theme] || ENVIRONMENT_LABELS.green_hills;
  const activeTimedPowerUps = (Object.keys(POWERUP_BADGE_META) as TimedPowerUpType[]).filter(
    (k) => hud.activePowerUps[k] > 0
  );

  return (
    <div
      ref={containerRef}
      tabIndex={0}
      data-testid="adventure-game-root"
      data-vcamp-game-fullscreen={session.isFullscreen ? 'true' : 'false'}
      className={`adventure-root ${session.isFullscreen ? 'vcamp-game-fullscreen' : ''}`}
    >
      {/* Top HUD Bar (Non-competitive calm break controls) */}
      <div className="adventure-hud">
        <div className="flex items-center gap-1.5 min-w-0 flex-wrap">
          {testMode && (
            <span
              data-testid="adventure-test-mode-badge"
              className="adventure-badge border bg-amber-100 text-amber-900 border-amber-300"
              title="Temporary TEST MODE active (30s interval / 10s game session)"
            >
              TEST MODE • {sessionMaxSeconds}s
            </span>
          )}

          <span className="vcamp-endless-pill" title={`Environment: ${envInfo.name}`}>
            <InfinityIcon className="w-2.5 h-2.5" />
            <span>{envInfo.emoji} {envInfo.name}</span>
          </span>

          <span
            data-testid="adventure-timer"
            className="adventure-badge border bg-sky-50 text-sky-700 border-sky-200"
            title="One-minute stress-relief break timer"
          >
            <Timer className="w-3 h-3 shrink-0" />
            <span>{formatCountdownMMSS(displayedTime)}</span>
          </span>

          <span
            data-testid="adventure-coins"
            className="adventure-badge bg-amber-50 text-amber-700 border border-amber-200"
            title="Temporary coins collected this run"
          >
            <Coins className="w-3 h-3 shrink-0 text-amber-500" />
            <span>{hud.coins}</span>
          </span>

          <span
            className="adventure-hearts"
            aria-label={`${hud.lives} of ${hud.maxLives} energy hearts`}
            title="Energy hearts (auto-refreshes gently)"
          >
            {Array.from({ length: hud.maxLives }).map((_, idx) => (
              <Heart
                key={idx}
                className={`w-2.5 h-2.5 ${
                  idx < hud.lives
                    ? 'text-rose-400 fill-rose-400'
                    : 'text-slate-300 fill-slate-200'
                }`}
              />
            ))}
          </span>
        </div>

        <div className="flex items-center gap-1 shrink-0">
          <button
            type="button"
            data-testid="adventure-fullscreen-btn"
            onClick={() => void session.toggleFullscreen()}
            className="adventure-icon-btn"
            title={session.isFullscreen ? 'Exit Full Screen' : 'Full Screen'}
            aria-label={session.isFullscreen ? 'Exit Full Screen' : 'Full Screen'}
          >
            {session.isFullscreen ? (
              <Minimize2 className="w-3 h-3 text-vcamp-primary" />
            ) : (
              <Maximize2 className="w-3 h-3" />
            )}
          </button>

          <button
            type="button"
            data-testid="adventure-music-btn"
            onClick={toggleMusic}
            className={`adventure-icon-btn ${musicEnabled && !isMuted ? 'text-indigo-600 bg-indigo-50 border-indigo-200' : ''}`}
            title={musicEnabled ? 'Stop Relaxing Music' : 'Play Relaxing Music'}
            aria-label={musicEnabled ? 'Stop Relaxing Music' : 'Play Relaxing Music'}
          >
            <Music className="w-3 h-3" />
          </button>

          <button
            type="button"
            data-testid="adventure-mute-btn"
            onClick={toggleMute}
            className="adventure-icon-btn"
            title={isMuted ? 'Unmute Sound' : 'Mute Sound'}
            aria-label={isMuted ? 'Unmute Sound' : 'Mute Sound'}
          >
            {isMuted ? <VolumeX className="w-3 h-3" /> : <Volume2 className="w-3 h-3" />}
          </button>

          {isPlayingOrPaused && (
            <>
              <button
                type="button"
                data-testid="adventure-pause-btn"
                onClick={togglePause}
                className="adventure-icon-btn"
                title={hud.status === 'paused' ? 'Resume' : 'Pause'}
                aria-label={hud.status === 'paused' ? 'Resume game' : 'Pause game'}
              >
                {hud.status === 'paused' ? (
                  <Play className="w-3 h-3 text-emerald-600" />
                ) : (
                  <Pause className="w-3 h-3" />
                )}
              </button>

              <button
                type="button"
                data-testid="adventure-restart-btn"
                onClick={() => void handleRestartWithinSession()}
                className="adventure-icon-btn"
                title="Restart within active break"
                aria-label="Restart game"
              >
                <RotateCcw className="w-3 h-3" />
              </button>
            </>
          )}

          <button
            type="button"
            data-testid="adventure-exit-btn"
            onClick={handleExit}
            className="adventure-icon-btn hover:text-red-600 hover:bg-red-50"
            title="Exit Break Game"
            aria-label="Exit Break Game"
          >
            <LogOut className="w-3 h-3" />
          </button>
        </div>
      </div>

      {/* Canvas Viewport & State Overlays */}
      <div className="adventure-stage adventure-overlay-stage">
        <AdventureCanvas
          canvasRef={canvasRef}
          onCanvasClick={() => containerRef.current?.focus()}
        />

        {isPlayingOrPaused && (activeTimedPowerUps.length > 0 || hud.encouragement) && (
          <div className="adventure-floating-hud">
            <div className="flex items-center gap-1 flex-wrap">
              {activeTimedPowerUps.map((key) => (
                <span
                  key={key}
                  data-testid={`adventure-powerup-${key}`}
                  className={`adventure-powerup-pill border ${POWERUP_BADGE_META[key].style}`}
                >
                  <span>{POWERUP_BADGE_META[key].icon}</span>
                  <span>{Math.ceil(hud.activePowerUps[key])}s</span>
                </span>
              ))}
            </div>
            {hud.encouragement && (
              <span data-testid="adventure-encouragement" className="adventure-cheer-pill">
                {hud.encouragement}
              </span>
            )}
          </div>
        )}

        {/* Pause Overlay */}
        {hud.status === 'paused' && !session.sessionExpired && (
          <div className="adventure-overlay">
            <div className="adventure-modal-card">
              <h4 className="text-sm font-extrabold text-slate-800">Take a Breather</h4>
              <p className="text-[10px] text-slate-600 mt-0.5">
                Break timer: <b>{formatCountdownMMSS(session.sessionRemainingSec)}</b> remaining
              </p>
              <div className="flex flex-wrap items-center justify-center gap-1.5 mt-2.5">
                <button
                  type="button"
                  data-testid="adventure-resume-btn"
                  onClick={togglePause}
                  className="adventure-primary-btn"
                >
                  <Play className="w-3 h-3 fill-current" />
                  <span>Resume</span>
                </button>
                <button
                  type="button"
                  onClick={() => void handleRestartWithinSession()}
                  className="adventure-secondary-btn"
                >
                  Restart
                </button>
                <button type="button" onClick={handleExit} className="adventure-secondary-btn">
                  Exit
                </button>
              </div>
            </div>
          </div>
        )}

        {/* Positive Non-Competitive Completion Overlay */}
        {isFinished && (
          <div className="adventure-overlay">
            <div className="adventure-modal-card" data-testid="adventure-result-screen">
              <div className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-bold mb-1.5 bg-sky-100 text-sky-800">
                <Sparkles className="w-3 h-3" />
                <span>Break Complete!</span>
              </div>

              <p
                data-testid="adventure-session-expired-notice"
                className="text-xs font-semibold text-slate-700 leading-snug"
              >
                Hope you feel refreshed and ready to continue! Returning in{' '}
                {session.autoReturnCountdown ?? 0}s...
              </p>

              <div className="flex flex-wrap items-center justify-center gap-1.5 mt-3">
                {!session.sessionExpired && (
                  <button
                    type="button"
                    data-testid="adventure-play-again-btn"
                    onClick={() => void handleRestartWithinSession()}
                    className="adventure-primary-btn"
                  >
                    <RotateCcw className="w-3 h-3" />
                    <span>Restart Break Run</span>
                  </button>
                )}

                <button
                  type="button"
                  data-testid="adventure-back-to-games-btn"
                  onClick={handleExit}
                  className="adventure-secondary-btn"
                >
                  Close Game
                </button>
              </div>
            </div>
          </div>
        )}
      </div>

      {/* On-Screen Mouse / Touch Controls */}
      <div className="adventure-controls">
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            data-testid="adventure-ctrl-left"
            disabled={hud.status !== 'playing' || session.sessionExpired}
            {...bindDirectionHandlers('left')}
            className="adventure-ctrl-btn"
            aria-label="Move Left"
            title="Move Left (Arrow Left / A)"
          >
            <ArrowLeft className="w-3.5 h-3.5" />
          </button>

          <button
            type="button"
            data-testid="adventure-ctrl-right"
            disabled={hud.status !== 'playing' || session.sessionExpired}
            {...bindDirectionHandlers('right')}
            className="adventure-ctrl-btn"
            aria-label="Move Right"
            title="Move Right (Arrow Right / D)"
          >
            <ArrowRight className="w-3.5 h-3.5" />
          </button>
        </div>

        <span className="text-[10px] text-slate-500 font-medium truncate">
          {envInfo.name} • Double-jump ready
        </span>

        <button
          type="button"
          data-testid="adventure-ctrl-jump"
          disabled={hud.status !== 'playing' || session.sessionExpired}
          onPointerDown={(e) => {
            e.preventDefault();
            if (!inputRef.current.jump && !pointerInputRef.current.jump) {
              inputRef.current.jumpJustPressed = true;
            }
            pointerInputRef.current.jump = true;
          }}
          onPointerUp={() => {
            pointerInputRef.current.jump = false;
          }}
          onPointerLeave={() => {
            pointerInputRef.current.jump = false;
          }}
          onPointerCancel={() => {
            pointerInputRef.current.jump = false;
          }}
          onTouchStart={() => {
            if (!inputRef.current.jump && !pointerInputRef.current.jump) {
              inputRef.current.jumpJustPressed = true;
            }
            pointerInputRef.current.jump = true;
          }}
          onTouchEnd={() => {
            pointerInputRef.current.jump = false;
          }}
          onTouchCancel={() => {
            pointerInputRef.current.jump = false;
          }}
          className="adventure-ctrl-btn adventure-ctrl-jump"
          aria-label="Jump or Double Jump"
          title="Jump / Double-Jump (Space / Arrow Up / W)"
        >
          <ArrowUp className="w-3.5 h-3.5" />
          <span>Jump x2</span>
        </button>
      </div>
    </div>
  );
};
