"""Cloudflare adapter. No filesystem database or automatic seeding in production."""

import asyncio
import logging

from fastapi import HTTPException, Request
from fastapi.responses import JSONResponse
from sqlalchemy import select, text
from sqlalchemy.engine import URL
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.orm import Session
from sqlalchemy.pool import NullPool

from backend.database.db import get_session, make_engine
from backend.database.models import Project

from .deps import DB
from .main import create_app

ANALYSIS_UNAVAILABLE = (
    "New lyric analysis is unavailable on this deployment: spaCy is not supported by "
    "the Python Worker runtime. Your lyrics can still be saved and edited."
)


def hyperdrive_engine(binding):
    return make_engine(
        URL.create(
            "postgresql+pg8000",
            username=binding.user,
            password=binding.password,
            host=binding.host,
            port=int(binding.port),
            database=binding.database,
        ),
        schema="songcraft",
        poolclass=NullPool,
        # Hyperdrive terminates TLS; its origin connection must use TLS.
        connect_args={"ssl_context": False, "timeout": 15},
    )


async def cloud_session(request: Request):
    env = request.scope["env"]
    binding = getattr(env, "HYPERDRIVE", None)
    if binding is None:
        raise HTTPException(503, "Supabase is not connected. Configure the HYPERDRIVE binding.")
    engine = hyperdrive_engine(binding)
    try:
        with Session(engine, expire_on_commit=False) as session:
            yield session
    finally:
        engine.dispose()


def create_worker_app():
    app = create_app(initialize_database=False)
    app.dependency_overrides[get_session] = cloud_session
    # Workers' synchronous sockets yield to the event loop. Serialize synchronous
    # ORM calls as recommended by Cloudflare's Python/Hyperdrive documentation.
    db_lock = asyncio.Lock()

    @app.middleware("http")
    async def cloud_requests(request: Request, call_next):
        path = request.url.path
        new_analysis = request.method == "POST" and path in {
            "/api/analysis/analyze",
            "/api/analysis/compare",
        }
        if new_analysis or path.startswith("/api/analysis/word/"):
            return JSONResponse({"detail": ANALYSIS_UNAVAILABLE}, status_code=503)
        async with db_lock:
            return await call_next(request)

    @app.exception_handler(SQLAlchemyError)
    async def database_error(_: Request, exc: SQLAlchemyError):
        logging.getLogger(__name__).warning("Database request failed (%s)", type(exc).__name__)
        return JSONResponse(
            {
                "detail": "Database unavailable. Check the Hyperdrive connection and songcraft schema."
            },
            status_code=503,
        )

    @app.get("/api/health")
    async def health(request: Request):
        return {
            "ok": True,
            "runtime": "cloudflare-python",
            "database_configured": getattr(request.scope["env"], "HYPERDRIVE", None) is not None,
            "analysis_available": False,
        }

    @app.get("/api/ready")
    def ready(db: DB):
        db.execute(text("SELECT 1"))
        db.scalar(select(Project.id).limit(1))
        return {"ok": True}

    return app
