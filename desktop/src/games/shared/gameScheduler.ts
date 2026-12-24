import { invokeDesktopCommand, isDesktopApp } from '../../services/desktopBridge';
import { localDataService } from '../../services/localDataService';
import { apiClient } from '../../services/apiClient';
import {
  getGameTimingConfig,
  isGameTestMode,
  PROD_GAME_SESSION_MAX_MS,
  PROD_GAME_SESSION_MAX_SECONDS,
  PROD_REMINDER_INTERVAL_MS,
} from './gameConfig';

export const HOURLY_INTERVAL_MS = PROD_REMINDER_INTERVAL_MS; // Production default: 60 minutes
export const GAME_SESSION_MAX_SECONDS = PROD_GAME_SESSION_MAX_SECONDS; // Production default: 60 seconds
export const GAME_SESSION_MAX_MS = PROD_GAME_SESSION_MAX_MS;
export const HOURLY_BREAK_INVITE_TEXT =
  '🌟 Time for a quick break!\nTake a moment to relax and refresh your mind. Would you like to play a fun one-minute game?';

export type PersistentSessionStatus = 'idle' | 'invited' | 'active' | 'expired';

export interface PersistentGameScheduleState {
  version: 1;
  userId: string | number | null;
  lastReminderTimestamp: number | null;
  nextReminderTimestamp: number;
  lastScheduledPopupAt: number | null;
  nextScheduledPopupAt: number;
  lastHandledInvitationId: string | null;
  lastSessionStartAt: number | null;
  currentSessionExpiryAt: number | null;
  lastCompletedSessionAt: number | null;
  sessionStatus: PersistentSessionStatus;
  activeInviteId: string | null;
  activeInviteConsumed: boolean;
  activeSessionId: string | null;
  activeRunId: string | null;
  lastShownInviteId: string | null;
  lastObservedWallClockAt: number;
  pendingOfflineSync?: boolean;
}

interface BackendGameScheduleDTO {
  user_id: number;
  last_reminder_timestamp: number | null;
  next_reminder_timestamp: number;
  last_invitation_id: string | null;
  last_handled_invitation_id?: string | null;
  active_invite_consumed: boolean;
  last_shown_invite_id: string | null;
  last_session_start: number | null;
  last_session_expiry: number | null;
  last_session_status: PersistentSessionStatus;
  last_completed_session: number | null;
  active_session_id: string | null;
  active_run_id: string | null;
  last_observed_wall_clock: number;
  server_now_ms: number;
  test_mode?: boolean;
}

const SCHEDULER_KEY = 'game_scheduler_state';
const SCHEDULER_TEST_KEY = 'game_scheduler_state_test';

function logSchedulerEvent(event: string, details: Record<string, unknown>): void {
  const mode = isGameTestMode() ? 'TEST_MODE' : 'PROD';
  console.info(`[VCamp GameScheduler][${mode}] ${event}`, details);
}

function normalizeAccountScope(accountId: string | number | null | undefined): string | null {
  if (accountId === null || accountId === undefined) return null;
  const cleaned = String(accountId)
    .trim()
    .replace(/[^a-zA-Z0-9_-]/g, '_');
  return cleaned ? `u_${cleaned}` : null;
}

function getScopedSchedulerKey(accountKey: string | null): string {
  const baseKey = isGameTestMode() ? SCHEDULER_TEST_KEY : SCHEDULER_KEY;
  return accountKey ? `${baseKey}_${accountKey}` : baseKey;
}

function getStorageAccountKeyParam(accountKey: string | null): string | null {
  if (isGameTestMode()) {
    return accountKey ? `test_${accountKey}` : 'test';
  }
  return accountKey;
}

function getLocalStorageKey(accountKey: string | null): string {
  return `vcamp_store_${getScopedSchedulerKey(accountKey)}`;
}

function readLocalSync(accountKey: string | null): PersistentGameScheduleState | null {
  try {
    const raw = localStorage.getItem(getLocalStorageKey(accountKey));
    if (!raw) return null;
    return parseScheduleState(JSON.parse(raw));
  } catch {
    return null;
  }
}

function writeLocalSync(accountKey: string | null, state: PersistentGameScheduleState): boolean {
  try {
    localStorage.setItem(getLocalStorageKey(accountKey), JSON.stringify(state));
    return true;
  } catch {
    return false;
  }
}

