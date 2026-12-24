import threading
import time as _time
from collections import deque
from datetime import date, datetime, timedelta
from typing import Annotated, Dict, List, Optional
from fastapi import APIRouter, Depends, HTTPException, Query, Response, status
from sqlalchemy.orm import Session

from ..auth.dependencies import get_current_employee, require_admin
from ..auth.security import create_access_token
from ..database import get_db
from ..models.attendance import (
    AttendanceAuditLog,
    AttendanceException,
    AttendanceSession,
    DailyAttendance,
    EmployeeDevice,
    EmployeeLeaveRecord,
    TeamSchedule,
)
from ..models.user import AuditLog, Employee, EmployeeRole, EmployeeSession
from ..schemas.attendance import (
    AttendanceCorrectionRequest,
    AttendanceExceptionCreateRequest,
    AttendanceSyncBatchRequest,
    DeviceActionRequest,
    DeviceRegisterRequest,
    DeviceRegisterResponse,
    DeviceResponse,
    DeviceResumeSessionRequest,
    DeviceVerifyRequest,
    EmployeeAllocationRequest,
    IncompleteSessionResolveRequest,
    LeaveCreateRequest,
    OvertimeDecisionRequest,
    OvertimeEmployeeRequestInput,
    OvertimePolicyUpsertRequest,
    TeamScheduleCreate,
)
from ..schemas.auth import TokenResponse
from ..services.attendance_audit_service import attendance_audit_service
from ..services.attendance_calculation_service import attendance_calculation_service
from ..services.attendance_session_service import to_local_date
from ..services.attendance_sync_service import attendance_sync_service
from ..services.device_registration_service import device_registration_service
from ..services.hr_attendance_service import hr_attendance_service
from ..services.overtime_service import overtime_service
from ..services.team_schedule_service import team_schedule_service

router = APIRouter(prefix="/attendance", tags=["Automatic Attendance"])

_RATE_LOCK = threading.Lock()
_RATE_BUCKETS: Dict[str, deque] = {}


def enforce_rate_limit(bucket_key: str, max_requests: int = 120, window_seconds: int = 60) -> None:
    now = _time.monotonic()
    with _RATE_LOCK:
        dq = _RATE_BUCKETS.setdefault(bucket_key, deque())
        while dq and now - dq[0] > window_seconds:
            dq.popleft()
        if len(dq) >= max_requests:
            raise HTTPException(
                status_code=status.HTTP_429_TOO_MANY_REQUESTS,
                detail="Attendance API rate limit exceeded; retry shortly.",
            )
        dq.append(now)


def _device_to_dict(d: EmployeeDevice, emp: Optional[Employee] = None) -> dict:
    return {
        "id": d.id,
        "employee_id": d.employee_id,
        "employee_name": emp.full_name if emp else None,
        "employee_code": emp.employee_code if emp else None,
        "device_registration_id": d.device_registration_id,
        "device_label": d.device_label,
        "os_version": d.os_version,
        "status": d.status,
        "is_replacement_request": d.is_replacement_request,
        "replacement_reason": d.replacement_reason,
        "registered_at": d.registered_at,
        "approved_at": d.approved_at,
        "last_verified_at": d.last_verified_at,
    }


# ==============================================================================
# EMPLOYEE DEVICE REGISTRATION & VERIFICATION
# ==============================================================================


@router.post("/device/register", response_model=DeviceRegisterResponse)
def register_device(
    payload: DeviceRegisterRequest,
    current_employee: Employee = Depends(get_current_employee),
    db: Session = Depends(get_db),
):
    auto_actor = (
        current_employee.id
        if current_employee.role in (EmployeeRole.ADMIN, EmployeeRole.SUPER_ADMIN)
        else None
    )
    device, raw_secret, msg = device_registration_service.register_device(
        db,
        current_employee,
        fingerprint_hash=payload.device_fingerprint_hash,
        device_label=payload.device_label,
        os_version=payload.os_version,
        is_replacement_request=payload.is_replacement_request,
        replacement_reason=payload.replacement_reason,
        auto_approve_actor_id=auto_actor,
    )
    return {
        "device": DeviceResponse(**_device_to_dict(device, current_employee)),
        "device_secret": raw_secret,
        "message": msg,
    }


