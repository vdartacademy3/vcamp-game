"""Model routing facade routing all AI generation cleanly through the centralized Custom AI provider."""

from typing import List, Optional, Tuple
from ..models.companion import CompanionProfile
from .ai.ai_config import get_custom_ai_config
from .ai.ai_provider import ai_provider


def resolve_provider_chain(
    profile: Optional[CompanionProfile] = None,
    explicit_provider: Optional[str] = None,
    explicit_model: Optional[str] = None,
    explicit_api_key: Optional[str] = None,
) -> List[Tuple[str, str, str, str]]:
    """
    Resolves the ordered provider list cleanly using Custom AI primary (`gemma3:1b`)
    followed by contextual fallback. Legacy `groq` profile values map strictly to `custom`
    so Groq is never called.
    """
    cfg = get_custom_ai_config()
    raw_provider = (
        explicit_provider
        or (profile.ai_provider if profile and profile.ai_provider else None)
        or cfg.provider
        or "custom"
    ).strip().lower()

    if raw_provider == "offline":
        return [("offline_contextual", "vcamp-contextual-engine", "", "")]

    api_key = (explicit_api_key if explicit_api_key is not None else cfg.api_key).strip()
    requested_model = (explicit_model or (profile.ai_model if profile else None) or "").strip()
    model_name = (
        cfg.model
        if (not requested_model or any(x in requested_model.lower() for x in ("llama", "qwen", "mixtral")))
        else requested_model
    )

    chain: List[Tuple[str, str, str, str]] = []
    if api_key and cfg.base_url:
        chain.append(("custom", model_name, cfg.generate_url, api_key))
    chain.append(("offline_contextual", "vcamp-contextual-engine", "", ""))
    return chain


async def generate_with_sequential_fallback(
    system_prompt: str,
    user_prompt: str,
    profile: Optional[CompanionProfile] = None,
    explicit_provider: Optional[str] = None,
    explicit_model: Optional[str] = None,
    explicit_api_key: Optional[str] = None,
    temperature: float = 0.72,
    max_tokens: int = 110,
) -> Tuple[Optional[str], str, str]:
    """
    Executes single-prompt completion through the centralized Custom AI service.
    Never falls back to external legacy providers (Groq removed).
    """
    del explicit_api_key  # Server-side CUSTOM_AI_API_KEY only
    active_provider = explicit_provider or (profile.ai_provider if profile else None)
    active_model = explicit_model or (profile.ai_model if profile else None)

    return await ai_provider.generate_completion(
        system_prompt=system_prompt,
        user_prompt=user_prompt,
        provider=active_provider,
        model=active_model,
        temperature=temperature,
        max_tokens=max_tokens,
        user_key=f"emp:{profile.employee_id}" if profile else None,
    )
