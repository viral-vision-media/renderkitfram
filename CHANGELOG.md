# Changelog — renderkitfram

## 3.0.0 (2026-12-30)

Creative-control release: "nothing pre-built, everything through the MCP link", long films, hundreds of videos,
honest measurements. Engine and gateway are versioned 3.0.0.

### Added
- **MCP: 54 tools** (+15): read-only creative catalogue (`list_scene_kinds`, `describe_scene`, `list_instruments`,
  `list_sfx_kinds`, `list_voices`, `list_moods`, `list_transitions`, `get_manifest_schema`), `create_video_batch`
  (≤100 full jobs per call, deadlines that grow with the queue position), `get_queue_stats`, `estimate_render`,
  `admin_update_agent`, `set_executor_mode`, `instabox_list_endpoints` + `instabox_api`.
- **Full creative control in `create_video`**: explicit `scenes[]` with free `visual` objects, per-scene
  `customHtml`/`customCss`/`customJs` (canvas with `ctx.lib(name)`), `transition` objects, multi-track `bgm`
  (`tracks`, `instruments`, `drumStyle`, `bassStyle`, `density`, `humanize`), designed `sfx` cues (9-parameter
  `design`), voice `narration` direction (8 styles + explicit parameters, 54 voices, per-segment pitch/gain),
  `palette` object, `styleParams`, `typography`, `render` (`maxParallelPages`, `encoderPreset`, `encoderCrf`,
  `screenshotMode`, `audioReactivity`), `manifestPatch` (validated deep-merge), films up to 30 minutes.
- **60 generative scene kinds** (was 19): three.js WebGL scenes, GLSL `shader_scene` (Shadertoy-style uniforms),
  matter-js physics, ECharts charts, d3 (tree/radial/treemap/pack/sunburst/force/sankey/chord/world map/…),
  KaTeX formulas, highlight.js code blocks, rough.js sketches, Zdog flat-3D, mind maps / org charts and 33
  generative canvas systems (particle text, flow fields, plexus, voronoi, starfield warp, kaleidoscope, fractal
  zoom, matrix rain, HUD dashboards, split-flap, word clouds, terrain wire, DNA helix, audio-reactive spectrum…).
  Vendored libraries (pinned, esbuild-built IIFE globals, deterministic rebuild checked in CI) are inlined only
  when a manifest needs them. 22 parametrized transitions, audio-reactive hooks.
- **Audio studio**: DSP toolkit, 41 synthesised instruments, 36 drum voices, style-aware arrangement engine
  (multi-track scores — a 10-minute score composes in ~40 s), 64 SFX kinds with a sound-design stage (pitch, drive,
  reverb, tail, reverse, filter, brightness, intensity), Kokoro narration with real timings across 54 voices and
  a voice-direction chain (high-pass, presence, air, de-esser, compressor, width, room, pitch), per-frame score
  analysis injected into the manifest for audio-reactive scenes.
- **Generated engine catalogue**: `renderkitfram_engine.catalogue` → `core/src/engine-catalogue.json`
  (`scripts/sync-engine-catalogue.mjs`, `--check` in CI) so the gateway's tool descriptions and validation never
  drift from the engine.
- **Instabox endpoint registry** (`infrastructure/instabox/endpoints.json`, 25 documented endpoints): add an API by
  adding a JSON entry; `instabox_api` calls any registered endpoint with redacted results and an audit trail.