@router.get("/device/status")
def get_my_device_status(
    current_employee: Employee = Depends(get_current_employee),
    db: Session = Depends(get_db),
):
    devices = (
        db.query(EmployeeDevice)
        .filter(EmployeeDevice.employee_id == current_employee.id)
        .order_by(EmployeeDevice.registered_at.desc())
        .all()
    )
    active = next((d for d in devices if d.status == "active"), None)
    pending = next((d for d in devices if d.status == "pending"), None)
    return {
        "has_active_device": active is not None,
        "active_device": _device_to_dict(active, current_employee) if active else None,
        "pending_device": _device_to_dict(pending, current_employee) if pending else None,
        "tracking_policy": {
            "collected": [
                "System startup, shutdown, sleep/resume & lock/unlock timestamps",
                "Verified hardware device registration status",
                "System idle duration thresholds (unattended vs active work time)",
            ],
            "never_collected": [
                "Keystroke contents",
                "Screenshots or screen recordings",
                "Private messages, browser history or personal files",
                "Microphone audio or camera video",
            ],
        },
    }


@router.post("/device/verify")
def verify_my_device(
    payload: DeviceVerifyRequest,
    current_employee: Employee = Depends(get_current_employee),
    db: Session = Depends(get_db),
):
    device = device_registration_service.verify_device(
        db,
        employee_id=current_employee.id,
        device_registration_id=payload.device_registration_id,
        fingerprint_hash=payload.device_fingerprint_hash,
        device_secret=payload.device_secret,
    )
    schedule, team_name, project_name = team_schedule_service.resolve_schedule_for_date(
        db, current_employee, date.today()
    )
    db.commit()
    return {
        "verified": True,
        "device_registration_id": device.device_registration_id,
        "team": team_name,
        "project": project_name,
        "schedule": TeamScheduleService_serialize(schedule) if schedule else None,
    }


@router.post("/device/resume-session", response_model=TokenResponse)
def resume_session_with_device(
    payload: DeviceResumeSessionRequest,
    db: Session = Depends(get_db),
):
    """
    Re-authenticates a desktop employee automatically after JWT expiry using their
    DPAPI-protected active workstation credentials (rejected if account deactivated,
    device deactivated/replaced, or previous session was explicitly logged out/revoked).
    """
    enforce_rate_limit(f"device_resume:{payload.employee_id}", max_requests=30, window_seconds=60)
    employee = db.query(Employee).filter(Employee.id == payload.employee_id).first()
    if not employee or not employee.is_active:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Employee account is deactivated or does not exist",
        )

    if payload.previous_token:
        revoked = (
            db.query(EmployeeSession)
            .filter(
                EmployeeSession.token == payload.previous_token,
                EmployeeSession.is_revoked == True,
            )
            .first()
        )
        if revoked:
            raise HTTPException(
                status_code=status.HTTP_401_UNAUTHORIZED,
                detail="Session has been revoked; please sign in again",
            )

    device_registration_service.verify_device(
        db,
        employee_id=employee.id,
        device_registration_id=payload.device_registration_id,
        fingerprint_hash=payload.device_fingerprint_hash,
        device_secret=payload.device_secret,
    )

    employee.last_activity = datetime.utcnow()
    token = create_access_token(
        data={"sub": str(employee.id), "email": employee.email, "role": employee.role.value}
    )
    db.add(
        EmployeeSession(
            employee_id=employee.id,
            token=token,
            expires_at=datetime.utcnow() + timedelta(hours=24),
        )
    )
    db.add(AuditLog(employee_id=employee.id, action="DEVICE_SESSION_RESUME", resource="ATTENDANCE"))
    db.commit()

    return TokenResponse(
        access_token=token,
        employee_id=employee.id,
        employee_code=employee.employee_code,
        email=employee.email,
        username=employee.username,
        full_name=employee.full_name,
        role=employee.role,
        department=employee.department,
        team=employee.team,
        project=employee.project,
    )


def TeamScheduleService_serialize(schedule: Optional[TeamSchedule]):
    return team_schedule_service.serialize_schedule(schedule) if schedule else None


# ==============================================================================
# REALTIME & OFFLINE SESSION SYNCHRONIZATION
# ==============================================================================


@router.post("/sync")
def sync_attendance_events(
    batch: AttendanceSyncBatchRequest,
    current_employee: Employee = Depends(get_current_employee),
    db: Session = Depends(get_db),
):
    enforce_rate_limit(f"sync:{current_employee.id}", max_requests=120, window_seconds=60)
    return attendance_sync_service.sync_batch(
        db, employee=current_employee, batch=batch
    )


