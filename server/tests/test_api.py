"""HTTP API tests."""
from __future__ import annotations

from fastapi.testclient import TestClient

from codelens.main import app

client = TestClient(app)


def test_health():
    assert client.get("/api/health").json()["status"] == "ok"


def test_languages_lists_python():
    langs = client.get("/api/languages").json()["languages"]
    assert any(lang["id"] == "python" and lang["monaco"] == "python" for lang in langs)


def test_run_returns_trace():
    r = client.post("/api/run", json={"language": "python", "code": "x = 1\nprint(x)\n"})
    assert r.status_code == 200
    body = r.json()
    assert body["end"]["reason"] == "finished"
    assert body["stdout"] == "1\n"


def test_run_rejects_unknown_language():
    r = client.post("/api/run", json={"language": "cobol", "code": "x"})
    assert r.status_code == 400


def test_run_validates_limits():
    r = client.post("/api/run", json={"language": "python", "code": "x", "maxSteps": 1})
    assert r.status_code == 422
