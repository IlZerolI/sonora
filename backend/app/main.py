"""SONORA FastAPI application entry point."""
from __future__ import annotations

import asyncio
import logging
from contextlib import asynccontextmanager

from fastapi import FastAPI, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse
from fastapi.staticfiles import StaticFiles

from . import config
from .db import init_db
from .errors import SonoraError
from .gzip import GZipMiddleware
from .routers import analysis, audio, bosnian, classification, jobs, ml, pipelines, speech, system
from .services import job_engine

logger = logging.getLogger("sonora.jobs")


@asynccontextmanager
async def lifespan(app: FastAPI):
    config.ensure_dirs()
    init_db()
    # Start the background job engine: recovers stale state, then starts worker threads and the watchdog.
    status = await asyncio.to_thread(job_engine.engine.start)
    logger.info("Job engine started with %s worker(s)", status.get("workers"))
    try:
        yield
    finally:
        # Graceful shutdown: running handlers are cancelled cooperatively and unfinished jobs return to
        # pending so they are picked up again on the next start. Bounded by JOB_SHUTDOWN_GRACE_SECONDS.
        summary = await asyncio.to_thread(job_engine.engine.stop)
        if summary.get("requeued") or summary.get("stragglers"):
            logger.warning("Job engine stopped: requeued=%s stragglers=%s", summary.get("requeued"), summary.get("stragglers"))


app = FastAPI(
    title="SONORA API",
    version=config.APP_VERSION,
    description=(
        "Audio intelligence and signal-processing laboratory. Local-first processing: uploads stay in the SONORA data directory. "
        "Speech and sound classification require explicitly installed optional models."
    ),
    lifespan=lifespan,
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=["http://localhost:5173", "http://127.0.0.1:5173", "http://localhost:4173", "http://127.0.0.1:4173"],
    allow_origin_regex=r"^https?://(localhost|127\.0\.0\.1)(:\d+)?$",
    allow_credentials=False,
    allow_methods=["*"],
    allow_headers=["*"],
)
# Gzip JSON, HTML, JS and CSS above ~700 bytes. SSE streams and audio files pass through
# untouched: see app/gzip.py for why the stock Starlette middleware is not used here.
app.add_middleware(GZipMiddleware, minimum_size=700, compresslevel=6)


@app.exception_handler(SonoraError)
async def sonora_error_handler(request: Request, exc: SonoraError) -> JSONResponse:
    return JSONResponse(status_code=exc.status_code, content={**exc.extra, "detail": exc.message, "code": exc.code})


@app.exception_handler(ValueError)
async def value_error_handler(request: Request, exc: ValueError) -> JSONResponse:
    return JSONResponse(status_code=400, content={"detail": str(exc), "code": "invalid_input"})


@app.exception_handler(FileNotFoundError)
async def file_not_found_handler(request: Request, exc: FileNotFoundError) -> JSONResponse:
    return JSONResponse(status_code=404, content={"detail": str(exc), "code": "not_found"})


for _router in (system.router, audio.router, analysis.router, bosnian.router, speech.router, classification.router, ml.router, pipelines.router, jobs.router):
    app.include_router(_router)


FRONTEND_DIST = config.ROOT_DIR / "frontend" / "dist"


class FrontendStaticFiles(StaticFiles):
    """Serve the built SPA with cache headers.

    Vite puts a content hash in every file name under `assets/`, so those files can be cached
    forever and never revalidated. `index.html` (and anything else) must be revalidated on
    every load so a rebuilt frontend is picked up immediately.
    """

    async def get_response(self, path: str, scope):  # type: ignore[override]
        response = await super().get_response(path, scope)
        if response.status_code == 200:
            if path.replace("\\", "/").startswith("assets/"):
                response.headers["Cache-Control"] = "public, max-age=31536000, immutable"
            else:
                response.headers["Cache-Control"] = "no-cache"
        return response


if (FRONTEND_DIST / "index.html").is_file():
    app.mount("/", FrontendStaticFiles(directory=str(FRONTEND_DIST), html=True), name="frontend")
else:
    @app.get("/", include_in_schema=False)
    def root() -> dict[str, str]:
        return {
            "name": config.APP_NAME,
            "version": config.APP_VERSION,
            "message": "SONORA API is running. The frontend build was not found at frontend/dist; run the Vite dev server or npm run build.",
            "docs": "/docs",
        }
