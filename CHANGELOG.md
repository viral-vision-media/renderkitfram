# Changelog — renderkitfram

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
