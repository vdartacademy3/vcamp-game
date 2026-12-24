from datetime import date, datetime
from sqlalchemy import (
    Boolean,
    Column,
    Date,
    DateTime,
    ForeignKey,
    Integer,
    String,
    Text,
    UniqueConstraint,
)
from sqlalchemy.orm import relationship
from ..database import Base


class TeamSchedule(Base):
    """HR-configured working schedule and attendance threshold rules for a team."""

    __tablename__ = "team_schedules"

    id = Column(Integer, primary_key=True, index=True)
    team_name = Column(String(120), unique=True, index=True, nullable=False)
    project_name = Column(String(150), nullable=True)
    # JSON array of weekday integers (0=Monday .. 6=Sunday), default Mon-Fri
    working_days_json = Column(Text, nullable=False, default="[0, 1, 2, 3, 4]")
    start_time = Column(String(10), nullable=False, default="09:00")
    end_time = Column(String(10), nullable=False, default="18:00")
    grace_period_minutes = Column(Integer, nullable=False, default=15)
    break_duration_minutes = Column(Integer, nullable=False, default=60)
    min_working_minutes = Column(Integer, nullable=False, default=480)
    late_threshold_minutes = Column(Integer, nullable=False, default=15)
    half_day_threshold_minutes = Column(Integer, nullable=False, default=240)
    overtime_threshold_minutes = Column(Integer, nullable=False, default=30)
    weekly_target_percentage = Column(Integer, nullable=False, default=80)
    idle_counts_as_break = Column(Boolean, nullable=False, default=True)
    timezone = Column(String(64), nullable=False, default="UTC")
    # JSON array of YYYY-MM-DD holiday dates
    holiday_dates_json = Column(Text, nullable=False, default="[]")
    is_active = Column(Boolean, nullable=False, default=True)
    created_at = Column(DateTime, default=datetime.utcnow)
    updated_at = Column(DateTime, default=datetime.utcnow, onupdate=datetime.utcnow)


class AttendanceException(Base):
    """HR-approved holidays, leaves, or individual schedule overrides for an employee/date."""

    __tablename__ = "attendance_exceptions"

    id = Column(Integer, primary_key=True, index=True)
    employee_id = Column(
        Integer, ForeignKey("employees.id", ondelete="CASCADE"), nullable=False, index=True
    )
    exception_date = Column(Date, nullable=False, index=True)
    # approved_leave | holiday | schedule_override | excused_late | remote_exception
    exception_type = Column(String(40), nullable=False, index=True)
    start_time = Column(String(10), nullable=True)
    end_time = Column(String(10), nullable=True)
    approved_by = Column(Integer, ForeignKey("employees.id", ondelete="SET NULL"), nullable=True)
    reason = Column(Text, nullable=False)
    created_at = Column(DateTime, default=datetime.utcnow)


class EmployeeTeamHistory(Base):
    """Effective-dated team and project assignments preserving historical schedules."""

    __tablename__ = "employee_team_histories"

    id = Column(Integer, primary_key=True, index=True)
    employee_id = Column(
        Integer, ForeignKey("employees.id", ondelete="CASCADE"), nullable=False, index=True
    )
    team_schedule_id = Column(
        Integer, ForeignKey("team_schedules.id", ondelete="SET NULL"), nullable=True, index=True
    )
    team_name = Column(String(120), nullable=False)
    project_name = Column(String(150), nullable=True)
    effective_from = Column(Date, nullable=False, index=True)
    effective_to = Column(Date, nullable=True, index=True)
    assigned_by = Column(Integer, ForeignKey("employees.id", ondelete="SET NULL"), nullable=True)
    created_at = Column(DateTime, default=datetime.utcnow)


class EmployeeDevice(Base):
    """Registered workstation bound to an employee (max 1 active device per employee)."""

    __tablename__ = "employee_devices"

    id = Column(Integer, primary_key=True, index=True)
    employee_id = Column(
        Integer, ForeignKey("employees.id", ondelete="CASCADE"), nullable=False, index=True
    )
    device_registration_id = Column(String(64), unique=True, index=True, nullable=False)
    device_fingerprint_hash = Column(String(128), nullable=False, index=True)
    device_secret_hash = Column(String(128), nullable=False)
    device_label = Column(String(160), nullable=False)
    os_version = Column(String(120), nullable=True)
    # pending | active | deactivated | replaced
    status = Column(String(30), nullable=False, default="pending", index=True)
    is_replacement_request = Column(Boolean, nullable=False, default=False)
    replacement_reason = Column(Text, nullable=True)
    registered_at = Column(DateTime, default=datetime.utcnow)
    approved_by = Column(Integer, ForeignKey("employees.id", ondelete="SET NULL"), nullable=True)
    approved_at = Column(DateTime, nullable=True)
    last_verified_at = Column(DateTime, nullable=True)


