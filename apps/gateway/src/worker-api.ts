import type { ArtifactRecord, JobRecord, JobStatus, QcReport, WorkerInfo } from "@renderkitfram/core";
import { RenderKitError } from "@renderkitfram/core";
import { authenticateWorker } from "./auth.ts";
import { ControlPlaneDb, iso } from "./db.ts";
import { releaseTagForJob, type GitHubClient } from "./github.ts";
import { WORKER_HOME } from "@renderkitfram/instabox";
import { ENGINE_VERSION, Scheduler, gatewayBaseUrl, releaseBody } from "./scheduler.ts"
import type { Env, WorkerDoneBody, WorkerEventBody, WorkerPollBody } from "./types.ts";

export const LEASE_SECONDS = 90;
const allowedKinds = new Set(["video", "thumbnail", "preview", "audio_master", "audio_stem", "subtitles", "manifest", "qc_report", "logs", "qa_sheet"]);

const STAGE_STATUS: Record<string, JobStatus> = {
  validate: "VALIDATING", audio: "RUNNING", mix: "RUNNING", render: "RUNNING", assemble: "ASSEMBLING", qc: "QC", derive: "QC", publish: "PUBLISHING"
};

function safeName(s: string): string { return s.replace(/[^a-zA-Z0-9._-]+/g, "-").replace(/^-+|-+$/g, ""); }
function workerRole(r?: string): WorkerInfo["role"] { return (["visual", "audio", "media", "qc", "general"] as const).includes(r as never) ? (r as WorkerInfo["role"]) : "general"; }

/** Pull-based production worker protocol. Worker keys can only claim/report/upload — nothing else. */
const MAX_PART_BYTES = 90 * 1024 * 1024; // below the 100 MB request-body limit of the Workers free plan
/** A Worker can send at most 100 MiB per outbound request (Cloudflare limit, independent of the zone's upload size),
 * so a film above this size is kept as release parts and served as one file by GET /files/{jobId}/{filename}. */
export const MAX_ASSEMBLE_BYTES = 95 * 1024 * 1024; // below the 100 MB request-body limit of the Workers free plan

export class WorkerApi {
  private _closing: { jobId: string; workerId: string; status: string } | null = null;
  constructor(readonly env: Env, readonly db: ControlPlaneDb, readonly github: GitHubClient, readonly scheduler: Scheduler) {}

  /** Background sweep of the closing job's sandbox directory (see sweepSandbox). */
  async sweep(jobId: string, _res: Response): Promise<void> {
    const c = this._closing && this._closing.jobId === jobId ? this._closing : null;
    this._closing = null;
    if (c) await this.sweepSandbox(c.jobId, c.workerId, c.status);
  }

  private async auth(request: Request, claimed?: string | null): Promise<string> {
    const header = request.headers.get("Authorization") || "";
    const key = header.toLowerCase().startsWith("bearer ") ? header.slice(7).trim() : null;
    return authenticateWorker(key, claimed ?? null, this.db, this.env);
  }

  /** Only the worker that currently holds a job may report on it: an unassigned job (never claimed, requeued
   *  after a lost heartbeat, or finished) belongs to nobody, so a late call from a worker that lost it is refused. */
  private async requireAssigned(jobId: string, workerId: string): Promise<JobRecord> {
    const job = await this.db.getJob(jobId);
    if (!job) throw new RenderKitError("NOT_FOUND", `Unknown job ${jobId}`, { httpStatus: 404 });
    if (!job.assignedWorkerId) throw new RenderKitError("FORBIDDEN", `Job ${jobId} is not assigned to any worker (status ${job.status}).`, { httpStatus: 403 });
    if (job.assignedWorkerId !== workerId) throw new RenderKitError("FORBIDDEN", `Job ${jobId} is assigned to another worker.`, { httpStatus: 403 });
    return job;
  }