@router.get("/my-summary")
def get_my_attendance_summary(
    current_employee: Employee = Depends(get_current_employee),
    db: Session = Depends(get_db),
):
    utc_now = datetime.utcnow()
    schedule, team_name, project_name = team_schedule_service.resolve_schedule_for_date(
        db, current_employee, utc_now.date()
    )
    tz_name = getattr(schedule, "timezone", None) or "UTC"
    local_today = to_local_date(utc_now, tz_name)
    monday = local_today - timedelta(days=local_today.weekday())
    recs = (
        db.query(DailyAttendance)
        .filter(
            DailyAttendance.employee_id == current_employee.id,
            DailyAttendance.attendance_date >= monday,
        )
        .order_by(DailyAttendance.attendance_date.desc())
        .all()
    )
    schedule, team_name, project_name = team_schedule_service.resolve_schedule_for_date(
        db, current_employee, local_today
    )
    return {
        "employee_id": current_employee.id,
        "employee_code": current_employee.employee_code,
        "team": team_name,
        "project": project_name,
        "schedule": TeamScheduleService_serialize(schedule),
        "week_start": monday.isoformat(),
        "records": [
            {
                "attendance_date": r.attendance_date.isoformat(),
                "status": r.attendance_status,
                "working_hours": round(r.effective_working_seconds / 3600.0, 2),
                "late_minutes": r.late_minutes,
                "first_startup": r.first_startup.isoformat() if r.first_startup else None,
                "last_logout": r.last_logout.isoformat() if r.last_logout else None,
            }
            for r in recs
        ],
    }


@router.get("/my-ot")
def get_my_overtime_summary(
    current_employee: Employee = Depends(get_current_employee),
    db: Session = Depends(get_db),
):
    """Minimal isolated OT visibility for the signed-in employee."""
    return overtime_service.get_employee_minimal_ot_summary(db, current_employee)


@router.post("/ot/requests")
def submit_my_overtime_request(
    payload: OvertimeEmployeeRequestInput,
    current_employee: Employee = Depends(get_current_employee),
    db: Session = Depends(get_db),
):
    enforce_rate_limit(f"ot_req:{current_employee.id}", max_requests=30, window_seconds=60)
    rec = overtime_service.submit_employee_ot_request(db, current_employee, payload)
    return {
        "id": rec.id,
        "calculation_date": rec.calculation_date.isoformat(),
        "potential_ot_minutes": rec.potential_ot_minutes,
        "requested_ot_minutes": rec.requested_ot_minutes,
        "approved_ot_minutes": rec.approved_ot_minutes,
        "status": rec.status,
    }


@router.post("/ot/records/{record_id}/cancel")
def cancel_my_overtime_record(
    record_id: int,
    current_employee: Employee = Depends(get_current_employee),
    db: Session = Depends(get_db),
):
    enforce_rate_limit(f"ot_cancel:{current_employee.id}", max_requests=30, window_seconds=60)
    rec = overtime_service.cancel_employee_ot_record(db, current_employee, record_id)
    return {"id": rec.id, "status": rec.status, "approved_ot_minutes": rec.approved_ot_minutes}


# ==============================================================================
# HR / ADMIN ATTENDANCE MANAGEMENT (STRICTLY ADMIN / SUPER_ADMIN ONLY)
# ==============================================================================


@router.get("/hr/weekly")
def hr_weekly_attendance(
    week_start: Optional[date] = None,
    team: Optional[str] = None,
    project: Optional[str] = None,
    employee_id: Optional[int] = None,
    search: Optional[str] = None,
    status_filter: Annotated[Optional[str], Query(alias="status")] = None,
    ot_status: Optional[str] = None,
    page: Annotated[int, Query(ge=1)] = 1,
    page_size: Annotated[int, Query(ge=1, le=100)] = 20,
    _hr: Employee = Depends(require_admin),
    db: Session = Depends(get_db),
):
    return hr_attendance_service.get_weekly_employee_matrix(
        db,
        week_start=week_start,
        team=team,
        project=project,
        employee_id=employee_id,
        search=search,
        status=status_filter,
        ot_status=ot_status,
        page=page,
        page_size=page_size,
    )


