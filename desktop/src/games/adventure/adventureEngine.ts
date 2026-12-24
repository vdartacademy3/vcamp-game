import {
  AchievementBadge,
  AdventureGameState,
  Coin,
  Enemy,
  EnvironmentTheme,
  GAME_DURATION_SECONDS,
  GiftBox,
  InputState,
  Obstacle,
  Particle,
  Platform,
  PowerUpItem,
  PowerUpType,
  TimedPowerUpType,
  VIRTUAL_HEIGHT,
  VIRTUAL_WIDTH,
} from './adventureTypes';
import {
  checkCoinPickups,
  checkGiftBoxPickups,
  checkHazardAndEnemyCollisions,
  checkPowerUpPickups,
  clamp,
  stepEnemies,
  stepPlayerPhysics,
  updateMovingObstacles,
  updateMovingPlatforms,
} from './adventurePhysics';
import type { AdventureCheckpoint } from '../shared/gameStorage';
import { getGameTimingConfig } from '../shared/gameConfig';

const GROUND_Y = 224;
const CHECKPOINT_INTERVAL_METERS = 65;
const THEME_INTERVAL_METERS = 100;

export const ALL_ENVIRONMENTS: EnvironmentTheme[] = [
  'green_hills',
  'candy_world',
  'sunset_world',
  'cloud_world',
  'rainbow_world',
];

export const ENVIRONMENT_LABELS: Record<EnvironmentTheme, { name: string; emoji: string }> = {
  green_hills: { name: 'Green Hills', emoji: '🌿' },
  candy_world: { name: 'Candy World', emoji: '🍭' },
  sunset_world: { name: 'Sunset World', emoji: '🌅' },
  cloud_world: { name: 'Cloud World', emoji: '☁️' },
  rainbow_world: { name: 'Rainbow World', emoji: '🌈' },
};

const ENCOURAGEMENTS = [
  'Nice jump! ✨',
  'Awesome flow! 🌟',
  'Keep smiling! 😊',
  'Smooth moves! 🎈',
  'Doing great! 💫',
];

const POWERUP_DURATIONS: Record<TimedPowerUpType, number> = {
  speed: 7.5,
  super_jump: 8.5,
  shield: 9.0,
  magnet: 9.0,
};

const TIMED_POWERUP_TYPES: TimedPowerUpType[] = ['speed', 'super_jump', 'shield', 'magnet'];
const ALL_POWERUP_TYPES: PowerUpType[] = ['speed', 'super_jump', 'shield', 'magnet', 'golden_coin'];

function makePlatform(
  id: string,
  x: number,
  y: number,
  width: number,
  height: number,
  type: Platform['type'],
  moveOpts?: { axis: 'x' | 'y'; range: number; speed?: number; phase?: number }
): Platform {
  return {
    id,
    x,
    y,
    width,
    height,
    type,
    baseX: x,
    baseY: y,
    moveAxis: moveOpts?.axis,
    moveRange: moveOpts?.range,
    moveSpeed: moveOpts?.speed ?? 1.5,
    movePhase: moveOpts?.phase ?? 0,
    dx: 0,
    dy: 0,
    bounceTimer: 0,
  };
}

function makeCoinArc(
  prefix: string,
  startX: number,
  baseY: number,
  count: number,
  spacing: number,
  arcHeight = 14,
  goldenIndex = -1
): Coin[] {
  const result: Coin[] = [];
  for (let i = 0; i < count; i++) {
    const t = count > 1 ? i / (count - 1) : 0.5;
    const y = baseY - Math.sin(t * Math.PI) * arcHeight;
    const isGolden = i === goldenIndex;
    result.push({
      id: `${prefix}-${i}`,
      x: startX + i * spacing,
      y,
      baseY: y,
      radius: isGolden ? 8.5 : 7,
      collected: false,
      bobPhase: i * 0.65,
      spinPhase: i * 0.5,
      value: isGolden ? 30 : 10,
      kind: isGolden ? 'golden' : 'normal',
    });
  }
  return result;
}

function makeEnemy(
  id: string,
  type: Enemy['type'],
  x: number,
  groundY: number,
  minX: number,
  maxX: number,
  speed = 38
): Enemy {
  const width = type === 'buzzer' ? 20 : 22;
  const height = type === 'buzzer' ? 18 : 20;
  const baseY = type === 'buzzer' ? groundY : groundY - height;
  return {
    id,
    type,
    x,
    y: baseY,
    width,
    height,
    minX,
    maxX,
    baseY,
    vx: speed,
    vy: 0,
    direction: 1,
    animTimer: 0,
    defeated: false,
    squashTimer: 0,
  };
}

function pickRandomEnvironment(exclude?: EnvironmentTheme, rng: () => number = Math.random): EnvironmentTheme {
  const pool = exclude ? ALL_ENVIRONMENTS.filter((e) => e !== exclude) : ALL_ENVIRONMENTS;
  return pool[Math.floor(rng() * pool.length) % pool.length];
}

function pickRandomPowerUp(rng: () => number = Math.random): PowerUpType {
  return ALL_POWERUP_TYPES[Math.floor(rng() * ALL_POWERUP_TYPES.length) % ALL_POWERUP_TYPES.length];
}

function makePowerUp(id: string, x: number, y: number, type: PowerUpType): PowerUpItem {
  return {
    id,
    type,
    x,
    y,
    baseY: y,
    radius: 9,
    collected: false,
    bobPhase: x * 0.03,
  };
}

function makeGiftBox(id: string, x: number, y: number): GiftBox {
  return {
    id,
    x,
    y,
    baseY: y,
    width: 20,
    height: 20,
    opened: false,
    bobPhase: x * 0.02,
  };
}

/**
 * Generates the next endless procedural chunk ahead of `state.generatedUntilX`.
 * Keeps difficulty gentle and stress-free while adding moving obstacles,
 * random power-ups, golden coins, and surprise gift boxes.
 */
