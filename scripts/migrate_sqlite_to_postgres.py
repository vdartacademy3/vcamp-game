"""
Safe data migration utility from development SQLite database to production PostgreSQL.

Usage:
  python scripts/migrate_sqlite_to_postgres.py --sqlite backend/vcamp_enterprise.db --postgres postgresql+psycopg://user:pass@host:5432/vcamp
"""
import argparse
import sys
from pathlib import Path

from sqlalchemy import create_engine, inspect, select, text
from sqlalchemy.orm import Session

BACKEND_DIR = Path(__file__).resolve().parent.parent / "backend"
sys.path.insert(0, str(BACKEND_DIR))

from app.config import _normalize_database_url  # noqa: E402
from app.database import Base  # noqa: E402
import app.models  # noqa: F401, E402

TABLE_ORDER = [
    "employees",
    "employee_sessions",
    "audit_logs",
    "companion_profiles",
    "companion_model_assets",
    "question_categories",
    "question_upload_batches",
    "question_references",
    "employee_conversation_contexts",
    "generated_questions",
    "conversations",
    "messages",
    "user_memories",
    "sentiment_predictions",
    "question_interactions",
    "model_evaluation_records",
    "reminders",
    "team_schedules",
    "employee_team_history",
    "employee_devices",
    "attendance_sessions",
    "attendance_event_logs",
    "employee_leave_records",
    "attendance_exceptions",
    "daily_attendance",
    "overtime_policies",
    "overtime_records",
    "overtime_approvals",
    "attendance_audit_logs",
]


def migrate_data(sqlite_path: str, pg_url: str) -> None:
    src_engine = create_engine(f"sqlite:///{Path(sqlite_path).resolve().as_posix()}")
    dst_engine = create_engine(_normalize_database_url(pg_url))

    src_inspector = inspect(src_engine)
    dst_inspector = inspect(dst_engine)
    src_tables = set(src_inspector.get_table_names())
    dst_tables = set(dst_inspector.get_table_names())

    with Session(src_engine) as src_db, Session(dst_engine) as dst_db:
        for table_name in TABLE_ORDER:
            if table_name not in src_tables or table_name not in dst_tables:
                continue
            table_obj = Base.metadata.tables.get(table_name)
            if table_obj is None:
                continue
            existing_count = dst_db.execute(text(f"SELECT COUNT(*) FROM {table_name}")).scalar() or 0
            if existing_count > 0:
                print(f"Skipping {table_name}: destination already has {existing_count} rows.")
                continue

            rows = src_db.execute(select(table_obj)).mappings().all()
            if not rows:
                continue
            dst_db.execute(table_obj.insert(), [dict(r) for r in rows])
            dst_db.commit()
            print(f"Migrated {len(rows)} rows into {table_name}.")

            if "id" in table_obj.c and dst_engine.dialect.name == "postgresql":
                dst_db.execute(
                    text(
                        f"SELECT setval(pg_get_serial_sequence('{table_name}', 'id'), COALESCE((SELECT MAX(id) FROM {table_name}), 1), true)"
                    )
                )
                dst_db.commit()


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="Migrate VCamp SQLite data into PostgreSQL safely")
    parser.add_argument("--sqlite", required=True, help="Path to source SQLite .db file")
    parser.add_argument("--postgres", required=True, help="Destination PostgreSQL URL")
    args = parser.parse_args()
    migrate_data(args.sqlite, args.postgres)
    print("SQLite -> PostgreSQL migration completed successfully.")