@router.get("/hr/weekly/{employee_id}")
def hr_employee_attendance_detail(
    employee_id: int,
    week_start: Optional[date] = None,
    _hr: Employee = Depends(require_admin),
    db: Session = Depends(get_db),
):
    return hr_attendance_service.get_employee_detail(
        db,
        employee_id,
        week_start=week_start,
    )


@router.put("/hr/records/{record_id}")
def hr_correct_attendance_record(
    record_id: int,
    payload: AttendanceCorrectionRequest,
    hr_actor: Employee = Depends(require_admin),
    db: Session = Depends(get_db),
):
    rec = hr_attendance_service.correct_daily_record(
        db, record_id=record_id, payload=payload, hr_actor=hr_actor
    )
    return {
        "id": rec.id,
        "attendance_status": rec.attendance_status,
        "effective_working_minutes": rec.effective_working_seconds // 60,
        "hr_adjusted": rec.hr_adjusted,
        "adjustment_reason": rec.adjustment_reason,
    }


@router.get("/hr/incomplete-sessions")
def hr_list_incomplete_sessions(
    _hr: Employee = Depends(require_admin),
    db: Session = Depends(get_db),
):
    sessions = (
        db.query(AttendanceSession)
        .filter(AttendanceSession.status.in_(["incomplete", "recovered"]))
        .order_by(AttendanceSession.session_start.desc())
        .limit(100)
        .all()
    )
    emp_map = {e.id: e for e in db.query(Employee).all()}
    return [
        {
            "id": s.id,
            "employee_id": s.employee_id,
            "employee_name": emp_map[s.employee_id].full_name if s.employee_id in emp_map else "Unknown",
            "employee_code": emp_map[s.employee_id].employee_code if s.employee_id in emp_map else None,
            "attendance_date": s.attendance_date.isoformat(),
            "session_start": s.session_start.isoformat(),
            "last_heartbeat_at": s.last_heartbeat_at.isoformat(),
            "active_minutes": s.active_seconds // 60,
            "status": s.status,
            "end_reason": s.end_reason,
        }
        for s in sessions
    ]


@router.post("/hr/incomplete-sessions/{session_id}/resolve")
def hr_resolve_incomplete_session(
    session_id: int,
    payload: IncompleteSessionResolveRequest,
    hr_actor: Employee = Depends(require_admin),
    db: Session = Depends(get_db),
):
    sess = hr_attendance_service.resolve_incomplete_session(
        db, session_id=session_id, payload=payload, hr_actor=hr_actor
    )
    return {"id": sess.id, "status": sess.status, "end_reason": sess.end_reason}


# --- Team Schedules & Allocations ---


@router.get("/schedules")
def list_team_schedules(
    _hr: Employee = Depends(require_admin),
    db: Session = Depends(get_db),
):
    team_schedule_service.ensure_default_schedules(db)
    schedules = db.query(TeamSchedule).order_by(TeamSchedule.team_name.asc()).all()
    return [team_schedule_service.serialize_schedule(s) for s in schedules]


@router.post("/schedules")
def create_or_update_team_schedule(
    payload: TeamScheduleCreate,
    hr_actor: Employee = Depends(require_admin),
    db: Session = Depends(get_db),
):
    sched = team_schedule_service.upsert_schedule(db, payload, hr_actor.id)
    return team_schedule_service.serialize_schedule(sched)


@router.post("/allocations")
def assign_employee_team_project(
    payload: EmployeeAllocationRequest,
    hr_actor: Employee = Depends(require_admin),
    db: Session = Depends(get_db),
):
    hist = team_schedule_service.assign_employee_team(
        db,
        employee_id=payload.employee_id,
        team_name=payload.team_name,
        project_name=payload.project_name,
        effective_from=payload.effective_from,
        actor_id=hr_actor.id,
    )
    return {
        "id": hist.id,
        "employee_id": hist.employee_id,
        "team_name": hist.team_name,
        "project_name": hist.project_name,
        "effective_from": hist.effective_from.isoformat(),
    }


