// Syncs the engine's creative catalogue (Python: renderkitfram_engine.catalogue) into core/src/engine-catalogue.json.
// Run after changing scene kinds, instruments, SFX, voices or moods: `node scripts/sync-engine-catalogue.mjs --write`.
// CI runs it in --check mode so the gateway and the engine can never drift apart silently.
import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const target = join(root, "core", "src", "engine-catalogue.json");
const py = spawnSync("python3", ["-m", "renderkitfram_engine.catalogue"], { cwd: join(root, "engines"), encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
if (py.status !== 0) {
  console.error("catalogue generation failed:", py.stderr.slice(-2000));
  process.exit(1);
}
const data = JSON.parse(py.stdout);
const text = py.stdout.trimEnd() + "\n"; // the engine prints sorted, indented JSON (deterministic)
const check = process.argv.includes("--check");
let current = "";
try { current = readFileSync(target, "utf8"); } catch { /* first run */ }
if (check) {
  if (current !== text) {
    console.error("engine-catalogue.json is out of date — run `node scripts/sync-engine-catalogue.mjs --write` and commit");
    process.exit(1);
  }
  console.log("engine-catalogue.json is up to date:", Object.keys(data).join(", "));
} else {
  writeFileSync(target, text);
  console.log("wrote", target, "—", data.scenes.filter((s) => s.kind !== "@libs").length, "scene kinds,", data.instruments.length, "instruments,", data.drums.length, "drums,", data.sfx.kinds.length, "SFX kinds");
}
