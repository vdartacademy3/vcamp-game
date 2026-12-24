# VCamp (VDart Companion) — Custom AI Integration, Rate Limiting & Production Deployment Report

## 1. Architecture Overview

VCamp uses a **3-tier production architecture** where the frontend (`dashboard/` and `desktop/`) never holds AI credentials or contacts the hosted LLM directly:

```
┌─────────────────────────┐      HTTPS + JWT       ┌───────────────────────────────┐      HTTP + x-api-key      ┌───────────────────────────┐
│ Dashboard (Netlify/Web) │ ─────────────────────► │ FastAPI Backend (Render)      │ ─────────────────────────► │ Hosted VDart Gemma Server │
│ Desktop App (Electron)  │ ◄───────────────────── │ CentralizedAIProvider + Redis │ ◄───────────────────────── │ http://54.253.20.59:8000  │
└─────────────────────────┘   JSON + Rate Headers  └──────────────┬────────────────┘      POST /generate        └───────────────────────────┘
                                                                  │
                                                                  ▼
                                                   PostgreSQL (Render Managed DB)
```

---

## 2. Removed Groq Dependencies & Legacy Paths

- `REMAINING_GROQ_URL_MATCHES = 0` across `backend/app`, `desktop/src`, and `dashboard/src` (`Select-String -Pattern "api\.groq\.com"`).
- Removed direct browser `api.groq.com` calls and Groq API key storage (`vcamp_groq_api_key` stripped in `desktop/src/stores/companionStore.ts`, `desktop/src/services/groqService.ts`, `desktop/src/services/aiProviderService.ts`).
- Removed browser Groq sentiment network calls (`queryGroqSentiment` removed from `desktop/src/services/sentiment/inference/sentimentEngine.ts`).
- Backend `backend/app/services/groq_service.py` and `backend/app/services/model_router.py` were replaced to delegate cleanly to the centralized custom AI provider, mapping any legacy `"groq"` config or profile strings to `"custom"` without using Groq as a silent fallback.
- Database migration `v8` (`custom_ai_provider_migration_v10` in `backend/app/migrations.py`) idempotently converts existing `"groq"` companion profiles to `"custom"` / `"gemma3:1b"` and adds composite indexes on `conversations`, `messages`, and `sentiment_predictions`.

---

## 3. Migrated AI & Audio Modules

- **Centralized Backend AI Package (`backend/app/services/ai/`):**
  - `ai_config.py` — Custom AI endpoint/model/concurrency/timeout settings.
  - `ai_exceptions.py` — Typed provider exceptions.
  - `ai_response_parser.py` — Token/duration telemetry and `parse_structured_json`.
  - `custom_model_client.py` — Event-loop-safe `httpx.AsyncClient` connection pooling, `asyncio.Semaphore`, per-user concurrency guard, exponential backoff retries, and circuit breaker.
  - `ai_health.py` — Live reachability and latency checks against the custom AI server.
  - `ai_provider.py` — `CentralizedAIProvider`, `StructuredResponseAnalysis` Pydantic schema, and 60s TTL cache.
- **Desktop Services (`desktop/src/services/`):**
  - `languageService.ts` (`detectLanguage`) extracted cleanly without Groq SDK coupling.
  - `transcriptionService.ts` migrated away from Groq Whisper to `LocalSpeechCaptureService` (`SpeechRecognition` / `webkitSpeechRecognition`) while preserving `AudioRecordingService`.
  - `speechService.ts` preserves browser/Electron TTS via `window.speechSynthesis`.
  - `sentimentService.ts`, `questionEngineService.ts`, `companionStore.ts` (`aiModel: 'gemma3:1b'`), `ChatWindow.tsx`, `MessageInput.tsx`, `QuestionBubble.tsx`, and `ReminderBubble.tsx` all route through authenticated backend `/api/*` endpoints.

---

## 4. Custom AI Server Contract & Backend API Endpoints

Inspected live via `/openapi.json` (`"VDart Gemma AI API"`, `0.1.0`) on `http://54.253.20.59:8000`:
- `GET /` → `{"status": "online", "model": "gemma3:1b"}`
- `GET /health` → `{"status": "healthy"}`
- `GET /v1/models` → `404 Not Found` (not OpenAI-compatible)
- `POST /generate` → Requires header `x-api-key` (`401 {"detail": "Invalid API key"}` on mismatch) and JSON payload `{"prompt": "<string>", "model": "gemma3:1b"}`. Live response returns keys: `context`, `created_at`, `done`, `done_reason`, `eval_count`, `eval_duration`, `load_duration`, `model`, `prompt_eval_cached_count`, `prompt_eval_count`, `prompt_eval_duration`, `response`, `total_duration`.

