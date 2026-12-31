# renderkitfram

**Zero-install, pure-generative, AI-agent-operated cloud video production system.** An external AI agent connects
over **MCP**, sends a brief, and receives verified **60 FPS CFR MP4 videos** with responsive multi-format layouts,
an original 48 kHz audio mix and a quality-control report — videos stored in **GitHub Releases** and showcased on
**GitHub Pages**, all controlled through MCP.

> Nothing is simulated: a job only reports `COMPLETED` after a real Chromium frame render + FFmpeg encode passed a
> strict FFprobe QC on a production worker, and the artifact was uploaded to a GitHub Release.
> Nothing is pre-built either: no templates, no stock SFX/BGM/transitions/presets — every palette is generated from
> the brief, every score is composed per film, every sound is synthesised from parameters, every frame is drawn.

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
- **48 kHz audio, integer timeline.** 800 samples per frame at 60 FPS. A multi-track score (41 synthesised
  instruments, 36 drum voices, 12 drum & bass styles), 64 synthesised SFX kinds with a 9-parameter design stage and
  Kokoro narration (54 voices, 8 voice-direction styles, real timings) are mixed, sidechain-ducked and normalised
  (EBU R128, −14 LUFS, −1.5 dBTP — the true peak is measured and re-limited until the ceiling really holds). The
  finished score is analysed per frame (RMS envelope, three bands and a 24-band spectrum) so visuals can react to the music.
- **Multi-format from one brief.** `16:9` 1920×1080, `9:16` 1080×1920, `1:1` 1080×1080, `4:5` 1080×1350, UHD and
  custom sizes, each re-laid-out responsively (never stretched or cropped).
- **Full creative control through MCP.** 60 generative scene kinds — kinetic type, charts, diagrams, three.js WebGL
  and GLSL shaders, matter-js physics, ECharts, d3 (tree, treemap, sankey, world map…), KaTeX, highlight.js,
  rough.js, Zdog, 33 generative canvas systems, mind maps, custom HTML and per-scene `customJs` canvas code — with 22
  parametrized transitions, `manifestPatch` for any manifest parameter and up to 30-minute films.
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
                                   ├─ plan → HTML/CSS/Canvas/WebGL composition (60 generative scene kinds)
                                   ├─ Chromium/Playwright frame-by-frame capture (parallel pages) → FFmpeg (H.264, BT.709, CFR)
                                   ├─ audio: arrangement engine (41 instruments, 36 drums) + designed SFX + narration
                                   │         (Kokoro-82M, 54 voices, voice-direction chain / eSpeak-NG) → LUFS master
                                   ├─ assemble + FFprobe QC v2 (exact fps, frames, black/freeze, loudness, sync)
                                   └─ upload artifacts (parts → assemble for large films) → gateway publishes
                                      GitHub Release + gallery entry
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

59 tools cover a **read-only creative catalogue** (`list_scene_kinds`, `describe_scene`, `list_instruments`,
`list_sfx_kinds`, `list_voices`, `list_moods`, `list_transitions`, `get_manifest_schema`, `list_capabilities`,
`list_plugins`, `get_render_profiles`), projects and storyboards (`create_video_project`, `generate_storyboard`),
jobs (`create_video` with explicit scenes, `bgm.tracks`, designed `sfx`, voice `narration`, `render`, `manifestPatch`;
`create_video_batch` for hundreds of videos; `estimate_render`, `get_queue_stats`, `render_preview`,
`export_video_formats`, `get_job`, `get_job_status`, `get_video`, `get_artifacts`, `get_render_logs`, `list_jobs`,
`cancel_job`, `retry_job`, `update_job`), publishing (`publish_video`, `list_releases`, `delete_release`,
`get_gallery_url`), workers and administration (`list_workers`, `register_worker`, `revoke_worker`, `admin_*`,
`set_executor_mode`, `get_usage`) and Instabox (`instabox_list_endpoints`, `instabox_api` — every endpoint in
`infrastructure/instabox/endpoints.json`, addable without code; the **key ring** `admin_list_instabox_keys`,
`admin_add_instabox_key`, `admin_update_instabox_key`, `admin_remove_instabox_key`, `admin_check_instabox_keys` — several
Instabox keys with live validation and failover). Full reference: [docs/mcp-tools.md](docs/mcp-tools.md).

### One call, a complete direction

