# Architecture — renderkitfram

renderkitfram has two planes joined by one protocol:

```text
┌──────────────────────────── CONTROL PLANE ────────────────────────────┐
│ AI agent ──MCP──▶ Cloudflare Worker gateway (apps/gateway)            │
│   • MCP Streamable HTTP server (61 tools, read-only creative catalogue + playbook)│
│   • Agent registry (SHA-256 key hashes, scopes, rate limits, tenants)│
│   • Planner (core): ProductionManifest — scenes on an integer frame   │
│     grid, generated palette, narration, designed SFX cues, multi-track  │
│     BGM, transitions, profiles · engine-catalogue.json (generated)     │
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
│   1 validate manifest  2 audio (arrangement engine + 76 instruments / 64 drum    │
│   voices, 244 designed SFX kinds, Kokoro voice direction, analysis, mix/master)  │
│   3 render chunks (Chromium + Playwright, seek(frame), CDP capture → FFmpeg,      │
│   parallel pages, chunk cache)                                                   │
│   4 assemble + mux (CFR concat, AAC 48 kHz, captions)                           │
│   5 QC v2 (FFprobe: exact fps, decoded frames, black/freeze, loudness, sync)     │
│   6 derive thumbnail / preview / QA frames  7 upload artifacts (parts → assemble)│
└──────────────────────────────────────────────────────────────────────────────────┘
```

## Control plane (TypeScript, pnpm workspace)

| Package | Responsibility |
|---|---|
| `core` | Shared types, zod schemas, render profiles (`16:9`, `9:16`, `1:1`, `4:5`, UHD, custom), integer timeline math, creative planner (60 scene kinds, generated palettes, narration spreading, designed SFX, multi-track BGM), `engine-catalogue.json` + `catalogue.ts` (generated from the Python engine by `scripts/sync-engine-catalogue.mjs`, checked in CI), 10-category plugin catalogue, error taxonomy (`RenderKitError`), secret redaction. |
| `infrastructure/instabox` | `InstaboxClient` for the real REST API v1 (generic `call()` over `endpoints.json` — a registry of 40 documented endpoints, each with scopes and body fields, that the MCP exposes through `instabox_list_endpoints` / `instabox_api`; add an entry to add an API), `InstaboxSandboxPool` (plan-aware sizing, reuse → wake → start → create, bootstrap, pre-optimized snapshots, daemon start) and the **key ring** (`keyring.ts` + `apps/gateway/src/instabox-keys.ts`): several Instabox keys with durable per-key status and best-first failover, sealed (AES-256-GCM) in D1 and validated live before they are stored. |
| `apps/gateway` | The Worker: routing (`/mcp`, `/v1/workers/*`, `/health`), MCP JSON-RPC server, `ControlPlaneDb` repository, agent/worker auth, `Scheduler` (executor selection, finalization, cancellations, reconciler), `WorkerApi` (poll/events/artifacts/done), `GitHubClient`. |

## Production plane (Python)

`engines/renderkitfram_engine`:

