"""Verification Suite for Minimal Employee Dashboard, Personalization Persistence & Strict RBAC."""
import io
import os
import sys
import tempfile
from pathlib import Path

from fastapi import HTTPException, UploadFile
from pydantic import ValidationError

TEST_DATA_DIR = tempfile.mkdtemp(prefix="vcamp_emp_rbac_")
os.environ["VCAMP_DATA_DIR"] = TEST_DATA_DIR
os.environ["VCAMP_USE_LOCAL_DEV_DB"] = "0"
os.environ["VCAMP_ENABLE_DEMO_ACCOUNTS"] = "0"

BACKEND_DIR = Path(__file__).resolve().parent.parent / "backend"
sys.path.insert(0, str(BACKEND_DIR))

from app.auth.dependencies import get_current_employee, require_admin  # noqa: E402
from app.database import Base, SessionLocal, engine  # noqa: E402
from app.main import app  # noqa: E402
from app.migrations import run_migrations  # noqa: E402
from app.routers import auth, companion, employees, questions, sentiment, system  # noqa: E402
from app.schemas.auth import LoginRequest, PasswordResetRequest, RegisterRequest  # noqa: E402
from app.schemas.companion import CompanionProfileUpdate  # noqa: E402
from app.schemas.employee import EmployeeUpdate  # noqa: E402


def _assert_403(fn, label: str):
    try:
        fn()
    except HTTPException as exc:
        assert exc.status_code == 403, f"{label}: expected 403, got {exc.status_code}"
        return
    raise AssertionError(f"{label}: expected 403 Forbidden, but succeeded")


