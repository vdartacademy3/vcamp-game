# Database Setup & Migration Guide (PostgreSQL + Alembic)

## Production Rules
- Production mode (`VCAMP_ENV=production`) explicitly prohibits SQLite and requires a PostgreSQL `DATABASE_URL`.
- `backend/app/config.py` automatically normalizes `postgres://` and `postgresql://` connection strings to `postgresql+psycopg://`.
- Connection pooling is enabled in `backend/app/database.py`:
  - `pool_size=10`, `max_overflow=20`, `pool_timeout=30`, `pool_recycle=1800`, `pool_pre_ping=True`.

## Schema Coverage
Managed tables in `alembic/versions/0001_initial_production_schema.py`:
- Core identity: `employees`, `employee_sessions`, `audit_logs`
- Companion: `companion_profiles`, `companion_models`
- AI Question & Sentiment: `question_categories`, `question_upload_batches`, `question_references`, `employee_conversation_contexts`, `generated_questions`, `conversations`, `messages`, `user_memories`, `sentiment_predictions`, `question_interactions`, `model_evaluations`, `reminders`
- Attendance & OT: `team_schedules`, `employee_team_history`, `employee_devices`, `attendance_sessions`, `attendance_event_logs`, `employee_leave_records`, `attendance_exceptions`, `daily_attendance`, `overtime_policies`, `overtime_records`, `overtime_approvals`, `attendance_audit_logs`

## Running Alembic Migrations on PostgreSQL
```bash
cd backend
export VCAMP_ENV=production
export VCAMP_JWT_SECRET="<48-char-secret>"
export DATABASE_URL="postgresql+psycopg://USER:PASSWORD@HOST:5432/vcamp"
alembic upgrade head
```

## Migrating Existing SQLite Development Data to PostgreSQL
1. Apply the PostgreSQL schema first (`alembic upgrade head`).
2. Run the idempotent transfer script:
```bash
python scripts/migrate_sqlite_to_postgres.py \
  --sqlite backend/vcamp_enterprise.db \
  --postgres "postgresql+psycopg://USER:PASSWORD@HOST:5432/vcamp"
```
This preserves primary keys cleanly in dependency order and resets PostgreSQL serial sequences via `setval(pg_get_serial_sequence(...))`.
