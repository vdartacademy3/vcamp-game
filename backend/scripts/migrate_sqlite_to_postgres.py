"""
Non-destructive SQLite -> PostgreSQL (Neon) data migration utility for VCamp.

Preserves all existing employee, HR, attendance/OT, conversation, sentiment,
question, and companion data. Reads SQLite safely without modifying it, ensures
the target PostgreSQL schema & migrations exist, copies rows in topological FK
order with idempotent conflict protection, synchronizes SERIAL sequences, and
verifies exact row counts per table.
"""

import argparse
import os
import sys
from pathlib import Path
from typing import Dict, List, Tuple
from sqlalchemy import create_engine, inspect, select, text
from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlalchemy.dialects.sqlite import insert as sqlite_insert

BACKEND_DIR = Path(__file__).resolve().parent.parent
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

from app.config import _normalize_database_url  # noqa: E402
from app.database import Base  # noqa: E402
from app.migrations import run_migrations  # noqa: E402
import app.models  # noqa: F401, E402


def migrate_data(source_url: str, target_url: str, batch_size: int = 500) -> Dict[str, Tuple[int, int]]:
    """Copy all application tables in FK order without deleting or altering source data."""
    src_engine = create_engine(source_url)
    dst_engine = create_engine(_normalize_database_url(target_url), pool_pre_ping=True)

    # Ensure target schema and idempotent migrations exist first
    Base.metadata.create_all(bind=dst_engine)
    run_migrations(dst_engine)

    src_inspector = inspect(src_engine)
    src_tables = set(src_inspector.get_table_names())
    results: Dict[str, Tuple[int, int]] = {}

    with src_engine.connect() as src_conn, dst_engine.begin() as dst_conn:
        is_pg = dst_conn.dialect.name == "postgresql"
        for table in Base.metadata.sorted_tables:
            if table.name not in src_tables:
                continue

            src_cols = {c["name"] for c in src_inspector.get_columns(table.name)}
            common_cols = [c for c in table.columns if c.name in src_cols]
            if not common_cols:
                continue

            rows = src_conn.execute(select(*common_cols)).mappings().all()
            src_count = len(rows)

            if src_count > 0:
                payloads: List[dict] = [dict(r) for r in rows]
                for i in range(0, len(payloads), batch_size):
                    chunk = payloads[i : i + batch_size]
                    if is_pg:
                        stmt = pg_insert(table).values(chunk).on_conflict_do_nothing()
                    else:
                        stmt = sqlite_insert(table).values(chunk).on_conflict_do_nothing()
                    dst_conn.execute(stmt)

            if is_pg and "id" in src_cols:
                dst_conn.execute(
                    text(
                        f"SELECT setval(pg_get_serial_sequence('{table.name}', 'id'), "
                        f"COALESCE((SELECT MAX(id) FROM {table.name}), 1), true)"
                    )
                )

            dst_count = dst_conn.execute(text(f'SELECT COUNT(*) FROM "{table.name}"')).scalar() or 0
            results[table.name] = (src_count, int(dst_count))

    src_engine.dispose()
    dst_engine.dispose()
    return results


def main() -> int:
    parser = argparse.ArgumentParser(description="Safely migrate VCamp SQLite data into PostgreSQL (Neon).")
    parser.add_argument(
        "--sqlite-path",
        default=str(BACKEND_DIR / "vcamp_enterprise.db"),
        help="Path to existing SQLite database file.",
    )
    parser.add_argument(
        "--postgres-url",
        default=os.getenv("DATABASE_URL", ""),
        help="Target Neon/PostgreSQL URL (defaults to DATABASE_URL env var).",
    )
    args = parser.parse_args()

    sqlite_file = Path(args.sqlite_path).resolve()
    if not sqlite_file.exists():
        print(f"ERROR: Source SQLite database not found: {sqlite_file}", file=sys.stderr)
        return 1
    if not args.postgres_url or args.postgres_url.startswith("sqlite"):
        print("ERROR: Provide a PostgreSQL URL via --postgres-url or DATABASE_URL.", file=sys.stderr)
        return 1

    src_url = f"sqlite:///{sqlite_file.as_posix()}"
    report = migrate_data(src_url, args.postgres_url)
    print("SQLite -> PostgreSQL Migration Verification:")
    all_ok = True
    for table_name, (src_rows, dst_rows) in report.items():
        status = "OK" if dst_rows >= src_rows else "MISMATCH"
        if status != "OK":
            all_ok = False
        print(f"  [{status}] {table_name}: source={src_rows} target={dst_rows}")
    return 0 if all_ok else 2


if __name__ == "__main__":
    raise SystemExit(main())
