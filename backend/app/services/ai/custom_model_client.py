"""Pooled async HTTP client for the hosted VDart Gemma Custom AI API."""

import asyncio
import time
from typing import Dict, Optional
import httpx
from ...logging_config import logger
from .ai_config import CustomAIConfig, get_custom_ai_config, mask_secret
from .ai_exceptions import (
    AIAuthenticationError,
    AICircuitOpenError,
    AIConfigurationError,
    AIMalformedResponseError,
    AIRateLimitedError,
    AITimeoutError,
    AIUnavailableError,
)
from .ai_response_parser import (
    CustomGenerateRequestSchema,
    CustomGenerateResult,
    extract_generated_text,
)


class CustomModelClient:
    """
    Async client for `POST /generate` with `x-api-key` authentication,
    connection pooling, retries with exponential backoff, concurrency semaphore,
    and circuit breaker protection.
    """

    def __init__(self) -> None:
        self._client: Optional[httpx.AsyncClient] = None
        self._client_loop: Optional[asyncio.AbstractEventLoop] = None
        self._semaphore: Optional[asyncio.Semaphore] = None
        self._semaphore_loop: Optional[asyncio.AbstractEventLoop] = None
        self._semaphore_limit: int = 0
        self._active_per_user: Dict[str, int] = {}
        self._failure_count: int = 0
        self._circuit_open_until: float = 0.0

    def _get_client(self, cfg: CustomAIConfig) -> httpx.AsyncClient:
        loop = asyncio.get_running_loop()
        # Recreate pooled client only when created internally and bound to a different/closed event loop
        if (
            self._client is None
            or self._client.is_closed
            or (self._client_loop is not None and self._client_loop is not loop)
        ):
            timeout = httpx.Timeout(
                timeout=cfg.read_timeout_sec,
                connect=cfg.connect_timeout_sec,
                read=cfg.read_timeout_sec,
                write=15.0,
                pool=10.0,
            )
            limits = httpx.Limits(max_keepalive_connections=20, max_connections=50)
            self._client = httpx.AsyncClient(timeout=timeout, limits=limits)
            self._client_loop = loop
        return self._client

    def _get_semaphore(self, limit: int) -> asyncio.Semaphore:
        loop = asyncio.get_running_loop()
        if (
            self._semaphore is None
            or self._semaphore_limit != limit
            or self._semaphore_loop is not loop
        ):
            self._semaphore = asyncio.Semaphore(limit)
            self._semaphore_limit = limit
            self._semaphore_loop = loop
        return self._semaphore

    def is_circuit_open(self) -> bool:
        return time.monotonic() < self._circuit_open_until

    def circuit_state(self) -> str:
        return "open" if self.is_circuit_open() else "closed"

    def _record_success(self) -> None:
        self._failure_count = 0
        self._circuit_open_until = 0.0

    def _record_failure(self, cfg: CustomAIConfig) -> None:
        self._failure_count += 1
        if self._failure_count >= cfg.circuit_failure_threshold:
            self._circuit_open_until = time.monotonic() + cfg.circuit_recovery_seconds
            logger.warning(
                "Custom AI circuit breaker opened for %.0fs after %d consecutive failures",
                cfg.circuit_recovery_seconds,
                self._failure_count,
            )

    def reset_state_for_tests(self) -> None:
        self._failure_count = 0
        self._circuit_open_until = 0.0
        self._active_per_user.clear()
        self._client_loop = None
        self._semaphore_loop = None

    async def aclose(self) -> None:
        if self._client is not None and not self._client.is_closed:
            if self._client_loop is None or not self._client_loop.is_closed():
                try:
                    await self._client.aclose()
                except RuntimeError:
                    pass
        self._client = None
        self._client_loop = None

    async def generate(
        self,
        prompt: str,
        model: Optional[str] = None,
        config_override: Optional[CustomAIConfig] = None,
        user_key: Optional[str] = None,
    ) -> CustomGenerateResult:
        cfg = config_override or get_custom_ai_config()
        if not cfg.base_url:
            raise AIConfigurationError("CUSTOM_AI_BASE_URL is not configured")
        if not cfg.api_key:
            raise AIConfigurationError("CUSTOM_AI_API_KEY is not configured")

        if self.is_circuit_open():
            raise AICircuitOpenError()

        if user_key:
            current_active = self._active_per_user.get(user_key, 0)
            if current_active >= cfg.per_user_concurrency:
                raise AIRateLimitedError(
                    message="Too many simultaneous AI requests for this user; please retry shortly.",
                    retry_after=5,
                )
            self._active_per_user[user_key] = current_active + 1

        try:
            req_payload = CustomGenerateRequestSchema(
                prompt=prompt,
                model=(model or cfg.model or "gemma3:1b").strip() or "gemma3:1b",
            )
            headers = {
                "Content-Type": "application/json",
                "Accept": "application/json",
                "x-api-key": cfg.api_key,
            }

            client = self._get_client(cfg)
            semaphore = self._get_semaphore(cfg.max_concurrency)

            last_exc: Optional[Exception] = None
            for attempt in range(cfg.max_retries + 1):
                start_ts = time.monotonic()
                try:
                    async with semaphore:
                        res = await client.post(
                            cfg.generate_url,
                            headers=headers,
                            json=req_payload.model_dump(),
                        )
                    latency_ms = round((time.monotonic() - start_ts) * 1000.0, 1)
                    logger.info(
                        "custom_ai_request status=%s model=%s attempt=%s prompt_chars=%s key=%s duration_ms=%s",
                        res.status_code,
                        req_payload.model,
                        attempt + 1,
                        len(req_payload.prompt),
                        mask_secret(cfg.api_key),
                        latency_ms,
                    )

                    if res.status_code in (401, 403):
                        raise AIAuthenticationError("Custom AI server rejected x-api-key")
                    if res.status_code == 422:
                        raise AIMalformedResponseError("Custom AI server rejected request payload (422)")
                    if res.status_code == 429:
                        retry_after = int(res.headers.get("Retry-After", "10") or "10")
                        raise AIRateLimitedError(retry_after=retry_after)
                    if res.status_code >= 500:
                        raise AIUnavailableError(f"Custom AI server HTTP {res.status_code}")
                    if res.status_code != 200:
                        raise AIUnavailableError(f"Unexpected Custom AI status HTTP {res.status_code}")

                    try:
                        raw_body = res.json()
                    except Exception as exc:
                        raise AIMalformedResponseError(f"Invalid JSON from Custom AI server: {type(exc).__name__}") from exc

                    parsed = extract_generated_text(raw_body, expected_model=req_payload.model)
                    logger.info(
                        "custom_ai_telemetry model=%s prompt_tokens=%s completion_tokens=%s server_duration_ms=%s",
                        parsed.model,
                        parsed.prompt_tokens,
                        parsed.completion_tokens,
                        parsed.total_duration_ms,
                    )
                    self._record_success()
                    return parsed

                except (AIAuthenticationError, AIMalformedResponseError):
                    raise
                except httpx.TimeoutException as exc:
                    last_exc = AITimeoutError(f"Custom AI timeout after {cfg.read_timeout_sec:.0f}s")
                    logger.warning("Custom AI timeout on attempt %d: %s", attempt + 1, type(exc).__name__)
                except (httpx.HTTPError, AIUnavailableError, AIRateLimitedError) as exc:
                    last_exc = exc if isinstance(exc, AIUnavailableError) else AIUnavailableError(type(exc).__name__)
                    logger.warning("Custom AI transient failure on attempt %d: %s", attempt + 1, type(exc).__name__)
                except Exception as exc:
                    last_exc = exc
                    logger.warning("Custom AI error on attempt %d: %s", attempt + 1, type(exc).__name__)

                if attempt < cfg.max_retries:
                    backoff = min(4.0, 0.5 * (2**attempt))
                    await asyncio.sleep(backoff)

            self._record_failure(cfg)
            if last_exc is not None:
                raise last_exc
            raise AIUnavailableError()
        finally:
            if user_key:
                rem = max(0, self._active_per_user.get(user_key, 1) - 1)
                if rem == 0:
                    self._active_per_user.pop(user_key, None)
                else:
                    self._active_per_user[user_key] = rem


custom_model_client = CustomModelClient()
