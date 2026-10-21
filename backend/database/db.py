"""SQLite for local use; PostgreSQL for the hosted API."""

import os
from collections.abc import Iterator
from pathlib import Path

from sqlalchemy import create_engine, event
from sqlalchemy.engine import URL, make_url
from sqlalchemy.orm import DeclarativeBase, Session, sessionmaker

DEFAULT_PATH = Path(__file__).resolve().parent / "songcraft.db"
DATABASE_URL = os.environ.get("SONGCRAFT_DB_URL", f"sqlite:///{DEFAULT_PATH}")


class Base(DeclarativeBase):
    pass


def make_engine(url: str | URL = DATABASE_URL, *, schema: str | None = None, **kwargs):
    parsed = make_url(url)
    connect_args = kwargs.pop("connect_args", {})
    if parsed.get_backend_name() == "sqlite":
        connect_args = {"check_same_thread": False, **connect_args}
    engine = create_engine(parsed, connect_args=connect_args, **kwargs)

    if parsed.get_backend_name() == "sqlite":

        @event.listens_for(engine, "connect")
        def _fk_on(dbapi_conn, _):
            dbapi_conn.execute("PRAGMA foreign_keys=ON")

    if schema is not None:
        engine = engine.execution_options(schema_translate_map={None: schema})

    return engine


engine = make_engine()
SessionLocal = sessionmaker(bind=engine, expire_on_commit=False)


def init_db(bind=None) -> None:
    from . import models  # noqa: F401  (register tables)

    Base.metadata.create_all(bind=bind or engine)


def get_session() -> Iterator[Session]:
    with SessionLocal() as session:
        yield session
