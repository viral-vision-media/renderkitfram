import { afterEach, describe, expect, it, vi } from "vitest";
import {
  classifyInstaboxError, InstaboxClient, InstaboxKeyRing, InstaboxSandboxPool, instaboxKeyPrefix, looksLikeInstaboxKey, statusFromError, wakeShouldFallBackToResume,
  type InstaboxKeySource
} from "../../infrastructure/instabox/src/index.ts";
import registry from "../../infrastructure/instabox/endpoints.json";
import { RenderKitError, createProductionManifest, createVideoProjectSchema } from "../../core/src/index.ts";
import { openSecret, sealSecret, statusFromReport, summarizeKeys, type InstaboxKeyPublicView } from "../../apps/gateway/src/instabox-keys.ts";
import { allowedOrigins, corsHeaders } from "../../apps/gateway/src/admin-rest.ts";

const REVOKED = { error: { code: "revoked_key", message: "API key key_x was revoked; create an API key at https://dashboard.instabox.sh/api-keys", requestId: "req_1", retryable: false, docs_url: "https://instabox.sh/docs/errors#revoked-key" } };

function mockFetch(routes: Record<string, { status?: number; body: unknown; headers?: Record<string, string> } | ((url: string, init: RequestInit) => { status?: number; body: unknown })>) {
  const calls: Array<{ url: string; method: string; headers: Record<string, string>; body: unknown }> = [];
  vi.stubGlobal("fetch", async (url: string | URL | Request, init: RequestInit = {}) => {
    const u = new URL(url instanceof Request ? url.url : String(url));
    const key = `${init.method || "GET"} ${u.pathname}`;
    const route = Object.entries(routes).find(([k]) => k === key) || Object.entries(routes).find(([k]) => k.startsWith(`${init.method || "GET"} `) && k.split(" ")[1].replace(/:\w+/g, "x") === u.pathname.replace(/[0-9a-z]{6,}/g, "x"));
    calls.push({ url: u.toString(), method: String(init.method), headers: init.headers as Record<string, string>, body: init.body instanceof Uint8Array ? new TextDecoder().decode(init.body) : init.body });
    const r = typeof route?.[1] === "function" ? (route![1] as (url: string, init: RequestInit) => { status?: number; body: unknown })(u.toString(), init) : route?.[1];
    if (!r) return new Response(JSON.stringify({ error: { code: "not_found", message: `no route for ${key}` } }), { status: 404 });
    return new Response(JSON.stringify(r.body), { status: r.status ?? 200, headers: r.headers });
  });
  return calls;
}

describe("Instabox error contract → RenderKitError", () => {
  it("maps a revoked key to a non-retryable INSTABOX_KEY_INVALID that carries the key id and the dashboard action", () => {
    const e = classifyInstaboxError(401, "revoked_key", "API key key_x was revoked", "GET", "/v1/me", false, { keyId: "k1" });
    expect(e.code).toBe("INSTABOX_KEY_INVALID"); expect(e.retryable).toBe(false); expect(e.httpStatus).toBe(401);
    expect(e.details).toMatchObject({ apiCode: "revoked_key", keyId: "k1", credential: true });
    expect(String(e.details?.actionUrl)).toContain("api-keys");
  });
  it("maps the card gate, the 402 billing family, capacity and scope codes", () => {
    expect(classifyInstaboxError(403, "card_required", "card needed", "POST", "/v1/machines", false).code).toBe("INSTABOX_CARD_REQUIRED");
    for (const code of ["credit_exhausted", "spend_limit_reached", "subscription_required", "payment_method_required"]) expect(classifyInstaboxError(402, code, "x", "POST", "/v1/machines", false).code, code).toBe("INSTABOX_PAYMENT_REQUIRED");
    const cap = classifyInstaboxError(503, "no_capacity", "full", "POST", "/v1/machines", true, { retryAfterSeconds: 60 });
    expect(cap.code).toBe("INSTABOX_UNAVAILABLE"); expect(cap.retryable).toBe(true); expect(cap.details?.retryAfterSeconds).toBe(60);
    expect(classifyInstaboxError(429, "rate_limited", "slow down", "POST", "/v1/machines/start", false).code).toBe("INSTABOX_UNAVAILABLE");
    const scope = classifyInstaboxError(403, "missing_scope", "key needs machines:write", "POST", "/v1/machines", false, { requiredScopes: ["machines:write"] });
    expect(scope.code).toBe("INSTABOX_API_ERROR"); expect(scope.retryable).toBe(false); expect(scope.details?.requiredScopes).toEqual(["machines:write"]);
    expect(classifyInstaboxError(400, "unknown_field", "command is not a field", "POST", "/v1/machines/x/exec", false).code).toBe("INSTABOX_API_ERROR");
  });
  it("isRetryable: never retry a bad key or a billing block", async () => {
    const { retryPolicyFor } = await import("../../core/src/index.ts");
    expect(retryPolicyFor("INSTABOX_KEY_INVALID").retryable).toBe(false);
    expect(retryPolicyFor("INSTABOX_PAYMENT_REQUIRED").retryable).toBe(false);
    expect(retryPolicyFor("INSTABOX_UNAVAILABLE").retryable).toBe(true);
  });
});

