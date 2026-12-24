import re
from typing import Any, Dict, List, Optional, Tuple
from ..models.companion import CompanionProfile
from ..models.question import QuestionCategory, QuestionReference
from .model_router import generate_with_sequential_fallback
from .question_file_parser import extract_intent_and_keywords, slugify_category
from .question_similarity import (
    extract_content_tokens,
    is_similar_to_history,
    is_too_similar_to_reference,
)

TOPIC_PHRASE_TEMPLATES: List[Tuple[str, str]] = [
    ("task", "Earlier you mentioned having a lot of tasks on your plate — how manageable is that feeling now?"),
    ("deadline", "With deadlines coming up recently, have you felt enough breathing room to work comfortably?"),
    ("schedule", "How has your day-to-day schedule been flowing for you over the last couple of days?"),
    ("backlog", "Has your backlog been moving at a steady pace, or are any items feeling stuck?"),
    ("meeting", "Have recent meetings been leaving you enough uninterrupted focus blocks during the day?"),
    ("collaborat", "How smoothly have handoffs and teamwork felt in your recent collaborations?"),
    ("team", "Have you been getting the alignment and support you need from your teammates lately?"),
    ("blocker", "Do you feel clear on how to untangle any blockers that came up recently?"),
    ("focus", "Has your work setup been giving you the quiet space you need to concentrate well?"),
    ("learn", "Have you had time lately to dive into anything new you're curious about learning?"),
    ("career", "Do your recent projects align with the direction you'd like to grow in next?"),
    ("communicat", "How clear has communication across your current priorities felt this week?"),
    ("energy", "How has your overall energy been holding up across this week's routine?"),
    ("balance", "Have you been able to step back and recharge well after wrapping up work?"),
]

CATEGORY_VARIANT_POOLS: Dict[str, List[str]] = {
    "workload": [
        "How has your pace of work been feeling over the past few days?",
        "Have you been getting enough margin in your schedule to finish tasks comfortably?",
        "How manageable has your day-to-day plate felt so far this week?",
        "Has anything in your current task list felt heavier than expected lately?",
    ],
    "work_environment": [
        "How well has your workspace setup supported smooth concentration recently?",
        "Has anything in your daily environment been creating friction or unnecessary interruptions?",
        "Have your tools and setup been helping you stay in flow this week?",
    ],
    "team_collaboration": [
        "How have team syncs and shared workflows been flowing for you lately?",
        "Have recent handoffs with teammates felt clear and well-paced?",
        "How supported have you felt during recent group efforts?",
    ],
    "work_life_balance": [
        "Have you been finding enough room to step away and recharge cleanly between workdays?",
        "How well have your work hours felt balanced against personal downtime this week?",
        "Are your breaks feeling refreshing enough to keep your pace steady?",
    ],
    "motivation": [
        "What part of your work has felt most energizing for you recently?",
        "How connected do you feel to what you're building right now?",
        "Is there anything lately that has boosted—or dipped—your daily momentum?",
    ],
    "job_satisfaction": [
        "Looking back over the past week, what felt most rewarding in your day-to-day work?",
        "How satisfying has your recent mix of responsibilities felt overall?",
        "Do you feel your recent effort is landing where it matters most?",
    ],
    "learning_and_development": [
        "Has anything new sparked your curiosity alongside your sprint tasks lately?",
        "Have you had enough opportunity recently to pick up new skills on the job?",
        "What area would you enjoy learning a little deeper over the next few weeks?",
    ],
    "career_growth": [
        "Do the problems you're solving lately feel aligned with where you want to grow next?",
        "Have you had helpful conversations recently around your longer-term growth goals?",
        "What kind of challenge would feel exciting for your next stage here?",
    ],
    "communication": [
        "How clear have expectations and updates felt across your current threads?",
        "Have you felt heard and well-looped-in on recent team decisions?",
        "Is information flowing cleanly between the people you work with most?",
    ],
    "workplace_challenges": [
        "Have any subtle bottlenecks been getting in your way over the last couple of days?",
        "If you could smooth out one daily friction point right now, what would it be?",
        "Has anything in your recent workflow felt unexpectedly tricky to navigate?",
    ],
    "general_wellbeing": [
        "Taking a quick pause—how have things been feeling for you as this week unfolds?",
        "How has your energy and steadiness felt across your recent workdays?",
        "Just checking in softly—anything on your mind that would help today feel smoother?",
    ],
}


def _clean_single_question(raw: str) -> str:
    line = (raw or "").strip().strip('"').strip("'").splitlines()[0].strip()
    # Keep at most the first question if the LLM emitted extra commentary
    if "?" in line:
        line = line.split("?", 1)[0].strip() + "?"
    return line