- `manifest.py` — pydantic `ProductionManifest` (schema v1.1): profiles, scenes with `startFrame/durationFrames/endFrame`, style, UI, audio (BGM with tracks/instruments/grooves, SFX cues with a `design` stage, narration with voice direction, master, per-frame `analysis`), output, render config (`maxParallelPages`, `encoderPreset`, `encoderCrf`, `screenshotMode`, `audioReactive`). Extra keys are preserved (`extra=allow`) so `manifestPatch` can reach every parameter. Validates `fps ∈ {24,25,30,50,60}`, integer timeline and samples-per-frame.
- `creative.py` + `assets/runtime{,3,4}.js` + `runtime.css` — builds one HTML document per profile; the runtime exposes `window.__RKF_SEEK__(frame)`, a **pure function** of the frame index (seeded PRNG, no timers, no wall-clock, no network). 60 scene kinds (19 classic components, three.js WebGL + GLSL shaders, physics, ECharts, d3, KaTeX, highlight.js, rough.js, Zdog, 33 generative canvas systems, mind maps, custom HTML/canvas), parametrized transitions, audio-reactive hooks (`AUDIO.level/band/beat`), bundled OFL fonts as data URIs. Vendor libraries live in `assets/vendor/` as IIFE globals (`RKF_VENDOR_*`), built by `engines/renderkitfram_engine/vendor` (pinned versions, esbuild) and inlined only when a manifest needs them.
- `catalogue.py` — the single source of truth for what the engine can do (scene docs parsed from the runtime, instruments, drums, SFX + design stage, voices, moods, transitions, manifest JSON schema); exported to `core/src/engine-catalogue.json` so the gateway never hard-codes engine facts.
- `browser_renderer.py` — Playwright + bundled Chromium: fonts readiness, chunk rendering (min 1 s), crash recovery (`BrowserCrash`), capture via CDP `Page.captureScreenshot` (`optimizeForSpeed`, ≈10 % faster than Playwright screenshots), `maxParallelPages` browser pages per profile (clamped by CPU/memory), x264 `veryfast` (≈17 % faster than `medium` at equal CRF), JPEG pipe → FFmpeg (limited-range BT.709 `yuv420p`, CRF 20 with a bitrate cap, GOP 2 s), spawn-based profile workers. WebGL runs on SwiftShader in headless Chromium.
- `audio/` — `dsp.py` (filters, envelopes, reverb IRs, compressors, distortion), `instruments.py` + `instruments_extra.py` (76 synthesised instruments), `drums.py` (64 drum voices, levelled by loudness), `arrangement.py` (style-aware arrangement engine: instrumentation, register, density, humanise, 28 moods, 30 drum styles), `bgm.py` (streaming bar-by-bar composer, 28 moods, multi-track `tracks[]`, voice-led chords, per-role mix buses with EQ carving, sidechain pump, studio reverbs and ping-pong delay, drum/bass styles, energy arc — a 10-minute score in ~40 s), `sfx.py` + `sfxdesign.py` (244 synthesised kinds with a 13-parameter design stage: pitch, drive, reverb, tail, reverse, filters, brightness, intensity, width, punch, space, distortion), `narration.py` + `voicefx.py` (Kokoro-82M ONNX with 54 voices and real timings, eSpeak-NG fallback, Piper optional; voice-direction chain: high-pass, presence, air, de-esser, compressor, width, room; pitch shift; `atempo` fit), `mixer.py` (sidechain ducking, LUFS normalisation, silence, `analyze_score` per-frame features), `adapters.py` (Csound / SuperCollider / FAUST score generation + native CLI execution, procedural fallback).
- `media_engine.py` — concat + AAC 48 kHz mux with a decoded-frame-count assertion, thumbnails, previews, QA frames, contact sheets, `framemd5`.
- `qc_engine.py` — QC v2 with a weighted score and hard-fail rules.
- `checkpoint.py`, `cache.py` — per-format checkpoints and a content-addressed chunk cache.
- `pipeline.py` — validate → audio → mix → render → assemble → qc → derive, with events, heartbeat, cancel and `resourceUsage`.
- `worker.py` — pull-based daemon (`GatewayClient`, `WorkerDaemon`), runs on Instabox or anywhere; artefacts over 80 MiB are uploaded in numbered parts and assembled on the gateway.
- `cli.py` — `health | plugins | render | qc | worker | benchmark | bootstrap-check`.

## Job lifecycle

```text
CREATED ─▶ QUEUED ─▶ RUNNING ─▶ ASSEMBLING ─▶ QC ─▶ PUBLISHING ─▶ COMPLETED
   │          │  ▲        │  (worker stages)                    │
   └── cancel ┘  │        └─ worker lost ─▶ INTERRUPTED ─▶ requeue (checkpoint resume, ≤ maxRetries)
                 │                                               │ else FAILED
   retry_job ────┘   CANCELLED · PARTIALLY_COMPLETED · EXPIRED (queue deadline) · FAILED
```

- **Scheduling.** `create_video` plans the manifest, persists the job, sends a Queue message (`create_video_batch` does the same for ≤100 jobs per call with one D1 round trip per job and a bulk `sendBatch`; every batch job's queue deadline grows with its position so a big order never expires while it waits). The consumer selects
  an executor: Instabox (ensure a bootstrapped, daemon-running sandbox; blocked → recorded with the dashboard URL)
  or self-hosted workers (claim via `poll`, priority `high > normal > low`, capability match, atomic lease).
- **Reliability.** Idempotency keys on `create_video`; claims are atomic D1 updates with 90 s leases; every event
  renews the lease; the cron reconciler (every minute, plus opportunistically on polls) interrupts stale jobs,
  requeues them from checkpoints, fails expired queue deadlines and finalises jobs stuck in PUBLISHING.
- **Publishing.** Artifacts stream straight from the worker's request body into a **draft** GitHub Release
  (`FixedLengthStream` keeps `Content-Length`); files above the request-body limit arrive as `?part=i&of=n`
  uploads and `/assemble` streams them into one asset part by part (nothing is buffered). On `done` the gateway
  publishes the release, refreshes public URLs, records QC and (when requested) appends to `apps/gallery/videos.json`.
  Jobs created with `publishToGithubRelease:false` skip publishing and report each artefact's `localPath`. A Worker can
  send at most 100 MiB per outbound request (Cloudflare), so a film above 95 MiB keeps its parts in the release and the
  public `GET /files/{jobId}/{filename}` endpoint serves it as one contiguous file: native `pipeTo` per part (the
  Workers free plan allows 10 ms of CPU per request, so no JS runs per byte) with bounded upstream `Range` requests
  for HTTP Range support.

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