describe("InstaboxClient against the current API contract", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("reports a revoked key precisely instead of 'unavailable'", async () => {
    mockFetch({ "GET /v1/me": { status: 401, body: REVOKED } });
    const client = new InstaboxClient({ apiKey: "ibk_" + "a".repeat(44), keyId: "k1", label: "test" });
    await expect(client.getMe()).rejects.toMatchObject({ code: "INSTABOX_KEY_INVALID", details: { apiCode: "revoked_key", requestId: "req_1" } });
    const h = await client.healthCheck();
    expect(h.ok).toBe(false); expect(h.authenticated).toBe(false); expect(h.errorCode).toBe("INSTABOX_KEY_INVALID"); expect(h.errorApiCode).toBe("revoked_key");
    expect(statusFromReport(h).status).toBe("invalid");
  });

  it("sends X-Confirm-Delete with the machine id (never 'true') plus an Idempotency-Key", async () => {
    const calls = mockFetch({ "DELETE /v1/machines/mach_1": { status: 202, body: { id: "op_1", state: "queued" } } });
    await new InstaboxClient({ apiKey: "ibk_" + "a".repeat(44) }).deleteMachine("mach_1");
    const h = calls[0].headers;
    expect(h["X-Confirm-Delete"]).toBe("mach_1"); expect(h["Idempotency-Key"]).toMatch(/^rkf-delete-/); expect(calls[0].method).toBe("DELETE");
  });

  it("starts a detached daemon with secrets in envs and no secret on the command line, kept out of the history", async () => {
    const calls = mockFetch({ "POST /v1/machines/m1/exec": { status: 200, body: { stdout: "PID=4242\n", stderr: "", exitCode: 0 } } });
    const res = await new InstaboxClient({ apiKey: "ibk_" + "a".repeat(44) }).execBackground("m1", "python3 -m renderkitfram_engine.cli worker --gateway https://gw", "/tmp/w.log", "/home", { RKF_WORKER_KEY: "rkf_worker_abc_SECRET" });
    expect(res.pid).toBe("4242");
    const body = JSON.parse(calls[0].body as string);
    expect(body.cmd).not.toContain("rkf_worker_abc_SECRET"); expect(body.envs.RKF_WORKER_KEY).toBe("rkf_worker_abc_SECRET"); expect(body.noHistory).toBe(true);
  });

  it("wakes an idle-paused machine through POST /wake and falls back to resume + operation wait when wake is not usable", async () => {
    const ok = mockFetch({ "POST /v1/machines/m1/wake": { status: 200, body: { id: "m1", name: "rkf-worker-1", state: "running" } } });
    expect((await new InstaboxClient({ apiKey: "ibk_" + "a".repeat(44) }).wakeMachine("m1")).state).toBe("running");
    expect(ok.some((c) => c.url.endsWith("/wake"))).toBe(true);

    const fallback = mockFetch({
      "POST /v1/machines/m1/wake": { status: 409, body: { error: { code: "operation_conflict", message: "manually suspended" } } },
      "POST /v1/machines/m1/resume": { status: 202, body: { id: "op_9", machineId: "m1", state: "queued" } },
      "GET /v1/operations/op_9": { status: 200, body: { id: "op_9", machineId: "m1", state: "succeeded", machine: { id: "m1", name: "rkf-worker-1", state: "running" } } }
    });
    expect((await new InstaboxClient({ apiKey: "ibk_" + "a".repeat(44) }).wakeMachine("m1")).state).toBe("running");
    expect(fallback.map((c) => new URL(c.url).pathname)).toEqual(["/v1/machines/m1/wake", "/v1/machines/m1/resume", "/v1/operations/op_9"]);
    expect(wakeShouldFallBackToResume(new RenderKitError("INSTABOX_UNAVAILABLE", "x", { details: { apiCode: "no_capacity" } }))).toBe(false);
    expect(wakeShouldFallBackToResume(new RenderKitError("INSTABOX_KEY_INVALID", "x"))).toBe(false);
  });

  it("adopts an unlabelled machine when the workspace has no pool sandbox (single-machine plans cannot create a second one)", async () => {
    const foreign = { id: "m_sleepy", name: "sleepy-maple-4385", state: "suspended", metadata: {} };
    mockFetch({ "GET /v1/machines": { body: { machines: [foreign] } }, "POST /v1/machines/m_sleepy/wake": { body: { ...foreign, state: "running" } } });
    const pool = new InstaboxSandboxPool(new InstaboxClient({ apiKey: "ibk_" + "a".repeat(44) }), 5);
    expect((await pool.ensureAvailableSandbox()).id).toBe("m_sleepy");
    // a labelled pool sandbox keeps precedence over foreign machines
    const calls = mockFetch({ "GET /v1/machines": { body: { machines: [foreign, { ...foreign, id: "m_rkf", name: "rkf-worker-1", state: "running" }] } } });
    expect((await new InstaboxSandboxPool(new InstaboxClient({ apiKey: "ibk_" + "a".repeat(44) }), 5).ensureAvailableSandbox()).id).toBe("m_rkf");
    expect(calls.map((c) => c.method)).toEqual(["GET"]);
  });

  it("creates machines with failFast and the org, and clamps activity leases to 30–3600 s", async () => {
    const calls = mockFetch({ "POST /v1/machines": { status: 202, body: { id: "op_1", machineId: "m1", state: "queued" } }, "PUT /v1/machines/m1/activity-leases/job_1": { status: 200, body: { leaseID: "job_1" } } });
    const client = new InstaboxClient({ apiKey: "ibk_" + "a".repeat(44), orgId: "org_9" });
    await client.createMachine({ name: "rkf-worker-1", templateId: "agent-browser", orgId: "org_9" });
    expect(JSON.parse(calls[0].body as string)).toEqual({ name: "rkf-worker-1", templateId: "agent-browser", orgId: "org_9", failFast: true });
    await client.putActivityLease("m1", "job_1", 99999);
    expect(JSON.parse(calls[1].body as string)).toEqual({ ttlSeconds: 3600 });
  });

  it("health check tolerates a missing scope on one route and reports it", async () => {
    mockFetch({
      "GET /v1/me": { body: { userId: 7, orgId: "org_1", cardRequired: false } },
      "GET /v1/orgs": { body: { orgs: [{ id: "org_1", name: "personal", tier: "free", cardRequired: false }] } },
      "GET /v1/machines": { status: 403, body: { error: { code: "missing_scope", message: "needs machines:read", requiredScopes: ["machines:read"] } } },
      "GET /v1/templates": { body: { templates: [{ id: "agent-browser", version: "1", os: "linux", creatable: true }] } },
      "GET /v1/usage": { body: { machines: 0, snapshots: 0, limits: { maxMachines: 1, maxSnapshots: 5, maxStoredGiB: 200 }, org: { tier: "free" } } }
    });
    const h = await new InstaboxClient({ apiKey: "ibk_" + "a".repeat(44) }).healthCheck();
    expect(h.ok).toBe(true); expect(h.authenticated).toBe(true); expect(h.orgId).toBe("org_1"); expect(h.limits?.maxMachines).toBe(1);
    expect(h.errors?.machines).toContain("missing_scope");
    expect(statusFromReport(h).status).toBe("ok");
  });

  it("surfaces the card gate as card_blocked with the dashboard URL", async () => {
    mockFetch({
      "GET /v1/me": { body: { userId: 7, cardRequired: true } },
      "GET /v1/orgs": { body: { orgs: [{ id: "org_1", name: "personal", tier: "free", cardRequired: true }] } },
      "GET /v1/machines": { body: { machines: [] } }, "GET /v1/templates": { body: { templates: [] } },
      "GET /v1/usage": { body: { machines: 0, limits: { maxMachines: 1, maxSnapshots: 5, maxStoredGiB: 200 } } }
    });
    const h = await new InstaboxClient({ apiKey: "ibk_" + "a".repeat(44) }).healthCheck();
    expect(h.cardRequired).toBe(true); expect(statusFromReport(h).status).toBe("card_blocked"); expect(h.message).toContain("dashboard.instabox.sh/card");
  });
});