Backend endpoints added/updated:
- `GET /health` — Fast process liveness check.
- `GET /health/ready` — Readiness probe for Render (`render.yaml` `healthCheckPath: /health/ready`).
- `GET /health/ai` — Custom AI server reachability and round-trip latency probe.
- `POST /api/sentiment/analyze-structured` — Structured sentiment analysis (`StructuredResponseAnalysis`, 60s TTL cache) backed by `CentralizedAIProvider` (non-clinical framing).
- Existing conversation, question generation, companion profile, attendance, and HR/Employee endpoints preserved.

---

## 5. Production Environment Variables (`.env.example`)

Never commit real `.env` files or `"API KEY.txt"` (both listed in `.gitignore`). Required variables from `.env.example`:

- **Core App & DB:** `ENVIRONMENT`, `VCAMP_ENV`, `VCAMP_DEBUG`, `VCAMP_ENABLE_DEMO_ACCOUNTS`, `LOG_LEVEL`, `DATABASE_URL`, `VCAMP_JWT_SECRET`, `JWT_SECRET`, `FRONTEND_URL`, `VCAMP_CORS_ORIGINS`, `VCAMP_DATA_DIR`, `VCAMP_MAX_REQUEST_BODY_BYTES`.
- **Custom AI:** `AI_PROVIDER=custom`, `CUSTOM_AI_BASE_URL=http://54.253.20.59:8000`, `CUSTOM_AI_API_KEY`, `CUSTOM_AI_MODEL=gemma3:1b`, `CUSTOM_AI_CONNECT_TIMEOUT=10`, `CUSTOM_AI_TIMEOUT=60`, `CUSTOM_AI_MAX_RETRIES=2`, `CUSTOM_AI_MAX_CONCURRENCY=6`, `CUSTOM_AI_PER_USER_CONCURRENCY=2`, `VCAMP_STT_MODE=web_speech`.
- **Rate Limiting:** `REDIS_URL`, `VCAMP_RATE_LIMIT_ENABLED=1`, `RATE_LIMIT_WINDOW_SECONDS=60`, `RATE_LIMIT_LOGIN=5`, `RATE_LIMIT_REGISTER=5`, `RATE_LIMIT_AI_CHAT=20`, `RATE_LIMIT_SENTIMENT=15`, `RATE_LIMIT_QUESTIONS=10`, `RATE_LIMIT_AUDIO=10`, `RATE_LIMIT_UPLOADS=10`, `RATE_LIMIT_GENERAL=60`.
- **Frontend & Desktop Build:** `VITE_API_BASE_URL`, `VITE_BACKEND_URL`, `VCAMP_API_BASE_URL`, `VCAMP_APP_VERSION`.

---

## 6. Rate Limiting & Concurrency Controls

- **Middleware (`backend/app/middleware/rate_limiter.py`):** `DistributedRateLimiter` using atomic Redis `ZSET` pipelines when `REDIS_URL` is configured, with automatic in-memory sliding window fallback for single-instance/local runs.
- **Keying & Bypass Protection:** `extract_client_ip` reads `X-Forwarded-For` behind reverse proxies; `extract_verified_user_subject` keys authenticated routes by verified JWT subject to prevent repeated-session bypass.
- **Headers & Error Handling:** Enforced policies return HTTP `429` with `Retry-After` and `X-RateLimit-*` headers; `dashboard/src/services/apiClient.ts` and `desktop/src/services/apiClient.ts` normalize `/api` base URLs (`normalizeApiBase`) and surface friendly `429 Retry-After` messages.
- **Database Pooling (`backend/app/database.py`):** SQLite `pool_size=30, max_overflow=80`; PostgreSQL `pool_size=25, max_overflow=50`.
- **Request Payload Guard & Lifespan Cleanup (`backend/app/main.py`):** Enforces `413` on oversized request bodies, applies HSTS in production, and closes `custom_model_client.aclose()` and `rate_limiter.aclose()` cleanly on shutdown.

---

## 7. Security & RBAC Controls

- Authentication enforces JWT verification (`401` on invalid/expired JWT) and Role-Based Access Control (`403` on unauthorized HR/Employee scope).
- CORS origins strictly driven by `VCAMP_CORS_ORIGINS` / `FRONTEND_URL`.
- `CUSTOM_AI_API_KEY` stays strictly server-side in backend environment variables; zero AI keys appear in frontend bundles or `.env.example`.

---

## 8. Verified Test & Benchmark Results

All checks below ran cleanly with strict exit-code verification (`task-4038`, exit code `0`):

