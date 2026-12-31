# Security — renderkitfram

## Credentials

| Credential | Where it lives | Who sees it |
|---|---|---|
| Instabox API keys (`ibk_…`) | Worker secret `INSTABOX_API_KEY` (the implicit `env` key) **and the key ring**: D1 table `instabox_keys`, sealed with AES-256-GCM (lookup by SHA-256, display by prefix only); local `.dev.vars` / `.env.local` (git-ignored, chmod 600) | Gateway only — provisioning, activity leases and health. A key added at runtime is validated live *before* it is stored and is never echoed (masked `ibk_…last4`) |
| `INSTABOX_KEY_ENC_SECRET` | Worker secret (optional; default: HKDF-derived from `WORKER_CALLBACK_SECRET` + `AGENT_TOKEN`) | Gateway only — seals the key ring. Rotating it requires re-adding the keys |
| GitHub PAT (`github_pat_…`) | Worker secret `GITHUB_TOKEN`; local `.env.local` | Gateway only — Releases storage and gallery manifest |
| Cloudflare API token | Local `.env.local` only (for `wrangler deploy`); or `wrangler login` | The deploying operator |
| Admin bootstrap key | Worker secret `AGENT_TOKEN`; local `.local-admin-key` (git-ignored) | Operator; compared in constant time, never stored in D1 |
| Agent keys `rkf_agent_…` | **Only SHA-256 hashes in D1** (`agents.key_hash`), key prefix for display | The agent that receives it once from `admin_create_agent` |
| Worker keys `rkf_worker_…` | SHA-256 hashes in D1 (`workers.key_hash`) | The daemon; Instabox daemons receive HMAC-derived keys at start |
| `WORKER_CALLBACK_SECRET` | Worker secret | Gateway only (derives Instabox worker keys) |

Rules applied throughout:

- **Never commit secrets.** `.gitignore` covers `.env*`, `.dev.vars`, `*.key`, `.local-*-key`. `.env.example` carries
  placeholder names only. Secrets go to production through `wrangler secret put`, never through `[vars]`.
- **Never print tokens.** `core/src/errors.ts#redactSecrets` scrubs `ibk_…`, `github_pat_…`, `gh?_…`, `cfut_…`,
  `rkf_agent/worker/admin_…` and PEM blocks from every tool result, log line and error body before it leaves the
  Worker (the only exception is the key a `register_worker`/`admin_create_agent` call hands to its admin, once).
- **Verify without revealing.** Scripts read secrets from files/env and report only validity (`scripts/verify-deployment.mjs`).
- **Revoked keys are not retried.** A key refused with `revoked_key`/`invalid_api_key` gets the durable status `invalid` (non-retryable `INSTABOX_KEY_INVALID`) and is skipped by the ring until it is re-added or explicitly re-checked; a card block (`card_required`) or a billing stop is recorded per key the same way, so one dead key never freezes the pool.
- **Production code has no gateway credentials.** Worker daemons get a single scoped key; the sandbox bootstrap
  (`scripts/setup-instabox-worker.sh`) receives only the gateway URL and that worker key. Instabox metadata is
  never used for secrets (it is visible in the dashboard API).
- **Check history.** `scripts/secret-scan.mjs` scans the working tree and git history for credential patterns and
  fails CI on a hit.

## Access control

- **Agents**: hashed keys, scopes (`projects:*`, `jobs:*`, `publish:write`, `releases:write`, `workers:*`, `admin`),
  per-minute rate limits (`usage` table, pruned by cron) and concurrent-job limits. Revocation is immediate.
- **Tenant isolation**: every projects/jobs query is scoped by the caller's `tenantId` from the agent record.
- **Workers**: can only `poll` (jobs whose capabilities they advertise, tenant-scoped), report on **their own
  assigned** jobs (`requireAssigned`: the worker id in the payload, the query and the job's assignment must all match),
  upload artifacts for those jobs and mark them done. A revoked worker is rejected. Worker leases to an Instabox
  machine are issued with that machine's owning key, never with another tenant's key.
- **Admin endpoints** (`register_worker`, `revoke_worker`, `admin_*`, the key-ring tools) require the admin flag; they are never exposed
  through public routes without auth (`/health` and `/` are the only anonymous endpoints).
- **Admin REST for the gallery panel** (`GET/POST /v1/admin/instabox-keys`, `…/check`, `PATCH/DELETE /{id}`, `/v1/admin/health`):
  admin bearer required on every call, CORS limited to an origin allow-list (`*.workers.dev`, `*.cloudflareworkers.com`, `localhost`,
  optional `ADMIN_ORIGINS`), preflight handled, `Cache-Control: no-store`.
- **Key ring invariants**: a key is sealed before it is written and unsealed only for the duration of one API call; the
  gateway never returns a stored key (not even to admins); machines are addressed only through the key that owns them.
- **MCP transport**: `initialize` negotiates the protocol version; unknown sessions are tolerated (stateless
  isolates); malformed/empty bodies → `400` JSON-RPC errors; notifications → `202`.
- **Responses**: `nosniff`, `no-referrer`, `no-store`; CORS headers only on the MCP and admin routes, with an explicit
  origin allow-list; stack traces never returned (`INTERNAL_ERROR` with a generic message; details only in observability
  logs, redacted).

## Supply chain & runtime

- Sandboxes boot from a fixed template, run a pinned bootstrap and are snapshotted for reuse; Instabox deletes a
  machine after the configured `deleteAfterSeconds` when set.
- Generated scene code runs inside Chromium with **no network access** (fonts bundled as data URIs, no fetches);
  embedded JSON escapes `<` to avoid script injection in the composition.
- The JS libraries available to generative scenes (three.js, d3, ECharts, KaTeX, highlight.js, matter-js,
  rough.js, Zdog, chroma.js, simplex-noise) are **vendored at pinned versions** (`engines/renderkitfram_engine/vendor`,
  licence texts in `assets/vendor/LICENSES.md`) and rebuilt deterministically by a pinned esbuild — CI fails on any
  diff between the committed bundles and a fresh build, so a tampered bundle cannot pass review unnoticed. They are
  loaded from the Worker bundle only when a manifest lists them (`libs`), never from a CDN at render time.
- `customJs` from an agent runs inside the render page only (a per-job Chromium profile, no network, worker-side);
  it cannot reach gateway credentials, which never leave the Worker.
- CI runs typecheck, Vitest, catalogue sync (`--check`), vendor rebuild diff, pytest (real Chromium renders) and the
  secret scan on every push/PR.

## Reporting

Use the repository's private vulnerability reporting (GitHub **Security → Report a vulnerability**). Do not open a
public issue for a credential leak; rotate the secret first.
