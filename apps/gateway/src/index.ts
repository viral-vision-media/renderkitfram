import { LOCKED_FPS, LOCKED_SAMPLE_RATE, PROJECT_NAME, RenderKitError, type ArtifactRecord, type QcReport } from "@renderkitfram/core";
import { authenticateRequest, verifyCallbackSecret } from "./auth.ts";
import { listGitHubReleases } from "./github-storage.ts";
import { executeMcpTool, handleMcpJsonRpc, MCP_TOOLS } from "./mcp.ts";
import { JobOrchestrator } from "./orchestrator.ts";
import type { Env, QueueJobMessage } from "./types.ts";

const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Authorization, X-API-Key, X-Agent-Id, X-Tenant-Id, Mcp-Session-Id"
};

function jsonResponse(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data, null, 2), {
    status,
    headers: { "Content-Type": "application/json", ...CORS_HEADERS }
  });
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: CORS_HEADERS });
    }

    const url = new URL(request.url);
    const auth = authenticateRequest(request, env);

    try {
      // Landing / Gateway metadata
      if (url.pathname === "/" && request.method === "GET") {
        return jsonResponse({
          name: PROJECT_NAME,
          version: "1.0.0",
          description: "Zero-install, pure-generative, AI-agent-operated cloud video production studio.",
          endpoints: {
            mcp: `${url.origin}/mcp`,
            health: `${url.origin}/health`,
            tools: `${url.origin}/api/tools`,
            releases: `${url.origin}/api/releases`,
            gallery: env.GALLERY_URL
          },
          standards: { fps: LOCKED_FPS, frameRateMode: "CFR", sampleRate: LOCKED_SAMPLE_RATE },
          toolCount: MCP_TOOLS.length
        });
      }

      // Live health probe
      if (url.pathname === "/health" && request.method === "GET") {
        const res = await executeMcpTool("health_check", {}, env, auth);
        const parsed = JSON.parse(res.content[0].text);
        return jsonResponse(parsed, parsed.status === "healthy" ? 200 : 200);
      }

      // Discoverable tools listing
      if (url.pathname === "/api/tools" && request.method === "GET") {
        return jsonResponse({ count: MCP_TOOLS.length, tools: MCP_TOOLS });
      }

      // Public GitHub Releases video catalogue
      if (url.pathname === "/api/releases" && request.method === "GET") {
        const releases = await listGitHubReleases(env, 20);
        return jsonResponse({ count: releases.length, releases });
      }

      // Primary universal MCP Streamable HTTP endpoint
      if (url.pathname === "/mcp") {
        if (request.method === "GET") {
          return jsonResponse({
            name: PROJECT_NAME,
            protocol: "MCP JSON-RPC 2.0 Streamable HTTP",
            status: "ready",
            toolCount: MCP_TOOLS.length,
            usage: "Send POST JSON-RPC 2.0 requests (initialize, tools/list, tools/call) to /mcp."
          });
        }
        if (request.method === "POST") {
          const body = await request.json();
          if (Array.isArray(body)) {
            const responses = await Promise.all(body.map((item) => handleMcpJsonRpc(item, env, auth)));
            return jsonResponse(responses);
          }
          const result = await handleMcpJsonRpc(body, env, auth);
          return jsonResponse(result);
        }
      }

      // Protected internal callback endpoint for Instabox sandbox workers to report results
      const reportMatch = url.pathname.match(/^\/api\/internal\/jobs\/([^/]+)\/report$/);
      if (reportMatch && request.method === "POST") {
        verifyCallbackSecret(request, env);
        const jobId = decodeURIComponent(reportMatch[1]);
        const payload = (await request.json()) as {
          status?: string;
          progress?: Record<string, unknown>;
          artifacts?: ArtifactRecord[];
          qcReport?: QcReport;
          releaseUrl?: string;
          publishingStatus?: "pending" | "published" | "skipped" | "failed";
          errorDetails?: { code: string; message: string; retryable: boolean; stage?: string };
        };

        const orch = new JobOrchestrator(env);
        const job = await orch.db.getJob(jobId);
        if (!job) return jsonResponse({ error: "Job not found" }, 404);

        if (payload.status) job.status = payload.status as typeof job.status;
        if (payload.progress) job.progress = { ...job.progress, ...payload.progress } as typeof job.progress;
        if (payload.artifacts) job.artifacts = payload.artifacts;
        if (payload.qcReport) job.qcReport = payload.qcReport;
        if (payload.releaseUrl) job.releaseUrl = payload.releaseUrl;
        if (payload.publishingStatus) job.publishingStatus = payload.publishingStatus;
        if (payload.errorDetails) job.errorDetails = payload.errorDetails;
        if (job.status === "COMPLETED" || job.status === "FAILED") {
          job.completedAt = new Date().toISOString();
        }
        await orch.db.updateJob(job);
        await orch.db.appendLog(jobId, "WORKER_REPORT", "instabox-worker", `Reported status ${job.status}`, {
          percent: job.progress.percent
        });
        return jsonResponse({ ok: true, jobId: job.jobId, status: job.status });
      }

      return jsonResponse({ error: "Not found", path: url.pathname }, 404);
    } catch (err) {
      if (err instanceof RenderKitError) {
        return jsonResponse({ error: err.toJSON() }, err.httpStatus);
      }
      return jsonResponse(
        { error: { code: "INTERNAL_ERROR", message: err instanceof Error ? err.message : "Unexpected error" } },
        500
      );
    }
  },

  async queue(batch: MessageBatch<QueueJobMessage>, env: Env): Promise<void> {
    const orch = new JobOrchestrator(env);
    for (const msg of batch.messages) {
      try {
        await orch.dispatchToInstabox(msg.body.jobId);
        msg.ack();
      } catch (err) {
        console.error("Queue dispatch error:", msg.body.jobId, err);
        msg.retry();
      }
    }
  }
};
