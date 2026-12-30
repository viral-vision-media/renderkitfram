# renderkitfram

**Zero-install, pure-generative, AI-agent-operated cloud video production system.** An external AI agent connects
over **MCP**, sends a brief, and receives verified **60 FPS CFR MP4 videos** with responsive multi-format layouts,
an original 48 kHz audio mix and a quality-control report — videos stored in **GitHub Releases** and showcased on
**GitHub Pages**, all controlled through MCP.

> Nothing is simulated: a job only reports `COMPLETED` after a real Chromium frame render + FFmpeg encode passed a
> strict FFprobe QC on a production worker, and the artifact was uploaded to a GitHub Release.

## Live infrastructure

| Component | Address |
|---|---|
| Repository | https://github.com/viral-vision-media/renderkitfram |
| Gateway (Cloudflare Worker) | https://renderkitfram-gateway.renderkitfram.workers.dev |
| MCP endpoint (Streamable HTTP) | https://renderkitfram-gateway.renderkitfram.workers.dev/mcp |
| Public gallery (GitHub Pages) | https://viral-vision-media.github.io/renderkitfram/ |
| D1 (control-plane state) | `renderkitfram-db` |
| Queue (job dispatch) | `renderkitfram-jobs` |
| Video storage | GitHub Releases, one release per job (`video-<jobId>`) |
| Production plane | Instabox sandboxes (API integrated) and/or self-hosted worker daemons |

## Locked platform standards

- **Strict 60 FPS CFR.** Every video is exactly `D×60` frames (`r_frame_rate = 60/1`), verified by decoding the
  file (`-count_frames`). Other rates (24/25/30/50) are accepted only when a request names them explicitly.
- **48 kHz audio, integer timeline.** 800 samples per frame at 60 FPS; BGM, ≥3 frame-synced SFX cues and optional
  narration are mixed, sidechain-ducked and normalised (EBU R128, −14 LUFS, −1.5 dBTP).
- **Multi-format from one brief.** `16:9` 1920×1080, `9:16` 1080×1920, `1:1` 1080×1080, `4:5` 1080×1350, UHD and
  custom sizes, each re-laid-out responsively (never stretched or cropped).
- **Deterministic frames.** Chromium + Playwright call a pure `seek(frame)` function for every frame — no screen
  recording, no real-time capture — so output is bit-for-bit reproducible.
- **Long-form reliability.** Chunked rendering, checkpoints, content-addressed chunk cache and resume.
- **Zero heavy work in the Worker.** The gateway plans, schedules, authenticates and publishes; rendering runs on
  production workers.

## How it works

```text
AI agent ──MCP (Streamable HTTP)──▶ Cloudflare Worker gateway ──Queue──▶ scheduler
                                        │ D1 (projects, jobs, workers, agents, events, releases)
                                        │ GitHub API (Releases storage + gallery manifest)
                                        ▼
                                 production worker daemon  (Instabox sandbox  or  self-hosted)
                                   ├─ plan → HTML/CSS/Canvas composition (pure-generative scenes)
                                   ├─ Chromium/Playwright frame-by-frame JPEG pipe → FFmpeg (H.264, BT.709, CFR)
                                   ├─ audio: BGM composer + SFX synth + narration (Kokoro-82M / eSpeak-NG)
                                   ├─ assemble + FFprobe QC v2 (exact fps, frames, black/freeze, loudness, sync)
                                   └─ upload artifacts → gateway publishes GitHub Release + gallery entry
```

## MCP in 60 seconds

```bash
# 1. An admin mints an agent key (once) — shown once, stored only as a SHA-256 hash on the gateway.
#    POST /mcp  {"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"admin_create_agent","arguments":{"name":"my-agent"}}}
# 2. Use the key from any MCP client
curl https://renderkitfram-gateway.renderkitfram.workers.dev/mcp \
  -H "Authorization: Bearer rkf_agent_…" -H "Content-Type: application/json" \
  -d '{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"create_video","arguments":{
        "title":"Why 60 FPS matters","brief":"An explainer about deterministic rendering.","durationSeconds":15,
        "aspectRatios":["16:9","9:16","1:1","4:5"],"voiceoverEnabled":true}}}'
# 3. poll get_job_status → get_video / get_artifacts → publish_video (gallery)
```

39 tools cover discovery (`list_capabilities`, `list_plugins`, `get_render_profiles`), projects and storyboards
(`create_video_project`, `generate_storyboard`), jobs (`create_video`, `render_preview`, `export_video_formats`,
`get_job`, `get_job_status`, `get_video`, `get_artifacts`, `get_render_logs`, `list_jobs`, `cancel_job`,
`retry_job`, `update_job`), publishing (`publish_video`, `list_releases`, `delete_release`, `get_gallery_url`) and
administration (`list_workers`, `register_worker`, `revoke_worker`, `admin_*`, `get_usage`). Full reference:
[docs/mcp-tools.md](docs/mcp-tools.md).