export function generateNextAdventureChunk(
  state: AdventureGameState,
  rng: () => number = Math.random
): void {
  const idx = state.nextChunkIndex;
  const startX = state.generatedUntilX;
  const diff = state.difficultyLevel;
  // Gentle speed boost so difficulty rises smoothly without becoming frustrating
  const speedBoost = Math.min(26, (diff - 1) * 4.5);
  const pattern = idx % 5;
  const pfx = `chk-${idx}`;

  if (pattern === 0) {
    // Sunny Meadow Run with elevated wood ledges, golden coin & optional power-up
    const gap = 54 + Math.min(18, diff * 2.5);
    const gx = startX + gap;
    const gw = 320;
    state.platforms.push(makePlatform(`${pfx}-g`, gx, GROUND_Y, gw, 56, 'ground'));
    state.platforms.push(makePlatform(`${pfx}-w1`, gx + 55, 174, 82, 14, 'wood'));
    state.platforms.push(makePlatform(`${pfx}-w2`, gx + 178, 142, 82, 14, 'wood'));
    state.obstacles.push({
      id: `${pfx}-c1`,
      x: gx + 20,
      y: GROUND_Y - 26,
      width: 26,
      height: 26,
      type: 'crate',
      dangerous: false,
    });
    if (diff >= 2) {
      state.obstacles.push({
        id: `${pfx}-sp1`,
        x: gx + 146,
        y: GROUND_Y - 13,
        width: 24,
        height: 13,
        type: 'spike',
        dangerous: true,
      });
    }
    state.enemies.push(
      makeEnemy(`${pfx}-e1`, 'hopper', gx + 205, GROUND_Y, gx + 180, gx + gw - 12, 36 + speedBoost)
    );
    state.coins.push(...makeCoinArc(`${pfx}-ca1`, gx + 68, 150, 3, 24, 10));
    state.coins.push(...makeCoinArc(`${pfx}-ca2`, gx + 190, 114, 3, 24, 12, 1));
    state.totalCoins += 6;

    if (idx % 2 === 0) {
      state.powerUps.push(makePowerUp(`${pfx}-pu`, gx + 96, 138, pickRandomPowerUp(rng)));
    } else {
      state.giftBoxes.push(makeGiftBox(`${pfx}-gb`, gx + 210, 114));
    }
    state.generatedUntilX = gx + gw;
  } else if (pattern === 1) {
    // Sky Bridges with horizontal moving platform, moving bumper & stone island
    const mX = startX + 68;
    const moveSpeed = 1.45 + Math.min(0.65, (diff - 1) * 0.1);
    state.platforms.push(
      makePlatform(`${pfx}-m1`, mX, 198, 76, 14, 'moving', {
        axis: 'x',
        range: 32,
        speed: moveSpeed,
        phase: idx * 0.8,
      })
    );
    const gx = mX + 124;
    const gw = 235;
    state.platforms.push(makePlatform(`${pfx}-g`, gx, GROUND_Y, gw, 56, 'ground'));
    state.platforms.push(makePlatform(`${pfx}-s1`, gx + 54, 174, 96, 16, 'stone'));
    state.obstacles.push({
      id: `${pfx}-mb`,
      x: gx + 92,
      y: GROUND_Y - 22,
      baseX: gx + 92,
      baseY: GROUND_Y - 22,
      width: 24,
      height: 22,
      type: 'moving_bumper',
      dangerous: false,
      moveAxis: 'x',
      moveRange: 30,
      moveSpeed: 1.5,
      movePhase: idx * 0.4,
    });
    state.enemies.push(
      makeEnemy(`${pfx}-e1`, 'roller', gx + 75, GROUND_Y, gx + 18, gx + gw - 18, 40 + speedBoost)
    );
    state.coins.push(...makeCoinArc(`${pfx}-ca1`, mX + 8, 164, 3, 26, 12));
    state.coins.push(...makeCoinArc(`${pfx}-ca2`, gx + 68, 148, 3, 26, 10, 2));
    state.totalCoins += 6;
    state.powerUps.push(makePowerUp(`${pfx}-pu`, gx + 102, 132, pickRandomPowerUp(rng)));
    state.generatedUntilX = gx + gw;
  } else if (pattern === 2) {
    // Bounce Canyon with spring pad, gift box & hovering buzzer drone
    const gx = startX + 60;
    const gw = 268;
    state.platforms.push(makePlatform(`${pfx}-g`, gx, GROUND_Y, gw, 56, 'ground'));
    state.platforms.push(makePlatform(`${pfx}-b`, gx + 48, GROUND_Y - 12, 36, 12, 'bounce'));
    state.platforms.push(makePlatform(`${pfx}-w`, gx + 115, 134, 108, 14, 'wood'));
    state.obstacles.push({
      id: `${pfx}-sp`,
      x: gx + 138,
      y: GROUND_Y - 13,
      width: 26,
      height: 13,
      type: 'spike',
      dangerous: true,
    });
    state.enemies.push(
      makeEnemy(`${pfx}-bz`, 'buzzer', gx + 170, 105, gx + 112, gx + gw - 12, 36 + speedBoost * 0.65)
    );
    state.coins.push(...makeCoinArc(`${pfx}-ca1`, gx + 124, 106, 4, 24, 10, 1));
    state.totalCoins += 4;
    state.giftBoxes.push(makeGiftBox(`${pfx}-gb`, gx + 168, GROUND_Y - 46));
    state.generatedUntilX = gx + gw;
  } else if (pattern === 3) {
    // Vertical Elevator + Stepping Boulders
    const mvX = startX + 58;
    state.platforms.push(
      makePlatform(`${pfx}-mv`, mvX, 174, 72, 14, 'moving', {
        axis: 'y',
        range: 28,
        speed: 1.55 + Math.min(0.6, (diff - 1) * 0.1),
        phase: idx * 0.5,
      })
    );
    const gx = mvX + 114;
    const gw = 295;
    state.platforms.push(makePlatform(`${pfx}-g`, gx, GROUND_Y, gw, 56, 'ground'));
    state.obstacles.push({
      id: `${pfx}-b1`,
      x: gx + 42,
      y: GROUND_Y - 30,
      width: 30,
      height: 30,
      type: 'boulder',
      dangerous: false,
    });
    state.obstacles.push({
      id: `${pfx}-sp1`,
      x: gx + 106,
      y: GROUND_Y - 13,
      width: 26,
      height: 13,
      type: 'spike',
      dangerous: true,
    });
    state.platforms.push(makePlatform(`${pfx}-s1`, gx + 150, 170, 100, 16, 'stone'));
    state.enemies.push(
      makeEnemy(`${pfx}-e1`, 'roller', gx + 162, 170, gx + 154, gx + 246, 38 + speedBoost * 0.7)
    );
    state.coins.push(...makeCoinArc(`${pfx}-ca1`, mvX + 12, 124, 2, 28, 6));
    state.coins.push(...makeCoinArc(`${pfx}-ca2`, gx + 165, 142, 3, 26, 10, 1));
    state.totalCoins += 5;
    state.powerUps.push(makePowerUp(`${pfx}-pu`, gx + 54, GROUND_Y - 62, pickRandomPowerUp(rng)));
    state.generatedUntilX = gx + gw;
  } else {
    // Twin Hills & Surprise Gift Route
    const gx = startX + 60;
    const gw = 320;
    state.platforms.push(makePlatform(`${pfx}-g`, gx, GROUND_Y, gw, 56, 'ground'));
    state.obstacles.push({
      id: `${pfx}-c1`,
      x: gx + 68,
      y: GROUND_Y - 26,
      width: 26,
      height: 26,
      type: 'crate',
      dangerous: false,
    });
    state.obstacles.push({
      id: `${pfx}-mb2`,
      x: gx + 130,
      y: GROUND_Y - 48,
      baseX: gx + 130,
      baseY: GROUND_Y - 48,
      width: 24,
      height: 16,
      type: 'moving_bumper',
      dangerous: false,
      moveAxis: 'y',
      moveRange: 18,
      moveSpeed: 1.7,
      movePhase: idx * 0.7,
    });
    state.obstacles.push({
      id: `${pfx}-b2`,
      x: gx + 180,
      y: GROUND_Y - 34,
      width: 30,
      height: 34,
      type: 'boulder',
      dangerous: false,
    });
    state.enemies.push(
      makeEnemy(`${pfx}-e1`, 'hopper', gx + 235, GROUND_Y, gx + 215, gx + gw - 14, 40 + speedBoost)
    );
    state.coins.push(...makeCoinArc(`${pfx}-ca1`, gx + 96, 168, 4, 26, 18, 2));
    state.totalCoins += 4;
    state.giftBoxes.push(makeGiftBox(`${pfx}-gb`, gx + 71, GROUND_Y - 56));
    state.generatedUntilX = gx + gw;
  }

  state.nextChunkIndex += 1;
  state.levelWidth = Math.max(state.levelWidth, state.generatedUntilX + 500);
}

