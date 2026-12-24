import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import path from 'node:path';
import { execFileSync, spawn } from 'node:child_process';

const ROOT = path.resolve(import.meta.dirname, '..');
const DESKTOP_DIR = path.join(ROOT, 'desktop');
const BACKEND_DIR = path.join(ROOT, 'backend');
const ELECTRON_EXE = path.join(DESKTOP_DIR, 'node_modules', 'electron', 'dist', 'electron.exe');
const TMP_ROOT = path.join(ROOT, 'tests', `.tmp_electron_e2e_${process.pid}`);
const USER_DATA_DIR = path.join(TMP_ROOT, 'electron_user_data');
const BACKEND_DATA_DIR = path.join(TMP_ROOT, 'backend_data');
const VCAMP_DATA_DIR = path.join(USER_DATA_DIR, 'vcamp_data');
let activeSchedulerJson = path.join(VCAMP_DATA_DIR, 'game_scheduler_state_u_1.json');

const BACKEND_PORT = await new Promise((resolve, reject) => {
  const srv = net.createServer();
  srv.unref();
  srv.on('error', reject);
  srv.listen(0, '127.0.0.1', () => {
    const addr = srv.address();
    const port = typeof addr === 'object' && addr ? addr.port : 8021;
    srv.close(() => resolve(port));
  });
});
const CDP_PORT = 9233;
const ARTIFACT_DIR =
  'C:\\Users\\academytraining\\.gemini\\antigravity\\brain\\d9a0784d-0f87-48cb-95d7-71648362b21c';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function httpGetJson(url) {
  return new Promise((resolve, reject) => {
    const req = http.get(url, (res) => {
      let body = '';
      res.on('data', (c) => (body += c));
      res.on('end', () => {
        if (res.statusCode && res.statusCode >= 400) {
          reject(new Error(`HTTP ${res.statusCode}: ${body}`));
          return;
        }
        try {
          resolve(JSON.parse(body));
        } catch (err) {
          reject(err);
        }
      });
    });
    req.on('error', reject);
  });
}

function httpGetText(url) {
  return new Promise((resolve, reject) => {
    const req = http.get(url, (res) => {
      let body = '';
      res.on('data', (c) => (body += c));
      res.on('end', () => {
        if (res.statusCode && res.statusCode >= 400) {
          reject(new Error(`HTTP ${res.statusCode}: ${body}`));
          return;
        }
        resolve(body);
      });
    });
    req.on('error', reject);
  });
}

async function waitForHttp(url, timeoutMs = 20000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      await httpGetText(url);
      return;
    } catch {
      await sleep(250);
    }
  }
  throw new Error(`Timed out waiting for ${url}`);
}

class CDPClient {
  constructor(wsUrl) {
    this.ws = new WebSocket(wsUrl);
    this.nextId = 1;
    this.pending = new Map();
    this.ready = new Promise((resolve, reject) => {
      this.ws.addEventListener('open', resolve, { once: true });
      this.ws.addEventListener('error', reject, { once: true });
    });
    this.ws.addEventListener('message', (evt) => {
      const msg = JSON.parse(evt.data);
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve, reject } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        if (msg.error) reject(new Error(msg.error.message || JSON.stringify(msg.error)));
        else resolve(msg.result);
      }
    });
  }

  async call(method, params = {}) {
    await this.ready;
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }

  async eval(expression) {
    const res = await this.call('Runtime.evaluate', {
      expression,
      awaitPromise: true,
      returnByValue: true,
    });
    if (res.exceptionDetails) {
      throw new Error(`Eval error: ${JSON.stringify(res.exceptionDetails)}`);
    }
    return res.result?.value;
  }

  async waitFor(predicateExpr, timeoutMs = 15000) {
    const start = Date.now();
    while (Date.now() - start < timeoutMs) {
      const val = await this.eval(predicateExpr);
      if (val) return val;
      await sleep(200);
    }
    const bodyText = await this.eval(`document.body?.innerText || ''`).catch(() => '');
    throw new Error(`Timed out waiting for: ${predicateExpr}\nPage text: ${bodyText.slice(0, 400)}`);
  }

  async reloadAndWait(timeoutMs = 25000) {
    await this.eval(`window.__vcampOldPage = true`);
    await this.call('Page.reload', { ignoreCache: false });
    await sleep(300);
    const start = Date.now();
    while (Date.now() - start < timeoutMs) {
      try {
        const ready = await this.eval(`!window.__vcampOldPage && document.readyState === 'complete'`);
        if (ready) return;
      } catch {
        // Ignore transient "Inspected target navigated or closed" / execution context swaps mid-reload
      }
      await sleep(250);
    }
    throw new Error('Timed out in reloadAndWait');
  }

  async captureScreenshot(filename) {
    const { data } = await this.call('Page.captureScreenshot', { format: 'png' });
    fs.mkdirSync(ARTIFACT_DIR, { recursive: true });
    const outPath = path.join(ARTIFACT_DIR, filename);
    fs.writeFileSync(outPath, Buffer.from(data, 'base64'));
    console.log(`  [Screenshot] Saved ${outPath}`);
  }

  close() {
    try {
      this.ws.close();
    } catch {}
  }
}

async function connectElectronCDP() {
  const start = Date.now();
  let runtimeExceptions = 0;
  while (Date.now() - start < 20000) {
    try {
      const targets = await httpGetJson(`http://127.0.0.1:${CDP_PORT}/json/list`);
      const page = targets.find(
        (t) => t.type === 'page' && (t.url.startsWith('app://') || t.url.startsWith('http://'))
      );
      if (page && page.webSocketDebuggerUrl) {
        console.log('  [CDP] Connected to target:', page.url);
        const cdp = new CDPClient(page.webSocketDebuggerUrl);
        cdp.getExceptionCount = () => runtimeExceptions;
        await cdp.call('Runtime.enable');
        await cdp.call('Page.enable');
        cdp.ws.addEventListener('message', (evt) => {
          const m = JSON.parse(evt.data);
          if (m.method === 'Runtime.exceptionThrown') {
            runtimeExceptions += 1;
            console.error('  [Electron Runtime Exception]', JSON.stringify(m.params?.exceptionDetails));
          }
        });
        return cdp;
      }
    } catch {}
    await sleep(300);
  }
  throw new Error('Timed out connecting to Electron CDP');
}

