# Environment Configuration Reference

Copy `.env.example` to `.env` for local or server setup. Never commit `.env` files containing real credentials.

| Variable | Scope | Purpose | Production Requirement |
|---|---|---|---|
| `VCAMP_ENV` | Backend | `development` or `production` | Set to `production` |
| `VCAMP_DEBUG` | Backend | Enables `/api/docs` when `1` | Set to `0` in production |
| `VCAMP_ENABLE_DEMO_ACCOUNTS` | Backend | Seeds demo accounts when `1` | Must be `0` in production |
| `DATABASE_URL` | Backend | SQLAlchemy DB connection string | PostgreSQL (`postgresql+psycopg://...`); SQLite rejected in production |
| `VCAMP_JWT_SECRET` / `JWT_SECRET` | Backend | HS256 JWT signing secret | Required >= 48 random chars |
| `FRONTEND_URL` | Backend | Public HTTPS dashboard URL added to CORS | `https://app.example.com` |
| `VCAMP_CORS_ORIGINS` | Backend | Comma-separated allowed CORS origins | Explicit HTTPS + `tauri://localhost,https://tauri.localhost` |
| `VCAMP_DATA_DIR` | Backend | Logs, backups, companion 3D asset storage | Persistent server volume |
| `VCAMP_AI_PROVIDER` | Backend | `groq`, `openai_compatible`, or `offline` | Server-side only |
| `GROQ_API_KEY` | Backend | Server-side AI chat & transcription key | Server secret only (never bundled in frontend) |
| `VITE_API_BASE_URL` | Dashboard / Desktop | Public HTTPS API base URL ending in `/api` | Required during production builds |
| `VCAMP_API_BASE_URL` | Desktop Build Script | Passed into Windows installer builds | Must be HTTPS domain (never `localhost`) |
