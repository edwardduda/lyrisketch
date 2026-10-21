"""Hosted API contract: no local persistence fallback or changed analysis results."""

import subprocess
import sys
from types import SimpleNamespace

from fastapi.testclient import TestClient
from sqlalchemy.orm import Session
from sqlalchemy.pool import NullPool, StaticPool

from api.cloudflare import create_worker_app, hyperdrive_engine
from backend.database.db import get_session, init_db, make_engine
from backend.database.seed import seed_if_empty
from scripts.export_postgres_schema import schema_sql


def client_with_env(app, env=None):
    async def wrapped(scope, receive, send):
        scope["env"] = env or SimpleNamespace()
        await app(scope, receive, send)

    return TestClient(wrapped)


def test_health_is_available_without_database_and_reports_capabilities():
    with client_with_env(create_worker_app()) as client:
        assert client.get("/api/health").json() == {
            "ok": True,
            "runtime": "cloudflare-python",
            "database_configured": False,
            "analysis_available": False,
        }
        assert client.get("/api/projects").status_code == 503
        assert client.get("/api/ready").status_code == 503
        assert client.get("/api/analysis/word/cloud").status_code == 503
        assert client.get("/openapi.json").status_code == 200


def test_hosted_drafts_save_and_unavailable_analysis_does_not_change_content():
    engine = make_engine("sqlite://", poolclass=StaticPool)
    init_db(engine)
    with Session(engine) as session:
        seed_if_empty(session)

    def session_override():
        with Session(engine, expire_on_commit=False) as session:
            yield session

    app = create_worker_app()
    app.dependency_overrides[get_session] = session_override
    with client_with_env(app) as client:
        project = client.get("/api/projects").json()[0]
        song = client.post("/api/songs", json={"project_id": project["id"]}).json()
        draft_id = song["drafts"][0]["id"]
        path = f"/api/drafts/{draft_id}"
        lyrics = "[Verse 1]\nClouds above the city"
        assert client.put(path, json={"content": lyrics}).status_code == 200
        assert client.get(path).json()["content"] == lyrics
        assert client.get(path + "/revisions").json()[-1]["content"] == lyrics
        for action in ("analyze", "compare"):
            result = client.post(
                f"/api/analysis/{action}",
                json={
                    "draft_id": draft_id,
                    "content": "This must not overwrite the saved draft",
                },
            )
            assert result.status_code == 503
            assert "spaCy" in result.json()["detail"]
            assert client.get(path).json()["content"] == lyrics
        analysis = client.get(path + "/analysis").json()
        assert all(line["profile"] is None for line in analysis["lines"])
    engine.dispose()


def test_hyperdrive_uses_postgres_and_private_schema_without_connection_pool():
    binding = SimpleNamespace(
        user="test-user",
        password="test-password",
        host="example.invalid",
        port="5432",
        database="postgres",
    )
    engine = hyperdrive_engine(binding)
    assert engine.url.drivername == "postgresql+pg8000"
    assert engine.url.username == "test-user"
    assert engine.get_execution_options()["schema_translate_map"] == {None: "songcraft"}
    assert isinstance(engine.pool, NullPool)
    engine.dispose()


def test_exported_schema_qualifies_foreign_keys_and_enables_rls():
    sql = schema_sql()
    assert sql.count("CREATE TABLE IF NOT EXISTS songcraft.") == 6
    assert sql.count("ENABLE ROW LEVEL SECURITY") == 6
    assert "REFERENCES songcraft.projects (id)" in sql
    assert "REVOKE ALL ON SCHEMA songcraft FROM PUBLIC" in sql
    assert sql.startswith("BEGIN;") and sql.rstrip().endswith("COMMIT;")


def test_data_api_can_import_without_analysis_dependencies():
    result = subprocess.run(
        [
            sys.executable,
            "-c",
            "import sys; sys.modules['spacy'] = None; sys.modules['syllabify'] = None; import api.cloudflare",
        ],
        capture_output=True,
        text=True,
        check=False,
    )
    assert result.returncode == 0, result.stderr
