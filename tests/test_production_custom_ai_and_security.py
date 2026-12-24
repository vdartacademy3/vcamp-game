"""
Phase 7 Production Validation Suite:
- Health checks (/health, /health/ready, /health/ai) & zero secret exposure
- Live Custom AI E2E (multi-turn chat, structured sentiment, personalized question variation)
- Rate limiting (login IP limit, per-user AI/sentiment/question limits, Retry-After, anti-session-bypass, user isolation, Redis pipeline)
- Security guards (401 invalid/expired JWT, 403 RBAC, 413 payload limit, CORS restriction)
- Controlled concurrency benchmark (10, 25, 50, 100 concurrent clients)
"""
import asyncio
import json
import math
import os
import statistics
import sys
import tempfile
import time
from datetime import datetime, timedelta
from pathlib import Path

import httpx
import jwt as pyjwt
from fastapi.testclient import TestClient

TEST_DATA_DIR = tempfile.mkdtemp(prefix="vcamp_phase7_")
os.environ["VCAMP_DATA_DIR"] = TEST_DATA_DIR
os.environ["VCAMP_USE_LOCAL_DEV_DB"] = "0"
os.environ["VCAMP_ENABLE_DEMO_ACCOUNTS"] = "0"
os.environ["AI_PROVIDER"] = "custom"
os.environ["RATE_LIMIT_LOGIN"] = "5"
os.environ["RATE_LIMIT_AI_CHAT"] = "6"
os.environ["RATE_LIMIT_SENTIMENT"] = "4"
os.environ["RATE_LIMIT_QUESTIONS"] = "4"
os.environ["RATE_LIMIT_GENERAL"] = "60"

ROOT_DIR = Path(__file__).resolve().parent.parent
key_file = ROOT_DIR / "API KEY.txt"
if not os.getenv("CUSTOM_AI_API_KEY") and key_file.exists():
    for raw_line in key_file.read_text(encoding="utf-8").splitlines():
        s = raw_line.strip()
        if "=" in s and " " not in s:
            os.environ["CUSTOM_AI_API_KEY"] = s.split("=", 1)[1].strip().strip('"').strip("'")
            break

sys.path.insert(0, str(ROOT_DIR / "backend"))

from app.config import settings  # noqa: E402
from app.main import app, init_db  # noqa: E402
from app.middleware.rate_limiter import rate_limiter, RateLimitPolicy  # noqa: E402
from app.services.ai.custom_model_client import custom_model_client  # noqa: E402


def pct95(values):
    if not values:
        return 0.0
    ordered = sorted(values)
    idx = min(len(ordered) - 1, max(0, math.ceil(0.95 * len(ordered)) - 1))
    return round(ordered[idx], 2)


