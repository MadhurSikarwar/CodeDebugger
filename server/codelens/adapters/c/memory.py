"""Read a stopped debuggee's memory directly (no debugger round trip)."""
from __future__ import annotations

import os
from typing import Optional


class ProcessMemory:
    def __init__(self, pid: int):
        self.pid = pid
        self._handle = None
        self._file = None
        self.cache: dict[tuple[int, int], Optional[bytes]] = {}
        if os.name == "nt":
            import ctypes
            from ctypes import wintypes

            self._ctypes = ctypes
            k32 = ctypes.WinDLL("kernel32", use_last_error=True)
            k32.OpenProcess.restype = wintypes.HANDLE
            k32.OpenProcess.argtypes = [wintypes.DWORD, wintypes.BOOL, wintypes.DWORD]
            k32.ReadProcessMemory.argtypes = [wintypes.HANDLE, ctypes.c_void_p, ctypes.c_void_p,
                                              ctypes.c_size_t, ctypes.POINTER(ctypes.c_size_t)]
            k32.ReadProcessMemory.restype = wintypes.BOOL
            k32.CloseHandle.argtypes = [wintypes.HANDLE]
            self._k32 = k32
            PROCESS_VM_READ, PROCESS_QUERY_LIMITED_INFORMATION = 0x0010, 0x1000
            self._handle = k32.OpenProcess(PROCESS_VM_READ | PROCESS_QUERY_LIMITED_INFORMATION, False, pid)
        else:
            try:
                self._file = open(f"/proc/{pid}/mem", "rb", buffering=0)
            except OSError:
                self._file = None

    @property
    def ok(self) -> bool:
        return bool(self._handle) or self._file is not None

    def new_step(self) -> None:
        self.cache.clear()

    def read(self, addr: int, size: int) -> Optional[bytes]:
        if size <= 0 or addr <= 0 or addr >= 1 << 64:
            return None
        key = (addr, size)
        if key in self.cache:
            return self.cache[key]
        data = self._read(addr, size)
        self.cache[key] = data
        return data

    def _read(self, addr: int, size: int) -> Optional[bytes]:
        if self._handle:
            ctypes = self._ctypes
            buf = ctypes.create_string_buffer(size)
            got = ctypes.c_size_t(0)
            if not self._k32.ReadProcessMemory(self._handle, ctypes.c_void_p(addr), buf, size, ctypes.byref(got)):
                return None
            return buf.raw[: got.value] if got.value == size else None
        if self._file is not None:
            try:
                self._file.seek(addr)
                data = self._file.read(size)
                return data if len(data) == size else None
            except (OSError, ValueError, OverflowError):
                return None
        return None

    def cstring(self, addr: int, limit: int = 1000) -> Optional[bytes]:
        out = bytearray()
        chunk = 64
        while len(out) < limit:
            data = self.read(addr + len(out), chunk)
            if data is None:
                # near the end of a mapped page: fall back to single bytes
                b = self.read(addr + len(out), 1)
                if b is None:
                    return bytes(out) if out else None
                data = b
            nul = data.find(b"\0")
            if nul >= 0:
                out += data[:nul]
                return bytes(out)
            out += data
        return bytes(out[:limit])

    def close(self) -> None:
        if self._handle:
            self._k32.CloseHandle(self._handle)
            self._handle = None
        if self._file is not None:
            self._file.close()
            self._file = None