@router.post("/hr/leaves")
def register_approved_leave(
    payload: LeaveCreateRequest,
    hr_actor: Employee = Depends(require_admin),
    db: Session = Depends(get_db),
):
    emp = db.query(Employee).filter(Employee.id == payload.employee_id).first()
    if not emp:
        raise HTTPException(status_code=404, detail="Employee not found")
    existing = (
        db.query(EmployeeLeaveRecord)
        .filter(
            EmployeeLeaveRecord.employee_id == payload.employee_id,
            EmployeeLeaveRecord.leave_date == payload.leave_date,
        )
        .first()
    )
    if existing:
        existing.leave_type = payload.leave_type
        existing.notes = payload.notes
        existing.is_approved = True
        existing.approved_by = hr_actor.id
        rec = existing
    else:
        rec = EmployeeLeaveRecord(
            employee_id=payload.employee_id,
            leave_date=payload.leave_date,
            leave_type=payload.leave_type,
            is_approved=True,
            approved_by=hr_actor.id,
            notes=payload.notes,
        )
        db.add(rec)
    attendance_audit_service.record(
        db,
        hr_action="LEAVE_APPROVED",
        reason=payload.notes or f"Approved {payload.leave_type} for {payload.leave_date.isoformat()}",
        actor_id=hr_actor.id,
        employee_id=emp.id,
    )
    attendance_calculation_service.recalculate_day(
        db, emp, payload.leave_date, preserve_hr_adjustment=False
    )
    db.commit()
    return {"employee_id": emp.id, "leave_date": payload.leave_date.isoformat(), "leave_type": rec.leave_type}


# --- HR Device Management & Audit Logs ---


@router.get("/hr/devices")
def hr_list_devices(
    status_filter: Optional[str] = None,
    _hr: Employee = Depends(require_admin),
    db: Session = Depends(get_db),
):
    query = db.query(EmployeeDevice)
    if status_filter and status_filter != "all":
        query = query.filter(EmployeeDevice.status == status_filter)
    devices = query.order_by(EmployeeDevice.registered_at.desc()).all()
    emp_map = {e.id: e for e in db.query(Employee).all()}
    return [_device_to_dict(d, emp_map.get(d.employee_id)) for d in devices]


@router.post("/hr/devices/{device_id}/approve")
def hr_approve_device(
    device_id: int,
    payload: Optional[DeviceActionRequest] = None,
    hr_actor: Employee = Depends(require_admin),
    db: Session = Depends(get_db),
):
    reason = payload.reason if payload and payload.reason else "HR device approval"
    device = device_registration_service.approve_device(db, device_id, hr_actor, reason=reason)
    emp = db.query(Employee).filter(Employee.id == device.employee_id).first()
    return _device_to_dict(device, emp)


@router.post("/hr/devices/{device_id}/deactivate")
def hr_deactivate_device(
    device_id: int,
    payload: Optional[DeviceActionRequest] = None,
    hr_actor: Employee = Depends(require_admin),
    db: Session = Depends(get_db),
):
    reason = payload.reason if payload and payload.reason else "HR device deactivation"
    device = device_registration_service.deactivate_device(db, device_id, hr_actor, reason=reason)
    emp = db.query(Employee).filter(Employee.id == device.employee_id).first()
    return _device_to_dict(device, emp)


@router.get("/hr/audit-logs")
def hr_attendance_audit_logs(
    limit: int = Query(100, ge=1, le=500),
    _hr: Employee = Depends(require_admin),
    db: Session = Depends(get_db),
):
    logs = (
        db.query(AttendanceAuditLog)
        .order_by(AttendanceAuditLog.timestamp.desc())
        .limit(limit)
        .all()
    )
    emp_map = {e.id: e for e in db.query(Employee).all()}
    return [
        {
            "id": l.id,
            "record_id": l.record_id,
            "employee_id": l.employee_id,
            "employee_name": emp_map[l.employee_id].full_name if l.employee_id in emp_map else None,
            "actor_id": l.actor_id,
            "actor_name": emp_map[l.actor_id].full_name if l.actor_id in emp_map else "System",
            "hr_action": l.hr_action,
            "previous_value": l.previous_value,
            "updated_value": l.updated_value,
            "reason": l.reason,
            "timestamp": l.timestamp.isoformat(),
        }
        for l in logs
    ]


