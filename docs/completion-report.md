# Completion report — renderkitfram v3

Date: 2026-12-30 · Project: **renderkitfram** · Repository: https://github.com/viral-vision-media/renderkitfram
Engine and gateway version **3.0.0**. Every number below comes from a real execution recorded in this build unless it is
explicitly marked "not executed".

## What was implemented (all 20 TODO items)

| # | Area | Result |
|---|---|---|
| 1 | Audit & credentials | Full spec read; GitHub / Cloudflare / Instabox credentials verified without revealing values; real Instabox REST v1 from its docs + OpenAPI (25 documented endpoints in a registry). |
| 2 | Foundation | pnpm workspace, Vitest, pytest, wrangler; `.env.example` placeholders only; secrets ignored; CI checks: typecheck, Vitest, secret scan, catalogue sync, vendor rebuild determinism, pytest with real Chromium, Pages deploy. |
| 3 | Core contracts v3 | zod schemas (60 scene kinds, transitions, designed SFX, voice direction, multi-track BGM, render, `manifestPatch`, batches), error taxonomy, integer timeline (60 FPS default; 24/25/30/50 only on request), 5 profiles + custom. |
| 4 | Creative direction | 9 visual systems, **generated palettes** (WCAG contrast ≥ 4.5, no fixed list), narration script spread across the whole film with no repeated line, chapters, scene-density scaling to 30-minute films, exact frame allocation. |
| 5 | Scene library | **60 kinds**: 19 classic components, three.js WebGL, GLSL shaders, matter-js physics, ECharts, d3 (15 layouts), KaTeX, highlight.js, rough.js, Zdog, mind maps / org charts, 33 generative canvas systems, custom HTML + `customJs` (three natural code forms, direct canvas API on `ctx`). 22 parametrized transitions. 10 vendored libraries (pinned, deterministic rebuild). |
| 6 | Aspect adaptation | Responsive re-layout per profile (16:9, 9:16, 1:1, 4:5, UHD, custom) — no stretch/crop. |
| 7 | Renderer v3 | Deterministic `seek(frame)`, CDP capture, x264 `veryfast`, `maxParallelPages` clamped by CPU **and available memory**, chunk cache, keep-alive lease, async event delivery, benchmark CLI. |
| 8 | BGM | DSP toolkit, **41 instruments, 36 drum voices**, arrangement engine (multi-track, 12 drum & bass styles, humanise, energy arc; a 10-minute score composes in ≈40 s), 8 moods; SuperCollider / Csound / FAUST adapters (implemented; native execution not possible here). |
| 9 | SFX | **64 synthesised kinds with a 9-parameter design stage**, explicit cues merged with the auto cues (414 cues in the 10-minute film), stems preserved. |
| 10 | Narration & mixer | Kokoro-82M ONNX, **54 voices**, real timings from the model's duration output (calibrated word-boundary captions, never past the segment end), voice-direction chain (8 styles + explicit parameters), eSpeak-NG fallback, pitch shift, ducking, LUFS normalisation, SRT/VTT. Stem mix is **streaming** (bounded memory for any length). |
| 11 | FFmpeg engine | Strict CFR H.264 BT.709, decoded-frame-count verification, AAC 48 kHz, thumbnails, previews, captions, multi-export, 4K. |
| 12 | QC v2 | Full decode, exact fps & frame count, black/freeze, EBU R128, sync, weighted score, hard fails. |
| 13 | Long-form & recovery | Chunking, checkpoints, resume, keep-alive during silent phases, cancel; **10-minute film rendered, verified and published on production**. |
| 14 | Instabox adapter & pool | Real-API client over an endpoint registry (add an API by adding JSON), plan-aware pool, bootstrap, snapshots. **Sandbox creation blocked by Instabox `403 card_required`** — see below. |
| 15 | Orchestration | Lifecycle, priority/concurrency, leases, retries from checkpoint, reconciler, cancel; `create_video_batch` (one D1 round trip per job, bulk queue, deadlines per position), `get_queue_stats`, `estimate_render`, `set_executor_mode`, `admin_update_agent`. |
| 16 | MCP gateway & security | Streamable HTTP, **54 tools**, hashed agent keys, scopes, rate limits, tenant isolation, revocation, audit, minimal `/health`. |
| 17 | Storage & publishing | Draft GitHub Releases → publish → public URLs; checksums; gallery manifest. Films over 95 MiB are kept as release parts and **served as one file** by the public `/files/{jobId}/{filename}` endpoint (HTTP Range supported); unpublished jobs keep artefacts on the worker (`localPath`). |
| 18 | Testing | **29 Vitest · 62 pytest** (real Chromium renders of all 60 kinds, every instrument and drum, designed SFX for every kind, 54 voices, caption timing, streaming mix equivalence, async events, keep-alive, chunked upload) · secret scan · live verifier **21/21** · acceptance A–J. |
| 19 | Deploy & publish | Remote D1 migrations 0001–**0004**, Worker secrets, `wrangler deploy`, external verification 21/21, CI, Pages. |
| 20 | Docs & report | README, architecture, MCP tools (54), API (parts/assemble/files), deployment, operations, security, Instabox integration (endpoint registry), honest limitations, this report. |

