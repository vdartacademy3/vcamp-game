# VCamp (VDart Companion)

**VCamp (VDart Companion)** is an enterprise **3D AI Desktop Companion, Employee Wellbeing, Sentiment Analytics & Automatic Attendance/Overtime Platform** built with **FastAPI**, **React + Vite + Tailwind CSS**, **Electron + Three.js**, **PostgreSQL**, **Redis**, and a **hosted Custom Gemma 3 1B AI API**.

It supports two synchronized runtime modes:
1. **Cloud / Web Deployment**: Standalone React + Vite dashboard on **Netlify**, FastAPI backend on **Render**, existing production **PostgreSQL**, **Redis** distributed rate limiting, and your hosted **Custom AI server**.
2. **Windows Desktop Application (`VCamp-Setup.exe`)**: Standalone Electron + React + Three.js 3D desktop companion configured for the cloud backend (`https://vdart-comp.onrender.com/api`) with Windows DPAPI encrypted token storage (`safeStorage`), bundled 3D avatars, system tray controls, and Win32 power/session attendance tracking—with **no** duplicate local database or Python backend packaged inside the installer.

---

## Table of Contents

- [System Architecture](#system-architecture)
- [Repository Structure](#repository-structure)
- [Core Capabilities](#core-capabilities)
- [Custom AI Server Integration](#custom-ai-server-integration)
- [Rate Limiting, Security & Privacy](#rate-limiting-security--privacy)
- [Environment Configuration](#environment-configuration)
- [Backend API & Health Endpoints](#backend-api--health-endpoints)
- [Local Development Setup](#local-development-setup)
- [Windows Desktop EXE Packaging](#windows-desktop-exe-packaging)
- [Production Deployment (Netlify + Render)](#production-deployment-netlify--render)
- [Automated Verification Suite](#automated-verification-suite)
- [Additional Documentation](#additional-documentation)

---

## System Architecture

All AI credentials stay strictly on the FastAPI backend. Neither the Netlify web dashboard nor Electron renderer ever stores or directly calls AI provider keys.

```text
┌────────────────────────────────────┐
│  React + Vite Dashboard (Netlify)  │
│  dashboard/                        │
└─────────────────┬──────────────────┘
                  │ HTTPS + JWT (Bearer)
                  ▼
┌────────────────────────────────────┐      x-api-key + POST /generate      ┌─────────────────────────────────┐
│    FastAPI Backend (Render)        │ ────────────────────────────────────► │ Hosted VDart Gemma AI Server    │
│    backend/app/main.py             │ ◄──────────────────────────────────── │ http://54.253.20.59:8000        │
│  • CentralizedAIProvider           │           gemma3:1b JSON              └─────────────────────────────────┘
│  • DistributedRateLimiter          │
│  • Argon2id + HS256 JWT + RBAC     │
└────────┬─────────────────┬─────────┘
         │                 │
         │ SQLAlchemy 2    │ redis.asyncio (ZSET sliding window)
         ▼                 ▼
┌─────────────────┐ ┌────────────────────┐
│   PostgreSQL    │ │       Redis        │
│ (Production DB) │ │ (Rate-Limit Store) │
└─────────────────┘ └────────────────────┘

┌────────────────────────────────────┐
│  Windows Desktop Client (Electron) │
│  desktop/                          │
│  • Three.js 3D Avatar Companion    │
│  • Win32 Sleep/Wake/Lock Tracking  │
│  • Bundled vcamp-backend.exe       │
└────────────────────────────────────┘
```

---

## Repository Structure

```text
Vdart-comp/
├── backend/                              # FastAPI REST API, SQLAlchemy models, migrations, AI & rate limiter
│   ├── app/
│   │   ├── auth/                         # Argon2id password hashing, JWT tokens, RBAC dependencies
│   │   ├── middleware/
│   │   │   └── rate_limiter.py           # DistributedRateLimiter (Redis ZSET pipeline + memory fallback)
│   │   ├── models/                       # SQLAlchemy ORM models (users, attendance/OT, companion, sentiment, questions)
│   │   ├── routers/                      # Modular API routers (auth, employees, companion, conversations,
│   │   │                                 # sentiment, reminders, evaluation, questions, attendance, system)
│   │   ├── schemas/                      # Pydantic v2 request/response validation schemas
│   │   ├── services/
│   │   │   ├── ai/                       # Custom AI client (pooling, retries, circuit breaker, health, provider)
│   │   │   └── ...                       # Attendance/OT engine, question generator, similarity filter, sentiment
│   │   ├── config.py                     # Settings, .env loader, PostgreSQL URL normalizer, CORS resolution
│   │   ├── database.py                   # SQLAlchemy engines (PostgreSQL pool 25+50 / SQLite WAL pool 30+80)
│   │   ├── logging_config.py             # Rotating structured logger with Bearer & x-api-key redaction
│   │   ├── main.py                       # FastAPI lifespan, security headers, 413 body limit, /health/* & /api/*
│   │   └── migrations.py                 # Idempotent v1–v8 dialect-safe schema & index runner (Postgres & SQLite)
│   ├── alembic/                          # Alembic environment and initial production migration
│   ├── .python-version                   # Pinned Python 3.11.11 runtime for Render
│   ├── desktop_server.py                 # Single-process loopback server entrypoint for desktop EXE
│   ├── requirements.txt                  # FastAPI, Uvicorn, Gunicorn, SQLAlchemy, Alembic, psycopg[binary], Redis
│   └── vcamp_backend.spec                # PyInstaller build specification for vcamp-backend.exe
├── dashboard/                            # Standalone HR & Employee Console (React 18 + Vite 6 + Tailwind)
│   ├── public/_redirects                 # Netlify SPA fallback redirect rule (/* -> /index.html 200)
│   ├── src/
│   │   ├── components/                   # HR Attendance & OT, Employee Portal, Question Bank, Sentiment, Reminders
│   │   └── services/apiClient.ts         # VITE_API_BASE_URL normalization, JWT auth, 401/429 handling
│   ├── netlify.toml                      # Dashboard-level Netlify config
│   ├── vercel.json                       # Optional Vercel rewrite config
│   └── package.json                      # Standalone & monorepo-safe build/dev/preview scripts
├── desktop/                              # Electron + React + Three.js Windows Desktop Companion
│   ├── electron/                         # Main process, preload bridge, backend supervisor, Win32 helpers
│   ├── build/                            # Icons & custom NSIS installer pre-flight script (installer.nsh)
│   ├── public/characters/                # Rigged GLB models (sheru_bhai, Athletic_women, Athletic_man)
│   └── src/                              # 3D Canvas, GLB loader, chat window, Web Speech capture/TTS, OT client
├── docs/                                 # Architecture notes & docs/production/* deployment/audit reports
├── scripts/
│   ├── node-mem-safe.mjs                 # RAM-aware Node heap wrapper for builds
│   └── build_windows_installer.ps1       # Full backend + desktop + NSIS installer & SHA-256 generator
├── tests/                                # API, Custom AI, RBAC, Attendance/OT, isolation & service unit tests
├── netlify.toml                          # Root Netlify config (base = "dashboard", SPA redirects & headers)
├── render.yaml                           # Render Web Service Blueprint (Python 3.11, /health/ready, env vars)
├── .env.example                          # Complete production & local environment variable template
└── PRODUCTION_DEPLOYMENT.md              # Desktop/on-prem backend & OT operations guide
```

---

## Core Capabilities

- **3D Desktop Companion (`desktop/`)**: Always-on-top transparent Windows companion supporting `sheru_bhai` (default), `Athletic_women`, `Athletic_man`, and procedural robot avatars with Three.js lifecycle cleanup and ANGLE D3D11 stability.
- **Custom Gemma 3 1B Conversational Companion**: Context-aware multi-turn chat backed by `CentralizedAIProvider` with contextual fallback if the upstream AI server is temporarily unreachable.
- **Multilingual Sentiment & Emotion Insights**: Non-clinical workplace wellbeing classification across **English, Tamil, and Tanglish** (`StructuredResponseAnalysis`, 60s response cache, HR minimum group-size anonymization via `VCAMP_HR_MIN_GROUP_SIZE`).
- **Personalized AI Question Engine**: HR teams upload or manage category reference questions (`.xlsx` / CSV / text via `QuestionManagementModule`), and the backend generates non-repetitive, employee-tailored variations checked by similarity filtering.
- **Automatic Windows Attendance & Overtime (OT)**: Tracks desktop sessions (login, sleep/hibernate, resume, lock/unlock, logout/shutdown), buffers offline events (`vcamp_attendance_event_queue`), registers hardware workstations against browser spoofing, detects late arrivals against team schedules, and handles HR OT approval/rejection/CSV/XLSX exports.
- **Voice Input & Output**: Uses browser/Electron `SpeechRecognition` (`LocalSpeechCaptureService`) alongside local audio recording and `window.speechSynthesis` TTS.

---

## Custom AI Server Integration

VCamp connects to the hosted VDart Gemma AI API (`VDart Gemma API`):

- **Base URL**: `CUSTOM_AI_BASE_URL` (default `http://54.253.20.59:8000`)
- **Model**: `CUSTOM_AI_MODEL` (default `gemma3:1b`)
- **Authentication**: Server-side `x-api-key` header (`CUSTOM_AI_API_KEY`)
- **Contract**:
  - `GET /` → status and active model metadata
  - `GET /health` → model server health check
  - `POST /generate` → `{"prompt": "<string>", "model": "gemma3:1b"}` with `x-api-key`
- **Resilience Controls (`backend/app/services/ai/custom_model_client.py`)**:
  - Shared event-loop-safe `httpx.AsyncClient` connection pool (`max_keepalive_connections=20`, `max_connections=50`)
  - Global semaphore (`CUSTOM_AI_MAX_CONCURRENCY=6`) + per-user simultaneous request guard (`CUSTOM_AI_PER_USER_CONCURRENCY=2`)
  - Exponential backoff retries (`CUSTOM_AI_MAX_RETRIES=2`) on transient failures
  - Circuit breaker (`5` consecutive failures → `30s` open window) with graceful fallback

---

## Rate Limiting, Security & Privacy

- **Distributed Sliding-Window Rate Limiter (`backend/app/middleware/rate_limiter.py`)**:
  - Uses atomic Redis `ZSET` pipelines (`zremrangebyscore`, `zcard`, `zadd`, `pexpire`) when `REDIS_URL` is configured, falling back automatically to a thread-safe in-memory sliding window when Redis is absent or unreachable.
  - Keys IP-scoped endpoints (`/api/auth/login`, `/api/auth/register`) via `X-Forwarded-For` / `X-Real-IP` and user-scoped endpoints via verified JWT `sub` (`extract_verified_user_subject`) to prevent session-rotation bypasses.
  - Emits `429 Too Many Requests` with `Retry-After`, `X-RateLimit-Limit`, and `X-RateLimit-Remaining` headers.
- **Application Security Hardening**:
  - Argon2id password hashing + `HS256` JWT verification + strict `EMPLOYEE` / `HR` / `SUPER_ADMIN` RBAC guards.
  - Startup refuses to boot when `VCAMP_ENV=production` / `ENVIRONMENT=production` uses SQLite or a weak/placeholder JWT secret.
  - Request payload size limit (`VCAMP_MAX_REQUEST_BODY_BYTES=2097152`, extended to `50 MB` only on `/upload` routes), returning `413`.
  - Attaches `X-Request-ID`, `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy`, `Cache-Control: no-store` on `/api/*`, and `Strict-Transport-Security` in production.
  - Interactive Swagger/ReDoc/OpenAPI docs (`/docs`, `/redoc`, `/openapi.json`, plus `/api/docs` redirect) are controlled via `VCAMP_EXPOSE_DOCS` (`1` to enable, `0` to disable in strict hardened mode).

---

## Environment Configuration

Copy [`.env.example`](.env.example) to `.env` for local development or configure these variables in Render / Netlify dashboards (never commit `.env`, `API KEY.txt`, or JWT secret files):

### Backend (`Render` / Server)

| Variable | Description | Example / Default |
|---|---|---|
| `ENVIRONMENT` / `VCAMP_ENV` | Runtime mode (`production` enforces PostgreSQL & JWT checks) | `production` |
| `VCAMP_DEBUG` | Enable debug mode (`0` in production) | `0` |
| `VCAMP_EXPOSE_DOCS` | Expose Swagger `/docs`, ReDoc `/redoc`, and `/openapi.json` (`1` enabled, `0` disabled) | `1` |
| `VCAMP_ENABLE_DEMO_ACCOUNTS` | Seed demo accounts on startup (`0` in production) | `0` |
| `DATABASE_URL` | PostgreSQL connection URL (`postgres://` / `postgresql://` normalized to `postgresql+psycopg://`) | `postgresql://USER:PASS@HOST:5432/vcamp?sslmode=require` |
| `REDIS_URL` | Redis connection URL (`redis://` or `rediss://`) for distributed rate limiting | `redis://...` |
| `VCAMP_JWT_SECRET` / `JWT_SECRET` | Cryptographically random JWT signing key (`>= 32` chars, recommend `48+`) | `secrets.token_urlsafe(48)` |
| `FRONTEND_URL` | Exact HTTPS origin of deployed Vercel/Netlify dashboard | `https://your-site.vercel.app` |
| `VCAMP_CORS_ORIGINS` | Comma-separated allowed CORS origins | `https://your-site.vercel.app,https://your-site.netlify.app,app://vcamp,tauri://localhost,https://tauri.localhost` |
| `VCAMP_DATA_DIR` | Data directory for logs, uploads & backups (falls back to temp dir if unwritable) | `/tmp/vcamp_data` |
| `OBJECT_STORAGE_PUBLIC_BASE_URL` | Optional public S3/R2/CDN prefix for uploaded 3D media URLs | *(empty → `/uploads`)* |
| `AI_PROVIDER` | AI backend mode (`custom` or `offline`) | `custom` |
| `GEMMA_API_URL` / `CUSTOM_AI_BASE_URL` | Hosted Gemma AI server base URL | `http://54.253.20.59:8000` |
| `GEMMA_API_KEY` / `CUSTOM_AI_API_KEY` | Secret API key sent in `x-api-key` header | *(secret)* |
| `CUSTOM_AI_MODEL` | Hosted model name | `gemma3:1b` |
| `CUSTOM_AI_CONNECT_TIMEOUT` | Upstream connect timeout (seconds) | `10` |
| `CUSTOM_AI_TIMEOUT` | Upstream read timeout (seconds) | `60` |
| `CUSTOM_AI_MAX_RETRIES` | Retry attempts for transient upstream errors | `2` |
| `CUSTOM_AI_MAX_CONCURRENCY` | Max concurrent outbound requests to Custom AI | `6` |
| `CUSTOM_AI_PER_USER_CONCURRENCY` | Max simultaneous AI requests per user | `2` |
| `VCAMP_RATE_LIMIT_ENABLED` | Enable rate limiting (`1` / `0`) | `1` |
| `RATE_LIMIT_WINDOW_SECONDS` | Sliding window duration in seconds | `60` |
| `RATE_LIMIT_LOGIN` / `RATE_LIMIT_REGISTER` | Auth limits per IP per window | `5` / `5` |
| `RATE_LIMIT_AI_CHAT` / `RATE_LIMIT_SENTIMENT` / `RATE_LIMIT_QUESTIONS` | Per-user AI limits per window | `20` / `15` / `10` |
| `RATE_LIMIT_AUDIO` / `RATE_LIMIT_UPLOADS` / `RATE_LIMIT_GENERAL` | Audio, upload, and general API limits per user | `10` / `10` / `60` |
| `VCAMP_MAX_REQUEST_BODY_BYTES` | Max non-upload JSON payload size (bytes) | `2097152` |
| `VCAMP_HR_MIN_GROUP_SIZE` | Minimum cohort size for aggregated HR sentiment metrics | `3` |

### Frontend (`Netlify` / Desktop Build)

| Variable | Description | Example |
|---|---|---|
| `VITE_API_BASE_URL` | Backend base URL (`/api` appended automatically if omitted) | `https://vcamp-backend.onrender.com/api` |
| `VITE_BACKEND_URL` | Alias checked by `apiClient.ts` if `VITE_API_BASE_URL` is unset | `https://vcamp-backend.onrender.com/api` |
| `VCAMP_API_BASE_URL` | Desktop build-time backend endpoint override | `https://vcamp-backend.onrender.com/api` |

---

## Backend API & Health Endpoints

- **Health & Diagnostics:**
  - `GET /` — Service metadata (`name`, `version`, `status`, `docs`)
  - `GET /health` — Fast process liveness probe
  - `GET /health/ready` — Verifies PostgreSQL/SQLite connectivity (`SELECT 1`) and reports `rate_limiter` mode (`redis`, `memory`, `memory_fallback`)
  - `GET /health/ai` — Verifies Custom AI server reachability, circuit state, and round-trip latency
  - `GET /api/system/health` — Detailed platform, DB dialect, AI provider, and multilingual sentiment engine status
- **Core API Route Prefixes (`/api`):**
  - `/api/auth` — Registration, login, JWT session identity
  - `/api/employees` — Directory, profiles, status & allocations
  - `/api/companion` — Character selection, AI preferences, consent & quiet-hours settings
  - `/api/conversations` — Multi-turn Custom AI chat & conversation history
  - `/api/sentiment` — Multilingual classification + `POST /api/sentiment/analyze-structured`
  - `/api/questions` — HR category management, reference uploads & personalized AI question generation
  - `/api/attendance` — Device approval, session sync, weekly attendance reports & OT approval/export
  - `/api/reminders` — Scheduled wellbeing & companion reminders
  - `/api/evaluation` — Sentiment benchmark runner & accuracy reports
  - `/api/system` — Audit logs, personal privacy data export, DB backup & health

---

## Local Development Setup

### Prerequisites
- Windows 10/11 (x64) or Linux/macOS (for backend + dashboard web development)
- **Python `3.11+`** (`3.11.11` recommended)
- **Node.js `20+`** (`npm`)

### 1. Backend API (`http://127.0.0.1:8000`)

```powershell
cd backend
pip install -r requirements.txt
uvicorn app.main:app --reload --host 127.0.0.1 --port 8000
```

In development (`VCAMP_ENV=development`), interactive OpenAPI docs are available at `http://127.0.0.1:8000/docs`, `http://127.0.0.1:8000/redoc`, and `http://127.0.0.1:8000/openapi.json`, and SQLite WAL runs locally inside `VCAMP_DATA_DIR`.

### 2. Web Dashboard (`http://127.0.0.1:3000`)

```powershell
cd dashboard
npm install
npm run dev
npm run build
```

### 3. Desktop Electron App (Dev)

```powershell
cd desktop
npm install
npm run dev
# In a second terminal once Vite is listening:
npm run electron:start
```

---

## Windows Desktop EXE Packaging

Build the cloud-connected React + Electron desktop bundle (`https://vdart-comp.onrender.com/api`) and single NSIS Windows x64 installer (`release/VCamp-Setup.exe`):

```powershell
powershell -ExecutionPolicy Bypass -File scripts\build_windows_installer.ps1
```

Build outputs are placed under `release/`:
- `release/VCamp-Setup.exe`
- `release/SHA256SUMS.txt`

See [VCamp Windows Desktop Guide](docs/production/VCAMP_WINDOWS_DESKTOP_GUIDE.md) for DPAPI credential storage, auto-update manifest configuration, and code-signing notes.

---

## Production Deployment (Vercel / Netlify + Render / AWS + Neon PostgreSQL)

Frontend (`dashboard/`) and backend (`backend/`) deploy independently over HTTPS.

### 1. Migrate Existing SQLite Data to Neon PostgreSQL (Recommended)
1. Provision a Neon PostgreSQL database and obtain its SSL connection string (`postgresql://USER:PASS@ep-example.aws.neon.tech/vcamp?sslmode=require`).
2. Apply Alembic migrations & copy any existing local SQLite employee/HR/attendance records non-destructively:
   ```powershell
   cd backend
   set DATABASE_URL=postgresql://USER:PASS@ep-example.aws.neon.tech/vcamp?sslmode=require
   alembic upgrade head
   python scripts\migrate_sqlite_to_postgres.py --sqlite-path .\vcamp_enterprise.db
   ```
   *(Never deletes source SQLite data; verifies exact source vs target row counts and synchronizes PostgreSQL `SERIAL` sequences.)*

### 2. Deploy Backend on Render (or AWS EC2 / ECS / App Runner)
1. Push your repository to GitHub (`git push -u origin main`).
2. In Render, create a **Web Service** (or use **New → Blueprint** with [`render.yaml`](render.yaml)):
   - **Root Directory**: `backend`
   - **Build Command**: `pip install -r requirements.txt`
   - **Start Command**: `uvicorn app.main:app --host 0.0.0.0 --port $PORT`
   - **Health Check Path**: `/health/ready`
   *(For AWS EC2 behind Nginx/Caddy TLS, run `uvicorn app.main:app --host 127.0.0.1 --port 8000 --workers 2` behind HTTPS proxy forwarding `X-Forwarded-For` and `X-Forwarded-Proto`.)*
3. Add environment variables in Render / AWS environment:
   - `ENVIRONMENT=production`, `VCAMP_ENV=production`, `VCAMP_DEBUG=0`, `VCAMP_ENABLE_DEMO_ACCOUNTS=0`
   - `DATABASE_URL` = your Neon PostgreSQL URL (`postgresql://...?sslmode=require`)
   - `REDIS_URL` = your Redis URL (`redis://...` or `rediss://...`)
   - `GEMMA_API_URL=http://54.253.20.59:8000` *(or your HTTPS TLS Gemma proxy URL)*, `GEMMA_API_KEY=<your-key>`, `CUSTOM_AI_MODEL=gemma3:1b`, `AI_PROVIDER=custom`
   - `VCAMP_JWT_SECRET` (48+ random chars)
   - `FRONTEND_URL` and `VCAMP_CORS_ORIGINS` = `https://<your-site>.vercel.app`
   - Optional: `VCAMP_EXPOSE_DOCS=1` to expose `<BACKEND_URL>/api/docs`

### 3. Deploy Frontend on Vercel (or Netlify)
1. Import the GitHub repository in **Vercel** (root [`vercel.json`](vercel.json) configures `dashboard/` build, `dashboard/dist` output, `/assets/*` immutable caching, security headers, and SPA `/* -> /index.html` rewrites; [`dashboard/vercel.json`](dashboard/vercel.json) works if Vercel Root Directory is set to `dashboard`). *(For Netlify, root [`netlify.toml`](netlify.toml) & [`dashboard/public/_redirects`](dashboard/public/_redirects) are included.)*
2. Set Vercel **Project Settings → Environment Variables**:
   - `VITE_API_BASE_URL=https://<your-backend-domain>/api`
   - `VITE_BACKEND_URL=https://<your-backend-domain>/api`
3. Trigger a production deployment (rebuild after setting env vars so Vite bakes `VITE_API_BASE_URL` into `dashboard/dist/`).
4. Set `FRONTEND_URL` and `VCAMP_CORS_ORIGINS` on your backend to your live `https://<your-site>.vercel.app` origin and restart/redeploy the backend.

### 4. Post-Deploy Smoke Checks
- `GET https://<your-backend-domain>/health` → `200 {"status": "ok", ...}`
- `GET https://<your-backend-domain>/health/ready` → `200` with `database: "connected"`, `db_dialect: "postgresql"`, `rate_limiter.mode: "redis"`, `rate_limiter.redis_connected: true`
- `GET https://<your-backend-domain>/health/ai` → `200` with `reachable: true` (requires hosted Gemma AI server online)

---

## Automated Verification Suite

Run from repository root:

```powershell
# Production Custom AI E2E, Rate Limiter, Security, RBAC & Concurrency benchmark
python tests\test_production_custom_ai_and_security.py

# Custom AI client unit tests (retries, circuit breaker, auth, schema parsing)
python tests\test_custom_ai_integration.py

# Core Backend API, Auth, Consent, Attendance/OT & AI Question Engine suites
python tests\test_backend_api.py
python tests\test_ai_question_engine_full.py
python tests\test_hr_dashboard_question_engine.py
python tests\test_employee_dashboard_rbac.py
python tests\test_attendance_system.py

# Live running-server isolation & sentiment accuracy tests (start backend on 127.0.0.1:8000 first)
python tests\test_data_isolation.py
python tests\test_sentiment_evaluation.py

# Frontend sentiment & language detection unit tests
node tests\test_services.js
```

---

## Additional Documentation

- [Custom AI Integration, Rate Limiting & Production Validation Report](docs/production/CUSTOM_AI_DEPLOYMENT_AND_VALIDATION_REPORT.md)
- [Production Architecture](docs/production/PRODUCTION_ARCHITECTURE.md)
- [Backend Deployment](docs/production/BACKEND_DEPLOYMENT.md)
- [Frontend Deployment](docs/production/FRONTEND_DEPLOYMENT.md)
- [Database Setup](docs/production/DATABASE_SETUP.md)
- [Security Checklist](docs/production/SECURITY_CHECKLIST.md)
- [Backup & Recovery](docs/production/BACKUP_AND_RECOVERY.md)
- [Windows EXE & Operations Guide](PRODUCTION_DEPLOYMENT.md)
"# vcamp-game" 
"# vcamp-game" 
"# vcamp-game" 
