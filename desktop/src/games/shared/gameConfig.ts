/**
 * Centralized timing configuration for VCamp hourly stress-relief break scheduler & session limit.
 *
 * Production defaults (Requirement #10):
 *  - Reminder interval: 60 minutes (3,600,000 ms)
 *  - Game session duration: 60 seconds (60,000 ms)
 *
 * Temporary TEST MODE (when TEST_MODE is enabled via env var or development config):
 *  - Reminder interval: 30 seconds (30,000 ms)
 *  - Game session duration: 10 seconds (10,000 ms)
 */

export const PROD_REMINDER_INTERVAL_MS = 60 * 60 * 1000;
export const PROD_GAME_SESSION_MAX_SECONDS = 60;
export const PROD_GAME_SESSION_MAX_MS = PROD_GAME_SESSION_MAX_SECONDS * 1000;

export const TEST_REMINDER_INTERVAL_MS = 30 * 1000;
export const TEST_GAME_SESSION_MAX_SECONDS = 10;
export const TEST_GAME_SESSION_MAX_MS = TEST_GAME_SESSION_MAX_SECONDS * 1000;

function parseBoolFlag(val: unknown): boolean | null {
  if (typeof val === 'boolean') return val;
  if (typeof val === 'string') {
    const normalized = val.trim().toLowerCase();
    if (normalized === 'true' || normalized === '1' || normalized === 'yes') return true;
    if (normalized === 'false' || normalized === '0' || normalized === 'no') return false;
  }
  return null;
}

/**
 * Resolves whether temporary TEST_MODE is active.
 * Checks runtime override, Electron env arg (`VCAMP_GAME_TEST_MODE` / `TEST_MODE`),
 * and Vite development configuration (`VITE_GAME_TEST_MODE`), defaulting to `false` in production.
 */
export function isGameTestMode(): boolean {
  const g = globalThis as Record<string, unknown>;
  const runtimeOverride = parseBoolFlag(g.__VCAMP_GAME_TEST_MODE__);
  if (runtimeOverride !== null) return runtimeOverride;

  if (typeof window !== 'undefined' && typeof window.vcampDesktop?.gameTestMode === 'boolean') {
    return window.vcampDesktop.gameTestMode;
  }

  try {
    const envObj = (import.meta as unknown as { env?: Record<string, unknown> })?.env;
    const viteFlag = parseBoolFlag(envObj?.VITE_GAME_TEST_MODE);
    if (viteFlag !== null) return viteFlag;
  } catch {}

  return false;
}

export interface GameTimingConfig {
  testMode: boolean;
  reminderIntervalMs: number;
  reminderIntervalSeconds: number;
  sessionMaxSeconds: number;
  sessionMaxMs: number;
  autoCloseDelaySeconds: number;
}

export function getGameTimingConfig(): GameTimingConfig {
  const testMode = isGameTestMode();
  return testMode
    ? {
        testMode: true,
        reminderIntervalMs: TEST_REMINDER_INTERVAL_MS,
        reminderIntervalSeconds: TEST_REMINDER_INTERVAL_MS / 1000,
        sessionMaxSeconds: TEST_GAME_SESSION_MAX_SECONDS,
        sessionMaxMs: TEST_GAME_SESSION_MAX_MS,
        autoCloseDelaySeconds: 2,
      }
    : {
        testMode: false,
        reminderIntervalMs: PROD_REMINDER_INTERVAL_MS,
        reminderIntervalSeconds: PROD_REMINDER_INTERVAL_MS / 1000,
        sessionMaxSeconds: PROD_GAME_SESSION_MAX_SECONDS,
        sessionMaxMs: PROD_GAME_SESSION_MAX_MS,
        autoCloseDelaySeconds: 4,
      };
}
