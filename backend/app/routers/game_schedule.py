import logging
import os
import secrets
import time
from typing import Optional

from fastapi import APIRouter, Depends, HTTPException, Query, status
from sqlalchemy.orm import Session

from ..auth.dependencies import get_current_employee
from ..database import get_db
from ..models.game_schedule import EmployeeGameSchedule, EmployeeGameTestSchedule
from ..models.user import Employee
from ..schemas.game_schedule import (
    GameScheduleResponse,
    GameScheduleSyncRequest,
    InviteActionRequest,
    NewRunActionResponse,
    SkipInviteActionResponse,
    StartSessionActionResponse,
)

logger = logging.getLogger("vcamp.game_schedule")

router = APIRouter(prefix="/game-schedule", tags=["Game Schedule"])

HOURLY_INTERVAL_MS = 60 * 60 * 1000
GAME_SESSION_MAX_MS = 60 * 1000
TEST_REMINDER_INTERVAL_MS = 30 * 1000
TEST_SESSION_MAX_MS = 10 * 1000
VALID_STATUSES = {"idle", "invited", "active", "expired"}


def _parse_bool_env(val: Optional[str]) -> Optional[bool]:
    if val is None:
        return None
    norm = val.strip().lower()
    if norm in {"1", "true", "yes"}:
        return True
    if norm in {"0", "false", "no"}:
        return False
    return None


def _resolve_mode_config(requested_test_mode: Optional[bool] = None):
    """
    Resolve (is_test_mode, reminder_interval_ms, session_max_ms, model_cls).
    Production defaults are strictly 60 minutes reminder / 60 seconds game session.
    Test mode uses 30s reminder / 10s game session and writes exclusively to the
    isolated `employee_game_test_schedules` table.
    """
    env_flag = _parse_bool_env(os.getenv("VCAMP_GAME_TEST_MODE"))
    if env_flag is None:
        env_flag = _parse_bool_env(os.getenv("TEST_MODE"))

    runtime_env = (os.getenv("VCAMP_ENV") or os.getenv("ENVIRONMENT") or "development").strip().lower()
    if env_flag is not None:
        is_test = env_flag
    elif requested_test_mode is True and runtime_env != "production":
        is_test = True
    else:
        is_test = False

    if is_test:
        return True, TEST_REMINDER_INTERVAL_MS, TEST_SESSION_MAX_MS, EmployeeGameTestSchedule
    return False, HOURLY_INTERVAL_MS, GAME_SESSION_MAX_MS, EmployeeGameSchedule


def _now_ms() -> int:
    return int(time.time() * 1000)


def _enforce_same_user(supplied_user_id: Optional[int], current_employee: Employee) -> None:
    if supplied_user_id is not None and int(supplied_user_id) != int(current_employee.id):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Access forbidden: you can only access your own break schedule",
        )


