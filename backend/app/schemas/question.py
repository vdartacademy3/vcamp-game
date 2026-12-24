from datetime import datetime
from typing import List, Optional
from pydantic import BaseModel, Field


class QuestionCategoryCreate(BaseModel):
    name: str = Field(min_length=2, max_length=120)
    description: Optional[str] = Field(default=None, max_length=400)
    is_active: bool = True


class QuestionCategoryUpdate(BaseModel):
    name: Optional[str] = Field(default=None, min_length=2, max_length=120)
    description: Optional[str] = Field(default=None, max_length=400)
    is_active: Optional[bool] = None


class QuestionCategoryResponse(BaseModel):
    id: int
    name: str
    slug: str
    description: Optional[str] = None
    is_active: bool
    is_default: bool
    created_by: Optional[int] = None
    question_count: int = 0
    active_question_count: int = 0
    created_at: datetime
    updated_at: Optional[datetime] = None

    class Config:
        from_attributes = True


class QuestionReferenceCreate(BaseModel):
    category_id: int
    question_text: str = Field(min_length=8, max_length=500)
    intent: Optional[str] = Field(default=None, max_length=350)
    keywords: Optional[str] = Field(default=None, max_length=250)
    priority: int = Field(default=5, ge=1, le=10)
    is_active: bool = True


class QuestionReferenceUpdate(BaseModel):
    category_id: Optional[int] = None
    question_text: Optional[str] = Field(default=None, min_length=8, max_length=500)
    intent: Optional[str] = Field(default=None, max_length=350)
    keywords: Optional[str] = Field(default=None, max_length=250)
    priority: Optional[int] = Field(default=None, ge=1, le=10)
    is_active: Optional[bool] = None


class QuestionReferenceResponse(BaseModel):
    id: int
    category_id: int
    category_name: Optional[str] = None
    batch_id: Optional[int] = None
    question_text: str
    intent: Optional[str] = None
    keywords: Optional[str] = None
    priority: int = 5
    source_file: Optional[str] = None
    created_by: Optional[int] = None
    is_active: bool
    created_at: datetime
    updated_at: Optional[datetime] = None

    class Config:
        from_attributes = True


class UploadPreviewItem(BaseModel):
    row: int
    question_text: str
    intent: Optional[str] = None
    keywords: Optional[str] = None
    priority: int = 5
    detected_category: Optional[str] = None


class UploadIssueItem(BaseModel):
    row: int
    raw_text: Optional[str] = None
    question_text: Optional[str] = None
    reason: str


class QuestionUploadPreviewResponse(BaseModel):
    file_name: str
    file_format: str
    category_id: int
    category_name: str
    total_rows: int
    valid_count: int
    duplicate_count: int
    invalid_count: int
    valid_items: List[UploadPreviewItem] = []
    duplicates: List[UploadIssueItem] = []
    invalid_rows: List[UploadIssueItem] = []


class QuestionUploadBatchResponse(BaseModel):
    id: int
    category_id: Optional[int] = None
    category_name: Optional[str] = None
    file_name: str
    file_format: str
    total_rows: int
    inserted_count: int
    duplicate_count: int
    invalid_count: int
    status: str
    created_at: datetime

    class Config:
        from_attributes = True


class QuestionRespondRequest(BaseModel):
    question_key: str
    question_text: str
    trigger_context: str = "general"
    category_id: Optional[int] = None
    question_reference_id: Optional[int] = None
    generated_question_id: Optional[int] = None
    generation_source: Optional[str] = "ai"
    model_provider: Optional[str] = None
    model_name: Optional[str] = None
    status: str = "answered"  # answered | skipped | snoozed | dismissed
    answer_text: Optional[str] = None
    api_key: Optional[str] = None


class QuestionGeneratePreviewRequest(BaseModel):
    category_id: Optional[int] = None
    reference_id: Optional[int] = None
    sample_message: Optional[str] = None
    detected_emotion: Optional[str] = None
    persona_hint: Optional[str] = None


class QuestionCategoryEngagementItem(BaseModel):
    category_id: int
    category_name: str
    is_active: bool
    reference_count: int
    active_reference_count: int
    generated_count: int
    answered_count: int
    skipped_count: int
    completion_rate: Optional[float] = None
    skip_rate: Optional[float] = None
    suppressed_for_privacy: bool = False


class QuestionAnalyticsResponse(BaseModel):
    total_categories: int
    active_categories: int
    total_references: int
    active_references: int
    total_generated_questions: int
    total_interactions: int
    overall_completion_rate: float
    overall_skip_rate: float
    privacy_note: str
    categories: List[QuestionCategoryEngagementItem] = []
