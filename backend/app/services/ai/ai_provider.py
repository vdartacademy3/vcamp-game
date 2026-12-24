"""Centralized AI provider routing all VCamp AI calls through CustomModelClient (zero Groq calls)."""

import hashlib
import time
from collections import OrderedDict
from typing import Any, Dict, List, Optional, Tuple
from pydantic import BaseModel, Field, ValidationError
from ...logging_config import logger
from ..sentiment_service import POLARITY_MAP, sentiment_classifier
from .ai_config import get_custom_ai_config
from .ai_exceptions import AIRateLimitedError, AIServiceError
from .ai_response_parser import parse_structured_json
from .custom_model_client import CustomModelClient, custom_model_client


class StructuredResponseAnalysis(BaseModel):
    response: str = Field(..., min_length=1, max_length=2000)
    sentiment: str = Field(..., pattern="^(positive|neutral|negative)$")
    confidence: float = Field(..., ge=0.0, le=1.0)
    category: str = Field(default="general", min_length=1, max_length=80)
    follow_up_required: bool = False

BASE_COMPANION_SYSTEM_PROMPT = """You are VCamp, a professional, calm, and supportive AI workplace companion.
Communicate clearly and concisely in English, Tamil (தமிழ் script), or Tanglish (Tamil in Latin script) matching the employee's language.
Do not claim to diagnose medical or mental health conditions. Do not instruct or execute unrestricted OS commands.
Keep responses practical, empathetic, and concise (2-4 sentences) unless asked for detailed steps.
"""


def format_chat_prompt(
    system_content: str,
    conversation_history: List[Dict[str, str]],
    user_message: str,
) -> str:
    """Serialize system instructions and bounded multi-turn history into a single Gemma prompt."""
    sections = [f"System Instructions:\n{system_content.strip()}"]
    recent_turns = conversation_history[-6:]
    if recent_turns:
        formatted_turns = []
        for msg in recent_turns:
            role_label = "Assistant" if msg.get("role") == "assistant" else "Employee"
            content = (msg.get("content") or "").strip()[:450]
            if content:
                formatted_turns.append(f"{role_label}: {content}")
        if formatted_turns:
            sections.append("Recent Conversation:\n" + "\n".join(formatted_turns))

    sections.append(f"Employee: {user_message.strip()}\nAssistant:")
    return "\n\n".join(sections)