def _reconcile_row(
    row,
    now_ms: int,
    interval_ms: int,
    session_max_ms: int,
    is_test: bool,
) -> bool:
    changed = False
    mode_tag = "TEST" if is_test else "PROD"

    if row.last_session_status not in VALID_STATUSES:
        row.last_session_status = "idle"
        changed = True

    if row.last_observed_wall_clock and now_ms < row.last_observed_wall_clock - 5000:
        if row.last_session_status == "active" and (
            not row.last_session_start or now_ms < row.last_session_start
        ):
            row.last_session_status = "expired"
            row.last_completed_session = row.last_observed_wall_clock
            changed = True
            logger.info(
                "[%s] Session expired (clock rollback) user_id=%s session_id=%s",
                mode_tag,
                row.employee_id,
                row.active_session_id,
            )
    elif not row.last_observed_wall_clock or now_ms > row.last_observed_wall_clock:
        row.last_observed_wall_clock = now_ms
        changed = True

    if row.next_reminder_timestamp - now_ms > interval_ms:
        row.next_reminder_timestamp = now_ms + interval_ms
        changed = True

    if row.last_session_status == "active":
        if (
            row.last_session_start is not None
            and row.last_session_expiry is not None
            and row.last_session_expiry > row.last_session_start + session_max_ms
        ):
            row.last_session_expiry = row.last_session_start + session_max_ms
            changed = True

        expiry = row.last_session_expiry
        if not expiry or now_ms >= expiry:
            completed_ts = expiry if (expiry and expiry <= now_ms) else now_ms
            row.last_session_status = "expired"
            row.last_completed_session = completed_ts
            if is_test:
                row.next_reminder_timestamp = completed_ts + interval_ms
            elif row.next_reminder_timestamp <= now_ms:
                row.next_reminder_timestamp = now_ms + interval_ms
            changed = True
            logger.info(
                "[%s] Session expired user_id=%s session_id=%s",
                mode_tag,
                row.employee_id,
                row.active_session_id,
            )

    # Collapse any missed intervals into at most 1 pending invitation when not playing
    if row.last_session_status != "active" and now_ms >= row.next_reminder_timestamp:
        slot = row.next_reminder_timestamp
        row.last_invitation_id = f"invite-{row.employee_id}-{slot}-{now_ms}"
        row.last_reminder_timestamp = now_ms
        row.next_reminder_timestamp = now_ms + interval_ms
        row.active_invite_consumed = False
        row.last_session_status = "invited"
        row.active_session_id = None
        row.active_run_id = None
        changed = True
        logger.info(
            "[%s] Reminder triggered user_id=%s invite_id=%s next_reminder=%s",
            mode_tag,
            row.employee_id,
            row.last_invitation_id,
            row.next_reminder_timestamp,
        )

    return changed


def _get_or_create_schedule(
    db: Session,
    employee_id: int,
    now_ms: int,
    interval_ms: int,
    session_max_ms: int,
    model_cls,
    is_test: bool,
):
    row = db.query(model_cls).filter(model_cls.employee_id == employee_id).first()
    if row is None:
        next_ts = now_ms if is_test else (now_ms + interval_ms)
        row = model_cls(
            employee_id=employee_id,
            last_reminder_timestamp=None,
            next_reminder_timestamp=next_ts,
            last_invitation_id=None,
            last_handled_invitation_id=None,
            active_invite_consumed=False,
            last_shown_invite_id=None,
            last_session_start=None,
            last_session_expiry=None,
            last_session_status="idle",
            last_completed_session=None,
            active_session_id=None,
            active_run_id=None,
            last_observed_wall_clock=now_ms,
        )
        db.add(row)
        db.commit()
        db.refresh(row)
        if is_test and _reconcile_row(row, now_ms, interval_ms, session_max_ms, is_test):
            db.commit()
            db.refresh(row)
        logger.info(
            "[%s] Reminder scheduled user_id=%s interval_ms=%s next_reminder=%s",
            "TEST" if is_test else "PROD",
            employee_id,
            interval_ms,
            next_ts,
        )
        return row

    if _reconcile_row(row, now_ms, interval_ms, session_max_ms, is_test):
        db.commit()
        db.refresh(row)
    return row


def _to_response(row, now_ms: int, is_test: bool) -> GameScheduleResponse:
    return GameScheduleResponse(
        user_id=row.employee_id,
        last_reminder_timestamp=row.last_reminder_timestamp,
        next_reminder_timestamp=row.next_reminder_timestamp,
        last_invitation_id=row.last_invitation_id,
        last_handled_invitation_id=row.last_handled_invitation_id,
        active_invite_consumed=bool(row.active_invite_consumed),
        last_shown_invite_id=row.last_shown_invite_id,
        last_session_start=row.last_session_start,
        last_session_expiry=row.last_session_expiry,
        last_session_status=row.last_session_status,
        last_completed_session=row.last_completed_session,
        active_session_id=row.active_session_id,
        active_run_id=row.active_run_id,
        last_observed_wall_clock=row.last_observed_wall_clock,
        server_now_ms=now_ms,
        test_mode=is_test,
    )