  async poll(request: Request, ctx?: { waitUntil: (p: Promise<unknown>) => void }): Promise<Response> {
    const body = (await request.json().catch(() => ({}))) as WorkerPollBody;
    // A shared-secret self-hosted worker states its id in the body; a registered worker is known by its key hash.
    const workerId = await this.auth(request, typeof body.workerId === "string" ? body.workerId : null);
    const caps = Array.isArray(body.capabilities) ? body.capabilities.filter((c) => typeof c === "string") : [];
    const maxConc = Math.max(1, Math.min(8, Number(body.maxConcurrency) || 1));
    const existing = await this.db.getWorker(workerId, true);
    if (!existing) {
      // Shared-secret self-hosted workers self-register on first poll; key-authenticated workers must be registered first.
      const secret = this.env.WORKER_CALLBACK_SECRET;
      const header = request.headers.get("Authorization") || "";
      const key = header.toLowerCase().startsWith("bearer ") ? header.slice(7).trim() : "";
      if (!secret || key !== secret) throw new RenderKitError("AUTH_REQUIRED", `Worker "${workerId}" is not registered.`, { httpStatus: 401 });
      await this.db.upsertWorker({ workerId, tenantId: "default", kind: "external", name: body.name || workerId, role: workerRole(body.role), state: "idle", capabilities: caps, maxConcurrency: maxConc, activeJobs: 0, vcpus: 0, memMiB: 0, diskGiB: 0, engine: body.engine || {}, lastHeartbeatAt: iso(), provider: "external" });
    } else {
      // engine facts from the daemon are merged into the record: the gateway's own markers (the Instabox key that owns
      // the sandbox) must survive a poll
      await this.db.db.prepare("UPDATE workers SET capabilities_json = ?, max_concurrency = ?, engine_json = json_patch(COALESCE(engine_json, '{}'), ?), last_heartbeat_at = ?, kind = COALESCE(kind, 'external'), state = CASE WHEN state IN ('offline','unhealthy') THEN 'idle' ELSE state END WHERE worker_id = ?")
        .bind(JSON.stringify(caps.length ? caps : existing.capabilities), maxConc, JSON.stringify(body.engine || {}), iso(), workerId).run();
    }
    const active = await this.db.syncWorkerLoad(workerId);
    const worker = (await this.db.getWorker(workerId))!;
    // A daemon polls its way to jobs, so this — not the queue consumer — is the dispatch path an Instabox
    // sandbox actually uses. A daemon still running a previous engine checkout (an ENGINE_VERSION bump has not
    // re-bootstrapped its sandbox yet) gets no job; the sandbox is refreshed to the current engine instead.
    if (worker.kind === "instabox" && worker.sandboxId && (worker.engine as Record<string, unknown> | undefined)?.version !== ENGINE_VERSION) {
      await this.db.db.prepare("UPDATE workers SET state = 'starting' WHERE worker_id = ?").bind(workerId).run();
      const refresh = this.scheduler.ensureInstaboxWorker({ jobId: `bootstrap-refresh-${workerId}`, tenantId: worker.tenantId }).catch((e) =>
        this.db.db.prepare("UPDATE workers SET state = 'idle' WHERE worker_id = ?").bind(workerId).run().then(() => {
          throw e;
        }));
      if (ctx) ctx.waitUntil(refresh);
      return new Response(null, { status: 204, headers: { "X-RKF-Engine-Refresh": "1" } });
    }
    const cancels = (await this.db.pendingCancellations()).filter((j) => j.assignedWorkerId === workerId).map((j) => j.jobId);
    const free = maxConc - active;
    if (free <= 0) return new Response(null, { status: 204, headers: { "X-RKF-Cancel": cancels.join(",") } });
    const leaseUntil = new Date(Date.now() + LEASE_SECONDS * 1000).toISOString();
    for (const job of await this.db.claimableJobs(worker.capabilities, worker.tenantId, free + 2)) {
      if (await this.db.claimJob(job.jobId, workerId, leaseUntil, iso())) {
        await this.db.db.prepare("UPDATE workers SET active_jobs = active_jobs + 1, current_job_id = ?, state = 'busy' WHERE worker_id = ?").bind(job.jobId, workerId).run();
        await this.db.updateJob(job.jobId, { executor: worker.kind === "instabox" ? "instabox" : "external", assignedWorkerId: workerId });
        await this.db.db.prepare("INSERT INTO job_events (job_id, tenant_id, worker_id, event_type, stage, message, created_at) VALUES (?,?,?,?,?,?,?)")
          .bind(job.jobId, job.tenantId, workerId, "job.claimed", "queued", `Claimed by ${worker.name} (${worker.kind})`, iso()).run();
        await this.db.pushStage(job.jobId, "RUNNING", workerId);
        // keep an Instabox sandbox awake while it renders (renewed by events; released on done)
        if (worker.sandboxId) {
          // the key of the sandbox's own org (any configured Instabox key, not only the Worker secret)
          const client = await this.scheduler.keys.clientForMachine(worker.sandboxId);
          if (client) await client.putActivityLease(worker.sandboxId, job.jobId, 900).catch(() => undefined);
        }
        // Daemon contract: 200 { job: { jobId, manifest, checkpoint, leaseSeconds } } or 204 when nothing is claimable.
        return Response.json({ job: { jobId: job.jobId, manifest: job.manifest, attempt: job.attempts, checkpoint: job.checkpoint, leaseSeconds: LEASE_SECONDS }, cancel: cancels.length > 0, heartbeatSeconds: LEASE_SECONDS / 2 });
      }
    }
    return new Response(null, { status: 204 });
  }

