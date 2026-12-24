# VCamp Memory, Performance & Windows Installer Report

**Date:** 2026-12-03  
**Project:** `D:\Aathil\Vdart-comp`  
**Target Hardware:** Windows 11 x64 laptop, 8 GB RAM (`7,954 MB`), no dedicated GPU

---

## 1. Node.js Out-of-Memory (`Zone Allocation failed`) Root Cause & Fix

### Measured System Baseline
- **Node.js / Arch:** `v24.15.0` (`x64`, `win32`), `NODE_OPTIONS=null`
- **Default V8 Heap Limit:** `2,240 MB` (`2,348,810,240` bytes)
- **System RAM / Commit:** `7,954 MB` physical RAM; tight free virtual commit (`~525–1,304 MB` free during concurrent builds/IDE usage)

### Root Causes Identified
1. Running TypeScript (`tsc`) and `vite` concurrently or with default unbounded 2.24 GB V8 heap limits exhausted Windows virtual commit -> `FATAL ERROR: Zone Allocation failed - process out of memory`.
2. `dashboard/src/App.tsx` eagerly imported all 6 admin/employee modules upfront into one main bundle (`294.2 kB`), and `dashboard/tsconfig.json` compiled an unused `936.5 KB` `src/data/questions_db.json`.
3. `dashboard/src/components/HRAttendanceModule.tsx` triggered network requests on every search keystroke without debouncing.
4. `desktop/src/services/questionBankService.ts` synchronously imported `936.5 KB` `questions_db.json` into `desktop`'s initial bundle (`949.18 kB`), and `DashboardModal` was statically imported and mounted in `CompanionOverlay.tsx` even when closed.
5. `dashboard/vite.config.ts` and `desktop/vite.config.ts` lacked `server.watch.ignored` for `backend/`, `release/`, `dist-electron/`, `.test-*/`, and `public/characters/`, and lacked `optimizeDeps.entries` / production `sourcemap: false`.

### Fixes Implemented
- Created `scripts/node-mem-safe.mjs`: checks `process.arch`, `os.totalmem()`, and `os.freemem()` before spawning child processes; sets safe V8 cap (`1024–1280 MB` on `<= 8 GB` RAM hosts, `768 MB` on 32-bit, `2048 MB` on `> 8 GB`) and runs `tsc --noEmit` and `vite build` sequentially so TypeScript memory is released before Vite starts.
- Optimized `dashboard/vite.config.ts` and `desktop/vite.config.ts` (`optimizeDeps.entries: ['index.html']`, `lucide-react` pre-bundled cleanly, `assetsInclude: ['**/*.glb', '**/*.gltf']`, comprehensive `server.watch.ignored`, `sourcemap: false`, manual chunk splitting).
- Excluded unused `src/data/questions_db.json` from `dashboard/tsconfig.json`.
- Converted all 6 feature views in `dashboard/src/App.tsx` to `React.lazy()` + `<Suspense>` with memoized `navItems`.
- Added 250 ms search debouncing in `HRAttendanceModule.tsx`, memoized `filteredEmployees` + deactivate confirmation in `EmployeeManagementModule.tsx`, and memoized `filteredReferences` in `QuestionManagementModule.tsx`.
- Converted `desktop/src/services/questionBankService.ts` to lazy dynamic `import('../data/questions_db.json')` (`ensureLoaded()`) and lazy-loaded `DashboardModal` in `CompanionOverlay.tsx` only when opened.

---

## 2. Bundle & Runtime Measurements (Before vs. After)

| Metric | Before | After | Reduction |
|---|---:|---:|---:|
| Dashboard initial entry JS | `294.20 kB` | `14.02 kB` (`4.75 kB` gzip) | **-95.2%** |
| Desktop initial entry JS | `949.18 kB` | `269.80 kB` (`71.67 kB` gzip) | **-71.6%** |
| `npm run dev` Vite ready time (`dashboard`) | Crashed under concurrent `tsc` OOM | `755–1,244 ms` (`111.3 MB` WS / `159.5 MB` PM) | Stable |
| Lazy chunks (`dashboard`) | 0 (monolithic) | 6 on-demand module chunks (`6.30–50.00 kB`) | Split |
| Lazy chunks (`desktop`) | 0 for modal / question bank | `DashboardModal` (`24.26 kB`), `questions_db` (`656.80 kB`) | Deferred |
| `vcamp-backend.exe` exclusions | Included `Cython`, `setuptools`, `wheel` | Excluded build-time packages in `vcamp_backend.spec` | Trimmed |

---

## 3. Windows Installer Extraction Fix (`Extract: error writing to file ...\app-64*.7z`)

### Root Causes Identified
1. Default `electron-builder` NSIS configuration (`differentialPackage: true`) built non-solid 7z archives (`1312` independent blocks, `276.97 MB` installer, `615 MB` unpacked) so duplicate textures/meshes across GLB character variants were compressed separately.
2. During NSIS execution (`extractAppPackage.nsh`), the installer wrote `app-64.7z` AND extracted all unpacked files into `$PLUGINSDIR\7z-out\` inside Windows `%TEMP%` (`C:\Users\<user>\AppData\Local\Temp\ns*.tmp\`) before copying to `$INSTDIR`, requiring ~890+ MB of temporary space on `C:` (plus ~277 MB updater copy) with no pre-flight disk-space check.

### Fixes Implemented
- Set `"compression": "normal"` and `"differentialPackage": false` under `"nsis"` in `desktop/package.json` so `7za` packs a single SOLID LZMA2 archive (`Blocks = 2`), deduplicating shared binary assets across GLBs without modifying or deleting any character model/animation.
- Added `desktop/build/installer.nsh` (`"include": "build/installer.nsh"`, `"allowElevation": true`):
  - `preInit`: inspects available disk space on `$TEMP` via `kernel32::GetDiskFreeSpaceExW` and warns clearly if `< 850 MB` is free instead of failing mid-extraction with an opaque file write error.
  - `customInstall`: removes intermediate `$PLUGINSDIR\7z-out` directory immediately after installation copy completes.
- Removed obsolete `release/VDart-Companion.exe` (`78.35 MB`) and redundant release markdown duplicates so `release/` distributes only `VDart-Companion-Setup-x64.exe` and `SHA256SUMS.txt`.

### Final Installer Artifact Metrics
- **Installer File:** `release/VDart-Companion-Setup-x64.exe`
- **Installer Size:** `147,187,353 bytes` (**`140.37 MB`**, down from `276.97 MB`, **-49.3%**)
- **7-Zip Integrity Check (`7za t`):** `Everything is Ok` (`Solid = +`, `Method = LZMA2:26 BCJ`, `1324 files`, `142 folders`, `609,452,122` bytes uncompressed)
- **SHA-256:** `a1266e83e7fc0e5a452d0dbb24d7fbbbb7065147583c70ed35f301aaad9e862b`