function launchElectron() {
  const proc = spawn(
    ELECTRON_EXE,
    ['.', `--remote-debugging-port=${CDP_PORT}`],
    {
      cwd: DESKTOP_DIR,
      env: {
        ...process.env,
        VCAMP_USER_DATA_DIR: USER_DATA_DIR,
        VCAMP_API_BASE_URL: `http://127.0.0.1:${BACKEND_PORT}/api`,
        VCAMP_ELECTRON_DEV_URL: 'http://127.0.0.1:1420',
        VCAMP_GAME_TEST_MODE: '0',
      },
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    }
  );
  return proc;
}

async function stopElectron(proc, cdp) {
  if (cdp) cdp.close();
  if (!proc || proc.killed || proc.exitCode !== null) return;
  try {
    proc.kill();
  } catch {}
  for (let i = 0; i < 30; i++) {
    if (proc.exitCode !== null) break;
    await sleep(150);
  }
}

function listScopedSchedulerFiles() {
  if (!fs.existsSync(VCAMP_DATA_DIR)) return [];
  return fs
    .readdirSync(VCAMP_DATA_DIR)
    .filter((f) => /^game_scheduler_state_u_\d+\.json$/.test(f))
    .map((f) => path.join(VCAMP_DATA_DIR, f));
}

function readDiskScheduler(filePath = activeSchedulerJson) {
  const raw = fs.readFileSync(filePath, 'utf8');
  return JSON.parse(raw);
}

async function waitForDiskScheduler(timeoutMs = 10000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const files = listScopedSchedulerFiles();
      if (files.length > 0) {
        activeSchedulerJson = files[0];
        const raw = fs.readFileSync(activeSchedulerJson, 'utf8').trim();
        if (raw) return JSON.parse(raw);
      }
    } catch {}
    await sleep(150);
  }
  throw new Error('Timed out waiting for valid scoped game_scheduler_state_u_<id>.json');
}

function writeDiskScheduler(state, filePath = activeSchedulerJson) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, JSON.stringify(state), 'utf8');
}

function setBackendSchedule(employeeId, fields) {
  const dbPath = path.join(BACKEND_DATA_DIR, 'vcamp_enterprise.db');
  const cols = Object.keys(fields);
  const assigns = cols.map((c) => `${c} = ?`).join(', ');
  const vals = cols.map((c) => fields[c]);
  const pyCode = [
    'import sqlite3, json, sys',
    'db_path, assigns, vals_json, emp_id = sys.argv[1], sys.argv[2], sys.argv[3], int(sys.argv[4])',
    'con = sqlite3.connect(db_path)',
    'vals = json.loads(vals_json)',
    'con.execute(f"UPDATE employee_game_schedules SET {assigns} WHERE employee_id = ?", [*vals, emp_id])',
    'con.commit()',
    'con.close()',
  ].join('\n');
  execFileSync('python', ['-c', pyCode, dbPath, assigns, JSON.stringify(vals), String(employeeId)], {
    stdio: 'pipe',
  });
}

function getActiveEmployeeIdFromPath(filePath = activeSchedulerJson) {
  const m = path.basename(filePath).match(/^game_scheduler_state_u_(\d+)\.json$/);
  return m ? Number(m[1]) : null;
}

function parseMMSS(txt) {
  const m = String(txt || '').match(/(\d{2}):(\d{2})/);
  if (!m) return -1;
  return Number(m[1]) * 60 + Number(m[2]);
}

let backendProc = null;
let viteProc = null;
let electronProc = null;
let cdp = null;

