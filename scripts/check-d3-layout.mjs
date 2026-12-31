#!/usr/bin/env node
// Label-overlap check for d3 scenes: runs the radial-tree layout block shipped in the runtime and
// reports every pair of labels whose boxes overlap (exit code 1 when any remain).
// Usage: node scripts/check-d3-layout.mjs <manifest.json> [sceneId|sceneKind] [--em 0.62] [--wide]
//   --em <n>   average glyph width in em used for the label boxes (default 0.62, the runtime's own estimate)
//   --wide     convenience for a stricter check (1.3 line height)
//   --json     machine-readable report on stdout (overlaps per scene, label positions)
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const args = process.argv.slice(2);
const em = Number(args.includes("--em") ? args[args.indexOf("--em") + 1] : 0.62);
const lineH = args.includes("--wide") ? 1.3 : 1.2; const json = args.includes("--json");
const positional = []; for (let i = 0; i < args.length; i++) { if (args[i] === "--em") { i++; continue; } if (args[i].startsWith("--")) continue; positional.push(args[i]); }
const [manifestPath, sceneRef] = positional;
if (!manifestPath) { console.error("usage: node scripts/check-d3-layout.mjs <manifest.json> [sceneId|sceneKind] [--em 0.62] [--wide]"); process.exit(2); }

const vendor = {}; vm.runInNewContext(fs.readFileSync(path.join(root, "engines/renderkitfram_engine/assets/vendor/d3.js"), "utf8"), vendor);
const d3 = vendor.RKF_VENDOR_d3;
const runtime = fs.readFileSync(path.join(root, "engines/renderkitfram_engine/assets/runtime3.js"), "utf8");
const start = runtime.indexOf("      if (radial) {"), end = runtime.indexOf("      else { d3.tree().size([cw, chh])(root);", start);
if (start < 0 || end < 0) { console.error("radial layout block not found in runtime3.js"); process.exit(2); }
const block = runtime.slice(start, end).replace(/\/\*.*?\*\//g, "");

const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
const scenes = manifest.scenes.filter((s) => (s.visual?.d3?.type || "tree").toLowerCase() === "radial_tree" && (!sceneRef || s.id === sceneRef || s.kind === sceneRef));
if (!scenes.length) { console.log("no radial_tree scenes" + (sceneRef ? ` matching '${sceneRef}'` : "")); process.exit(sceneRef ? 2 : 0); }

let total = 0; const report = []; const say = (...a) => { if (!json) console.log(...a); };
for (const sc of scenes) {
  const profile = manifest.profiles[0], W = profile.width, H = profile.height, U = H / 100, v = sc.visual.d3;
  const m = Object.assign({ top: U * 10, right: U * 8, bottom: U * 14, left: U * 8 }, v.margins || {});
  const cw = W - m.left - m.right, chh = H - m.top - m.bottom, fs2 = (v.fontSize || 2.1) * U;
  const tree = d3.hierarchy(v.data || { name: sc.title || "root", children: (sc.visual.items || ["A", "B", "C"]).map((n) => ({ name: n })) });
  const ctx = { d3, root: tree, radial: true, cw, chh, U, fs2, fsL: fs2, st: {}, v, Math, String };
  vm.runInNewContext(block + "\nlabelSize = fsL; out = root.descendants().map((d) => ({ n: String(d.data.name || d.data.id || ''), px: d.px, py: d.py, angle: d.x0, parent: d.parent ? String(d.parent.data.name) : null, kids: !!d.children }));", ctx);
  const fsL = ctx.labelSize ?? fs2, lh = fsL * lineH, pad = U * 0.9;
  const box = (d) => { const w = fsL * em * d.n.length + pad; return d.px >= 0 ? { x0: d.px, x1: d.px + w, y0: d.py - lh / 2, y1: d.py + lh / 2 } : { x0: d.px - w, x1: d.px, y0: d.py - lh / 2, y1: d.py + lh / 2 }; };
  const nodes = ctx.out, leaves = nodes.filter((d) => !d.kids).length; let bad = 0; const pairs = [];
  say(`${sc.id} (${sc.kind}) ${W}x${H}, fontSize ${v.fontSize ?? 2.1}${fsL < fs2 - 0.5 ? ` (labels shrunk to fit: ${(fsL / U).toFixed(2)})` : ""}: ${nodes.length} labels (${leaves} leaves)`);
  for (let a = 0; a < nodes.length; a++) for (let b = a + 1; b < nodes.length; b++) {
    const A = box(nodes[a]), B = box(nodes[b]);
    const ox = Math.min(A.x1, B.x1) - Math.max(A.x0, B.x0), oy = Math.min(A.y1, B.y1) - Math.max(A.y0, B.y0);
    if (ox > 0 && oy > 0) { bad++; pairs.push(`'${nodes[a].n}' x '${nodes[b].n}' (${ox.toFixed(1)} px horizontally, ${oy.toFixed(1)} px vertically)`); }
  }
  for (const p of pairs) say(`  overlap: ${p}`);
  say(`  overlapping label pairs: ${bad} (em ${em}, line height ${lineH})`);
  total += bad;
  report.push({ id: sc.id, kind: sc.kind, width: W, height: H, fontSize: v.fontSize ?? 2.1, labelSize: fsL, labels: nodes, overlaps: pairs });
}
if (json) console.log(JSON.stringify(report));
process.exit(total ? 1 : 0);

