/**
 * Body of `scripts/plan-manifest.mjs` (run through vite-node so the TypeScript planner can be imported directly).
 * Validates a creative brief with the same zod schema the MCP gateway uses and writes a ProductionManifest.
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { createProductionManifest, createVideoProjectSchema } from "../core/src/index.ts";

const [briefPath, outPath, projectIdArg] = process.argv.slice(2);
const raw = JSON.parse(readFileSync(briefPath!, "utf8"));
const input = createVideoProjectSchema.parse(raw); // exactly what the gateway would accept
const projectId = projectIdArg || `film_${Date.now().toString(36)}`;
const manifest = createProductionManifest(input, projectId);
mkdirSync(dirname(outPath!), { recursive: true });
writeFileSync(outPath!, JSON.stringify(manifest, null, 2));

const nar = manifest.audio.narration.segments;
const words = nar.reduce((n, s) => n + s.text.trim().split(/\s+/).length, 0);
console.log(`"${manifest.title}" (${projectId})`);
console.log(`  ${manifest.scenes.length} scenes · ${manifest.totalFrames} frames @ ${manifest.fps} fps = ${manifest.durationSeconds}s · profile ${manifest.profiles.map((p) => p.id).join(", ")}`);
console.log(`  narration: ${nar.length} segments, ${words} words · sfx: ${manifest.audio.sfx.length} cues · bgm: ${manifest.audio.bgm.mood} ${manifest.audio.bgm.bpm} bpm ${manifest.audio.bgm.key} ${manifest.audio.bgm.mode ?? ""}`);
for (const s of manifest.scenes) {
  const line = nar.find((n) => n.sceneId === s.id);
  console.log(`  ${(s.startFrame / manifest.fps).toFixed(1).padStart(6)}s  ${String(s.durationFrames / manifest.fps).padStart(4)}s  ${s.kind.padEnd(16)} ${(s.title || "").slice(0, 44).padEnd(44)} ${line ? `“${line.text.slice(0, 50)}…”` : ""}`);
}
