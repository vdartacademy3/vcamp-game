export const VIRTUAL_WIDTH = 480;
export const VIRTUAL_HEIGHT = 270;
export const GAME_DURATION_SECONDS = 60;

export type GameStatus = 'welcome' | 'playing' | 'paused' | 'won' | 'lost' | 'timeout';

export type FinishReason = 'timeout' | 'hazard' | 'enemy' | 'fall' | 'session_limit';

export type CharacterMood =
  | 'happy'
  | 'excited'
  | 'determined'
  | 'surprised'
  | 'dizzy'
  | 'celebrating'
  | 'goodbye';

export type CharacterAnimState =
  | 'idle'
  | 'running'
  | 'jumping'
  | 'double_jumping'
  | 'falling'
  | 'surprised'
  | 'celebrating'
  | 'goodbye';

export type EnvironmentTheme =
  | 'green_hills'
  | 'candy_world'
  | 'sunset_world'
  | 'cloud_world'
  | 'rainbow_world';

export type PowerUpType = 'speed' | 'super_jump' | 'shield' | 'magnet' | 'golden_coin';
export type TimedPowerUpType = 'speed' | 'super_jump' | 'shield' | 'magnet';

export interface PowerUpItem {
  id: string;
  type: PowerUpType;
  x: number;
  y: number;
  baseY: number;
  radius: number;
  collected: boolean;
  bobPhase: number;
}

export interface GiftBox {
  id: string;
  x: number;
  y: number;
  baseY: number;
  width: number;
  height: number;
  opened: boolean;
  bobPhase: number;
}

export type PlatformType = 'ground' | 'stone' | 'wood' | 'bounce' | 'moving';

export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface Platform extends Rect {
  id: string;
  type: PlatformType;
  baseX: number;
  baseY: number;
  moveAxis?: 'x' | 'y';
  moveRange?: number;
  moveSpeed?: number;
  movePhase?: number;
  dx: number;
  dy: number;
  bounceTimer?: number;
}

export type ObstacleType = 'crate' | 'boulder' | 'spike' | 'moving_bumper';

export interface Obstacle extends Rect {
  id: string;
  type: ObstacleType;
  dangerous: boolean;
  baseX?: number;
  baseY?: number;
  moveAxis?: 'x' | 'y';
  moveRange?: number;
  moveSpeed?: number;
  movePhase?: number;
}

export interface Coin {
  id: string;
  x: number;
  y: number;
  baseY: number;
  radius: number;
  collected: boolean;
  bobPhase: number;
  spinPhase: number;
  value: number;
  kind?: 'normal' | 'golden';
}

export type EnemyType = 'hopper' | 'roller' | 'buzzer';

export interface Enemy extends Rect {
  id: string;
  type: EnemyType;
  minX: number;
  maxX: number;
  baseY: number;
  vx: number;
  vy: number;
  direction: 1 | -1;
  animTimer: number;
  defeated: boolean;
  squashTimer: number;
}

export type ParticleShape = 'circle' | 'star' | 'confetti' | 'ring';

export interface Particle {
  x: number;
  y: number;
  vx: number;
  vy: number;
  size: number;
  color: string;
  alpha: number;
  life: number;
  maxLife: number;
  shape: ParticleShape;
  rotation: number;
  vr: number;
}

export interface FloatingText {
  x: number;
  y: number;
  vy: number;
  text: string;
  color: string;
  life: number;
  maxLife: number;
}

export interface PlayerState extends Rect {
  vx: number;
  vy: number;
  facing: 1 | -1;
  onGround: boolean;
  coyoteTimer: number;
  jumpBufferTimer: number;
  jumpsRemaining: number;
  maxJumps: number;
  didDoubleJump: boolean;
  spinAngle: number;
  scaleX: number;
  scaleY: number;
  walkCycle: number;
  blinkTimer: number;
  mood: CharacterMood;
  animState: CharacterAnimState;
  celebrateTimer: number;
  surprisedTimer: number;
  invulnTimer: number;
  hurtTimer: number;
  lives: number;
  maxLives: number;
  standingPlatformId: string | null;
  safeX: number;
  safeY: number;
  scarfWave: number;
}

export interface FinishFlag extends Rect {
  poleHeight: number;
  reached: boolean;
  wavePhase: number;
}

export interface InputState {
  left: boolean;
  right: boolean;
  jump: boolean;
  jumpJustPressed: boolean;
}

export interface AchievementBadge {
  id: string;
  label: string;
  emoji: string;
}

export interface GameSummary {
  status: GameStatus;
  finishReason: FinishReason | null;
  score: number;
  coinsCollected: number;
  distanceMeters: number;
  difficultyLevel: number;
  timeLeft: number;
  elapsedPlayTime: number;
  achievements?: AchievementBadge[];
}

export interface AdventureGameState {
  mode: 'endless';
  status: GameStatus;
  finishReason: FinishReason | null;
  score: number;
  coinsCollected: number;
  totalCoins: number;
  distanceMeters: number;
  difficultyLevel: number;
  lastCheckpointMeters: number;
  generatedUntilX: number;
  nextChunkIndex: number;
  timeLeft: number;
  elapsedPlayTime: number;
  levelWidth: number;
  cameraX: number;
  cameraShake: number;
  currentTheme: EnvironmentTheme;
  previousTheme: EnvironmentTheme;
  themeTransition: number;
  nextThemeDistanceMeters: number;
  visitedThemes: EnvironmentTheme[];
  activePowerUps: Record<TimedPowerUpType, number>;
  powerUpsCollected: number;
  giftsOpened: number;
  doubleJumpCount: number;
  achievements: AchievementBadge[];
  encouragementMessage: string | null;
  encouragementTimer: number;
  player: PlayerState;
  platforms: Platform[];
  obstacles: Obstacle[];
  coins: Coin[];
  powerUps: PowerUpItem[];
  giftBoxes: GiftBox[];
  enemies: Enemy[];
  particles: Particle[];
  floatingTexts: FloatingText[];
  finishFlag: FinishFlag | null;
  comboCount: number;
  comboTimer: number;
}

export interface PhysicsStepEvents {
  jumped: boolean;
  doubleJumped: boolean;
  landed: boolean;
  bounced: boolean;
  preLandingVy: number;
}
