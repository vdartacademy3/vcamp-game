import json
import threading
from datetime import date, datetime, timedelta, timezone
from typing import Dict, List, Optional
from zoneinfo import ZoneInfo
from fastapi import HTTPException
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

_WEEK_ENSURE_LOCK = threading.Lock()

VALID_STATUS_FILTERS = ("All", "Good Attendance", "Below Target", "Incomplete Records")
VALID_OT_STATUS_FILTERS = ("All OT", "Pending Approval", "Approved", "Rejected", "No OT")


def _normalize_status_filter(status_value: Optional[str]) -> str:
    if not isinstance(status_value, str) or not status_value.strip():
        return "All"
    candidate = status_value.strip().lower()
    mapping = {
        "all": "All",
        "good attendance": "Good Attendance",
        "below target": "Below Target",
        "incomplete records": "Incomplete Records",
    }
    return mapping.get(candidate, "All")


def _normalize_ot_filter(ot_value: Optional[str]) -> str:
    if not isinstance(ot_value, str) or not ot_value.strip():
        return "All OT"
    candidate = ot_value.strip().lower()
    mapping = {
        "all": "All OT",
        "all ot": "All OT",
        "pending": "Pending Approval",
        "pending approval": "Pending Approval",
        "approved": "Approved",
        "rejected": "Rejected",
        "no ot": "No OT",
    }
    return mapping.get(candidate, "All OT")


def _fmt_local_hm(dt_utc: Optional[datetime], tz_name: str) -> Optional[str]:
    if not dt_utc:
        return None
    try:
        tz = ZoneInfo(tz_name or "UTC")
    except Exception:
        tz = ZoneInfo("UTC")
    return dt_utc.replace(tzinfo=timezone.utc).astimezone(tz).strftime("%Y-%m-%d %H:%M")


def _classify_weekly_status(
    attendance_pct: float,
    target_pct: int,
    has_incomplete: bool,
) -> str:
    if has_incomplete:
        return "Incomplete Records"
    if attendance_pct >= float(target_pct):
        return "Good Attendance"
    return "Below Target"

from ..models.attendance import (
    AttendanceAuditLog,
    AttendanceEventLog,
    AttendanceException,
    AttendanceSession,
    DailyAttendance,
    EmployeeDevice,
    EmployeeLeaveRecord,
    OvertimeApproval,
    OvertimeRecord,
    TeamSchedule,
)
from ..models.user import Employee, EmployeeRole
from ..schemas.attendance import (
    AttendanceCorrectionRequest,
    IncompleteSessionResolveRequest,
)
from .attendance_audit_service import attendance_audit_service
from .attendance_calculation_service import attendance_calculation_service
from .attendance_session_service import to_local_date
from .team_schedule_service import team_schedule_service


def get_week_range(week_start: Optional[date] = None) -> tuple[date, date]:
    anchor = week_start or date.today()
    monday = anchor - timedelta(days=anchor.weekday())
    sunday = monday + timedelta(days=6)
    return monday, sunday


def _fmt_iso(dt: Optional[datetime]) -> Optional[str]:
    return dt.isoformat() if dt else None


