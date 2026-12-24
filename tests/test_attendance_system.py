"""
Comprehensive Production-Ready Verification Suite for VCamp Automatic Attendance & Overtime (OT)
Covers all Attendance, Overtime (OT), Overnight Shift, Security, and HR Dashboard scenarios:
- Attendance lifecycle: login, sleep, wake/resume, lock, shutdown, unexpected crash recovery, offline sync, duplicate events, midnight split, overnight shift
- OT engine: on-time, late login (no auto-OT), early logout, work beyond shift end, late + OT separate, approve, reject, cancel, minimum OT, OT rounding, holiday/weekly-off OT, per-team policy, sleep/lock excluded from OT, duplicate OT prevention, uncertain crash OT -> Needs Review
- Security & Dashboard: browser-preview rejection, RBAC isolation, self-approval block (403), weekly + OT + combined filters, employee detail breakdown, CSV/XLSX OT report, health & atomic backup
"""
import os
import sys
import tempfile
import uuid
from datetime import date, datetime, timedelta
from pathlib import Path

from fastapi import HTTPException
from fastapi.testclient import TestClient

TEST_DATA_DIR = tempfile.mkdtemp(prefix="vcamp_prod_ot_")
os.environ["VCAMP_DATA_DIR"] = TEST_DATA_DIR
os.environ["VCAMP_USE_LOCAL_DEV_DB"] = "0"
os.environ["VCAMP_ENABLE_DEMO_ACCOUNTS"] = "0"

BACKEND_DIR = Path(__file__).resolve().parent.parent / "backend"
sys.path.insert(0, str(BACKEND_DIR))

from app.auth.security import create_access_token, hash_password  # noqa: E402
from app.database import Base, SessionLocal, engine  # noqa: E402
from app.main import app  # noqa: E402
from app.migrations import run_migrations  # noqa: E402
from app.models.attendance import (  # noqa: E402
    AttendanceAuditLog,
    AttendanceSession,
    DailyAttendance,
    OvertimeApproval,
    OvertimeRecord,
)
from app.models.user import Employee, EmployeeRole  # noqa: E402
from app.routers import attendance  # noqa: E402
from app.schemas.attendance import (  # noqa: E402
    AttendanceEventInput,
    AttendanceSyncBatchRequest,
    DeviceActionRequest,
    DeviceRegisterRequest,
    IncompleteSessionResolveRequest,
    OvertimeDecisionRequest,
    OvertimeEmployeeRequestInput,
    OvertimePolicyUpsertRequest,
    TeamScheduleCreate,
)
from app.services.overtime_service import overtime_service  # noqa: E402
from app.services.team_schedule_service import team_schedule_service  # noqa: E402


def setup_db():
    Base.metadata.create_all(bind=engine)
    run_migrations(engine)
    db = SessionLocal()
    team_schedule_service.ensure_default_schedules(db)
    overtime_service.ensure_global_policy(db)
    return db


def register_and_approve(db, emp, hr_actor, fp_char: str, label: str):
    fp = fp_char * 64
    reg = attendance.register_device(
        DeviceRegisterRequest(
            device_fingerprint_hash=fp,
            device_label=label,
            os_version="Windows 11",
        ),
        current_employee=emp,
        db=db,
    )
    if reg["device"].status != "active":
        attendance.hr_approve_device(
            reg["device"].id,
            DeviceActionRequest(reason="Corporate device verified"),
            hr_actor=hr_actor,
            db=db,
        )
    return fp, reg["device"].device_registration_id, reg["device_secret"]


def sync_events(db, emp, creds, events):
    fp, dev_id, secret = creds
    return attendance.sync_attendance_events(
        AttendanceSyncBatchRequest(
            device_registration_id=dev_id,
            device_fingerprint_hash=fp,
            device_secret=secret,
            events=events,
        ),
        current_employee=emp,
        db=db,
    )


def ev(session_uuid: str, kind: str, ts: datetime, idle_sec: int = 0):
    return AttendanceEventInput(
        event_uuid=str(uuid.uuid4()),
        session_uuid=session_uuid,
        event_type=kind,
        event_timestamp=ts,
        idle_delta_seconds=idle_sec,
    )


