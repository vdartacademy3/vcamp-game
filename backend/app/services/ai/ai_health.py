"""Health check helper for the external Custom AI model server."""

import time
from typing import Any, Dict
import httpx
from .ai_config import get_custom_ai_config
from .custom_model_client import custom_model_client


async def check_custom_ai_health(timeout_sec: float = 4.0) -> Dict[str, Any]:
    cfg = get_custom_ai_config()
    configured = bool(cfg.base_url and cfg.api_key)
    info: Dict[str, Any] = {
        "provider": cfg.provider,
        "model": cfg.model,
        "configured": configured,
        "circuit_state": custom_model_client.circuit_state(),
        "reachable": False,
        "status": "unconfigured" if not configured else "unavailable",
        "latency_ms": None,
    }
    if not cfg.base_url:
        return info

    start = time.monotonic()
    try:
        async with httpx.AsyncClient(timeout=timeout_sec) as client:
            res = await client.get(cfg.health_url)
            latency_ms = round((time.monotonic() - start) * 1000.0, 1)
            info["latency_ms"] = latency_ms
            if res.status_code == 200:
                body = res.json()
                info["reachable"] = True
                info["status"] = str(body.get("status") or "healthy") if configured else "missing_api_key"
                return info
            info["status"] = f"http_{res.status_code}"
    except Exception:
        info["latency_ms"] = round((time.monotonic() - start) * 1000.0, 1)
        info["status"] = "unreachable"
    return info
