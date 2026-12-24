# Testing & Quality Assurance Report

## 1. Automated Backend Suites (Executed & Passed)
- **`python tests/test_attendance_system.py`** — **PASSED** (exit code `0`)
  - Verified device registration, approval, and browser-preview fingerprint `403` rejection.
  - Verified normal login/logout, late login (`30m`) isolated from OT, early logout, post-shift OT (`potential_ot_minutes`), sleep/hibernate exclusion from work & OT totals, minimum OT duration, rounding increments, holiday & weekly-off rules, per-team policy overrides, and overnight `22:00–06:00` shift isolation.
  - Verified crash-recovery post-shift events enter `Needs Review` without fabricating confirmed OT, HR approval/rejection/cancel workflows, duplicate `OvertimeRecord` prevention, self-approval `403` guard, HR OT filter (`ot_status`) & weekly cards, CSV/XLSX OT report exports, RBAC isolation, security headers, and `/api/system/health`.
- **`python tests/test_employee_dashboard_rbac.py`** — **PASSED** (exit code `0`)
  - Verified employee self-service profile updates, nickname/avatar persistence, password changes, and strict `403` RBAC isolation blocking employees from HR routes.
- **`python tests/test_hr_dashboard_question_engine.py`** — **PASSED** (exit code `0`)
  - Verified HR employee ID creation/search, category/question file uploads, and question engine APIs.
- **`python tests/test_ai_question_engine_full.py`** — **PASSED** (exit code `0`)
  - Verified isolated employee conversation context, duplicate question avoidance, sentiment processing, and provider fallback behavior.

## 2. Database & Configuration Validation
- **Alembic Migration (`alembic upgrade head`)**: Verified clean upgrade `-> 0001 (head)` across all application tables, foreign keys, unique constraints, and indexes.
- **Production Database Guard**: Verified `VCAMP_ENV=production` raises `RuntimeError` if `DATABASE_URL` uses `sqlite://`, and normalizes `postgres://` to `postgresql+psycopg://`.
- **Syntax Compilation**: `python -m compileall -q backend/app` exited `0`.

## 3. Desktop Native & Build Verification
- **Rust Unit Tests (`cargo test --manifest-path desktop/src-tauri/Cargo.toml`)**: **2 passed, 0 failed** (`attendance_monitor::tests::test_sha256_and_device_identity`, `window_detector::tests::test_native_win32_window_enumeration`).
- **Frontend Production Builds**:
  - `dashboard` (`npm run build`): **Succeeded** (`10.90s`), zero `localhost:8000` / `127.0.0.1:8000` / `gsk_` strings in `dist/`.
  - `desktop` (`npm run tauri build`): **Succeeded** (`vcamp-desktop.exe`, NSIS `VDart-Companion-Setup.exe`, WiX `VDart-Companion-Setup.msi`), zero `localhost:8000` / `127.0.0.1:8000` / `gsk_` strings in `desktop/dist/`.

## 4. Live Browser Integration Checks (Pre-Alembic UI Build Snapshot)
- **Live HR & Employee Web Check (`http://127.0.0.1:5173/`)**: Verified HR Weekly Attendance cards (`4` weekly + `3` OT), 12-column table with `Late Arrival`, `Potential OT`, `Approved OT`, `Filter by OT Status`, `OT Approvals & Settings` tab, and minimal Employee `Overtime Status (This Week)` card with zero HTTP `>= 400` or console errors; temporary dev servers were stopped afterward.

## 5. Pending Physical Hardware & Live Cloud Validation
- **Windows Physical Endpoint Lifecycle**: Real-machine cold boot autostart, physical Sleep/Hibernate/Resume, Logoff/Shutdown, offline outage reconnect, and NSIS/MSI install/upgrade/uninstall must be executed on a representative target Windows workstation before wide rollout.
- **Hosted Infrastructure Smoke Test**: Pending after connecting Render, managed PostgreSQL, Vercel/Netlify, and custom HTTPS domain.
