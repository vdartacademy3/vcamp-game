from datetime import datetime
from sqlalchemy import Column, Integer, String, Boolean, DateTime, ForeignKey, Text
from sqlalchemy.orm import relationship
from ..database import Base


class QuestionCategory(Base):
    __tablename__ = "question_categories"

    id = Column(Integer, primary_key=True, index=True)
    name = Column(String(120), unique=True, index=True, nullable=False)
    slug = Column(String(120), unique=True, index=True, nullable=False)
    description = Column(Text, nullable=True)
    is_active = Column(Boolean, default=True, nullable=False, index=True)
    is_default = Column(Boolean, default=False, nullable=False)
    created_by = Column(Integer, ForeignKey("employees.id", ondelete="SET NULL"), nullable=True)
    created_at = Column(DateTime, default=datetime.utcnow)
    updated_at = Column(DateTime, default=datetime.utcnow, onupdate=datetime.utcnow)

    questions = relationship(
        "QuestionReference",
        back_populates="category",
        cascade="all, delete-orphan",
    )
    upload_batches = relationship("QuestionUploadBatch", back_populates="category")


class QuestionUploadBatch(Base):
    __tablename__ = "question_upload_batches"

    id = Column(Integer, primary_key=True, index=True)
    category_id = Column(
        Integer,
        ForeignKey("question_categories.id", ondelete="SET NULL"),
        nullable=True,
        index=True,
    )
    uploaded_by_employee_id = Column(
        Integer,
        ForeignKey("employees.id", ondelete="SET NULL"),
        nullable=True,
        index=True,
    )
    file_name = Column(String(255), nullable=False)
    file_format = Column(String(20), nullable=False)
    total_rows = Column(Integer, default=0, nullable=False)
    inserted_count = Column(Integer, default=0, nullable=False)
    duplicate_count = Column(Integer, default=0, nullable=False)
    invalid_count = Column(Integer, default=0, nullable=False)
    status = Column(String(30), default="completed", nullable=False)
    notes = Column(Text, nullable=True)
    created_at = Column(DateTime, default=datetime.utcnow, index=True)

    category = relationship("QuestionCategory", back_populates="upload_batches")
    references = relationship("QuestionReference", back_populates="batch")


class QuestionReference(Base):
    __tablename__ = "question_references"

    id = Column(Integer, primary_key=True, index=True)
    category_id = Column(
        Integer,
        ForeignKey("question_categories.id", ondelete="CASCADE"),
        nullable=False,
        index=True,
    )
    batch_id = Column(
        Integer,
        ForeignKey("question_upload_batches.id", ondelete="SET NULL"),
        nullable=True,
        index=True,
    )
    question_text = Column(Text, nullable=False)
    intent = Column(Text, nullable=True)
    keywords = Column(Text, nullable=True)
    priority = Column(Integer, default=5, nullable=False, index=True)
    normalized_hash = Column(String(64), nullable=False, index=True)
    source_file = Column(String(255), nullable=True)
    created_by = Column(Integer, ForeignKey("employees.id", ondelete="SET NULL"), nullable=True)
    is_active = Column(Boolean, default=True, nullable=False, index=True)
    created_at = Column(DateTime, default=datetime.utcnow, index=True)
    updated_at = Column(DateTime, default=datetime.utcnow, onupdate=datetime.utcnow)

    category = relationship("QuestionCategory", back_populates="questions")
    batch = relationship("QuestionUploadBatch", back_populates="references")


class EmployeeConversationContext(Base):
    __tablename__ = "employee_conversation_contexts"

    id = Column(Integer, primary_key=True, index=True)
    employee_id = Column(
        Integer,
        ForeignKey("employees.id", ondelete="CASCADE"),
        unique=True,
        nullable=False,
        index=True,
    )
    context_summary = Column(Text, nullable=True)
    relevant_topics = Column(Text, nullable=True)  # JSON list of recent topics
    recent_signals = Column(Text, nullable=True)  # JSON list of extracted signals/outcomes
    interaction_count = Column(Integer, default=0, nullable=False)
    updated_at = Column(DateTime, default=datetime.utcnow, onupdate=datetime.utcnow)


class GeneratedQuestion(Base):
    __tablename__ = "generated_questions"

    id = Column(Integer, primary_key=True, index=True)
    employee_id = Column(
        Integer,
        ForeignKey("employees.id", ondelete="CASCADE"),
        nullable=False,
        index=True,
    )
    reference_question_id = Column(
        Integer,
        ForeignKey("question_references.id", ondelete="SET NULL"),
        nullable=True,
        index=True,
    )
    category_id = Column(
        Integer,
        ForeignKey("question_categories.id", ondelete="SET NULL"),
        nullable=True,
        index=True,
    )
    generated_text = Column(Text, nullable=False)
    normalized_hash = Column(String(64), nullable=False, index=True)
    intent_used = Column(Text, nullable=True)
    model_provider = Column(String(40), nullable=False, default="offline_contextual")
    model_name = Column(String(120), nullable=False, default="vcamp-contextual-engine")
    is_followup = Column(Boolean, default=False, nullable=False)
    parent_generated_id = Column(Integer, nullable=True)
    created_at = Column(DateTime, default=datetime.utcnow, index=True)
