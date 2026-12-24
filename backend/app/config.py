import os
import secrets
import sys
import tempfile
from pathlib import Path
from pydantic import BaseModel

BASE_DIR = Path(getattr(sys, "_MEIPASS", Path(__file__).resolve().parent.parent))


def _load_dotenv() -> None:
    """Populate os.environ from .env in non-frozen source mode without overriding explicit env vars."""
    if getattr(sys, "frozen", False):
        return
    for candidate in (BASE_DIR / ".env", BASE_DIR.parent / ".env"):
        if not candidate.exists():
            continue
        try:
            for raw_line in candidate.read_text(encoding="utf-8").splitlines():
                line = raw_line.strip()
                if not line or line.startswith("#") or "=" not in line:
                    continue
                key, val = line.split("=", 1)
                key = key.strip()
                val = val.strip().strip('"').strip("'")
                if key:
                    os.environ.setdefault(key, val)
        except OSError:
            pass


_load_dotenv()


def _resolve_data_dir() -> Path:
    env_dir = os.getenv("VCAMP_DATA_DIR", "").strip()
    if env_dir:
        candidate = Path(env_dir)
        try:
            candidate.mkdir(parents=True, exist_ok=True)
            return candidate
        except OSError:
            fallback = Path(tempfile.gettempdir()) / "vcamp_data"
            fallback.mkdir(parents=True, exist_ok=True)
            return fallback
    is_frozen = bool(getattr(sys, "frozen", False))
    if os.name == "nt" and os.getenv("VCAMP_DESKTOP_PORTABLE", "") != "1":
        appdata = os.getenv("APPDATA")
        if appdata and (is_frozen or os.getenv("VCAMP_USE_LOCAL_DEV_DB", "1") != "1"):
            return Path(appdata) / "VDart Companion" / "data"
    return Path.home() / ".vcamp_data" if is_frozen else BASE_DIR


DATA_DIR = _resolve_data_dir()
try:
    DATA_DIR.mkdir(parents=True, exist_ok=True)
except OSError:
    DATA_DIR = Path(tempfile.gettempdir()) / "vcamp_data"
    DATA_DIR.mkdir(parents=True, exist_ok=True)

for _subdir in (DATA_DIR / "logs", DATA_DIR / "backups", DATA_DIR / "uploads" / "companion_models"):
    _subdir.mkdir(parents=True, exist_ok=True)


def _resolved_runtime_env() -> str:
    return (os.getenv("VCAMP_ENV") or os.getenv("ENVIRONMENT") or "development").strip().lower()


def _load_or_create_jwt_secret() -> str:
    env_secret = os.getenv("VCAMP_JWT_SECRET", "").strip()
    if env_secret:
        return env_secret
    secret_file = DATA_DIR / ".vcamp_jwt_secret"
    if secret_file.exists():
        stored = secret_file.read_text(encoding="utf-8").strip()
        if len(stored) >= 32:
            return stored
    generated = secrets.token_urlsafe(48)
    try:
        secret_file.write_text(generated, encoding="utf-8")
    except OSError:
        pass
    return generated


def _normalize_database_url(raw_url: str) -> str:
    url = (raw_url or "").strip()
    if url.startswith("postgres://"):
        return "postgresql+psycopg://" + url[len("postgres://") :]
    if url.startswith("postgresql://") and "+psycopg" not in url and "+asyncpg" not in url:
        return "postgresql+psycopg://" + url[len("postgresql://") :]
    return url


def _resolve_cors_origins(env: str) -> list[str]:
    default_origins = (
        "http://localhost:1420,http://127.0.0.1:1420,http://localhost:5173,http://127.0.0.1:5173,http://localhost:3000,https://vdart-comp-five.vercel.app,app://vcamp,tauri://localhost,http://tauri.localhost,https://tauri.localhost"
        if env != "production"
        else "https://vdart-comp-five.vercel.app,app://vcamp,tauri://localhost,https://tauri.localhost"
    )
    origins = [
        o.strip().rstrip("/")
        for o in os.getenv("VCAMP_CORS_ORIGINS", default_origins).split(",")
        if o.strip()
    ]
    for required in ("https://vdart-comp-five.vercel.app", os.getenv("FRONTEND_URL", "").strip().rstrip("/")):
        if required and required not in origins:
            origins.append(required)
    return origins


