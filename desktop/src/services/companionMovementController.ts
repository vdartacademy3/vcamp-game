/**
 * Companion Movement Controller
 * Coordinates 2D physics simulation, multi-monitor desktop bounds, native window
 * platform collisions, Tauri window positioning, and synchronized GLB animations.
 */
import { animationController } from './animationController';
import { CompanionPhysicsEngine, companionPhysicsEngine } from './companionPhysicsEngine';
import { invokeDesktopCommand, isDesktopApp } from './desktopBridge';
import { desktopWindowDetector } from './desktopWindowDetector';
import { ScreenBoundsRect, windowPlatformManager } from './windowPlatformManager';
import { useCompanionStore } from '../stores/companionStore';
import {
  MonitorDisplayInfo,
  MovementState,
  useDesktopStore,
} from '../stores/desktopStore';

const POSITION_STORAGE_KEY = 'vcamp_last_position';

export class CompanionMovementController {
  private physics: CompanionPhysicsEngine;
  private rafId: number | null = null;
  private lastFrameMs = 0;
  private isPaused = false;
  private isHidden = false;
  private isStarted = false;
  private bounds: ScreenBoundsRect = { x: 0, y: 0, width: 1920, height: 1080, groundY: 780 };
  private lastSentX = -9999;
  private lastSentY = -9999;
  private lastUiSyncMs = 0;
  private ipcInFlight = false;
  private unsubWindowDetector: (() => void) | null = null;
  private unsubPhysics: (() => void) | null = null;
  private unsubDesktopStore: (() => void) | null = null;
  private monitorPollTimer: ReturnType<typeof setInterval> | null = null;
  private idleActionTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(engine: CompanionPhysicsEngine = companionPhysicsEngine) {
    this.physics = engine;
  }

  public async initialize(): Promise<void> {
    if (this.isStarted) return;
    this.isStarted = true;

    this.applySettingsFromStore();
    await this.refreshDisplayBounds();
    await this.restoreInitialPosition();

    this.unsubPhysics = this.physics.onEvent((evt) => {
      if (evt.type === 'jumped') {
        animationController.trigger('JUMP', { source: 'movement', force: true });
      } else if (evt.type === 'landed') {
        const st = evt.snapshot.state;
        if (st === 'WALKING') {
          animationController.trigger('WALK', { source: 'movement', force: true });
        } else if (st === 'RUNNING') {
          animationController.trigger('RUN', { source: 'movement', force: true });
        } else {
          animationController.returnToIdle('movement');
        }
      } else if (evt.type === 'bounced') {
        useCompanionStore.getState().setMovementDirection(evt.snapshot.facingDirection);
      }
    });

    this.unsubWindowDetector = desktopWindowDetector.subscribe((evt) => {
      const store = useDesktopStore.getState();
      store.setDetectedWindows(evt.windows);
      const { width, height } = this.physics.getCompanionSize();
      const platforms = windowPlatformManager.updatePlatforms(evt.windows, this.bounds, width, height);
      store.setActivePlatforms(platforms);
    });

    this.unsubDesktopStore = useDesktopStore.subscribe((state, prev) => {
      if (state.settings !== prev.settings) {
        this.applySettingsFromStore();
        if (
          state.settings.multiMonitorBehavior !== prev.settings.multiMonitorBehavior ||
          state.settings.selectedMonitorName !== prev.settings.selectedMonitorName
        ) {
          void this.refreshDisplayBounds();
        }
        this.syncWindowDetectorLifecycle();
      }
      if (state.isCompanionVisible !== prev.isCompanionVisible) {
        this.isHidden = !state.isCompanionVisible;
        this.syncLoopLifecycle();
      }
      if (state.isAnimationPaused !== prev.isAnimationPaused) {
        this.isPaused = state.isAnimationPaused;
        this.syncLoopLifecycle();
      }
    });

    this.syncWindowDetectorLifecycle();

    this.monitorPollTimer = setInterval(() => {
      if (!this.isHidden) {
        void this.refreshDisplayBounds();
      }
    }, 5000);

    this.startLoop();
  }

  private applySettingsFromStore(): void {
    const { settings } = useDesktopStore.getState();
    this.physics.setConfig({
      walkSpeed: settings.walkSpeed,
      runSpeed: settings.runSpeed,
      jumpHeight: settings.jumpHeight,
      windowInteractionEnabled: settings.windowInteractionEnabled,
    });
    animationController.setPlaybackSpeed(settings.animationSpeed);
  }

