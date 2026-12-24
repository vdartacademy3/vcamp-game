const { app } = require('electron');
const { spawn, execFileSync } = require('child_process');
const fs = require('fs');
const http = require('http');
const net = require('net');
const path = require('path');

function findFreePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      const port = typeof addr === 'object' && addr ? addr.port : 18742;
      srv.close(() => resolve(port));
    });
  });
}

function checkHealthOnce(port, timeoutMs = 1500) {
  return new Promise((resolve) => {
    const req = http.get(
      {
        host: '127.0.0.1',
        port,
        path: '/api/system/health',
        timeout: timeoutMs,
      },
      (res) => {
        let body = '';
        res.on('data', (chunk) => {
          body += chunk;
        });
        res.on('end', () => {
          if (res.statusCode !== 200) {
            resolve({ ok: false, status: res.statusCode, body });
            return;
          }
          try {
            const parsed = JSON.parse(body);
            resolve({
              ok: parsed && parsed.status === 'healthy',
              status: res.statusCode,
              payload: parsed,
            });
          } catch {
            resolve({ ok: false, status: res.statusCode, body });
          }
        });
      }
    );
    req.on('error', (err) => resolve({ ok: false, error: err.message }));
    req.on('timeout', () => {
      req.destroy();
      resolve({ ok: false, error: 'timeout' });
    });
  });
}

function resolveBackendLaunchSpec(port, dataDir) {
  const args = [
    '--host',
    '127.0.0.1',
    '--port',
    String(port),
    '--parent-pid',
    String(process.pid),
    '--data-dir',
    dataDir,
  ];

  const packagedExe = path.join(process.resourcesPath || '', 'backend', 'vcamp-backend.exe');
  if (app.isPackaged && fs.existsSync(packagedExe)) {
    return { command: packagedExe, args, cwd: path.dirname(packagedExe), mode: 'packaged-exe' };
  }

  const devExe = path.resolve(__dirname, '..', '..', 'backend', 'dist', 'vcamp-backend', 'vcamp-backend.exe');
  if (fs.existsSync(devExe)) {
    return { command: devExe, args, cwd: path.dirname(devExe), mode: 'dev-exe' };
  }

  const devScript = path.resolve(__dirname, '..', '..', 'backend', 'desktop_server.py');
  if (fs.existsSync(devScript)) {
    const pyCmd = process.platform === 'win32' ? 'python' : 'python3';
    return {
      command: pyCmd,
      args: [devScript, ...args],
      cwd: path.dirname(devScript),
      mode: 'dev-python',
    };
  }

  throw new Error('Bundled VCamp backend executable not found.');
}

class BackendManager {
  constructor(logger) {
    this.logger = logger;
    this.child = null;
    this.port = 0;
    this.stopping = false;
    this.lastError = null;
    this.logStream = null;
  }

  getApiBaseUrl() {
    return this.port ? `http://127.0.0.1:${this.port}/api` : '';
  }

  getStatus() {
    return {
      running: Boolean(this.child && !this.child.killed && this.child.exitCode === null),
      pid: this.child ? this.child.pid : null,
      port: this.port,
      apiBaseUrl: this.getApiBaseUrl(),
      lastError: this.lastError,
    };
  }

  async start() {
    if (this.child && this.child.exitCode === null) {
      const check = await checkHealthOnce(this.port);
      if (check.ok) return this.getApiBaseUrl();
      await this.stop();
    }

    this.stopping = false;
    this.lastError = null;
    this.port = await findFreePort();

    const userDataDir = app.getPath('userData');
    const dataDir = path.join(userDataDir, 'data');
    const logsDir = path.join(userDataDir, 'logs');
    fs.mkdirSync(dataDir, { recursive: true });
    fs.mkdirSync(logsDir, { recursive: true });

    const spec = resolveBackendLaunchSpec(this.port, dataDir);
    this.logger.info(`Starting backend (${spec.mode}) on 127.0.0.1:${this.port}: ${spec.command}`);

    const backendLogPath = path.join(logsDir, 'backend_process.log');
    this.logStream = fs.createWriteStream(backendLogPath, { flags: 'a' });

    const env = {
      ...process.env,
      VCAMP_DESKTOP_MODE: '1',
      VCAMP_ENV: 'desktop',
      VCAMP_DATA_DIR: dataDir,
      VCAMP_HOST: '127.0.0.1',
      VCAMP_PORT: String(this.port),
      VCAMP_PARENT_PID: String(process.pid),
      PYTHONUTF8: '1',
    };

    this.child = spawn(spec.command, spec.args, {
      cwd: spec.cwd,
      env,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    if (this.child.stdout) {
      this.child.stdout.on('data', (d) => this.logStream && this.logStream.write(d));
    }
    if (this.child.stderr) {
      this.child.stderr.on('data', (d) => this.logStream && this.logStream.write(d));
    }

    this.child.on('exit', (code, signal) => {
      this.logger.info(`Backend exited (code=${code}, signal=${signal})`);
      if (!this.stopping) {
        this.lastError = `Backend stopped unexpectedly (code=${code})`;
      }
      if (this.logStream) {
        this.logStream.end();
        this.logStream = null;
      }
    });

    this.child.on('error', (err) => {
      this.lastError = err.message;
      this.logger.error(`Backend spawn error: ${err.message}`);
    });

    const deadline = Date.now() + 25000;
    while (Date.now() < deadline) {
      if (this.child.exitCode !== null) {
        throw new Error(`Backend process exited early with code ${this.child.exitCode}. Check ${backendLogPath}`);
      }
      const res = await checkHealthOnce(this.port, 1000);
      if (res.ok) {
        this.logger.info(`Backend healthy on http://127.0.0.1:${this.port}/api/system/health`);
        return this.getApiBaseUrl();
      }
      await new Promise((r) => setTimeout(r, 250));
    }

    throw new Error(`Timed out waiting for bundled backend healthcheck on port ${this.port}.`);
  }

  async stop() {
    this.stopping = true;
    const child = this.child;
    this.child = null;
    if (!child || child.exitCode !== null) {
      return;
    }

    const pid = child.pid;
    this.logger.info(`Stopping backend process PID=${pid}`);
    try {
      if (process.platform === 'win32' && pid) {
        execFileSync('taskkill', ['/PID', String(pid), '/T', '/F'], {
          windowsHide: true,
          stdio: 'ignore',
          timeout: 4000,
        });
      } else {
        child.kill('SIGTERM');
      }
    } catch {
      try {
        child.kill('SIGKILL');
      } catch {}
    }

    if (this.logStream) {
      try {
        this.logStream.end();
      } catch {}
      this.logStream = null;
    }
  }
}

module.exports = { BackendManager, checkHealthOnce };
