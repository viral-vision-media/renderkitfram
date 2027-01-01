import { RenderKitError, redactSecrets } from "@renderkitfram/core";
import { SERVER_VERSION } from "./version.ts";
import type { ZodError } from "zod";
import { authenticate } from "./auth.ts";
import { ControlPlaneDb } from "./db.ts";
import { GitHubClient } from "./github.ts";
import { Scheduler, gatewayBaseUrl } from "./scheduler.ts";
import { TOOLS, type ToolContext } from "./tools.ts";
import type { Env } from "./types.ts";
import { zodToJsonSchema } from "./zod-json.ts";

export const SERVER_INFO = { name: "renderkitfram", version: SERVER_VERSION };
export const SUPPORTED_PROTOCOLS = ["2025-06-18", "2025-03-26", "2024-11-05"] as const;
const LATEST_PROTOCOL = SUPPORTED_PROTOCOLS[0];

const KEY_ISSUING_TOOLS = new Set(["admin_create_agent", "register_worker"]);
const INSTRUCTIONS = `renderkitfram is a zero-install, pure-generative cloud video production system operated through these tools.
Typical flow: list_capabilities → create_video (brief, durationSeconds, aspectRatios such as ["16:9","9:16","1:1","4:5"], optional scenes/script/narration) → poll get_job_status → get_video / get_artifacts (GitHub Release URLs) → publish_video for the public gallery.
Standards: strict CFR at 60 FPS (other allowed rates 24/25/30/50 only when requested explicitly), 48 kHz stereo AAC, exact frame count D×60 verified by FFprobe, EBU R128 loudness. Nothing is simulated: a job only reports COMPLETED after a real Chromium render + FFmpeg encode passed QC on a production worker.
Direction (v3.5): call get_playbook before planning a film from a bare brief — craft principles, 8 formats with a scene-by-scene structure, hook formulas, platform rules, pacing, sound design and mistakes to avoid, all mapped to this engine's scene kinds, 28 BGM moods and 244 SFX kinds (section: principles | formats | hooks | platforms | pacing | sound | kindGuide | mistakes). Scene kinds include hyperdimensional (true 4D geometry: tesseract, 24-cell, 120-cell, hypersphere), fractal_3d (raymarched Mandelbulb, quaternion Julia, Menger), kinetic_captions, extrude_text, marquee_wall, logo_sting, split_flap_board, hud_scifi, shape_choreography and orbit_system; every SFX cue accepts design { pitchSemitones, drive, reverb, tailSeconds, reverse, lowCutHz, brightnessDb, intensity, keepDuration, width, punch, space, distortion }.`;

interface JsonRpcRequest { jsonrpc?: string; id?: unknown; method?: string; params?: Record<string, unknown> }
interface JsonRpcResponse { jsonrpc: "2.0"; id: unknown; result?: unknown; error?: { code: number; message: string; data?: unknown } }

export function toolDefinitions() {
  return TOOLS.map((t) => ({ name: t.name, description: t.description, inputSchema: zodToJsonSchema(t.inputSchema), annotations: { readOnlyHint: Boolean(t.readOnly), destructiveHint: t.name === "delete_release" || t.name.startsWith("revoke") } }));
}

/** Everything a request-handling path needs; built once per HTTP request. */
export function buildContext(env: Env): { db: ControlPlaneDb; github: GitHubClient; scheduler: Scheduler } {
  const db = new ControlPlaneDb(env.DB);
  const github = new GitHubClient(env.GITHUB_TOKEN || "", env.GITHUB_OWNER || "viral-vision-media", env.GITHUB_REPO || "renderkitfram");
  const scheduler = new Scheduler(env, db, github, (m) => console.log(m));
  return { db, github, scheduler };
}

/**
 * MCP Streamable HTTP transport (one JSON-RPC message per POST; replies as application/json).
 * Notifications/responses get `202 Accepted` with no body; sessions are tolerantly stateless:
 * an unknown Mcp-Session-Id is accepted and answered with a fresh one, so any isolate can serve any client.
 */
