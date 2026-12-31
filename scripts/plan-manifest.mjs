#!/usr/bin/env node
/**
 * Plan a film from a creative brief — the same JSON you would send to the `create_video` / `submit_video_job`
 * MCP tools — into a ProductionManifest that the engine CLI renders locally:
 *
 *   node scripts/plan-manifest.mjs showcase/renderkitfram-3min.brief.json /tmp/film/manifest.json
 *   PYTHONPATH=engines python3 -m renderkitfram_engine.cli render --manifest /tmp/film/manifest.json --out /tmp/film/out
 *
 * The planner is TypeScript (packages/core), so it runs through vite-node, which ships with vitest — no bundling.
 */
import { existsSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const store = join(root, "node_modules", ".pnpm");
const entry = existsSync(store)
  ? readdirSync(store).filter((d) => d.startsWith("vite-node@")).map((d) => join(store, d, "node_modules", "vite-node", "vite-node.mjs")).find((p) => existsSync(p))
  : null;
if (!entry) {
  console.error("vite-node is not installed: run `pnpm install` first (it ships with vitest).");
  process.exit(1);
}
const [brief, out, projectId] = process.argv.slice(2);
if (!brief || !out) {
  console.error("usage: node scripts/plan-manifest.mjs <brief.json> <manifest.json> [projectId]");
  process.exit(1);
}
const result = spawnSync(process.execPath, [entry, join(root, "scripts", "plan-manifest.mts"), brief, out, projectId || ""], { cwd: root, stdio: "inherit" });
process.exit(result.status ?? 1);
