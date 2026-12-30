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

```bash
RKF_ADMIN_TOKEN=<admin key> node scripts/verify-deployment.mjs     # 21 live checks against the deployed Worker
node scripts/acceptance.mjs --gateway <url> --token-file <agent key> --tests A,B,C,E,G,H   # real renders, FFprobe-verified
```

`scripts/verify-deployment.mjs` checks, without printing secrets: `/`, `/health`, MCP `initialize` + `tools/list`
(54 tools), rejection of unauthenticated calls, `health_check` (Instabox status, storage, workers), the v3 creative
catalogue (`list_scene_kinds`, `list_instruments`, `list_sfx_kinds`, `list_voices`, `get_manifest_schema`,
`get_queue_stats`, `instabox_list_endpoints`), error handling and the live release list.

Before deploying engine changes, keep the generated artefacts in sync (CI enforces both):

```bash
node scripts/sync-engine-catalogue.mjs --write      # after changing scene kinds / instruments / SFX / voices / manifest
pnpm sync:bootstrap                                # after editing scripts/setup-instabox-worker.sh
pnpm --filter @renderkitfram/vendor-libs build      # after changing engines/renderkitfram_engine/vendor
```

A deploy takes ~20 s to propagate everywhere; a verifier run immediately after a deploy may still reach the old
version for some requests.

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
