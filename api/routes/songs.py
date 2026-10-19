from fastapi import APIRouter
from sqlalchemy import select

from backend.database.models import Draft, Project, Revision, Song, now

from ..deps import DB, get_or_404
from ..schemas import SongDetail, SongIn, SongPatch, SongSummary

router = APIRouter(prefix="/songs", tags=["songs"])


@router.get("", response_model=list[SongSummary])
def list_songs(db: DB, project_id: int | None = None, q: str | None = None):
    query = select(Song).order_by(Song.updated_at.desc())
    if project_id is not None:
        query = query.where(Song.project_id == project_id)
    if q:
        # Match titles or any draft's lyrics.
        like = f"%{q}%"
        query = query.where(Song.title.ilike(like) | Song.drafts.any(Draft.content.ilike(like)))
    return db.scalars(query).all()


@router.post("", response_model=SongDetail, status_code=201)
def create_song(body: SongIn, db: DB):
    get_or_404(db, Project, body.project_id)
    t = now()
    song = Song(project_id=body.project_id, title=body.title, created_at=t, updated_at=t)
    draft = Draft(name="Draft 1", ordinal=0, content=body.content, is_scaffold=True)
    draft.revisions.append(Revision(content=body.content, created_at=t))
    song.drafts.append(draft)
    db.add(song)
    db.commit()
    return song


@router.get("/{song_id}", response_model=SongDetail)
def get_song(song_id: int, db: DB):
    return get_or_404(db, Song, song_id)


@router.patch("/{song_id}", response_model=SongDetail)
def update_song(song_id: int, body: SongPatch, db: DB):
    song = get_or_404(db, Song, song_id)
    if body.project_id is not None:
        get_or_404(db, Project, body.project_id)
    for field, value in body.model_dump(exclude_unset=True).items():
        setattr(song, field, value)
    song.updated_at = now()
    db.commit()
    return song


@router.delete("/{song_id}", status_code=204)
def delete_song(song_id: int, db: DB):
    db.delete(get_or_404(db, Song, song_id))
    db.commit()
