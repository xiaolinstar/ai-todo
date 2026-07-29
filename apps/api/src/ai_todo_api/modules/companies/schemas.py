from typing import Literal

from ai_todo_api.schemas import CamelModel

CompanyStatus = Literal["active", "archived", "merged"]


class CompanySummary(CamelModel):
    id: str
    name: str
    status: CompanyStatus
    contact_count: int = 0
    merged_into_id: str | None = None


class CompanyListResult(CamelModel):
    items: list[CompanySummary]
    total_count: int


class CompanyDetailResult(CamelModel):
    company: CompanySummary


class CreateCompanyInput(CamelModel):
    name: str


class UpdateCompanyInput(CamelModel):
    name: str


class MergeCompanyInput(CamelModel):
    target_company_id: str


class DeleteCompanyResult(CamelModel):
    id: str
    deleted: bool = True