export function parseScheduleState(raw: unknown): PersistentGameScheduleState | null {
  if (!raw || typeof raw !== 'object') return null;
  const { reminderIntervalMs } = getGameTimingConfig();
  const obj = raw as Partial<PersistentGameScheduleState>;
  const nextPopup =
    typeof obj.nextReminderTimestamp === 'number' && Number.isFinite(obj.nextReminderTimestamp)
      ? obj.nextReminderTimestamp
      : obj.nextScheduledPopupAt;
  if (typeof nextPopup !== 'number' || !Number.isFinite(nextPopup) || nextPopup <= 0) {
    return null;
  }

  const lastRem =
    typeof obj.lastReminderTimestamp === 'number' && Number.isFinite(obj.lastReminderTimestamp)
      ? obj.lastReminderTimestamp
      : typeof obj.lastScheduledPopupAt === 'number' && Number.isFinite(obj.lastScheduledPopupAt)
      ? obj.lastScheduledPopupAt
      : null;

  const validStatuses: PersistentSessionStatus[] = ['idle', 'invited', 'active', 'expired'];
  const status: PersistentSessionStatus = validStatuses.includes(obj.sessionStatus as PersistentSessionStatus)
    ? (obj.sessionStatus as PersistentSessionStatus)
    : 'idle';

  return {
    version: 1,
    userId: obj.userId ?? null,
    lastReminderTimestamp: lastRem,
    nextReminderTimestamp: nextPopup,
    lastScheduledPopupAt: lastRem,
    nextScheduledPopupAt: nextPopup,
    lastHandledInvitationId:
      typeof obj.lastHandledInvitationId === 'string' ? obj.lastHandledInvitationId : null,
    lastSessionStartAt:
      typeof obj.lastSessionStartAt === 'number' && Number.isFinite(obj.lastSessionStartAt)
        ? obj.lastSessionStartAt
        : null,
    currentSessionExpiryAt:
      typeof obj.currentSessionExpiryAt === 'number' && Number.isFinite(obj.currentSessionExpiryAt)
        ? obj.currentSessionExpiryAt
        : null,
    lastCompletedSessionAt:
      typeof obj.lastCompletedSessionAt === 'number' && Number.isFinite(obj.lastCompletedSessionAt)
        ? obj.lastCompletedSessionAt
        : null,
    sessionStatus: status,
    activeInviteId: typeof obj.activeInviteId === 'string' ? obj.activeInviteId : null,
    activeInviteConsumed: Boolean(obj.activeInviteConsumed),
    activeSessionId: typeof obj.activeSessionId === 'string' ? obj.activeSessionId : null,
    activeRunId: typeof obj.activeRunId === 'string' ? obj.activeRunId : null,
    lastShownInviteId: typeof obj.lastShownInviteId === 'string' ? obj.lastShownInviteId : null,
    lastObservedWallClockAt:
      typeof obj.lastObservedWallClockAt === 'number' && Number.isFinite(obj.lastObservedWallClockAt)
        ? obj.lastObservedWallClockAt
        : nextPopup - reminderIntervalMs,
    pendingOfflineSync: Boolean(obj.pendingOfflineSync),
  };
}

export function createInitialScheduleState(
  now = Date.now(),
  userId: string | number | null = null
): PersistentGameScheduleState {
  const { reminderIntervalMs, testMode } = getGameTimingConfig();
  const nextPopup = testMode ? now : now + reminderIntervalMs;
  return {
    version: 1,
    userId,
    lastReminderTimestamp: null,
    nextReminderTimestamp: nextPopup,
    lastScheduledPopupAt: null,
    nextScheduledPopupAt: nextPopup,
    lastHandledInvitationId: null,
    lastSessionStartAt: null,
    currentSessionExpiryAt: null,
    lastCompletedSessionAt: null,
    sessionStatus: 'idle',
    activeInviteId: null,
    activeInviteConsumed: false,
    activeSessionId: null,
    activeRunId: null,
    lastShownInviteId: null,
    lastObservedWallClockAt: now,
  };
}

/**
 * Pure reconciliation of persisted scheduler state against actual wall-clock time `now`.
 * Uses identical production scheduling and expiry enforcement parameterized solely by
 * `getGameTimingConfig()` (60m/60s in production, 30s/10s in TEST_MODE).
 */
