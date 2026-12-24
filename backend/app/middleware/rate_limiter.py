"""
Production-grade distributed sliding-window rate limiter.
Uses Redis ZSET atomic pipelines when REDIS_URL is configured and reachable,
and falls back cleanly to a thread-safe in-memory sliding window for desktop/local runs.
"""

import math
import threading
import time
import uuid
from collections import deque
from dataclasses import dataclass
from typing import Deque, Dict, Optional, Tuple
from fastapi import Request

from ..auth.security import decode_access_token
from ..config import settings
from ..logging_config import logger


@dataclass(frozen=True)
class RateLimitPolicy:
    category: str
    limit: int
    window_seconds: int
    scope: str  # "ip" or "user"


@dataclass(frozen=True)
class RateLimitDecision:
    allowed: bool
    category: str
    limit: int
    remaining: int
    retry_after: int


def extract_client_ip(request: Request) -> str:
    xff = (request.headers.get("X-Forwarded-For") or "").strip()
    if xff:
        first = xff.split(",")[0].strip()
        if first:
            return first[:64]
    x_real = (request.headers.get("X-Real-IP") or "").strip()
    if x_real:
        return x_real[:64]
    return request.client.host if request.client else "unknown"


def extract_verified_user_subject(request: Request) -> Optional[str]:
    """
    Identify an authenticated user solely by verified JWT `sub` (`employee_id`),
    preventing repeated-session rate-limit bypasses across multiple JWTs.
    """
    auth_header = (request.headers.get("Authorization") or "").strip()
    if not auth_header.lower().startswith("bearer "):
        return None
    token = auth_header[7:].strip()
    if not token:
        return None
    payload = decode_access_token(token)
    if not payload or payload.get("sub") is None:
        return None
    return f"user:{payload['sub']}"


def classify_rate_limit(method: str, path: str) -> Optional[RateLimitPolicy]:
    """Map an HTTP method + path to its configured rate-limit policy (or None for preflight/health/docs)."""
    if method == "OPTIONS":
        return None
    norm_path = path.rstrip("/") or "/"
    win = max(1, int(settings.RATE_LIMIT_WINDOW_SECONDS))

    if norm_path in (
        "/",
        "/health",
        "/health/ready",
        "/health/ai",
        "/docs",
        "/redoc",
        "/openapi.json",
        "/docs/oauth2-redirect",
        "/api/docs",
        "/api/redoc",
        "/api/system/health",
    ):
        return None

    if method == "POST" and norm_path == "/api/auth/login":
        return RateLimitPolicy("login", max(1, settings.RATE_LIMIT_LOGIN), win, "ip")
    if method == "POST" and norm_path == "/api/auth/register":
        return RateLimitPolicy("register", max(1, settings.RATE_LIMIT_REGISTER), win, "ip")
    if norm_path == "/api/conversations/chat":
        return RateLimitPolicy("ai_chat", max(1, settings.RATE_LIMIT_AI_CHAT), win, "user")
    if norm_path.startswith("/api/sentiment/analyze"):
        return RateLimitPolicy("sentiment", max(1, settings.RATE_LIMIT_SENTIMENT), win, "user")
    if norm_path in (
        "/api/questions/next",
        "/api/questions/respond",
        "/api/questions/preview-generate",
    ):
        return RateLimitPolicy("questions", max(1, settings.RATE_LIMIT_QUESTIONS), win, "user")
    if "/upload" in norm_path:
        return RateLimitPolicy("uploads", max(1, settings.RATE_LIMIT_UPLOADS), win, "user")
    if norm_path.startswith("/api/audio"):
        return RateLimitPolicy("audio", max(1, settings.RATE_LIMIT_AUDIO), win, "user")
    if norm_path.startswith("/api/"):
        return RateLimitPolicy("general", max(1, settings.RATE_LIMIT_GENERAL), win, "user")
    return None


