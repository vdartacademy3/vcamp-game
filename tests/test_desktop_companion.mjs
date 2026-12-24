import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const esbuild = require('../desktop/node_modules/esbuild');

// Minimal browser globals for testing stores/services cleanly in Node.js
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
const TMP_OUT = path.join(ROOT, 'tests', '.tmp_desktop_companion_bundle.mjs');

console.log('Bundling TypeScript desktop companion modules via esbuild...');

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
      export * from './services/companionPhysicsEngine.ts';
      export * from './services/windowPlatformManager.ts';
      export * from './services/desktopWindowDetector.ts';
      export * from './services/animationController.ts';
      export * from './services/autonomousBehaviorEngine.ts';
      export * from './stores/desktopStore.ts';
      export * from './hooks/useResponsiveDimensions.ts';
    `,
    resolveDir: SRC,
    loader: 'ts',
  },
  bundle: true,
  format: 'esm',
  platform: 'browser',
  plugins: [tauriStubPlugin],
  outfile: TMP_OUT,
});

const mod = await import(`file:///${TMP_OUT.replace(/\\/g, '/')}`);

try {
  console.log('\n🧪 Running VCamp Advanced Desktop Companion Test Suite...\n');

  // 1. Physics Engine: Walk Left / Right & Smooth Stop
  {
    const engine = new mod.CompanionPhysicsEngine();
    const pm = new mod.WindowPlatformManager();
    const bounds = { x: 0, y: 0, width: 1920, height: 1080, groundY: 750 };
    engine.setCompanionSize(160, 230);
    engine.setPosition(400, 750, true);

    engine.walk(1, false);
    for (let i = 0; i < 30; i++) engine.step(0.016, bounds, pm);
    const snapRight = engine.getSnapshot();
    assert.ok(snapRight.x > 400, 'Walk right must advance +X');
    assert.equal(snapRight.facingDirection, 1);
    assert.equal(snapRight.state, 'WALKING');

    engine.walk(-1, false);
    for (let i = 0; i < 40; i++) engine.step(0.016, bounds, pm);
    const snapLeft = engine.getSnapshot();
    assert.ok(snapLeft.x < snapRight.x, 'Walk left must move toward -X');
    assert.equal(snapLeft.facingDirection, -1);

    engine.stopSmooth();
    for (let i = 0; i < 60; i++) engine.step(0.016, bounds, pm);
    const stoppedSnap = engine.getSnapshot();
    assert.equal(stoppedSnap.state, 'IDLE');
    assert.equal(stoppedSnap.vx, 0);
    console.log('  ✓ 1. X-axis walk, direction flip, and smooth deceleration PASSED');
  }

  // 2. Delta-Time Frame-Rate Independence & Running Speed
  {
    const pm = new mod.WindowPlatformManager();
    const bounds = { x: 0, y: 0, width: 1920, height: 1080, groundY: 750 };

    const fastPc = new mod.CompanionPhysicsEngine();
    fastPc.setConfig({ acceleration: 100000 });
    fastPc.setPosition(100, 750, true);
    fastPc.run(1, false);
    for (let i = 0; i < 60; i++) fastPc.step(1 / 60, bounds, pm); // 1.0s at 60 FPS

    const slowPc = new mod.CompanionPhysicsEngine();
    slowPc.setConfig({ acceleration: 100000 });
    slowPc.setPosition(100, 750, true);
    slowPc.run(1, false);
    for (let i = 0; i < 30; i++) slowPc.step(1 / 30, bounds, pm); // 1.0s at 30 FPS

    assert.ok(
      Math.abs(fastPc.getSnapshot().x - slowPc.getSnapshot().x) < 1.0,
      'Movement over 1.0s must be frame-rate independent'
    );
    assert.equal(fastPc.getSnapshot().state, 'RUNNING');
    console.log('  ✓ 2. Delta-time frame-rate independence & Running mode PASSED');
  }

  // 3. Patrol Boundary Clamping & Auto Turn-Around
  {
    const engine = new mod.CompanionPhysicsEngine();
    const pm = new mod.WindowPlatformManager();
    const bounds = { x: 0, y: 0, width: 600, height: 1080, groundY: 750 };
    engine.setCompanionSize(160, 230);
    engine.setPosition(410, 750, true);
    engine.walk(1, true); // patrol enabled

    let bounced = false;
    engine.onEvent((e) => {
      if (e.type === 'bounced') bounced = true;
    });

    for (let i = 0; i < 90; i++) engine.step(0.016, bounds, pm);
    assert.ok(bounced, 'Patrolling companion must bounce at monitor boundary');
    assert.equal(engine.getSnapshot().facingDirection, -1, 'Facing direction flips on right boundary');
    assert.ok(engine.getSnapshot().x <= 600 - 160 - 8, 'X stays clamped inside screen bounds');
    console.log('  ✓ 3. Screen boundary detection & turn-around patrol PASSED');
  }

  // 4. Y-Axis Gravity, Jump Arc, Directional Jump Left/Right & Landing
  {
    const engine = new mod.CompanionPhysicsEngine();
    const pm = new mod.WindowPlatformManager();
    const bounds = { x: 0, y: 0, width: 1920, height: 1080, groundY: 750 };
    engine.setConfig({ jumpHeight: 140 });
    engine.setCompanionSize(160, 230);
    engine.setPosition(600, 750, true);

    const jumped = engine.jump(1, false); // Jump Right
    assert.equal(jumped, true);
    assert.equal(engine.getSnapshot().state, 'JUMPING');

    let minY = 750;
    let sawFalling = false;
    let sawLanded = false;
    engine.onEvent((e) => {
      if (e.type === 'landed') sawLanded = true;
    });

    for (let i = 0; i < 100; i++) {
      const s = engine.step(0.016, bounds, pm);
      if (s.y < minY) minY = s.y;
      if (s.state === 'FALLING') sawFalling = true;
    }

    const apexHeight = 750 - minY;
    assert.ok(apexHeight >= 130 && apexHeight <= 145, `Expected ~140px jump apex, got ${apexHeight}`);
    assert.ok(sawFalling, 'Jump must transition through FALLING state');
    assert.ok(sawLanded, 'Jump must emit landed event on ground impact');
    assert.ok(engine.getSnapshot().x > 640, 'Jump Right must advance horizontally');
    assert.equal(engine.getSnapshot().onGround, true);
    console.log('  ✓ 4. Y-axis jump arc, gravity, directional Jump Right & landing PASSED');
  }

  // 5. Application Window Platform Interaction (Land on Chrome, Ride Window, Walk Off, Drop Down)
  {
    const engine = new mod.CompanionPhysicsEngine();
    const pm = new mod.WindowPlatformManager();
    const bounds = { x: 0, y: 0, width: 1920, height: 1080, groundY: 780 };
    engine.setCompanionSize(160, 230);

    const mockWindows = [
      {
        hwnd: 101,
        title: 'Google Chrome',
        class_name: 'Chrome_WidgetWin_1',
        process_id: 4200,
        x: 350,
        y: 360,
        width: 820,
        height: 540,
        is_minimized: false,
        is_active: true,
        z_order: 0,
      },
      {
        hwnd: 202,
        title: 'Minimized Notepad',
        class_name: 'Notepad',
        process_id: 4300,
        x: 100,
        y: 200,
        width: 500,
        height: 400,
        is_minimized: true,
        is_active: false,
        z_order: 1,
      },
    ];

    const platforms = pm.updatePlatforms(mockWindows, bounds, 160, 230);
    assert.equal(platforms.length, 1, 'Minimized windows must be excluded from walkable platforms');
    assert.equal(platforms[0].title, 'Google Chrome');

    // Position companion just above Chrome's top bar and jump/fall onto it
    engine.setPosition(500, 120, true);
    engine.jump(0);
    // Skip upward phase, let it fall onto Chrome (topY = 360 -> companion y = 360 - 230 = 130)
    for (let i = 0; i < 80; i++) {
      engine.step(0.016, bounds, pm);
    }

    const onChrome = engine.getSnapshot();
    assert.equal(onChrome.onGround, true);
    assert.equal(onChrome.standingPlatformHwnd, 101);
    assert.equal(onChrome.standingPlatformTitle, 'Google Chrome');
    assert.equal(onChrome.y, 130, 'Feet must rest cleanly at Chrome topY (360 - 230 = 130)');

    // Move Chrome window by (+45, +20): companion must ride smoothly with it
    const movedWindows = [{ ...mockWindows[0], x: 395, y: 380 }];
    pm.updatePlatforms(movedWindows, bounds, 160, 230);
    engine.step(0.016, bounds, pm);
    const ridingSnap = engine.getSnapshot();
    assert.equal(ridingSnap.x, 545);
    assert.equal(ridingSnap.y, 150);

    // Move Down drops companion smoothly off Chrome back to desktop ground
    engine.moveVertical(1);
    for (let i = 0; i < 120; i++) engine.step(0.016, bounds, pm);
    const backOnGround = engine.getSnapshot();
    assert.equal(backOnGround.onGround, true);
    assert.equal(backOnGround.standingPlatformHwnd, null);
    assert.equal(backOnGround.y, 780);
    console.log('  ✓ 5. Chrome/App window platform landing, riding & drop-down PASSED');
  }

  // 6. Obstacle Ahead Detection & Auto-Jump Over Application Window
  {
    const engine = new mod.CompanionPhysicsEngine();
    const pm = new mod.WindowPlatformManager();
    const bounds = { x: 0, y: 0, width: 1920, height: 1080, groundY: 500 };
    engine.setConfig({ jumpHeight: 160, walkSpeed: 120, windowInteractionEnabled: true });
    engine.setCompanionSize(160, 230);

    const vscodeWin = [
      {
        hwnd: 303,
        title: 'Visual Studio Code',
        class_name: 'Chrome_WidgetWin_1',
        process_id: 9001,
        x: 420,
        y: 620, // feet on groundY=500 -> bottom feet at 730 -> window top at 620 (110px step up)
        width: 700,
        height: 400,
        is_minimized: false,
        is_active: true,
        z_order: 0,
      },
    ];
    pm.updatePlatforms(vscodeWin, bounds, 160, 230);

    engine.setPosition(235, 500, true); // right edge at 395, approaching VS Code at 420
    engine.walk(1, true); // patrol auto-jumps obstacles

    let jumpedAtObstacle = false;
    engine.onEvent((e) => {
      if (e.type === 'jumped') jumpedAtObstacle = true;
    });
    for (let i = 0; i < 60; i++) engine.step(0.016, bounds, pm);
    assert.ok(jumpedAtObstacle, 'Companion must auto-jump when approaching VS Code window edge');
    console.log('  ✓ 6. Automatic obstacle jump onto/over VS Code window PASSED');
  }

  // 7. DesktopWindowDetector Diff Events & Pause Lifecycle
  {
    let tickCount = 0;
    const mockList = [
      {
        hwnd: 11,
        title: 'Chrome',
        class_name: 'Chrome_WidgetWin_1',
        process_id: 123,
        x: 100,
        y: 100,
        width: 800,
        height: 600,
        is_minimized: false,
        is_active: true,
        z_order: 0,
      },
    ];
    const detector = new mod.DesktopWindowDetector(async () => {
      tickCount += 1;
      return tickCount === 1 ? mockList : [];
    }, 5000);

    const events = [];
    detector.subscribe((e) => events.push(e.type));
    await detector.pollOnce();
    assert.equal(detector.getWindows().length, 1);
    await detector.pollOnce();
    assert.equal(detector.getWindows().length, 0);
    assert.deepEqual(events, ['opened', 'closed']);
    detector.clear();
    console.log('  ✓ 7. DesktopWindowDetector opened/closed diff & cleanup PASSED');
  }

  // 8. AutonomousBehaviorEngine Pause / Platform Awareness & Frequency Scaling
  {
    const store = mod.useDesktopStore.getState();
    store.setActivePlatforms([
      {
        hwnd: 55,
        title: 'Chrome',
        left: 200,
        right: 900,
        topY: 300,
        bottomY: 800,
        width: 700,
        height: 500,
        isActive: true,
        zOrder: 0,
      },
    ]);
    const slowDelay = mod.autonomousBehaviorEngine.computeDelayMs(1);
    const fastDelay = mod.autonomousBehaviorEngine.computeDelayMs(10);
    assert.ok(slowDelay > fastDelay, 'Low frequency scale must wait longer than high frequency scale');
    const chosen = new Set();
    for (let i = 0; i < 200; i++) chosen.add(mod.autonomousBehaviorEngine.pickAction());
    assert.ok(chosen.has('jump_window'), 'Autonomous engine includes jump_window when platforms exist');
    mod.autonomousBehaviorEngine.pause();
    console.log('  ✓ 8. Autonomous behavior scaling, pause, & window exploration PASSED');
  }

  // 9. UI & Action Panel 16-Button Completeness + Responsive Dimensions
  {
    const panelSource = fs.readFileSync(
      path.join(SRC, 'components', 'CompanionActionPanel.tsx'),
      'utf8'
    );
    const requiredLabels = [
      'Walk Left',
      'Walk Right',
      'Run Left',
      'Run Right',
      'Walk Across Screen',
      'Run Across Screen',
      'Move Up',
      'Move Down',
      'Jump',
      'Jump Left',
      'Jump Right',
      'Jump Forward',
      'Jump Backward',
      'Stop Movement',
      'Idle',
      'Dance',
      'Wave',
      'Laugh',
      'Talk',
      'Talk Gesture',
      'Knockdown',
      'Jump Running',
    ];
    for (const label of requiredLabels) {
      assert.ok(panelSource.includes(`label: '${label}'`), `Missing required action button: ${label}`);
    }

    const dimsAction = mod.calculateResponsiveDimensions(1920, 1080, false, false, false, false, 'medium', {
      isActionPanelOpen: true,
    });
    const dimsIdle = mod.calculateResponsiveDimensions(1920, 1080, false, false, false, false, 'medium');
    assert.ok(dimsAction.windowWidth > dimsIdle.windowWidth + 200, 'Window expands for Action Panel');

    const animState = mod.animationController.playAction('dance', { source: 'studio', force: true });
    assert.equal(animState, 'DANCE');
    mod.animationController.stop('studio');
    assert.equal(mod.animationController.getState().activeState, 'IDLE');
    console.log('  ✓ 9. All 16 action buttons, responsive layout & AnimationController PASSED');
  }

  console.log('\n🎉 ALL ADVANCED DESKTOP COMPANION TESTS PASSED!\n');
} finally {
  if (fs.existsSync(TMP_OUT)) fs.unlinkSync(TMP_OUT);
}
