"""Populate an empty database with the projects and songs from the interface mockup."""

from datetime import timedelta

from sqlalchemy import select
from sqlalchemy.orm import Session

from .models import Draft, Project, Revision, Song, now

PROJECTS = [
    ("Personal Songs", "#7cb4f0"),
    ("Road Trip EP", "#9d9cf2"),
    ("Midnight Ideas", "#f08cc0"),
    ("Collabs", "#7fd18b"),
    ("Live Set", "#f4a868"),
    ("Archived", "#8fd0f2"),
]

ANOTHER_TOMORROW = """[Verse 1]
Woke up to a different sky
Same old city, new goodbye
Footsteps echo down the street
Chasing something incomplete

[Pre-Chorus]
I keep the light on in my head
For all the things I never said
Still a little hope, still a little fight
To get me through the night

[Chorus]
Another tomorrow
A little bit closer
To the person I wanna be
Another tomorrow
Same heart, a little braver
Still believing in a better me

[Verse 2]
Different roads but same old dreams
Fading out and coming clean
All the pieces fall in place
In a better time, a better space
"""

# A rewrite pass to compare against the scaffold: some lines fit, some drift.
ANOTHER_TOMORROW_DRAFT_2 = """[Verse 1]
Woke up to a silver sky
Same old city, same goodbye
Footsteps wander down the road
Chasing something incomplete

[Pre-Chorus]
I leave the window open wide
For every word I kept inside
Still a little hope, still a little fight
To carry me through the night

[Chorus]
Another tomorrow
A little bit closer
To the person I'm meant to be
Another tomorrow
Same heart, a little braver
Still believing in a better me
"""

OTHER_SONGS = [
    ("Velvet Skies", timedelta(days=1)),
    ("Glass Houses", timedelta(days=2)),
    ("Same Old Moon", timedelta(days=3)),
    ("Better in Silence", timedelta(days=4)),
    ("North Star", timedelta(days=5)),
    ("Fading Lights", timedelta(days=7)),
    ("Paper Planes", timedelta(days=8)),
]


def _draft(song: Song, name: str, ordinal: int, content: str, scaffold: bool, at) -> Draft:
    draft = Draft(
        song=song,
        name=name,
        ordinal=ordinal,
        content=content,
        is_scaffold=scaffold,
        created_at=at,
        updated_at=at,
    )
    draft.revisions.append(Revision(content=content, created_at=at))
    return draft


def seed_if_empty(session: Session) -> bool:
    if session.scalar(select(Project).limit(1)):
        return False
    t = now()
    projects = [Project(name=n, color=c, sort=i) for i, (n, c) in enumerate(PROJECTS)]
    session.add_all(projects)
    personal = projects[0]

    edited = t - timedelta(hours=2)
    song = Song(project=personal, title="Another Tomorrow", created_at=edited, updated_at=edited)
    _draft(song, "Draft 1", 0, ANOTHER_TOMORROW, True, edited - timedelta(days=1))
    _draft(song, "Draft 2", 1, ANOTHER_TOMORROW_DRAFT_2, False, edited)
    _draft(song, "Draft 3", 2, "", False, edited)
    session.add(song)

    for title, ago in OTHER_SONGS:
        at = t - ago
        other = Song(project=personal, title=title, created_at=at, updated_at=at)
        _draft(other, "Draft 1", 0, "[Verse 1]\n", True, at)
        session.add(other)
    session.commit()
    return True


if __name__ == "__main__":
    from .db import SessionLocal, init_db

    init_db()
    with SessionLocal() as s:
        print("seeded" if seed_if_empty(s) else "database already has data")
