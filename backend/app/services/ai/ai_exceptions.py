"""Exceptions for the centralized VCamp Custom AI service."""


class AIServiceError(Exception):
    """Base error raised by the custom AI integration."""

    def __init__(self, message: str, status_code: int = 502, retryable: bool = False):
        super().__init__(message)
        self.message = message
        self.status_code = status_code
        self.retryable = retryable


class AIConfigurationError(AIServiceError):
    def __init__(self, message: str = "Custom AI server configuration is missing or invalid"):
        super().__init__(message, status_code=503, retryable=False)


class AIAuthenticationError(AIServiceError):
    def __init__(self, message: str = "Custom AI server rejected the API key"):
        super().__init__(message, status_code=502, retryable=False)


class AITimeoutError(AIServiceError):
    def __init__(self, message: str = "Custom AI server request timed out"):
        super().__init__(message, status_code=504, retryable=True)


class AIUnavailableError(AIServiceError):
    def __init__(self, message: str = "Custom AI server is temporarily unavailable"):
        super().__init__(message, status_code=503, retryable=True)


class AIRateLimitedError(AIServiceError):
    def __init__(self, message: str = "Custom AI server rate limit reached", retry_after: int = 10):
        super().__init__(message, status_code=429, retryable=True)
        self.retry_after = retry_after


class AIMalformedResponseError(AIServiceError):
    def __init__(self, message: str = "Custom AI server returned a malformed response"):
        super().__init__(message, status_code=502, retryable=False)


class AIEmptyResponseError(AIServiceError):
    def __init__(self, message: str = "Custom AI server returned an empty response"):
        super().__init__(message, status_code=502, retryable=True)


class AICircuitOpenError(AIServiceError):
    def __init__(self, message: str = "Custom AI circuit breaker is temporarily open"):
        super().__init__(message, status_code=503, retryable=False)
