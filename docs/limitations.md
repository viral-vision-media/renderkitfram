# Limitations & honest status

Nothing below is hidden behind simulated success. Each line is a real constraint observed during the build.

## External blockers (require your action)

| Blocker | Evidence | How to unblock |
|---|---|---|
| **Instabox requires a verification card on the free plan.** Any `POST /v1/machines` is refused with `403 card_required` — "add a card before you create a sandbox on the free plan (no charge) … or upgrade the workspace". No sandbox can exist until then, so **no Instabox render has been executed**. The gateway classifies this precisely and reports it (`health_check.instabox`, job `errorDetails.details.docsUrl/actionUrl`). | Real API call during this build; docs: https://instabox.sh/docs/errors#card-required | Add a card at https://dashboard.instabox.sh/card, then call `retry_job` or submit a new job — the pool, bootstrap, snapshot and daemon code paths are implemented and the same daemon is proven on self-hosted workers. |
| **Instabox free plan allows 1 machine** (`limits.maxMachines = 1`). The "five sandboxes" topology scales with the plan; the pool sizes itself from `GET /v1/usage`, so with one machine it runs one concurrent render. | `GET /v1/usage` during this build | Upgrade the plan; `DEFAULT_POOL_SIZE=5` is already the target. |
| **Cloudflare R2 is not enabled** on the account (no R2 binding possible). | Account capabilities check | Enable R2 and add a bucket binding; the artifact backend is abstracted (`storageBackend` field), GitHub Releases is the default. |

## Environment-dependent (implemented, not executed here)

| Item | Status |
|---|---|
| Csound / SuperCollider / FAUST native synthesis adapters (`audio/adapters.py`: generated scores, NRT render, mastering chain) | Implemented with graceful fallback; **not executed in this environment** (no root to install them). BGM uses the procedural composer, which is fully tested (8 moods, streamed bar-by-bar). Note: PyPI `pyfaust` is **not** the Faust DSP compiler; the adapter calls the native `faust` CLI. |
| Kokoro-82M ONNX narration | Verified locally on this host (CPU inference, ~3.5 s for a 7.6 s clip) and in end-to-end job renders; on Instabox it downloads the model once during bootstrap (~300 MB). Falls back to eSpeak-NG (always available) when unavailable. |
| Instabox bootstrap script (`scripts/setup-instabox-worker.sh`) | Written and syntax-checked; **not run on a sandbox** for the reason above. It installs ffmpeg, espeak-ng, optional engines, Python deps, Playwright Chromium and the Kokoro model, verifies `rkf health`/`plugins` and writes a marker for snapshot reuse. |
| Render throughput | ≈8–10 fps for 1080p60 on this 2-vCPU host (a 3 s clip renders in ~30 s plus audio/QC). Instabox default size is 4 vCPU / 8 GiB. |

## Design constraints

- **Strict CFR only.** Rates other than 60 FPS must be named explicitly (24/25/30/50); `fps: 48` is rejected.
- **Pure generation.** No stock footage, no screen recording, no external images unless provided as URLs inside a
  `custom` scene; fonts are bundled OFL (Inter, JetBrains Mono, Playfair Display, Bebas Neue).
- **Audio is synthesised.** BGM/SFX are procedural; `external_url` BGM is fetched and conformed. Narration quality
  is Kokoro/eSpeak class, not a commercial voice.
- **GitHub Releases as storage** is subject to GitHub's release-asset limits and public-repo visibility; private
  distribution is out of scope.
- **Cron granularity** is one minute: a worker that dies silently is detected within `STALE_HEARTBEAT_SECONDS`
  (120 s in production) plus the next tick.
- **Queue deadlines** (30 min) fail jobs that no executor claims; the error names the available executors and the
  Instabox block.
