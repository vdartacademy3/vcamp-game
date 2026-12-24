import json
from datetime import datetime, timedelta
from typing import Any, Dict, List, Optional
from sqlalchemy.orm import Session
from ..models.companion import CompanionProfile
from ..models.conversation import Message, UserMemory
from ..models.question import EmployeeConversationContext, GeneratedQuestion
from ..models.sentiment import QuestionInteraction, SentimentPrediction
from ..models.user import Employee
from .question_similarity import extract_content_tokens


def _parse_json_list(raw: Optional[str]) -> List[str]:
    if not raw:
        return []
    try:
        parsed = json.loads(raw)
        if isinstance(parsed, list):
            return [str(x) for x in parsed if x]
    except Exception:
        pass
    return []


def build_employee_context(
    db: Session,
    employee: Employee,
    profile: Optional[CompanionProfile],
    current_message: Optional[str] = None,
) -> Dict[str, Any]:
    """
    Retrieves isolated, authorized conversational context strictly scoped to `employee.id`.
    Never sends raw bulk chat history and never mixes records across employees.
    """
    retention_days = max(1, (profile.retention_days if profile and profile.retention_days else 90))
    cutoff = datetime.utcnow() - timedelta(days=retention_days)

    recent_sentiments = (
        db.query(SentimentPrediction)
        .filter(
            SentimentPrediction.employee_id == employee.id,
            SentimentPrediction.is_deleted == False,
            SentimentPrediction.created_at >= cutoff,
        )
        .order_by(SentimentPrediction.created_at.desc())
        .limit(6)
        .all()
    )

    recent_user_msgs = (
        db.query(Message)
        .filter(
            Message.employee_id == employee.id,
            Message.sender == "user",
            Message.created_at >= cutoff,
        )
        .order_by(Message.created_at.desc())
        .limit(6)
        .all()
    )

    recent_answers = (
        db.query(QuestionInteraction)
        .filter(
            QuestionInteraction.employee_id == employee.id,
            QuestionInteraction.status == "answered",
            QuestionInteraction.answer_text.isnot(None),
            QuestionInteraction.created_at >= cutoff,
        )
        .order_by(QuestionInteraction.created_at.desc())
        .limit(4)
        .all()
    )

    prev_generated = (
        db.query(GeneratedQuestion)
        .filter(GeneratedQuestion.employee_id == employee.id)
        .order_by(GeneratedQuestion.created_at.desc())
        .limit(20)
        .all()
    )
    previous_asked_texts = [g.generated_text for g in prev_generated if g.generated_text]

    memories: List[str] = []
    if profile and profile.consent_memory:
        mem_rows = (
            db.query(UserMemory)
            .filter(UserMemory.employee_id == employee.id)
            .order_by(UserMemory.created_at.desc())
            .limit(6)
            .all()
        )
        memories = [f"{m.memory_key}: {m.memory_value}" for m in mem_rows]

    ctx_row = (
        db.query(EmployeeConversationContext)
        .filter(EmployeeConversationContext.employee_id == employee.id)
        .first()
    )

    message_highlights: List[str] = []
    if current_message and current_message.strip():
        message_highlights.append(current_message.strip()[:220])
    for m in recent_user_msgs:
        txt = (m.text or "").strip()
        if txt and txt[:220] not in message_highlights:
            message_highlights.append(txt[:220])

    # Include recent sentiment-logged message cues if no chat messages exist yet
    for s in recent_sentiments:
        txt = (s.message_text or "").strip()
        if txt and txt[:220] not in message_highlights and len(message_highlights) < 6:
            message_highlights.append(txt[:220])

    answer_highlights = [
        {
            "category": a.trigger_context,
            "question": a.generated_question or a.question_text,
            "answer": a.answer_text[:180],
        }
        for a in recent_answers
        if a.answer_text
    ]

    topic_tokens: set[str] = set()
    for text_item in message_highlights:
        topic_tokens |= extract_content_tokens(text_item)
    for ans in answer_highlights:
        topic_tokens |= extract_content_tokens(ans["answer"])

    emotions = [s.primary_emotion for s in recent_sentiments if s.primary_emotion]
    contexts = [s.context_category or "general" for s in recent_sentiments]
    dominant_emotion = max(set(emotions), key=emotions.count) if emotions else "neutral"
    dominant_context = max(set(contexts), key=contexts.count) if contexts else "general"
    avg_confidence = (
        sum(s.confidence or 0.0 for s in recent_sentiments) / len(recent_sentiments)
        if recent_sentiments
        else 0.85
    )

    return {
        "employee_id": employee.id,
        "first_name": (employee.full_name or "").split()[0] if employee.full_name else "there",
        "team": employee.team,
        "project": employee.project,
        "nickname": (profile.companion_name if profile and profile.companion_name else "VCamp"),
        "language": (recent_sentiments[0].detected_language if recent_sentiments else None)
        or (profile.active_language if profile and profile.active_language != "auto" else "en"),
        "dominant_emotion": dominant_emotion,
        "dominant_context": dominant_context,
        "avg_confidence": avg_confidence,
        "message_highlights": message_highlights[:5],
        "answer_highlights": answer_highlights[:3],
        "memories": memories,
        "topic_tokens": topic_tokens,
        "context_summary": ctx_row.context_summary if ctx_row else None,
        "saved_topics": _parse_json_list(ctx_row.relevant_topics if ctx_row else None),
        "previous_asked_texts": previous_asked_texts,
    }


def update_employee_context_after_interaction(
    db: Session,
    employee: Employee,
    profile: Optional[CompanionProfile],
    topic_slug: str,
    generated_question: Optional[str] = None,
    answer_text: Optional[str] = None,
    status: str = "answered",
) -> None:
    """Updates persistent per-employee AI conversation context safely after a question interaction."""
    ctx_row = (
        db.query(EmployeeConversationContext)
        .filter(EmployeeConversationContext.employee_id == employee.id)
        .first()
    )
    if not ctx_row:
        ctx_row = EmployeeConversationContext(
            employee_id=employee.id,
            context_summary="",
            relevant_topics="[]",
            recent_signals="[]",
            interaction_count=0,
        )
        db.add(ctx_row)
        db.flush()

    topics = _parse_json_list(ctx_row.relevant_topics)
    if topic_slug and topic_slug not in topics:
        topics.insert(0, topic_slug)
    ctx_row.relevant_topics = json.dumps(topics[:10])

    signals = _parse_json_list(ctx_row.recent_signals)
    if status == "answered" and answer_text and profile and profile.consent_questions:
        snippet = " ".join(answer_text.strip().split())[:140]
        signals.insert(0, f"[{topic_slug}] {snippet}")
        ctx_row.context_summary = (
            f"Recent {topic_slug.replace('_', ' ')} update: \"{snippet}\""
        )
    elif status in ("skipped", "snoozed", "dismissed"):
        signals.insert(0, f"[{topic_slug}] employee chose {status}")

    ctx_row.recent_signals = json.dumps(signals[:8])
    ctx_row.interaction_count = (ctx_row.interaction_count or 0) + 1
    ctx_row.updated_at = datetime.utcnow()
    db.commit()
