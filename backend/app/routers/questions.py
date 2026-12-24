from datetime import datetime
from typing import List, Optional
from fastapi import APIRouter, Depends, File, Form, HTTPException, UploadFile
from sqlalchemy import func
from sqlalchemy.orm import Session
from ..config import settings
from ..database import get_db
from ..models.user import Employee, AuditLog
from ..models.question import (
    GeneratedQuestion,
    QuestionCategory,
    QuestionReference,
    QuestionUploadBatch,
)
from ..models.sentiment import QuestionInteraction
from ..schemas.question import (
    QuestionAnalyticsResponse,
    QuestionCategoryCreate,
    QuestionCategoryEngagementItem,
    QuestionCategoryUpdate,
    QuestionCategoryResponse,
    QuestionReferenceCreate,
    QuestionReferenceUpdate,
    QuestionReferenceResponse,
    QuestionUploadPreviewResponse,
    QuestionUploadBatchResponse,
    QuestionRespondRequest,
    QuestionGeneratePreviewRequest,
)
from ..auth.dependencies import get_current_employee, require_admin
from ..services.companion_service import companion_service
from ..services.question_service import question_service
from ..services.question_file_parser import (
    extract_intent_and_keywords,
    parse_and_validate_upload,
    question_hash,
    slugify_category,
    validate_question_candidate,
)

router = APIRouter(prefix="/questions", tags=["AI Question Management & Personalized Engine"])


def _category_to_response(db: Session, cat: QuestionCategory) -> QuestionCategoryResponse:
    total = (
        db.query(func.count(QuestionReference.id))
        .filter(QuestionReference.category_id == cat.id)
        .scalar()
        or 0
    )
    active = (
        db.query(func.count(QuestionReference.id))
        .filter(QuestionReference.category_id == cat.id, QuestionReference.is_active == True)
        .scalar()
        or 0
    )
    return QuestionCategoryResponse(
        id=cat.id,
        name=cat.name,
        slug=cat.slug,
        description=cat.description,
        is_active=bool(cat.is_active),
        is_default=bool(cat.is_default),
        created_by=cat.created_by,
        question_count=total,
        active_question_count=active,
        created_at=cat.created_at,
        updated_at=cat.updated_at,
    )


def _reference_to_response(ref: QuestionReference) -> QuestionReferenceResponse:
    return QuestionReferenceResponse(
        id=ref.id,
        category_id=ref.category_id,
        category_name=ref.category.name if ref.category else None,
        batch_id=ref.batch_id,
        question_text=ref.question_text,
        intent=ref.intent,
        keywords=ref.keywords,
        priority=ref.priority or 5,
        source_file=ref.source_file,
        created_by=ref.created_by,
        is_active=bool(ref.is_active),
        created_at=ref.created_at,
        updated_at=ref.updated_at,
    )


@router.get("/categories", response_model=List[QuestionCategoryResponse])
def list_categories(
    include_inactive: bool = True,
    current_employee: Employee = Depends(require_admin),
    db: Session = Depends(get_db),
):
    question_service.ensure_default_categories(db)
    query = db.query(QuestionCategory)
    if not include_inactive:
        query = query.filter(QuestionCategory.is_active == True)
    cats = query.order_by(QuestionCategory.is_default.desc(), QuestionCategory.name.asc()).all()
    return [_category_to_response(db, c) for c in cats]


@router.post("/categories", response_model=QuestionCategoryResponse)
def create_category(
    payload: QuestionCategoryCreate,
    current_employee: Employee = Depends(require_admin),
    db: Session = Depends(get_db),
):
    clean_name = " ".join(payload.name.strip().split())
    slug = slugify_category(clean_name)
    existing = (
        db.query(QuestionCategory)
        .filter((func.lower(QuestionCategory.name) == clean_name.lower()) | (QuestionCategory.slug == slug))
        .first()
    )
    if existing:
        raise HTTPException(status_code=400, detail="A question category with that name already exists")

    cat = QuestionCategory(
        name=clean_name,
        slug=slug,
        description=payload.description.strip() if payload.description else None,
        is_active=payload.is_active,
        is_default=False,
        created_by=current_employee.id,
    )
    db.add(cat)
    db.add(AuditLog(employee_id=current_employee.id, action="CREATE_QUESTION_CATEGORY", resource=cat.slug))
    db.commit()
    db.refresh(cat)
    return _category_to_response(db, cat)