class Settings(BaseModel):
    PROJECT_NAME: str = "VDart Companion (VCamp)"
    VERSION: str = "3.0.0"
    API_V1_STR: str = "/api"

    # Environment & Deployment Mode
    ENVIRONMENT: str = _resolved_runtime_env()
    DESKTOP_MODE: bool = (
        os.getenv("VCAMP_DESKTOP_MODE", "0") == "1"
        or _resolved_runtime_env() == "desktop"
        or bool(getattr(sys, "frozen", False))
    )
    DEBUG: bool = os.getenv("VCAMP_DEBUG", "0") == "1"
    EXPOSE_DOCS: bool = os.getenv("VCAMP_EXPOSE_DOCS", "1").strip().lower() not in ("0", "false", "no")

    # Paths
    DATA_DIR: Path = DATA_DIR
    LOG_DIR: Path = DATA_DIR / "logs"
    BACKUP_DIR: Path = DATA_DIR / "backups"
    UPLOAD_DIR: Path = DATA_DIR / "uploads" / "companion_models"
    OBJECT_STORAGE_PUBLIC_BASE_URL: str = os.getenv("OBJECT_STORAGE_PUBLIC_BASE_URL", "").strip().rstrip("/")
    MAX_UPLOAD_SIZE_BYTES: int = 50 * 1024 * 1024  # 50MB

    # Security & JWT (never hardcoded in source)
    JWT_SECRET_KEY: str = os.getenv("JWT_SECRET", "").strip() or _load_or_create_jwt_secret()
    JWT_ALGORITHM: str = "HS256"
    ACCESS_TOKEN_EXPIRE_MINUTES: int = 60 * 24  # 24 hours

    # Database (Neon/managed PostgreSQL required in production; SQLite permitted only in development/tests)
    DATABASE_URL: str = _normalize_database_url(
        os.getenv(
            "DATABASE_URL",
            f"sqlite:///{(DATA_DIR / 'vcamp_enterprise.db').as_posix()}",
        )
    )

    # Self-Hosted Gemma AI Model Server Configuration (never hardcode keys)
    AI_PROVIDER: str = (
        "offline"
        if os.getenv("AI_PROVIDER", os.getenv("VCAMP_AI_PROVIDER", "custom")).strip().lower() == "offline"
        else "custom"
    )
    GEMMA_API_URL: str = (
        os.getenv("GEMMA_API_URL") or os.getenv("CUSTOM_AI_BASE_URL") or "http://54.253.20.59:8000"
    ).strip().rstrip("/")
    GEMMA_API_KEY: str = (os.getenv("GEMMA_API_KEY") or os.getenv("CUSTOM_AI_API_KEY") or "").strip()
    CUSTOM_AI_BASE_URL: str = GEMMA_API_URL
    CUSTOM_AI_API_KEY: str = GEMMA_API_KEY
    CUSTOM_AI_MODEL: str = os.getenv("CUSTOM_AI_MODEL", "gemma3:1b").strip()
    CUSTOM_AI_CONNECT_TIMEOUT: float = float(os.getenv("CUSTOM_AI_CONNECT_TIMEOUT", "10"))
    CUSTOM_AI_TIMEOUT: float = float(os.getenv("CUSTOM_AI_TIMEOUT", "60"))
    CUSTOM_AI_MAX_RETRIES: int = int(os.getenv("CUSTOM_AI_MAX_RETRIES", "2"))
    CUSTOM_AI_MAX_CONCURRENCY: int = int(os.getenv("CUSTOM_AI_MAX_CONCURRENCY", "6"))
    CUSTOM_AI_PER_USER_CONCURRENCY: int = int(os.getenv("CUSTOM_AI_PER_USER_CONCURRENCY", "2"))
    # Legacy optional STT model label retained strictly for diagnostics
    STT_MODE: str = os.getenv("VCAMP_STT_MODE", "web_speech").strip().lower()

    # Distributed Rate Limiting & Request Protection
    REDIS_URL: str = os.getenv("REDIS_URL", "").strip()
    RATE_LIMIT_ENABLED: bool = os.getenv("VCAMP_RATE_LIMIT_ENABLED", "1") != "0"
    RATE_LIMIT_WINDOW_SECONDS: int = int(os.getenv("RATE_LIMIT_WINDOW_SECONDS", "60"))
    RATE_LIMIT_LOGIN: int = int(os.getenv("RATE_LIMIT_LOGIN", "5"))
    RATE_LIMIT_REGISTER: int = int(os.getenv("RATE_LIMIT_REGISTER", "5"))
    RATE_LIMIT_AI_CHAT: int = int(os.getenv("RATE_LIMIT_AI_CHAT", "20"))
    RATE_LIMIT_SENTIMENT: int = int(os.getenv("RATE_LIMIT_SENTIMENT", "15"))
    RATE_LIMIT_QUESTIONS: int = int(os.getenv("RATE_LIMIT_QUESTIONS", "10"))
    RATE_LIMIT_AUDIO: int = int(os.getenv("RATE_LIMIT_AUDIO", "10"))
    RATE_LIMIT_UPLOADS: int = int(os.getenv("RATE_LIMIT_UPLOADS", "10"))
    RATE_LIMIT_GENERAL: int = int(os.getenv("RATE_LIMIT_GENERAL", "60"))
    MAX_REQUEST_BODY_BYTES: int = int(os.getenv("VCAMP_MAX_REQUEST_BODY_BYTES", str(2 * 1024 * 1024)))

    # Sentiment & Privacy Guardrails
    SENTIMENT_CONFIDENCE_THRESHOLD: float = 0.55
    SENTIMENT_MODEL_VERSION: str = "vcamp-multilingual-v3.0"
    HR_MIN_AGGREGATION_THRESHOLD: int = int(os.getenv("VCAMP_HR_MIN_GROUP_SIZE", "3"))

    # Demo Seeding (enabled for demo login; set VCAMP_ENABLE_DEMO_ACCOUNTS=0 to disable in hardened prod)
    ENABLE_DEMO_ACCOUNTS: bool = os.getenv("VCAMP_ENABLE_DEMO_ACCOUNTS", "1").strip().lower() not in ("0", "false", "no")

    # Explicit CORS Origins (env-configurable, no wildcard when credentials are enabled)
    CORS_ORIGINS: list[str] = _resolve_cors_origins(_resolved_runtime_env())


settings = Settings()
if settings.ENVIRONMENT == "production" and not settings.DESKTOP_MODE:
    if settings.DATABASE_URL.startswith("sqlite"):
        raise RuntimeError(
            "PostgreSQL DATABASE_URL is required when VCAMP_ENV=production. SQLite is not allowed in production."
        )
    if len(settings.JWT_SECRET_KEY) < 32 or "CHANGE_ME" in settings.JWT_SECRET_KEY:
        raise RuntimeError(
            "Production requires a strong VCAMP_JWT_SECRET / JWT_SECRET (>= 32 characters)."
        )
settings.LOG_DIR.mkdir(parents=True, exist_ok=True)
settings.BACKUP_DIR.mkdir(parents=True, exist_ok=True)
settings.UPLOAD_DIR.mkdir(parents=True, exist_ok=True)
