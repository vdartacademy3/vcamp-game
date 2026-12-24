"""
Phase 1 Automated Verification Suite for the Centralized Custom AI Client & Provider.
Tests request header/schema formatting (`x-api-key`, `prompt`, `model`), response extraction,
structured JSON parsing, empty/malformed response handling, auth failure (401/403),
timeout, server error retry & exponential backoff, circuit breaker activation, and zero Groq fallback.
"""
import asyncio
import json
import os
import sys
import tempfile
from pathlib import Path

import httpx

os.environ["VCAMP_DATA_DIR"] = tempfile.mkdtemp(prefix="vcamp_ai_phase1_")
os.environ["VCAMP_USE_LOCAL_DEV_DB"] = "0"
BACKEND_DIR = Path(__file__).resolve().parent.parent / "backend"
sys.path.insert(0, str(BACKEND_DIR))

from app.services.ai.ai_config import CustomAIConfig, mask_secret  # noqa: E402
from app.services.ai.ai_exceptions import (  # noqa: E402
    AIAuthenticationError,
    AICircuitOpenError,
    AIConfigurationError,
    AIEmptyResponseError,
    AIMalformedResponseError,
    AITimeoutError,
    AIUnavailableError,
)
from app.services.ai.ai_provider import CentralizedAIProvider  # noqa: E402
from app.services.ai.ai_response_parser import extract_generated_text, parse_structured_json  # noqa: E402
from app.services.ai.custom_model_client import CustomModelClient  # noqa: E402


