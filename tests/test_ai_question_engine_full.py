"""Comprehensive Verification Suite for AI-Powered Personalized Employee Question Engine."""
import io
import json
import os
import sys
import tempfile
from pathlib import Path

from fastapi import UploadFile

TEST_DATA_DIR = tempfile.mkdtemp(prefix="vcamp_ai_qengine_")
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
from app.models.conversation import Conversation, Message  # noqa: E402
from app.models.question import EmployeeConversationContext, GeneratedQuestion  # noqa: E402
from app.models.sentiment import SentimentPrediction  # noqa: E402
from app.models.user import AuditLog  # noqa: E402
from app.routers import auth, questions  # noqa: E402
from app.schemas.auth import AdminCreateEmployeeRequest, RegisterRequest  # noqa: E402
from app.schemas.question import QuestionReferenceCreate, QuestionReferenceUpdate, QuestionRespondRequest  # noqa: E402
from app.services.employee_context import build_employee_context  # noqa: E402
from app.services.model_router import resolve_provider_chain  # noqa: E402
from app.services.question_service import question_service  # noqa: E402
from app.services.question_similarity import is_similar_to_history, is_too_similar_to_reference  # noqa: E402


class SyncTestUploadFile(UploadFile):
    async def read(self, size: int = -1) -> bytes:
        return self.file.read(size)


def drive_sync(coro):
    try:
        coro.send(None)
        raise AssertionError("Unexpected suspension")
    except StopIteration as stop:
        return stop.value


