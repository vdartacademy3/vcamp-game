/**
 * Unified Desktop Automatic Attendance Service
 * Operates completely independently of 3D companion visibility or settings windows.
 * Handles:
 *  - Verified workstation registration & hardware fingerprint validation
 *  - Automatic startup session creation & duplicate-session prevention across restarts
 *  - Win32 GetLastInputInfo idle tracking (metadata-only, no keystrokes/screenshots)
 *  - Windows sleep/resume/lock/unlock/shutdown handling & crash recovery
 *  - Offline local event queue with automatic retry sync when connectivity returns
 */
import { apiClient } from './apiClient';
import {
  isDesktopApp,
  listenDesktopEvent,
  loadSecureSecret,
  saveSecureSecret,
} from './desktopBridge';
import { localDataService } from './localDataService';
import { get_native_device_identity, get_system_idle_seconds, NativeDeviceIdentity } from './tauriHelpers';

export interface AttendanceQueueEvent {
  event_uuid: string;
  session_uuid: string;
  event_type:
    | 'login'
    | 'session_start'
    | 'startup'
    | 'heartbeat'
    | 'idle_start'
    | 'idle_end'
    | 'lock'
    | 'unlock'
    | 'sleep'
    | 'hibernate'
    | 'resume'
    | 'shutdown'
    | 'logout'
    | 'crash_recovery';
  event_timestamp: string;
  active_delta_seconds: number;
  idle_delta_seconds: number;
  metadata?: Record<string, unknown>;
}

export interface StoredDeviceCredentials {
  employee_id: number;
  device_registration_id: string;
  device_fingerprint_hash: string;
  device_secret: string;
  status: string;
  device_label: string;
}

interface ActiveSessionState {
  session_uuid: string;
  employee_id: number;
  date_iso: string;
  last_tick_ms: number;
  is_idle: boolean;
  is_paused: boolean;
  is_locked?: boolean;
}

const LEGACY_DEVICE_CRED_KEY = 'vcamp_registered_device_meta';
const LEGACY_DEVICE_SECRET_VAULT_KEY = 'vcamp_registered_device_secret_vault';
const LEGACY_QUEUE_KEY = 'vcamp_attendance_event_queue';
const LEGACY_SESSION_KEY = 'vcamp_attendance_active_session';

const credMetaKey = (empId: number) => `${LEGACY_DEVICE_CRED_KEY}_emp_${empId}`;
const credVaultKey = (empId: number) => `${LEGACY_DEVICE_SECRET_VAULT_KEY}_emp_${empId}`;
const queueKey = (empId: number) => `${LEGACY_QUEUE_KEY}_emp_${empId}`;
const sessionKey = (empId: number) => `${LEGACY_SESSION_KEY}_emp_${empId}`;

const IDLE_THRESHOLD_SEC = 300; // 5 minutes unattended -> idle
const MAX_QUEUE_LENGTH = 5000;
const LIFECYCLE_EVENTS = new Set([
  'login',
  'session_start',
  'startup',
  'sleep',
  'hibernate',
  'resume',
  'lock',
  'unlock',
  'shutdown',
  'logout',
  'crash_recovery',
]);

function uuid4(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    const v = c === 'x' ? r : (r & 0x3) | 0x8;
    return v.toString(16);
  });
}

