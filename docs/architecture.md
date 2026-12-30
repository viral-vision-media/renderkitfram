# Architecture — renderkitfram

renderkitfram has two planes joined by one protocol:

```text
┌──────────────────────────── CONTROL PLANE ────────────────────────────┐
│ AI agent ──MCP──▶ Cloudflare Worker gateway (apps/gateway)            │
│   • MCP Streamable HTTP server (39 tools)                             │
│   • Agent registry (SHA-256 key hashes, scopes, rate limits, tenants)│
│   • Planner (core): ProductionManifest — scenes on an integer frame   │
│     grid, narration segments, SFX cues, BGM mood, profiles            │
│   • D1: projects · jobs · workers · agents · events · artifacts ·   │
│     releases · usage · settings                                      │
│   • Queue: job dispatch · Cron: reconciler (every minute)            │
│   • GitHub API: Releases storage, gallery manifest (Contents API)    │
└──────────────┬───────────────────────────────┬───────────────────────┘
               │ POST /v1/workers/poll           │ pull-based protocol
               ▼                               ▼
┌──────────────────── PRODUCTION PLANE (worker daemon) ───────────────────────────┐
│ Instabox sandbox (bootstrapped + snapshotted)   or   self-hosted machine          │
│   Python engine (engines/renderkitfram_engine)                                 │
│   1 validate manifest  2 audio (BGM composer, SFX synth, narration, mix/master)  │
│   3 render chunks (Chromium + Playwright, seek(frame), JPEG → FFmpeg)            │
│   4 assemble + mux (CFR concat, AAC 48 kHz, captions)                           │
│   5 QC v2 (FFprobe: exact fps, decoded frames, black/freeze, loudness, sync)     │
│   6 derive thumbnail / preview / QA frames  7 upload artifacts (streamed)         │
└──────────────────────────────────────────────────────────────────────────────────┘
```

## Control plane (TypeScript, pnpm workspace)

| Package | Responsibility |
|---|---|
| `core` | Shared types, zod schemas, render profiles (`16:9`, `9:16`, `1:1`, `4:5`, UHD, custom), integer timeline math, creative planner, 10-category plugin catalogue, error taxonomy (`RenderKitError`), secret redaction. |
| `infrastructure/instabox` | `InstaboxClient` for the real REST API v1 (idempotency keys, `X-Confirm-Delete`, `wait=` long-poll, streamed file download, activity leases, snapshots) and `InstaboxSandboxPool` (plan-aware sizing, reuse → wake → start → create, bootstrap, pre-optimized snapshots, daemon start). |
| `apps/gateway` | The Worker: routing (`/mcp`, `/v1/workers/*`, `/health`), MCP JSON-RPC server, `ControlPlaneDb` repository, agent/worker auth, `Scheduler` (executor selection, finalization, cancellations, reconciler), `WorkerApi` (poll/events/artifacts/done), `GitHubClient`. |

## Production plane (Python)

`engines/renderkitfram_engine`:

- `manifest.py` — pydantic `ProductionManifest` (schema v1.1): profiles, scenes with `startFrame/durationFrames/endFrame`, style, UI, audio (BGM/SFX/narration/master), output, render config. Validates `fps ∈ {24,25,30,50,60}`, integer timeline and samples-per-frame.
- `creative.py` + `assets/runtime.{js,css}` — builds one HTML document per profile; the runtime exposes `window.__RKF_SEEK__(frame)`, a **pure function** of the frame index (seeded PRNG, no timers, no wall-clock, no network). 19 scene components × 9 visual systems, bundled OFL fonts as data URIs.
- `browser_renderer.py` — Playwright + bundled Chromium: fonts readiness, chunk rendering (min 1 s), crash recovery (`BrowserCrash`), JPEG pipe → FFmpeg (limited-range BT.709 `yuv420p`, CRF 20 with a bitrate cap, GOP 2 s), spawn-based profile workers.
- `audio/` — `bgm.py` streaming bar-by-bar composer (8 moods), `sfx.py` 18 synthesized SFX kinds placed on exact sample positions, `narration.py` (Kokoro-82M ONNX primary, eSpeak-NG fallback, Piper optional; `atempo` fit; `ensure_kokoro_model`), `mixer.py` (sidechain ducking, LUFS normalisation, silence), `adapters.py` (Csound / SuperCollider / FAUST score generation + native CLI execution, procedural fallback).
- `media_engine.py` — concat + AAC 48 kHz mux with a decoded-frame-count assertion, thumbnails, previews, QA frames, contact sheets, `framemd5`.
- `qc_engine.py` — QC v2 with a weighted score and hard-fail rules.
- `checkpoint.py`, `cache.py` — per-format checkpoints and a content-addressed chunk cache.
- `pipeline.py` — validate → audio → mix → render → assemble → qc → derive, with events, heartbeat, cancel and `resourceUsage`.
- `worker.py` — pull-based daemon (`GatewayClient`, `WorkerDaemon`), runs on Instabox or anywhere.
- `cli.py` — `health | plugins | render | qc | worker | benchmark | bootstrap-check`.

## Job lifecycle

```text
CREATED ─▶ QUEUED ─▶ RUNNING ─▶ ASSEMBLING ─▶ QC ─▶ PUBLISHING ─▶ COMPLETED
   │          │  ▲        │  (worker stages)                    │
   └── cancel ┘  │        └─ worker lost ─▶ INTERRUPTED ─▶ requeue (checkpoint resume, ≤ maxRetries)
                 │                                               │ else FAILED
   retry_job ────┘   CANCELLED · PARTIALLY_COMPLETED · EXPIRED (queue deadline) · FAILED
```

- **Scheduling.** `create_video` plans the manifest, persists the job, sends a Queue message. The consumer selects
  an executor: Instabox (ensure a bootstrapped, daemon-running sandbox; blocked → recorded with the dashboard URL)
  or self-hosted workers (claim via `poll`, priority `high > normal > low`, capability match, atomic lease).
- **Reliability.** Idempotency keys on `create_video`; claims are atomic D1 updates with 90 s leases; every event
  renews the lease; the cron reconciler (every minute, plus opportunistically on polls) interrupts stale jobs,
  requeues them from checkpoints, fails expired queue deadlines and finalises jobs stuck in PUBLISHING.
- **Publishing.** Artifacts stream straight from the worker's request body into a **draft** GitHub Release
  (`FixedLengthStream` keeps `Content-Length`); on `done` the gateway publishes the release, refreshes public
  URLs, records QC and (when requested) appends to `apps/gallery/videos.json`.

## Storage

- **D1** holds all control-plane state (no large blobs). Schema: `apps/gateway/migrations`.
- **GitHub Releases** hold videos, thumbnails, previews, captions, QC reports (public HTTPS download URLs; asset
  digests recorded). Managed through MCP (`list_releases`, `delete_release`).
- **GitHub Pages** serves the gallery from `apps/gallery` (CI deploys on push; the gateway commits the manifest).
- R2 is supported by the design (optional backend) but not enabled on the account.

## Security model

See [security.md](security.md). In short: agents authenticate with `rkf_agent_…` keys stored only as SHA-256
hashes; scopes and per-minute rate limits are enforced in D1; every query is tenant-scoped; worker keys can only
claim/report/upload; production code never sees gateway credentials; secrets live in Worker secrets and a
git-ignored `.env.local`; logs and tool output pass through `redactSecrets`.