### Automated Test Suites
- **Groq URL Source Scan (`backend/app`, `desktop/src`, `dashboard/src`):** `REMAINING_GROQ_URL_MATCHES=0`
- `tests/test_production_custom_ai_and_security.py` — **PASS**:
  - Health check verified (`AI reachable=True, latency_ms=656.0`).
  - Security verified (`401` invalid/expired JWT, `403` RBAC, CORS origin guard, `413` body limit).
  - Live Custom Gemma AI E2E verified (multi-turn chat 1 & 2 via `gemma3:1b`, structured sentiment cache `14.9ms`, question `provider=custom/gemma3:1b`).
  - Distributed rate limiter verified (IP 5/min login, user isolation, anti-session-bypass, `429 + Retry-After`, Redis ZSET pipeline).
- `tests/test_custom_ai_integration.py` — **PASS**
- `tests/test_backend_api.py` — **PASS** (offline `drive_sync` mode)
- `tests/test_ai_question_engine_full.py` — **PASS** (offline `drive_sync` mode)
- `tests/test_hr_dashboard_question_engine.py` — **PASS** (offline `drive_sync` mode)
- `tests/test_employee_dashboard_rbac.py` — **PASS**
- `tests/test_attendance_system.py` — **PASS**
- `node tests/test_services.js` — **PASS (9/9)**

### Production Builds (`task-3989`)
- Dashboard (`dashboard/` `npm.cmd run build`) — **PASS** (`42.71s`, entry `index-2NN4hHrI.js 14.41 kB`)
- Desktop (`desktop/` `npm.cmd run build`) — **PASS** (`24.99s`, entry `index-BZPAlPQz.js 263.73 kB`)

### Concurrency Benchmark (`GET /api/companion/profile` ASGI)
| Concurrency | OK | Errors | Avg Latency | p95 Latency | Throughput |
|---:|---:|---:|---:|---:|---:|
| 10 | 10 | 0 | 107.30 ms | 128.66 ms | 77.5 req/s |
| 25 | 25 | 0 | 140.70 ms | 177.54 ms | 136.9 req/s |
| 50 | 50 | 0 | 339.63 ms | 386.80 ms | 124.3 req/s |
| 100 | 100 | 0 | 779.46 ms | 832.66 ms | 109.3 req/s |

*(Note: ASGI API throughput tested up to 100 concurrent clients; upstream `http://54.253.20.59:8000` throughput is protected by `CUSTOM_AI_MAX_CONCURRENCY=6` and `CUSTOM_AI_PER_USER_CONCURRENCY=2`.)*

---

## 9. Deployment Instructions

### Backend on Render (`render.yaml`)
1. Connect the repository in Render using Blueprint (`render.yaml`).
2. Render creates `vcamp-backend` (`rootDir: backend`, `buildCommand: pip install -r requirements.txt`, `startCommand: uvicorn app.main:app --host 0.0.0.0 --port $PORT`, `healthCheckPath: /health/ready`) and PostgreSQL database `vcamp-db`.
3. Set secret/environment variables in Render Dashboard:
   - `CUSTOM_AI_API_KEY` (required secret)
   - `REDIS_URL` (recommended managed Redis connection string for multi-worker/multi-instance rate limiting)
   - `JWT_SECRET` (matching or alongside auto-generated `VCAMP_JWT_SECRET`)
   - `FRONTEND_URL` & `VCAMP_CORS_ORIGINS` set to your live HTTPS dashboard origin.

### Dashboard on Netlify / Hosting Platform
1. Deploy `dashboard/` (`npm run build` — `dashboard/package.json` includes standalone fallback if `../scripts/node-mem-safe.mjs` is outside the root build context).
2. Set `VITE_API_BASE_URL` and `VITE_BACKEND_URL` to `https://<your-render-service>.onrender.com/api`.
3. Ensure the Render backend CORS settings (`FRONTEND_URL` and `VCAMP_CORS_ORIGINS`) include the live HTTPS dashboard URL.

---

## 10. Known Limitations & Rollback Notes

- **Text-Only Custom AI Endpoint:** `http://54.253.20.59:8000` exposes `POST /generate` (`gemma3:1b`) with zero audio/Whisper endpoints; voice transcription uses browser/Electron `SpeechRecognition` (`LocalSpeechCaptureService`) and TTS uses `window.speechSynthesis`.
- **Single-Host AI Upstream Bottleneck:** Concurrency tests (`10`–`100`) benchmarked FastAPI + DB/middleware throughput; live AI inference remains bounded by `CUSTOM_AI_MAX_CONCURRENCY` (`6`) and upstream GPU/CPU capacity on `54.253.20.59:8000`.
- **Desktop Installer Signing:** Unsigned Windows desktop builds require publisher code-signing certificates outside repository source if distributing publicly without SmartScreen warnings.
- **Rollback Procedure:**
  - Application code: revert the feature commit with `git revert <commit-sha>` rather than rewriting `main` history.
  - Database: legacy `"groq"` rows in `companion_profiles` are safe under `"custom"`/`"gemma3:1b"`, and added composite indexes are non-destructive and safe to retain during rollback.
