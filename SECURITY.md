# Security Policy — renderkitfram

## Credential Management
- Local secrets live strictly in `.env.local` (Git-ignored, `chmod 600`).
- Production secrets are stored exclusively in **Cloudflare Worker Secrets** via `wrangler secret put`:
  - `INSTABOX_API_KEY`
  - `GITHUB_TOKEN`
  - `MCP_AUTH_TOKEN`
  - `WORKER_CALLBACK_SECRET`
- Zero raw API keys, tokens, or private keys may ever be committed to Git, printed in logs, or returned by public endpoints.
- `.env.example` contains placeholder values only.

## Control-Plane & Execution-Plane Isolation
- Untrusted generated HTML/CSS/JS scenes execute inside isolated headless Chromium browser contexts inside Instabox Firecracker microVMs — never inside Cloudflare Workers.
- Worker callbacks (`POST /api/internal/jobs/:jobId/report`) require `WORKER_CALLBACK_SECRET` verified with constant-time comparison.
- Privileged MCP write tools validate `MCP_AUTH_TOKEN` via Bearer / `X-API-Key` header using constant-time comparison.

## Reporting Issues
Open a private security advisory on GitHub or contact the repository maintainers directly.
