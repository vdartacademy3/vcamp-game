import os
import time
import uuid
from contextlib import asynccontextmanager
from fastapi import FastAPI, HTTPException, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse, RedirectResponse
from fastapi.staticfiles import StaticFiles
from sqlalchemy import text

from .config import settings
from .database import engine, Base, SessionLocal
from .logging_config import logger
from .migrations import run_migrations
from .models.user import Employee, EmployeeRole
from .auth.security import hash_password
from .middleware.rate_limiter import rate_limiter
from .services.companion_service import companion_service
from .services.question_service import question_service
from .services.team_schedule_service import team_schedule_service
from .services.ai.ai_health import check_custom_ai_health
from .services.ai.custom_model_client import custom_model_client

from .routers import (
    auth,
    employees,
    companion,
    conversations,
    sentiment,
    reminders,
    evaluation,
    questions,
    attendance,
    system,
    game_schedule,
)


def init_db():
    Base.metadata.create_all(bind=engine)
    run_migrations(engine)

    seed_db = SessionLocal()
    try:
        question_service.ensure_default_categories(seed_db)
        team_schedule_service.ensure_default_schedules(seed_db)
    finally:
        seed_db.close()

    if not settings.ENABLE_DEMO_ACCOUNTS:
        return

    admin_pw = os.getenv("VCAMP_DEMO_ADMIN_PASSWORD", "admin123").strip() or "admin123"
    user_pw = os.getenv("VCAMP_DEMO_USER_PASSWORD", "").strip()

    db = SessionLocal()
    try:
        demo_specs = [
            (
                "admin@vcamp.ai",
                "admin",
                "VCamp Administrator",
                admin_pw,
                EmployeeRole.SUPER_ADMIN,
                "Executive",
                "VCAMP-ADMIN",
                "HR & Platform Ops",
                "Enterprise Console",
            ),
        ]
        if user_pw:
            demo_specs.append(
                (
                    "employee@vcamp.ai",
                    "employee",
                    "VCamp Employee",
                    user_pw,
                    EmployeeRole.EMPLOYEE,
                    "Engineering",
                    "VCAMP-EMP01",
                    "Core Product",
                    "VCamp Companion",
                )
            )
        for email, username, full_name, raw_pw, role, dept, emp_code, team_name, proj_name in demo_specs:
            existing = (
                db.query(Employee)
                .filter((Employee.email == email) | (Employee.username == username))
                .first()
            )
            if existing is None:
                emp = Employee(
                    email=email,
                    username=username,
                    full_name=full_name,
                    hashed_password=hash_password(raw_pw),
                    role=role,
                    employee_code=emp_code,
                    department=dept,
                    team=team_name,
                    project=proj_name,
                    attendance_status="Present",
                    is_active=True,
                )
                db.add(emp)
                db.commit()
                db.refresh(emp)
                companion_service.get_or_create_profile(db, emp)
            else:
                existing.hashed_password = hash_password(raw_pw)
                existing.role = role
                if not existing.employee_code:
                    existing.employee_code = emp_code
                if not existing.team:
                    existing.team = team_name
                if not existing.project:
                    existing.project = proj_name
                if not existing.attendance_status:
                    existing.attendance_status = "Present"
                existing.is_active = True
                db.commit()
                companion_service.get_or_create_profile(db, existing)
        logger.info("Synchronized configured demo accounts (admin@vcamp.ai, employee@vcamp.ai).")
    finally:
        db.close()


@asynccontextmanager
async def lifespan(app: FastAPI):
    init_db()
    logger.info("VCamp Backend initialized (data_dir=%s)", settings.DATA_DIR)
    try:
        yield
    finally:
        await custom_model_client.aclose()
        await rate_limiter.aclose()
        logger.info("VCamp Backend shutting down.")


_is_prod = settings.ENVIRONMENT == "production" and not settings.DEBUG
_docs_enabled = settings.EXPOSE_DOCS

app = FastAPI(
    title=settings.PROJECT_NAME,
    version=settings.VERSION,
    lifespan=lifespan,
    docs_url="/docs" if _docs_enabled else None,
    redoc_url="/redoc" if _docs_enabled else None,
    openapi_url="/openapi.json" if _docs_enabled else None,
)


