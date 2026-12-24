/**
 * Desktop Attendance Lifecycle, Offline Sync, Multi-Employee Isolation,
 * Sleep/Lock/Shutdown/Restart Recovery, and Electron Auto-Start Validation.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const esbuild = require('../desktop/node_modules/esbuild');

const ROOT = path.resolve(import.meta.dirname, '..');
const SRC = path.join(ROOT, 'desktop', 'src');
const TMP_OUT = path.join(ROOT, 'tests', '.tmp_desktop_attendance_bundle.mjs');

// Simulated Electron DPAPI + AppData + PowerMonitor bridge
const localMap = new Map();
const appDataMap = new Map();
const secureMap = new Map();
const listeners = new Map();
let mockIdleSeconds = 0;
let isOnline = true;
const serverRequests = [];
const serverState = {
  devicesByEmp: new Map(),
  eventsByEmp: new Map(),
  revokedTokens: new Set(),
  tokenSeq: 1,
};

globalThis.localStorage = {
  getItem: (k) => (localMap.has(k) ? localMap.get(k) : null),
  setItem: (k, v) => localMap.set(k, String(v)),
  removeItem: (k) => localMap.delete(k),
  clear: () => localMap.clear(),
};

globalThis.sessionStorage = {
  getItem: (k) => (localMap.has(`sess:${k}`) ? localMap.get(`sess:${k}`) : null),
  setItem: (k, v) => localMap.set(`sess:${k}`, String(v)),
  removeItem: (k) => localMap.delete(`sess:${k}`),
};

Object.defineProperty(globalThis, 'navigator', {
  value: {
    get onLine() {
      return isOnline;
    },
  },
  configurable: true,
});

globalThis.CustomEvent = class CustomEvent {
  constructor(type, init) {
    this.type = type;
    this.detail = init?.detail;
  }
};

globalThis.window = {
  location: { origin: 'app://vcamp' },
  addEventListener: (ev, fn) => {
    const arr = listeners.get(ev) || [];
    arr.push(fn);
    listeners.set(ev, arr);
  },
  removeEventListener: (ev, fn) => {
    const arr = listeners.get(ev) || [];
    listeners.set(
      ev,
      arr.filter((f) => f !== fn)
    );
  },
  dispatchEvent: (evt) => {
    const arr = listeners.get(evt.type) || [];
    for (const fn of arr) fn(evt);
  },
  vcampDesktop: {
    isElectron: true,
    platform: 'win32',
    appVersion: '3.0.0',
    startedMinimized: false,
    getBackendUrl: () => 'http://127.0.0.1:8000/api',
    invoke: async (channel, payload = {}) => {
      if (channel === 'save_app_data') {
        appDataMap.set(payload.key, String(payload.payload ?? ''));
        return true;
      }
      if (channel === 'load_app_data') {
        return appDataMap.has(payload.key) ? appDataMap.get(payload.key) : null;
      }
      if (channel === 'delete_app_data') {
        appDataMap.delete(payload.key);
        return true;
      }
      if (channel === 'save_secure_item') {
        if (!payload.value) secureMap.delete(payload.key);
        else secureMap.set(payload.key, String(payload.value));
        return true;
      }
      if (channel === 'load_secure_item') {
        return secureMap.has(payload.key) ? secureMap.get(payload.key) : null;
      }
      if (channel === 'delete_secure_item') {
        secureMap.delete(payload.key);
        return true;
      }
      if (channel === 'get_device_identity') {
        return {
          fingerprint_hash: 'a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2',
          device_label: 'TEST-WORKSTATION-01',
          os_version: 'Windows (x64)',
        };
      }
      if (channel === 'get_system_idle_seconds') {
        return mockIdleSeconds;
      }
      if (channel === 'cleanup_complete') {
        return true;
      }
      return null;
    },
    on: (channel, fn) => {
      const arr = listeners.get(channel) || [];
      arr.push(fn);
      listeners.set(channel, arr);
      return () => {
        const cur = listeners.get(channel) || [];
        listeners.set(
          channel,
          cur.filter((x) => x !== fn)
        );
      };
    },
    showNotification: () => {},
  },
};

function emitDesktop(channel, payload) {
  for (const fn of listeners.get(channel) || []) {
    fn(payload);
  }
}

// Simulated backend fetch
globalThis.fetch = async (url, options = {}) => {
  if (!isOnline) {
    throw new TypeError('NetworkError when attempting to fetch resource');
  }
  const parsedUrl = new URL(url);
  const body = options.body ? JSON.parse(options.body) : {};
  const authHdr = options.headers?.Authorization || '';
  const token = authHdr.startsWith('Bearer ') ? authHdr.slice(7) : null;
  serverRequests.push({ path: parsedUrl.pathname, method: options.method || 'GET', token, body });

  const jsonResp = (status, data) => ({
    ok: status >= 200 && status < 300,
    status,
    headers: new Map(),
    json: async () => data,
  });

  if (parsedUrl.pathname === '/api/auth/login') {
    const empId = body.login === 'alice@vcamp.ai' ? 101 : 102;
    const tok = `jwt_emp_${empId}_${serverState.tokenSeq++}`;
    return jsonResp(200, {
      access_token: tok,
      employee_id: empId,
      email: body.login,
      username: empId === 101 ? 'alice' : 'bob',
      full_name: empId === 101 ? 'Alice One' : 'Bob Two',
      role: 'EMPLOYEE',
      department: 'Engineering',
    });
  }

  if (parsedUrl.pathname === '/api/auth/me') {
    if (!token || serverState.revokedTokens.has(token) || token.includes('_expired_')) {
      return jsonResp(401, { detail: 'Session expired' });
    }
    const empId = token.includes('emp_101') ? 101 : 102;
    return jsonResp(200, {
      id: empId,
      email: empId === 101 ? 'alice@vcamp.ai' : 'bob@vcamp.ai',
      username: empId === 101 ? 'alice' : 'bob',
      full_name: empId === 101 ? 'Alice One' : 'Bob Two',
      role: 'EMPLOYEE',
      department: 'Engineering',
    });
  }

  if (parsedUrl.pathname === '/api/auth/logout') {
    if (token) serverState.revokedTokens.add(token);
    return jsonResp(200, { message: 'ok' });
  }

  if (parsedUrl.pathname === '/api/attendance/device/register') {
    const empId = token.includes('emp_101') ? 101 : 102;
    const reg = {
      device_registration_id: `DEV-${empId}-001`,
      device_fingerprint_hash: body.device_fingerprint_hash,
      device_secret: `sec_${empId}_${'x'.repeat(24)}`,
      status: 'active',
      device_label: body.device_label,
    };
    serverState.devicesByEmp.set(empId, reg);
    return jsonResp(200, {
      device: {
        device_registration_id: reg.device_registration_id,
        status: 'active',
        device_label: reg.device_label,
      },
      device_secret: reg.device_secret,
      message: 'Device registered and activated.',
    });
  }

  if (parsedUrl.pathname === '/api/attendance/device/verify') {
    const empId = token.includes('emp_101') ? 101 : 102;
    const reg = serverState.devicesByEmp.get(empId);
    if (!reg || reg.device_registration_id !== body.device_registration_id || reg.device_secret !== body.device_secret) {
      return jsonResp(403, { detail: 'Unregistered device' });
    }
    return jsonResp(200, { verified: true, device_registration_id: reg.device_registration_id });
  }

  if (parsedUrl.pathname === '/api/attendance/device/resume-session') {
    const reg = serverState.devicesByEmp.get(body.employee_id);
    if (!reg || reg.device_secret !== body.device_secret) {
      return jsonResp(403, { detail: 'Invalid device secret' });
    }
    if (body.previous_token && serverState.revokedTokens.has(body.previous_token)) {
      return jsonResp(401, { detail: 'Session has been revoked' });
    }
    const tok = `jwt_emp_${body.employee_id}_${serverState.tokenSeq++}`;
    return jsonResp(200, {
      access_token: tok,
      employee_id: body.employee_id,
      email: body.employee_id === 101 ? 'alice@vcamp.ai' : 'bob@vcamp.ai',
      username: body.employee_id === 101 ? 'alice' : 'bob',
      full_name: body.employee_id === 101 ? 'Alice One' : 'Bob Two',
      role: 'EMPLOYEE',
      department: 'Engineering',
    });
  }

  if (parsedUrl.pathname === '/api/attendance/sync') {
    if (!token || serverState.revokedTokens.has(token) || token.includes('_expired_')) {
      return jsonResp(401, { detail: 'Token expired' });
    }
    const empId = token.includes('emp_101') ? 101 : 102;
    const reg = serverState.devicesByEmp.get(empId);
    if (!reg || reg.device_registration_id !== body.device_registration_id || reg.device_secret !== body.device_secret) {
      return jsonResp(403, { detail: 'Device mismatch' });
    }
    const list = serverState.eventsByEmp.get(empId) || [];
    const seen = new Set(list.map((e) => e.event_uuid));
    for (const e of body.events || []) {
      if (!seen.has(e.event_uuid)) {
        seen.add(e.event_uuid);
        list.push(e);
      }
    }
    serverState.eventsByEmp.set(empId, list);
    return jsonResp(200, { synced_events: (body.events || []).length });
  }

  return jsonResp(200, {});
};

await esbuild.build({
  stdin: {
    contents: `
      export * from './services/attendanceService.ts';
      export * from './stores/authStore.ts';
      export * from './services/apiClient.ts';
      export * from './stores/desktopStore.ts';
    `,
    resolveDir: SRC,
    loader: 'ts',
  },
  bundle: true,
  format: 'esm',
  platform: 'browser',
  define: {
    'import.meta.env': JSON.stringify({ PROD: false, DEV: true }),
  },
  outfile: TMP_OUT,
});

const mod = await import(`file:///${TMP_OUT.replace(/\\/g, '/')}`);

try {
  console.log('\nRunning Desktop Attendance Lifecycle & Electron Integration Tests...\n');

  // 1. Electron Main/Preload/Installer static verification
  {
    const mainSrc = fs.readFileSync(path.join(ROOT, 'desktop', 'electron', 'main.cjs'), 'utf8');
    const preloadSrc = fs.readFileSync(path.join(ROOT, 'desktop', 'electron', 'preload.cjs'), 'utf8');
    const nshSrc = fs.readFileSync(path.join(ROOT, 'desktop', 'build', 'installer.nsh'), 'utf8');
    assert.ok(mainSrc.includes('ensureAutoStartDefault'), 'main.cjs must initialize auto-start by default');
    assert.ok(mainSrc.includes('backgroundThrottling: false'), 'main.cjs must disable backgroundThrottling for tray heartbeats');
    assert.ok(mainSrc.includes("powerMonitor.on('shutdown'"), 'main.cjs must handle OS shutdown');
    assert.ok(mainSrc.includes('cleanup_complete'), 'main.cjs must wait for cleanup_complete IPC');
    assert.ok(preloadSrc.includes("'cleanup_complete'"), 'preload.cjs must allowlist cleanup_complete');
    assert.ok(nshSrc.includes('Software\\Microsoft\\Windows\\CurrentVersion\\Run'), 'installer.nsh must register Windows auto-start');
    assert.equal(mod.DEFAULT_DESKTOP_SETTINGS.startWithWindows, true, 'Default startWithWindows must be true');
    console.log('  OK: 1. Electron auto-start, tray throttling, power events & NSIS startup verified');
  }

  // 2. Employee 1 (Alice) signs in -> auto-registers device & starts session immediately
  {
    const ok = await mod.useAuthStore.getState().login('alice@vcamp.ai', 'Pass@12345');
    assert.equal(ok, true);
    await mod.attendanceService.startForEmployee(101);
    const aliceEvents = serverState.eventsByEmp.get(101) || [];
    assert.ok(aliceEvents.some((e) => e.event_type === 'startup'), 'Alice startup event must sync immediately');
    assert.equal(mod.attendanceService.getPendingQueueLength(), 0);
    console.log('  OK: 2. Automatic device registration & startup attendance sync verified');
  }

  // 3. Sleep, resume, lock, unlock & offline queueing + reconnect sync
  {
    emitDesktop('vcamp:os-power-event', { kind: 'sleep' });
    await new Promise((r) => setTimeout(r, 30));
    emitDesktop('vcamp:os-power-event', { kind: 'resume' });
    await new Promise((r) => setTimeout(r, 30));

    // Drop internet -> queue events offline -> reconnect -> flush
    isOnline = false;
    emitDesktop('vcamp:os-power-event', { kind: 'lock' });
    await new Promise((r) => setTimeout(r, 30));
    emitDesktop('vcamp:os-power-event', { kind: 'unlock' });
    await new Promise((r) => setTimeout(r, 30));
    assert.ok(mod.attendanceService.getPendingQueueLength() >= 2, 'Offline events must queue locally');

    isOnline = true;
    emitDesktop('online', {});
    await new Promise((r) => setTimeout(r, 50));
    assert.equal(mod.attendanceService.getPendingQueueLength(), 0, 'Offline queue must flush on reconnect');

    const aliceEvents = serverState.eventsByEmp.get(101) || [];
    const types = aliceEvents.map((e) => e.event_type);
    assert.ok(types.includes('sleep') && types.includes('resume') && types.includes('lock') && types.includes('unlock'));
    console.log('  OK: 3. Sleep/resume/lock/unlock & offline queue reconnect sync verified');
  }

  // 4. Expired JWT recovery via /attendance/device/resume-session
  {
    mod.apiClient.setToken('jwt_emp_101_expired_999');
    const authed = await mod.useAuthStore.getState().checkAuth();
    assert.equal(authed, true, 'Expired JWT must seamlessly resume via DPAPI device credentials');
    assert.ok(!mod.apiClient.getToken().includes('_expired_'), 'Token must be refreshed');
    console.log('  OK: 4. Seamless JWT refresh via DPAPI device credentials verified');
  }

  // 5. Offline boot startup (app boots with no internet) -> starts tracking & syncs later
  {
    // Simulate OS shutdown breadcrumb before restart while offline
    await mod.attendanceService.shutdownSession('shutdown');
    // Force offline boot via checkAuth()
    isOnline = false;
    const authedOffline = await mod.useAuthStore.getState().checkAuth();
    assert.equal(authedOffline, true, 'checkAuth must allow offline startup using cached DPAPI session');
    await mod.attendanceService.startForEmployee(101);
    assert.ok(mod.attendanceService.getPendingQueueLength() >= 1, 'Offline startup must queue startup event');

    isOnline = true;
    const flushed = await mod.attendanceService.flushOfflineQueue();
    assert.equal(flushed, true);
    assert.equal(mod.attendanceService.getPendingQueueLength(), 0);
    console.log('  OK: 5. Offline boot recovery & queued startup sync verified');
  }

  // 6. Multi-employee isolation on the same workstation (Alice signs out -> Bob signs in)
  {
    await mod.useAuthStore.getState().logout();
    const aliceEvents = serverState.eventsByEmp.get(101) || [];
    assert.equal(aliceEvents[aliceEvents.length - 1].event_type, 'logout', 'Logout must stop Alice session');

    const bobOk = await mod.useAuthStore.getState().login('bob@vcamp.ai', 'Pass@12345');
    assert.equal(bobOk, true);
    await mod.attendanceService.startForEmployee(102);

    const bobEvents = serverState.eventsByEmp.get(102) || [];
    assert.ok(bobEvents.some((e) => e.event_type === 'startup'), 'Bob must start independent attendance session');
    const aliceSessionIds = new Set(aliceEvents.map((e) => e.session_uuid));
    for (const be of bobEvents) {
      assert.ok(!aliceSessionIds.has(be.session_uuid), 'Bob and Alice must never share session_uuid');
    }
    await mod.attendanceService.shutdownSession('shutdown');
    console.log('  OK: 6. Multi-employee isolation & clean logout/shutdown verified');
  }

  console.log('\nALL DESKTOP ATTENDANCE LIFECYCLE TESTS PASSED!\n');
} finally {
  if (fs.existsSync(TMP_OUT)) fs.unlinkSync(TMP_OUT);
}
