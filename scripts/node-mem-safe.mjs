#!/usr/bin/env node
/**
 * Safe Node.js heap & process orchestrator for VCamp builds/dev on 8 GB Windows machines.
 * Inspects OS architecture and physical/free memory before setting V8 heap bounds,
 * preventing unrestricted 2.2 GB+ V8 Zone allocations from exhausting Windows virtual commit.
 */
import os from 'node:os';
import http from 'node:http';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';

function computeSafeHeapMb() {
  const totalMb = Math.round(os.totalmem() / 1048576);
  const freeMb = Math.round(os.freemem() / 1048576);
  const is64 = process.arch === 'x64' || process.arch === 'arm64';

  if (!is64) {
    return 768;
  }
  // Never allocate >= 4 GB blindly; keep within safe headroom on 8 GB Windows hosts
  if (totalMb <= 9216) {
    return freeMb < 1400 ? 1024 : 1280;
  }
  return 2048;
}

function buildNodeOptions(existing, heapMb) {
  const cleaned = (existing || '')
    .replace(/--max-old-space-size=\d+/g, '')
    .trim();
  return `${cleaned} --max-old-space-size=${heapMb}`.trim();
}

function resolveBin(name) {
  const localPkgMap = {
    vite: 'node_modules/vite/bin/vite.js',
    tsc: 'node_modules/typescript/bin/tsc',
    electron: 'node_modules/electron/cli.js',
    'electron-builder': 'node_modules/electron-builder/out/cli/cli.js',
  };
  const rel = localPkgMap[name];
  if (rel) {
    return path.resolve(process.cwd(), rel);
  }
  return name;
}

function runStep(binName, args, env) {
  const scriptPath = resolveBin(binName);
  const res = spawnSync(process.execPath, [scriptPath, ...args], {
    stdio: 'inherit',
    env,
    windowsHide: false,
  });
  if (res.error) {
    throw res.error;
  }
  if ((res.status ?? 1) !== 0) {
    process.exit(res.status ?? 1);
  }
}

const args = process.argv.slice(2);
const mode = args[0] || 'dev';
const extraArgs = args.slice(1);
const safeHeapMb = computeSafeHeapMb();

const env = {
  ...process.env,
  NODE_OPTIONS: buildNodeOptions(process.env.NODE_OPTIONS, safeHeapMb),
};

function waitForHttpReady(url, timeoutMs = 30000) {
  const started = Date.now();
  return new Promise((resolve, reject) => {
    const attempt = () => {
      const req = http.get(url, (res) => {
        res.resume();
        resolve();
      });
      req.on('error', () => {
        if (Date.now() - started >= timeoutMs) {
          reject(new Error(`Timed out waiting for ${url}`));
          return;
        }
        setTimeout(attempt, 250);
      });
    };
    attempt();
  });
}

async function runElectronDev(env, extraArgs) {
  const devUrl = 'http://127.0.0.1:1420';
  const viteProc = spawn(process.execPath, [resolveBin('vite')], {
    stdio: 'inherit',
    env,
    windowsHide: false,
  });

  const cleanup = () => {
    if (!viteProc.killed) {
      viteProc.kill();
    }
  };
  process.on('SIGINT', cleanup);
  process.on('SIGTERM', cleanup);

  try {
    await waitForHttpReady(devUrl, 30000);
  } catch (err) {
    cleanup();
    throw err;
  }

  const electronEnv = {
    ...env,
    VCAMP_ELECTRON_DEV_URL: devUrl,
  };
  const electronProc = spawn(process.execPath, [resolveBin('electron'), '.', ...extraArgs], {
    stdio: 'inherit',
    env: electronEnv,
    windowsHide: false,
  });

  electronProc.on('exit', (code) => {
    cleanup();
    process.exit(code ?? 0);
  });
}

if (mode === 'build') {
  // Run typecheck and Vite sequentially so TypeScript Zone/AST memory frees before bundling
  runStep('tsc', ['--noEmit'], env);
  runStep('vite', ['build', ...extraArgs], env);
} else if (mode === 'dev') {
  runStep('vite', extraArgs, env);
} else if (mode === 'electron:dev') {
  await runElectronDev(env, extraArgs);
} else if (mode === 'preview') {
  runStep('vite', ['preview', ...extraArgs], env);
} else if (mode === 'pack:dir') {
  runStep('tsc', ['--noEmit'], env);
  runStep('vite', ['build'], env);
  runStep('electron-builder', ['--win', '--dir', ...extraArgs], env);
} else if (mode === 'electron:build') {
  runStep('tsc', ['--noEmit'], env);
  runStep('vite', ['build'], env);
  runStep('electron-builder', [...extraArgs], env);
} else if (mode === 'electron:build:win' || mode === 'dist:win') {
  runStep('tsc', ['--noEmit'], env);
  runStep('vite', ['build'], env);
  runStep('electron-builder', ['--win', '--x64', ...extraArgs], env);
} else {
  runStep(mode, extraArgs, env);
}
