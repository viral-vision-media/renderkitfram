# Deployment — renderkitfram

## Prerequisites

- Cloudflare account with Workers, **D1**, **Queues** and **Cron Triggers** (the live deployment uses the
  `renderkitfram` subdomain, D1 `renderkitfram-db`, queue `renderkitfram-jobs`).
- GitHub repository with a fine-grained PAT allowing **contents** (gallery manifest) and **releases** (video storage).
- Optional: Instabox API key (`ibk_…`) — see [instabox-integration.md](instabox-integration.md) for the plan requirement.
- Node 20+, pnpm 9, Wrangler 3 (devDependency of `apps/gateway`).

Secrets stay out of git. Keep them locally in the git-ignored `.env.local` (loaded into the shell when needed) and in
Cloudflare as **Worker secrets**:

```bash
cd apps/gateway
wrangler d1 migrations apply renderkitfram-db --remote       # 0001_init.sql, 0002_v2.sql
wrangler secret put INSTABOX_API_KEY        # ibk_…
wrangler secret put GITHUB_TOKEN            # github_pat_… (contents + releases)
wrangler secret put WORKER_CALLBACK_SECRET  # random string; derives Instabox worker keys, authenticates test workers
wrangler secret put AGENT_TOKEN             # rkf_admin_… bootstrap admin key for MCP
wrangler deploy
```

Public variables live in `apps/gateway/wrangler.toml` (`BASE_URL`, `EXECUTOR_MODE`, GitHub owner/repo, gallery URL,
queue/stale timeouts). **R2 is not enabled on the account**, so there is no R2 binding; GitHub Releases is the
storage backend.

## Verification

```bash
curl -s https://renderkitfram-gateway.renderkitfram.workers.dev/health
node scripts/mcp-client.mjs            # see scripts/verify-deployment.mjs for the full live check
```

`scripts/verify-deployment.mjs` checks, without printing secrets: `/health`, MCP `initialize` + `tools/list`,
`health_check` (Instabox status, storage, workers), and that unauthenticated calls are rejected.

## Gallery (GitHub Pages)

`apps/gallery` is deployed by GitHub Actions on every push to `main` (workflow `CI & Gallery Pages`, Pages source
`GitHub Actions`). The gateway appends published videos to `apps/gallery/videos.json` via the Contents API with
`[skip ci]` so a publish does not retrigger CI; the next regular push (or a manual workflow run) refreshes the site.

## Executors

- `EXECUTOR_MODE=auto` (default): use Instabox when configured and not blocked; otherwise self-hosted workers.
- `EXECUTOR_MODE=external`: never provisions Instabox (useful for local development with `wrangler dev`).
- `EXECUTOR_MODE=instabox`: Instabox only; jobs fail with `NO_EXECUTOR` when it is unavailable.

Self-hosted worker: `register_worker` (admin) → run the printed command on any Linux box with FFmpeg, eSpeak-NG and
Playwright Chromium (see README "Run a production worker locally"). Instabox worker: automatic once a card is on
file — the pool bootstraps a sandbox from `scripts/setup-instabox-worker.sh`, snapshots it and starts the same daemon.