  private syncWindowDetectorLifecycle(): void {
    const { settings, isCompanionVisible, isAnimationPaused } = useDesktopStore.getState();
    if (isCompanionVisible && !isAnimationPaused && settings.windowDetectionEnabled) {
      desktopWindowDetector.start();
    } else {
      desktopWindowDetector.stop();
    }
  }

  private syncLoopLifecycle(): void {
    this.syncWindowDetectorLifecycle();
    if (this.isHidden || this.isPaused) {
      this.stopLoop();
      if (this.isPaused) {
        this.physics.stopSmooth();
      }
    } else {
      this.startLoop();
    }
  }

  public async refreshDisplayBounds(): Promise<void> {
    const compH = this.physics.getCompanionSize().height;
    const taskbar = 48;
    const margin = 20;

    if (!isDesktopApp()) {
      const w = typeof window !== 'undefined' ? window.screen?.width || window.innerWidth || 1920 : 1920;
      const h = typeof window !== 'undefined' ? window.screen?.height || window.innerHeight || 1080 : 1080;
      this.bounds = { x: 0, y: 0, width: w, height: h, groundY: Math.max(80, h - compH - taskbar - margin) };
      return;
    }

    try {
      const monitors = await invokeDesktopCommand<MonitorDisplayInfo[]>('get_available_monitors', undefined, []);
      useDesktopStore.getState().setAvailableMonitors(monitors);

      const { multiMonitorBehavior, selectedMonitorName } = useDesktopStore.getState().settings;

      if (multiMonitorBehavior === 'entire_desktop' && monitors.length > 0) {
        const vBounds = await invokeDesktopCommand<{
          min_x: number;
          min_y: number;
          total_width: number;
          total_height: number;
        }>('get_virtual_desktop_bounds');
        this.bounds = {
          x: vBounds.min_x,
          y: vBounds.min_y,
          width: vBounds.total_width,
          height: vBounds.total_height,
          groundY: vBounds.min_y + vBounds.total_height - compH - taskbar - margin,
        };
      } else if (multiMonitorBehavior === 'selected_monitor' && monitors.length > 0) {
        // Recover cleanly to primary or first monitor if previously selected monitor disconnected
        const chosen =
          monitors.find((m) => m.name && m.name === selectedMonitorName) ||
          monitors.find((m) => m.is_primary) ||
          monitors[0];
        if (selectedMonitorName && chosen.name !== selectedMonitorName) {
          useDesktopStore.getState().updateSettings({ selectedMonitorName: chosen.name ?? null });
        }
        this.bounds = {
          x: chosen.x,
          y: chosen.y,
          width: chosen.width,
          height: chosen.height,
          groundY: chosen.y + chosen.height - compH - taskbar - margin,
        };
      } else {
        const mon = await invokeDesktopCommand<{ x: number; y: number; width: number; height: number }>(
          'get_desktop_bounds'
        );
        this.bounds = {
          x: mon.x,
          y: mon.y,
          width: mon.width,
          height: mon.height,
          groundY: mon.y + mon.height - compH - taskbar - margin,
        };
      }

      // Keep companion strictly inside recovered screen bounds
      const snap = this.physics.getSnapshot();
      const clampedX = Math.max(
        this.bounds.x + 8,
        Math.min(snap.x, this.bounds.x + this.bounds.width - this.physics.getCompanionSize().width - 8)
      );
      const clampedY = Math.max(this.bounds.y + 8, Math.min(snap.y, this.bounds.groundY));
      if (clampedX !== snap.x || clampedY !== snap.y) {
        this.physics.setPosition(clampedX, clampedY);
        await this.applyNativePosition(clampedX, clampedY, true);
      }
    } catch {
      // Fallback safely
    }
  }

