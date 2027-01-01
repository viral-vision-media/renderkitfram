# Deployment — renderkitfram

## Prerequisites

- Cloudflare account with Workers, **D1**, **Queues** and **Cron Triggers** (the live deployment uses the
  `renderkitfram` subdomain, D1 `renderkitfram-db`, queue `renderkitfram-jobs`).
- GitHub repository with a fine-grained PAT allowing **contents** (gallery manifest) and **releases** (video storage).
- Optional: Instabox API key(s) (`ibk_…`) — one as a Worker secret, any number more added at runtime in the key
  ring — see [instabox-integration.md](instabox-integration.md) for plan facts and the per-key statuses.
- Node 20+, pnpm 9, Wrangler 3 (devDependency of `apps/gateway`).

Secrets stay out of git. Keep them locally in the git-ignored `.env.local` (loaded into the shell when needed) and in
Cloudflare as **Worker secrets**:

```bash
cd apps/gateway
wrangler d1 migrations apply renderkitfram-db --remote       # 0001 … 0005_instabox_keys.sql
wrangler secret put INSTABOX_API_KEY        # ibk_… (optional: keys can also be added later in the key ring)
wrangler secret put GITHUB_TOKEN            # github_pat_… (contents + releases)
wrangler secret put WORKER_CALLBACK_SECRET  # random string; derives Instabox worker keys, authenticates test workers
wrangler secret put AGENT_TOKEN             # rkf_admin_… bootstrap admin key for MCP
wrangler secret put INSTABOX_KEY_ENC_SECRET # optional: seals the keys stored in D1 (default: derived from the two secrets above)
wrangler deploy
```

Migration `0005` creates the `instabox_keys` table of the key ring; apply it **before** deploying the 3.1 gateway
(`wrangler d1 migrations apply` is idempotent — already-applied files are skipped).

### Releasing a new engine version (3.5.1 and later)

The gateway reads its version from `core/src/engine-catalogue.json` (`engineVersion`), and CI keeps that file equal to the
Python engine's `__version__`. So a release is: bump `__version__` in `engines/renderkitfram_engine/__init__.py` and the
`version` fields of the packages, run `node scripts/sync-engine-catalogue.mjs --write`, merge, and
`cd apps/gateway && wrangler deploy`. Nothing else: a sandbox stamped with an older engine version is re-bootstrapped
from `main` before it receives its next job, so workers follow the deployed gateway automatically. Before 3.5.1 the
gateway carried five hand-typed copies of the version instead; a test now fails if any of them drifts.

### Upgrading a live 3.0 deployment to 3.1

```bash
cd apps/gateway
wrangler d1 migrations apply renderkitfram-db --remote     # adds instabox_keys
wrangler deploy                                            # 3.1 code; secrets and vars stay as they are
node scripts/verify-deployment.mjs (with RKF_ADMIN_TOKEN)  # ≥60 tools, key-ring summary in health_check
```

Nothing else is mandatory: `INSTABOX_KEY_ENC_SECRET` and `ADMIN_ORIGINS` are optional, existing keys keep
working, and the Instabox API key is validated the next time the pool uses it. Until the upgrade is applied the
live Worker still runs the 3.0 code (the repository on `main` is 3.1; the upgrade needs Cloudflare credentials,
which are not part of this workspace). `ADMIN_ORIGINS` is an optional
`vars` entry in `wrangler.toml` (comma-separated) for extra browser origins that may call `/v1/admin/*`; the gallery
is served from `*.github.io`, `*.workers.dev`, `*.cloudflareworkers.com` and localhost by default.

### Adding Instabox keys at runtime

Open the gallery → **Instabox Keys** (admin key from `admin_create_agent`/`AGENT_TOKEN`, kept only in the browser's
`sessionStorage`) → paste the key → **Add**: the gateway validates it live against `GET /v1/me` before storing it,
so a revoked key is refused on the spot. The same through MCP: `admin_add_instabox_key` → `admin_check_instabox_keys`
→ `health_check` (`instabox.keys.summary`). A key never appears in logs, tool output or the gallery: it is shown
masked (`ibk_…last4`), sealed with AES-256-GCM in D1 and redacted by `scripts/secret-scan.mjs` in CI.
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
(≥60 tools), rejection of unauthenticated calls, `health_check` (Instabox status incl. the key-ring summary, storage,
workers), the v3 creative catalogue (`list_scene_kinds`, `list_instruments`, `list_sfx_kinds`, `list_voices`,
`get_manifest_schema`, `get_queue_stats`, `instabox_list_endpoints`), error handling and the live release list.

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
Playwright Chromium (see README "Run a production worker locally"). Instabox worker: automatic once one key of
the ring is `ok` (card on file, key valid, billing open) — the pool picks the best eligible key, bootstraps a sandbox
from `scripts/setup-instabox-worker.sh`, snapshots it and starts the same daemon. With no eligible key the job
fails fast with `NO_EXECUTOR`/`INSTABOX_*` and the dashboard URL to fix it (no silent retries of a dead key).