export function reconcileScheduleState(
  saved: PersistentGameScheduleState | null,
  now = Date.now(),
  userId: string | number | null = null
): { state: PersistentGameScheduleState; changed: boolean } {
  const { reminderIntervalMs, sessionMaxMs, testMode } = getGameTimingConfig();
  if (!saved) {
    const initial = createInitialScheduleState(now, userId);
    if (testMode) {
      return reconcileScheduleState(initial, now, userId);
    }
    return { state: initial, changed: true };
  }

  const next: PersistentGameScheduleState = {
    ...saved,
    userId: saved.userId ?? userId,
    nextReminderTimestamp: saved.nextScheduledPopupAt,
    lastReminderTimestamp: saved.lastScheduledPopupAt,
  };
  let changed = false;

  const clockRolledBack =
    typeof next.lastObservedWallClockAt === 'number' && now < next.lastObservedWallClockAt - 5000;
  if (clockRolledBack) {
    if (next.sessionStatus === 'active') {
      if (!next.lastSessionStartAt || now < next.lastSessionStartAt) {
        next.sessionStatus = 'expired';
        next.lastCompletedSessionAt = next.lastObservedWallClockAt;
        changed = true;
      }
    }
  } else if (now > next.lastObservedWallClockAt) {
    next.lastObservedWallClockAt = now;
    changed = true;
  }

  if (next.nextScheduledPopupAt - now > reminderIntervalMs) {
    next.nextScheduledPopupAt = now + reminderIntervalMs;
    next.nextReminderTimestamp = next.nextScheduledPopupAt;
    changed = true;
  }

  // Enforce strict session expiry (60s prod / 10s test mode)
  if (next.sessionStatus === 'active') {
    if (
      typeof next.lastSessionStartAt === 'number' &&
      Number.isFinite(next.lastSessionStartAt) &&
      next.currentSessionExpiryAt &&
      next.currentSessionExpiryAt > next.lastSessionStartAt + sessionMaxMs
    ) {
      next.currentSessionExpiryAt = next.lastSessionStartAt + sessionMaxMs;
      changed = true;
    }
    const expiry = next.currentSessionExpiryAt;
    if (!expiry || now >= expiry) {
      const completedAt = expiry && expiry <= now ? expiry : now;
      next.sessionStatus = 'expired';
      next.lastCompletedSessionAt = completedAt;
      if (testMode) {
        next.nextScheduledPopupAt = completedAt + reminderIntervalMs;
        next.nextReminderTimestamp = next.nextScheduledPopupAt;
      }
      changed = true;
    }
  }

  // Trigger at most ONE invitation when due and not actively playing
  if (next.sessionStatus !== 'active' && now >= next.nextScheduledPopupAt) {
    const inviteSlot = next.nextScheduledPopupAt;
    const inviteId = `invite-${inviteSlot}-${now}`;
    next.lastScheduledPopupAt = now;
    next.lastReminderTimestamp = now;
    next.nextScheduledPopupAt = now + reminderIntervalMs;
    next.nextReminderTimestamp = next.nextScheduledPopupAt;
    next.activeInviteId = inviteId;
    next.activeInviteConsumed = false;
    next.sessionStatus = 'invited';
    next.activeSessionId = null;
    next.activeRunId = null;
    changed = true;
  }

  return { state: next, changed };
}

type ScheduleListener = (state: PersistentGameScheduleState) => void;

class PersistentGameScheduler {
  private accountKey: string | null = null;
  private accountIdNum: number | null = null;
  private accountRawId: string | number | null = null;
  private state: PersistentGameScheduleState | null = null;
  private listeners = new Set<ScheduleListener>();
  private tickerId: number | null = null;
  private hydrated = false;
  private hydratePromise: Promise<PersistentGameScheduleState> | null = null;
  private inFlightAction: Promise<unknown> | null = null;
  private backendTestModeSupported: boolean | null = null;
  private pendingTestLoginTriggerFor: string | null = null;

  isTestMode(): boolean {
    return isGameTestMode();
  }

  /** In TEST_MODE, ensures an explicit user login shows the break popup right away. */
  markFreshTestLogin(accountId: string | number | null): void {
    if (!isGameTestMode()) return;
    this.pendingTestLoginTriggerFor = normalizeAccountScope(accountId);
  }

  getTimingConfig() {
    return getGameTimingConfig();
  }

  setActiveAccount(accountId: string | number | null): string | null {
    const nextKey = normalizeAccountScope(accountId);
    const parsedNum =
      accountId !== null && accountId !== undefined && Number.isFinite(Number(accountId))
        ? Number(accountId)
        : null;
    if (this.accountKey === nextKey && this.accountIdNum === parsedNum) {
      return nextKey;
    }
    this.stopTicker();
    this.accountKey = nextKey;
    this.accountIdNum = parsedNum;
    this.accountRawId = accountId;
    this.state = null;
    this.hydrated = false;
    this.hydratePromise = null;
    this.inFlightAction = null;
    this.backendTestModeSupported = null;
    return nextKey;
  }

  getActiveAccountKey(): string | null {
    return this.accountKey;
  }

  clearActiveAccount(): void {
    this.stopTicker();
    this.accountKey = null;
    this.accountIdNum = null;
    this.accountRawId = null;
    this.state = null;
    this.hydrated = false;
    this.hydratePromise = null;
    this.inFlightAction = null;
    this.backendTestModeSupported = null;
    this.pendingTestLoginTriggerFor = null;
  }

  private backendUrl(path: string): string {
    if (!isGameTestMode()) return `/game-schedule${path}`;
    const sep = path.includes('?') ? '&' : '?';
    return `/game-schedule${path}${sep}test_mode=true`;
  }

