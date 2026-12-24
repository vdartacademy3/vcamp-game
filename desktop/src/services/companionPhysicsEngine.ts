/**
 * 2D Companion Physics Engine (Delta-Time Driven)
 * Decouples spatial X/Y kinematics from 3D skeletal animation playback.
 * Supports acceleration, deceleration, smooth stopping, parabolic gravity jumps,
 * desktop boundary bouncing, and application window platform collision/landing.
 */
import type {
  CompanionPhysicsSnapshot,
  MovementState,
  WindowPlatform,
} from '../stores/desktopStore';
import { ScreenBoundsRect, WindowPlatformManager } from './windowPlatformManager';

export interface PhysicsConfig {
  walkSpeed: number;
  runSpeed: number;
  jumpHeight: number;
  gravity: number;
  acceleration: number;
  deceleration: number;
  windowInteractionEnabled: boolean;
}

export const DEFAULT_PHYSICS_CONFIG: PhysicsConfig = {
  walkSpeed: 110,
  runSpeed: 260,
  jumpHeight: 130,
  gravity: 1650,
  acceleration: 920,
  deceleration: 1080,
  windowInteractionEnabled: true,
};

export type PhysicsStepCallback = (event: {
  type: 'landed' | 'jumped' | 'bounced' | 'platform_entered' | 'platform_exited';
  snapshot: CompanionPhysicsSnapshot;
  platform?: WindowPlatform | null;
}) => void;

export class CompanionPhysicsEngine {
  private x = 24;
  private y = 650;
  private vx = 0;
  private vy = 0;
  private targetVx = 0;
  private moveSpeedMode: 'none' | 'walk' | 'run' = 'none';
  private continuousPatrol = false;
  private autoJumpObstacles = false;
  private state: MovementState = 'IDLE';
  private facingDirection: 1 | -1 = 1;
  private onGround = true;
  private standingPlatform: WindowPlatform | null = null;
  private dropThroughPlatformHwnd: number | null = null;
  private dropThroughTimer = 0;
  private landingTimer = 0;
  private verticalManualDir: -1 | 0 | 1 = 0;
  private verticalCruiseActive = false;

  private config: PhysicsConfig = { ...DEFAULT_PHYSICS_CONFIG };
  private companionWidth = 160;
  private companionHeight = 230;
  private callbacks = new Set<PhysicsStepCallback>();

  public setConfig(patch: Partial<PhysicsConfig>): void {
    this.config = { ...this.config, ...patch };
  }

  public getConfig(): PhysicsConfig {
    return { ...this.config };
  }

  public setCompanionSize(width: number, height: number): void {
    this.companionWidth = Math.max(80, width);
    this.companionHeight = Math.max(100, height);
  }

  public getCompanionSize(): { width: number; height: number } {
    return { width: this.companionWidth, height: this.companionHeight };
  }

  public onEvent(cb: PhysicsStepCallback): () => void {
    this.callbacks.add(cb);
    return () => {
      this.callbacks.delete(cb);
    };
  }

  private emit(
    type: 'landed' | 'jumped' | 'bounced' | 'platform_entered' | 'platform_exited',
    platform?: WindowPlatform | null
  ): void {
    const snapshot = this.getSnapshot();
    this.callbacks.forEach((cb) => cb({ type, snapshot, platform }));
  }

  public setPosition(x: number, y: number, resetVelocity = false): void {
    this.x = x;
    this.y = y;
    if (resetVelocity) {
      this.vx = 0;
      this.vy = 0;
      this.targetVx = 0;
      this.standingPlatform = null;
    }
  }

  public setExpressiveState(state: 'DANCING' | 'TALKING' | 'INTERACTING' | 'IDLE'): void {
    this.targetVx = 0;
    this.moveSpeedMode = 'none';
    this.continuousPatrol = false;
    this.verticalManualDir = 0;
    this.verticalCruiseActive = false;
    this.state = state;
  }

