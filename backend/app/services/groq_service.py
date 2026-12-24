"""Compatibility wrapper routing all legacy AIProviderService imports to the centralized Custom AI service."""

from typing import Dict, List, Optional
from .ai.ai_provider import ai_provider


class AIProviderService:
    """Backwards-compatible facade forwarding all chat & completion calls to CentralizedAIProvider."""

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
    ) -> Dict:
        return await ai_provider.generate_response(
            user_message=user_message,
            conversation_history=conversation_history,
            employee_memories=employee_memories,
            custom_system_prompt=custom_system_prompt,
            companion_name=companion_name,
            provider=provider,
            model=model,
            api_key=api_key,
            context_emotion=context_emotion,
        )

    async def generate_completion(
        self,
        system_prompt: str,
        user_prompt: str,
        provider: Optional[str] = None,
        model: Optional[str] = None,
        api_key: Optional[str] = None,
        temperature: float = 0.65,
        max_tokens: int = 120,
    ) -> Optional[str]:
        text, _prov, _mod = await ai_provider.generate_completion(
            system_prompt=system_prompt,
            user_prompt=user_prompt,
            provider=provider,
            model=model,
            api_key=api_key,
            temperature=temperature,
            max_tokens=max_tokens,
        )
        return text


ai_provider_service = AIProviderService()
groq_service = ai_provider_service
