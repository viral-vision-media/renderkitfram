# Instabox integration — renderkitfram

Status: **API integrated against the real Instabox REST v1 (verified against `https://api.instabox.sh/v1/openapi.json`,
181 routes, 79 error codes) and verified up to the API's own rejection.** Creating a sandbox on a free workspace is
refused with `403 card_required`; a revoked key is refused with `401 revoked_key` — the gateway reports both
precisely instead of pretending. Everything downstream of "a machine exists" (bootstrap, daemon, job execution) is
implemented and the same daemon/protocol is proven on self-hosted workers.

Several keys can be registered at once (a **key ring**, see below): every key is validated against the live API before
it is stored, carries a durable status (`ok`, `card_blocked`, `invalid`, `payment_blocked`, `unavailable`), and the
pool always provisions with the best eligible key, falling over to the next one when a key is refused.

## What is used (documented API, verified against https://api.instabox.sh/v1/openapi.json)

| Purpose | Endpoint | Notes |
|---|---|---|
| Auth | `X-API-Key: ibk_…` (or `Authorization: Bearer`) | never logged |
| Account / plan | `GET /v1/orgs`, `GET /v1/templates`, `GET /v1/usage` | `limits.maxMachines` sizes the pool (free plan = 1) |
| Provision | `POST /v1/machines` with `Idempotency-Key` | body: `name` (lowercase/digits/`-`), `templateId` **or** `snapshotId`, `metadata` (labels, no secrets), optional `deleteAfterSeconds` |
| Lifecycle | `POST /v1/machines/{id}/start · resume · suspend · stop` | each `202` + `Idempotency-Key`; idle-paused machines wake on exec/file access, manually paused need `resume` |
| Operations | `GET /v1/operations/{id}?wait=25s` | long-poll until `succeeded`/`failed` |
| Commands | `POST /v1/machines/{id}/exec` (`cmd` or `argv`, ≤600 s) | long jobs run detached (`nohup … &`) — the worker daemon is started this way |
| Files | `GET/PUT /v1/machines/{id}/files`, `GET …/files/content` | streaming download with exact `Content-Length` |
| Keep-awake | `PUT/DELETE /v1/machines/{id}/activity-leases/{taskId}` (30–3600 s) | held while a job runs |
| Snapshots | `GET /v1/snapshots`, `POST /v1/machines/{id}/snapshots`, `DELETE /v1/snapshots/{id}` | "pre-optimized sandboxes": `rkf-worker-v2` |
| Delete | `DELETE /v1/machines/{id}` with `Idempotency-Key` + `X-Confirm-Delete: <id or name>` | required by keys created from the rollout on |

Error contract: `{ "error": { "code", "message", "requestId", "retryable", "docs_url", … } }` — the client branches on
`code`:

| Class of `code` | Gateway error | Key status | Retry |
|---|---|---|---|
| `card_required` | `INSTABOX_CARD_REQUIRED` (403) with the dashboard URL | `card_blocked` | only after the card is added (`admin_check_instabox_keys` re-validates) |
| `revoked_key`, `invalid_api_key`, `unauthorized` | `INSTABOX_KEY_INVALID` (401) with the dashboard URL to create a new key | `invalid` | never — until the key is re-added or re-checked |
| `payment_required`, `insufficient_credits`, `billing_*` | `INSTABOX_PAYMENT_REQUIRED` (402) | `payment_blocked` | after billing is settled |
| capacity, cooldown, rate limit, `5xx`, network | `INSTABOX_UNAVAILABLE` / transient | `unavailable` (10 min TTL) | yes, with backoff |

## Plan facts observed on this workspace

- Free plan: **1 machine**, 4 vCPU / 8 GiB / 20 GiB disk, 5 snapshots, idle pause 30 min, max run 480 min,
  3 starts per minute, and **a verification card is required to create any sandbox** (`403 card_required`).
- Default template `agent-browser` (Linux, Python 3.13, desktop Chromium).

## Adding an Instabox API without touching gateway code (endpoint registry)

Every endpoint this integration knows lives in **`infrastructure/instabox/endpoints.json`** — a data registry:

```json
{ "id": "machines.create", "method": "POST", "path": "/v1/machines", "purpose": "Create a machine",
  "adminOnly": true, "idempotencyKey": true, "body": ["name", "templateId", "snapshotId", "metadata", "deleteAfterSeconds"] }
```

Registry ids: `me`, `orgs`, `usage`, `templates`, `machines.list|create|get|patch|delete|fork|start|suspend|resume|stop|logs|exec`,
`machines.files.get|content|put`, `machines.leases.put|delete`, `machines.snapshots.create`, `snapshots.list|delete`, `operations.get`.

| Field | Meaning |
|---|---|
| `id` | Stable name used by `InstaboxClient.call(method, path, …)`, the pool and the MCP tool `instabox_api`. |
| `method`, `path` | The documented REST v1 route; `{param}` segments are filled from `pathParams`. |
| `adminOnly` | `instabox_api` requires the admin scope for these (machines, snapshots, delete). |
| `idempotencyKey` | The client attaches `Idempotency-Key` automatically (and replays it on retries). |
| `confirmDelete` | `DELETE` calls must carry `X-Confirm-Delete: <id or name>` — the MCP tool takes `confirmDelete: "true"`. |
| `body` / `query` | Documented field names (surfaced to agents; not enforced client-side beyond validation). |

