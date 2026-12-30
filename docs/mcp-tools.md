# MCP tools — renderkitfram

**Endpoint:** `https://renderkitfram-gateway.renderkitfram.workers.dev/mcp` · **Transport:** MCP Streamable HTTP
(JSON-RPC 2.0, one message per POST; notifications answered `202`; `GET` → 405; `DELETE` ends a session) ·
**Protocol versions:** `2025-06-18`, `2025-03-26`, `2024-11-05` · **Auth:** `Authorization: Bearer rkf_agent_…`.

All results are returned both as text (`content[0].text`, pretty JSON) and `structuredContent`. Errors come back as
`isError: true` with `{ error: { code, message, retryable, docsUrl?, details? } }` — the same taxonomy the HTTP API uses.

## Typical flow

```text
list_capabilities → create_video → get_job_status (poll) → get_video / get_artifacts → publish_video
```

## Discovery

| Tool | Scope | Description |
|---|---|---|
| `health_check` | any | Gateway health, executor mode, **Instabox availability incl. the card-required block and dashboard URL**, online workers, platform standards. |
| `list_capabilities` / `get_capabilities` | any | Scene components (19), visual systems (9), genres, BGM moods (8), SFX kinds (18), narration providers, aspect profiles, FPS policy, runtime plugin status. |
| `list_video_capabilities` | any | Renderer, codec, profiles, transitions, long-form features, QC checks. |
| `list_audio_capabilities` | any | BGM moods/sources, SFX kinds, narration providers, mastering chain. |
| `list_plugins` | any | Plugin catalogue across the 10 categories (`category` filter) with runtime status from the latest worker heartbeat. |
| `get_render_profiles` | any | Profiles (`fps` default 60) with resolution, layout mode, bitrate, samples per frame. |
| `list_visual_systems` | any | The nine visual systems, palettes and bundled fonts. |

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
| `create_video` (aliases `submit_video_job`, `render_video`) | `jobs:write` | Plans + submits a job. Key inputs: `title`, `brief`, `durationSeconds` (1–1800), `fps` (default 60), `aspectRatios` (1–4 of `16:9`,`9:16`,`1:1`,`4:5`,`16:9@4k` or `{width,height}`), `scenes[]`, `script`, `narrationScript`, `voiceoverEnabled`, `voice`, `language`, `burnInCaptions`, `bgmEnabled`, `bgmMood`, `bgmSource`, `sfxEnabled`, `visualSystem`, `priority`, `projectId`, `idempotencyKey`, `autoExecute` (default true), `publishToGithubRelease` (default true), `publishToGallery`. Returns the job + storyboard + executor outlook. |
| `render_preview` | `jobs:write` | ≤15 s single-aspect preview of a brief. |
| `export_video_formats` | `jobs:write` | Extra aspect ratios of an existing project from the same brief. |
| `get_job` | any | Full record: progress, QC per profile, artifacts, error, stage history, optional manifest/scene/log detail. |
| `get_job_status` | any | Lightweight polling view with `nextActions`. |
| `get_job_result` / `get_video` | any | `ready: true` once finished; videos with QC, thumbnails, release and gallery URLs. |
| `get_artifacts` | any | Every artifact with public URL, size and SHA-256. |
| `get_render_logs` | any | Chronological event log of the render. |
| `list_jobs` | any | `limit?, status?, projectId?`. |
| `cancel_job` | `jobs:cancel` | Queued → cancelled at once; running → cancel flag the worker honours (sandbox stopped when needed). |
| `retry_job` | `jobs:retry` | FAILED / INTERRUPTED / CANCELLED / EXPIRED → QUEUED, resuming from the checkpoint. |
| `update_job` | `jobs:write` | Change a queued job's priority. |

## Publishing & storage

| Tool | Scope | Description |
|---|---|---|
| `publish_video` | `publish:write` | Publishes the GitHub Release (draft → public), refreshes public URLs and adds the video to the gallery (`updateGallery`). |
| `list_releases` | any | Registry view, or `live: true` to query GitHub directly (tags, assets, digests). |
| `delete_release` | `releases:write` | Deletes a video release (irreversible). |
| `get_gallery_url` | any | Gallery URL and published count. |

## Workers & administration

| Tool | Scope | Description |
|---|---|---|
| `list_workers` | `workers:read` | Instabox and self-hosted workers, capabilities, heartbeat, online status. |
| `register_worker` | admin | Registers a self-hosted worker; returns the key **once** plus the exact daemon command. |
| `revoke_worker` | admin | Revokes a worker key; its running jobs are requeued from checkpoints. |
| `admin_create_agent` | admin | Creates an API agent (`scopes`, `maxConcurrentJobs`, `ratePerMinute`, `isAdmin`, `tenantId`); key returned **once**. |
| `admin_list_agents` | admin | Agents with key prefixes only. |
| `admin_revoke_agent` | admin | Revokes an agent key immediately. |
| `get_usage` | `workers:read` | Live Instabox usage/limits and control-plane usage (jobs by status, frames rendered, release bytes). |

## Error codes an agent should handle

| Code | Meaning | Action |
|---|---|---|
| `INSTABOX_CARD_REQUIRED` | Instabox refuses to create sandboxes until a card is added | Surface `details.actionUrl` (https://dashboard.instabox.sh/card) or attach a self-hosted worker |
| `NO_EXECUTOR` / `NO_CAPABLE_WORKER` | Nothing could run the job before its queue deadline | `retry_job` later, or `register_worker` |
| `JOB_INTERRUPTED` | Worker lost mid-render; checkpoint kept | `retry_job` (resumes from checkpoint) |
| `QUEUE_TIMEOUT` | Job waited past its deadline | `retry_job` |
| `QC_FAILED` | Output failed strict QC (not published) | Inspect `get_job` → `qc`, adjust the brief |
| `RATE_LIMITED` | Concurrency or requests/minute limit | Wait, then `retry_job` / retry the call |
| `VALIDATION_ERROR` | Invalid input | Fix the arguments |
| `CONFLICT` | Illegal transition (e.g. cancel a COMPLETED job) | Check `get_job_status` |