function pruneBehindCamera(state: AdventureGameState): void {
  const cutoff = state.cameraX - 420;
  if (cutoff <= 0) return;

  // Ensure player's respawn anchor never points to pruned void
  if (state.player.safeX < cutoff) {
    const safeCandidate = state.platforms
      .filter(
        (p) =>
          p.x + p.width >= cutoff &&
          (p.type === 'ground' || p.type === 'stone' || p.type === 'wood')
      )
      .sort((a, b) => a.x - b.x)[0];
    if (safeCandidate) {
      state.player.safeX = clamp(
        state.cameraX + 40,
        safeCandidate.x + 4,
        safeCandidate.x + Math.max(4, safeCandidate.width - state.player.width - 4)
      );
      state.player.safeY = safeCandidate.y - state.player.height;
    }
  }

  state.platforms = state.platforms.filter(
    (p) =>
      p.x + p.width >= cutoff ||
      p.id === state.player.standingPlatformId ||
      (state.player.safeX >= p.x && state.player.safeX <= p.x + p.width)
  );
  state.obstacles = state.obstacles.filter((o) => o.x + o.width >= cutoff);
  state.coins = state.coins.filter((c) => !c.collected && c.x + c.radius >= cutoff);
  state.powerUps = state.powerUps.filter((pu) => !pu.collected && pu.x + pu.radius >= cutoff);
  state.giftBoxes = state.giftBoxes.filter((g) => !g.opened && g.x + g.width >= cutoff);
  state.enemies = state.enemies.filter((e) => e.x + e.width >= cutoff);
}

export function ensureAdventureChunksAhead(
  state: AdventureGameState,
  rng: () => number = Math.random
): void {
  while (state.generatedUntilX < state.player.x + VIRTUAL_WIDTH * 2.5) {
    generateNextAdventureChunk(state, rng);
  }
  pruneBehindCamera(state);
}

export function createInitialAdventureState(
  status: AdventureGameState['status'] = 'welcome',
  rng: () => number = Math.random
): AdventureGameState {
  const openingGroundWidth = 440;
  const openingCoins = [
    ...makeCoinArc('init-c1', 168, 152, 3, 24, 10),
    ...makeCoinArc('init-c2', 284, 118, 3, 24, 10, 1),
  ];
  const initialTheme = pickRandomEnvironment(undefined, rng);

  const state: AdventureGameState = {
    mode: 'endless',
    status,
    finishReason: null,
    score: 0,
    coinsCollected: 0,
    totalCoins: openingCoins.length,
    distanceMeters: 0,
    difficultyLevel: 1,
    lastCheckpointMeters: 0,
    generatedUntilX: openingGroundWidth,
    nextChunkIndex: 0,
    timeLeft: getGameTimingConfig().sessionMaxSeconds,
    elapsedPlayTime: 0,
    levelWidth: 2000,
    cameraX: 0,
    cameraShake: 0,
    currentTheme: initialTheme,
    previousTheme: initialTheme,
    themeTransition: 1,
    nextThemeDistanceMeters: THEME_INTERVAL_METERS,
    visitedThemes: [initialTheme],
    activePowerUps: {
      speed: 0,
      super_jump: 0,
      shield: 0,
      magnet: 0,
    },
    powerUpsCollected: 0,
    giftsOpened: 0,
    doubleJumpCount: 0,
    achievements: [],
    encouragementMessage: getGameTimingConfig().testMode
      ? 'TEST MODE: 10s quick break! ✨'
      : 'Enjoy your 1-minute break! ✨',
    encouragementTimer: 3.5,
    player: {
      x: 42,
      y: GROUND_Y - 28,
      width: 22,
      height: 28,
      vx: 0,
      vy: 0,
      facing: 1,
      onGround: true,
      coyoteTimer: 0,
      jumpBufferTimer: 0,
      jumpsRemaining: 2,
      maxJumps: 2,
      didDoubleJump: false,
      spinAngle: 0,
      scaleX: 1,
      scaleY: 1,
      walkCycle: 0,
      blinkTimer: 2.0,
      mood: 'happy',
      animState: 'idle',
      celebrateTimer: 0,
      surprisedTimer: 0,
      invulnTimer: 0,
      hurtTimer: 0,
      lives: 3,
      maxLives: 3,
      standingPlatformId: 'init-g1',
      safeX: 42,
      safeY: GROUND_Y - 28,
      scarfWave: 0,
    },
    platforms: [
      makePlatform('init-g1', 0, GROUND_Y, openingGroundWidth, 56, 'ground'),
      makePlatform('init-w1', 155, 174, 76, 14, 'wood'),
      makePlatform('init-w2', 270, 142, 78, 14, 'wood'),
    ],
    obstacles: [
      {
        id: 'init-obs-c1',
        x: 115,
        y: GROUND_Y - 26,
        width: 26,
        height: 26,
        type: 'crate',
        dangerous: false,
      },
    ],
    coins: openingCoins,
    powerUps: [makePowerUp('init-pu-1', 210, 140, pickRandomPowerUp(rng))],
    giftBoxes: [makeGiftBox('init-gb-1', 360, GROUND_Y - 20)],
    enemies: [],
    particles: [],
    floatingTexts: [],
    finishFlag: null,
    comboCount: 0,
    comboTimer: 0,
  };

  ensureAdventureChunksAhead(state, rng);
  return state;
}