export async function handleMcp(request: Request, env: Env): Promise<Response> {
  if (request.method === "GET") return new Response("Server-initiated SSE streams are not supported; POST JSON-RPC messages instead.", { status: 405, headers: { Allow: "POST, DELETE" } });
  if (request.method === "DELETE") return new Response(null, { status: 200, headers: headers(request, LATEST_PROTOCOL) });
  if (request.method !== "POST") return new Response(null, { status: 405, headers: { Allow: "POST, DELETE" } });
  const { db, github, scheduler } = buildContext(env);
  let auth;
  try { auth = await authenticate(request, db, env); } catch (e) { return errorResponse(e); }
  const text = await request.text();
  if (!text.trim()) return jsonRpcError(null, -32700, "Parse error: empty body", request);
  let msg: JsonRpcRequest;
  try { msg = JSON.parse(text) as JsonRpcRequest; } catch { return jsonRpcError(null, -32700, "Parse error: invalid JSON", request); }
  if (!msg || typeof msg !== "object" || Array.isArray(msg)) return jsonRpcError(null, -32600, "Invalid Request", request);
  const isNotification = msg.id === undefined || msg.id === null;
  const respond = (result: unknown) => (isNotification ? new Response(null, { status: 202, headers: headers(request, LATEST_PROTOCOL) }) : new Response(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result } satisfies JsonRpcResponse), { headers: headers(request, LATEST_PROTOCOL) }));
  switch (msg.method) {
    case "initialize": {
      const requested = String((msg.params as Record<string, unknown>)?.protocolVersion || LATEST_PROTOCOL);
      const protocol = (SUPPORTED_PROTOCOLS as readonly string[]).includes(requested) ? requested : LATEST_PROTOCOL;
      const result = { protocolVersion: protocol, capabilities: { tools: { listChanged: false }, logging: {} }, serverInfo: SERVER_INFO, instructions: INSTRUCTIONS };
      return new Response(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result } satisfies JsonRpcResponse), { headers: headers(request, protocol) });
    }
    case "ping": return respond({});
    case "tools/list": return respond({ tools: toolDefinitions() });
    case "tools/call": {
      const params = (msg.params || {}) as { name?: string; arguments?: Record<string, unknown> };
      const tool = TOOLS.find((t) => t.name === params.name);
      if (!tool) return respond({ content: [{ type: "text", text: `Unknown tool "${params.name}". Call tools/list.` }], isError: true });
      const ctx: ToolContext = { env, db, github, scheduler, auth, requestId: crypto.randomUUID() };
      try {
        const args = (tool.inputSchema as unknown as { safeParse: (v: unknown) => { success: boolean; data?: unknown; error?: ZodError } }).safeParse(params.arguments || {});
        if (!args.success) {
          const issues = (args.error?.issues || []).map((i) => `${i.path.join(".") || "input"}: ${i.message}`).join("; ");
          return respond({ content: [{ type: "text", text: `Invalid arguments for ${params.name}: ${issues}` }], isError: true });
        }
        const result = await tool.handler(args.data as Record<string, unknown>, ctx);
        // Key-issuing admin tools must hand the new key to its owner exactly once; everything else is scrubbed
        // in BOTH representations (a worker traceback or an Instabox answer must never carry a live secret).
        const safe = KEY_ISSUING_TOOLS.has(tool.name) ? result : redactSecrets(result);
        return respond({ content: [{ type: "text", text: JSON.stringify(safe, null, 2) }], structuredContent: safe as Record<string, unknown>, isError: false });
      } catch (err) {
        const e = err instanceof RenderKitError ? err : new RenderKitError("INTERNAL_ERROR", "Tool execution failed on the gateway.", { retryable: true, cause: err });
        if (!(err instanceof RenderKitError)) console.error("tool error", params.name, err instanceof Error ? err.message : String(err));
        return respond({ content: [{ type: "text", text: JSON.stringify({ error: e.toErrorDetails() }, null, 2) }], structuredContent: { error: e.toErrorDetails() }, isError: true });
      }
    }
    case "resources/list": return respond({ resources: [] });
    case "resources/templates/list": return respond({ resourceTemplates: [] });
    case "prompts/list": return respond({ prompts: [] });
    default:
      if (typeof msg.method === "string" && msg.method.startsWith("notifications/")) return new Response(null, { status: 202, headers: headers(request, LATEST_PROTOCOL) });
      return isNotification ? new Response(null, { status: 202 }) : new Response(JSON.stringify({ jsonrpc: "2.0", id: msg.id, error: { code: -32601, message: `Method not found: ${msg.method}` } } satisfies JsonRpcResponse), { status: 400, headers: headers(request, LATEST_PROTOCOL) });
  }
}

function headers(request: Request, protocol: string): Record<string, string> {
  const session = request.headers.get("Mcp-Session-Id") || crypto.randomUUID();
  return { "Content-Type": "application/json", "Mcp-Session-Id": session, "MCP-Protocol-Version": protocol, "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" };
}
function jsonRpcError(id: unknown, code: number, message: string, request: Request): Response {
  return new Response(JSON.stringify({ jsonrpc: "2.0", id, error: { code, message } }), { status: 400, headers: headers(request, LATEST_PROTOCOL) });
}
function errorResponse(err: unknown): Response {
  const e = err instanceof RenderKitError ? err : new RenderKitError("INTERNAL_ERROR", "Gateway error.", { retryable: true });
  return new Response(JSON.stringify({ error: e.toErrorDetails() }), { status: e.httpStatus, headers: { "Content-Type": "application/json", "X-Content-Type-Options": "nosniff", "Cache-Control": "no-store" } });
}

export { gatewayBaseUrl, errorResponse };
