import os
import sys
import tempfile
import time
from pathlib import Path
import shutil

from fastapi.testclient import TestClient

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "backend"))

TMP_DIR = tempfile.mkdtemp(prefix="vcamp_game_sched_")
os.environ["VCAMP_DATA_DIR"] = TMP_DIR
os.environ["VCAMP_USE_LOCAL_DEV_DB"] = "0"

from app.main import app, init_db  # noqa: E402
from app.database import SessionLocal  # noqa: E402
from app.models.game_schedule import EmployeeGameSchedule  # noqa: E402

init_db()
client = TestClient(app)


def register_and_login(username: str, email: str, full_name: str):
    r = client.post(
        "/api/auth/register",
        json={
            "email": email,
            "username": username,
            "full_name": full_name,
            "password": "StrongPassword123!",
            "department": "Engineering",
        },
    )
    assert r.status_code == 200, f"Register failed: {r.text}"
    data = r.json()
    tok = data["access_token"]
    me = client.get("/api/auth/me", headers=auth_headers(tok))
    assert me.status_code == 200, f"/auth/me failed: {me.text}"
    return tok, me.json()


def auth_headers(token: str) -> dict:
    return {"Authorization": f"Bearer {token}"}


def set_schedule_times(employee_id: int, next_ts: int, last_rem: int | None = None):
    db = SessionLocal()
    try:
        row = (
            db.query(EmployeeGameSchedule)
            .filter(EmployeeGameSchedule.employee_id == employee_id)
            .first()
        )
        assert row is not None
        row.next_reminder_timestamp = next_ts
        if last_rem is not None:
            row.last_reminder_timestamp = last_rem
        db.commit()
    finally:
        db.close()


