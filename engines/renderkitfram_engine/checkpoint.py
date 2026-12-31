from __future__ import annotations

import copy
import fcntl
import json
import os
import threading
from pathlib import Path
from typing import Any

SECTION_KEYS = ("completedChunks", "audioStems", "completedFormats")


def _fresh() -> dict[str, Any]:
    return {"completedChunks": {}, "audioStems": {}, "completedFormats": {}, "metadata": {}}


def _merge_states(disk: dict[str, Any], mine: dict[str, Any], tombstones: set[tuple[str, str]]) -> dict[str, Any]:
    """Union of two writers' views: entries the other writer recorded and this one has not dropped come back.
    `completedChunks` is two levels deep (profile → chunk index)."""
    out = copy.deepcopy(mine)
    for key in SECTION_KEYS:
        cur = out.setdefault(key, {})
        for k, v in (disk.get(key) or {}).items():
            if (key, k) in tombstones:
                continue
            if key == "completedChunks":
                prof = cur.setdefault(k, {})
                for idx, entry in (v or {}).items():
                    if (key, f"{k}/{idx}") not in tombstones:
                        prof.setdefault(idx, entry)
            elif k not in cur:
                cur[k] = v
    out["metadata"] = {**(disk.get("metadata") or {}), **(mine.get("metadata") or {})}
    # an invalidation is never undone by a writer that has not seen it: the newest generation wins
    gen = max(int((disk.get("metadata") or {}).get("formatsGeneration", 0)), int((mine.get("metadata") or {}).get("formatsGeneration", 0)))
    if gen:
        out["metadata"]["formatsGeneration"] = gen
    return out


