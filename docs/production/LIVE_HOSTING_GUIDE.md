# Live Hosting & Deployment Guide

## 1. Selected Production Stack & Rationale
- **Backend Hosting — Render (`render.yaml`)**: Native Python 3.11 ASGI web service (`uvicorn --workers 2`), supports `preDeployCommand: alembic upgrade head`, health checks (`/api/system/health`), managed TLS HTTPS, and seamless linking to Render PostgreSQL without forcing a custom Docker setup.
- **Database — Render Managed PostgreSQL 16**: Automated backups, TLS connections, connection string injection (`DATABASE_URL`), zero SQLite file locking across restarts.
- **HR Dashboard Static Hosting — Vercel (`dashboard/vercel.json`) or Netlify (`dashboard/netlify.toml`)**: Zero-config Vite React CDN delivery, automatic HTTPS certificates, atomic rollbacks.
- **Windows Desktop Client — Tauri NSIS/MSI (`VDart-Companion-Setup.exe`)**: Native Win32 attendance agent + tray companion connecting directly over HTTPS to the Render FastAPI backend.

## 2. Account & PostgreSQL Creation (Step-by-Step)
1. Create accounts on **GitHub**, **Render**, and **Vercel** (or **Netlify**).
2. Connect the VCamp GitHub repository to Render via **New → Blueprint** using `render.yaml` (provisions both `vcamp-api` web service and `vcamp-postgres` PostgreSQL 16 instance).
3. In Render Dashboard → `vcamp-api` → **Environment**, configure:
   - `VCAMP_ENV=production`
   - `VCAMP_DEBUG=0`
   - `VCAMP_ENABLE_DEMO_ACCOUNTS=0`
   - `FRONTEND_URL=https://app.yourcompany.com`
   - `VCAMP_CORS_ORIGINS=https://app.yourcompany.com,tauri://localhost,https://tauri.localhost`
   - `GROQ_API_KEY=<your-server-groq-key>`
4. Note Render auto-generates `VCAMP_JWT_SECRET` and injects `DATABASE_URL`, runs `alembic upgrade head` in `preDeployCommand`, and starts `uvicorn` behind automatic HTTPS (`https://vcamp-api.onrender.com`).

## 3. Deploy React HR Dashboard (Vercel)
1. In Vercel → **Add New Project**, select the repo and set **Root Directory** to `dashboard`.
2. Set Environment Variable: `VITE_API_BASE_URL=https://api.yourcompany.com/api` (or your `.onrender.com/api` URL).
3. Deploy cleanly; add custom domain `app.yourcompany.com` under **Settings → Domains** (automatic Let's Encrypt HTTPS).

## 4. Connect Custom Domain & HTTPS
1. Create DNS CNAME `api.yourcompany.com` → Render custom domain target, and CNAME `app.yourcompany.com` → Vercel target.
2. Wait for automatic TLS verification (`https://api.yourcompany.com/api/system/health` should return `200`).
3. Create the initial Super Admin user safely via `POST https://api.yourcompany.com/api/auth/register` (the very first registered user receives `SUPER_ADMIN`; subsequent self-registrations default strictly to `EMPLOYEE`, or admins add users via HR Console).

## 5. Build & Distribute the Windows Desktop Installer
Run the release build targeting your live HTTPS API (either via GitHub Actions `windows-installer.yml` or locally):
```powershell
.\scripts\build_windows_installer.ps1 -ApiBaseUrl "https://api.yourcompany.com/api"
```
Employees run `VDart-Companion-Setup.exe` (or IT pushes `VDart-Companion-Setup.msi`), sign in with their enterprise account, and register their computer for HR approval under **HR Attendance & Overtime → Registered Devices**.

## 6. Updates & Troubleshooting
- **503 Health Failure**: Verify `DATABASE_URL` in Render uses `postgresql+psycopg://` (or standard `postgres://`) and PostgreSQL network/SSL rules allow the web service.
- **CORS Error on Login**: Confirm `FRONTEND_URL` and `VCAMP_CORS_ORIGINS` match the exact `https://` dashboard origin without trailing slash.
- **Desktop Attendance Shows Pending**: An HR Administrator must approve the employee's registered workstation under `Registered Devices`.
