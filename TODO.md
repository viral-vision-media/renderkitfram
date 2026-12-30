# renderkitfram — Master TODO (20 big items)

Status legend: `[ ]` todo · `[~]` in progress · `[x]` done · `[!]` blocked externally (see docs/limitations.md)

## Track the work

1. [x] **Audit, feasibility & credentials** — read the full spec; clone & audit existing V1; verify GitHub, Cloudflare and Instabox credentials; discover the real Instabox API (llms-full.txt + OpenAPI); probe the live Worker.
2. [ ] **Project foundation** — toolchain (pnpm, vitest, pytest, wrangler), monorepo layout, `.env.example`, `.gitignore`, README, LICENSE, CONTRIBUTING, SECURITY, CHANGELOG.
3. [ ] **Core contracts v1.1** — Zod schemas, error model, integer-tick timeline (60 FPS platform default; 24/25/30/50 only on explicit request), render profiles incl. 4K and custom.
4. [ ] **Creative direction engine** — genre / visual-language inference, several distinct visual systems (no single template), narration script builder, adaptive pacing, chaptering.
5. [ ] **Scene component library** — kinetic typography, lower thirds, animated charts, big-number stats, process diagrams, parallax layers, particles, title/outro cards; all aspect-aware.
6. [ ] **Aspect-ratio adaptation** — per-layout composition rules, platform safe zones, typography re-flow, one project → many export profiles.
7. [ ] **Playwright renderer v2** — deterministic seek, font/asset wait, JS-error capture, crash recovery, concurrency control, virtual time, throughput benchmark.
8. [ ] **Audio — BGM** — procedural composer v2 (6 moods, intro/outro, beat sync), SuperCollider / Csound / FAUST adapters with availability detection, licensed-audio input.
9. [ ] **Audio — SFX** — ≥12 synthesized SFX kinds, ≥3 intentional cues per video aligned to visual events, stems preserved.
10. [ ] **Audio — narration & mixer** — Kokoro adapter + espeak-ng fallback, sentence timing alignment, ducking, fades, LUFS normalization, SRT/VTT captions, 48 kHz stereo.
11. [ ] **FFmpeg media engine** — strict CFR encoding, exact frame-count verification, AAC 48 kHz, thumbnails, previews, captions, multi-export, 4K.
12. [ ] **QC engine v2** — decode-all-frames, black/freeze detection, LUFS, sync, scene completeness, weighted score, hard-fail rules, QA frame extraction.
13. [ ] **Long-form, checkpoints & recovery** — chunk rendering, checkpoints, resume, heartbeat, cancel/pause, memory bounds (Tests D & E).
14. [ ] **Instabox adapter & sandbox pool v2** — real-API fixes (`X-Confirm-Delete`, streaming, operation `wait`, activity leases), plan-aware pool, auto-bootstrap, pre-optimized snapshot, cleanup.
15. [ ] **Job orchestration & scheduler** — full lifecycle, priority + concurrency limits, worker registry, retries/backoff, cron reconciler, cancel propagation, per-job callback tokens.
16. [ ] **MCP gateway & security** — proper Streamable HTTP, agent registry (hashed keys, scopes, rate limits, revocation), tenant isolation, validation, audit logs.
17. [ ] **Artifact storage & publishing** — gateway streams outputs to GitHub Releases (MCP-managed), artifact manifest with checksums, GitHub Pages gallery.
18. [ ] **Testing suite** — unit, integration, contract, security, chaos/recovery, benchmarks; acceptance Tests A–G with real execution and FFprobe verification.
19. [ ] **Deploy & publish** — CI, D1 migrations, Queues + cron, secrets via wrangler, deploy, external verification, commit/push, GitHub Pages.
20. [ ] **Docs & completion report** — setup, MCP usage, operations, security, honest limitations.
