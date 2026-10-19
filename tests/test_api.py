import os

import pytest
from fastapi.testclient import TestClient
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

os.environ["SONGCRAFT_SEED"] = "0"

from api.main import app
from backend.database.db import get_session, init_db, make_engine
from backend.database.seed import seed_if_empty


@pytest.fixture
def client():
    engine = make_engine("sqlite://", poolclass=StaticPool)  # same FK enforcement as the app
    init_db(engine)
    Session = sessionmaker(bind=engine, expire_on_commit=False)
    with Session() as s:
        seed_if_empty(s)

    def override():
        with Session() as s:
            yield s

    app.dependency_overrides[get_session] = override
    with TestClient(app) as c:
        yield c
    app.dependency_overrides.clear()


def _song(client, title="Another Tomorrow"):
    songs = client.get("/api/songs").json()
    return client.get(f"/api/songs/{next(s for s in songs if s['title'] == title)['id']}").json()


def test_seeded_projects_and_songs(client):
    projects = client.get("/api/projects").json()
    assert [p["name"] for p in projects][:2] == ["Personal Songs", "Road Trip EP"]
    songs = client.get("/api/songs", params={"project_id": projects[0]["id"]}).json()
    assert songs[0]["title"] == "Another Tomorrow"  # most recently edited first
    assert songs[0]["updated_at"].endswith("+00:00")
    assert client.get("/api/songs", params={"q": "velvet"}).json()[0]["title"] == "Velvet Skies"


def test_create_song_has_scaffold(client):
    pid = client.get("/api/projects").json()[1]["id"]
    song = client.post("/api/songs", json={"project_id": pid, "title": "New"}).json()
    assert song["drafts"][0]["is_scaffold"] is True


def test_autosave_creates_and_coalesces_revisions(client):
    draft = _song(client)["drafts"][2]
    client.put(f"/api/drafts/{draft['id']}", json={"content": "[Verse 1]\nOne"})
    client.put(f"/api/drafts/{draft['id']}", json={"content": "[Verse 1]\nOne two"})
    revs = client.get(f"/api/drafts/{draft['id']}/revisions").json()
    assert [r["content"] for r in revs] == ["", "[Verse 1]\nOne two"]
    restored = client.post(f"/api/drafts/{draft['id']}/revisions/{revs[0]['id']}/restore").json()
    assert restored["content"] == ""


def test_analysis_is_explicit_and_persisted(client):
    scaffold = _song(client)["drafts"][0]
    before = client.get(f"/api/drafts/{scaffold['id']}/analysis").json()
    assert all(line["profile"] is None for line in before["lines"])

    result = client.post(
        "/api/analysis/analyze", json={"draft_id": scaffold["id"], "line_numbers": [1, 2]}
    ).json()
    analyzed = [ln for ln in result["lines"] if ln["profile"]]
    assert [ln["position"]["line_number"] for ln in analyzed] == [1, 2]
    assert analyzed[1]["rhyme"]["group"] == analyzed[0]["rhyme"]["group"]  # sky / goodbye

    again = client.get(f"/api/drafts/{scaffold['id']}/analysis").json()
    assert sum(1 for ln in again["lines"] if ln["profile"]) == 2


def test_compare_against_scaffold(client):
    draft2 = _song(client)["drafts"][1]
    result = client.post(
        "/api/analysis/compare", json={"draft_id": draft2["id"], "line_numbers": [3]}
    ).json()
    road = next(ln for ln in result["lines"] if ln["text"].startswith("Footsteps"))
    assert road["comparison"]["components"]["rhyme"] < 0.5
    assert any(e["kind"] == "rhyme" for e in road["comparison"]["explanations"])
    # The selection widened to the whole verse for rhyme context, but not beyond.
    chorus = [ln for ln in result["lines"] if ln["position"]["section"] == "Chorus"]
    assert all(ln["profile"] is None for ln in chorus)


