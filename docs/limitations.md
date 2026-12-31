# Limitations & honest status

Nothing below is hidden behind simulated success. Each line is a real constraint observed during the build.

## External blockers (require your action)

| Blocker | Evidence | How to unblock |
|---|---|---|
| **Instabox requires a verification card on the free plan.** Any `POST /v1/machines` is refused with `403 card_required` — "add a card before you create a sandbox on the free plan (no charge) … or upgrade the workspace". No sandbox can exist until then, so **no Instabox render has been executed**. The gateway classifies this precisely and reports it (`health_check.instabox`, job `errorDetails.details.docsUrl/actionUrl`). | Real API call during this build; docs: https://instabox.sh/docs/errors#card-required | Add a card at https://dashboard.instabox.sh/card, then call `retry_job` or submit a new job — the pool, bootstrap, snapshot and daemon code paths are implemented and the same daemon is proven on self-hosted workers. |
| **A revoked Instabox key cannot be repaired.** The key supplied during this build answers `401 revoked_key` on every route. The gateway refuses to store it (`admin_add_instabox_key` → `401 INSTABOX_KEY_INVALID` with Instabox's message; nothing is written), and a key that turns `invalid` later is skipped until re-added. | Live validation against `https://api.instabox.sh/v1/me` during this build | Create a new key at https://dashboard.instabox.sh/api-keys and add it in the gallery (**Instabox Keys**) or with `admin_add_instabox_key`; the validation step reports immediately whether it is live. |
| **Instabox free plan allows 1 machine** (`limits.maxMachines = 1`). The "five sandboxes" topology scales with the plan; the pool sizes itself from `GET /v1/usage`, so with one machine it runs one concurrent render. | `GET /v1/usage` during this build | Upgrade the plan; `DEFAULT_POOL_SIZE=5` is already the target. |
| **Cloudflare R2 is not enabled** on the account (no R2 binding possible). | Account capabilities check | Enable R2 and add a bucket binding; the artifact backend is abstracted (`storageBackend` field), GitHub Releases is the default. |

## Environment-dependent (implemented, not executed here)

| Item | Status |
|---|---|
| Csound / SuperCollider / FAUST native synthesis adapters (`audio/adapters.py`: generated scores, NRT render, mastering chain) | Implemented with graceful fallback; **not executed in this environment** (no root to install them). BGM uses the procedural composer, which is fully tested (8 moods, streamed bar-by-bar). Note: PyPI `pyfaust` is **not** the Faust DSP compiler; the adapter calls the native `faust` CLI. |
| Kokoro-82M ONNX narration | Verified locally on this host (CPU inference, ~3.5 s for a 7.6 s clip) and in end-to-end job renders; on Instabox it downloads the model once during bootstrap (~300 MB). Falls back to eSpeak-NG (always available) when unavailable. |
| Instabox bootstrap script (`scripts/setup-instabox-worker.sh`) | Written and syntax-checked; **not run on a sandbox** for the reason above. It installs ffmpeg, espeak-ng, optional engines, Python deps, Playwright Chromium and the Kokoro model, verifies `rkf health`/`plugins` and writes a marker for snapshot reuse. |
| Render throughput | Measured per scene of the 3-minute showcase film on this 2-vCPU host (CDP capture, x264 `fast` CRF 19, one page): **9–17 fps, mean ≈14.7 fps** at 1080p60 — the frame capture sets the pace, not the scene's complexity (text, canvas, d3 and ECharts all land in the same band). ≈10–12 fps with the v3 defaults (x264 `veryfast`, 2 parallel pages — measured, see `rkf benchmark`). The bottleneck is JPEG encoding inside the browser (~50–68 ms/frame at 1080p), which is CPU-bound, so parallel pages do not help on 2 cores; they do on larger machines (the default scales with CPU/memory). `--use-angle=swiftshader` makes capture 4× slower and is not used; WebGL scenes run on SwiftShader in headless Chromium. Instabox default size is 4 vCPU / 8 GiB. |
| **A Worker can send at most 100 MiB per outbound request** (Cloudflare limit; raising a zone's upload size does not apply to Worker subrequests). A film larger than that therefore cannot be pushed from the gateway to GitHub as one asset: a 10-minute 1080p60 film is 200–600 MiB. | Observed on production: three 80 MiB parts uploaded, the 213 MB joined upload answered `413` after 2 MB; Cloudflare limits doc: "request body sent to an external service: 100 MiB by default" | **Implemented:** artefacts over 95 MiB are kept in the GitHub Release as numbered parts (`<file>.partNN`) and served as one file by the gateway's public `/files/{jobId}/{filename}` endpoint (contiguous stream, HTTP Range supported). `get_artifacts` reports `storage: "github_release_parts"` with the part list; every download streams through the Worker. Enable R2 for single-object storage of large films (not enabled on this account). |
| **Cloudflare Workers free-plan limits (observed on production)** | The token cannot read the subscription, but `wrangler tail` showed **`exceededCpu`** while streaming a 213 MB file through a JS loop — the 10 ms CPU-per-request limit of the free plan. Handled in code: artefacts are uploaded in parts ≤ 80 MiB; the public `/files` endpoint copies bytes with native `pipeTo` (no JS per chunk) and resolves ranges with bounded upstream `Range` requests; batch job creation costs one D1 round trip per job and stops early with `resumeAtIndex` if a budget is reached. A paid plan raises CPU to 30 s per request and subrequests to 1,000. |
| Large batch in one MCP call | `create_video_batch` accepts ≤100 jobs per call (one D1 round trip per job, one queue `sendBatch`). A 100-job batch was created in one MCP call on the free plan (16.5 s). If a budget is ever reached the tool returns the created jobs plus `resumeAtIndex`; call again with the remainder (same idempotency keys are safe). |
| Narration without a script | A film with no `narrationScript` speaks each piece of on-screen copy exactly once; a one-sentence brief cannot voice a 10-minute film — pass a script (≈150 words per minute of film) or explicit `narration.segments`. |
| Native synthesis engines | SuperCollider / Csound / FAUST renders are implemented as adapters but were not executed (no root); the procedural studio (41 instruments, 36 drums) is what every test used. |

## Design constraints

- **Strict CFR only.** Rates other than 60 FPS must be named explicitly (24/25/30/50); `fps: 48` is rejected.
- **Pure generation, nothing pre-built.** No stock footage, no screen recording, no external images unless provided as
  URLs inside a `custom` scene, no template videos, no preset palettes (generated per brief), no pre-made SFX/BGM/
  transitions (every sound synthesised from parameters, every transition parametrized code); fonts are bundled OFL
  (Inter, JetBrains Mono, Playfair Display, Bebas Neue) and the JS libraries are vendored at pinned versions.
- **Deterministic but CPU-bound WebGL.** three.js/shader scenes render identically on every run (software GL) but
  cost more per frame than 2D scenes; `renderScale` lowers their internal resolution.
- **Audio is synthesised.** BGM/SFX are procedural (synthesised instruments, not sampled recordings); `external_url`
  BGM is fetched and conformed. Narration quality is Kokoro-82M / eSpeak class, not a commercial voice.
- **GitHub Releases as storage** is subject to GitHub's release-asset limits and public-repo visibility; private
  distribution is out of scope.
- **Cron granularity** is one minute: a worker that dies silently is detected within `STALE_HEARTBEAT_SECONDS`
  (120 s in production) plus the next tick.
- **Queue deadlines** (30 min) fail jobs that no executor claims; the error names the available executors and the
  Instabox block. Batch jobs get a deadline that grows with their queue position (+15 min per position), so a
  100-video order on one worker does not expire while it waits.
