# MCP tools — renderkitfram

**Endpoint:** `https://renderkitfram-gateway.renderkitfram.workers.dev/mcp` · **Transport:** MCP Streamable HTTP
(JSON-RPC 2.0, one message per POST; notifications answered `202`; `GET` → 405; `DELETE` ends a session) ·
**Protocol versions:** `2025-06-18`, `2025-03-26`, `2024-11-05` · **Auth:** `Authorization: Bearer rkf_agent_…`.

**61 tools.** Every result is returned both as text (`content[0].text`, pretty JSON) and `structuredContent`. Errors come
back as `isError: true` with `{ error: { code, message, retryable, docsUrl?, details? } }` — the same taxonomy the HTTP
API uses. Catalogue tools (`list_*`, `describe_*`, `get_manifest_schema`) are read-only and need only `jobs:read`.

## Typical flow

```text
get_playbook (direction: formats, hooks, platform rules, sound) → list_capabilities → (optional: list_scene_kinds / describe_scene / list_instruments / list_sfx_kinds / list_voices)
create_video → get_job_status (poll) → get_video / get_artifacts → publish_video
```

For many videos at once: `create_video_batch` → `get_queue_stats` / `list_jobs`. For a time estimate: `estimate_render`.

## Creative control in one call (`create_video`)

`create_video` accepts a complete direction. Everything is optional; the planner fills whatever is omitted from the
brief. Nothing is pre-built: palettes are generated from the brief (contrast-checked), the score is composed per film,
every sound is synthesised from numeric parameters, and every scene is drawn for that frame.

| Input | What it gives you |
|---|---|
| `title`, `brief`, `durationSeconds` (1–1800, default 15), `fps` (default 60; 24/25/30/50 only when asked), `aspectRatios` (1–4 of `16:9`,`9:16`,`1:1`,`4:5`,`16:9@4k` or `{width,height}`) | The film's length, formats and source text. The scene slate, chapters, score and SFX scale with the duration. |
| `scenes[]` (≤ 2000) | Explicit scenes — the full creative path. Each: `kind` (89 kinds, see `list_scene_kinds`), `title`, `subtitle`, `body`, `visual` (free object documented per kind), `durationSeconds`, `transitionIn` / `transition` (`{ type, direction, color, durationFrames }`), `align`, `seed`, `customHtml` / `customCss` / `customJs`, `libs`. Unknown kinds are rejected with the nearest valid names. |
| `customJs` on a `custom` scene | `function (frame, ctx) { … }` drawing on a full-screen canvas. `ctx`: `scene, localFrame, frame, progress, W, H, FPS, palette, canvas, ctx, el, rng (seeded), state, audio (level/band/beat/bpm), ease, lib(name)` — `lib("d3")`, `lib("three")`, `lib("echarts")`, `lib("katex")`, `lib("hljs")`, `lib("matter")`, `lib("rough")`, `lib("zdog")`, `lib("chroma")`, `lib("noise")` when listed in `libs`. |
| `customHtml` + `data-rkf-anim` | Declarative HTML animation (`data-rkf-anim`, `-delay`, `-duration`, `-stagger`), `{{title}}` / `{{body}}` templating. |
| `bgm` | Multi-track score: `mood`, `tracks[] { instrument, gainDb, pan, octave? }`, `instruments { lead, pad, arp, bass, pluck… }`, `mode`, `progression`, `drumStyle`, `bassStyle`, `density`, `humanize`, `leadRegister`, `seed`, `bpm`. 76 instruments × 30 drum styles. |
| `sfx[]` | Sound-design cues merged with the auto cues: `{ kind, atSeconds | frame | sceneId, durationSeconds, volumeDb, pan, reason, design }`. 244 kinds; `design` = `{ pitchSemitones, drive, reverb, tailSeconds, reverse, lowCutHz, brightnessDb, intensity, keepDuration, width, punch, space (room, plate, chamber, hall, cathedral), distortion (soft, tube, hard, bitcrush) }`. |
| `narration` | Voice direction: `style` (`natural`, `warm`, `bright`, `crisp`, `intimate`, `broadcast`, `story`, `energetic`), `voice` (54 Kokoro voices), `language`, `speed`, `pitchSemitones`, `gainDb`, `lowCutHz`, `presenceDb`, `airDb`, `compressDb`, `deEssDb`, `roomReverb`, `stereoWidth`, `provider` (`auto` | `kokoro` | `espeak` | `piper` | `none`), `segments[] { sceneId | atSeconds, durationSeconds, text, voice, speed, pitchSemitones, gainDb }`, `generateSubtitles`, `burnIn`. |
| `narrationScript` (≤ 40 000 chars) | Voice-over text shared proportionally across the whole film (≈150 words per minute of film). Films without a script speak each piece of scene copy once. |
| `palette` (`{primary,secondary,accent,background,text,muted}`), `styleParams`, `typography`, `visualSystem`, `style` | Explicit look. Omit the palette to get a generated one. |
| `render` | `maxParallelPages` (0–8, default 2), `encoderPreset` (`ultrafast`…`slow`, default `veryfast`), `encoderCrf` (16–30, default 20), `encoderThreads` (0 = auto), `screenshotMode` (`cdp` | `screenshot`; `cdp` is ~10 % faster), `audioReactive` (default true — the score is analysed per frame so scenes can react to it). |
| `manifestPatch` | Deep-merge into the final manifest (`ui`, `audio.master`, `output`, …) — the escape hatch for any parameter. The patched manifest is validated (scenes must tile the timeline exactly). |
| `priority`, `projectId`, `idempotencyKey`, `autoExecute` (default true), `publishToGithubRelease` (default true; `false` → artefacts stay on the worker and are reported with `localPath`), `publishToGallery`, `voiceoverEnabled`, `voice`, `language`, `burnInCaptions`, `bgmEnabled`, `bgmMood`, `bgmSource` (`procedural` | `supercollider` | `csound` | `faust` | `external_url`), `bgmUrl`, `sfxEnabled`, `script`, `genre`, `topic`, `brandText` | Job and legacy controls. |