class CentralizedAIProvider:
    """Single centralized AI service backed by the hosted Custom Gemma AI server."""

    def __init__(self, client: CustomModelClient = custom_model_client) -> None:
        self.client = client
        self._structured_cache: OrderedDict[str, Tuple[float, StructuredResponseAnalysis]] = OrderedDict()

    async def generate_response(
        self,
        user_message: str,
        conversation_history: List[Dict[str, str]],
        employee_memories: List[Dict[str, str]],
        custom_system_prompt: Optional[str] = None,
        companion_name: Optional[str] = None,
        provider: Optional[str] = None,
        model: Optional[str] = None,
        api_key: Optional[str] = None,
        context_emotion: Optional[str] = None,
        user_key: Optional[str] = None,
    ) -> Dict:
        del api_key  # Server-managed CUSTOM_AI_API_KEY only; never use client-supplied keys
        sentiment_result = sentiment_classifier.classify(user_message, context_emotion=context_emotion)
        primary_emotion = sentiment_result["primary_emotion"]
        detected_lang = sentiment_result["detected_language"]
        context_category = sentiment_result.get("context_category", "general")

        cfg = get_custom_ai_config()
        requested_provider = (provider or cfg.provider or "custom").strip().lower()
        if requested_provider == "offline":
            return {
                "reply": self._fallback_reply(detected_lang, primary_emotion, context_category),
                "sentiment": sentiment_result,
                "detected_language": detected_lang,
                "provider_used": "offline_contextual",
                "model_used": "vcamp-contextual-engine",
            }

        system_content = (custom_system_prompt or "").strip() or BASE_COMPANION_SYSTEM_PROMPT
        if companion_name and companion_name.strip():
            system_content += f'\n\nCompanion nickname chosen by the employee: "{companion_name.strip()}".'
        if employee_memories:
            memories_str = "\n".join(
                f"- {m['key']}: {m['value']}" for m in employee_memories[:8] if m.get("key") and m.get("value")
            )
            if memories_str:
                system_content += f"\n\nConsented User Context:\n{memories_str}"

        system_content += (
            f"\n\nConversation tone context: {primary_emotion} ({context_category}, "
            f"confidence={sentiment_result['confidence']:.2f}). Respond calmly and helpfully."
        )

        prompt = format_chat_prompt(system_content, conversation_history, user_message)
        target_model = cfg.model if (not model or "llama" in model or "qwen" in model or "mixtral" in model) else model

        try:
            result = await self.client.generate(prompt=prompt, model=target_model, user_key=user_key)
            return {
                "reply": result.text,
                "sentiment": sentiment_result,
                "detected_language": detected_lang,
                "provider_used": "custom",
                "model_used": result.model,
            }
        except AIRateLimitedError:
            raise
        except AIServiceError as exc:
            logger.warning("Custom AI chat error (%s); serving contextual fallback", type(exc).__name__)
            return {
                "reply": self._fallback_reply(detected_lang, primary_emotion, context_category),
                "sentiment": sentiment_result,
                "detected_language": detected_lang,
                "provider_used": "offline_contextual",
                "model_used": "vcamp-contextual-engine",
            }

    async def generate_completion(
        self,
        system_prompt: str,
        user_prompt: str,
        provider: Optional[str] = None,
        model: Optional[str] = None,
        api_key: Optional[str] = None,
        temperature: float = 0.65,
        max_tokens: int = 120,
        user_key: Optional[str] = None,
    ) -> Tuple[Optional[str], str, str]:
        """Executes single-prompt completion on the Custom AI server (returns provider & model used)."""
        del api_key, temperature, max_tokens
        cfg = get_custom_ai_config()
        requested_provider = (provider or cfg.provider or "custom").strip().lower()
        if requested_provider == "offline":
            return None, "offline_contextual", "vcamp-contextual-engine"

        target_model = cfg.model if (not model or "llama" in model or "qwen" in model or "mixtral" in model) else model
        combined_prompt = f"{system_prompt.strip()}\n\n{user_prompt.strip()}\n\nResponse:"
        try:
            result = await self.client.generate(prompt=combined_prompt, model=target_model, user_key=user_key)
            return result.text, "custom", result.model
        except AIServiceError as exc:
            logger.warning("Custom AI completion unavailable (%s)", type(exc).__name__)
            return None, "offline_contextual", "vcamp-contextual-engine"

    async def generate_structured_json(
        self,
        system_prompt: str,
        user_prompt: str,
        model: Optional[str] = None,
    ) -> Optional[Dict]:
        """Requests and validates structured JSON output from the custom model."""
        json_instruction = (
            f"{system_prompt.strip()}\n\n"
            f"{user_prompt.strip()}\n\n"
            "IMPORTANT: Return ONLY a valid JSON object matching the requested schema, with no extra markdown or commentary."
        )
        try:
            result = await self.client.generate(prompt=json_instruction, model=model)
            return parse_structured_json(result.text)
        except AIServiceError:
            return None

    async def analyze_structured_response(
        self,
        user_text: str,
        category_hint: str = "employee_feedback",
        model: Optional[str] = None,
        user_key: Optional[str] = None,
    ) -> StructuredResponseAnalysis:
        """
        Produces a validated structured response analysis JSON contract using the custom model,
        strictly validated against StructuredResponseAnalysis and backed by calibrated classifier signals.
        """
        cache_key = hashlib.sha256(f"{category_hint}:{model or ''}:{user_text.strip()}".encode("utf-8")).hexdigest()
        now = time.monotonic()
        cached = self._structured_cache.get(cache_key)
        if cached and now - cached[0] < 60.0:
            return cached[1]

        cls = sentiment_classifier.classify(user_text)
        polarity = POLARITY_MAP.get(cls["primary_emotion"], cls.get("polarity", "neutral"))
        if polarity not in ("positive", "neutral", "negative"):
            polarity = "neutral"

        json_instruction = (
            "Analyze the employee's message concisely and empathetically (non-clinical). "
            'Return ONLY valid JSON with keys: "response" (string, 1-2 sentences), '
            '"sentiment" ("positive"|"neutral"|"negative"), '
            '"confidence" (float 0.0-1.0), '
            '"category" (short snake_case string), '
            '"follow_up_required" (boolean).\n\n'
            f"Category hint: {category_hint}\nMessage: {user_text.strip()}"
        )
        raw_json = None
        try:
            res = await self.client.generate(prompt=json_instruction, model=model, user_key=user_key)
            raw_json = parse_structured_json(res.text)
        except AIServiceError:
            raw_json = None

        structured: Optional[StructuredResponseAnalysis] = None
        if raw_json:
            try:
                structured = StructuredResponseAnalysis(
                    response=str(raw_json.get("response") or "").strip(),
                    sentiment=str(raw_json.get("sentiment") or polarity).strip().lower(),
                    confidence=float(raw_json.get("confidence", cls["confidence"])),
                    category=str(raw_json.get("category") or cls.get("context_category", category_hint)).strip(),
                    follow_up_required=bool(raw_json.get("follow_up_required", polarity == "negative")),
                )
            except (ValidationError, TypeError, ValueError):
                structured = None

        if structured is None:
            structured = StructuredResponseAnalysis(
                response=self._fallback_reply(
                    cls["detected_language"],
                    cls["primary_emotion"],
                    cls.get("context_category", "general"),
                ),
                sentiment=polarity,
                confidence=round(float(cls["confidence"]), 2),
                category=str(cls.get("context_category") or category_hint),
                follow_up_required=(polarity == "negative"),
            )

        self._structured_cache[cache_key] = (now, structured)
        while len(self._structured_cache) > 128:
            self._structured_cache.popitem(last=False)
        return structured

    def _fallback_reply(self, lang: str, emotion: str, context_category: str) -> str:
        if lang == "ta":
            if context_category in ["workload", "stress"] or emotion in ["stressed", "tired"]:
                return "பணிச்சுமை அதிகமாக இருந்தால் சிறிது இடைவெளி எடுத்துக்கொள்ளுங்கள். முன்னுரிமை பணிகளை பிரித்து பார்க்க நான் உதவலாம்."
            if emotion in ["frustrated", "angry", "sad", "anxious"]:
                return "நான் கவனமாகக் கேட்கிறேன். எதில் உதவி தேவை என்பதைப் பகிர்ந்துகொள்ளுங்கள்."
            return "வணக்கம்! உங்கள் பணிகளில் இன்று நான் எப்படி உதவ முடியும்?"

        if lang == "tanglish":
            if context_category in ["workload", "stress"] or emotion in ["stressed", "tired"]:
                return "Work pressure adhigama irundha oru chinna break edunga. Tasks-a prioritize panna naan help pannuren."
            if emotion in ["frustrated", "angry", "sad", "anxious"]:
                return "Naan gavanama kekkuren. Enna problem nu sollunga, serndhu solve pannalam."
            return "Vanakkam! Innaiku naan ungalukku epdi help panna mudiyum?"

        if context_category == "workload" or emotion in ["stressed", "tired"]:
            return "It sounds like your workload has been heavy. Would you like to break down your top priorities together?"
        if emotion in ["frustrated", "angry"]:
            return "I'm listening carefully. Let me know which part is causing friction and how I can help unblock it."
        if emotion in ["sad", "anxious", "disappointed"]:
            return "Take your time—I'm here whenever you want to talk things through or organize next steps."
        return "Hello! How can I assist you with your work today?"


ai_provider = CentralizedAIProvider()
