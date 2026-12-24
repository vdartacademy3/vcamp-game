import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { spawn } from 'node:child_process';

const ROOT = path.resolve(import.meta.dirname, '..');
const PACKAGED_DIR = path.join(ROOT, 'release', 'win-unpacked');
const PACKAGED_EXE = path.join(PACKAGED_DIR, 'VCompanion.exe');
const TMP_USER_DATA = path.join(ROOT, 'tests', '.tmp_packaged_electron_data');
const SCHEDULER_JSON = path.join(TMP_USER_DATA, 'vcamp_data', 'game_scheduler_state.json');
const ARTIFACT_DIR =
  'C:\\Users\\academytraining\\.gemini\\antigravity\\brain\\d9a0784d-0f87-48cb-95d7-71648362b21c';
const CDP_PORT = 9235;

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
    throw new Error(`Timed out waiting for: ${predicateExpr}`);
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

async function connectCDP() {
  const start = Date.now();
  while (Date.now() - start < 20000) {
    try {
      const targets = await httpGetJson(`http://127.0.0.1:${CDP_PORT}/json/list`);
      const page = targets.find((t) => t.type === 'page' && t.url.startsWith('app://'));
      if (page && page.webSocketDebuggerUrl) {
        console.log('  [Packaged CDP] Connected to:', page.url);
        const cdp = new CDPClient(page.webSocketDebuggerUrl);
        await cdp.call('Runtime.enable');
        await cdp.call('Page.enable');
        return cdp;
      }
    } catch {}
    await sleep(300);
  }
  throw new Error('Timed out connecting to packaged VCompanion.exe CDP');
}

async function main() {
  console.log('\n📦 Verifying Packaged Electron Desktop App (release/win-unpacked/VCompanion.exe)...\n');
  assert.equal(fs.existsSync(PACKAGED_EXE), true, `Packaged exe missing: ${PACKAGED_EXE}`);

  fs.rmSync(TMP_USER_DATA, { recursive: true, force: true });
  fs.mkdirSync(TMP_USER_DATA, { recursive: true });

  let proc = null;
  let cdp = null;

  try {
    proc = spawn(PACKAGED_EXE, [`--remote-debugging-port=${CDP_PORT}`], {
      cwd: PACKAGED_DIR,
      env: {
        ...process.env,
        VCAMP_USER_DATA_DIR: TMP_USER_DATA,
        VCAMP_DISABLE_BACKGROUND_MONITORING: '1',
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    cdp = await connectCDP();
    await cdp.waitFor(`document.readyState === 'complete' && Boolean(window.vcampDesktop?.isElectron)`, 15000);

    const runtimeInfo = await cdp.eval(`({
      href: window.location.href,
      isElectron: Boolean(window.vcampDesktop?.isElectron),
      gameTestMode: window.vcampDesktop?.gameTestMode ?? false,
      hasSnakeText: /snake/i.test(document.body.innerText || ''),
      hasTopScoreUI: /top\s*3|leaderboard|high\s*score/i.test(document.body.innerText || ''),
      hasChatGamesBtn: Boolean(document.querySelector('[data-testid="chat-games-btn"]')),
      scoreLocalKeys: Object.keys(localStorage).filter((k) => /score|leaderboard|checkpoint|rank/i.test(k)),
    })`);
    assert.ok(runtimeInfo.href.startsWith('app://vcamp/'), `Expected app://vcamp/ origin, got ${runtimeInfo.href}`);
    assert.equal(runtimeInfo.isElectron, true);
    assert.equal(runtimeInfo.gameTestMode, false, 'Packaged production binary must default to TEST_MODE = false (60m/60s)');
    assert.equal(runtimeInfo.hasSnakeText, false);
    assert.equal(runtimeInfo.hasTopScoreUI, false, 'Packaged UI must contain no competitive score cards');
    assert.equal(runtimeInfo.hasChatGamesBtn, false, 'Game launcher must not be embedded in chat');
    assert.deepEqual(runtimeInfo.scoreLocalKeys, [], 'No score/checkpoint localStorage keys allowed');

    // Exercise Electron IPC scheduler persistence inside packaged binary
    const now = Date.now();
    const probeState = {
      version: 1,
      userId: null,
      lastReminderTimestamp: now,
      nextReminderTimestamp: now + 3600_000,
      lastScheduledPopupAt: now,
      nextScheduledPopupAt: now + 3600_000,
      lastHandledInvitationId: null,
      lastSessionStartAt: null,
      currentSessionExpiryAt: null,
      lastCompletedSessionAt: null,
      sessionStatus: 'idle',
      activeInviteId: 'packaged-probe',
      activeInviteConsumed: false,
      activeSessionId: null,
      activeRunId: null,
      lastShownInviteId: null,
      lastObservedWallClockAt: now,
    };
    const ipcRoundTrip = await cdp.eval(`(async () => {
      const saved = await window.vcampDesktop.invoke('save_game_scheduler_state', { state: ${JSON.stringify(probeState)} });
      const loaded = await window.vcampDesktop.invoke('get_game_scheduler_state', {});
      const setFsTrue = await window.vcampDesktop.invoke('set_window_fullscreen', { enabled: true });
      const setFsFalse = await window.vcampDesktop.invoke('set_window_fullscreen', { enabled: false });
      const isFsSupported = typeof (await window.vcampDesktop.invoke('is_window_fullscreen', {})) === 'boolean';
      return { saved, loaded, setFsTrue, setFsFalse, isFsSupported };
    })()`);

    assert.equal(ipcRoundTrip.saved, true, 'save_game_scheduler_state must succeed in packaged app');
    assert.equal(ipcRoundTrip.loaded?.activeInviteId, 'packaged-probe', 'get_game_scheduler_state must return saved state');
    assert.equal(ipcRoundTrip.setFsTrue, true, 'set_window_fullscreen(true) IPC must return true in packaged app');
    assert.equal(ipcRoundTrip.setFsFalse, false, 'set_window_fullscreen(false) IPC must return false in packaged app');
    assert.equal(ipcRoundTrip.isFsSupported, true, 'is_window_fullscreen IPC must return boolean');
    assert.equal(fs.existsSync(SCHEDULER_JSON), true, `Packaged disk state file must exist at ${SCHEDULER_JSON}`);
    const vcampFiles = fs.readdirSync(path.join(TMP_USER_DATA, 'vcamp_data'));
    assert.equal(
      vcampFiles.some((f) => /score|checkpoint|leaderboard|rank/i.test(f)),
      false,
      `Packaged data dir must contain zero score/checkpoint files (found: ${vcampFiles.join(', ')})`
    );

    const targets = await httpGetJson(`http://127.0.0.1:${CDP_PORT}/json/list`);
    assert.equal(targets.filter((t) => t.type === 'page').length, 1, 'Packaged app must remain a single window');

    await cdp.captureScreenshot('packaged_electron_app.png');
    console.log('  ✓ Packaged VCompanion.exe app://vcamp/ load, IPC scheduler persistence, fullscreen IPC & single-window verified!');
  } finally {
    if (cdp) cdp.close();
    if (proc && !proc.killed) {
      try {
        proc.kill();
      } catch {}
    }
    await sleep(400);
    try {
      fs.rmSync(TMP_USER_DATA, { recursive: true, force: true });
    } catch {}
  }
}

main().catch((err) => {
  console.error('\n❌ PACKAGED ELECTRON VERIFICATION FAILED:\n', err);
  process.exit(1);
});
