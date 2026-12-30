# MCP Tools Reference — renderkitfram

Single Streamable HTTP endpoint: **`POST /mcp`** (JSON-RPC 2.0)

| Tool | Purpose | Auth Required |
|---|---|---|
| `health_check` | Verify Worker, D1, Instabox API, and GitHub Releases health | No |
| `list_capabilities` | Describe full video, audio, 60 FPS, and orchestration capabilities | No |
| `list_video_capabilities` | List visual archetypes and Chromium/Playwright capabilities | No |
| `list_audio_capabilities` | List BGM moods, SFX library, narration engines, and mastering specs | No |
| `list_plugins` | List registered plugins across all 10 categories | No |
| `get_render_profiles` | Return 16:9, 9:16, 1:1, and 4:5 locked 60 FPS profiles | No |
| `generate_storyboard` | Plan scenes, transitions, BGM, and ≥3 SFX cues from a brief | No |
| `create_video_project` | Create and persist a project + ProductionManifest in D1 | Yes |
| `submit_video_job` | Submit a 60 FPS job, persist in D1, enqueue for Instabox | Yes |
| `render_video` | Alias for `submit_video_job` | Yes |
| `render_preview` | Submit a fast 5s 60 FPS preview render | Yes |
| `export_video_formats` | Export an existing project to additional aspect ratios | Yes |
| `get_job_status` / `get_video_job_status` | Poll live job progress, workers, and errors | No |
| `get_job_result` / `get_video_result` | Retrieve artifacts, GitHub Release URL, and QC report | No |
| `cancel_job` / `cancel_video_job` | Cancel an active job | Yes |
| `retry_job` | Retry a failed job (bounded by `maxRetries`) | Yes |
| `list_jobs` | List recent jobs in D1 | No |
| `list_workers` | Discover live Instabox sandbox pool workers | No |
| `publish_video` | Check/return GitHub Release publishing info | Yes |
| `get_render_logs` | Retrieve structured audit & diagnostic logs | No |
