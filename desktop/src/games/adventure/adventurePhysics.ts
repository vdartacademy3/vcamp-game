import {
  Coin,
  Enemy,
  GiftBox,
  InputState,
  Obstacle,
  PhysicsStepEvents,
  Platform,
  PlayerState,
  PowerUpItem,
  Rect,
} from './adventureTypes';

export const PHYSICS = {
  GRAVITY: 1000,
  MAX_FALL_SPEED: 520,
  MOVE_SPEED: 185,
  SPEED_BOOST_MULTIPLIER: 1.45,
  GROUND_ACCEL: 1750,
  AIR_ACCEL: 1250,
  GROUND_FRICTION: 1550,
  AIR_FRICTION: 320,
  JUMP_VELOCITY: -395,
  DOUBLE_JUMP_VELOCITY: -365,
  SUPER_JUMP_MULTIPLIER: 1.26,
  BOUNCE_PAD_VELOCITY: -515,
  STOMP_BOUNCE_VELOCITY: -310,
  COYOTE_TIME: 0.13,
  JUMP_BUFFER_TIME: 0.14,
} as const;

export interface PlayerPhysicsModifiers {
  speedBoostActive?: boolean;
  superJumpActive?: boolean;
}

export function clamp(val: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, val));
}

export function rectsOverlap(a: Rect, b: Rect): boolean {
  return (
    a.x < b.x + b.width &&
    a.x + a.width > b.x &&
    a.y < b.y + b.height &&
    a.y + a.height > b.y
  );
}

export function insetRect(r: Rect, insetX: number, insetY: number): Rect {
  return {
    x: r.x + insetX,
    y: r.y + insetY,
    width: Math.max(2, r.width - insetX * 2),
    height: Math.max(2, r.height - insetY * 2),
  };
}

export function circleRectOverlap(cx: number, cy: number, radius: number, rect: Rect): boolean {
  const closestX = clamp(cx, rect.x, rect.x + rect.width);
  const closestY = clamp(cy, rect.y, rect.y + rect.height);
  const dx = cx - closestX;
  const dy = cy - closestY;
  return dx * dx + dy * dy <= radius * radius;
}

/**
 * Updates moving platforms deterministically from total elapsed play time
 * and records per-frame displacement (dx, dy) for carrying the player smoothly.
 */
export function updateMovingPlatforms(
  platforms: Platform[],
  dt: number,
  totalTime: number
): void {
  for (const p of platforms) {
    if (p.bounceTimer && p.bounceTimer > 0) {
      p.bounceTimer = Math.max(0, p.bounceTimer - dt);
    }

    if (p.type !== 'moving' || !p.moveAxis) {
      p.dx = 0;
      p.dy = 0;
      continue;
    }

    const prevX = p.x;
    const prevY = p.y;
    const speed = p.moveSpeed ?? 1.5;
    const range = p.moveRange ?? 45;
    const phase = p.movePhase ?? 0;
    const offset = Math.sin(totalTime * speed + phase) * range;

    if (p.moveAxis === 'x') {
      p.x = p.baseX + offset;
    } else {
      p.y = p.baseY + offset;
    }

    p.dx = p.x - prevX;
    p.dy = p.y - prevY;
  }
}

/**
 * Updates moving obstacles (e.g. sliding/bobbing bumpers).
 */
export function updateMovingObstacles(obstacles: Obstacle[], totalTime: number): void {
  for (const o of obstacles) {
    if (!o.moveAxis || o.baseX === undefined || o.baseY === undefined) continue;
    const speed = o.moveSpeed ?? 1.8;
    const range = o.moveRange ?? 28;
    const phase = o.movePhase ?? 0;
    const offset = Math.sin(totalTime * speed + phase) * range;
    if (o.moveAxis === 'x') {
      o.x = o.baseX + offset;
    } else {
      o.y = o.baseY + offset;
    }
  }
}

/**
 * Moves and collides the player against solid platforms and non-dangerous solid obstacles.
 * Supports coyote time, jump buffering, double-jump, and Speed Boost / Super Jump modifiers.
 */