  public getSnapshot(): CompanionPhysicsSnapshot {
    return {
      x: this.x,
      y: this.y,
      vx: this.vx,
      vy: this.vy,
      state: this.state,
      facingDirection: this.facingDirection,
      onGround: this.onGround,
      standingPlatformHwnd: this.standingPlatform?.hwnd ?? null,
      standingPlatformTitle: this.standingPlatform?.title ?? null,
    };
  }

  public walk(direction: 1 | -1, patrol = false): void {
    this.facingDirection = direction;
    this.moveSpeedMode = 'walk';
    this.targetVx = direction * this.config.walkSpeed;
    this.continuousPatrol = patrol;
    this.autoJumpObstacles = patrol;
    this.verticalManualDir = 0;
    this.verticalCruiseActive = false;
    if (this.onGround) {
      this.state = 'WALKING';
    }
  }

  public run(direction: 1 | -1, patrol = false): void {
    this.facingDirection = direction;
    this.moveSpeedMode = 'run';
    this.targetVx = direction * this.config.runSpeed;
    this.continuousPatrol = patrol;
    this.autoJumpObstacles = patrol;
    this.verticalManualDir = 0;
    this.verticalCruiseActive = false;
    if (this.onGround) {
      this.state = 'RUNNING';
    }
  }

  public jump(horizontalDir: -1 | 0 | 1 = 0, runSpeed = false): boolean {
    if (!this.onGround && this.state === 'JUMPING' && this.vy < 0) {
      return false;
    }
    const impulse = Math.sqrt(2 * this.config.gravity * this.config.jumpHeight);
    this.vy = -impulse;
    this.onGround = false;
    this.standingPlatform = null;
    this.state = 'JUMPING';

    if (horizontalDir !== 0) {
      this.facingDirection = horizontalDir;
      const spd = runSpeed ? this.config.runSpeed : this.config.walkSpeed * 1.45;
      this.vx = horizontalDir * spd;
      this.targetVx = horizontalDir * spd;
      this.moveSpeedMode = runSpeed ? 'run' : 'walk';
    }
    this.emit('jumped');
    return true;
  }

  public moveVertical(dir: -1 | 1): void {
    if (dir > 0 && this.standingPlatform) {
      // Drop smoothly through current application window platform down to ground
      this.dropThroughPlatformHwnd = this.standingPlatform.hwnd;
      this.dropThroughTimer = 0.35;
      this.standingPlatform = null;
      this.onGround = false;
      this.vy = 120;
      this.state = 'FALLING';
      this.emit('platform_exited');
      return;
    }

    this.verticalManualDir = dir;
    this.verticalCruiseActive = true;
    this.targetVx = 0;
    this.continuousPatrol = false;
    this.onGround = false;
    this.standingPlatform = null;
    this.vy = dir * this.config.walkSpeed * 0.95;
    this.state = 'WALKING';
  }

  public stopSmooth(): void {
    this.targetVx = 0;
    this.moveSpeedMode = 'none';
    this.continuousPatrol = false;
    this.autoJumpObstacles = false;
    this.verticalManualDir = 0;
    this.verticalCruiseActive = false;
    if (this.onGround && Math.abs(this.vx) < 8) {
      this.vx = 0;
      this.state = 'IDLE';
    }
  }

  public stopImmediate(): void {
    this.vx = 0;
    this.vy = 0;
    this.targetVx = 0;
    this.moveSpeedMode = 'none';
    this.continuousPatrol = false;
    this.autoJumpObstacles = false;
    this.verticalManualDir = 0;
    this.verticalCruiseActive = false;
    this.state = this.onGround ? 'IDLE' : 'FALLING';
  }