@router.get("", response_model=GameScheduleResponse)
def get_my_game_schedule(
    user_id: Optional[int] = Query(default=None),
    test_mode: Optional[bool] = Query(default=None),
    current_employee: Employee = Depends(get_current_employee),
    db: Session = Depends(get_db),
):
    """Return the authenticated employee's own reminder & game session schedule."""
    _enforce_same_user(user_id, current_employee)
    is_test, interval_ms, session_max_ms, model_cls = _resolve_mode_config(test_mode)
    now_ms = _now_ms()
    row = _get_or_create_schedule(db, current_employee.id, now_ms, interval_ms, session_max_ms, model_cls, is_test)
    return _to_response(row, now_ms, is_test)


@router.post("/mark-invite-shown", response_model=GameScheduleResponse)
def mark_invite_shown(
    body: InviteActionRequest,
    test_mode: Optional[bool] = Query(default=None),
    current_employee: Employee = Depends(get_current_employee),
    db: Session = Depends(get_db),
):
    _enforce_same_user(body.user_id, current_employee)
    is_test, interval_ms, session_max_ms, model_cls = _resolve_mode_config(test_mode)
    now_ms = _now_ms()
    row = _get_or_create_schedule(db, current_employee.id, now_ms, interval_ms, session_max_ms, model_cls, is_test)
    if row.last_invitation_id == body.invite_id and row.last_shown_invite_id != body.invite_id:
        row.last_shown_invite_id = body.invite_id
        db.commit()
        db.refresh(row)
    return _to_response(row, now_ms, is_test)


@router.post("/start-session", response_model=StartSessionActionResponse)
def start_game_session(
    body: InviteActionRequest,
    test_mode: Optional[bool] = Query(default=None),
    current_employee: Employee = Depends(get_current_employee),
    db: Session = Depends(get_db),
):
    """
    Atomically consume an eligible invitation for the authenticated employee
    and start a strict timed stress-relief session (60s prod / 10s test).
    """
    _enforce_same_user(body.user_id, current_employee)
    is_test, interval_ms, session_max_ms, model_cls = _resolve_mode_config(test_mode)
    now_ms = _now_ms()
    row = _get_or_create_schedule(db, current_employee.id, now_ms, interval_ms, session_max_ms, model_cls, is_test)

    if (
        row.last_session_status != "invited"
        or not row.last_invitation_id
        or row.last_invitation_id != body.invite_id
        or row.active_invite_consumed
        or row.last_handled_invitation_id == body.invite_id
    ):
        return StartSessionActionResponse(
            ok=False,
            reason="invitation_already_handled_or_session_unavailable",
            schedule=_to_response(row, now_ms, is_test),
        )

    suffix = secrets.token_hex(3)
    row.active_invite_consumed = True
    row.last_handled_invitation_id = body.invite_id
    row.last_shown_invite_id = body.invite_id
    row.last_session_start = now_ms
    row.last_session_expiry = now_ms + session_max_ms
    row.last_session_status = "active"
    row.active_session_id = f"sess-{current_employee.id}-{now_ms}-{suffix}"
    row.active_run_id = f"run-{current_employee.id}-{now_ms}-{suffix}"
    row.last_observed_wall_clock = max(row.last_observed_wall_clock or 0, now_ms)
    db.commit()
    db.refresh(row)
    logger.info(
        "[%s] PLAY -> Session started user_id=%s session_id=%s duration_ms=%s expiry=%s",
        "TEST" if is_test else "PROD",
        current_employee.id,
        row.active_session_id,
        session_max_ms,
        row.last_session_expiry,
    )
    return StartSessionActionResponse(ok=True, schedule=_to_response(row, now_ms, is_test))


