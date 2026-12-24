import json
from typing import Any, Optional
from sqlalchemy.orm import Session
from ..models.attendance import AttendanceAuditLog
from ..models.user import AuditLog


class AttendanceAuditService:
    """Centralized immutable audit logging for HR attendance, schedules & devices."""

    @staticmethod
    def record(
        db: Session,
        *,
        hr_action: str,
        reason: str,
        actor_id: Optional[int],
        employee_id: Optional[int] = None,
        record_id: Optional[int] = None,
        previous_value: Any = None,
        updated_value: Any = None,
    ) -> AttendanceAuditLog:
        prev_str = (
            json.dumps(previous_value, default=str)
            if previous_value is not None and not isinstance(previous_value, str)
            else previous_value
        )
        upd_str = (
            json.dumps(updated_value, default=str)
            if updated_value is not None and not isinstance(updated_value, str)
            else updated_value
        )

        entry = AttendanceAuditLog(
            record_id=record_id,
            employee_id=employee_id,
            actor_id=actor_id,
            hr_action=hr_action,
            previous_value=prev_str,
            updated_value=upd_str,
            reason=reason.strip(),
        )
        db.add(entry)

        # Mirror into global security audit log
        db.add(
            AuditLog(
                employee_id=actor_id,
                action=f"ATTENDANCE_{hr_action}",
                resource=f"EMPLOYEE_{employee_id}" if employee_id else "ATTENDANCE_SYSTEM",
                details=json.dumps(
                    {
                        "record_id": record_id,
                        "employee_id": employee_id,
                        "reason": reason.strip(),
                    }
                ),
            )
        )
        db.flush()
        return entry


attendance_audit_service = AttendanceAuditService()