// ---- key ring -------------------------------------------------------------------------------

function source(partial: Partial<InstaboxKeySource> & { keyId: string }): InstaboxKeySource {
  return { label: partial.keyId, apiKey: "ibk_" + partial.keyId.padEnd(44, "x").slice(0, 44), priority: 0, enabled: true, status: "pending", ...partial } as InstaboxKeySource;
}
const fresh = () => new Date().toISOString();

describe("InstaboxKeyRing selection", () => {
  it("orders healthy keys first, puts card-blocked keys last for provisioning and never returns invalid or payment-blocked keys", async () => {
    const ring = new InstaboxKeyRing(async () => [
      source({ keyId: "card", status: "card_blocked", lastCheckedAt: fresh() }),
      source({ keyId: "revoked", status: "invalid", lastCheckedAt: fresh() }),
      source({ keyId: "broke", status: "payment_blocked", lastCheckedAt: fresh() }),
      source({ keyId: "healthy", status: "ok", lastCheckedAt: fresh() }),
      source({ keyId: "unknown", status: "pending" })
    ]);
    expect((await ring.candidates({ purpose: "create" })).map((c) => c.source.keyId)).toEqual(["healthy", "unknown", "card"]);
    expect((await ring.candidates({ purpose: "any" })).map((c) => c.source.keyId)).toEqual(["healthy", "card", "unknown"]);
  });
  it("never gives a card-blocked key the first try for provisioning, whatever its priority (no 403 on every job)", async () => {
    const ring = new InstaboxKeyRing(async () => [
      source({ keyId: "card", status: "card_blocked", priority: 9, lastCheckedAt: fresh() }),
      source({ keyId: "healthy", status: "ok", priority: 0, lastCheckedAt: fresh() })
    ]);
    expect((await ring.candidates({ purpose: "create" })).map((c) => c.source.keyId)).toEqual(["healthy", "card"]);
    expect((await ring.candidates({ purpose: "any" })).map((c) => c.source.keyId)).toEqual(["card", "healthy"]); // for existing machines the admin's priority stands
    const seen: string[] = [];
    await ring.withFallback({ purpose: "create" }, async (c) => { seen.push(c.source.keyId); return "machine"; });
    expect(seen).toEqual(["healthy"]);
  });
  it("v3.2 capacity awareness: for provisioning a workspace with free machine slots and no busy sandbox goes before a full or busy one", async () => {
    const mk = (keyId: string, extra: Partial<InstaboxKeySource>) => source({ keyId, status: "ok", lastCheckedAt: fresh(), limits: { maxMachines: 2, maxSnapshots: 0, maxStoredGiB: 0 }, ...extra });
    const ring = new InstaboxKeyRing(async () => [
      mk("full", { machineCount: 2, priority: 5 }),
      mk("busy", { machineCount: 1, busyJobs: 1, priority: 5 }),
      mk("free", { machineCount: 0, priority: 0 })
    ]);
    expect((await ring.candidates({ purpose: "create" })).map((c) => c.source.keyId)).toEqual(["free", "busy", "full"]);
    expect((await ring.candidates({ purpose: "any" })).map((c) => c.source.keyId).slice().sort()).toEqual(["busy", "free", "full"]);
    expect((await ring.candidates({ purpose: "any" })).map((c) => c.source.keyId).slice(0, 2).sort()).toEqual(["busy", "full"]); // lifecycle calls follow the admin's priority, capacity is irrelevant there
  });
  it("gives a stale hard status a second chance after the TTL but not within it", async () => {
    let now = 1_000_000;
    const stale = new Date(now - 11 * 60_000).toISOString();
    const ring = new InstaboxKeyRing(async () => [source({ keyId: "revoked", status: "invalid", lastCheckedAt: stale }), source({ keyId: "new", status: "invalid", lastCheckedAt: new Date(now).toISOString() })], undefined, { now: () => now });
    expect((await ring.candidates()).map((c) => c.source.keyId)).toEqual(["revoked"]);
  });
  it("drives a machine with the key that provisioned it, and unknown machines with any key", async () => {
    const ring = new InstaboxKeyRing(async () => [
      source({ keyId: "a", status: "ok", machineIds: ["mach_a"], lastCheckedAt: fresh() }),
      source({ keyId: "b", status: "ok", machineIds: ["mach_b"], lastCheckedAt: fresh() }),
      source({ keyId: "c", status: "ok", lastCheckedAt: fresh() })
    ]);
    expect((await ring.candidatesForMachine("mach_b")).map((c) => c.source.keyId)).toEqual(["b"]);
    expect((await ring.candidatesForMachine("mach_zzz")).map((c) => c.source.keyId)).toEqual(["a", "b", "c"]);
  });
  it("records hard failures durably, cools transient ones locally and keeps a healthy key's status", async () => {
    const results: Array<[string, string]> = [];
    let now = 1_000_000;
    const keys = [source({ keyId: "a", status: "ok", lastCheckedAt: fresh() }), source({ keyId: "b", status: "ok", lastCheckedAt: fresh() })];
    const ring = new InstaboxKeyRing(async () => keys, (s, o) => { results.push([s.keyId, o.ok ? "ok" : o.status]); }, { now: () => now, transientCooldownMs: 60_000 });
    await ring.noteError(keys[0], new RenderKitError("INSTABOX_KEY_INVALID", "revoked", { details: { apiCode: "revoked_key" } }));
    await ring.noteError(keys[1], new RenderKitError("INSTABOX_UNAVAILABLE", "no capacity", { retryable: true }));
    expect(results).toEqual([["a", "invalid"], ["b", "unavailable"]]);
    // b is cooled down locally: for "create" it drops behind a healthy key, but it is not reported as broken durably
    expect((await ring.candidates({ purpose: "create" })).map((c) => c.source.keyId)).toEqual(["a", "b"]);
    now += 61_000;
    await ring.noteOk(keys[1], { orgId: "org_b" });
    expect(results.at(-1)).toEqual(["b", "ok"]);
  });
  it("withFallback tries the next key after a revoked one and succeeds on a healthy key", async () => {
    const keys = [source({ keyId: "revoked", status: "ok", priority: 5, lastCheckedAt: fresh() }), source({ keyId: "healthy", status: "ok", lastCheckedAt: fresh() })]; // higher priority = tried first
    const ring = new InstaboxKeyRing(async () => keys, undefined, {});
    const seen: string[] = [];
    const out = await ring.withFallback({ purpose: "create" }, async (c) => { seen.push(c.source.keyId); if (c.source.keyId === "revoked") throw classifyInstaboxError(401, "revoked_key", "revoked", "POST", "/v1/machines", false); return "machine"; });
    expect(out).toEqual({ result: "machine", candidate: expect.objectContaining({ source: expect.objectContaining({ keyId: "healthy" }) }) });
    expect(seen).toEqual(["revoked", "healthy"]);
    expect(keys[0].status).toBe("ok"); // durable status changes only through onResult (not wired here)
  });
  it("withFallback returns the last error when every key fails and a NO_EXECUTOR when nothing is configured", async () => {
    const ring = new InstaboxKeyRing(async () => [source({ keyId: "card", status: "card_blocked", lastCheckedAt: fresh() })]);
    const out = await ring.withFallback({ purpose: "create" }, async () => { throw classifyInstaboxError(403, "card_required", "card", "POST", "/v1/machines", false); });
    expect("error" in out && out.error.code).toBe("INSTABOX_CARD_REQUIRED");
    const empty = new InstaboxKeyRing(async () => []);
    const none = await empty.withFallback({ purpose: "create" }, async () => "x");
    expect("error" in none && none.error.code).toBe("NO_EXECUTOR");
  });
  it("recognises key shapes and masks them for display", () => {
    expect(looksLikeInstaboxKey("ibk_" + "a".repeat(44))).toBe(true);
    expect(looksLikeInstaboxKey("github_pat_abc")).toBe(false);
    expect(instaboxKeyPrefix("ibk_" + "q7z".repeat(16))).toMatch(/^ibk_q7zq…q7z$/);
    expect(instaboxKeyPrefix("ibk_short")).toBe("ibk_…");
  });
});