## Repository layout

```text
renderkitfram/
├── core/                          # TS control-plane library: types, zod schemas, render profiles, integer timeline,
│                                  #   creative planner (scenes, narration, SFX cues), plugin catalogue, errors
├── infrastructure/instabox/        # Instabox REST v1 client (verified against the published API) + plan-aware sandbox pool
├── apps/
│   ├── gateway/                   # Cloudflare Worker: MCP server, D1 repository, agent auth, scheduler/reconciler,
│   │                              #   worker protocol endpoints, GitHub Releases storage, gallery publisher
│   └── gallery/                    # Static GitHub Pages gallery fed by videos.json
├── engines/renderkitfram_engine/   # Python production plane: scene runtime, Chromium renderer, audio studio,
│                                  #   FFmpeg mastering, QC v2, checkpoints/cache, worker daemon, CLI
├── scripts/                        # sandbox bootstrap, acceptance tests (A–G), MCP client, deploy/verify helpers
├── tests/                          # Vitest (TS) + pytest (engine) suites
└── docs/                          # architecture, MCP tools, API, deployment, operations, security, limitations
```

## Run a production worker locally

```bash
# prerequisites: ffmpeg, ffprobe, espeak-ng, Python ≥ 3.11
python3 -m venv .venv && . .venv/bin/activate
pip install -r engines/renderkitfram_engine/requirements.txt && python3 -m playwright install chromium
PYTHONPATH=engines python3 -m renderkitfram_engine.cli health        # real tool probe
PYTHONPATH=engines python3 -m renderkitfram_engine.cli worker \
  --gateway https://renderkitfram-gateway.renderkitfram.workers.dev --key rkf_worker_… --worker-id my-box
```

Render locally without the gateway:

```bash
PYTHONPATH=engines python3 -m renderkitfram_engine.cli render --manifest manifest.json --out renders/
PYTHONPATH=engines python3 -m renderkitfram_engine.cli qc --video renders/<file>.mp4 --frames 900 --fps 60 --profile 16:9
PYTHONPATH=engines python3 -m renderkitfram_engine.cli benchmark --seconds 2   # real throughput on this host
```

## Tests

```bash
pnpm install
pnpm typecheck                     # core + instabox + gateway
pnpm test                           # Vitest (standards, planner, errors, schemas)
.venv/bin/python -m pytest tests/python -q          # 50 engine tests incl. real Chromium renders
node scripts/acceptance.mjs --gateway <url> --token-file <key file> --tests A,B,C,E   # real end-to-end, FFprobe verified
```

## Deployment

```bash
cd apps/gateway
wrangler d1 migrations apply renderkitfram-db --remote
wrangler secret put INSTABOX_API_KEY   # and GITHUB_TOKEN, WORKER_CALLBACK_SECRET, AGENT_TOKEN
wrangler deploy
```

See [docs/deployment.md](docs/deployment.md) and [docs/operations.md](docs/operations.md).

## What was verified

A–F acceptance tests locally and A, B, C, E, G against the live deployment, every artifact FFprobe-verified from
public GitHub downloads (e.g. 1920×1080 h264 `yuv420p` BT.709, `60/1`, 120 decoded frames, AAC 48 kHz, QC 100).
Details, evidence and the honest list of what was **not** executed (Instabox sandbox creation is blocked by the
free plan's card requirement; Csound/SuperCollider/FAUST native renders): [docs/completion-report.md](docs/completion-report.md).

## Honest status

- **Instabox**: the REST integration is real and tested up to the API's own rejection — this workspace's free plan
  requires adding a **verification card** before any sandbox can be created (`403 card_required`,
  https://dashboard.instabox.sh/card). Until then, jobs run on self-hosted worker daemons through the identical
  protocol (the job record is labelled `executor: "external"`), and the gateway reports the block with the
  dashboard URL in `health_check` and in the job's error details.
- **R2** is not enabled on the Cloudflare account; GitHub Releases is the storage backend.
- Csound / SuperCollider / FAUST native synthesis adapters are implemented but not executed in this environment
  (no root to install them); BGM falls back to the procedural composer, which is fully tested.
- Cloudflare Workers never render: every completed video comes from a real worker execution verified by FFprobe.

Full list: [docs/limitations.md](docs/limitations.md). License: MIT — see [LICENSE](LICENSE).