@router.patch("/categories/{category_id}", response_model=QuestionCategoryResponse)
def update_category(
    category_id: int,
    payload: QuestionCategoryUpdate,
    current_employee: Employee = Depends(require_admin),
    db: Session = Depends(get_db),
):
    cat = db.query(QuestionCategory).filter(QuestionCategory.id == category_id).first()
    if not cat:
        raise HTTPException(status_code=404, detail="Question category not found")

    if payload.name is not None:
        clean_name = " ".join(payload.name.strip().split())
        new_slug = slugify_category(clean_name)
        dup = (
            db.query(QuestionCategory)
            .filter(
                QuestionCategory.id != category_id,
                (func.lower(QuestionCategory.name) == clean_name.lower()) | (QuestionCategory.slug == new_slug),
            )
            .first()
        )
        if dup:
            raise HTTPException(status_code=400, detail="Another category with that name already exists")
        cat.name = clean_name
        cat.slug = new_slug
    if payload.description is not None:
        cat.description = payload.description.strip() or None
    if payload.is_active is not None:
        cat.is_active = payload.is_active

    db.add(AuditLog(employee_id=current_employee.id, action="UPDATE_QUESTION_CATEGORY", resource=cat.slug))
    db.commit()
    db.refresh(cat)
    return _category_to_response(db, cat)


@router.delete("/categories/{category_id}")
def delete_category(
    category_id: int,
    current_employee: Employee = Depends(require_admin),
    db: Session = Depends(get_db),
):
    cat = db.query(QuestionCategory).filter(QuestionCategory.id == category_id).first()
    if not cat:
        raise HTTPException(status_code=404, detail="Question category not found")
    name = cat.name
    db.delete(cat)
    db.add(AuditLog(employee_id=current_employee.id, action="DELETE_QUESTION_CATEGORY", resource=name))
    db.commit()
    return {"message": f"Category '{name}' removed"}


@router.get("/references", response_model=List[QuestionReferenceResponse])
def list_references(
    category_id: Optional[int] = None,
    is_active: Optional[bool] = None,
    search: Optional[str] = None,
    current_employee: Employee = Depends(require_admin),
    db: Session = Depends(get_db),
):
    question_service.ensure_default_categories(db)
    query = db.query(QuestionReference)
    if category_id is not None:
        query = query.filter(QuestionReference.category_id == category_id)
    if is_active is not None:
        query = query.filter(QuestionReference.is_active == is_active)
    if search and search.strip():
        term = f"%{search.strip()}%"
        query = query.filter(
            (QuestionReference.question_text.ilike(term))
            | (QuestionReference.intent.ilike(term))
            | (QuestionReference.keywords.ilike(term))
        )
    rows = query.order_by(QuestionReference.priority.desc(), QuestionReference.id.desc()).all()
    return [_reference_to_response(r) for r in rows]


@router.post("/references", response_model=QuestionReferenceResponse)
def create_reference(
    payload: QuestionReferenceCreate,
    current_employee: Employee = Depends(require_admin),
    db: Session = Depends(get_db),
):
    cat = db.query(QuestionCategory).filter(QuestionCategory.id == payload.category_id).first()
    if not cat:
        raise HTTPException(status_code=404, detail="Selected question category not found")

    cleaned, err = validate_question_candidate(payload.question_text)
    if err or not cleaned:
        raise HTTPException(status_code=400, detail=err or "Invalid question text")

    h = question_hash(cat.id, cleaned)
    existing = (
        db.query(QuestionReference)
        .filter(QuestionReference.category_id == cat.id, QuestionReference.normalized_hash == h)
        .first()
    )
    if existing:
        raise HTTPException(status_code=400, detail="This question reference already exists in the selected category")

    intent_val, kw_val = extract_intent_and_keywords(
        cleaned,
        category_name=cat.name,
        explicit_intent=payload.intent,
        explicit_keywords=payload.keywords,
    )

    batch = QuestionUploadBatch(
        category_id=cat.id,
        uploaded_by_employee_id=current_employee.id,
        file_name="manual_entry",
        file_format="manual",
        total_rows=1,
        inserted_count=1,
        duplicate_count=0,
        invalid_count=0,
        status="completed",
    )
    db.add(batch)
    db.flush()

    ref = QuestionReference(
        category_id=cat.id,
        batch_id=batch.id,
        question_text=cleaned,
        intent=intent_val,
        keywords=kw_val,
        priority=payload.priority,
        normalized_hash=h,
        source_file="manual_entry",
        created_by=current_employee.id,
        is_active=payload.is_active,
    )
    db.add(ref)
    db.add(AuditLog(employee_id=current_employee.id, action="CREATE_QUESTION_REFERENCE", resource=cat.slug))
    db.commit()
    db.refresh(ref)
    return _reference_to_response(ref)