def _compute_scheduled_week_seconds(
    db: Session,
    emp: Employee,
    monday: date,
    sunday: date,
) -> tuple[int, int]:
    """Returns (scheduled_working_seconds, approved_leave_credited_seconds) across Mon..Sun."""
    total_sched_sec = 0
    leave_credit_sec = 0

    for offset in range(7):
        cur = monday + timedelta(days=offset)
        sched, _, _ = team_schedule_service.resolve_schedule_for_date(db, emp, cur)
        working_days = [0, 1, 2, 3, 4]
        holidays: set[str] = set()
        min_work_min = 480
        if sched:
            try:
                working_days = json.loads(sched.working_days_json or "[0,1,2,3,4]")
            except Exception:
                working_days = [0, 1, 2, 3, 4]
            try:
                holidays = set(json.loads(sched.holiday_dates_json or "[]"))
            except Exception:
                holidays = set()
            min_work_min = sched.min_working_minutes

        holiday_exc = (
            db.query(AttendanceException)
            .filter(
                AttendanceException.employee_id == emp.id,
                AttendanceException.exception_date == cur,
                AttendanceException.exception_type == "holiday",
            )
            .first()
        )
        if holiday_exc or cur.isoformat() in holidays or cur.weekday() not in working_days:
            continue

        day_target_sec = max(60, min_work_min) * 60
        total_sched_sec += day_target_sec

        leave = (
            db.query(EmployeeLeaveRecord)
            .filter(
                EmployeeLeaveRecord.employee_id == emp.id,
                EmployeeLeaveRecord.leave_date == cur,
                EmployeeLeaveRecord.is_approved == True,
            )
            .first()
        )
        leave_exc = (
            db.query(AttendanceException)
            .filter(
                AttendanceException.employee_id == emp.id,
                AttendanceException.exception_date == cur,
                AttendanceException.exception_type == "approved_leave",
            )
            .first()
        )
        if leave or leave_exc:
            leave_credit_sec += day_target_sec

    return total_sched_sec, leave_credit_sec