@router.get("/exceptions")
def list_attendance_exceptions(
    employee_id: Optional[int] = None,
    _hr: Employee = Depends(require_admin),
    db: Session = Depends(get_db),
):
    q = db.query(AttendanceException)
    if employee_id is not None:
        q = q.filter(AttendanceException.employee_id == employee_id)
    rows = q.order_by(AttendanceException.exception_date.desc()).limit(200).all()
    emp_map = {e.id: e for e in db.query(Employee).all()}
    return [
        {
            "id": r.id,
            "employee_id": r.employee_id,
            "employee_name": emp_map[r.employee_id].full_name if r.employee_id in emp_map else None,
            "exception_date": r.exception_date.isoformat(),
            "exception_type": r.exception_type,
            "start_time": r.start_time,
            "end_time": r.end_time,
            "reason": r.reason,
        }
        for r in rows
    ]


@router.post("/exceptions")
def create_attendance_exception(
    payload: AttendanceExceptionCreateRequest,
    hr_actor: Employee = Depends(require_admin),
    db: Session = Depends(get_db),
):
    exc = team_schedule_service.create_exception(db, payload, hr_actor.id)
    emp = db.query(Employee).filter(Employee.id == payload.employee_id).first()
    if emp:
        attendance_calculation_service.recalculate_day(
            db, emp, payload.exception_date, preserve_hr_adjustment=False
        )
        db.commit()
    return {
        "id": exc.id,
        "employee_id": exc.employee_id,
        "exception_date": exc.exception_date.isoformat(),
        "exception_type": exc.exception_type,
        "reason": exc.reason,
    }


# ==============================================================================
# HR / ADMIN OVERTIME (OT) POLICY, APPROVAL WORKFLOW & REPORT EXPORT
# ==============================================================================


@router.get("/hr/ot/policies")
def hr_list_ot_policies(
    _hr: Employee = Depends(require_admin),
    db: Session = Depends(get_db),
):
    return overtime_service.list_policies(db)


@router.post("/hr/ot/policies")
def hr_upsert_ot_policy(
    payload: OvertimePolicyUpsertRequest,
    hr_actor: Employee = Depends(require_admin),
    db: Session = Depends(get_db),
):
    return overtime_service.upsert_policy(db, payload, hr_actor)


@router.get("/hr/ot/records")
def hr_list_ot_records(
    search: Optional[str] = None,
    team: Optional[str] = None,
    project: Optional[str] = None,
    status_filter: Annotated[Optional[str], Query(alias="status")] = None,
    start_date: Optional[date] = None,
    end_date: Optional[date] = None,
    _hr: Employee = Depends(require_admin),
    db: Session = Depends(get_db),
):
    return overtime_service.list_hr_ot_records(
        db,
        search=search,
        team=team,
        project=project,
        status_filter=status_filter,
        start_date=start_date,
        end_date=end_date,
    )


@router.post("/hr/ot/records/{record_id}/decision")
def hr_decide_ot_record(
    record_id: int,
    payload: OvertimeDecisionRequest,
    hr_actor: Employee = Depends(require_admin),
    db: Session = Depends(get_db),
):
    enforce_rate_limit(f"ot_decide:{hr_actor.id}", max_requests=120, window_seconds=60)
    rec = overtime_service.review_overtime_record(
        db, record_id=record_id, payload=payload, hr_actor=hr_actor
    )
    return {
        "id": rec.id,
        "employee_id": rec.employee_id,
        "calculation_date": rec.calculation_date.isoformat(),
        "potential_ot_minutes": rec.potential_ot_minutes,
        "approved_ot_minutes": rec.approved_ot_minutes,
        "status": rec.status,
    }


@router.get("/hr/ot/export")
def hr_export_ot_report(
    fmt: Annotated[str, Query(alias="format", pattern="^(csv|xlsx)$")] = "csv",
    search: Optional[str] = None,
    team: Optional[str] = None,
    project: Optional[str] = None,
    status_filter: Annotated[Optional[str], Query(alias="status")] = None,
    start_date: Optional[date] = None,
    end_date: Optional[date] = None,
    _hr: Employee = Depends(require_admin),
    db: Session = Depends(get_db),
):
    content = overtime_service.export_ot_report(
        db,
        fmt=fmt,
        search=search,
        team=team,
        project=project,
        status_filter=status_filter,
        start_date=start_date,
        end_date=end_date,
    )
    if fmt == "xlsx":
        return Response(
            content=content,
            media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
            headers={"Content-Disposition": "attachment; filename=vcamp_overtime_report.xlsx"},
        )
    return Response(
        content=content,
        media_type="text/csv",
        headers={"Content-Disposition": "attachment; filename=vcamp_overtime_report.csv"},
    )
