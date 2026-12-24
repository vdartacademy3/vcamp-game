import json
from datetime import date, datetime, time, timedelta, timezone
from typing import List, Optional, Tuple
from zoneinfo import ZoneInfo
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from ..models.attendance import (
    AttendanceEventLog,
    AttendanceException,
    AttendanceSession,
    DailyAttendance,
    EmployeeLeaveRecord,
    TeamSchedule,
)
from ..models.user import Employee
from .attendance_session_service import reconstruct_session_intervals
from .overtime_service import overtime_service
from .team_schedule_service import team_schedule_service


def _parse_hhmm(value: str, fallback: time) -> time:
    try:
        hh, mm = value.strip().split(":")
        return time(int(hh), int(mm))
    except Exception:
        return fallback


def _get_zone(tz_name: str) -> ZoneInfo:
    try:
        return ZoneInfo(tz_name or "UTC")
    except Exception:
        return ZoneInfo("UTC")


def _local_dt_to_utc_naive(local_naive: datetime, tz_name: str) -> datetime:
    tz = _get_zone(tz_name)
    return local_naive.replace(tzinfo=tz).astimezone(timezone.utc).replace(tzinfo=None)


def _utc_naive_to_local_naive(utc_naive: datetime, tz_name: str) -> datetime:
    tz = _get_zone(tz_name)
    return utc_naive.replace(tzinfo=timezone.utc).astimezone(tz).replace(tzinfo=None)


def _local_day_utc_window(target_date: date, tz_name: str) -> Tuple[datetime, datetime]:
    tz = _get_zone(tz_name)
    local_start = datetime.combine(target_date, time.min, tzinfo=tz)
    local_end = local_start + timedelta(days=1)
    return (
        local_start.astimezone(timezone.utc).replace(tzinfo=None),
        local_end.astimezone(timezone.utc).replace(tzinfo=None),
    )


def _merge_intervals(intervals: List[Tuple[datetime, datetime]]) -> List[Tuple[datetime, datetime]]:
    if not intervals:
        return []
    ordered = sorted((s, e) for s, e in intervals if e > s)
    if not ordered:
        return []
    merged: List[Tuple[datetime, datetime]] = [ordered[0]]
    for s_dt, e_dt in ordered[1:]:
        if s_dt <= merged[-1][1]:
            merged[-1] = (merged[-1][0], max(merged[-1][1], e_dt))
        else:
            merged.append((s_dt, e_dt))
    return merged


