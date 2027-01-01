import { RenderKitError, redactSecrets } from "@renderkitfram/core";
import { SERVER_VERSION } from "./version.ts";
import { ControlPlaneDb } from "./db.ts";
import { GitHubClient } from "./github.ts";
import { handleAdminRest, preflight, withCors } from "./admin-rest.ts";
import { errorResponse, handleMcp } from "./mcp-server.ts";
import { Scheduler } from "./scheduler.ts";
import type { Env, QueueMessage } from "./types.ts";
import { WorkerApi } from "./worker-api.ts";

export { RenderKitError };

/** Minimal public health: no credentials, no internal topology. */
function health(env: Env, executorMode: string): Response {
  return Response.json({ ok: true, service: "renderkitfram-gateway", version: SERVER_VERSION, time: new Date().toISOString(), executorMode, mcp: `${gatewayBase(env)}/mcp`, standards: { fps: 60, sampleRate: 48000 } }, { headers: { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" } });
}
function gatewayBase(env: Env): string { return (env.BASE_URL || "https://renderkitfram-gateway.renderkitfram.workers.dev").replace(/\/+$/, ""); }

function securityHeaders(res: Response): Response {
  res.headers.set("X-Content-Type-Options", "nosniff");
  res.headers.set("Referrer-Policy", "no-referrer");
  // API and admin answers are never cached; a public file stream keeps its own cache policy
  if (!res.headers.has("Cache-Control")) res.headers.set("Cache-Control", "no-store");
  return res;
}

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const url = new URL(request.url);
    const path = url.pathname.replace(/\/+$/, "") || "/";
    try {
      if (path === "/" && request.method === "GET") {
        return securityHeaders(Response.json({
          name: "renderkitfram", version: SERVER_VERSION, description: "Zero-install, pure-generative, AI-agent-operated cloud video production system.",
          mcp: { transport: "streamable-http", endpoint: `${gatewayBase(env)}/mcp`, auth: "Authorization: Bearer <rkf_agent_… key from admin_create_agent>" },
          health: "/health", files: "/files/{jobId}/{filename} (public downloads; large films streamed as one file from release parts, HTTP Range supported)", repository: `https://github.com/${env.GITHUB_OWNER}/${env.GITHUB_REPO}`, gallery: env.GALLERY_URL || "https://viral-vision-media.github.io/renderkitfram/",
          standards: { fps: 60, allowedFps: [24, 25, 30, 50, 60], sampleRate: 48000, pixelFormat: "yuv420p", codec: "h264" }
        }));
      }
      if (path === "/health") {
        const db = new ControlPlaneDb(env.DB);
        return securityHeaders(health(env, (await db.getSetting("executor.mode")) || env.EXECUTOR_MODE || "auto"));
      }
      if (path === "/mcp") {
        if (request.method === "OPTIONS") return preflight(request, env);
        return withCors(request, env, securityHeaders(await handleMcp(request, env)));
      }
      // Admin REST for the gallery "Instabox Keys" panel (browser callers pass the admin token; CORS is allowlisted).
      if (path === "/v1/admin/health" || path === "/v1/admin/instabox-keys" || path.startsWith("/v1/admin/instabox-keys/")) {
        if (request.method === "OPTIONS") return preflight(request, env);
        const db = new ControlPlaneDb(env.DB);
        const handled = await handleAdminRest(request, env, db, path.replace(/\/+$/, ""));
        if (handled) return withCors(request, env, securityHeaders(handled));
      }
      if (path === "/v1/workers/poll" && request.method === "POST") {
        const db = new ControlPlaneDb(env.DB);
        const services = build(env, db);
        ctx.waitUntil(services.scheduler.reconcile().catch(() => undefined));
        return securityHeaders(await services.workerApi.poll(request, ctx));
      }
      const fileMatch = path.match(/^\/(?:v1\/)?files\/([A-Za-z0-9_-]+)\/([^/]+)$/);
      if (fileMatch) {
        // public: artefacts of completed, published jobs (large films are streamed as one file from their release parts)
        if (request.method !== "GET" && request.method !== "HEAD") return new Response("Method Not Allowed", { status: 405 });
        const db = new ControlPlaneDb(env.DB);
        const services = build(env, db);
        return securityHeaders(await services.workerApi.download(decodeURIComponent(fileMatch[1]), decodeURIComponent(fileMatch[2]), request));
      }
      const jobMatch = path.match(/^\/v1\/jobs\/([A-Za-z0-9_-]+)\/(events|artifacts|assemble|done|manifest)$/);
      if (jobMatch) {
        const db = new ControlPlaneDb(env.DB);
        const services = build(env, db);
        const [, jobId, action] = jobMatch;
        if (request.method !== "POST") return new Response("Method Not Allowed", { status: 405 });
        // `manifest` is matched by the regex above but is not a worker action: never let it fall through to `done`
        if (action !== "events" && action !== "artifacts" && action !== "assemble" && action !== "done") return new Response(null, { status: 405 });
        if (action === "events") return securityHeaders(await services.workerApi.event(jobId, request));
        if (action === "artifacts") return securityHeaders(await services.workerApi.artifact(jobId, request));
        if (action === "assemble") return securityHeaders(await services.workerApi.assemble(jobId, request));
        const res = await services.workerApi.done(jobId, request);
        // the response carries the closing worker + status for the background sweep (no body parsing twice)
        ctx.waitUntil(services.workerApi.sweep(jobId, res).catch(() => undefined));
        return securityHeaders(res);
      }
      return securityHeaders(Response.json({ error: { code: "NOT_FOUND", message: `No route for ${request.method} ${path}` } }, { status: 404 }));
    } catch (err) {
      const e = err instanceof RenderKitError ? err : new RenderKitError("INTERNAL_ERROR", "Gateway internal error.", { retryable: true });
      if (!(err instanceof RenderKitError)) console.error("gateway error", request.method, path, err instanceof Error ? err.message : String(err));
      if (e.code !== "AUTH_REQUIRED" && e.code !== "FORBIDDEN") console.log(JSON.stringify(redactSecrets({ level: "error", path, code: e.code, message: e.message })));
      return securityHeaders(errorResponse(e));
    }
  },

  async queue(batch: MessageBatch<QueueMessage>, env: Env, _ctx: ExecutionContext): Promise<void> {
    const db = new ControlPlaneDb(env.DB);
    const services = build(env, db);
    for (const message of batch.messages) {
      try {
        await services.scheduler.onQueueMessage(message.body);
        message.ack();
      } catch (err) {
        const e = err instanceof RenderKitError ? err : new RenderKitError("INTERNAL_ERROR", err instanceof Error ? err.message : String(err), { retryable: true });
        console.error(JSON.stringify(redactSecrets({ level: "error", msg: "queue message failed", jobId: message.body.jobId, code: e.code, message: e.message })));
        if (e.retryable && message.attempts < 3) message.retry({ delaySeconds: 15 * message.attempts });
        else message.ack();
      }
    }
  },

  /** Cron (every minute): stale-heartbeat interruption + checkpoint resume, queue deadlines, cancellations, rate-limit table pruning. */
  async scheduled(_controller: ScheduledController, env: Env, ctx: ExecutionContext): Promise<void> {
    const db = new ControlPlaneDb(env.DB);
    const services = build(env, db);
    ctx.waitUntil(services.scheduler.reconcile().then((r) => console.log(JSON.stringify({ msg: "reconcile", ...r }))).catch((e) => console.error("reconcile failed", e instanceof Error ? e.message : String(e))));
    ctx.waitUntil(db.purgeUsage(new Date(Date.now() - 10 * 60_000).toISOString().slice(0, 16)).catch(() => undefined));
  }
};

function build(env: Env, db: ControlPlaneDb) {
  const github = new GitHubClient(env.GITHUB_TOKEN || "", env.GITHUB_OWNER || "viral-vision-media", env.GITHUB_REPO || "renderkitfram");
  const scheduler = new Scheduler(env, db, github, (m) => console.log(m));
  return { github, scheduler, workerApi: new WorkerApi(env, db, github, scheduler) };
}