## Discovery & catalogue

| Tool | Scope | Description |
|---|---|---|
| `health_check` | any | Gateway health, executor mode, **Instabox availability incl. the card-required block and dashboard URL**, a summary of the Instabox key ring (admins also get per-key status), online workers, platform standards. |
| `list_capabilities` / `get_capabilities` / `list_video_capabilities` / `list_audio_capabilities` | any | Scene kinds (89), visual systems (9), genres, BGM moods (28), drum/bass styles, SFX kinds (244) + design stage, the playbook, narration providers + voice styles, aspect profiles, FPS policy, runtime plugin status. |
| `list_scene_kinds` | `jobs:read` | Every scene kind with description, parameters and the vendor libraries it needs. Pass `kind` for one kind's full documentation (params, usage example, related kinds). |
| `describe_scene` | `jobs:read` | Documentation for one scene kind — fuzzy match (`three_scene`, `mindmap`, `glsl`…). |
| `list_instruments` | `jobs:read` | 76 instruments (family, MIDI range, tags, description), 64 drum voices, 30 drum styles, 30 style pairings, mood roles. |
| `list_sfx_kinds` | `jobs:read` | 244 synthesised kinds with defaults, the 13 design parameters and their ranges. |
| `list_voices` | `jobs:read` | 54 Kokoro voices, languages, 8 voice-direction styles and parameters. |
| `get_playbook` | `jobs:read` | The creative playbook: craft principles, 8 formats with scene-by-scene structure and scene kinds, hook formulas, platform rules, pacing, sound design by job and by emotion, a kind guide by job, mistakes to avoid. Optional `section`. |
| `list_moods` / `list_transitions` | `jobs:read` | 28 moods with their style profiles; 22 transition types with parameters. |
| `get_manifest_schema` | `jobs:read` | Full JSON Schema of the production manifest (what `manifestPatch` accepts). |
| `list_plugins` | any | Plugin catalogue across the 10 categories (`category` filter) with runtime status from the latest worker heartbeat. |
| `get_render_profiles` / `list_visual_systems` | any | Profiles (`fps` default 60) with resolution, layout mode, bitrate, samples per frame; the nine visual systems. |

## Projects & storyboards

| Tool | Scope | Input | Description |
|---|---|---|---|
| `create_video_project` | `projects:write` | `title, brief, topic?, genre?, style?, visualSystem?, palette?, durationSeconds=15, fps=60, aspectRatios=["16:9"], scenes?, script?, narrationScript?, …` | Plans the manifest (scenes, frame timings, audio) without rendering. |
| `get_project` | any | `projectId, includeManifest?` | Project + storyboard. |
| `update_project` | `projects:write` | `projectId, title?, brief?, style?` | Re-plans when content changes. |
| `list_projects` | any | `limit?, offset?` | Newest first. |
| `generate_storyboard` | any | `brief, durationSeconds?, aspectRatios?, scenes?, script?, voiceoverEnabled?…` | Pure planning, nothing persisted. |

## Jobs