**To support a newly published Instabox endpoint:** add one JSON entry → `pnpm typecheck` (the client's `call()`
is generic) → redeploy the gateway. It is immediately listed by `instabox_list_endpoints` and callable through
`instabox_api` (`{ id, pathParams, body, query, confirmDelete }`), with results redacted and an audit trail. The
The 40 registered endpoints cover auth (`me`), orgs/templates/usage, machines (create, list, get, patch, fork,
start/resume/suspend/stop, delete, logs, exec, files, activity leases, snapshots, wake, metrics, usage, history,
processes, disk, ports, upload URL), snapshots, operations, errors and health — each with its documented scopes,
content type, body fields and `destructive` flag. Dashboard-session-only routes (key management itself) are not
callable with an API key and are therefore not registered.

| MCP tool | Scope | Purpose |
|---|---|---|
| `instabox_list_endpoints` | `workers:read` | The registry (method, path, body fields, docs URL) — agents read this before calling anything. |
| `instabox_api` | admin | Call one registered endpoint by `id`; path params are validated, secrets never leave the gateway, every call is audited. |

## Several API keys — the key ring

One key is a single point of failure (a card block, a revocation, a billing stop freezes every job). The gateway
therefore keeps a **ring** of Instabox keys and provisions with the best eligible one:

| Where | What |
|---|---|
| `INSTABOX_API_KEY` (Worker secret) | The implicit `env` key — always part of the ring, never stored in D1. |
| D1 table `instabox_keys` (migration `0005_instabox_keys.sql`) | Keys added at runtime: AES-256-GCM at rest (`secret_enc`), SHA-256 lookup hash, prefix, owning org, tier/limits, status, priority, enable flag, last error/check/use. |
| Sealing key | `INSTABOX_KEY_ENC_SECRET` (optional Worker secret); by default HKDF-derived from `WORKER_CALLBACK_SECRET` + `AGENT_TOKEN`, so nothing new has to be configured. Rotate `INSTABOX_KEY_ENC_SECRET` only together with re-adding the keys. |

Add, check and remove keys from the **gallery page** (section *Instabox Keys*, admin key required — it stays in the
browser's `sessionStorage` and is sent only to an allow-listed gateway origin) or through MCP:

| MCP tool | Scope | Purpose |
|---|---|---|
| `admin_list_instabox_keys` | admin | Every key with status, org, tier, limits and the `env` key's status — secrets are shown masked (`ibk_…last4`). |
| `admin_add_instabox_key` | admin | Validates the key live (`GET /v1/me`, `/v1/orgs`, `/v1/usage`) **before** storing it: a revoked key is refused with Instabox's own message and nothing is stored; a card-blocked key is stored with that status and a warning. Duplicates → `409`. |
| `admin_update_instabox_key` | admin | Label, priority, `enabled`. |
| `admin_check_instabox_keys` | admin | Re-validates now (instead of waiting for the 10-minute status TTL) — after adding a card, this is what unblocks a key. |
| `admin_remove_instabox_key` | admin | Deletes a key (`DELETE /v1/admin/instabox-keys/{id}`). |

REST (admin bearer, CORS allow-list in `admin-rest.ts`): `GET/POST /v1/admin/instabox-keys`,
`POST /v1/admin/instabox-keys/check`, `PATCH/DELETE /v1/admin/instabox-keys/{id}`, `GET /v1/admin/health`.
Extra browser origins (e.g. a custom gallery domain) are allowed with the optional `ADMIN_ORIGINS` variable.

Selection rules (`InstaboxKeyRing.candidates`): eligible keys first (enabled, status `ok` or not yet checked,
machine budget left), then card-blocked keys for *create* operations only as a last resort (a key that is blocked
for a new machine can still start, resume and exec on existing machines), scored by tier headroom, recency of use
and priority; a machine is pinned to the key that owns it (`candidatesForMachine`), so a pool never addresses a
sandbox through a foreign key.

## Flow when a job is queued

```text
queue message ─▶ ensureAvailableSandbox: running idle? → resume paused? → start stopped? → create from snapshot/template
              ─▶ not bootstrapped? upload bootstrap.sh (env: gateway URL + worker key only) ─▶ wait for marker (≤9 min)
              ─▶ snapshotIfMissing(machine, "v2")
              ─▶ ensureDaemon (nohup python -m renderkitfram_engine.cli worker …) ─▶ putActivityLease(jobId, 900 s)
              ─▶ daemon polls POST /v1/workers/poll and claims the job like any self-hosted worker
```

The Instabox daemon authenticates with a key derived from `WORKER_CALLBACK_SECRET` (HMAC per machine) — no key is
stored in the sandbox beyond the running process, and the bootstrap never receives gateway credentials.

## Unblocking

- **Card required** (`403 card_required`): add the card at https://dashboard.instabox.sh/card or upgrade the
  workspace, then `admin_check_instabox_keys` (or *Check* in the gallery panel) → the key turns `ok`.
- **Revoked / invalid key** (`401 revoked_key`): a revoked key cannot be repaired — create a new one at
  https://dashboard.instabox.sh/api-keys and add it in the gallery panel or with `admin_add_instabox_key` (the
  validation step tells you immediately whether the new key is live).
- **Several workspaces**: add every key you own; the ring sizes the pool from each key's own limits
  (`limits.maxMachines`) and fails over automatically.
- Submit or `retry_job` a job; the first run bootstraps (~3–6 min: apt ffmpeg/espeak, Playwright Chromium, Kokoro
   model), later machines start from the snapshot in seconds.
