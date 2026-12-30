# Completion report — renderkitfram v2

Date: 2026-12-30 · Project: **renderkitfram** (official name) · Repository: https://github.com/viral-vision-media/renderkitfram

## What was implemented (all 20 TODO items)

| # | Area | Result |
|---|---|---|
| 1 | Audit & credentials | Full spec read; GitHub / Cloudflare / Instabox credentials verified without revealing values; real Instabox REST v1 discovered from its docs + OpenAPI. |
| 2 | Foundation | pnpm workspace, Vitest, pytest, wrangler; `.env.example` placeholders only; `.gitignore` for secrets; README, LICENSE, CONTRIBUTING, SECURITY, CHANGELOG, 9 docs. |
| 3 | Core contracts v1.1 | zod schemas, error taxonomy, integer timeline (60 FPS default; 24/25/30/50 only when asked), 5 profiles + custom. |
| 4 | Creative direction | 9 visual systems, genre inference, narration builder, pacing, chaptering, scene-density scaling, exact frame allocation for any duration. |
| 5 | Scene library | 19 aspect-aware components, bundled OFL fonts, deterministic `seek(frame)` runtime. |
| 6 | Aspect adaptation | Responsive re-layout per profile (16:9, 9:16, 1:1, 4:5, UHD, custom) — no stretch/crop. |
| 7 | Playwright renderer v2 | Deterministic frame capture, font readiness, crash recovery, concurrency limiter, chunk cache, benchmark CLI. |
| 8 | BGM | Streaming procedural composer (8 moods); SuperCollider / Csound / FAUST adapters (implemented; native execution not possible here). |
| 9 | SFX | 18 synthesized kinds, frame-aligned cues, stems preserved. |
| 10 | Narration & mixer | Kokoro-82M ONNX (verified), eSpeak-NG fallback, Piper optional; ducking, LUFS normalisation, SRT/VTT; 48 kHz. |
| 11 | FFmpeg engine | Strict CFR H.264 BT.709, decoded-frame-count verification, AAC 48 kHz, thumbnails, previews, captions, multi-export. |
| 12 | QC v2 | Full decode, exact fps & frames, black/freeze, EBU R128, sync, weighted score, hard fails, QA frames. |
| 13 | Long-form & recovery | Chunking, checkpoints, resume, heartbeat, cancel (Tests D & F). |
| 14 | Instabox adapter & pool v2 | Real-API client + plan-aware pool + bootstrap + snapshot reuse. **Sandbox creation blocked by Instabox (`403 card_required`) — see below.** |
| 15 | Orchestration | Full lifecycle, priority/concurrency, leases, retries from checkpoint, cron reconciler, cancel propagation. |
| 16 | MCP gateway & security | Streamable HTTP, 39 tools, hashed agent keys, scopes, rate limits, tenant isolation, revocation, audit. |
| 17 | Storage & publishing | Draft GitHub Releases → publish → public URLs; checksums; dedupe of race-created drafts; gallery manifest. |
| 18 | Testing | 19 Vitest · 50 pytest (real Chromium) · secret scan · live verifier · acceptance A–G with FFprobe verification. |
| 19 | Deploy & publish | Remote D1 migrations 0001–0003, Worker secrets, `wrangler deploy`, external verification 13/13, CI, Pages. |
| 20 | Docs & report | README, architecture, MCP tools, API, deployment, operations, security, Instabox, limitations, this report. |

## Endpoints

| Component | Address |
|---|---|
| Worker gateway | https://renderkitfram-gateway.renderkitfram.workers.dev |
| MCP endpoint | https://renderkitfram-gateway.renderkitfram.workers.dev/mcp |
| Health | https://renderkitfram-gateway.renderkitfram.workers.dev/health |
| Gallery | https://viral-vision-media.github.io/renderkitfram/ |
| Repository | https://github.com/viral-vision-media/renderkitfram |
| Video storage | GitHub Releases, e.g. https://github.com/viral-vision-media/renderkitfram/releases/tag/video-job_3q2h140n0p2j5m2i |

## Tests executed (all real, all FFprobe-verified from public downloads)