| Tool | Scope | Description |
|---|---|---|
| `create_video` (aliases `submit_video_job`, `render_video`) | `jobs:write` | Plans + submits a job (see the creative-control table). Returns the job + storyboard + executor outlook + `estimatedSeconds`. |
| `create_video_batch` | `jobs:write` | `{ jobs[] (≤ 100 per call, each a full `create_video` input), stopOnError? }` → hundreds of videos with repeated calls (idempotency keys make repeats safe). Each queued job's deadline grows with its position, so a big order never expires in the queue. Returns `created, failed[], jobs[], queuedMessages`, and `resumeAtIndex` if the Worker's per-invocation request budget is reached. |
| `get_queue_stats` | `jobs:read` | Jobs by status, queued/running lists, online workers and capacity, measured throughput, ETA for the backlog, Instabox status. |
| `estimate_render` | `jobs:read` | `{ durationSeconds, aspectRatios?, fps? }` → frames, render/audio/assemble seconds from the farm's measured throughput. |
| `render_preview` | `jobs:write` | ≤15 s single-aspect preview of a brief. |
| `export_video_formats` | `jobs:write` | Extra aspect ratios of an existing project from the same brief. |
| `get_job` | any | Full record: progress, QC per profile, artifacts (with `localPath` when unpublished), error, stage history, optional manifest/scene/log detail. |
| `get_job_status` | any | Lightweight polling view with `nextActions`. |
| `get_job_result` / `get_video` | any | `ready: true` once finished; videos with QC, thumbnails, release and gallery URLs. |
| `get_artifacts` | any | Every artifact with public URL, size and SHA-256. A film over 95 MiB (the 100 MiB outbound request limit of a Worker) has `storageBackend: "github_release_parts"` and its `url` is the gateway's `/files/{jobId}/{filename}` — one contiguous file, HTTP Range supported. |
| `get_render_logs` | any | Chronological event log of the render. |
| `list_jobs` | any | `limit?, status?, projectId?`. |
| `cancel_job` | `jobs:cancel` | Queued → cancelled at once; running → cancel flag the worker honours (sandbox stopped when needed). |
| `retry_job` | `jobs:retry` | FAILED / INTERRUPTED / CANCELLED / EXPIRED → QUEUED, resuming from the checkpoint. |
| `update_job` | `jobs:write` | Change a queued job's priority; `queue: true` also queues a job that was created with `autoExecute: false`. |

## Publishing & storage

| Tool | Scope | Description |
|---|---|---|
| `publish_video` | `publish:write` | Publishes the GitHub Release (draft → public), refreshes public URLs and adds the video to the gallery (`updateGallery`). |
| `list_releases` | any | Registry view, or `live: true` to query GitHub directly (tags, assets, digests). |
| `delete_release` | `releases:write` | Deletes a video release of the caller's **own** jobs (irreversible; releases of other tenants are not reachable). |
| `get_gallery_url` | any | Gallery URL and published count. |

## Workers & administration

| Tool | Scope | Description |
|---|---|---|
| `list_workers` | `workers:read` | Instabox and self-hosted workers, capabilities, heartbeat, online status. |
| `register_worker` | admin | Registers a self-hosted worker; returns the key **once** plus the exact daemon command. |
| `revoke_worker` | admin | Revokes a worker key; its running jobs are requeued from checkpoints. |
| `admin_create_agent` | admin | Creates an API agent (`scopes`, `maxConcurrentJobs`, `ratePerMinute`, `isAdmin`, `tenantId`); key returned **once**. |
| `admin_list_agents` | admin | Agents with key prefixes only. |
| `admin_update_agent` | admin | Change an agent's `name`, `scopes`, `maxConcurrentJobs` (1–200), `ratePerMinute` (1–1200), `isAdmin`. |
| `admin_revoke_agent` | admin | Revokes an agent key immediately. |
| `set_executor_mode` | admin | Where jobs run: `auto` (Instabox when available, else self-hosted workers), `instabox`, `external`. |
| `instabox_list_endpoints` | `workers:read` | The registry of Instabox REST v1 endpoints this integration knows (`infrastructure/instabox/endpoints.json`). Add an entry there and it becomes callable — no gateway code. |
| `instabox_api` | admin | Call a registered endpoint by `id` (`pathParams`, `body`, `query`, `confirmDelete: "true"` for deletes, `keyId` to address a machine through the key that owns it). Only documented endpoints are reachable; results are redacted; secrets never leave the gateway. |
| `admin_list_instabox_keys` | admin | The key ring: every stored key with status (`ok`, `card_blocked`, `invalid`, `payment_blocked`, `unavailable`), org, tier, limits and last check — masked (`ibk_…last4`) — plus the status of the `env` key. |
| `admin_add_instabox_key` | admin | `{ key, label?, priority? }`. **Validated live before it is stored** (`GET /v1/me`, org and usage): a revoked/invalid key is refused with Instabox's own message and nothing is stored; a card-blocked key is stored as `card_blocked` with a warning. Duplicates → `409`. |
| `admin_update_instabox_key` | admin | `{ keyId, label?, priority?, enabled? }`. |
| `admin_remove_instabox_key` | admin | `{ keyId }` deletes a stored key (the `env` key cannot be removed this way). |
| `admin_sandbox_storage` | admin | Disk usage of every Instabox sandbox (free bytes, jobs and cache bytes); `purge: true` removes finished-job leftovers and trims the cache on sandboxes that are idle (a directory with a `.running` marker is never touched).
| `admin_check_instabox_keys` | admin | Re-validates every key now (instead of the 10-minute status TTL) — the call to make after adding a card or a payment method. |
| `get_usage` | `workers:read` | Control-plane usage (jobs by status, frames rendered, release bytes); admins additionally get live Instabox usage and limits per key. |