- **Large artefacts**: files over 80 MiB (a 10-minute 1080p60 film) upload as numbered parts. Up to 95 MiB the
  gateway streams them into one asset (`/v1/jobs/{id}/assemble`); above that — a Worker can send at most 100 MiB per
  outbound request (Cloudflare limit, observed on production as a `413` after 2 MB of a 213 MB upload) — the parts
  stay in the release and the public `/files/{jobId}/{filename}` endpoint serves them as one contiguous file with
  HTTP Range support (native `pipeTo` per part + bounded upstream ranges — a JS loop over every chunk is killed by
  the free plan's 10 ms CPU limit, observed as `exceededCpu`). D1 migration `0004_artifact_meta.sql`. Unpublished jobs (`publishToGithubRelease:false`) report artefacts with their worker-side
  `localPath`.
- **Acceptance harness** A–J: H (v3 creative control), I (100-job burst), J (10-minute film, timed, chunked
  assembly). Live verifier 20 checks.

### Changed
- Planner: palettes are **generated** from the brief (harmony + WCAG contrast ≥ 4.5) instead of picked from a
  fixed list; long briefs get a denser, re-staged slate (≤ 80 extra pools, remixing on later cycles, chapters every
  6 scenes); a `narrationScript` is shared proportionally across the whole film and a film never repeats a line.
- Renderer defaults measured on a 2-core host: CDP `Page.captureScreenshot` with `optimizeForSpeed` (≈ +10 %),
  x264 `veryfast` (≈ +17 % vs `medium` at CRF 20), 2 parallel pages per profile (clamped by CPU/memory).
- Batch job creation costs one D1 round trip per job and one queue `sendBatch` per 100 messages.
- Long-form robustness (all found by the real 10-minute render): worker lease keep-alive during silent phases
  (minutes of narration synthesis, QC of a 36,000-frame master), asynchronous event delivery (≈39 % faster per
  short clip: 32.6 s → 20.0 s claim→finish), bounded-memory streaming stem mix (the full-length float64 mix was
  OOM-killed at 3.85 GB), float32 buses, parallel pages clamped by *available* memory, captions never past the
  segment end and timed from the Kokoro duration output (model export `model-files-v1.1`), `get_job` artefacts carry
  `localPath` for unpublished jobs, `estimateSeconds` includes the measured per-job overhead.
- Versions: engine, gateway, packages → 3.0.0.

### Fixed
- Worker uploads crashed with `NameError: PART_BYTES` on every artefact (class attribute referenced as a bare
  name) — caught by the new chunked-upload test.
- `enqueue()` overwrote the batch queue deadline, so later jobs of a big order could expire before being claimed.
- Planner consumed a long `narrationScript` only in the first few scenes; repeated scene copy as narration.
- Kokoro timings: `create_timed` + per-language codes; voice list completed to the real 54 voices.

## 2.0.0 (2026-12-30)

Control plane v2 + production plane v2. Everything below was executed and verified in this build unless marked
"not executed" (see [docs/limitations.md](docs/limitations.md)).

### Added
- MCP gateway v2 on Cloudflare Workers: proper Streamable HTTP transport (protocol negotiation, notifications → 202,
  session-tolerant), 39 tools, agent registry with SHA-256 hashed keys, scopes, per-minute rate limits, tenant
  isolation and revocation; minimal public `/health`.
- Job lifecycle with leases, heartbeats, atomic claims, priority scheduling, idempotency keys, checkpoint resume,
  cancel propagation (Instabox `pkill`), cron reconciler and recovery of gateway-side publishing.
- Pull-based worker protocol (`/v1/workers/poll|events|artifacts|done`) shared by Instabox sandboxes and self-hosted
  daemons; streaming artifact upload to GitHub Releases (draft → publish → public URLs).
- Instabox REST v1 client aligned with the published API (`Idempotency-Key`, `X-Confirm-Delete`, `wait=` long-poll,
  streamed file download, activity leases, snapshots) and a plan-aware sandbox pool with auto-bootstrap and snapshot
  reuse; precise `INSTABOX_CARD_REQUIRED` classification with dashboard/docs URLs.
- Creative planner: 19 aspect-aware scene components × 9 visual systems, scene-density scaling for long-form,
  exact integer-frame allocation for any duration, narration segments, frame-aligned SFX cues.
- Audio studio: streaming BGM composer (8 moods), 18 synthesized SFX kinds, Kokoro-82M ONNX narration with
  eSpeak-NG fallback and `ensure_kokoro_model`, Csound/SuperCollider/FAUST adapters, LUFS normalisation.
- QC v2 (decoded frame count, exact CFR, black/freeze, loudness, sync, weighted score), content-addressed chunk
  cache, benchmarks.
- Tests: 19 Vitest, 50 pytest (real Chromium renders), acceptance harness A–G with FFprobe verification,
  secret scanner, live deployment verifier.

### Fixed during real execution
- Draft releases are invisible to `by-tag` lookups (each upload created another draft); GitHub's current
  `upload_url` is `…/releases/{id}/asset` — the client now uses the release's own template.
- Poll response shape matched to the daemon contract (`{ job }`), worker load recomputed from assigned jobs.
- Worker daemon crashed for videos without narration (`Path("")` → directory).
- Planners produced zero-length scenes for sub-2 s clips; artifact URLs now refreshed after the release is published.
- Gateway redacted freshly issued keys before handing them to the admin.