function getLocalDateIso(): string {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

const isTauri = (): boolean =>
  typeof window !== 'undefined' &&
  Boolean((window as unknown as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__);

export class DesktopAttendanceService {
  private started = false;
  private employeeId: number | null = null;
  private creds: StoredDeviceCredentials | null = null;
  private queue: AttendanceQueueEvent[] = [];
  private activeSession: ActiveSessionState | null = null;
  private heartbeatTimer: ReturnType<typeof setInterval> | null = null;
  private syncTimer: ReturnType<typeof setInterval> | null = null;
  private unlistenPower: (() => void) | null = null;
  private onlineHandler: (() => void) | null = null;
  private syncInFlight = false;
  private lifecycleChain: Promise<void> = Promise.resolve();
  private shutdownInFlight: Promise<void> | null = null;

  private runSerialized(fn: () => Promise<void>): Promise<void> {
    const next = this.lifecycleChain.then(fn, fn);
    this.lifecycleChain = next.catch(() => {});
    return next;
  }

  public async getDeviceIdentity(): Promise<NativeDeviceIdentity> {
    const native = await get_native_device_identity();
    if (native) return native;
    // Fallback for non-Tauri browser testing only (server rejects unapproved devices anyway)
    return {
      fingerprint_hash: 'browser-preview-unverified-0000000000000000',
      device_label: 'Web Preview Session',
      os_version: 'Browser',
    };
  }

  public getStoredCredentials(): StoredDeviceCredentials | null {
    if (this.creds) return this.creds;
    return null;
  }

  private async loadCredentialsForEmployee(employeeId: number): Promise<StoredDeviceCredentials | null> {
    const scopedVault = credVaultKey(employeeId);
    const secureRaw = await loadSecureSecret(scopedVault);
    if (secureRaw) {
      try {
        const parsed = JSON.parse(secureRaw) as StoredDeviceCredentials;
        if (parsed && parsed.employee_id === employeeId) return parsed;
      } catch {}
    }

    const savedCreds = await localDataService.loadItem<StoredDeviceCredentials | null>(scopedVault, null);
    if (savedCreds && savedCreds.employee_id === employeeId) return savedCreds;

    // One-time migration from legacy unscoped keys if owned by this employeeId
    const legacySecureRaw = await loadSecureSecret(LEGACY_DEVICE_SECRET_VAULT_KEY);
    if (legacySecureRaw) {
      try {
        const parsed = JSON.parse(legacySecureRaw) as StoredDeviceCredentials;
        if (parsed && parsed.employee_id === employeeId) {
          await this.saveCredentials(parsed);
          return parsed;
        }
      } catch {}
    }
    const legacyDisk = await localDataService.loadItem<StoredDeviceCredentials | null>(
      LEGACY_DEVICE_SECRET_VAULT_KEY,
      null
    );
    if (legacyDisk && legacyDisk.employee_id === employeeId) {
      await this.saveCredentials(legacyDisk);
      return legacyDisk;
    }

    return null;
  }

  private async saveCredentials(creds: StoredDeviceCredentials): Promise<void> {
    this.creds = creds;
    const empId = creds.employee_id;
    // Never write device_secret to browser localStorage; store only non-sensitive metadata there
    try {
      localStorage.setItem(
        credMetaKey(empId),
        JSON.stringify({
          employee_id: creds.employee_id,
          device_registration_id: creds.device_registration_id,
          status: creds.status,
          device_label: creds.device_label,
        })
      );
    } catch {}
    const vaultKey = credVaultKey(empId);
    const savedSecure = await saveSecureSecret(vaultKey, JSON.stringify(creds));
    if (!savedSecure) {
      await localDataService.saveItem(vaultKey, creds);
    }
  }

  private async loadPersistedState(employeeId: number): Promise<void> {
    this.creds = await this.loadCredentialsForEmployee(employeeId);

    const empQueueKey = queueKey(employeeId);
    let loadedQueue: AttendanceQueueEvent[] | null = null;
    const savedQueue = await localDataService.loadItem<AttendanceQueueEvent[] | null>(empQueueKey, null);
    if (Array.isArray(savedQueue)) {
      loadedQueue = savedQueue;
    } else {
      try {
        const rawQ = localStorage.getItem(empQueueKey);
        if (rawQ) loadedQueue = JSON.parse(rawQ);
      } catch {}
    }

    if (!loadedQueue) {
      // Migrate legacy unscoped queue only if this employee owned the legacy session or no employee mismatch exists
      const legacySess = await localDataService.loadItem<ActiveSessionState | null>(LEGACY_SESSION_KEY, null);
      const legacyQ = await localDataService.loadItem<AttendanceQueueEvent[] | null>(LEGACY_QUEUE_KEY, null);
      if (
        Array.isArray(legacyQ) &&
        legacyQ.length > 0 &&
        (!legacySess || legacySess.employee_id === employeeId)
      ) {
        loadedQueue = legacyQ;
        await localDataService.deleteItem(LEGACY_QUEUE_KEY);
      }
    }
    this.queue = Array.isArray(loadedQueue) ? loadedQueue : [];

    const empSessKey = sessionKey(employeeId);
    let savedSession = await localDataService.loadItem<ActiveSessionState | null>(empSessKey, null);
    if (!savedSession) {
      try {
        const rawS = localStorage.getItem(empSessKey);
        if (rawS) savedSession = JSON.parse(rawS);
      } catch {}
    }
    if (!savedSession) {
      const legacySess = await localDataService.loadItem<ActiveSessionState | null>(LEGACY_SESSION_KEY, null);
      if (legacySess && legacySess.employee_id === employeeId) {
        savedSession = legacySess;
        await localDataService.deleteItem(LEGACY_SESSION_KEY);
      }
    }
    this.activeSession = savedSession && savedSession.employee_id === employeeId ? savedSession : null;
  }

  private persistQueue(): void {
    if (!this.employeeId) return;
    const key = queueKey(this.employeeId);
    try {
      localStorage.setItem(key, JSON.stringify(this.queue));
    } catch {}
    void localDataService.saveItem(key, this.queue);
  }

  private async persistQueueAsync(): Promise<void> {
    if (!this.employeeId) return;
    const key = queueKey(this.employeeId);
    try {
      localStorage.setItem(key, JSON.stringify(this.queue));
    } catch {}
    await localDataService.saveItem(key, this.queue);
  }

  private persistSession(): void {
    if (!this.employeeId) return;
    const key = sessionKey(this.employeeId);
    try {
      if (this.activeSession) {
        localStorage.setItem(key, JSON.stringify(this.activeSession));
      } else {
        localStorage.removeItem(key);
      }
    } catch {}
    void localDataService.saveItem(key, this.activeSession);
  }

  private async persistSessionAsync(): Promise<void> {
    if (!this.employeeId) return;
    const key = sessionKey(this.employeeId);
    try {
      if (this.activeSession) {
        localStorage.setItem(key, JSON.stringify(this.activeSession));
      } else {
        localStorage.removeItem(key);
      }
    } catch {}
    await localDataService.saveItem(key, this.activeSession);
  }

  public getPendingQueueLength(): number {
    return this.queue.length;
  }

  /**
   * Registers or submits replacement request for this employee's physical computer.
   */
  public async registerThisDevice(
    employeeId: number,
    options: { isReplacement?: boolean; reason?: string } = {}
  ): Promise<{ status: string; message: string; registrationId: string }> {
    const hw = await this.getDeviceIdentity();
    const res = await apiClient.post<{
      device: { device_registration_id: string; status: string; device_label: string };
      device_secret: string;
      message: string;
    }>('/attendance/device/register', {
      device_fingerprint_hash: hw.fingerprint_hash,
      device_label: hw.device_label,
      os_version: hw.os_version,
      is_replacement_request: Boolean(options.isReplacement),
      replacement_reason: options.reason || undefined,
    });

    await this.saveCredentials({
      employee_id: employeeId,
      device_registration_id: res.device.device_registration_id,
      device_fingerprint_hash: hw.fingerprint_hash,
      device_secret: res.device_secret,
      status: res.device.status,
      device_label: res.device.device_label,
    });

    if (res.device.status === 'active' && !this.started) {
      await this.startForEmployee(employeeId);
    }

    return {
      status: res.device.status,
      message: res.message,
      registrationId: res.device.device_registration_id,
    };
  }

  public async verifyCurrentDevice(): Promise<boolean> {
    const creds = this.getStoredCredentials();
    if (!creds || creds.employee_id !== this.employeeId) return false;
    if (apiClient.isLocalSession()) return false;
    const hw = await this.getDeviceIdentity();
    if (hw.fingerprint_hash !== creds.device_fingerprint_hash) {
      return false;
    }
    try {
      const res = await apiClient.post<{ verified: boolean }>('/attendance/device/verify', {
        device_registration_id: creds.device_registration_id,
        device_fingerprint_hash: hw.fingerprint_hash,
        device_secret: creds.device_secret,
      });
      if (res.verified) {
        await this.saveCredentials({ ...creds, status: 'active' });
        return true;
      }
    } catch (err: any) {
      const msg = String(err?.message || '');
      const isNetworkDrop = /network|timed out|unable to reach/i.test(msg);
      if (isNetworkDrop) {
        // Offline: trust cached active status only while offline, backend validates on /sync!
        return creds.status === 'active';
      }
      if (/pending/i.test(msg)) {
        await this.saveCredentials({ ...creds, status: 'pending' });
        return false;
      }
      if (/deactivated/i.test(msg)) {
        await this.saveCredentials({ ...creds, status: 'deactivated' });
        return false;
      }
      // If device record was missing or secret rotated on same physical workstation, re-enroll cleanly
      if (isDesktopApp() && this.employeeId && /unregistered|secret/i.test(msg)) {
        try {
          const reReg = await this.registerThisDevice(this.employeeId);
          return reReg.status === 'active';
        } catch {
          return false;
        }
      }
      return false;
    }
    return false;
  }

  private async ensureDeviceRegistered(employeeId: number): Promise<boolean> {
    if (apiClient.isLocalSession()) return false;
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      return Boolean(this.creds && this.creds.employee_id === employeeId && this.creds.status === 'active');
    }
    const hw = await this.getDeviceIdentity();
    if (
      this.creds &&
      this.creds.employee_id === employeeId &&
      this.creds.device_fingerprint_hash === hw.fingerprint_hash
    ) {
      return this.verifyCurrentDevice();
    }
    if (isDesktopApp()) {
      try {
        const res = await this.registerThisDevice(employeeId);
        return res.status === 'active';
      } catch {
        return false;
      }
    }
    return false;
  }

  public async tryResumeSessionWithDevice(
    employeeId: number,
    previousToken: string | null
  ): Promise<{ token: string; employee: any } | null> {
    if (!isDesktopApp()) return null;
    if (typeof navigator !== 'undefined' && navigator.onLine === false) return null;
    const creds =
      this.creds && this.creds.employee_id === employeeId
        ? this.creds
        : await this.loadCredentialsForEmployee(employeeId);
    if (!creds || creds.status !== 'active') return null;
    const hw = await this.getDeviceIdentity();
    if (hw.fingerprint_hash !== creds.device_fingerprint_hash) return null;

    try {
      const data = await apiClient.post<{
        access_token: string;
        employee_id: number;
        email: string;
        username: string;
        full_name: string;
        role: 'SUPER_ADMIN' | 'ADMIN' | 'EMPLOYEE';
        department: string;
      }>('/attendance/device/resume-session', {
        employee_id: employeeId,
        device_registration_id: creds.device_registration_id,
        device_fingerprint_hash: hw.fingerprint_hash,
        device_secret: creds.device_secret,
        previous_token: previousToken && !previousToken.startsWith('local_') ? previousToken : undefined,
      });
      if (!data?.access_token) return null;
      apiClient.setToken(data.access_token);
      return {
        token: data.access_token,
        employee: {
          id: data.employee_id,
          email: data.email,
          username: data.username,
          full_name: data.full_name,
          role: data.role,
          department: data.department,
          mode: 'enterprise',
        },
      };
    } catch {
      return null;
    }
  }

  public startForEmployee(employeeId: number): Promise<void> {
    return this.runSerialized(async () => {
      if (this.started && this.employeeId === employeeId) return;
      if (this.started && this.employeeId !== null && this.employeeId !== employeeId) {
        await this.shutdownSessionInternal('logout');
      }

      this.employeeId = employeeId;
      this.started = true;

      await this.loadPersistedState(employeeId);
      const todayIso = getLocalDateIso();

      const lastOsEvt = await localDataService.loadItem<{ kind?: string; unix_ts?: number } | null>(
        'vcamp_last_os_event',
        null
      );
      if (lastOsEvt) {
        await localDataService.saveItem('vcamp_last_os_event', null);
      }

      // Recover unclosed prior session using native OS shutdown breadcrumb or last verified heartbeat
      if (
        this.activeSession &&
        this.activeSession.employee_id === employeeId &&
        this.activeSession.last_tick_ms > 0
      ) {
        const prevUuid = this.activeSession.session_uuid;
        const alreadyHasTerminal = this.queue.some(
          (q) =>
            q.session_uuid === prevUuid &&
            (q.event_type === 'shutdown' || q.event_type === 'logout' || q.event_type === 'crash_recovery')
        );
        const staleGapMs = Date.now() - this.activeSession.last_tick_ms;

        if (alreadyHasTerminal) {
          this.activeSession = null;
        } else if (
          lastOsEvt &&
          (lastOsEvt.kind === 'shutdown' || lastOsEvt.kind === 'logout') &&
          lastOsEvt.unix_ts &&
          lastOsEvt.unix_ts * 1000 >= this.activeSession.last_tick_ms
        ) {
          const osTsMs = lastOsEvt.unix_ts * 1000;
          this.enqueueEvent({
            event_uuid: uuid4(),
            session_uuid: prevUuid,
            event_type: lastOsEvt.kind === 'logout' ? 'logout' : 'shutdown',
            event_timestamp: new Date(osTsMs).toISOString(),
            active_delta_seconds: 0,
            idle_delta_seconds: 0,
          });
          this.activeSession = null;
        } else if (staleGapMs > 180_000) {
          this.enqueueEvent({
            event_uuid: uuid4(),
            session_uuid: prevUuid,
            event_type: 'crash_recovery',
            event_timestamp: new Date(this.activeSession.last_tick_ms).toISOString(),
            active_delta_seconds: 0,
            idle_delta_seconds: 0,
            metadata: { recovered_at: new Date().toISOString() },
          });
          this.activeSession = null;
        } else {
          // Brief restart/reload (<3 min) without OS shutdown: continue active session cleanly
          this.activeSession.date_iso = todayIso;
          this.activeSession.is_paused = false;
          this.activeSession.is_locked = false;
          await this.persistSessionAsync();
        }
      }

      if (!this.activeSession || this.activeSession.employee_id !== employeeId) {
        this.activeSession = {
          session_uuid: uuid4(),
          employee_id: employeeId,
          date_iso: todayIso,
          last_tick_ms: Date.now(),
          is_idle: false,
          is_paused: false,
          is_locked: false,
        };
        this.enqueueEvent({
          event_uuid: uuid4(),
          session_uuid: this.activeSession.session_uuid,
          event_type: 'startup',
          event_timestamp: new Date().toISOString(),
          active_delta_seconds: 0,
          idle_delta_seconds: 0,
        });
        await this.persistSessionAsync();
      }

      await this.ensureDeviceRegistered(employeeId);
      await this.flushOfflineQueue();

      // Event-driven OS power & session listeners (Electron / Tauri)
      if (isDesktopApp() && !this.unlistenPower) {
        try {
          this.unlistenPower = await listenDesktopEvent<{ kind: string }>('vcamp:os-power-event', (payload) => {
            void this.handleOsPowerEvent(payload?.kind);
          });
        } catch {}
      }

      if (typeof window !== 'undefined' && !this.onlineHandler) {
        this.onlineHandler = () => {
          void this.flushOfflineQueue();
        };
        window.addEventListener('online', this.onlineHandler);
      }

      // Lightweight 30s heartbeat checking OS idle seconds
      if (!this.heartbeatTimer) {
        this.heartbeatTimer = setInterval(() => {
          void this.tickHeartbeat();
        }, 30_000);
      }

      // Sync queued events every 30s for near real-time HR dashboard visibility
      if (!this.syncTimer) {
        this.syncTimer = setInterval(() => {
          void this.flushOfflineQueue();
        }, 30_000);
      }
    });
  }

  private async handleOsPowerEvent(kind?: string): Promise<void> {
    if (!this.activeSession || !kind) return;
    const nowMs = Date.now();
    const nowIso = new Date(nowMs).toISOString();

    if (kind === 'sleep' || kind === 'hibernate') {
      // Mark paused immediately before async calls so OS suspend never drops state
      this.activeSession.is_paused = true;
      const elapsedMs = nowMs - this.activeSession.last_tick_ms;
      if (elapsedMs > 1000 && elapsedMs <= 180_000 && !this.activeSession.is_locked) {
        const deltaSec = Math.round(elapsedMs / 1000);
        this.enqueueEvent({
          event_uuid: uuid4(),
          session_uuid: this.activeSession.session_uuid,
          event_type: 'heartbeat',
          event_timestamp: nowIso,
          active_delta_seconds: this.activeSession.is_idle ? 0 : deltaSec,
          idle_delta_seconds: this.activeSession.is_idle ? deltaSec : 0,
        });
      }
      this.activeSession.last_tick_ms = nowMs;
      this.enqueueEvent({
        event_uuid: uuid4(),
        session_uuid: this.activeSession.session_uuid,
        event_type: kind === 'hibernate' ? 'hibernate' : 'sleep',
        event_timestamp: nowIso,
        active_delta_seconds: 0,
        idle_delta_seconds: 0,
      });
      await this.persistSessionAsync();
      await this.persistQueueAsync();
      void this.flushOfflineQueue();
    } else if (kind === 'lock') {
      await this.tickHeartbeat();
      if (!this.activeSession) return;
      this.activeSession.is_locked = true;
      this.enqueueEvent({
        event_uuid: uuid4(),
        session_uuid: this.activeSession.session_uuid,
        event_type: 'lock',
        event_timestamp: nowIso,
        active_delta_seconds: 0,
        idle_delta_seconds: 0,
      });
      await this.persistSessionAsync();
      void this.flushOfflineQueue();
    } else if (kind === 'unlock') {
      this.activeSession.is_paused = false;
      this.activeSession.is_locked = false;
      this.activeSession.is_idle = false;
      this.activeSession.last_tick_ms = nowMs;
      this.enqueueEvent({
        event_uuid: uuid4(),
        session_uuid: this.activeSession.session_uuid,
        event_type: 'unlock',
        event_timestamp: nowIso,
        active_delta_seconds: 0,
        idle_delta_seconds: 0,
      });
      this.persistSession();
      void this.flushOfflineQueue();
    } else if (kind === 'resume' || kind === 'login') {
      this.activeSession.is_paused = false;
      this.activeSession.last_tick_ms = nowMs;
      this.enqueueEvent({
        event_uuid: uuid4(),
        session_uuid: this.activeSession.session_uuid,
        event_type: 'resume',
        event_timestamp: nowIso,
        active_delta_seconds: 0,
        idle_delta_seconds: 0,
      });
      if (this.activeSession.is_locked) {
        this.enqueueEvent({
          event_uuid: uuid4(),
          session_uuid: this.activeSession.session_uuid,
          event_type: 'lock',
          event_timestamp: new Date(nowMs + 1).toISOString(),
          active_delta_seconds: 0,
          idle_delta_seconds: 0,
        });
      }
      this.persistSession();
      void this.flushOfflineQueue();
    } else if (kind === 'logout') {
      await this.shutdownSession('logout');
    } else if (kind === 'shutdown') {
      await this.shutdownSession('shutdown');
    }
  }

  private async tickHeartbeat(): Promise<void> {
    if (!this.activeSession) return;

    const nowMs = Date.now();
    const elapsedMs = nowMs - this.activeSession.last_tick_ms;

    if (this.activeSession.is_paused) {
      if (!this.activeSession.is_locked && elapsedMs > 60_000) {
        const osIdleSec = await get_system_idle_seconds();
        if (osIdleSec < 60 && this.activeSession) {
          this.activeSession.is_paused = false;
          this.activeSession.is_idle = false;
          this.activeSession.last_tick_ms = nowMs;
          this.enqueueEvent({
            event_uuid: uuid4(),
            session_uuid: this.activeSession.session_uuid,
            event_type: 'resume',
            event_timestamp: new Date(nowMs).toISOString(),
            active_delta_seconds: 0,
            idle_delta_seconds: 0,
            metadata: { reason: 'activity_detected_after_sleep' },
          });
          this.persistSession();
        }
      }
      return;
    }

    // Detect silent OS sleep/standby where heartbeat timers were suspended (>3 min gap)
    if (elapsedMs > 180_000) {
      const gapStartIso = new Date(this.activeSession.last_tick_ms).toISOString();
      const gapEndIso = new Date(nowMs).toISOString();
      this.enqueueEvent({
        event_uuid: uuid4(),
        session_uuid: this.activeSession.session_uuid,
        event_type: 'sleep',
        event_timestamp: gapStartIso,
        active_delta_seconds: 0,
        idle_delta_seconds: 0,
        metadata: { reason: 'silent_suspend_gap' },
      });
      this.enqueueEvent({
        event_uuid: uuid4(),
        session_uuid: this.activeSession.session_uuid,
        event_type: 'resume',
        event_timestamp: gapEndIso,
        active_delta_seconds: 0,
        idle_delta_seconds: 0,
      });
      if (this.activeSession.is_locked) {
        this.enqueueEvent({
          event_uuid: uuid4(),
          session_uuid: this.activeSession.session_uuid,
          event_type: 'lock',
          event_timestamp: new Date(nowMs + 1).toISOString(),
          active_delta_seconds: 0,
          idle_delta_seconds: 0,
        });
      }
      this.activeSession.last_tick_ms = nowMs;
      this.persistSession();
      return;
    }

    const deltaSec = Math.min(180, Math.max(1, Math.round(elapsedMs / 1000)));
    this.activeSession.last_tick_ms = nowMs;

    const osIdleSec = await get_system_idle_seconds();
    const currentlyIdle = osIdleSec >= IDLE_THRESHOLD_SEC || Boolean(this.activeSession.is_locked);

    if (currentlyIdle && !this.activeSession.is_idle) {
      this.activeSession.is_idle = true;
      this.enqueueEvent({
        event_uuid: uuid4(),
        session_uuid: this.activeSession.session_uuid,
        event_type: 'idle_start',
        event_timestamp: new Date(nowMs).toISOString(),
        active_delta_seconds: 0,
        idle_delta_seconds: deltaSec,
      });
    } else if (!currentlyIdle && this.activeSession.is_idle) {
      this.activeSession.is_idle = false;
      this.enqueueEvent({
        event_uuid: uuid4(),
        session_uuid: this.activeSession.session_uuid,
        event_type: 'idle_end',
        event_timestamp: new Date(nowMs).toISOString(),
        active_delta_seconds: deltaSec,
        idle_delta_seconds: 0,
      });
    } else {
      this.enqueueEvent({
        event_uuid: uuid4(),
        session_uuid: this.activeSession.session_uuid,
        event_type: 'heartbeat',
        event_timestamp: new Date(nowMs).toISOString(),
        active_delta_seconds: currentlyIdle ? 0 : deltaSec,
        idle_delta_seconds: currentlyIdle ? deltaSec : 0,
      });
    }

    this.persistSession();
  }

  public enqueueEvent(evt: AttendanceQueueEvent): void {
    // Deduplicate event_uuid locally
    if (this.queue.some((q) => q.event_uuid === evt.event_uuid)) return;
    this.queue.push(evt);
    if (this.queue.length > MAX_QUEUE_LENGTH) {
      const lifecycle = this.queue.filter((q) => LIFECYCLE_EVENTS.has(q.event_type));
      const nonLifecycle = this.queue.filter((q) => !LIFECYCLE_EVENTS.has(q.event_type));
      const keepNon = Math.max(0, MAX_QUEUE_LENGTH - lifecycle.length);
      this.queue = [...lifecycle, ...nonLifecycle.slice(-keepNon)].sort(
        (a, b) => Date.parse(a.event_timestamp) - Date.parse(b.event_timestamp)
      );
    }
    this.persistQueue();
  }

  public async flushOfflineQueue(): Promise<boolean> {
    if (this.syncInFlight || this.queue.length === 0) return true;
    if (apiClient.isLocalSession()) return false;
    if (typeof navigator !== 'undefined' && navigator.onLine === false) return false;

    if (!this.creds || this.creds.employee_id !== this.employeeId) {
      if (this.employeeId && isDesktopApp()) {
        await this.ensureDeviceRegistered(this.employeeId);
      }
    }
    let creds = this.getStoredCredentials();
    if (!creds || creds.employee_id !== this.employeeId) return false;

    if (creds.status !== 'active') {
      const verified = await this.verifyCurrentDevice();
      if (!verified) return false;
      creds = this.getStoredCredentials()!;
    }

    const hw = await this.getDeviceIdentity();
    this.syncInFlight = true;
    try {
      let batchesSent = 0;
      while (this.queue.length > 0 && batchesSent < 50) {
        const batch = this.queue.slice(0, 100);
        await apiClient.post('/attendance/sync', {
          device_registration_id: creds.device_registration_id,
          device_fingerprint_hash: hw.fingerprint_hash,
          device_secret: creds.device_secret,
          events: batch,
        });
        const syncedIds = new Set(batch.map((b) => b.event_uuid));
        this.queue = this.queue.filter((q) => !syncedIds.has(q.event_uuid));
        await this.persistQueueAsync();
        batchesSent += 1;
      }
      return true;
    } catch {
      // Keep queued offline cleanly for next retry
      return false;
    } finally {
      this.syncInFlight = false;
    }
  }

  private async shutdownSessionInternal(reason: 'shutdown' | 'logout' = 'logout'): Promise<void> {
    if (this.activeSession) {
      this.enqueueEvent({
        event_uuid: uuid4(),
        session_uuid: this.activeSession.session_uuid,
        event_type: reason,
        event_timestamp: new Date().toISOString(),
        active_delta_seconds: 0,
        idle_delta_seconds: 0,
      });
      this.activeSession = null;
      await this.persistSessionAsync();
      await this.persistQueueAsync();
      await this.flushOfflineQueue();
    }
    this.disposeTimersOnly();
  }

  public shutdownSession(reason: 'shutdown' | 'logout' = 'logout'): Promise<void> {
    if (this.shutdownInFlight) return this.shutdownInFlight;
    this.shutdownInFlight = this.runSerialized(async () => {
      await this.shutdownSessionInternal(reason);
    }).finally(() => {
      this.shutdownInFlight = null;
    });
    return this.shutdownInFlight;
  }

  private disposeTimersOnly(): void {
    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
    if (this.syncTimer) {
      clearInterval(this.syncTimer);
      this.syncTimer = null;
    }
    this.unlistenPower?.();
    this.unlistenPower = null;
    if (this.onlineHandler && typeof window !== 'undefined') {
      window.removeEventListener('online', this.onlineHandler);
      this.onlineHandler = null;
    }
    this.started = false;
  }
}

export const attendanceService = new DesktopAttendanceService();