  async event(jobId: string, request: Request): Promise<Response> {
    const ev = (await request.json().catch(() => ({}))) as unknown as Record<string, unknown>;
    const workerId = await this.auth(request, typeof ev.workerId === "string" ? ev.workerId : null);
    const job = await this.requireAssigned(jobId, workerId);
    const type = typeof ev.eventType === "string" ? (ev.eventType as string) : typeof ev.type === "string" ? (ev.type as string) : "progress";
    const stage = (ev.stage as string | undefined) || job.progress.stage;
    const percent = typeof ev.percent === "number" ? Math.max(0, Math.min(100, ev.percent as number)) : job.progress.percent;
    const now = iso();
    const leaseUntil = new Date(Date.now() + LEASE_SECONDS * 1000).toISOString();
    await this.db.renewLease(job.jobId, workerId, leaseUntil, now);
    await this.db.db.prepare("UPDATE workers SET last_heartbeat_at = ? WHERE worker_id = ?").bind(now, workerId).run();
    const progress = { stage: stage || job.progress.stage, percent, completedChunks: job.progress.completedChunks, totalChunks: job.progress.totalChunks, completedFormats: job.progress.completedFormats, message: String(ev.message || job.progress.message || "").slice(0, 500) };
    if (typeof ev.completedChunks === "number") progress.completedChunks = ev.completedChunks;
    if (typeof ev.totalChunks === "number") progress.totalChunks = ev.totalChunks;
    if (Array.isArray(ev.completedFormats)) progress.completedFormats = ev.completedFormats as string[];
    const patch: Partial<JobRecord> = { progress, lastHeartbeatAt: now };
    if (ev.checkpoint && typeof ev.checkpoint === "object") patch.checkpoint = ev.checkpoint as Record<string, unknown>;
    await this.db.updateJob(job.jobId, patch);
    const mapped = ((ev.stageStatus as string | undefined) || (type === "stage" && stage ? STAGE_STATUS[stage] : undefined)) as JobStatus | undefined;
    const current = job.status;
    if (mapped && mapped !== current && ["RUNNING", "ASSEMBLING", "QC"].includes(mapped) && ["RUNNING", "ASSEMBLING", "QC"].includes(current)) {
      await this.db.setJobStatus(job.jobId, mapped);
      await this.db.pushStage(job.jobId, mapped, workerId);
    }
    // Lease keep-alives renew the lease and the worker heartbeat but are not written to the render log.
    if (type !== "heartbeat") await this.db.appendEvent(job.jobId, job.tenantId, workerId, type, stage || null, String(ev.message || type), { percent, ...(ev.metadata ? { metadata: ev.metadata as Record<string, unknown> } : {}) });
    return Response.json({ cancel: job.cancelRequested });
  }

