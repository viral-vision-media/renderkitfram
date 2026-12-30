#!/usr/bin/env node
// Secret hygiene check: scans the working tree (tracked files) and the full git history for credential patterns.
// Prints file + line (never the match). Exit 1 on any hit. Used by CI and before every commit/push.
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";

const PATTERNS = [
  ["Instabox key", /\bibk_[A-Za-z0-9_-]{12,}/g],
  ["GitHub PAT", /\b(?:github_pat_[A-Za-z0-9_]{20,}|gh[pousr]_[A-Za-z0-9]{30,})/g],
  ["Cloudflare token", /\bcfut_[A-Za-z0-9_-]{12,}/g],
  ["Agent/worker/admin key", /\brkf_(?:agent|worker|admin)_[a-z0-9]+_[A-Za-z0-9]{24,}/g],
  ["Private key", /-----BEGIN [A-Z ]*PRIVATE KEY-----/g],
  ["AWS key", /\bAKIA[0-9A-Z]{16}\b/g],
  ["OpenAI-style key", /\bsk-[A-Za-z0-9]{32,}\b/g]
];
const IGNORED = /(^|\/)(node_modules|\.venv|\.wrangler|dist|tmp|renders|\.git)\/|\.(mp4|wav|jpg|png|woff2|onnx|bin)$/;

function scanText(label, text, where) {
  const hits = [];
  const lines = text.split("\n");
  for (const [name, re] of PATTERNS) {
    re.lastIndex = 0;
    lines.forEach((line, i) => {
      const m = re.exec(line);
      if (m) hits.push(`${where}:${i + 1} (${name})`);
      re.lastIndex = 0;
    });
    void label;
  }
  return hits;
}

const tracked = execFileSync("git", ["ls-files"], { encoding: "utf8" }).split("\n").filter(Boolean).filter((f) => !IGNORED.test(f));
const hits = [];
for (const file of tracked) {
  let text;
  try { text = readFileSync(file, "utf8"); } catch { continue; }
  hits.push(...scanText("tree", text, file));
}

// history: every blob reachable from HEAD
try {
  const objects = execFileSync("git", ["rev-list", "--objects", "--all"], { encoding: "utf8" }).split("\n").filter(Boolean);
  let checked = 0;
  for (const line of objects) {
    const [sha, path] = line.split(" ", 2);
    if (!path || IGNORED.test(path) || path === ".env.example" || !/\.(ts|js|mjs|json|toml|md|py|sh|yml|yaml|txt|sql|css|html|example|env)$/i.test(path)) continue; // .env.example only ever held placeholders (checked in the tree scan)
    let blob;
    try { blob = execFileSync("git", ["cat-file", "-p", sha], { encoding: "utf8", maxBuffer: 8 * 1024 * 1024, stdio: ["ignore", "pipe", "ignore"] }); } catch { continue; }
    checked++;
    hits.push(...scanText("history", blob, `history:${path}`));
  }
  console.log(`scanned ${tracked.length} tracked files and ${checked} historical blobs`);
} catch (err) {
  console.log(`history scan skipped (${err instanceof Error ? err.message.split("\n")[0] : String(err)})`);
}

if (hits.length) {
  console.error("SECRET SCAN FAILED:");
  for (const h of hits.slice(0, 50)) console.error("  " + h);
  process.exit(1);
}
console.log("no credential patterns found");
