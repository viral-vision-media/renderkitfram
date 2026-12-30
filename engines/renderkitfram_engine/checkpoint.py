from __future__ import annotations

import json
import os
from pathlib import Path
from typing import Any


class CheckpointStore:
    """Atomic JSON checkpoint store enabling interrupted long-form renders to resume cleanly."""

    def __init__(self, job_dir: Path) -> None:
        self.job_dir = job_dir
        self.path = job_dir / "checkpoint.json"
        self.job_dir.mkdir(parents=True, exist_ok=True)
        self.state: dict[str, Any] = self._load()

    def _load(self) -> dict[str, Any]:
        if self.path.exists():
            try:
                return json.loads(self.path.read_text(encoding="utf-8"))
            except json.JSONDecodeError:
                pass
        return {
            "completedChunks": {},  # profile_id -> {chunk_index_str: {"path": ..., "sha256": ..., "frameCount": ...}}
            "audioStems": {},
            "completedFormats": {},
            "metadata": {},
        }

    def save(self) -> None:
        tmp = self.path.with_suffix(".json.tmp")
        tmp.write_text(json.dumps(self.state, indent=2, sort_keys=True), encoding="utf-8")
        os.replace(tmp, self.path)

    def get_chunk(self, profile_id: str, chunk_index: int) -> dict[str, Any] | None:
        prof = self.state.setdefault("completedChunks", {}).get(profile_id, {})
        entry = prof.get(str(chunk_index))
        if not entry:
            return None
        chunk_path = Path(entry["path"])
        if not chunk_path.exists() or chunk_path.stat().st_size == 0:
            return None
        return entry

    def mark_chunk_done(
        self, profile_id: str, chunk_index: int, chunk_path: Path, sha256: str, frame_count: int
    ) -> None:
        prof = self.state.setdefault("completedChunks", {}).setdefault(profile_id, {})
        prof[str(chunk_index)] = {
            "path": str(chunk_path),
            "sha256": sha256,
            "frameCount": frame_count,
        }
        self.save()

    def set_audio(self, key: str, path: Path) -> None:
        self.state.setdefault("audioStems", {})[key] = str(path)
        self.save()

    def get_audio(self, key: str) -> Path | None:
        raw = self.state.get("audioStems", {}).get(key)
        if not raw:
            return None
        p = Path(raw)
        return p if p.exists() and p.stat().st_size > 0 else None

    def mark_format_done(self, profile_id: str, info: dict[str, Any]) -> None:
        self.state.setdefault("completedFormats", {})[profile_id] = info
        self.save()

    def completed_chunk_count(self, profile_id: str) -> int:
        return len(self.state.get("completedChunks", {}).get(profile_id, {}))
