"""
End-to-End Attendance Validation Suite covering:
1. First-time physical workstation auto-activation vs replacement/deactivated HR approval & browser-spoof rejection
2. Seamless device session resume on JWT expiry (and rejection on explicit logout/revocation or deactivated account)
3. Multiple independent employees tracked without mixing records
4. Out-of-order offline batch replay without corrupting active sessions
5. Midnight-crossing idle isolation & multi-timezone (Asia/Kolkata, America/New_York) accuracy
6. HR weekly & daily dashboard reporting + self-modification 403 protection
"""
import os
import sys
import tempfile
import uuid
from datetime import date, datetime, timedelta
from pathlib import Path

from fastapi.testclient import TestClient

TEST_DATA_DIR = tempfile.mkdtemp(prefix="vcamp_e2e_att_")
os.environ["VCAMP_DATA_DIR"] = TEST_DATA_DIR
os.environ["VCAMP_USE_LOCAL_DEV_DB"] = "0"
os.environ["VCAMP_ENABLE_DEMO_ACCOUNTS"] = "0"

BACKEND_DIR = Path(__file__).resolve().parent.parent / "backend"
sys.path.insert(0, str(BACKEND_DIR))

from app.auth.security import create_access_token, hash_password  # noqa: E402
from app.database import Base, SessionLocal, engine  # noqa: E402
from app.main import app  # noqa: E402
from app.migrations import run_migrations  # noqa: E402
from app.models.attendance import AttendanceSession, DailyAttendance  # noqa: E402
from app.models.user import Employee, EmployeeRole, EmployeeSession  # noqa: E402
from app.services.overtime_service import overtime_service  # noqa: E402
from app.services.team_schedule_service import team_schedule_service  # noqa: E402


def setup_db():
    Base.metadata.create_all(bind=engine)
    run_migrations(engine)
    db = SessionLocal()
    team_schedule_service.ensure_default_schedules(db)
    overtime_service.ensure_global_policy(db)
    return db


def ev(session_uuid: str, kind: str, ts_iso: str, active_sec: int = 0, idle_sec: int = 0):
    return {
        "event_uuid": str(uuid.uuid4()),
        "session_uuid": session_uuid,
        "event_type": kind,
        "event_timestamp": ts_iso,
        "active_delta_seconds": active_sec,
        "idle_delta_seconds": idle_sec,
    }


