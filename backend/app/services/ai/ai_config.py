"""Centralized configuration and secret masking for Custom AI inference."""

from dataclasses import dataclass
from ...config import settings


def mask_secret(secret: str) -> str:
    """Redact API keys and tokens before logging or formatting diagnostics."""
    val = (secret or "").strip()
    if not val:
        return "<unset>"
    if len(val) <= 8:
        return "****"
    return f"{val[:3]}***{val[-3:]}"


@dataclass(frozen=True)
class CustomAIConfig:
    provider: str
    base_url: str
    api_key: str
    model: str
    connect_timeout_sec: float
    read_timeout_sec: float
    max_retries: int
    max_concurrency: int
    per_user_concurrency: int = 2
    circuit_failure_threshold: int = 5
    circuit_recovery_seconds: float = 30.0

    @property
    def generate_url(self) -> str:
        return f"{self.base_url.rstrip('/')}/generate"

    @property
    def health_url(self) -> str:
        return f"{self.base_url.rstrip('/')}/health"

    @property
    def root_url(self) -> str:
        return f"{self.base_url.rstrip('/')}/"


def get_custom_ai_config() -> CustomAIConfig:
    resolved_url = (settings.CUSTOM_AI_BASE_URL or settings.GEMMA_API_URL or "http://54.253.20.59:8000").strip().rstrip("/")
    resolved_key = (settings.CUSTOM_AI_API_KEY or settings.GEMMA_API_KEY or "").strip()
    return CustomAIConfig(
        provider=(settings.AI_PROVIDER or "custom").strip().lower(),
        base_url=resolved_url,
        api_key=resolved_key,
        model=(settings.CUSTOM_AI_MODEL or "gemma3:1b").strip() or "gemma3:1b",
        connect_timeout_sec=max(1.0, float(settings.CUSTOM_AI_CONNECT_TIMEOUT)),
        read_timeout_sec=max(5.0, float(settings.CUSTOM_AI_TIMEOUT)),
        max_retries=max(0, min(int(settings.CUSTOM_AI_MAX_RETRIES), 4)),
        max_concurrency=max(1, min(int(settings.CUSTOM_AI_MAX_CONCURRENCY), 32)),
        per_user_concurrency=max(1, min(int(settings.CUSTOM_AI_PER_USER_CONCURRENCY), 8)),
    )
