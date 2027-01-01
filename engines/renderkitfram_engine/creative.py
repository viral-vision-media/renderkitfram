"""Composition assembly: bundles the deterministic scene runtime (CSS + JS + OFL fonts), the optional
open-source creative libraries a scene asks for (three.js, d3, ECharts, rough.js, Zdog, KaTeX,
highlight.js, matter-js, simplex-noise, chroma.js) and the ProductionManifest into one self-contained
HTML document per aspect-ratio profile.

The document exposes `window.__RKF_SEEK__(frame)`; nothing is fetched over the network, so a
composition renders identically anywhere Chromium runs. Vendor libraries are only inlined when a scene
needs them, so default compositions stay small."""
from __future__ import annotations

import base64
import json
import re
from functools import lru_cache
from pathlib import Path

from .manifest import AspectRatioProfile, ProductionManifest

ASSETS = Path(__file__).resolve().parent / "assets"
VENDOR = ASSETS / "vendor"
FONT_FILES = ("inter-latin-400-normal", "inter-latin-600-normal", "inter-latin-800-normal",
              "jetbrains-mono-latin-500-normal", "jetbrains-mono-latin-700-normal",
              "playfair-display-latin-700-normal", "playfair-display-latin-400-italic",
              "bebas-neue-latin-400-normal")
# Optional raster assets (SVG illustrations, textures) that scenes may reference by name.
ASSET_DIRS = (ASSETS / "images",)

RUNTIME_FILES = ("runtime.js", "runtime3.js", "runtime4.js", "runtime5.js", "runtime6.js", "runtime7.js", "runtime8.js", "runtime9.js")

# Open-source libraries bundled by `vendor/build.mjs` (committed under assets/vendor, see LICENSES.md there).
VENDOR_LIBS: dict[str, dict] = {
    "three": {"file": "three.js", "label": "three.js 0.188 (+ EffectComposer / UnrealBloomPass)", "size": "large"},
    "d3": {"file": "d3.js", "label": "d3 7.9 (+ topojson-client, Natural Earth 110m world atlas)", "size": "large"},
    "echarts": {"file": "echarts.js", "label": "Apache ECharts 6.1 (all chart types)", "size": "large"},
    "rough": {"file": "rough.js", "label": "rough.js 4.6 (hand-drawn graphics)", "size": "small"},
    "zdog": {"file": "zdog.js", "label": "Zdog 1.1 (flat 3D engine)", "size": "small"},
    "chroma": {"file": "chroma.js", "label": "chroma.js 3.3 (color scales)", "size": "small"},
    "noise": {"file": "noise.js", "label": "simplex-noise 4.0 (seeded noise fields)", "size": "small"},
    "hljs": {"file": "hljs.js", "label": "highlight.js 11.13 (common languages)", "size": "medium"},
    "matter": {"file": "matter.js", "label": "matter-js 0.20 (2D physics)", "size": "small"},
    "katex": {"file": "katex.js", "css": "katex.css", "global": "katex", "label": "KaTeX 0.19 (LaTeX typesetting)", "size": "large"},
}

# Scene kinds → libraries they need. Must stay in sync with the DOC(...) calls in runtime3.js / runtime4.js
# (tests/python/test_engine.py checks every documented lib has a bundle and every kind is covered).
KIND_LIBS: dict[str, list[str]] = {
    "three_scene": ["three"], "shader_scene": ["three"], "physics_scene": ["matter"], "sketch_scene": ["rough"], "flat_3d": ["zdog"],
    "d3_viz": ["d3"], "chart_scene": ["echarts"], "code_block": ["hljs"], "formula": ["katex"],
    "flow_field": ["noise"], "voronoi": ["d3"], "isometric_grid": ["noise"], "topography": ["d3", "noise"], "mind_map": ["d3"],
    "org_chart": ["d3"], "terrain_wire": ["noise"], "fractal_3d": ["three"],
}

