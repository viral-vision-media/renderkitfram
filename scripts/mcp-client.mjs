#!/usr/bin/env node
// Minimal MCP (Streamable HTTP) client for scripts and acceptance tests.
// Usage: import { mcp } from "./mcp-client.mjs"; const c = mcp(url, token);
import { readFileSync } from "node:fs";

export function mcp(baseUrl, token, { timeoutMs = 60_000 } = {}) {
  const url = `${baseUrl.replace(/\/+$/, "")}/mcp`;
  let rpcId = 0;
  async function rpc(method, params, { timeout = timeoutMs, headers = {} } = {}) {
    const id = ++rpcId;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeout);
    try {
      const res = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream", Authorization: `Bearer ${token}`, ...(token ? {} : {}), ...headers },
        body: JSON.stringify({ jsonrpc: "2.0", id, method, ...(params !== undefined ? { params } : {}) }),
        signal: controller.signal
      });
      const text = await res.text();
      let json = null;
      try { json = text ? JSON.parse(text) : null; } catch { json = { raw: text }; }
      return { status: res.status, headers: Object.fromEntries(res.headers.entries()), json, raw: text };
    } finally {
      clearTimeout(timer);
    }
  }
  async function call(name, args = {}, opts) {
    const r = await rpc("tools/call", { name, arguments: args }, opts);
    const result = r.json?.result;
    if (!result) return { ok: false, httpStatus: r.status, error: r.json?.error || r.raw, raw: r.raw };
    let structured = result.structuredContent;
    if (!structured) { try { structured = JSON.parse(result.content?.[0]?.text ?? "null"); } catch { structured = null; } }
    return { ok: !result.isError && !(structured && structured.error), isError: Boolean(result.isError), data: structured, text: result.content?.[0]?.text, httpStatus: r.status };
  }
  async function initialize(protocolVersion = "2025-06-18") {
    const r = await rpc("initialize", { protocolVersion, capabilities: {}, clientInfo: { name: "renderkitfram-scripts", version: "3.0.0" } });
    // notifications/initialized → 202, no body
    await rpc("notifications/initialized", undefined);
    return r;
  }
  async function listTools() { const r = await rpc("tools/list"); return r.json?.result?.tools ?? []; }
  return { rpc, call, initialize, listTools, url };
}

export function adminToken() {
  const key = process.env.RKF_ADMIN_TOKEN;
  if (key) return key;
  for (const p of [".local-admin-key", "../.local-admin-key", "../../.local-admin-key"]) {
    try { return readFileSync(p, "utf8").trim(); } catch { /* keep looking */ }
  }
  throw new Error("No admin token: set RKF_ADMIN_TOKEN or create .local-admin-key");
}
