"""
LanguageAdapter — the contract every language backend implements.

An adapter takes a RunRequest and returns a complete execution trace as a JSON
string (schema: packages/core/src/trace.ts). The frontend does all stepping,
time travel and animation from that trace, so adapters never need live
pause/step plumbing — they only need to record faithfully.

Adding a language means:
  1. Implement LanguageAdapter.run() producing the trace schema
  2. Register it in codelens/adapters/registry.py
"""
from __future__ import annotations

import json
import shutil
from abc import ABC, abstractmethod
from typing import Optional

from pydantic import BaseModel, Field


class Breakpoint(BaseModel):
    line: int = Field(ge=1)
    condition: Optional[str] = Field(default=None, max_length=500)


class RunRequest(BaseModel):
    language: str = "python"
    code: str = Field(max_length=200_000)
    stdin: str = Field(default="", max_length=200_000)
    max_steps: int = Field(default=5000, ge=10, le=100_000, alias="maxSteps")
    timeout_sec: float = Field(default=10.0, ge=1.0, le=60.0, alias="timeoutSec")
    watches: list[str] = Field(default_factory=list, max_length=20)
    breakpoints: list[Breakpoint] = Field(default_factory=list, max_length=500)

    model_config = {"populate_by_name": True}


class LanguageInfo(BaseModel):
    id: str
    name: str
    version: str
    monaco: str
    extension: str
    features: list[str]
    available: bool = True
    reason: Optional[str] = None


class LanguageAdapter(ABC):
    @abstractmethod
    def info(self) -> LanguageInfo: ...

    @abstractmethod
    def run(self, request: RunRequest) -> str:
        """Execute synchronously and return the trace JSON text.

        Called from a worker thread; must enforce its own time limits and must
        always return a schema-valid trace, even on failure.
        """


def error_trace(language: str, reason: str, message: str) -> str:
    """A schema-valid empty trace describing a failure to run at all."""
    return json.dumps({
        "language": language,
        "steps": [],
        "frames": {},
        "stdout": "",
        "stderrRanges": [],
        "end": {"reason": reason, "message": message},
        "watches": [],
        "stats": {"steps": 0, "durationMs": 0, "maxDepth": 0, "calls": 0},
        "compileError": None,
    })


def compile_error_trace(language: str, error: dict, output: str = "") -> str:
    """A trace for a program that failed to compile; `error` matches CompileError."""
    return json.dumps({
        "language": language,
        "steps": [],
        "frames": {},
        "stdout": output,
        "stderrRanges": [[0, len(output)]] if output else [],
        "end": {"reason": "compile_error", "message": f"{error['type']}: {error['msg']}"},
        "watches": [],
        "stats": {"steps": 0, "durationMs": 0, "maxDepth": 0, "calls": 0},
        "compileError": error,
    })


def find_tool(*names: str) -> Optional[str]:
    for name in names:
        path = shutil.which(name)
        if path:
            return path
    return None
