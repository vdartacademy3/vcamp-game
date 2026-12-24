import json
from datetime import date, datetime, timedelta, timezone
from typing import Dict, List, Optional, Set, Tuple
from zoneinfo import ZoneInfo
from sqlalchemy.orm import Session

from ..models.attendance import AttendanceEventLog, AttendanceSession, EmployeeDevice
from ..models.user import Employee
from ..schemas.attendance import AttendanceEventInput
from .team_schedule_service import team_schedule_service


def normalize_utc_naive(dt: datetime) -> datetime:
    """Convert any aware datetime to naive UTC; assume UTC if naive."""
    if dt.tzinfo is not None:
        return dt.astimezone(timezone.utc).replace(tzinfo=None)
    return dt


def to_local_date(utc_naive: datetime, tz_name: str) -> date:
    try:
        tz = ZoneInfo(tz_name or "UTC")
    except Exception:
        tz = ZoneInfo("UTC")
    return utc_naive.replace(tzinfo=timezone.utc).astimezone(tz).date()


def reconstruct_session_intervals(
    events: List[AttendanceEventLog],
    *,
    window_start: Optional[datetime] = None,
    window_end: Optional[datetime] = None,
) -> Dict:
    """
    Pure server-side timeline reconstruction from sorted verified AttendanceEventLog records.
    - Excludes SLEEP and HIBERNATE pauses from active_seconds cleanly.
    - Counts LOCK intervals inside locked_seconds and eligible active intervals per policy.
    - Handles out-of-order replays deterministically.
    """
    ordered = sorted(events, key=lambda e: (e.event_timestamp, e.id or 0))
    if not ordered:
        return {
            "session_start": None,
            "session_end": None,
            "last_confirmed": None,
            "active_seconds": 0,
            "locked_seconds": 0,
            "sleep_seconds": 0,
            "idle_seconds": 0,
            "status": "active",
            "end_reason": None,
            "is_estimated": False,
            "active_intervals": [],
            "verified_ot_intervals": [],
        }

    state = "ACTIVE"  # ACTIVE | LOCKED | SLEEP | HIBERNATE | ENDED
    cursor_ts = ordered[0].event_timestamp
    active_intervals: List[Tuple[datetime, datetime]] = []
    verified_ot_intervals: List[Tuple[datetime, datetime]] = []
    locked_sec = 0
    sleep_sec = 0
    idle_sec = 0
    end_reason: Optional[str] = None
    is_estimated = False
    session_end: Optional[datetime] = None

    for evt in ordered:
        ts = evt.event_timestamp
        etype = evt.event_type.lower()
        gap = max(0, int((ts - cursor_ts).total_seconds()))

        if gap > 0:
            if state == "ACTIVE":
                active_intervals.append((cursor_ts, ts))
                verified_ot_intervals.append((cursor_ts, ts))
            elif state == "LOCKED":
                locked_sec += gap
                active_intervals.append((cursor_ts, ts))
            elif state in ("SLEEP", "HIBERNATE"):
                sleep_sec += gap

        if evt.idle_delta_seconds > 0 and state not in ("SLEEP", "HIBERNATE"):
            if (window_start is None or ts >= window_start) and (window_end is None or ts < window_end):
                idle_sec += min(evt.idle_delta_seconds, max(gap, 300))

        if etype in ("login", "session_start", "startup", "resume", "unlock"):
            if state != "ENDED":
                state = "ACTIVE"
        elif etype == "lock":
            if state != "ENDED":
                state = "LOCKED"
        elif etype == "sleep":
            if state != "ENDED":
                state = "SLEEP"
        elif etype == "hibernate":
            if state != "ENDED":
                state = "HIBERNATE"
        elif etype in ("logout", "shutdown"):
            state = "ENDED"
            session_end = ts
            end_reason = etype
            is_estimated = False
        elif etype == "crash_recovery":
            state = "ENDED"
            session_end = ts
            end_reason = "estimated_last_confirmed_event"
            is_estimated = True

        if ts > cursor_ts:
            cursor_ts = ts

    merged: List[Tuple[datetime, datetime]] = []
    for s_dt, e_dt in sorted(active_intervals, key=lambda x: x[0]):
        if e_dt <= s_dt:
            continue
        if merged and s_dt <= merged[-1][1]:
            merged[-1] = (merged[-1][0], max(merged[-1][1], e_dt))
        else:
            merged.append((s_dt, e_dt))

    active_sec = sum(int((e - s).total_seconds()) for s, e in merged)

    if state == "ENDED":
        final_status = "incomplete" if is_estimated else "completed"
    elif state == "SLEEP":
        final_status = "paused_sleep"
    elif state == "HIBERNATE":
        final_status = "paused_hibernate"
    elif state == "LOCKED":
        final_status = "paused_locked"
    else:
        final_status = "active"

    merged_ot: List[Tuple[datetime, datetime]] = []
    for s_dt, e_dt in sorted(verified_ot_intervals, key=lambda x: x[0]):
        if e_dt <= s_dt:
            continue
        if merged_ot and s_dt <= merged_ot[-1][1]:
            merged_ot[-1] = (merged_ot[-1][0], max(merged_ot[-1][1], e_dt))
        else:
            merged_ot.append((s_dt, e_dt))

    return {
        "session_start": ordered[0].event_timestamp,
        "session_end": session_end,
        "last_confirmed": ordered[-1].event_timestamp,
        "active_seconds": active_sec,
        "locked_seconds": locked_sec,
        "sleep_seconds": sleep_sec,
        "idle_seconds": idle_sec,
        "status": final_status,
        "end_reason": end_reason,
        "is_estimated": is_estimated,
        "active_intervals": merged,
        "verified_ot_intervals": merged_ot,
    }