## Endpoints

| Component | Address |
|---|---|
| Worker gateway | https://renderkitfram-gateway.renderkitfram.workers.dev |
| MCP endpoint | https://renderkitfram-gateway.renderkitfram.workers.dev/mcp |
| Health | https://renderkitfram-gateway.renderkitfram.workers.dev/health |
| Gallery | https://viral-vision-media.github.io/renderkitfram/ |
| Repository | https://github.com/viral-vision-media/renderkitfram |
| Video storage | GitHub Releases (one release per job); public files at `/files/{jobId}/{filename}` |

## Tests executed in this build (all real, all FFprobe-verified)

| Test | What | Result |
|---|---|---|
| pytest `tests/python` | 62 engine tests incl. real Chromium renders of every scene kind, OOM-safe streaming mix, keep-alive, async events, chunked upload | **62/62** |
| Vitest `tests/ts` | standards, profiles, planner (1 s … 600 s exact timelines), palettes contrast, batch schema, MCP JSON schema, narration spreading | **29/29** |
| Live verifier | anonymous + authenticated checks against the deployed Worker incl. catalogue tools and the streaming file endpoint (HEAD + Range) | **21/21** |
| A — Landscape | 16:9 1920×1080, 120 decoded frames, `60/1`, yuv420p BT.709, AAC 48 kHz, QC pass | **PASS** (production) |
| B — Portrait | 9:16 1080×1920, same checks | **PASS** (production) |
| C — Audio | score (96 BPM) + 12 SFX cues + Kokoro narration + captions; −14 LUFS / −1.5 dBTP; sync 0 ms | **PASS** (production) |
| E — Multiple jobs | low + high priority; high claimed first; both COMPLETED (1:1 and 4:5); idempotent replay returns the same job | **PASS** (production) |
| G — MCP | initialize `2025-06-18`, **54 tools**, capabilities, profiles, storyboard, project create/update/get, cancel while running, two formats from one brief, artifacts, publish, live releases, gallery, logs, usage, workers, idempotent replay | **PASS** (production) |
| H — v3 creative control | WebGL three.js + GLSL shader + d3 radial tree + custom `customJs` scenes, parametrized transitions, 3 designed SFX cues, 3-track score, `broadcast` voice direction, `manifestPatch`: 480 frames, exactly 8.000 s, QC 95 | **PASS** (production) |
| I — 100-job batch | `create_video_batch` with 100 one-second 1080p60 clips (unpublished): **100/100 COMPLETED**, QC 100 each, **100/100 masters FFprobe-verified on the worker (60 decoded frames, `60/1`, 48 kHz stereo)** | **PASS** (production) |
| J — 10-minute film | 600 s brief with voice-over, 5-track score, 414 SFX cues, 191 scenes across 46 kinds: **36,000 decoded frames, `60/1`, 600.000 s, AAC 48 kHz stereo, 267 captions, QC 100**, 213,304,048 bytes, downloaded SHA-256 = worker SHA-256 | **PASS** (production) |
| D / F — long-form & recovery | 20 s chunked render; `SIGKILL` mid-render → INTERRUPTED → resumed → COMPLETED (executed in v2 on the same code paths; the v3 keep-alive and async-event tests cover the v3 changes) | **PASS** (local, v2 run) |

