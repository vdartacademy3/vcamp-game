"""Centralized VCamp Custom AI package."""

from .ai_config import CustomAIConfig, get_custom_ai_config, mask_secret
from .ai_exceptions import (
    AIAuthenticationError,
    AICircuitOpenError,
    AIConfigurationError,
    AIEmptyResponseError,
    AIMalformedResponseError,
    AIRateLimitedError,
    AIServiceError,
    AITimeoutError,
    AIUnavailableError,
)
from .ai_health import check_custom_ai_health
from .ai_provider import CentralizedAIProvider, ai_provider
from .ai_response_parser import extract_generated_text, parse_structured_json
from .custom_model_client import CustomModelClient, custom_model_client

__all__ = [
    "AIAuthenticationError",
    "AICircuitOpenError",
    "AIConfigurationError",
    "AIEmptyResponseError",
    "AIMalformedResponseError",
    "AIRateLimitedError",
    "AIServiceError",
    "AITimeoutError",
    "AIUnavailableError",
    "CentralizedAIProvider",
    "CustomAIConfig",
    "CustomModelClient",
    "ai_provider",
    "check_custom_ai_health",
    "custom_model_client",
    "extract_generated_text",
    "get_custom_ai_config",
    "mask_secret",
    "parse_structured_json",
]