  private async restoreInitialPosition(): Promise<void> {
    let targetX = this.bounds.x + 24;
    let targetY = this.bounds.groundY;

    try {
      const saved = localStorage.getItem(POSITION_STORAGE_KEY);
      if (saved) {
        const parsed = JSON.parse(saved);
        if (typeof parsed.x === 'number' && typeof parsed.y === 'number') {
          targetX = Math.max(
            this.bounds.x + 8,
            Math.min(parsed.x, this.bounds.x + this.bounds.width - 180)
          );
          targetY = Math.max(this.bounds.y + 8, Math.min(parsed.y, this.bounds.groundY));
        }
      } else if (isDesktopApp()) {
        const [wx, wy] = await invokeDesktopCommand<[number, number]>('get_window_position', undefined, [24, 700]);
        targetX = wx;
        targetY = Math.min(wy, this.bounds.groundY);
      }
    } catch {}

    this.physics.setPosition(targetX, targetY, true);
    useDesktopStore.getState().setPhysicsSnapshot(this.physics.getSnapshot());
    await this.applyNativePosition(targetX, targetY, true);
  }

  private startLoop(): void {
    if (this.rafId !== null || typeof requestAnimationFrame === 'undefined') return;
    this.lastFrameMs = performance.now();

    const tick = (now: number) => {
      if (this.isHidden || this.isPaused) {
        this.rafId = null;
        return;
      }

      const rawDt = (now - this.lastFrameMs) / 1000;
      this.lastFrameMs = now;

      const prevState = this.physics.getSnapshot().state;
      const snap = this.physics.step(rawDt, this.bounds, windowPlatformManager);

      if (snap.state !== prevState) {
        this.syncAnimationToPhysicsState(snap.state);
      }

      useCompanionStore.getState().setMovementDirection(snap.facingDirection);
      useCompanionStore.getState().setJumpState({
        isJumping: snap.state === 'JUMPING' || snap.state === 'FALLING',
        progress: snap.onGround ? 0 : 0.5,
      });

      const movedEnough =
        Math.abs(snap.x - this.lastSentX) >= 0.6 || Math.abs(snap.y - this.lastSentY) >= 0.6;
      if (movedEnough) {
        void this.applyNativePosition(snap.x, snap.y);
      }

      // Throttle Zustand physics snapshot UI updates & persistence when idle
      if (now - this.lastUiSyncMs >= 80 || snap.state !== prevState) {
        this.lastUiSyncMs = now;
        useDesktopStore.getState().setPhysicsSnapshot(snap);
      }

      this.rafId = requestAnimationFrame(tick);
    };

    this.rafId = requestAnimationFrame(tick);
  }