def run_all():
    Base.metadata.create_all(bind=engine)
    run_migrations(engine)
    db = SessionLocal()
    try:
        question_service.ensure_default_categories(db)

        # 1. Verify all 11 suggested categories are present
        hr_tok = auth.register(
            RegisterRequest(
                email="hr.lead@vdart.com",
                username="hrlead2",
                full_name="HR Director",
                password="StrongPassword@123",
                employee_code="VD-HR-900",
            ),
            db,
        )
        hr_emp = get_current_employee(token=hr_tok.access_token, db=db)

        cats = questions.list_categories(include_inactive=True, current_employee=hr_emp, db=db)
        expected_cats = {
            "Workload",
            "Work Environment",
            "Team Collaboration",
            "Work-Life Balance",
            "Motivation",
            "Job Satisfaction",
            "Learning and Development",
            "Career Growth",
            "Communication",
            "Workplace Challenges",
            "General Wellbeing",
        }
        assert expected_cats.issubset({c.name for c in cats}), "All 11 default categories must exist"
        workload_cat = next(c for c in cats if c.slug == "workload")
        comm_cat = next(c for c in cats if c.slug == "communication")

        # 2. Create, upload (with intent/keywords/priority), edit & move reference questions
        csv_data = (
            "question,intent,keywords,priority\n"
            "\"Are you feeling overwhelmed by multiple deadlines this sprint?\",\"Understand deadline stress and task load\",\"deadlines, sprint, tasks\",9\n"
        ).encode("utf-8")
        batch = drive_sync(
            questions.upload_questions_file(
                category_id=workload_cat.id,
                file=SyncTestUploadFile(filename="workload_refs.csv", file=io.BytesIO(csv_data)),
                current_employee=hr_emp,
                db=db,
            )
        )
        assert batch.inserted_count == 1

        manual_q = questions.create_reference(
            QuestionReferenceCreate(
                category_id=workload_cat.id,
                question_text="How comfortable do you feel raising task priority concerns?",
                intent="Evaluate psychological safety around raising workload constraints",
                keywords="priority, safety, communication",
                priority=8,
            ),
            current_employee=hr_emp,
            db=db,
        )
        assert manual_q.priority == 8
        assert "psychological safety" in (manual_q.intent or "").lower()

        # Move manual_q to Communication category & verify audit history recorded
        moved = questions.update_reference(
            manual_q.id,
            QuestionReferenceUpdate(category_id=comm_cat.id, priority=9),
            current_employee=hr_emp,
            db=db,
        )
        assert moved.category_id == comm_cat.id and moved.priority == 9
        audit_actions = {a.action for a in db.query(AuditLog).all()}
        assert "UPLOAD_QUESTION_BATCH" in audit_actions and "UPDATE_QUESTION_REFERENCE" in audit_actions

        # 3. Provision Two Isolated Employees (Employee A & Employee B)
        from app.routers import employees  # noqa: E402

        emp_a = employees.create_employee(
            AdminCreateEmployeeRequest(
                email="alice@vdart.com",
                username="alice.dev",
                full_name="Alice Dev",
                password="StrongPassword@123",
                employee_code="VD-A-01",
                project="Search Engine",
            ),
            current_employee=hr_emp,
            db=db,
        )
        emp_b = employees.create_employee(
            AdminCreateEmployeeRequest(
                email="bob@vdart.com",
                username="bob.qa",
                full_name="Bob QA",
                password="StrongPassword@123",
                employee_code="VD-B-02",
                project="Mobile Client",
            ),
            current_employee=hr_emp,
            db=db,
        )
        prof_a = CompanionProfile(
            employee_id=emp_a.id,
            companion_name="Nova",
            consent_questions=True,
            quiet_hours_enabled=False,
            ai_provider="offline",
        )
        prof_b = CompanionProfile(
            employee_id=emp_b.id,
            companion_name="Atlas",
            consent_questions=True,
            quiet_hours_enabled=False,
            ai_provider="groq",
            ai_model="llama-3.3-70b-versatile",
        )
        db.add_all([prof_a, prof_b])
        db.commit()

        # Employee A had conversation & sentiment about heavy tasks/deadlines
        conv_a = Conversation(employee_id=emp_a.id, title="Alice Session")
        db.add(conv_a)
        db.flush()
        db.add(Message(conversation_id=conv_a.id, employee_id=emp_a.id, sender="user", text="Having several tasks and tight deadlines this week."))
        for _ in range(2):
            db.add(
                SentimentPrediction(
                    employee_id=emp_a.id,
                    message_text="Lots of tasks and tight deadlines on my plate.",
                    primary_emotion="stressed",
                    confidence=0.92,
                    detected_language="en",
                    polarity="negative",
                    context_category="workload",
                    per_class_scores=json.dumps({"stressed": 0.92}),
                    is_uncertain=False,
                    is_deleted=False,
                )
            )

        # Employee B had conversation about smooth team collaboration & communication
        conv_b = Conversation(employee_id=emp_b.id, title="Bob Session")
        db.add(conv_b)
        db.flush()
        db.add(Message(conversation_id=conv_b.id, employee_id=emp_b.id, sender="user", text="Team collaboration and handoffs felt super clear today!"))
        for _ in range(2):
            db.add(
                SentimentPrediction(
                    employee_id=emp_b.id,
                    message_text="Great communication with teammates on QA release.",
                    primary_emotion="happy",
                    confidence=0.91,
                    detected_language="en",
                    polarity="positive",
                    context_category="positive",
                    per_class_scores=json.dumps({"happy": 0.91}),
                    is_uncertain=False,
                    is_deleted=False,
                )
            )
        db.commit()

        # 4. Verify isolated contexts & different personalized questions per employee
        ctx_a = build_employee_context(db, emp_a, prof_a)
        ctx_b = build_employee_context(db, emp_b, prof_b)
        assert any("deadline" in m.lower() or "task" in m.lower() for m in ctx_a["message_highlights"])
        assert all("deadline" not in m.lower() for m in ctx_b["message_highlights"]), "Employee context must remain isolated!"

        sugg_a1 = drive_sync(
            question_service.get_contextual_suggestion_async(
                db=db,
                employee_id=emp_a.id,
                profile=prof_a,
                employee_obj=emp_a,
            )
        )
        sugg_b1 = drive_sync(
            question_service.get_contextual_suggestion_async(
                db=db,
                employee_id=emp_b.id,
                profile=prof_b,
                employee_obj=emp_b,
            )
        )
        assert sugg_a1 is not None and sugg_b1 is not None
        assert sugg_a1["generated_question"] != sugg_b1["generated_question"], "Different employees must receive distinct tailored questions"

        # Verify neither echoes HR's uploaded references verbatim
        workload_refs = [r.question_text for r in questions.list_references(category_id=workload_cat.id, current_employee=hr_emp, db=db)]
        for ref_txt in workload_refs:
            assert not is_too_similar_to_reference(sugg_a1["generated_question"], ref_txt)

        # 5. Same employee must not receive repeated questions on subsequent turns
        sugg_a2 = drive_sync(
            question_service.get_contextual_suggestion_async(
                db=db,
                employee_id=emp_a.id,
                profile=prof_a,
                bypass_rules=True,
                requested_category_id=workload_cat.id,
                employee_obj=emp_a,
            )
        )
        assert sugg_a2["generated_question"] != sugg_a1["generated_question"]
        assert not is_similar_to_history(sugg_a2["generated_question"], [sugg_a1["generated_question"]])

        # 6. Employee answers -> generates natural follow-up & updates isolated EmployeeConversationContext
        respond_res = drive_sync(
            questions.record_question_response(
                QuestionRespondRequest(
                    question_key=sugg_a1["question_key"],
                    question_text=sugg_a1["generated_question"],
                    trigger_context=sugg_a1["trigger_context"],
                    category_id=sugg_a1["category_id"],
                    question_reference_id=sugg_a1["question_reference_id"],
                    generated_question_id=sugg_a1["generated_question_id"],
                    status="answered",
                    answer_text="Having trouble breaking down heavy sprint tasks right now.",
                ),
                current_employee=emp_a,
                db=db,
            )
        )
        assert respond_res["followup_reply"] and len(respond_res["followup_reply"]) > 10

        saved_ctx_a = (
            db.query(EmployeeConversationContext)
            .filter(EmployeeConversationContext.employee_id == emp_a.id)
            .first()
        )
        saved_ctx_b = (
            db.query(EmployeeConversationContext)
            .filter(EmployeeConversationContext.employee_id == emp_b.id)
            .first()
        )
        assert saved_ctx_a is not None and "sprint tasks" in (saved_ctx_a.context_summary or "").lower()
        assert saved_ctx_b is None, "Answering for Employee A must not touch Employee B context"

        # Verify model router routes even legacy groq profile to custom model (never Groq)
        chain_custom = resolve_provider_chain(profile=prof_b, explicit_api_key="dummy_key")
        assert chain_custom[0][0] == "custom" and chain_custom[-1][0] == "offline_contextual"
        chain_offline = resolve_provider_chain(profile=prof_a)
        assert chain_offline == [("offline_contextual", "vcamp-contextual-engine", "", "")]

        # 7. HR Analytics aggregation respects k-anonymity minimum group threshold (k=2)
        drive_sync(
            questions.record_question_response(
                QuestionRespondRequest(
                    question_key=sugg_b1["question_key"],
                    question_text=sugg_b1["generated_question"],
                    trigger_context=sugg_b1["trigger_context"],
                    category_id=sugg_b1["category_id"],
                    question_reference_id=sugg_b1["question_reference_id"],
                    generated_question_id=sugg_b1["generated_question_id"],
                    status="skipped",
                ),
                current_employee=emp_b,
                db=db,
            )
        )
        analytics = questions.get_question_analytics(current_employee=hr_emp, db=db)
        assert analytics.total_generated_questions >= 3
        assert analytics.total_interactions >= 2
        assert any(c.suppressed_for_privacy for c in analytics.categories), "Single-employee category metrics must be suppressed (< min group)"

        print("ALL AI-POWERED PERSONALIZED QUESTION ENGINE TESTS PASSED!")
    finally:
        db.close()


if __name__ == "__main__":
    run_all()
