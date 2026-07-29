from uuid import uuid4

from ai_todo_api.common.time import now_utc
from ai_todo_api.db.models import ContactAliasModel, ContactMethodModel, ContactModel
from ai_todo_api.modules.contacts.handles import build_handle_seed, normalize_handle
from ai_todo_api.modules.contacts.repository import (
    ContactRepository,
    contact_to_detail,
    contact_to_summary,
    normalize_method_value,
    normalize_text,
)
from ai_todo_api.modules.contacts.schemas import (
    ContactDetail,
    ContactListResult,
    ContactSummary,
    CreateContactInput,
    UpdateContactInput,
)
from ai_todo_api.modules.companies.repository import CompanyRepository


class ContactNotFoundError(Exception):
    pass


class ContactService:
    def __init__(self, repository: ContactRepository, user_id: str) -> None:
        self._repository = repository
        self._user_id = user_id

    def create(self, input_data: CreateContactInput) -> ContactDetail:
        display_name = input_data.display_name.strip()
        if not display_name:
            raise ValueError("Contact display name is required.")

        explicit_handle = _clean_optional(input_data.handle)
        handle = (
            _manual_handle(explicit_handle, self._repository)
            if explicit_handle
            else self._repository.next_available_handle(build_handle_seed(display_name))
        )

        now = now_utc()
        company_id, company_name = self._resolve_company(input_data.company_id, input_data.company)
        contact = ContactModel(
            id=f"contact_{uuid4().hex[:12]}",
            user_id=self._user_id,
            handle=handle,
            handle_source="manual" if explicit_handle else "generated",
            display_name=display_name,
            nickname=_clean_optional(input_data.nickname),
            company=company_name,
            company_id=company_id,
            title=_clean_optional(input_data.title),
            notes=_clean_optional(input_data.notes),
            source="manual",
            created_at=now,
            updated_at=now,
        )

        methods = input_data.methods
        primary_seen: set[str] = set()
        for method in methods:
            value = method.value.strip()
            if not value:
                continue

            is_primary = method.is_primary or method.type not in primary_seen
            if is_primary:
                primary_seen.add(method.type)

            contact.methods.append(
                ContactMethodModel(
                    id=f"cm_{uuid4().hex[:12]}",
                    user_id=self._user_id,
                    type=method.type,
                    label=_clean_optional(method.label),
                    value=value,
                    normalized_value=normalize_method_value(method.type, value),
                    is_primary=is_primary,
                    created_at=now,
                    updated_at=now,
                )
            )

        alias_values = _unique_aliases([*input_data.aliases, input_data.nickname])
        for alias in alias_values:
            contact.aliases.append(
                ContactAliasModel(
                    id=f"ca_{uuid4().hex[:12]}",
                    user_id=self._user_id,
                    alias=alias,
                    normalized_alias=normalize_text(alias),
                    created_at=now,
                )
            )

        return contact_to_detail(self._repository.add(contact))

    def update(self, contact_id: str, input_data: UpdateContactInput) -> ContactDetail:
        contact = self._repository.get(contact_id)
        if contact is None:
            raise ContactNotFoundError(contact_id)

        updates = input_data.model_dump(exclude_unset=True)
        if not updates:
            raise ValueError("At least one field is required to update a contact.")

        now = now_utc()

        if "display_name" in updates:
            display_name = (updates["display_name"] or "").strip()
            if not display_name:
                raise ValueError("Contact display name cannot be empty.")
            contact.display_name = display_name

        if "handle" in updates:
            explicit_handle = _clean_optional(updates["handle"])
            if not explicit_handle:
                raise ValueError("Contact handle cannot be empty.")
            handle = normalize_handle(explicit_handle)
            if not handle:
                raise ValueError("Contact handle must contain letters or numbers.")
            if self._repository.handle_exists(handle, exclude_contact_id=contact.id):
                raise ValueError(f"Contact handle '{handle}' is already used.")
            contact.handle = handle
            contact.handle_source = "manual"

        for field in ("nickname", "title", "notes"):
            if field in updates:
                setattr(contact, field, _clean_optional(updates[field]))

        if "company_id" in updates or "company" in updates:
            contact.company_id, contact.company = self._resolve_company(
                updates.get("company_id"), updates.get("company")
            )

        if "methods" in updates:
            contact.methods.clear()
            primary_seen: set[str] = set()
            for method in input_data.methods or []:
                value = method.value.strip()
                if not value:
                    continue
                is_primary = method.is_primary or method.type not in primary_seen
                if is_primary:
                    primary_seen.add(method.type)
                contact.methods.append(
                    ContactMethodModel(
                        id=f"cm_{uuid4().hex[:12]}",
                        user_id=self._user_id,
                        type=method.type,
                        label=_clean_optional(method.label),
                        value=value,
                        normalized_value=normalize_method_value(method.type, value),
                        is_primary=is_primary,
                        created_at=now,
                        updated_at=now,
                    )
                )

        if "aliases" in updates:
            contact.aliases.clear()
            for alias in _unique_aliases(updates["aliases"] or []):
                contact.aliases.append(
                    ContactAliasModel(
                        id=f"ca_{uuid4().hex[:12]}",
                        user_id=self._user_id,
                        alias=alias,
                        normalized_alias=normalize_text(alias),
                        created_at=now,
                    )
                )

        contact.updated_at = now
        return contact_to_detail(self._repository.save(contact))

    def list_contacts(
        self,
        query: str | None = None,
        *,
        limit: int | None = None,
        cursor: str | None = None,
    ) -> ContactListResult:
        if cursor and limit is None:
            limit = 50
        page = self._repository.search(query, limit=limit, cursor=cursor)
        return ContactListResult(
            items=[contact_to_summary(contact) for contact in page.items],
            total_count=page.total_count,
            next_cursor=page.next_cursor,
            has_more=page.has_more,
        )

    def search(self, query: str | None = None, limit: int = 20) -> list[ContactSummary]:
        return self.list_contacts(query, limit=limit).items

    def get(self, contact_id: str) -> ContactDetail:
        contact = self._repository.get(contact_id)
        if contact is None:
            raise ContactNotFoundError(contact_id)
        return contact_to_detail(contact)

    def delete(self, contact_id: str) -> str:
        contact = self._repository.get(contact_id)
        if contact is None:
            raise ContactNotFoundError(contact_id)
        return self._repository.delete(contact)

    def _resolve_company(self, company_id: str | None, legacy_name: str | None) -> tuple[str | None, str | None]:
        companies = CompanyRepository(self._repository._session, self._user_id)
        if company_id:
            company = companies.get(company_id)
            if company is None or company.status != "active":
                raise ValueError("Company must belong to the current user and be active.")
            return company.id, company.name
        cleaned = _clean_optional(legacy_name)
        if not cleaned:
            return None, None
        # Backward-compatible clients may still send a name; normalize it into the vocabulary.
        summary = companies.create(cleaned)
        return summary.id, summary.name


def _clean_optional(value: str | None) -> str | None:
    if value is None:
        return None
    cleaned = value.strip()
    return cleaned or None


def _manual_handle(value: str, repository: ContactRepository) -> str:
    handle = normalize_handle(value)
    if not handle:
        raise ValueError("Contact handle must contain letters or numbers.")
    if repository.handle_exists(handle):
        raise ValueError(f"Contact handle '{handle}' is already used.")
    return handle


def _unique_aliases(values: list[str | None]) -> list[str]:
    aliases: list[str] = []
    seen: set[str] = set()

    for value in values:
        cleaned = _clean_optional(value)
        if not cleaned:
            continue
        normalized = normalize_text(cleaned)
        if normalized in seen:
            continue
        seen.add(normalized)
        aliases.append(cleaned)

    return aliases
