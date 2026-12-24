import { useCompanionStore } from '../stores/companionStore';
import { companionMovementController } from './companionMovementController';
import { invokeDesktopCommand, isDesktopApp, listenDesktopEvent } from './desktopBridge';

export interface DesktopBounds {
  x: number;
  y: number;
  width: number;
  height: number;
  scale_factor: number;
}

export interface VirtualDesktopBounds {
  min_x: number;
  min_y: number;
  max_x: number;
  max_y: number;
  total_width: number;
  total_height: number;
  monitor_count: number;
}

export interface MonitorInfo {
  name?: string;
  x: number;
  y: number;
  width: number;
  height: number;
  scale_factor: number;
  is_primary: boolean;
}

export type MovementMode = 
  | 'idle' 
  | 'walk' 
  | 'walk_left'
  | 'walk_right'
  | 'walk_up'
  | 'walk_down'
  | 'walk_diagonal'
  | 'run' 
  | 'jump'
  | 'wander' 
  | 'follow_cursor' 
  | 'circle'
  | 'move_edge'
  | 'move_to'
  | 'return_home';

export type MovementSpeed = 'slow' | 'normal' | 'fast' | 'custom';
export type BoundaryMode = 'current_monitor' | 'entire_desktop';

export const SPEED_MAP: Record<'slow' | 'normal' | 'fast', number> = {
  slow: 60,
  normal: 100,
  fast: 260,
};

const POSITION_STORAGE_KEY = 'vcamp_last_position';
const SPEED_STORAGE_KEY = 'vcamp_movement_speed';
const BOUNDARY_STORAGE_KEY = 'vcamp_movement_boundary';
const CUSTOM_SPEED_STORAGE_KEY = 'vcamp_custom_speed';

class DesktopMovementService {
  private activeMode: MovementMode = 'idle';
  private currentX = 24;
  private currentY = 700;
  private directionX = 1; // 1 = right, -1 = left
  private speedSetting: MovementSpeed = 'normal';
  private customSpeedPx = 150;
  private boundaryMode: BoundaryMode = 'current_monitor';
  private listeners: ((mode: MovementMode, pos: { x: number; y: number }, dir: number) => void)[] = [];
  private unlistenList: (() => void)[] = [];

  constructor() {
    this.loadSavedSettings();
    this.setupDesktopEventListeners();
  }

  private loadSavedSettings() {
    try {
      const savedSpeed = localStorage.getItem(SPEED_STORAGE_KEY) as MovementSpeed;
      if (savedSpeed) {
        this.speedSetting = savedSpeed;
      }
      const savedCustom = localStorage.getItem(CUSTOM_SPEED_STORAGE_KEY);
      if (savedCustom) {
        this.customSpeedPx = Math.max(30, Math.min(500, parseInt(savedCustom, 10) || 150));
      }
      const savedBoundary = localStorage.getItem(BOUNDARY_STORAGE_KEY) as BoundaryMode;
      if (savedBoundary === 'entire_desktop' || savedBoundary === 'current_monitor') {
        this.boundaryMode = savedBoundary;
      }
      const savedPos = localStorage.getItem(POSITION_STORAGE_KEY);
      if (savedPos) {
        const parsed = JSON.parse(savedPos);
        if (typeof parsed.x === 'number' && typeof parsed.y === 'number') {
          this.currentX = parsed.x;
          this.currentY = parsed.y;
        }
      }
    } catch {
      // LocalStorage fallback
    }
  }

