# VCamp (VDart Companion) — Pre-Cleanup Project Audit Report

**Audit Date:** 2026-12-02  
**Workspace:** `D:\Aathil\Vdart-comp`  
**Git Backup Checkpoint:** `backup/pre-cleanup-checkpoint` (`08fe4ad`)

## 1. Repository Size & Artifact Findings

| Path / Category | Observed Size | Status | Action Planned |
|---|---:|---|---|
| `desktop/src-tauri/` (incl. `target/`) | 8,684.2 MB | Obsolete Tauri/Rust desktop shell & Cargo build cache (replaced by Electron) | Archive in Git checkpoint, then remove |
| `.test-install/`, `.test-userdata*`, `.test-tmp/`, `LocalLow/` | 617.0 MB | Temporary E2E installer/test directories | Remove cleanly |
| `.pytest_cache/`, `tauri_run.log` | <1 MB | Local test cache and obsolete Tauri log | Remove cleanly |
| `release/` legacy & duplicate installers | ~359 MB | Obsolete `VDart-Companion.exe`, `VDart-Companion-Setup.exe`, `VDart-Companion-Setup.msi`, plus separate `VDart-Companion-Portable-x64.exe` | Replace with single `VDart-Companion-Setup-x64.exe` + `SHA256SUMS.txt` |
| `desktop/dist-electron/` (`tmp/`, `eb-cache/`, old portable) | 1,022.3 MB | Intermediate Electron builder outputs/cache | Clean intermediate temp/portable artifacts; gitignore `dist-electron/` |
| `backend/build/` | 57.3 MB | PyInstaller intermediate build cache | Clean & gitignore intermediate build outputs |
| `backend/vcamp_enterprise.db-shm`, `-wal` | 0.5 MB | Runtime SQLite WAL/SHM files tracked in Git | Untrack from Git (`git rm --cached`) & gitignore `*.db*` |
| `desktop/generate_icons.py` | <0.1 MB | One-off legacy 32x32 Tauri icon generator (`desktop/build/icon.ico` + `icon.png` already generated) | Remove cleanly |
| `Athletic_man/`, `Athletic_women/`, `sheru_bhai/` + `desktop/public/characters/` | ~381 MB | Required 3D GLB character models, animations & previews | **Preserve intact** |
| `backend/app/`, `dashboard/src/`, `desktop/src/`, `desktop/electron/`, `tests/`, `docs/` | Core | Application source code, tests & documentation | **Preserve & optimize** |

## 2. Architecture, Dependency & Security Audit Findings

1. **Desktop Shell Consolidation**: `desktop/package.json` and `.github/workflows/windows-installer.yml` still carried legacy `@tauri-apps/*` packages and Rust/Tauri build steps despite the migration to Electron + bundled PyInstaller FastAPI (`vcamp-backend.exe`).
2. **Release Output Consolidation**: `release/` contained 5 executables/installers instead of the required single `VDart-Companion-Setup-x64.exe` + `SHA256SUMS.txt`.
3. **Runtime Secret & `.env` Hygiene**: Audited `.env` and `.env.example` — no hardcoded secrets in source; `.env` is excluded from PyInstaller and electron-builder, and frozen `config.py` must explicitly skip loading local dev `.env` files on end-user machines.
4. **3D Graphics & Material Cleanup**:
   - `GlbCharacterModel.tsx` unmount cleanup could dispose materials shared across `SkeletonUtils.clone` instances if not cloned or owned.
   - `THREE.WebGLProgram: Shader Error 0 / 1282 - VALIDATE_STATUS false` observed on `Athletic_women` (`Intel UHD Graphics D3D11`) during multi-material skinned/morphed program initialization; requires investigation and resolution alongside canvas disposal hardening.
5. **Performance**:
   - Secondary animation GLB files (~6 MB each x 13) had already been stripped of duplicate meshes/images via `stripMeshAndImagesFromGlb`, reducing load time from >30s hang to ~3s fetch+parse.
   - Backend bundled EXE was reduced from `217.9 MB` -> `75.7 MB` (boot ~6.7s) via pure-Python metrics fallback in `evaluation_service.py` excluding `numpy`/`scipy`/`sklearn`.