export function createAdventureStateFromCheckpoint(
  cp: AdventureCheckpoint,
  status: AdventureGameState['status'] = 'playing'
): AdventureGameState {
  const base = createInitialAdventureState(status);
  base.score = cp.score;
  base.coinsCollected = cp.coinsCollected;
  base.distanceMeters = cp.distanceMeters;
  base.difficultyLevel = Math.max(1, cp.difficultyLevel);
  base.lastCheckpointMeters = cp.distanceMeters;
  base.nextThemeDistanceMeters =
    (Math.floor(cp.distanceMeters / THEME_INTERVAL_METERS) + 1) * THEME_INTERVAL_METERS;
  base.generatedUntilX = Math.max(cp.generatedUntilX, cp.playerX + 400);
  base.levelWidth = base.generatedUntilX + 500;
  base.cameraX = Math.max(0, cp.cameraX);
  if (typeof cp.nextChunkIndex === 'number' && Number.isFinite(cp.nextChunkIndex) && cp.nextChunkIndex >= 0) {
    base.nextChunkIndex = cp.nextChunkIndex;
  }
  base.platforms = cp.platforms.map((p) => ({ ...p, dx: 0, dy: 0 }));
  base.obstacles = cp.obstacles.map((o) => ({ ...o }));
  base.coins = cp.coins.map((c) => ({ ...c }));
  base.enemies = cp.enemies.map((e) => ({ ...e }));
  base.powerUps = Array.isArray(cp.powerUps) ? cp.powerUps.map((pu) => ({ ...pu })) : [];
  base.giftBoxes = Array.isArray(cp.giftBoxes) ? cp.giftBoxes.map((gb) => ({ ...gb })) : [];

  base.player.x = cp.playerX;
  base.player.y = cp.playerY;
  base.player.safeX = cp.safeX;
  base.player.safeY = cp.safeY;
  base.player.lives = clamp(cp.lives, 1, base.player.maxLives);
  base.player.invulnTimer = 1.4;
  base.player.vx = 0;
  base.player.vy = 0;
  base.player.onGround = false;
  base.player.standingPlatformId = null;

  ensureAdventureChunksAhead(base);
  return base;
}

export function exportAdventureCheckpoint(
  state: AdventureGameState
): AdventureCheckpoint {
  const minX = state.cameraX - 180;
  const maxX = state.generatedUntilX + 60;
  return {
    score: 0,
    coinsCollected: 0,
    distanceMeters: 0,
    difficultyLevel: state.difficultyLevel,
    lives: Math.max(1, state.player.lives),
    playerX: Math.round(state.player.x),
    playerY: Math.round(state.player.y),
    safeX: Math.round(state.player.safeX),
    safeY: Math.round(state.player.safeY),
    cameraX: Math.round(state.cameraX),
    generatedUntilX: Math.round(state.generatedUntilX),
    platforms: state.platforms
      .filter((p) => p.x + p.width >= minX && p.x <= maxX)
      .map((p) => ({ ...p })),
    obstacles: state.obstacles
      .filter((o) => o.x + o.width >= minX && o.x <= maxX)
      .map((o) => ({ ...o })),
    coins: state.coins
      .filter((c) => !c.collected && c.x >= minX && c.x <= maxX)
      .map((c) => ({ ...c })),
    enemies: state.enemies
      .filter((e) => !e.defeated && e.x + e.width >= minX && e.x <= maxX)
      .map((e) => ({ ...e })),
    powerUps: state.powerUps
      .filter((pu) => !pu.collected && pu.x + pu.radius >= minX && pu.x <= maxX)
      .map((pu) => ({ ...pu })),
    giftBoxes: state.giftBoxes
      .filter((gb) => !gb.opened && gb.x + gb.width >= minX && gb.x <= maxX)
      .map((gb) => ({ ...gb })),
    nextChunkIndex: state.nextChunkIndex,
  };
}

export interface StepAdventureHooks {
  onCoinCollect?: (isGolden?: boolean) => void;
  onJump?: () => void;
  onDoubleJump?: () => void;
  onBounce?: () => void;
  onStomp?: () => void;
  onHurt?: () => void;
  onPowerUp?: (type: PowerUpType) => void;
  onGiftReward?: () => void;
  onCelebration?: () => void;
  onCheckpointMilestone?: (state: AdventureGameState) => void;
  onGameOver?: () => void;
}

function spawnParticles(
  list: Particle[],
  x: number,
  y: number,
  count: number,
  colors: string[],
  shape: Particle['shape'],
  speedRange: [number, number],
  life = 0.5
): void {
  for (let i = 0; i < count; i++) {
    const angle = (Math.PI * 2 * i) / count + (Math.random() - 0.5) * 0.5;
    const speed = speedRange[0] + Math.random() * (speedRange[1] - speedRange[0]);
    list.push({
      x,
      y,
      vx: Math.cos(angle) * speed,
      vy: Math.sin(angle) * speed - 35,
      size: shape === 'ring' ? 6 : 2.5 + Math.random() * 2.5,
      color: colors[i % colors.length],
      alpha: 1,
      life,
      maxLife: life,
      shape,
      rotation: Math.random() * Math.PI * 2,
      vr: (Math.random() - 0.5) * 10,
    });
  }
}

