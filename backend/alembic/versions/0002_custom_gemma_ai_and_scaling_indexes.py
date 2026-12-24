"""custom_gemma_ai_and_scaling_indexes

Revision ID: 0002
Revises: 0001
Create Date: 2026-12-10 22:08:00.000000
"""
from typing import Sequence, Union
from alembic import op
import sqlalchemy as sa


revision: str = "0002"
down_revision: Union[str, Sequence[str], None] = "0001"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    bind = op.get_bind()
    # Non-destructive scaling indexes & legacy provider normalization
    bind.execute(sa.text("CREATE INDEX IF NOT EXISTS ix_conv_emp_updated ON conversations (employee_id, updated_at)"))
    bind.execute(sa.text("CREATE INDEX IF NOT EXISTS ix_msg_conv_created ON messages (conversation_id, created_at)"))
    bind.execute(sa.text("CREATE INDEX IF NOT EXISTS ix_sent_emp_created ON sentiment_predictions (employee_id, created_at)"))
    bind.execute(sa.text("UPDATE companion_profiles SET ai_provider = 'custom' WHERE lower(coalesce(ai_provider, '')) = 'groq'"))
    bind.execute(sa.text("UPDATE companion_profiles SET ai_model = 'gemma3:1b' WHERE lower(coalesce(ai_model, '')) LIKE 'llama%' OR lower(coalesce(ai_model, '')) LIKE 'qwen%'"))


def downgrade() -> None:
    bind = op.get_bind()
    bind.execute(sa.text("DROP INDEX IF EXISTS ix_sent_emp_created"))
    bind.execute(sa.text("DROP INDEX IF EXISTS ix_msg_conv_created"))
    bind.execute(sa.text("DROP INDEX IF EXISTS ix_conv_emp_updated"))
