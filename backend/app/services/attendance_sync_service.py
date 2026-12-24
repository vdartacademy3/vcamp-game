from datetime import date
from typing import Dict, Set
from sqlalchemy.orm import Session

from ..models.attendance import EmployeeDevice
from ..models.user import Employee
from ..schemas.attendance import AttendanceSyncBatchRequest
from .attendance_calculation_service import attendance_calculation_service
from .attendance_session_service import attendance_session_service
from .device_registration_service import device_registration_service


class AttendanceSyncService:
    """Validates verified device batches, reconciles offline events, and recalculates affected dates."""

    @staticmethod
    def sync_batch(
        db: Session,
        *,
        employee: Employee,
        batch: AttendanceSyncBatchRequest,
    ) -> Dict:
        device: EmployeeDevice = device_registration_service.verify_device(
            db,
            employee_id=employee.id,
            device_registration_id=batch.device_registration_id,
            fingerprint_hash=batch.device_fingerprint_hash,
            device_secret=batch.device_secret,
        )

        ordered_events = sorted(batch.events, key=lambda e: e.event_timestamp)
        affected_dates: Set[date] = set()
        accepted = 0

        for evt in ordered_events:
            sess, evt_dates = attendance_session_service.ingest_event(
                db, employee=employee, device=device, evt=evt
            )
            if sess:
                affected_dates.update(evt_dates)
                accepted += 1

        daily_records = []
        for d in sorted(affected_dates):
            rec = attendance_calculation_service.recalculate_day(db, employee, d)
            daily_records.append(
                {
                    "date": rec.attendance_date.isoformat(),
                    "status": rec.attendance_status,
                    "effective_working_minutes": rec.effective_working_seconds // 60,
                    "late_minutes": rec.late_minutes,
                }
            )

        db.commit()
        return {
            "synced_events": accepted,
            "affected_dates": [d.isoformat() for d in sorted(affected_dates)],
            "daily_summaries": daily_records,
        }


attendance_sync_service = AttendanceSyncService()
