"""Maps language ids to adapter instances."""
from __future__ import annotations

from codelens.adapters.base import LanguageAdapter


class AdapterRegistry:
    def __init__(self) -> None:
        self._adapters: dict[str, LanguageAdapter] = {}

    def register(self, adapter: LanguageAdapter) -> None:
        self._adapters[adapter.info().id] = adapter

    def get(self, language: str) -> LanguageAdapter | None:
        return self._adapters.get(language)

    def list(self) -> list[dict]:
        return [a.info().model_dump() for a in self._adapters.values()]


registry = AdapterRegistry()


def _setup() -> None:
    from codelens.adapters.c.adapter import CAdapter, CppAdapter
    from codelens.adapters.java.adapter import JavaAdapter
    from codelens.adapters.javascript.adapter import JavaScriptAdapter, TypeScriptAdapter
    from codelens.adapters.python.adapter import PythonAdapter

    for adapter in (PythonAdapter(), JavaScriptAdapter(), TypeScriptAdapter(), JavaAdapter(), CAdapter(), CppAdapter()):
        registry.register(adapter)


_setup()