# DOC(...) (runtime3/4/6) and concept(...) (runtime5) document a scene kind right where it is registered
_DOC_RE = re.compile(r'(?:DOC|canvasKind|treeDiagram|concept)\("(\w+)", "((?:[^"\\]|\\.)*)"(?:, "([^"]*)")?')
# kinds whose parameters are passed as variables in the runtime (documented here)
EXTRA_DOCS: dict[str, str] = {"mind_map": "root,children,nodeSize,fontSize,strokeWidth,labels", "org_chart": "root,children,nodeSize,fontSize,strokeWidth,labels"}
_CLASSIC_RE = re.compile(r'(\w+):\s*\["((?:[^"\\]|\\.)*)", "([^"]*)"')


def _parse(text: str, rx: re.Pattern, min_desc: int = 0) -> dict[str, dict]:
    out: dict[str, dict] = {}
    for kind, desc, params in rx.findall(text):
        if len(desc) < min_desc:
            continue
        out[kind] = {"description": desc.replace('\\"', '"'), "params": [p.strip() for p in params.split(",") if p.strip()], "libs": KIND_LIBS.get(kind, [])}
    return out


def _safe_json(payload) -> str:
    """JSON that cannot terminate the <script> element and is pure ASCII."""
    return json.dumps(payload, ensure_ascii=True, separators=(",", ":")).replace("<", "\\u003c").replace("\u2028", "\\u2028").replace("\u2029", "\\u2029")


@lru_cache(maxsize=1)
def scene_docs() -> dict[str, dict]:
    """Scene-kind documentation parsed from the runtime (kind → description, params, libs)."""
    docs: dict[str, dict] = {}
    for name in RUNTIME_FILES:
        path = ASSETS / name
        if not path.exists():
            continue
        text = path.read_text(encoding="utf-8")
        docs.update(_parse(text, _CLASSIC_RE, 25) if name == "runtime.js" else _parse(text, _DOC_RE, 10))
    for kind, params in EXTRA_DOCS.items():
        if kind in docs and not docs[kind]["params"]:
            docs[kind]["params"] = [p.strip() for p in params.split(",") if p.strip()]
    return docs


@lru_cache(maxsize=1)
def _font_face_css() -> str:
    faces = []
    for name in FONT_FILES:
        path = ASSETS / "fonts" / f"{name}.woff2"
        if not path.exists():
            continue
        family, _, rest = name.partition("-latin-")  # e.g. "jetbrains-mono"
        style, weight = rest.split("-")[1], rest.split("-")[0]
        style_name = "italic" if "italic" in name else "normal"
        b64 = base64.b64encode(path.read_bytes()).decode("ascii")
        css_family = {"inter": "Inter", "jetbrains-mono": "JetBrains Mono", "playfair-display": "Playfair Display", "bebas-neue": "Bebas Neue"}.get(family, "Inter")
        faces.append(f"@font-face{{font-family:'{css_family}';font-style:{style_name};font-weight:{weight};font-display:block;src:url(data:font/woff2;base64,{b64}) format('woff2');}}")
    return "\n".join(faces)


@lru_cache(maxsize=1)
def _runtime_css() -> str:
    return (ASSETS / "runtime.css").read_text(encoding="utf-8")


def _runtime_js() -> str:
    return "\n".join((ASSETS / name).read_text(encoding="utf-8") for name in RUNTIME_FILES if (ASSETS / name).exists())


def _inline_images() -> dict[str, str]:
    """Small bundled images (data URIs) exposed to the runtime as `window.__RKF_IMAGES__`."""
    out: dict[str, str] = {}
    for d in ASSET_DIRS:
        if d.exists():
            for p in d.iterdir():
                if p.suffix.lower() in (".svg", ".png", ".jpg", ".webp"):
                    mime = {"svg": "image/svg+xml", "png": "image/png", "jpg": "image/jpeg", "webp": "image/webp"}[p.suffix.lower()[1:]]
                    out[p.name] = f"data:{mime};base64,{base64.b64encode(p.read_bytes()).decode('ascii')}"
    return out


