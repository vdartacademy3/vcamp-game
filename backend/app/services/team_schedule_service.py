import json
from datetime import date, timedelta
from typing import Dict, List, Optional, Tuple
from zoneinfo import ZoneInfo
from fastapi import HTTPException
from sqlalchemy.orm import Session

from ..models.attendance import AttendanceException, EmployeeTeamHistory, TeamSchedule
from ..models.user import Employee
from ..schemas.attendance import AttendanceExceptionCreateRequest, TeamScheduleCreate
from .attendance_audit_service import attendance_audit_service


def validate_timezone(tz_name: Optional[str]) -> str:
    candidate = (tz_name or "UTC").strip() or "UTC"
    try:
        ZoneInfo(candidate)
        return candidate
    except Exception:
        raise HTTPException(status_code=400, detail=f"Invalid IANA timezone: {candidate}")


DEFAULT_SCHEDULES = [
    {
        "team_name": "Core Product",
        "project_name": "VCamp Companion",
        "working_days": [0, 1, 2, 3, 4],
        "start_time": "09:00",
        "end_time": "18:00",
        "grace_period_minutes": 15,
        "break_duration_minutes": 60,
        "min_working_minutes": 480,
        "late_threshold_minutes": 15,
        "half_day_threshold_minutes": 240,
        "overtime_threshold_minutes": 30,
        "weekly_target_percentage": 80,
    },
    {
        "team_name": "HR & Platform Ops",
        "project_name": "Enterprise Console",
        "working_days": [0, 1, 2, 3, 4],
        "start_time": "09:00",
        "end_time": "17:30",
        "grace_period_minutes": 15,
        "break_duration_minutes": 45,
        "min_working_minutes": 450,
        "late_threshold_minutes": 15,
        "half_day_threshold_minutes": 225,
        "overtime_threshold_minutes": 30,
        "weekly_target_percentage": 80,
    },
]


