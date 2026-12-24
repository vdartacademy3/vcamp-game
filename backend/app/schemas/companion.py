import re
from datetime import datetime
from typing import Optional
from pydantic import BaseModel, Field, field_validator

ALLOWED_AVATAR_IDS = {"sheru_bhai", "athletic_women", "athletic_man", "vcamp_robot"}
NICKNAME_REGEX = re.compile(r"^[A-Za-z0-9 _'.-]+$")


def validate_safe_nickname(value: Optional[str]) -> Optional[str]:
    if value is None:
        return None
    cleaned = " ".join(value.strip().split())
    if len(cleaned) < 2 or len(cleaned) > 30:
        raise ValueError("Nickname must be between 2 and 30 characters")
    if not NICKNAME_REGEX.match(cleaned):
        raise ValueError("Nickname may contain only letters, numbers, spaces, hyphens, underscores, periods, and apostrophes")
    return cleaned


def validate_safe_avatar_id(value: Optional[str]) -> Optional[str]:
    if value is None:
        return None
    cleaned = value.strip().lower()
    if cleaned not in ALLOWED_AVATAR_IDS:
        raise ValueError(f"Unsupported avatar ID '{cleaned}'. Allowed: {', '.join(sorted(ALLOWED_AVATAR_IDS))}")
    return cleaned


class CompanionProfileResponse(BaseModel):
    id: int
    employee_id: int
    companion_name: str
    nickname: Optional[str] = None
    personality_tone: str
    active_language: str
    selected_voice: str
    speech_rate: float
    speech_pitch: float
    auto_speak: bool
    robot_size: str
    system_prompt: Optional[str] = None
    selected_character_id: str = "sheru_bhai"
    selected_avatar: Optional[str] = None
    character_settings_json: Optional[str] = None
    ai_provider: str = "custom"
    ai_model: str = "gemma3:1b"
    consent_sentiment: bool = True
    consent_memory: bool = True
    consent_questions: bool = True
    retention_days: int = 90
    quiet_hours_enabled: bool = True
    quiet_hours_start: str = "22:00"
    quiet_hours_end: str = "08:00"
    consent_updated_at: Optional[datetime] = None
    created_at: datetime
    updated_at: datetime

    class Config:
        from_attributes = True


class CompanionProfileUpdate(BaseModel):
    companion_name: Optional[str] = None
    nickname: Optional[str] = None
    personality_tone: Optional[str] = None
    active_language: Optional[str] = None
    selected_voice: Optional[str] = None
    speech_rate: Optional[float] = Field(default=None, ge=0.5, le=2.0)
    speech_pitch: Optional[float] = Field(default=None, ge=0.5, le=2.0)
    auto_speak: Optional[bool] = None
    robot_size: Optional[str] = None
    system_prompt: Optional[str] = None
    selected_character_id: Optional[str] = None
    selected_avatar: Optional[str] = None
    character_settings_json: Optional[str] = None
    ai_provider: Optional[str] = None
    ai_model: Optional[str] = None
    consent_sentiment: Optional[bool] = None
    consent_memory: Optional[bool] = None
    consent_questions: Optional[bool] = None
    retention_days: Optional[int] = Field(default=None, ge=1, le=3650)
    quiet_hours_enabled: Optional[bool] = None
    quiet_hours_start: Optional[str] = None
    quiet_hours_end: Optional[str] = None

    @field_validator("companion_name", "nickname")
    @classmethod
    def check_nickname(cls, v: Optional[str]) -> Optional[str]:
        return validate_safe_nickname(v)

    @field_validator("selected_character_id", "selected_avatar")
    @classmethod
    def check_avatar(cls, v: Optional[str]) -> Optional[str]:
        return validate_safe_avatar_id(v)


class CompanionModelAssetResponse(BaseModel):
    id: int
    employee_id: int
    model_name: str
    file_path: str
    file_size_bytes: int
    model_format: str
    is_active: bool
    uploaded_at: datetime

    class Config:
        from_attributes = True