async def run_all():
    init_db()
    client = TestClient(app)

    # ------------------------------------------------------------------
    # 1. Health & Secret Exposure Checks
    # ------------------------------------------------------------------
    h_live = client.get("/health")
    assert h_live.status_code == 200 and h_live.json()["status"] == "ok"

    h_ready = client.get("/health/ready")
    assert h_ready.status_code == 200 and h_ready.json()["database"] == "connected"

    h_ai = client.get("/health/ai")
    assert h_ai.status_code == 200
    ai_body = h_ai.json()
    assert ai_body["provider"] == "custom"
    assert ai_body["model"] == "gemma3:1b"
    assert settings.CUSTOM_AI_API_KEY not in json.dumps(ai_body)
    print(f"[PASS] Health checks OK (AI reachable={ai_body['reachable']}, latency_ms={ai_body['latency_ms']})")

    # ------------------------------------------------------------------
    # 2. Register Admin + Two Employees & Security/RBAC/JWT/CORS/413 Checks
    # ------------------------------------------------------------------
    rate_limiter.reset_for_tests()
    r_admin = client.post(
        "/api/auth/register",
        json={
            "email": "hr.phase7@vcamp.ai",
            "username": "hrphase7",
            "full_name": "HR Phase7",
            "password": "StrongPassword@123",
            "employee_code": "VD-P7-001",
        },
    )
    assert r_admin.status_code == 200, r_admin.text
    admin_tok = r_admin.json()["access_token"]

    r_emp1 = client.post(
        "/api/auth/register",
        json={
            "email": "emp1.phase7@vcamp.ai",
            "username": "emp1p7",
            "full_name": "Employee One",
            "password": "StrongPassword@123",
            "employee_code": "VD-P7-002",
            "team": "Platform",
            "project": "VCamp Migration",
        },
    )
    assert r_emp1.status_code == 200, r_emp1.text
    emp1_tok = r_emp1.json()["access_token"]

    r_emp2 = client.post(
        "/api/auth/register",
        json={
            "email": "emp2.phase7@vcamp.ai",
            "username": "emp2p7",
            "full_name": "Employee Two",
            "password": "StrongPassword@123",
            "employee_code": "VD-P7-003",
        },
    )
    assert r_emp2.status_code == 200, r_emp2.text
    emp2_tok = r_emp2.json()["access_token"]

    # Unauthenticated & Invalid / Expired JWT checks
    assert client.get("/api/employees").status_code == 401
    assert client.get("/api/employees", headers={"Authorization": "Bearer invalid.jwt.token"}).status_code == 401
    expired_tok = pyjwt.encode(
        {"sub": "1", "exp": datetime.utcnow() - timedelta(minutes=5)},
        settings.JWT_SECRET_KEY,
        algorithm=settings.JWT_ALGORITHM,
    )
    assert client.get("/api/employees", headers={"Authorization": f"Bearer {expired_tok}"}).status_code == 401
    assert client.get("/api/employees", headers={"Authorization": f"Bearer {emp1_tok}"}).status_code == 403

    # CORS restriction check
    cors_bad = client.options(
        "/api/system/health",
        headers={"Origin": "https://evil-untrusted.example.com", "Access-Control-Request-Method": "GET"},
    )
    assert cors_bad.headers.get("access-control-allow-origin") != "https://evil-untrusted.example.com"

    # Request size limit check (> 2MB JSON rejected 413)
    oversized = client.post(
        "/api/conversations/chat",
        headers={"Authorization": f"Bearer {emp1_tok}", "Content-Length": str(3 * 1024 * 1024)},
        json={"message": "hello"},
    )
    assert oversized.status_code == 413
    print("[PASS] Security checks OK (401 invalid/expired JWT, 403 RBAC, CORS origin guard, 413 body limit)")

    # ------------------------------------------------------------------
    # 3. Live Custom Gemma 3 1B End-to-End Integration Checks
    # ------------------------------------------------------------------
    custom_model_client.reset_state_for_tests()
    has_live_key = bool(settings.CUSTOM_AI_API_KEY)
    if has_live_key and ai_body["reachable"]:
        c1 = client.post(
            "/api/conversations/chat",
            headers={"Authorization": f"Bearer {emp1_tok}"},
            json={"message": "Hi VCamp! My release checklist went smoothly today."},
        )
        assert c1.status_code == 200, c1.text
        c1_data = c1.json()
        conv_id = c1_data["conversation_id"]
        assert len(c1_data["companion_message"]["text"]) > 2

        # Turn 2 context continuity
        c2 = client.post(
            "/api/conversations/chat",
            headers={"Authorization": f"Bearer {emp1_tok}"},
            json={"conversation_id": conv_id, "message": "Can you give one quick tip to stay energized?"},
        )
        assert c2.status_code == 200, c2.text
        assert len(c2.json()["companion_message"]["text"]) > 2

        # Conversation history persistence
        conv_hist = client.get(
            f"/api/conversations/{conv_id}",
            headers={"Authorization": f"Bearer {emp1_tok}"},
        )
        assert conv_hist.status_code == 200 and len(conv_hist.json()["messages"]) == 4

        # Structured sentiment analysis + TTL cache verification
        s1 = client.post(
            "/api/sentiment/analyze-structured",
            headers={"Authorization": f"Bearer {emp1_tok}"},
            json={"text": "Feeling excited and productive finishing our rollout!"},
        )
        assert s1.status_code == 200, s1.text
        sd = s1.json()
        assert sd["sentiment"] in ("positive", "neutral", "negative")
        assert 0.0 <= sd["confidence"] <= 1.0
        assert isinstance(sd["follow_up_required"], bool)

        t0 = time.perf_counter()
        s2 = client.post(
            "/api/sentiment/analyze-structured",
            headers={"Authorization": f"Bearer {emp1_tok}"},
            json={"text": "Feeling excited and productive finishing our rollout!"},
        )
        cache_ms = (time.perf_counter() - t0) * 1000.0
        assert s2.status_code == 200 and s2.json() == sd

        # HR Question preview-generation via Custom AI
        q_prev = client.post(
            "/api/questions/preview-generate",
            headers={"Authorization": f"Bearer {admin_tok}"},
            json={"sample_message": "Sprint deadlines feel tight this week"},
        )
        assert q_prev.status_code == 200, q_prev.text
        qp = q_prev.json()
        assert len(qp.get("generated_question", "")) > 8
        print(
            f"[PASS] Live Custom Gemma AI E2E OK (multi-turn chat, structured sentiment cache={cache_ms:.1f}ms, "
            f"question provider={qp.get('model_provider')}/{qp.get('model_name')})"
        )
    else:
        print("[SKIP] Live Custom AI inference check skipped (server unreachable or CUSTOM_AI_API_KEY unset)")

    # ------------------------------------------------------------------
    # 4. Rate Limiting Verification (IP Login, Per-User Anti-Bypass, Isolation, 429 + Retry-After, Redis pipeline)
    # ------------------------------------------------------------------
    rate_limiter.reset_for_tests()

    # 4a. Login IP limit (5/min/IP)
    for idx in range(5):
        lr = client.post("/api/auth/login", json={"login": "emp1.phase7@vcamp.ai", "password": "WrongPassword@1"})
        assert lr.status_code == 401, f"Expected 401 before limit, got {lr.status_code}"
    lr_blocked = client.post("/api/auth/login", json={"login": "emp1.phase7@vcamp.ai", "password": "StrongPassword@123"})
    assert lr_blocked.status_code == 429
    assert int(lr_blocked.headers.get("Retry-After", "0")) >= 1

    # Reset cleanly so we can obtain a second token for emp1 and verify session-bypass prevention
    rate_limiter.reset_for_tests()
    emp1_login2 = client.post(
        "/api/auth/login",
        json={"login": "emp1.phase7@vcamp.ai", "password": "StrongPassword@123"},
    )
    assert emp1_login2.status_code == 200
    emp1_tok_session2 = emp1_login2.json()["access_token"]

    # Exhaust sentiment limit (4/min/user) using emp1 session 1 -> 4th succeeds, 5th returns 429
    for _ in range(4):
        sr = client.post(
            "/api/sentiment/analyze",
            headers={"Authorization": f"Bearer {emp1_tok}"},
            json={"text": "Great team progress today!"},
        )
        assert sr.status_code == 200
    # Attempt bypass using emp1's SECOND session token -> MUST still return 429!
    sr_bypass = client.post(
        "/api/sentiment/analyze",
        headers={"Authorization": f"Bearer {emp1_tok_session2}"},
        json={"text": "Trying second session bypass"},
    )
    assert sr_bypass.status_code == 429
    assert int(sr_bypass.headers.get("Retry-After", "0")) >= 1

    # Different user (emp2) remains completely unaffected!
    sr_emp2 = client.post(
        "/api/sentiment/analyze",
        headers={"Authorization": f"Bearer {emp2_tok}"},
        json={"text": "Employee two is unaffected"},
    )
    assert sr_emp2.status_code == 200

    # 4b. Redis ZSET sliding window pipeline unit check (mock async Redis pipeline)
    class FakePipe:
        def __init__(self, store):
            self.store = store
            self.ops = []
        def zremrangebyscore(self, k, min_s, max_s):
            self.ops.append(("trim", k, max_s))
        def zcard(self, k):
            self.ops.append(("card", k))
        def zadd(self, k, mapping):
            self.ops.append(("add", k, mapping))
        def pexpire(self, k, ms):
            self.ops.append(("exp", k, ms))
        async def execute(self):
            res = []
            for op in self.ops:
                if op[0] == "trim":
                    self.store[op[1]] = [x for x in self.store.get(op[1], []) if x[1] > op[2]]
                    res.append(0)
                elif op[0] == "card":
                    res.append(len(self.store.get(op[1], [])))
                elif op[0] == "add":
                    lst = self.store.setdefault(op[1], [])
                    for m, s in op[2].items():
                        lst.append((m, s))
                    res.append(1)
                elif op[0] == "exp":
                    res.append(1)
            return res

    class FakeRedis:
        def __init__(self):
            self.store = {}
        def pipeline(self):
            return FakePipe(self.store)
        async def zrem(self, k, member):
            self.store[k] = [x for x in self.store.get(k, []) if x[0] != member]
        async def zrange(self, k, start, end, withscores=False):
            return sorted(self.store.get(k, []), key=lambda x: x[1])[start : end + 1]

    fake_redis = FakeRedis()
    rate_limiter._redis = fake_redis
    rate_limiter._redis_url_loaded = settings.REDIS_URL or "redis://fake"
    settings.REDIS_URL = rate_limiter._redis_url_loaded
    policy = RateLimitPolicy("ai_chat", limit=2, window_seconds=60, scope="user")
    d1 = await rate_limiter._check_redis("vcamp:rl:test:u1", policy)
    d2 = await rate_limiter._check_redis("vcamp:rl:test:u1", policy)
    d3 = await rate_limiter._check_redis("vcamp:rl:test:u1", policy)
    assert d1.allowed and d1.remaining == 1
    assert d2.allowed and d2.remaining == 0
    assert (not d3.allowed) and d3.retry_after >= 1
    rate_limiter._redis = None
    settings.REDIS_URL = ""
    print("[PASS] Distributed rate limiter OK (IP 5/min, user isolation, anti-session-bypass, 429+Retry-After, Redis ZSET)")

    # ------------------------------------------------------------------
    # 5. Controlled Concurrency Performance Benchmark (10, 25, 50, 100 users)
    # ------------------------------------------------------------------
    os.environ["RATE_LIMIT_GENERAL"] = "500"
    settings.RATE_LIMIT_GENERAL = 500
    rate_limiter.reset_for_tests()

    # Register 20 benchmark users once, then fan out 10/25/50/100 concurrent API requests cleanly via ASGI transport
    bench_tokens = [emp1_tok, emp2_tok, admin_tok]
    transport = httpx.ASGITransport(app=app)
    async with httpx.AsyncClient(transport=transport, base_url="http://testserver") as async_client:
        perf_rows = []
        for concurrency in (10, 25, 50, 100):
            rate_limiter.reset_for_tests()
            latencies = []
            statuses = {}

            async def one_req(i: int):
                tok = bench_tokens[i % len(bench_tokens)]
                t_start = time.perf_counter()
                r = await async_client.get(
                    "/api/companion/profile",
                    headers={"Authorization": f"Bearer {tok}"},
                )
                latencies.append((time.perf_counter() - t_start) * 1000.0)
                statuses[r.status_code] = statuses.get(r.status_code, 0) + 1

            t_batch = time.perf_counter()
            await asyncio.gather(*(one_req(i) for i in range(concurrency)))
            elapsed_s = max(0.001, time.perf_counter() - t_batch)
            ok_cnt = statuses.get(200, 0)
            err_cnt = concurrency - ok_cnt
            perf_rows.append(
                {
                    "users": concurrency,
                    "ok": ok_cnt,
                    "err": err_cnt,
                    "avg_ms": round(statistics.mean(latencies), 2),
                    "p95_ms": pct95(latencies),
                    "rps": round(concurrency / elapsed_s, 1),
                }
            )
            assert err_cnt == 0, f"Unexpected errors at concurrency={concurrency}: {statuses}"

    print("[PASS] Controlled Concurrency Benchmark Results:")
    for row in perf_rows:
        print(
            f"  concurrency={row['users']:>3} | ok={row['ok']:>3} err={row['err']} | "
            f"avg={row['avg_ms']:>6.2f} ms | p95={row['p95_ms']:>6.2f} ms | throughput={row['rps']} req/s"
        )

    await custom_model_client.aclose()
    print("\nALL PHASE 7 PRODUCTION VALIDATION TESTS PASSED!")


if __name__ == "__main__":
    asyncio.run(run_all())
