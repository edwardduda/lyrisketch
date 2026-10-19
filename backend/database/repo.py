"""Storage-aware operations: autosave with revisions, profile caching, draft analysis."""

from datetime import timedelta

from sqlalchemy import delete, select
from sqlalchemy.orm import Session

from backend.analysis import (
    ANALYZER_VERSION,
    Annotator,
    DraftAnalysis,
    DraftInput,
    analyze_line,
    build,
    default_annotator,
)
from backend.analysis.models import LineProfile
from backend.analysis.tokenize import line_hash, lyric_lines

from .models import Draft, LineAnalysis, Revision, RhymeOverride, Song, now

REVISION_WINDOW = timedelta(minutes=2)


def scaffold_for(session: Session, song_id: int) -> Draft | None:
    return session.scalar(
        select(Draft).where(Draft.song_id == song_id, Draft.is_scaffold.is_(True))
    )


def save_content(session: Session, draft: Draft, content: str) -> None:
    """Update draft text; snapshot a revision, coalescing edits within REVISION_WINDOW."""
    if content == draft.content:
        return
    draft.content = content
    draft.updated_at = now()
    song = session.get(Song, draft.song_id)
    if song:
        song.updated_at = draft.updated_at
    latest = session.scalar(
        select(Revision)
        .where(Revision.draft_id == draft.id)
        .order_by(Revision.created_at.desc(), Revision.id.desc())
        .limit(1)
    )
    if (
        latest
        and draft.updated_at - latest.created_at < REVISION_WINDOW
        and len(draft.revisions) > 1
    ):
        latest.content = content
    else:
        session.add(Revision(draft_id=draft.id, content=content, created_at=draft.updated_at))


def _cached_profiles(session: Session, draft: Draft) -> dict[str, LineProfile]:
    rows = session.scalars(
        select(LineAnalysis).where(
            LineAnalysis.draft_id == draft.id,
            LineAnalysis.analyzer_version == ANALYZER_VERSION,
        )
    )
    return {r.text_hash: LineProfile.model_validate_json(r.profile_json) for r in rows}


def analyze_lines(
    session: Session,
    draft: Draft,
    line_numbers: list[int] | None = None,
    annotator: Annotator = default_annotator,
) -> int:
    """Compute and persist profiles for the given lines (all lyric lines if None).

    Returns how many lines were newly analyzed (cached ones are reused).
    """
    cached = _cached_profiles(session, draft)
    wanted = set(line_numbers) if line_numbers is not None else None
    fresh = 0
    for pos, text in lyric_lines(draft.content):
        if wanted is not None and pos.line_number not in wanted:
            continue
        h = line_hash(text)
        if h in cached:
            continue
        profile = analyze_line(text, annotator)
        session.execute(
            delete(LineAnalysis).where(
                LineAnalysis.draft_id == draft.id, LineAnalysis.text_hash == h
            )
        )
        session.add(
            LineAnalysis(
                draft_id=draft.id,
                text_hash=h,
                analyzer_version=annotator.version,
                profile_json=profile.model_dump_json(),
            )
        )
        cached[h] = profile
        fresh += 1
    _prune(session, draft)
    return fresh


def _prune(session: Session, draft: Draft) -> None:
    """Drop stored profiles for lines that no longer exist in the draft."""
    live = {line_hash(t) for _, t in lyric_lines(draft.content)}
    session.execute(
        delete(LineAnalysis).where(
            LineAnalysis.draft_id == draft.id, LineAnalysis.text_hash.not_in(live)
        )
    )


def section_line_numbers(draft: Draft, line_numbers: list[int] | None) -> list[int] | None:
    """Expand a selection to every lyric line in the sections it touches (rhyme context)."""
    if line_numbers is None:
        return None
    lines = lyric_lines(draft.content)
    sections = {p.section_index for p, _ in lines if p.line_number in line_numbers}
    return [p.line_number for p, _ in lines if p.section_index in sections]


def aligned_line_numbers(candidate: Draft, scaffold: Draft, line_numbers: list[int] | None):
    """Scaffold line numbers whose align keys match the candidate's selected lines."""
    keys = {
        p.align_key
        for p, _ in lyric_lines(candidate.content)
        if line_numbers is None or p.line_number in line_numbers
    }
    return [p.line_number for p, _ in lyric_lines(scaffold.content) if p.align_key in keys]


def _input(session: Session, draft: Draft) -> DraftInput:
    overrides = {
        o.align_key: (o.group_label, o.rhyme_type)
        for o in session.scalars(select(RhymeOverride).where(RhymeOverride.draft_id == draft.id))
    }
    return DraftInput(draft.content, _cached_profiles(session, draft), overrides)


def draft_analysis(session: Session, draft: Draft) -> DraftAnalysis:
    scaffold = scaffold_for(session, draft.song_id)
    is_scaffold = scaffold is None or scaffold.id == draft.id
    return build(
        _input(session, draft),
        None if is_scaffold else _input(session, scaffold),
        is_scaffold=draft.is_scaffold,
    )


def set_rhyme_override(
    session: Session, draft: Draft, align_key: str, group: str | None, rhyme_type: str | None
) -> None:
    existing = session.scalar(
        select(RhymeOverride).where(
            RhymeOverride.draft_id == draft.id, RhymeOverride.align_key == align_key
        )
    )
    if group is None and rhyme_type is None:
        if existing:
            session.delete(existing)
        return
    if existing is None:
        existing = RhymeOverride(draft_id=draft.id, align_key=align_key)
        session.add(existing)
    existing.group_label, existing.rhyme_type = group, rhyme_type
