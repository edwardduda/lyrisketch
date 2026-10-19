from fastapi import APIRouter, HTTPException

from backend.analysis import DraftAnalysis
from backend.analysis.models import WordProfile
from backend.analysis.phonetics import word_profile
from backend.database import repo
from backend.database.models import Draft

from ..deps import DB, get_or_404
from ..schemas import AnalyzeRequest, RhymeEdit

router = APIRouter(tags=["analysis"])


@router.get("/drafts/{draft_id}/analysis", response_model=DraftAnalysis)
def get_analysis(draft_id: int, db: DB):
    """Stored analysis only; never runs new inference."""
    return repo.draft_analysis(db, get_or_404(db, Draft, draft_id))


def _prepare(body: AnalyzeRequest, db) -> Draft:
    draft = get_or_404(db, Draft, body.draft_id)
    if body.content is not None:
        repo.save_content(db, draft, body.content)
    return draft


@router.post("/analysis/analyze", response_model=DraftAnalysis)
def analyze(body: AnalyzeRequest, db: DB):
    draft = _prepare(body, db)
    repo.analyze_lines(db, draft, body.line_numbers)
    db.commit()
    return repo.draft_analysis(db, draft)


@router.post("/analysis/compare", response_model=DraftAnalysis)
def compare(body: AnalyzeRequest, db: DB):
    """Analyze the selected lines and their scaffold counterparts, then compare.

    The selection is widened to whole sections so rhyme partners have profiles too.
    """
    draft = _prepare(body, db)
    scaffold = repo.scaffold_for(db, draft.song_id)
    if scaffold is None or scaffold.id == draft.id:
        raise HTTPException(409, "Comparison needs a different draft marked as the scaffold")
    lines = repo.section_line_numbers(draft, body.line_numbers)
    repo.analyze_lines(db, draft, lines)
    ref_lines = repo.aligned_line_numbers(draft, scaffold, lines)
    repo.analyze_lines(db, scaffold, repo.section_line_numbers(scaffold, ref_lines))
    db.commit()
    return repo.draft_analysis(db, draft)


@router.put("/drafts/{draft_id}/rhymes", response_model=DraftAnalysis)
def edit_rhyme(draft_id: int, body: RhymeEdit, db: DB):
    draft = get_or_404(db, Draft, draft_id)
    repo.set_rhyme_override(db, draft, body.align_key, body.group, body.type)
    db.commit()
    return repo.draft_analysis(db, draft)


@router.get("/analysis/word/{word}", response_model=WordProfile)
def lookup_word(word: str):
    return word_profile(word, 0, len(word))