  private mapBackendDto(dto: BackendGameScheduleDTO): PersistentGameScheduleState {
    const statusValid: PersistentSessionStatus[] = ['idle', 'invited', 'active', 'expired'];
    const status: PersistentSessionStatus = statusValid.includes(dto.last_session_status)
      ? dto.last_session_status
      : 'idle';
    const rawSkew = Date.now() - dto.server_now_ms;
    const skew = Number.isFinite(rawSkew) ? rawSkew : 0;
    const adj = (ts: number | null) => (ts === null ? null : ts + skew);
    const lastRem = adj(dto.last_reminder_timestamp);
    const nextRem = dto.next_reminder_timestamp + skew;

    return {
      version: 1,
      userId: dto.user_id,
      lastReminderTimestamp: lastRem,
      nextReminderTimestamp: nextRem,
      lastScheduledPopupAt: lastRem,
      nextScheduledPopupAt: nextRem,
      lastHandledInvitationId: dto.last_handled_invitation_id ?? null,
      lastSessionStartAt: adj(dto.last_session_start),
      currentSessionExpiryAt: adj(dto.last_session_expiry),
      lastCompletedSessionAt: adj(dto.last_completed_session),
      sessionStatus: status,
      activeInviteId: dto.last_invitation_id,
      activeInviteConsumed: Boolean(dto.active_invite_consumed),
      activeSessionId: dto.active_session_id,
      activeRunId: dto.active_run_id,
      lastShownInviteId: dto.last_shown_invite_id,
      lastObservedWallClockAt: dto.last_observed_wall_clock + skew,
      pendingOfflineSync: false,
    };
  }

  private canUseBackendSync(forMutation = false): boolean {
    const baseOk =
      this.accountIdNum !== null &&
      typeof apiClient?.isLocalSession === 'function' &&
      !apiClient.isLocalSession();
    if (!baseOk) return false;
    if (isGameTestMode()) {
      if (this.backendTestModeSupported === false) return false;
      if (forMutation) return this.backendTestModeSupported === true;
    }
    return true;
  }

  private isCompatibleBackendDto(dto: BackendGameScheduleDTO | null | undefined): dto is BackendGameScheduleDTO {
    if (!dto) return false;
    if (this.accountIdNum !== null && dto.user_id !== this.accountIdNum) return false;
    const expectedTest = isGameTestMode();
    if (expectedTest) {
      if (dto.test_mode !== true) {
        this.backendTestModeSupported = false;
        return false;
      }
      this.backendTestModeSupported = true;
    }
    return true;
  }

  private logStateTransition(
    prev: PersistentGameScheduleState | null,
    next: PersistentGameScheduleState,
    reason: 'init' | 'tick' | 'sync' = 'tick'
  ): void {
    const cfg = getGameTimingConfig();
    if (!prev && reason === 'init') {
      logSchedulerEvent('Reminder scheduled', {
        userId: next.userId,
        intervalSeconds: cfg.reminderIntervalSeconds,
        nextReminderTimestamp: next.nextReminderTimestamp,
      });
    }
    if (
      next.sessionStatus === 'invited' &&
      (!prev || prev.sessionStatus !== 'invited' || prev.activeInviteId !== next.activeInviteId)
    ) {
      logSchedulerEvent('Reminder triggered', {
        userId: next.userId,
        inviteId: next.activeInviteId,
        nextReminderTimestamp: next.nextReminderTimestamp,
      });
    }
    if (next.sessionStatus === 'expired' && prev?.sessionStatus === 'active') {
      logSchedulerEvent('Session expired', {
        userId: next.userId,
        sessionId: next.activeSessionId,
        nextReminderTimestamp: next.nextReminderTimestamp,
      });
    }
  }

  private async persist(next: PersistentGameScheduleState): Promise<boolean> {
    const localOk = writeLocalSync(this.accountKey, next);
    let desktopOk = true;
    try {
      if (isDesktopApp()) {
        desktopOk = await invokeDesktopCommand<boolean>(
          'save_game_scheduler_state',
          { state: next, accountKey: getStorageAccountKeyParam(this.accountKey) },
          false
        );
      } else {
        await localDataService.saveItem(getScopedSchedulerKey(this.accountKey), next);
      }
    } catch {
      desktopOk = false;
    }

    const ok = isDesktopApp() ? Boolean(desktopOk) : Boolean(localOk || desktopOk);
    if (ok) {
      this.state = next;
    }
    return ok;
  }

  private async loadRawFromPersistence(): Promise<PersistentGameScheduleState | null> {
    if (isDesktopApp()) {
      try {
        const raw = await invokeDesktopCommand<unknown>(
          'get_game_scheduler_state',
          { accountKey: getStorageAccountKeyParam(this.accountKey) },
          null
        );
        const parsed = parseScheduleState(raw);
        if (parsed) {
          writeLocalSync(this.accountKey, parsed);
          return parsed;
        }
      } catch {}
    }
    try {
      const fromDataService = await localDataService.loadItem<unknown>(
        getScopedSchedulerKey(this.accountKey),
        null
      );
      const parsed = parseScheduleState(fromDataService);
      if (parsed) {
        writeLocalSync(this.accountKey, parsed);
        return parsed;
      }
    } catch {}
    return readLocalSync(this.accountKey);
  }

  private notify(): void {
    if (!this.state) return;
    const snapshot = this.getState();
    this.listeners.forEach((cb) => {
      try {
        cb(snapshot);
      } catch {}
    });
  }

