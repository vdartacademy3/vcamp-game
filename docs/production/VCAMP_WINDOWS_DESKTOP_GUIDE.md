# VCamp Windows Desktop Application — Architecture, Packaging, Auto-Update & Verification Guide

## 1. Architecture Summary

The Windows desktop application (`desktop/`) bundles the **React + Vite + Three.js** frontend cleanly inside an Electron runtime (`app://vcamp`) configured to connect directly to the **cloud FastAPI backend**:

- **Production Cloud Backend:** `https://vdart-comp.onrender.com/api`
- **Authentication Endpoint:** `POST https://vdart-comp.onrender.com/api/auth/login`
- **No Duplicate Local Database / Backend:** No PyInstaller FastAPI server (`vcamp-backend.exe`) or local SQLite database is packaged inside the installer. All employee records, authentication, attendance sessions, sentiment analytics, and Gemma 3 1B AI requests flow through the central Render backend + Neon PostgreSQL.

---

## 2. Electron Security & Windows Integrations

| Control | Implementation (`desktop/electron/main.cjs`, `preload.cjs`, `windowsNative.cjs`) |
|---|---|
| Renderer Isolation | `contextIsolation: true`, `nodeIntegration: false`, `sandbox: true`, `webSecurity: true`, allowlisted IPC channels only |
| Navigation Guard | `setWindowOpenHandler` denies popups; `will-navigate` restricts navigation strictly to `app://vcamp` (or dev `127.0.0.1:1420`) |
| DPAPI Credential Storage | JWT tokens & attendance device secrets encrypted via Electron `safeStorage.encryptString()` (`userData/vcamp_secure/*.enc`) |
| Single Instance & Tray | `app.requestSingleInstanceLock()`, minimize-to-tray, restore from tray, `Quit VCamp`, optional `Start with Windows` (`--minimized`) |
| OS Power / Session Hooks | `powerMonitor` captures `suspend` (`sleep`), `resume`, `lock-screen`, `unlock-screen`, `shutdown`, and Windows `GetLastInputInfo` idle seconds |
| Microphone Permissions | `session.defaultSession.setPermissionCheckHandler` & `setPermissionRequestHandler` allow `'media'`/`'audioCapture'` strictly for trusted origins |
| Crash & Log Hygiene | `render-process-gone` auto-recovery + rotating `vcamp_desktop.log` with `Bearer`, `token`, `password`, `api_key`, and `device_secret` redacted |
| Cloud Resilience | Request timeouts (`15s` standard, `45s` AI/upload), exponential backoff retries on `502`/`503`/`504`/network drops, `/health/ready` status indicator |

---

## 3. Bundled 3D Avatar Assets

All three characters load lazily on demand via `app://vcamp/characters/...` inside `dist/characters/`:
- `sheru_bhai` (Default Companion — `model-animated (1).glb`, `model-animated (2).glb`)
- `Athletic_man` (164-bone humanoid + 13 skeletal action GLBs)
- `Athletic_women` (164-bone humanoid + 13 skeletal action GLBs)
- `vcamp_robot` (Procedural PBR fallback)

---

## 4. Building `release/VCamp-Setup.exe` on Windows x64

```powershell
powershell -ExecutionPolicy Bypass -File scripts\build_windows_installer.ps1
```

Outputs:
- `release/VCamp-Setup.exe` — NSIS Windows x64 installer (directory selection, Start Menu shortcut, Desktop shortcut, Uninstaller, `%TEMP%` 400 MB pre-flight check)
- `release/SHA256SUMS.txt` — SHA-256 verification digest

No `.env`, `API KEY.txt`, database files, or Python runtimes are included in the installer.

---

## 5. Automatic Updates & Windows Code Signing Notice

- **Update Mechanism (`desktop/electron/updater.cjs`):** Checks an HTTPS JSON manifest configured via `VCAMP_UPDATE_MANIFEST_URL` (or `package.json` `vcampUpdateManifestUrl`):
  ```json
  {
    "version": "1.0.1",
    "url": "https://downloads.example.com/VCamp-Setup.exe",
    "sha256": "<lowercase-sha256-of-VCamp-Setup.exe>",
    "releaseNotes": "Bug fixes and stability improvements"
  }
  ```
  Downloads over HTTPS to `userData/updates/*.partial`, verifies SHA-256 integrity, cleans partial files on interruption, preserves `%APPDATA%\VCamp` user preferences & DPAPI credentials, and launches the verified installer on user restart confirmation.
- **Unsigned Binary / SmartScreen Disclosure:** No Authenticode code-signing certificate (`CSC_LINK`) is configured in this repository. Therefore, `VCamp-Setup.exe` and `VCamp.exe` are **unsigned**, and Windows Defender SmartScreen may display an "Unknown publisher" warning on clean machines until an EV/OV organization Authenticode certificate (`CSC_LINK` + `CSC_KEY_PASSWORD`) is provided during build.