  private async setupDesktopEventListeners() {
    if (!isDesktopApp()) return;

    try {
      const u1 = await listenDesktopEvent<{
        mode: string;
        x: number;
        y: number;
        direction?: number;
        progress?: number;
        is_jumping?: boolean;
      }>('vcamp:movement-step', (payload) => {
        this.currentX = Math.round(payload.x);
        this.currentY = Math.round(payload.y);
        if (typeof payload.direction === 'number') {
          this.directionX = payload.direction;
          useCompanionStore.getState().setMovementDirection(this.directionX);
        }
        if (typeof payload.is_jumping === 'boolean') {
          useCompanionStore.getState().setJumpState({
            isJumping: payload.is_jumping,
            progress: payload.progress ?? 0,
          });
        }
        this.notify();
      });
      this.unlistenList.push(u1);

      const u2 = await listenDesktopEvent<number>('vcamp:movement-direction', (dir) => {
        this.directionX = dir;
        useCompanionStore.getState().setMovementDirection(this.directionX);
        this.notify();
      });
      this.unlistenList.push(u2);

      const u3 = await listenDesktopEvent('vcamp:movement-stopped', () => {
        this.activeMode = 'idle';
        useCompanionStore.getState().triggerAction('idle');
        useCompanionStore.getState().setJumpState({ isJumping: false, progress: 0 });
        this.savePosition(this.currentX, this.currentY);
        this.notify();
      });
      this.unlistenList.push(u3);

      const u4 = await listenDesktopEvent<{ x: number; y: number }>('vcamp:window-moved', (payload) => {
        this.currentX = Math.round(payload.x);
        this.currentY = Math.round(payload.y);
        // Only sync drag updates if physics loop isn't driving active locomotion
        const phyState = companionMovementController.getState();
        if (phyState === 'IDLE' || phyState === 'DANCING' || phyState === 'TALKING' || phyState === 'INTERACTING') {
          companionMovementController.syncDraggedPosition(this.currentX, this.currentY);
        }
        this.savePosition(this.currentX, this.currentY);
        this.notify();
      });
      this.unlistenList.push(u4);
    } catch (err) {
      console.warn('[DesktopMovementService] Error setting up event listeners:', err);
    }
  }

  public async initialize(): Promise<void> {
    if (isDesktopApp()) {
      try {
        const [posX, posY] = await invokeDesktopCommand<[number, number]>('get_window_position', undefined, [24, 700]);
        this.currentX = Math.round(posX);
        this.currentY = Math.round(posY);
      } catch {}
    }
  }

  public subscribe(cb: (mode: MovementMode, pos: { x: number; y: number }, dir: number) => void): () => void {
    this.listeners.push(cb);
    cb(this.activeMode, { x: this.currentX, y: this.currentY }, this.directionX);
    return () => {
      this.listeners = this.listeners.filter((l) => l !== cb);
    };
  }

  private notify() {
    this.listeners.forEach((cb) => cb(this.activeMode, { x: this.currentX, y: this.currentY }, this.directionX));
  }

  public getMode(): MovementMode {
    const phyState = companionMovementController.getState();
    if (phyState === 'WALKING') return this.directionX < 0 ? 'walk_left' : 'walk_right';
    if (phyState === 'RUNNING') return 'run';
    if (phyState === 'JUMPING' || phyState === 'FALLING') return 'jump';
    return this.activeMode;
  }

  public getPosition(): { x: number; y: number } {
    const phyState = companionMovementController.getState();
    if (phyState !== 'IDLE') {
      return companionMovementController.getPosition();
    }
    return { x: this.currentX, y: this.currentY };
  }

  public getDirection(): number {
    const phyState = companionMovementController.getState();
    if (phyState === 'WALKING' || phyState === 'RUNNING') {
      return companionMovementController.getDirection();
    }
    return this.directionX;
  }

  public getSpeed(): MovementSpeed {
    return this.speedSetting;
  }

  public getEffectiveSpeedPx(): number {
    if (this.speedSetting === 'custom') {
      return this.customSpeedPx;
    }
    return SPEED_MAP[this.speedSetting] || 100;
  }

  public setSpeed(speed: MovementSpeed) {
    this.speedSetting = speed;
    try {
      localStorage.setItem(SPEED_STORAGE_KEY, speed);
    } catch {}
  }

  public setCustomSpeed(px: number) {
    this.customSpeedPx = Math.max(30, Math.min(500, px));
    this.speedSetting = 'custom';
    try {
      localStorage.setItem(SPEED_STORAGE_KEY, 'custom');
      localStorage.setItem(CUSTOM_SPEED_STORAGE_KEY, this.customSpeedPx.toString());
    } catch {}
  }

  public getBoundaryMode(): BoundaryMode {
    return this.boundaryMode;
  }