  /** Raw artifact upload streamed straight into the job's GitHub Release (never buffered). */
  async artifact(jobId: string, request: Request): Promise<Response> {
    const url = new URL(request.url);
    const workerId = await this.auth(request, url.searchParams.get("workerId"));
    const job = await this.requireAssigned(jobId, workerId);
    const kind = url.searchParams.get("kind") || "video";
    const profile = url.searchParams.get("profile") || undefined;
    const filename = safeName(url.searchParams.get("filename") || `${kind}.bin`);
    const mime = url.searchParams.get("mime") || "application/octet-stream";
    const size = Number(url.searchParams.get("size") || 0);
    const sha = url.searchParams.get("sha256") || undefined;
    const length = size || Number(request.headers.get("Content-Length") || 0);
    if (!request.body || !length) throw new RenderKitError("VALIDATION_ERROR", "Artifact upload requires a body and a known length (?size= or Content-Length).", { httpStatus: 411 });
    if (!allowedKinds.has(kind)) throw new RenderKitError("VALIDATION_ERROR", `Unsupported artifact kind "${kind}".`, { httpStatus: 400 });
    const tag = releaseTagForJob(job.jobId);
    const release = await this.scheduler.ensureJobRelease(job, true); // draft until the job is finalized; exactly one release per job
    // Large artifacts arrive as parts (each under the request-body limit) and are assembled by /assemble.
    const part = url.searchParams.get("part"), of = url.searchParams.get("of");
    if (part != null || of != null) {
      const partIndex = Number(part), partCount = Number(of);
      if (!Number.isInteger(partIndex) || !Number.isInteger(partCount) || partIndex < 1 || partCount < 2 || partIndex > partCount || partCount > 64) throw new RenderKitError("VALIDATION_ERROR", "part/of must be integers with 1 ≤ part ≤ of (of ≥ 2, ≤ 64).", { httpStatus: 400 });
      if (length > MAX_PART_BYTES) throw new RenderKitError("VALIDATION_ERROR", `Part uploads must stay under ${MAX_PART_BYTES / 1048576} MiB.`, { httpStatus: 413 });
      const partName = `${safeName(profile || "master")}__${filename}.part${String(partIndex).padStart(2, "0")}`;
      const partAsset = await this.github.uploadAsset(release, partName, request.body, length, "application/octet-stream");
      await this.db.appendEvent(job.jobId, job.tenantId, workerId, "artifact.part", "publish", `Part ${partIndex}/${partCount} of ${filename} stored (${partAsset.size} bytes)`, { part: partIndex, of: partCount, assetId: partAsset.id });
      return Response.json({ ok: true, part: partIndex, of: partCount, assetId: partAsset.id, filename: partAsset.name, sizeBytes: partAsset.size });
    }
    if (length > MAX_PART_BYTES) throw new RenderKitError("VALIDATION_ERROR", `Artifact is ${length} bytes; uploads over ${MAX_PART_BYTES / 1048576} MiB must be sent as parts (?part=&of=) and assembled with POST /v1/jobs/{id}/assemble.`, { httpStatus: 413 });
    const assetName = `${safeName(profile || "master")}__${filename}`;
    const asset = await this.github.uploadAsset(release, assetName, request.body, length, mime);
    const record: ArtifactRecord = {
      id: `${job.jobId}:${profile || "master"}:${kind}`, jobId: job.jobId, kind: kind as ArtifactRecord["kind"], profileId: profile, filename,
      mimeType: mime, sizeBytes: asset.size || size, sha256: sha || (asset.digest?.replace("sha256:", "") ?? ""), url: asset.downloadUrl, storageBackend: "github_release", createdAt: iso()
    };
    await this.db.replaceArtifacts(job.jobId, [...(await this.db.listArtifacts(job.jobId)).filter((a) => a.id !== record.id), record], job.tenantId);
    return Response.json({ ok: true, id: record.id, url: asset.downloadUrl, filename: asset.name, sizeBytes: asset.size, sha256: record.sha256, releaseTag: tag, storage: "github_release" });
  }