| Test | What | Result |
|---|---|---|
| pytest `tests/python` | 50 engine tests incl. real Chromium renders, resume, determinism | **50/50** |
| Vitest `tests/ts` | standards, profiles, planner (1 s … 120 s exact timelines), errors/redaction, JSON-schema conversion | **19/19** |
| A — Landscape | 16:9 1920×1080, 120 decoded frames, `60/1`, yuv420p BT.709, AAC 48 kHz, QC 100 | **PASS** (local + production) |
| B — Portrait | 9:16 1080×1920, same checks | **PASS** (local + production) |
| C — Audio | BGM (mood, 96 BPM) + 12 SFX cues + Kokoro narration (4 segments) + captions track; −14.1 LUFS / −1.4 dBTP; sync 0 ms | **PASS** (local + production) |
| D — Long-form | 20 s → 1200 frames, chunked render with narration, QC 100 | **PASS** (local) |
| E — Multiple jobs | low + high priority; high claimed first; both COMPLETED (1:1 1080×1080, 4:5 1080×1350); idempotency replay returns the same job | **PASS** (local + production) |
| F — Recovery | `SIGKILL` of the worker at ~18 % → history `QUEUED>RUNNING>INTERRUPTED>RUNNING>…>COMPLETED`, attempts 1, resumed from checkpoint | **PASS** (local) |
| G — MCP | initialize `2025-06-18`, 39 tools, capabilities, profiles, storyboard, project create/update/get, cancel while running, two formats from one brief, artifacts, publish, live releases, gallery, logs, usage, workers, idempotent replay | **PASS** (production) |
| Live verifier | anonymous + authenticated checks against the deployed Worker | **13/13** |

## Instabox status (honest)

- The Instabox REST integration is real and verified up to the API's own rejection: every sandbox creation is
  refused with **`403 card_required`** — the free plan needs a verification card (no charge) before any sandbox can
  exist: https://dashboard.instabox.sh/card. **No Instabox sandbox was created and no render ran inside Instabox.**
- The free plan also allows only **1 machine** (`limits.maxMachines = 1`), so the five-sandbox topology scales with the plan.
- What is ready: client (idempotency keys, `X-Confirm-Delete`, `wait=` long-poll, streamed downloads, activity
  leases, snapshots), plan-aware pool (reuse → resume → start → create), bootstrap script (`scripts/setup-instabox-worker.sh`),
  snapshot reuse, daemon start, cancel via `pkill`, precise error reporting with dashboard/docs URLs.
- What ran instead: the **same worker daemon/protocol on a self-hosted machine**, recorded honestly as
  `executor: "external"` on each job. Once a card is added, jobs run in Instabox without code changes.

## Continuous integration & delivery

- `.github/workflows/ci.yml` (push/PR, ignoring gallery-manifest commits): pnpm typecheck, bootstrap-script sync
  check, Vitest, secret scan (tree + history), pytest with real Chromium on the runner, `rkf health`.
- `.github/workflows/pages.yml` (push to `apps/gallery/**`): deploys the gallery — so every `publish_video`
  updates the public site automatically.
- Latest runs: CI `071ccb1` **success** · Gallery Pages `1c8b45b` **success** (3 published videos listed live).

## Other limitations

- **R2** is not enabled on the Cloudflare account → GitHub Releases is the storage backend.
- **Csound / SuperCollider / FAUST** adapters are implemented but were not executed here (no root to install them);
  BGM used the fully tested procedural composer. (`pyfaust` on PyPI is not the Faust compiler; the adapter uses native `faust`.)
- Narration quality is Kokoro-82M / eSpeak-NG class.
- Throughput on this 2-vCPU host ≈ 8–10 fps at 1080p60 (Instabox default is 4 vCPU).

## Bugs found and fixed by real execution

Draft releases invisible to by-tag lookups (duplicate drafts) · GitHub's current `upload_url` is `…/releases/{id}/asset` ·
poll response shape · worker load drift after a lost daemon · `Path("")` directory upload crash · zero-length scenes for
sub-2 s clips · stale draft URLs after publish · key redaction in key-issuing tools · `update_project` re-planning ·
scene density for long videos · zod default thunks in schema export.
