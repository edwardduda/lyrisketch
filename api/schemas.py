"""Request/response models for the HTTP API."""

from datetime import UTC, datetime
from typing import Annotated

from pydantic import BaseModel, ConfigDict, PlainSerializer

from backend.analysis.models import RhymeType

UTCDateTime = Annotated[
    datetime, PlainSerializer(lambda d: d.replace(tzinfo=UTC).isoformat(), return_type=str)
]


class ORM(BaseModel):
    model_config = ConfigDict(from_attributes=True)


class ProjectOut(ORM):
    id: int
    name: str
    color: str
    sort: int


class ProjectIn(BaseModel):
    name: str
    color: str = "#7cb4f0"


class ProjectPatch(BaseModel):
    name: str | None = None
    color: str | None = None
    sort: int | None = None


class SongSummary(ORM):
    id: int
    project_id: int
    title: str
    updated_at: UTCDateTime


class DraftSummary(ORM):
    id: int
    name: str
    ordinal: int
    is_scaffold: bool
    updated_at: UTCDateTime


class SongDetail(SongSummary):
    drafts: list[DraftSummary]


class SongIn(BaseModel):
    project_id: int
    title: str = "Untitled"
    content: str = "[Verse 1]\n"


class SongPatch(BaseModel):
    title: str | None = None
    project_id: int | None = None


class DraftOut(DraftSummary):
    song_id: int
    content: str


class DraftIn(BaseModel):
    name: str | None = None
    copy_from: int | None = None


class DraftPatch(BaseModel):
    name: str | None = None
    content: str | None = None


class RevisionOut(ORM):
    id: int
    content: str
    created_at: UTCDateTime


class AnalyzeRequest(BaseModel):
    draft_id: int
    content: str | None = None  # saved first when provided, so analysis sees the latest text
    line_numbers: list[int] | None = None  # None = whole draft


class RhymeEdit(BaseModel):
    align_key: str
    group: str | None = None
    type: RhymeType | None = None
