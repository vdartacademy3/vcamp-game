"""
Task 8 Verification Suite:
- FastAPI single-instance import & router duplicate check
- Live Uvicorn startup with production flags + VCAMP_EXPOSE_DOCS=1 and =0 toggle
- /health, /health/ready, /health/ai, /docs, /redoc, /openapi.json, /api/docs redirect
- Auth flow + Admin POST /api/employees/{employee_id}/reset-password
- CORS preflight verification including PATCH & Vercel origin isolation
"""

import os
import socket
import subprocess
import sys
import tempfile
import time
from pathlib import Path
import httpx

ROOT_DIR = Path(__file__).resolve().parent.parent
BACKEND_DIR = ROOT_DIR / "backend"


def _load_key() -> str:
    env_key = (os.getenv("GEMMA_API_KEY") or os.getenv("CUSTOM_AI_API_KEY") or "").strip()
    if env_key:
        return env_key
    kf = ROOT_DIR / "API KEY.txt"
    if kf.exists():
        for line in kf.read_text(encoding="utf-8").splitlines():
            s = line.strip()
            if "=" in s and " " not in s:
                return s.split("=", 1)[1].strip().strip('"').strip("'")
    return ""


def _free_port() -> int:
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


def run_all():
    tmp = tempfile.mkdtemp(prefix="vcamp_swagger_test_")
    gemma_key = _load_key()

    # 1. Verify FastAPI app import & zero duplicate routes
    sys.path.insert(0, str(BACKEND_DIR))
    os.environ["VCAMP_DATA_DIR"] = str(Path(tmp) / "import_check")
    os.environ["VCAMP_USE_LOCAL_DEV_DB"] = "0"
    os.environ["VCAMP_EXPOSE_DOCS"] = "1"
    from app.main import app  # noqa: E402
    from app.config import _normalize_database_url  # noqa: E402

    assert app.docs_url == "/docs", app.docs_url
    assert app.redoc_url == "/redoc", app.redoc_url
    assert app.openapi_url == "/openapi.json", app.openapi_url
    assert _normalize_database_url("postgres://u:p@ep.neon.tech/db?sslmode=require").startswith("postgresql+psycopg://")

    seen = {}
    for r in app.routes:
        p = getattr(r, "path", None)
        for m in (getattr(r, "methods", None) or []):
            key = (m, p)
            seen[key] = seen.get(key, 0) + 1
    dups = {k: v for k, v in seen.items() if v > 1}
    assert not dups, f"Duplicate routes detected: {dups}"
    print("[PASS] 1. FastAPI import, single-instance docs config, DB URL normalization & zero duplicate routes")

    # 2. Launch live Uvicorn subprocess on dynamic port (simulating Render start command)
    port = _free_port()
    run_tmp = Path(tmp) / "live_uvicorn"
    run_tmp.mkdir(parents=True, exist_ok=True)
    env = os.environ.copy()
    env["VCAMP_DATA_DIR"] = str(run_tmp)
    env["VCAMP_USE_LOCAL_DEV_DB"] = "0"
    env["VCAMP_EXPOSE_DOCS"] = "1"
    env["VCAMP_ENABLE_DEMO_ACCOUNTS"] = "0"
    env["GEMMA_API_URL"] = "http://54.253.20.59:8000"
    if gemma_key:
        env["GEMMA_API_KEY"] = gemma_key
    env["FRONTEND_URL"] = "https://vcamp-web.vercel.app"
    env.pop("VCAMP_CORS_ORIGINS", None)

    log1_f = open(run_tmp / "uvicorn1.log", "w", encoding="utf-8")
    proc = subprocess.Popen(
        [sys.executable, "-m", "uvicorn", "app.main:app", "--host", "127.0.0.1", "--port", str(port)],
        cwd=str(BACKEND_DIR),
        env=env,
        stdout=log1_f,
        stderr=subprocess.STDOUT,
        text=True,
    )
    try:
        base = f"http://127.0.0.1:{port}"
        started = False
        for _ in range(45):
            try:
                if httpx.get(f"{base}/health", timeout=1.0).status_code == 200:
                    started = True
                    break
            except Exception:
                time.sleep(0.25)
        assert started, f"Uvicorn failed to start on port {port}"
        print(f"[PASS] 2. Backend Uvicorn startup on dynamic port {port}")

        # 3-6. Health, Swagger, OpenAPI, ReDoc & legacy redirect
        r_health = httpx.get(f"{base}/health", timeout=3.0)
        assert r_health.status_code == 200 and r_health.json()["status"] == "ok"

        r_ready = httpx.get(f"{base}/health/ready", timeout=3.0)
        assert r_ready.status_code == 200 and r_ready.json()["database"] == "connected"

        r_docs = httpx.get(f"{base}/docs", timeout=3.0)
        assert r_docs.status_code == 200 and "swagger" in r_docs.text.lower() and "/openapi.json" in r_docs.text

        r_legacy_docs = httpx.get(f"{base}/api/docs", timeout=3.0, follow_redirects=False)
        assert r_legacy_docs.status_code == 307 and r_legacy_docs.headers.get("location") == "/docs"

        r_redoc = httpx.get(f"{base}/redoc", timeout=3.0)
        assert r_redoc.status_code == 200 and "redoc" in r_redoc.text.lower()

        r_openapi = httpx.get(f"{base}/openapi.json", timeout=3.0)
        assert r_openapi.status_code == 200
        spec = r_openapi.json()
        assert spec["openapi"].startswith("3.")
        assert len(spec["paths"]) >= 70
        assert "/api/employees/{employee_id}/reset-password" in spec["paths"]
        assert "/api/questions/categories/{category_id}" in spec["paths"]
        print(f"[PASS] 3-6. /health, /docs, /redoc, /openapi.json ({len(spec['paths'])} paths) verified")

        # 7-9. Auth flow + Admin employee password reset + RBAC
        r_adm = httpx.post(
            f"{base}/api/auth/register",
            json={
                "email": "admin.sw@vdart.com",
                "username": "admin_sw",
                "full_name": "Admin SW",
                "password": "StrongPassword@123",
                "employee_code": "VD-SW-1",
            },
            timeout=5.0,
        )
        assert r_adm.status_code == 200, r_adm.text
        adm_tok = r_adm.json()["access_token"]

        r_emp = httpx.post(
            f"{base}/api/auth/register",
            json={
                "email": "emp.sw@vdart.com",
                "username": "emp_sw",
                "full_name": "Employee SW",
                "password": "OldPassword@123",
                "employee_code": "VD-SW-2",
            },
            timeout=5.0,
        )
        assert r_emp.status_code == 200, r_emp.text
        emp_id = r_emp.json()["employee_id"]
        emp_tok = r_emp.json()["access_token"]

        assert httpx.get(f"{base}/api/auth/me", headers={"Authorization": f"Bearer {emp_tok}"}, timeout=3.0).status_code == 200

        # Employee cannot reset password via admin endpoint
        r_forbid = httpx.post(
            f"{base}/api/employees/{emp_id}/reset-password",
            headers={"Authorization": f"Bearer {emp_tok}"},
            json={"new_password": "NewPassword@456"},
            timeout=3.0,
        )
        assert r_forbid.status_code == 403

        # Admin resets employee password and employee logs in with new password
        r_reset = httpx.post(
            f"{base}/api/employees/{emp_id}/reset-password",
            headers={"Authorization": f"Bearer {adm_tok}"},
            json={"new_password": "NewPassword@456"},
            timeout=3.0,
        )
        assert r_reset.status_code == 200, r_reset.text

        r_login_new = httpx.post(
            f"{base}/api/auth/login",
            json={"login": "emp.sw@vdart.com", "password": "NewPassword@456"},
            timeout=3.0,
        )
        assert r_login_new.status_code == 200
        print("[PASS] 7-9. Database CRUD, Auth, /api/employees/{id}/reset-password & RBAC verified")

        # 10. AI health endpoint
        r_ai = httpx.get(f"{base}/health/ai", timeout=10.0)
        assert r_ai.status_code == 200
        ai_json = r_ai.json()
        print(f"[PASS] 10. /health/ai responded HTTP 200: {ai_json}")

        # 11. CORS check (Vercel production origin OPTIONS /api/auth/login + POST login + PATCH + untrusted rejection)
        r_preflight = httpx.options(
            f"{base}/api/auth/login",
            headers={
                "Origin": "https://vdart-comp-five.vercel.app",
                "Access-Control-Request-Method": "POST",
                "Access-Control-Request-Headers": "Content-Type,Authorization,Accept,X-Requested-With",
            },
            timeout=3.0,
        )
        assert r_preflight.status_code == 200, r_preflight.text
        assert r_preflight.headers.get("access-control-allow-origin") == "https://vdart-comp-five.vercel.app"
        assert r_preflight.headers.get("access-control-allow-credentials") == "true"
        assert "POST" in r_preflight.headers.get("access-control-allow-methods", "")

        r_login_cors = httpx.post(
            f"{base}/api/auth/login",
            headers={"Origin": "https://vdart-comp-five.vercel.app"},
            json={"login": "emp.sw@vdart.com", "password": "NewPassword@456"},
            timeout=3.0,
        )
        assert r_login_cors.status_code == 200
        assert r_login_cors.headers.get("access-control-allow-origin") == "https://vdart-comp-five.vercel.app"
        assert r_login_cors.headers.get("access-control-allow-credentials") == "true"

        r_login_err_cors = httpx.post(
            f"{base}/api/auth/login",
            headers={"Origin": "https://vdart-comp-five.vercel.app"},
            json={"login": "emp.sw@vdart.com", "password": "WrongPassword!"},
            timeout=3.0,
        )
        assert r_login_err_cors.status_code == 401
        assert r_login_err_cors.headers.get("access-control-allow-origin") == "https://vdart-comp-five.vercel.app"

        r_cors_patch = httpx.options(
            f"{base}/api/questions/categories/1",
            headers={
                "Origin": "https://vcamp-web.vercel.app",
                "Access-Control-Request-Method": "PATCH",
                "Access-Control-Request-Headers": "Authorization,Content-Type",
            },
            timeout=3.0,
        )
        assert r_cors_patch.status_code == 200
        assert r_cors_patch.headers.get("access-control-allow-origin") == "https://vcamp-web.vercel.app"
        assert "PATCH" in r_cors_patch.headers.get("access-control-allow-methods", "")

        r_cors_bad = httpx.options(
            f"{base}/api/system/health",
            headers={"Origin": "https://evil.example", "Access-Control-Request-Method": "GET"},
            timeout=3.0,
        )
        assert r_cors_bad.status_code == 400 and "access-control-allow-origin" not in r_cors_bad.headers
        print("[PASS] 11. CORS vdart-comp-five.vercel.app OPTIONS /api/auth/login, POST login, PATCH & untrusted-origin rejection verified")
    finally:
        proc.terminate()
        proc.wait(timeout=10)
        log1_f.close()

    # 12. Verify VCAMP_EXPOSE_DOCS=0 toggle disables docs cleanly without breaking /health
    port2 = _free_port()
    env_off = env.copy()
    env_off["VCAMP_EXPOSE_DOCS"] = "0"
    log2_f = open(run_tmp / "uvicorn2.log", "w", encoding="utf-8")
    proc2 = subprocess.Popen(
        [sys.executable, "-m", "uvicorn", "app.main:app", "--host", "127.0.0.1", "--port", str(port2)],
        cwd=str(BACKEND_DIR),
        env=env_off,
        stdout=log2_f,
        stderr=subprocess.STDOUT,
        text=True,
    )
    try:
        base2 = f"http://127.0.0.1:{port2}"
        started2 = False
        for _ in range(45):
            try:
                if httpx.get(f"{base2}/health", timeout=1.0).status_code == 200:
                    started2 = True
                    break
            except Exception:
                time.sleep(0.25)
        assert started2
        assert httpx.get(f"{base2}/docs", timeout=3.0).status_code == 404
        assert httpx.get(f"{base2}/health", timeout=3.0).status_code == 200
        print("[PASS] 12. VCAMP_EXPOSE_DOCS=0 disables /docs (404) while keeping /health (200) active")
    finally:
        proc2.terminate()
        proc2.wait(timeout=10)
        log2_f.close()

    print("\nALL TASK 8 RENDER + SWAGGER + ROUTES + CORS TESTS PASSED!")


if __name__ == "__main__":
    run_all()