function unlockAchievement(
  state: AdventureGameState,
  id: string,
  label: string,
  emoji: string,
  hooks?: StepAdventureHooks
): void {
  if (state.achievements.some((a) => a.id === id)) return;
  state.achievements.push({ id, label, emoji });
  state.encouragementMessage = `${emoji} Badge: ${label}!`;
  state.encouragementTimer = 2.6;
  state.player.celebrateTimer = 1.1;
  hooks?.onCelebration?.();
  spawnParticles(
    state.particles,
    state.player.x + state.player.width / 2,
    state.player.y,
    14,
    ['#fde047', '#38bdf8', '#f472b6', '#4ade80'],
    'confetti',
    [55, 135],
    0.85
  );
}

function checkAchievements(state: AdventureGameState, hooks?: StepAdventureHooks): void {
  if (state.coinsCollected >= 10) {
    unlockAchievement(state, 'coin_collector', 'Coin Collector', '🪙', hooks);
  }
  if (state.doubleJumpCount >= 3) {
    unlockAchievement(state, 'sky_hopper', 'Sky Hopper', '🦘', hooks);
  }
  if (state.powerUpsCollected >= 2) {
    unlockAchievement(state, 'power_explorer', 'Power Explorer', '⚡', hooks);
  }
  if (state.giftsOpened >= 1) {
    unlockAchievement(state, 'gift_opener', 'Surprise Finder', '🎁', hooks);
  }
  if (state.visitedThemes.length >= 2) {
    unlockAchievement(state, 'world_traveler', 'World Traveler', '🌈', hooks);
  }
}

export function activatePowerUp(
  state: AdventureGameState,
  type: PowerUpType,
  x: number,
  y: number,
  hooks?: StepAdventureHooks
): void {
  state.powerUpsCollected += 1;
  state.score += 20;
  state.player.celebrateTimer = 0.7;
  hooks?.onPowerUp?.(type);

  const labelMap: Record<PowerUpType, { text: string; color: string }> = {
    speed: { text: '⚡ Speed Boost!', color: '#0284c7' },
    super_jump: { text: '🚀 Super Jump!', color: '#db2777' },
    shield: { text: '🛡️ Protective Shield!', color: '#0d9488' },
    magnet: { text: '🧲 Coin Magnet!', color: '#2563eb' },
    golden_coin: { text: '🌟 Golden Bonus +50!', color: '#d97706' },
  };

  if (type === 'golden_coin') {
    state.score += 50;
    state.coinsCollected += 1;
  } else {
    state.activePowerUps[type] = POWERUP_DURATIONS[type];
  }

  const info = labelMap[type];
  state.encouragementMessage = info.text;
  state.encouragementTimer = 2.2;

  spawnParticles(
    state.particles,
    x,
    y,
    12,
    ['#38bdf8', '#f472b6', '#fde047', '#4ade80'],
    'star',
    [50, 125],
    0.55
  );
  state.particles.push({
    x,
    y,
    vx: 0,
    vy: 0,
    size: 8,
    color: info.color,
    alpha: 1,
    life: 0.35,
    maxLife: 0.35,
    shape: 'ring',
    rotation: 0,
    vr: 0,
  });
  state.floatingTexts.push({
    x,
    y: y - 10,
    vy: -32,
    text: info.text,
    color: info.color,
    life: 1.0,
    maxLife: 1.0,
  });
}

function triggerGiftReward(
  state: AdventureGameState,
  box: GiftBox,
  hooks?: StepAdventureHooks,
  rng: () => number = Math.random
): void {
  state.giftsOpened += 1;
  state.player.surprisedTimer = 0.55;
  state.player.celebrateTimer = 0.9;
  hooks?.onGiftReward?.();

  const cx = box.x + box.width / 2;
  const cy = box.y + box.height / 2;
  const roll = rng();

  if (roll < 0.45) {
    // Grant a random timed power-up!
    const chosen = TIMED_POWERUP_TYPES[Math.floor(rng() * TIMED_POWERUP_TYPES.length)];
    activatePowerUp(state, chosen, cx, cy, hooks);
  } else if (roll < 0.78) {
    // Bonus golden coin shower!
    state.score += 40;
    for (let i = 0; i < 4; i++) {
      state.coins.push({
        id: `${box.id}-gc-${i}`,
        x: cx - 36 + i * 24,
        y: cy - 28 - (i % 2) * 14,
        baseY: cy - 28 - (i % 2) * 14,
        radius: 8.5,
        collected: false,
        bobPhase: i * 0.5,
        spinPhase: i * 0.4,
        value: 30,
        kind: 'golden',
      });
    }
    state.encouragementMessage = '🎁 Surprise Coin Shower!';
    state.encouragementTimer = 2.4;
    state.floatingTexts.push({
      x: cx,
      y: cy - 12,
      vy: -30,
      text: '🎁 Coin Shower! +40',
      color: '#d97706',
      life: 1.0,
      maxLife: 1.0,
    });
  } else {
    // Surprise Mega Bonus!
    state.score += 75;
    state.encouragementMessage = '🎁 Surprise Bonus +75!';
    state.encouragementTimer = 2.4;
    state.floatingTexts.push({
      x: cx,
      y: cy - 12,
      vy: -30,
      text: '🎁 Surprise +75!',
      color: '#7c3aed',
      life: 1.0,
      maxLife: 1.0,
    });
  }

  spawnParticles(
    state.particles,
    cx,
    cy,
    18,
    ['#f472b6', '#fde047', '#38bdf8', '#4ade80', '#a78bfa'],
    'confetti',
    [60, 150],
    0.75
  );
}

