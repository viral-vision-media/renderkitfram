from __future__ import annotations

import hashlib
import json
import os
import shutil
from pathlib import Path
from typing import Any


def sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as f:
        for block in iter(lambda: f.read(1024 * 1024), b""):
            h.update(block)
    return h.hexdigest()


def hash_payload(payload: Any) -> str:
    raw = json.dumps(payload, sort_keys=True, separators=(",", ":"))
    return hashlib.sha256(raw.encode("utf-8")).hexdigest()


def _complete(path: Path, suffix: str) -> bool:
    """A cached file must be a whole file. An MP4 written by FFmpeg ends with its `moov` atom, so a copy that
    was interrupted (OOM kill, full disk, two writers) has no `moov` near the end and is detected here."""
    try:
        size = path.stat().st_size
        if size <= 0:
            return False
        if suffix != ".mp4":
            return True
        with path.open("rb") as fh:
            head = fh.read(12)
            if head[4:8] != b"ftyp":
                return False
            fh.seek(max(0, size - 1_048_576))
            return b"moov" in fh.read()
    except OSError:
        return False


class ContentCache:
    """Content-hash cache for rendered chunks, audio stems, and generated scene HTML.

    Entries are written atomically (copy to a temp file + rename) and validated on lookup; an invalid entry
    is deleted instead of being served, so one truncated file can never poison later renders."""

    def __init__(self, cache_dir: Path) -> None:
        self.cache_dir = cache_dir
        self.cache_dir.mkdir(parents=True, exist_ok=True)

    def path_for(self, namespace: str, key: str, suffix: str) -> Path:
        ns_dir = self.cache_dir / namespace
        ns_dir.mkdir(parents=True, exist_ok=True)
        return ns_dir / f"{key}{suffix}"

    def lookup(self, namespace: str, key: str, suffix: str) -> Path | None:
        p = self.path_for(namespace, key, suffix)
        if not p.exists():
            return None
        if _complete(p, suffix):
            return p
        try:
            p.unlink()
        except OSError:
            pass
        return None

    def store(self, namespace: str, key: str, suffix: str, source: Path) -> Path:
        dst = self.path_for(namespace, key, suffix)
        if source.resolve() == dst.resolve():
            return dst
        tmp = dst.with_name(dst.name + ".tmp")
        try:
            shutil.copy2(source, tmp)
            os.replace(tmp, dst)
        except BaseException:
            tmp.unlink(missing_ok=True)
            raise
        return dst
