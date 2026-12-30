#!/usr/bin/env node
// Live verification of the deployed renderkitfram gateway — no secrets are ever printed.
//   RKF_ADMIN_TOKEN=<admin key> node scripts/verify-deployment.mjs   (full check)
//   node scripts/verify-deployment.mjs                              (anonymous checks only)
import { mcp } from "./mcp-client.mjs";

const BASE = (process.env.RENDERKITFRAM_GATEWAY_URL || "https://renderkitfram-gateway.renderkitfram.workers.dev").replace(/\/+$/, "");
const ADMIN = process.env.RKF_ADMIN_TOKEN || "";
const results = [];
const check = (name, ok, detail) => { results.push({ name, ok }); console.log(`${ok ? "PASS" : "FAIL"} ${name}${detail ? " — " + (typeof detail === "string" ? detail : JSON.stringify(detail)) : ""}`); };

const root = await fetch(`${BASE}/`).then((r) => r.json()).catch(() => null);
check("GET /", Boolean(root?.name === "renderkitfram"), { version: root?.version, mcp: root?.mcp?.endpoint });
const health = await fetch(`${BASE}/health`).then((r) => r.json()).catch(() => null);
check("GET /health", health?.ok === true, { executorMode: health?.executorMode, standards: health?.standards });

const anon = mcp(BASE, "");
const anonList = await anon.rpc("tools/list");
check("unauthenticated tools/list rejected", anonList.status === 401, { status: anonList.status, code: anonList.json?.error?.code });
const badSession = await mcp(BASE, ADMIN).rpc("ping", undefined, { headers: { "Mcp-Session-Id": "unknown-session" } });
check("unknown session tolerated", badSession.status === 200, { status: badSession.status });
const get = await fetch(`${BASE}/mcp`, { method: "GET" }).catch(() => null);
check("GET /mcp → 405 (no server-initiated streams)", get?.status === 405, { status: get?.status });

if (!ADMIN) {
  console.log("\nSet RKF_ADMIN_TOKEN for the authenticated checks (initialize, tools/list, health_check).");
} else {
  const c = mcp(BASE, ADMIN);
  const init = await c.initialize();
  check("MCP initialize", init.status === 200 && ["2025-06-18", "2025-03-26", "2024-11-05"].includes(init.json?.result?.protocolVersion), { protocol: init.json?.result?.protocolVersion, server: init.json?.result?.serverInfo });
  const tools = await c.listTools();
  check("tools/list", tools.length >= 35, { count: tools.length });
  const hc = await c.call("health_check");
  check("health_check", hc.ok, { instabox: hc.data?.instabox ? { configured: hc.data.instabox.configured, blocked: hc.data.instabox.blocked, cardRequired: hc.data.instabox.cardRequired, planLimit: hc.data.instabox.planLimit } : null, storage: hc.data?.storage, workers: hc.data?.workers });
  const caps = await c.call("list_capabilities");
  check("list_capabilities", caps.ok && caps.data.scenes.length === 19 && caps.data.visualSystems.length === 9, { scenes: caps.data?.scenes?.length, visualSystems: caps.data?.visualSystems?.length });
  const unknown = await c.call("definitely_not_a_tool");
  check("unknown tool → isError", unknown.isError === true, {});
  const invalid = await c.call("create_video", { title: "x", brief: "too short" });
  check("invalid input → isError with validation message", invalid.isError === true && /Invalid arguments/.test(invalid.text || ""), {});
  const workers = await c.call("list_workers");
  check("list_workers", workers.ok, { workers: workers.data?.workers?.map((w) => `${w.workerId}:${w.state}`) });
  const releases = await c.call("list_releases", { live: true, limit: 5 });
  check("list_releases (live GitHub)", releases.ok, { count: releases.data?.releases?.length, tags: releases.data?.releases?.map((r) => r.tag) });
}

const failed = results.filter((r) => !r.ok).length;
console.log(`\n${results.length - failed}/${results.length} checks passed against ${BASE}`);
process.exit(failed ? 1 : 0);
