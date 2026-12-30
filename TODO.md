# renderkitfram — Master TODO (20 big items)

Status legend: `[x]` done · `[!]` done to the real external limit (blocker documented in docs/limitations.md)

## Track the work

1. [x] **Audit, feasibility & credentials** — read the full spec; clone & audit existing V1; verify GitHub, Cloudflare and Instabox credentials (never printed); discover the real Instabox API (docs + OpenAPI); probe the live Worker; confirm D1/Queues/Pages capabilities.
2. [x] **Project foundation** — pnpm workspace, Vitest, pytest `.venv`, wrangler; `.env.example` (placeholders only), `.gitignore` (secrets, `.dev.vars`, `.local-*-key`), README, LICENSE, CONTRIBUTING, SECURITY, CHANGELOG, `docs/*`.
3. [x] **Core contracts v1.1** — zod schemas, error taxonomy (`ERROR_RESPONSES`, retry policy, `redactSecrets`), integer-tick timeline (60 FPS default; 24/25/30/50 only on explicit request), 5 render profiles + custom (19 Vitest tests).
4. [x] **Creative direction engine** — genre / visual-language inference, 9 distinct visual systems, narration script builder, adaptive pacing, chaptering (≥75 s), scene-density scaling, exact frame allocation for any duration.
5. [x] **Scene component library** — 19 aspect-aware components (kinetic typography, lower thirds, charts, big stats, process diagrams, parallax, particles, outro…), bundled OFL fonts.
6. [x] **Aspect-ratio adaptation** — per-layout composition rules, safe margins per profile, typography re-flow, one project → many profiles (16:9, 9:16, 1:1, 4:5, UHD, custom).
7. [x] **Playwright renderer v2** — deterministic `seek(frame)`, font readiness, crash recovery, concurrency limiter, chunk cache, benchmark CLI (`rkf benchmark`).
8. [x] **Audio — BGM** — streaming bar-by-bar procedural composer (8 moods, intro/outro, beat sync), SuperCollider / Csound / FAUST adapters with availability detection, external-URL input. Native adapters implemented but **not executed here** (no root).
9. [x] **Audio — SFX** — 18 synthesized SFX kinds, ≥3 intentional cues per video aligned to the runtime's animation window, stems preserved.
10. [x] **Audio — narration & mixer** — Kokoro-82M ONNX (verified locally) + espeak-ng fallback + Piper optional, `atempo` timing fit, sidechain ducking, LUFS normalisation (−14 LUFS, −1.5 dBTP), SRT/VTT captions, 48 kHz stereo.
11. [x] **FFmpeg media engine** — strict CFR H.264 (BT.709 limited range, CRF 20 + bitrate cap), exact decoded-frame-count verification, AAC 48 kHz, thumbnails, previews, captions, multi-export, 4K profile.
12. [x] **QC engine v2** — full decode, exact fps & frame count, black/freeze detection, EBU R128, sync delta, weighted score, hard-fail rules, QA frames.
13. [x] **Long-form, checkpoints & recovery** — chunked rendering, checkpoints, resume, heartbeat, cancel, memory bounds (Tests D & F passed: 1200 frames; `SIGKILL` mid-render → INTERRUPTED → resumed → COMPLETED).
14. [!] **Instabox adapter & sandbox pool v2** — real-API client (idempotency keys, `X-Confirm-Delete`, `wait=` long-poll, streaming download, activity leases, snapshots) and plan-aware pool with bootstrap + snapshot reuse are implemented and typechecked; **sandbox creation is blocked by Instabox `403 card_required`** (free plan needs a verification card) so no Instabox render was executed — see docs/limitations.md.
15. [x] **Job orchestration & scheduler** — full lifecycle, priority + concurrency limits, worker registry, leases/heartbeats, retries from checkpoint, cron reconciler, cancel propagation (worker flag + Instabox `pkill`), per-worker scoped keys.
16. [x] **MCP gateway & security** — Streamable HTTP server (negotiation, 202 notifications, 405 GET), 39 tools, agent registry (SHA-256 hashed keys, scopes, rate limits, revocation), tenant isolation, validation, audit logs, minimal public `/health`.
17. [x] **Artifact storage & publishing** — gateway streams artifacts into draft GitHub Releases (`FixedLengthStream`), publishes on completion, refreshes public URLs, dedupes race-created drafts, records checksums, writes the GitHub Pages gallery manifest.
18. [x] **Testing suite** — 19 Vitest, 50 pytest (real Chromium renders), secret scanner, chaos/recovery (Test F), live verifier; acceptance Tests A–G executed for real with FFprobe verification: A–F locally and A,B,C,E,G against the **deployed** gateway (self-hosted worker, labelled `executor: "external"`).
19. [x] **Deploy & publish** — remote D1 migrations (0001–0003), Worker secrets via `wrangler secret put`, `wrangler deploy` (queue producer+consumer, cron), external verification 13/13, commit + push, CI (typecheck, Vitest, pytest, secret scan, Pages deploy).
20. [x] **Docs & completion report** — README, architecture, MCP tools, API, deployment, operations, security, Instabox integration, honest limitations; `docs/completion-report.md`.
