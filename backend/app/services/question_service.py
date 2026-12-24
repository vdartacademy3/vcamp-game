import hashlib
from datetime import datetime, timedelta
from typing import Dict, List, Optional, Tuple
from sqlalchemy.orm import Session
from ..models.companion import CompanionProfile
from ..models.question import GeneratedQuestion, QuestionCategory, QuestionReference
from ..models.sentiment import QuestionInteraction, SentimentPrediction
from ..models.user import Employee
from .employee_context import build_employee_context, update_employee_context_after_interaction
from .question_file_parser import extract_intent_and_keywords, question_hash, slugify_category
from .question_generator import generate_followup_for_answer, generate_personalized_question
from .question_similarity import (
    extract_content_tokens,
    is_too_similar_to_reference as _is_too_similar_to_reference,
)

DEFAULT_CATEGORIES = [
    {
        "name": "Workload",
        "slug": "workload",
        "description": "Task volume, deadline pressure, capacity balance, and daily pacing.",
        "samples": [
            ("Are you experiencing too much workload?", "Assess whether current task volume and deadlines feel sustainable.", "workload, deadlines, tasks, pace", 8),
            ("Do your current deadlines feel realistic and sustainable?", "Check whether sprint timelines give enough margin.", "deadlines, schedule, margin", 7),
        ],
    },
    {
        "name": "Work Environment",
        "slug": "work_environment",
        "description": "Workspace comfort, tools, distractions, and ability to focus.",
        "samples": [
            ("Do you have the tools and quiet space needed to focus effectively today?", "Discover tooling or workspace blockers affecting focus.", "workspace, tools, focus, setup", 6),
        ],
    },
    {
        "name": "Team Collaboration",
        "slug": "team_collaboration",
        "description": "Team communication, cross-team alignment, peer support, and coordination.",
        "samples": [
            ("How would you describe your recent collaboration with your team?", "Explore peer alignment, handoffs, and support.", "team, collaboration, handoffs, support", 7),
        ],
    },
    {
        "name": "Work-Life Balance",
        "slug": "work_life_balance",
        "description": "Healthy boundaries, breaks, recovery, and sustainable schedules.",
        "samples": [
            ("Are you able to unplug and recharge cleanly after your workday?", "Check rest boundaries and off-work recovery.", "balance, breaks, recharge, hours", 7),
        ],
    },
    {
        "name": "Motivation",
        "slug": "motivation",
        "description": "Sense of purpose, clarity on priorities, drive, and momentum.",
        "samples": [
            ("What factors influence your motivation at work right now?", "Understand what energizes or slows down daily momentum.", "motivation, energy, drive, momentum", 6),
        ],
    },
    {
        "name": "Job Satisfaction",
        "slug": "job_satisfaction",
        "description": "Fulfillment, recognition, meaningful contributions, and role fit.",
        "samples": [
            ("Do you feel satisfied with the impact of your recent work?", "Gauge sense of accomplishment and role fulfillment.", "satisfaction, impact, rewarding, recognition", 6),
        ],
    },
    {
        "name": "Learning and Development",
        "slug": "learning_and_development",
        "description": "Skill building, mentorship, curiosity, and technical training.",
        "samples": [
            ("Are there new skills or growth areas you want more time to explore?", "Identify learning interests and skill-building needs.", "learning, skills, training, curiosity", 5),
        ],
    },
    {
        "name": "Career Growth",
        "slug": "career_growth",
        "description": "Longer-term career trajectory, stretch goals, and mentoring.",
        "samples": [
            ("Do your current projects support your longer-term career direction?", "Understand alignment between current responsibilities and career aspirations.", "career, growth, trajectory, mentoring", 5),
        ],
    },
    {
        "name": "Communication",
        "slug": "communication",
        "description": "Clarity of updates, stakeholder expectations, and open feedback.",
        "samples": [
            ("Are project updates and expectations communicated clearly across your team?", "Check clarity and transparency in workplace communication.", "communication, clarity, updates, feedback", 6),
        ],
    },
    {
        "name": "Workplace Challenges",
        "slug": "workplace_challenges",
        "description": "Recurring blockers, process bottlenecks, or daily workflow friction.",
        "samples": [
            ("What subtle workflow bottlenecks are slowing down your progress?", "Surface practical obstacles or process friction.", "challenges, bottlenecks, blockers, friction", 7),
        ],
    },
    {
        "name": "General Wellbeing",
        "slug": "general_wellbeing",
        "description": "Everyday energy, comfort, and supportive check-ins.",
        "samples": [
            ("How are you feeling overall across your work week so far?", "Provide a warm, low-pressure overall wellbeing check-in.", "wellbeing, energy, mood, comfort", 6),
        ],
    },
]

