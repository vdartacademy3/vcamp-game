# CI/CD Automation Setup (GitHub Actions)

## Included Workflows
1. **`.github/workflows/ci-cd.yml`** (runs on `push` / `pull_request` to `main`):
   - **`backend-ci`**: Spins up PostgreSQL 16 service container, installs `backend/requirements.txt`, compiles Python modules, runs `alembic upgrade head` in `VCAMP_ENV=production` mode against PostgreSQL 16, and executes all backend test suites (`test_attendance_system.py`, `test_employee_dashboard_rbac.py`, `test_hr_dashboard_question_engine.py`).
   - **`frontend-ci`**: Installs `dashboard/` packages cleanly (`npm ci`), runs `npx tsc --noEmit`, builds production `dist/`, and fails the job if `localhost:8000` or `127.0.0.1:8000` appears inside `dist/`.
   - **`deploy-production`**: Runs only after both CI jobs pass on `main`; invokes optional `RENDER_DEPLOY_HOOK_URL`, `FRONTEND_DEPLOY_HOOK_URL`, and verifies `LIVE_API_HEALTH_URL`.
2. **`.github/workflows/windows-installer.yml`** (manual dispatch or `v*` tag push):
   - Runs `cargo test` on `windows-latest`, builds `VDart Companion` EXE / NSIS / MSI installers via `scripts/build_windows_installer.ps1` with `VITE_API_BASE_URL`, and uploads versioned release artifacts + `checksums.txt`.

## Required GitHub Repository Secrets & Variables
- **Variables**: `VITE_API_BASE_URL`, `VCAMP_API_BASE_URL`, `LIVE_API_HEALTH_URL`
- **Secrets**: `RENDER_DEPLOY_HOOK_URL`, `FRONTEND_DEPLOY_HOOK_URL` (optional), `TAURI_SIGNING_PRIVATE_KEY` (if code signing is configured)
