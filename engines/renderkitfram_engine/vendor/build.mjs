// Bundles each creative library into a self-contained IIFE script under assets/vendor (committed: the
// worker checkouts and the Instabox bootstrap use them without any npm install). KaTeX ships as a ready
// UMD bundle; its stylesheet is rewritten so the fonts are embedded as data URIs.
import { build } from "esbuild";
import { readFileSync, writeFileSync, mkdirSync, copyFileSync, existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const out = join(here, "..", "assets", "vendor");
mkdirSync(out, { recursive: true });

const targets = [
  ["three", "three", "RKF_VENDOR_three"],
  ["d3", "d3", "RKF_VENDOR_d3"],
  ["echarts", "echarts", "RKF_VENDOR_echarts"],
  ["rough", "rough", "RKF_VENDOR_rough"],
  ["zdog", "zdog", "RKF_VENDOR_zdog"],
  ["chroma", "chroma", "RKF_VENDOR_chroma"],
  ["noise", "noise", "RKF_VENDOR_noise"],
  ["hljs", "hljs", "RKF_VENDOR_hljs"],
  ["matter", "matter", "RKF_VENDOR_matter"],
];
for (const [name, entry, global] of targets) {
  const result = await build({ entryPoints: [join(here, "src", `${entry}.ts`)], bundle: true, format: "iife", globalName: global, minify: true, legalComments: "inline", target: "es2020", write: false, logLevel: "error" });
  // esbuild wraps CJS/UMD packages in a namespace ({ default }); unwrap so the global is the library itself
  writeFileSync(join(out, `${name}.js`), `${result.outputFiles[0].text}\n;if (${global} && ${global}.default) ${global} = ${global}.default;`);
}
// KaTeX: ready-made UMD bundle + CSS with embedded fonts
const katexDir = join(here, "node_modules", "katex", "dist");
copyFileSync(join(katexDir, "katex.min.js"), join(out, "katex.js"));
let css = readFileSync(join(katexDir, "katex.min.css"), "utf8");
css = css.replace(/url\(fonts\/([^)]+)\)/g, (_, file) => {
  const data = readFileSync(join(katexDir, "fonts", file));
  const mime = file.endsWith(".woff2") ? "font/woff2" : file.endsWith(".woff") ? "font/woff" : "application/x-font-ttf";
  return `url(data:${mime};base64,${data.toString("base64")})`;
});
writeFileSync(join(out, "katex.css"), css);
// License notice for the bundled libraries
const notice = [];
for (const dep of ["three", "d3", "d3-sankey", "topojson-client", "world-atlas", "echarts", "roughjs", "zdog", "katex", "highlight.js", "matter-js", "chroma-js", "simplex-noise"]) {
  const pkg = JSON.parse(readFileSync(join(here, "node_modules", dep, "package.json"), "utf8"));
  notice.push(`- **${dep} ${pkg.version}** — ${pkg.license || "see package"} (${pkg.homepage || pkg.repository?.url || ""})`);
}
writeFileSync(join(out, "LICENSES.md"), `# Bundled open-source libraries (vendored, unmodified apart from minification/bundling)\n\n${notice.join("\n")}\n\nKaTeX ships the Computer Modern fonts (SIL Open Font License). world-atlas packages Natural Earth data (public domain).\n`);
console.log("vendor bundles written to", out, existsSync(join(out, "three.js")) ? "ok" : "MISSING");
