from __future__ import annotations

import json
import os
import threading
from pathlib import Path
from typing import Any


class CheckpointStore:
    """Atomic JSON checkpoint store enabling interrupted long-form renders to resume cleanly.

    State: completed chunks per profile (path, sha256, frame count), produced audio stems, finished
    export formats and free-form metadata. Writes are atomic (tmp + rename)."""

    def __init__(self, job_dir: Path) -> None:
        self.job_dir = job_dir
        self.path = job_dir / "checkpoint.json"
        self.job_dir.mkdir(parents=True, exist_ok=True)
        self.state: dict[str, Any] = self._load()
        self._lock = threading.RLock()  # parallel pages within one process mark chunks concurrently

    def _load(self) -> dict[str, Any]:
        if self.path.exists():
            try:
                return json.loads(self.path.read_text(encoding="utf-8"))
            except json.JSONDecodeError:
                pass
        return {"completedChunks": {}, "audioStems": {}, "completedFormats": {}, "metadata": {}}

    def save(self) -> None:
        with self._lock:
            self._save_locked()

    def _save_locked(self) -> None:
        tmp = self.path.with_suffix(".json.tmp")
        tmp.write_text(json.dumps(self.state, indent=2, sort_keys=True), encoding="utf-8")
        os.replace(tmp, self.path)

    # ---- chunks -----------------------------------------------------------
    def get_chunk(self, profile_id: str, chunk_index: int) -> dict[str, Any] | None:
        prof = self.state.setdefault("completedChunks", {}).get(profile_id, {})
        entry = prof.get(str(chunk_index))
        if not entry:
            return None
        chunk_path = Path(entry["path"])
        if not chunk_path.exists() or chunk_path.stat().st_size == 0:
            return None
        return entry

    def mark_chunk_done(self, profile_id: str, chunk_index: int, chunk_path: Path, sha256: str, frame_count: int) -> None:
        with self._lock:
            prof = self.state.setdefault("completedChunks", {}).setdefault(profile_id, {})
            prof[str(chunk_index)] = {"path": str(chunk_path), "sha256": sha256, "frameCount": frame_count}
            self._save_locked()

    def chunks_for(self, profile_id: str) -> list[dict[str, Any]]:
        prof = self.state.get("completedChunks", {}).get(profile_id, {})
        return [prof[k] for k in sorted(prof, key=int)]

    def completed_chunk_count(self, profile_id: str) -> int:
        return sum(1 for _ in self.valid_chunks(profile_id))

    def valid_chunks(self, profile_id: str) -> list[dict[str, Any]]:
        return [e for e in self.chunks_for(profile_id) if Path(e["path"]).exists()]

    def cleanup_chunks(self, profile_id: str) -> int:
        """Delete chunk files of a finished profile (the final master supersedes them)."""
        removed = 0
        for e in self.chunks_for(profile_id):
            p = Path(e["path"])
            if p.exists():
                p.unlink()
                removed += 1
        self.state["completedChunks"].pop(profile_id, None)
        self.save()
        return removed

    # ---- audio --------------------------------------------------------------
    def set_audio(self, key: str, path: Path) -> None:
        self.state.setdefault("audioStems", {})[key] = str(path)
        self.save()

    def get_audio(self, key: str) -> Path | None:
        raw = self.state.get("audioStems", {}).get(key)
        if not raw:
            return None
        p = Path(raw)
        return p if p.exists() and p.stat().st_size > 0 else None

    # ---- formats ------------------------------------------------------------
    def mark_format_done(self, profile_id: str, info: dict[str, Any]) -> None:
        self.state.setdefault("completedFormats", {})[profile_id] = info
        self.save()

    def format_done(self, profile_id: str) -> dict[str, Any] | None:
        entry = self.state.get("completedFormats", {}).get(profile_id)
        if entry and entry.get("videoPath") and Path(entry["videoPath"]).exists():
            return entry
        return None

    # ---- snapshot for progress reporting ------------------------------------
    def snapshot(self) -> dict[str, Any]:
        return {
            "completedChunks": {pid: {k: {"sha256": v.get("sha256"), "frameCount": v.get("frameCount")} for k, v in prof.items()} for pid, prof in self.state.get("completedChunks", {}).items()},
            "audioDone": sorted(self.state.get("audioStems", {}).keys()),
            "completedFormats": sorted(self.state.get("completedFormats", {}).keys()),
        }
