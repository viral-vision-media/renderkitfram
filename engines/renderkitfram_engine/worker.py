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
    def __init__(self, base_url: str, key: str, timeout: int = 60):
        self.base_url = base_url.rstrip("/")
        self.key = key
        self.timeout = timeout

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

    def poll(self, capabilities: list[str], max_concurrency: int, load: float, worker_id: str, name: str, engine: dict | None = None) -> tuple[int, Any]:
        return self._request("POST", "/v1/workers/poll", body={"capabilities": capabilities, "maxConcurrency": max_concurrency, "load": load, "workerId": worker_id, "name": name, "engine": engine or {"version": ENGINE_VERSION}})

    def event(self, job_id: str, event: dict[str, Any]) -> tuple[int, Any]:
        return self._request("POST", f"/v1/jobs/{job_id}/events", body=event, timeout=20)

    def upload_artifact(self, job_id: str, path: Path, *, kind: str, profile: str | None, mime: str, sha256: str | None = None, timeout: int = 900) -> tuple[int, Any]:
        import urllib.parse

        digest = sha256 or hashlib.sha256(path.read_bytes()).hexdigest()
        q = urllib.parse.urlencode({"filename": path.name, "kind": kind, "profile": profile or "", "mime": mime, "sha256": digest, "size": path.stat().st_size})
        with path.open("rb") as fh:
            return self._request("POST", f"/v1/jobs/{job_id}/artifacts?{q}", raw=iter(lambda: fh.read(1024 * 512), b""), content_type=mime, timeout=timeout)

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
                    time.sleep(self.poll_interval)
                    continue
                status, body = self.client.poll(self.capabilities, self.max_concurrency, load, self.worker_id, self.name)
                backoff = 1.0
                if status == 200 and body and body.get("job"):
                    job = body["job"]
                    t = threading.Thread(target=self.run_job, args=(job,), name=f"job-{job.get('jobId')}", daemon=True)
                    with self.active_lock:
                        self.active += 1
                    t.start()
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
        job_dir.mkdir(parents=True, exist_ok=True)
        log_path = job_dir / "worker.log"
        cancel_event = threading.Event()
        last_progress = [0.0]

        def log(level: str, msg: str, **extra: Any) -> None:
            rec = {"ts": time.time(), "level": level, "msg": msg, "jobId": job_id, **extra}
            with log_path.open("a", encoding="utf-8") as fh:
                fh.write(json.dumps(rec) + "\n")
            print(json.dumps(rec), flush=True)

        def on_event(ev: dict[str, Any]) -> None:
            nonlocal last_progress
            try:
                kind = ev.get("type")
                if kind == "progress":
                    now = time.time()
                    if now - last_progress[0] < 1.5:
                        return
                    last_progress[0] = now
                status, body = self.client.event(job_id, ev)
                if status == 200 and body and body.get("cancel"):
                    (job_dir / "CANCEL").write_text("cancel", encoding="utf-8")
                    cancel_event.set()
                    log("info", "cancel requested by gateway")
            except Exception as err:
                log("warn", f"event delivery failed: {err}")

        try:
            manifest = ProductionManifest.model_validate(job["manifest"])
            log("info", f"job claimed: {manifest.title!r} {manifest.totalFrames} frames @ {manifest.fps} FPS, profiles: {[p.aspectRatio for p in manifest.profiles]}")
            report = run_production_pipeline(
                manifest, job_dir, on_event=on_event, heartbeat=lambda: None, cancel_event=cancel_event, cache_dir=self.cache_dir,
                stop_after_chunks=job.get("stopAfterChunks"),
            )
            status = report.get("status")
            if status == "CANCELLED":
                self.client.done(job_id, {"status": "CANCELLED", "report": report})
                log("info", "job cancelled")
                return
            if status in ("PARTIAL_CHECKPOINT", "PARTIALLY_COMPLETED"):
                # checkpoint test or interruption: report checkpoint, leave for resume
                cp = CheckpointStore(job_dir).snapshot()
                self.client.event(job_id, {"type": "checkpoint", "stage": "render", "checkpoint": cp, "message": "partial render checkpointed"})
                self.client.done(job_id, {"status": "PARTIALLY_COMPLETED", "report": report, "checkpoint": cp})
                log("info", "job partially completed (checkpoint saved)")
                return
            artifacts, errors = [], []
            for pid, entry in report.get("formats", {}).items():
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
            if captions and captions.is_file() and not any(a["kind"] == "subtitles" for a in artifacts):
                st, body = self.client.upload_artifact(job_id, captions, kind="subtitles", profile=None, mime="text/plain")
                if st == 200 and body and body.get("url"):
                    artifacts.append({**body, "kind": "subtitles", "profileId": None, "filename": captions.name, "sizeBytes": captions.stat().st_size})
            if report.get("audioMasterPath") and manifest.output.preserveStems and not any(a["kind"] == "audio_master" for a in artifacts):
                master = Path(report["audioMasterPath"])
                st, body = self.client.upload_artifact(job_id, master, kind="audio_master", profile=None, mime="audio/wav")
                if st == 200 and body and body.get("url"):
                    artifacts.append({**body, "kind": "audio_master", "profileId": None, "filename": master.name, "sizeBytes": master.stat().st_size})
            final_status = "COMPLETED" if status == "COMPLETED" and not errors else "FAILED" if status != "COMPLETED" else "FAILED"
            qc = {pid: {"passed": e.get("qc", {}).get("passed"), "score": e.get("qc", {}).get("score"), "hardFailures": e.get("qc", {}).get("hardFailures"), "videoChecks": e.get("qc", {}).get("videoChecks"), "audioChecks": e.get("qc", {}).get("audioChecks")} for pid, e in report.get("formats", {}).items()}
            payload = {"status": final_status, "report": report, "qcReports": qc, "artifacts": artifacts,
                       "errorDetails": None if final_status == "COMPLETED" else {"code": "QC_FAILED" if status == "QC_FAILED" else "PUBLISHING_ERROR", "message": "; ".join(errors)[:500] or "Quality control did not pass", "retryable": bool(errors)}}
            st, body = self.client.done(job_id, payload)
            log("info" if st == 200 else "error", f"job finished: {final_status}; artifacts={len(artifacts)}; gateway responded {st}")
            self.cleanup(job_dir, keep_report=True)
        except Exception as err:
            log("error", f"job failed: {type(err).__name__}: {err}", trace=traceback.format_exc()[-1200:])
            try:
                self.client.done(job_id, {"status": "FAILED", "errorDetails": {"code": "ENGINE_ERROR", "message": f"{type(err).__name__}: {str(err)[:400]}", "retryable": False}})
            except Exception:
                pass
        finally:
            with self.active_lock:
                self.active -= 1

    def cleanup(self, job_dir: Path, keep_report: bool = True) -> None:
        import shutil

        for sub in ("audio", "cache"):
            shutil.rmtree(job_dir / sub, ignore_errors=True)
        for prof in job_dir.iterdir():
            if prof.is_dir() and (prof / "chunks").exists():
                shutil.rmtree(prof / "chunks", ignore_errors=True)
        for f in job_dir.glob("*.partial.mp4"):
            f.unlink(missing_ok=True)
        (job_dir / "CANCEL").unlink(missing_ok=True)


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
    ap.add_argument("--max-concurrency", type=int, default=1)
    args = ap.parse_args(argv)
    if not args.key:
        ap.error("--key or RKF_WORKER_KEY is required")
    client = GatewayClient(args.gateway, args.key)
    daemon = WorkerDaemon(client, worker_id=args.worker_id, name=args.name, jobs_dir=Path(args.jobs_dir), cache_dir=None if args.no_cache else Path(args.cache_dir), poll_interval=args.poll_interval, max_concurrency=args.max_concurrency)
    try:
        return daemon.run()
    except KeyboardInterrupt:
        daemon.shutdown()
        return 0


if __name__ == "__main__":
    raise SystemExit(main())