class AttendanceSession(Base):
    """Tracks continuous laptop working sessions with active vs idle durations."""

    __tablename__ = "attendance_sessions"

    id = Column(Integer, primary_key=True, index=True)
    client_session_uuid = Column(String(64), unique=True, index=True, nullable=False)
    employee_id = Column(
        Integer, ForeignKey("employees.id", ondelete="CASCADE"), nullable=False, index=True
    )
    device_id = Column(
        Integer, ForeignKey("employee_devices.id", ondelete="SET NULL"), nullable=True, index=True
    )
    team_schedule_id = Column(
        Integer, ForeignKey("team_schedules.id", ondelete="SET NULL"), nullable=True
    )
    attendance_date = Column(Date, nullable=False, index=True)
    session_start = Column(DateTime, nullable=False)
    session_end = Column(DateTime, nullable=True)
    last_heartbeat_at = Column(DateTime, nullable=False)
    active_seconds = Column(Integer, nullable=False, default=0)
    idle_seconds = Column(Integer, nullable=False, default=0)
    locked_seconds = Column(Integer, nullable=False, default=0)
    sleep_seconds = Column(Integer, nullable=False, default=0)
    # active | paused_sleep | paused_hibernate | paused_locked | completed | incomplete | recovered
    status = Column(String(32), nullable=False, default="active", index=True)
    end_reason = Column(String(64), nullable=True)
    is_estimated = Column(Boolean, nullable=False, default=False)
    source_events_count = Column(Integer, nullable=False, default=1)
    created_at = Column(DateTime, default=datetime.utcnow)
    updated_at = Column(DateTime, default=datetime.utcnow, onupdate=datetime.utcnow)


class AttendanceEventLog(Base):
    """Idempotent event ledger preventing duplicate offline sync events."""

    __tablename__ = "attendance_event_logs"

    id = Column(Integer, primary_key=True, index=True)
    event_uuid = Column(String(64), unique=True, index=True, nullable=False)
    employee_id = Column(
        Integer, ForeignKey("employees.id", ondelete="CASCADE"), nullable=False, index=True
    )
    device_id = Column(
        Integer, ForeignKey("employee_devices.id", ondelete="SET NULL"), nullable=True
    )
    session_uuid = Column(String(64), nullable=False, index=True)
    event_type = Column(String(40), nullable=False, index=True)
    event_timestamp = Column(DateTime, nullable=False, index=True)
    active_delta_seconds = Column(Integer, nullable=False, default=0)
    idle_delta_seconds = Column(Integer, nullable=False, default=0)
    signature_valid = Column(Boolean, nullable=False, default=True)
    payload_json = Column(Text, nullable=True)
    synced_at = Column(DateTime, default=datetime.utcnow)


class EmployeeLeaveRecord(Base):
    """HR-approved employee leave dates factored into attendance rules."""

    __tablename__ = "employee_leave_records"
    __table_args__ = (UniqueConstraint("employee_id", "leave_date", name="uq_employee_leave_date"),)

    id = Column(Integer, primary_key=True, index=True)
    employee_id = Column(
        Integer, ForeignKey("employees.id", ondelete="CASCADE"), nullable=False, index=True
    )
    leave_date = Column(Date, nullable=False, index=True)
    leave_type = Column(String(50), nullable=False, default="Approved Leave")
    is_approved = Column(Boolean, nullable=False, default=True)
    approved_by = Column(Integer, ForeignKey("employees.id", ondelete="SET NULL"), nullable=True)
    notes = Column(Text, nullable=True)
    created_at = Column(DateTime, default=datetime.utcnow)


class DailyAttendance(Base):
    """Calculated daily attendance summary per employee per date."""

    __tablename__ = "daily_attendance"
    __table_args__ = (
        UniqueConstraint("employee_id", "attendance_date", name="uq_daily_attendance_emp_date"),
    )

    id = Column(Integer, primary_key=True, index=True)
    employee_id = Column(
        Integer, ForeignKey("employees.id", ondelete="CASCADE"), nullable=False, index=True
    )
    team_id = Column(
        Integer, ForeignKey("team_schedules.id", ondelete="SET NULL"), nullable=True, index=True
    )
    team_name = Column(String(120), nullable=True, index=True)
    project_name = Column(String(150), nullable=True, index=True)
    attendance_date = Column(Date, nullable=False, index=True)
    first_startup = Column(DateTime, nullable=True)
    last_logout = Column(DateTime, nullable=True)
    total_active_seconds = Column(Integer, nullable=False, default=0)
    total_idle_seconds = Column(Integer, nullable=False, default=0)
    effective_working_seconds = Column(Integer, nullable=False, default=0)
    late_minutes = Column(Integer, nullable=False, default=0)
    early_departure_minutes = Column(Integer, nullable=False, default=0)
    overtime_minutes = Column(Integer, nullable=False, default=0)
    scheduled_minutes = Column(Integer, nullable=False, default=480)
    approved_overtime_minutes = Column(Integer, nullable=False, default=0)
    # Present | Late | Half Day | Absent | On Leave | Holiday | Incomplete Session
    attendance_status = Column(String(32), nullable=False, default="Present", index=True)
    has_incomplete_session = Column(Boolean, nullable=False, default=False)
    hr_adjusted = Column(Boolean, nullable=False, default=False)
    adjustment_reason = Column(Text, nullable=True)
    updated_at = Column(DateTime, default=datetime.utcnow, onupdate=datetime.utcnow)

    employee = relationship("Employee")


