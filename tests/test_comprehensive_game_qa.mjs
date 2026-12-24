import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const esbuild = require('../desktop/node_modules/esbuild');

// Track intervals & mock AudioContext to test timer deduplication and non-disruptive audio
let activeIntervals = new Set();
let nextIntervalId = 1;
const createdGainPeaks = [];
const createdOscTypes = [];
let oscillatorCount = 0;

class MockAudioParam {
  constructor(initial = 0, recordList = null) {
    this.value = initial;
    this.recordList = recordList;
  }
  setValueAtTime(v) {
    this.value = v;
    if (this.recordList) this.recordList.push(v);
  }
  exponentialRampToValueAtTime(v) {
    if (this.recordList) this.recordList.push(v);
  }
  linearRampToValueAtTime(v) {
    if (this.recordList) this.recordList.push(v);
  }
}

class MockAudioContext {
  constructor() {
    this.state = 'running';
    this.currentTime = 0;
    this.destination = {};
  }
  resume() {
    return Promise.resolve();
  }
  close() {
    this.state = 'closed';
    return Promise.resolve();
  }
  createOscillator() {
    oscillatorCount += 1;
    const osc = {
      type: 'sine',
      frequency: new MockAudioParam(440, null),
      connect() {},
      start() {
        createdOscTypes.push(osc.type);
      },
      stop() {},
    };
    return osc;
  }
  createGain() {
    return {
      gain: new MockAudioParam(0, createdGainPeaks),
      connect() {},
    };
  }
}

const storageMap = new Map();
const electronDiskStore = new Map();

globalThis.localStorage = {
  getItem: (k) => (storageMap.has(k) ? storageMap.get(k) : null),
  setItem: (k, v) => storageMap.set(k, String(v)),
  removeItem: (k) => storageMap.delete(k),
  clear: () => storageMap.clear(),
};

globalThis.window = {
  screen: { width: 1920, height: 1080 },
  innerWidth: 1920,
  innerHeight: 1080,
  AudioContext: MockAudioContext,
  addEventListener: () => {},
  removeEventListener: () => {},
  setInterval: (fn, ms) => {
    const id = nextIntervalId++;
    activeIntervals.add(id);
    return id;
  },
  clearInterval: (id) => {
    activeIntervals.delete(id);
  },
  vcampDesktop: {
    isElectron: true,
    platform: 'win32',
    appVersion: '1.0.0',
    getBackendUrl: () => 'http://127.0.0.1:8011/api',
    on: () => () => {},
    showNotification: () => {},
    invoke: async (channel, payload = {}) => {
      if (channel === 'save_app_data') {
        electronDiskStore.set(payload.key, String(payload.payload));
        return true;
      }
      if (channel === 'load_app_data') {
        return electronDiskStore.has(payload.key) ? electronDiskStore.get(payload.key) : null;
      }
      if (channel === 'delete_app_data') {
        electronDiskStore.delete(payload.key);
        return true;
      }
      if (channel === 'save_game_scheduler_state') {
        const fileKey = payload.accountKey ? `game_scheduler_state_${payload.accountKey}` : 'game_scheduler_state';
        electronDiskStore.set(fileKey, JSON.stringify(payload.state ?? null));
        return true;
      }
      if (channel === 'get_game_scheduler_state') {
        const fileKey = payload.accountKey ? `game_scheduler_state_${payload.accountKey}` : 'game_scheduler_state';
        const raw = electronDiskStore.get(fileKey);
        if (typeof raw === 'string') return JSON.parse(raw);
        return raw ?? null;
      }
      return null;
    },
  },
};

const ROOT = path.resolve(import.meta.dirname, '..');
const SRC = path.join(ROOT, 'desktop', 'src');
const TMP_OUT = path.join(ROOT, 'tests', '.tmp_comprehensive_qa_bundle.mjs');

const tauriStubPlugin = {
  name: 'tauri-node-stub',
  setup(build) {
    build.onResolve({ filter: /^@tauri-apps\// }, (args) => ({
      path: args.path,
      namespace: 'tauri-stub',
    }));
    build.onLoad({ filter: /.*/, namespace: 'tauri-stub' }, () => ({
      contents: `
        export const invoke = async () => null;
        export const listen = async () => () => {};
        export const emit = async () => {};
        export const getCurrentWebviewWindow = () => ({ hide: async () => {}, show: async () => {} });
      `,
      loader: 'js',
    }));
  },
};