class HRAttendanceService:
    """Weekly-first HR Attendance summaries, Team/Project rollups, Corrections & Audit Trail."""

    @staticmethod
    def ensure_week_records(
        db: Session,
        monday: date,
        sunday: date,
        employees: List[Employee],
    ) -> None:
        if sunday < monday or not employees:
            return
        utc_now = datetime.utcnow()
        with _WEEK_ENSURE_LOCK:
            emp_ids = [e.id for e in employees]
            existing_rows = (
                db.query(DailyAttendance.employee_id, DailyAttendance.attendance_date)
                .filter(
                    DailyAttendance.employee_id.in_(emp_ids),
                    DailyAttendance.attendance_date >= monday,
                    DailyAttendance.attendance_date <= sunday,
                )
                .all()
            )
            existing_set = {(r[0], r[1]) for r in existing_rows}
            created_any = False
            for emp in employees:
                sched, _, _ = team_schedule_service.resolve_schedule_for_date(db, emp, utc_now.date())
                tz_name = getattr(sched, "timezone", None) or "UTC"
                emp_local_today = to_local_date(utc_now, tz_name)
                end_bound = min(sunday, emp_local_today)
                cur = monday
                while cur <= end_bound:
                    if (emp.id, cur) not in existing_set:
                        attendance_calculation_service.recalculate_day(db, emp, cur)
                        created_any = True
                    cur += timedelta(days=1)
            if created_any:
                try:
                    db.commit()
                except IntegrityError:
                    db.rollback()

    @staticmethod
    def get_weekly_employee_matrix(
        db: Session,
        *,
        week_start: Optional[date] = None,
        team: Optional[str] = None,
        project: Optional[str] = None,
        employee_id: Optional[int] = None,
        search: Optional[str] = None,
        status: Optional[str] = None,
        ot_status: Optional[str] = None,
        page: int = 1,
        page_size: int = 20,
    ) -> Dict:
        """Primary HR view: strictly weekly employee attendance summary with OT & filtering."""
        monday, sunday = get_week_range(week_start)
        status_filter = _normalize_status_filter(status)
        ot_filter = _normalize_ot_filter(ot_status)

        all_active = db.query(Employee.team, Employee.project).filter(Employee.is_active == True).all()
        sched_teams = [r[0] for r in db.query(TeamSchedule.team_name).filter(TeamSchedule.is_active == True).all() if r[0]]
        teams_list = sorted({r[0] for r in all_active if r[0]} | set(sched_teams))
        projects_list = sorted({r[1] for r in all_active if r[1]})

        emp_query = db.query(Employee).filter(Employee.is_active == True)
        if team and team.lower() != "all":
            emp_query = emp_query.filter(Employee.team == team)
        if project and project.lower() != "all":
            emp_query = emp_query.filter(Employee.project == project)
        if employee_id is not None:
            emp_query = emp_query.filter(Employee.id == employee_id)
        if search and search.strip():
            term = f"%{search.strip()}%"
            emp_query = emp_query.filter(
                Employee.full_name.ilike(term) | Employee.employee_code.ilike(term)
            )
        employees = emp_query.order_by(Employee.full_name.asc()).all()
        HRAttendanceService.ensure_week_records(db, monday, sunday, employees)

        emp_ids = [e.id for e in employees]
        recs_by_emp: Dict[int, List[DailyAttendance]] = {}
        sessions_by_emp: Dict[int, List[AttendanceSession]] = {}
        ot_by_emp: Dict[int, List[OvertimeRecord]] = {}
        if emp_ids:
            for r in (
                db.query(DailyAttendance)
                .filter(
                    DailyAttendance.employee_id.in_(emp_ids),
                    DailyAttendance.attendance_date >= monday,
                    DailyAttendance.attendance_date <= sunday,
                )
                .all()
            ):
                recs_by_emp.setdefault(r.employee_id, []).append(r)

            for s in (
                db.query(AttendanceSession)
                .filter(
                    AttendanceSession.employee_id.in_(emp_ids),
                    AttendanceSession.attendance_date >= monday,
                    AttendanceSession.attendance_date <= sunday,
                )
                .all()
            ):
                sessions_by_emp.setdefault(s.employee_id, []).append(s)

            for o in (
                db.query(OvertimeRecord)
                .filter(
                    OvertimeRecord.employee_id.in_(emp_ids),
                    OvertimeRecord.calculation_date >= monday,
                    OvertimeRecord.calculation_date <= sunday,
                )
                .all()
            ):
                ot_by_emp.setdefault(o.employee_id, []).append(o)

        matching_rows: List[Dict] = []
        matching_ot_records: List[OvertimeRecord] = []
        for emp in employees:
            recs = recs_by_emp.get(emp.id, [])
            sessions = sessions_by_emp.get(emp.id, [])
            ot_recs = ot_by_emp.get(emp.id, [])

            sched_sec, leave_credit_sec = _compute_scheduled_week_seconds(db, emp, monday, sunday)
            active_sec = sum(max(0, r.effective_working_seconds) for r in recs)
            eligible_sec = active_sec + leave_credit_sec

            scheduled_hours = round(sched_sec / 3600.0, 2)
            attended_hours = round(active_sec / 3600.0, 2)
            attendance_pct = (
                min(100.0, round((eligible_sec / sched_sec) * 100.0, 1))
                if sched_sec > 0
                else (100.0 if active_sec > 0 else 0.0)
            )

            attendance_days = sum(
                1
                for r in recs
                if r.effective_working_seconds > 0
                or r.attendance_status in ("Present", "Late", "Half Day", "On Leave")
            )
            has_incomplete = any(
                s.status in ("incomplete", "recovered") or getattr(s, "is_estimated", False)
                for s in sessions
            ) or any(r.has_incomplete_session for r in recs)

            sched_for_emp, _, _ = team_schedule_service.resolve_schedule_for_date(db, emp, sunday)
            target_pct = max(10, min(100, int(getattr(sched_for_emp, "weekly_target_percentage", None) or 80)))
            weekly_status = _classify_weekly_status(attendance_pct, target_pct, has_incomplete)

            late_arrival_minutes = sum(max(0, r.late_minutes) for r in recs)
            potential_ot_minutes = (
                sum(max(0, o.potential_ot_minutes) for o in ot_recs)
                if ot_recs
                else sum(max(0, r.overtime_minutes) for r in recs)
            )
            approved_ot_minutes = (
                sum(max(0, o.approved_ot_minutes) for o in ot_recs if o.status == "Approved")
                if ot_recs
                else sum(max(0, getattr(r, "approved_overtime_minutes", 0) or 0) for r in recs)
            )

            if any(o.status in ("Pending", "Needs Review") for o in ot_recs):
                emp_ot_status = "Pending Approval"
            elif any(o.status == "Approved" for o in ot_recs):
                emp_ot_status = "Approved"
            elif any(o.status == "Rejected" for o in ot_recs):
                emp_ot_status = "Rejected"
            else:
                emp_ot_status = "No OT"

            if status_filter != "All" and weekly_status != status_filter:
                continue
            if ot_filter != "All OT" and emp_ot_status != ot_filter:
                continue

            matching_ot_records.extend(ot_recs)
            matching_rows.append(
                {
                    "employee_id": emp.id,
                    "employee_code": emp.employee_code or f"EMP-{emp.id:04d}",
                    "employee_name": emp.full_name,
                    "team": emp.team or "Unassigned",
                    "project": emp.project or "Unassigned",
                    "scheduled_hours": scheduled_hours,
                    "attended_hours": attended_hours,
                    "attendance_days": attendance_days,
                    "attendance_percentage": attendance_pct,
                    "weekly_target_percentage": target_pct,
                    "late_arrival_minutes": late_arrival_minutes,
                    "potential_ot_minutes": potential_ot_minutes,
                    "approved_ot_minutes": approved_ot_minutes,
                    "ot_status": emp_ot_status,
                    "attendance_status": weekly_status,
                    "has_incomplete_data": has_incomplete,
                }
            )

        total_items = len(matching_rows)
        present_this_week = sum(1 for r in matching_rows if r["attendance_days"] > 0)
        average_weekly_attendance = (
            round(sum(r["attendance_percentage"] for r in matching_rows) / total_items, 1)
            if total_items > 0
            else 0.0
        )
        employees_with_issues = sum(
            1 for r in matching_rows if r["attendance_status"] != "Good Attendance"
        )
        pending_ot_approvals = sum(
            1 for o in matching_ot_records if o.status in ("Pending", "Needs Review")
        )
        approved_ot_this_week_hours = round(
            sum(r["approved_ot_minutes"] for r in matching_rows) / 60.0, 2
        )
        employees_with_potential_ot = sum(
            1
            for r in matching_rows
            if r["potential_ot_minutes"] > 0 or r["ot_status"] == "Pending Approval"
        )

        safe_page = max(1, page)
        safe_size = max(1, min(100, page_size))
        total_pages = max(1, (total_items + safe_size - 1) // safe_size)
        offset = (safe_page - 1) * safe_size
        paged_rows = matching_rows[offset : offset + safe_size]

        return {
            "week_start": monday.isoformat(),
            "week_end": sunday.isoformat(),
            "summary": {
                "total_employees": total_items,
                "present_this_week": present_this_week,
                "average_weekly_attendance": average_weekly_attendance,
                "employees_with_issues": employees_with_issues,
                "pending_ot_approvals": pending_ot_approvals,
                "approved_ot_this_week_hours": approved_ot_this_week_hours,
                "employees_with_potential_ot": employees_with_potential_ot,
            },
            "rows": paged_rows,
            "pagination": {
                "page": safe_page,
                "page_size": safe_size,
                "total_items": total_items,
                "total_pages": total_pages,
            },
            "filter_options": {
                "teams": teams_list,
                "projects": projects_list,
                "statuses": list(VALID_STATUS_FILTERS),
                "ot_statuses": list(VALID_OT_STATUS_FILTERS),
            },
        }

    @staticmethod
    def get_employee_detail(
        db: Session,
        employee_id: int,
        *,
        week_start: Optional[date] = None,
    ) -> Dict:
        emp = db.query(Employee).filter(Employee.id == employee_id).first()
        if not emp:
            raise HTTPException(status_code=404, detail="Employee not found")

        monday, sunday = get_week_range(week_start)
        matrix = HRAttendanceService.get_weekly_employee_matrix(
            db, week_start=monday, employee_id=employee_id, page=1, page_size=1
        )
        weekly_summary = (
            matrix["rows"][0]
            if matrix["rows"]
            else {
                "scheduled_hours": 0.0,
                "attended_hours": 0.0,
                "attendance_days": 0,
                "attendance_percentage": 0.0,
                "weekly_target_percentage": 80,
                "late_arrival_minutes": 0,
                "potential_ot_minutes": 0,
                "approved_ot_minutes": 0,
                "ot_status": "No OT",
                "has_incomplete_data": False,
                "attendance_status": "Below Target",
            }
        )

        sched_for_emp, _, _ = team_schedule_service.resolve_schedule_for_date(db, emp, sunday)
        tz_name = getattr(sched_for_emp, "timezone", None) or "UTC"

        sessions = (
            db.query(AttendanceSession)
            .filter(
                AttendanceSession.employee_id == employee_id,
                AttendanceSession.attendance_date >= monday,
                AttendanceSession.attendance_date <= sunday,
            )
            .order_by(AttendanceSession.session_start.desc())
            .all()
        )
        incomplete_sessions = [
            {
                "id": s.id,
                "attendance_date": s.attendance_date.isoformat(),
                "session_start": _fmt_local_hm(s.session_start, tz_name),
                "session_end": _fmt_local_hm(s.session_end, tz_name),
                "active_minutes": s.active_seconds // 60,
                "status": s.status,
                "end_reason": s.end_reason,
                "is_estimated": bool(getattr(s, "is_estimated", False)),
            }
            for s in sessions
            if s.status in ("incomplete", "recovered") or getattr(s, "is_estimated", False)
        ]

        daily_recs = (
            db.query(DailyAttendance)
            .filter(
                DailyAttendance.employee_id == employee_id,
                DailyAttendance.attendance_date >= monday,
                DailyAttendance.attendance_date <= sunday,
            )
            .order_by(DailyAttendance.attendance_date.asc())
            .all()
        )
        ot_recs = (
            db.query(OvertimeRecord)
            .filter(
                OvertimeRecord.employee_id == employee_id,
                OvertimeRecord.calculation_date >= monday,
                OvertimeRecord.calculation_date <= sunday,
            )
            .order_by(OvertimeRecord.calculation_date.desc())
            .all()
        )
        ot_map = {o.calculation_date: o for o in ot_recs}

        daily_breakdown = []
        for r in daily_recs:
            if (
                r.effective_working_seconds == 0
                and r.attendance_status == "Absent"
                and r.attendance_date not in ot_map
            ):
                continue
            ot_item = ot_map.get(r.attendance_date)
            daily_breakdown.append(
                {
                    "id": r.id,
                    "attendance_date": r.attendance_date.isoformat(),
                    "status": r.attendance_status,
                    "actual_login_local": _fmt_local_hm(r.first_startup, tz_name),
                    "actual_logout_local": _fmt_local_hm(r.last_logout, tz_name),
                    "working_hours": round(r.effective_working_seconds / 3600.0, 2),
                    "late_minutes": r.late_minutes,
                    "early_departure_minutes": r.early_departure_minutes,
                    "potential_ot_minutes": ot_item.potential_ot_minutes if ot_item else r.overtime_minutes,
                    "approved_ot_minutes": ot_item.approved_ot_minutes if ot_item else getattr(r, "approved_overtime_minutes", 0),
                    "ot_status": ot_item.status if ot_item else "No OT",
                    "ot_record_id": ot_item.id if ot_item else None,
                }
            )

        return {
            "employee": {
                "id": emp.id,
                "employee_code": emp.employee_code or f"EMP-{emp.id:04d}",
                "full_name": emp.full_name,
                "email": emp.email,
                "team": emp.team or "Unassigned",
                "project": emp.project or "Unassigned",
            },
            "schedule": {
                "start_time": sched_for_emp.start_time if sched_for_emp else "09:00",
                "end_time": sched_for_emp.end_time if sched_for_emp else "18:00",
                "timezone": tz_name,
            },
            "week_start": monday.isoformat(),
            "week_end": sunday.isoformat(),
            "weekly_summary": weekly_summary,
            "daily_breakdown": daily_breakdown,
            "incomplete_sessions": incomplete_sessions,
        }

    @staticmethod
    def correct_daily_record(
        db: Session,
        *,
        record_id: int,
        payload: AttendanceCorrectionRequest,
        hr_actor: Employee,
    ) -> DailyAttendance:
        rec = db.query(DailyAttendance).filter(DailyAttendance.id == record_id).first()
        if not rec:
            raise HTTPException(status_code=404, detail="Attendance summary record not found")
        if rec.employee_id == hr_actor.id and hr_actor.role != EmployeeRole.SUPER_ADMIN:
            raise HTTPException(
                status_code=403,
                detail="Administrators cannot modify their own attendance summary records.",
            )

        prev = {
            "attendance_status": rec.attendance_status,
            "effective_working_seconds": rec.effective_working_seconds,
            "late_minutes": rec.late_minutes,
            "overtime_minutes": rec.overtime_minutes,
        }

        rec.attendance_status = payload.attendance_status.strip()
        if payload.effective_working_minutes is not None:
            rec.effective_working_seconds = payload.effective_working_minutes * 60
        if payload.late_minutes is not None:
            rec.late_minutes = payload.late_minutes
        if payload.overtime_minutes is not None:
            rec.overtime_minutes = payload.overtime_minutes
        rec.hr_adjusted = True
        rec.adjustment_reason = payload.reason.strip()

        attendance_audit_service.record(
            db,
            hr_action="ATTENDANCE_CORRECTED",
            reason=payload.reason,
            actor_id=hr_actor.id,
            employee_id=rec.employee_id,
            record_id=rec.id,
            previous_value=prev,
            updated_value={
                "attendance_status": rec.attendance_status,
                "effective_working_seconds": rec.effective_working_seconds,
                "late_minutes": rec.late_minutes,
                "overtime_minutes": rec.overtime_minutes,
            },
        )
        db.commit()
        db.refresh(rec)
        return rec

    @staticmethod
    def resolve_incomplete_session(
        db: Session,
        *,
        session_id: int,
        payload: IncompleteSessionResolveRequest,
        hr_actor: Employee,
    ) -> AttendanceSession:
        sess = db.query(AttendanceSession).filter(AttendanceSession.id == session_id).first()
        if not sess:
            raise HTTPException(status_code=404, detail="Session not found")

        prev = {
            "status": sess.status,
            "session_end": _fmt_iso(sess.session_end),
        }
        sess.status = payload.status
        if payload.session_end:
            sess.session_end = payload.session_end.replace(tzinfo=None)
        elif sess.session_end is None:
            sess.session_end = sess.last_heartbeat_at
        sess.end_reason = "hr_resolved"
        sess.is_estimated = False

        attendance_audit_service.record(
            db,
            hr_action="INCOMPLETE_SESSION_RESOLVED",
            reason=payload.reason,
            actor_id=hr_actor.id,
            employee_id=sess.employee_id,
            record_id=sess.id,
            previous_value=prev,
            updated_value={"status": sess.status, "session_end": _fmt_iso(sess.session_end)},
        )

        emp = db.query(Employee).filter(Employee.id == sess.employee_id).first()
        if emp:
            attendance_calculation_service.recalculate_day(
                db, emp, sess.attendance_date, preserve_hr_adjustment=False
            )
        db.commit()
        db.refresh(sess)
        return sess


hr_attendance_service = HRAttendanceService()