def run_all():
    Base.metadata.create_all(bind=engine)
    run_migrations(engine)
    db = SessionLocal()
    try:
        # 1. Bootstrap HR Admin + Two Standard Employees
        admin_tok = auth.register(
            RegisterRequest(
                email="hr@vdart.com",
                username="hrlead",
                full_name="HR Manager",
                password="StrongPassword@123",
                employee_code="VD-HR-10",
            ),
            db,
        )
        admin_user = get_current_employee(token=admin_tok.access_token, db=db)

        emp1_tok = auth.register(
            RegisterRequest(
                email="emp.nova@vdart.com",
                username="empnova",
                full_name="Arjun Kumar",
                password="StrongPassword@123",
                employee_code="VD-EMP-101",
            ),
            db,
        )
        emp1 = get_current_employee(token=emp1_tok.access_token, db=db)
        assert emp1.role == "EMPLOYEE"

        emp2_tok = auth.register(
            RegisterRequest(
                email="emp.other@vdart.com",
                username="empother",
                full_name="Priya S",
                password="StrongPassword@123",
                employee_code="VD-EMP-102",
            ),
            db,
        )
        emp2 = get_current_employee(token=emp2_tok.access_token, db=db)

        # 2. Employee saves avatar & personal nickname without modifying official Employee ID/Name
        updated_profile = companion.update_companion_profile(
            CompanionProfileUpdate(nickname="Nova", selected_avatar="athletic_man"),
            current_employee=emp1,
            db=db,
        )
        assert updated_profile.companion_name == "Nova"
        assert updated_profile.nickname == "Nova"
        assert updated_profile.selected_character_id == "athletic_man"
        assert updated_profile.selected_avatar == "athletic_man"
        assert emp1.full_name == "Arjun Kumar"
        assert emp1.employee_code == "VD-EMP-101"

        # Athletic Women & Sheru Bhai are valid avatars too
        women_profile = companion.update_companion_profile(
            CompanionProfileUpdate(selected_avatar="athletic_women"),
            current_employee=emp1,
            db=db,
        )
        assert women_profile.selected_character_id == "athletic_women"

        # Invalid nickname / unsupported avatar rejected cleanly
        for bad_nick in ["A", "<script>alert(1)</script>", "TooLongNicknameExceedingThirtyChars123"]:
            failed = False
            try:
                CompanionProfileUpdate(nickname=bad_nick)
            except ValidationError:
                failed = True
            assert failed, f"Unsafe or invalid nickname '{bad_nick}' must fail validation"

        bad_avatar = False
        try:
            CompanionProfileUpdate(selected_avatar="../../malicious.exe")
        except ValidationError:
            bad_avatar = True
        assert bad_avatar, "Invalid avatar ID must fail validation"

        # Unsafe .exe upload rejected cleanly
        exe_upload = UploadFile(filename="payload.exe", file=io.BytesIO(b"MZ_FAKE_EXE"))
        exe_blocked = False
        try:
            companion.upload_companion_model(file=exe_upload, current_employee=emp1, db=db)
        except HTTPException as exc:
            exe_blocked = exc.status_code == 400
        assert exe_blocked, "Executable file upload must be rejected"

        # 3. Preferences reload after fresh login & belong solely to authenticated employee
        relogin = auth.login(LoginRequest(login="empnova", password="StrongPassword@123"), db)
        reloaded_user = get_current_employee(token=relogin.access_token, db=db)
        reloaded_profile = companion.get_companion_profile(current_employee=reloaded_user, db=db)
        assert reloaded_profile.nickname == "Nova"
        assert reloaded_profile.selected_avatar == "athletic_women"

        emp2_profile = companion.get_companion_profile(current_employee=emp2, db=db)
        assert emp2_profile.nickname == "VCamp"
        assert emp2_profile.selected_avatar == "sheru_bhai"

        # 4. Strict RBAC: Employee CANNOT access HR/Admin endpoints or other employee records
        _assert_403(lambda: require_admin(current_employee=emp1), "require_admin as employee")
        _assert_403(lambda: employees.get_employee(emp2.id, current_employee=emp1, db=db), "get other employee")
        _assert_403(
            lambda: sentiment.get_sentiment_analytics(scope="organization", current_employee=emp1, db=db),
            "employee reading HR organization analytics",
        )

        # Verify FastAPI HTTP route dependency wiring enforces require_admin on every HR/Admin route
        protected_routes = {
            ("/api/employees", "GET"),
            ("/api/employees", "POST"),
            ("/api/employees/{employee_id}", "PUT"),
            ("/api/questions/categories", "GET"),
            ("/api/questions/categories", "POST"),
            ("/api/questions/references", "GET"),
            ("/api/questions/upload", "POST"),
            ("/api/questions/upload/preview", "POST"),
            ("/api/questions/upload/batches", "GET"),
            ("/api/system/audit-logs", "GET"),
            ("/api/system/backup", "POST"),
        }
        for route in app.routes:
            path = getattr(route, "path", None)
            methods = getattr(route, "methods", set()) or set()
            for method in methods:
                if (path, method) in protected_routes:
                    dep_calls = {d.call for d in route.dependant.dependencies}
                    assert require_admin in dep_calls, f"Route {method} {path} must enforce require_admin!"
                    protected_routes.discard((path, method))
        assert not protected_routes, f"Unverified HR routes missing from app.routes: {protected_routes}"

        # 5. HR Admin still has full access to Employee Directory & Question Categories
        hr_list = employees.list_employees(current_employee=admin_user, db=db)
        assert len(hr_list) == 3
        hr_cats = questions.list_categories(current_employee=admin_user, db=db)
        assert len(hr_cats) >= 8

        # 6. Password change + Logout revocation
        auth.reset_password(
            PasswordResetRequest(current_password="StrongPassword@123", new_password="NewPassword@456"),
            current_employee=reloaded_user,
            db=db,
        )
        auth.logout(current_employee=reloaded_user, db=db)
        relogin_new = auth.login(LoginRequest(login="empnova", password="NewPassword@456"), db)
        assert relogin_new.access_token

        print("ALL EMPLOYEE DASHBOARD, NICKNAME, AVATAR PERSISTENCE & STRICT RBAC TESTS PASSED!")
    finally:
        db.close()


if __name__ == "__main__":
    run_all()