class TeamScheduleService:
    """Manages team schedules, holidays, and effective-dated employee team/project allocations."""

    @staticmethod
    def ensure_default_schedules(db: Session) -> None:
        if db.query(TeamSchedule).count() > 0:
            return
        for item in DEFAULT_SCHEDULES:
            db.add(
                TeamSchedule(
                    team_name=item["team_name"],
                    project_name=item["project_name"],
                    working_days_json=json.dumps(item["working_days"]),
                    start_time=item["start_time"],
                    end_time=item["end_time"],
                    grace_period_minutes=item["grace_period_minutes"],
                    break_duration_minutes=item["break_duration_minutes"],
                    min_working_minutes=item["min_working_minutes"],
                    late_threshold_minutes=item["late_threshold_minutes"],
                    half_day_threshold_minutes=item["half_day_threshold_minutes"],
                    overtime_threshold_minutes=item["overtime_threshold_minutes"],
                    weekly_target_percentage=item.get("weekly_target_percentage", 80),
                    holiday_dates_json="[]",
                )
            )
        db.commit()

    @staticmethod
    def serialize_schedule(schedule: TeamSchedule) -> Dict:
        return {
            "id": schedule.id,
            "team_name": schedule.team_name,
            "project_name": schedule.project_name,
            "working_days": json.loads(schedule.working_days_json or "[0,1,2,3,4]"),
            "start_time": schedule.start_time,
            "end_time": schedule.end_time,
            "grace_period_minutes": schedule.grace_period_minutes,
            "break_duration_minutes": schedule.break_duration_minutes,
            "min_working_minutes": schedule.min_working_minutes,
            "late_threshold_minutes": schedule.late_threshold_minutes,
            "half_day_threshold_minutes": schedule.half_day_threshold_minutes,
            "overtime_threshold_minutes": schedule.overtime_threshold_minutes,
            "weekly_target_percentage": getattr(schedule, "weekly_target_percentage", None) or 80,
            "idle_counts_as_break": schedule.idle_counts_as_break,
            "timezone": getattr(schedule, "timezone", None) or "UTC",
            "holiday_dates": json.loads(schedule.holiday_dates_json or "[]"),
            "is_active": schedule.is_active,
        }

    @staticmethod
    def upsert_schedule(
        db: Session,
        payload: TeamScheduleCreate,
        actor_id: Optional[int],
    ) -> TeamSchedule:
        tz = validate_timezone(payload.timezone)
        existing = db.query(TeamSchedule).filter(TeamSchedule.team_name == payload.team_name.strip()).first()
        if existing:
            prev = TeamScheduleService.serialize_schedule(existing)
            existing.project_name = payload.project_name
            existing.working_days_json = json.dumps(sorted(set(payload.working_days)))
            existing.start_time = payload.start_time
            existing.end_time = payload.end_time
            existing.grace_period_minutes = payload.grace_period_minutes
            existing.break_duration_minutes = payload.break_duration_minutes
            existing.min_working_minutes = payload.min_working_minutes
            existing.late_threshold_minutes = payload.late_threshold_minutes
            existing.half_day_threshold_minutes = payload.half_day_threshold_minutes
            existing.overtime_threshold_minutes = payload.overtime_threshold_minutes
            existing.weekly_target_percentage = payload.weekly_target_percentage
            existing.idle_counts_as_break = payload.idle_counts_as_break
            existing.timezone = tz
            existing.holiday_dates_json = json.dumps(sorted(set(payload.holiday_dates)))
            db.flush()
            attendance_audit_service.record(
                db,
                hr_action="SCHEDULE_UPDATED",
                reason=f"Updated schedule for team {existing.team_name}",
                actor_id=actor_id,
                record_id=existing.id,
                previous_value=prev,
                updated_value=TeamScheduleService.serialize_schedule(existing),
            )
            db.commit()
            db.refresh(existing)
            return existing

        schedule = TeamSchedule(
            team_name=payload.team_name.strip(),
            project_name=payload.project_name,
            working_days_json=json.dumps(sorted(set(payload.working_days))),
            start_time=payload.start_time,
            end_time=payload.end_time,
            grace_period_minutes=payload.grace_period_minutes,
            break_duration_minutes=payload.break_duration_minutes,
            min_working_minutes=payload.min_working_minutes,
            late_threshold_minutes=payload.late_threshold_minutes,
            half_day_threshold_minutes=payload.half_day_threshold_minutes,
            overtime_threshold_minutes=payload.overtime_threshold_minutes,
            weekly_target_percentage=payload.weekly_target_percentage,
            idle_counts_as_break=payload.idle_counts_as_break,
            timezone=tz,
            holiday_dates_json=json.dumps(sorted(set(payload.holiday_dates))),
        )
        db.add(schedule)
        db.flush()
        attendance_audit_service.record(
            db,
            hr_action="SCHEDULE_CREATED",
            reason=f"Created schedule for team {schedule.team_name}",
            actor_id=actor_id,
            record_id=schedule.id,
            updated_value=TeamScheduleService.serialize_schedule(schedule),
        )
        db.commit()
        db.refresh(schedule)
        return schedule

    @staticmethod
    def assign_employee_team(
        db: Session,
        *,
        employee_id: int,
        team_name: str,
        project_name: Optional[str],
        effective_from: date,
        actor_id: Optional[int],
    ) -> EmployeeTeamHistory:
        emp = db.query(Employee).filter(Employee.id == employee_id).first()
        if not emp:
            raise HTTPException(status_code=404, detail="Employee not found")

        schedule = db.query(TeamSchedule).filter(TeamSchedule.team_name == team_name.strip()).first()
        if not schedule:
            raise HTTPException(status_code=404, detail=f"Team schedule '{team_name}' not found")

        # Close open prior team history records prior to effective_from
        open_entries: List[EmployeeTeamHistory] = (
            db.query(EmployeeTeamHistory)
            .filter(
                EmployeeTeamHistory.employee_id == employee_id,
                EmployeeTeamHistory.effective_to.is_(None),
            )
            .all()
        )
        prev_team = emp.team
        prev_project = emp.project

        for row in open_entries:
            if row.effective_from >= effective_from:
                db.delete(row)
            else:
                row.effective_to = effective_from - timedelta(days=1)

        history = EmployeeTeamHistory(
            employee_id=employee_id,
            team_schedule_id=schedule.id,
            team_name=schedule.team_name,
            project_name=project_name or schedule.project_name,
            effective_from=effective_from,
            effective_to=None,
            assigned_by=actor_id,
        )
        db.add(history)

        if effective_from <= date.today():
            emp.team = schedule.team_name
            emp.project = project_name or schedule.project_name

        attendance_audit_service.record(
            db,
            hr_action="TEAM_ALLOCATION_UPDATED",
            reason=f"Assigned employee to team '{schedule.team_name}' effective {effective_from.isoformat()}",
            actor_id=actor_id,
            employee_id=employee_id,
            previous_value={"team": prev_team, "project": prev_project},
            updated_value={
                "team": schedule.team_name,
                "project": project_name or schedule.project_name,
                "effective_from": effective_from.isoformat(),
            },
        )
        db.commit()
        db.refresh(history)
        return history

    @staticmethod
    def resolve_schedule_for_date(
        db: Session,
        employee: Employee,
        target_date: date,
    ) -> Tuple[Optional[TeamSchedule], str, Optional[str]]:
        TeamScheduleService.ensure_default_schedules(db)

        hist = (
            db.query(EmployeeTeamHistory)
            .filter(
                EmployeeTeamHistory.employee_id == employee.id,
                EmployeeTeamHistory.effective_from <= target_date,
                (EmployeeTeamHistory.effective_to.is_(None) | (EmployeeTeamHistory.effective_to >= target_date)),
            )
            .order_by(EmployeeTeamHistory.effective_from.desc())
            .first()
        )
        if hist and hist.team_schedule_id:
            sched = db.query(TeamSchedule).filter(TeamSchedule.id == hist.team_schedule_id).first()
            if sched:
                return sched, hist.team_name, hist.project_name or employee.project

        if employee.team:
            sched = db.query(TeamSchedule).filter(TeamSchedule.team_name == employee.team).first()
            if sched:
                return sched, sched.team_name, employee.project or sched.project_name

        default_sched = db.query(TeamSchedule).order_by(TeamSchedule.id.asc()).first()
        return (
            default_sched,
            default_sched.team_name if default_sched else (employee.team or "Unassigned"),
            employee.project or (default_sched.project_name if default_sched else None),
        )

    @staticmethod
    def create_exception(
        db: Session,
        payload: AttendanceExceptionCreateRequest,
        actor_id: Optional[int],
    ) -> AttendanceException:
        emp = db.query(Employee).filter(Employee.id == payload.employee_id).first()
        if not emp:
            raise HTTPException(status_code=404, detail="Employee not found")
        exc_row = AttendanceException(
            employee_id=payload.employee_id,
            exception_date=payload.exception_date,
            exception_type=payload.exception_type,
            start_time=payload.start_time,
            end_time=payload.end_time,
            approved_by=actor_id,
            reason=payload.reason.strip(),
        )
        db.add(exc_row)
        db.flush()
        attendance_audit_service.record(
            db,
            hr_action="EXCEPTION_ADDED",
            reason=payload.reason,
            actor_id=actor_id,
            employee_id=payload.employee_id,
            record_id=exc_row.id,
            updated_value={
                "date": payload.exception_date.isoformat(),
                "type": payload.exception_type,
                "start_time": payload.start_time,
                "end_time": payload.end_time,
            },
        )
        db.commit()
        db.refresh(exc_row)
        return exc_row


team_schedule_service = TeamScheduleService()
