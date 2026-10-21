"""ORM tables: projects, songs, drafts, revisions, persisted analysis profiles, rhyme edits."""

from datetime import UTC, datetime

from sqlalchemy import ForeignKey, String, Text, UniqueConstraint
from sqlalchemy.orm import Mapped, mapped_column, relationship

from .db import Base


def now() -> datetime:
    """Naive UTC (SQLite drops tz info); the API marks it as UTC when serializing."""
    return datetime.now(UTC).replace(tzinfo=None)


# The frontend caches records by id, so a deleted id must never be handed out again.
NO_ID_REUSE = {"sqlite_autoincrement": True}


class Project(Base):
    __tablename__ = "projects"
    __table_args__ = NO_ID_REUSE

    id: Mapped[int] = mapped_column(primary_key=True)
    name: Mapped[str] = mapped_column(String(120))
    color: Mapped[str] = mapped_column(String(16), default="#7aa2f7")
    sort: Mapped[int] = mapped_column(default=0)
    created_at: Mapped[datetime] = mapped_column(default=now)

    songs: Mapped[list["Song"]] = relationship(
        back_populates="project", cascade="all, delete-orphan"
    )


class Song(Base):
    __tablename__ = "songs"
    __table_args__ = NO_ID_REUSE

    id: Mapped[int] = mapped_column(primary_key=True)
    project_id: Mapped[int] = mapped_column(ForeignKey("projects.id", ondelete="CASCADE"))
    title: Mapped[str] = mapped_column(String(200))
    created_at: Mapped[datetime] = mapped_column(default=now)
    updated_at: Mapped[datetime] = mapped_column(default=now)

    project: Mapped[Project] = relationship(back_populates="songs")
    drafts: Mapped[list["Draft"]] = relationship(
        back_populates="song", cascade="all, delete-orphan", order_by="Draft.ordinal"
    )


class Draft(Base):
    __tablename__ = "drafts"
    __table_args__ = NO_ID_REUSE

    id: Mapped[int] = mapped_column(primary_key=True)
    song_id: Mapped[int] = mapped_column(ForeignKey("songs.id", ondelete="CASCADE"))
    name: Mapped[str] = mapped_column(String(120))
    ordinal: Mapped[int] = mapped_column(default=0)
    content: Mapped[str] = mapped_column(Text, default="")
    is_scaffold: Mapped[bool] = mapped_column(default=False)
    created_at: Mapped[datetime] = mapped_column(default=now)
    updated_at: Mapped[datetime] = mapped_column(default=now)

    song: Mapped[Song] = relationship(back_populates="drafts")
    revisions: Mapped[list["Revision"]] = relationship(
        back_populates="draft", cascade="all, delete-orphan", order_by="Revision.created_at"
    )


class Revision(Base):
    __tablename__ = "revisions"
    __table_args__ = NO_ID_REUSE

    id: Mapped[int] = mapped_column(primary_key=True)
    draft_id: Mapped[int] = mapped_column(ForeignKey("drafts.id", ondelete="CASCADE"))
    content: Mapped[str] = mapped_column(Text)
    created_at: Mapped[datetime] = mapped_column(default=now)

    draft: Mapped[Draft] = relationship(back_populates="revisions")


class LineAnalysis(Base):
    """Persisted line profile, content-addressed by line text so it survives line moves."""

    __tablename__ = "line_analyses"
    __table_args__ = (UniqueConstraint("draft_id", "text_hash"), NO_ID_REUSE)

    id: Mapped[int] = mapped_column(primary_key=True)
    draft_id: Mapped[int] = mapped_column(ForeignKey("drafts.id", ondelete="CASCADE"))
    text_hash: Mapped[str] = mapped_column(String(32), index=True)
    analyzer_version: Mapped[str] = mapped_column(String(40))
    profile_json: Mapped[str] = mapped_column(Text)
    created_at: Mapped[datetime] = mapped_column(default=now)


class RhymeOverride(Base):
    """User-edited rhyme group/type for a line, keyed by its structural align key."""

    __tablename__ = "rhyme_overrides"
    __table_args__ = (UniqueConstraint("draft_id", "align_key"), NO_ID_REUSE)

    id: Mapped[int] = mapped_column(primary_key=True)
    draft_id: Mapped[int] = mapped_column(ForeignKey("drafts.id", ondelete="CASCADE"))
    align_key: Mapped[str] = mapped_column(String(120))
    group_label: Mapped[str | None] = mapped_column(String(8), nullable=True)
    rhyme_type: Mapped[str | None] = mapped_column(String(20), nullable=True)