class AttendanceCalculationService:
    """
    Authoritative server-side attendance calculator:
    - Converts timestamps to the team's configured local timezone
    - Splits sessions crossing midnight cleanly onto each calendar date
    - Excludes sleep/hibernate pauses from active attendance
    - Merges overlapping session intervals to guarantee zero double-counting
    - Applies holidays, approved leaves, and schedule exceptions
    """

    @staticmethod
    def recalculate_day(
        db: Session,
        employee: Employee,
        target_date: date,
        *,
        preserve_hr_adjustment: bool = True,
    ) -> DailyAttendance:
        existing = (
            db.query(DailyAttendance)
            .filter(
                DailyAttendance.employee_id == employee.id,
                DailyAttendance.attendance_date == target_date,
            )
            .first()
        )

        if existing and existing.hr_adjusted and preserve_hr_adjustment:
            return existing

        schedule, team_name, project_name = team_schedule_service.resolve_schedule_for_date(
            db, employee, target_date
        )
        tz_name = getattr(schedule, "timezone", None) or "UTC"

        exceptions = (
            db.query(AttendanceException)
            .filter(
                AttendanceException.employee_id == employee.id,
                AttendanceException.exception_date == target_date,
            )
            .all()
        )
        leave = (
            db.query(EmployeeLeaveRecord)
            .filter(
                EmployeeLeaveRecord.employee_id == employee.id,
                EmployeeLeaveRecord.leave_date == target_date,
                EmployeeLeaveRecord.is_approved == True,
            )
            .first()
        )

        working_days = [0, 1, 2, 3, 4]
        holidays: set[str] = set()
        sched_start = time(9, 0)
        sched_end = time(18, 0)
        grace_min = 15
        late_thresh_min = 15
        half_day_thresh_min = 240
        min_work_min = 480
        idle_counts_as_break = True

        if schedule:
            try:
                working_days = json.loads(schedule.working_days_json or "[0,1,2,3,4]")
            except Exception:
                working_days = [0, 1, 2, 3, 4]
            try:
                holidays = set(json.loads(schedule.holiday_dates_json or "[]"))
            except Exception:
                holidays = set()
            sched_start = _parse_hhmm(schedule.start_time, sched_start)
            sched_end = _parse_hhmm(schedule.end_time, sched_end)
            grace_min = schedule.grace_period_minutes
            late_thresh_min = max(grace_min, schedule.late_threshold_minutes)
            half_day_thresh_min = schedule.half_day_threshold_minutes
            min_work_min = schedule.min_working_minutes
            idle_counts_as_break = bool(getattr(schedule, "idle_counts_as_break", True))

        excused_late = False
        has_approved_leave = leave is not None
        has_holiday_exc = False
        for exc in exceptions:
            if exc.exception_type == "approved_leave":
                has_approved_leave = True
            elif exc.exception_type == "holiday":
                has_holiday_exc = True
            elif exc.exception_type == "excused_late":
                excused_late = True
            elif exc.exception_type == "schedule_override":
                if exc.start_time:
                    sched_start = _parse_hhmm(exc.start_time, sched_start)
                if exc.end_time:
                    sched_end = _parse_hhmm(exc.end_time, sched_end)

        is_holiday = (
            has_holiday_exc
            or target_date.isoformat() in holidays
            or target_date.weekday() not in working_days
        )

        is_overnight = sched_end <= sched_start
        expected_start_local = datetime.combine(target_date, sched_start)
        expected_end_local = (
            datetime.combine(target_date + timedelta(days=1), sched_end)
            if is_overnight
            else datetime.combine(target_date, sched_end)
        )
        expected_start_utc = _local_dt_to_utc_naive(expected_start_local, tz_name)
        expected_end_utc = _local_dt_to_utc_naive(expected_end_local, tz_name)

        if is_overnight:
            win_start_utc = expected_start_utc - timedelta(hours=6)
            next_start_utc = _local_dt_to_utc_naive(
                datetime.combine(target_date + timedelta(days=1), sched_start), tz_name
            )
            win_end_utc = next_start_utc - timedelta(hours=6)
        else:
            win_start_utc, win_end_utc = _local_day_utc_window(target_date, tz_name)

        candidate_sessions: List[AttendanceSession] = (
            db.query(AttendanceSession)
            .filter(
                AttendanceSession.employee_id == employee.id,
                AttendanceSession.session_start < win_end_utc,
                AttendanceSession.last_heartbeat_at >= (win_start_utc - timedelta(hours=12)),
            )
            .order_by(AttendanceSession.session_start.asc())
            .all()
        )

        day_intervals: List[Tuple[datetime, datetime]] = []
        day_verified_ot_intervals: List[Tuple[datetime, datetime]] = []
        matching_sessions: List[AttendanceSession] = []
        total_idle = 0

        for sess in candidate_sessions:
            events = (
                db.query(AttendanceEventLog)
                .filter(AttendanceEventLog.session_uuid == sess.client_session_uuid)
                .all()
            )
            rebuilt = reconstruct_session_intervals(
                events, window_start=win_start_utc, window_end=win_end_utc
            )
            clipped_for_sess = []
            for s_dt, e_dt in rebuilt["active_intervals"]:
                c_start = max(s_dt, win_start_utc)
                c_end = min(e_dt, win_end_utc)
                if c_end > c_start:
                    clipped_for_sess.append((c_start, c_end))

            clipped_ot_for_sess = []
            for s_dt, e_dt in rebuilt["verified_ot_intervals"]:
                c_start = max(s_dt, win_start_utc)
                c_end = min(e_dt, win_end_utc)
                if c_end > c_start:
                    clipped_ot_for_sess.append((c_start, c_end))

            starts_in_day = win_start_utc <= sess.session_start < win_end_utc
            if clipped_for_sess or starts_in_day:
                matching_sessions.append(sess)
                day_intervals.extend(clipped_for_sess)
                day_verified_ot_intervals.extend(clipped_ot_for_sess)
                total_idle += max(0, rebuilt["idle_seconds"])

        merged_intervals = _merge_intervals(day_intervals)
        merged_verified_ot = _merge_intervals(day_verified_ot_intervals)
        raw_active_seconds = sum(int((e - s).total_seconds()) for s, e in merged_intervals)
        idle_deduct = min(raw_active_seconds, total_idle) if idle_counts_as_break else 0
        effective_seconds = max(0, raw_active_seconds - idle_deduct)
        effective_minutes = effective_seconds // 60

        has_incomplete = any(
            s.status in ("incomplete", "recovered") or s.is_estimated for s in matching_sessions
        )
        has_active = any(
            s.status in ("active", "paused_sleep", "paused_hibernate", "paused_locked")
            for s in matching_sessions
        )

        first_startup: Optional[datetime] = None
        last_logout: Optional[datetime] = None
        if merged_intervals:
            first_startup = merged_intervals[0][0]
            last_logout = merged_intervals[-1][1]
        elif matching_sessions:
            first_startup = matching_sessions[0].session_start
            last_logout = matching_sessions[-1].session_end or matching_sessions[-1].last_heartbeat_at

        late_minutes = 0
        early_departure_minutes = 0

        if first_startup and not excused_late and not is_holiday and not has_approved_leave:
            first_local = _utc_naive_to_local_naive(first_startup, tz_name)
            delay_min = int((first_local - expected_start_local).total_seconds() // 60)
            if delay_min > grace_min:
                late_minutes = delay_min

        if last_logout and not has_active and not is_holiday and not has_approved_leave:
            last_local = _utc_naive_to_local_naive(last_logout, tz_name)
            early_min = int((expected_end_local - last_local).total_seconds() // 60)
            if early_min > 0:
                early_departure_minutes = early_min

        # Separate Server-Side Overtime Calculation
        ot_policy = overtime_service.get_effective_policy(db, schedule.id if schedule else None)
        ot_clipped: List[Tuple[datetime, datetime]] = []
        if is_holiday:
            if ot_policy.holiday_ot_enabled:
                ot_clipped = list(merged_verified_ot)
        elif ot_policy.ot_start_point == "scheduled_end":
            for s_dt, e_dt in merged_verified_ot:
                o_start = max(s_dt, expected_end_utc)
                o_end = min(e_dt, win_end_utc)
                if o_end > o_start:
                    ot_clipped.append((o_start, o_end))

        if is_holiday:
            raw_ot_sec = max(
                0,
                sum(int((e - s).total_seconds()) for s, e in ot_clipped) - idle_deduct,
            )
        elif ot_policy.ot_start_point == "after_min_hours":
            net_verified_min = max(
                0,
                (sum(int((e - s).total_seconds()) for s, e in merged_verified_ot) - idle_deduct) // 60,
            )
            raw_ot_sec = max(0, net_verified_min - min_work_min) * 60
        else:
            raw_ot_sec = sum(int((e - s).total_seconds()) for s, e in ot_clipped)

        raw_ot_minutes = max(0, raw_ot_sec // 60)
        has_incomplete_ot = has_incomplete and (
            is_holiday or (last_logout is not None and last_logout > expected_end_utc)
        )
        potential_ot_minutes = (
            0
            if has_incomplete_ot
            else overtime_service.apply_ot_policy_rules(raw_ot_minutes, ot_policy)
        )
        qualifying_session_id = matching_sessions[-1].id if matching_sessions else None
        approved_ot_minutes = overtime_service.sync_overtime_record_for_day(
            db,
            employee=employee,
            calculation_date=target_date,
            schedule=schedule,
            scheduled_end_utc=expected_end_utc,
            actual_end_utc=last_logout,
            qualifying_session_id=qualifying_session_id,
            potential_ot_minutes=potential_ot_minutes,
            has_incomplete_uncertain_ot=has_incomplete_ot,
            policy=ot_policy,
        )

        if has_approved_leave and not matching_sessions:
            status_val = "On Leave"
        elif is_holiday and not matching_sessions:
            status_val = "Holiday"
        elif not matching_sessions:
            status_val = "Absent"
        elif has_incomplete and not has_active and effective_minutes < half_day_thresh_min:
            status_val = "Incomplete Session"
        elif not has_active and effective_minutes < half_day_thresh_min:
            status_val = "Half Day"
        elif late_minutes > late_thresh_min:
            status_val = "Late"
        else:
            status_val = "Present"

        if existing is None:
            try:
                with db.begin_nested():
                    existing = DailyAttendance(
                        employee_id=employee.id,
                        attendance_date=target_date,
                    )
                    db.add(existing)
                    db.flush()
            except IntegrityError:
                existing = (
                    db.query(DailyAttendance)
                    .filter(
                        DailyAttendance.employee_id == employee.id,
                        DailyAttendance.attendance_date == target_date,
                    )
                    .first()
                )

        existing.team_id = schedule.id if schedule else None
        existing.team_name = team_name
        existing.project_name = project_name
        existing.first_startup = first_startup
        existing.last_logout = last_logout
        existing.total_active_seconds = effective_seconds
        existing.total_idle_seconds = total_idle
        existing.effective_working_seconds = effective_seconds
        existing.late_minutes = late_minutes
        existing.early_departure_minutes = early_departure_minutes
        existing.overtime_minutes = potential_ot_minutes
        existing.scheduled_minutes = 0 if is_holiday else min_work_min
        existing.approved_overtime_minutes = approved_ot_minutes
        existing.attendance_status = status_val
        existing.has_incomplete_session = has_incomplete

        db.flush()
        return existing


attendance_calculation_service = AttendanceCalculationService()