CONTEXT_TO_SLUGS: Dict[str, List[str]] = {
    "workload": ["workload", "work_life_balance", "workplace_challenges"],
    "stress": ["workload", "work_life_balance", "general_wellbeing"],
    "frustration": ["workplace_challenges", "work_environment", "communication", "team_collaboration"],
    "anxiety": ["general_wellbeing", "work_life_balance", "communication"],
    "sadness": ["general_wellbeing", "work_life_balance", "motivation"],
    "motivation": ["motivation", "job_satisfaction", "career_growth"],
    "confusion": ["communication", "learning_and_development", "team_collaboration"],
    "positive": ["job_satisfaction", "career_growth", "motivation", "learning_and_development"],
    "general": ["general_wellbeing", "team_collaboration", "communication", "workload"],
}

EMOTION_TO_SLUGS: Dict[str, List[str]] = {
    "stressed": ["workload", "work_life_balance", "general_wellbeing"],
    "tired": ["work_life_balance", "general_wellbeing", "workload"],
    "frustrated": ["workplace_challenges", "work_environment", "communication"],
    "angry": ["workplace_challenges", "communication", "team_collaboration"],
    "anxious": ["general_wellbeing", "workload", "work_life_balance"],
    "sad": ["general_wellbeing", "motivation"],
    "disappointed": ["job_satisfaction", "motivation", "career_growth"],
    "confused": ["communication", "learning_and_development", "team_collaboration"],
    "curious": ["learning_and_development", "career_growth"],
    "motivated": ["motivation", "career_growth", "job_satisfaction"],
    "happy": ["job_satisfaction", "team_collaboration", "motivation"],
    "excited": ["job_satisfaction", "career_growth", "learning_and_development"],
    "calm": ["work_life_balance", "general_wellbeing"],
}

QUICK_OPTIONS_BY_SLUG: Dict[str, List[str]] = {
    "workload": ["Deadlines feel heavy", "Busy, but manageable", "Workload feels balanced"],
    "work_environment": ["Too many interruptions", "Tooling friction", "Setup feels great"],
    "team_collaboration": ["Smooth collaboration", "Need clearer handoffs", "Waiting on input"],
    "work_life_balance": ["Taking regular breaks", "Hours feel stretched", "Well balanced today"],
    "motivation": ["Super energized", "Steady focus", "Feeling low on momentum"],
    "job_satisfaction": ["Wrapped a proud win", "Mostly satisfied", "Could use clearer impact"],
    "learning_and_development": ["Exploring something new", "Would love learning time", "Focused on delivery"],
    "career_growth": ["Good growth alignment", "Want more stretch goals", "Unsure right now"],
    "communication": ["Very clear updates", "Some mixed signals", "Would like better syncs"],
    "workplace_challenges": ["Found a bottleneck", "Things running smoothly", "Working through a blocker"],
    "general_wellbeing": ["Feeling positive", "Doing steady", "A bit drained today"],
}