def test_compare_on_scaffold_is_rejected(client):
    scaffold = _song(client)["drafts"][0]
    r = client.post("/api/analysis/compare", json={"draft_id": scaffold["id"]})
    assert r.status_code == 409


def test_rhyme_override_round_trip(client):
    scaffold = _song(client)["drafts"][0]
    client.post("/api/analysis/analyze", json={"draft_id": scaffold["id"]})
    key = "verse 1#1/2"
    result = client.put(
        f"/api/drafts/{scaffold['id']}/rhymes",
        json={"align_key": key, "group": "A", "type": "slant"},
    ).json()
    line = next(ln for ln in result["lines"] if ln["position"]["align_key"] == key)
    assert line["rhyme"]["group"] == "A" and line["rhyme"]["overridden"]
    cleared = client.put(f"/api/drafts/{scaffold['id']}/rhymes", json={"align_key": key}).json()
    line = next(ln for ln in cleared["lines"] if ln["position"]["align_key"] == key)
    assert line["rhyme"]["group"] == "B" and not line["rhyme"]["overridden"]


def test_scaffold_switch_and_delete_guard(client):
    song = _song(client)
    first, second = song["drafts"][0], song["drafts"][1]
    assert client.delete(f"/api/drafts/{first['id']}").status_code == 409
    client.post(f"/api/drafts/{second['id']}/scaffold")
    drafts = _song(client)["drafts"]
    assert [d["is_scaffold"] for d in drafts[:2]] == [False, True]


def test_word_lookup(client):
    body = client.get("/api/analysis/word/tomorrow").json()
    assert len(body["syllables"]) == 3 and body["source"] == "cmudict"


def test_delete_project_removes_its_songs_and_analysis(client):
    projects = client.get("/api/projects").json()
    personal = projects[0]
    song = _song(client)
    client.post("/api/analysis/analyze", json={"draft_id": song["drafts"][0]["id"]})

    assert client.delete(f"/api/projects/{personal['id']}").status_code == 204
    assert personal["id"] not in [p["id"] for p in client.get("/api/projects").json()]
    assert client.get(f"/api/songs/{song['id']}").status_code == 404
    assert client.get(f"/api/drafts/{song['drafts'][0]['id']}/analysis").status_code == 404
    assert client.get("/api/songs", params={"q": "tomorrow"}).json() == []
    # Other projects are untouched.
    assert len(client.get("/api/projects").json()) == len(projects) - 1


def test_delete_missing_project_is_404(client):
    assert client.delete("/api/projects/9999").status_code == 404


def test_delete_song(client):
    song = _song(client, "Velvet Skies")
    assert client.delete(f"/api/songs/{song['id']}").status_code == 204
    assert "Velvet Skies" not in [
        s["title"]
        for s in client.get("/api/songs", params={"project_id": song["project_id"]}).json()
    ]


def test_rename_project(client):
    project = client.get("/api/projects").json()[1]
    renamed = client.patch(f"/api/projects/{project['id']}", json={"name": "Tour Songs"}).json()
    assert renamed["name"] == "Tour Songs"
    assert "Tour Songs" in [p["name"] for p in client.get("/api/projects").json()]


def test_move_song_to_another_project(client):
    projects = client.get("/api/projects").json()
    song = _song(client)
    target = projects[2]["id"]
    moved = client.patch(f"/api/songs/{song['id']}", json={"project_id": target}).json()
    assert moved["project_id"] == target
    in_target = client.get("/api/songs", params={"project_id": target}).json()
    assert song["id"] in [s["id"] for s in in_target]
    in_source = client.get("/api/songs", params={"project_id": song["project_id"]}).json()
    assert song["id"] not in [s["id"] for s in in_source]
    # Drafts and analysis travel with the song.
    assert len(client.get(f"/api/songs/{song['id']}").json()["drafts"]) == len(song["drafts"])


def test_move_song_to_missing_project_is_404(client):
    song = _song(client)
    assert client.patch(f"/api/songs/{song['id']}", json={"project_id": 9999}).status_code == 404