  getState(): PersistentGameScheduleState {
    if (!this.state) {
      const local = readLocalSync(this.accountKey);
      const { state } = reconcileScheduleState(local, Date.now(), this.accountRawId);
      this.state = state;
    }
    return { ...this.state };
  }

  subscribe(listener: ScheduleListener): () => void {
    this.listeners.add(listener);
    if (this.state) {
      listener(this.getState());
    }
    return () => {
      this.listeners.delete(listener);
    };
  }

  async initialize(now = Date.now()): Promise<PersistentGameScheduleState> {
    if (this.hydratePromise) {
      return this.hydratePromise;
    }
    const targetAccount = this.accountKey;
    const isSyntheticClock = Math.abs(now - Date.now()) > 5000;
    const triggerFreshLoginInvite =
      isGameTestMode() &&
      !isSyntheticClock &&
      Boolean(targetAccount && this.pendingTestLoginTriggerFor === targetAccount);
    if (triggerFreshLoginInvite) {
      this.pendingTestLoginTriggerFor = null;
    }

    this.hydratePromise = (async () => {
      const loaded = await this.loadRawFromPersistence();
      if (this.accountKey !== targetAccount) {
        return this.getState();
      }

      if (this.canUseBackendSync(false) && !isSyntheticClock) {
        try {
          let dto: BackendGameScheduleDTO;
          if (triggerFreshLoginInvite) {
            dto = await apiClient.post<BackendGameScheduleDTO>(this.backendUrl('/test-login-invite'));
          } else if (loaded?.pendingOfflineSync && (!isGameTestMode() || this.backendTestModeSupported !== false)) {
            dto = await apiClient.post<BackendGameScheduleDTO>(this.backendUrl('/sync'), {
              last_reminder_timestamp: loaded.lastScheduledPopupAt,
              next_reminder_timestamp: loaded.nextScheduledPopupAt,
              last_invitation_id: loaded.activeInviteId,
              last_handled_invitation_id: loaded.lastHandledInvitationId,
              active_invite_consumed: loaded.activeInviteConsumed,
              last_shown_invite_id: loaded.lastShownInviteId,
              last_session_start: loaded.lastSessionStartAt,
              last_session_expiry: loaded.currentSessionExpiryAt,
              last_session_status: loaded.sessionStatus,
              last_completed_session: loaded.lastCompletedSessionAt,
              active_session_id: loaded.activeSessionId,
              active_run_id: loaded.activeRunId,
            });
          } else {
            dto = await apiClient.get<BackendGameScheduleDTO>(this.backendUrl(''));
          }
          if (this.accountKey === targetAccount && this.isCompatibleBackendDto(dto)) {
            const mapped = this.mapBackendDto(dto);
            this.logStateTransition(loaded, mapped, 'init');
            this.state = mapped;
            this.hydrated = true;
            await this.persist(mapped);
            this.notify();
            this.ensureTickerRunning();
            return this.getState();
          }
        } catch (err) {
          if (isGameTestMode()) {
            this.backendTestModeSupported = false;
          }
          console.warn('[GameScheduler] Offline/backend sync deferred:', String(err));
        }
      }

      let { state, changed } = reconcileScheduleState(loaded, now, this.accountRawId);
      if (triggerFreshLoginInvite && state.sessionStatus !== 'active') {
        const { reminderIntervalMs } = getGameTimingConfig();
        const loginInviteId = `invite-login-${targetAccount}-${now}-${Math.random().toString(36).slice(2, 6)}`;
        state = {
          ...state,
          lastScheduledPopupAt: now,
          lastReminderTimestamp: now,
          nextScheduledPopupAt: now + reminderIntervalMs,
          nextReminderTimestamp: now + reminderIntervalMs,
          activeInviteId: loginInviteId,
          activeInviteConsumed: false,
          lastShownInviteId: null,
          sessionStatus: 'invited',
          activeSessionId: null,
          activeRunId: null,
          lastObservedWallClockAt: Math.max(state.lastObservedWallClockAt, now),
        };
        changed = true;
      }
      if (this.accountKey !== targetAccount) {
        return this.getState();
      }
      this.logStateTransition(loaded, state, 'init');
      this.state = state;
      this.hydrated = true;
      if (changed || !loaded) {
        await this.persist(state);
      } else {
        writeLocalSync(this.accountKey, state);
      }
      this.notify();
      this.ensureTickerRunning();
      return this.getState();
    })();

    try {
      return await this.hydratePromise;
    } finally {
      this.hydratePromise = null;
    }
  }

  ensureTickerRunning(): void {
    if (typeof window === 'undefined' || this.tickerId !== null) return;
    this.tickerId = window.setInterval(() => {
      void this.tick(Date.now());
    }, 1000);
  }

  stopTicker(): void {
    if (typeof window !== 'undefined' && this.tickerId !== null) {
      window.clearInterval(this.tickerId);
      this.tickerId = null;
    }
  }