class IntelligentQuestionService:
    """Adaptive AI-powered employee question engine orchestrating isolation, scheduling & follow-ups."""

    COOLDOWN_MINUTES = 120
    DAILY_CAP = 3
    MIN_CONFIDENCE = 0.55

    @staticmethod
    def ensure_default_categories(db: Session) -> None:
        any_refs_exist = db.query(QuestionReference.id).first() is not None

        for spec in DEFAULT_CATEGORIES:
            cat = db.query(QuestionCategory).filter(QuestionCategory.slug == spec["slug"]).first()
            if not cat:
                cat = QuestionCategory(
                    name=spec["name"],
                    slug=spec["slug"],
                    description=spec["description"],
                    is_active=True,
                    is_default=True,
                )
                db.add(cat)
                db.flush()

                if not any_refs_exist or spec["slug"] in ("job_satisfaction", "career_growth", "communication", "workplace_challenges"):
                    for q_text, q_intent, q_kw, q_prio in spec["samples"]:
                        h = question_hash(cat.id, q_text)
                        exists = (
                            db.query(QuestionReference.id)
                            .filter(QuestionReference.category_id == cat.id, QuestionReference.normalized_hash == h)
                            .first()
                        )
                        if not exists:
                            db.add(
                                QuestionReference(
                                    category_id=cat.id,
                                    question_text=q_text,
                                    intent=q_intent,
                                    keywords=q_kw,
                                    priority=q_prio,
                                    normalized_hash=h,
                                    source_file="system_default",
                                    is_active=True,
                                )
                            )
        db.commit()

    @staticmethod
    def is_quiet_hours(profile: Optional[CompanionProfile]) -> bool:
        if not profile or not profile.quiet_hours_enabled:
            return False
        now = datetime.now()
        curr_mins = now.hour * 60 + now.minute
        try:
            sh, sm = [int(x) for x in (profile.quiet_hours_start or "22:00").split(":")]
            eh, em = [int(x) for x in (profile.quiet_hours_end or "08:00").split(":")]
        except ValueError:
            return False
        start_total = sh * 60 + sm
        end_total = eh * 60 + em
        if start_total <= end_total:
            return start_total <= curr_mins < end_total
        return curr_mins >= start_total or curr_mins < end_total

    @classmethod
    def _select_category_and_reference(
        cls,
        db: Session,
        employee_id: int,
        employee_ctx: Dict,
        requested_category_id: Optional[int] = None,
        requested_reference_id: Optional[int] = None,
    ) -> Optional[Tuple[QuestionCategory, QuestionReference]]:
        if requested_reference_id is not None:
            ref = (
                db.query(QuestionReference)
                .join(QuestionCategory, QuestionReference.category_id == QuestionCategory.id)
                .filter(
                    QuestionReference.id == requested_reference_id,
                    QuestionReference.is_active == True,
                    QuestionCategory.is_active == True,
                )
                .first()
            )
            if ref:
                return ref.category, ref

        active_cats = db.query(QuestionCategory).filter(QuestionCategory.is_active == True).all()
        if not active_cats:
            return None

        if requested_category_id is not None:
            active_cats = [c for c in active_cats if c.id == requested_category_id]
            if not active_cats:
                return None

        cat_to_refs: Dict[int, List[QuestionReference]] = {}
        for cat in active_cats:
            refs = (
                db.query(QuestionReference)
                .filter(QuestionReference.category_id == cat.id, QuestionReference.is_active == True)
                .order_by(QuestionReference.priority.desc(), QuestionReference.id.asc())
                .all()
            )
            if refs:
                cat_to_refs[cat.id] = refs

        candidate_cats = [c for c in active_cats if c.id in cat_to_refs]
        if not candidate_cats:
            return None

        cutoff_ref = datetime.utcnow() - timedelta(days=7)
        recent_interactions = (
            db.query(QuestionInteraction)
            .filter(
                QuestionInteraction.employee_id == employee_id,
                QuestionInteraction.created_at >= cutoff_ref,
            )
            .order_by(QuestionInteraction.created_at.desc())
            .all()
        )
        asked_ref_ids = {i.question_reference_id for i in recent_interactions if i.question_reference_id}
        recent_cat_ids = {
            i.category_id
            for i in recent_interactions
            if i.category_id and (datetime.utcnow() - i.created_at) < timedelta(hours=12)
        }

        dominant_context = employee_ctx.get("dominant_context", "general")
        dominant_emotion = employee_ctx.get("dominant_emotion", "neutral")
        corpus_tokens = employee_ctx.get("topic_tokens", set())

        preferred_slugs = list(CONTEXT_TO_SLUGS.get(dominant_context, [])) + list(
            EMOTION_TO_SLUGS.get(dominant_emotion, [])
        )

        def score_category(cat: QuestionCategory) -> float:
            score = 0.0
            slug = (cat.slug or slugify_category(cat.name)).lower()
            if slug in preferred_slugs:
                score += 10.0 - preferred_slugs.index(slug) * 1.4
            cat_tokens = extract_content_tokens(f"{cat.name} {cat.description or ''}")
            max_prio = max(r.priority or 5 for r in cat_to_refs[cat.id])
            for r in cat_to_refs[cat.id]:
                cat_tokens |= extract_content_tokens(f"{r.question_text} {r.intent or ''} {r.keywords or ''}")
            score += len(corpus_tokens & cat_tokens) * 3.5
            score += max_prio * 0.35
            if cat.id in recent_cat_ids and len(candidate_cats) > 1:
                score -= 6.5
            unasked_refs = [r for r in cat_to_refs[cat.id] if r.id not in asked_ref_ids]
            if not unasked_refs:
                score -= 4.5
            return score

        ranked_cats = sorted(candidate_cats, key=score_category, reverse=True)
        chosen_cat = ranked_cats[0]
        refs = cat_to_refs[chosen_cat.id]
        unasked = [r for r in refs if r.id not in asked_ref_ids]

        def score_ref(ref: QuestionReference) -> float:
            ref_tokens = extract_content_tokens(f"{ref.question_text} {ref.intent or ''} {ref.keywords or ''}")
            return float((ref.priority or 5) * 2 + len(corpus_tokens & ref_tokens) * 3)

        pool = sorted(unasked or refs, key=score_ref, reverse=True)
        return chosen_cat, pool[0]

    @classmethod
    def _passes_scheduler_rules(
        cls,
        db: Session,
        employee_id: int,
        profile: Optional[CompanionProfile],
    ) -> Optional[List[SentimentPrediction]]:
        if profile and not profile.consent_questions:
            return None
        if cls.is_quiet_hours(profile):
            return None

        now = datetime.utcnow()
        today_start = now.replace(hour=0, minute=0, second=0, microsecond=0)
        today_count = (
            db.query(QuestionInteraction)
            .filter(
                QuestionInteraction.employee_id == employee_id,
                QuestionInteraction.created_at >= today_start,
            )
            .count()
        )
        if today_count >= cls.DAILY_CAP:
            return None

        last_q = (
            db.query(QuestionInteraction)
            .filter(QuestionInteraction.employee_id == employee_id)
            .order_by(QuestionInteraction.created_at.desc())
            .first()
        )
        if last_q and (now - last_q.created_at) < timedelta(minutes=cls.COOLDOWN_MINUTES):
            return None

        recent = (
            db.query(SentimentPrediction)
            .filter(
                SentimentPrediction.employee_id == employee_id,
                SentimentPrediction.is_deleted == False,
            )
            .order_by(SentimentPrediction.created_at.desc())
            .limit(5)
            .all()
        )
        if len(recent) < 2:
            return None

        avg_conf = sum(r.confidence or 0.0 for r in recent) / len(recent)
        uncertain_ratio = sum(1 for r in recent if r.is_uncertain) / len(recent)
        if avg_conf < cls.MIN_CONFIDENCE or uncertain_ratio > 0.6:
            return None

        return recent

    @classmethod
    async def get_contextual_suggestion_async(
        cls,
        db: Session,
        employee_id: int,
        profile: Optional[CompanionProfile],
        user_message: Optional[str] = None,
        api_key: Optional[str] = None,
        bypass_rules: bool = False,
        requested_category_id: Optional[int] = None,
        requested_reference_id: Optional[int] = None,
        persist_generated: bool = True,
        employee_obj: Optional[Employee] = None,
        custom_ctx_override: Optional[Dict] = None,
    ) -> Optional[Dict]:
        cls.ensure_default_categories(db)

        if not bypass_rules:
            recent = cls._passes_scheduler_rules(db, employee_id, profile)
            if not recent:
                return None

        emp = employee_obj or db.query(Employee).filter(Employee.id == employee_id).first()
        if not emp:
            return None

        emp_ctx = build_employee_context(db, emp, profile, current_message=user_message)
        if custom_ctx_override:
            emp_ctx.update(custom_ctx_override)

        selection = cls._select_category_and_reference(
            db=db,
            employee_id=emp.id,
            employee_ctx=emp_ctx,
            requested_category_id=requested_category_id,
            requested_reference_id=requested_reference_id,
        )
        if not selection:
            return None

        category, reference = selection
        gen_result = await generate_personalized_question(
            employee_ctx=emp_ctx,
            category=category,
            reference=reference,
            profile=profile,
            explicit_api_key=api_key,
        )
        generated_text = gen_result["generated_text"]

        gen_row_id: Optional[int] = None
        if persist_generated:
            gen_norm = hashlib.sha256(generated_text.strip().lower().encode("utf-8")).hexdigest()
            gen_row = GeneratedQuestion(
                employee_id=emp.id,
                reference_question_id=reference.id,
                category_id=category.id,
                generated_text=generated_text,
                normalized_hash=gen_norm,
                intent_used=gen_result["intent_used"],
                model_provider=gen_result["model_provider"],
                model_name=gen_result["model_name"],
                is_followup=False,
            )
            db.add(gen_row)
            db.commit()
            db.refresh(gen_row)
            gen_row_id = gen_row.id

        slug = (category.slug or slugify_category(category.name)).lower()
        return {
            "question_key": f"cat_{slug}_ref_{reference.id}",
            "question_text": generated_text,
            "generated_question": generated_text,
            "generated_question_id": gen_row_id,
            "category_id": category.id,
            "category_name": category.name,
            "question_reference_id": reference.id,
            "intent_used": gen_result["intent_used"],
            "model_provider": gen_result["model_provider"],
            "model_name": gen_result["model_name"],
            "generation_source": gen_result["model_provider"],
            "trigger_context": slug,
            "options": QUICK_OPTIONS_BY_SLUG.get(slug, ["Helpful check-in", "Doing steady", "Skip for now"]),
        }

    @classmethod
    async def process_interaction_and_followup(
        cls,
        db: Session,
        employee: Employee,
        profile: Optional[CompanionProfile],
        question_asked: str,
        answer_text: Optional[str],
        trigger_context: str,
        status: str,
        api_key: Optional[str] = None,
    ) -> Tuple[Optional[str], str, str]:
        emp_ctx = build_employee_context(db, employee, profile, current_message=answer_text)
        update_employee_context_after_interaction(
            db=db,
            employee=employee,
            profile=profile,
            topic_slug=trigger_context,
            generated_question=question_asked,
            answer_text=answer_text,
            status=status,
        )

        if status != "answered" or not answer_text or not answer_text.strip():
            return None, "none", "none"

        followup, provider_used, model_used = await generate_followup_for_answer(
            employee_ctx=emp_ctx,
            question_asked=question_asked,
            answer_text=answer_text,
            category_slug=trigger_context,
            profile=profile,
            explicit_api_key=api_key,
        )
        return followup, provider_used, model_used


question_service = IntelligentQuestionService()
__all__ = ["question_service", "_is_too_similar_to_reference", "extract_intent_and_keywords"]