export function stepAdventureState(
  state: AdventureGameState,
  input: InputState,
  rawDt: number,
  hooks?: StepAdventureHooks,
  rng: () => number = Math.random
): void {
  if (state.status !== 'playing') return;

  const dt = clamp(rawDt, 0, 0.05);
  state.elapsedPlayTime += dt;
  state.timeLeft = Math.max(0, state.timeLeft - dt);

  // Tick active power-up durations (never affects session expiry!)
  for (const key of TIMED_POWERUP_TYPES) {
    if (state.activePowerUps[key] > 0) {
      state.activePowerUps[key] = Math.max(0, state.activePowerUps[key] - dt);
    }
  }

  if (state.themeTransition < 1) {
    state.themeTransition = Math.min(1, state.themeTransition + dt * 1.1);
  }

  if (state.encouragementTimer > 0) {
    state.encouragementTimer = Math.max(0, state.encouragementTimer - dt);
    if (state.encouragementTimer === 0) {
      state.encouragementMessage = null;
    }
  }

  if (state.comboTimer > 0) {
    state.comboTimer = Math.max(0, state.comboTimer - dt);
    if (state.comboTimer === 0) state.comboCount = 0;
  }

  if (state.cameraShake > 0) {
    state.cameraShake = Math.max(0, state.cameraShake - dt * 18);
  }

  if (state.timeLeft <= 0) {
    state.status = 'timeout';
    state.finishReason = 'timeout';
    state.player.mood = 'goodbye';
    state.player.animState = 'goodbye';
    hooks?.onCelebration?.();
    hooks?.onGameOver?.();
    return;
  }

  // Endless procedural terrain generation
  ensureAdventureChunksAhead(state, rng);

  // Update moving platforms, moving obstacles, and enemies
  updateMovingPlatforms(state.platforms, dt, state.elapsedPlayTime);
  updateMovingObstacles(state.obstacles, state.elapsedPlayTime);
  stepEnemies(state.enemies, dt, state.elapsedPlayTime);

  // Player physics with active power-up modifiers
  const physEvents = stepPlayerPhysics(
    state.player,
    input,
    state.platforms,
    state.obstacles,
    state.levelWidth,
    dt,
    {
      speedBoostActive: state.activePowerUps.speed > 0,
      superJumpActive: state.activePowerUps.super_jump > 0,
    }
  );

  if (physEvents.jumped) {
    hooks?.onJump?.();
    spawnParticles(
      state.particles,
      state.player.x + state.player.width / 2,
      state.player.y + state.player.height,
      5,
      ['#e2e8f0', '#ffffff', '#bae6fd'],
      'circle',
      [25, 65],
      0.32
    );
  }
  if (physEvents.doubleJumped) {
    state.doubleJumpCount += 1;
    hooks?.onDoubleJump?.();
    spawnParticles(
      state.particles,
      state.player.x + state.player.width / 2,
      state.player.y + state.player.height,
      9,
      ['#f472b6', '#38bdf8', '#fde047'],
      'star',
      [35, 95],
      0.42
    );
  }
  if (physEvents.bounced) {
    hooks?.onBounce?.();
    state.player.surprisedTimer = 0.35;
    spawnParticles(
      state.particles,
      state.player.x + state.player.width / 2,
      state.player.y + state.player.height,
      8,
      ['#f472b6', '#fb7185', '#fde047'],
      'star',
      [45, 110],
      0.42
    );
  }
  if (physEvents.landed) {
    spawnParticles(
      state.particles,
      state.player.x + state.player.width / 2,
      state.player.y + state.player.height,
      4,
      ['#cbd5e1', '#f1f5f9'],
      'circle',
      [20, 50],
      0.24
    );
  }

  // Speed Boost trailing sparks
  if (state.activePowerUps.speed > 0 && Math.abs(state.player.vx) > 150 && Math.random() < 0.35) {
    state.particles.push({
      x: state.player.x + (state.player.facing > 0 ? 0 : state.player.width),
      y: state.player.y + state.player.height * 0.7,
      vx: -state.player.facing * 45,
      vy: -10,
      size: 2.5,
      color: '#38bdf8',
      alpha: 0.9,
      life: 0.25,
      maxLife: 0.25,
      shape: 'circle',
      rotation: 0,
      vr: 0,
    });
  }

  // Distance, gradual difficulty & environment transitions
  const currentMeters = Math.max(0, Math.floor((state.player.x - 42) / 16));
  if (currentMeters > state.distanceMeters) {
    const gained = currentMeters - state.distanceMeters;
    state.distanceMeters = currentMeters;
    state.score += gained;
    state.difficultyLevel = 1 + Math.floor(state.distanceMeters / 110);

    if (state.distanceMeters >= state.nextThemeDistanceMeters) {
      state.previousTheme = state.currentTheme;
      state.currentTheme = pickRandomEnvironment(state.currentTheme, rng);
      state.themeTransition = 0;
      state.nextThemeDistanceMeters += THEME_INTERVAL_METERS;
      if (!state.visitedThemes.includes(state.currentTheme)) {
        state.visitedThemes.push(state.currentTheme);
      }
      const envMeta = ENVIRONMENT_LABELS[state.currentTheme];
      state.encouragementMessage = `${envMeta.emoji} ${envMeta.name}!`;
      state.encouragementTimer = 2.6;
    }
  }

  // Checkpoint milestone check
  if (state.distanceMeters >= state.lastCheckpointMeters + CHECKPOINT_INTERVAL_METERS) {
    state.lastCheckpointMeters = state.distanceMeters;
    const cheer = ENCOURAGEMENTS[state.nextChunkIndex % ENCOURAGEMENTS.length];
    state.encouragementMessage = cheer;
    state.encouragementTimer = 2.0;
    state.floatingTexts.push({
      x: state.player.x + state.player.width / 2,
      y: state.player.y - 14,
      vy: -24,
      text: `Checkpoint ${state.distanceMeters}m!`,
      color: '#10b981',
      life: 1.0,
      maxLife: 1.0,
    });
    hooks?.onCheckpointMilestone?.(state);
  }

  // Coins (with Coin Magnet attraction)
  const pickedCoins = checkCoinPickups(
    state.player,
    state.coins,
    dt,
    state.elapsedPlayTime,
    state.activePowerUps.magnet > 0
  );
  if (pickedCoins.length > 0) {
    for (const coin of pickedCoins) {
      const isGolden = coin.kind === 'golden';
      hooks?.onCoinCollect?.(isGolden);
      state.coinsCollected += 1;
      state.comboCount += 1;
      state.comboTimer = 1.8;
      if (isGolden) {
        state.player.celebrateTimer = 0.5;
      }
      const comboBonus = state.comboCount >= 3 ? 5 : 0;
      const points = coin.value + comboBonus;
      state.score += points;

      spawnParticles(
        state.particles,
        coin.x,
        coin.y,
        isGolden ? 14 : 9,
        isGolden ? ['#fde047', '#f59e0b', '#ffffff', '#f472b6'] : ['#fde047', '#f59e0b', '#ffffff', '#38bdf8'],
        'star',
        [45, 120],
        0.5
      );
      state.particles.push({
        x: coin.x,
        y: coin.y,
        vx: 0,
        vy: 0,
        size: 6,
        color: '#fde047',
        alpha: 1,
        life: 0.3,
        maxLife: 0.3,
        shape: 'ring',
        rotation: 0,
        vr: 0,
      });

      state.floatingTexts.push({
        x: coin.x,
        y: coin.y - 6,
        vy: -36,
        text: isGolden ? `+${points}★` : comboBonus > 0 ? `+${points}!` : `+${points}`,
        color: isGolden ? '#d97706' : comboBonus > 0 ? '#f59e0b' : '#eab308',
        life: 0.78,
        maxLife: 0.78,
      });
    }
  }

  // Power-Up pickups
  const pickedPowerUps = checkPowerUpPickups(state.player, state.powerUps, state.elapsedPlayTime);
  for (const pu of pickedPowerUps) {
    activatePowerUp(state, pu.type, pu.x, pu.y, hooks);
  }

  // Gift Boxes
  const openedGifts = checkGiftBoxPickups(state.player, state.giftBoxes, state.elapsedPlayTime);
  for (const box of openedGifts) {
    triggerGiftReward(state, box, hooks, rng);
  }

  // Friendly stress-relief pit respawn (automatic respawn after falling, never harsh!)
  if (state.player.y > VIRTUAL_HEIGHT + 24) {
    state.player.lives -= 1;
    state.cameraShake = 4;
    state.player.surprisedTimer = 0.65;
    hooks?.onBounce?.();

    const restored = state.player.lives <= 0;
    if (restored) {
      state.player.lives = state.player.maxLives;
    }

    state.player.x = state.player.safeX;
    state.player.y = state.player.safeY - 12;
    state.player.vx = 0;
    state.player.vy = -120;
    state.player.jumpsRemaining = state.player.maxJumps;
    state.player.invulnTimer = 1.6;
    state.player.hurtTimer = 0.35;
    state.encouragementMessage = restored ? 'Second wind! Keep going! 💙' : 'Whoops! Back up! ✨';
    state.encouragementTimer = 2.0;

    spawnParticles(
      state.particles,
      state.player.x + state.player.width / 2,
      state.player.y + state.player.height,
      10,
      ['#bae6fd', '#38bdf8', '#ffffff'],
      'circle',
      [35, 85],
      0.45
    );
    state.floatingTexts.push({
      x: state.player.x + state.player.width / 2,
      y: state.player.y - 8,
      vy: -28,
      text: restored ? 'Second Wind! ♥♥♥' : 'Bounced back!',
      color: '#0284c7',
      life: 0.95,
      maxLife: 0.95,
    });
  }

  // Check hazards & enemies (Shield absorbs hit safely; otherwise friendly knockback + Second Wind)
  const hazardRes = checkHazardAndEnemyCollisions(
    state.player,
    state.obstacles,
    state.enemies,
    physEvents.preLandingVy
  );
  if (hazardRes.stompedEnemy) {
    hooks?.onStomp?.();
    state.score += 25;
    state.player.celebrateTimer = 0.45;
    const e = hazardRes.stompedEnemy;
    spawnParticles(
      state.particles,
      e.x + e.width / 2,
      e.y + e.height / 2,
      10,
      ['#a855f7', '#fb923c', '#fde047'],
      'star',
      [50, 120],
      0.45
    );
    state.floatingTexts.push({
      x: e.x + e.width / 2,
      y: e.y - 4,
      vy: -36,
      text: '+25 Boing!',
      color: '#8b5cf6',
      life: 0.8,
      maxLife: 0.8,
    });
  } else if (hazardRes.hitEnemy || hazardRes.hitHazard) {
    if (state.activePowerUps.shield > 0) {
      // Protective Shield absorbs collision cleanly!
      if (hazardRes.hitEnemy) {
        hazardRes.hitEnemy.defeated = true;
        hazardRes.hitEnemy.squashTimer = 0.45;
      }
      state.score += 15;
      state.player.invulnTimer = 0.8;
      state.player.celebrateTimer = 0.5;
      hooks?.onBounce?.();
      spawnParticles(
        state.particles,
        state.player.x + state.player.width / 2,
        state.player.y + state.player.height / 2,
        10,
        ['#2dd4bf', '#38bdf8', '#ffffff'],
        'star',
        [45, 110],
        0.45
      );
      state.floatingTexts.push({
        x: state.player.x + state.player.width / 2,
        y: state.player.y - 8,
        vy: -30,
        text: 'Shielded! +15',
        color: '#0d9488',
        life: 0.85,
        maxLife: 0.85,
      });
    } else {
      state.player.lives -= 1;
      state.player.invulnTimer = 1.6;
      state.player.hurtTimer = 0.45;
      state.player.surprisedTimer = 0.55;
      state.player.vy = -210;
      state.player.vx = -state.player.facing * 100;
      state.cameraShake = 4;
      hooks?.onHurt?.();

      const restored = state.player.lives <= 0;
      if (restored) {
        state.player.lives = state.player.maxLives;
        state.encouragementMessage = 'Fresh energy! Keep smiling! 😊';
        state.encouragementTimer = 2.2;
      }

      spawnParticles(
        state.particles,
        state.player.x + state.player.width / 2,
        state.player.y + state.player.height / 2,
        8,
        ['#fb7185', '#fde047', '#bae6fd'],
        'circle',
        [35, 95],
        0.4
      );
      state.floatingTexts.push({
        x: state.player.x + state.player.width / 2,
        y: state.player.y - 8,
        vy: -30,
        text: restored ? 'Refreshed! ♥♥♥' : 'Boop!',
        color: restored ? '#0284c7' : '#f97316',
        life: 0.85,
        maxLife: 0.85,
      });
    }
  }

  // Check unlockable feel-good achievements
  checkAchievements(state, hooks);

  // Update character animation state & mood cleanly
  if (state.player.hurtTimer > 0 || state.player.surprisedTimer > 0) {
    state.player.mood = 'surprised';
    state.player.animState = 'surprised';
  } else if (state.player.celebrateTimer > 0) {
    state.player.mood = 'celebrating';
    state.player.animState = 'celebrating';
  } else if (!state.player.onGround && state.player.didDoubleJump && state.player.vy < 40) {
    state.player.mood = 'excited';
    state.player.animState = 'double_jumping';
  } else if (!state.player.onGround && state.player.vy < -20) {
    state.player.mood = 'excited';
    state.player.animState = 'jumping';
  } else if (!state.player.onGround && state.player.vy >= 40) {
    state.player.mood = 'surprised';
    state.player.animState = 'falling';
  } else if (Math.abs(state.player.vx) > 20) {
    state.player.mood = 'determined';
    state.player.animState = 'running';
  } else {
    state.player.mood = 'happy';
    state.player.animState = 'idle';
  }

  // Smooth camera follow
  const targetCamX = clamp(
    state.player.x - VIRTUAL_WIDTH * 0.36,
    0,
    Math.max(0, state.levelWidth - VIRTUAL_WIDTH)
  );
  state.cameraX += (targetCamX - state.cameraX) * (1 - Math.exp(-8.5 * dt));

  // Update particles & floating texts
  for (let i = state.particles.length - 1; i >= 0; i--) {
    const p = state.particles[i];
    p.life -= dt;
    if (p.life <= 0) {
      state.particles.splice(i, 1);
      continue;
    }
    if (p.shape === 'ring') {
      p.size += dt * 45;
    } else {
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      p.vy += 220 * dt;
      p.rotation += p.vr * dt;
    }
    p.alpha = clamp(p.life / p.maxLife, 0, 1);
  }

  for (let i = state.floatingTexts.length - 1; i >= 0; i--) {
    const ft = state.floatingTexts[i];
    ft.life -= dt;
    if (ft.life <= 0) {
      state.floatingTexts.splice(i, 1);
      continue;
    }
    ft.y += ft.vy * dt;
  }

  if (state.particles.length > 160) {
    state.particles.splice(0, state.particles.length - 160);
  }
  if (state.floatingTexts.length > 24) {
    state.floatingTexts.splice(0, state.floatingTexts.length - 24);
  }
}

