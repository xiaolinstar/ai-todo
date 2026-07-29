from fastapi.testclient import TestClient


def test_company_lifecycle_and_contact_reference(client: TestClient) -> None:
    created = client.post("/v1/companies", json={"name": " 公司生命周期测试 "})
    assert created.status_code == 201
    company = created.json()["data"]["company"]

    duplicate = client.post("/v1/companies", json={"name": "公司生命周期测试"})
    assert duplicate.status_code == 201
    assert duplicate.json()["data"]["company"]["id"] == company["id"]

    contact = client.post("/v1/contacts", json={"displayName": "公司联系人", "companyId": company["id"]})
    assert contact.status_code == 201
    assert contact.json()["data"]["contact"]["company"] == "公司生命周期测试"
    assert contact.json()["data"]["contact"]["companyId"] == company["id"]

    archived = client.post(f"/v1/companies/{company['id']}/archive")
    assert archived.status_code == 200
    assert archived.json()["data"]["company"]["status"] == "archived"

    rejected = client.post("/v1/contacts", json={"displayName": "不可关联", "companyId": company["id"]})
    assert rejected.status_code == 400
    assert client.delete(f"/v1/companies/{company['id']}").status_code == 409


def test_merge_company_moves_contacts(client: TestClient) -> None:
    source = client.post("/v1/companies", json={"name": "旧公司"}).json()["data"]["company"]
    target = client.post("/v1/companies", json={"name": "新公司"}).json()["data"]["company"]
    contact = client.post("/v1/contacts", json={"displayName": "待迁移", "companyId": source["id"]}).json()["data"]["contact"]

    merged = client.post(f"/v1/companies/{source['id']}/merge", json={"targetCompanyId": target["id"]})
    assert merged.status_code == 200
    assert merged.json()["data"]["company"]["status"] == "merged"

    detail = client.get(f"/v1/contacts/{contact['id']}").json()["data"]["contact"]
    assert detail["companyId"] == target["id"]
    assert detail["company"] == "新公司"