  async tick(now = Date.now()): Promise<PersistentGameScheduleState> {
    if (!this.hydrated && !this.state) {
      return this.initialize(now);
    }
    const base = this.state ?? readLocalSync(this.accountKey);
    const isSyntheticClock = Math.abs(now - Date.now()) > 5000;

    // When online with compatible backend, let it issue canonical invite_id when due so PLAY/SKIP IDs never skew.
    if (
      this.canUseBackendSync(isGameTestMode()) &&
      !isSyntheticClock &&
      base &&
      base.sessionStatus !== 'active' &&
      base.sessionStatus !== 'invited' &&
      now >= base.nextScheduledPopupAt
    ) {
      try {
        const dto = await apiClient.get<BackendGameScheduleDTO>(this.backendUrl(''));
        if (this.isCompatibleBackendDto(dto)) {
          const mapped = this.mapBackendDto(dto);
          this.logStateTransition(base, mapped, 'sync');
          await this.persist(mapped);
          this.notify();
          return this.getState();
        }
      } catch {
        // Fall through to offline local reconciliation below
      }
    }

    const { state, changed } = reconcileScheduleState(base, now, this.accountRawId);
    if (changed) {
      if (state.sessionStatus === 'invited' && base?.sessionStatus !== 'invited' && this.canUseBackendSync(true)) {
        state.pendingOfflineSync = true;
      }
      this.logStateTransition(base, state, 'tick');
      await this.persist(state);
      if (
        state.sessionStatus === 'expired' &&
        base?.sessionStatus === 'active' &&
        this.canUseBackendSync(true) &&
        !isSyntheticClock
      ) {
        void apiClient.post(this.backendUrl('/complete-session')).catch(() => {});
      }
      this.notify();
    } else if (
      this.canUseBackendSync(true) &&
      !isSyntheticClock &&
      state.sessionStatus === 'idle' &&
      now >= state.nextScheduledPopupAt
    ) {
      try {
        const dto = await apiClient.get<BackendGameScheduleDTO>(this.backendUrl(''));
        if (this.isCompatibleBackendDto(dto)) {
          const mapped = this.mapBackendDto(dto);
          this.logStateTransition(base, mapped, 'sync');
          await this.persist(mapped);
          this.notify();
        }
      } catch {}
    }
    return this.getState();
  }

  getRemainingSessionMs(now = Date.now()): number {
    const s = this.getState();
    if (s.sessionStatus !== 'active' || !s.currentSessionExpiryAt) return 0;
    if (s.lastSessionStartAt && now < s.lastSessionStartAt - 3000) return 0;
    return Math.max(0, s.currentSessionExpiryAt - now);
  }

  getRemainingUntilNextBreakMs(now = Date.now()): number {
    const s = this.getState();
    return Math.max(0, s.nextScheduledPopupAt - now);
  }

  shouldAutoShowInvite(): { show: boolean; inviteId: string | null } {
    const s = this.getState();
    if (
      s.sessionStatus === 'invited' &&
      !s.activeInviteConsumed &&
      s.activeInviteId &&
      s.lastHandledInvitationId !== s.activeInviteId &&
      s.lastShownInviteId !== s.activeInviteId
    ) {
      return { show: true, inviteId: s.activeInviteId };
    }
    return { show: false, inviteId: null };
  }

  hasPendingUnhandledInvite(): { pending: boolean; inviteId: string | null } {
    const s = this.getState();
    if (
      s.sessionStatus === 'invited' &&
      !s.activeInviteConsumed &&
      s.activeInviteId &&
      s.lastHandledInvitationId !== s.activeInviteId
    ) {
      return { pending: true, inviteId: s.activeInviteId };
    }
    return { pending: false, inviteId: null };
  }

  async markInviteShown(inviteId: string): Promise<void> {
    const s = this.getState();
    if (s.activeInviteId !== inviteId || s.lastShownInviteId === inviteId) return;
    const next: PersistentGameScheduleState = {
      ...s,
      lastShownInviteId: inviteId,
    };
    await this.persist(next);
    if (this.canUseBackendSync(true)) {
      try {
        await apiClient.post(this.backendUrl('/mark-invite-shown'), { invite_id: inviteId });
      } catch {}
    }
    this.notify();
  }