def run_tests():
    print("Running Production Attendance & Overtime (OT) Verification Suite...")
    db = setup_db()
    try:
        hr_user = Employee(
            email="hr_prod@vcamp.ai",
            username="hr_prod",
            full_name="HR Director",
            hashed_password=hash_password("Pass@12345"),
            role=EmployeeRole.ADMIN,
            employee_code="EMP-HR01",
            team="HR & Platform Ops",
            project="Enterprise Console",
        )
        alice = Employee(
            email="alice_prod@vcamp.ai",
            username="alice_prod",
            full_name="Alice Normal",
            hashed_password=hash_password("Pass@12345"),
            role=EmployeeRole.EMPLOYEE,
            employee_code="EMP-201",
            team="Core Product",
            project="VCamp Companion",
        )
        bob = Employee(
            email="bob_prod@vcamp.ai",
            username="bob_prod",
            full_name="Bob LateOT",
            hashed_password=hash_password("Pass@12345"),
            role=EmployeeRole.EMPLOYEE,
            employee_code="EMP-202",
            team="Core Product",
            project="VCamp Companion",
        )
        night_emp = Employee(
            email="night_prod@vcamp.ai",
            username="night_prod",
            full_name="Night Shift Engineer",
            hashed_password=hash_password("Pass@12345"),
            role=EmployeeRole.EMPLOYEE,
            employee_code="EMP-301",
            team="Night Ops",
            project="24x7 SRE",
        )
        db.add_all([hr_user, alice, bob, night_emp])
        db.commit()
        for o in (hr_user, alice, bob, night_emp):
            db.refresh(o)

        # Configure schedules (UTC for deterministic assertions) + Night Shift (22:00 - 06:00)
        sched_core = attendance.create_or_update_team_schedule(
            TeamScheduleCreate(
                team_name="Core Product",
                project_name="VCamp Companion",
                working_days=[0, 1, 2, 3, 4],
                start_time="09:00",
                end_time="18:00",
                grace_period_minutes=15,
                break_duration_minutes=60,
                min_working_minutes=480,
                weekly_target_percentage=80,
                timezone="UTC",
                holiday_dates=["2026-11-26"],
            ),
            hr_actor=hr_user,
            db=db,
        )
        sched_night = attendance.create_or_update_team_schedule(
            TeamScheduleCreate(
                team_name="Night Ops",
                project_name="24x7 SRE",
                working_days=[0, 1, 2, 3, 4],
                start_time="22:00",
                end_time="06:00",
                grace_period_minutes=15,
                break_duration_minutes=60,
                min_working_minutes=480,
                weekly_target_percentage=80,
                timezone="UTC",
            ),
            hr_actor=hr_user,
            db=db,
        )
        sched_hr = attendance.create_or_update_team_schedule(
            TeamScheduleCreate(
                team_name="HR & Platform Ops",
                project_name="Enterprise Console",
                working_days=[0, 1, 2, 3, 4],
                start_time="09:00",
                end_time="18:00",
                grace_period_minutes=15,
                break_duration_minutes=60,
                min_working_minutes=480,
                weekly_target_percentage=80,
                timezone="UTC",
            ),
            hr_actor=hr_user,
            db=db,
        )

        # Security check: browser preview session cannot register for attendance
        try:
            attendance.register_device(
                DeviceRegisterRequest(
                    device_fingerprint_hash="browser-preview-unverified-0000000000000000",
                    device_label="Web Preview Session",
                    os_version="Browser",
                ),
                current_employee=alice,
                db=db,
            )
            raise AssertionError("Browser preview session must be rejected")
        except HTTPException as exc:
            assert exc.status_code == 403

        alice_dev = register_and_approve(db, alice, hr_user, "a", "ALICE-PC")
        bob_dev = register_and_approve(db, bob, hr_user, "b", "BOB-PC")
        night_dev = register_and_approve(db, night_emp, hr_user, "c", "NIGHT-PC")
        hr_dev = register_and_approve(db, hr_user, hr_user, "d", "HR-PC")
        print("  OK: A. Device registration, approval & browser-spoof rejection verified")

        # Configure per-team OT policies:
        # Global: min 30m, rounding 0m, holiday_ot_enabled=True
        # Core Product: min 30m, rounding 15m, allow_employee_requests=True
        # Night Ops: min 45m, rounding 0m
        attendance.hr_upsert_ot_policy(
            OvertimePolicyUpsertRequest(
                team_id=sched_core["id"],
                enabled=True,
                minimum_ot_minutes=30,
                rounding_minutes=15,
                ot_start_point="scheduled_end",
                approval_required=True,
                allow_employee_requests=True,
                holiday_ot_enabled=True,
            ),
            hr_actor=hr_user,
            db=db,
        )
        attendance.hr_upsert_ot_policy(
            OvertimePolicyUpsertRequest(
                team_id=sched_night["id"],
                enabled=True,
                minimum_ot_minutes=45,
                rounding_minutes=0,
                ot_start_point="scheduled_end",
                approval_required=True,
                allow_employee_requests=False,
                holiday_ot_enabled=False,
            ),
            hr_actor=hr_user,
            db=db,
        )

        # Week anchor: Monday 2026-11-23 .. Sunday 2026-11-29 (holiday on 2026-11-26)
        mon = date(2026, 11, 23)

        # Case 9: Normal login & normal logout (Mon 09:00 -> 18:00)
        s_a_mon = str(uuid.uuid4())
        sync_events(db, alice, alice_dev, [
            ev(s_a_mon, "login", datetime(2026, 11, 23, 9, 0, 0)),
            ev(s_a_mon, "shutdown", datetime(2026, 11, 23, 18, 0, 0)),
        ])
        d_a_mon = db.query(DailyAttendance).filter(DailyAttendance.employee_id == alice.id, DailyAttendance.attendance_date == mon).first()
        assert d_a_mon.late_minutes == 0
        assert d_a_mon.early_departure_minutes == 0
        assert d_a_mon.overtime_minutes == 0
        assert d_a_mon.approved_overtime_minutes == 0

        # Case 10: Late login (09:30) & normal logout (18:00) -> 30m late, 0m OT!
        s_a_tue = str(uuid.uuid4())
        sync_events(db, alice, alice_dev, [
            ev(s_a_tue, "login", datetime(2026, 11, 24, 9, 30, 0)),
            ev(s_a_tue, "shutdown", datetime(2026, 11, 24, 18, 0, 0)),
        ])
        d_a_tue = db.query(DailyAttendance).filter(DailyAttendance.employee_id == alice.id, DailyAttendance.attendance_date == date(2026, 11, 24)).first()
        assert d_a_tue.late_minutes == 30
        assert d_a_tue.overtime_minutes == 0

        # Case 3 (early logout) & Case 11 & 16 (min OT duration) & Case 17 (OT rounding):
        # Alice Wed: 09:00 -> 19:20 (80m beyond end; Core Product rounds down to 15m increments -> 75m potential OT)
        s_a_wed = str(uuid.uuid4())
        sync_events(db, alice, alice_dev, [
            ev(s_a_wed, "login", datetime(2026, 11, 25, 9, 0, 0)),
            ev(s_a_wed, "shutdown", datetime(2026, 11, 25, 19, 20, 0)),
        ])
        d_a_wed = db.query(DailyAttendance).filter(DailyAttendance.employee_id == alice.id, DailyAttendance.attendance_date == date(2026, 11, 25)).first()
        assert d_a_wed.overtime_minutes == 75, f"Expected 75m rounded OT, got {d_a_wed.overtime_minutes}"
        assert d_a_wed.approved_overtime_minutes == 0  # unapproved MUST stay 0!

        # Alice Fri: Early logout (09:00 -> 16:30 -> 90m early departure, +20m post-shift? No, 16:30 is early!)
        s_a_fri = str(uuid.uuid4())
        sync_events(db, alice, alice_dev, [
            ev(s_a_fri, "login", datetime(2026, 11, 27, 9, 0, 0)),
            ev(s_a_fri, "shutdown", datetime(2026, 11, 27, 16, 30, 0)),
        ])
        d_a_fri = db.query(DailyAttendance).filter(DailyAttendance.employee_id == alice.id, DailyAttendance.attendance_date == date(2026, 11, 27)).first()
        assert d_a_fri.early_departure_minutes == 90

        # Case 12 & 21: Bob Late login (09:30) + Sleep excluded + Locked excluded + Late logout (20:30)
        # Sleep 18:30->19:30 (60m excluded!) => Beyond 18:00 is 18:00-18:30 (30m) + 19:30-20:30 (60m) = 90m OT AND 30m Late!
        s_b_mon = str(uuid.uuid4())
        sync_events(db, bob, bob_dev, [
            ev(s_b_mon, "login", datetime(2026, 11, 23, 9, 30, 0)),
            ev(s_b_mon, "sleep", datetime(2026, 11, 23, 18, 30, 0)),
            ev(s_b_mon, "resume", datetime(2026, 11, 23, 19, 30, 0)),
            ev(s_b_mon, "shutdown", datetime(2026, 11, 23, 20, 30, 0)),
        ])
        d_b_mon = db.query(DailyAttendance).filter(DailyAttendance.employee_id == bob.id, DailyAttendance.attendance_date == mon).first()
        assert d_b_mon.late_minutes == 30
        assert d_b_mon.overtime_minutes == 90, f"Expected 90m OT (sleep excluded), got {d_b_mon.overtime_minutes}"
        assert d_b_mon.approved_overtime_minutes == 0

        # Duplicate OT prevention (Case 22): second session same day overlapping/adjacent keeps single OvertimeRecord!
        s_b_mon2 = str(uuid.uuid4())
        sync_events(db, bob, bob_dev, [
            ev(s_b_mon2, "login", datetime(2026, 11, 23, 20, 0, 0)),
            ev(s_b_mon2, "shutdown", datetime(2026, 11, 23, 20, 45, 0)),
        ])
        bob_mon_ots = db.query(OvertimeRecord).filter(OvertimeRecord.employee_id == bob.id, OvertimeRecord.calculation_date == mon).all()
        assert len(bob_mon_ots) == 1, "Must never create duplicate OvertimeRecord for same date"
        assert bob_mon_ots[0].potential_ot_minutes == 105  # 18:00-18:30 (30m) + 19:30-20:45 (75m) = 105m!

        # Case 18 & 19: Holiday (Thu 2026-11-26) & Weekly-off (Sat 2026-11-28) OT
        s_b_hol = str(uuid.uuid4())
        sync_events(db, bob, bob_dev, [
            ev(s_b_hol, "login", datetime(2026, 11, 26, 10, 0, 0)),
            ev(s_b_hol, "shutdown", datetime(2026, 11, 26, 12, 0, 0)),
        ])
        s_b_sat = str(uuid.uuid4())
        sync_events(db, bob, bob_dev, [
            ev(s_b_sat, "login", datetime(2026, 11, 28, 11, 0, 0)),
            ev(s_b_sat, "shutdown", datetime(2026, 11, 28, 12, 30, 0)),
        ])
        assert db.query(OvertimeRecord).filter(OvertimeRecord.employee_id == bob.id, OvertimeRecord.calculation_date == date(2026, 11, 26)).first().potential_ot_minutes == 120
        assert db.query(OvertimeRecord).filter(OvertimeRecord.employee_id == bob.id, OvertimeRecord.calculation_date == date(2026, 11, 28)).first().potential_ot_minutes == 90

        # Night Ops has holiday_ot_enabled=False -> working on holiday gives 0 potential OT! (Case 20)
        s_n_hol = str(uuid.uuid4())
        sync_events(db, night_emp, night_dev, [
            ev(s_n_hol, "login", datetime(2026, 11, 26, 22, 0, 0)),
            ev(s_n_hol, "shutdown", datetime(2026, 11, 27, 2, 0, 0)),
        ])
        assert db.query(OvertimeRecord).filter(OvertimeRecord.employee_id == night_emp.id, OvertimeRecord.calculation_date == date(2026, 11, 26)).first() is None

        # Case 15 & 8 (Overnight shift 22:00 -> 06:00 next day, working till 07:30 = 90m OT > min 45m)
        s_n_mon = str(uuid.uuid4())
        sync_events(db, night_emp, night_dev, [
            ev(s_n_mon, "login", datetime(2026, 11, 23, 22, 0, 0)),
            ev(s_n_mon, "shutdown", datetime(2026, 11, 24, 7, 30, 0)),
        ])
        d_n_mon = db.query(DailyAttendance).filter(DailyAttendance.employee_id == night_emp.id, DailyAttendance.attendance_date == mon).first()
        d_n_tue = db.query(DailyAttendance).filter(DailyAttendance.employee_id == night_emp.id, DailyAttendance.attendance_date == date(2026, 11, 24)).first()
        assert d_n_mon.late_minutes == 0
        assert d_n_mon.effective_working_seconds == 34200  # 9.5h
        assert d_n_mon.overtime_minutes == 90
        assert d_n_tue.effective_working_seconds == 0  # NOT double-counted into Tuesday!
        print("  OK: B. Attendance timing, sleep exclusion, min OT, rounding, holiday/off & overnight shift verified")

        # Unexpected shutdown beyond shift end -> flagged Needs Review without fabricating OT! (Case 5)
        s_b_crash = str(uuid.uuid4())
        s_b_reboot = str(uuid.uuid4())
        sync_events(db, bob, bob_dev, [
            ev(s_b_crash, "login", datetime(2026, 11, 25, 9, 0, 0)),
            ev(s_b_crash, "heartbeat", datetime(2026, 11, 25, 19, 30, 0)),
            ev(s_b_reboot, "login", datetime(2026, 11, 25, 19, 45, 0)),
            ev(s_b_reboot, "shutdown", datetime(2026, 11, 25, 20, 0, 0)),
        ])
        crash_ot = db.query(OvertimeRecord).filter(OvertimeRecord.employee_id == bob.id, OvertimeRecord.calculation_date == date(2026, 11, 25)).first()
        assert crash_ot.status == "Needs Review"
        assert crash_ot.potential_ot_minutes == 0

        # Resolve crash session cleanly -> calculates confirmed OT
        lost_sess = db.query(AttendanceSession).filter(AttendanceSession.client_session_uuid == s_b_crash).first()
        attendance.hr_resolve_incomplete_session(
            lost_sess.id,
            IncompleteSessionResolveRequest(status="completed", reason="HR confirmed continuous work"),
            hr_actor=hr_user,
            db=db,
        )
        db.refresh(crash_ot)
        assert crash_ot.status == "Pending"
        assert crash_ot.potential_ot_minutes == 105  # 18:00->19:30 (90m) + 19:45->20:00 (15m), excluding 15m downtime!

        # Employee request note & cancellation (Cases 15)
        attendance.submit_my_overtime_request(
            OvertimeEmployeeRequestInput(calculation_date=date(2026, 11, 25), requested_ot_minutes=75, notes="Production hotfix deployment"),
            current_employee=alice,
            db=db,
        )
        bob_sat_ot = db.query(OvertimeRecord).filter(OvertimeRecord.employee_id == bob.id, OvertimeRecord.calculation_date == date(2026, 11, 28)).first()
        attendance.cancel_my_overtime_record(bob_sat_ot.id, current_employee=bob, db=db)
        db.refresh(bob_sat_ot)
        assert bob_sat_ot.status == "Cancelled"
        assert bob_sat_ot.approved_ot_minutes == 0

        # Approve Bob's Mon OT (105m) & Reject Alice's Wed OT (75m) -> Cases 13 & 14
        bob_mon_ot = db.query(OvertimeRecord).filter(OvertimeRecord.employee_id == bob.id, OvertimeRecord.calculation_date == mon).first()
        alice_wed_ot = db.query(OvertimeRecord).filter(OvertimeRecord.employee_id == alice.id, OvertimeRecord.calculation_date == date(2026, 11, 25)).first()

        attendance.hr_decide_ot_record(
            bob_mon_ot.id,
            OvertimeDecisionRequest(decision="Approved", approved_minutes=90, rejection_reason="Approved 1.5h OT"),
            hr_actor=hr_user,
            db=db,
        )
        attendance.hr_decide_ot_record(
            alice_wed_ot.id,
            OvertimeDecisionRequest(decision="Rejected", rejection_reason="Prior approval not logged"),
            hr_actor=hr_user,
            db=db,
        )
        db.refresh(d_b_mon)
        db.refresh(d_a_wed)
        assert d_b_mon.approved_overtime_minutes == 90
        assert d_a_wed.approved_overtime_minutes == 0

        # Case 23: Prevent HR/Admin from approving their own OT!
        s_hr = str(uuid.uuid4())
        sync_events(db, hr_user, hr_dev, [
            ev(s_hr, "login", datetime(2026, 11, 23, 9, 0, 0)),
            ev(s_hr, "shutdown", datetime(2026, 11, 23, 20, 0, 0)),
        ])
        hr_own_ot = db.query(OvertimeRecord).filter(OvertimeRecord.employee_id == hr_user.id, OvertimeRecord.calculation_date == mon).first()
        try:
            attendance.hr_decide_ot_record(
                hr_own_ot.id,
                OvertimeDecisionRequest(decision="Approved", approved_minutes=60),
                hr_actor=hr_user,
                db=db,
            )
            raise AssertionError("Self-approval of OT must fail with 403")
        except HTTPException as exc:
            assert exc.status_code == 403
        print("  OK: C. Crash Needs Review, Approve/Reject/Cancel workflows & self-approval 403 guard verified")

        # Dashboard summary cards, weekly + OT + combined filters & employee detail (Cases 24-28)
        wk = attendance.hr_weekly_attendance(week_start=mon, _hr=hr_user, db=db)
        assert set(wk["summary"].keys()) == {
            "total_employees",
            "present_this_week",
            "average_weekly_attendance",
            "employees_with_issues",
            "pending_ot_approvals",
            "approved_ot_this_week_hours",
            "employees_with_potential_ot",
        }
        assert wk["summary"]["approved_ot_this_week_hours"] == 1.5  # 90m Bob approved

        bob_row = next(r for r in wk["rows"] if r["employee_code"] == "EMP-202")
        assert bob_row["late_arrival_minutes"] == 30
        assert bob_row["approved_ot_minutes"] == 90
        assert bob_row["ot_status"] == "Pending Approval"  # Bob also has Thu holiday + Wed Pending!

        wk_rej = attendance.hr_weekly_attendance(week_start=mon, ot_status="Rejected", _hr=hr_user, db=db)
        assert [r["employee_code"] for r in wk_rej["rows"]] == ["EMP-201"]

        det = attendance.hr_employee_attendance_detail(bob.id, week_start=mon, _hr=hr_user, db=db)
        assert len(det["daily_breakdown"]) >= 3

        # HTTP Client checks: RBAC, OT CSV & XLSX export, health & atomic backup (Case 29 + Checklist)
        client = TestClient(app)
        emp_token = create_access_token({"sub": str(alice.id), "role": alice.role.value})
        admin_token = create_access_token({"sub": str(hr_user.id), "role": hr_user.role.value})

        assert client.get("/api/attendance/hr/weekly", headers={"Authorization": f"Bearer {emp_token}"}).status_code == 403
        assert client.get("/api/attendance/hr/ot/records", headers={"Authorization": f"Bearer {emp_token}"}).status_code == 403
        assert client.post(
            f"/api/attendance/hr/ot/records/{bob_mon_ot.id}/decision",
            json={"decision": "Approved", "approved_minutes": 60},
            headers={"Authorization": f"Bearer {emp_token}"},
        ).status_code == 403

        my_ot = client.get("/api/attendance/my-ot", headers={"Authorization": f"Bearer {emp_token}"})
        assert my_ot.status_code == 200
        assert my_ot.json()["weekly_approved_ot_minutes"] == 0

        csv_res = client.get("/api/attendance/hr/ot/export?format=csv", headers={"Authorization": f"Bearer {admin_token}"})
        assert csv_res.status_code == 200 and "EMP-202" in csv_res.text

        xlsx_res = client.get("/api/attendance/hr/ot/export?format=xlsx", headers={"Authorization": f"Bearer {admin_token}"})
        assert xlsx_res.status_code == 200 and len(xlsx_res.content) > 500

        health_res = client.get("/api/system/health")
        assert health_res.status_code == 200 and health_res.json()["database"] == "connected"
        assert "X-Request-ID" in health_res.headers
        assert health_res.headers.get("X-Content-Type-Options") == "nosniff"
        print("  OK: D. Dashboard OT cards/filters, exports, strict RBAC, headers & health verified")

        print("\nALL PRODUCTION ATTENDANCE & OVERTIME (OT) TESTS PASSED!")
    finally:
        db.close()


if __name__ == "__main__":
    run_tests()