export class AdventureSoundFX {
  private ctx: AudioContext | null = null;
  private musicTimer: number | null = null;
  private musicStep = 0;
  public muted = false;
  public musicEnabled = false;

  private ensureContext(): AudioContext | null {
    if (this.muted || typeof window === 'undefined') return null;
    try {
      if (!this.ctx) {
        const AudioCtx =
          window.AudioContext ||
          (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
        if (!AudioCtx) return null;
        this.ctx = new AudioCtx();
      }
      if (this.ctx.state === 'suspended') {
        void this.ctx.resume().catch(() => {});
      }
      return this.ctx;
    } catch {
      return null;
    }
  }

  private tone(
    freq: number,
    endFreq: number,
    duration: number,
    type: OscillatorType,
    volume = 0.06,
    delay = 0
  ): void {
    const ctx = this.ensureContext();
    if (!ctx) return;
    try {
      const now = ctx.currentTime + delay;
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = type;
      osc.frequency.setValueAtTime(freq, now);
      osc.frequency.exponentialRampToValueAtTime(Math.max(40, endFreq), now + duration);
      gain.gain.setValueAtTime(volume, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + duration);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now);
      osc.stop(now + duration + 0.01);
    } catch {}
  }

  setMusicEnabled(enabled: boolean): void {
    this.musicEnabled = enabled;
    if (enabled && !this.muted) {
      this.startMusic();
    } else {
      this.stopMusic();
    }
  }