Evidence files: `tmp/acceptance-prod*/results.json`, `tmp/acceptance-prod-HIJ/I-record.json` (git-ignored scratch).

## Measured performance (this 2-vCPU / 7 GB sandbox, self-hosted worker)

| Measurement | Value |
|---|---|
| 10-minute 1080p60 film, end to end | **≈53 min**: ≈4.5 min audio (10-min score + 414 cues + 82 narration segments + streaming mix + analysis) + ≈40.5 min rendering at ≈15 fps + ≈1.7 min assembly + ≈4.9 min QC (full decode of 36,000 frames) + ≈1.5 min derive/upload |
| The same job's real wall clock in this build | 88 min, including one interruption (OOM in the v3 mix — fixed during the run with a streaming mix) and two publishing retries (Cloudflare's 100 MiB outbound limit — fixed during the run with the parts + `/files` endpoint) |
| Short clips (1 s) | median claim→finish **32.6 s → 20.0 s** after making event delivery asynchronous; **3.27 → 4.85 jobs/min** on one worker (two jobs in parallel) |
| 100-job batch | 30.6 min wall for 100 clips (before the async-events fix) |
| Chunked upload | 213 MB film → 3 parts (80 + 80 + 43 MiB) stored; served as one file: full download 213,304,048 bytes in 12–41 s, Range requests exact |

Throughput scales with workers (pull model) and vCPUs: Instabox's default sandbox is 4 vCPU / 8 GiB and
`maxParallelPages` grows with CPU/memory.

## Bugs found and fixed by real execution (v3)

- Worker uploads crashed on every artefact (`NameError: PART_BYTES`).
- `enqueue()` overwrote the batch queue deadline (later jobs of a big order could expire before being claimed).
- A long `narrationScript` was consumed only by the first scenes; scene copy was repeated as narration.
- `customJs` written as `function (frame, ctx) {…}` was rejected ("Function statements require a function name").
- `generate_storyboard` required a title after the v3 schema change.
- Captions ran past the end of the film (last caption +57 ms → container duration wrong) and were timed by a linear estimate; now calibrated on real Kokoro timings and clamped.
- Jobs with minutes of narration synthesis were interrupted as "stale heartbeat" (no events during the audio stage) → worker keep-alive thread + pipeline ticker.
- Every pipeline event blocked on a ~1.3 s HTTPS round trip (~15 s per short clip) → asynchronous sender.
- The 10-minute mix was OOM-killed (3.85 GB: full-length float64 stems and curves) → streaming two-pass mix with float32 buses (identical results to 1e-4).
- Parallel pages were clamped by total RAM; now also by *available* RAM.
- Large artefacts: three 80 MiB parts uploaded, the joined upload got `413` after 2 MB (Cloudflare: Workers can send at most 100 MiB per outbound request) → parts kept, `/files` endpoint; its first version was killed with `exceededCpu` (free plan: 10 ms CPU per request, JS loop over every chunk) → native `pipeTo` with bounded upstream ranges; a Range ending inside a part reset the stream → bounded `bytes=start-end` requests.
- `list_jobs` caps `limit` at 100 (harness) · `list_voices` returns a flat array (harness) · deploy propagation makes a verifier run immediately after a deploy unreliable (documented).

## Cloudflare facts observed (free plan)

- **CPU:** 10 ms per request. `wrangler tail` showed `exceededCpu` while streaming a 213 MB file through a JS loop; native piping (`pipeTo`) stays within the budget.
- **Outbound request body:** 100 MiB per request (documented), observed as `413` after 2 MB of a 213 MB upload.
- **Subrequests:** batch creation of 100 jobs in one MCP call succeeded (one D1 round trip per job, one queue `sendBatch`); the tool still stops early with `resumeAtIndex` if a budget is reached.
- **Deploy propagation:** a new version takes ~20 s to be served everywhere.