class DistributedRateLimiter:
    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._buckets: Dict[str, Deque[float]] = {}
        self._redis = None
        self._redis_url_loaded: Optional[str] = None

    def _get_redis(self):
        url = (settings.REDIS_URL or "").strip()
        if not url:
            return None
        if self._redis is not None and self._redis_url_loaded == url:
            return self._redis
        try:
            import redis.asyncio as aioredis

            self._redis = aioredis.from_url(url, encoding="utf-8", decode_responses=True, socket_timeout=1.5)
            self._redis_url_loaded = url
            return self._redis
        except Exception as exc:
            logger.warning("Redis client initialization failed (%s); falling back to memory limiter", type(exc).__name__)
            self._redis = None
            return None

    async def aclose(self) -> None:
        if self._redis is not None:
            try:
                await self._redis.aclose()
            except Exception:
                pass
            self._redis = None

    def reset_for_tests(self) -> None:
        with self._lock:
            self._buckets.clear()

    async def _check_redis(self, key: str, policy: RateLimitPolicy) -> Optional[RateLimitDecision]:
        client = self._get_redis()
        if client is None:
            return None
        now_ms = int(time.time() * 1000)
        win_ms = policy.window_seconds * 1000
        cutoff_ms = now_ms - win_ms
        member = f"{now_ms}:{uuid.uuid4().hex[:8]}"
        try:
            pipe = client.pipeline()
            pipe.zremrangebyscore(key, "-inf", cutoff_ms)
            pipe.zcard(key)
            pipe.zadd(key, {member: now_ms})
            pipe.pexpire(key, win_ms + 1000)
            results = await pipe.execute()
            current_count = int(results[1])
            if current_count >= policy.limit:
                # Undo optimistic zadd so rejected bursts do not penalize window recovery
                await client.zrem(key, member)
                oldest = await client.zrange(key, 0, 0, withscores=True)
                retry_after = policy.window_seconds
                if oldest:
                    oldest_ms = int(oldest[0][1])
                    retry_after = max(1, math.ceil((oldest_ms + win_ms - now_ms) / 1000.0))
                return RateLimitDecision(
                    allowed=False,
                    category=policy.category,
                    limit=policy.limit,
                    remaining=0,
                    retry_after=retry_after,
                )
            return RateLimitDecision(
                allowed=True,
                category=policy.category,
                limit=policy.limit,
                remaining=max(0, policy.limit - (current_count + 1)),
                retry_after=0,
            )
        except Exception as exc:
            logger.warning("Redis rate limiter unavailable (%s); using local window fallback", type(exc).__name__)
            return None

    def _check_memory(self, key: str, policy: RateLimitPolicy) -> RateLimitDecision:
        now = time.monotonic()
        cutoff = now - policy.window_seconds
        with self._lock:
            dq = self._buckets.setdefault(key, deque())
            while dq and dq[0] <= cutoff:
                dq.popleft()
            if len(dq) >= policy.limit:
                retry_after = max(1, math.ceil(policy.window_seconds - (now - dq[0])))
                return RateLimitDecision(
                    allowed=False,
                    category=policy.category,
                    limit=policy.limit,
                    remaining=0,
                    retry_after=retry_after,
                )
            dq.append(now)
            remaining = max(0, policy.limit - len(dq))
            return RateLimitDecision(
                allowed=True,
                category=policy.category,
                limit=policy.limit,
                remaining=remaining,
                retry_after=0,
            )

    async def check_request(self, request: Request) -> Optional[RateLimitDecision]:
        if not settings.RATE_LIMIT_ENABLED:
            return None
        policy = classify_rate_limit(request.method.upper(), request.url.path)
        if policy is None:
            return None

        subject: Optional[str] = None
        if policy.scope == "user":
            subject = extract_verified_user_subject(request)
        if subject is None:
            subject = f"ip:{extract_client_ip(request)}"

        bucket_key = f"vcamp:rl:{policy.category}:{subject}"
        redis_decision = await self._check_redis(bucket_key, policy)
        if redis_decision is not None:
            return redis_decision
        return self._check_memory(bucket_key, policy)

    async def backend_status(self) -> Dict[str, object]:
        """Report distributed rate-limiter backend health without exposing credentials."""
        url = (settings.REDIS_URL or "").strip()
        if not settings.RATE_LIMIT_ENABLED:
            return {"enabled": False, "mode": "disabled", "redis_configured": bool(url), "redis_connected": False}
        if not url:
            return {"enabled": True, "mode": "memory", "redis_configured": False, "redis_connected": False}
        client = self._get_redis()
        if client is None:
            return {"enabled": True, "mode": "memory_fallback", "redis_configured": True, "redis_connected": False}
        try:
            await client.ping()
            return {"enabled": True, "mode": "redis", "redis_configured": True, "redis_connected": True}
        except Exception:
            return {"enabled": True, "mode": "memory_fallback", "redis_configured": True, "redis_connected": False}


rate_limiter = DistributedRateLimiter()
