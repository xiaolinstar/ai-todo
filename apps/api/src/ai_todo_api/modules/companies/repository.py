from uuid import uuid4

from sqlalchemy import func, select, update
from sqlalchemy.orm import Session

from ai_todo_api.common.time import now_utc
from ai_todo_api.db.models import CompanyModel, ContactModel
from ai_todo_api.modules.companies.schemas import CompanySummary


def normalize_company_name(value: str) -> str:
    return " ".join(value.strip().split()).casefold()


def clean_company_name(value: str) -> str:
    cleaned = " ".join(value.strip().split())
    if not cleaned:
        raise ValueError("Company name is required.")
    if len(cleaned) > 255:
        raise ValueError("Company name must be at most 255 characters.")
    return cleaned


class CompanyRepository:
    def __init__(self, session: Session, user_id: str) -> None:
        self._session = session
        self._user_id = user_id

    def get(self, company_id: str) -> CompanyModel | None:
        return self._session.scalar(select(CompanyModel).where(CompanyModel.id == company_id, CompanyModel.user_id == self._user_id))

    def get_by_name(self, name: str) -> CompanyModel | None:
        return self._session.scalar(select(CompanyModel).where(CompanyModel.user_id == self._user_id, CompanyModel.normalized_name == normalize_company_name(name)))

    def list(self, *, query: str | None = None, include_archived: bool = False) -> list[CompanySummary]:
        statement = select(CompanyModel, func.count(ContactModel.id)).outerjoin(ContactModel, ContactModel.company_id == CompanyModel.id).where(CompanyModel.user_id == self._user_id)
        if not include_archived:
            statement = statement.where(CompanyModel.status == "active")
        if query and query.strip():
            statement = statement.where(CompanyModel.name.ilike(f"%{query.strip()}%"))
        statement = statement.group_by(CompanyModel.id).order_by(CompanyModel.status.asc(), CompanyModel.name.asc())
        return [self._summary(company, int(count or 0)) for company, count in self._session.execute(statement).all()]

    def create(self, name: str) -> CompanySummary:
        cleaned = clean_company_name(name)
        existing = self.get_by_name(cleaned)
        if existing:
            if existing.status != "active":
                raise ValueError("Company name already exists but is archived.")
            return self._summary(existing, self.contact_count(existing.id))
        now = now_utc()
        company = CompanyModel(id=f"company_{uuid4().hex[:12]}", user_id=self._user_id, name=cleaned, normalized_name=normalize_company_name(cleaned), status="active", created_at=now, updated_at=now)
        self._session.add(company)
        self._session.commit()
        return self._summary(company, 0)

    def rename(self, company_id: str, name: str) -> CompanySummary | None:
        company = self.get(company_id)
        if company is None:
            return None
        cleaned = clean_company_name(name)
        existing = self.get_by_name(cleaned)
        if existing and existing.id != company.id:
            raise ValueError("Company name already exists; merge the companies instead.")
        company.name = cleaned
        company.normalized_name = normalize_company_name(cleaned)
        company.updated_at = now_utc()
        self._session.commit()
        return self._summary(company, self.contact_count(company.id))

    def set_archived(self, company_id: str, archived: bool) -> CompanySummary | None:
        company = self.get(company_id)
        if company is None or company.status == "merged":
            return None
        company.status = "archived" if archived else "active"
        company.archived_at = now_utc() if archived else None
        company.updated_at = now_utc()
        self._session.commit()
        return self._summary(company, self.contact_count(company.id))

    def merge(self, source_id: str, target_id: str) -> CompanySummary | None:
        if source_id == target_id:
            raise ValueError("A company cannot be merged into itself.")
        source = self.get(source_id)
        target = self.get(target_id)
        if source is None or target is None:
            return None
        if source.status == "merged" or target.status != "active":
            raise ValueError("Only an unmerged company can be merged into an active company.")
        self._session.execute(update(ContactModel).where(ContactModel.user_id == self._user_id, ContactModel.company_id == source.id).values(company_id=target.id, company=target.name, updated_at=now_utc()))
        source.status = "merged"
        source.merged_into_id = target.id
        source.archived_at = now_utc()
        source.updated_at = now_utc()
        self._session.commit()
        return self._summary(source, 0)

    def delete_unused(self, company_id: str) -> bool | None:
        company = self.get(company_id)
        if company is None:
            return None
        if self.contact_count(company_id):
            return False
        self._session.delete(company)
        self._session.commit()
        return True

    def contact_count(self, company_id: str) -> int:
        return int(self._session.scalar(select(func.count(ContactModel.id)).where(ContactModel.user_id == self._user_id, ContactModel.company_id == company_id)) or 0)

    @staticmethod
    def _summary(company: CompanyModel, count: int) -> CompanySummary:
        return CompanySummary(id=company.id, name=company.name, status=company.status, contact_count=count, merged_into_id=company.merged_into_id)  # type: ignore[arg-type]