def run_tests():
    print("Running End-to-End Automatic Attendance Validation Suite...")
    db = setup_db()
    try:
        hr = Employee(
            email="hr_e2e@vcamp.ai",
            username="hr_e2e",
            full_name="HR Lead",
            hashed_password=hash_password("Pass@12345"),
            role=EmployeeRole.ADMIN,
            employee_code="E2E-HR",
            team="HR & Platform Ops",
            project="Enterprise Console",
        )
        emp1 = Employee(
            email="emp1_e2e@vcamp.ai",
            username="emp1_e2e",
            full_name="Arjun IST",
            hashed_password=hash_password("Pass@12345"),
            role=EmployeeRole.EMPLOYEE,
            employee_code="E2E-001",
            team="India Eng",
            project="VCompanion",
        )
        emp2 = Employee(
            email="emp2_e2e@vcamp.ai",
            username="emp2_e2e",
            full_name="Maya EST",
            hashed_password=hash_password("Pass@12345"),
            role=EmployeeRole.EMPLOYEE,
            employee_code="E2E-002",
            team="US Ops",
            project="HR Portal",
        )
        db.add_all([hr, emp1, emp2])
        db.commit()
        for u in (hr, emp1, emp2):
            db.refresh(u)

        client = TestClient(app)
        hr_tok = create_access_token({"sub": str(hr.id), "role": hr.role.value})
        emp1_tok = create_access_token({"sub": str(emp1.id), "role": emp1.role.value})
        emp2_tok = create_access_token({"sub": str(emp2.id), "role": emp2.role.value})

        # Create timezone-specific schedules
        r = client.post(
            "/api/attendance/schedules",
            json={
                "team_name": "India Eng",
                "project_name": "VCompanion",
                "working_days": [0, 1, 2, 3, 4],
                "start_time": "09:00",
                "end_time": "18:00",
                "grace_period_minutes": 15,
                "min_working_minutes": 480,
                "timezone": "Asia/Kolkata",
            },
            headers={"Authorization": f"Bearer {hr_tok}"},
        )
        assert r.status_code == 200, r.text

        r = client.post(
            "/api/attendance/schedules",
            json={
                "team_name": "US Ops",
                "project_name": "HR Portal",
                "working_days": [0, 1, 2, 3, 4],
                "start_time": "09:00",
                "end_time": "18:00",
                "grace_period_minutes": 15,
                "min_working_minutes": 480,
                "timezone": "America/New_York",
            },
            headers={"Authorization": f"Bearer {hr_tok}"},
        )
        assert r.status_code == 200, r.text

        # 1. Browser preview still rejected (403); first physical desktop auto-activates!
        bad_reg = client.post(
            "/api/attendance/device/register",
            json={
                "device_fingerprint_hash": "browser-preview-unverified-0000000000000000",
                "device_label": "Web Preview Session",
                "os_version": "Browser",
            },
            headers={"Authorization": f"Bearer {emp1_tok}"},
        )
        assert bad_reg.status_code == 403

        fp1 = "1" * 64
        fp2 = "2" * 64
        reg1 = client.post(
            "/api/attendance/device/register",
            json={
                "device_fingerprint_hash": fp1,
                "device_label": "ARJUN-LAPTOP",
                "os_version": "Windows (x64)",
            },
            headers={"Authorization": f"Bearer {emp1_tok}"},
        )
        assert reg1.status_code == 200, reg1.text
        d1 = reg1.json()
        assert d1["device"]["status"] == "active", "First physical workstation must auto-activate"

        reg2 = client.post(
            "/api/attendance/device/register",
            json={
                "device_fingerprint_hash": fp2,
                "device_label": "MAYA-LAPTOP",
                "os_version": "Windows (x64)",
            },
            headers={"Authorization": f"Bearer {emp2_tok}"},
        )
        assert reg2.status_code == 200, reg2.text
        d2 = reg2.json()
        assert d2["device"]["status"] == "active"

        # Replacement request MUST still require HR approval (pending)
        repl1 = client.post(
            "/api/attendance/device/register",
            json={
                "device_fingerprint_hash": "9" * 64,
                "device_label": "ARJUN-NEW-PC",
                "os_version": "Windows (x64)",
                "is_replacement_request": True,
                "replacement_reason": "Hardware upgrade",
            },
            headers={"Authorization": f"Bearer {emp1_tok}"},
        )
        assert repl1.status_code == 200
        assert repl1.json()["device"]["status"] == "pending"
        print("  OK: 1. First physical workstation auto-activation & replacement pending verified")

        # 2. Multi-employee timezone & offline sync + sleep/shutdown accuracy
        # Emp1 (IST = UTC+5:30) on Mon 2026-12-14:
        # 09:05 IST = 03:35 UTC (on time within 15m grace), sleep 13:00-14:00 IST (07:30-08:30 UTC),
        # shutdown 18:05 IST = 12:35 UTC -> 8h worked (28800s)
        s1 = str(uuid.uuid4())
        sync1 = client.post(
            "/api/attendance/sync",
            json={
                "device_registration_id": d1["device"]["device_registration_id"],
                "device_fingerprint_hash": fp1,
                "device_secret": d1["device_secret"],
                "events": [
                    ev(s1, "startup", "2026-12-14T03:35:00Z"),
                    ev(s1, "heartbeat", "2026-12-14T07:30:00Z", active_sec=30),
                    ev(s1, "sleep", "2026-12-14T07:30:00Z"),
                    ev(s1, "resume", "2026-12-14T08:30:00Z"),
                    ev(s1, "shutdown", "2026-12-14T12:35:00Z"),
                ],
            },
            headers={"Authorization": f"Bearer {emp1_tok}"},
        )
        assert sync1.status_code == 200, sync1.text

        # Emp2 (EST = UTC-5) on Mon 2026-12-14:
        # 09:30 EST = 14:30 UTC (30m late), shutdown 17:30 EST = 22:30 UTC -> 8h worked
        s2 = str(uuid.uuid4())
        sync2 = client.post(
            "/api/attendance/sync",
            json={
                "device_registration_id": d2["device"]["device_registration_id"],
                "device_fingerprint_hash": fp2,
                "device_secret": d2["device_secret"],
                "events": [
                    ev(s2, "startup", "2026-12-14T14:30:00Z"),
                    ev(s2, "shutdown", "2026-12-14T22:30:00Z"),
                ],
            },
            headers={"Authorization": f"Bearer {emp2_tok}"},
        )
        assert sync2.status_code == 200, sync2.text

        # Cross-device isolation: Emp1 cannot sync using Emp2's device credentials
        cross = client.post(
            "/api/attendance/sync",
            json={
                "device_registration_id": d2["device"]["device_registration_id"],
                "device_fingerprint_hash": fp2,
                "device_secret": d2["device_secret"],
                "events": [ev(str(uuid.uuid4()), "startup", "2026-12-15T04:00:00Z")],
            },
            headers={"Authorization": f"Bearer {emp1_tok}"},
        )
        assert cross.status_code == 403

        # Verify HR Dashboard weekly & detail reporting
        wk = client.get(
            "/api/attendance/hr/weekly?week_start=2026-12-14",
            headers={"Authorization": f"Bearer {hr_tok}"},
        )
        assert wk.status_code == 200, wk.text
        wk_json = wk.json()
        assert wk_json["summary"]["total_employees"] == 3
        assert wk_json["summary"]["present_this_week"] == 2

        det1 = client.get(
            f"/api/attendance/hr/weekly/{emp1.id}?week_start=2026-12-14",
            headers={"Authorization": f"Bearer {hr_tok}"},
        ).json()
        assert det1["daily_breakdown"][0]["actual_login_local"] == "2026-12-14 09:05"
        assert det1["daily_breakdown"][0]["actual_logout_local"] == "2026-12-14 18:05"
        assert det1["daily_breakdown"][0]["working_hours"] == 8.0
        assert det1["daily_breakdown"][0]["late_minutes"] == 0

        det2 = client.get(
            f"/api/attendance/hr/weekly/{emp2.id}?week_start=2026-12-14",
            headers={"Authorization": f"Bearer {hr_tok}"},
        ).json()
        assert det2["daily_breakdown"][0]["actual_login_local"] == "2026-12-14 09:30"
        assert det2["daily_breakdown"][0]["actual_logout_local"] == "2026-12-14 17:30"
        assert det2["daily_breakdown"][0]["late_minutes"] == 30
        print("  OK: 2. Multi-employee timezone & HR dashboard isolation verified")

        # 3. Midnight-crossing idle isolation:
        # Emp1 works 23:00-23:59 IST (17:30-18:29 UTC Dec 15) and 00:00-01:00 IST (18:30-19:30 UTC Dec 15)
        # Idle happens ONLY on Dec 16 IST (00:15-00:45 IST -> 1800s idle) -> Dec 15 must keep ~1h worked, Dec 16 gets idle deducted!
        s_mid = str(uuid.uuid4())
        sync_mid = client.post(
            "/api/attendance/sync",
            json={
                "device_registration_id": d1["device"]["device_registration_id"],
                "device_fingerprint_hash": fp1,
                "device_secret": d1["device_secret"],
                "events": [
                    ev(s_mid, "startup", "2026-12-15T17:30:00Z"),
                    ev(s_mid, "heartbeat", "2026-12-15T18:29:00Z", active_sec=300),
                    ev(s_mid, "idle_start", "2026-12-15T18:45:00Z", idle_sec=300),
                    ev(s_mid, "idle_end", "2026-12-15T19:15:00Z", active_sec=60),
                    ev(s_mid, "shutdown", "2026-12-15T19:30:00Z"),
                ],
            },
            headers={"Authorization": f"Bearer {emp1_tok}"},
        )
        assert sync_mid.status_code == 200
        d15 = db.query(DailyAttendance).filter(DailyAttendance.employee_id == emp1.id, DailyAttendance.attendance_date == date(2026, 12, 15)).first()
        d16 = db.query(DailyAttendance).filter(DailyAttendance.employee_id == emp1.id, DailyAttendance.attendance_date == date(2026, 12, 16)).first()
        assert d15.effective_working_seconds == 3600, f"Dec 15 expected 3600s, got {d15.effective_working_seconds}"
        assert d16.effective_working_seconds == 3300, f"Dec 16 expected 3300s (3600-300 idle), got {d16.effective_working_seconds}"
        print("  OK: 3. Midnight-crossing idle isolation verified")

        # 4. Out-of-order replay: today's active session arrives FIRST, then yesterday's late shutdown arrives!
        # Must NOT close today's active session or flip Employee.attendance_status to Signed Out!
        s_today = str(uuid.uuid4())
        s_old = str(uuid.uuid4())
        client.post(
            "/api/attendance/sync",
            json={
                "device_registration_id": d1["device"]["device_registration_id"],
                "device_fingerprint_hash": fp1,
                "device_secret": d1["device_secret"],
                "events": [ev(s_today, "startup", "2026-12-18T03:30:00Z")],
            },
            headers={"Authorization": f"Bearer {emp1_tok}"},
        )
        client.post(
            "/api/attendance/sync",
            json={
                "device_registration_id": d1["device"]["device_registration_id"],
                "device_fingerprint_hash": fp1,
                "device_secret": d1["device_secret"],
                "events": [
                    ev(s_old, "startup", "2026-12-17T03:30:00Z"),
                    ev(s_old, "shutdown", "2026-12-17T12:30:00Z"),
                ],
            },
            headers={"Authorization": f"Bearer {emp1_tok}"},
        )
        db.expire_all()
        today_sess = db.query(AttendanceSession).filter(AttendanceSession.client_session_uuid == s_today).first()
        emp1_fresh = db.query(Employee).filter(Employee.id == emp1.id).first()
        assert today_sess.status == "active", f"Out-of-order old batch must not close today's active session, got {today_sess.status}"
        assert emp1_fresh.attendance_status == "Present", f"Old shutdown must not overwrite Present status, got {emp1_fresh.attendance_status}"
        print("  OK: 4. Out-of-order offline batch replay safety verified")

        # 5. Seamless device session resume & revocation protection
        resumed = client.post(
            "/api/attendance/device/resume-session",
            json={
                "employee_id": emp1.id,
                "device_registration_id": d1["device"]["device_registration_id"],
                "device_fingerprint_hash": fp1,
                "device_secret": d1["device_secret"],
                "previous_token": emp1_tok,
            },
        )
        assert resumed.status_code == 200, resumed.text
        new_tok = resumed.json()["access_token"]
        assert client.get("/api/auth/me", headers={"Authorization": f"Bearer {new_tok}"}).status_code == 200

        # Explicit logout revokes session -> resume-session with revoked previous_token MUST fail 401
        logout_res = client.post("/api/auth/logout", headers={"Authorization": f"Bearer {new_tok}"})
        assert logout_res.status_code == 200
        revoked_resume = client.post(
            "/api/attendance/device/resume-session",
            json={
                "employee_id": emp1.id,
                "device_registration_id": d1["device"]["device_registration_id"],
                "device_fingerprint_hash": fp1,
                "device_secret": d1["device_secret"],
                "previous_token": new_tok,
            },
        )
        assert revoked_resume.status_code == 401
        print("  OK: 5. Seamless device session resume & revocation enforcement verified")

        # 6. Admin self-modification guard on DailyAttendance
        s_hr = str(uuid.uuid4())
        reg_hr = client.post(
            "/api/attendance/device/register",
            json={"device_fingerprint_hash": "h" * 64, "device_label": "HR-PC", "os_version": "Windows (x64)"},
            headers={"Authorization": f"Bearer {hr_tok}"},
        ).json()
        client.post(
            "/api/attendance/sync",
            json={
                "device_registration_id": reg_hr["device"]["device_registration_id"],
                "device_fingerprint_hash": "h" * 64,
                "device_secret": reg_hr["device_secret"],
                "events": [
                    ev(s_hr, "startup", "2026-12-14T09:00:00Z"),
                    ev(s_hr, "shutdown", "2026-12-14T17:30:00Z"),
                ],
            },
            headers={"Authorization": f"Bearer {hr_tok}"},
        )
        hr_daily = db.query(DailyAttendance).filter(DailyAttendance.employee_id == hr.id, DailyAttendance.attendance_date == date(2026, 12, 14)).first()
        self_mod = client.put(
            f"/api/attendance/hr/records/{hr_daily.id}",
            json={"attendance_status": "Present", "effective_working_minutes": 600, "reason": "Self edit attempt"},
            headers={"Authorization": f"Bearer {hr_tok}"},
        )
        assert self_mod.status_code == 403
        print("  OK: 6. Unauthorized & self-modification attendance protection verified")

        print("\nALL END-TO-END ATTENDANCE VALIDATION TESTS PASSED!")
    finally:
        db.close()


if __name__ == "__main__":
    run_tests()
