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
| `GET`/`HEAD` | `/files/{jobId}/{filename}` (also `/v1/files/…`) | Public download of one artefact of a **completed, published** job. Small artefacts redirect to their GitHub download URL; a large film stored as release parts (over the 100 MiB outbound request limit of a Worker) is streamed as **one contiguous file** with `Content-Length`, `Accept-Ranges: bytes` and HTTP `Range` support (206) so players can seek. `Cache-Control: no-store` + the usual security headers. |
| `GET` | `/mcp` | `405` — no server-initiated streams. |
| `DELETE` | `/mcp` | `200` — ends the session. |

## Production-worker protocol (worker key, `Authorization: Bearer rkf_worker_…`)

Worker keys can only claim jobs, report events and upload artifacts. They never see gateway, GitHub or Instabox
credentials.

| Method | Path | Request | Response |
|---|---|---|---|
| `POST` | `/v1/workers/poll` | `{ workerId, name, capabilities[], maxConcurrency, load, engine }` | `200 { job: { jobId, manifest, attempt, checkpoint, leaseSeconds }, cancel, heartbeatSeconds }` or `204` |
| `POST` | `/v1/jobs/{id}/events` | `{ type, stage, percent?, message, checkpoint?, completedChunks?, totalChunks?, completedFormats? }` — events renew the lease (90 s) and carry checkpoints (finished chunks, per-format progress, audio analysis) so a lost worker resumes mid-film | `200 { cancel: boolean }` — renews the 90 s lease |
| `POST` | `/v1/jobs/{id}/artifacts?filename&kind&profile&mime&sha256&size` | raw body (streamed, ≤ 90 MiB) | `200 { url, id, sizeBytes, sha256, releaseTag, storage: "github_release" }` |
| `POST` | `/v1/jobs/{id}/artifacts?…&size&part=i&of=n` | raw body — one numbered part of a large artefact (≤ 90 MiB each; a 10-min 1080p60 film is 300–600 MiB) | `200 { part, of, … }` — stored as `<name>.partNN` in the draft release |
| `POST` | `/v1/jobs/{id}/assemble?filename&kind&profile&mime&sha256&size&parts=n` | no body — ≤ 95 MiB: streams every part into one final asset (never buffered), deletes the parts. Larger: the parts stay in the release and the artefact is recorded with a public streaming URL | `200 { url, id, sizeBytes, sha256, parts, storage: "github_release" \| "github_release_parts" }` — `url` is a GitHub download URL or `https://<gateway>/files/{jobId}/{filename}` |
| `POST` | `/v1/jobs/{id}/done` | `{ status: COMPLETED|FAILED|CANCELLED|PARTIALLY_COMPLETED, qcReports, artifacts, errorDetails, checkpoint, report }` — when the job was created with `publishToGithubRelease:false` the artefacts carry `localPath` and nothing is uploaded | `200 { ok, status, releaseUrl?, galleryUrl? }` |

Claims are atomic: the job must be `QUEUED` with no live lease, the worker must advertise every required capability
(`chromium`, `ffmpeg`, `audio`, plus `narration` for voiceover and the named engine for `supercollider`/`csound`/`faust`
BGM sources), and priority is `high > normal > low`.

## Authentication

- **Agents**: `rkf_agent_<id>_<secret>` → SHA-256 → `agents.key_hash`. Legacy admin token (`AGENT_TOKEN` secret) is
  compared with a constant-time check and grants admin. Scopes: `projects:write/read`, `jobs:write/read/cancel/retry`,
  `publish:write`, `releases:write`, `workers:read/write`, `admin`.
- **Workers**: `rkf_worker_<id>_<secret>` → SHA-256 → `workers.key_hash`. Instabox daemons get HMAC-derived keys from
  `WORKER_CALLBACK_SECRET`; the shared secret itself also authenticates self-hosted test workers. Every worker call
  names its `workerId` (body on `poll`/`events`/`done`, query on `artifacts`/`assemble`) and is accepted only for jobs
  assigned to that very worker.
- **Rate limits**: per agent requests/minute (D1 `usage` table) and concurrent active jobs per agent.

## Admin REST — Instabox key ring (admin key, `Authorization: Bearer rkf_admin_…`)

Used by the gallery's *Instabox Keys* panel. CORS is an explicit origin allow-list (`*.workers.dev`,
`*.cloudflareworkers.com`, `localhost`, optional `ADMIN_ORIGINS`); preflights are answered for these routes only.

| Method | Path | Request | Response |
|---|---|---|---|
| `GET` | `/v1/admin/instabox-keys` | — | `200 { keys: [{ keyId, label, keyPrefix, orgId, tier, maxMachines, machineCount, status, statusMessage, enabled, priority, lastCheckedAt, lastUsedAt, failCount }], env: {…}, summary: {…} }` — never a secret |
| `POST` | `/v1/admin/instabox-keys` | `{ key, label?, priority? }` | `201 { key… }` — validated live first: `401 INSTABOX_KEY_INVALID` (nothing stored), `409` duplicate |
| `POST` | `/v1/admin/instabox-keys/check` | — | `200 { keys: [{ keyId, status, statusMessage }], summary }` — re-validates every key now |
| `PATCH` | `/v1/admin/instabox-keys/{id}` | `{ label?, priority?, enabled? }` | `200 { key }` |
| `DELETE` | `/v1/admin/instabox-keys/{id}` | — | `200 { removed: true }` (`404` unknown id; the `env` key cannot be deleted this way) |
| `GET` | `/v1/admin/health` | — | `200 { ok, version, keys: summary }` |

## Headers added to every response

`X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer`, `Cache-Control: no-store`; MCP responses add
`Mcp-Session-Id` and `MCP-Protocol-Version`. CORS headers are added only on `/mcp` and `/v1/admin/*`, and only for
the allow-listed origins above.
