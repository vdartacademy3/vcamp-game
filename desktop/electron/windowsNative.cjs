const { app, powerMonitor, safeStorage, screen } = require('electron');
const { execFile } = require('child_process');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');

function sanitizeStorageKey(key) {
  return String(key || 'item').replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 120) || 'item';
}

function resolveStorageDir() {
  const dir = path.join(app.getPath('userData'), 'vcamp_data');
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function resolveSecureStorageDir() {
  const dir = path.join(app.getPath('userData'), 'vcamp_secure');
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function saveSecureItem(key, value) {
  const cleanKey = sanitizeStorageKey(key);
  const filePath = path.join(resolveSecureStorageDir(), `${cleanKey}.enc`);
  if (value === null || value === undefined || value === '') {
    if (fs.existsSync(filePath)) fs.unlinkSync(filePath);
    return true;
  }
  if (!safeStorage || !safeStorage.isEncryptionAvailable()) {
    return false;
  }
  const encrypted = safeStorage.encryptString(String(value));
  fs.writeFileSync(filePath, encrypted);
  return true;
}

function loadSecureItem(key) {
  const cleanKey = sanitizeStorageKey(key);
  const filePath = path.join(resolveSecureStorageDir(), `${cleanKey}.enc`);
  if (!fs.existsSync(filePath)) return null;
  if (!safeStorage || !safeStorage.isEncryptionAvailable()) {
    return null;
  }
  try {
    const buf = fs.readFileSync(filePath);
    return safeStorage.decryptString(buf);
  } catch {
    return null;
  }
}

function deleteSecureItem(key) {
  const cleanKey = sanitizeStorageKey(key);
  const filePath = path.join(resolveSecureStorageDir(), `${cleanKey}.enc`);
  if (fs.existsSync(filePath)) {
    fs.unlinkSync(filePath);
  }
  return true;
}

function saveAppData(key, payload) {
  const dir = resolveStorageDir();
  const safeKey = sanitizeStorageKey(key);
  const target = path.join(dir, `${safeKey}.json`);
  const tmp = path.join(dir, `${safeKey}.json.tmp`);
  fs.writeFileSync(tmp, String(payload ?? ''), 'utf8');
  fs.renameSync(tmp, target);
  return true;
}

function loadAppData(key) {
  const dir = resolveStorageDir();
  const safeKey = sanitizeStorageKey(key);
  const filePath = path.join(dir, `${safeKey}.json`);
  if (!fs.existsSync(filePath)) return null;
  return fs.readFileSync(filePath, 'utf8');
}

function deleteAppData(key) {
  const dir = resolveStorageDir();
  const safeKey = sanitizeStorageKey(key);
  const filePath = path.join(dir, `${safeKey}.json`);
  if (fs.existsSync(filePath)) {
    fs.unlinkSync(filePath);
  }
  return true;
}

let cachedDeviceIdentity = null;

function execFileText(command, args, timeoutMs = 2500) {
  return new Promise((resolve) => {
    execFile(command, args, { windowsHide: true, timeout: timeoutMs }, (err, stdout) => {
      if (err) {
        resolve('');
      } else {
        resolve(String(stdout || ''));
      }
    });
  });
}

async function getDeviceIdentity() {
  if (cachedDeviceIdentity) return cachedDeviceIdentity;

  let machineGuid = '';
  let volSerial = '00000000';
  if (process.platform === 'win32') {
    const regOut = await execFileText('reg', [
      'query',
      'HKLM\\SOFTWARE\\Microsoft\\Cryptography',
      '/v',
      'MachineGuid',
    ]);
    const match = regOut.match(/MachineGuid\s+REG_SZ\s+([^\r\n]+)/i);
    if (match) machineGuid = match[1].trim();

    const volOut = await execFileText('cmd', ['/c', 'vol C:']);
    const volMatch = volOut.match(/Serial Number is\s+([0-9A-Fa-f-]+)/i);
    if (volMatch) volSerial = volMatch[1].replace(/-/g, '').toUpperCase().padStart(8, '0');
  }

  const computer = os.hostname() || process.env.COMPUTERNAME || 'Windows-PC';
  const arch = process.arch || 'x64';
  const rawMaterial = `VCAMP_HWID_v1|${machineGuid}|${volSerial}|${arch}`;
  const fingerprint_hash = crypto.createHash('sha256').update(rawMaterial, 'utf8').digest('hex');

  cachedDeviceIdentity = {
    fingerprint_hash,
    device_label: `${computer} (${fingerprint_hash.slice(0, 8)})`,
    os_version: `Windows (${arch})`,
  };
  return cachedDeviceIdentity;
}

function getSystemIdleSeconds() {
  try {
    return powerMonitor.getSystemIdleTime();
  } catch {
    return 0;
  }
}

function mapDisplayToMonitorInfo(disp, primaryId) {
  const b = disp.bounds;
  return {
    name: disp.label || `Display ${disp.id}`,
    x: b.x,
    y: b.y,
    width: b.width,
    height: b.height,
    scale_factor: disp.scaleFactor || 1.0,
    is_primary: disp.id === primaryId,
  };
}

function getAvailableMonitors() {
  const primaryId = screen.getPrimaryDisplay().id;
  return screen.getAllDisplays().map((d) => mapDisplayToMonitorInfo(d, primaryId));
}

function getVirtualDesktopBounds() {
  const monitors = getAvailableMonitors();
  if (monitors.length === 0) {
    return { min_x: 0, min_y: 0, max_x: 1920, max_y: 1080, total_width: 1920, total_height: 1080, monitor_count: 1 };
  }
  const min_x = Math.min(...monitors.map((m) => m.x));
  const min_y = Math.min(...monitors.map((m) => m.y));
  const max_x = Math.max(...monitors.map((m) => m.x + m.width));
  const max_y = Math.max(...monitors.map((m) => m.y + m.height));
  return {
    min_x,
    min_y,
    max_x,
    max_y,
    total_width: max_x - min_x,
    total_height: max_y - min_y,
    monitor_count: monitors.length,
  };
}

function getDesktopBoundsForWindow(win) {
  if (win && !win.isDestroyed()) {
    const disp = screen.getDisplayMatching(win.getBounds());
    return {
      x: disp.workArea.x,
      y: disp.workArea.y,
      width: disp.workArea.width,
      height: disp.workArea.height,
      scale_factor: disp.scaleFactor || 1.0,
    };
  }
  const disp = screen.getPrimaryDisplay();
  return {
    x: disp.workArea.x,
    y: disp.workArea.y,
    width: disp.workArea.width,
    height: disp.workArea.height,
    scale_factor: disp.scaleFactor || 1.0,
  };
}

// Fast native window enumeration via PowerShell/User32 on Windows, throttled cleanly
let windowEnumInFlight = null;
let lastEnumeratedWindows = [];
let lastEnumAt = 0;

const PS_ENUM_WINDOWS = `
Add-Type @"
using System;
using System.Text;
using System.Collections.Generic;
using System.Runtime.InteropServices;
public class VCampWinEnum {
  public delegate bool EnumWindowsProc(IntPtr hWnd, IntPtr lParam);
  [DllImport("user32.dll")] public static extern bool EnumWindows(EnumWindowsProc lpEnumFunc, IntPtr lParam);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr hWnd, out RECT lpRect);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern int GetWindowText(IntPtr hWnd, StringBuilder lpString, int nMaxCount);
  [DllImport("user32.dll")] public static extern int GetWindowTextLength(IntPtr hWnd);
  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int Left; public int Top; public int Right; public int Bottom; }
  public static string Run(int selfPid) {
    var list = new List<object>();
    EnumWindows((hwnd, lParam) => {
      if (!IsWindowVisible(hwnd) || IsIconic(hwnd)) return true;
      int len = GetWindowTextLength(hwnd);
      if (len <= 0) return true;
      var sb = new StringBuilder(len + 1);
      GetWindowText(hwnd, sb, sb.Capacity);
      string title = sb.ToString().Trim();
      if (title.Length == 0 || title.Contains("VDart Companion")) return true;
      RECT r;
      if (!GetWindowRect(hwnd, out r)) return true;
      int w = r.Right - r.Left;
      int h = r.Bottom - r.Top;
      if (w < 100 || h < 60) return true;
      list.Add(new { hwnd = hwnd.ToInt64(), title, x = r.Left, y = r.Top, width = w, height = h, is_minimized = false });
      return true;
    }, IntPtr.Zero);
    return new System.Web.Script.Serialization.JavaScriptSerializer().Serialize(list);
  }
}
"@ -ReferencedAssemblies System.Web.Extensions
[VCampWinEnum]::Run($PID)
`;

async function getDesktopWindows() {
  if (process.platform !== 'win32') return [];
  const now = Date.now();
  if (now - lastEnumAt < 800 && lastEnumeratedWindows.length > 0) {
    return lastEnumeratedWindows;
  }
  if (windowEnumInFlight) return windowEnumInFlight;

  windowEnumInFlight = (async () => {
    try {
      const encoded = Buffer.from(PS_ENUM_WINDOWS, 'utf16le').toString('base64');
      const out = await execFileText(
        'powershell',
        ['-NoProfile', '-NonInteractive', '-EncodedCommand', encoded],
        3000
      );
      const parsed = JSON.parse(out.trim() || '[]');
      lastEnumeratedWindows = Array.isArray(parsed) ? parsed : [];
      lastEnumAt = Date.now();
    } catch {
      // Keep last known snapshot on transient timeout
    } finally {
      windowEnumInFlight = null;
    }
    return lastEnumeratedWindows;
  })();

  return windowEnumInFlight;
}

class NativeMovementRunner {
  constructor(getWindow) {
    this.getWindow = getWindow;
    this.timer = null;
    this.paused = false;
    this.opId = 0;
  }

  emit(channel, payload) {
    const win = this.getWindow();
    if (win && !win.isDestroyed()) {
      win.webContents.send(channel, payload);
    }
  }

  setPaused(paused) {
    this.paused = Boolean(paused);
    if (this.paused) {
      this.stop(true);
    }
  }

  stop(silent = false) {
    this.opId += 1;
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
    if (!silent) {
      this.emit('vcamp:movement-stopped', {});
    }
  }

  getBoundsLimits(boundary = 'current_monitor') {
    const win = this.getWindow();
    const winBounds = win && !win.isDestroyed() ? win.getBounds() : { x: 24, y: 700, width: 200, height: 260 };
    if (boundary === 'entire_desktop') {
      const vb = getVirtualDesktopBounds();
      return {
        minX: vb.min_x + 8,
        maxX: Math.max(vb.min_x + 8, vb.max_x - winBounds.width - 8),
        minY: vb.min_y + 8,
        maxY: Math.max(vb.min_y + 8, vb.max_y - winBounds.height - 52),
      };
    }
    const mon = getDesktopBoundsForWindow(win);
    return {
      minX: mon.x + 8,
      maxX: Math.max(mon.x + 8, mon.x + mon.width - winBounds.width - 8),
      minY: mon.y + 8,
      maxY: Math.max(mon.y + 8, mon.y + mon.height - winBounds.height - 8),
    };
  }

  startMotion(mode, stepFn) {
    if (this.paused) return;
    this.stop(true);
    const currentOp = ++this.opId;
    let lastMs = Date.now();

    this.timer = setInterval(() => {
      if (this.opId !== currentOp || this.paused) {
        this.stop(true);
        return;
      }
      const win = this.getWindow();
      if (!win || win.isDestroyed() || win.isMaximized()) {
        this.stop();
        return;
      }
      const now = Date.now();
      const dt = Math.min(0.05, Math.max(0.008, (now - lastMs) / 1000));
      lastMs = now;
      const keepGoing = stepFn(win, dt, now);
      if (!keepGoing) {
        this.stop();
      }
    }, 16);
  }

  walkOrRun({ mode, direction = 1, dx = 1, dy = 0, speed = 110, boundary = 'current_monitor' }) {
    let dirX = direction < 0 || dx < 0 ? -1 : 1;
    let dirY = dy;
    const limits = this.getBoundsLimits(boundary);
    const win = this.getWindow();
    if (!win || win.isDestroyed()) return;
    let { x, y } = win.getBounds();

    this.startMotion(mode, (w, dt) => {
      if (dx !== 0 || mode === 'walk' || mode === 'run') {
        x += (mode === 'vertical' ? 0 : dirX) * speed * dt;
        if (x <= limits.minX) {
          x = limits.minX;
          dirX = 1;
          this.emit('vcamp:movement-direction', 1);
        } else if (x >= limits.maxX) {
          x = limits.maxX;
          dirX = -1;
          this.emit('vcamp:movement-direction', -1);
        }
      }
      if (dirY !== 0) {
        y += dirY * speed * dt;
        if (y <= limits.minY) {
          y = limits.minY;
          dirY = Math.abs(dirY) || 1;
        } else if (y >= limits.maxY) {
          y = limits.maxY;
          dirY = -(Math.abs(dirY) || 1);
        }
      }
      const rx = Math.round(x);
      const ry = Math.round(y);
      w.setPosition(rx, ry);
      this.emit('vcamp:movement-step', { mode, x: rx, y: ry, direction: dirX, is_jumping: false });
      return true;
    });
  }

  jump({ peakHeight = 140, durationMs = 750 }) {
    const win = this.getWindow();
    if (!win || win.isDestroyed()) return;
    const startBounds = win.getBounds();
    const startY = startBounds.y;
    const startTime = Date.now();
    this.startMotion('jump', (w, _dt, now) => {
      const progress = Math.min(1, (now - startTime) / Math.max(250, durationMs));
      const arc = 4 * progress * (1 - progress);
      const y = Math.round(startY - peakHeight * arc);
      w.setPosition(startBounds.x, y);
      this.emit('vcamp:movement-step', { mode: 'jump', x: startBounds.x, y, progress, is_jumping: true });
      return progress < 1;
    });
  }

  wander({ speed = 95, boundary = 'current_monitor' }) {
    const limits = this.getBoundsLimits(boundary);
    const win = this.getWindow();
    if (!win || win.isDestroyed()) return;
    let { x, y } = win.getBounds();
    let targetX = limits.minX + Math.random() * Math.max(40, limits.maxX - limits.minX);
    let targetY = limits.maxY;

    this.startMotion('wander', (w, dt) => {
      const dx = targetX - x;
      const dy = targetY - y;
      const dist = Math.hypot(dx, dy);
      if (dist < 14) {
        targetX = limits.minX + Math.random() * Math.max(40, limits.maxX - limits.minX);
        targetY = limits.minY + Math.random() * Math.max(40, limits.maxY - limits.minY);
        return true;
      }
      const dirX = dx < 0 ? -1 : 1;
      x += (dx / dist) * speed * dt;
      y += (dy / dist) * speed * dt;
      w.setPosition(Math.round(x), Math.round(y));
      this.emit('vcamp:movement-step', { mode: 'wander', x: Math.round(x), y: Math.round(y), direction: dirX });
      return true;
    });
  }

  followCursor({ standoff = 90, speed = 150 }) {
    const win = this.getWindow();
    if (!win || win.isDestroyed()) return;
    let { x, y, width, height } = win.getBounds();
    const limits = this.getBoundsLimits('entire_desktop');

    this.startMotion('follow_cursor', (w, dt) => {
      const cursor = screen.getCursorScreenPoint();
      const targetX = Math.max(limits.minX, Math.min(limits.maxX, cursor.x - width / 2));
      const targetY = Math.max(limits.minY, Math.min(limits.maxY, cursor.y - height / 2));
      const dx = targetX - x;
      const dy = targetY - y;
      const dist = Math.hypot(dx, dy);
      if (dist > standoff) {
        x += (dx / dist) * speed * dt;
        y += (dy / dist) * speed * dt;
        w.setPosition(Math.round(x), Math.round(y));
        this.emit('vcamp:movement-step', { mode: 'follow_cursor', x: Math.round(x), y: Math.round(y), direction: dx < 0 ? -1 : 1 });
      }
      return true;
    });
  }

  circle({ radius = 85, durationMs = 2400 }) {
    const win = this.getWindow();
    if (!win || win.isDestroyed()) return;
    const { x: cx, y: cy } = win.getBounds();
    const startTime = Date.now();
    this.startMotion('circle', (w, _dt, now) => {
      const t = (now - startTime) / Math.max(600, durationMs);
      if (t >= 1) return false;
      const angle = t * Math.PI * 2;
      const x = Math.round(cx + Math.cos(angle) * radius);
      const y = Math.round(cy + Math.sin(angle) * radius);
      w.setPosition(x, y);
      this.emit('vcamp:movement-step', { mode: 'circle', x, y, direction: Math.sin(angle) >= 0 ? -1 : 1 });
      return true;
    });
  }

  moveTo(targetX, targetY, durationMs = 600) {
    const win = this.getWindow();
    if (!win || win.isDestroyed()) return;
    const { x: sx, y: sy } = win.getBounds();
    const limits = this.getBoundsLimits('entire_desktop');
    const tx = Math.max(limits.minX, Math.min(limits.maxX, targetX));
    const ty = Math.max(limits.minY, Math.min(limits.maxY, targetY));
    const startTime = Date.now();
    this.startMotion('move_to', (w, _dt, now) => {
      const t = Math.min(1, (now - startTime) / Math.max(150, durationMs));
      const ease = 1 - Math.pow(1 - t, 2);
      const x = Math.round(sx + (tx - sx) * ease);
      const y = Math.round(sy + (ty - sy) * ease);
      w.setPosition(x, y);
      this.emit('vcamp:movement-step', { mode: 'move_to', x, y, direction: tx < sx ? -1 : 1 });
      return t < 1;
    });
  }
}

module.exports = {
  saveAppData,
  loadAppData,
  deleteAppData,
  saveSecureItem,
  loadSecureItem,
  deleteSecureItem,
  getDeviceIdentity,
  getSystemIdleSeconds,
  getAvailableMonitors,
  getVirtualDesktopBounds,
  getDesktopBoundsForWindow,
  getDesktopWindows,
  NativeMovementRunner,
};
