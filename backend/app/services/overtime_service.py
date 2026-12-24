import csv
import io
from datetime import date, datetime, timedelta, timezone
from typing import Dict, List, Optional
from zoneinfo import ZoneInfo
from fastapi import HTTPException, status
from sqlalchemy.orm import Session

from ..models.attendance import (
    DailyAttendance,
    OvertimeApproval,
    OvertimePolicy,
    OvertimeRecord,
    TeamSchedule,
)
from ..models.user import Employee
from ..schemas.attendance import (
    OvertimeDecisionRequest,
    OvertimeEmployeeRequestInput,
    OvertimePolicyUpsertRequest,
)
from .attendance_audit_service import attendance_audit_service
from .attendance_session_service import to_local_date
from .team_schedule_service import team_schedule_service


def _fmt_local(dt_utc: Optional[datetime], tz_name: str) -> Optional[str]:
    if not dt_utc:
        return None
    try:
        tz = ZoneInfo(tz_name or "UTC")
    except Exception:
        tz = ZoneInfo("UTC")
    return dt_utc.replace(tzinfo=timezone.utc).astimezone(tz).strftime("%Y-%m-%d %H:%M")


class OvertimeService:
    """Server-side OT policy evaluation, duplicate-safe detection, HR approval workflow & exports."""

    @staticmethod
    def ensure_global_policy(db: Session, actor_id: Optional[int] = None) -> OvertimePolicy:
        global_pol = db.query(OvertimePolicy).filter(OvertimePolicy.team_id.is_(None)).first()
        if global_pol:
            return global_pol
        global_pol = OvertimePolicy(
            team_id=None,
            enabled=True,
            minimum_ot_minutes=30,
            rounding_minutes=0,
            ot_start_point="scheduled_end",
            approval_required=True,
            allow_employee_requests=False,
            holiday_ot_enabled=True,
            created_by=actor_id,
        )
        db.add(global_pol)
        db.commit()
        db.refresh(global_pol)
        return global_pol

    @staticmethod
    def get_effective_policy(db: Session, team_schedule_id: Optional[int]) -> OvertimePolicy:
        if team_schedule_id is not None:
            team_pol = (
                db.query(OvertimePolicy)
                .filter(OvertimePolicy.team_id == team_schedule_id)
                .first()
            )
            if team_pol:
                return team_pol
        return OvertimeService.ensure_global_policy(db)

    @staticmethod
    def apply_ot_policy_rules(raw_ot_minutes: int, policy: OvertimePolicy) -> int:
        if not policy.enabled or raw_ot_minutes <= 0:
            return 0
        if raw_ot_minutes < max(0, policy.minimum_ot_minutes):
            return 0
        rounding = max(0, int(policy.rounding_minutes or 0))
        effective = (raw_ot_minutes // rounding) * rounding if rounding > 1 else raw_ot_minutes
        if effective < max(0, policy.minimum_ot_minutes):
            return 0
        return effective

    @staticmethod
    def serialize_policy(pol: OvertimePolicy, team_name: Optional[str] = None) -> Dict:
        return {
            "id": pol.id,
            "team_id": pol.team_id,
            "team_name": team_name or "Global Default Policy",
            "enabled": pol.enabled,
            "minimum_ot_minutes": pol.minimum_ot_minutes,
            "rounding_minutes": pol.rounding_minutes,
            "ot_start_point": pol.ot_start_point,
            "approval_required": pol.approval_required,
            "allow_employee_requests": pol.allow_employee_requests,
            "holiday_ot_enabled": pol.holiday_ot_enabled,
            "updated_at": pol.updated_at.isoformat() if pol.updated_at else None,
        }

    @staticmethod
    def list_policies(db: Session) -> List[Dict]:
        OvertimeService.ensure_global_policy(db)
        schedules = {s.id: s.team_name for s in db.query(TeamSchedule).all()}
        policies = db.query(OvertimePolicy).order_by(OvertimePolicy.team_id.asc()).all()
        return [
            OvertimeService.serialize_policy(p, schedules.get(p.team_id))
            for p in policies
        ]

    @staticmethod
    def upsert_policy(
        db: Session,
        payload: OvertimePolicyUpsertRequest,
        hr_actor: Employee,
    ) -> Dict:
        team_name = "Global Default Policy"
        if payload.team_id is not None:
            sched = db.query(TeamSchedule).filter(TeamSchedule.id == payload.team_id).first()
            if not sched:
                raise HTTPException(status_code=404, detail="Team schedule not found")
            team_name = sched.team_name
            pol = db.query(OvertimePolicy).filter(OvertimePolicy.team_id == payload.team_id).first()
        else:
            pol = db.query(OvertimePolicy).filter(OvertimePolicy.team_id.is_(None)).first()

        prev = OvertimeService.serialize_policy(pol, team_name) if pol else None
        if pol is None:
            pol = OvertimePolicy(
                team_id=payload.team_id,
                created_by=hr_actor.id,
            )
            db.add(pol)

        pol.enabled = payload.enabled
        pol.minimum_ot_minutes = payload.minimum_ot_minutes
        pol.rounding_minutes = payload.rounding_minutes
        pol.ot_start_point = payload.ot_start_point
        pol.approval_required = payload.approval_required
        pol.allow_employee_requests = payload.allow_employee_requests
        pol.holiday_ot_enabled = payload.holiday_ot_enabled
        pol.created_by = hr_actor.id
        db.flush()

        updated = OvertimeService.serialize_policy(pol, team_name)
        attendance_audit_service.record(
            db,
            hr_action="OT_POLICY_UPDATED",
            reason=f"Updated overtime policy for {team_name}",
            actor_id=hr_actor.id,
            record_id=pol.id,
            previous_value=prev,
            updated_value=updated,
        )
        db.commit()
        db.refresh(pol)
        return OvertimeService.serialize_policy(pol, team_name)

    @staticmethod
    def sync_overtime_record_for_day(
        db: Session,
        *,
        employee: Employee,
        calculation_date: date,
        schedule: Optional[TeamSchedule],
        scheduled_end_utc: Optional[datetime],
        actual_end_utc: Optional[datetime],
        qualifying_session_id: Optional[int],
        potential_ot_minutes: int,
        has_incomplete_uncertain_ot: bool,
        policy: OvertimePolicy,
    ) -> int:
        """
        Idempotently maintains one OvertimeRecord per (employee_id, calculation_date).
        Returns official approved_ot_minutes (0 unless explicitly approved or policy waives approval).
        """
        rec = (
            db.query(OvertimeRecord)
            .filter(
                OvertimeRecord.employee_id == employee.id,
                OvertimeRecord.calculation_date == calculation_date,
            )
            .first()
        )

        # Never fabricate confirmed OT when unexpected crash/power-loss leaves unclosed post-shift work
        if has_incomplete_uncertain_ot:
            if rec is None:
                rec = OvertimeRecord(
                    employee_id=employee.id,
                    attendance_session_id=qualifying_session_id,
                    team_schedule_id=schedule.id if schedule else None,
                    calculation_date=calculation_date,
                    scheduled_end_time=scheduled_end_utc,
                    actual_end_time=actual_end_utc,
                    potential_ot_minutes=0,
                    requested_ot_minutes=0,
                    approved_ot_minutes=0,
                    status="Needs Review",
                    notes="Estimated shutdown recovery detected near shift end; requires HR review before OT confirmation.",
                )
                db.add(rec)
                db.flush()
            elif rec.status in ("Pending", "Needs Review"):
                rec.status = "Needs Review"
                rec.potential_ot_minutes = 0
                rec.approved_ot_minutes = 0
                rec.actual_end_time = actual_end_utc
                rec.notes = "Estimated shutdown recovery detected near shift end; requires HR review before OT confirmation."
                db.flush()
            return rec.approved_ot_minutes if rec.status == "Approved" else 0

        if rec is not None:
            if rec.status == "Approved":
                rec.potential_ot_minutes = max(rec.potential_ot_minutes, potential_ot_minutes)
                if actual_end_utc:
                    rec.actual_end_time = actual_end_utc
                return rec.approved_ot_minutes
            if rec.status in ("Rejected", "Cancelled"):
                if potential_ot_minutes > 0:
                    rec.potential_ot_minutes = potential_ot_minutes
                return 0

            # Pending or Needs Review resolved cleanly after HR review/session completion
            if potential_ot_minutes > 0:
                rec.attendance_session_id = qualifying_session_id
                rec.team_schedule_id = schedule.id if schedule else None
                rec.scheduled_end_time = scheduled_end_utc
                rec.actual_end_time = actual_end_utc
                rec.potential_ot_minutes = potential_ot_minutes
                rec.requested_ot_minutes = max(rec.requested_ot_minutes, potential_ot_minutes)
                if not policy.approval_required:
                    rec.status = "Approved"
                    rec.approved_ot_minutes = potential_ot_minutes
                    return potential_ot_minutes
                rec.status = "Pending"
                rec.approved_ot_minutes = 0
                db.flush()
                return 0
            else:
                rec.potential_ot_minutes = 0
                rec.approved_ot_minutes = 0
                if rec.status == "Pending" and rec.requested_ot_minutes == 0:
                    db.delete(rec)
                    db.flush()
                return 0

        if potential_ot_minutes <= 0:
            return 0

        initial_status = "Approved" if not policy.approval_required else "Pending"
        approved_val = potential_ot_minutes if not policy.approval_required else 0
        rec = OvertimeRecord(
            employee_id=employee.id,
            attendance_session_id=qualifying_session_id,
            team_schedule_id=schedule.id if schedule else None,
            calculation_date=calculation_date,
            scheduled_end_time=scheduled_end_utc,
            actual_end_time=actual_end_utc,
            potential_ot_minutes=potential_ot_minutes,
            requested_ot_minutes=potential_ot_minutes,
            approved_ot_minutes=approved_val,
            status=initial_status,
        )
        db.add(rec)
        db.flush()
        return approved_val

    @staticmethod
    def submit_employee_ot_request(
        db: Session,
        employee: Employee,
        payload: OvertimeEmployeeRequestInput,
    ) -> OvertimeRecord:
        schedule, _, _ = team_schedule_service.resolve_schedule_for_date(
            db, employee, payload.calculation_date
        )
        policy = OvertimeService.get_effective_policy(db, schedule.id if schedule else None)
        if not policy.enabled:
            raise HTTPException(status_code=400, detail="Overtime is disabled for your assigned team policy.")
        if not policy.allow_employee_requests:
            raise HTTPException(
                status_code=403,
                detail="Overtime detection is automatic under HR policy; manual employee OT submissions are disabled.",
            )

        rec = (
            db.query(OvertimeRecord)
            .filter(
                OvertimeRecord.employee_id == employee.id,
                OvertimeRecord.calculation_date == payload.calculation_date,
            )
            .first()
        )
        if not rec or rec.potential_ot_minutes <= 0:
            raise HTTPException(
                status_code=400,
                detail="No verified working time beyond scheduled hours qualifies for overtime on this date.",
            )
        if rec.status in ("Approved", "Rejected"):
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail=f"Overtime record for {payload.calculation_date.isoformat()} has already been {rec.status.lower()}.",
            )
        if payload.requested_ot_minutes > rec.potential_ot_minutes:
            raise HTTPException(
                status_code=400,
                detail=f"Requested OT ({payload.requested_ot_minutes}m) exceeds verified eligible OT ({rec.potential_ot_minutes}m).",
            )

        rec.requested_ot_minutes = payload.requested_ot_minutes
        rec.notes = payload.notes.strip()
        rec.status = "Pending"
        db.flush()

        attendance_audit_service.record(
            db,
            hr_action="OT_EMPLOYEE_REQUESTED",
            reason=payload.notes.strip(),
            actor_id=employee.id,
            employee_id=employee.id,
            record_id=rec.id,
            updated_value={"requested_ot_minutes": rec.requested_ot_minutes, "status": "Pending"},
        )
        db.commit()
        db.refresh(rec)
        return rec

    @staticmethod
    def cancel_employee_ot_record(db: Session, employee: Employee, record_id: int) -> OvertimeRecord:
        rec = db.query(OvertimeRecord).filter(OvertimeRecord.id == record_id).first()
        if not rec:
            raise HTTPException(status_code=404, detail="Overtime record not found")
        if rec.employee_id != employee.id:
            raise HTTPException(status_code=403, detail="Access denied: cannot modify another employee's overtime record")
        if rec.status not in ("Pending", "Needs Review"):
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail=f"Only Pending or Needs Review OT records can be cancelled (current: {rec.status})",
            )

        prev_status = rec.status
        rec.status = "Cancelled"
        rec.approved_ot_minutes = 0
        db.add(
            OvertimeApproval(
                overtime_record_id=rec.id,
                reviewer_id=employee.id,
                decision="Cancelled",
                approved_minutes=0,
                rejection_reason="Cancelled by employee",
            )
        )
        daily = (
            db.query(DailyAttendance)
            .filter(
                DailyAttendance.employee_id == employee.id,
                DailyAttendance.attendance_date == rec.calculation_date,
            )
            .first()
        )
        if daily:
            daily.approved_overtime_minutes = 0

        attendance_audit_service.record(
            db,
            hr_action="OT_CANCELLED",
            reason="Employee cancelled pending OT record",
            actor_id=employee.id,
            employee_id=employee.id,
            record_id=rec.id,
            previous_value={"status": prev_status},
            updated_value={"status": "Cancelled"},
        )
        db.commit()
        db.refresh(rec)
        return rec

    @staticmethod
    def review_overtime_record(
        db: Session,
        *,
        record_id: int,
        payload: OvertimeDecisionRequest,
        hr_actor: Employee,
    ) -> OvertimeRecord:
        rec = db.query(OvertimeRecord).filter(OvertimeRecord.id == record_id).first()
        if not rec:
            raise HTTPException(status_code=404, detail="Overtime record not found")

        # Strict security requirement: prevent self-approval
        if rec.employee_id == hr_actor.id:
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="Employees and administrators cannot approve or reject their own overtime records.",
            )

        if rec.status == "Cancelled":
            raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail="Cancelled OT records cannot be reviewed")

        prev = {"status": rec.status, "approved_ot_minutes": rec.approved_ot_minutes}
        reason_text = (payload.rejection_reason or "").strip()

        if payload.decision == "Approved":
            if rec.status == "Needs Review" and rec.potential_ot_minutes <= 0 and not payload.approved_minutes:
                raise HTTPException(
                    status_code=400,
                    detail="Estimated shutdown OT requires explicit confirmed minutes before approval.",
                )
            max_allowed = max(rec.potential_ot_minutes, rec.requested_ot_minutes)
            approved_val = (
                payload.approved_minutes
                if payload.approved_minutes is not None
                else rec.potential_ot_minutes
            )
            if approved_val <= 0:
                raise HTTPException(status_code=400, detail="Approved OT duration must be greater than 0 minutes")
            if max_allowed > 0 and approved_val > max_allowed:
                raise HTTPException(
                    status_code=400,
                    detail=f"Approved OT ({approved_val}m) cannot exceed verified potential OT ({max_allowed}m).",
                )
            rec.status = "Approved"
            rec.approved_ot_minutes = approved_val
        else:
            if not reason_text:
                reason_text = "Rejected by HR reviewer"
            rec.status = "Rejected"
            rec.approved_ot_minutes = 0

        db.add(
            OvertimeApproval(
                overtime_record_id=rec.id,
                reviewer_id=hr_actor.id,
                decision=rec.status,
                approved_minutes=rec.approved_ot_minutes,
                rejection_reason=reason_text or None,
            )
        )

        daily = (
            db.query(DailyAttendance)
            .filter(
                DailyAttendance.employee_id == rec.employee_id,
                DailyAttendance.attendance_date == rec.calculation_date,
            )
            .first()
        )
        if daily:
            daily.approved_overtime_minutes = rec.approved_ot_minutes

        attendance_audit_service.record(
            db,
            hr_action=f"OT_{rec.status.upper()}",
            reason=reason_text or f"HR {rec.status.lower()} overtime ({rec.approved_ot_minutes}m)",
            actor_id=hr_actor.id,
            employee_id=rec.employee_id,
            record_id=rec.id,
            previous_value=prev,
            updated_value={
                "status": rec.status,
                "approved_ot_minutes": rec.approved_ot_minutes,
                "reason": reason_text or None,
            },
        )
        db.commit()
        db.refresh(rec)
        return rec

    @staticmethod
    def get_employee_minimal_ot_summary(db: Session, employee: Employee) -> Dict:
        """Minimal employee-only OT view (§6): Potential OT, approval status, Approved OT & optional policy flag."""
        utc_now = datetime.utcnow()
        schedule, team_name, project_name = team_schedule_service.resolve_schedule_for_date(
            db, employee, utc_now.date()
        )
        tz_name = getattr(schedule, "timezone", None) or "UTC"
        today = to_local_date(utc_now, tz_name)
        monday = today - timedelta(days=today.weekday())
        sunday = monday + timedelta(days=6)

        schedule, team_name, project_name = team_schedule_service.resolve_schedule_for_date(db, employee, today)
        policy = OvertimeService.get_effective_policy(db, schedule.id if schedule else None)

        ot_records = (
            db.query(OvertimeRecord)
            .filter(
                OvertimeRecord.employee_id == employee.id,
                OvertimeRecord.calculation_date >= monday - timedelta(days=14),
            )
            .order_by(OvertimeRecord.calculation_date.desc())
            .limit(20)
            .all()
        )

        week_potential = sum(
            r.potential_ot_minutes for r in ot_records if monday <= r.calculation_date <= sunday
        )
        week_approved = sum(
            r.approved_ot_minutes
            for r in ot_records
            if monday <= r.calculation_date <= sunday and r.status == "Approved"
        )

        latest_status = ot_records[0].status if ot_records else "No OT"
        serialized_records = []
        for r in ot_records:
            latest_app = (
                db.query(OvertimeApproval)
                .filter(OvertimeApproval.overtime_record_id == r.id)
                .order_by(OvertimeApproval.reviewed_at.desc())
                .first()
            )
            serialized_records.append(
                {
                    "id": r.id,
                    "calculation_date": r.calculation_date.isoformat(),
                    "potential_ot_minutes": r.potential_ot_minutes,
                    "requested_ot_minutes": r.requested_ot_minutes,
                    "approved_ot_minutes": r.approved_ot_minutes,
                    "status": r.status,
                    "rejection_reason": latest_app.rejection_reason if latest_app else None,
                    "scheduled_end_local": _fmt_local(r.scheduled_end_time, tz_name),
                    "actual_end_local": _fmt_local(r.actual_end_time, tz_name),
                }
            )

        return {
            "team": team_name,
            "project": project_name,
            "shift_start": schedule.start_time if schedule else "09:00",
            "shift_end": schedule.end_time if schedule else "18:00",
            "timezone": tz_name,
            "allow_employee_requests": bool(policy.allow_employee_requests and policy.enabled),
            "weekly_potential_ot_minutes": week_potential,
            "weekly_approved_ot_minutes": week_approved,
            "latest_ot_status": latest_status,
            "records": serialized_records,
        }

    @staticmethod
    def list_hr_ot_records(
        db: Session,
        *,
        search: Optional[str] = None,
        team: Optional[str] = None,
        project: Optional[str] = None,
        status_filter: Optional[str] = None,
        start_date: Optional[date] = None,
        end_date: Optional[date] = None,
    ) -> Dict:
        emp_query = db.query(Employee).filter(Employee.is_active == True)
        if team and team.lower() != "all":
            emp_query = emp_query.filter(Employee.team == team)
        if project and project.lower() != "all":
            emp_query = emp_query.filter(Employee.project == project)
        if search and search.strip():
            term = f"%{search.strip()}%"
            emp_query = emp_query.filter(Employee.full_name.ilike(term) | Employee.employee_code.ilike(term))
        emps = {e.id: e for e in emp_query.all()}
        all_emps = {e.id: e for e in db.query(Employee).all()}
        sched_map = {s.id: s for s in db.query(TeamSchedule).all()}

        q = db.query(OvertimeRecord)
        if emps or (search or (team and team.lower() != "all") or (project and project.lower() != "all")):
            q = q.filter(OvertimeRecord.employee_id.in_(list(emps.keys()) or [-1]))
        if start_date:
            q = q.filter(OvertimeRecord.calculation_date >= start_date)
        if end_date:
            q = q.filter(OvertimeRecord.calculation_date <= end_date)
        if status_filter and status_filter.lower() not in ("all", "all ot"):
            q = q.filter(OvertimeRecord.status == status_filter)

        records = q.order_by(OvertimeRecord.calculation_date.desc(), OvertimeRecord.id.desc()).all()
        rows = []
        for r in records:
            emp = all_emps.get(r.employee_id)
            sched = sched_map.get(r.team_schedule_id)
            tz_name = getattr(sched, "timezone", None) or "UTC"
            latest_app = (
                db.query(OvertimeApproval)
                .filter(OvertimeApproval.overtime_record_id == r.id)
                .order_by(OvertimeApproval.reviewed_at.desc())
                .first()
            )
            reviewer = all_emps.get(latest_app.reviewer_id) if latest_app and latest_app.reviewer_id else None
            rows.append(
                {
                    "id": r.id,
                    "employee_id": r.employee_id,
                    "employee_code": (emp.employee_code if emp and emp.employee_code else f"EMP-{r.employee_id:04d}"),
                    "employee_name": emp.full_name if emp else "Unknown",
                    "team": (emp.team if emp else None) or "Unassigned",
                    "project": (emp.project if emp else None) or "Unassigned",
                    "calculation_date": r.calculation_date.isoformat(),
                    "schedule_label": f"{sched.start_time}-{sched.end_time} ({tz_name})" if sched else "Default",
                    "scheduled_end_local": _fmt_local(r.scheduled_end_time, tz_name),
                    "actual_end_local": _fmt_local(r.actual_end_time, tz_name),
                    "potential_ot_minutes": r.potential_ot_minutes,
                    "requested_ot_minutes": r.requested_ot_minutes,
                    "approved_ot_minutes": r.approved_ot_minutes,
                    "status": r.status,
                    "reviewer_name": reviewer.full_name if reviewer else None,
                    "reviewed_at": latest_app.reviewed_at.isoformat() if latest_app and latest_app.reviewed_at else None,
                    "rejection_reason": latest_app.rejection_reason if latest_app else None,
                    "notes": r.notes,
                }
            )

        today = date.today()
        week_start = today - timedelta(days=today.weekday())
        month_start = today.replace(day=1)
        weekly_approved_min = sum(
            r.approved_ot_minutes
            for r in records
            if r.status == "Approved" and r.calculation_date >= week_start
        )
        monthly_approved_min = sum(
            r.approved_ot_minutes
            for r in records
            if r.status == "Approved" and r.calculation_date >= month_start
        )

        return {
            "summary": {
                "pending_count": sum(1 for r in records if r.status in ("Pending", "Needs Review")),
                "approved_count": sum(1 for r in records if r.status == "Approved"),
                "rejected_count": sum(1 for r in records if r.status == "Rejected"),
                "weekly_approved_ot_hours": round(weekly_approved_min / 60.0, 2),
                "monthly_approved_ot_hours": round(monthly_approved_min / 60.0, 2),
            },
            "rows": rows,
        }

    @staticmethod
    def export_ot_report(
        db: Session,
        *,
        fmt: str = "csv",
        search: Optional[str] = None,
        team: Optional[str] = None,
        project: Optional[str] = None,
        status_filter: Optional[str] = None,
        start_date: Optional[date] = None,
        end_date: Optional[date] = None,
    ) -> bytes | str:
        data = OvertimeService.list_hr_ot_records(
            db,
            search=search,
            team=team,
            project=project,
            status_filter=status_filter,
            start_date=start_date,
            end_date=end_date,
        )
        headers = [
            "Employee ID",
            "Employee Name",
            "Team",
            "Project",
            "Date",
            "Schedule",
            "Scheduled End",
            "Actual End",
            "Potential OT (min)",
            "Approved OT (min)",
            "Status",
            "Reviewer",
            "Review Notes",
        ]
        if fmt == "xlsx":
            import openpyxl

            wb = openpyxl.Workbook()
            ws = wb.active
            ws.title = "Overtime Report"
            ws.append(headers)
            for row in data["rows"]:
                ws.append([
                    row["employee_code"],
                    row["employee_name"],
                    row["team"],
                    row["project"],
                    row["calculation_date"],
                    row["schedule_label"],
                    row["scheduled_end_local"] or "",
                    row["actual_end_local"] or "",
                    row["potential_ot_minutes"],
                    row["approved_ot_minutes"],
                    row["status"],
                    row["reviewer_name"] or "",
                    row["rejection_reason"] or row["notes"] or "",
                ])
            out = io.BytesIO()
            wb.save(out)
            return out.getvalue()

        buf = io.StringIO()
        writer = csv.writer(buf)
        writer.writerow(headers)
        for row in data["rows"]:
            writer.writerow([
                row["employee_code"],
                row["employee_name"],
                row["team"],
                row["project"],
                row["calculation_date"],
                row["schedule_label"],
                row["scheduled_end_local"] or "",
                row["actual_end_local"] or "",
                row["potential_ot_minutes"],
                row["approved_ot_minutes"],
                row["status"],
                row["reviewer_name"] or "",
                row["rejection_reason"] or row["notes"] or "",
            ])
        return buf.getvalue()


overtime_service = OvertimeService()
