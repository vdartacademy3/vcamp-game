"""Comprehensive HR Dashboard Cleanup, Employee ID & Category Question Engine Verification Suite."""
import io
import json
import os
import sys
import tempfile
from pathlib import Path

from fastapi import HTTPException, UploadFile
from openpyxl import Workbook

TEST_DATA_DIR = tempfile.mkdtemp(prefix="vcamp_hr_test_")
os.environ["VCAMP_DATA_DIR"] = TEST_DATA_DIR
os.environ["VCAMP_USE_LOCAL_DEV_DB"] = "0"
os.environ["VCAMP_ENABLE_DEMO_ACCOUNTS"] = "0"
os.environ["VCAMP_HR_MIN_GROUP_SIZE"] = "2"
os.environ["CUSTOM_AI_API_KEY"] = ""

BACKEND_DIR = Path(__file__).resolve().parent.parent / "backend"
sys.path.insert(0, str(BACKEND_DIR))

from app.auth.dependencies import get_current_employee  # noqa: E402
from app.database import Base, SessionLocal, engine  # noqa: E402
from app.migrations import run_migrations  # noqa: E402
from app.models.companion import CompanionProfile  # noqa: E402
from app.models.sentiment import SentimentPrediction  # noqa: E402
from app.routers import auth, employees, questions, sentiment  # noqa: E402
from app.schemas.auth import AdminCreateEmployeeRequest, RegisterRequest  # noqa: E402
from app.schemas.employee import EmployeeUpdate  # noqa: E402
from app.schemas.question import (  # noqa: E402
    QuestionCategoryCreate,
    QuestionCategoryUpdate,
    QuestionGeneratePreviewRequest,
    QuestionReferenceCreate,
    QuestionReferenceUpdate,
    QuestionRespondRequest,
)
from app.services.question_service import _is_too_similar_to_reference, question_service  # noqa: E402


def drive_sync(coro):
    try:
        coro.send(None)
        raise AssertionError("Unexpected coroutine suspension")
    except StopIteration as stop:
        return stop.value


class SyncTestUploadFile(UploadFile):
    async def read(self, size: int = -1) -> bytes:
        return self.file.read(size)


def make_upload(filename: str, content: bytes) -> UploadFile:
    return SyncTestUploadFile(filename=filename, file=io.BytesIO(content))