  /** Concatenate uploaded parts (streamed part → final asset, never buffered) into one release asset. */
  async assemble(jobId: string, request: Request): Promise<Response> {
    const url = new URL(request.url);
    const workerId = await this.auth(request, url.searchParams.get("workerId"));
    const job = await this.requireAssigned(jobId, workerId);
    const kind = url.searchParams.get("kind") || "video";
    const profile = url.searchParams.get("profile") || undefined;
    const filename = safeName(url.searchParams.get("filename") || `${kind}.bin`);
    const mime = url.searchParams.get("mime") || "application/octet-stream";
    const size = Number(url.searchParams.get("size") || 0);
    const parts = Number(url.searchParams.get("parts") || 0);
    const sha = url.searchParams.get("sha256") || undefined;
    if (!allowedKinds.has(kind)) throw new RenderKitError("VALIDATION_ERROR", `Unsupported artifact kind "${kind}".`, { httpStatus: 400 });
    if (!Number.isInteger(parts) || parts < 2 || parts > 64) throw new RenderKitError("VALIDATION_ERROR", "assemble needs parts (2..64).", { httpStatus: 400 });
    if (!size) throw new RenderKitError("VALIDATION_ERROR", "assemble needs the total ?size=.", { httpStatus: 411 });
    const release = await this.scheduler.ensureJobRelease(job, true);
    const base = `${safeName(profile || "master")}__${filename}`;
    const partAssets = Array.from({ length: parts }, (_, i) => release.assets.find((a) => a.name === `${base}.part${String(i + 1).padStart(2, "0")}`));
    const missing = partAssets.findIndex((a) => !a);
    if (missing >= 0) throw new RenderKitError("VALIDATION_ERROR", `Part ${missing + 1} of ${parts} is missing from the draft release (upload every part first).`, { httpStatus: 400 });
    const sum = partAssets.reduce((n, a) => n + (a?.size || 0), 0);
    if (sum !== size) throw new RenderKitError("VALIDATION_ERROR", `Parts total ${sum} bytes but ?size= says ${size}.`, { httpStatus: 400 });
    const github = this.github;
    const ids = partAssets.map((a) => a!.id) as number[];
    let cursor = 0;
    let forwarded = 0;
    let pending: Promise<ReadableStreamDefaultReader<Uint8Array>> | null = null;
    const started = Date.now();
    const source = new ReadableStream<Uint8Array>({
      async pull(controller) {
        // sequentially forward each part's bytes; parts are fetched one at a time (bounded memory)
        while (cursor < ids.length) {
          pending ||= github.streamAsset(ids[cursor], "part").then((b) => b.getReader());
          const reader = await pending;
          const { done, value } = await reader.read();
          if (done) { cursor++; pending = null; continue; }
          forwarded += value.byteLength;
          controller.enqueue(value);
          return;
        }
        controller.close();
      },
      cancel() { pending = null; }
    });
    if (size > MAX_ASSEMBLE_BYTES) {
      // too large for one outbound upload: keep the parts in the release and publish one streaming URL instead
      const baseUrl = (this.env.BASE_URL || `https://${this.env.PROJECT_NAME}.workers.dev`).replace(/\/+$/, "");
      const url = `${baseUrl}/files/${jobId}/${filename}`;
      const meta = { parts: partAssets.map((a) => ({ id: a!.id, name: a!.name, size: a!.size })), releaseTag: release.tag, releaseId: release.id, reason: "above the 100 MiB outbound request limit of a Worker" };
      const record: ArtifactRecord = {
        id: `${job.jobId}:${profile || "master"}:${kind}`, jobId: job.jobId, kind: kind as ArtifactRecord["kind"], profileId: profile, filename,
        mimeType: mime, sizeBytes: size, sha256: sha || "", url, storageBackend: "github_release_parts", createdAt: iso(), meta
      };
      await this.db.replaceArtifacts(job.jobId, [...(await this.db.listArtifacts(job.jobId)).filter((a) => a.id !== record.id), record], job.tenantId);
      await this.db.appendEvent(job.jobId, job.tenantId, workerId, "artifact.parts_stored", "publish", `${filename} kept as ${parts} release parts (${size} bytes) and served as one file at ${url}`, { parts, size });
      return Response.json({ ok: true, id: record.id, url, filename, sizeBytes: size, sha256: sha || "", parts, storage: "github_release_parts", note: `Over the 100 MiB outbound request limit of a Worker — stored as ${parts} release parts; the URL serves one contiguous file (HTTP Range supported).` });
    }
    let asset;
    try {
      asset = await github.uploadAsset(release, base, source, size, mime);
    } catch (err) {
      const detail = { parts, size, forwarded, partsRead: cursor, seconds: Math.round((Date.now() - started) / 1000) };
      await this.db.appendEvent(job.jobId, job.tenantId, workerId, "artifact.assemble_failed", "publish", `assembly of ${filename} failed after ${forwarded}/${size} bytes: ${err instanceof Error ? err.message : String(err)}`, detail).catch(() => undefined);
      throw new RenderKitError("PUBLISHING_ERROR", `${err instanceof Error ? err.message : String(err)} (forwarded ${forwarded} of ${size} bytes from ${cursor}/${parts} parts in ${detail.seconds}s; parts kept — retry)`, { httpStatus: 502, retryable: true, details: detail });
    }
    for (const id of ids) await github.deleteAsset(id).catch(() => null);
    const record: ArtifactRecord = {
      id: `${job.jobId}:${profile || "master"}:${kind}`, jobId: job.jobId, kind: kind as ArtifactRecord["kind"], profileId: profile, filename,
      mimeType: mime, sizeBytes: asset.size || size, sha256: sha || (asset.digest?.replace("sha256:", "") ?? ""), url: asset.downloadUrl, storageBackend: "github_release", createdAt: iso()
    };
    await this.db.replaceArtifacts(job.jobId, [...(await this.db.listArtifacts(job.jobId)).filter((a) => a.id !== record.id), record], job.tenantId);
    await this.db.appendEvent(job.jobId, job.tenantId, workerId, "artifact.assembled", "publish", `${filename} assembled from ${parts} parts (${size} bytes)`, { parts, size, assetId: asset.id });
    return Response.json({ ok: true, id: record.id, url: asset.downloadUrl, filename: asset.name, sizeBytes: asset.size, sha256: record.sha256, parts, storage: "github_release" });
  }

