from datetime import date, datetime
from typing import Any, Dict, List, Optional
from pydantic import BaseModel, Field


class DeviceRegisterRequest(BaseModel):
    device_fingerprint_hash: str = Field(..., min_length=16, max_length=128)
    device_label: str = Field(..., min_length=2, max_length=160)
    os_version: Optional[str] = Field(None, max_length=120)
    is_replacement_request: bool = False
    replacement_reason: Optional[str] = Field(None, max_length=500)


class DeviceVerifyRequest(BaseModel):
    device_registration_id: str = Field(..., min_length=8, max_length=64)
    device_fingerprint_hash: str = Field(..., min_length=16, max_length=128)
    device_secret: str = Field(..., min_length=16, max_length=128)


class DeviceResumeSessionRequest(BaseModel):
    employee_id: int
    device_registration_id: str = Field(..., min_length=8, max_length=64)
    device_fingerprint_hash: str = Field(..., min_length=16, max_length=128)
    device_secret: str = Field(..., min_length=16, max_length=128)
    previous_token: Optional[str] = Field(None, max_length=2000)


class DeviceResponse(BaseModel):
    id: int
    employee_id: int
    employee_name: Optional[str] = None
    employee_code: Optional[str] = None
    device_registration_id: str
    device_label: str
    os_version: Optional[str] = None
    status: str
    is_replacement_request: bool
    replacement_reason: Optional[str] = None
    registered_at: datetime
    approved_at: Optional[datetime] = None
    last_verified_at: Optional[datetime] = None

    class Config:
        from_attributes = True


class DeviceRegisterResponse(BaseModel):
    device: DeviceResponse
    device_secret: str
    message: str


class DeviceActionRequest(BaseModel):
    reason: Optional[str] = Field("HR administrative action", min_length=3, max_length=500)


class TeamScheduleCreate(BaseModel):
    team_name: str = Field(..., min_length=2, max_length=120)
    project_name: Optional[str] = Field(None, max_length=150)
    working_days: List[int] = Field(default_factory=lambda: [0, 1, 2, 3, 4])
    start_time: str = Field("09:00", pattern=r"^\d{2}:\d{2}$")
    end_time: str = Field("18:00", pattern=r"^\d{2}:\d{2}$")
    grace_period_minutes: int = Field(15, ge=0, le=120)
    break_duration_minutes: int = Field(60, ge=0, le=240)
    min_working_minutes: int = Field(480, ge=60, le=960)
    late_threshold_minutes: int = Field(15, ge=0, le=180)
    half_day_threshold_minutes: int = Field(240, ge=30, le=480)
    overtime_threshold_minutes: int = Field(30, ge=0, le=240)
    weekly_target_percentage: int = Field(80, ge=10, le=100)
    idle_counts_as_break: bool = True
    timezone: str = Field("UTC", min_length=2, max_length=64)
    holiday_dates: List[str] = Field(default_factory=list)


class TeamScheduleResponse(BaseModel):
    id: int
    team_name: str
    project_name: Optional[str] = None
    working_days: List[int]
    start_time: str
    end_time: str
    grace_period_minutes: int
    break_duration_minutes: int
    min_working_minutes: int
    late_threshold_minutes: int
    half_day_threshold_minutes: int
    overtime_threshold_minutes: int
    weekly_target_percentage: int = 80
    idle_counts_as_break: bool
    timezone: str
    holiday_dates: List[str]
    is_active: bool


class AttendanceExceptionCreateRequest(BaseModel):
    employee_id: int
    exception_date: date
    exception_type: str = Field(
        ...,
        pattern="^(approved_leave|holiday|schedule_override|excused_late|remote_exception)$",
    )
    start_time: Optional[str] = Field(None, pattern=r"^\d{2}:\d{2}$")
    end_time: Optional[str] = Field(None, pattern=r"^\d{2}:\d{2}$")
    reason: str = Field(..., min_length=3, max_length=500)


class EmployeeAllocationRequest(BaseModel):
    employee_id: int
    team_name: str = Field(..., min_length=2, max_length=120)
    project_name: Optional[str] = Field(None, max_length=150)
    effective_from: date


class LeaveCreateRequest(BaseModel):
    employee_id: int
    leave_date: date
    leave_type: str = Field("Approved Leave", min_length=2, max_length=50)
    notes: Optional[str] = Field(None, max_length=400)


class AttendanceEventInput(BaseModel):
    event_uuid: str = Field(..., min_length=8, max_length=64)
    session_uuid: str = Field(..., min_length=8, max_length=64)
    event_type: str = Field(..., min_length=3, max_length=40)
    event_timestamp: datetime
    active_delta_seconds: int = Field(0, ge=0, le=86400)
    idle_delta_seconds: int = Field(0, ge=0, le=86400)
    metadata: Optional[Dict[str, Any]] = None


class AttendanceSyncBatchRequest(BaseModel):
    device_registration_id: str = Field(..., min_length=8, max_length=64)
    device_fingerprint_hash: str = Field(..., min_length=16, max_length=128)
    device_secret: str = Field(..., min_length=16, max_length=128)
    events: List[AttendanceEventInput] = Field(..., min_length=1, max_length=500)


class AttendanceCorrectionRequest(BaseModel):
    attendance_status: str = Field(..., min_length=2, max_length=32)
    effective_working_minutes: Optional[int] = Field(None, ge=0, le=1440)
    late_minutes: Optional[int] = Field(None, ge=0, le=600)
    overtime_minutes: Optional[int] = Field(None, ge=0, le=600)
    reason: str = Field(..., min_length=4, max_length=500)


class IncompleteSessionResolveRequest(BaseModel):
    session_end: Optional[datetime] = None
    status: str = Field("completed", pattern="^(completed|incomplete)$")
    reason: str = Field(..., min_length=4, max_length=500)


class OvertimePolicyUpsertRequest(BaseModel):
    team_id: Optional[int] = None
    enabled: bool = True
    minimum_ot_minutes: int = Field(30, ge=0, le=240)
    rounding_minutes: int = Field(0, ge=0, le=60)
    ot_start_point: str = Field("scheduled_end", pattern="^(scheduled_end|after_min_hours)$")
    approval_required: bool = True
    allow_employee_requests: bool = False
    holiday_ot_enabled: bool = True


class OvertimeDecisionRequest(BaseModel):
    decision: str = Field(..., pattern="^(Approved|Rejected)$")
    approved_minutes: Optional[int] = Field(None, ge=0, le=720)
    rejection_reason: Optional[str] = Field(None, max_length=500)


class OvertimeEmployeeRequestInput(BaseModel):
    calculation_date: date
    requested_ot_minutes: int = Field(..., ge=15, le=720)
    notes: str = Field(..., min_length=4, max_length=500)