  setMuted(muted: boolean): void {
    this.muted = muted;
    if (muted) {
      this.stopMusic();
    } else if (this.musicEnabled) {
      this.startMusic();
    }
  }

  startMusic(): void {
    if (typeof window === 'undefined' || this.musicTimer !== null || this.muted || !this.musicEnabled) {
      return;
    }
    const notes = [261.6, 329.6, 392.0, 523.3, 392.0, 329.6, 293.7, 349.2];
    this.musicTimer = window.setInterval(() => {
      if (this.muted || !this.musicEnabled) return;
      const freq = notes[this.musicStep % notes.length];
      this.musicStep += 1;
      this.tone(freq, freq * 1.01, 0.24, 'sine', 0.018);
    }, 340);
  }

  stopMusic(): void {
    if (typeof window !== 'undefined' && this.musicTimer !== null) {
      window.clearInterval(this.musicTimer);
      this.musicTimer = null;
    }
  }

  playCoin(isGolden = false): void {
    if (isGolden) {
      this.tone(880, 1320, 0.1, 'triangle', 0.07, 0);
      this.tone(1320, 1760, 0.15, 'sine', 0.07, 0.07);
    } else {
      this.tone(740, 1180, 0.08, 'sine', 0.06, 0);
      this.tone(1180, 1560, 0.1, 'triangle', 0.05, 0.05);
    }
  }

  playJump(): void {
    this.tone(240, 480, 0.1, 'sine', 0.05);
  }

  playDoubleJump(): void {
    this.tone(360, 720, 0.12, 'triangle', 0.055);
  }

  playBounce(): void {
    this.tone(220, 740, 0.16, 'triangle', 0.06);
  }

  playStomp(): void {
    this.tone(340, 620, 0.11, 'triangle', 0.06);
  }

  playPowerUp(): void {
    this.tone(440, 660, 0.09, 'sine', 0.06, 0);
    this.tone(660, 990, 0.12, 'triangle', 0.06, 0.07);
    this.tone(990, 1320, 0.16, 'sine', 0.06, 0.14);
  }

  playGiftReward(): void {
    this.tone(523, 659, 0.09, 'triangle', 0.06, 0);
    this.tone(659, 784, 0.09, 'triangle', 0.06, 0.08);
    this.tone(784, 1046, 0.16, 'sine', 0.07, 0.16);
  }

  playCelebration(): void {
    this.tone(523, 523, 0.09, 'triangle', 0.06, 0);
    this.tone(659, 659, 0.09, 'triangle', 0.06, 0.08);
    this.tone(784, 784, 0.1, 'triangle', 0.06, 0.16);
    this.tone(1046, 1046, 0.2, 'sine', 0.07, 0.24);
  }

  playHurt(): void {
    this.tone(240, 140, 0.14, 'sine', 0.05);
  }

  playCheckpoint(): void {
    this.tone(523, 659, 0.08, 'triangle', 0.055, 0);
    this.tone(659, 784, 0.12, 'sine', 0.055, 0.07);
  }

  dispose(): void {
    this.stopMusic();
    try {
      if (this.ctx && this.ctx.state !== 'closed') {
        void this.ctx.close().catch(() => {});
      }
    } catch {}
    this.ctx = null;
  }
}
