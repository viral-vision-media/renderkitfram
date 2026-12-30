# HTTP API — renderkitfram gateway

Base URL: `https://renderkitfram-gateway.renderkitfram.workers.dev`. All bodies are JSON. Errors are always

```json
{ "error": { "code": "INSTABOX_CARD_REQUIRED", "message": "…", "retryable": false, "docsUrl": "https://instabox.sh/docs/errors#card-required", "details": { } } }
```

with the matching HTTP status (`ERROR_RESPONSES` in `core/src/errors.ts`). Stack traces are never returned.

## Public

| Method | Path | Description |
|---|---|---|
| `GET` | `/` | Service descriptor (name, MCP endpoint, standards). |
| `GET` | `/health` | Minimal health: `ok`, version, executor mode. No internal details, no secrets. |
| `POST` | `/mcp` | MCP Streamable HTTP (JSON-RPC). `Authorization: Bearer <agent key>`. |
| `GET` | `/mcp` | `405` — no server-initiated streams. |
| `DELETE` | `/mcp` | `200` — ends the session. |

## Production-worker protocol (worker key, `Authorization: Bearer rkf_worker_…`)

Worker keys can only claim jobs, report events and upload artifacts. They never see gateway, GitHub or Instabox
credentials.

| Method | Path | Request | Response |
|---|---|---|---|
| `POST` | `/v1/workers/poll` | `{ workerId, name, capabilities[], maxConcurrency, load, engine }` | `200 { job: { jobId, manifest, attempt, checkpoint, leaseSeconds }, cancel, heartbeatSeconds }` or `204` |
| `POST` | `/v1/jobs/{id}/events` | `{ type, stage, percent?, message, checkpoint?, completedChunks?, totalChunks?, completedFormats? }` | `200 { cancel: boolean }` — renews the 90 s lease |
| `POST` | `/v1/jobs/{id}/artifacts?filename&kind&profile&mime&sha256&size` | raw body (streamed) | `200 { url, id, sizeBytes, sha256, releaseTag, storage: "github_release" }` |
| `POST` | `/v1/jobs/{id}/done` | `{ status: COMPLETED|FAILED|CANCELLED|PARTIALLY_COMPLETED, qcReports, artifacts, errorDetails, checkpoint, report }` | `200 { ok, status, releaseUrl?, galleryUrl? }` |

Claims are atomic: the job must be `QUEUED` with no live lease, the worker must advertise every required capability
(`chromium`, `ffmpeg`, `audio`, plus `narration` for voiceover and the named engine for `supercollider`/`csound`/`faust`
BGM sources), and priority is `high > normal > low`.

## Authentication

- **Agents**: `rkf_agent_<id>_<secret>` → SHA-256 → `agents.key_hash`. Legacy admin token (`AGENT_TOKEN` secret) is
  compared with a constant-time check and grants admin. Scopes: `projects:write/read`, `jobs:write/read/cancel/retry`,
  `publish:write`, `releases:write`, `workers:read/write`, `admin`.
- **Workers**: `rkf_worker_<id>_<secret>` → SHA-256 → `workers.key_hash`. Instabox daemons get HMAC-derived keys from
  `WORKER_CALLBACK_SECRET`; the shared secret itself also authenticates self-hosted test workers.
- **Rate limits**: per agent requests/minute (D1 `usage` table) and concurrent active jobs per agent.

## Headers added to every response

`X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer`, `Cache-Control: no-store`; MCP responses add
`Mcp-Session-Id` and `MCP-Protocol-Version`.