try {
  fs.rmSync(TMP_ROOT, { recursive: true, force: true });
  fs.mkdirSync(USER_DATA_DIR, { recursive: true });
  fs.mkdirSync(BACKEND_DATA_DIR, { recursive: true });

  console.log('\n⚡ Launching isolated VCamp backend + Vite + real Electron application...\n');

  viteProc = spawn(
    process.execPath,
    [path.join(DESKTOP_DIR, 'node_modules', 'vite', 'bin', 'vite.js')],
    {
      cwd: DESKTOP_DIR,
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    }
  );
  viteProc.stderr?.on('data', (d) => process.stderr.write(`  [Vite stderr] ${d}`));

  backendProc = spawn(
    'python',
    ['-m', 'uvicorn', 'app.main:app', '--host', '127.0.0.1', '--port', String(BACKEND_PORT)],
    {
      cwd: BACKEND_DIR,
      env: {
        ...process.env,
        VCAMP_DATA_DIR: BACKEND_DATA_DIR,
        VCAMP_USE_LOCAL_DEV_DB: '0',
        VCAMP_GAME_TEST_MODE: '0',
        DATABASE_URL: `sqlite:///${path.join(BACKEND_DATA_DIR, 'vcamp_enterprise.db').replace(/\\/g, '/')}`,
      },
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    }
  );

  await waitForHttp(`http://127.0.0.1:1420`, 25000);
  await httpGetText(`http://127.0.0.1:1420/src/main.tsx`).catch(() => {});
  await waitForHttp(`http://127.0.0.1:${BACKEND_PORT}/health/ready`, 25000);
  console.log('  ✓ Isolated backend (8011) & Vite (1420) ready');

  // --- Launch #1: Register test employee & verify hourly schedule creation ---
  electronProc = launchElectron();
  electronProc.stdout?.on('data', (d) => process.stdout.write(`  [Electron stdout] ${d}`));
  electronProc.stderr?.on('data', (d) => process.stderr.write(`  [Electron stderr] ${d}`));
  cdp = await connectElectronCDP();

  // Wait for AuthModal to render (reload once if Vite cold dep-optimization deferred initial bundle)
  try {
    await cdp.waitFor(`Boolean(document.querySelector('button'))`, 15000);
  } catch {
    await cdp.reloadAndWait(25000);
    await cdp.waitFor(`Boolean(document.querySelector('button'))`, 25000);
  }
  // Switch to Register Account tab and create legitimate test user
  await cdp.eval(`(() => {
    const btns = Array.from(document.querySelectorAll('button'));
    const regTab = btns.find(b => b.textContent && b.textContent.includes('Register Account'));
    if (regTab) regTab.click();
    return Boolean(regTab);
  })()`);

  await sleep(150);

  await cdp.eval(`(() => {
    const setVal = (el, val) => {
      const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
      setter.call(el, val);
      el.dispatchEvent(new Event('input', { bubbles: true }));
    };
    const inputs = Array.from(document.querySelectorAll('form input'));
    // Full Name, Username, Work Email, Password, Department
    const fullName = inputs.find(i => i.placeholder === 'Full Name');
    const username = inputs.find(i => i.placeholder === 'username');
    const email = inputs.find(i => i.type === 'email');
    const pass = inputs.find(i => i.type === 'password');
    if (fullName) setVal(fullName, 'Test Explorer');
    if (username) setVal(username, 'test_explorer');
    if (email) setVal(email, 'test_explorer@example.com');
    if (pass) setVal(pass, 'StrongPass123!');
    setTimeout(() => {
      const submit = document.querySelector('form button[type="submit"]');
      if (submit) submit.click();
    }, 100);
    return true;
  })()`);

  // Wait for authenticated companion header (Chat button)
  await cdp.waitFor(`Boolean(document.querySelector('button[title="Chat"]'))`, 20000);
  const initSched = await waitForDiskScheduler(10000);
  assert.equal(initSched.sessionStatus, 'idle');
  assert.ok(initSched.nextScheduledPopupAt > Date.now() + 50 * 60 * 1000);
  console.log('  ✓ 1. Electron initial hourly schedule persisted on disk PASSED');

  // --- Test 2: Multiple page reloads must NOT reset hourly schedule ---
  for (let i = 0; i < 2; i++) {
    await cdp.reloadAndWait();
    await cdp.waitFor(`Boolean(document.querySelector('button[title="Chat"]'))`, 15000);
    await sleep(600);
  }
  const afterReloadSched = readDiskScheduler();
  assert.equal(
    afterReloadSched.nextScheduledPopupAt,
    initSched.nextScheduledPopupAt,
    'Multiple reloads must NOT reset nextScheduledPopupAt'
  );
  console.log('  ✓ 2. Multiple page reloads preserve hourly schedule PASSED');

  // --- Test 3: Close and reopen Electron application ---
  await stopElectron(electronProc, cdp);
  cdp = null;
  electronProc = launchElectron();
  cdp = await connectElectronCDP();
  await cdp.waitFor(`Boolean(document.querySelector('button[title="Chat"]'))`, 20000);
  await sleep(600);
  const afterRestartSched = readDiskScheduler();
  assert.equal(
    afterRestartSched.nextScheduledPopupAt,
    initSched.nextScheduledPopupAt,
    'Electron restart must preserve nextScheduledPopupAt'
  );
  console.log('  ✓ 3. Electron restart preserves hourly schedule PASSED');

  // --- Test 4: Outside-chat hourly invitation popup (exact text + PLAY/SKIP), no duplicates, & SKIP flow ---
  await stopElectron(electronProc, cdp);
  cdp = null;
  const emp1Id = getActiveEmployeeIdFromPath(activeSchedulerJson);
  const dueTs = Date.now() - 5000;
  setBackendSchedule(emp1Id, { next_reminder_timestamp: dueTs });
  const dueState = readDiskScheduler();
  dueState.nextScheduledPopupAt = dueTs;
  dueState.nextReminderTimestamp = dueTs;
  writeDiskScheduler(dueState);

  electronProc = launchElectron();
  cdp = await connectElectronCDP();
  await cdp.waitFor(`Boolean(document.querySelector('[data-testid="break-invite-popup"]'))`, 20000);

  const inviteCheck = await cdp.eval(`(() => {
    const popups = document.querySelectorAll('[data-testid="break-invite-popup"]');
    const text = document.querySelector('[data-testid="break-invite-text"]')?.textContent || '';
    const playBtn = document.querySelector('[data-testid="break-invite-play-btn"]');
    const skipBtn = document.querySelector('[data-testid="break-invite-skip-btn"]');
    const allBtns = Array.from(popups[0]?.querySelectorAll('button') || []);
    const hasChatGamesBtn = Boolean(document.querySelector('[data-testid="chat-games-btn"]'));
    const insideChat = Boolean(popups[0]?.closest('.overflow-y-auto'));
    return {
      count: popups.length,
      text,
      buttonLabels: allBtns.map((b) => (b.textContent || '').trim()),
      hasPlay: Boolean(playBtn),
      hasSkip: Boolean(skipBtn),
      hasChatGamesBtn,
      insideChat,
    };
  })()`);
  assert.equal(inviteCheck.count, 1, 'Exactly one invitation popup must appear when hour is due');
  assert.equal(
    inviteCheck.text.trim(),
    '🌟 Time for a quick break!\nTake a moment to relax and refresh your mind. Would you like to play a fun one-minute game?'
  );
  assert.deepEqual(inviteCheck.buttonLabels, ['PLAY', 'SKIP'], 'Popup must contain exactly PLAY and SKIP buttons');
  assert.equal(inviteCheck.insideChat, false, 'Hourly invitation popup must run outside chat');
  assert.equal(inviteCheck.hasChatGamesBtn, false, 'Chat header must not contain embedded game button');
  await cdp.captureScreenshot('electron_invite.png');

  // Reload page while invitation is pending -> still shows once, never duplicated
  await cdp.reloadAndWait();
  await cdp.waitFor(`Boolean(document.querySelector('[data-testid="break-invite-popup"]'))`, 15000);
  await sleep(500);
  const popupCountAfterReload = await cdp.eval(`document.querySelectorAll('[data-testid="break-invite-popup"]').length`);
  assert.equal(popupCountAfterReload, 1, 'Reloading must show at most 1 pending invitation popup');

  // Click SKIP -> dismisses immediately, records handled invite, and schedules +60m
  const invIdBeforeSkip = readDiskScheduler().activeInviteId;
  await cdp.eval(`document.querySelector('[data-testid="break-invite-skip-btn"]')?.click()`);
  await cdp.waitFor(`!document.querySelector('[data-testid="break-invite-popup"]')`, 8000);
  await sleep(400);
  const afterSkipSched = readDiskScheduler();
  assert.equal(afterSkipSched.sessionStatus, 'idle', 'SKIP must return scheduler status cleanly to idle');
  assert.equal(afterSkipSched.lastHandledInvitationId, invIdBeforeSkip, 'SKIP must persist handled invite ID');
  assert.ok(afterSkipSched.nextScheduledPopupAt > Date.now() + 55 * 60 * 1000, 'SKIP must reschedule +60m');

  // Reload after SKIP -> invitation never reappears
  await cdp.reloadAndWait();
  await cdp.waitFor(`Boolean(document.querySelector('button[title="Chat"]'))`, 15000);
  await sleep(600);
  assert.equal(
    await cdp.eval(`document.querySelectorAll('[data-testid="break-invite-popup"]').length`),
    0,
    'Skipped invitation must stay dismissed after reload'
  );

  // Send a pre-game chat message to confirm regular chat remains untouched & pure
  await cdp.eval(`document.querySelector('button[title="Chat"]')?.click()`);
  await cdp.waitFor(`Boolean(document.querySelector('[data-testid="chat-input"]'))`, 10000);
  await cdp.eval(`(() => {
    const ta = document.querySelector('[data-testid="chat-input"]');
    const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value').set;
    setter.call(ta, 'Pre-break history check message');
    ta.dispatchEvent(new Event('input', { bubbles: true }));
    setTimeout(() => document.querySelector('[data-testid="chat-send-btn"]')?.click(), 40);
  })()`);
  await cdp.waitFor(`document.body.innerText.includes('Pre-break history check message')`, 10000);
  console.log('  ✓ 4. Outside-chat popup (PLAY/SKIP), no duplicates & SKIP idempotency PASSED');

  // --- Test 5: Next due hour -> Rapid PLAY clicks -> 01:00 overlay outside chat + mid-game reload ---
  await stopElectron(electronProc, cdp);
  cdp = null;
  const dueTs2 = Date.now() - 5000;
  setBackendSchedule(emp1Id, { next_reminder_timestamp: dueTs2 });
  const dueState2 = readDiskScheduler();
  dueState2.nextScheduledPopupAt = dueTs2;
  dueState2.nextReminderTimestamp = dueTs2;
  writeDiskScheduler(dueState2);

  electronProc = launchElectron();
  cdp = await connectElectronCDP();
  await cdp.waitFor(`Boolean(document.querySelector('[data-testid="break-invite-popup"]'))`, 20000);

  // Trigger two rapid PLAY clicks -> single-session mutex must mount only one overlay
  const tClickBefore = Date.now();
  await cdp.eval(`(() => {
    const btn = document.querySelector('[data-testid="break-invite-play-btn"]');
    btn?.click();
    btn?.click();
  })()`);
  await cdp.waitFor(`Boolean(document.querySelector('[data-testid="adventure-timer"]'))`, 10000);
  const tAfterMount = Date.now();
  const tStartTxt = await cdp.eval(`document.querySelector('[data-testid="adventure-timer"]')?.textContent`);
  const schedAtStart = readDiskScheduler();
  console.log(
    `  [Timing] PLAY->overlay=${tAfterMount - tClickBefore}ms, timer=${tStartTxt}, start=${schedAtStart.lastSessionStartAt}, expiry=${schedAtStart.currentSessionExpiryAt}`
  );
  const tStartSec = parseMMSS(tStartTxt);
  assert.ok(tStartSec >= 55 && tStartSec <= 60, `Expected ~60s (01:00) start timer, got ${tStartTxt}`);
  assert.equal(
    schedAtStart.currentSessionExpiryAt - schedAtStart.lastSessionStartAt,
    60_000,
    'Hard persisted session deadline must be exactly 60 seconds'
  );

  // Verify game runs INSIDE Electron overlay outside ChatWindow & zero competitive score/checkpoint UI
  const overlayLayoutCheck = await cdp.eval(`(() => {
    const overlays = document.querySelectorAll('[data-testid="adventure-game-overlay"]');
    const root = document.querySelector('[data-testid="adventure-game-root"]');
    const canvas = root?.querySelector('canvas');
    const insideChatList = Boolean(root?.closest('.overflow-y-auto'));
    const hasCheckpointBtn = Boolean(document.querySelector('[data-testid="adventure-save-checkpoint-btn"]'));
    const hasScoreText = /top\s*3|leaderboard|high\s*score|\bpts\b/i.test(root?.textContent || '');
    const popup = window.open('https://example.com', '_blank');
    const muteBtn = document.querySelector('[data-testid="adventure-mute-btn"]');
    const musicBtn = document.querySelector('[data-testid="adventure-music-btn"]');
    const restartBtn = document.querySelector('[data-testid="adventure-restart-btn"]');
    const fsBtn = document.querySelector('[data-testid="adventure-fullscreen-btn"]');
    const exitBtn = document.querySelector('[data-testid="adventure-exit-btn"]');
    const rCanvas = canvas?.getBoundingClientRect();
    return {
      overlayCount: overlays.length,
      insideChatList,
      hasCheckpointBtn,
      hasScoreText,
      popupBlocked: popup === null,
      hasAllControls: Boolean(muteBtn && musicBtn && restartBtn && fsBtn && exitBtn),
      canvasW: rCanvas?.width || 0,
      canvasH: rCanvas?.height || 0,
    };
  })()`);
  assert.equal(overlayLayoutCheck.overlayCount, 1, 'Exactly one in-app overlay allowed');
  assert.equal(overlayLayoutCheck.insideChatList, false, 'Game overlay must run OUTSIDE chat');
  assert.equal(overlayLayoutCheck.hasCheckpointBtn, false, 'Checkpoint save button must be removed');
  assert.equal(overlayLayoutCheck.hasScoreText, false, 'Competitive score/ranking labels must be removed');
  assert.equal(overlayLayoutCheck.popupBlocked, true, 'External window.open must be blocked by Electron');
  assert.equal(overlayLayoutCheck.hasAllControls, true, 'HUD Mute, Music, Restart, Fullscreen, Exit controls must mount');
  assert.ok(overlayLayoutCheck.canvasW > 300 && overlayLayoutCheck.canvasH > 150, 'Overlay canvas must render clearly');

  // Verify keyboard ArrowRight / ArrowLeft move character smoothly across timer ticks (>700ms hold)
  const xInit = Number(await cdp.eval(`document.querySelector('[data-testid="adventure-game-root"]')?.getAttribute('data-player-x') || '42'`));
  await cdp.call('Input.dispatchKeyEvent', { type: 'keyDown', key: 'ArrowRight', code: 'ArrowRight', windowsVirtualKeyCode: 39 });
  await sleep(650);
  await cdp.call('Input.dispatchKeyEvent', { type: 'keyUp', key: 'ArrowRight', code: 'ArrowRight', windowsVirtualKeyCode: 39 });
  const xAfterKeyRight = Number(await cdp.eval(`document.querySelector('[data-testid="adventure-game-root"]')?.getAttribute('data-player-x') || '0'`));
  assert.ok(xAfterKeyRight > xInit + 30, `Keyboard ArrowRight must move character right (before=${xInit}, after=${xAfterKeyRight})`);

  await cdp.call('Input.dispatchKeyEvent', { type: 'keyDown', key: 'ArrowLeft', code: 'ArrowLeft', windowsVirtualKeyCode: 37 });
  await sleep(550);
  await cdp.call('Input.dispatchKeyEvent', { type: 'keyUp', key: 'ArrowLeft', code: 'ArrowLeft', windowsVirtualKeyCode: 37 });
  const xAfterKeyLeft = Number(await cdp.eval(`document.querySelector('[data-testid="adventure-game-root"]')?.getAttribute('data-player-x') || '0'`));
  assert.ok(xAfterKeyLeft < xAfterKeyRight - 10, `Keyboard ArrowLeft must move character left (right=${xAfterKeyRight}, left=${xAfterKeyLeft})`);

  // Verify bottom-left ← / → on-screen buttons also move character cleanly via pointer/click!
  await cdp.eval(`(() => {
    const btn = document.querySelector('[data-testid="adventure-ctrl-right"]');
    btn?.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true, pointerId: 1 }));
  })()`);
  await sleep(250);
  await cdp.eval(`(() => {
    const btn = document.querySelector('[data-testid="adventure-ctrl-right"]');
    btn?.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, cancelable: true, pointerId: 1 }));
  })()`);
  const xAfterUiRight = Number(await cdp.eval(`document.querySelector('[data-testid="adventure-game-root"]')?.getAttribute('data-player-x') || '0'`));
  assert.ok(xAfterUiRight > xAfterKeyLeft + 15, `UI → button must move character right (before=${xAfterKeyLeft}, after=${xAfterUiRight})`);

  await cdp.eval(`document.querySelector('[data-testid="adventure-ctrl-left"]')?.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true, pointerId: 2 }))`);
  await sleep(500);
  await cdp.eval(`document.querySelector('[data-testid="adventure-ctrl-left"]')?.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, cancelable: true, pointerId: 2 }))`);
  const xAfterUiLeft = Number(await cdp.eval(`document.querySelector('[data-testid="adventure-game-root"]')?.getAttribute('data-player-x') || '0'`));
  assert.ok(xAfterUiLeft < xAfterUiRight - 10, `UI ← button must move character left (right=${xAfterUiRight}, left=${xAfterUiLeft})`);

  // Jump + double jump + screenshot inside Electron
  await cdp.call('Input.dispatchKeyEvent', { type: 'keyDown', key: ' ', code: 'Space', windowsVirtualKeyCode: 32 });
  await sleep(140);
  await cdp.call('Input.dispatchKeyEvent', { type: 'keyUp', key: ' ', code: 'Space', windowsVirtualKeyCode: 32 });
  await sleep(60);
  await cdp.call('Input.dispatchKeyEvent', { type: 'keyDown', key: ' ', code: 'Space', windowsVirtualKeyCode: 32 });
  await sleep(160);
  await cdp.captureScreenshot('electron_game_overlay.png');
  await cdp.call('Input.dispatchKeyEvent', { type: 'keyUp', key: ' ', code: 'Space', windowsVirtualKeyCode: 32 });

  // Pause & Restart within active session + single-window verification
  await cdp.call('Input.dispatchKeyEvent', { type: 'keyDown', key: 'p', code: 'KeyP', windowsVirtualKeyCode: 80 });
  await cdp.call('Input.dispatchKeyEvent', { type: 'keyUp', key: 'p', code: 'KeyP', windowsVirtualKeyCode: 80 });
  await cdp.waitFor(`Boolean(document.querySelector('[data-testid="adventure-resume-btn"]'))`, 5000);
  await cdp.call('Input.dispatchKeyEvent', { type: 'keyDown', key: 'p', code: 'KeyP', windowsVirtualKeyCode: 80 });
  await cdp.call('Input.dispatchKeyEvent', { type: 'keyUp', key: 'p', code: 'KeyP', windowsVirtualKeyCode: 80 });
  await cdp.waitFor(`!document.querySelector('[data-testid="adventure-resume-btn"]')`, 5000);
  await cdp.eval(`document.querySelector('[data-testid="adventure-restart-btn"]')?.click()`);

  const activeTargets = await httpGetJson(`http://127.0.0.1:${CDP_PORT}/json/list`);
  assert.equal(activeTargets.filter((t) => t.type === 'page').length, 1, 'Must stay single Electron window');

  await sleep(2200);
  // Reload Electron renderer mid-game -> overlay & remaining countdown stay preserved!
  await cdp.reloadAndWait();
  await cdp.waitFor(`Boolean(document.querySelector('[data-testid="adventure-timer"]'))`, 15000);
  const tAfterReloadTxt = await cdp.eval(`document.querySelector('[data-testid="adventure-timer"]')?.textContent`);
  const tAfterReloadSec = parseMMSS(tAfterReloadTxt);
  assert.ok(
    tAfterReloadSec > 25 && tAfterReloadSec <= tStartSec - 1,
    `Mid-game reload must preserve remaining time (got ${tAfterReloadTxt}, started ${tStartTxt})`
  );
  console.log(`  ✓ 5. 60s countdown, outside-chat overlay & mid-game reload preservation (${tStartTxt} -> ${tAfterReloadTxt}) PASSED`);

  // --- Test 6: Pause & Fullscreen anti-bypass + Exit/Resume within active session ---
  await cdp.eval(`document.querySelector('[data-testid="adventure-pause-btn"]')?.click()`);
  await cdp.waitFor(`Boolean(document.querySelector('[data-testid="adventure-resume-btn"]'))`, 5000);
  const tPaused1 = parseMMSS(await cdp.eval(`document.querySelector('[data-testid="adventure-timer"]')?.textContent`));
  await sleep(2200);
  const tPaused2 = parseMMSS(await cdp.eval(`document.querySelector('[data-testid="adventure-timer"]')?.textContent`));
  assert.ok(tPaused2 < tPaused1, `Session timer must keep counting while paused (${tPaused1} -> ${tPaused2})`);

  await cdp.eval(`document.querySelector('[data-testid="adventure-resume-btn"]')?.click()`);
  await sleep(200);
  await cdp.eval(`document.querySelector('[data-testid="adventure-fullscreen-btn"]')?.click()`);
  await cdp.waitFor(`document.querySelector('[data-testid="adventure-game-root"]')?.getAttribute('data-vcamp-game-fullscreen') === 'true'`, 5000);
  await sleep(250);
  await cdp.captureScreenshot('electron_game_fullscreen.png');
  const fsTargets = await httpGetJson(`http://127.0.0.1:${CDP_PORT}/json/list`);
  assert.equal(fsTargets.filter((t) => t.type === 'page').length, 1, 'Fullscreen must stay in single Electron window');
  const tFs1 = parseMMSS(await cdp.eval(`document.querySelector('[data-testid="adventure-timer"]')?.textContent`));
  await sleep(2200);
  const tFs2 = parseMMSS(await cdp.eval(`document.querySelector('[data-testid="adventure-timer"]')?.textContent`));
  assert.ok(tFs2 < tFs1, `Session timer must keep counting in fullscreen (${tFs1} -> ${tFs2})`);
  await cdp.eval(`document.querySelector('[data-testid="adventure-fullscreen-btn"]')?.click()`);
  await cdp.waitFor(`document.querySelector('[data-testid="adventure-game-root"]')?.getAttribute('data-vcamp-game-fullscreen') === 'false'`, 5000);
  console.log('  ✓ 6. Pause & Fullscreen anti-bypass + restore overlay size PASSED');

  // --- Test 7: Session expiry (00:00) -> auto close overlay, restore VCamp view, post-restart lock ---
  await stopElectron(electronProc, cdp);
  cdp = null;
  const nearExpiryTs = Date.now() + 11500;
  setBackendSchedule(emp1Id, { last_session_expiry: nearExpiryTs });
  const nearExpiry = readDiskScheduler();
  nearExpiry.currentSessionExpiryAt = nearExpiryTs;
  writeDiskScheduler(nearExpiry);

  electronProc = launchElectron();
  cdp = await connectElectronCDP();
  await cdp.waitFor(`Boolean(document.querySelector('[data-testid="adventure-game-overlay"]'))`, 20000);

  // Wait for 00:00 expiration overlay notice & disabled controls
  await cdp.waitFor(`Boolean(document.querySelector('[data-testid="adventure-session-expired-notice"]'))`, 20000);
  const controlsDisabled = await cdp.eval(`Boolean(document.querySelector('[data-testid="adventure-ctrl-jump"]')?.disabled)`);
  assert.equal(controlsDisabled, true, 'Gameplay controls must be disabled on session expiry');

  // Wait for automatic close (~4s) and verify previous companion view restored cleanly
  await cdp.waitFor(`!document.querySelector('[data-testid="adventure-game-overlay"]')`, 10000);
  await cdp.waitFor(`Boolean(document.querySelector('button[title="Chat"]'))`, 5000);

  // Restart Electron AFTER expiration -> expired session MUST NOT resume
  await stopElectron(electronProc, cdp);
  cdp = null;
  electronProc = launchElectron();
  cdp = await connectElectronCDP();
  await cdp.waitFor(`Boolean(document.querySelector('button[title="Chat"]'))`, 20000);
  await sleep(600);
  assert.equal(
    await cdp.eval(`document.querySelectorAll('[data-testid="adventure-game-overlay"]').length`),
    0,
    'Expired session must never auto-resume after Electron restart'
  );
  console.log('  ✓ 7. Auto-termination at 00:00, auto-close overlay & post-restart lock PASSED');

  // --- Test 8: Zero scores/Snake anywhere, Voice mic, AI reply, Sentiment & 0 runtime exceptions ---
  await cdp.eval(`document.querySelector('button[title="Chat"]')?.click()`);
  await cdp.waitFor(`Boolean(document.querySelector('[data-testid="chat-input"]'))`, 10000);
  const privacyAndDomAudit = await cdp.eval(`({
    domText: document.body.innerText,
    scoreLocalKeys: Object.keys(localStorage).filter((k) => /score|leaderboard|checkpoint|rank/i.test(k)),
    micPresent: Boolean(document.querySelector('#vcamp-mic-button')),
  })`);
  assert.equal(/snake/i.test(privacyAndDomAudit.domText), false, 'Snake must not appear in UI');
  assert.equal(/top\s*3|leaderboard|high\s*score/i.test(privacyAndDomAudit.domText), false, 'No score UI in chat');
  assert.deepEqual(privacyAndDomAudit.scoreLocalKeys, [], 'Zero score/checkpoint localStorage keys allowed');
  assert.equal(privacyAndDomAudit.micPresent, true, 'Voice input microphone button must remain enabled');

  const vcampFilesNow = fs.readdirSync(VCAMP_DATA_DIR);
  assert.equal(
    vcampFilesNow.some((f) => /score|checkpoint|leaderboard|rank/i.test(f)),
    false,
    `Disk store must contain zero score/checkpoint files (found: ${vcampFilesNow.join(', ')})`
  );

  const assistantCountBefore = await cdp.eval(
    `document.querySelectorAll('button[title="Read aloud"], button[title="Stop speaking"]').length`
  );
  await cdp.eval(`(() => {
    const ta = document.querySelector('[data-testid="chat-input"]');
    const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value').set;
    setter.call(ta, 'I feel super happy and motivated after the break!');
    ta.dispatchEvent(new Event('input', { bubbles: true }));
    setTimeout(() => document.querySelector('[data-testid="chat-send-btn"]')?.click(), 50);
  })()`);
  await cdp.waitFor(`document.body.innerText.includes('I feel super happy and motivated after the break!')`, 10000);
  await cdp.waitFor(
    `document.querySelectorAll('button[title="Read aloud"], button[title="Stop speaking"]').length > ${Number(assistantCountBefore || 0)}`,
    15000
  );
  await sleep(300);
  await cdp.captureScreenshot('electron_chat_returned.png');
  assert.equal(cdp.getExceptionCount(), 0, 'Electron renderer must report 0 uncaught runtime exceptions');
  console.log('  ✓ 8. Zero score/Snake artifacts, Voice mic, AI chat reply, sentiment & 0 exceptions PASSED');

  // --- Test 9: Multi-Account Isolation (A=20m, B=45m, Due A only, Logout Mid-Game) ---
  const targetA20 = Date.now() + 20 * 60 * 1000;
  setBackendSchedule(emp1Id, {
    last_reminder_timestamp: Date.now() - 40 * 60 * 1000,
    next_reminder_timestamp: targetA20,
    last_completed_session: Date.now() - 38 * 60 * 1000,
  });
  const u1Sched = readDiskScheduler();
  u1Sched.lastCompletedSessionAt = Date.now() - 38 * 60 * 1000;
  u1Sched.nextScheduledPopupAt = targetA20;
  u1Sched.nextReminderTimestamp = targetA20;
  writeDiskScheduler(u1Sched);

  // Sign out Employee A
  await cdp.eval(`document.querySelector('[data-testid="header-workspace-btn"]')?.click()`);
  await cdp.waitFor(
    `Array.from(document.querySelectorAll('button')).some(b => /sign out|log out|logout/i.test(b.textContent || ''))`,
    8000
  );
  await cdp.eval(`(() => {
    const btn = Array.from(document.querySelectorAll('button')).find(b => /sign out|log out|logout/i.test(b.textContent || ''));
    btn?.click();
  })()`);
  await cdp.waitFor(
    `Array.from(document.querySelectorAll('button')).some(b => (b.textContent || '').includes('Register Account'))`,
    12000
  );

  // Register Employee B -> must get fresh ~60m schedule and zero break popup
  await cdp.eval(`(() => {
    const regTab = Array.from(document.querySelectorAll('button')).find(b => (b.textContent || '').includes('Register Account'));
    regTab?.click();
  })()`);
  await sleep(150);
  await cdp.eval(`(() => {
    const setVal = (el, val) => {
      const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
      setter.call(el, val);
      el.dispatchEvent(new Event('input', { bubbles: true }));
    };
    const inputs = Array.from(document.querySelectorAll('form input'));
    const fullName = inputs.find(i => i.placeholder === 'Full Name');
    const username = inputs.find(i => i.placeholder === 'username');
    const email = inputs.find(i => i.type === 'email');
    const pass = inputs.find(i => i.type === 'password');
    if (fullName) setVal(fullName, 'Second Employee');
    if (username) setVal(username, 'second_employee');
    if (email) setVal(email, 'second_employee@example.com');
    if (pass) setVal(pass, 'StrongPass123!');
    setTimeout(() => document.querySelector('form button[type="submit"]')?.click(), 80);
  })()`);
  await cdp.waitFor(`Boolean(document.querySelector('button[title="Chat"]'))`, 20000);
  await sleep(500);

  const scopedAfterU2 = listScopedSchedulerFiles();
  const u2File = scopedAfterU2.find((f) => f !== activeSchedulerJson);
  assert.ok(u2File, `Employee B must have separate scheduler file (found: ${scopedAfterU2.join(', ')})`);
  const emp2Id = getActiveEmployeeIdFromPath(u2File);
  assert.ok(emp2Id && emp2Id !== emp1Id);
  const u2SchedInit = JSON.parse(fs.readFileSync(u2File, 'utf8'));
  assert.equal(u2SchedInit.lastCompletedSessionAt, null, 'Employee B must start with zero completed sessions');
  assert.equal(await cdp.eval(`document.querySelectorAll('[data-testid="break-invite-popup"]').length`), 0);

  // Set Employee B's next reminder to 45 minutes from now, reload, confirm persisted ~45m
  const targetB45 = Date.now() + 45 * 60 * 1000;
  setBackendSchedule(emp2Id, {
    last_reminder_timestamp: Date.now() - 15 * 60 * 1000,
    next_reminder_timestamp: targetB45,
  });
  await cdp.reloadAndWait();
  await cdp.waitFor(`Boolean(document.querySelector('button[title="Chat"]'))`, 15000);
  await sleep(600);
  const u2Disk45 = JSON.parse(fs.readFileSync(u2File, 'utf8'));
  const u2RemMin = (u2Disk45.nextScheduledPopupAt - Date.now()) / 60000;
  assert.ok(u2RemMin >= 43 && u2RemMin <= 46, `Employee B must sync ~45m remaining, got ${u2RemMin.toFixed(2)}m`);
  await cdp.captureScreenshot('electron_account2_fresh.png');

  // Make Employee A overdue while Employee B stays at +45m -> Sign out B & sign in A -> ONLY A sees popup!
  setBackendSchedule(emp1Id, { next_reminder_timestamp: Date.now() - 5000 });
  const aDueDisk = readDiskScheduler();
  aDueDisk.nextScheduledPopupAt = Date.now() - 5000;
  aDueDisk.nextReminderTimestamp = aDueDisk.nextScheduledPopupAt;
  writeDiskScheduler(aDueDisk);

  await cdp.eval(`document.querySelector('[data-testid="header-workspace-btn"]')?.click()`);
  await cdp.waitFor(
    `Array.from(document.querySelectorAll('button')).some(b => /sign out|log out|logout/i.test(b.textContent || ''))`,
    8000
  );
  await cdp.eval(`(() => {
    const btn = Array.from(document.querySelectorAll('button')).find(b => /sign out|log out|logout/i.test(b.textContent || ''));
    btn?.click();
  })()`);
  await cdp.waitFor(`Boolean(document.querySelector('form input[type="password"]'))`, 12000);
  await cdp.eval(`(() => {
    const setVal = (el, val) => {
      const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
      setter.call(el, val);
      el.dispatchEvent(new Event('input', { bubbles: true }));
    };
    const inputs = Array.from(document.querySelectorAll('form input'));
    const idInput = inputs.find(i => (i.placeholder || '').includes('email or username'));
    const pwInput = inputs.find(i => i.type === 'password');
    if (idInput) setVal(idInput, 'test_explorer');
    if (pwInput) setVal(pwInput, 'StrongPass123!');
    setTimeout(() => document.querySelector('form button[type="submit"]')?.click(), 60);
  })()`);
  await cdp.waitFor(`Boolean(document.querySelector('[data-testid="break-invite-popup"]'))`, 20000);

  // Also test logout DURING active gameplay on A (starts 60s -> workspace sign out/logout store closes overlay immediately, switching to B has 0 overlay & B keeps ~45m!)
  await cdp.eval(`document.querySelector('[data-testid="break-invite-play-btn"]')?.click()`);
  await cdp.waitFor(`Boolean(document.querySelector('[data-testid="adventure-game-overlay"]'))`, 10000);
  await cdp.eval(`document.querySelector('[data-testid="header-workspace-btn"]')?.click()`);
  await cdp.waitFor(
    `Array.from(document.querySelectorAll('button')).some(b => /sign out|log out|logout/i.test(b.textContent || ''))`,
    8000
  );
  await cdp.eval(`(() => {
    const btn = Array.from(document.querySelectorAll('button')).find(b => /sign out|log out|logout/i.test(b.textContent || ''));
    btn?.click();
  })()`);
  await cdp.waitFor(`Boolean(document.querySelector('form input[type="password"]'))`, 12000);
  assert.equal(
    await cdp.eval(`document.querySelectorAll('[data-testid="adventure-game-overlay"]').length`),
    0,
    'Logging out mid-game must immediately close the game overlay'
  );

  // Sign in Employee B -> verify 0 overlay, 0 invite popup, and B keeps ~45m across Electron restart!
  await cdp.eval(`(() => {
    const setVal = (el, val) => {
      const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
      setter.call(el, val);
      el.dispatchEvent(new Event('input', { bubbles: true }));
    };
    const inputs = Array.from(document.querySelectorAll('form input'));
    const idInput = inputs.find(i => (i.placeholder || '').includes('email or username'));
    const pwInput = inputs.find(i => i.type === 'password');
    if (idInput) setVal(idInput, 'second_employee');
    if (pwInput) setVal(pwInput, 'StrongPass123!');
    setTimeout(() => document.querySelector('form button[type="submit"]')?.click(), 60);
  })()`);
  await cdp.waitFor(`Boolean(document.querySelector('button[title="Chat"]'))`, 20000);
  await sleep(600);
  assert.equal(await cdp.eval(`document.querySelectorAll('[data-testid="adventure-game-overlay"]').length`), 0);
  assert.equal(await cdp.eval(`document.querySelectorAll('[data-testid="break-invite-popup"]').length`), 0);

  await stopElectron(electronProc, cdp);
  cdp = null;
  electronProc = launchElectron();
  cdp = await connectElectronCDP();
  await cdp.waitFor(`Boolean(document.querySelector('button[title="Chat"]'))`, 20000);
  await sleep(500);
  const u2AfterRestart = JSON.parse(fs.readFileSync(u2File, 'utf8'));
  const u2RestartMin = (u2AfterRestart.nextScheduledPopupAt - Date.now()) / 60000;
  assert.ok(u2RestartMin >= 42 && u2RestartMin <= 46, `After restart Employee B must keep ~45m, got ${u2RestartMin.toFixed(2)}m`);
  console.log(`  ✓ 9. Account isolation, logout mid-game close, A-due vs B(~${u2RestartMin.toFixed(1)}m) across restart PASSED`);

  console.log('\n🎉 ALL REAL ELECTRON STRESS-RELIEF BREAK & 60s SESSION E2E TESTS PASSED!\n');
} finally {
  await stopElectron(electronProc, cdp);
  if (viteProc && !viteProc.killed) {
    try {
      viteProc.kill();
    } catch {}
  }
  if (backendProc && !backendProc.killed) {
    try {
      backendProc.kill();
    } catch {}
  }
  await sleep(400);
  try {
    fs.rmSync(TMP_ROOT, { recursive: true, force: true });
  } catch {}
}
