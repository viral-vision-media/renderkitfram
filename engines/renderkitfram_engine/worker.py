"""renderkitfram worker daemon — the production plane's long-running agent.

Protocol (all JSON over HTTPS to the gateway, authenticated with a worker key; worker keys can only
claim jobs, report events and upload artifacts — they never see infrastructure credentials):

    POST /v1/workers/poll            → 200 {job:{jobId, manifest, ...}} | 204 (nothing queued)
    POST /v1/jobs/{id}/events        → {cancel: bool}   (progress / stage / checkpoint / heartbeat)
    POST /v1/jobs/{id}/artifacts     → {url, ...}        (raw body streamed to artifact storage)
    POST /v1/jobs/{id}/done          → {ok}              (final status, report, QC)

The same daemon runs inside Instabox sandboxes (started by the bootstrap) or on any self-hosted
machine, which keeps execution symmetric and lets jobs survive exec time limits."""
from __future__ import annotations

import argparse
import hashlib
import json
import os
import queue as queue_mod
import threading
import time
import traceback
import urllib.error
import urllib.request
from pathlib import Path
from typing import Any, Callable

from . import ENGINE_VERSION
from .checkpoint import CheckpointStore
from .manifest import ProductionManifest
from .pipeline import run_production_pipeline
from .plugins import detect_capabilities, discover_runtime_plugins