```json
{ "title": "Shader physics explainer", "durationSeconds": 8,
  "scenes": [
    { "kind": "three_scene", "durationSeconds": 2, "transition": { "type": "wipe", "direction": "left" },
      "visual": { "three": { "objects": [{ "type": "torusKnot", "color": "#66ccff", "metalness": 0.7 }], "bloom": { "strength": 0.9 } } } },
    { "kind": "shader_scene", "transitionIn": "glitch",
      "visual": { "shader": { "code": "void mainImage(out vec4 c, in vec2 p) { … }", "renderScale": 0.5 } } },
    { "kind": "custom", "customJs": "function (frame, ctx) { ctx.fillStyle = ctx.palette.primary; ctx.fillRect(0, 0, ctx.W * ctx.progress, ctx.H); }" } ],
  "bgm": { "tracks": [{ "instrument": "cello", "gainDb": -14, "pan": 0.2 }], "drumStyle": "epic" },
  "sfx": [{ "kind": "whoosh", "atSeconds": 2, "design": { "reverse": true, "pitchSemitones": -3 } }],
  "narration": { "style": "warm", "segments": [{ "sceneId": "scene_01", "text": "Real-time 3D." }] },
  "render": { "maxParallelPages": 2 }, "manifestPatch": { "audio": { "master": { "targetLufs": -16 } } } }
```

## Repository layout

```text
renderkitfram/
├── core/                          # TS control-plane library: types, zod schemas, render profiles, integer timeline,
│                                  #   creative planner (60 scene kinds, palettes, narration, SFX, BGM), generated
│                                  #   engine-catalogue.json, plugin catalogue, errors
├── infrastructure/instabox/        # Instabox REST v1 client over endpoints.json (40 documented endpoints, addable
│                                  #   without code) + key ring (several keys, failover) + plan-aware sandbox pool
├── apps/
│   ├── gateway/                   # Cloudflare Worker: MCP server, D1 repository, agent auth, scheduler/reconciler,
│   │                              #   worker protocol endpoints, GitHub Releases storage, gallery publisher
│   └── gallery/                    # Static GitHub Pages gallery fed by videos.json + admin panel (Instabox keys)
├── engines/renderkitfram_engine/   # Python production plane: scene runtime (runtime{,3,4}.js + vendor libs),
│                                  #   audio studio (DSP, instruments, drums, arrangement, designed SFX, voice),
│                                  #   Chromium renderer, FFmpeg mastering, QC v2, checkpoints/cache, worker daemon, CLI
├── scripts/                        # sandbox bootstrap, acceptance tests (A–G), MCP client, deploy/verify helpers
├── tests/                          # Vitest (TS) + pytest (engine) suites
├── scripts/acceptance.mjs         # live acceptance A–J (FFprobe-verified), incl. 100-job burst & 10-min film
├── scripts/plan-manifest.mjs       # brief JSON → ProductionManifest (same schema as the MCP tools), for local renders
├── scripts/check-d3-layout.mjs      # radial-tree label overlaps in a manifest (exit 1 when any remain)
├── showcase/                       # creative briefs of published showcase films (renderkitfram-3min.brief.json)
└── docs/                          # architecture, MCP tools, API, deployment, operations, security, limitations
```

## Run a production worker locally

```bash
# prerequisites: ffmpeg, ffprobe, espeak-ng, Python ≥ 3.11  (kokoro-onnx + onnxruntime for neural narration)
python3 -m venv .venv && . .venv/bin/activate
pip install -r engines/renderkitfram_engine/requirements.txt && python3 -m playwright install chromium
PYTHONPATH=engines python3 -m renderkitfram_engine.cli health        # real tool probe
PYTHONPATH=engines python3 -m renderkitfram_engine.cli worker \
  --gateway https://renderkitfram-gateway.renderkitfram.workers.dev --key rkf_worker_… --worker-id my-box
```

Plan a brief locally (the same JSON the `create_video` tool takes, validated by the same schema) and render without
the gateway:

```bash
node scripts/plan-manifest.mjs showcase/renderkitfram-3min.brief.json /tmp/manifest.json   # the 3-minute brand film
PYTHONPATH=engines python3 -m renderkitfram_engine.cli render --manifest /tmp/manifest.json --out renders/
PYTHONPATH=engines python3 -m renderkitfram_engine.cli qc --video renders/<file>.mp4 --frames 900 --fps 60 --profile 16:9
PYTHONPATH=engines python3 -m renderkitfram_engine.cli benchmark --seconds 2   # real throughput on this host
python3 -m renderkitfram_engine.catalogue                                       # the full creative catalogue (JSON)
node scripts/sync-engine-catalogue.mjs --write                                   # after changing what the engine offers
```

## Tests

