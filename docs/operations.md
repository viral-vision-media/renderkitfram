# Operations — renderkitfram

## Day-to-day (all through MCP)

| Need | Tool |
|---|---|
| Is everything healthy? Which executor will run jobs? Is Instabox blocked? | `health_check` |
| Who is running jobs right now? | `list_workers` (`online`, `state`, `activeJobs`, capabilities) |
| Where is my job? | `get_job_status`, then `get_render_logs` for the live log |
| Job failed / stuck? | Read `errorDetails` (`docsUrl` for Instabox blocks) → `retry_job` (resumes from checkpoint) or `register_worker` |
| Wrong job? | `cancel_job` (queued → immediate; running → worker stops, sandbox `pkill` when needed) |
| Publish to the public gallery | `publish_video { jobId }` |
| Storage usage / cleanup | `list_releases { live: true }`, `delete_release { tag }` |
| Quota, limits, throughput | `get_usage`, `health_check` |
| New agent / worker | `admin_create_agent`, `register_worker` (keys shown once) |
| Suspected leak | `admin_revoke_agent` / `revoke_worker`, rotate the secret |

## Reconciler (cron, every minute)

1. Jobs in `RUNNING/ASSEMBLING/QC` whose lease/heartbeat is older than `STALE_HEARTBEAT_SECONDS` (120 s):
   cancel-flagged → `CANCELLED`; otherwise `INTERRUPTED` → requeued (`attempts + 1`, up to `maxRetries`, resuming from
   the checkpoint) or `FAILED` with `JOB_INTERRUPTED` when attempts are exhausted.
2. `QUEUED` jobs past their `queue_deadline_at` → `FAILED` (`NO_EXECUTOR`, naming why no executor exists).
3. Pending cancellations on non-running jobs → `CANCELLED`.
4. Workers silent for 5 min → `offline` / `suspended`.
5. Jobs left in the gateway-side `PUBLISHING` step for >2 min → finalised again (idempotent) or failed if no video exists.
6. Rate-limit counters older than 10 min are pruned.

It also runs opportunistically on every worker poll, so recovery is not bound to the cron tick.

## Workers

**Self-hosted**: `register_worker` prints the command:

```bash
RKF_WORKER_KEY=… PYTHONPATH=engines python3 -m renderkitfram_engine.cli worker \
  --gateway https://renderkitfram-gateway.renderkitfram.workers.dev --worker-id <id> --jobs-dir ./jobs --cache-dir ./cache
```

The daemon writes a JSON line per event (`worker online`, `job claimed`, `job finished … gateway responded <status>`)
and keeps `jobs/<jobId>/worker.log`. One job per daemon by default (`--max-concurrency N` to raise).

**Instabox**: automatic. On a queued job the scheduler asks the pool for a sandbox (reuse running → resume → start →
create from the `rkf-worker-v2` snapshot or the `agent-browser` template), uploads `scripts/setup-instabox-worker.sh`,
waits for its marker, snapshots the machine once, starts the daemon with an HMAC-derived worker key and holds an
activity lease while the job runs. Blockers surface in `health_check.instabox` (card required, plan limit).

## Local development

```bash
cd apps/gateway
cp ../../.env.local .dev.vars          # secrets for local dev (git-ignored)
wrangler d1 migrations apply renderkitfram-db --local
wrangler dev --local --port 8787 --test-scheduled --var EXECUTOR_MODE:external --var STALE_HEARTBEAT_SECONDS:30
curl "http://127.0.0.1:8787/__scheduled?cron=*"     # run the reconciler on demand
```

## Observability

Cloudflare `observability.logs` is enabled; the gateway logs JSON lines (redacted) for queue failures, reconciler
stats (`{msg:"reconcile", interrupted, requeued, failed, cancelled, workersOffline}`), publish failures and
tool errors. `audit_logs` and `job_events` in D1 hold the durable trail (`get_render_logs`).

## Storage lifecycle

Each completed job creates a GitHub Release `video-<jobId>` with up to 4 assets per profile (video, thumbnail,
preview, QC report) plus captions and stems. `list_releases` and `delete_release` manage them; release bytes are
reported by `get_usage`.