def run_tests():
    print("\n🔐 Running Backend Per-Account Reminder & Game Timer Isolation Tests...\n")

    # 1. Require authentication
    unauth = client.get("/api/game-schedule")
    assert unauth.status_code == 401, f"Expected 401 when unauthenticated, got {unauth.status_code}"

    tok_a, emp_a = register_and_login("emp_alpha", "alpha@example.com", "Employee Alpha")
    tok_b, emp_b = register_and_login("emp_beta", "beta@example.com", "Employee Beta")
    assert emp_a["id"] != emp_b["id"]

    # 2. Initialize separate schedules cleanly
    res_a0 = client.get("/api/game-schedule", headers=auth_headers(tok_a))
    res_b0 = client.get("/api/game-schedule", headers=auth_headers(tok_b))
    assert res_a0.status_code == 200 and res_b0.status_code == 200
    assert res_a0.json()["user_id"] == emp_a["id"]
    assert res_b0.json()["user_id"] == emp_b["id"]

    # 3. Cross-tenant authorization checks (Employee A cannot access/modify Employee B)
    forbid_get = client.get(f"/api/game-schedule?user_id={emp_b['id']}", headers=auth_headers(tok_a))
    assert forbid_get.status_code == 403, f"Expected 403 for cross-user GET, got {forbid_get.status_code}"

    forbid_post = client.post(
        "/api/game-schedule/start-session",
        json={"invite_id": "fake-inv", "user_id": emp_b["id"]},
        headers=auth_headers(tok_a),
    )
    assert forbid_post.status_code == 403, f"Expected 403 for cross-user POST, got {forbid_post.status_code}"

    forbid_skip = client.post(
        "/api/game-schedule/skip-invite",
        json={"invite_id": "fake-inv", "user_id": emp_b["id"]},
        headers=auth_headers(tok_a),
    )
    assert forbid_skip.status_code == 403, f"Expected 403 for cross-user skip-invite, got {forbid_skip.status_code}"

    # Verify competitive score/checkpoint /records endpoints were completely removed
    no_records_get = client.get("/api/game-schedule/records", headers=auth_headers(tok_a))
    assert no_records_get.status_code == 404, f"Expected /records to be deleted (404), got {no_records_get.status_code}"
    assert not hasattr(EmployeeGameSchedule, "top_scores_json"), "top_scores_json column must be removed"
    assert not hasattr(EmployeeGameSchedule, "checkpoint_json"), "checkpoint_json column must be removed"
    print("  ✓ 1. Strict JWT auth, 403 cross-account checks & removed /records verified PASSED")

    # 4. Exact Section 8 Scenario: A=20m, B=45m, switch B->A->B->A across simulated reloads
    now_ms = int(time.time() * 1000)
    a_target = now_ms + 20 * 60 * 1000
    b_target = now_ms + 45 * 60 * 1000
    set_schedule_times(emp_a["id"], a_target, now_ms - 40 * 60 * 1000)
    set_schedule_times(emp_b["id"], b_target, now_ms - 15 * 60 * 1000)

    # Verify B sees ~45m remaining
    check_b = client.get("/api/game-schedule", headers=auth_headers(tok_b)).json()
    rem_b_min = (check_b["next_reminder_timestamp"] - check_b["server_now_ms"]) / 60000.0
    assert 44.5 <= rem_b_min <= 45.2, f"Employee B expected ~45m left, got {rem_b_min:.2f}m"

    # Switch back to A -> verify A sees ~20m remaining
    check_a = client.get("/api/game-schedule", headers=auth_headers(tok_a)).json()
    rem_a_min = (check_a["next_reminder_timestamp"] - check_a["server_now_ms"]) / 60000.0
    assert 19.5 <= rem_a_min <= 20.2, f"Employee A expected ~20m left, got {rem_a_min:.2f}m"

    # Simulate fresh app client (new TestClient against same DB) -> B stays 45m, A stays 20m
    fresh_client = TestClient(app)
    check_b2 = fresh_client.get("/api/game-schedule", headers=auth_headers(tok_b)).json()
    check_a2 = fresh_client.get("/api/game-schedule", headers=auth_headers(tok_a)).json()
    assert check_b2["next_reminder_timestamp"] == b_target
    assert check_a2["next_reminder_timestamp"] == a_target
    print("  ✓ 2. Individual 20m vs 45m schedules preserved independently across switches & reloads PASSED")

    # 5. Overdue invite & strict 120s session isolation (Employee A plays; Employee B stays untouched)
    set_schedule_times(emp_a["id"], int(time.time() * 1000) - 5000)
    due_a = client.get("/api/game-schedule", headers=auth_headers(tok_a)).json()
    assert due_a["last_session_status"] == "invited"
    inv_id = due_a["last_invitation_id"]
    assert inv_id

    # Repeated polling must NOT create a duplicate invitation
    due_a_again = client.get("/api/game-schedule", headers=auth_headers(tok_a)).json()
    assert due_a_again["last_invitation_id"] == inv_id

    # Employee B stays idle with ~45m remaining while A is invited
    still_b = client.get("/api/game-schedule", headers=auth_headers(tok_b)).json()
    assert still_b["last_session_status"] == "idle"
    assert still_b["last_invitation_id"] is None

    # Employee B cannot consume Employee A's invite_id
    steal = client.post(
        "/api/game-schedule/start-session",
        json={"invite_id": inv_id},
        headers=auth_headers(tok_b),
    ).json()
    assert steal["ok"] is False

    # Employee A starts strict 60s session; duplicate reuse fails
    start_a = client.post(
        "/api/game-schedule/start-session",
        json={"invite_id": inv_id},
        headers=auth_headers(tok_a),
    ).json()
    assert start_a["ok"] is True
    assert start_a["schedule"]["last_session_status"] == "active"
    assert (
        start_a["schedule"]["last_session_expiry"] - start_a["schedule"]["last_session_start"]
        == 60_000
    )

    reuse_a = client.post(
        "/api/game-schedule/start-session",
        json={"invite_id": inv_id},
        headers=auth_headers(tok_a),
    ).json()
    assert reuse_a["ok"] is False
    print("  ✓ 3. Account-specific invite, no duplicates, and strict 60s session isolation PASSED")

    # 6. SKIP invitation idempotency & reschedule (+60m) + session completion
    set_schedule_times(emp_b["id"], int(time.time() * 1000) - 5000)
    due_b = client.get("/api/game-schedule", headers=auth_headers(tok_b)).json()
    assert due_b["last_session_status"] == "invited"
    inv_b = due_b["last_invitation_id"]
    assert inv_b

    skip_b = client.post(
        "/api/game-schedule/skip-invite",
        json={"invite_id": inv_b},
        headers=auth_headers(tok_b),
    ).json()
    assert skip_b["ok"] is True
    assert skip_b["schedule"]["last_session_status"] == "idle"
    assert skip_b["schedule"]["last_handled_invitation_id"] == inv_b
    assert skip_b["schedule"]["next_reminder_timestamp"] >= int(time.time() * 1000) + 55 * 60 * 1000

    # Re-skipping or playing skipped invite must fail atomically
    skip_b2 = client.post(
        "/api/game-schedule/skip-invite",
        json={"invite_id": inv_b},
        headers=auth_headers(tok_b),
    ).json()
    assert skip_b2["ok"] is False
    play_skipped_b = client.post(
        "/api/game-schedule/start-session",
        json={"invite_id": inv_b},
        headers=auth_headers(tok_b),
    ).json()
    assert play_skipped_b["ok"] is False

    # Complete A's active session cleanly
    comp_a = client.post("/api/game-schedule/complete-session", headers=auth_headers(tok_a)).json()
    assert comp_a["last_session_status"] == "expired"
    print("  ✓ 4. SKIP idempotency, +60m reschedule & session completion isolation PASSED")

    # 7. TEST_MODE backend isolation: immediate invite on initial login/test-login-invite, 30s repeat, 10s play, prod untouched
    prod_a_before = client.get("/api/game-schedule", headers=auth_headers(tok_a)).json()
    t_init_a = client.get("/api/game-schedule?test_mode=true", headers=auth_headers(tok_a)).json()
    assert t_init_a["test_mode"] is True
    assert t_init_a["last_session_status"] == "invited"
    assert 25_000 <= (t_init_a["next_reminder_timestamp"] - t_init_a["server_now_ms"]) <= 31_000

    # Explicit login trigger endpoint works in TEST_MODE and returns 404 in PROD
    prod_login_deny = client.post("/api/game-schedule/test-login-invite", headers=auth_headers(tok_a))
    assert prod_login_deny.status_code == 404

    t_due_a = client.post("/api/game-schedule/test-login-invite?test_mode=true", headers=auth_headers(tok_a)).json()
    assert t_due_a["last_session_status"] == "invited"
    t_inv_a = t_due_a["last_invitation_id"]
    t_start_a = client.post(
        "/api/game-schedule/start-session?test_mode=true",
        json={"invite_id": t_inv_a},
        headers=auth_headers(tok_a),
    ).json()
    assert t_start_a["ok"] is True
    assert (t_start_a["schedule"]["last_session_expiry"] - t_start_a["schedule"]["last_session_start"]) == 10_000

    # Completing TEST_MODE session sets next reminder +30s from completion time
    t_comp_a = client.post("/api/game-schedule/complete-session?test_mode=true", headers=auth_headers(tok_a)).json()
    assert t_comp_a["last_session_status"] == "expired"
    assert 25_000 <= (t_comp_a["next_reminder_timestamp"] - t_comp_a["server_now_ms"]) <= 31_000

    # Prod schedule for Employee A MUST remain 100% untouched!
    prod_a_after = client.get("/api/game-schedule", headers=auth_headers(tok_a)).json()
    assert prod_a_after["last_session_status"] == prod_a_before["last_session_status"]
    assert prod_a_after["last_invitation_id"] == prod_a_before["last_invitation_id"]
    assert prod_a_after["next_reminder_timestamp"] == prod_a_before["next_reminder_timestamp"]
    print("  ✓ 5. TEST_MODE (immediate login invite, 30s/10s) isolated from production schedule PASSED")

    print("\n🎉 ALL BACKEND ACCOUNT-BASED TIMER ISOLATION TESTS PASSED!\n")


if __name__ == "__main__":
    try:
        run_tests()
    finally:
        try:
            shutil.rmtree(TMP_DIR, ignore_errors=True)
        except Exception:
            pass