class GatewayClient:
    def __init__(self, base_url: str, key: str, timeout: int = 60, worker_id: str | None = None):
        self.base_url = base_url.rstrip("/")
        self.key = key
        self.timeout = timeout
        # stated on uploads/done so a shared-secret self-hosted worker is authenticated as this identity
        self.worker_id = worker_id

    def _request(self, method: str, path: str, *, body: Any = None, raw: Any = None, content_type: str = "application/json", timeout: int | None = None) -> tuple[int, Any]:
        url = f"{self.base_url}{path}"
        data = None
        headers = {"Authorization": f"Bearer {self.key}", "User-Agent": f"renderkitfram-worker/{ENGINE_VERSION}", "Accept": "application/json"}
        if raw is not None:
            data = raw
            headers["Content-Type"] = content_type
        elif body is not None:
            data = json.dumps(body).encode("utf-8")
            headers["Content-Type"] = content_type
        req = urllib.request.Request(url, data=data, method=method, headers=headers)
        try:
            with urllib.request.urlopen(req, timeout=timeout or self.timeout) as resp:
                raw_body = resp.read()
                parsed = json.loads(raw_body) if raw_body else None
                return resp.status, parsed
        except urllib.error.HTTPError as err:
            text = err.read().decode("utf-8", errors="replace")[:500]
            try:
                parsed = json.loads(text) if text else None
            except Exception:
                parsed = {"error": {"message": text}}
            return err.code, parsed
        except (urllib.error.URLError, TimeoutError, OSError) as err:
            return 0, {"error": {"code": "network", "message": str(err)}}

    PART_BYTES = 80 * 1024 * 1024

    def poll(self, capabilities: list[str], max_concurrency: int, load: float, worker_id: str, name: str, engine: dict | None = None) -> tuple[int, Any]:
        return self._request("POST", "/v1/workers/poll", body={"capabilities": capabilities, "maxConcurrency": max_concurrency, "load": load, "workerId": worker_id, "name": name, "engine": engine or {"version": ENGINE_VERSION}})

    def event(self, job_id: str, event: dict[str, Any]) -> tuple[int, Any]:
        return self._request("POST", f"/v1/jobs/{job_id}/events", body=event, timeout=20)

    def upload_artifact(self, job_id: str, path: Path, *, kind: str, profile: str | None, mime: str, sha256: str | None = None, timeout: int = 900) -> tuple[int, Any]:
        """Stream an artifact to the gateway. Files above PART_BYTES go as numbered parts (each under the
        request-body limit) and are assembled server-side into one release asset."""
        import urllib.parse

        size = path.stat().st_size
        digest = sha256 or self._sha256(path)
        common = {"filename": path.name, "kind": kind, "profile": profile or "", "mime": mime, "sha256": digest, **({"workerId": self.worker_id} if self.worker_id else {})}
        if size <= self.PART_BYTES:
            q = urllib.parse.urlencode({**common, "size": size})
            with path.open("rb") as fh:
                return self._request("POST", f"/v1/jobs/{job_id}/artifacts?{q}", raw=iter(lambda: fh.read(1024 * 512), b""), content_type=mime, timeout=timeout)
        parts = -(-size // self.PART_BYTES)
        for i in range(parts):
            start = i * self.PART_BYTES
            end = min(size, start + self.PART_BYTES)
            q = urllib.parse.urlencode({**common, "size": end - start, "part": i + 1, "of": parts})
            with path.open("rb") as fh:
                fh.seek(start)
                remaining = end - start
                def chunks() -> Any:
                    nonlocal remaining
                    while remaining > 0:
                        n = min(1024 * 512, remaining)
                        data = fh.read(n)
                        if not data:
                            break
                        remaining -= len(data)
                        yield data
                st, body = self._request("POST", f"/v1/jobs/{job_id}/artifacts?{q}", raw=chunks(), content_type="application/octet-stream", timeout=timeout)
            if st != 200:
                return st, body
            self.event(job_id, {"type": "publish", "stage": "publish", "message": f"uploaded part {i + 1}/{parts} of {path.name}", "metadata": {"part": i + 1, "of": parts}})
        q = urllib.parse.urlencode({**common, "size": size, "parts": parts})
        return self._request("POST", f"/v1/jobs/{job_id}/assemble?{q}", timeout=timeout)

    @staticmethod
    def _sha256(path: Path) -> str:
        h = hashlib.sha256()
        with path.open("rb") as fh:
            for block in iter(lambda: fh.read(1024 * 1024), b""):
                h.update(block)
        return h.hexdigest()

    def done(self, job_id: str, payload: dict[str, Any]) -> tuple[int, Any]:
        return self._request("POST", f"/v1/jobs/{job_id}/done", body=payload, timeout=60)


class WorkerDaemon:
    def __init__(self, client: GatewayClient, *, worker_id: str, name: str, jobs_dir: Path, cache_dir: Path | None, poll_interval: float, max_concurrency: int, capabilities: list[str] | None = None):
        self.client = client
        self.worker_id = worker_id
        self.name = name
        self.jobs_dir = jobs_dir
        self.cache_dir = cache_dir
        self.poll_interval = max(1.0, poll_interval)
        self.max_concurrency = max(1, max_concurrency)
        self.capabilities = capabilities or detect_capabilities()
        self.active = 0
        self.active_lock = threading.Lock()
        self.stop = threading.Event()
        self.threads: list[threading.Thread] = []
        self._running_jobs: set[str] = set()
        self._guard_at = 0.0
        self._guard_last: dict[str, Any] = {}
        jobs_dir.mkdir(parents=True, exist_ok=True)
        if cache_dir:
            cache_dir.mkdir(parents=True, exist_ok=True)

    # ---- lifecycle ---------------------------------------------------------
    def run(self) -> int:
        print(json.dumps({"ts": time.time(), "msg": "worker online", "workerId": self.worker_id, "capabilities": self.capabilities, "maxConcurrency": self.max_concurrency}), flush=True)
        backoff = 1.0
        while not self.stop.is_set():
            try:
                with self.active_lock:
                    load = self.active / self.max_concurrency
                free = self.max_concurrency - self.active
                if free <= 0:
                    self.disk_guard()
                    time.sleep(self.poll_interval)
                    continue
                status, body = self.client.poll(self.capabilities, self.max_concurrency, load, self.worker_id, self.name)
                backoff = 1.0
                if status == 200 and body and body.get("job"):
                    job = dict(body["job"])
                    job["heartbeatSeconds"] = body.get("heartbeatSeconds")
                    t = threading.Thread(target=self.run_job, args=(job,), name=f"job-{job.get('jobId')}", daemon=True)
                    with self.active_lock:
                        self.active += 1
                    try:
                        t.start()
                    except Exception as err:  # thread exhaustion: the slot must be given back or the daemon polls nothing forever
                        with self.active_lock:
                            self.active -= 1
                        print(json.dumps({"ts": time.time(), "level": "error", "msg": f"could not start job thread: {err}"}), flush=True)
                    else:
                        self.threads.append(t)
                    continue  # poll again immediately: more work may be waiting
                if status >= 400:
                    print(json.dumps({"ts": time.time(), "level": "warn", "msg": "poll failed", "status": status, "error": (body or {}).get("error")}), flush=True)
                    if status == 401 or status == 403:
                        return 2
            except Exception as err:
                print(json.dumps({"ts": time.time(), "level": "error", "msg": f"poll loop error: {err}"}), flush=True)
            time.sleep(self.poll_interval * backoff)
            backoff = min(8.0, backoff * 1.5)
        return 0

    def shutdown(self) -> None:
        self.stop.set()
        for t in self.threads:
            t.join(timeout=5)

    # ---- job execution ---------------------------------------------------------
    def run_job(self, job: dict[str, Any]) -> None:
        job_id = job["jobId"]
        job_dir = self.jobs_dir / job_id
        try:
            job_dir.mkdir(parents=True, exist_ok=True)
        except Exception as err:
            # the slot is still released by the caller's counter (nothing ran); tell the gateway why nothing happened
            try:
                self.client.done(job_id, {"status": "FAILED", **({"workerId": self.worker_id} if getattr(self.client, "worker_id", None) else {}), "errorDetails": {"code": "ENGINE_ERROR", "message": f"cannot create the job directory: {err}", "retryable": True}})
            except Exception:
                pass
            return
        self._running_jobs.add(job_id)
        try:
            self.ensure_disk(job_dir)
        except Exception as err:
            # the disk guard could not make room: hand the job back instead of letting FFmpeg crash half way
            self._running_jobs.discard(job_id)
            try:
                self.client.done(job_id, {"status": "FAILED", **({"workerId": self.worker_id} if getattr(self.client, "worker_id", None) else {}), "errorDetails": {"code": "STORAGE_ERROR", "message": str(err)[:400], "retryable": True}})
            except Exception:
                pass
            print(json.dumps({"ts": time.time(), "level": "error", "msg": f"job not started: {err}", "jobId": job_id}), flush=True)
            return
        # a retried job resumes in the same directory: a CANCEL marker left by an earlier cancellation must not
        # cancel the new attempt the moment it starts
        for stale in list(job_dir.rglob("CANCEL")):
            try: stale.unlink()
            except OSError: pass
        (job_dir / ".running").write_text(str(os.getpid()), encoding="utf-8")  # marker: tells a storage purge this directory is in use
        log_path = job_dir / "worker.log"
        cancel_event = threading.Event()
        last_progress = [0.0]
        last_stage = ["planning"]
        last_percent = [0.0]
        last_message = [""]
        keepalive_stop = threading.Event()

        def log(level: str, msg: str, **extra: Any) -> None:
            rec = {"ts": time.time(), "level": level, "msg": msg, "jobId": job_id, **extra}
            with log_path.open("a", encoding="utf-8") as fh:
                fh.write(json.dumps(rec) + "\n")
            print(json.dumps(rec), flush=True)

        # Events are delivered by a sender thread: a synchronous HTTPS round trip per event (~1.3 s to the gateway)
        # would otherwise stall the pipeline between stages — ~15 s per short clip. Order is kept (FIFO); progress
        # events are coalesced; everything is flushed before `done`.
        event_q: "queue_mod.Queue[dict[str, Any] | None]" = queue_mod.Queue()
        progress_pending = [False]

        def sender() -> None:
            while True:
                ev = event_q.get()
                try:
                    if ev is None:
                        return
                    kind = ev.get("type")
                    if ev.get("stage"):
                        last_stage[0] = str(ev["stage"])
                    if isinstance(ev.get("percent"), (int, float)):
                        last_percent[0] = float(ev["percent"])
                    if ev.get("message"):
                        last_message[0] = str(ev["message"])
                    if kind == "progress":
                        progress_pending[0] = False
                        now = time.time()
                        if now - last_progress[0] < 1.5:
                            continue
                        last_progress[0] = now
                    status, body = self.client.event(job_id, ev)
                    if status == 200 and body and body.get("cancel"):
                        (job_dir / "CANCEL").write_text("cancel", encoding="utf-8")
                        cancel_event.set()
                        log("info", "cancel requested by gateway")
                except Exception as err:
                    log("warn", f"event delivery failed: {err}")

        def on_event(ev: dict[str, Any]) -> None:
            if ev.get("type") == "progress":
                if progress_pending[0] or event_q.qsize() > 8:
                    return  # one progress event in flight is enough; checkpoints and stages are never dropped
                progress_pending[0] = True
            event_q.put(ev)

        def flush_events() -> None:
            """Deliver every event queued so far (checkpoints, stages) before the job is closed."""
            event_q.put(None)  # sentinel: the sender exits after everything queued before it
            sender_thread.join(timeout=120)

        sender_thread = threading.Thread(target=sender, name=f"events-{job_id}", daemon=True)
        sender_thread.start()

        def keepalive() -> None:
            # Lease keep-alive: long phases (minutes of narration synthesis, QC of a 10-minute master, large
            # uploads) would otherwise look like a dead worker to the gateway's stale-heartbeat reconciler.
            hb = job.get("heartbeatSeconds")
            interval = max(5.0, float(hb) * 0.25) if hb else 20.0
            while not keepalive_stop.wait(interval):
                if cancel_event.is_set():
                    return
                try:
                    status, body = self.client.event(job_id, {"type": "heartbeat", "stage": last_stage[0], "percent": last_percent[0], "message": last_message[0] or "worker keep-alive"})
                    if status == 200 and body and body.get("cancel"):
                        (job_dir / "CANCEL").write_text("cancel", encoding="utf-8")
                        cancel_event.set()
                        log("info", "cancel requested by gateway")
                except Exception as err:
                    log("warn", f"keep-alive delivery failed: {err}")

        threading.Thread(target=keepalive, name=f"keepalive-{job_id}", daemon=True).start()

        try:
            manifest = ProductionManifest.model_validate(job["manifest"])
            log("info", f"job claimed: {manifest.title!r} {manifest.totalFrames} frames @ {manifest.fps} FPS, profiles: {[p.aspectRatio for p in manifest.profiles]}")
            report = run_production_pipeline(
                manifest, job_dir, on_event=on_event, heartbeat=lambda: None, cancel_event=cancel_event, cache_dir=self.cache_dir,
                stop_after_chunks=job.get("stopAfterChunks"),
            )
            status = report.get("status")
            if status == "CANCELLED":
                flush_events(); st, _ = self.client.done(job_id, {"status": "CANCELLED", "report": report})
                log("info", "job cancelled")
                if st == 200:
                    self.purge_job(job_dir)
                return
            if status in ("PARTIAL_CHECKPOINT", "PARTIALLY_COMPLETED"):
                # checkpoint test or interruption: report checkpoint, leave for resume
                cp = CheckpointStore(job_dir).snapshot()
                self.client.event(job_id, {"type": "checkpoint", "stage": "render", "checkpoint": cp, "message": "partial render checkpointed"})
                flush_events(); self.client.done(job_id, {"status": "PARTIALLY_COMPLETED", "report": report, "checkpoint": cp})
                log("info", "job partially completed (checkpoint saved)")
                return
            artifacts, errors = [], []
            publish = bool(manifest.output.publishToGithubRelease)
            if not publish:
                # no release storage requested: keep the masters on the worker and report their local paths
                for pid, entry in report.get("formats", {}).items():
                    if entry.get("videoPath") and Path(entry["videoPath"]).exists():
                        artifacts.append({"id": f"{job_id}:{pid}:video", "kind": "video", "profileId": pid, "filename": Path(entry["videoPath"]).name, "sizeBytes": Path(entry["videoPath"]).stat().st_size, "localPath": entry["videoPath"], "sha256": GatewayClient._sha256(Path(entry["videoPath"]))})
                self.client.event(job_id, {"type": "publish", "stage": "publish", "message": "publishToGithubRelease=false — masters kept locally, nothing uploaded"})
            for pid, entry in ([] if not publish else report.get("formats", {}).items()):
                uploads = [("videoPath", "video", "video/mp4"), ("thumbnailPath", "thumbnail", "image/jpeg"), ("previewPath", "preview", "video/mp4"), ("qcReportPath", "qc_report", "application/json")]
                if manifest.output.preserveStems:
                    uploads += [("audioMaster", "audio_master", "audio/wav")]
                for key, kind, mime in uploads:
                    if key == "audioMaster":
                        p = Path(report["audioMasterPath"])
                    elif key == "qcReportPath":
                        p = Path(entry[key])
                    else:
                        p = Path(entry[key]) if entry.get(key) else None
                    if not p or not p.exists() or p.stat().st_size == 0:
                        continue
                    if kind == "video" and entry.get("status") != "COMPLETED":
                        continue
                    st, body = self.client.upload_artifact(job_id, p, kind=kind, profile=pid if kind != "audio_master" else None, mime=mime)
                    if st == 200 and body and body.get("url"):
                        artifacts.append({**body, "kind": kind, "profileId": pid, "filename": p.name, "sizeBytes": p.stat().st_size})
                    else:
                        errors.append(f"upload failed for {p.name}: HTTP {st} {body}")
            captions = Path(report["captionsPath"]) if report.get("captionsPath") else None  # Path("") would be "." — never upload a directory
            if publish and captions and captions.is_file() and not any(a["kind"] == "subtitles" for a in artifacts):
                st, body = self.client.upload_artifact(job_id, captions, kind="subtitles", profile=None, mime="text/plain")
                if st == 200 and body and body.get("url"):
                    artifacts.append({**body, "kind": "subtitles", "profileId": None, "filename": captions.name, "sizeBytes": captions.stat().st_size})
            if publish and report.get("audioMasterPath") and manifest.output.preserveStems and not any(a["kind"] == "audio_master" for a in artifacts):
                master = Path(report["audioMasterPath"])
                st, body = self.client.upload_artifact(job_id, master, kind="audio_master", profile=None, mime="audio/wav")
                if st == 200 and body and body.get("url"):
                    artifacts.append({**body, "kind": "audio_master", "profileId": None, "filename": master.name, "sizeBytes": master.stat().st_size})
            final_status = "COMPLETED" if status == "COMPLETED" and not errors else "FAILED" if status != "COMPLETED" else "FAILED"
            qc = {pid: {"passed": e.get("qc", {}).get("passed"), "score": e.get("qc", {}).get("score"), "hardFailures": e.get("qc", {}).get("hardFailures"), "videoChecks": e.get("qc", {}).get("videoChecks"), "audioChecks": e.get("qc", {}).get("audioChecks")} for pid, e in report.get("formats", {}).items()}
            payload = {"status": final_status, **({"workerId": self.worker_id} if getattr(self.client, "worker_id", None) else {}), "report": report, "qcReports": qc, "artifacts": artifacts,
                       "errorDetails": None if final_status == "COMPLETED" else {"code": "QC_FAILED" if status == "QC_FAILED" else "PUBLISHING_ERROR", "message": "; ".join(errors)[:500] or "Quality control did not pass", "retryable": bool(errors)}}
            flush_events()
            st, body = self._done_with_retry(job_id, payload)
            log("info" if st == 200 else "error", f"job finished: {final_status}; artifacts={len(artifacts)}; gateway responded {st}")
            if st == 200 and not errors and publish and not manifest.output.preserveStems:
                # Every artefact is stored on the gateway (GitHub Release): nothing on this disk is needed any
                # more. A sandbox has 20 GiB — masters left behind would fill it within a few dozen jobs.
                self.purge_job(job_dir)
                log("info", "job directory removed: artefacts live in the release, sandbox disk stays clean")
            else:
                self.cleanup(job_dir, keep_report=True)  # not (fully) delivered: keep the report, drop the heavy media
        except Exception as err:
            log("error", f"job failed: {type(err).__name__}: {err}", trace=traceback.format_exc()[-1200:])
            try:
                flush_events()
                self._done_with_retry(job_id, {"status": "FAILED", **({"workerId": self.worker_id} if getattr(self.client, "worker_id", None) else {}), "errorDetails": {"code": "ENGINE_ERROR", "message": f"{type(err).__name__}: {str(err)[:400]}", "retryable": False}})
            except Exception:
                pass
            self.cleanup(job_dir, keep_report=True)  # failed jobs must not keep stems, chunks and partials forever
        finally:
            keepalive_stop.set()
            self._running_jobs.discard(job_id)
            (job_dir / ".running").unlink(missing_ok=True)
            if sender_thread.is_alive() and event_q.unfinished_tasks == 0 and not event_q.full():
                event_q.put(None)
                sender_thread.join(timeout=30)
            self.disk_guard(force=True)
            with self.active_lock:
                self.active -= 1
    def _done_with_retry(self, job_id: str, payload: dict[str, Any]) -> tuple[int, Any]:
        """A finished render must not be reported FAILED by the gateway only because the final call timed out:
        the call is idempotent for the claiming worker, so it is retried with backoff."""
        last: tuple[int, Any] = (0, None)
        for attempt in range(4):
            try:
                last = self.client.done(job_id, payload)
                if last[0] != 0 and last[0] < 500:
                    return last
            except Exception:
                last = (0, None)
            time.sleep(2.0 * (attempt + 1))
        return last

    # ---- storage hygiene (a sandbox has ~20 GiB and must never fill up) -----------------
    HEAVY_SUFFIXES = (".mp4", ".wav", ".flac", ".ogg", ".mp3", ".jpg", ".jpeg", ".png", ".webm", ".partial.mp4", ".m4a")

    def cleanup(self, job_dir: Path, keep_report: bool = True) -> None:
        """Drop everything heavy of a job (stems, masters, chunks, partials, frames); keep the JSON reports,
        captions and logs so a failed job can be inspected. A finished + delivered job is purged entirely."""
        import shutil

        for sub in ("audio", "cache", "frames", "qa", "bgm_work", "narration_tmp", "tmp"):
            shutil.rmtree(job_dir / sub, ignore_errors=True)
        for prof in job_dir.iterdir():
            if prof.is_dir() and (prof / "chunks").exists():
                shutil.rmtree(prof / "chunks", ignore_errors=True)
        for f in job_dir.rglob("*"):
            if f.is_file() and (f.name.endswith(self.HEAVY_SUFFIXES) or f.name.endswith(".partial.mp4")):
                try:
                    f.unlink()
                except OSError:
                    pass
        (job_dir / "CANCEL").unlink(missing_ok=True)

    def purge_job(self, job_dir: Path) -> None:
        """Everything of the job was delivered to the gateway: remove the whole directory."""
        import shutil

        shutil.rmtree(job_dir, ignore_errors=True)

    @staticmethod
    def _dir_bytes(path: Path) -> int:
        total = 0
        for p in path.rglob("*"):
            try:
                if p.is_file() and not p.is_symlink():
                    total += p.stat().st_size
            except OSError:
                pass
        return total

    @staticmethod
    def _free_bytes(path: Path) -> int:
        try:
            import shutil

            return shutil.disk_usage(str(path)).free
        except OSError:
            return 1 << 40

    def _active_job_dirs(self) -> set[Path]:
        return {self.jobs_dir / j for j in getattr(self, "_running_jobs", set())}

    def disk_guard(self, *, force: bool = False) -> dict[str, Any]:
        """Keep the sandbox disk healthy: (1) the chunk cache is trimmed to its byte budget (least recently
        used first), (2) under disk pressure every job directory that is not running right now is removed,
        oldest first. Runs at most every 60 s unless forced (after every job)."""
        now = time.monotonic()
        if not force and now - self._guard_at < 60:
            return self._guard_last
        self._guard_at = now
        report: dict[str, Any] = {"removedJobs": 0, "cacheBytes": 0, "freeBytes": 0}
        if self.cache_dir and self.cache_dir.exists():
            budget = int(float(os.environ.get("RKF_CACHE_MAX_GB", "4")) * 1024 ** 3)
            entries = [(p.stat().st_atime, p, p.stat().st_size) for ns in self.cache_dir.iterdir() if ns.is_dir() for p in ns.iterdir() if p.is_file()]
            total = sum(s for _, _, s in entries)
            entries.sort(key=lambda e: e[0])
            i = 0
            while total > budget and i < len(entries):
                _, p, s = entries[i]
                try:
                    p.unlink()
                    total -= s
                except OSError:
                    pass
                i += 1
            report["cacheBytes"] = total
        active = self._active_job_dirs()
        jobs_bytes = self._dir_bytes(self.jobs_dir) if self.jobs_dir.exists() else 0
        free = self._free_bytes(self.jobs_dir)
        budget_gb = float(os.environ.get("RKF_JOBS_MAX_GB", "6"))
        pressure = free < (1 << 30) * float(os.environ.get("RKF_FREE_MIN_GB", "2")) or jobs_bytes > budget_gb * (1 << 30)
        if pressure:  # checkpoints of interrupted jobs are kept unless the disk really needs the room
            for d in sorted((p for p in self.jobs_dir.iterdir() if p.is_dir() and p not in active), key=lambda p: p.stat().st_mtime):
                self.purge_job(d)
                report["removedJobs"] += 1
                jobs_bytes = self._dir_bytes(self.jobs_dir)
                free = self._free_bytes(self.jobs_dir)
                if free >= (1 << 30) * float(os.environ.get("RKF_FREE_MIN_GB", "2")) and jobs_bytes <= budget_gb * (1 << 30):
                    break
        report["freeBytes"] = self._free_bytes(self.jobs_dir)
        self._guard_last = report
        if report["removedJobs"]:
            print(json.dumps({"ts": time.time(), "msg": "disk guard removed finished job directories", **report}), flush=True)
        return report

    def ensure_disk(self, job_dir: Path) -> None:
        """Before a job starts: make room, and refuse early (retryable) when the disk is really full."""
        free = self._free_bytes(self.jobs_dir)
        if free < (1 << 30) * 3:
            self.disk_guard(force=True)
            free = self._free_bytes(self.jobs_dir)
        if free < (1 << 30) * float(os.environ.get("RKF_FREE_MIN_GB", "2")):
            raise RuntimeError(f"sandbox disk nearly full ({free / 1e9:.1f} GB free): purge the Instabox sandbox storage or raise its disk")


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(prog="renderkitfram-worker", description="renderkitfram production worker daemon (pull-based)")
    ap.add_argument("--gateway", required=True, help="Gateway base URL, e.g. https://renderkitfram-gateway.<subdomain>.workers.dev")
    ap.add_argument("--key", default=os.environ.get("RKF_WORKER_KEY"), help="Worker key (or RKF_WORKER_KEY env)")
    ap.add_argument("--worker-id", default=os.environ.get("RKF_WORKER_ID") or f"worker-{os.uname().nodename[:24]}")
    ap.add_argument("--name", default=os.environ.get("RKF_WORKER_NAME") or "self-hosted")
    ap.add_argument("--jobs-dir", default=os.environ.get("RKF_JOBS_DIR", "/data/home/renderkitfram/jobs"))
    ap.add_argument("--cache-dir", default=os.environ.get("RKF_CACHE_DIR", "/data/home/renderkitfram/cache"))
    ap.add_argument("--no-cache", action="store_true")
    ap.add_argument("--poll-interval", type=float, default=3.0)
    ap.add_argument("--max-concurrency", type=int, default=None, help="jobs rendered at once (default: one per 4 vCPUs; RKF_MAX_CONCURRENCY overrides)")
    args = ap.parse_args(argv)
    if not args.key:
        ap.error("--key or RKF_WORKER_KEY is required")
    conc = args.max_concurrency if args.max_concurrency else int(os.environ.get("RKF_MAX_CONCURRENCY") or max(1, (os.cpu_count() or 2) // 4))
    client = GatewayClient(args.gateway, args.key, worker_id=args.worker_id)
    daemon = WorkerDaemon(client, worker_id=args.worker_id, name=args.name, jobs_dir=Path(args.jobs_dir), cache_dir=None if args.no_cache else Path(args.cache_dir), poll_interval=args.poll_interval, max_concurrency=conc)
    daemon.disk_guard(force=True)  # a sandbox that was suspended with leftovers starts clean
    try:
        return daemon.run()
    except KeyboardInterrupt:
        daemon.shutdown()
        return 0


if __name__ == "__main__":
    raise SystemExit(main())
