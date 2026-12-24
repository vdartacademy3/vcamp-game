from typing import Optional
from pydantic import BaseModel, ConfigDict


class GameScheduleResponse(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    user_id: int
    last_reminder_timestamp: Optional[int] = None
    next_reminder_timestamp: int
    last_invitation_id: Optional[str] = None
    last_handled_invitation_id: Optional[str] = None
    active_invite_consumed: bool = False
    last_shown_invite_id: Optional[str] = None
    last_session_start: Optional[int] = None
    last_session_expiry: Optional[int] = None
    last_session_status: str
    last_completed_session: Optional[int] = None
    active_session_id: Optional[str] = None
    active_run_id: Optional[str] = None
    last_observed_wall_clock: int
    server_now_ms: int
    test_mode: bool = False


class InviteActionRequest(BaseModel):
    invite_id: str
    user_id: Optional[int] = None


class StartSessionActionResponse(BaseModel):
    ok: bool
    reason: Optional[str] = None
    schedule: GameScheduleResponse


class SkipInviteActionResponse(BaseModel):
    ok: bool
    reason: Optional[str] = None
    schedule: GameScheduleResponse


class NewRunActionResponse(BaseModel):
    ok: bool
    active_run_id: Optional[str] = None
    schedule: GameScheduleResponse


class GameScheduleSyncRequest(BaseModel):
    user_id: Optional[int] = None
    last_reminder_timestamp: Optional[int] = None
    next_reminder_timestamp: Optional[int] = None
    last_invitation_id: Optional[str] = None
    last_handled_invitation_id: Optional[str] = None
    active_invite_consumed: Optional[bool] = None
    last_shown_invite_id: Optional[str] = None
    last_session_start: Optional[int] = None
    last_session_expiry: Optional[int] = None
    last_session_status: Optional[str] = None
    last_completed_session: Optional[int] = None
    active_session_id: Optional[str] = None
    active_run_id: Optional[str] = None
