import type {
  Coin,
  Enemy,
  GiftBox,
  Obstacle,
  Platform,
  PowerUpItem,
} from '../adventure/adventureTypes';

/**
 * In-memory snapshot type used solely to preserve position during an active
 * 60-second break run (never persisted as scores, rankings, or HR telemetry).
 */
export interface AdventureCheckpoint {
  platforms: Platform[];
  obstacles: Obstacle[];
  coins: Coin[];
  enemies: Enemy[];
  powerUps?: PowerUpItem[];
  giftBoxes?: GiftBox[];
  playerX: number;
  playerY: number;
  safeX: number;
  safeY: number;
  cameraX: number;
  generatedUntilX: number;
  nextChunkIndex?: number;
  lives: number;
  difficultyLevel: number;
  coinsCollected: number;
  distanceMeters: number;
  score: number;
}

export function formatCountdownMMSS(totalSeconds: number): string {
  const clamped = Math.max(0, Math.ceil(totalSeconds));
  const mins = Math.floor(clamped / 60);
  const secs = clamped % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

export function formatHoursMinsSecs(totalSeconds: number): string {
  const clamped = Math.max(0, Math.ceil(totalSeconds));
  const hrs = Math.floor(clamped / 3600);
  const mins = Math.floor((clamped % 3600) / 60);
  const secs = clamped % 60;
  if (hrs > 0) {
    return `${hrs}h ${String(mins).padStart(2, '0')}m ${String(secs).padStart(2, '0')}s`;
  }
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}