class CheckpointStore:
    """Atomic JSON checkpoint store enabling interrupted long-form renders to resume cleanly.

    State: completed chunks per profile (path, sha256, frame count), produced audio stems, finished
    export formats and free-form metadata. Writes are atomic (tmp + rename) and merge with what is on disk
    under a file lock, so the parent process and the per-profile children never erase each other's records
    (a parent that last saved before its children finished would otherwise overwrite their chunk entries).

    A store bound to a manifest hash (`manifest_hash=`) resets the state once when the directory holds a
    checkpoint of a different cut: nothing of the previous manifest (chunks, audio, formats) is reused."""

    def __init__(self, job_dir: Path, *, manifest_hash: str | None = None) -> None:
        self.job_dir = job_dir
        self.path = job_dir / "checkpoint.json"
        self.lock_path = job_dir / "checkpoint.lock"
        self.job_dir.mkdir(parents=True, exist_ok=True)
        self._lock = threading.RLock()  # parallel pages within one process mark chunks concurrently
        self._tombstones: set[tuple[str, str]] = set()
        self.state: dict[str, Any] = self._load()
        if manifest_hash:
            self.bind_manifest(manifest_hash)

    def _load(self) -> dict[str, Any]:
        if self.path.exists():
            try:
                return json.loads(self.path.read_text(encoding="utf-8"))
            except json.JSONDecodeError:
                pass
        return _fresh()

    def bind_manifest(self, manifest_hash: str) -> None:
        """Tie the directory to one cut of a manifest; a different cut starts from scratch."""
        with self._lock:
            disk = self._load()
            prev = (disk.get("metadata") or {}).get("manifestHash")
            if prev and prev != manifest_hash:
                stale = sum(len(v) for v in (disk.get("completedChunks") or {}).values()) + len(disk.get("audioStems") or {}) + len(disk.get("completedFormats") or {})
                self.state = _fresh()
                self.state["metadata"] = {"manifestHash": manifest_hash, "superseded": prev, "staleEntriesDiscarded": stale}
                self._tombstones = {("completedChunks", k) for k in (disk.get("completedChunks") or {})}
                self._tombstones |= {("audioStems", k) for k in (disk.get("audioStems") or {})}
                self._tombstones |= {("completedFormats", k) for k in (disk.get("completedFormats") or {})}
            else:
                self.state = disk
                self.state.setdefault("metadata", {})["manifestHash"] = manifest_hash
            self.save()

    def refresh(self) -> None:
        """Re-read the file (other processes may have added records)."""
        with self._lock:
            disk = self._load()
            self.state = _merge_states(disk, self.state, self._tombstones)

    def save(self) -> None:
        with self._lock:
            self._save_locked()

    def _save_locked(self) -> None:
        with open(self.lock_path, "a+") as lf:
            try:
                fcntl.flock(lf, fcntl.LOCK_EX)
            except (AttributeError, OSError):  # non-POSIX: proceed without a file lock (single writer assumed)
                lf = None  # type: ignore[assignment]
            try:
                disk = self._load() if self.path.exists() else None
                if disk is not None:
                    self.state = _merge_states(disk, self.state, self._tombstones)
                tmp = self.path.with_suffix(".json.tmp")
                tmp.write_text(json.dumps(self.state, indent=2, sort_keys=True), encoding="utf-8")
                os.replace(tmp, self.path)
            finally:
                self._tombstones.clear()  # the merged file no longer carries what was dropped
                if lf is not None:
                    try:
                        fcntl.flock(lf, fcntl.LOCK_UN)
                    except (AttributeError, OSError):
                        pass
                    lf.close()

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
        self.refresh()  # see what the render children recorded on disk before deciding what to delete
        removed = 0
        for e in self.chunks_for(profile_id):
            p = Path(e["path"])
            if p.exists():
                p.unlink()
                removed += 1
        self.state["completedChunks"].pop(profile_id, None)
        self._tombstones.add(("completedChunks", profile_id))
        self.save()
        return removed

    # ---- audio --------------------------------------------------------------
    def set_audio(self, key: str, path: Path) -> None:
        with self._lock:
            self.state.setdefault("audioStems", {})[key] = str(path)
            self._save_locked()

    def get_audio(self, key: str) -> Path | None:
        raw = self.state.get("audioStems", {}).get(key)
        if not raw:
            return None
        p = Path(raw)
        return p if p.exists() and p.stat().st_size > 0 else None

    def drop_audio(self, key: str) -> None:
        with self._lock:
            self.state.get("audioStems", {}).pop(key, None)
            self._tombstones.add(("audioStems", key))
            self._save_locked()

    # ---- formats ------------------------------------------------------------
    def drop_formats(self) -> int:
        """Invalidate every finished master. They were muxed with an earlier audio master: when the audio was
        regenerated (stems missing, a new pass with an updated mixer) every finished format must be assembled again
        instead of being reported as done with the old soundtrack. A generation counter makes this robust against a
        sibling process that still holds the old entries and saves them back: an entry only counts when it was
        written in the current generation."""
        with self._lock:
            keys = list(self.state.get("completedFormats", {}))
            self.state["completedFormats"] = {}
            self.state.setdefault("metadata", {})["formatsGeneration"] = self._generation() + 1
            self._save_locked()
        return len(keys)

    def _generation(self) -> int:
        return int(self.state.get("metadata", {}).get("formatsGeneration", 0))

    def mark_format_done(self, profile_id: str, info: dict[str, Any]) -> None:
        with self._lock:
            self.state.setdefault("completedFormats", {})[profile_id] = {**info, "generation": self._generation()}
            self._save_locked()

    def valid_formats(self) -> dict[str, dict[str, Any]]:
        """The finished masters of the current generation (stale entries of an earlier audio are ignored)."""
        gen = self._generation()
        return {k: v for k, v in self.state.get("completedFormats", {}).items() if int(v.get("generation", -1)) == gen}

    def format_done(self, profile_id: str) -> dict[str, Any] | None:
        entry = self.valid_formats().get(profile_id)
        if entry and entry.get("videoPath") and Path(entry["videoPath"]).exists():
            return entry
        return None

    # ---- snapshot for progress reporting ------------------------------------
    def snapshot(self) -> dict[str, Any]:
        return {
            "completedChunks": {pid: {k: {"sha256": v.get("sha256"), "frameCount": v.get("frameCount")} for k, v in prof.items()} for pid, prof in self.state.get("completedChunks", {}).items()},
            "audioDone": sorted(self.state.get("audioStems", {}).keys()),
            "completedFormats": sorted(self.valid_formats().keys()),
        }
