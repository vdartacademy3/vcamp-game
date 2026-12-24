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
const TMP_ROOT = path.join(ROOT, 'tests', `.tmp_electron_test_mode_${process.pid}`);
const USER_DATA_DIR = path.join(TMP_ROOT, 'electron_user_data');
const BACKEND_DATA_DIR = path.join(TMP_ROOT, 'backend_data');
const VCAMP_DATA_DIR = path.join(USER_DATA_DIR, 'vcamp_data');
const ARTIFACT_DIR =
  'C:\\Users\\academytraining\\.gemini\\antigravity\\brain\\d9a0784d-0f87-48cb-95d7-71648362b21c';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function getFreePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      const port = typeof addr === 'object' && addr ? addr.port : 0;
      srv.close(() => resolve(port));
    });
  });
}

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
    this.consoleLogs = [];
    this.ready = new Promise((resolve, reject) => {
      this.ws.addEventListener('open', resolve, { once: true });
      this.ws.addEventListener('error', reject, { once: true });
    });
    this.ws.addEventListener('message', (evt) => {
      const msg = JSON.parse(evt.data);
      if (msg.method === 'Runtime.consoleAPICalled') {
        const text = (msg.params?.args || [])
          .map((a) => a.value ?? a.description ?? '')
          .join(' ');
        this.consoleLogs.push(text);
      }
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

  async waitFor(predicateExpr, timeoutMs = 40000) {
    const start = Date.now();
    while (Date.now() - start < timeoutMs) {
      const val = await this.eval(predicateExpr);
      if (val) return val;
      await sleep(250);
    }
    const bodyText = await this.eval(`document.body?.innerText || ''`).catch(() => '');
    throw new Error(`Timed out waiting for: ${predicateExpr}\nPage text: ${bodyText.slice(0, 400)}`);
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

async function connectElectronCDP(cdpPort) {
  const start = Date.now();
  while (Date.now() - start < 20000) {
    try {
      const targets = await httpGetJson(`http://127.0.0.1:${cdpPort}/json/list`);
      const page = targets.find(
        (t) => t.type === 'page' && (t.url.startsWith('app://') || t.url.startsWith('http://'))
      );
      if (page && page.webSocketDebuggerUrl) {
        const cdp = new CDPClient(page.webSocketDebuggerUrl);
        await cdp.call('Runtime.enable');
        await cdp.call('Page.enable');
        return cdp;
      }
    } catch {}
    await sleep(300);
  }
  throw new Error('Timed out connecting to Electron CDP');
}

async function stopProc(proc) {
  if (!proc || proc.killed || proc.exitCode !== null) return;
  try {
    proc.kill();
  } catch {}
  for (let i = 0; i < 30; i++) {
    if (proc.exitCode !== null) break;
    await sleep(100);
  }
}

function parseMMSS(txt) {
  const m = String(txt || '').match(/(\d{2}):(\d{2})/);
  if (!m) return -1;
  return Number(m[1]) * 60 + Number(m[2]);
}

function readDbProdSchedule(employeeId) {
  const dbPath = path.join(BACKEND_DATA_DIR, 'vcamp_enterprise.db');
  const py = [
    'import sqlite3, json, sys',
    'con = sqlite3.connect(sys.argv[1])',
    'row = con.execute("SELECT next_reminder_timestamp, last_session_status, last_session_start FROM employee_game_schedules WHERE employee_id = ?", (int(sys.argv[2]),)).fetchone()',
    'print(json.dumps(list(row) if row else None))',
  ].join('\n');
  return JSON.parse(execFileSync('python', ['-c', py, dbPath, String(employeeId)], { encoding: 'utf8' }));
}

const BACKEND_PORT = await getFreePort();
const CDP_PORT = await getFreePort();

let backendProc = null;
let viteProc = null;
let electronProc = null;
let cdp = null;

try {
  fs.rmSync(TMP_ROOT, { recursive: true, force: true });
  fs.mkdirSync(USER_DATA_DIR, { recursive: true });
  fs.mkdirSync(BACKEND_DATA_DIR, { recursive: true });

  console.log(`\n🧪 Launching Real Electron TEST MODE E2E (30s reminder / 10s game session) on port ${BACKEND_PORT}...\n`);

  viteProc = spawn(
    process.execPath,
    [path.join(DESKTOP_DIR, 'node_modules', 'vite', 'bin', 'vite.js')],
    { cwd: DESKTOP_DIR, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true }
  );

  backendProc = spawn(
    'python',
    ['-m', 'uvicorn', 'app.main:app', '--host', '127.0.0.1', '--port', String(BACKEND_PORT)],
    {
      cwd: BACKEND_DIR,
      env: {
        ...process.env,
        VCAMP_DATA_DIR: BACKEND_DATA_DIR,
        VCAMP_USE_LOCAL_DEV_DB: '0',
        VCAMP_GAME_TEST_MODE: '1',
        DATABASE_URL: `sqlite:///${path.join(BACKEND_DATA_DIR, 'vcamp_enterprise.db').replace(/\\/g, '/')}`,
      },
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    }
  );

  await waitForHttp(`http://127.0.0.1:1420`, 25000);
  await httpGetText(`http://127.0.0.1:1420/src/main.tsx`).catch(() => {});
  await waitForHttp(`http://127.0.0.1:${BACKEND_PORT}/health/ready`, 25000);

  // Launch real Electron with TEST_MODE = true (30s / 10s)
  electronProc = spawn(ELECTRON_EXE, ['.', `--remote-debugging-port=${CDP_PORT}`], {
    cwd: DESKTOP_DIR,
    env: {
      ...process.env,
      VCAMP_USER_DATA_DIR: USER_DATA_DIR,
      VCAMP_API_BASE_URL: `http://127.0.0.1:${BACKEND_PORT}/api`,
      VCAMP_ELECTRON_DEV_URL: 'http://127.0.0.1:1420',
      VCAMP_GAME_TEST_MODE: '1',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  });
  electronProc.stderr?.on('data', (d) => process.stderr.write(`  [Electron stderr] ${d}`));

  cdp = await connectElectronCDP(CDP_PORT);
  try {
    await cdp.waitFor(`Boolean(document.querySelector('button'))`, 15000);
  } catch {
    await cdp.call('Page.reload', { ignoreCache: false });
    await sleep(1500);
    await cdp.waitFor(`Boolean(document.querySelector('button'))`, 25000);
  }

  // Register clean test account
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
    setVal(inputs.find(i => i.placeholder === 'Full Name'), 'Test Mode User');
    setVal(inputs.find(i => i.placeholder === 'username'), 'test_mode_user');
    setVal(inputs.find(i => i.type === 'email'), 'test_mode_user@example.com');
    setVal(inputs.find(i => i.type === 'password'), 'StrongPass123!');
    setTimeout(() => document.querySelector('form button[type="submit"]')?.click(), 60);
  })()`);
  await cdp.waitFor(`Boolean(document.querySelector('button[title="Chat"]'))`, 20000);

  // 1. Register / Login -> Popup MUST appear IMMEDIATELY on login in TEST_MODE!
  await cdp.waitFor(`Boolean(document.querySelector('[data-testid="break-invite-popup"]'))`, 8000);
  const popupBadgeText = await cdp.eval(`document.querySelector('[data-testid="break-invite-test-mode-badge"]')?.textContent || ''`);
  assert.ok(popupBadgeText.includes('TEST MODE'), 'Popup must display visible TEST MODE indicator');
  await cdp.captureScreenshot('electron_test_mode_invite.png');

  // Seed a mock production schedule file + verify TEST_MODE NEVER writes to it!
  const prodSentinelFile = path.join(VCAMP_DATA_DIR, 'game_scheduler_state_u_2.json');
  const sentinelTs = Date.now() + 55 * 60 * 1000;
  const prodSentinelPayload = { version: 1, userId: 2, nextReminderTimestamp: sentinelTs, nextScheduledPopupAt: sentinelTs, sessionStatus: 'idle', lastObservedWallClockAt: Date.now() };
  fs.writeFileSync(prodSentinelFile, JSON.stringify(prodSentinelPayload), 'utf8');

  const testFile = path.join(
    VCAMP_DATA_DIR,
    fs.readdirSync(VCAMP_DATA_DIR).find((f) => /^game_scheduler_state_test_u_\d+\.json$/.test(f)) || ''
  );
  assert.ok(fs.existsSync(testFile), 'TEST_MODE must write to isolated game_scheduler_state_test_u_<id>.json');
  const empId = Number(path.basename(testFile).match(/(\d+)\.json$/)[1]);
  console.log(`  ✓ 1. Immediate break popup appeared on login with badge "${popupBadgeText}"`);

  // 2. Click PLAY -> 00:10 game runs -> stops & auto-closes at 00:00
  await cdp.eval(`document.querySelector('[data-testid="break-invite-play-btn"]')?.click()`);
  await cdp.waitFor(`Boolean(document.querySelector('[data-testid="adventure-timer"]'))`, 6000);
  const gameHudCheck = await cdp.eval(`({
    timerTxt: document.querySelector('[data-testid="adventure-timer"]')?.textContent || '',
    testBadge: document.querySelector('[data-testid="adventure-test-mode-badge"]')?.textContent || '',
  })`);
  const startSec = parseMMSS(gameHudCheck.timerTxt);
  assert.ok(startSec >= 8 && startSec <= 10, `TEST_MODE must start at 00:10, got ${gameHudCheck.timerTxt}`);
  assert.ok(gameHudCheck.testBadge.includes('TEST MODE'), 'Game HUD must show visible TEST MODE indicator');
  await cdp.captureScreenshot('electron_test_mode_game.png');
  console.log(`  ✓ 2. First PLAY opened game immediately at ${gameHudCheck.timerTxt} (${gameHudCheck.testBadge})`);

  await cdp.waitFor(`Boolean(document.querySelector('[data-testid="adventure-session-expired-notice"]'))`, 14000);
  const controlsDisabled = await cdp.eval(`Boolean(document.querySelector('[data-testid="adventure-ctrl-jump"]')?.disabled)`);
  assert.equal(controlsDisabled, true, 'Gameplay controls must disable immediately at 00:00');
  await cdp.waitFor(`!document.querySelector('[data-testid="adventure-game-overlay"]')`, 6000);
  const finished1At = Date.now();
  console.log('  ✓ 3. First game expired cleanly at 00:00 and closed overlay');

  // 3. Wait ~30s -> Second popup appears automatically after finishing first game!
  await cdp.waitFor(`Boolean(document.querySelector('[data-testid="break-invite-popup"]'))`, 38000);
  const wait2Sec = (Date.now() - finished1At) / 1000;
  assert.ok(wait2Sec >= 24 && wait2Sec <= 36, `Second popup must arrive ~30s after game end (got ${wait2Sec.toFixed(1)}s)`);
  console.log(`  ✓ 4. Second popup arrived naturally after ${wait2Sec.toFixed(1)}s`);

  // Click PLAY again -> play another 10s break!
  await cdp.eval(`document.querySelector('[data-testid="break-invite-play-btn"]')?.click()`);
  await cdp.waitFor(`Boolean(document.querySelector('[data-testid="adventure-timer"]'))`, 6000);
  await cdp.waitFor(`!document.querySelector('[data-testid="adventure-game-overlay"]')`, 18000);
  const finished2At = Date.now();
  console.log('  ✓ 5. Second 10s game session played & auto-closed cleanly');

  // 4. Wait ~30s -> Third popup appears automatically -> test SKIP reschedules +30s
  await cdp.waitFor(`Boolean(document.querySelector('[data-testid="break-invite-popup"]'))`, 38000);
  const wait3Sec = (Date.now() - finished2At) / 1000;
  assert.ok(wait3Sec >= 24 && wait3Sec <= 36, `Third popup must arrive ~30s after second game (got ${wait3Sec.toFixed(1)}s)`);
  const skipAt = Date.now();
  await cdp.eval(`document.querySelector('[data-testid="break-invite-skip-btn"]')?.click()`);
  await cdp.waitFor(`!document.querySelector('[data-testid="break-invite-popup"]')`, 5000);
  await sleep(300);
  const afterSkipState = JSON.parse(fs.readFileSync(testFile, 'utf8'));
  const skipNextSec = (afterSkipState.nextReminderTimestamp - skipAt) / 1000;
  assert.equal(afterSkipState.sessionStatus, 'idle');
  assert.ok(skipNextSec >= 26 && skipNextSec <= 32, `SKIP must schedule +30s, got ${skipNextSec.toFixed(1)}s`);
  console.log(`  ✓ 6. Third popup arrived (${wait3Sec.toFixed(1)}s) & SKIP rescheduled +${skipNextSec.toFixed(1)}s`);

  // 5. Verify all required console logs & production schedule completely untouched
  const logText = cdp.consoleLogs.join('\n');
  for (const requiredLog of [
    'Reminder triggered',
    'PLAY',
    'Session started',
    'Session expired',
    'SKIP',
    'Reminder scheduled',
  ]) {
    assert.ok(logText.includes(requiredLog), `Expected console log "${requiredLog}" in renderer logs`);
  }
  const sentinelAfter = JSON.parse(fs.readFileSync(prodSentinelFile, 'utf8'));
  assert.equal(sentinelAfter.nextReminderTimestamp, sentinelTs, 'Production sentinel file must remain untouched');
  assert.equal(readDbProdSchedule(empId), null, 'Production employee_game_schedules table must remain untouched by TEST_MODE');
  console.log('  ✓ 7. All console logs verified & production schedules untouched');

  console.log('\n🎉 ALL REAL ELECTRON TEST MODE (Login Popup + Play + 30s Repeat) TESTS PASSED!\n');
} finally {
  if (cdp) cdp.close();
  await stopProc(electronProc);
  await stopProc(viteProc);
  await stopProc(backendProc);
  await sleep(300);
  try {
    fs.rmSync(TMP_ROOT, { recursive: true, force: true });
  } catch {}
}
