from fastapi import APIRouter, Depends
from fastapi.responses import JSONResponse
from sqlalchemy.orm import Session

from ai_todo_api.auth.context import CurrentUser
from ai_todo_api.auth.deps import get_current_user
from ai_todo_api.db.session import get_db
from ai_todo_api.errors import ErrorCode, wire_code
from ai_todo_api.modules.companies.repository import CompanyRepository
from ai_todo_api.modules.companies.schemas import CompanyDetailResult, CompanyListResult, CreateCompanyInput, DeleteCompanyResult, MergeCompanyInput, UpdateCompanyInput
from ai_todo_api.schemas import ApiError, ApiResponse, ErrorResponse

router = APIRouter(prefix="/v1/companies", tags=["companies"])


def error(status: int, code: ErrorCode, message: str) -> JSONResponse:
    return JSONResponse(status_code=status, content=ErrorResponse(error=ApiError(code=wire_code(code), message=message)).model_dump(by_alias=True))


@router.get("")
def list_companies(q: str | None = None, include_archived: bool = False, db: Session = Depends(get_db), user: CurrentUser = Depends(get_current_user)) -> ApiResponse[CompanyListResult]:
    items = CompanyRepository(db, user.id).list(query=q, include_archived=include_archived)
    return ApiResponse(data=CompanyListResult(items=items, total_count=len(items)))


@router.post("")
def create_company(input_data: CreateCompanyInput, db: Session = Depends(get_db), user: CurrentUser = Depends(get_current_user)) -> JSONResponse:
    try:
        company = CompanyRepository(db, user.id).create(input_data.name)
    except ValueError as exc:
        return error(400, ErrorCode.VAL_INVALID_INPUT, str(exc))
    return JSONResponse(status_code=201, content=ApiResponse(data=CompanyDetailResult(company=company)).model_dump(by_alias=True))


@router.patch("/{company_id}")
def update_company(company_id: str, input_data: UpdateCompanyInput, db: Session = Depends(get_db), user: CurrentUser = Depends(get_current_user)) -> JSONResponse:
    try:
        company = CompanyRepository(db, user.id).rename(company_id, input_data.name)
    except ValueError as exc:
        return error(409, ErrorCode.VAL_INVALID_INPUT, str(exc))
    if company is None:
        return error(404, ErrorCode.BIZ_NOT_FOUND, f"Company {company_id} was not found.")
    return JSONResponse(status_code=200, content=ApiResponse(data=CompanyDetailResult(company=company)).model_dump(by_alias=True))


@router.post("/{company_id}/archive")
def archive_company(company_id: str, db: Session = Depends(get_db), user: CurrentUser = Depends(get_current_user)) -> JSONResponse:
    company = CompanyRepository(db, user.id).set_archived(company_id, True)
    if company is None:
        return error(404, ErrorCode.BIZ_NOT_FOUND, f"Company {company_id} was not found.")
    return JSONResponse(status_code=200, content=ApiResponse(data=CompanyDetailResult(company=company)).model_dump(by_alias=True))


@router.post("/{company_id}/restore")
def restore_company(company_id: str, db: Session = Depends(get_db), user: CurrentUser = Depends(get_current_user)) -> JSONResponse:
    company = CompanyRepository(db, user.id).set_archived(company_id, False)
    if company is None:
        return error(404, ErrorCode.BIZ_NOT_FOUND, f"Company {company_id} was not found.")
    return JSONResponse(status_code=200, content=ApiResponse(data=CompanyDetailResult(company=company)).model_dump(by_alias=True))


@router.post("/{company_id}/merge")
def merge_company(company_id: str, input_data: MergeCompanyInput, db: Session = Depends(get_db), user: CurrentUser = Depends(get_current_user)) -> JSONResponse:
    try:
        company = CompanyRepository(db, user.id).merge(company_id, input_data.target_company_id)
    except ValueError as exc:
        return error(400, ErrorCode.VAL_INVALID_INPUT, str(exc))
    if company is None:
        return error(404, ErrorCode.BIZ_NOT_FOUND, "Source or target company was not found.")
    return JSONResponse(status_code=200, content=ApiResponse(data=CompanyDetailResult(company=company)).model_dump(by_alias=True))


@router.delete("/{company_id}")
def delete_company(company_id: str, db: Session = Depends(get_db), user: CurrentUser = Depends(get_current_user)) -> JSONResponse:
    result = CompanyRepository(db, user.id).delete_unused(company_id)
    if result is None:
        return error(404, ErrorCode.BIZ_NOT_FOUND, f"Company {company_id} was not found.")
    if result is False:
        return error(409, ErrorCode.VAL_INVALID_INPUT, "Company is in use; archive or merge it instead.")
    return JSONResponse(status_code=200, content=ApiResponse(data=DeleteCompanyResult(id=company_id)).model_dump(by_alias=True))
