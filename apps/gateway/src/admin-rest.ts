import { RenderKitError, redactSecrets } from "@renderkitfram/core";
import { adminOnly, authenticate } from "./auth.ts";
import { ControlPlaneDb } from "./db.ts";
import { GitHubClient } from "./github.ts";
import { errorResponse } from "./mcp-server.ts";
import { Scheduler } from "./scheduler.ts";
import { summarizeKeys } from "./instabox-keys.ts";
import type { Env } from "./types.ts";

/** Browser origins allowed to call the admin REST API and MCP from a page (the gallery admin panel). */
const LOCAL_DEV_ORIGINS = [
  "http://localhost:3000", "http://127.0.0.1:3000", "http://localhost:4173", "http://127.0.0.1:4173",
  "http://localhost:5173", "http://127.0.0.1:5173", "http://localhost:8000", "http://127.0.0.1:8000",
  "http://localhost:8080", "http://127.0.0.1:8080", "http://localhost:5500", "http://127.0.0.1:5500"
];
export const ADMIN_METHODS = "GET, POST, PATCH, DELETE, OPTIONS";

export function allowedOrigins(env: Env): string[] {
  const list = new Set<string>(LOCAL_DEV_ORIGINS);
  try { if (env.GALLERY_URL) list.add(new URL(env.GALLERY_URL).origin); } catch { /* invalid gallery URL */ }
  list.add("https://viral-vision-media.github.io");
  for (const raw of (env.ADMIN_ORIGINS || "").split(",")) {
    const o = raw.trim();
    if (!o) continue;
    try { list.add(new URL(o).origin); } catch { /* skip malformed */ }
  }
  return [...list];
}

/** CORS headers for this request, or null when the origin is not allowlisted. */
export function corsHeaders(request: Request, env: Env): Record<string, string> | null {
  const origin = request.headers.get("Origin");
  if (!origin) return null;
  return allowedOrigins(env).includes(origin)
    ? { "Access-Control-Allow-Origin": origin, "Access-Control-Allow-Methods": ADMIN_METHODS, "Access-Control-Allow-Headers": "Authorization, Content-Type, Mcp-Session-Id, MCP-Protocol-Version, Last-Event-ID", "Access-Control-Max-Age": "600", "Access-Control-Expose-Headers": "Mcp-Session-Id", Vary: "Origin" }
    : { Vary: "Origin" };
}

/** Preflight for admin routes and MCP. Unknown origins get no CORS grant (403). */
export function preflight(request: Request, env: Env): Response {
  const cors = corsHeaders(request, env);
  if (!cors || !cors["Access-Control-Allow-Origin"]) return new Response(JSON.stringify({ error: { code: "FORBIDDEN", message: "Origin not allowed." } }), { status: 403, headers: { "Content-Type": "application/json", "Vary": "Origin", "X-Content-Type-Options": "nosniff" } });
  return new Response(null, { status: 204, headers: cors });
}

export function withCors(request: Request, env: Env, res: Response): Response {
  const cors = corsHeaders(request, env);
  if (cors) for (const [k, v] of Object.entries(cors)) res.headers.set(k, v);
  return res;
}