class AttendanceSessionService:
    """
    Processes real-time & queued laptop attendance lifecycle events safely:
    LOGIN, SESSION_START, HEARTBEAT, LOCK, UNLOCK, SLEEP, HIBERNATE, RESUME,
    LOGOUT, SHUTDOWN, and CRASH_RECOVERY.
    Computes all durations server-side from verified timestamps and enforces idempotency.
    """

    @staticmethod
    def ingest_event(
        db: Session,
        *,
        employee: Employee,
        device: EmployeeDevice,
        evt: AttendanceEventInput,
    ) -> Tuple[Optional[AttendanceSession], Set[date]]:
        event_dt = normalize_utc_naive(evt.event_timestamp)
        schedule, _, _ = team_schedule_service.resolve_schedule_for_date(
            db, employee, event_dt.date()
        )
        tz_name = getattr(schedule, "timezone", None) or "UTC"
        local_dt_date = to_local_date(event_dt, tz_name)
        affected_dates: Set[date] = {local_dt_date}
        if schedule and schedule.end_time <= schedule.start_time:
            affected_dates.add(local_dt_date - timedelta(days=1))

        if (
            db.query(AttendanceEventLog)
            .filter(AttendanceEventLog.event_uuid == evt.event_uuid)
            .first()
        ):
            existing_sess = (
                db.query(AttendanceSession)
                .filter(AttendanceSession.client_session_uuid == evt.session_uuid)
                .first()
            )
            return existing_sess, affected_dates

        etype = evt.event_type.lower()
        session = (
            db.query(AttendanceSession)
            .filter(AttendanceSession.client_session_uuid == evt.session_uuid)
            .first()
        )

        # Close any unclosed prior session on startup/login using last confirmed timestamp as estimated closure
        if session is None and etype in ("login", "session_start", "startup"):
            prior_open = (
                db.query(AttendanceSession)
                .filter(
                    AttendanceSession.employee_id == employee.id,
                    AttendanceSession.client_session_uuid != evt.session_uuid,
                    AttendanceSession.session_start < event_dt,
                    AttendanceSession.status.in_(
                        ["active", "paused_sleep", "paused_hibernate", "paused_locked"]
                    ),
                )
                .all()
            )
            for old in prior_open:
                close_ts = min(old.last_heartbeat_at, event_dt) if old.last_heartbeat_at else old.session_start
                old_events = (
                    db.query(AttendanceEventLog)
                    .filter(AttendanceEventLog.session_uuid == old.client_session_uuid)
                    .all()
                )
                has_terminal = any(
                    e.event_type.lower() in ("logout", "shutdown", "crash_recovery") for e in old_events
                )
                auto_evt_uuid = f"auto-close-{old.client_session_uuid}"
                if not has_terminal and not any(e.event_uuid == auto_evt_uuid for e in old_events):
                    db.add(
                        AttendanceEventLog(
                            event_uuid=auto_evt_uuid,
                            employee_id=employee.id,
                            device_id=old.device_id,
                            session_uuid=old.client_session_uuid,
                            event_type="crash_recovery",
                            event_timestamp=close_ts,
                            active_delta_seconds=0,
                            idle_delta_seconds=0,
                            signature_valid=True,
                            payload_json=json.dumps({"auto_closed_by_session": evt.session_uuid}),
                        )
                    )
                    db.flush()
                    old_events = (
                        db.query(AttendanceEventLog)
                        .filter(AttendanceEventLog.session_uuid == old.client_session_uuid)
                        .all()
                    )
                old_rebuilt = reconstruct_session_intervals(old_events)
                old.session_end = old_rebuilt["session_end"] or close_ts
                old.active_seconds = old_rebuilt["active_seconds"]
                old.locked_seconds = old_rebuilt["locked_seconds"]
                old.sleep_seconds = old_rebuilt["sleep_seconds"]
                old.idle_seconds = old_rebuilt["idle_seconds"]
                old.status = "incomplete"
                old.is_estimated = True
                old.end_reason = "estimated_last_confirmed_event"
                old.source_events_count = len(old_events)
                affected_dates.add(to_local_date(close_ts, tz_name))

        local_att_date = to_local_date(event_dt, tz_name)

        if session is None:
            session = AttendanceSession(
                client_session_uuid=evt.session_uuid,
                employee_id=employee.id,
                device_id=device.id,
                team_schedule_id=schedule.id if schedule else None,
                attendance_date=local_att_date,
                session_start=event_dt,
                last_heartbeat_at=event_dt,
                active_seconds=0,
                idle_seconds=0,
                locked_seconds=0,
                sleep_seconds=0,
                status="active",
                is_estimated=False,
                source_events_count=0,
            )
            db.add(session)
            db.flush()

        db.add(
            AttendanceEventLog(
                event_uuid=evt.event_uuid,
                employee_id=employee.id,
                device_id=device.id,
                session_uuid=evt.session_uuid,
                event_type=etype,
                event_timestamp=event_dt,
                active_delta_seconds=evt.active_delta_seconds,
                idle_delta_seconds=evt.idle_delta_seconds,
                signature_valid=True,
                payload_json=json.dumps(evt.metadata) if evt.metadata else None,
            )
        )
        db.flush()

        all_events = (
            db.query(AttendanceEventLog)
            .filter(AttendanceEventLog.session_uuid == evt.session_uuid)
            .all()
        )
        rebuilt = reconstruct_session_intervals(all_events)
        if rebuilt["session_start"]:
            session.session_start = rebuilt["session_start"]
            session.attendance_date = to_local_date(rebuilt["session_start"], tz_name)
            affected_dates.add(session.attendance_date)
        if rebuilt["last_confirmed"]:
            session.last_heartbeat_at = rebuilt["last_confirmed"]
            affected_dates.add(to_local_date(rebuilt["last_confirmed"], tz_name))
        if rebuilt["session_end"]:
            session.session_end = rebuilt["session_end"]
            affected_dates.add(to_local_date(rebuilt["session_end"], tz_name))

        session.active_seconds = rebuilt["active_seconds"]
        session.locked_seconds = rebuilt["locked_seconds"]
        session.sleep_seconds = rebuilt["sleep_seconds"]
        session.idle_seconds = rebuilt["idle_seconds"]
        session.status = rebuilt["status"]
        session.end_reason = rebuilt["end_reason"]
        session.is_estimated = rebuilt["is_estimated"]
        session.source_events_count = len(all_events)

        for s_dt, e_dt in rebuilt["active_intervals"]:
            cur_d = to_local_date(s_dt, tz_name)
            end_d = to_local_date(e_dt, tz_name)
            while cur_d <= end_d:
                affected_dates.add(cur_d)
                cur_d = date.fromordinal(cur_d.toordinal() + 1)

        newer_event_exists = (
            db.query(AttendanceEventLog.id)
            .filter(
                AttendanceEventLog.employee_id == employee.id,
                AttendanceEventLog.event_timestamp > event_dt,
            )
            .first()
            is not None
        )
        if not newer_event_exists:
            employee.last_activity = datetime.utcnow()
            if etype in ("shutdown", "logout"):
                employee.attendance_status = "Signed Out"
            elif etype in ("sleep", "hibernate", "lock"):
                employee.attendance_status = "Away"
            else:
                employee.attendance_status = "Present"

        db.flush()
        return session, affected_dates


attendance_session_service = AttendanceSessionService()