```bash
pnpm install
pnpm typecheck                     # core + instabox + gateway
pnpm test                           # 59 Vitest tests (standards, planner incl. 10-min slate, palettes, batch, MCP schema, key ring, CORS)
.venv/bin/python -m pytest tests/python -q          # 92 engine tests incl. real Chromium renders of all 60 scene kinds
node scripts/acceptance.mjs --gateway <url> --token-file <key file> --tests A,B,C,E,G,H   # real end-to-end, FFprobe verified
node scripts/acceptance.mjs … --tests I   # 100-job batch (unpublished)        --tests J   # 10-minute film, timed
RKF_ADMIN_TOKEN=<admin key> node scripts/verify-deployment.mjs                   # 21 live checks against the deployed gateway
```

## Deployment

```bash
cd apps/gateway
wrangler d1 migrations apply renderkitfram-db --remote     # 0001 … 0005 (0005 = Instabox key ring)
wrangler secret put INSTABOX_API_KEY   # optional — and GITHUB_TOKEN, WORKER_CALLBACK_SECRET, AGENT_TOKEN
wrangler deploy
```

More Instabox keys are added at runtime — in the gallery (**Instabox Keys**, admin key) or with `admin_add_instabox_key` —
never with a redeploy: each key is validated live before it is stored, sealed in D1 and used with automatic failover.

See [docs/deployment.md](docs/deployment.md) and [docs/operations.md](docs/operations.md).

## What was verified

A–F acceptance tests locally (rerun on the 3.1 engine: exit 0) and A, B, C, E, G against the live deployment, every artifact
FFprobe-verified from public GitHub downloads (e.g. 1920×1080 h264 `yuv420p` BT.709, `60/1`, 120 decoded frames, AAC 48 kHz,
QC 100). The 3.1 showcase film (below) was rendered end to end on this 2-vCPU host and verified independently of the
engine's own QC (full decode = 10,800 frames, EBU R128 meter, freeze detection).
Details, evidence and the honest list of what was **not** executed (Instabox sandbox creation is blocked by the
free plan's card requirement; Csound/SuperCollider/FAUST native renders): [docs/completion-report.md](docs/completion-report.md).

## Showcase: "Drawn, Not Recorded" (3 minutes, 1080p60)

A brand film about the studio itself, planned from [showcase/renderkitfram-3min.brief.json](showcase/renderkitfram-3min.brief.json)
with `scripts/plan-manifest.mjs` and rendered by the real pipeline: 21 generative scenes on a 100 BPM grid (every cut on a
beat, each act on a bar line), a D-minor score with an explicit Dm7–B♭maj7–Fmaj7–Cmaj7 progression, 86 sound cues (57
derived from the scenes' animation events + 29 designed), 17 Kokoro narration lines cut to their scene windows, mastered
to −14.1 LUFS / −1.6 dBTP. QC 100: 1920×1080, `60/1` CFR, 10,800 decoded frames, 0 frozen segments, 0 ms sync. Evidence:
[docs/evidence/showcase-film-3.1.json](docs/evidence/showcase-film-3.1.json). It is shown in the public gallery.

## Honest status

- **Instabox**: the REST integration is real (verified against the published OpenAPI contract: 181 routes, 79 error
  codes) and tested up to the API's own rejections. A free workspace requires a **verification card** before any
  sandbox can be created (`403 card_required`, https://dashboard.instabox.sh/card), and the key that was current at
  release time is **revoked** (`401 revoked_key` — it cannot be repaired; create a new one at
  https://dashboard.instabox.sh/api-keys). Several keys can be registered at once (**key ring**: gallery panel or
  `admin_add_instabox_key`), each validated live before it is stored, with durable per-key status and automatic failover.
  Until a key is `ok`, jobs run on self-hosted worker daemons through the identical protocol (the job record is
  labelled `executor: "external"`), and the gateway reports the block with the dashboard URL in `health_check` and
  in the job's error details.
- **R2** is not enabled on the Cloudflare account; GitHub Releases is the storage backend. A Worker can send at most
  100 MiB per outbound request (Cloudflare limit), so a film over 95 MiB is stored in its release as numbered parts and
  served as one contiguous file (`HTTP Range` supported) by the gateway's public `/files/{jobId}/{filename}` endpoint.
- Csound / SuperCollider / FAUST native synthesis adapters are implemented but not executed in this environment
  (no root to install them); BGM falls back to the procedural composer, which is fully tested.
- Cloudflare Workers never render: every completed video comes from a real worker execution verified by FFprobe.
- **The live Worker still runs the 3.0 code.** `main` is 3.1 (key ring, admin REST, new tools); the deployment needs
  `wrangler d1 migrations apply renderkitfram-db --remote` (adds `instabox_keys`) and `wrangler deploy` with the
  Cloudflare credentials, which this workspace does not have. Until then the gallery's *Instabox Keys* panel will
  report an older gateway; the 3-minute showcase film itself was rendered locally and is published.

Full list: [docs/limitations.md](docs/limitations.md). License: MIT — see [LICENSE](LICENSE).