  /** Public download of one artefact of a COMPLETED, published job. Large films stored as release parts are
   * streamed as one contiguous file (HTTP Range supported for seeking); single release assets redirect. */
  async download(jobId: string, filename: string, request: Request): Promise<Response> {
    const job = await this.db.getJob(jobId);
    if (!job || job.status !== "COMPLETED" || job.publishingStatus !== "published") throw new RenderKitError("NOT_FOUND", "No published file for this job.", { httpStatus: 404 });
    const record = (await this.db.listArtifacts(jobId)).find((a) => a.filename === filename);
    if (!record) throw new RenderKitError("NOT_FOUND", `No artefact named ${filename}.`, { httpStatus: 404 });
    if (record.storageBackend !== "github_release_parts") {
      if (!record.url) throw new RenderKitError("NOT_FOUND", "Artefact has no public URL.", { httpStatus: 404 });
      return Response.redirect(record.url, 302);
    }
    const parts = (record.meta?.parts || []) as Array<{ id: number; name: string; size: number }>;
    const total = record.sizeBytes;
    const mime = record.mimeType || "application/octet-stream";
    let start = 0, end = total - 1, partial = false;
    const range = request.headers.get("range");
    const m = range ? /^bytes=(\d*)-(\d*)$/.exec(range.trim()) : null;
    if (m && (m[1] || m[2])) {
      if (!m[1]) { start = Math.max(0, total - Number(m[2])); end = total - 1; }
      else { start = Number(m[1]); end = m[2] ? Math.min(total - 1, Number(m[2])) : total - 1; }
      partial = true;
      if (start > end || start >= total) return new Response(null, { status: 416, headers: { "Content-Range": `bytes */${total}`, "Accept-Ranges": "bytes" } });
    }
    const length = end - start + 1;
    const headers: Record<string, string> = {
      "Content-Type": mime, "Content-Length": String(length), "Accept-Ranges": "bytes", "Content-Disposition": `inline; filename="${filename}"`,
      "Cache-Control": "public, max-age=3600", ...(partial ? { "Content-Range": `bytes ${start}-${end}/${total}` } : {}),
      ...(record.sha256 ? { "ETag": `"${record.sha256.slice(0, 32)}"` } : {}),
    };
    if (request.method === "HEAD") return new Response(null, { status: partial ? 206 : 200, headers });
    const { readable, writable } = new FixedLengthStream(length);
    // The data path stays native (pipeTo copies without touching JS per chunk): the Workers free plan allows 10 ms of
    // CPU per request and a JS loop over every chunk of a 200+ MB film exceeds it (observed on production as an
    // "exceededCpu" abort). A range that starts inside a part is resolved by the storage with an upstream Range header.
    void (async () => {
      try {
        let cursor = start;
        let offset = 0;
        for (const part of parts) {
          if (cursor > end) break;
          const partEnd = offset + part.size;
          if (partEnd <= cursor) { offset += part.size; continue; }
          // ask the storage for exactly the bytes this part contributes (a bounded range): the upstream body then ends
          // by itself and the native pipe completes normally instead of overflowing the fixed-length stream
          const localStart = cursor - offset;
          const localEnd = Math.min(partEnd, end + 1) - 1 - offset;
          const partialRange = localStart > 0 || localEnd < part.size - 1;
          const res = await this.github.streamAssetRange(part.id, partialRange ? `${localStart}-${localEnd}` : undefined);
          if (!res.ok || !res.body) throw new Error(`reading release part failed (${res.status})`);
          cursor = Math.min(partEnd, end + 1);
          if (partialRange && res.status !== 206) {
            // the storage ignored the Range: bounded copy in JS (rare fallback; costs CPU)
            const reader = res.body.getReader();
            const writer = writable.getWriter();
            let drop = localStart;
            let remaining = localEnd - localStart + 1;
            try {
              while (remaining > 0) {
                const { done, value } = await reader.read();
                if (done || !value) throw new Error("release part ended early");
                let chunk: Uint8Array = value;
                if (drop > 0) { const n = Math.min(drop, chunk.byteLength); chunk = chunk.subarray(n); drop -= n; }
                if (chunk.byteLength > remaining) chunk = chunk.subarray(0, remaining);
                if (chunk.byteLength) { await writer.write(chunk); remaining -= chunk.byteLength; }
              }
              await reader.cancel().catch(() => undefined);
            } finally {
              writer.releaseLock();
            }
          } else {
            await res.body.pipeTo(writable, { preventClose: true }).catch(() => undefined);
          }
          offset += part.size;
        }
        await writable.close().catch(() => undefined);
      } catch (err) {
        console.error(JSON.stringify({ level: "error", msg: "files stream aborted", error: err instanceof Error ? `${err.name}: ${err.message}`.slice(0, 300) : String(err).slice(0, 300) }));
        await writable.abort(err instanceof Error ? err : new Error(String(err))).catch(() => undefined);
      }
    })();
    return new Response(readable, { status: partial ? 206 : 200, headers });
  }

