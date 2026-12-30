from __future__ import annotations

import hashlib
import json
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


class ContentCache:
    """Content-hash cache for rendered chunks, audio stems, and generated scene HTML."""

    def __init__(self, cache_dir: Path) -> None:
        self.cache_dir = cache_dir
        self.cache_dir.mkdir(parents=True, exist_ok=True)

    def path_for(self, namespace: str, key: str, suffix: str) -> Path:
        ns_dir = self.cache_dir / namespace
        ns_dir.mkdir(parents=True, exist_ok=True)
        return ns_dir / f"{key}{suffix}"

    def lookup(self, namespace: str, key: str, suffix: str) -> Path | None:
        p = self.path_for(namespace, key, suffix)
        if p.exists() and p.stat().st_size > 0:
            return p
        return None

    def store(self, namespace: str, key: str, suffix: str, source: Path) -> Path:
        dst = self.path_for(namespace, key, suffix)
        if source.resolve() != dst.resolve():
            shutil.copy2(source, dst)
        return dst
