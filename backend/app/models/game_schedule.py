from datetime import datetime
from sqlalchemy import BigInteger, Boolean, Column, DateTime, ForeignKey, Integer, String
from sqlalchemy.orm import relationship
from ..database import Base


class EmployeeGameSchedule(Base):
    """Per-employee persistent hourly stress-relief break popup and 60s session schedule."""

    __tablename__ = "employee_game_schedules"

    id = Column(Integer, primary_key=True, index=True)
    employee_id = Column(
        Integer,
        ForeignKey("employees.id", ondelete="CASCADE"),
        nullable=False,
        unique=True,
        index=True,
    )
    last_reminder_timestamp = Column(BigInteger, nullable=True)
    next_reminder_timestamp = Column(BigInteger, nullable=False)
    last_invitation_id = Column(String(120), nullable=True)
    last_handled_invitation_id = Column(String(120), nullable=True)
    active_invite_consumed = Column(Boolean, default=False, nullable=False)
    last_shown_invite_id = Column(String(120), nullable=True)
    last_session_start = Column(BigInteger, nullable=True)
    last_session_expiry = Column(BigInteger, nullable=True)
    last_session_status = Column(String(24), default="idle", nullable=False)
    last_completed_session = Column(BigInteger, nullable=True)
    active_session_id = Column(String(120), nullable=True)
    active_run_id = Column(String(120), nullable=True)
    last_observed_wall_clock = Column(BigInteger, nullable=False)
    updated_at = Column(DateTime, default=datetime.utcnow, onupdate=datetime.utcnow)

    employee = relationship("Employee")


class EmployeeGameTestSchedule(Base):
    """
    Isolated per-employee break schedule used exclusively when TEST_MODE is active.
    Never modifies or corrupts production `employee_game_schedules` rows.
    """

    __tablename__ = "employee_game_test_schedules"

    id = Column(Integer, primary_key=True, index=True)
    employee_id = Column(
        Integer,
        ForeignKey("employees.id", ondelete="CASCADE"),
        nullable=False,
        unique=True,
        index=True,
    )
    last_reminder_timestamp = Column(BigInteger, nullable=True)
    next_reminder_timestamp = Column(BigInteger, nullable=False)
    last_invitation_id = Column(String(120), nullable=True)
    last_handled_invitation_id = Column(String(120), nullable=True)
    active_invite_consumed = Column(Boolean, default=False, nullable=False)
    last_shown_invite_id = Column(String(120), nullable=True)
    last_session_start = Column(BigInteger, nullable=True)
    last_session_expiry = Column(BigInteger, nullable=True)
    last_session_status = Column(String(24), default="idle", nullable=False)
    last_completed_session = Column(BigInteger, nullable=True)
    active_session_id = Column(String(120), nullable=True)
    active_run_id = Column(String(120), nullable=True)
    last_observed_wall_clock = Column(BigInteger, nullable=False)
    updated_at = Column(DateTime, default=datetime.utcnow, onupdate=datetime.utcnow)

    employee = relationship("Employee")
