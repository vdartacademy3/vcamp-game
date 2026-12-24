import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import path from 'node:path';
import { execFileSync, spawn } from 'node:child_process';

const ROOT = path.resolve(import.meta.dirname, '..');
const PACKAGED_DIR = path.join(ROOT, 'release', 'win-unpacked');
const PACKAGED_EXE = path.join(PACKAGED_DIR, 'VCompanion.exe');
const BACKEND_DIR = path.join(ROOT, 'backend');
const TMP_ROOT = path.join(ROOT, 'tests', `.tmp_packaged_prod_e2e_${process.pid}`);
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
      const port = typeof addr === 'object' && addr ? addr.port : 8031;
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

async function waitForHttp(url, timeoutMs = 25000) {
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

async function proxyToLocalBackend(targetUrl, method, headers, postData, backendPort) {
  return new Promise((resolve, reject) => {
    const u = new URL(targetUrl);
    const cleanHeaders = {};
    for (const [k, v] of Object.entries(headers || {})) {
      if (!/^host$/i.test(k) && !/^content-length$/i.test(k) && !/^accept-encoding$/i.test(k)) {
        cleanHeaders[k] = v;
      }
    }
    const req = http.request(
      {
        hostname: '127.0.0.1',
        port: backendPort,
        path: `${u.pathname}${u.search}`,
        method,
        headers: cleanHeaders,
      },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          const buf = Buffer.concat(chunks);
          const responseHeaders = [];
          for (const [k, v] of Object.entries(res.headers)) {
            if (Array.isArray(v)) {
              for (const item of v) responseHeaders.push({ name: k, value: String(item) });
            } else if (v !== undefined) {
              responseHeaders.push({ name: k, value: String(v) });
            }
          }
          resolve({
            responseCode: res.statusCode || 200,
            responseHeaders,
            body: buf.toString('base64'),
          });
        });
      }
    );
    req.on('error', reject);
    if (postData) req.write(postData);
    req.end();
  });
}

