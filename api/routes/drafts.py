from fastapi import APIRouter, HTTPException
from sqlalchemy import func, select

from backend.database import repo
from backend.database.models import Draft, Revision, Song, now

from ..deps import DB, get_or_404
from ..schemas import DraftIn, DraftOut, DraftPatch, RevisionOut

router = APIRouter(tags=["drafts"])


@router.post("/songs/{song_id}/drafts", response_model=DraftOut, status_code=201)
def create_draft(song_id: int, body: DraftIn, db: DB):
    song = get_or_404(db, Song, song_id)
    ordinal = (db.scalar(select(func.max(Draft.ordinal)).where(Draft.song_id == song_id)) or 0) + 1
    content = ""
    if body.copy_from is not None:
        content = get_or_404(db, Draft, body.copy_from).content
    t = now()
    draft = Draft(
        song_id=song.id,
        name=body.name or f"Draft {ordinal + 1}",
        ordinal=ordinal,
        content=content,
        created_at=t,
        updated_at=t,
    )
    draft.revisions.append(Revision(content=content, created_at=t))
    db.add(draft)
    song.updated_at = t
    db.commit()
    return draft


@router.get("/drafts/{draft_id}", response_model=DraftOut)
def get_draft(draft_id: int, db: DB):
    return get_or_404(db, Draft, draft_id)


@router.put("/drafts/{draft_id}", response_model=DraftOut)
def update_draft(draft_id: int, body: DraftPatch, db: DB):
    draft = get_or_404(db, Draft, draft_id)
    if body.name is not None:
        draft.name = body.name
    if body.content is not None:
        repo.save_content(db, draft, body.content)
    db.commit()
    return draft


@router.delete("/drafts/{draft_id}", status_code=204)
def delete_draft(draft_id: int, db: DB):
    draft = get_or_404(db, Draft, draft_id)
    if draft.is_scaffold:
        raise HTTPException(409, "Choose another scaffold before deleting this draft")
    db.delete(draft)
    db.commit()


@router.post("/drafts/{draft_id}/scaffold", response_model=DraftOut)
def make_scaffold(draft_id: int, db: DB):
    draft = get_or_404(db, Draft, draft_id)
    current = repo.scaffold_for(db, draft.song_id)
    if current is not None:
        current.is_scaffold = False
    draft.is_scaffold = True
    db.commit()
    return draft


@router.get("/drafts/{draft_id}/revisions", response_model=list[RevisionOut])
def list_revisions(draft_id: int, db: DB):
    return get_or_404(db, Draft, draft_id).revisions


@router.post("/drafts/{draft_id}/revisions/{revision_id}/restore", response_model=DraftOut)
def restore_revision(draft_id: int, revision_id: int, db: DB):
    draft = get_or_404(db, Draft, draft_id)
    revision = get_or_404(db, Revision, revision_id)
    if revision.draft_id != draft.id:
        raise HTTPException(404, "Revision does not belong to this draft")
    repo.save_content(db, draft, revision.content)
    db.commit()
    return draft