  public setBoundaryMode(mode: BoundaryMode) {
    this.boundaryMode = mode;
    try {
      localStorage.setItem(BOUNDARY_STORAGE_KEY, mode);
    } catch {}
  }

  public savePosition(x: number, y: number) {
    this.currentX = Math.round(x);
    this.currentY = Math.round(y);
    try {
      localStorage.setItem(POSITION_STORAGE_KEY, JSON.stringify({ x: this.currentX, y: this.currentY }));
    } catch {}
  }

  private async invokeNative(
    command: string,
    args?: Record<string, unknown>,
    label?: string
  ): Promise<void> {
    if (!isDesktopApp()) return;
    try {
      await invokeDesktopCommand(command, args);
    } catch (err) {
      if (label) console.warn(`${label} failed:`, err);
    }
  }

  public async startDrag() {
    await this.stopMovement();
    await this.invokeNative('start_window_drag');
  }

  public async endDrag() {
    await this.invokeNative('end_window_drag');
  }

  // Horizontal Walking
  public async startWalk(direction = 1) {
    if (direction < 0) {
      await this.walkLeft();
    } else {
      await this.walkRight();
    }
  }

  public async walkLeft() {
    await this.stopMovement();
    this.activeMode = 'walk_left';
    this.directionX = -1;
    useCompanionStore.getState().setMovementDirection(-1);
    useCompanionStore.getState().triggerAction('walk', 999999);
    const speed = this.getEffectiveSpeedPx();

    await this.invokeNative('start_native_walk', { direction: -1.0, speed, boundary: this.boundaryMode }, 'walkLeft');
    this.notify();
  }

  public async walkRight() {
    await this.stopMovement();
    this.activeMode = 'walk_right';
    this.directionX = 1;
    useCompanionStore.getState().setMovementDirection(1);
    useCompanionStore.getState().triggerAction('walk', 999999);
    const speed = this.getEffectiveSpeedPx();

    await this.invokeNative('start_native_walk', { direction: 1.0, speed, boundary: this.boundaryMode }, 'walkRight');
    this.notify();
  }

  // Vertical Movement
  public async walkUp() {
    await this.stopMovement();
    this.activeMode = 'walk_up';
    useCompanionStore.getState().triggerAction('walk', 999999);
    const speed = this.getEffectiveSpeedPx();

    await this.invokeNative('start_native_vertical_walk', { direction: -1.0, speed, boundary: this.boundaryMode }, 'walkUp');
    this.notify();
  }

  public async walkDown() {
    await this.stopMovement();
    this.activeMode = 'walk_down';
    useCompanionStore.getState().triggerAction('walk', 999999);
    const speed = this.getEffectiveSpeedPx();

    await this.invokeNative('start_native_vertical_walk', { direction: 1.0, speed, boundary: this.boundaryMode }, 'walkDown');
    this.notify();
  }

  // Diagonal Movement
  public async walkDiagonal(dirX: number, dirY: number) {
    await this.stopMovement();
    this.activeMode = 'walk_diagonal';
    this.directionX = dirX >= 0 ? 1 : -1;
    useCompanionStore.getState().setMovementDirection(this.directionX);
    useCompanionStore.getState().triggerAction('walk', 999999);
    const speed = this.getEffectiveSpeedPx();

    await this.invokeNative(
      'start_native_diagonal_walk',
      { dirX: dirX >= 0 ? 1.0 : -1.0, dirY: dirY >= 0 ? 1.0 : -1.0, speed, boundary: this.boundaryMode },
      'walkDiagonal'
    );
    this.notify();
  }

  // Sprint / Run Across Desktop
  public async startRun(direction = 1) {
    await this.stopMovement();
    this.activeMode = 'run';
    this.directionX = direction >= 0 ? 1 : -1;
    useCompanionStore.getState().setMovementDirection(this.directionX);
    useCompanionStore.getState().triggerAction('run', 999999);
    const speed = Math.max(260, this.getEffectiveSpeedPx() * 1.8);

    await this.invokeNative('start_native_run', { direction: this.directionX, speed, boundary: this.boundaryMode }, 'startRun');
    this.notify();
  }

