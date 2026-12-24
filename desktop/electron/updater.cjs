const crypto = require('crypto');
const fs = require('fs');
const http = require('http');
const https = require('https');
const path = require('path');
const { spawn } = require('child_process');
const { app } = require('electron');

function compareSemver(a, b) {
  const pa = String(a || '0.0.0').replace(/^v/, '').split('.').map((n) => parseInt(n, 10) || 0);
  const pb = String(b || '0.0.0').replace(/^v/, '').split('.').map((n) => parseInt(n, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length, 3); i++) {
    const va = pa[i] || 0;
    const vb = pb[i] || 0;
    if (va > vb) return 1;
    if (va < vb) return -1;
  }
  return 0;
}

function getFeedUrl() {
  const envUrl = (process.env.VCAMP_UPDATE_MANIFEST_URL || '').trim();
  if (envUrl) return envUrl;
  try {
    const pkgPath = path.resolve(__dirname, '..', 'package.json');
    if (fs.existsSync(pkgPath)) {
      const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
      const url = String(pkg?.vcampUpdateManifestUrl || '').trim();
      if (url) return url;
    }
  } catch {}
  return '';
}

function fetchJson(urlStr, timeoutMs = 10000) {
  return new Promise((resolve, reject) => {
    let parsed;
    try {
      parsed = new URL(urlStr);
    } catch {
      reject(new Error('Invalid update manifest URL'));
      return;
    }
    if (parsed.protocol !== 'https:' && parsed.hostname !== '127.0.0.1' && parsed.hostname !== 'localhost') {
      reject(new Error('Updates must use HTTPS'));
      return;
    }
    const lib = parsed.protocol === 'https:' ? https : http;
    const req = lib.get(parsed, { timeout: timeoutMs }, (res) => {
      if (res.statusCode && res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        fetchJson(res.headers.location, timeoutMs).then(resolve, reject);
        return;
      }
      if (res.statusCode !== 200) {
        reject(new Error(`Update feed returned HTTP ${res.statusCode}`));
        return;
      }
      let raw = '';
      res.on('data', (c) => {
        raw += c;
      });
      res.on('end', () => {
        try {
          resolve(JSON.parse(raw));
        } catch {
          reject(new Error('Malformed JSON update manifest'));
        }
      });
    });
    req.on('error', reject);
    req.on('timeout', () => {
      req.destroy(new Error('Update check timed out'));
    });
  });
}

function sha256File(filePath) {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256');
    const stream = fs.createReadStream(filePath);
    stream.on('data', (chunk) => hash.update(chunk));
    stream.on('end', () => resolve(hash.digest('hex').toLowerCase()));
    stream.on('error', reject);
  });
}

class SafeUpdater {
  constructor(logger) {
    this.logger = logger;
    this.downloadedInstallerPath = null;
    this.latestManifest = null;
  }

  async checkForUpdates() {
    const currentVersion = app.getVersion() || '1.0.0';
    const feedUrl = getFeedUrl();
    if (!feedUrl) {
      return {
        status: 'unconfigured',
        currentVersion,
        updateAvailable: false,
        message: 'Automatic update server URL is not configured yet (VCAMP_UPDATE_MANIFEST_URL).',
      };
    }

    try {
      const manifest = await fetchJson(feedUrl);
      const latestVersion = String(manifest?.version || '').trim();
      const downloadUrl = String(manifest?.url || '').trim();
      const sha256 = String(manifest?.sha256 || '').trim().toLowerCase();
      if (!latestVersion || !downloadUrl) {
        throw new Error('Update manifest missing required version or installer URL');
      }

      this.latestManifest = { version: latestVersion, url: downloadUrl, sha256, releaseNotes: String(manifest?.releaseNotes || '') };
      const available = compareSemver(latestVersion, currentVersion) > 0;
      return {
        status: available ? 'available' : 'up_to_date',
        currentVersion,
        latestVersion,
        updateAvailable: available,
        releaseNotes: this.latestManifest.releaseNotes,
        message: available
          ? `VCamp ${latestVersion} is available (installed: ${currentVersion}).`
          : `You are running the latest version (VCamp ${currentVersion}).`,
      };
    } catch (err) {
      this.logger.warn(`Update check failed: ${err.message}`);
      return {
        status: 'error',
        currentVersion,
        updateAvailable: false,
        message: `Unable to check for updates: ${err.message}`,
      };
    }
  }