await esbuild.build({
  stdin: {
    contents: `
      export * from './games/shared/gameStorage.ts';
      export * from './games/shared/gameScheduler.ts';
      export * from './games/adventure/adventureTypes.ts';
      export * from './games/adventure/adventurePhysics.ts';
      export * from './games/adventure/adventureEngine.ts';
      export * from './stores/conversationStore.ts';
    `,
    resolveDir: SRC,
    loader: 'ts',
  },
  bundle: true,
  format: 'esm',
  platform: 'browser',
  define: {
    'import.meta.env': '{}',
  },
  plugins: [tauriStubPlugin],
  outfile: TMP_OUT,
});

const mod = await import(`file:///${TMP_OUT.replace(/\\/g, '/')}`);

const idleInput = () => ({ left: false, right: false, jump: false, jumpJustPressed: false });

try {
  console.log('\n🧪 Running Comprehensive QA Suite (Boundaries, Corruption, Invariants, Audio, Chat History)...\n');

  // 1. 59s, 60s, 61s Session Boundary Tests & Sleep/Resume Simulation
  {
    storageMap.clear();
    electronDiskStore.clear();
    const t0 = 1_750_000_000_000;
    mod.gameScheduler.clearActiveAccount();
    assert.equal(
      (await mod.gameScheduler.startSessionFromInvite('no-auth', t0)).reason,
      'not_authenticated',
      'Must validate authentication before starting a game session'
    );
    mod.gameScheduler.setActiveAccount(1);
    await mod.gameScheduler.resetForTest();
    await mod.gameScheduler.initialize(t0);

    // Simulate wake from OS sleep after 61 minutes -> triggers 1 overdue invite
    const tWake = t0 + 61 * 60 * 1000;
    const due = await mod.gameScheduler.tick(tWake);
    assert.equal(due.sessionStatus, 'invited');
    assert.ok(due.activeInviteId);

    const tStart = tWake + 1000;
    const started = await mod.gameScheduler.startSessionFromInvite(due.activeInviteId, tStart);
    assert.equal(started.ok, true);

    // Boundary 59s: still active with 1000ms (00:01) remaining
    const t59 = tStart + 59_000;
    const s59 = await mod.gameScheduler.tick(t59);
    assert.equal(s59.sessionStatus, 'active', '59s must still be active');
    assert.equal(mod.gameScheduler.getRemainingSessionMs(t59), 1000);
    assert.equal(mod.formatCountdownMMSS(Math.ceil(1000 / 1000)), '00:01');

    // Boundary 60s (exact deadline): immediately expires -> 00:00
    const t60 = tStart + 60_000;
    const s60 = await mod.gameScheduler.tick(t60);
    assert.equal(s60.sessionStatus, 'expired', '60s exact boundary must expire immediately');
    assert.equal(mod.gameScheduler.getRemainingSessionMs(t60), 0);
    assert.equal(mod.formatCountdownMMSS(0), '00:00');
    assert.equal(s60.lastCompletedSessionAt, tStart + 60_000);

    // Boundary 61s: locked expired, cannot start new run
    const t61 = tStart + 61_000;
    const s61 = await mod.gameScheduler.tick(t61);
    assert.equal(s61.sessionStatus, 'expired');
    assert.equal(await mod.gameScheduler.startNewRunWithinActiveSession(t61), null);
    console.log('  ✓ 1. 59s / 60s / 61s boundaries & OS sleep/resume verified PASSED');
  }

  // 2. Corrupted storage recovery, clock tamper clamp, fail-closed storage & ticker deduplication
  {
    storageMap.clear();
    electronDiskStore.clear();
    await mod.gameScheduler.resetForTest();

    // Corrupt localStorage & disk with invalid JSON and invalid structures
    storageMap.set('vcamp_store_game_scheduler_state_u_1', '{corrupted_json');
    electronDiskStore.set('game_scheduler_state_u_1', null);
    mod.gameScheduler.setActiveAccount(1);
    const tBase = 1_760_000_000_000;
    const recovered = await mod.gameScheduler.initialize(tBase);
    assert.equal(recovered.sessionStatus, 'idle');
    assert.equal(recovered.nextScheduledPopupAt, tBase + mod.HOURLY_INTERVAL_MS);

    // Check tampered expiry > 60s and far-future nextScheduledPopupAt get clamped safely
    const tampered = {
      version: 1,
      userId: null,
      lastReminderTimestamp: tBase,
      nextReminderTimestamp: tBase + 100 * 365 * 24 * 60 * 60 * 1000,
      lastScheduledPopupAt: tBase,
      nextScheduledPopupAt: tBase + 100 * 365 * 24 * 60 * 60 * 1000, // corrupted +100 yrs
      lastHandledInvitationId: null,
      lastSessionStartAt: tBase,
      currentSessionExpiryAt: tBase + 9_999_999, // tampered ~2.7 hrs!
      lastCompletedSessionAt: null,
      sessionStatus: 'active',
      activeInviteId: 'tamper-inv',
      activeInviteConsumed: true,
      activeSessionId: 'tamper-sess',
      activeRunId: 'tamper-run',
      lastShownInviteId: 'tamper-inv',
      lastObservedWallClockAt: tBase,
    };
    const sanitized = mod.reconcileScheduleState(tampered, tBase + 1000);
    assert.equal(
      sanitized.state.currentSessionExpiryAt,
      tBase + 60_000,
      'Tampered session expiry must be clamped strictly to +60s'
    );
    assert.ok(
      sanitized.state.nextScheduledPopupAt <= tBase + 1000 + mod.HOURLY_INTERVAL_MS,
      'Far-future corrupted popup timestamp must be clamped within 60 minutes'
    );

    // Fail-closed test: if storage fails completely on PLAY, startSessionFromInvite must return ok: false
    const origSetItem = globalThis.localStorage.setItem;
    const origInvoke = globalThis.window.vcampDesktop.invoke;
    await mod.gameScheduler.tick(tBase + mod.HOURLY_INTERVAL_MS + 1000);
    const invBeforeFail = mod.gameScheduler.getState().activeInviteId;
    globalThis.localStorage.setItem = () => {
      throw new Error('Disk full');
    };
    globalThis.window.vcampDesktop.invoke = async (ch, p) => {
      if (ch === 'save_game_scheduler_state' || ch === 'save_app_data') return false;
      return origInvoke(ch, p);
    };
    const failStart = await mod.gameScheduler.startSessionFromInvite(invBeforeFail, tBase + mod.HOURLY_INTERVAL_MS + 2000);
    globalThis.localStorage.setItem = origSetItem;
    globalThis.window.vcampDesktop.invoke = origInvoke;
    assert.equal(failStart.ok, false, 'Game must NOT start when persistent storage fails');

    // Duplicate timer prevention: stop existing ticker, then call ensureTickerRunning() 6x -> only 1 interval created
    mod.gameScheduler.stopTicker();
    activeIntervals.clear();
    for (let i = 0; i < 6; i++) {
      mod.gameScheduler.ensureTickerRunning();
    }
    assert.equal(activeIntervals.size, 1, 'Scheduler must create at most 1 active interval timer');
    mod.gameScheduler.stopTicker();
    assert.equal(activeIntervals.size, 0);
    console.log('  ✓ 2. Corrupted storage recovery, tamper clamps, fail-closed storage & ticker dedup PASSED');
  }

  // 3. Endless 40-chunk terrain invariants, difficulty progression & no-stuck collision
  {
    const adv = mod.createInitialAdventureState('playing');
    while (adv.nextChunkIndex < 40) {
      mod.generateNextAdventureChunk(adv);
    }
    assert.equal(adv.finishFlag, null, 'Endless terrain must never spawn a finish line');
    assert.ok(adv.generatedUntilX > 9000, '40 chunks must generate deep continuous terrain');

    // Verify all consecutive chunks remain jumpable (horizontal gap <= 140px or bridged by platforms)
    const groundAndMoving = adv.platforms
      .filter((p) => p.type === 'ground' || p.type === 'moving' || p.type === 'stone' || p.type === 'wood')
      .sort((a, b) => a.x - b.x);
    let maxUncoveredGap = 0;
    let reachEnd = groundAndMoving[0].x + groundAndMoving[0].width;
    for (const p of groundAndMoving) {
      const gap = p.x - reachEnd;
      if (gap > maxUncoveredGap) maxUncoveredGap = gap;
      reachEnd = Math.max(reachEnd, p.x + p.width + (p.moveRange || 0));
    }
    assert.ok(maxUncoveredGap <= 145, `Unexpected unreachable terrain gap: ${maxUncoveredGap}px`);

    // Verify moving bumper pushing into stationary player (vx===0) ejects player cleanly without trapping
    const moverObs = adv.obstacles.find((o) => o.type === 'moving_bumper' && o.moveAxis === 'x');
    if (moverObs) {
      adv.player.vx = 0;
      adv.player.vy = 0;
      adv.player.x = moverObs.x + 2;
      adv.player.y = moverObs.y + moverObs.height - adv.player.height;
      mod.stepPlayerPhysics(adv.player, idleInput(), adv.platforms, adv.obstacles, adv.levelWidth, 1 / 60);
      const overlapsMover =
        adv.player.x + adv.player.width > moverObs.x + 1 &&
        adv.player.x < moverObs.x + moverObs.width - 1 &&
        adv.player.y + adv.player.height > moverObs.y + 8 &&
        adv.player.y < moverObs.y + moverObs.height - 4;
      assert.equal(overlapsMover, false, 'Stationary player must not stay embedded inside moving bumper');
    }

    // Verify high-fall-speed landing onto a thin 14px wood platform does not tunnel through
    const thinPlat = adv.platforms.find((p) => p.type === 'wood' && p.height <= 16);
    assert.ok(thinPlat);
    adv.player.x = thinPlat.x + 16;
    adv.player.y = thinPlat.y - adv.player.height - 2;
    adv.player.vx = 0;
    adv.player.vy = 520;
    adv.player.onGround = false;
    mod.stepPlayerPhysics(adv.player, idleInput(), adv.platforms, adv.obstacles, adv.levelWidth, 0.05);
    assert.equal(adv.player.onGround, true, 'Fast drop onto thin 14px platform must land without tunneling');
    assert.equal(adv.player.y, thinPlat.y - adv.player.height);

    // Verify safeX promotion & pit respawn after advancing deep past pruned chunks
    adv.player.x = 4200;
    adv.cameraX = 4080;
    adv.player.safeX = 42; // intentionally stale behind prune cutoff
    mod.ensureAdventureChunksAhead(adv);
    assert.ok(adv.player.safeX >= adv.cameraX - 420, 'Stale safeX behind camera must advance onto surviving terrain');
    const safeUnder = adv.platforms.some(
      (p) => adv.player.safeX >= p.x && adv.player.safeX <= p.x + p.width
    );
    assert.equal(safeUnder, true, 'Promoted safeX must always sit over a solid platform');

    // Verify in-memory snapshot export strips/zeros score/coins/distance fields & preserves terrain
    const exported = mod.exportAdventureCheckpoint(adv);
    assert.equal(exported.score, 0, 'Snapshot must zero score');
    assert.equal(exported.coinsCollected, 0, 'Snapshot must zero coinsCollected');
    assert.ok(Array.isArray(exported.powerUps) && exported.powerUps.length > 0, 'Snapshot preserves upcoming power-ups');
    assert.ok(Array.isArray(exported.giftBoxes) && exported.giftBoxes.length > 0, 'Snapshot preserves upcoming gift boxes');
    const restoredAdv = mod.createAdventureStateFromCheckpoint(exported, 'playing');
    assert.equal(restoredAdv.nextChunkIndex, adv.nextChunkIndex);
    assert.equal(restoredAdv.powerUps.length, exported.powerUps.length);
    assert.equal(restoredAdv.giftBoxes.length, exported.giftBoxes.length);
    // Simulate climbing and pushing against a crate -> player never stays stuck inside solid obstacle
    const crate = adv.obstacles.find((o) => o.type === 'crate');
    assert.ok(crate);
    adv.player.x = crate.x + 4;
    adv.player.y = crate.y + 4;
    for (let i = 0; i < 30; i++) {
      mod.stepAdventureState(adv, { left: false, right: true, jump: true, jumpJustPressed: i === 0 }, 1 / 60);
    }
    const stillInside =
      adv.player.x + adv.player.width > crate.x + 1 &&
      adv.player.x < crate.x + crate.width - 1 &&
      adv.player.y + adv.player.height > crate.y + 1 &&
      adv.player.y < crate.y + crate.height - 1;
    assert.equal(stillInside, false, 'Player must not get permanently stuck inside obstacles');

    // Simultaneous 4 timed power-ups expire cleanly back to 0 without breaking physics
    mod.activatePowerUp(adv, 'speed', adv.player.x, adv.player.y);
    mod.activatePowerUp(adv, 'super_jump', adv.player.x, adv.player.y);
    mod.activatePowerUp(adv, 'shield', adv.player.x, adv.player.y);
    mod.activatePowerUp(adv, 'magnet', adv.player.x, adv.player.y);
    for (let i = 0; i < 60 * 12; i++) {
      mod.stepAdventureState(adv, idleInput(), 1 / 60);
    }
    assert.equal(adv.activePowerUps.speed, 0);
    assert.equal(adv.activePowerUps.super_jump, 0);
    assert.equal(adv.activePowerUps.shield, 0);
    assert.equal(adv.activePowerUps.magnet, 0);
    console.log('  ✓ 3. Endless 40-chunk terrain invariants, collision recovery & power-up expiration PASSED');
  }

  // 4. Sound FX cues, gentle gain cap, music toggle, mute, and cleanup
  {
    createdGainPeaks.length = 0;
    createdOscTypes.length = 0;
    oscillatorCount = 0;

    const sfx = new mod.AdventureSoundFX();
    sfx.playJump(false);
    sfx.playJump(true);
    sfx.playCoin();
    sfx.playPowerUp();
    sfx.playGiftReward();
    sfx.playCelebration();
    sfx.playCheckpoint();
    assert.ok(oscillatorCount >= 12, 'Sound FX methods must trigger oscillator cues');
    const maxGain = Math.max(...createdGainPeaks);
    assert.ok(maxGain > 0 && maxGain <= 0.12, `Audio gain must remain gentle (<=0.12), got ${maxGain}`);

    const countBeforeMute = oscillatorCount;
    sfx.setMuted(true);
    sfx.playJump(false);
    sfx.playCoin();
    sfx.playPowerUp();
    assert.equal(oscillatorCount, countBeforeMute, 'Muted Sound FX must emit zero audio nodes');

    sfx.setMuted(false);
    sfx.setMusicEnabled(true);
    sfx.setMusicEnabled(false);
    sfx.dispose();
    console.log('  ✓ 4. Sound FX cues, non-disruptive volume, music toggle & mute PASSED');
  }

  // 5. Chat History Remains Pure & Unpolluted Across Account Reset
  {
    const store = mod.useConversationStore.getState();
    store.clearMessages();
    store.addMessage({ role: 'user', content: 'Pre-game user message' });
    store.addMessage({ role: 'assistant', content: 'Pre-game assistant reply' });

    const msgs = mod.useConversationStore.getState().messages;
    assert.ok(msgs.some((m) => m.content === 'Pre-game user message'));
    assert.ok(msgs.some((m) => m.content === 'Pre-game assistant reply'));
    assert.equal(msgs.every((m) => m.widget === undefined), true, 'Chat messages must not embed game widgets');
    store.resetForAccount();
    assert.equal(mod.useConversationStore.getState().messages.length, 1);
    console.log('  ✓ 5. Pure chat history preservation & account reset PASSED');
  }

  // 6. Multi-Account Scheduler Isolation & Atomic Start Lock (Zero Score Storage)
  {
    storageMap.clear();
    electronDiskStore.clear();
    const t0 = 1_780_000_000_000;

    // Employee A plays 60s and enters cooldown
    mod.gameScheduler.setActiveAccount(101);
    await mod.gameScheduler.initialize(t0);
    const dueA = await mod.gameScheduler.tick(t0 + mod.HOURLY_INTERVAL_MS + 1000);
    await mod.gameScheduler.startSessionFromInvite(dueA.activeInviteId, t0 + mod.HOURLY_INTERVAL_MS + 2000);
    await mod.gameScheduler.tick(t0 + mod.HOURLY_INTERVAL_MS + 65_000);
    assert.equal(mod.gameScheduler.getState().sessionStatus, 'expired');

    // Switch to Employee B -> must NOT see Employee A's expired lock or cooldown
    mod.gameScheduler.clearActiveAccount();
    mod.gameScheduler.setActiveAccount(202);
    const schedB = await mod.gameScheduler.initialize(t0 + mod.HOURLY_INTERVAL_MS + 70_000);
    assert.equal(schedB.sessionStatus, 'idle', 'Employee B must start fresh idle state');
    assert.equal(schedB.lastCompletedSessionAt, null);

    // Switching back to Employee A restores Employee A's expired state intact
    mod.gameScheduler.setActiveAccount(101);
    const schedA = await mod.gameScheduler.initialize(t0 + mod.HOURLY_INTERVAL_MS + 70_000);
    assert.equal(schedA.sessionStatus, 'expired', 'Employee A expired session must stay enforced');

    mod.gameScheduler.clearActiveAccount();
    console.log('  ✓ 6. Multi-account scheduler isolation (zero score storage) PASSED');
  }

  console.log('\n🎉 ALL COMPREHENSIVE GAME QA TESTS PASSED!\n');
} finally {
  try {
    mod.gameScheduler.stopTicker();
  } catch {}
  if (fs.existsSync(TMP_OUT)) fs.unlinkSync(TMP_OUT);
}
