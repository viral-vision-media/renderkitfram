"""Composition assembly: bundles the deterministic scene runtime (CSS + JS + OFL fonts) and the
ProductionManifest into one self-contained HTML document per aspect-ratio profile.

The document exposes `window.__RKF_SEEK__(frame)`; nothing is fetched over the network, so a
composition renders identically anywhere Chromium runs."""
from __future__ import annotations

import base64
import json
from functools import lru_cache
from pathlib import Path

from .manifest import AspectRatioProfile, ProductionManifest

ASSETS = Path(__file__).resolve().parent / "assets"
FONT_FILES = ("inter-latin-400-normal", "inter-latin-600-normal", "inter-latin-800-normal",
              "jetbrains-mono-latin-500-normal", "jetbrains-mono-latin-700-normal",
              "playfair-display-latin-700-normal", "playfair-display-latin-400-italic",
              "bebas-neue-latin-400-normal")
# Optional raster assets (SVG illustrations, textures) that scenes may reference by name.
ASSET_DIRS = (ASSETS / "images",)


def _safe_json(payload) -> str:
    """JSON that cannot terminate the <script> element and is pure ASCII."""
    return json.dumps(payload, ensure_ascii=True, separators=(",", ":")).replace("<", "\\u003c").replace("\u2028", "\\u2028").replace("\u2029", "\\u2029")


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


@lru_cache(maxsize=1)
def _runtime_js() -> str:
    return (ASSETS / "runtime.js").read_text(encoding="utf-8")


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


def build_composition_html(manifest: ProductionManifest, profile: AspectRatioProfile) -> str:
    m = manifest.model_dump(mode="json")
    p = profile.model_dump(mode="json")
    esc_title = (manifest.title or "renderkitfram").replace("<", "&lt;").replace(">", "&gt;")
    return (
        "<!DOCTYPE html>\n"
        '<html lang="en">\n<head>\n<meta charset="utf-8"/>\n'
        f'<meta name="viewport" content="width={profile.width}, height={profile.height}, initial-scale=1"/>\n'
        f"<title>{esc_title}</title>\n"
        f"<style>{_font_face_css()}\n{_runtime_css()}</style>\n</head>\n<body>\n"
        '<div id="stage"><canvas id="bg"></canvas><div id="geo"></div><div id="vignette"></div><div id="grain"></div>'
        '<div id="letterbox"></div><div id="custom"></div><div id="content"></div><div id="captions"></div>'
        '<div id="curtain"></div><div id="hud"></div><div id="brand"></div></div>\n'
        f"<script>window.__RKF_MANIFEST__={_safe_json(m)};window.__RKF_PROFILE__={_safe_json(p)};window.__RKF_IMAGES__={_safe_json(_inline_images())};</script>\n"
        f"<script>{_runtime_js()}</script>\n"
        "</body>\n</html>\n"
    )


def write_composition(manifest: ProductionManifest, profile: AspectRatioProfile, out_dir: Path) -> Path:
    out_dir.mkdir(parents=True, exist_ok=True)
    path = out_dir / "composition.html"
    path.write_text(build_composition_html(manifest, profile), encoding="utf-8")
    return path