  async downloadUpdate(onProgress) {
    if (!this.latestManifest || !this.latestManifest.url) {
      const check = await this.checkForUpdates();
      if (!check.updateAvailable) {
        return { ok: false, message: check.message };
      }
    }

    const parsed = new URL(this.latestManifest.url);
    if (parsed.protocol !== 'https:' && parsed.hostname !== '127.0.0.1' && parsed.hostname !== 'localhost') {
      return { ok: false, message: 'Installer download blocked: HTTPS is required.' };
    }

    const updatesDir = path.join(app.getPath('userData'), 'updates');
    fs.mkdirSync(updatesDir, { recursive: true });
    const targetPath = path.join(updatesDir, `VCamp-Setup-${this.latestManifest.version}.exe`);
    const partialPath = `${targetPath}.partial`;

    try {
      if (fs.existsSync(partialPath)) fs.unlinkSync(partialPath);

      await new Promise((resolve, reject) => {
        const downloadUrl = (urlObj) => {
          const lib = urlObj.protocol === 'https:' ? https : http;
          const req = lib.get(urlObj, { timeout: 30000 }, (res) => {
            if (res.statusCode && res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
              downloadUrl(new URL(res.headers.location));
              return;
            }
            if (res.statusCode !== 200) {
              reject(new Error(`Download failed with HTTP ${res.statusCode}`));
              return;
            }
            const total = parseInt(res.headers['content-length'] || '0', 10) || 0;
            let received = 0;
            const out = fs.createWriteStream(partialPath);
            res.on('data', (chunk) => {
              received += chunk.length;
              if (total > 0 && typeof onProgress === 'function') {
                onProgress({ percent: Math.min(100, Math.round((received / total) * 100)) });
              }
            });
            res.pipe(out);
            out.on('finish', () => {
              out.close(() => resolve());
            });
            out.on('error', reject);
          });
          req.on('error', reject);
          req.on('timeout', () => req.destroy(new Error('Installer download timed out')));
        };
        downloadUrl(parsed);
      });

      if (this.latestManifest.sha256) {
        const actualHash = await sha256File(partialPath);
        if (actualHash !== this.latestManifest.sha256) {
          fs.unlinkSync(partialPath);
          return { ok: false, message: 'Installer integrity check failed (SHA-256 mismatch).' };
        }
      }

      if (fs.existsSync(targetPath)) fs.unlinkSync(targetPath);
      fs.renameSync(partialPath, targetPath);
      this.downloadedInstallerPath = targetPath;
      return {
        ok: true,
        installerPath: targetPath,
        version: this.latestManifest.version,
        message: 'Verified update ready to install.',
      };
    } catch (err) {
      try {
        if (fs.existsSync(partialPath)) fs.unlinkSync(partialPath);
      } catch {}
      this.logger.error(`Update download error: ${err.message}`);
      return { ok: false, message: `Download interrupted: ${err.message}` };
    }
  }

  installDownloadedUpdate(gracefulQuitFn) {
    if (!this.downloadedInstallerPath || !fs.existsSync(this.downloadedInstallerPath)) {
      return { ok: false, message: 'No downloaded update installer found.' };
    }
    try {
      const child = spawn(this.downloadedInstallerPath, [], {
        detached: true,
        stdio: 'ignore',
      });
      child.unref();
      if (typeof gracefulQuitFn === 'function') {
        void gracefulQuitFn();
      }
      return { ok: true, message: 'Launching VCamp installer and restarting...' };
    } catch (err) {
      return { ok: false, message: `Failed to start update installer: ${err.message}` };
    }
  }
}

module.exports = { SafeUpdater, compareSemver };
