# Instabox integration — renderkitfram

Status: **API integrated against the real Instabox REST v1 and verified up to the API's own rejection.** Creating a
sandbox on this workspace is refused with `403 card_required`; the gateway reports this precisely instead of
pretending. Everything downstream of "a machine exists" (bootstrap, daemon, job execution) is implemented and the
same daemon/protocol is proven on self-hosted workers.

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
`code` (`card_required` → `INSTABOX_CARD_REQUIRED` with dashboard/docs URLs; capacity/cooldown/5xx → retryable).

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
25 registered endpoints cover auth, org/templates/usage, machines (create, list, get, start/resume/suspend/stop,
delete), exec, files, activity leases, snapshots, operations and pool-level helpers.

| MCP tool | Scope | Purpose |
|---|---|---|
| `instabox_list_endpoints` | `workers:read` | The registry (method, path, body fields, docs URL) — agents read this before calling anything. |
| `instabox_api` | admin | Call one registered endpoint by `id`; path params are validated, secrets never leave the gateway, every call is audited. |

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

1. Add the card at https://dashboard.instabox.sh/card (no charge) or upgrade the workspace.
2. `health_check` → `instabox.blocked: false` (the block cache clears within 10 minutes or on the next restart).
3. Submit or `retry_job` a job; the first run bootstraps (~3–6 min: apt ffmpeg/espeak, Playwright Chromium, Kokoro
   model), later machines start from the snapshot in seconds.
