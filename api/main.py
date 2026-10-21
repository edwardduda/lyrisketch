"""FastAPI entry point: ``uv run uvicorn api.main:app --reload``."""

import os
from contextlib import asynccontextmanager

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware

from backend.database.db import SessionLocal, init_db
from backend.database.seed import seed_if_empty

from .routes import analysis, drafts, projects, songs


@asynccontextmanager
async def lifespan(_: FastAPI):
    init_db()
    if os.environ.get("SONGCRAFT_SEED", "1") == "1":
        with SessionLocal() as session:
            seed_if_empty(session)
    yield


def create_app(*, initialize_database: bool = True) -> FastAPI:
    app = FastAPI(
        title="LyriSketch API",
        version="0.1.0",
        lifespan=lifespan if initialize_database else None,
    )
    app.add_middleware(
        CORSMiddleware,
        allow_origins=["http://localhost:5173", "http://127.0.0.1:5173"],
        allow_methods=["*"],
        allow_headers=["*"],
    )

    for router in (projects.router, songs.router, drafts.router, analysis.router):
        app.include_router(router, prefix="/api")
    return app


app = create_app()


@app.get("/api/health")
def health():
    return {"ok": True}