// ---- gateway store: encryption at rest + summaries --------------------------------------------

function view(p: Partial<InstaboxKeyPublicView> & { keyId: string }): InstaboxKeyPublicView {
  return { label: p.keyId, keyPrefix: "ibk_xxx…abc", orgId: null, orgs: [], tier: "free", cardRequired: null, maxMachines: 1, machineCount: 0, runningCount: 0, status: "pending", statusMessage: null, enabled: true, priority: 0, lastError: null, lastCheckedAt: null, lastUsedAt: null, failCount: 0, createdAt: "", updatedAt: "", source: "gallery", ...p };
}

describe("gateway Instabox key store", () => {
  it("seals keys with AES-GCM bound to the key id (another row cannot reuse the ciphertext)", async () => {
    const ikm = await crypto.subtle.importKey("raw", new TextEncoder().encode("worker-callback-secret"), "HKDF", false, ["deriveKey"]);
    const key = await crypto.subtle.deriveKey({ name: "HKDF", hash: "SHA-256", salt: new TextEncoder().encode("renderkitfram/instabox-keyring"), info: new TextEncoder().encode("aes-256-gcm/v1") }, ikm, { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
    const secret = "ibk_" + "z".repeat(44);
    const sealed = await sealSecret(secret, "key_1", key);
    expect(sealed).not.toContain(secret); expect(sealed).toMatch(/^[A-Za-z0-9+/=]+\.[A-Za-z0-9+/=]+$/);
    expect(await openSecret(sealed, "key_1", key)).toBe(secret);
    await expect(openSecret(sealed, "key_2", key)).rejects.toMatchObject({ code: "STORAGE_ERROR" });
    const other = await crypto.subtle.deriveKey({ name: "HKDF", hash: "SHA-256", salt: new TextEncoder().encode("renderkitfram/instabox-keyring"), info: new TextEncoder().encode("aes-256-gcm/v1") },
      await crypto.subtle.importKey("raw", new TextEncoder().encode("rotated-secret"), "HKDF", false, ["deriveKey"]), { name: "AES-GCM", length: 256 }, false, ["decrypt"]);
    await expect(openSecret(sealed, "key_1", other)).rejects.toMatchObject({ code: "STORAGE_ERROR" });
  });
  it("summarises keys the way health_check and the gallery panel report them", () => {
    const s = summarizeKeys([
      view({ keyId: "ok", status: "ok", machineCount: 2, runningCount: 1, maxMachines: 3 }),
      view({ keyId: "card", status: "card_blocked", maxMachines: 1 }),
      view({ keyId: "rev", status: "invalid", enabled: false }),
      view({ keyId: "pend", status: "pending" })
    ]);
    expect(s).toMatchObject({ total: 4, enabled: 3, ok: 1, cardBlocked: 1, invalid: 0, pending: 1, canCreate: 2, machineCount: 2, runningCount: 1, maxMachines: 5 });
    expect(s.cardRequired).toBeNull();
    expect(summarizeKeys([view({ keyId: "card", status: "card_blocked" })]).cardRequired).toBe(true);
  });
  it("turns probe reports into durable statuses", () => {
    const base = { ok: true, authenticated: true, apiUrl: "https://api.instabox.sh", machineCount: 0, runningCount: 0, limits: null, availableTemplates: [], message: "ok", checkedAt: new Date().toISOString() };
    expect(statusFromReport({ ...base, cardRequired: false }).status).toBe("ok");
    expect(statusFromReport({ ...base, cardRequired: true, machineCount: 1 }).status).toBe("card_blocked");
    expect(statusFromReport({ ...base, ok: false, authenticated: false, errorCode: "INSTABOX_KEY_INVALID", errorApiCode: "revoked_key", message: "revoked" })).toEqual({ status: "invalid", message: "revoked" });
    expect(statusFromReport({ ...base, ok: false, authenticated: false, errorCode: "INSTABOX_PAYMENT_REQUIRED", message: "credit" }).status).toBe("payment_blocked");
    expect(statusFromReport({ ...base, ok: false, authenticated: false, errorCode: "INSTABOX_UNAVAILABLE", message: "blip" }).status).toBe("error");
  });
  it("grants CORS only to the gallery and local development origins", () => {
    const env = { GALLERY_URL: "https://viral-vision-media.github.io/renderkitfram/", ADMIN_ORIGINS: "https://studio.example.com, bad" } as never;
    const allowed = allowedOrigins(env as never);
    expect(allowed).toContain("https://viral-vision-media.github.io"); expect(allowed).toContain("https://studio.example.com"); expect(allowed).toContain("http://localhost:4173");
    const gallery = new Request("https://gw.example/v1/admin/instabox-keys", { headers: { Origin: "https://viral-vision-media.github.io" } });
    expect(corsHeaders(gallery, env)?.["Access-Control-Allow-Origin"]).toBe("https://viral-vision-media.github.io");
    const evil = new Request("https://gw.example/v1/admin/instabox-keys", { headers: { Origin: "https://evil.example" } });
    expect(corsHeaders(evil, env)?.["Access-Control-Allow-Origin"]).toBeUndefined();
    expect(corsHeaders(new Request("https://gw.example/x"), env)).toBeNull();
  });
});

// ---- endpoint registry (the contract MCP agents follow) ----------------------------------------

describe("instabox endpoints registry", () => {
  it("documents the live exec/file/lease body fields and the wake route", () => {
    const byId = Object.fromEntries(registry.endpoints.map((e) => [e.id, e]));
    expect(byId["machines.exec"].body).toEqual(expect.arrayContaining(["cmd", "argv", "envs", "cwd", "timeoutSeconds"]));
    expect(byId["machines.exec"].body).not.toContain("command"); expect(byId["machines.exec"].body).not.toContain("env");
    expect(byId["machines.files.put"].contentType).toBe("application/octet-stream");
    expect(byId["machines.leases.put"].body).toEqual(["ttlSeconds"]);
    expect(byId["machines.wake"].path).toBe("/v1/machines/{id}/wake");
    expect(byId["machines.delete"].confirmDelete).toBe(true);
    expect(registry.endpoints.map((e) => e.id).length).toBe(new Set(registry.endpoints.map((e) => e.id)).size);
    expect(registry.endpoints.length).toBeGreaterThanOrEqual(40);
    expect(registry.endpoints.find((e) => e.id === "me")).toBeTruthy();
  });
  it("never registers session-only routes that an API key cannot call", () => {
    expect(registry.endpoints.some((e) => e.path.startsWith("/v1/keys") || e.path.includes("card-check") || e.path.includes("/billing"))).toBe(false);
  });
  it("statusFromError treats every soft failure as non-durable", () => {
    expect(statusFromError(new RenderKitError("INSTABOX_UNAVAILABLE", "x")).status).toBe("unavailable");
    expect(statusFromError(new RenderKitError("NO_EXECUTOR", "x")).status).toBe("error");
  });
});

// ---- gateway fixes from the review ----------------------------------------------------------------
import { batchJobSchema, createProductionManifest } from "../../core/src/index.ts";
import { publicInstaboxStatus } from "../../apps/gateway/src/scheduler.ts";

describe("gateway fixes", () => {
  it("explicit scene durations are laid out on the requested fps grid, not 60 FPS", () => {
    const m = createProductionManifest({ title: "T", brief: "b", durationSeconds: 10, aspectRatios: ["16:9"], fps: 24, scenes: [{ kind: "kinetic_title", title: "A", durationSeconds: 6 }, { kind: "kinetic_title", title: "B", durationSeconds: 4 }] }, "prj_1");
    expect(m.fps).toBe(24); expect(m.totalFrames).toBe(240);
    expect(m.scenes.map((s) => s.durationFrames)).toEqual([144, 96]);
    const m30 = createProductionManifest({ title: "T", brief: "b", durationSeconds: 4, aspectRatios: ["16:9"], fps: 30, scenes: [{ kind: "kinetic_title", title: "A", durationSeconds: 4 }] }, "prj_2");
    expect(m30.totalFrames).toBe(120); expect(m30.scenes[0].durationFrames).toBe(120);
  });
  it("batch job items expose the merged create_video schema to MCP clients", () => {
    const { zodToJsonSchema } = require_zod();
    const schema = zodToJsonSchema(batchJobSchema) as { properties?: Record<string, { items?: { properties?: Record<string, unknown> } }> };
    const item = schema.properties?.jobs?.items;
    expect(item?.properties?.title).toBeDefined(); expect(item?.properties?.durationSeconds).toBeDefined();
  });
  it("job error details never carry Instabox key identities", () => {
    const st = publicInstaboxStatus({ configured: true, blocked: true, cardRequired: true, message: "m", keys: [{ keyId: "rkf_ik_1" } as never, { keyId: "env" } as never], summary: { total: 2 } as never });
    expect((st as Record<string, unknown>).keys).toBeUndefined(); expect(st.summary).toEqual({ total: 2 });
  });
});
describe("bgm.progression: scale-degree roots and explicit chord stacks", () => {
  it("accepts both forms (the tool description's example) and passes them to the manifest", () => {
    const base = { title: "Chords", brief: "A brief about a chord progression.", durationSeconds: 2 } as const;
    const mixed = createVideoProjectSchema.parse({ ...base, bgm: { progression: [0, [0, 3, 7, 10], [-4, 0, 3, 7], 5] } });
    expect((mixed.bgm as { progression?: unknown }).progression).toEqual([0, [0, 3, 7, 10], [-4, 0, 3, 7], 5]);
    const m = createProductionManifest({ ...base, bgm: { progression: [[0, 3, 7, 10], [-4, 0, 3, 7]] } }, "proj_chords");
    expect(m.audio.bgm.progression).toEqual([[0, 3, 7, 10], [-4, 0, 3, 7]]);
  });
  it("rejects what the composer cannot voice: out-of-range semitones, strings, single-note stacks, more than 8 tones", () => {
    const base = { title: "Chords", brief: "A brief about a chord progression.", durationSeconds: 2 } as const;
    for (const progression of [[[0, 3, 7, 25]], [["0", 3, 7]], [[0]], [[0, 1, 2, 3, 4, 5, 6, 7, 8]], [[0, 3, 7, -13]], [26], [-13]]) {  // out of range, strings, single-note stacks, > 8 tones
      expect(createVideoProjectSchema.safeParse({ ...base, bgm: { progression } }).success).toBe(false);
    }
  });
});
function require_zod() { return { zodToJsonSchema: (s: never) => zodToJsonSchemaInner(s) }; }
import { zodToJsonSchema as zodToJsonSchemaInner } from "../../apps/gateway/src/zod-json.ts";