  /**
   * Dismisses the hourly/test invitation on SKIP, marks it handled idempotently,
   * and schedules the next reminder interval without penalty.
   */
  async skipInvite(
    inviteId: string,
    now = Date.now()
  ): Promise<{ ok: boolean; state: PersistentGameScheduleState; reason?: string }> {
    if (this.inFlightAction) {
      return { ok: false, state: this.getState(), reason: 'action_in_progress' };
    }

    logSchedulerEvent('SKIP', { userId: this.accountRawId, inviteId });

    const work = (async () => {
      if (!this.accountKey) {
        return { ok: false, state: this.getState(), reason: 'not_authenticated' };
      }
      const { reminderIntervalMs, reminderIntervalSeconds } = getGameTimingConfig();
      const isSyntheticClock = Math.abs(now - Date.now()) > 5000;
      if (this.canUseBackendSync(true) && !isSyntheticClock) {
        try {
          const res = await apiClient.post<{
            ok: boolean;
            reason?: string;
            schedule: BackendGameScheduleDTO;
          }>(this.backendUrl('/skip-invite'), { invite_id: inviteId });
          if (res?.schedule && this.isCompatibleBackendDto(res.schedule)) {
            const mapped = this.mapBackendDto(res.schedule);
            await this.persist(mapped);
            if (res.ok) {
              logSchedulerEvent('Reminder scheduled', {
                userId: mapped.userId,
                intervalSeconds: reminderIntervalSeconds,
                nextReminderTimestamp: mapped.nextReminderTimestamp,
                after: 'SKIP',
              });
            }
            this.notify();
            return { ok: Boolean(res.ok), state: mapped, reason: res.reason };
          }
        } catch {}
      }

      const { state: reconciled } = reconcileScheduleState(this.getState(), now, this.accountRawId);
      if (
        reconciled.sessionStatus !== 'invited' ||
        !reconciled.activeInviteId ||
        reconciled.activeInviteId !== inviteId ||
        reconciled.lastHandledInvitationId === inviteId
      ) {
        return { ok: false, state: reconciled, reason: 'invitation_already_handled' };
      }

      const nextPopup = Math.max(reconciled.nextScheduledPopupAt, now + reminderIntervalMs);
      const next: PersistentGameScheduleState = {
        ...reconciled,
        activeInviteConsumed: true,
        lastHandledInvitationId: inviteId,
        lastShownInviteId: inviteId,
        sessionStatus: 'idle',
        activeSessionId: null,
        activeRunId: null,
        nextScheduledPopupAt: nextPopup,
        nextReminderTimestamp: nextPopup,
        lastObservedWallClockAt: Math.max(reconciled.lastObservedWallClockAt, now),
        pendingOfflineSync: this.canUseBackendSync(true) && !isSyntheticClock,
      };
      const saved = await this.persist(next);
      if (!saved) {
        return { ok: false, state: this.getState(), reason: 'persistence_failed' };
      }
      logSchedulerEvent('Reminder scheduled', {
        userId: next.userId,
        intervalSeconds: reminderIntervalSeconds,
        nextReminderTimestamp: nextPopup,
        after: 'SKIP',
      });
      this.notify();
      return { ok: true, state: next };
    })();

    this.inFlightAction = work;
    try {
      return await work;
    } finally {
      this.inFlightAction = null;
    }
  }

  /**
   * Atomically consumes the pending invitation (1 invite -> 1 session max)
   * and starts the enforced timed break (60s prod / 10s TEST_MODE). Fails closed on persistence error.
   */
  async startSessionFromInvite(
    inviteId: string,
    now = Date.now()
  ): Promise<{ ok: boolean; state: PersistentGameScheduleState; reason?: string }> {
    if (this.inFlightAction) {
      return { ok: false, state: this.getState(), reason: 'action_in_progress' };
    }

    logSchedulerEvent('PLAY', { userId: this.accountRawId, inviteId });

    const work = (async () => {
      if (!this.accountKey) {
        return { ok: false, state: this.getState(), reason: 'not_authenticated' };
      }
      const { sessionMaxMs, sessionMaxSeconds } = getGameTimingConfig();
      const isSyntheticClock = Math.abs(now - Date.now()) > 5000;
      if (this.canUseBackendSync(true) && !isSyntheticClock) {
        try {
          const res = await apiClient.post<{
            ok: boolean;
            reason?: string;
            schedule: BackendGameScheduleDTO;
          }>(this.backendUrl('/start-session'), { invite_id: inviteId });
          if (res?.schedule && this.isCompatibleBackendDto(res.schedule)) {
            const mapped = this.mapBackendDto(res.schedule);
            const cached = await this.persist(mapped);
            if (!cached && res.ok) {
              return { ok: false, state: this.getState(), reason: 'local_persistence_failed' };
            }
            if (res.ok) {
              logSchedulerEvent('Session started', {
                userId: mapped.userId,
                sessionId: mapped.activeSessionId,
                durationSeconds: sessionMaxSeconds,
                expiryAt: mapped.currentSessionExpiryAt,
              });
            }
            this.notify();
            return { ok: Boolean(res.ok), state: mapped, reason: res.reason };
          }
        } catch (err) {
          console.warn('[GameScheduler] Start session backend error, checking offline fallback:', String(err));
        }
      }

      const { state: reconciled } = reconcileScheduleState(this.getState(), now, this.accountRawId);

      if (
        reconciled.sessionStatus !== 'invited' ||
        !reconciled.activeInviteId ||
        reconciled.activeInviteId !== inviteId ||
        reconciled.activeInviteConsumed ||
        reconciled.lastHandledInvitationId === inviteId
      ) {
        return { ok: false, state: reconciled, reason: 'invitation_already_consumed_or_expired' };
      }

      const sessionId = `sess-${now}-${Math.random().toString(36).slice(2, 6)}`;
      const runId = `run-${now}-${Math.random().toString(36).slice(2, 6)}`;
      const expiryAt = now + sessionMaxMs;
      const next: PersistentGameScheduleState = {
        ...reconciled,
        activeInviteConsumed: true,
        lastHandledInvitationId: inviteId,
        lastShownInviteId: inviteId,
        lastSessionStartAt: now,
        currentSessionExpiryAt: expiryAt,
        sessionStatus: 'active',
        activeSessionId: sessionId,
        activeRunId: runId,
        lastObservedWallClockAt: Math.max(reconciled.lastObservedWallClockAt, now),
        pendingOfflineSync: this.canUseBackendSync(true) && !isSyntheticClock,
      };

      const saved = await this.persist(next);
      if (!saved) {
        return { ok: false, state: reconciled, reason: 'persistence_failed' };
      }
      logSchedulerEvent('Session started', {
        userId: next.userId,
        sessionId,
        durationSeconds: sessionMaxSeconds,
        expiryAt,
      });
      this.notify();
      return { ok: true, state: next };
    })();

    this.inFlightAction = work;
    try {
      return await work;
    } finally {
      this.inFlightAction = null;
    }
  }

