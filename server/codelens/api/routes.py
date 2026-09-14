"""REST API."""
from __future__ import annotations

import asyncio

from fastapi import APIRouter, HTTPException
from fastapi.responses import Response
from starlette.concurrency import run_in_threadpool

from codelens.adapters.base import RunRequest
from codelens.adapters.registry import registry

router = APIRouter(prefix="/api")

# each run is a whole interpreter process; cap how many run at once
_run_slots = asyncio.Semaphore(4)


@router.get("/health")
async def health():
    return {"status": "ok", "service": "codelens"}


@router.get("/languages")
async def languages():
    return {"languages": registry.list()}


@router.post("/run")
async def run(request: RunRequest):
    adapter = registry.get(request.language)
    if adapter is None:
        raise HTTPException(status_code=400, detail=f"Unsupported language: {request.language}")
    info = adapter.info()
    if not info.available:
        raise HTTPException(status_code=400, detail=f"{info.name} is unavailable: {info.reason}")
    async with _run_slots:
        trace = await run_in_threadpool(adapter.run, request)
    # the adapter already produced JSON text; don't re-parse multi-MB traces
    return Response(content=trace, media_type="application/json")
