from sqlalchemy import create_engine, event
from sqlalchemy.orm import declarative_base, sessionmaker
from .config import settings

# SQLite connection args for multi-threaded async/sync compatibility
is_sqlite = settings.DATABASE_URL.startswith("sqlite")
if is_sqlite:
    engine = create_engine(
        settings.DATABASE_URL,
        connect_args={"check_same_thread": False, "timeout": 15},
        pool_size=30,
        max_overflow=80,
        pool_timeout=30,
        pool_pre_ping=True,
        echo=False,
    )
else:
    # Production PostgreSQL (e.g. Neon PostgreSQL) with connection pooling & keepalive recycling
    engine = create_engine(
        settings.DATABASE_URL,
        connect_args={"connect_timeout": 10},
        pool_size=25,
        max_overflow=50,
        pool_timeout=30,
        pool_recycle=300,
        pool_pre_ping=True,
        echo=False,
    )

if is_sqlite:
    @event.listens_for(engine, "connect")
    def _configure_sqlite_pragmas(dbapi_conn, _connection_record):
        cursor = dbapi_conn.cursor()
        cursor.execute("PRAGMA journal_mode=WAL")
        cursor.execute("PRAGMA synchronous=NORMAL")
        cursor.execute("PRAGMA busy_timeout=5000")
        cursor.execute("PRAGMA foreign_keys=ON")
        cursor.close()

SessionLocal = sessionmaker(autocommit=False, autoflush=False, bind=engine)

Base = declarative_base()

def get_db():
    db = SessionLocal()
    try:
        yield db
    finally:
        db.close()
