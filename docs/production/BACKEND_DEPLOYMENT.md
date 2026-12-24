# Backend Deployment Guide (FastAPI on Render)

## Runtime Requirements
- Python 3.11+
- Dependencies listed in `backend/requirements.txt`
- Persistent PostgreSQL 16 database

## Render Service Settings (`render.yaml`)
- **Root Directory**: `backend`
- **Build Command**: `pip install -r requirements.txt`
- **Pre-Deploy Command**: `alembic upgrade head`
- **Start Command**: `uvicorn app.main:app --host 0.0.0.0 --port $PORT --workers 2`
- **Health Check Path**: `/api/system/health`

*(For multi-worker VPS deployments behind Nginx/Caddy, run `gunicorn app.main:app -k uvicorn.workers.UvicornWorker -w 2 --bind 127.0.0.1:8000`.)*

## Production Guards Verified on Startup
- Rejects startup if `VCAMP_ENV=production` and `DATABASE_URL` uses SQLite.
- Rejects startup if `VCAMP_JWT_SECRET`/`JWT_SECRET` is under 32 characters or matches template placeholders.
- Disables `/api/docs` and `/api/redoc` automatically unless `VCAMP_DEBUG=1`.
- Seeds default question categories, default team schedules, and the global default `OvertimePolicy` idempotently.

## Verification
```bash
curl -fsS https://api.example.com/api/system/health
```
Expected HTTP `200` with `"status": "healthy"`, `"database": "connected"`, and `"db_dialect": "postgresql"`.
