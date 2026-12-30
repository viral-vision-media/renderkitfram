#!/usr/bin/env node
// Live verification of the deployed renderkitfram gateway — no secrets are ever printed.
//   RKF_ADMIN_TOKEN=<admin key> node scripts/verify-deployment.mjs   (full check)
//   node scripts/verify-deployment.mjs                              (anonymous checks only)
import { mcp } from "./mcp-client.mjs";

const BASE = (process.env.RENDERKITFRAM_GATEWAY_URL || "https://renderkitfram-gateway.renderkitfram.workers.dev").replace(/\/+$/, "");
const ADMIN = process.env.RKF_ADMIN_TOKEN || "";
const results = [];
const check = (name, ok, detail, raw) => { results.push({ name, ok }); console.log(`${ok ? "PASS" : "FAIL"} ${name}${detail ? " — " + (typeof detail === "string" ? detail : JSON.stringify(detail)) : ""}${!ok && raw ? " — " + String(raw).slice(0, 300) : ""}`); };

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
  check("tools/list", tools.length >= 54, { count: tools.length }, tools.length < 54 ? "" : "");
  const hc = await c.call("health_check");
  check("health_check", hc.ok, { instabox: hc.data?.instabox ? { configured: hc.data.instabox.configured, blocked: hc.data.instabox.blocked, cardRequired: hc.data.instabox.cardRequired, planLimit: hc.data.instabox.planLimit } : null, storage: hc.data?.storage, workers: hc.data?.workers });
  const caps = await c.call("list_capabilities");
  check("list_capabilities", caps.ok && caps.data.scenes.length >= 60 && caps.data.visualSystems.length === 9, { scenes: caps.data?.scenes?.length, visualSystems: caps.data?.visualSystems?.length });
  const kinds = await c.call("list_scene_kinds", { kind: "shader_scene" });
  check("list_scene_kinds (v3 docs)", kinds.ok && kinds.data?.kind === "shader_scene", { kind: kinds.data?.kind, params: kinds.data?.params?.length, libs: kinds.data?.libs }, kinds.error || kinds.text);
  const inst = await c.call("list_instruments");
  check("list_instruments / list_sfx_kinds / list_voices", inst.ok && inst.data.instruments.length >= 41, { instruments: inst.data?.instruments?.length }, inst.error || inst.text);
  const sfxk = await c.call("list_sfx_kinds");
  check("list_sfx_kinds (designed library)", sfxk.ok && sfxk.data.kinds.length >= 64 && Boolean(sfxk.data.design), { kinds: sfxk.data?.kinds?.length, designParams: Object.keys(sfxk.data?.design || {}).length });
  const voices = await c.call("list_voices");
  check("list_voices (Kokoro)", voices.ok && voices.data.voices.length >= 54, { voices: voices.data?.voices?.length, styles: voices.data?.styles?.length }, voices.error || voices.text);
  const schema = await c.call("get_manifest_schema");
  check("get_manifest_schema", schema.ok && schema.data?.schema?.properties?.scenes !== undefined, { scenes: schema.data?.schema?.properties?.scenes !== undefined }, schema.error || schema.text);
  const qs = await c.call("get_queue_stats");
  check("get_queue_stats", qs.ok && Boolean(qs.data.jobsByStatus) && typeof qs.data.throughput === "object", { jobsByStatus: qs.data?.jobsByStatus }, qs.error || qs.text);
  const endpoints = await c.call("instabox_list_endpoints");
  check("instabox_list_endpoints (registry)", endpoints.ok && Array.isArray(endpoints.data.endpoints) && endpoints.data.endpoints.length >= 20, { endpoints: endpoints.data?.endpoints?.length }, endpoints.error || endpoints.text);
  const unknown = await c.call("definitely_not_a_tool");
  check("unknown tool → isError", unknown.isError === true, {});
  const invalid = await c.call("create_video", { title: "x", brief: "too short" });
  check("invalid input → isError with validation message", invalid.isError === true && /Invalid arguments/.test(invalid.text || ""), {});
  const workers = await c.call("list_workers");
  check("list_workers", workers.ok, { workers: workers.data?.workers?.map((w) => `${w.workerId}:${w.state}`) });
  const jobs = await c.call("list_jobs", { limit: 100, status: "COMPLETED" });
  const partsJob = (jobs.data?.jobs || []).find((j) => (j.artifacts || []).some((a) => /\/files\/job_[A-Za-z0-9]+\//.test(a.url || "")));
  const stream = partsJob ? partsJob.artifacts.find((a) => /\/files\/job_[A-Za-z0-9]+\//.test(a.url || "")) : null;
  let streamOk = false, streamDetail = {};
  if (stream) {
    const head = await fetch(stream.url, { method: "HEAD" });
    const mid = await fetch(stream.url, { headers: { Range: "bytes=1000-1999" } });
    const buf = mid.ok ? Buffer.from(await mid.arrayBuffer()) : Buffer.alloc(0);
    streamOk = head.status === 200 && Number(head.headers.get("content-length")) === stream.sizeBytes && mid.status === 206 && buf.length === 1000 && /bytes 1000-1999\//.test(mid.headers.get("content-range") || "");
    streamDetail = { jobId: partsJob.jobId, headStatus: head.status, contentLength: head.headers.get("content-length"), bytes: stream.sizeBytes, rangeStatus: mid.status, contentRange: mid.headers.get("content-range") };
  } else streamDetail = { note: "no published parts-stored job yet" };
  check("large film served as one file (HEAD + Range)", streamOk, streamDetail);
  const releases = await c.call("list_releases", { live: true, limit: 5 });
  check("list_releases (live GitHub)", releases.ok, { count: releases.data?.releases?.length, tags: releases.data?.releases?.map((r) => r.tag) });
}

const failed = results.filter((r) => !r.ok).length;
console.log(`\n${results.length - failed}/${results.length} checks passed against ${BASE}`);
process.exit(failed ? 1 : 0);
