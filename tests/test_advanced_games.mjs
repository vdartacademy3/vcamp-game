import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const esbuild = require('../desktop/node_modules/esbuild');

// Mock Electron disk persistence + browser localStorage
const electronDiskStore = new Map();
const storageMap = new Map();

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
  addEventListener: () => {},
  removeEventListener: () => {},
  setInterval: globalThis.setInterval,
  clearInterval: globalThis.clearInterval,
  vcampDesktop: {
    isElectron: true,
    platform: 'win32',
    appVersion: '1.0.0',
    getBackendUrl: () => 'http://127.0.0.1:8000/api',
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
      const k = payload.accountKey ? `game_scheduler_state_${payload.accountKey}` : 'game_scheduler_state';
      electronDiskStore.set(k, JSON.stringify(payload.state ?? null));
      return true;
    }
    if (channel === 'get_game_scheduler_state') {
      const k = payload.accountKey ? `game_scheduler_state_${payload.accountKey}` : 'game_scheduler_state';
      const raw = electronDiskStore.get(k);
      return raw ? JSON.parse(raw) : null;
    }
      return null;
    },
  },
};

const ROOT = path.resolve(import.meta.dirname, '..');
const SRC = path.join(ROOT, 'desktop', 'src');
const TMP_OUT = path.join(ROOT, 'tests', '.tmp_advanced_games_bundle.mjs');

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
      export * from './games/adventure/adventureEngine.ts';
      export * from './stores/conversationStore.ts';
      export * from './services/sentimentService.ts';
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

