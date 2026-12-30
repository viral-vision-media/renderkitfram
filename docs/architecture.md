# Architecture — renderkitfram

## Separation of Control Plane and Production Plane

```text
External AI Agents (MCP JSON-RPC 2.0 Streamable HTTP)
                        │
                        ▼
      Cloudflare Worker Gateway (/mcp, /health)
       ├── Bearer / X-API-Key Auth (constant-time)
       ├── Zod Request Validation
       ├── Pure-Generative Creative Planner (core/)
       ├── D1 Persistent State (renderkitfram-db)
       └── Cloudflare Queues (renderkitfram-jobs)
                        │
                        ▼
        Instabox 5-Sandbox Dynamic Pool
       ├── Sandbox Discovery / Wake / Provision
       ├── Upload Manifest (PUT /v1/machines/{id}/files)
       └── Detached Production Execution (POST /exec)
                        │
                        ▼
          Python Production Engine (engines/)
       ├── Audio Engine: BGM + ≥3 SFX + Kokoro/espeak-ng → 48 kHz Stereo
       ├── Chromium + Playwright: Deterministic __RKF_SEEK__ 60 FPS chunks
       ├── Checkpoint Store: Resumable chunked long-form processing
       ├── FFmpeg: CFR 60 FPS H.264/yuv420p + AAC 48 kHz + faststart + SRT
       └── FFprobe QC: Hard-fail gate on FPS, resolution, duration, sync, clipping
                        │
                        ▼
       GitHub Releases (MP4, preview, thumbnail, QC JSON)
                        │
                        ▼
       GitHub Pages Gallery (apps/gallery/) + MCP get_job_result
```

## Integer 60 FPS Timeline Clock

- Locked video frame rate: **60 FPS CFR**
- Locked audio sample rate: **48,000 Hz**
- Exact integer samples per frame: **48,000 ÷ 60 = 800 samples/frame**

Using integer frames and integer samples completely eliminates floating-point drift on long-form productions.