export function stepPlayerPhysics(
  player: PlayerState,
  input: InputState,
  platforms: Platform[],
  obstacles: Obstacle[],
  levelWidth: number,
  dt: number,
  modifiers: PlayerPhysicsModifiers = {}
): PhysicsStepEvents {
  const events: PhysicsStepEvents = {
    jumped: false,
    doubleJumped: false,
    landed: false,
    bounced: false,
    preLandingVy: 0,
  };

  const wasOnGround = player.onGround;
  const maxSpeed = modifiers.speedBoostActive
    ? PHYSICS.MOVE_SPEED * PHYSICS.SPEED_BOOST_MULTIPLIER
    : PHYSICS.MOVE_SPEED;
  const jumpMult = modifiers.superJumpActive ? PHYSICS.SUPER_JUMP_MULTIPLIER : 1.0;

  // Carry player with moving platform they were standing on
  if (player.onGround && player.standingPlatformId) {
    const carrier = platforms.find((p) => p.id === player.standingPlatformId);
    if (carrier) {
      player.x += carrier.dx;
      player.y += carrier.dy;
    }
  }

  // Horizontal movement
  const moveDir = (input.right ? 1 : 0) - (input.left ? 1 : 0);
  if (moveDir !== 0) {
    player.facing = moveDir > 0 ? 1 : -1;
    const accel = (player.onGround ? PHYSICS.GROUND_ACCEL : PHYSICS.AIR_ACCEL) *
      (modifiers.speedBoostActive ? 1.35 : 1);
    player.vx += moveDir * accel * dt;
    player.vx = clamp(player.vx, -maxSpeed, maxSpeed);
  } else {
    const decel = (player.onGround ? PHYSICS.GROUND_FRICTION : PHYSICS.AIR_FRICTION) * dt;
    if (Math.abs(player.vx) <= decel) {
      player.vx = 0;
    } else {
      player.vx -= Math.sign(player.vx) * decel;
    }
  }

  // Coyote time & jump buffer
  if (player.onGround) {
    player.coyoteTimer = PHYSICS.COYOTE_TIME;
    player.jumpsRemaining = player.maxJumps;
    player.didDoubleJump = false;
    player.spinAngle = 0;
  } else {
    player.coyoteTimer = Math.max(0, player.coyoteTimer - dt);
  }

  if (input.jumpJustPressed) {
    player.jumpBufferTimer = PHYSICS.JUMP_BUFFER_TIME;
  } else {
    player.jumpBufferTimer = Math.max(0, player.jumpBufferTimer - dt);
  }

  // Primary jump (ground or coyote window) or double jump in mid-air
  if (player.jumpBufferTimer > 0) {
    if (player.coyoteTimer > 0) {
      player.vy = PHYSICS.JUMP_VELOCITY * jumpMult;
      player.onGround = false;
      player.coyoteTimer = 0;
      player.jumpBufferTimer = 0;
      player.jumpsRemaining = Math.max(0, player.maxJumps - 1);
      player.standingPlatformId = null;
      player.scaleX = 0.78;
      player.scaleY = 1.26;
      events.jumped = true;
    } else if (player.jumpsRemaining > 0) {
      player.vy = PHYSICS.DOUBLE_JUMP_VELOCITY * jumpMult;
      player.onGround = false;
      player.jumpBufferTimer = 0;
      player.jumpsRemaining = Math.max(0, player.jumpsRemaining - 1);
      player.didDoubleJump = true;
      player.spinAngle = 0.01;
      player.standingPlatformId = null;
      player.scaleX = 0.82;
      player.scaleY = 1.22;
      events.doubleJumped = true;
    }
  }

  // Variable jump height when jump button released early
  if (!input.jump && player.vy < -150) {
    player.vy += PHYSICS.GRAVITY * 1.35 * dt;
  }

  // Gravity
  player.vy = Math.min(PHYSICS.MAX_FALL_SPEED, player.vy + PHYSICS.GRAVITY * dt);
  events.preLandingVy = player.vy;

  // Collect all solid colliders
  const solids: Array<
    Rect & {
      id: string;
      kind: 'platform' | 'obstacle';
      platformRef?: Platform;
      isHorizontalMover?: boolean;
    }
  > = [];
  for (const p of platforms) {
    solids.push({
      id: p.id,
      x: p.x,
      y: p.y,
      width: p.width,
      height: p.height,
      kind: 'platform',
      platformRef: p,
      isHorizontalMover: p.type === 'moving' && p.moveAxis === 'x',
    });
  }
  for (const o of obstacles) {
    if (!o.dangerous) {
      solids.push({
        id: o.id,
        x: o.x,
        y: o.y,
        width: o.width,
        height: o.height,
        kind: 'obstacle',
        isHorizontalMover: o.moveAxis === 'x',
      });
    }
  }

  // Resolve X axis
  player.x += player.vx * dt;
  player.x = clamp(player.x, 0, levelWidth - player.width);

  for (const s of solids) {
    if (rectsOverlap(player, s)) {
      if (player.vx > 0) {
        player.x = s.x - player.width;
        player.vx = 0;
      } else if (player.vx < 0) {
        player.x = s.x + s.width;
        player.vx = 0;
      } else if (
        s.isHorizontalMover &&
        player.y + player.height > s.y + 8 &&
        player.y < s.y + s.height - 4
      ) {
        // Push stationary player out if a horizontally moving obstacle/platform slides into them
        const pCenter = player.x + player.width / 2;
        const sCenter = s.x + s.width / 2;
        player.x = clamp(
          pCenter < sCenter ? s.x - player.width : s.x + s.width,
          0,
          levelWidth - player.width
        );
      }
    }
  }

  // Resolve Y axis
  const prevBottom = player.y + player.height;
  player.y += player.vy * dt;
  player.onGround = false;
  player.standingPlatformId = null;

  for (const s of solids) {
    if (rectsOverlap(player, s)) {
      const elevatorAllowance = s.platformRef ? Math.abs(s.platformRef.dy) : 0;
      const landingTolerance = 16 + elevatorAllowance + Math.max(0, player.vy * dt * 0.5);
      if (player.vy >= 0 && prevBottom <= s.y + landingTolerance) {
        player.y = s.y - player.height;
        if (s.platformRef?.type === 'bounce') {
          player.vy = PHYSICS.BOUNCE_PAD_VELOCITY * (modifiers.superJumpActive ? 1.12 : 1);
          player.onGround = false;
          player.jumpsRemaining = Math.max(1, player.maxJumps - 1);
          player.scaleX = 0.72;
          player.scaleY = 1.35;
          s.platformRef.bounceTimer = 0.28;
          events.bounced = true;
        } else {
          player.vy = 0;
          player.onGround = true;
          player.jumpsRemaining = player.maxJumps;
          player.didDoubleJump = false;
          player.spinAngle = 0;
          if (s.kind === 'platform') {
            player.standingPlatformId = s.id;
            if (
              s.platformRef &&
              (s.platformRef.type === 'ground' ||
                s.platformRef.type === 'stone' ||
                s.platformRef.type === 'wood')
            ) {
              player.safeX = clamp(player.x, s.x + 4, s.x + s.width - player.width - 4);
              player.safeY = s.y - player.height;
            }
          }
          if (!wasOnGround) {
            player.scaleX = 1.24;
            player.scaleY = 0.78;
            events.landed = true;
          }
        }
      } else if (player.vy < 0) {
        player.y = s.y + s.height;
        player.vy = 0;
      }
    }
  }

  // Double-jump somersault spin
  if (player.didDoubleJump && !player.onGround && player.spinAngle > 0 && player.spinAngle < Math.PI * 2) {
    player.spinAngle = Math.min(Math.PI * 2, player.spinAngle + dt * 15);
  } else if (player.onGround) {
    player.spinAngle = 0;
  }

  // Smooth squash & stretch recovery
  const relax = Math.min(1, dt * 14);
  player.scaleX += (1 - player.scaleX) * relax;
  player.scaleY += (1 - player.scaleY) * relax;

  // Walk cycle & funny scarf wave
  if (player.onGround && Math.abs(player.vx) > 12) {
    player.walkCycle += dt * (Math.abs(player.vx) / 22);
  } else if (player.onGround) {
    player.walkCycle = 0;
  }
  player.scarfWave += dt * (4 + Math.abs(player.vx) * 0.04);

  // Blink & reaction timers
  player.blinkTimer -= dt;
  if (player.blinkTimer < -0.14) {
    player.blinkTimer = 2.2 + Math.random() * 1.8;
  }
  if (player.invulnTimer > 0) {
    player.invulnTimer = Math.max(0, player.invulnTimer - dt);
  }
  if (player.hurtTimer > 0) {
    player.hurtTimer = Math.max(0, player.hurtTimer - dt);
  }
  if (player.celebrateTimer > 0) {
    player.celebrateTimer = Math.max(0, player.celebrateTimer - dt);
  }
  if (player.surprisedTimer > 0) {
    player.surprisedTimer = Math.max(0, player.surprisedTimer - dt);
  }

  return events;
}