function json(data: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(data), { status, headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff", ...headers } });
}

async function readBody(request: Request): Promise<Record<string, unknown>> {
  const length = Number(request.headers.get("Content-Length") || 0);
  if (length > 64 * 1024) throw new RenderKitError("VALIDATION_ERROR", "Request body too large.", { httpStatus: 413 });
  const text = await request.text();
  if (!text.trim()) return {};
  try {
    const parsed = JSON.parse(text) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("not an object");
    return parsed as Record<string, unknown>;
  } catch {
    throw new RenderKitError("VALIDATION_ERROR", "Body must be a JSON object.", { httpStatus: 400 });
  }
}

const bool = (v: unknown): boolean | undefined => (typeof v === "boolean" ? v : undefined);
const num = (v: unknown): number | undefined => (typeof v === "number" && Number.isFinite(v) ? v : typeof v === "string" && v.trim() && Number.isFinite(Number(v)) ? Number(v) : undefined);

/**
 * Admin REST for the gallery's "Instabox Keys" panel (the same store the MCP admin tools use).
 *   GET    /v1/admin/health               key summary + gateway health
 *   GET    /v1/admin/instabox-keys         list (masked) + summary
 *   POST   /v1/admin/instabox-keys         { label, apiKey, priority?, enabled? } → validate + store
 *   POST   /v1/admin/instabox-keys/check    re-validate every key now
 *   PATCH  /v1/admin/instabox-keys/{id}    { label?, enabled?, priority? }
 *   DELETE /v1/admin/instabox-keys/{id}
 */
export async function handleAdminRest(request: Request, env: Env, db: ControlPlaneDb, path: string): Promise<Response | null> {
  const keysMatch = path.match(/^\/v1\/admin\/instabox-keys(?:\/([A-Za-z0-9_-]+))?$/);
  if (path !== "/v1/admin/health" && !keysMatch) return null;
  try {
    if (request.method !== "GET") {
      const sec = request.headers.get("Sec-Fetch-Site");
      if (sec === "cross-site") {
        // The CORS allowlist already gates browsers; this only matters for simple (non-preflight) forms.
        if (!corsHeaders(request, env)?.["Access-Control-Allow-Origin"]) throw new RenderKitError("FORBIDDEN", "Origin not allowed.", { httpStatus: 403 });
      }
    }
    const auth = await authenticate(request, db, env);
    adminOnly(auth);
    const github = new GitHubClient(env.GITHUB_TOKEN || "", env.GITHUB_OWNER || "viral-vision-media", env.GITHUB_REPO || "renderkitfram");
    const scheduler = new Scheduler(env, db, github);
    const store = scheduler.keys;
    if (path === "/v1/admin/health") {
      if (request.method !== "GET") return json({ error: { code: "METHOD_NOT_ALLOWED", message: "Use GET." } }, 405);
      const status = await scheduler.instaboxStatus();
      return json({ ok: true, executorMode: (await db.getSetting("executor.mode")) || env.EXECUTOR_MODE || "auto", instabox: status, encryption: Boolean(env.INSTABOX_KEY_ENC_SECRET || env.WORKER_CALLBACK_SECRET || env.AGENT_TOKEN) });
    }
    const action = keysMatch![1];
    if (action === "check" && request.method === "POST") {
      await store.refreshStale({ force: true });
      const keys = await store.publicViews();
      return json({ checked: keys.length, keys, summary: summarizeKeys(keys) });
    }
    if (!action) {
      if (request.method === "GET") { await store.refreshStale().catch(() => 0); const keys = await store.publicViews(); return json({ keys, summary: summarizeKeys(keys) }); }
      if (request.method === "POST") {
        const body = await readBody(request);
        const { key, health, warning } = await store.add({ apiKey: String(body.apiKey || ""), label: String(body.label || ""), priority: num(body.priority), enabled: bool(body.enabled), createdBy: auth.agentId });
        return json({ added: true, key, warning, instabox: redactSecrets({ orgId: health.orgId, tier: health.orgTier, cardRequired: health.cardRequired ?? null, limits: health.limits, machines: health.machineCount, running: health.runningCount, templates: health.availableTemplates, message: health.message }) }, 201);
      }
      return json({ error: { code: "METHOD_NOT_ALLOWED", message: "Use GET or POST." } }, 405, { Allow: "GET, POST, OPTIONS" });
    }
    if (request.method === "PATCH") {
      const body = await readBody(request);
      const key = await store.update(action, { label: typeof body.label === "string" ? body.label : undefined, enabled: bool(body.enabled), priority: num(body.priority) });
      await db.audit(null, "instabox.key_updated", auth.agentId, `Instabox key ${key.keyId} updated`, { keyId: key.keyId });
      return json({ updated: true, key });
    }
    if (request.method === "DELETE") {
      await store.remove(action, auth.agentId);
      return json({ removed: true, keyId: action });
    }
    return json({ error: { code: "METHOD_NOT_ALLOWED", message: "Use PATCH, DELETE or OPTIONS." } }, 405, { Allow: "PATCH, DELETE, OPTIONS" });
  } catch (err) {
    const e = err instanceof RenderKitError ? err : new RenderKitError("INTERNAL_ERROR", "Admin API error.", { retryable: true, cause: err });
    if (!(err instanceof RenderKitError)) console.error("admin api error", path, err instanceof Error ? err.message : String(err));
    const res = errorResponse(e);
    // error bodies keep the same CORS grant so the panel can read the message
    return res;
  }
}
