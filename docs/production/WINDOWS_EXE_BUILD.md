# Windows Desktop Executable & Installer Build (`VDart Companion`)

## Desktop Framework
- **Framework**: Tauri 2 (`desktop/src-tauri`) with React + Three.js frontend (`desktop/`).
- **Application Name**: `VDart Companion` (`com.vdart.vcamp`, version `1.0.0`).
- **Installer Targets**: Windows NSIS `.exe` (`VDart-Companion-Setup.exe`) and Windows Installer `.msi` (`VDart-Companion-Setup.msi`), configured in `desktop/src-tauri/tauri.conf.json`.

## Background Lifecycle & Installation Behavior
- **Autostart**: On initial launch, `app_runtime.rs` enables Windows per-user autostart (`--minimized`) cleanly via `tauri-plugin-autostart`. Employees can toggle `Start with Windows` from the system tray icon.
- **Close-to-Background**: Closing the overlay hides the companion window while keeping the tray icon and Win32 attendance monitor (`attendance_monitor.rs`) active. Selecting `Exit VCamp` from the tray cleanly closes the session.
- **No Localhost Leakage**: Production builds leave `DEFAULT_BACKEND_URL` empty unless `VITE_API_BASE_URL` / `VCAMP_API_BASE_URL` is injected at build time.
- **Code Signing**: No Authenticode certificate is configured in this repository; unsigned binaries trigger Windows SmartScreen unless `TAURI_SIGNING_PRIVATE_KEY` / EV code-signing certificate is configured during release CI.

## Building Locally on Windows
```powershell
$env:VITE_API_BASE_URL = "https://api.example.com/api"
.\scripts\build_windows_installer.ps1 -ApiBaseUrl "https://api.example.com/api"
```
Outputs are copied to `release/`:
- `release/VDart-Companion.exe` (standalone executable)
- `release/VDart-Companion-Setup.exe` (NSIS installer creating Start Menu & Desktop shortcuts + Windows Uninstall entry)
- `release/VDart-Companion-Setup.msi` (enterprise MSI package for GPO/Intune deployment)
- `release/checksums.txt` (SHA-256 verification hashes)
