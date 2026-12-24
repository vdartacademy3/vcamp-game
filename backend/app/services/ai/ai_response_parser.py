"""Schema validation and safe parsing for Custom Gemma AI API responses."""

import json
import re
from typing import Any, Dict, Optional
from pydantic import BaseModel, Field, ValidationError
from .ai_exceptions import AIEmptyResponseError, AIMalformedResponseError

_TEXT_KEYS = (
    "response",
    "generated_text",
    "text",
    "output",
    "content",
    "reply",
    "result",
    "answer",
)


class CustomGenerateRequestSchema(BaseModel):
    prompt: str = Field(..., min_length=1, max_length=16000)
    model: str = Field(default="gemma3:1b", min_length=1, max_length=120)


class CustomGenerateResult(BaseModel):
    text: str
    model: str
    raw_keys: list[str] = []
    prompt_tokens: Optional[int] = None
    completion_tokens: Optional[int] = None
    total_duration_ms: Optional[float] = None


def _extract_telemetry(payload: Dict[str, Any]) -> Dict[str, Any]:
    total_ns = payload.get("total_duration")
    total_ms = round(float(total_ns) / 1_000_000.0, 1) if isinstance(total_ns, (int, float)) and total_ns >= 0 else None
    p_tok = payload.get("prompt_eval_count")
    c_tok = payload.get("eval_count")
    return {
        "prompt_tokens": int(p_tok) if isinstance(p_tok, int) else None,
        "completion_tokens": int(c_tok) if isinstance(c_tok, int) else None,
        "total_duration_ms": total_ms,
    }


def extract_generated_text(payload: Any, expected_model: str = "gemma3:1b") -> CustomGenerateResult:
    """Validate and extract generated text from POST /generate responses."""
    if payload is None:
        raise AIEmptyResponseError()

    if isinstance(payload, str):
        cleaned = payload.strip()
        if not cleaned:
            raise AIEmptyResponseError()
        return CustomGenerateResult(text=cleaned, model=expected_model, raw_keys=[])

    if not isinstance(payload, dict):
        raise AIMalformedResponseError(f"Expected JSON object or string, got {type(payload).__name__}")

    # Direct single-string keys returned by FastAPI/Ollama wrappers
    for key in _TEXT_KEYS:
        val = payload.get(key)
        if isinstance(val, str):
            cleaned = val.strip()
            if not cleaned:
                raise AIEmptyResponseError()
            return CustomGenerateResult(
                text=cleaned,
                model=str(payload.get("model") or expected_model),
                raw_keys=sorted(str(k) for k in payload.keys()),
                **_extract_telemetry(payload),
            )

    # Nested message object e.g. {"message": {"content": "..."}}
    msg_obj = payload.get("message")
    if isinstance(msg_obj, dict) and isinstance(msg_obj.get("content"), str):
        cleaned = msg_obj["content"].strip()
        if not cleaned:
            raise AIEmptyResponseError()
        return CustomGenerateResult(
            text=cleaned,
            model=str(payload.get("model") or expected_model),
            raw_keys=sorted(str(k) for k in payload.keys()),
            **_extract_telemetry(payload),
        )

    # Empty string explicitly present
    if any(k in payload for k in _TEXT_KEYS):
        raise AIEmptyResponseError()

    raise AIMalformedResponseError("Custom AI JSON response did not contain a recognized text field")


def parse_structured_json(raw_text: str) -> Optional[Dict[str, Any]]:
    """Extract and validate a JSON object from model text, tolerating Markdown code fences."""
    cleaned = (raw_text or "").strip()
    if not cleaned:
        return None

    # Strip ```json ... ``` wrappers if present
    fenced = re.search(r"```(?:json)?\s*(\{.*?\})\s*```", cleaned, flags=re.DOTALL | re.IGNORECASE)
    candidate = fenced.group(1).strip() if fenced else cleaned

    if not candidate.startswith("{"):
        brace_match = re.search(r"\{.*\}", candidate, flags=re.DOTALL)
        if not brace_match:
            return None
        candidate = brace_match.group(0)

    try:
        parsed = json.loads(candidate)
        return parsed if isinstance(parsed, dict) else None
    except (json.JSONDecodeError, TypeError, ValidationError):
        return None