def _build_personalized_offline_question(
    employee_ctx: Dict[str, Any],
    category: QuestionCategory,
    reference: QuestionReference,
) -> str:
    slug = (category.slug or slugify_category(category.name)).lower()
    lang = employee_ctx.get("language", "en")
    previous_asked: List[str] = employee_ctx.get("previous_asked_texts", [])
    emp_id = int(employee_ctx.get("employee_id", 1) or 1)
    highlights: List[str] = employee_ctx.get("message_highlights", [])
    answers: List[Dict[str, str]] = employee_ctx.get("answer_highlights", [])
    project_name: Optional[str] = employee_ctx.get("project")

    if lang == "ta":
        return f"சமீபத்தில் {category.name} தொடர்பான உங்கள் பணி அனுபவம் எப்படி செல்கிறது?"
    if lang == "tanglish":
        return f"Recent-aa unga {category.name.lower()} side ellam epdi pogudhu—comfortable-aa irukka?"

    candidates: List[str] = []

    # 1. Personalized continuity from this employee's prior answered check-ins
    for ans in answers:
        ans_tokens = extract_content_tokens(ans.get("answer", ""))
        ref_tokens = extract_content_tokens(f"{reference.question_text} {reference.keywords or ''} {category.name}")
        if ans_tokens & ref_tokens:
            snippet_words = [w for w in re.findall(r"[A-Za-z0-9'-]+", ans["answer"]) if len(w) > 3][:4]
            if snippet_words:
                cue = " ".join(snippet_words).lower()
                candidates.append(
                    f"Last time you touched on {cue}—how has that been feeling for you more recently?"
                )

    # 2. Personalized angle from this employee's recent isolated conversation highlights
    joined_msgs = " ".join(highlights).lower()
    ref_domain_lower = f"{reference.question_text} {reference.keywords or ''} {category.name}".lower()
    for needle, tmpl in TOPIC_PHRASE_TEMPLATES:
        if needle in joined_msgs and (needle in ref_domain_lower or slug in ("workload", "work_life_balance", "general_wellbeing", "team_collaboration", "workplace_challenges")):
            candidates.append(tmpl)

    # 3. Authorized project-scoped contextual question if employee has an assigned project
    if project_name and project_name.strip():
        candidates.append(
            f"How have things around {category.name.lower()} been pacing while working on {project_name.strip()}?"
        )

    # 4. Varied category pools offset per employee_id + history length so peers don't receive identical phrasing
    pool = CATEGORY_VARIANT_POOLS.get(slug)
    if pool:
        offset = (emp_id * 3 + len(previous_asked) + reference.id) % len(pool)
        rotated = pool[offset:] + pool[:offset]
        candidates.extend(rotated)

    # 5. Dynamic intent-based variations for custom HR categories
    intent_text, _ = extract_intent_and_keywords(
        reference.question_text,
        category_name=category.name,
        explicit_intent=reference.intent,
        explicit_keywords=reference.keywords,
    )
    cat_lower = category.name.lower()
    custom_pool = [
        f"How have things around {cat_lower} been feeling in your day-to-day routine recently?",
        f"Checking in gently—has your experience with {cat_lower} felt smooth and balanced this week?",
        f"What part of {cat_lower} has felt easiest—or needed extra focus—for you lately?",
        f"From your perspective right now, how is {cat_lower} going day to day?",
    ]
    offset_c = (emp_id + len(previous_asked)) % len(custom_pool)
    candidates.extend(custom_pool[offset_c:] + custom_pool[:offset_c])

    for cand in candidates:
        if not is_too_similar_to_reference(cand, reference.question_text) and not is_similar_to_history(
            cand, previous_asked
        ):
            return cand

    # Ultimate distinct phrasing incorporating intent keywords cleanly
    return f"Checking in calmly around {cat_lower} ({intent_text.split('(')[0].strip().lower()[:45]}): how is everything feeling today?"