async def run_phase1_tests():
    # 1. Secret masking verification
    assert mask_secret("") == "<unset>"
    assert mask_secret("short") == "****"
    assert mask_secret("sk-custom-abcdef123456") == "sk-***456"

    # 2. Parser & structured JSON checks
    r1 = extract_generated_text({"response": "  Hello from Gemma  ", "model": "gemma3:1b"})
    assert r1.text == "Hello from Gemma"
    assert r1.model == "gemma3:1b"

    for empty_payload in (None, "", "   ", {"response": ""}, {"text": "   "}):
        try:
            extract_generated_text(empty_payload)
            raise AssertionError(f"Expected AIEmptyResponseError for {empty_payload!r}")
        except AIEmptyResponseError:
            pass

    for bad_payload in ([1, 2, 3], {"unknown_key": 123}):
        try:
            extract_generated_text(bad_payload)
            raise AssertionError(f"Expected AIMalformedResponseError for {bad_payload!r}")
        except AIMalformedResponseError:
            pass

    parsed_json = parse_structured_json('Here is the result:\n```json\n{"sentiment": "positive", "confidence": 0.92}\n```')
    assert parsed_json == {"sentiment": "positive", "confidence": 0.92}
    assert parse_structured_json("plain text no braces") is None

    # 3. Valid custom POST /generate call checks x-api-key header + JSON body
    captured_requests = []

    def ok_handler(request: httpx.Request) -> httpx.Response:
        captured_requests.append((dict(request.headers), json.loads(request.content.decode())))
        return httpx.Response(200, json={"response": "Steady focus today!", "model": "gemma3:1b"})

    client = CustomModelClient()
    client._client = httpx.AsyncClient(transport=httpx.MockTransport(ok_handler))
    cfg = CustomAIConfig(
        provider="custom",
        base_url="http://54.253.20.59:8000",
        api_key="test-secret-key-123456",
        model="gemma3:1b",
        connect_timeout_sec=5.0,
        read_timeout_sec=10.0,
        max_retries=2,
        max_concurrency=4,
    )
    res = await client.generate(prompt="Say hello", config_override=cfg)
    assert res.text == "Steady focus today!"
    assert captured_requests[0][0].get("x-api-key") == "test-secret-key-123456"
    assert "authorization" not in captured_requests[0][0]
    assert captured_requests[0][1] == {"prompt": "Say hello", "model": "gemma3:1b"}

    # 4. Missing API key raises AIConfigurationError cleanly
    try:
        await client.generate(
            prompt="hello",
            config_override=CustomAIConfig(
                provider="custom",
                base_url="http://54.253.20.59:8000",
                api_key="",
                model="gemma3:1b",
                connect_timeout_sec=5.0,
                read_timeout_sec=10.0,
                max_retries=0,
                max_concurrency=2,
            ),
        )
        raise AssertionError("Expected AIConfigurationError")
    except AIConfigurationError:
        pass

    # 5. Auth failure (401) must fail immediately without retry
    auth_calls = 0

    def unauth_handler(_req: httpx.Request) -> httpx.Response:
        nonlocal auth_calls
        auth_calls += 1
        return httpx.Response(401, json={"detail": "Invalid API key"})

    client._client = httpx.AsyncClient(transport=httpx.MockTransport(unauth_handler))
    try:
        await client.generate(prompt="hello", config_override=cfg)
        raise AssertionError("Expected AIAuthenticationError")
    except AIAuthenticationError:
        assert auth_calls == 1, f"401 must not retry, got {auth_calls}"

    # 6. Retry on transient 503 then succeed
    flaky_calls = 0

    def flaky_handler(_req: httpx.Request) -> httpx.Response:
        nonlocal flaky_calls
        flaky_calls += 1
        if flaky_calls < 3:
            return httpx.Response(503, json={"detail": "Busy"})
        return httpx.Response(200, json={"response": "Recovered after retry"})

    client._client = httpx.AsyncClient(transport=httpx.MockTransport(flaky_handler))
    res_retry = await client.generate(prompt="retry me", config_override=cfg)
    assert flaky_calls == 3
    assert res_retry.text == "Recovered after retry"

    # 7. Timeout raises AITimeoutError
    def timeout_handler(_req: httpx.Request) -> httpx.Response:
        raise httpx.ReadTimeout("timed out")

    client._client = httpx.AsyncClient(transport=httpx.MockTransport(timeout_handler))
    cfg_no_retry = CustomAIConfig(
        provider="custom",
        base_url="http://54.253.20.59:8000",
        api_key="test-key",
        model="gemma3:1b",
        connect_timeout_sec=2.0,
        read_timeout_sec=5.0,
        max_retries=0,
        max_concurrency=2,
        circuit_failure_threshold=2,
        circuit_recovery_seconds=30.0,
    )
    try:
        await client.generate(prompt="slow", config_override=cfg_no_retry)
        raise AssertionError("Expected AITimeoutError")
    except AITimeoutError:
        pass

    # 8. Circuit breaker trips after threshold
    try:
        await client.generate(prompt="slow2", config_override=cfg_no_retry)
    except AITimeoutError:
        pass
    assert client.is_circuit_open() is True
    try:
        await client.generate(prompt="blocked", config_override=cfg_no_retry)
        raise AssertionError("Expected AICircuitOpenError")
    except AICircuitOpenError:
        pass

    # 9. CentralizedAIProvider wraps CustomModelClient without calling Groq
    provider = CentralizedAIProvider(client=client)
    client.reset_state_for_tests()
    client._client = httpx.AsyncClient(transport=httpx.MockTransport(ok_handler))
    os.environ["CUSTOM_AI_API_KEY"] = "test-env-key"
    from app import config as cfg_mod

    cfg_mod.settings.CUSTOM_AI_API_KEY = "test-env-key"
    chat_out = await provider.generate_response(
        user_message="How should I prioritize tasks today?",
        conversation_history=[{"role": "user", "content": "Hi"}, {"role": "assistant", "content": "Hello!"}],
        employee_memories=[{"key": "role", "value": "engineer"}],
        companion_name="VCamp",
    )
    assert chat_out["provider_used"] == "custom"
    assert chat_out["reply"] == "Steady focus today!"

    await client.aclose()
    print("ALL PHASE 1 CUSTOM AI CLIENT & PROVIDER TESTS PASSED!")


if __name__ == "__main__":
    asyncio.run(run_phase1_tests())
