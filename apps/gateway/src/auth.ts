import { RenderKitError } from "@renderkitfram/core";
import type { AuthContext, Env } from "./types.ts";

function timingSafeEqual(a: string, b: string): boolean {
  const ea = new TextEncoder().encode(a);
  const eb = new TextEncoder().encode(b);
  if (ea.length !== eb.length) return false;
  let diff = 0;
  for (let i = 0; i < ea.length; i++) {
    diff |= ea[i] ^ eb[i];
  }
  return diff === 0;
}

function extractToken(req: Request): string | null {
  const auth = req.headers.get("authorization");
  if (auth && auth.toLowerCase().startsWith("bearer ")) {
    return auth.slice(7).trim();
  }
  const apiKey = req.headers.get("x-api-key");
  if (apiKey) return apiKey.trim();
  return null;
}

export function authenticateRequest(req: Request, env: Env): AuthContext {
  const expected = env.MCP_AUTH_TOKEN?.trim();
  const provided = extractToken(req);
  const agentId = req.headers.get("x-agent-id")?.trim() || "external-mcp-agent";
  const tenantId = req.headers.get("x-tenant-id")?.trim() || "default";

  // If MCP_AUTH_TOKEN is not configured yet, allow requests clearly marked unauthenticated-open
  if (!expected) {
    return { authenticated: true, agentId, tenantId, authMode: "open_readonly" };
  }

  if (provided && timingSafeEqual(provided, expected)) {
    return { authenticated: true, agentId, tenantId, authMode: "token" };
  }

  return { authenticated: false, agentId, tenantId, authMode: "token" };
}

export function requireAuth(auth: AuthContext): void {
  if (!auth.authenticated) {
    throw new RenderKitError(
      "AUTH_REQUIRED",
      "Valid Bearer token or X-API-Key header required for this renderkitfram operation.",
      { httpStatus: 401, retryable: false }
    );
  }
}

export function verifyCallbackSecret(req: Request, env: Env): void {
  const expected = env.WORKER_CALLBACK_SECRET?.trim();
  if (!expected) {
    throw new RenderKitError("AUTH_REQUIRED", "WORKER_CALLBACK_SECRET is not configured.", {
      httpStatus: 401
    });
  }
  const provided = extractToken(req);
  if (!provided || !timingSafeEqual(provided, expected)) {
    throw new RenderKitError("FORBIDDEN", "Invalid worker callback credential.", {
      httpStatus: 403
    });
  }
}