@router.patch("/references/{ref_id}", response_model=QuestionReferenceResponse)
def update_reference(
    ref_id: int,
    payload: QuestionReferenceUpdate,
    current_employee: Employee = Depends(require_admin),
    db: Session = Depends(get_db),
):
    ref = db.query(QuestionReference).filter(QuestionReference.id == ref_id).first()
    if not ref:
        raise HTTPException(status_code=404, detail="Question reference not found")

    target_cat_id = payload.category_id if payload.category_id is not None else ref.category_id
    target_cat = db.query(QuestionCategory).filter(QuestionCategory.id == target_cat_id).first()
    if not target_cat:
        raise HTTPException(status_code=404, detail="Target category not found")

    next_text = ref.question_text
    if payload.question_text is not None:
        cleaned, err = validate_question_candidate(payload.question_text)
        if err or not cleaned:
            raise HTTPException(status_code=400, detail=err or "Invalid question text")
        next_text = cleaned

    next_hash = question_hash(target_cat_id, next_text)
    dup = (
        db.query(QuestionReference)
        .filter(
            QuestionReference.id != ref_id,
            QuestionReference.category_id == target_cat_id,
            QuestionReference.normalized_hash == next_hash,
        )
        .first()
    )
    if dup:
        raise HTTPException(status_code=400, detail="Duplicate question exists in target category")

    ref.category_id = target_cat_id
    ref.question_text = next_text
    ref.normalized_hash = next_hash

    if payload.intent is not None or payload.keywords is not None or payload.question_text is not None:
        intent_val, kw_val = extract_intent_and_keywords(
            next_text,
            category_name=target_cat.name,
            explicit_intent=payload.intent if payload.intent is not None else ref.intent,
            explicit_keywords=payload.keywords if payload.keywords is not None else ref.keywords,
        )
        ref.intent = intent_val
        ref.keywords = kw_val

    if payload.priority is not None:
        ref.priority = payload.priority
    if payload.is_active is not None:
        ref.is_active = payload.is_active

    db.add(AuditLog(employee_id=current_employee.id, action="UPDATE_QUESTION_REFERENCE", resource=f"ref_{ref_id}"))
    db.commit()
    db.refresh(ref)
    return _reference_to_response(ref)


@router.delete("/references/{ref_id}")
def delete_reference(
    ref_id: int,
    current_employee: Employee = Depends(require_admin),
    db: Session = Depends(get_db),
):
    ref = db.query(QuestionReference).filter(QuestionReference.id == ref_id).first()
    if not ref:
        raise HTTPException(status_code=404, detail="Question reference not found")
    db.delete(ref)
    db.add(AuditLog(employee_id=current_employee.id, action="DELETE_QUESTION_REFERENCE", resource=f"ref_{ref_id}"))
    db.commit()
    return {"message": "Question reference deleted"}