  // Physics Jump Arc
  public async startJump(heightPx = 100, durationMs = 700) {
    await this.stopMovement();
    this.activeMode = 'jump';
    useCompanionStore.getState().triggerAction('play', durationMs + 200);

    await this.invokeNative('start_native_jump', { height: heightPx, durationMs }, 'startJump');
    this.notify();
  }

  // Autonomous Wander Mode
  public async startWander() {
    await this.stopMovement();
    this.activeMode = 'wander';
    useCompanionStore.getState().triggerAction('walk', 999999);
    const speed = this.getEffectiveSpeedPx() * 0.85;

    await this.invokeNative('start_native_wander', { speed, boundary: this.boundaryMode }, 'startWander');
    this.notify();
  }

  // Follow Cursor Mode
  public async startFollowCursor(standoffPx = 140) {
    await this.stopMovement();
    this.activeMode = 'follow_cursor';
    useCompanionStore.getState().triggerAction('walk', 999999);
    const speed = Math.max(140, this.getEffectiveSpeedPx() * 1.2);

    await this.invokeNative('start_native_follow_cursor', { standoff: standoffPx, speed }, 'startFollowCursor');
    this.notify();
  }

  // Circular Orbital Motion
  public async startCircle(radius = 80, durationMs = 2400) {
    await this.stopMovement();
    this.activeMode = 'circle';
    useCompanionStore.getState().triggerAction('walk', durationMs + 100);

    await this.invokeNative('start_native_circle', { radius, durationMs }, 'startCircle');
    this.notify();
  }

  // Move to Specific Edge or Center
  public async moveToEdge(edge: 'left' | 'right' | 'top' | 'bottom' | 'top_left' | 'top_right' | 'bottom_left' | 'bottom_right' | 'center') {
    await this.stopMovement();
    this.activeMode = 'move_edge';
    useCompanionStore.getState().triggerAction('walk', 850);

    await this.invokeNative('move_robot_to_edge', { edge, durationMs: 750 }, 'moveToEdge');
    this.notify();
  }

  // Move to Custom (X, Y) Coordinates
  public async moveToPoint(x: number, y: number, durationMs = 700) {
    await this.stopMovement();
    this.activeMode = 'move_to';
    useCompanionStore.getState().triggerAction('walk', durationMs + 100);

    await this.invokeNative('move_robot_to', { x, y, durationMs }, 'moveToPoint');
    this.notify();
  }

  // Return to Home (docked at bottom-left 24px)
  public async returnToHome() {
    await this.stopMovement();
    this.activeMode = 'return_home';
    useCompanionStore.getState().triggerAction('greet', 1800);

    await this.invokeNative('move_robot_home', undefined, 'returnToHome');
    this.notify();
  }

  // Stop all active movement
  public async stopMovement() {
    this.activeMode = 'idle';
    companionMovementController.stop();
    useCompanionStore.getState().triggerAction('idle');
    useCompanionStore.getState().setJumpState({ isJumping: false, progress: 0 });

    await this.invokeNative('stop_native_movement');
    this.notify();
  }

  // Center on screen ("Come Here")
  public async comeHere() {
    await this.moveToEdge('center');
    useCompanionStore.getState().triggerAction('greet', 2000);
  }

  // 3D Depth (Z-Axis) Control
  public setRobotZ(z: number) {
    useCompanionStore.getState().setRobotZ(z);
  }

  public getRobotZ(): number {
    return useCompanionStore.getState().robotZ;
  }

  // Query Monitors and Virtual Desktop Bounds
  public async getAvailableMonitors(): Promise<MonitorInfo[]> {
    if (isDesktopApp()) {
      try {
        return await invokeDesktopCommand<MonitorInfo[]>('get_available_monitors', undefined, []);
      } catch {}
    }
    return [];
  }

  public async getVirtualDesktopBounds(): Promise<VirtualDesktopBounds | null> {
    if (isDesktopApp()) {
      try {
        return await invokeDesktopCommand<VirtualDesktopBounds | null>('get_virtual_desktop_bounds', undefined, null);
      } catch {}
    }
    return null;
  }
}

export const desktopMovementService = new DesktopMovementService();