  /**
   * Starts a fresh gameplay run WITHIN the already-active break session.
   * Never extends or resets `lastSessionStartAt` or `currentSessionExpiryAt`.
   */
  async startNewRunWithinActiveSession(now = Date.now()): Promise<string | null> {
    const isSyntheticClock = Math.abs(now - Date.now()) > 5000;
    if (this.canUseBackendSync(true) && !isSyntheticClock) {
      try {
        const res = await apiClient.post<{
          ok: boolean;
          active_run_id: string | null;
          schedule: BackendGameScheduleDTO;
        }>(this.backendUrl('/new-run'));
        if (res?.schedule && this.isCompatibleBackendDto(res.schedule)) {
          const mapped = this.mapBackendDto(res.schedule);
          await this.persist(mapped);
          this.notify();
          return res.ok ? res.active_run_id : null;
        }
      } catch {}
    }

    const { state: reconciled } = reconcileScheduleState(this.getState(), now, this.accountRawId);
    if (
      reconciled.sessionStatus !== 'active' ||
      !reconciled.currentSessionExpiryAt ||
      now >= reconciled.currentSessionExpiryAt
    ) {
      if (reconciled.sessionStatus === 'active') {
        await this.completeOrExpireSession(now);
      }
      return null;
    }

    const runId = `run-${now}-${Math.random().toString(36).slice(2, 6)}`;
    const next: PersistentGameScheduleState = {
      ...reconciled,
      activeRunId: runId,
      lastObservedWallClockAt: Math.max(reconciled.lastObservedWallClockAt, now),
    };
    await this.persist(next);
    this.notify();
    return runId;
  }

  async completeOrExpireSession(now = Date.now()): Promise<PersistentGameScheduleState> {
    const s = this.getState();
    if (s.sessionStatus === 'expired' && s.lastCompletedSessionAt) {
      return s;
    }
    const { reminderIntervalMs, testMode } = getGameTimingConfig();
    const nextPopup =
      testMode || s.nextScheduledPopupAt <= now ? now + reminderIntervalMs : s.nextScheduledPopupAt;
    const next: PersistentGameScheduleState = {
      ...s,
      sessionStatus: 'expired',
      lastCompletedSessionAt: now,
      nextScheduledPopupAt: nextPopup,
      nextReminderTimestamp: nextPopup,
      lastObservedWallClockAt: Math.max(s.lastObservedWallClockAt, now),
      pendingOfflineSync: this.canUseBackendSync(true) && Math.abs(now - Date.now()) <= 5000,
    };
    logSchedulerEvent('Session expired', {
      userId: next.userId,
      sessionId: next.activeSessionId,
      nextReminderTimestamp: nextPopup,
    });
    await this.persist(next);
    if (this.canUseBackendSync(true) && Math.abs(now - Date.now()) <= 5000) {
      try {
        const dto = await apiClient.post<BackendGameScheduleDTO>(this.backendUrl('/complete-session'));
        if (this.isCompatibleBackendDto(dto)) {
          const synced = this.mapBackendDto(dto);
          await this.persist(synced);
          this.notify();
          return synced;
        }
      } catch {}
    }
    this.notify();
    return next;
  }

  async resetForTest(customState?: PersistentGameScheduleState): Promise<void> {
    this.stopTicker();
    this.hydrated = false;
    this.state = null;
    this.inFlightAction = null;
    this.backendTestModeSupported = null;
    if (customState) {
      await this.persist(customState);
      this.hydrated = true;
    } else {
      try {
        localStorage.removeItem(getLocalStorageKey(this.accountKey));
      } catch {}
      await localDataService.deleteItem(getScopedSchedulerKey(this.accountKey));
    }
  }
}

export const gameScheduler = new PersistentGameScheduler();