@router.post("/upload/preview", response_model=QuestionUploadPreviewResponse)
async def preview_question_upload(
    category_id: int = Form(...),
    file: UploadFile = File(...),
    current_employee: Employee = Depends(require_admin),
    db: Session = Depends(get_db),
):
    cat = db.query(QuestionCategory).filter(QuestionCategory.id == category_id).first()
    if not cat:
        raise HTTPException(status_code=404, detail="Selected question category not found")

    raw_bytes = await file.read()
    existing_hashes = {
        row[0]
        for row in db.query(QuestionReference.normalized_hash)
        .filter(QuestionReference.category_id == cat.id)
        .all()
    }
    try:
        parsed = parse_and_validate_upload(
            file.filename or "",
            raw_bytes,
            cat.id,
            existing_hashes,
            category_name=cat.name,
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc

    return QuestionUploadPreviewResponse(
        file_name=parsed["file_name"],
        file_format=parsed["file_format"],
        category_id=cat.id,
        category_name=cat.name,
        total_rows=parsed["total_rows"],
        valid_count=len(parsed["valid_items"]),
        duplicate_count=len(parsed["duplicates"]),
        invalid_count=len(parsed["invalid_rows"]),
        valid_items=[
            {
                "row": item["row"],
                "question_text": item["question_text"],
                "intent": item["intent"],
                "keywords": item["keywords"],
                "priority": item["priority"],
                "detected_category": item["detected_category"],
            }
            for item in parsed["valid_items"]
        ],
        duplicates=parsed["duplicates"],
        invalid_rows=parsed["invalid_rows"],
    )


@router.post("/upload", response_model=QuestionUploadBatchResponse)
async def upload_questions_file(
    category_id: int = Form(...),
    file: UploadFile = File(...),
    current_employee: Employee = Depends(require_admin),
    db: Session = Depends(get_db),
):
    cat = db.query(QuestionCategory).filter(QuestionCategory.id == category_id).first()
    if not cat:
        raise HTTPException(status_code=404, detail="Selected question category not found")

    raw_bytes = await file.read()
    existing_hashes = {
        row[0]
        for row in db.query(QuestionReference.normalized_hash)
        .filter(QuestionReference.category_id == cat.id)
        .all()
    }
    try:
        parsed = parse_and_validate_upload(
            file.filename or "",
            raw_bytes,
            cat.id,
            existing_hashes,
            category_name=cat.name,
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc

    inserted = len(parsed["valid_items"])
    dups = len(parsed["duplicates"])
    invalid = len(parsed["invalid_rows"])
    batch_status = "completed" if inserted > 0 and invalid == 0 else ("partial" if inserted > 0 else "failed")

    batch = QuestionUploadBatch(
        category_id=cat.id,
        uploaded_by_employee_id=current_employee.id,
        file_name=parsed["file_name"],
        file_format=parsed["file_format"],
        total_rows=parsed["total_rows"],
        inserted_count=inserted,
        duplicate_count=dups,
        invalid_count=invalid,
        status=batch_status,
    )
    db.add(batch)
    db.flush()

    for item in parsed["valid_items"]:
        db.add(
            QuestionReference(
                category_id=cat.id,
                batch_id=batch.id,
                question_text=item["question_text"],
                intent=item["intent"],
                keywords=item["keywords"],
                priority=item["priority"],
                normalized_hash=item["normalized_hash"],
                source_file=parsed["file_name"],
                created_by=current_employee.id,
                is_active=True,
            )
        )

    db.add(
        AuditLog(
            employee_id=current_employee.id,
            action="UPLOAD_QUESTION_BATCH",
            resource=f"{cat.slug}:{parsed['file_name']}",
        )
    )
    db.commit()
    db.refresh(batch)
    return QuestionUploadBatchResponse(
        id=batch.id,
        category_id=batch.category_id,
        category_name=cat.name,
        file_name=batch.file_name,
        file_format=batch.file_format,
        total_rows=batch.total_rows,
        inserted_count=batch.inserted_count,
        duplicate_count=batch.duplicate_count,
        invalid_count=batch.invalid_count,
        status=batch.status,
        created_at=batch.created_at,
    )


@router.get("/upload/batches", response_model=List[QuestionUploadBatchResponse])
def list_upload_batches(
    limit: int = 30,
    current_employee: Employee = Depends(require_admin),
    db: Session = Depends(get_db),
):
    batches = (
        db.query(QuestionUploadBatch)
        .order_by(QuestionUploadBatch.created_at.desc(), QuestionUploadBatch.id.desc())
        .limit(limit)
        .all()
    )
    return [
        QuestionUploadBatchResponse(
            id=b.id,
            category_id=b.category_id,
            category_name=b.category.name if b.category else "Removed Category",
            file_name=b.file_name,
            file_format=b.file_format,
            total_rows=b.total_rows,
            inserted_count=b.inserted_count,
            duplicate_count=b.duplicate_count,
            invalid_count=b.invalid_count,
            status=b.status,
            created_at=b.created_at,
        )
        for b in batches
    ]


@router.post("/preview-generate")
async def preview_contextual_generation(
    payload: QuestionGeneratePreviewRequest,
    current_employee: Employee = Depends(require_admin),
    db: Session = Depends(get_db),
):
    """Tests AI indirect contextual question generation without exposing raw HR reference text verbatim."""
    profile = companion_service.get_or_create_profile(db, current_employee)
    override = None
    if payload.sample_message:
        override = {
            "message_highlights": [payload.sample_message.strip()],
            "dominant_emotion": payload.detected_emotion or "neutral",
        }
    suggestion = await question_service.get_contextual_suggestion_async(
        db=db,
        employee_id=current_employee.id,
        profile=profile,
        user_message=payload.sample_message,
        bypass_rules=True,
        requested_category_id=payload.category_id,
        requested_reference_id=payload.reference_id,
        persist_generated=False,
        employee_obj=current_employee,
        custom_ctx_override=override,
    )
    if not suggestion:
        raise HTTPException(
            status_code=404,
            detail="No active question references found in the selected active category",
        )
    return suggestion


@router.get("/analytics", response_model=QuestionAnalyticsResponse)
def get_question_analytics(
    current_employee: Employee = Depends(require_admin),
    db: Session = Depends(get_db),
):
    """
    Privacy-preserving HR analytics across question categories & engagement trends.
    Enforces k-anonymity minimum distinct employee thresholds and excludes private transcripts.
    """
    question_service.ensure_default_categories(db)
    min_group = settings.HR_MIN_AGGREGATION_THRESHOLD

    cats = db.query(QuestionCategory).order_by(QuestionCategory.name.asc()).all()
    all_refs = db.query(QuestionReference).all()
    all_gen = db.query(GeneratedQuestion).all()
    all_interactions = db.query(QuestionInteraction).all()

    cat_items: List[QuestionCategoryEngagementItem] = []
    for c in cats:
        c_refs = [r for r in all_refs if r.category_id == c.id]
        c_gen = [g for g in all_gen if g.category_id == c.id]
        c_int = [i for i in all_interactions if i.category_id == c.id]
        distinct_emps = {i.employee_id for i in c_int}

        answered = sum(1 for i in c_int if i.status == "answered")
        skipped = sum(1 for i in c_int if i.status in ("skipped", "dismissed", "snoozed"))
        total_int = len(c_int)

        if 0 < len(distinct_emps) < min_group:
            cat_items.append(
                QuestionCategoryEngagementItem(
                    category_id=c.id,
                    category_name=c.name,
                    is_active=bool(c.is_active),
                    reference_count=len(c_refs),
                    active_reference_count=sum(1 for r in c_refs if r.is_active),
                    generated_count=len(c_gen),
                    answered_count=0,
                    skipped_count=0,
                    suppressed_for_privacy=True,
                )
            )
        else:
            cat_items.append(
                QuestionCategoryEngagementItem(
                    category_id=c.id,
                    category_name=c.name,
                    is_active=bool(c.is_active),
                    reference_count=len(c_refs),
                    active_reference_count=sum(1 for r in c_refs if r.is_active),
                    generated_count=len(c_gen),
                    answered_count=answered,
                    skipped_count=skipped,
                    completion_rate=round(answered / total_int, 3) if total_int > 0 else 0.0,
                    skip_rate=round(skipped / total_int, 3) if total_int > 0 else 0.0,
                    suppressed_for_privacy=False,
                )
            )

    total_answered = sum(1 for i in all_interactions if i.status == "answered")
    total_skipped = sum(1 for i in all_interactions if i.status in ("skipped", "dismissed", "snoozed"))
    total_int_all = len(all_interactions)

    return QuestionAnalyticsResponse(
        total_categories=len(cats),
        active_categories=sum(1 for c in cats if c.is_active),
        total_references=len(all_refs),
        active_references=sum(1 for r in all_refs if r.is_active),
        total_generated_questions=len(all_gen),
        total_interactions=total_int_all,
        overall_completion_rate=round(total_answered / total_int_all, 3) if total_int_all > 0 else 0.0,
        overall_skip_rate=round(total_skipped / total_int_all, 3) if total_int_all > 0 else 0.0,
        privacy_note=(
            f"Aggregated engagement insights only (minimum k-anonymity threshold: {min_group} employees per category). "
            "Individual transcripts and answers are excluded and never used for performance or disciplinary decisions."
        ),
        categories=cat_items,
    )


@router.get("/next")
async def get_next_contextual_question(
    current_employee: Employee = Depends(get_current_employee),
    db: Session = Depends(get_db),
):
    profile = companion_service.get_or_create_profile(db, current_employee)
    suggestion = await question_service.get_contextual_suggestion_async(
        db=db,
        employee_id=current_employee.id,
        profile=profile,
        employee_obj=current_employee,
    )
    return {
        "consent_enabled": bool(profile.consent_questions),
        "quiet_hours_active": question_service.is_quiet_hours(profile),
        "suggestion": suggestion,
    }


@router.post("/respond")
async def record_question_response(
    payload: QuestionRespondRequest,
    current_employee: Employee = Depends(get_current_employee),
    db: Session = Depends(get_db),
):
    profile = companion_service.get_or_create_profile(db, current_employee)
    stored_answer = payload.answer_text if profile.consent_questions else None
    stored_text = payload.question_text if profile.consent_questions else "[Redacted per employee consent preference]"

    followup_text, provider_used, model_used = await question_service.process_interaction_and_followup(
        db=db,
        employee=current_employee,
        profile=profile,
        question_asked=payload.question_text,
        answer_text=payload.answer_text,
        trigger_context=payload.trigger_context,
        status=payload.status,
        api_key=payload.api_key,
    )

    row = QuestionInteraction(
        employee_id=current_employee.id,
        category_id=payload.category_id,
        question_reference_id=payload.question_reference_id,
        generated_question_id=payload.generated_question_id,
        question_key=payload.question_key,
        question_text=stored_text,
        generated_question=stored_text,
        generation_source=payload.generation_source or "ai",
        model_provider=payload.model_provider or provider_used,
        model_name=payload.model_name or model_used,
        trigger_context=payload.trigger_context,
        status=payload.status,
        response_status=payload.status,
        answer_text=stored_answer,
        followup_generated=followup_text if profile.consent_questions else None,
    )
    current_employee.last_activity = datetime.utcnow()
    db.add(row)
    db.commit()
    db.refresh(row)
    return {
        "id": row.id,
        "status": row.status,
        "category_id": row.category_id,
        "generated_question_id": row.generated_question_id,
        "followup_reply": followup_text,
        "model_provider": provider_used,
        "model_name": model_used,
        "consent_stored": bool(profile.consent_questions),
    }


@router.get("/history")
def get_question_history(
    limit: int = 30,
    current_employee: Employee = Depends(get_current_employee),
    db: Session = Depends(get_db),
):
    rows = (
        db.query(QuestionInteraction)
        .filter(QuestionInteraction.employee_id == current_employee.id)
        .order_by(QuestionInteraction.created_at.desc())
        .limit(limit)
        .all()
    )
    return [
        {
            "id": r.id,
            "category_id": r.category_id,
            "question_reference_id": r.question_reference_id,
            "generated_question_id": r.generated_question_id,
            "question_key": r.question_key,
            "question_text": r.question_text,
            "generated_question": r.generated_question or r.question_text,
            "generation_source": r.generation_source,
            "model_provider": r.model_provider,
            "model_name": r.model_name,
            "followup_generated": r.followup_generated,
            "trigger_context": r.trigger_context,
            "status": r.status,
            "response_status": r.response_status or r.status,
            "answer_text": r.answer_text,
            "created_at": r.created_at,
        }
        for r in rows
    ]
