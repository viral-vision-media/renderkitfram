# renderkitfram

**Zero-install, pure-generative, AI-agent-operated cloud 60 FPS video production studio.**

One MCP connection transforms natural-language creative briefs into verified **60 FPS CFR** MP4 videos with responsive multi-aspect-ratio layouts (`16:9`, `9:16`, `1:1`, `4:5`), original stereo **48 kHz** audio (BGM + ≥3 frame-synced SFX cues + optional narration + SRT captions), automated FFprobe quality control, GitHub Releases video storage, and a GitHub Pages showcase gallery.

## Live Infrastructure

| Component | Target |
|---|---|
| **GitHub Repository** | `https://github.com/viral-vision-media/renderkitfram` |
| **GitHub Pages Gallery** | `https://viral-vision-media.github.io/renderkitfram/` |
| **Cloudflare Worker Gateway** | `https://renderkitfram-gateway.renderkitfram.workers.dev` |
| **Universal MCP Endpoint** | `https://renderkitfram-gateway.renderkitfram.workers.dev/mcp` |
| **Cloudflare D1 Database** | `renderkitfram-db` (`ddba34b6-0b50-46c3-830d-b3218ae7df1e`) |
| **Cloudflare Queue** | `renderkitfram-jobs` |
| **Execution Plane** | Instabox Firecracker sandboxes (`agent-browser` template, 5-sandbox dynamic pool) |
| **Video Artifact Storage** | GitHub Releases (large MP4s never committed into Git history) |

## Locked Platform Standards

- **Strict 60 FPS CFR** on every short-form and long-form video (`r_frame_rate = 60/1`, `avg_frame_rate = 60/1`)
- **48,000 Hz stereo audio** (`800` exact integer audio samples per video frame — zero drift!)
- **First-class multi-aspect-ratio compositions** (`16:9` 1920×1080, `9:16` 1080×1920, `1:1` 1080×1080, `4:5` 1080×1350, plus custom resolutions) — responsive layouts, never stretched or cropped
- **3-layer audio mastering**: Procedural BGM (with sidechain ducking), ≥3 intentional frame-synced SFX cues, and optional narration (Kokoro primary / `espeak-ng` fallback + SRT captions)
- **Strict FFprobe QC gate**: Hard-fails non-60 FPS, wrong resolution, missing audio, clipping, or A/V drift > 120 ms
- **Zero rendering inside Cloudflare Workers**: Workers handle MCP, auth, D1, Queues, and orchestration; heavy rendering executes in Instabox sandboxes

## Repository Layout

```text
renderkitfram/
├── core/                      # Shared TS types, Zod schemas, 60 FPS integer timeline, profiles, creative planner, 10-category plugin registry
├── infrastructure/instabox/   # Real OpenAPI-verified Instabox v1 REST client + dynamic 5-sandbox pool scheduler
├── apps/
│   ├── gateway/               # Cloudflare Worker MCP JSON-RPC 2.0 gateway, D1 persistence, Queue consumer, Worker secrets
│   └── gallery/               # Static GitHub Pages gallery backed by GitHub Releases URLs
├── engines/renderkitfram_engine/  # Python production plane: Chromium/Playwright renderer, audio engine, FFmpeg muxer, FFprobe QC, checkpoints, cache, publisher
├── scripts/                   # Instabox bootstrap, Worker deploy, live MCP verifier, real acceptance test suite (A-F)
├── tests/                     # Vitest (TS) + Pytest (Python) unit suites
└── docs/                      # Architecture, MCP tool catalogue, Instabox integration, deployment, and honest limitations
```

## Quick Start

### 1. Local development & tests
```bash
cp .env.example .env.local   # fill in your real keys (never commit!)
pnpm install
pnpm typecheck
pnpm test
PYTHONPATH=engines pytest tests/python -v
```

### 2. Run real 60 FPS acceptance tests (Tests A–F)
```bash
PYTHONPATH=engines python3 scripts/run-acceptance-tests.py
```

### 3. Deploy Cloudflare Worker MCP gateway
```bash
bash scripts/deploy-worker.sh
node scripts/verify-deployment.mjs
```

### 4. Bootstrap an Instabox sandbox worker
```bash
bash scripts/setup-instabox-worker.sh
```

## Documentation

- [Architecture](docs/architecture.md)
- [MCP Tools Reference](docs/mcp-tools.md)
- [Instabox Integration](docs/instabox-integration.md)
- [Deployment & Secrets](docs/deployment.md)
- [Known Limitations](docs/limitations.md)
- [Security Policy](SECURITY.md)

Official project name: **renderkitfram**.