try {
  console.log('\n🚀 Running VCamp Persistent Hourly Game & 60s Session Verification Suite...\n');

  // 1. Snake game & competitive score storage completely removed
  {
    assert.equal(fs.existsSync(path.join(SRC, 'games', 'snake')), false, 'Snake folder must be removed');
    assert.equal(fs.existsSync(path.join(SRC, 'games', 'shared', 'GameTopScoresCard.tsx')), false, 'GameTopScoresCard must be removed');
    assert.equal(typeof mod.recordTopScore, 'undefined', 'recordTopScore must be removed');
    assert.equal(typeof mod.loadTopScores, 'undefined', 'loadTopScores must be removed');
    assert.equal(typeof mod.saveCheckpoint, 'undefined', 'checkpoint persistence must be removed');
    const msgListSrc = fs.readFileSync(path.join(SRC, 'chat', 'MessageList.tsx'), 'utf8');
    const chatWinSrc = fs.readFileSync(path.join(SRC, 'chat', 'ChatWindow.tsx'), 'utf8');
    const inputSrc = fs.readFileSync(path.join(SRC, 'chat', 'MessageInput.tsx'), 'utf8');
    const storeSrc = fs.readFileSync(path.join(SRC, 'stores', 'conversationStore.ts'), 'utf8');
    for (const s of [msgListSrc, chatWinSrc, inputSrc, storeSrc]) {
      assert.equal(/snake/i.test(s), false, 'No Snake references may remain in chat files');
      assert.equal(/break_invite|adventure_game|GameTopScoresCard/i.test(s), false, 'No game or score widgets may remain in chat files');
    }
    console.log('  ✓ 1. Snake, score storage & chat-embedded game references removed PASSED');
  }

  // 2. Persistent hourly schedule does not reset on reload & prevents duplicate invitations
  {
    storageMap.clear();
    electronDiskStore.clear();
    const t0 = 1_700_000_000_000;
    mod.gameScheduler.setActiveAccount(1);
    const s1 = await mod.gameScheduler.initialize(t0);
    assert.equal(s1.sessionStatus, 'idle');
    assert.equal(s1.nextScheduledPopupAt, t0 + mod.HOURLY_INTERVAL_MS);

    // Reload 15 minutes later (simulated wipe of memory + localStorage, reload from Electron disk)
    storageMap.clear();
    await mod.gameScheduler.resetForTest();
    // Put Electron disk state back as persisted
    electronDiskStore.set('game_scheduler_state_u_1', JSON.stringify(s1));
    mod.gameScheduler.setActiveAccount(1);
    const sReloaded = await mod.gameScheduler.initialize(t0 + 15 * 60 * 1000);
    assert.equal(
      sReloaded.nextScheduledPopupAt,
      s1.nextScheduledPopupAt,
      'Reloading must NOT reset the 1-hour countdown'
    );
    assert.equal(sReloaded.sessionStatus, 'idle');

    // Reopen 3 hours later (missed multiple hours while closed) -> triggers ONLY ONE invitation
    const t3Hours = t0 + 3 * mod.HOURLY_INTERVAL_MS + 5000;
    const sDue = await mod.gameScheduler.tick(t3Hours);
    assert.equal(sDue.sessionStatus, 'invited');
    assert.ok(sDue.activeInviteId, 'One invitation must be generated when due');
    assert.equal(
      sDue.nextScheduledPopupAt,
      t3Hours + mod.HOURLY_INTERVAL_MS,
      'Next invitation must be scheduled +60m after delayed popup'
    );

    const autoCheck1 = mod.gameScheduler.shouldAutoShowInvite();
    assert.equal(autoCheck1.show, true);
    await mod.gameScheduler.markInviteShown(autoCheck1.inviteId);

    // Reloading after invitation shown must NOT duplicate invitation
    const autoCheck2 = mod.gameScheduler.shouldAutoShowInvite();
    assert.equal(autoCheck2.show, false, 'Same hourly invitation must not show again on reload');
    console.log('  ✓ 2. Persistent hourly schedule, reload preservation & duplicate prevention PASSED');
  }

  // 3. Strict 60s session, reload preservation, anti-bypass, SKIP & expiration lock
  {
    const tInvite = mod.gameScheduler.getState().lastScheduledPopupAt + 2000;
    const res = await mod.gameScheduler.startSessionFromInvite(
      mod.gameScheduler.getState().activeInviteId,
      tInvite
    );
    assert.equal(res.ok, true);
    assert.equal(res.state.sessionStatus, 'active');
    assert.equal(res.state.lastSessionStartAt, tInvite);
    assert.equal(res.state.currentSessionExpiryAt, tInvite + 60_000);
    assert.equal(res.state.lastHandledInvitationId, res.state.activeInviteId);

    // Trying to reuse the same inviteId must fail (1 invite -> 1 session)
    const reuse = await mod.gameScheduler.startSessionFromInvite(res.state.activeInviteId, tInvite + 5000);
    assert.equal(reuse.ok, false, 'One invitation cannot create multiple sessions');

    // Refresh mid-session (25s elapsed -> 35s remaining) preserves exact remaining time
    const tMid = tInvite + 25_000;
    const remMid = mod.gameScheduler.getRemainingSessionMs(tMid);
    assert.equal(remMid, 35_000, 'Mid-session reload must preserve remaining 35s');

    // Restarting a run within active session keeps original currentSessionExpiryAt
    const run2 = await mod.gameScheduler.startNewRunWithinActiveSession(tMid);
    assert.ok(run2);
    assert.equal(
      mod.gameScheduler.getState().currentSessionExpiryAt,
      tInvite + 60_000,
      'Restart within session must not extend 60s expiry'
    );

    // Clock rollback attempt cannot extend session
    const rollbackCheck = mod.reconcileScheduleState(mod.gameScheduler.getState(), tInvite - 60_000);
    assert.equal(rollbackCheck.state.sessionStatus, 'expired', 'Clock rollback must expire session safely');

    // At 60s expiry -> session ends automatically & cannot resume after restart
    const tExpired = tInvite + 60_001;
    const expiredState = await mod.gameScheduler.tick(tExpired);
    assert.equal(expiredState.sessionStatus, 'expired');
    assert.equal(mod.gameScheduler.getRemainingSessionMs(tExpired), 0);

    const restartAfterExpire = await mod.gameScheduler.startNewRunWithinActiveSession(tExpired + 1000);
    assert.equal(restartAfterExpire, null, 'Expired session cannot restart or resume');

    // Next hourly invite -> SKIP dismisses immediately, prevents repeat, and reschedules +60m
    const tNextDue = expiredState.nextScheduledPopupAt + 1000;
    const nextDueState = await mod.gameScheduler.tick(tNextDue);
    assert.equal(nextDueState.sessionStatus, 'invited');
    const skipInvId = nextDueState.activeInviteId;
    const skipped = await mod.gameScheduler.skipInvite(skipInvId, tNextDue + 500);
    assert.equal(skipped.ok, true);
    assert.equal(skipped.state.sessionStatus, 'idle');
    assert.equal(skipped.state.lastHandledInvitationId, skipInvId);
    assert.equal(mod.gameScheduler.hasPendingUnhandledInvite().pending, false);
    assert.ok(skipped.state.nextScheduledPopupAt >= tNextDue + mod.HOURLY_INTERVAL_MS);
    assert.equal((await mod.gameScheduler.startSessionFromInvite(skipInvId, tNextDue + 1000)).ok, false);
    console.log('  ✓ 3. Strict 60s session, mid-game reload, SKIP & anti-bypass PASSED');
  }

  // 4. Endless Adventure Phase 2: All 5 Power-Ups, Gift Boxes, Environments, Animations, Audio, Top 3 & Checkpoints
  {
    storageMap.clear();
    electronDiskStore.clear();

    const adv = mod.createInitialAdventureState('playing');
    assert.equal(adv.mode, 'endless');
    assert.equal(adv.finishFlag, null);
    assert.ok(mod.ALL_ENVIRONMENTS.length === 5, 'Must support all 5 colourful environments');

    // Test all 5 power-ups
    mod.activatePowerUp(adv, 'speed', 100, 150);
    mod.activatePowerUp(adv, 'super_jump', 120, 150);
    mod.activatePowerUp(adv, 'shield', 140, 150);
    mod.activatePowerUp(adv, 'magnet', 160, 150);
    const scoreBeforeGolden = adv.score;
    mod.activatePowerUp(adv, 'golden_coin', 180, 150);
    assert.ok(adv.activePowerUps.speed > 0);
    assert.ok(adv.activePowerUps.super_jump > 0);
    assert.ok(adv.activePowerUps.shield > 0);
    assert.ok(adv.activePowerUps.magnet > 0);
    assert.ok(adv.score >= scoreBeforeGolden + 70, 'Golden Coin power-up awards bonus points');

    // Coin Magnet attracts nearby coin toward player
    const testCoin = adv.coins.find((c) => !c.collected);
    assert.ok(testCoin);
    testCoin.x = adv.player.x + 80;
    testCoin.baseY = adv.player.y;
    const prevCoinX = testCoin.x;
    mod.stepAdventureState(adv, { left: false, right: false, jump: false, jumpJustPressed: false }, 1 / 60);
    assert.ok(testCoin.x < prevCoinX, 'Coin Magnet must pull nearby coins toward player');

    // Gift box reward + achievement badge unlocking
    const gift = adv.giftBoxes.find((g) => !g.opened);
    assert.ok(gift, 'Level must spawn random surprise Gift Boxes');
    adv.player.x = gift.x;
    adv.player.y = gift.y;
    mod.stepAdventureState(adv, { left: false, right: false, jump: false, jumpJustPressed: false }, 1 / 60);
    assert.equal(gift.opened, true, 'Touching Gift Box must open surprise reward');
    assert.ok(adv.giftsOpened >= 1);
    assert.ok(adv.achievements.some((a) => a.id === 'gift_opener'), 'Opening gift box unlocks achievement badge');

    // Environment transition when progressing distance
    const initialTheme = adv.currentTheme;
    adv.player.x = 42 + 120 * 16;
    mod.stepAdventureState(adv, { left: false, right: true, jump: false, jumpJustPressed: false }, 1 / 60);
    assert.notEqual(adv.currentTheme, initialTheme, 'Environment must transition smoothly to another biome');
    assert.ok(adv.visitedThemes.length >= 2);
    assert.ok(adv.achievements.some((a) => a.id === 'world_traveler'));

    // Friendly pit respawn
    adv.player.y = 400;
    mod.stepAdventureState(adv, { left: false, right: false, jump: false, jumpJustPressed: false }, 1 / 60);
    assert.equal(adv.status, 'playing', 'Falling into pit performs friendly respawn');
    assert.ok(adv.player.y < 250);

    // Sound FX mute & music controls clean no-op in Node
    const sfx = new mod.AdventureSoundFX();
    sfx.setMusicEnabled(true);
    sfx.setMuted(true);
    sfx.playPowerUp();
    sfx.playGiftReward();
    sfx.playCelebration();
    sfx.dispose();

    // Verify zero persistent score or checkpoint records are saved on disk or localStorage
    for (const k of [...storageMap.keys(), ...electronDiskStore.keys()]) {
      assert.equal(/score|leaderboard|checkpoint|rank/i.test(k), false, `Forbidden score/checkpoint key persisted: ${k}`);
    }
    console.log('  ✓ 4. Phase 2 Power-ups, Gift Boxes, Biomes, Respawn, Audio & zero score persistence PASSED');
  }

  // 5. Sentiment analysis & chat unaffected
  {
    const sentiment = mod.analyzeSentimentLocal('I am feeling motivated today!');
    assert.ok(['happy', 'motivated', 'excited'].includes(sentiment.sentiment));
    const store = mod.useConversationStore.getState();
    store.clearMessages();
    const msg = store.addMessage({ role: 'user', content: 'Regular work message' });
    assert.equal(msg.content, 'Regular work message');
    console.log('  ✓ 5. Sentiment analysis and regular chat unaffected PASSED');
  }

  console.log('\n🎉 ALL PERSISTENT HOURLY GAME & 60s SESSION TESTS PASSED!\n');
} finally {
  try {
    mod.gameScheduler.stopTicker();
  } catch {}
  if (fs.existsSync(TMP_OUT)) fs.unlinkSync(TMP_OUT);
}