@router.post("/skip-invite", response_model=SkipInviteActionResponse)
def skip_game_invite(
    body: InviteActionRequest,
    test_mode: Optional[bool] = Query(default=None),
    current_employee: Employee = Depends(get_current_employee),
    db: Session = Depends(get_db),
):
    """
    Idempotently dismiss an invitation on SKIP, prevent repeat display,
    and schedule the next reminder interval cleanly (60m prod / 30s test).
    """
    _enforce_same_user(body.user_id, current_employee)
    is_test, interval_ms, session_max_ms, model_cls = _resolve_mode_config(test_mode)
    now_ms = _now_ms()
    row = _get_or_create_schedule(db, current_employee.id, now_ms, interval_ms, session_max_ms, model_cls, is_test)

    if (
        row.last_session_status != "invited"
        or not row.last_invitation_id
        or row.last_invitation_id != body.invite_id
        or row.last_handled_invitation_id == body.invite_id
    ):
        return SkipInviteActionResponse(
            ok=False,
            reason="invitation_already_handled_or_unavailable",
            schedule=_to_response(row, now_ms, is_test),
        )

    row.active_invite_consumed = True
    row.last_handled_invitation_id = body.invite_id
    row.last_shown_invite_id = body.invite_id
    row.last_session_status = "idle"
    row.active_session_id = None
    row.active_run_id = None
    row.next_reminder_timestamp = max(row.next_reminder_timestamp or 0, now_ms + interval_ms)
    row.last_observed_wall_clock = max(row.last_observed_wall_clock or 0, now_ms)
    db.commit()
    db.refresh(row)
    logger.info(
        "[%s] SKIP -> Reminder scheduled user_id=%s next_reminder=%s",
        "TEST" if is_test else "PROD",
        current_employee.id,
        row.next_reminder_timestamp,
    )
    return SkipInviteActionResponse(ok=True, schedule=_to_response(row, now_ms, is_test))


@router.post("/new-run", response_model=NewRunActionResponse)
def start_new_run_within_session(
    test_mode: Optional[bool] = Query(default=None),
    current_employee: Employee = Depends(get_current_employee),
    db: Session = Depends(get_db),
):
    """Restart gameplay inside an already-active break without extending expiry."""
    is_test, interval_ms, session_max_ms, model_cls = _resolve_mode_config(test_mode)
    now_ms = _now_ms()
    row = _get_or_create_schedule(db, current_employee.id, now_ms, interval_ms, session_max_ms, model_cls, is_test)
    if (
        row.last_session_status != "active"
        or not row.last_session_expiry
        or now_ms >= row.last_session_expiry
    ):
        return NewRunActionResponse(ok=False, active_run_id=None, schedule=_to_response(row, now_ms, is_test))

    row.active_run_id = f"run-{current_employee.id}-{now_ms}-{secrets.token_hex(3)}"
    row.last_observed_wall_clock = max(row.last_observed_wall_clock or 0, now_ms)
    db.commit()
    db.refresh(row)
    return NewRunActionResponse(ok=True, active_run_id=row.active_run_id, schedule=_to_response(row, now_ms, is_test))


@router.post("/complete-session", response_model=GameScheduleResponse)
def complete_game_session(
    test_mode: Optional[bool] = Query(default=None),
    current_employee: Employee = Depends(get_current_employee),
    db: Session = Depends(get_db),
):
    """Finalize the employee's active session as expired without recording any gameplay score."""
    is_test, interval_ms, session_max_ms, model_cls = _resolve_mode_config(test_mode)
    now_ms = _now_ms()
    row = _get_or_create_schedule(db, current_employee.id, now_ms, interval_ms, session_max_ms, model_cls, is_test)
    if row.last_session_status != "expired" or not row.last_completed_session:
        row.last_session_status = "expired"
        row.last_completed_session = now_ms
        if is_test or row.next_reminder_timestamp <= now_ms:
            row.next_reminder_timestamp = now_ms + interval_ms
        row.last_observed_wall_clock = max(row.last_observed_wall_clock or 0, now_ms)
        db.commit()
        db.refresh(row)
        logger.info(
            "[%s] Session expired (completed) user_id=%s next_reminder=%s",
            "TEST" if is_test else "PROD",
            current_employee.id,
            row.next_reminder_timestamp,
        )
    return _to_response(row, now_ms, is_test)