export function stepEnemies(enemies: Enemy[], dt: number, totalTime: number): void {
  for (const e of enemies) {
    if (e.defeated) {
      if (e.squashTimer > 0) {
        e.squashTimer = Math.max(0, e.squashTimer - dt);
      }
      continue;
    }

    e.animTimer += dt;
    e.x += e.vx * e.direction * dt;

    if (e.x <= e.minX) {
      e.x = e.minX;
      e.direction = 1;
    } else if (e.x + e.width >= e.maxX) {
      e.x = e.maxX - e.width;
      e.direction = -1;
    }

    if (e.type === 'hopper') {
      const hopPhase = Math.abs(Math.sin(totalTime * 4.0));
      e.y = e.baseY - hopPhase * 15;
    } else if (e.type === 'buzzer') {
      e.y = e.baseY + Math.sin(totalTime * 3.4 + e.minX * 0.03) * 13;
    } else {
      e.y = e.baseY;
    }
  }
}

export function checkCoinPickups(
  player: PlayerState,
  coins: Coin[],
  dt: number,
  totalTime: number,
  magnetActive = false
): Coin[] {
  const picked: Coin[] = [];
  const px = player.x + player.width / 2;
  const py = player.y + player.height / 2;

  for (const coin of coins) {
    if (coin.collected) continue;
    coin.spinPhase += dt * 4.5;

    if (magnetActive) {
      const dx = px - coin.x;
      const dy = py - coin.y;
      const dist = Math.hypot(dx, dy);
      if (dist > 1 && dist <= 130) {
        const pull = 280 * dt;
        coin.x += (dx / dist) * pull;
        coin.baseY += (dy / dist) * pull;
        coin.y = coin.baseY;
      } else {
        coin.y = coin.baseY + Math.sin(totalTime * 3.4 + coin.bobPhase) * 4;
      }
    } else {
      coin.y = coin.baseY + Math.sin(totalTime * 3.4 + coin.bobPhase) * 4;
    }

    if (circleRectOverlap(coin.x, coin.y, coin.radius + 4, player)) {
      coin.collected = true;
      picked.push(coin);
    }
  }
  return picked;
}