def libs_for_manifest(manifest: ProductionManifest) -> list[str]:
    """Ordered list of vendor libraries a manifest needs (scene kinds + explicit scene.libs + manifest.libs)."""
    wanted: list[str] = []

    def add(name: str) -> None:
        name = (name or "").strip().lower()
        if name in VENDOR_LIBS and name not in wanted:
            wanted.append(name)

    for name in getattr(manifest, "libs", None) or []:
        add(name)
    for scene in manifest.scenes:
        for name in KIND_LIBS.get(scene.kind, []):
            add(name)
        for name in getattr(scene, "libs", None) or []:
            add(name)
        custom = f"{scene.customJs or ''}\n{scene.customHtml or ''}"
        for key in VENDOR_LIBS:
            if f"lib(\"{key}\")" in custom or f"lib('{key}')" in custom:
                add(key)
    return wanted


def runtime_asset_paths(manifest: ProductionManifest) -> list[Path]:
    """Every asset whose bytes influence this composition's pixels (used for the chunk-cache fingerprint)."""
    paths = [ASSETS / name for name in RUNTIME_FILES if (ASSETS / name).exists()] + [ASSETS / "runtime.css"]
    paths += sorted((ASSETS / "fonts").glob("*.woff2"))
    for name in libs_for_manifest(manifest):
        spec = VENDOR_LIBS[name]
        paths.append(VENDOR / spec["file"])
        if spec.get("css"):
            paths.append(VENDOR / spec["css"])
    return paths


def build_composition_html(manifest: ProductionManifest, profile: AspectRatioProfile) -> str:
    m = manifest.model_dump(mode="json")
    p = profile.model_dump(mode="json")
    esc_title = (manifest.title or "renderkitfram").replace("<", "&lt;").replace(">", "&gt;")
    libs = libs_for_manifest(manifest)
    scripts = "".join(
        f"\n<script>{(VENDOR / VENDOR_LIBS[name]['file']).read_text(encoding='utf-8')}\n;window.RKF_VENDOR_{name}=window.{VENDOR_LIBS[name]['global']};</script>"
        if VENDOR_LIBS[name].get("global") else f"\n<script>{(VENDOR / VENDOR_LIBS[name]['file']).read_text(encoding='utf-8')}</script>"
        for name in libs)
    vendor_css = "\n".join((VENDOR / VENDOR_LIBS[name]["css"]).read_text(encoding="utf-8") for name in libs if VENDOR_LIBS[name].get("css"))
    return (
        "<!DOCTYPE html>\n"
        '<html lang="en">\n<head>\n<meta charset="utf-8"/>\n'
        f'<meta name="viewport" content="width={profile.width}, height={profile.height}, initial-scale=1"/>\n'
        f"<title>{esc_title}</title>\n"
        f"<style>{_font_face_css()}\n{_runtime_css()}\n{vendor_css}</style>\n</head>\n<body>\n"
        '<div id="stage"><canvas id="bg"></canvas><div id="geo"></div><div id="vignette"></div><div id="grain"></div>'
        '<div id="letterbox"></div><div id="custom"></div><div id="content"></div><div id="captions"></div>'
        '<div id="curtain"></div><div id="hud"></div><div id="brand"></div></div>\n'
        f"<script>window.__RKF_MANIFEST__={_safe_json(m)};window.__RKF_PROFILE__={_safe_json(p)};window.__RKF_IMAGES__={_safe_json(_inline_images())};window.__RKF_LIBS__={_safe_json(libs)};</script>{scripts}\n"
        f"<script>{_runtime_js()}</script>\n"
        "</body>\n</html>\n"
    )


def write_composition(manifest: ProductionManifest, profile: AspectRatioProfile, out_dir: Path) -> Path:
    out_dir.mkdir(parents=True, exist_ok=True)
    path = out_dir / "composition.html"
    path.write_text(build_composition_html(manifest, profile), encoding="utf-8")
    return path