@app.middleware("http")
async def security_and_request_logging_middleware(request: Request, call_next):
    request_id = request.headers.get("X-Request-ID") or uuid.uuid4().hex[:12]

    # Enforce request body size bounds (allow larger payloads only on dedicated file upload endpoints)
    content_len_hdr = request.headers.get("Content-Length")
    if content_len_hdr and content_len_hdr.isdigit():
        max_allowed = (
            settings.MAX_UPLOAD_SIZE_BYTES
            if "/upload" in request.url.path
            else settings.MAX_REQUEST_BODY_BYTES
        )
        if int(content_len_hdr) > max_allowed:
            return JSONResponse(
                status_code=413,
                content={"detail": "Request payload exceeds configured size limit", "request_id": request_id},
            )

    rl_decision = await rate_limiter.check_request(request)
    if rl_decision is not None and not rl_decision.allowed:
        return JSONResponse(
            status_code=429,
            content={
                "detail": f"Rate limit exceeded for {rl_decision.category}; retry in {rl_decision.retry_after}s.",
                "category": rl_decision.category,
                "retry_after": rl_decision.retry_after,
                "request_id": request_id,
            },
            headers={
                "Retry-After": str(rl_decision.retry_after),
                "X-RateLimit-Limit": str(rl_decision.limit),
                "X-RateLimit-Remaining": "0",
                "X-Request-ID": request_id,
            },
        )

    start = time.monotonic()
    try:
        response = await call_next(request)
    except Exception as exc:
        logger.exception("Unhandled error request_id=%s path=%s: %s", request_id, request.url.path, exc)
        return JSONResponse(
            status_code=500,
            content={"detail": "Internal server error", "request_id": request_id},
        )
    elapsed_ms = round((time.monotonic() - start) * 1000.0, 2)
    response.headers["X-Request-ID"] = request_id
    response.headers["X-Content-Type-Options"] = "nosniff"
    response.headers["X-Frame-Options"] = "DENY"
    response.headers["Referrer-Policy"] = "strict-origin-when-cross-origin"
    if _is_prod:
        response.headers["Strict-Transport-Security"] = "max-age=31536000; includeSubDomains"
    if rl_decision is not None:
        response.headers["X-RateLimit-Limit"] = str(rl_decision.limit)
        response.headers["X-RateLimit-Remaining"] = str(rl_decision.remaining)
    if request.url.path.startswith("/api/"):
        response.headers["Cache-Control"] = "no-store"
    logger.info(
        "http request_id=%s method=%s path=%s status=%s duration_ms=%s",
        request_id,
        request.method,
        request.url.path,
        response.status_code,
        elapsed_ms,
    )
    return response


# Register CORSMiddleware AFTER custom HTTP middleware so it runs outermost:
# OPTIONS preflight requests and error responses always receive proper CORS headers.
_cors_origin_regex = (
    r"^(https?://(127\.0\.0\.1|localhost)(:\d+)?|https://vdart-comp(?:-[a-z0-9-]+)?\.vercel\.app|app://vcamp)$"
    if (settings.DESKTOP_MODE or not _is_prod)
    else r"^(https://vdart-comp(?:-[a-z0-9-]+)?\.vercel\.app|app://vcamp)$"
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=settings.CORS_ORIGINS,
    allow_origin_regex=_cors_origin_regex,
    allow_credentials=True,
    allow_methods=["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
    allow_headers=["*"],
)


@app.get("/health")
def health_liveness():
    return {"status": "ok", "service": settings.PROJECT_NAME, "version": settings.VERSION}


@app.get("/health/ready")
async def health_readiness():
    db = SessionLocal()
    try:
        db.execute(text("SELECT 1"))
    except Exception:
        raise HTTPException(status_code=503, detail="Database unavailable")
    finally:
        db.close()
    rl_status = await rate_limiter.backend_status()
    return {
        "status": "ready",
        "database": "connected",
        "db_dialect": "sqlite" if settings.DATABASE_URL.startswith("sqlite") else "postgresql",
        "rate_limiter": rl_status,
    }


@app.get("/health/ai")
async def health_custom_ai():
    return await check_custom_ai_health()

app.include_router(auth.router, prefix=settings.API_V1_STR)
app.include_router(employees.router, prefix=settings.API_V1_STR)
app.include_router(companion.router, prefix=settings.API_V1_STR)
app.include_router(conversations.router, prefix=settings.API_V1_STR)
app.include_router(sentiment.router, prefix=settings.API_V1_STR)
app.include_router(reminders.router, prefix=settings.API_V1_STR)
app.include_router(evaluation.router, prefix=settings.API_V1_STR)
app.include_router(questions.router, prefix=settings.API_V1_STR)
app.include_router(attendance.router, prefix=settings.API_V1_STR)
app.include_router(system.router, prefix=settings.API_V1_STR)
app.include_router(game_schedule.router, prefix=settings.API_V1_STR)

settings.UPLOAD_DIR.mkdir(parents=True, exist_ok=True)
app.mount("/uploads", StaticFiles(directory=settings.UPLOAD_DIR), name="uploads")


@app.get("/")
def root():
    return {
        "name": settings.PROJECT_NAME,
        "version": settings.VERSION,
        "status": "running",
        "docs": app.docs_url,
        "redoc": app.redoc_url,
        "openapi": app.openapi_url,
    }


if _docs_enabled:
    @app.get("/api/docs", include_in_schema=False)
    def legacy_docs_redirect():
        return RedirectResponse(url="/docs", status_code=307)

    @app.get("/api/redoc", include_in_schema=False)
    def legacy_redoc_redirect():
        return RedirectResponse(url="/redoc", status_code=307)