async def generate_personalized_question(
    employee_ctx: Dict[str, Any],
    category: QuestionCategory,
    reference: QuestionReference,
    profile: Optional[CompanionProfile],
    explicit_api_key: Optional[str] = None,
) -> Dict[str, Any]:
    """
    Independently generates a natural, non-repetitive question grounded in HR reference intent
    plus this specific employee's isolated context.
    """
    intent_text, kw_text = extract_intent_and_keywords(
        reference.question_text,
        category_name=category.name,
        explicit_intent=reference.intent,
        explicit_keywords=reference.keywords,
    )
    previous_asked: List[str] = employee_ctx.get("previous_asked_texts", [])
    highlights: List[str] = employee_ctx.get("message_highlights", [])
    answers: List[Dict[str, str]] = employee_ctx.get("answer_highlights", [])
    memories: List[str] = employee_ctx.get("memories", [])

    context_lines = [
        f"Companion nickname: {employee_ctx.get('nickname', 'VCamp')}",
        f"Language preference: {employee_ctx.get('language', 'en')}",
        f"Recent emotional tone: {employee_ctx.get('dominant_emotion', 'neutral')} ({employee_ctx.get('dominant_context', 'general')})",
    ]
    if employee_ctx.get("project"):
        context_lines.append(f"Current project scope: {employee_ctx['project']}")
    if employee_ctx.get("context_summary"):
        context_lines.append(f"Prior summary: {employee_ctx['context_summary']}")
    if highlights:
        context_lines.append("Recent conversation themes:\n- " + "\n- ".join(highlights[:3]))
    if answers:
        formatted_ans = [f"Q: {a['question']} -> A: {a['answer']}" for a in answers[:2]]
        context_lines.append("Recent check-in history:\n- " + "\n- ".join(formatted_ans))
    if memories:
        context_lines.append("Consented preferences:\n- " + "\n- ".join(memories[:3]))

    avoid_block = ""
    if previous_asked:
        avoid_block = "\nDO NOT repeat or closely paraphrase any previously asked question:\n- " + "\n- ".join(
            previous_asked[:6]
        )

    sys_prompt = (
        "You are VCamp, an empathetic AI workplace companion. "
        "Your job is NOT to administer a survey. HR provides an internal reference question ONLY so you understand the objective. "
        "NEVER repeat, quote, or copy the HR reference question verbatim. NEVER produce generic identical wording across users. "
        "Generate ONE natural, warm, conversational, non-leading question (<= 22 words) tailored strictly to THIS employee's context. "
        "Avoid intrusive, clinical, or judgmental framing. Output ONLY the single question sentence."
    )
    usr_prompt = (
        f"Category: {category.name}\n"
        f"Objective / Intent: {intent_text}\n"
        f"Keywords: {kw_text}\n"
        f"Internal HR Reference (semantic guidance only — DO NOT repeat word-for-word): \"{reference.question_text}\"\n\n"
        "Authorized Employee Context:\n"
        + "\n".join(context_lines)
        + avoid_block
        + "\n\nGenerate one tailored conversational question:"
    )

    ai_raw, provider_used, model_used = await generate_with_sequential_fallback(
        system_prompt=sys_prompt,
        user_prompt=usr_prompt,
        profile=profile,
        explicit_api_key=explicit_api_key,
        temperature=0.78,
        max_tokens=90,
    )

    if ai_raw:
        cleaned = _clean_single_question(ai_raw)
        if (
            cleaned
            and len(cleaned) >= 10
            and not is_too_similar_to_reference(cleaned, reference.question_text)
            and not is_similar_to_history(cleaned, previous_asked)
        ):
            return {
                "generated_text": cleaned,
                "intent_used": intent_text,
                "model_provider": provider_used,
                "model_name": model_used,
            }

    synthesized = _build_personalized_offline_question(employee_ctx, category, reference)
    return {
        "generated_text": synthesized,
        "intent_used": intent_text,
        "model_provider": "offline_contextual",
        "model_name": "vcamp-contextual-engine",
    }


async def generate_followup_for_answer(
    employee_ctx: Dict[str, Any],
    question_asked: str,
    answer_text: str,
    category_slug: str,
    profile: Optional[CompanionProfile],
    explicit_api_key: Optional[str] = None,
) -> Tuple[str, str, str]:
    """Generates a gentle, supportive acknowledgement and optional non-intrusive follow-up after an answer."""
    lang = employee_ctx.get("language", "en")
    nickname = employee_ctx.get("nickname", "VCamp")

    sys_prompt = (
        f"You are {nickname}, a calm, supportive AI workplace companion. "
        "The employee just replied to a brief check-in question. "
        "Write a concise, genuine 1-2 sentence reply acknowledging what they shared. "
        "Only include a soft optional follow-up if helpful and natural—never pushy or clinical. "
        f"Match language '{lang}' (en/ta/tanglish)."
    )
    usr_prompt = (
        f"Topic: {category_slug}\n"
        f"Question asked: \"{question_asked}\"\n"
        f"Employee's reply: \"{answer_text}\"\n"
        "Respond warmly:"
    )

    ai_raw, provider_used, model_used = await generate_with_sequential_fallback(
        system_prompt=sys_prompt,
        user_prompt=usr_prompt,
        profile=profile,
        explicit_api_key=explicit_api_key,
        temperature=0.65,
        max_tokens=110,
    )
    if ai_raw:
        return ai_raw.strip(), provider_used, model_used

    lower_ans = (answer_text or "").lower()
    if any(w in lower_ans for w in ("heavy", "hard", "overwhelm", "stress", "tight", "stuck", "difficult", "drain")):
        reply = (
            "Thanks for sharing that openly—if you'd like, we can break down what's taking up the most energy right now, or keep things light."
        )
    elif any(w in lower_ans for w in ("good", "great", "smooth", "balanced", "happy", "energized")):
        reply = "Glad to hear things are feeling steady! I'm right here whenever you want to bounce ideas around."
    else:
        reply = "Thank you for sharing your perspective—I'm always here whenever you want to talk something through."
    return reply, "offline_contextual", "vcamp-contextual-engine"