  /** After a job closed on an Instabox sandbox, make sure its working directory is gone. The daemon purges a
   *  delivered job itself; this is the gateway-side guarantee that a sandbox never accumulates masters
   *  (a 20 GiB disk fills within a few dozen long renders). Only terminal, delivered states are swept —
   *  a checkpointed job keeps its directory so the resume continues from where it stopped. */
  async sweepSandbox(jobId: string, workerId: string, status: string): Promise<void> {
    if (status !== "COMPLETED" && status !== "CANCELLED") return;
    const worker = await this.db.getWorker(workerId, true);
    if (!worker?.sandboxId || worker.kind !== "instabox") return;
    const client = await this.scheduler.keys.clientForMachine(worker.sandboxId).catch(() => null);
    if (!client) return;
    const safe = jobId.replace(/[^A-Za-z0-9_-]/g, "");
    if (!safe) return;
    await client.exec(worker.sandboxId, { cmd: `rm -rf ${WORKER_HOME}/jobs/${safe} 2>/dev/null; true`, timeoutSeconds: 20 }).catch(() => undefined);
  }

  async done(jobId: string, request: Request): Promise<Response> {
    const body = (await request.json().catch(() => ({}))) as unknown as Record<string, unknown>;
    const workerId = await this.auth(request, typeof body.workerId === "string" ? body.workerId : null);
    const job = await this.requireAssigned(jobId, workerId);
    const status = String(body.status || "FAILED").toUpperCase();
    this._closing = { jobId, workerId, status };
    await this.db.db.prepare("UPDATE workers SET active_jobs = MAX(active_jobs - 1, 0), current_job_id = NULL, state = 'idle', last_heartbeat_at = ? WHERE worker_id = ?").bind(iso(), workerId).run();
    const worker = await this.db.getWorker(workerId, true);
    if (worker?.sandboxId) {
      const client = await this.scheduler.keys.clientForMachine(worker.sandboxId);
      if (client) await client.deleteActivityLease(worker.sandboxId, jobId).catch(() => undefined);
    }
    const report = body.report as Record<string, unknown> | undefined;
    const checkpoint = (body.checkpoint as Record<string, unknown> | undefined) || job.checkpoint;
    if (status === "COMPLETED") {
      await this.db.setJobStatus(job.jobId, "PUBLISHING");
      await this.db.pushStage(job.jobId, "PUBLISHING", workerId);
      await this.db.appendEvent(job.jobId, job.tenantId, workerId, "job.render_done", "publish", "Render + QC complete; publishing artifacts.");
      const uploaded = ((Array.isArray(body.artifacts) ? body.artifacts : []) as NonNullable<WorkerDoneBody["artifacts"]>) ?? [];
      const finalized = await this.scheduler.finalizeCompleted(job, uploaded, (body.qcReports as Record<string, QcReport>) || {});
      return Response.json({ ok: true, status: "COMPLETED", ...finalized });
    }
    if (status === "CANCELLED") {
      await this.db.setError(job.jobId, "CANCELLED", { code: "CANCELLED", message: "Cancelled by caller during render", retryable: false });
      await this.db.pushStage(job.jobId, "CANCELLED", workerId);
      return Response.json({ ok: true, status: "CANCELLED" });
    }
    if (status === "PARTIALLY_COMPLETED" || status === "PARTIAL_CHECKPOINT") {
      const attempts = job.attempts + 1;
      await this.db.db.prepare("UPDATE jobs SET status = 'INTERRUPTED', checkpoint_json = ?, attempts = ?, updated_at = ? WHERE job_id = ?").bind(JSON.stringify(checkpoint || {}), attempts, iso(), job.jobId).run();
      await this.db.pushStage(job.jobId, "INTERRUPTED", workerId);
      await this.db.appendEvent(job.jobId, job.tenantId, workerId, "job.checkpoint", "render", "Partial render checkpointed; resume with retry_job");
      // Resume automatically from the checkpoint when attempts remain (checkpoint/resume contract).
      if (attempts <= job.maxRetries) {
        await this.db.requeueJob(job.jobId, "resumed from checkpoint", new Date(Date.now() + (await this.scheduler.queueTimeoutSeconds()) * 1000).toISOString(), true);
        await this.env.JOB_QUEUE.send({ type: "job.requeue", jobId: job.jobId, tenantId: job.tenantId, attempt: attempts }).catch(() => undefined);
      }
      return Response.json({ ok: true, status: "INTERRUPTED", resumed: attempts <= job.maxRetries });
    }
    const err = body.errorDetails as { code?: string; message?: string; retryable?: boolean } | undefined;
    const code = err?.code || "ENGINE_ERROR";
    await this.db.setError(job.jobId, "FAILED", {
      code: normalizeCode(code), message: (err?.message || "Production worker reported failure").slice(0, 600), retryable: Boolean(err?.retryable),
      stage: job.progress.stage
    });
    await this.db.pushStage(job.jobId, "FAILED", workerId);
    await this.db.appendEvent(job.jobId, job.tenantId, workerId, "job.failed", job.progress.stage || null, (err?.message || "failed").slice(0, 500));
    await this.db.audit(job.jobId, "job.failed", workerId, `FAILED: ${err?.message || code}`);
    return Response.json({ ok: true, status: "FAILED" });
  }
}

function normalizeCode(code: string): string {
  const allowed = new Set(["VALIDATION_ERROR", "AUTH_REQUIRED", "FORBIDDEN", "NOT_FOUND", "CONFLICT", "RATE_LIMITED", "INSTABOX_CARD_REQUIRED", "INSTABOX_UNAVAILABLE", "INSTABOX_API_ERROR", "SANDBOX_TIMEOUT", "NO_EXECUTOR", "NO_CAPABLE_WORKER", "QUEUE_TIMEOUT", "JOB_INTERRUPTED", "CANCELLED", "BROWSER_CRASH", "SCENE_SCRIPT_ERROR", "FFMPEG_FAILURE", "AUDIO_ERROR", "QC_FAILED", "PUBLISHING_ERROR", "STORAGE_ERROR", "UPSTREAM_TIMEOUT", "INTERNAL_ERROR"]);
  return allowed.has(code) ? code : "INTERNAL_ERROR";
}


export { gatewayBaseUrl };
