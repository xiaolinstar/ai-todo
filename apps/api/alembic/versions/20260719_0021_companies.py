"""company controlled vocabulary

Revision ID: 20260719_0021
Revises: 20260704_0020
Create Date: 2026-07-19
"""

from collections.abc import Sequence

from alembic import op
import sqlalchemy as sa

revision: str = "20260719_0021"
down_revision: str | None = "20260704_0020"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.create_table(
        "companies",
        sa.Column("id", sa.String(64), primary_key=True),
        sa.Column("user_id", sa.String(64), sa.ForeignKey("users.id", ondelete="CASCADE"), nullable=False),
        sa.Column("name", sa.String(255), nullable=False),
        sa.Column("normalized_name", sa.String(255), nullable=False),
        sa.Column("status", sa.String(32), nullable=False, server_default="active"),
        sa.Column("merged_into_id", sa.String(64), sa.ForeignKey("companies.id", ondelete="SET NULL"), nullable=True),
        sa.Column("archived_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
        sa.UniqueConstraint("user_id", "normalized_name", name="uq_companies_user_normalized_name"),
    )
    op.create_index("ix_companies_user_id", "companies", ["user_id"])
    op.create_index("ix_companies_normalized_name", "companies", ["normalized_name"])
    op.add_column("contacts", sa.Column("company_id", sa.String(64), nullable=True))
    op.create_foreign_key("fk_contacts_company_id", "contacts", "companies", ["company_id"], ["id"], ondelete="SET NULL")
    op.create_index("ix_contacts_company_id", "contacts", ["company_id"])

    # Exact normalized-name backfill. Similar names intentionally remain distinct.
    connection = op.get_bind()
    rows = connection.execute(sa.text("SELECT id, user_id, company FROM contacts WHERE company IS NOT NULL AND trim(company) <> '' ORDER BY created_at, id")).mappings()
    company_ids: dict[tuple[str, str], str] = {}
    sequence = 0
    for row in rows:
        name = row["company"].strip()
        normalized = name.casefold()
        key = (row["user_id"], normalized)
        company_id = company_ids.get(key)
        if company_id is None:
            sequence += 1
            company_id = f"company_migrated_{sequence:012d}"
            company_ids[key] = company_id
            connection.execute(sa.text("INSERT INTO companies (id, user_id, name, normalized_name, status, created_at, updated_at) VALUES (:id, :user_id, :name, :normalized_name, 'active', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)"), {"id": company_id, "user_id": row["user_id"], "name": name, "normalized_name": normalized})
        connection.execute(sa.text("UPDATE contacts SET company_id = :company_id WHERE id = :contact_id"), {"company_id": company_id, "contact_id": row["id"]})


def downgrade() -> None:
    # Expand-only: company data and references are retained on rollback.
    pass
