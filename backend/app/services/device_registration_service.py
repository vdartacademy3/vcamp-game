import hashlib
import hmac
import secrets
import uuid
from datetime import datetime
from typing import List, Optional, Tuple
from fastapi import HTTPException, status
from sqlalchemy.orm import Session

from ..models.attendance import EmployeeDevice
from ..models.user import Employee
from .attendance_audit_service import attendance_audit_service


def _hash_secret(raw_secret: str) -> str:
    return hashlib.sha256(raw_secret.encode("utf-8")).hexdigest()


class DeviceRegistrationService:
    """Enforces single active registered computer per employee with cryptographic secret + fingerprint."""

    @staticmethod
    def register_device(
        db: Session,
        employee: Employee,
        *,
        fingerprint_hash: str,
        device_label: str,
        os_version: Optional[str] = None,
        is_replacement_request: bool = False,
        replacement_reason: Optional[str] = None,
        auto_approve_actor_id: Optional[int] = None,
    ) -> Tuple[EmployeeDevice, str, str]:
        fp_clean = (fingerprint_hash or "").strip().lower()
        if fp_clean.startswith("browser-preview-") or len(fp_clean) < 32 or (device_label or "").strip().lower() == "web preview session":
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="Physical desktop workstation identity is required. Browser login sessions cannot track attendance.",
            )
        existing_active = (
            db.query(EmployeeDevice)
            .filter(EmployeeDevice.employee_id == employee.id, EmployeeDevice.status == "active")
            .first()
        )
        existing_deactivated = (
            db.query(EmployeeDevice)
            .filter(EmployeeDevice.employee_id == employee.id, EmployeeDevice.status == "deactivated")
            .first()
        )

        # Re-verification of same physical machine by same employee if pending/active exists
        same_fp = (
            db.query(EmployeeDevice)
            .filter(
                EmployeeDevice.employee_id == employee.id,
                EmployeeDevice.device_fingerprint_hash == fingerprint_hash,
                EmployeeDevice.status.in_(["active", "pending"]),
            )
            .first()
        )
        if same_fp and not is_replacement_request:
            raw_secret = secrets.token_hex(24)
            same_fp.device_secret_hash = _hash_secret(raw_secret)
            same_fp.device_label = device_label
            same_fp.os_version = os_version
            if same_fp.status == "active":
                same_fp.last_verified_at = datetime.utcnow()
            db.commit()
            db.refresh(same_fp)
            msg = (
                "Registered computer refreshed and verified."
                if same_fp.status == "active"
                else "Device registration is pending HR approval."
            )
            return same_fp, raw_secret, msg

        if existing_active and not is_replacement_request and auto_approve_actor_id is None:
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail="Employee already has an active registered computer. Submit a device replacement request for HR approval.",
            )

        raw_secret = secrets.token_hex(24)
        reg_id = f"DEV-{uuid.uuid4().hex[:16].upper()}"
        # First-time verified desktop workstation enrollment auto-activates unless HR previously
        # deactivated a device for this employee or this is a replacement request.
        can_auto_activate = (
            auto_approve_actor_id is not None
            or (not existing_active and not existing_deactivated and not is_replacement_request)
        )
        initial_status = "active" if can_auto_activate else "pending"

        if initial_status == "active" and existing_active:
            existing_active.status = "replaced"
            attendance_audit_service.record(
                db,
                hr_action="DEVICE_REPLACED",
                reason=replacement_reason or "Replaced by administrator device registration",
                actor_id=auto_approve_actor_id,
                employee_id=employee.id,
                record_id=existing_active.id,
                previous_value={"status": "active", "device_registration_id": existing_active.device_registration_id},
                updated_value={"status": "replaced"},
            )

        device = EmployeeDevice(
            employee_id=employee.id,
            device_registration_id=reg_id,
            device_fingerprint_hash=fingerprint_hash,
            device_secret_hash=_hash_secret(raw_secret),
            device_label=device_label,
            os_version=os_version,
            status=initial_status,
            is_replacement_request=is_replacement_request or bool(existing_active),
            replacement_reason=replacement_reason,
            approved_by=auto_approve_actor_id,
            approved_at=datetime.utcnow() if initial_status == "active" else None,
            last_verified_at=datetime.utcnow() if initial_status == "active" else None,
        )
        db.add(device)
        db.flush()

        attendance_audit_service.record(
            db,
            hr_action="DEVICE_REGISTERED",
            reason=replacement_reason or "Workstation enrollment",
            actor_id=auto_approve_actor_id or employee.id,
            employee_id=employee.id,
            record_id=device.id,
            previous_value=None,
            updated_value={"device_registration_id": reg_id, "status": initial_status, "label": device_label},
        )
        db.commit()
        db.refresh(device)

        msg = (
            "Device registered and activated."
            if initial_status == "active"
            else "Device submitted for HR approval before official attendance begins."
        )
        return device, raw_secret, msg

    @staticmethod
    def approve_device(
        db: Session,
        device_id: int,
        hr_actor: Employee,
        reason: str = "Approved by HR",
    ) -> EmployeeDevice:
        target = db.query(EmployeeDevice).filter(EmployeeDevice.id == device_id).first()
        if not target:
            raise HTTPException(status_code=404, detail="Device not found")

        # Deactivate any other active device so only 1 active computer exists per employee
        others: List[EmployeeDevice] = (
            db.query(EmployeeDevice)
            .filter(
                EmployeeDevice.employee_id == target.employee_id,
                EmployeeDevice.id != target.id,
                EmployeeDevice.status == "active",
            )
            .all()
        )
        for prev in others:
            prev_status = prev.status
            prev.status = "replaced"
            attendance_audit_service.record(
                db,
                hr_action="DEVICE_REPLACED",
                reason=reason,
                actor_id=hr_actor.id,
                employee_id=target.employee_id,
                record_id=prev.id,
                previous_value={"status": prev_status, "device_registration_id": prev.device_registration_id},
                updated_value={"status": "replaced", "replaced_by": target.device_registration_id},
            )

        old_status = target.status
        target.status = "active"
        target.approved_by = hr_actor.id
        target.approved_at = datetime.utcnow()
        target.last_verified_at = datetime.utcnow()

        attendance_audit_service.record(
            db,
            hr_action="DEVICE_APPROVED",
            reason=reason,
            actor_id=hr_actor.id,
            employee_id=target.employee_id,
            record_id=target.id,
            previous_value={"status": old_status},
            updated_value={"status": "active", "device_registration_id": target.device_registration_id},
        )
        db.commit()
        db.refresh(target)
        return target

    @staticmethod
    def deactivate_device(
        db: Session,
        device_id: int,
        hr_actor: Employee,
        reason: str = "Deactivated by HR",
    ) -> EmployeeDevice:
        target = db.query(EmployeeDevice).filter(EmployeeDevice.id == device_id).first()
        if not target:
            raise HTTPException(status_code=404, detail="Device not found")

        old_status = target.status
        target.status = "deactivated"
        attendance_audit_service.record(
            db,
            hr_action="DEVICE_DEACTIVATED",
            reason=reason,
            actor_id=hr_actor.id,
            employee_id=target.employee_id,
            record_id=target.id,
            previous_value={"status": old_status},
            updated_value={"status": "deactivated"},
        )
        db.commit()
        db.refresh(target)
        return target

    @staticmethod
    def verify_device(
        db: Session,
        *,
        employee_id: int,
        device_registration_id: str,
        fingerprint_hash: str,
        device_secret: str,
    ) -> EmployeeDevice:
        device = (
            db.query(EmployeeDevice)
            .filter(
                EmployeeDevice.device_registration_id == device_registration_id,
                EmployeeDevice.employee_id == employee_id,
            )
            .first()
        )
        if not device:
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="Unregistered device: this workstation is not linked to the employee account.",
            )
        if device.status != "active":
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail=f"Unauthorized device status ({device.status}): only an HR-approved active computer can log official attendance.",
            )
        if not hmac.compare_digest(device.device_fingerprint_hash, fingerprint_hash):
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="Hardware fingerprint mismatch: attendance rejected for unverified computer.",
            )
        if not hmac.compare_digest(device.device_secret_hash, _hash_secret(device_secret)):
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="Invalid device credential secret.",
            )

        device.last_verified_at = datetime.utcnow()
        db.flush()
        return device


device_registration_service = DeviceRegistrationService()
