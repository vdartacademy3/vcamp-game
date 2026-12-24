/**
 * VCamp Autonomous Behavior Engine
 * Drives natural, configurable idle/patrol/jump/window-exploration behaviors.
 * Respects pause/resume, companion visibility, and active chat/speech state.
 */
import { companionMovementController } from './companionMovementController';
import { animationController } from './animationController';
import { useCompanionStore } from '../stores/companionStore';
import { useDesktopStore } from '../stores/desktopStore';

export type AutonomousAction =
  | 'idle'
  | 'walk_left'
  | 'walk_right'
  | 'run_left'
  | 'run_right'
  | 'jump'
  | 'jump_window'
  | 'wave'
  | 'dance'
  | 'laugh'
  | 'come_home';

class AutonomousBehaviorEngine {
  private timer: ReturnType<typeof setTimeout> | null = null;
  private stopMoveTimer: ReturnType<typeof setTimeout> | null = null;
  private running = false;
  private unsubDesktop: (() => void) | null = null;

  public start(): void {
    if (this.unsubDesktop) return;
    this.unsubDesktop = useDesktopStore.subscribe((state, prev) => {
      const shouldRun =
        state.settings.autonomousEnabled &&
        state.isCompanionVisible &&
        !state.isAnimationPaused;
      const wasRunning =
        prev.settings.autonomousEnabled &&
        prev.isCompanionVisible &&
        !prev.isAnimationPaused;

      if (shouldRun && !wasRunning) {
        this.resume();
      } else if (!shouldRun && wasRunning) {
        this.pause();
      } else if (state.settings.behaviorFrequency !== prev.settings.behaviorFrequency && shouldRun) {
        this.scheduleNext();
      }
    });

    const st = useDesktopStore.getState();
    if (st.settings.autonomousEnabled && st.isCompanionVisible && !st.isAnimationPaused) {
      this.scheduleNext();
    }
  }

  public pause(): void {
    this.running = false;
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    if (this.stopMoveTimer) {
      clearTimeout(this.stopMoveTimer);
      this.stopMoveTimer = null;
    }
  }

  public resume(): void {
    const st = useDesktopStore.getState();
    if (!this.running && st.settings.autonomousEnabled && st.isCompanionVisible && !st.isAnimationPaused) {
      this.scheduleNext();
    }
  }

  public triggerNow(action?: AutonomousAction): void {
    this.executeAction(action ?? this.pickAction());
  }

  public computeDelayMs(frequencyScale: number): number {
    // frequencyScale 1 = ~28s, scale 10 = ~3.5s
    const clamped = Math.max(1, Math.min(10, frequencyScale));
    const baseMs = 28_000 - (clamped - 1) * 2700;
    const jitter = Math.random() * baseMs * 0.35;
    return Math.max(3000, Math.round(baseMs - jitter));
  }

  private scheduleNext(): void {
    this.running = true;
    if (this.timer) {
      clearTimeout(this.timer);
    }

    const { behaviorFrequency } = useDesktopStore.getState().settings;
    const delayMs = this.computeDelayMs(behaviorFrequency);

    this.timer = setTimeout(() => {
      const desktopState = useDesktopStore.getState();
      if (
        !this.running ||
        !desktopState.settings.autonomousEnabled ||
        !desktopState.isCompanionVisible ||
        desktopState.isAnimationPaused
      ) {
        this.running = false;
        return;
      }

      const store = useCompanionStore.getState();
      if (
        store.isChatOpen ||
        store.isDashboardOpen ||
        store.isSleeping ||
        store.isSpeaking ||
        store.isRecording
      ) {
        this.scheduleNext();
        return;
      }

      this.executeAction(this.pickAction());
    }, delayMs);
  }

  public pickAction(): AutonomousAction {
    const { settings, activePlatforms } = useDesktopStore.getState();
    const pool: Array<{ action: AutonomousAction; weight: number }> = [
      { action: 'idle', weight: 16 },
      { action: 'walk_left', weight: 14 },
      { action: 'walk_right', weight: 14 },
      { action: 'run_left', weight: 5 },
      { action: 'run_right', weight: 5 },
      { action: 'jump', weight: 7 },
      { action: 'wave', weight: 7 },
      { action: 'dance', weight: 6 },
      { action: 'laugh', weight: 4 },
      { action: 'come_home', weight: 3 },
    ];

    if (settings.windowInteractionEnabled && activePlatforms.length > 0) {
      pool.push({ action: 'jump_window', weight: 12 });
    }

    const total = pool.reduce((sum, p) => sum + p.weight, 0);
    let r = Math.random() * total;
    for (const item of pool) {
      r -= item.weight;
      if (r <= 0) return item.action;
    }
    return 'idle';
  }

  private scheduleTimedStop(ms: number): void {
    if (this.stopMoveTimer) clearTimeout(this.stopMoveTimer);
    this.stopMoveTimer = setTimeout(() => {
      companionMovementController.stop();
    }, ms);
  }

  private executeAction(action: AutonomousAction): void {
    try {
      switch (action) {
        case 'walk_left':
          companionMovementController.walkLeft();
          this.scheduleTimedStop(2800 + Math.random() * 2400);
          break;
        case 'walk_right':
          companionMovementController.walkRight();
          this.scheduleTimedStop(2800 + Math.random() * 2400);
          break;
        case 'run_left':
          companionMovementController.runLeft();
          this.scheduleTimedStop(1600 + Math.random() * 1400);
          break;
        case 'run_right':
          companionMovementController.runRight();
          this.scheduleTimedStop(1600 + Math.random() * 1400);
          break;
        case 'jump':
          companionMovementController.jump();
          break;
        case 'jump_window':
          if (!companionMovementController.jumpTowardNearestWindow()) {
            companionMovementController.jump();
          }
          break;
        case 'wave':
          companionMovementController.wave();
          break;
        case 'dance':
          companionMovementController.dance();
          break;
        case 'laugh':
          companionMovementController.laugh();
          break;
        case 'come_home':
          companionMovementController.returnHome();
          break;
        case 'idle':
        default:
          animationController.returnToIdle('system');
          break;
      }
    } catch (err) {
      console.warn('[AutonomousBehaviorEngine] action error:', err);
    } finally {
      const st = useDesktopStore.getState();
      if (this.running && st.settings.autonomousEnabled && st.isCompanionVisible && !st.isAnimationPaused) {
        this.scheduleNext();
      }
    }
  }

  public dispose(): void {
    this.pause();
    this.unsubDesktop?.();
    this.unsubDesktop = null;
  }
}

export const autonomousBehaviorEngine = new AutonomousBehaviorEngine();