export function checkPowerUpPickups(
  player: PlayerState,
  powerUps: PowerUpItem[],
  totalTime: number
): PowerUpItem[] {
  const picked: PowerUpItem[] = [];
  for (const item of powerUps) {
    if (item.collected) continue;
    item.y = item.baseY + Math.sin(totalTime * 3.6 + item.bobPhase) * 4;
    if (circleRectOverlap(item.x, item.y, item.radius + 3, player)) {
      item.collected = true;
      picked.push(item);
    }
  }
  return picked;
}

export function checkGiftBoxPickups(
  player: PlayerState,
  giftBoxes: GiftBox[],
  totalTime: number
): GiftBox[] {
  const opened: GiftBox[] = [];
  for (const box of giftBoxes) {
    if (box.opened) continue;
    box.y = box.baseY + Math.sin(totalTime * 3.0 + box.bobPhase) * 2.5;
    if (rectsOverlap(player, box)) {
      box.opened = true;
      opened.push(box);
    }
  }
  return opened;
}

export interface HazardCheckResult {
  hitHazard: boolean;
  hitEnemy: Enemy | null;
  stompedEnemy: Enemy | null;
}

export function checkHazardAndEnemyCollisions(
  player: PlayerState,
  obstacles: Obstacle[],
  enemies: Enemy[],
  preLandingVy: number = player.vy
): HazardCheckResult {
  const result: HazardCheckResult = {
    hitHazard: false,
    hitEnemy: null,
    stompedEnemy: null,
  };

  // Forgiving stomp check
  for (const enemy of enemies) {
    if (enemy.defeated) continue;
    const enemyHitbox = insetRect(enemy, 3, 2);
    if (!rectsOverlap(player, enemyHitbox)) continue;

    const playerBottom = player.y + player.height;
    const enemyTopZone = enemy.y + enemy.height * 0.56;
    const isFallingOntoTop = (player.vy > 15 || preLandingVy > 15) && playerBottom <= enemyTopZone + 12;

    if (isFallingOntoTop && enemy.type !== 'buzzer') {
      enemy.defeated = true;
      enemy.squashTimer = 0.45;
      player.vy = PHYSICS.STOMP_BOUNCE_VELOCITY;
      player.jumpsRemaining = Math.max(1, player.maxJumps - 1);
      player.scaleX = 1.22;
      player.scaleY = 0.8;
      result.stompedEnemy = enemy;
      return result;
    }

    if (player.invulnTimer <= 0) {
      result.hitEnemy = enemy;
      return result;
    }
  }

  if (player.invulnTimer > 0) {
    return result;
  }

  // Forgiving inset core hitbox for dangerous obstacles
  const playerCore = insetRect(player, 4, 3);
  for (const obs of obstacles) {
    if (!obs.dangerous) continue;
    const spikeBox = insetRect(obs, 4, 5);
    if (rectsOverlap(playerCore, spikeBox)) {
      result.hitHazard = true;
      return result;
    }
  }

  return result;
}