  private stopLoop(): void {
    if (this.rafId !== null && typeof cancelAnimationFrame !== 'undefined') {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
  }

  private syncAnimationToPhysicsState(state: MovementState): void {
    const store = useCompanionStore.getState();
    const { settings } = useDesktopStore.getState();

    switch (state) {
      case 'WALKING':
        animationController.setPlaybackSpeed(settings.animationSpeed * (settings.walkSpeed / 110));
        animationController.trigger('WALK', { source: 'movement', force: true, loopOverride: 'loop' });
        store.setCentralState('WALKING');
        break;
      case 'RUNNING':
        animationController.setPlaybackSpeed(settings.animationSpeed * (settings.runSpeed / 250));
        animationController.trigger('RUN', { source: 'movement', force: true, loopOverride: 'loop' });
        store.setCentralState('RUNNING');
        break;
      case 'JUMPING':
      case 'FALLING':
        animationController.setPlaybackSpeed(settings.animationSpeed);
        animationController.trigger('JUMP', { source: 'movement', force: true, loopOverride: 'once' });
        store.setCentralState('PLAYING');
        break;
      case 'LANDING':
      case 'IDLE':
        animationController.setPlaybackSpeed(settings.animationSpeed);
        if (animationController.getState().source === 'movement') {
          animationController.returnToIdle('movement');
        }
        store.setCentralState('IDLE');
        break;
      case 'DANCING':
        animationController.playAction('dance', { source: 'movement', force: true });
        break;
      case 'TALKING':
        animationController.playAction('talkGesture', { source: 'movement', force: true });
        break;
      case 'INTERACTING':
        animationController.playAction('wave', { source: 'movement', force: true });
        break;
    }
  }

  private async applyNativePosition(x: number, y: number, force = false): Promise<void> {
    if (!force && this.ipcInFlight) return;
    const rx = Math.round(x);
    const ry = Math.round(y);
    this.lastSentX = rx;
    this.lastSentY = ry;

    if (!isDesktopApp()) {
      try {
        localStorage.setItem(POSITION_STORAGE_KEY, JSON.stringify({ x: rx, y: ry }));
      } catch {}
      return;
    }

    this.ipcInFlight = true;
    try {
      await invokeDesktopCommand('set_window_position', { x: rx, y: ry });
    } catch {
    } finally {
      this.ipcInFlight = false;
    }
  }

  public syncDraggedPosition(x: number, y: number): void {
    this.physics.setPosition(x, y, true);
    this.lastSentX = Math.round(x);
    this.lastSentY = Math.round(y);
    useDesktopStore.getState().setPhysicsSnapshot(this.physics.getSnapshot());
    try {
      localStorage.setItem(POSITION_STORAGE_KEY, JSON.stringify({ x: this.lastSentX, y: this.lastSentY }));
    } catch {}
  }

  public updateCompanionDimensions(width: number, height: number): void {
    this.physics.setCompanionSize(width, height);
  }

  // --- Public Action Controls (16 Actions + Helpers) ---

  private ensureActive(): void {
    if (this.idleActionTimer) {
      clearTimeout(this.idleActionTimer);
      this.idleActionTimer = null;
    }
    if (useDesktopStore.getState().isAnimationPaused) {
      useDesktopStore.getState().setAnimationPaused(false);
    }
  }

  public walkLeft(): void {
    this.ensureActive();
    this.physics.walk(-1, true);
    this.syncAnimationToPhysicsState('WALKING');
  }

  public walkRight(): void {
    this.ensureActive();
    this.physics.walk(1, true);
    this.syncAnimationToPhysicsState('WALKING');
  }

  public runLeft(): void {
    this.ensureActive();
    this.physics.run(-1, true);
    this.syncAnimationToPhysicsState('RUNNING');
  }

  public runRight(): void {
    this.ensureActive();
    this.physics.run(1, true);
    this.syncAnimationToPhysicsState('RUNNING');
  }

  public jump(): void {
    this.ensureActive();
    this.physics.jump(0);
  }

  public jumpLeft(): void {
    this.ensureActive();
    this.physics.jump(-1, false);
  }

  public jumpRight(): void {
    this.ensureActive();
    this.physics.jump(1, false);
  }

  public runAround(): void {
    this.ensureActive();
    const dir: 1 | -1 = Math.random() > 0.5 ? 1 : -1;
    this.physics.run(dir, true);
    this.syncAnimationToPhysicsState('RUNNING');
  }

  public walkAcrossScreen(): void {
    this.ensureActive();
    const snap = this.physics.getSnapshot();
    const midX = this.bounds.x + this.bounds.width / 2;
    const dir: 1 | -1 = snap.x >= midX ? -1 : 1;
    this.physics.walk(dir, true);
    this.syncAnimationToPhysicsState('WALKING');
  }

  public runAcrossScreen(): void {
    this.ensureActive();
    const snap = this.physics.getSnapshot();
    const midX = this.bounds.x + this.bounds.width / 2;
    const dir: 1 | -1 = snap.x >= midX ? -1 : 1;
    this.physics.run(dir, true);
    this.syncAnimationToPhysicsState('RUNNING');
  }

  public jumpForward(): void {
    this.ensureActive();
    const store = useCompanionStore.getState();
    store.setRobotZ(Math.min(0.85, (store.robotZ || 0) + 0.45));
    this.physics.jump(0);
  }

  public jumpBackward(): void {
    this.ensureActive();
    const store = useCompanionStore.getState();
    store.setRobotZ(Math.max(-1.5, (store.robotZ || 0) - 0.45));
    this.physics.jump(0);
  }

  public talkOnly(): void {
    this.ensureActive();
    this.physics.setExpressiveState('TALKING');
    animationController.playAction('talk', { source: 'studio', force: true });
    this.idleActionTimer = setTimeout(() => this.idle(), 4200);
  }

  public talkGesture(): void {
    this.ensureActive();
    this.physics.setExpressiveState('TALKING');
    animationController.playAction('talkGesture', { source: 'studio', force: true });
    this.idleActionTimer = setTimeout(() => this.idle(), 4200);
  }

  public knockdown(): void {
    this.ensureActive();
    this.physics.setExpressiveState('INTERACTING');
    animationController.playAction('knockdown', { source: 'studio', force: true });
    this.idleActionTimer = setTimeout(() => this.idle(), 4200);
  }

  public jumpRunning(): void {
    this.ensureActive();
    this.physics.jump(this.physics.getSnapshot().facingDirection, true);
    animationController.playAction('jumpRunning', { source: 'movement', force: true });
  }

  public moveUp(): void {
    this.ensureActive();
    // If there's an application window above within reach, jump up toward it; otherwise ascend
    const snap = this.physics.getSnapshot();
    const { width } = this.physics.getCompanionSize();
    const targetPlat = windowPlatformManager.findNearbyTargetPlatform(
      snap.x + width / 2,
      snap.y + this.physics.getCompanionSize().height,
      snap.standingPlatformHwnd,
      useDesktopStore.getState().settings.jumpHeight * 1.4
    );
    if (targetPlat && targetPlat.topY < snap.y + this.physics.getCompanionSize().height - 20) {
      const platCenter = (targetPlat.left + targetPlat.right) / 2;
      const dir: -1 | 0 | 1 = platCenter >= snap.x + width / 2 ? 1 : -1;
      this.physics.jump(dir, false);
    } else {
      this.physics.moveVertical(-1);
    }
  }

  public moveDown(): void {
    this.ensureActive();
    this.physics.moveVertical(1);
  }

  public dance(): void {
    this.ensureActive();
    this.physics.setExpressiveState('DANCING');
    animationController.playAction('dance', { source: 'studio', force: true });
    this.idleActionTimer = setTimeout(() => this.idle(), 4500);
  }

  public wave(): void {
    this.ensureActive();
    this.physics.setExpressiveState('INTERACTING');
    animationController.playAction('wave', { source: 'studio', force: true });
    this.idleActionTimer = setTimeout(() => this.idle(), 3600);
  }

  public laugh(): void {
    this.ensureActive();
    this.physics.setExpressiveState('INTERACTING');
    animationController.playAction('laugh', { source: 'studio', force: true });
    this.idleActionTimer = setTimeout(() => this.idle(), 4400);
  }

  public talk(): void {
    this.ensureActive();
    this.physics.setExpressiveState('TALKING');
    animationController.playAction('talkGesture', { source: 'studio', force: true });
    this.idleActionTimer = setTimeout(() => this.idle(), 4200);
  }

  public idle(): void {
    if (this.idleActionTimer) {
      clearTimeout(this.idleActionTimer);
      this.idleActionTimer = null;
    }
    this.physics.setExpressiveState('IDLE');
    animationController.returnToIdle('studio');
    useCompanionStore.getState().setCentralState('IDLE');
    useDesktopStore.getState().setPhysicsSnapshot(this.physics.getSnapshot());
  }

  public stop(): void {
    if (this.idleActionTimer) {
      clearTimeout(this.idleActionTimer);
      this.idleActionTimer = null;
    }
    this.physics.stopSmooth();
    animationController.stop('studio');
    useCompanionStore.getState().setCentralState('IDLE');
    useDesktopStore.getState().setPhysicsSnapshot(this.physics.getSnapshot());
  }

  public jumpTowardNearestWindow(): boolean {
    const snap = this.physics.getSnapshot();
    const { width, height } = this.physics.getCompanionSize();
    const target = windowPlatformManager.findNearbyTargetPlatform(
      snap.x + width / 2,
      snap.y + height,
      snap.standingPlatformHwnd,
      useDesktopStore.getState().settings.jumpHeight
    );
    if (!target) return false;
    const platCenter = (target.left + target.right) / 2;
    const dir: 1 | -1 = platCenter >= snap.x + width / 2 ? 1 : -1;
    this.physics.jump(dir, true);
    return true;
  }

  public getState(): MovementState {
    return this.physics.getSnapshot().state;
  }

  public getDirection(): 1 | -1 {
    return this.physics.getSnapshot().facingDirection;
  }

  public getPosition(): { x: number; y: number } {
    const s = this.physics.getSnapshot();
    return { x: Math.round(s.x), y: Math.round(s.y) };
  }

  public returnHome(): void {
    this.ensureActive();
    this.physics.setPosition(this.bounds.x + 24, this.bounds.groundY, true);
    void this.applyNativePosition(this.bounds.x + 24, this.bounds.groundY, true);
    this.wave();
  }

  public dispose(): void {
    this.stopLoop();
    if (this.idleActionTimer) clearTimeout(this.idleActionTimer);
    if (this.monitorPollTimer) clearInterval(this.monitorPollTimer);
    this.unsubWindowDetector?.();
    this.unsubPhysics?.();
    this.unsubDesktopStore?.();
    desktopWindowDetector.clear();
    this.isStarted = false;
  }
}

export const companionMovementController = new CompanionMovementController();