def run_all():
    Base.metadata.create_all(bind=engine)
    run_migrations(engine)
    db = SessionLocal()
    try:
        question_service.ensure_default_categories(db)

        # 1. Bootstrap Admin & create Employees with real stored Employee ID (distinct from DB PK)
        r_admin = auth.register(
            RegisterRequest(
                email="hr.admin@vdart.com",
                username="hradmin",
                full_name="HR Administrator",
                password="StrongPassword@123",
                employee_code="VD-HR-001",
                team="People Operations",
                project="HR Portal",
            ),
            db,
        )
        admin_emp = get_current_employee(token=r_admin.access_token, db=db)

        created_emp = employees.create_employee(
            AdminCreateEmployeeRequest(
                email="ananya@vdart.com",
                username="ananya.r",
                full_name="Ananya Rao",
                password="StrongPassword@123",
                employee_code="VD-ENG-2048",
                team="AI Companion Core",
                project="VCamp v3.0",
                attendance_status="Present",
            ),
            current_employee=admin_emp,
            db=db,
        )
        assert created_emp.employee_code == "VD-ENG-2048"
        assert str(created_emp.id) != created_emp.employee_code, "Employee ID must not be confused with DB PK"

        unassigned_emp = employees.create_employee(
            AdminCreateEmployeeRequest(
                email="karthik@vdart.com",
                username="karthik.m",
                full_name="Karthik M",
                password="StrongPassword@123",
                team="Design",
                project="UI Systems",
            ),
            current_employee=admin_emp,
            db=db,
        )
        assert unassigned_emp.employee_code is None, "Must never generate fake Employee ID"

        # Duplicate Employee ID must fail clearly
        dup_id_blocked = False
        try:
            employees.create_employee(
                AdminCreateEmployeeRequest(
                    email="dup@vdart.com",
                    username="dup.user",
                    full_name="Duplicate Test",
                    password="StrongPassword@123",
                    employee_code="VD-ENG-2048",
                ),
                current_employee=admin_emp,
                db=db,
            )
        except HTTPException as exc:
            dup_id_blocked = exc.status_code == 400
        assert dup_id_blocked, "Duplicate Employee ID must be rejected"

        # Search by Employee ID
        found_by_id = employees.list_employees(search="2048", current_employee=admin_emp, db=db)
        assert len(found_by_id) == 1 and found_by_id[0].username == "ananya.r"
        found_by_team = employees.list_employees(search="Companion Core", current_employee=admin_emp, db=db)
        assert len(found_by_team) == 1 and found_by_team[0].project == "VCamp v3.0"

        # Update attendance & team
        updated = employees.update_employee(
            created_emp.id,
            EmployeeUpdate(attendance_status="Remote", project="VCamp 3D Studio"),
            current_employee=admin_emp,
            db=db,
        )
        assert updated.attendance_status == "Remote"
        assert updated.project == "VCamp 3D Studio"

        # 2. Category Management
        cats = questions.list_categories(include_inactive=True, current_employee=admin_emp, db=db)
        cat_names = {c.name for c in cats}
        assert {"Workload", "Team Collaboration", "Motivation", "General Wellbeing"}.issubset(cat_names)

        custom_cat = questions.create_category(
            QuestionCategoryCreate(
                name="Sprint Retrospectives",
                description="Sprint velocity, blockers, ceremonies, and release pacing",
                is_active=True,
            ),
            current_employee=admin_emp,
            db=db,
        )
        assert custom_cat.slug == "sprint_retrospectives"

        # 3. CSV Upload (valid + duplicate + invalid formula rejection)
        csv_bytes = (
            "question\n"
            "\"How smooth were your sprint retrospectives and release handoffs this week?\"\n"
            "\"How smooth were your sprint retrospectives and release handoffs this week?\"\n"
            "\"=CMD('calc')\"\n"
            "\"Short\"\n"
        ).encode("utf-8")
        csv_preview = drive_sync(
            questions.preview_question_upload(
                category_id=custom_cat.id,
                file=make_upload("sprint_qs.csv", csv_bytes),
                current_employee=admin_emp,
                db=db,
            )
        )
        assert csv_preview.valid_count == 1
        assert csv_preview.duplicate_count == 1
        assert csv_preview.invalid_count == 2

        csv_batch = drive_sync(
            questions.upload_questions_file(
                category_id=custom_cat.id,
                file=make_upload("sprint_qs.csv", csv_bytes),
                current_employee=admin_emp,
                db=db,
            )
        )
        assert csv_batch.inserted_count == 1 and csv_batch.duplicate_count == 1

        # 4. XLSX Upload
        wb = Workbook()
        ws = wb.active
        ws.append(["question_text"])
        ws.append(["Are there any recurring blockers slowing down sprint reviews?"])
        ws.append(["What part of release readiness needs better team alignment?"])
        xlsx_buf = io.BytesIO()
        wb.save(xlsx_buf)
        xlsx_batch = drive_sync(
            questions.upload_questions_file(
                category_id=custom_cat.id,
                file=make_upload("retro_qs.xlsx", xlsx_buf.getvalue()),
                current_employee=admin_emp,
                db=db,
            )
        )
        assert xlsx_batch.inserted_count == 2 and xlsx_batch.file_format == "xlsx"

        # 5. JSON Upload
        json_bytes = json.dumps(
            {
                "questions": [
                    {"question_text": "Do deployment windows feel well coordinated across engineering?"},
                    {"question_text": "How sustainable does the current sprint cadence feel for the team?"},
                ]
            }
        ).encode("utf-8")
        json_batch = drive_sync(
            questions.upload_questions_file(
                category_id=custom_cat.id,
                file=make_upload("sprint_json.json", json_bytes),
                current_employee=admin_emp,
                db=db,
            )
        )
        assert json_batch.inserted_count == 2 and json_batch.file_format == "json"

        # Invalid file format rejection
        bad_ext_rejected = False
        try:
            drive_sync(
                questions.upload_questions_file(
                    category_id=custom_cat.id,
                    file=make_upload("notes.txt", b"Hello invalid format file content"),
                    current_employee=admin_emp,
                    db=db,
                )
            )
        except HTTPException as exc:
            bad_ext_rejected = exc.status_code == 400
        assert bad_ext_rejected, "Unsupported .txt upload must be rejected cleanly"

        # Manual add, edit, toggle, delete
        manual_ref = questions.create_reference(
            QuestionReferenceCreate(
                category_id=custom_cat.id,
                question_text="Are sprint planning estimates giving you enough focus margin?",
            ),
            current_employee=admin_emp,
            db=db,
        )
        edited_ref = questions.update_reference(
            manual_ref.id,
            QuestionReferenceUpdate(
                question_text="Are sprint estimates providing comfortable margin for unexpected work?",
                is_active=True,
            ),
            current_employee=admin_emp,
            db=db,
        )
        assert "comfortable margin" in edited_ref.question_text

        # 6. Indirect Question Generation & Verbatim Guard
        exact_hr_ref = "Are you experiencing difficulties managing your current workload?"
        assert _is_too_similar_to_reference(exact_hr_ref, exact_hr_ref) is True

        gen_preview = drive_sync(
            questions.preview_contextual_generation(
                QuestionGeneratePreviewRequest(
                    category_id=custom_cat.id,
                    reference_id=edited_ref.id,
                ),
                current_employee=admin_emp,
                db=db,
            )
        )
        assert gen_preview["generated_question"] != edited_ref.question_text
        assert not _is_too_similar_to_reference(gen_preview["generated_question"], edited_ref.question_text)

        # Toggle custom category off -> excluded from suggestions
        questions.update_category(
            custom_cat.id,
            QuestionCategoryUpdate(is_active=False),
            current_employee=admin_emp,
            db=db,
        )
        # Re-enable Workload and log 2 confident workload messages for employee
        emp_profile = db.query(CompanionProfile).filter(CompanionProfile.employee_id == created_emp.id).first()
        if not emp_profile:
            emp_profile = CompanionProfile(
                employee_id=created_emp.id,
                consent_questions=True,
                quiet_hours_enabled=False,
            )
            db.add(emp_profile)
        else:
            emp_profile.consent_questions = True
            emp_profile.quiet_hours_enabled = False
        db.commit()

        for msg in [
            "So many deadlines and heavy workload pressure right now.",
            "Still struggling with high workload across two releases.",
        ]:
            db.add(
                SentimentPrediction(
                    employee_id=created_emp.id,
                    message_text=msg,
                    primary_emotion="stressed",
                    confidence=0.9,
                    detected_language="en",
                    polarity="negative",
                    context_category="workload",
                    per_class_scores=json.dumps({"stressed": 0.9}),
                    is_uncertain=False,
                    is_deleted=False,
                )
            )
        db.commit()

        next_res = drive_sync(questions.get_next_contextual_question(current_employee=created_emp, db=db))
        sugg = next_res["suggestion"]
        assert sugg is not None, "Expected contextual workload question suggestion"
        assert sugg["category_name"] == "Workload"
        assert sugg["generated_question"] != exact_hr_ref

        # Record interaction (employee responds) -> cooldown prevents immediate second question!
        resp = drive_sync(
            questions.record_question_response(
                QuestionRespondRequest(
                    question_key=sugg["question_key"],
                    question_text=sugg["generated_question"],
                    trigger_context=sugg["trigger_context"],
                    category_id=sugg["category_id"],
                    question_reference_id=sugg["question_reference_id"],
                    generated_question_id=sugg.get("generated_question_id"),
                    status="answered",
                    answer_text="Busy but prioritizing top sprint items.",
                ),
                current_employee=created_emp,
                db=db,
            )
        )
        assert resp["status"] == "answered"

        blocked_by_cooldown = drive_sync(
            questions.get_next_contextual_question(current_employee=created_emp, db=db)
        )
        assert blocked_by_cooldown["suggestion"] is None, "Cooldown must prevent immediate repeat question"

        # Upload batches history & cleanup delete check
        batch_hist = questions.list_upload_batches(current_employee=admin_emp, db=db)
        assert len(batch_hist) >= 3
        questions.delete_reference(manual_ref.id, current_employee=admin_emp, db=db)

        print("ALL HR DASHBOARD, EMPLOYEE ID, FILE UPLOAD & CONTEXTUAL QUESTION ENGINE TESTS PASSED!")
    finally:
        db.close()


if __name__ == "__main__":
    run_all()