class CDPClient {
  constructor(wsUrl, backendPort) {
    this.ws = new WebSocket(wsUrl);
    this.backendPort = backendPort;
    this.nextId = 1;
    this.pending = new Map();
    this.consoleLogs = [];
    this.ready = new Promise((resolve, reject) => {
      this.ws.addEventListener('open', resolve, { once: true });
      this.ws.addEventListener('error', reject, { once: true });
    });
    this.ws.addEventListener('message', (evt) => {
      const msg = JSON.parse(evt.data);
      if (msg.method === 'Fetch.requestPaused') {
        const { requestId, request } = msg.params;
        void (async () => {
          try {
            const resp = await proxyToLocalBackend(
              request.url,
              request.method,
              request.headers,
              request.postData,
              this.backendPort
            );
            await this.call('Fetch.fulfillRequest', {
              requestId,
              responseCode: resp.responseCode,
              responseHeaders: resp.responseHeaders,
              body: resp.body,
            });
          } catch {
            try {
              await this.call('Fetch.failRequest', { requestId, errorReason: 'Failed' });
            } catch {}
          }
        })();
        return;
      }
      if (msg.method === 'Runtime.consoleAPICalled') {
        const text = (msg.params?.args || []).map((a) => a.value ?? a.description ?? '').join(' ');
        if (text) this.consoleLogs.push(text);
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

  async waitFor(predicateExpr, timeoutMs = 45000) {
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

async function connectPackagedCDP(cdpPort, backendPort) {
  const start = Date.now();
  while (Date.now() - start < 25000) {
    try {
      const targets = await httpGetJson(`http://127.0.0.1:${cdpPort}/json/list`);
      const page = targets.find((t) => t.type === 'page' && t.url.startsWith('app://'));
      if (page && page.webSocketDebuggerUrl) {
        const cdp = new CDPClient(page.webSocketDebuggerUrl, backendPort);
        await cdp.call('Runtime.enable');
        await cdp.call('Page.enable');
        await cdp.call('Fetch.enable', {
          patterns: [{ urlPattern: 'https://vdart-comp.onrender.com/*' }],
        });
        return cdp;
      }
    } catch {}
    await sleep(300);
  }
  throw new Error('Timed out connecting to packaged VCompanion.exe CDP');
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

function getDbPath() {
  return path.join(BACKEND_DATA_DIR, 'vcamp_enterprise.db');
}

function readDbProdSchedule(employeeId) {
  const py = [
    'import sqlite3, json, sys',
    'con = sqlite3.connect(sys.argv[1])',
    'row = con.execute("SELECT next_reminder_timestamp, last_session_status, last_session_start, last_session_expiry FROM employee_game_schedules WHERE employee_id = ?", (int(sys.argv[2]),)).fetchone()',
    'print(json.dumps(list(row) if row else None))',
  ].join('\n');
  return JSON.parse(execFileSync('python', ['-c', py, getDbPath(), String(employeeId)], { encoding: 'utf8' }));
}

function setDbReminderTimestamp(employeeId, nextTsMs) {
  const py = [
    'import sqlite3, sys',
    'con = sqlite3.connect(sys.argv[1])',
    'con.execute("UPDATE employee_game_schedules SET next_reminder_timestamp = ?, last_invitation_id = NULL, active_invite_consumed = 0 WHERE employee_id = ?", (int(sys.argv[3]), int(sys.argv[2])))',
    'con.commit()',
  ].join('\n');
  execFileSync('python', ['-c', py, getDbPath(), String(employeeId), String(nextTsMs)], { encoding: 'utf8' });
}

async function ensureSignedIn(cdp, loginStr, password) {
  for (let attempt = 0; attempt < 3; attempt++) {
    await cdp.waitFor(
      `Boolean(document.querySelector('button[title="Chat"]') || document.querySelector('form input'))`,
      20000
    );
    await sleep(300);
    const alreadyIn = await cdp.eval(`Boolean(document.querySelector('button[title="Chat"]'))`);
    if (alreadyIn) return;
    await cdp.eval(`(() => {
      const signInTab = Array.from(document.querySelectorAll('button')).find(b => (b.textContent || '').includes('Employee Sign In'));
      signInTab?.click();
    })()`);
    await sleep(150);
    const submitted = await cdp.eval(`(() => {
      const inputs = Array.from(document.querySelectorAll('form input'));
      if (inputs.length < 2) return false;
      const setVal = (el, val) => {
        if (!el) return;
        const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
        setter.call(el, val);
        el.dispatchEvent(new Event('input', { bubbles: true }));
      };
      setVal(inputs[0], ${JSON.stringify(loginStr)});
      setVal(inputs[1], ${JSON.stringify(password)});
      setTimeout(() => document.querySelector('form button[type="submit"]')?.click(), 60);
      return true;
    })()`);
    if (submitted) {
      await cdp.waitFor(`Boolean(document.querySelector('button[title="Chat"]'))`, 20000);
      return;
    }
  }
  await cdp.waitFor(`Boolean(document.querySelector('button[title="Chat"]'))`, 20000);
}

function launchPackagedProductionExe(backendPort, cdpPort) {
  const cleanEnv = { ...process.env };
  delete cleanEnv.VCAMP_GAME_TEST_MODE;
  delete cleanEnv.VITE_GAME_TEST_MODE;
  delete cleanEnv.VCAMP_ELECTRON_DEV_URL;

  const proc = spawn(PACKAGED_EXE, [`--remote-debugging-port=${cdpPort}`], {
    cwd: PACKAGED_DIR,
    env: {
      ...cleanEnv,
      VCAMP_USER_DATA_DIR: USER_DATA_DIR,
      VCAMP_API_BASE_URL: `http://127.0.0.1:${backendPort}/api`,
      VCAMP_DISABLE_BACKGROUND_MONITORING: '1',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  proc.stderr?.on('data', (d) => process.stderr.write(`  [VCompanion stderr] ${d}`));
  return proc;
}

const BACKEND_PORT = await getFreePort();
const CDP_PORT = await getFreePort();

let backendProc = null;
let exeProc = null;
let cdp = null;

try {
  assert.equal(fs.existsSync(PACKAGED_EXE), true, `Packaged exe missing: ${PACKAGED_EXE}`);
  fs.rmSync(TMP_ROOT, { recursive: true, force: true });
  fs.mkdirSync(USER_DATA_DIR, { recursive: true });
  fs.mkdirSync(BACKEND_DATA_DIR, { recursive: true });

  console.log(`\n📦 Launching ACTUAL VCompanion.exe Production E2E (1hr popup / 1min gameplay) on backend port ${BACKEND_PORT}...\n`);

  const backendEnv = {
    ...process.env,
    VCAMP_DATA_DIR: BACKEND_DATA_DIR,
    VCAMP_USE_LOCAL_DEV_DB: '0',
    VCAMP_GAME_TEST_MODE: '0',
    DATABASE_URL: `sqlite:///${getDbPath().replace(/\\/g, '/')}`,
  };
  backendProc = spawn(
    'python',
    ['-m', 'uvicorn', 'app.main:app', '--host', '127.0.0.1', '--port', String(BACKEND_PORT)],
    { cwd: BACKEND_DIR, env: backendEnv, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true }
  );
  await waitForHttp(`http://127.0.0.1:${BACKEND_PORT}/health/ready`, 25000);

  exeProc = launchPackagedProductionExe(BACKEND_PORT, CDP_PORT);
  cdp = await connectPackagedCDP(CDP_PORT, BACKEND_PORT);
  await cdp.waitFor(`document.readyState === 'complete' && Boolean(document.querySelector('button'))`, 20000);

  const initEnv = await cdp.eval(`({
    href: window.location.href,
    gameTestMode: Boolean(window.vcampDesktop?.gameTestMode),
  })`);
  assert.ok(initEnv.href.startsWith('app://vcamp/'), `Must load packaged app://vcamp/ origin (got ${initEnv.href})`);
  assert.equal(initEnv.gameTestMode, false, 'Packaged VCompanion.exe must default to Production mode (gameTestMode=false)');

  // 1. Register Employee in Production packaged app -> NO immediate popup; 1-hour (3600s) schedule initialized!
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
    setVal(inputs.find(i => i.placeholder === 'Full Name'), 'Prod Exe Tester');
    setVal(inputs.find(i => i.placeholder === 'username'), 'prod_exe_tester');
    setVal(inputs.find(i => i.type === 'email'), 'prod_exe_tester@example.com');
    setVal(inputs.find(i => i.type === 'password'), 'StrongPass123!');
    setTimeout(() => document.querySelector('form button[type="submit"]')?.click(), 60);
  })()`);
  await cdp.waitFor(`Boolean(document.querySelector('button[title="Chat"]'))`, 20000);
  await sleep(1200);

  const loginCheck = await cdp.eval(`({
    hasPopup: Boolean(document.querySelector('[data-testid="break-invite-popup"]')),
    hasTestBadge: /TEST MODE/i.test(document.body.innerText || ''),
    hasChatGamesBtn: Boolean(document.querySelector('[data-testid="chat-games-btn"]')),
  })`);
  assert.equal(loginCheck.hasPopup, false, 'Production mode must NOT pop break invite immediately upon login');
  assert.equal(loginCheck.hasTestBadge, false, 'Production mode must have zero TEST MODE indicators');
  assert.equal(loginCheck.hasChatGamesBtn, false, 'Game must not be embedded in chat');

  let scopedFileName;
  for (let i = 0; i < 50; i++) {
    scopedFileName = fs.existsSync(VCAMP_DATA_DIR)
      ? fs.readdirSync(VCAMP_DATA_DIR).find((f) => /^game_scheduler_state_u_\d+\.json$/.test(f))
      : undefined;
    if (scopedFileName) break;
    await sleep(200);
  }
  assert.ok(scopedFileName, 'Must create per-user game_scheduler_state_u_<id>.json on disk');
  const scopedFilePath = path.join(VCAMP_DATA_DIR, scopedFileName);
  const empId = Number(scopedFileName.match(/(\d+)\.json$/)[1]);
  const initialDiskState = JSON.parse(fs.readFileSync(scopedFilePath, 'utf8'));
  const secUntilFirstPopup = (initialDiskState.nextReminderTimestamp - Date.now()) / 1000;
  assert.ok(
    secUntilFirstPopup >= 3540 && secUntilFirstPopup <= 3610,
    `Production initial hourly reminder must be ~3600s (1 hour) ahead, got ${secUntilFirstPopup.toFixed(1)}s`
  );
  const dbRow1 = readDbProdSchedule(empId);
  assert.ok(dbRow1 && dbRow1[0], 'Backend DB schedule row must be persisted for production employee');
  const dbSecRemaining = (dbRow1[0] - Date.now()) / 1000;
  assert.ok(dbSecRemaining >= 3540 && dbSecRemaining <= 3610, `Backend DB 1hr schedule expected (~3600s), got ${dbSecRemaining.toFixed(1)}s`);
  console.log(`  ✓ 1. Packaged VCompanion.exe Production login initialized 1-hour timer (${Math.round(secUntilFirstPopup)}s remaining, no premature popup)`);

  // 2. Simulate 1 hour elapsing on backend DB -> restart VCompanion.exe -> verify 1-hour Break Popup appears!
  cdp.close();
  cdp = null;
  await stopProc(exeProc);
  setDbReminderTimestamp(empId, Date.now() - 2500);
  // Also mark local cache overdue so offline/initial merge matches 1-hour overdue timestamp cleanly
  const diskBeforeRestart = JSON.parse(fs.readFileSync(scopedFilePath, 'utf8'));
  diskBeforeRestart.nextReminderTimestamp = Date.now() - 2500;
  diskBeforeRestart.nextScheduledPopupAt = diskBeforeRestart.nextReminderTimestamp;
  fs.writeFileSync(scopedFilePath, JSON.stringify(diskBeforeRestart), 'utf8');

  exeProc = launchPackagedProductionExe(BACKEND_PORT, CDP_PORT);
  cdp = await connectPackagedCDP(CDP_PORT, BACKEND_PORT);
  await ensureSignedIn(cdp, 'prod_exe_tester', 'StrongPass123!');
  await cdp.waitFor(`Boolean(document.querySelector('[data-testid="break-invite-popup"]'))`, 20000);

  const popupDetails = await cdp.eval(`({
    text: document.querySelector('[data-testid="break-invite-text"]')?.textContent || '',
    playBtn: document.querySelector('[data-testid="break-invite-play-btn"]')?.textContent?.trim() || '',
    skipBtn: document.querySelector('[data-testid="break-invite-skip-btn"]')?.textContent?.trim() || '',
    hasTestBadge: Boolean(document.querySelector('[data-testid="break-invite-test-mode-badge"]')),
    buttonCount: document.querySelectorAll('[data-testid="break-invite-popup"] button').length,
  })`);
  assert.ok(popupDetails.text.includes('Time for a quick break!'), 'Expected exact 1hr break prompt heading');
  assert.ok(popupDetails.text.includes('Would you like to play a fun one-minute game?'), 'Expected exact 1-minute game prompt');
  assert.equal(popupDetails.playBtn, 'PLAY');
  assert.equal(popupDetails.skipBtn, 'SKIP');
  assert.equal(popupDetails.buttonCount, 2, 'Popup must contain exactly 2 primary buttons (PLAY & SKIP)');
  assert.equal(popupDetails.hasTestBadge, false, 'Production popup must NOT show TEST MODE badge');

  await sleep(400);
  const diskAfterInvite = JSON.parse(fs.readFileSync(scopedFilePath, 'utf8'));
  const rolledNextSec = (diskAfterInvite.nextReminderTimestamp - Date.now()) / 1000;
  assert.ok(
    rolledNextSec >= 3540 && rolledNextSec <= 3610,
    `Hourly invite trigger must roll next reminder +3600s (+1hr) ahead, got ${rolledNextSec.toFixed(1)}s`
  );
  await cdp.captureScreenshot('packaged_prod_1hr_invite.png');
  console.log(`  ✓ 2. Packaged 1-hour popup displayed with PLAY/SKIP & rolled next reminder +${Math.round(rolledNextSec)}s`);

  // 3. Click PLAY -> verify 01:00 (1-minute) gameplay opens outside chat, controls work, fullscreen works!
  const playClickedAt = Date.now();
  await cdp.eval(`document.querySelector('[data-testid="break-invite-play-btn"]')?.click()`);
  await cdp.waitFor(`Boolean(document.querySelector('[data-testid="adventure-timer"]'))`, 8000);

  const gameStart = await cdp.eval(`({
    timerTxt: document.querySelector('[data-testid="adventure-timer"]')?.textContent || '',
    hasTestBadge: Boolean(document.querySelector('[data-testid="adventure-test-mode-badge"]')),
    playerX: Number(document.querySelector('[data-testid="adventure-game-root"]')?.getAttribute('data-player-x') || 0),
    inChat: Boolean(document.querySelector('[data-testid="message-list"] [data-testid="adventure-game-overlay"]')),
  })`);
  const initialSeconds = parseMMSS(gameStart.timerTxt);
  if (initialSeconds < 57) {
    const diag = await cdp.eval(`({
      storageKeys: Object.keys(localStorage).filter(k => k.includes('game')),
      localVal: Object.fromEntries(Object.keys(localStorage).filter(k => k.includes('game')).map(k => [k, localStorage.getItem(k)])),
    })`);
    console.log('DIAG gameStart:', JSON.stringify(gameStart), 'DIAG storage:', JSON.stringify(diag), 'CONSOLE:', cdp.consoleLogs.slice(-15));
  }
  assert.ok(initialSeconds >= 57 && initialSeconds <= 60, `Production game timer must start at 01:00 (got ${gameStart.timerTxt})`);
  assert.equal(gameStart.hasTestBadge, false, 'Production game HUD must not show TEST MODE badge');
  assert.equal(gameStart.inChat, false, 'Game must open outside chat overlay');
  const targets = await httpGetJson(`http://127.0.0.1:${CDP_PORT}/json/list`);
  assert.equal(targets.filter((t) => t.type === 'page').length, 1, 'Packaged Electron must stay single-window during play');

  // Test ArrowRight/ArrowLeft keyboard movement & on-screen →/← buttons inside packaged .exe
  await cdp.call('Input.dispatchKeyEvent', { type: 'keyDown', key: 'ArrowRight', code: 'ArrowRight', windowsVirtualKeyCode: 39 });
  await sleep(450);
  await cdp.call('Input.dispatchKeyEvent', { type: 'keyUp', key: 'ArrowRight', code: 'ArrowRight', windowsVirtualKeyCode: 39 });
  const xAfterKeyRight = await cdp.eval(`Number(document.querySelector('[data-testid="adventure-game-root"]')?.getAttribute('data-player-x') || 0)`);
  assert.ok(xAfterKeyRight > gameStart.playerX + 10, `Keyboard ArrowRight must move character in packaged .exe (${gameStart.playerX} -> ${xAfterKeyRight})`);

  await cdp.call('Input.dispatchKeyEvent', { type: 'keyDown', key: 'ArrowLeft', code: 'ArrowLeft', windowsVirtualKeyCode: 37 });
  await sleep(300);
  await cdp.call('Input.dispatchKeyEvent', { type: 'keyUp', key: 'ArrowLeft', code: 'ArrowLeft', windowsVirtualKeyCode: 37 });
  const xAfterKeyLeft = await cdp.eval(`Number(document.querySelector('[data-testid="adventure-game-root"]')?.getAttribute('data-player-x') || 0)`);
  assert.ok(xAfterKeyLeft < xAfterKeyRight - 5, `Keyboard ArrowLeft must move character left (${xAfterKeyRight} -> ${xAfterKeyLeft})`);

  await cdp.eval(`document.querySelector('[data-testid="adventure-ctrl-right"]')?.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true, pointerId: 1 }))`);
  await sleep(350);
  await cdp.eval(`document.querySelector('[data-testid="adventure-ctrl-right"]')?.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, cancelable: true, pointerId: 1 }))`);
  const xAfterBtn = await cdp.eval(`Number(document.querySelector('[data-testid="adventure-game-root"]')?.getAttribute('data-player-x') || 0)`);
  assert.ok(xAfterBtn > xAfterKeyLeft + 5, `On-screen → button must move character in packaged .exe (${xAfterKeyLeft} -> ${xAfterBtn})`);

  await cdp.eval(`document.querySelector('[data-testid="adventure-ctrl-left"]')?.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true, pointerId: 2 }))`);
  await sleep(300);
  await cdp.eval(`document.querySelector('[data-testid="adventure-ctrl-left"]')?.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, cancelable: true, pointerId: 2 }))`);
  const xAfterLeftBtn = await cdp.eval(`Number(document.querySelector('[data-testid="adventure-game-root"]')?.getAttribute('data-player-x') || 0)`);
  assert.ok(xAfterLeftBtn < xAfterBtn - 5, `On-screen ← button must move character left (${xAfterBtn} -> ${xAfterLeftBtn})`);

  await cdp.captureScreenshot('packaged_prod_1min_game.png');
  console.log(`  ✓ 3. PLAY started 01:00 timer (${gameStart.timerTxt}), ArrowRight & UI → movement verified`);

  // 4. Test Fullscreen enter/exit + Pause anti-bypass inside packaged .exe
  await cdp.eval(`document.querySelector('[data-testid="adventure-fullscreen-btn"]')?.click()`);
  await cdp.waitFor(
    `document.querySelector('[data-testid="adventure-game-root"]')?.getAttribute('data-vcamp-game-fullscreen') === 'true'`,
    6000
  );
  await cdp.eval(`document.querySelector('[data-testid="adventure-fullscreen-btn"]')?.click()`);
  await cdp.waitFor(
    `document.querySelector('[data-testid="adventure-game-root"]')?.getAttribute('data-vcamp-game-fullscreen') === 'false'`,
    6000
  );

  const secBeforePause = parseMMSS(await cdp.eval(`document.querySelector('[data-testid="adventure-timer"]')?.textContent || ''`));
  await cdp.eval(`document.querySelector('[data-testid="adventure-pause-btn"]')?.click()`);
  await cdp.waitFor(`Boolean(document.querySelector('[data-testid="adventure-resume-btn"]'))`, 5000);
  await sleep(3200);
  const secDuringPause = parseMMSS(await cdp.eval(`document.querySelector('[data-testid="adventure-timer"]')?.textContent || ''`));
  assert.ok(secDuringPause <= secBeforePause - 2, `Pause must NOT freeze 60s expiry deadline (${secBeforePause}s -> ${secDuringPause}s)`);
  await cdp.eval(`document.querySelector('[data-testid="adventure-resume-btn"]')?.click()`);
  await cdp.waitFor(`!document.querySelector('[data-testid="adventure-resume-btn"]')`, 5000);
  console.log(`  ✓ 4. Fullscreen enter/exit & Pause anti-bypass verified (${secBeforePause}s -> ${secDuringPause}s during pause)`);

  // 5. Reload mid-session (auto-resumes DPAPI session) AND restart packaged VCompanion.exe mid-session!
  const secBeforeReload = parseMMSS(await cdp.eval(`document.querySelector('[data-testid="adventure-timer"]')?.textContent || ''`));
  await sleep(1200);
  await cdp.call('Page.reload', { ignoreCache: false });
  await cdp.waitFor(`Boolean(document.querySelector('[data-testid="adventure-timer"]'))`, 20000);
  const secAfterReload = parseMMSS(await cdp.eval(`document.querySelector('[data-testid="adventure-timer"]')?.textContent || ''`));
  assert.ok(
    secAfterReload > 0 && secAfterReload < secBeforeReload,
    `Reloading packaged VCompanion.exe mid-game must preserve remaining 1-min countdown (${secBeforeReload}s -> ${secAfterReload}s)`
  );

  const secBeforeRestart = secAfterReload;
  cdp.close();
  cdp = null;
  await stopProc(exeProc);

  exeProc = launchPackagedProductionExe(BACKEND_PORT, CDP_PORT);
  cdp = await connectPackagedCDP(CDP_PORT, BACKEND_PORT);
  await ensureSignedIn(cdp, 'prod_exe_tester', 'StrongPass123!');
  await cdp.waitFor(`Boolean(document.querySelector('[data-testid="adventure-timer"]'))`, 20000);
  const secAfterRestart = parseMMSS(await cdp.eval(`document.querySelector('[data-testid="adventure-timer"]')?.textContent || ''`));
  assert.ok(
    secAfterRestart > 0 && secAfterRestart <= secBeforeRestart,
    `Restarting VCompanion.exe mid-game must preserve remaining 1-min countdown (${secBeforeRestart}s -> ${secAfterRestart}s)`
  );
  console.log(`  ✓ 5. Packaged .exe reload & restart mid-game preserved countdown (${secBeforeReload}s -> ${secAfterReload}s -> ${secAfterRestart}s, never reset to 01:00)`);

  // 6. Wait for natural 00:00 expiration (~60s total from PLAY click) -> auto-stops & closes game!
  await cdp.waitFor(`Boolean(document.querySelector('[data-testid="adventure-session-expired-notice"]'))`, 68000);
  const expiredAt = Date.now();
  const expireElapsedSec = (expiredAt - playClickedAt) / 1000;
  assert.ok(
    expireElapsedSec >= 57 && expireElapsedSec <= 65,
    `1-minute gameplay must stop at ~60s (expired in ${expireElapsedSec.toFixed(1)}s)`
  );
  const controlsDisabled = await cdp.eval(`Boolean(document.querySelector('[data-testid="adventure-ctrl-jump"]')?.disabled)`);
  assert.equal(controlsDisabled, true, 'All game controls must disable immediately at 00:00');
  await cdp.waitFor(`!document.querySelector('[data-testid="adventure-game-overlay"]')`, 10000);
  const autoCloseElapsedSec = (Date.now() - expiredAt) / 1000;
  assert.ok(
    autoCloseElapsedSec >= 2 && autoCloseElapsedSec <= 8,
    `Overlay must auto-close ~4s after 00:00 goodbye notice (closed in ${autoCloseElapsedSec.toFixed(1)}s)`
  );
  const totalElapsedSec = expireElapsedSec;

  await sleep(500);
  const diskAfterExpiry = JSON.parse(fs.readFileSync(scopedFilePath, 'utf8'));
  assert.equal(diskAfterExpiry.sessionStatus, 'expired', 'Session status must persist as expired');
  const nextRemAfterPlaySec = (diskAfterExpiry.nextReminderTimestamp - Date.now()) / 1000;
  assert.ok(nextRemAfterPlaySec >= 3500 && nextRemAfterPlaySec <= 3610, `Next break after 1min session must remain ~1 hour ahead (${nextRemAfterPlaySec.toFixed(1)}s)`);

  // Reload packaged app and confirm expired 1min session cannot re-open
  await cdp.call('Page.reload', { ignoreCache: false });
  await cdp.waitFor(`Boolean(document.querySelector('button[title="Chat"]'))`, 15000);
  await sleep(1200);
  const reopenedExpired = await cdp.eval(`Boolean(document.querySelector('[data-testid="adventure-game-overlay"]'))`);
  assert.equal(reopenedExpired, false, 'Expired 1-minute session must never reopen on reload');
  console.log(`  ✓ 6. Real 1-minute session counted down to 00:00 in ${totalElapsedSec.toFixed(1)}s, disabled controls & auto-closed`);

  // 7. Verify SKIP on next 1-hour trigger reschedules +1 hour cleanly + zero scores stored anywhere
  cdp.close();
  cdp = null;
  await stopProc(exeProc);
  setDbReminderTimestamp(empId, Date.now() - 2500);
  const diskForSkip = JSON.parse(fs.readFileSync(scopedFilePath, 'utf8'));
  diskForSkip.nextReminderTimestamp = Date.now() - 2500;
  diskForSkip.nextScheduledPopupAt = diskForSkip.nextReminderTimestamp;
  fs.writeFileSync(scopedFilePath, JSON.stringify(diskForSkip), 'utf8');

  exeProc = launchPackagedProductionExe(BACKEND_PORT, CDP_PORT);
  cdp = await connectPackagedCDP(CDP_PORT, BACKEND_PORT);
  await ensureSignedIn(cdp, 'prod_exe_tester', 'StrongPass123!');
  await cdp.waitFor(`Boolean(document.querySelector('[data-testid="break-invite-popup"]'))`, 20000);
  const skipAt = Date.now();
  await cdp.eval(`document.querySelector('[data-testid="break-invite-skip-btn"]')?.click()`);
  await cdp.waitFor(`!document.querySelector('[data-testid="break-invite-popup"]')`, 6000);
  await sleep(400);
  const diskAfterSkip = JSON.parse(fs.readFileSync(scopedFilePath, 'utf8'));
  const skipNextSec = (diskAfterSkip.nextReminderTimestamp - skipAt) / 1000;
  assert.ok(skipNextSec >= 3540 && skipNextSec <= 3610, `SKIP must schedule next reminder +1 hour (+3600s), got ${skipNextSec.toFixed(1)}s`);
  assert.equal(
    fs.readdirSync(VCAMP_DATA_DIR).some((f) => /score|leaderboard|checkpoint|rank/i.test(f)),
    false,
    'Zero competitive score/checkpoint files allowed on disk'
  );
  console.log(`  ✓ 7. SKIP suppressed invite & scheduled next break +${Math.round(skipNextSec)}s (~1 hour); zero score storage confirmed`);

  console.log('\n🎉 ALL PACKAGED VCompanion.exe PRODUCTION (1HR POPUP + 1MIN GAMEPLAY) E2E TESTS PASSED!\n');
} finally {
  if (cdp) cdp.close();
  await stopProc(exeProc);
  await stopProc(backendProc);
  await sleep(400);
  try {
    fs.rmSync(TMP_ROOT, { recursive: true, force: true });
  } catch {}
}