@router.post("/sync", response_model=GameScheduleResponse)
def sync_offline_schedule(
    body: GameScheduleSyncRequest,
    test_mode: Optional[bool] = Query(default=None),
    current_employee: Employee = Depends(get_current_employee),
    db: Session = Depends(get_db),
):
    """
    Safely reconcile offline local schedule transitions for the authenticated employee.
    """
    _enforce_same_user(body.user_id, current_employee)
    is_test, interval_ms, session_max_ms, model_cls = _resolve_mode_config(test_mode)
    now_ms = _now_ms()
    row = _get_or_create_schedule(db, current_employee.id, now_ms, interval_ms, session_max_ms, model_cls, is_test)

    if (
        row.last_session_status == "invited"
        and body.last_invitation_id == row.last_invitation_id
        and row.last_handled_invitation_id != row.last_invitation_id
    ):
        if body.last_session_status in ("active", "expired") and body.last_session_start is not None:
            start_ts = min(int(body.last_session_start), now_ms)
            row.active_invite_consumed = True
            row.last_handled_invitation_id = row.last_invitation_id
            row.last_shown_invite_id = row.last_invitation_id
            row.last_session_start = start_ts
            row.last_session_expiry = start_ts + session_max_ms
            row.last_session_status = "expired" if now_ms >= row.last_session_expiry else "active"
            if row.last_session_status == "expired":
                row.last_completed_session = row.last_session_expiry
        elif body.last_handled_invitation_id == row.last_invitation_id or body.active_invite_consumed:
            row.active_invite_consumed = True
            row.last_handled_invitation_id = row.last_invitation_id
            row.last_shown_invite_id = row.last_invitation_id
            row.last_session_status = "idle"
            row.next_reminder_timestamp = max(row.next_reminder_timestamp, now_ms + interval_ms)
    elif row.last_session_status == "active" and body.last_session_status == "expired":
        row.last_session_status = "expired"
        row.last_completed_session = min(int(body.last_completed_session or now_ms), now_ms)

    if body.last_shown_invite_id and body.last_shown_invite_id == row.last_invitation_id:
        row.last_shown_invite_id = body.last_shown_invite_id

    _reconcile_row(row, now_ms, interval_ms, session_max_ms, is_test)
    db.commit()
    db.refresh(row)
    return _to_response(row, now_ms, is_test)


@router.post("/test-login-invite", response_model=GameScheduleResponse)
def trigger_test_login_invite(
    test_mode: Optional[bool] = Query(default=None),
    current_employee: Employee = Depends(get_current_employee),
    db: Session = Depends(get_db),
):
    """TEST_MODE only: show break invitation immediately when an employee logs in."""
    is_test, interval_ms, session_max_ms, model_cls = _resolve_mode_config(test_mode)
    if not is_test:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Test login invite is only available in TEST_MODE",
        )
    now_ms = _now_ms()
    row = _get_or_create_schedule(db, current_employee.id, now_ms, interval_ms, session_max_ms, model_cls, is_test)
    if row.last_session_status != "active":
        row.last_invitation_id = f"invite-login-{current_employee.id}-{now_ms}-{secrets.token_hex(2)}"
        row.last_reminder_timestamp = now_ms
        row.next_reminder_timestamp = now_ms + interval_ms
        row.active_invite_consumed = False
        row.last_shown_invite_id = None
        row.last_session_status = "invited"
        row.active_session_id = None
        row.active_run_id = None
        row.last_observed_wall_clock = max(row.last_observed_wall_clock or 0, now_ms)
        db.commit()
        db.refresh(row)
        logger.info(
            "[TEST] Reminder triggered (login) user_id=%s invite_id=%s next_reminder=%s",
            current_employee.id,
            row.last_invitation_id,
            row.next_reminder_timestamp,
        )
    return _to_response(row, now_ms, is_test)
