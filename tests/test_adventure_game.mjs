import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const esbuild = require('../desktop/node_modules/esbuild');

// Minimal browser globals for testing stores/modules in Node.js
const storageMap = new Map();
globalThis.localStorage = {
  getItem: (k) => (storageMap.has(k) ? storageMap.get(k) : null),
  setItem: (k, v) => storageMap.set(k, String(v)),
  removeItem: (k) => storageMap.delete(k),
  clear: () => storageMap.clear(),
};
if (!globalThis.window) {
  globalThis.window = {
    screen: { width: 1920, height: 1080 },
    innerWidth: 1920,
    innerHeight: 1080,
    addEventListener: () => {},
    removeEventListener: () => {},
  };
}

const ROOT = path.resolve(import.meta.dirname, '..');
const SRC = path.join(ROOT, 'desktop', 'src');
const TMP_OUT = path.join(ROOT, 'tests', '.tmp_adventure_game_bundle.mjs');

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
        export const getCurrentWebviewWindow = () => ({
          hide: async () => {},
          show: async () => {},
        });
      `,
      loader: 'js',
    }));
  },
};

await esbuild.build({
  stdin: {
    contents: `
      export * from './games/adventure/adventureTypes.ts';
      export * from './games/adventure/adventurePhysics.ts';
      export * from './games/adventure/adventureEngine.ts';
      export * from './stores/conversationStore.ts';
      export * from './hooks/useResponsiveDimensions.ts';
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
  console.log('\n🎮 Running VCamp SkyHop Adventure (Endless) Verification Suite...\n');

  // 1. Character movement (left, right), jump & double jump
  {
    const state = mod.createInitialAdventureState('playing');
    const startX = state.player.x;
    const startY = state.player.y;

    for (let i = 0; i < 20; i++) {
      mod.stepAdventureState(state, { left: false, right: true, jump: false, jumpJustPressed: false }, 1 / 60);
    }
    assert.ok(state.player.x > startX + 20, 'Player must move right');
    assert.equal(state.player.facing, 1);

    const midX = state.player.x;
    for (let i = 0; i < 25; i++) {
      mod.stepAdventureState(state, { left: true, right: false, jump: false, jumpJustPressed: false }, 1 / 60);
    }
    assert.ok(state.player.x < midX, 'Player must move left');
    assert.equal(state.player.facing, -1);

    // Primary jump
    mod.stepAdventureState(state, { left: false, right: false, jump: true, jumpJustPressed: true }, 1 / 60);
    for (let i = 0; i < 15; i++) {
      mod.stepAdventureState(state, { left: false, right: false, jump: true, jumpJustPressed: false }, 1 / 60);
    }
    // Mid-air double jump!
    mod.stepAdventureState(state, { left: false, right: false, jump: true, jumpJustPressed: true }, 1 / 60);
    assert.equal(state.player.didDoubleJump, true, 'Mid-air jump press must trigger double jump');
    assert.equal(state.doubleJumpCount, 1);

    let minY = startY;
    for (let i = 0; i < 65; i++) {
      mod.stepAdventureState(state, { left: false, right: false, jump: true, jumpJustPressed: false }, 1 / 60);
      if (state.player.y < minY) minY = state.player.y;
    }
    assert.ok(startY - minY > 95, `Expected double-jump apex > 95px, got ${startY - minY}`);
    assert.equal(state.player.onGround, true, 'Player should land back on ground');
    console.log('  ✓ 1. Character movement (left/right), jump & double jump PASSED');
  }

  // 2. Coin collection, score, particles, and floating text
  {
    const state = mod.createInitialAdventureState('playing');
    const firstCoin = state.coins[0];
    state.player.x = firstCoin.x - state.player.width / 2;
    state.player.y = firstCoin.y - state.player.height / 2;
    state.player.vx = 0;
    state.player.vy = 0;

    let coinHookCalled = false;
    mod.stepAdventureState(state, idleInput(), 1 / 60, {
      onCoinCollect: () => {
        coinHookCalled = true;
      },
    });
    assert.equal(firstCoin.collected, true, 'Coin must be marked collected');
    assert.equal(state.coinsCollected, 1);
    assert.ok(state.score >= 10);
    assert.equal(coinHookCalled, true);
    assert.ok(state.particles.length > 0, 'Coin pickup must spawn particle effects');
    assert.ok(state.floatingTexts.some((ft) => ft.text.includes('+10')), 'Coin pickup must spawn +10 popup');
    console.log('  ✓ 2. Coin collection, scoring, and particle effects PASSED');
  }

  // 3. Solid obstacles vs dangerous spike obstacle collision
  {
    const state = mod.createInitialAdventureState('playing');
    const crate = state.obstacles.find((o) => o.type === 'crate');
    assert.ok(crate, 'Level must include a solid crate obstacle');
    state.player.x = crate.x - state.player.width - 1;
    state.player.y = crate.y;
    state.player.vx = 180;
    mod.stepAdventureState(state, { left: false, right: true, jump: false, jumpJustPressed: false }, 1 / 60);
    assert.ok(state.player.x <= crate.x - state.player.width + 0.01, 'Solid crate must block player');

    const spike = state.obstacles.find((o) => o.dangerous);
    assert.ok(spike, 'Level must include a dangerous spike obstacle');
    const livesBefore = state.player.lives;
    state.player.x = spike.x + 2;
    state.player.y = spike.y - state.player.height + 9;
    mod.stepAdventureState(state, idleInput(), 1 / 60);
    assert.equal(state.player.lives, livesBefore - 1, 'Spike collision must reduce player hearts');
    assert.ok(state.player.invulnTimer > 0, 'Player must receive brief invulnerability after hit');
    console.log('  ✓ 3. Solid crate blocking & dangerous spike collision PASSED');
  }

  // 4. Enemy collision (stomp, Protective Shield & friendly stress-relief respawn)
  {
    const state = mod.createInitialAdventureState('playing');
    const enemy = state.enemies.find((e) => e.type === 'hopper' || e.type === 'roller');
    assert.ok(enemy, 'Endless generator must spawn stompable enemies');

    const scoreBefore = state.score;
    state.player.x = enemy.x;
    state.player.y = enemy.y - state.player.height + 4;
    state.player.vy = 120;
    mod.stepAdventureState(state, idleInput(), 1 / 60);
    assert.equal(enemy.defeated, true, 'Landing on enemy top must defeat enemy');
    assert.ok(state.score >= scoreBefore + 25, 'Stomping enemy must award 25 bonus points');
    assert.ok(state.player.vy < 0, 'Stomping enemy must bounce player upward');

    // Shield absorbs enemy collision cleanly
    const shieldedEnemy = state.enemies.find((e) => !e.defeated);
    assert.ok(shieldedEnemy, 'Level must have another active enemy');
    state.activePowerUps.shield = 6;
    state.player.lives = 2;
    state.player.invulnTimer = 0;
    state.player.x = shieldedEnemy.x;
    state.player.y = shieldedEnemy.y;
    state.player.vy = 0;
    mod.stepAdventureState(state, idleInput(), 1 / 60);
    assert.equal(state.player.lives, 2, 'Protective Shield must prevent heart loss');
    assert.equal(shieldedEnemy.defeated, true, 'Shield collision safely bumps enemy away');

    // Stress-relief friendly Second Wind when last heart bumps an enemy (no harsh game over)
    const otherEnemy = state.enemies.find((e) => !e.defeated);
    assert.ok(otherEnemy);
    state.activePowerUps.shield = 0;
    state.player.lives = 1;
    state.player.invulnTimer = 0;
    state.player.x = otherEnemy.x;
    state.player.y = otherEnemy.y;
    state.player.vy = 0;
    mod.stepAdventureState(state, idleInput(), 1 / 60);
    assert.equal(state.status, 'playing', 'Stress-relief mode must keep gameplay going gently');
    assert.equal(state.player.lives, 3, 'Second Wind restores energy hearts cleanly');
    console.log('  ✓ 4. Enemy stomp, Protective Shield & stress-relief Second Wind PASSED');
  }

  // 5. Moving platforms carry the player smoothly
  {
    const state = mod.createInitialAdventureState('playing');
    const movingPlat = state.platforms.find((p) => p.type === 'moving' && p.moveAxis === 'x');
    assert.ok(movingPlat, 'Endless level must contain horizontal moving platforms');

    state.player.x = movingPlat.x + 12;
    state.player.y = movingPlat.y - state.player.height;
    state.player.onGround = true;
    state.player.standingPlatformId = movingPlat.id;
    state.player.vx = 0;
    state.player.vy = 0;

    const initialPlayerX = state.player.x;
    const initialPlatX = movingPlat.x;

    for (let i = 0; i < 20; i++) {
      mod.stepAdventureState(state, idleInput(), 1 / 60);
    }
    const platDelta = movingPlat.x - initialPlatX;
    const playerDelta = state.player.x - initialPlayerX;
    assert.ok(Math.abs(platDelta) > 5, 'Moving platform must move horizontally');
    assert.ok(Math.abs(playerDelta - platDelta) < 1.5, 'Player must ride smoothly on moving platform');
    console.log('  ✓ 5. Moving platform oscillation and player riding PASSED');
  }

  // 6. Endless terrain generation (no fixed finish line)
  {
    const state = mod.createInitialAdventureState('playing');
    assert.equal(state.mode, 'endless');
    assert.equal(state.finishFlag, null, 'Endless mode must not have a fixed finish flag');
    const initialGen = state.generatedUntilX;
    state.player.x = 2600;
    mod.ensureAdventureChunksAhead(state);
    assert.ok(state.generatedUntilX > initialGen + 1500, 'Endless terrain must generate continuously ahead');
    console.log('  ✓ 6. Endless procedural generation & no finish line PASSED');
  }

  // 7. 60s timer accuracy, pause freeze, timeout, and restart
  {
    const state = mod.createInitialAdventureState('playing');
    assert.equal(state.timeLeft, 60);

    for (let i = 0; i < 60; i++) {
      mod.stepAdventureState(state, idleInput(), 1 / 60);
    }
    assert.ok(Math.abs(state.timeLeft - 59) < 0.05, `Expected ~59s left, got ${state.timeLeft}`);

    state.status = 'paused';
    const pausedTimeLeft = state.timeLeft;
    for (let i = 0; i < 30; i++) {
      mod.stepAdventureState(state, { left: false, right: true, jump: false, jumpJustPressed: false }, 1 / 60);
    }
    assert.equal(state.timeLeft, pausedTimeLeft, 'Timer must not tick while paused');

    state.status = 'playing';
    state.timeLeft = 0.02;
    mod.stepAdventureState(state, idleInput(), 0.03);
    assert.equal(state.status, 'timeout', 'Game must finish with timeout when timer expires');

    const restarted = mod.createInitialAdventureState('playing');
    assert.equal(restarted.timeLeft, 60);
    assert.equal(restarted.score, 0);
    assert.equal(restarted.player.lives, 3);
    console.log('  ✓ 7. 60s timer accuracy, pause freeze, timeout, and restart PASSED');
  }

  // 8. Chat store stays pure chat (no embedded game widgets, no Snake)
  {
    const store = mod.useConversationStore.getState();
    store.clearMessages();
    assert.equal(typeof store.showHourlyGameInvite, 'undefined', 'Game invite must run outside chat');
    assert.equal(typeof store.restoreActiveAdventureGame, 'undefined', 'Game must run outside chat');
    assert.equal(typeof store.openBreakOrActiveGame, 'undefined', 'Game must not embed in chat');
    assert.equal(typeof store.openSnakeGame, 'undefined', 'Snake must be completely removed');
    const msg = store.addMessage({ role: 'user', content: 'Hello VCamp' });
    assert.equal(msg.widget, undefined);
    store.clearMessages();
    console.log('  ✓ 8. Pure chat store isolation (no embedded game, no Snake) PASSED');
  }

  console.log('\n🎉 ALL SKYHOP ADVENTURE TESTS PASSED!\n');
} finally {
  if (fs.existsSync(TMP_OUT)) fs.unlinkSync(TMP_OUT);
}