class AttendanceAuditLog(Base):
    """Immutable audit log of all HR attendance, schedule, and device actions."""

    __tablename__ = "attendance_audit_logs"

    id = Column(Integer, primary_key=True, index=True)
    record_id = Column(Integer, nullable=True, index=True)
    employee_id = Column(
        Integer, ForeignKey("employees.id", ondelete="SET NULL"), nullable=True, index=True
    )
    actor_id = Column(
        Integer, ForeignKey("employees.id", ondelete="SET NULL"), nullable=True, index=True
    )
    hr_action = Column(String(80), nullable=False, index=True)
    previous_value = Column(Text, nullable=True)
    updated_value = Column(Text, nullable=True)
    reason = Column(Text, nullable=False)
    timestamp = Column(DateTime, default=datetime.utcnow, index=True)


class OvertimePolicy(Base):
    """Configurable overtime rules globally (team_id IS NULL) or per team schedule."""

    __tablename__ = "overtime_policies"

    id = Column(Integer, primary_key=True, index=True)
    team_id = Column(
        Integer, ForeignKey("team_schedules.id", ondelete="CASCADE"), nullable=True, unique=True, index=True
    )
    enabled = Column(Boolean, nullable=False, default=True)
    minimum_ot_minutes = Column(Integer, nullable=False, default=30)
    rounding_minutes = Column(Integer, nullable=False, default=0)  # 0 = exact, 15, 30, 60
    ot_start_point = Column(String(32), nullable=False, default="scheduled_end")  # scheduled_end | after_min_hours
    approval_required = Column(Boolean, nullable=False, default=True)
    allow_employee_requests = Column(Boolean, nullable=False, default=False)
    holiday_ot_enabled = Column(Boolean, nullable=False, default=True)
    created_by = Column(Integer, ForeignKey("employees.id", ondelete="SET NULL"), nullable=True)
    updated_at = Column(DateTime, default=datetime.utcnow, onupdate=datetime.utcnow)

    team_schedule = relationship("TeamSchedule")


class OvertimeRecord(Base):
    """Automatically detected potential OT record per employee & calculation date."""

    __tablename__ = "overtime_records"
    __table_args__ = (
        UniqueConstraint("employee_id", "calculation_date", name="uq_overtime_record_emp_date"),
    )

    id = Column(Integer, primary_key=True, index=True)
    employee_id = Column(
        Integer, ForeignKey("employees.id", ondelete="CASCADE"), nullable=False, index=True
    )
    attendance_session_id = Column(
        Integer, ForeignKey("attendance_sessions.id", ondelete="SET NULL"), nullable=True, index=True
    )
    team_schedule_id = Column(
        Integer, ForeignKey("team_schedules.id", ondelete="SET NULL"), nullable=True, index=True
    )
    calculation_date = Column(Date, nullable=False, index=True)
    scheduled_end_time = Column(DateTime, nullable=True)
    actual_end_time = Column(DateTime, nullable=True)
    potential_ot_minutes = Column(Integer, nullable=False, default=0)
    requested_ot_minutes = Column(Integer, nullable=False, default=0)
    approved_ot_minutes = Column(Integer, nullable=False, default=0)
    # Pending | Approved | Rejected | Cancelled | Needs Review
    status = Column(String(24), nullable=False, default="Pending", index=True)
    notes = Column(Text, nullable=True)
    created_at = Column(DateTime, default=datetime.utcnow, index=True)
    updated_at = Column(DateTime, default=datetime.utcnow, onupdate=datetime.utcnow)

    employee = relationship("Employee", foreign_keys=[employee_id])
    approvals = relationship("OvertimeApproval", back_populates="overtime_record", cascade="all, delete-orphan")


class OvertimeApproval(Base):
    """HR/Admin overtime review decision ledger preserving rejection reasons and audit history."""

    __tablename__ = "overtime_approvals"

    id = Column(Integer, primary_key=True, index=True)
    overtime_record_id = Column(
        Integer, ForeignKey("overtime_records.id", ondelete="CASCADE"), nullable=False, index=True
    )
    reviewer_id = Column(
        Integer, ForeignKey("employees.id", ondelete="SET NULL"), nullable=True, index=True
    )
    # Approved | Rejected | Cancelled | Needs Review
    decision = Column(String(24), nullable=False, index=True)
    approved_minutes = Column(Integer, nullable=False, default=0)
    rejection_reason = Column(Text, nullable=True)
    reviewed_at = Column(DateTime, default=datetime.utcnow, index=True)

    overtime_record = relationship("OvertimeRecord", back_populates="approvals")
    reviewer = relationship("Employee", foreign_keys=[reviewer_id])
