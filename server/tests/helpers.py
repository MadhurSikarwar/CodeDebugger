"""Shared helpers for tracer tests."""
from __future__ import annotations

import json
import os
import textwrap

import pytest

from codelens.adapters.base import RunRequest
from codelens.adapters.registry import registry


def run(language: str, code: str, **kw) -> dict:
    adapter = registry.get(language)
    if language in ("c", "cpp") and os.environ.get("CODELENS_SKIP_NATIVE"):
        pytest.skip("C/C++ tracing is only verified with MinGW gdb on Windows so far")
    info = adapter.info()
    if not info.available:
        pytest.skip(f"{language} unavailable: {info.reason}")
    req = RunRequest(language=language, code=textwrap.dedent(code).lstrip("\n"), **kw)
    trace = json.loads(adapter.run(req))
    if "Smart App Control" in (trace["end"].get("message") or ""):
        pytest.skip("Windows Smart App Control blocked the compiled test program")
    return trace


def top_vars(step: dict) -> dict:
    return dict((name, val) for name, val in step["stack"][-1]["vars"])


def frame_vars(step: dict, index: int) -> dict:
    return dict((name, val) for name, val in step["stack"][index]["vars"])


def meta_by_name(trace: dict, name: str) -> list[dict]:
    return [m for m in trace["frames"].values() if m["name"] == name]


def heap_obj(step: dict, value: dict) -> dict:
    assert value["k"] == "ref", value
    return step["heap"][str(value["id"])]


def steps_in(trace: dict, frame_name: str) -> list[dict]:
    return [s for s in trace["steps"]
            if trace["frames"].get(s["stack"][-1]["id"], {}).get("name") == frame_name]