## Error codes an agent should handle

| Code | Meaning | Action |
|---|---|---|
| `INSTABOX_CARD_REQUIRED` | Every key of the ring is refused for new sandboxes until a card is added | Surface `details.actionUrl` (https://dashboard.instabox.sh/card), then `admin_check_instabox_keys`; or attach a self-hosted worker |
| `INSTABOX_KEY_INVALID` | No usable key: the keys are revoked/invalid (non-retryable until a new key is added) | Create a key at https://dashboard.instabox.sh/api-keys → `admin_add_instabox_key` |
| `INSTABOX_PAYMENT_REQUIRED` | Billing blocked on every key | Settle billing at https://dashboard.instabox.sh/billing, then `admin_check_instabox_keys` |
| `NO_EXECUTOR` / `NO_CAPABLE_WORKER` | Nothing could run the job before its queue deadline | `retry_job` later, or `register_worker` |
| `JOB_INTERRUPTED` | Worker lost mid-render; checkpoint kept | `retry_job` (resumes from checkpoint) |
| `QUEUE_TIMEOUT` | Job waited past its deadline | `retry_job` |
| `QC_FAILED` | Output failed strict QC (not published) | Inspect `get_job` → `qc`, adjust the brief |
| `RATE_LIMITED` | Concurrency or requests/minute limit | Wait, then `retry_job` / retry the call |
| `VALIDATION_ERROR` | Invalid input (unknown scene/SFX kinds name the nearest valid options) | Fix the arguments |
| `CONFLICT` | Illegal transition (e.g. cancel a COMPLETED job) | Check `get_job_status` |

## v3.4 — pro layer & pacing

| Input | What it gives |
| --- | --- |
| `pacing: "cinematic" \| "standard" \| "snappy"` | editing rhythm; ≥ 2 min films default to snappy (≈4.5 s scenes) |
| `kind: "stat_burst"` | hero number, arc, orbiting mini stats |
| `kind: "device_mock"` | product UI in a device frame with a cursor tour |
| `kind: "counter_wall"` | odometer counter board |
| `kind: "panel_magazine"` | editorial duotone spread |
| `kind: "comparison_wipe"` | before/after wipe |
| `kind: "quote_marker"` | quote with marker highlight (`visual.highlight`) |
| `kind: "hero_statement"` | cinematic statement interstitial |
| `render.maxParallelBrowsers: "auto"` | one browser per spare core (2–4) |

## v3.3 — freehand layer (made on the fly)

| Tool / input | What it gives |
| --- | --- |
| `create_video` scene `kind: "svg_story"`, `visual.svg` | your own inline SVG, animated by the engine (`data-anim`, `data-in`, `data-loop`, `data-depth`, `data-c`) |
| `kind: "step_story"`, `visual.steps[{svg,label,text}]` | a storyboard of authored illustrations |
| `kind: "motion_paths"`, `visual.paths[{d,…}]`, `visual.nodes[{x,y,label}]` | flows with travellers between nodes |
| `kind: "type_director"`, `visual.lines[{text,size,at,anim,…}]` | directed typography |
| any scene: `visual.backdrop`, `visual.bg`, `visual.camera` | halftone/contour/nebula/grid_floor/ribbons/paper_cut/rain/starfield, flat background colour, camera move |
| `sfx: [{ kind: "custom", recipe: { layers: […] } }]` | a sound effect synthesized from your layers (`list_sfx_kinds` → `customRecipe`) |
| `bgm: { motif: [{at, degree, len, vel}] }` | your own lead melody |

Use `generate_storyboard` with explicit `scenes` to author a film end to end; `list_scene_kinds` / `describe_scene`
document every parameter.