  /**
   * Advances physics by `dt` seconds (clamped for frame-rate independence).
   */
  public step(
    rawDt: number,
    bounds: ScreenBoundsRect,
    platformManager: WindowPlatformManager
  ): CompanionPhysicsSnapshot {
    const dt = Math.min(Math.max(rawDt, 0.001), 0.05);

    if (this.dropThroughTimer > 0) {
      this.dropThroughTimer = Math.max(0, this.dropThroughTimer - dt);
      if (this.dropThroughTimer === 0) {
        this.dropThroughPlatformHwnd = null;
      }
    }

    // Re-sync targetVx speed if config changed mid-walk/run
    if (this.moveSpeedMode === 'walk' && this.targetVx !== 0) {
      this.targetVx = this.facingDirection * this.config.walkSpeed;
    } else if (this.moveSpeedMode === 'run' && this.targetVx !== 0) {
      this.targetVx = this.facingDirection * this.config.runSpeed;
    }

    // Smooth X velocity acceleration / deceleration
    if (Math.abs(this.targetVx - this.vx) > 0.5) {
      const rate = this.targetVx === 0 ? this.config.deceleration : this.config.acceleration;
      const stepV = rate * dt;
      if (Math.abs(this.targetVx - this.vx) <= stepV) {
        this.vx = this.targetVx;
      } else {
        this.vx += Math.sign(this.targetVx - this.vx) * stepV;
      }
    } else {
      this.vx = this.targetVx;
    }

    // Carry companion along moving OS window if standing on one
    if (this.onGround && this.standingPlatform) {
      const updated = platformManager.getPlatformByHwnd(this.standingPlatform.hwnd);
      if (!updated) {
        // Window closed or minimized underneath -> transition smoothly to FALLING
        this.standingPlatform = null;
        this.onGround = false;
        this.state = 'FALLING';
        this.emit('platform_exited');
      } else {
        const delta = platformManager.getPlatformDelta(updated.hwnd);
        this.x += delta.dx;
        this.y += delta.dy;
        this.standingPlatform = updated;
      }
    }

    const prevFeetY = this.y + this.companionHeight;
    let nextX = this.x + this.vx * dt;
    let nextY = this.y;

    // Obstacle auto-jump over/onto detected application window during patrol
    if (
      this.config.windowInteractionEnabled &&
      this.autoJumpObstacles &&
      this.onGround &&
      Math.abs(this.vx) > 15
    ) {
      const obstacle = platformManager.findObstacleAhead(
        nextX,
        prevFeetY,
        this.companionWidth,
        this.facingDirection,
        36,
        this.config.jumpHeight * 1.15
      );
      if (obstacle) {
        this.jump(this.facingDirection, this.moveSpeedMode === 'run');
      }
    }

    // Vertical integration
    if (this.verticalCruiseActive) {
      nextY = this.y + this.verticalManualDir * this.config.walkSpeed * 0.95 * dt;
      const minTop = bounds.y + 8;
      if (nextY <= minTop) {
        nextY = minTop;
        this.verticalManualDir = 1;
      } else if (nextY >= bounds.groundY) {
        nextY = bounds.groundY;
        this.verticalCruiseActive = false;
        this.verticalManualDir = 0;
        this.vy = 0;
        this.onGround = true;
        this.state = Math.abs(this.vx) > 8 ? (this.moveSpeedMode === 'run' ? 'RUNNING' : 'WALKING') : 'IDLE';
      }
    } else if (!this.onGround) {
      this.vy += this.config.gravity * dt;
      nextY = this.y + this.vy * dt;
      if (this.vy > 0 && this.state === 'JUMPING') {
        this.state = 'FALLING';
      }
    } else if (this.standingPlatform) {
      // Check if companion walked off the edge of the OS window platform
      const centerX = nextX + this.companionWidth / 2;
      const edgeAllowance = this.companionWidth * 0.25;
      if (
        centerX + edgeAllowance < this.standingPlatform.left ||
        centerX - edgeAllowance > this.standingPlatform.right
      ) {
        this.standingPlatform = null;
        this.onGround = false;
        this.vy = 0;
        this.state = 'FALLING';
        this.emit('platform_exited');
      } else {
        nextY = this.standingPlatform.topY - this.companionHeight;
      }
    }

    // Horizontal screen boundary collision + bounce/turn-around
    const minX = bounds.x + 8;
    const maxX = Math.max(minX, bounds.x + bounds.width - this.companionWidth - 8);

    if (nextX <= minX) {
      nextX = minX;
      if (this.vx < 0) {
        if (this.continuousPatrol) {
          this.facingDirection = 1;
          const speed = this.moveSpeedMode === 'run' ? this.config.runSpeed : this.config.walkSpeed;
          this.vx = speed;
          this.targetVx = speed;
          this.emit('bounced');
        } else {
          this.vx = 0;
          this.targetVx = 0;
          this.moveSpeedMode = 'none';
        }
      }
    } else if (nextX >= maxX) {
      nextX = maxX;
      if (this.vx > 0) {
        if (this.continuousPatrol) {
          this.facingDirection = -1;
          const speed = this.moveSpeedMode === 'run' ? this.config.runSpeed : this.config.walkSpeed;
          this.vx = -speed;
          this.targetVx = -speed;
          this.emit('bounced');
        } else {
          this.vx = 0;
          this.targetVx = 0;
          this.moveSpeedMode = 'none';
        }
      }
    }

    // Vertical ceiling & platform/ground landing resolution
    const minY = bounds.y + 8;
    if (nextY < minY) {
      nextY = minY;
      if (this.vy < 0) this.vy = 0;
    }

    const nextFeetY = nextY + this.companionHeight;
    const centerX = nextX + this.companionWidth / 2;

    if (!this.onGround && !this.verticalCruiseActive && this.vy >= 0) {
      // Check OS window platforms first when interaction enabled
      if (this.config.windowInteractionEnabled) {
        const landedPlat = platformManager.findLandingPlatform(
          prevFeetY,
          nextFeetY,
          centerX,
          this.companionWidth / 2,
          this.dropThroughPlatformHwnd
        );
        if (landedPlat) {
          nextY = landedPlat.topY - this.companionHeight;
          this.vy = 0;
          this.onGround = true;
          this.standingPlatform = landedPlat;
          this.landingTimer = 0.16;
          this.state = 'LANDING';
          if (!this.continuousPatrol && this.moveSpeedMode === 'walk' && this.targetVx !== 0) {
            // Keep brief deceleration on single-jump landings
            this.targetVx = 0;
            this.moveSpeedMode = 'none';
          }
          this.emit('platform_entered', landedPlat);
          this.emit('landed', landedPlat);
        }
      }

      // Desktop ground check
      if (!this.onGround && nextY >= bounds.groundY) {
        nextY = bounds.groundY;
        this.vy = 0;
        this.onGround = true;
        this.standingPlatform = null;
        this.landingTimer = 0.16;
        this.state = 'LANDING';
        if (!this.continuousPatrol && this.moveSpeedMode !== 'run') {
          if (Math.abs(this.targetVx) > 0 && Math.abs(this.vx) > 0 && this.moveSpeedMode === 'walk') {
            // If came from directional jump, let it decelerate cleanly
            this.targetVx = 0;
            this.moveSpeedMode = 'none';
          }
        }
        this.emit('landed', null);
      }
    }

    this.x = nextX;
    this.y = nextY;

    // Update ground state transitions after landing settle
    if (this.onGround) {
      if (this.landingTimer > 0) {
        this.landingTimer = Math.max(0, this.landingTimer - dt);
        if (this.landingTimer === 0) {
          this.syncGroundMovementState();
        }
      } else if (
        this.state !== 'DANCING' &&
        this.state !== 'TALKING' &&
        this.state !== 'INTERACTING'
      ) {
        this.syncGroundMovementState();
      }
    }

    return this.getSnapshot();
  }

  private syncGroundMovementState(): void {
    const absVx = Math.abs(this.vx);
    if (absVx > 8) {
      this.state =
        this.moveSpeedMode === 'run' || absVx > this.config.walkSpeed * 1.45
          ? 'RUNNING'
          : 'WALKING';
    } else if (this.targetVx === 0) {
      this.vx = 0;
      this.state = 'IDLE';
    }
  }
}

export const companionPhysicsEngine = new CompanionPhysicsEngine();