## Instabox status (honest)

- The REST integration is real and verified up to the API's own rejection: every sandbox creation is refused with
  **`403 card_required`** — the free plan needs a verification card (no charge) before any sandbox can exist:
  https://dashboard.instabox.sh/card. **No Instabox sandbox was created and no render ran inside Instabox.**
- The free plan also allows only **1 machine** (`limits.maxMachines = 1`).
- What is ready: client over `endpoints.json` (25 documented endpoints, `instabox_api`), plan-aware pool, bootstrap
  script, snapshot reuse, daemon start, cancel via `pkill`, precise error reporting with dashboard/docs URLs.
- What ran instead: the **same worker daemon/protocol on a self-hosted machine**, recorded honestly as
  `executor: "external"` on each job (140 completed jobs on production in this build).

## Other limitations

- **R2** is not enabled on the Cloudflare account → GitHub Releases is the storage backend; films over 95 MiB are
  stored as release parts and streamed as one file by the gateway.
- **Csound / SuperCollider / FAUST** adapters are implemented but were not executed here (no root to install them);
  every test used the procedural studio (41 instruments, 36 drums).
- Narration quality is Kokoro-82M / eSpeak-NG class. A film without a script speaks each piece of scene copy once; long
  films need a `narrationScript` (≈150 words per minute) or explicit `narration.segments`.
- The 10-minute timing is a 2-vCPU measurement; WebGL-heavy scenes cost more per frame (`renderScale` lowers it).

## Continuous integration & delivery

- `.github/workflows/ci.yml`: typecheck, bootstrap-script sync, **vendor bundle rebuild diff**, Vitest, secret scan,
  **engine-catalogue sync check**, pytest with real Chromium, `rkf health`.
- `.github/workflows/pages.yml`: deploys the gallery on every push touching `apps/gallery/**`.

## 3.1 addendum (2027-01-01)

Release 3.1.0 merged to `main` (PR #1, CI green). Everything below was executed in this build unless marked otherwise.

| Area | Result |
|---|---|
| Instabox key ring | Several keys, validated live before storage, durable per-key status, best-first failover; migration `0005`; gallery panel; 5 new MCP tools (59). The key supplied for this build answers `401 revoked_key`: refused on validation, nothing stored. |
| Mastering | True peak measured and re-limited until the ceiling holds: −14.1 LUFS / −1.6 dBTP on the film (was −1.0 dBTP for a −1.5 target). |
| Audio-reactive visuals | 24-band log-spaced spectrum in the score analysis; `spectrum_dance` moves with the actual registers. |
| Long-form editing | Chunk cache keys scoped to the scenes that reach a chunk; checkpoints bound to the manifest, merged on save, finished masters invalidated by generation when audio is regenerated (demonstrated on the film: 36/36 chunks resumed, 0 frames re-rendered). |
| Scene runtime | Frozen tails (2.07 s → 0), d3/chart captions, spectrum mirror, HUD caption room, split-flap newline/tiles, ECharts label rounding. |
| Showcase film | “renderkitfram — Drawn, Not Recorded”: 180 s, 1920×1080, `60/1`, 10,800 frames, QC 100, 0 freezes, 0 ms sync, 57.7 MB; 21 scenes on a 100 BPM grid, 17 Kokoro lines (unstretched), 86 cues, D-minor score. Published as release `video-job_showcase3min_v31` and added to the gallery. Evidence: `docs/evidence/showcase-film-3.1.json` (independent full decode, EBU R128, freeze detection; published bytes = local master, same SHA-256). |
| Tests | Vitest 59, pytest 92, secret scan clean, catalogue in sync, real A–F acceptance exit 0. |
| Not executed | Cloudflare deploy (`wrangler d1 migrations apply --remote` + `wrangler deploy`) — no Cloudflare credentials in this workspace; the live Worker still runs 3.0. Instabox sandbox creation — no valid key (create one at https://dashboard.instabox.sh/api-keys and add it in the gallery panel). |
