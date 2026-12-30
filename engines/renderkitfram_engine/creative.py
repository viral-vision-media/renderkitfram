from __future__ import annotations

import json

from .manifest import AspectRatioProfile, ProductionManifest


def build_composition_html(manifest: ProductionManifest, profile: AspectRatioProfile) -> str:
    """
    Generate a completely self-contained, deterministic, pure-generative HTML/CSS/JS/Canvas/SVG
    video composition adapted specifically to the target aspect ratio profile.

    Exposes `window.__RKF_SEEK__(frameIndex, fps)` for frame-accurate Chromium/Playwright capture.
    """
    manifest_json = json.dumps(manifest.model_dump(), ensure_ascii=False)
    profile_json = json.dumps(profile.model_dump(), ensure_ascii=False)
    p = manifest.palette
    m = profile.safeMarginPct

    return f"""<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width={profile.width}, height={profile.height}, initial-scale=1" />
<title>{manifest.title}</title>
<style>
  :root {{
    --bg: {p.background};
    --surface: {p.surface};
    --primary: {p.primary};
    --secondary: {p.secondary};
    --accent: {p.accent};
    --text: {p.text};
    --muted: {p.muted};
    --w: {profile.width}px;
    --h: {profile.height}px;
    --safe-top: {m.top}%;
    --safe-right: {m.right}%;
    --safe-bottom: {m.bottom}%;
    --safe-left: {m.left}%;
    --unit: {min(profile.width, profile.height) / 100:.4f}px;
  }}

  * {{
    box-sizing: border-box;
    margin: 0;
    padding: 0;
  }}

  html, body {{
    width: var(--w);
    height: var(--h);
    overflow: hidden;
    background: var(--bg);
    color: var(--text);
    font-family: {manifest.typography.displayFont};
    -webkit-font-smoothing: antialiased;
    text-rendering: geometricPrecision;
  }}

  #stage {{
    position: relative;
    width: 100%;
    height: 100%;
    overflow: hidden;
    background: var(--bg);
  }}

  canvas#bg-canvas {{
    position: absolute;
    inset: 0;
    width: 100%;
    height: 100%;
    display: block;
  }}

  svg#geo-layer {{
    position: absolute;
    inset: 0;
    width: 100%;
    height: 100%;
    pointer-events: none;
  }}

  .grain-vignette {{
    position: absolute;
    inset: 0;
    background:
      radial-gradient(ellipse at 50% 45%, transparent 38%, rgba(0, 0, 0, 0.56) 100%);
    pointer-events: none;
  }}

  #scene-shell {{
    position: absolute;
    top: var(--safe-top);
    right: var(--safe-right);
    bottom: var(--safe-bottom);
    left: var(--safe-left);
    display: flex;
    flex-direction: column;
    justify-content: center;
    align-items: center;
    z-index: 5;
  }}

  .scene-card {{
    width: 100%;
    height: 100%;
    display: flex;
    flex-direction: column;
    justify-content: center;
    gap: calc(var(--unit) * 2.4);
  }}

  /* Format-aware responsive layouts — NEVER stretched or blindly cropped */
  body[data-layout="wide"] .split-grid {{
    display: grid;
    grid-template-columns: 1.15fr 0.85fr;
    align-items: center;
    gap: calc(var(--unit) * 5);
  }}

  body[data-layout="vertical"] .split-grid,
  body[data-layout="tall"] .split-grid {{
    display: flex;
    flex-direction: column;
    justify-content: center;
    align-items: stretch;
    gap: calc(var(--unit) * 4);
  }}

  body[data-layout="square"] .split-grid {{
    display: flex;
    flex-direction: column;
    justify-content: center;
    gap: calc(var(--unit) * 3.2);
  }}

  .eyebrow {{
    display: inline-flex;
    align-items: center;
    gap: calc(var(--unit) * 1.1);
    font-family: {manifest.typography.monoFont};
    font-size: calc(var(--unit) * 1.85);
    font-weight: 600;
    letter-spacing: 0.22em;
    text-transform: uppercase;
    color: var(--accent);
    padding: calc(var(--unit) * 0.9) calc(var(--unit) * 2.0);
    border-radius: 999px;
    border: 1px solid rgba(255,255,255,0.16);
    background: rgba(255,255,255,0.05);
    width: fit-content;
  }}

  .eyebrow-dot {{
    width: calc(var(--unit) * 1.0);
    height: calc(var(--unit) * 1.0);
    border-radius: 50%;
    background: var(--accent);
    box-shadow: 0 0 calc(var(--unit) * 1.8) var(--accent);
  }}

  .headline {{
    font-weight: 800;
    line-height: 1.03;
    letter-spacing: -0.035em;
    text-wrap: balance;
    background: linear-gradient(125deg, var(--text) 15%, var(--primary) 72%, var(--accent) 100%);
    -webkit-background-clip: text;
    background-clip: text;
    color: transparent;
  }}

  body[data-layout="wide"] .headline {{ font-size: calc(var(--unit) * 8.6); max-width: 15ch; }}
  body[data-layout="vertical"] .headline {{ font-size: calc(var(--unit) * 8.2); max-width: 12ch; }}
  body[data-layout="tall"] .headline {{ font-size: calc(var(--unit) * 7.8); max-width: 12ch; }}
  body[data-layout="square"] .headline {{ font-size: calc(var(--unit) * 7.2); max-width: 13ch; }}

  .headline-centered {{
    text-align: center;
    margin-inline: auto;
  }}

  .body-copy {{
    font-size: calc(var(--unit) * 2.8);
    line-height: 1.48;
    color: var(--muted);
    max-width: 44ch;
    font-weight: 450;
  }}

  body[data-layout="vertical"] .body-copy {{
    font-size: calc(var(--unit) * 3.15);
    max-width: 34ch;
  }}

  .glass-panel {{
    background: linear-gradient(160deg, rgba(255,255,255,0.09), rgba(255,255,255,0.025));
    border: 1px solid rgba(255,255,255,0.14);
    border-radius: calc(var(--unit) * 2.8);
    padding: calc(var(--unit) * 3.4);
    box-shadow: 0 calc(var(--unit) * 2.5) calc(var(--unit) * 6.0) rgba(0,0,0,0.42);
    backdrop-filter: blur(18px);
  }}

  .metrics-grid {{
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: calc(var(--unit) * 2.2);
    width: 100%;
  }}

  body[data-layout="wide"] .metrics-grid {{
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }}

  .metric-card {{
    background: rgba(255,255,255,0.045);
    border: 1px solid rgba(255,255,255,0.10);
    border-radius: calc(var(--unit) * 2.0);
    padding: calc(var(--unit) * 2.2);
  }}

  .metric-value {{
    font-size: calc(var(--unit) * 5.2);
    font-weight: 800;
    letter-spacing: -0.03em;
    color: var(--text);
    line-height: 1;
  }}

  .metric-unit {{
    font-size: calc(var(--unit) * 2.2);
    color: var(--accent);
    margin-left: calc(var(--unit) * 0.5);
    font-weight: 600;
  }}

  .metric-label {{
    font-size: calc(var(--unit) * 1.9);
    color: var(--muted);
    margin-top: calc(var(--unit) * 0.9);
    text-transform: uppercase;
    letter-spacing: 0.1em;
    font-family: {manifest.typography.monoFont};
  }}

  .bar-track {{
    width: 100%;
    height: calc(var(--unit) * 0.95);
    border-radius: 999px;
    background: rgba(255,255,255,0.09);
    margin-top: calc(var(--unit) * 1.4);
    overflow: hidden;
  }}

  .bar-fill {{
    height: 100%;
    border-radius: 999px;
    background: linear-gradient(90deg, var(--primary), var(--accent));
  }}

  .process-list {{
    display: grid;
    gap: calc(var(--unit) * 2.0);
    width: 100%;
  }}

  body[data-layout="wide"] .process-list {{
    grid-template-columns: repeat(4, minmax(0, 1fr));
  }}

  body[data-layout="vertical"] .process-list,
  body[data-layout="tall"] .process-list {{
    grid-template-columns: 1fr;
  }}

  body[data-layout="square"] .process-list {{
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }}

  .process-step {{
    position: relative;
    padding: calc(var(--unit) * 2.6);
    border-radius: calc(var(--unit) * 2.2);
    background: rgba(255,255,255,0.045);
    border: 1px solid rgba(255,255,255,0.13);
  }}

  .step-num {{
    font-family: {manifest.typography.monoFont};
    font-size: calc(var(--unit) * 2.0);
    color: var(--primary);
    font-weight: 700;
    margin-bottom: calc(var(--unit) * 1.0);
  }}

  .step-title {{
    font-size: calc(var(--unit) * 2.9);
    font-weight: 700;
    color: var(--text);
  }}

  .quote-mark {{
    font-size: calc(var(--unit) * 14);
    line-height: 0.6;
    color: var(--primary);
    opacity: 0.45;
    font-family: Georgia, serif;
  }}

  .hud-top {{
    position: absolute;
    top: calc(var(--unit) * 2.4);
    left: var(--safe-left);
    right: var(--safe-right);
    display: flex;
    justify-content: space-between;
    align-items: center;
    z-index: 10;
    font-family: {manifest.typography.monoFont};
    font-size: calc(var(--unit) * 1.55);
    color: rgba(255,255,255,0.58);
    letter-spacing: 0.14em;
    text-transform: uppercase;
  }}

  .hud-bottom {{
    position: absolute;
    bottom: calc(var(--unit) * 2.2);
    left: var(--safe-left);
    right: var(--safe-right);
    z-index: 10;
    display: flex;
    flex-direction: column;
    gap: calc(var(--unit) * 1.0);
  }}

  .timeline-bar {{
    width: 100%;
    height: calc(var(--unit) * 0.45);
    border-radius: 999px;
    background: rgba(255,255,255,0.10);
    overflow: hidden;
  }}

  .timeline-fill {{
    height: 100%;
    width: 0%;
    background: linear-gradient(90deg, var(--primary), var(--secondary), var(--accent));
    box-shadow: 0 0 calc(var(--unit) * 1.4) var(--primary);
  }}

  .hud-meta {{
    display: flex;
    justify-content: space-between;
    font-family: {manifest.typography.monoFont};
    font-size: calc(var(--unit) * 1.45);
    color: rgba(255,255,255,0.52);
    letter-spacing: 0.1em;
  }}

  .cta-pill {{
    display: inline-flex;
    align-items: center;
    gap: calc(var(--unit) * 1.4);
    padding: calc(var(--unit) * 1.6) calc(var(--unit) * 3.2);
    border-radius: 999px;
    background: linear-gradient(90deg, var(--primary), var(--accent));
    color: #05080F;
    font-weight: 800;
    font-size: calc(var(--unit) * 2.4);
    letter-spacing: 0.04em;
    box-shadow: 0 0 calc(var(--unit) * 4) rgba(56, 189, 248, 0.35);
    width: fit-content;
    margin-inline: auto;
  }}

  #transition-curtain {{
    position: absolute;
    inset: 0;
    pointer-events: none;
    z-index: 20;
    opacity: 0;
  }}

  .subtitle-bar {{
    position: absolute;
    bottom: calc(var(--safe-bottom) * 0.55 + var(--unit) * 3.0);
    left: var(--safe-left);
    right: var(--safe-right);
    text-align: center;
    z-index: 15;
    display: none;
  }}

  .subtitle-chip {{
    display: inline-block;
    max-width: 82%;
    padding: calc(var(--unit) * 1.1) calc(var(--unit) * 2.4);
    border-radius: calc(var(--unit) * 1.3);
    background: rgba(6, 9, 16, 0.78);
    border: 1px solid rgba(255,255,255,0.16);
    color: #F8FAFC;
    font-size: calc(var(--unit) * 2.35);
    font-weight: 600;
    line-height: 1.32;
  }}
</style>
</head>
<body data-layout="{profile.layoutMode}">
<div id="stage">
  <canvas id="bg-canvas" width="{profile.width}" height="{profile.height}"></canvas>
  <svg id="geo-layer" viewBox="0 0 {profile.width} {profile.height}" preserveAspectRatio="xMidYMid slice"></svg>
  <div class="grain-vignette"></div>

  <div class="hud-top">
    <span id="hud-brand">RENDERKITFRAM · 60 FPS</span>
    <span id="hud-format">{profile.aspectRatio} · {profile.width}×{profile.height}</span>
  </div>

  <div id="scene-shell"></div>
  <div id="subtitle-bar" class="subtitle-bar"><span id="subtitle-text" class="subtitle-chip"></span></div>
  <div id="transition-curtain"></div>

  <div class="hud-bottom">
    <div class="timeline-bar"><div class="timeline-fill" id="timeline-fill"></div></div>
    <div class="hud-meta">
      <span id="hud-scene-label">SCENE 01</span>
      <span id="hud-timecode">00:00:00:00</span>
    </div>
  </div>
</div>

<script>
(() => {{
  const MANIFEST = {manifest_json};
  const PROFILE = {profile_json};
  const W = PROFILE.width;
  const H = PROFILE.height;
  const U = Math.min(W, H) / 100;
  const FPS = MANIFEST.fps;
  const TOTAL_FRAMES = MANIFEST.totalFrames;
  const PAL = MANIFEST.palette;

  const canvas = document.getElementById("bg-canvas");
  const ctx = canvas.getContext("2d");
  const geoLayer = document.getElementById("geo-layer");
  const shell = document.getElementById("scene-shell");
  const curtain = document.getElementById("transition-curtain");
  const timelineFill = document.getElementById("timeline-fill");
  const hudScene = document.getElementById("hud-scene-label");
  const hudTC = document.getElementById("hud-timecode");
  const subBar = document.getElementById("subtitle-bar");
  const subText = document.getElementById("subtitle-text");

  // Deterministic PRNG (Mulberry32)
  function mulberry32(a) {{
    return function() {{
      let t = a += 0x6D2B79F5;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    }};
  }}

  function easeOutCubic(x) {{ return 1 - Math.pow(1 - Math.max(0, Math.min(1, x)), 3); }}
  function easeOutExpo(x) {{ x = Math.max(0, Math.min(1, x)); return x === 1 ? 1 : 1 - Math.pow(2, -10 * x); }}
  function easeInOutQuad(x) {{ x = Math.max(0, Math.min(1, x)); return x < 0.5 ? 2*x*x : 1 - Math.pow(-2*x + 2, 2)/2; }}

  // Pre-generate deterministic star/particle field
  const rng = mulberry32(MANIFEST.scenes[0]?.seed || 1337);
  const particles = Array.from({{ length: 96 }}, (_, i) => ({{
    x: rng(),
    y: rng(),
    z: 0.25 + rng() * 1.1,
    r: 1.2 + rng() * 3.8,
    speed: 0.015 + rng() * 0.055,
    phase: rng() * Math.PI * 2,
    hue: i % 3 === 0 ? PAL.primary : i % 3 === 1 ? PAL.secondary : PAL.accent
  }}));

  function formatTC(frame) {{
    const totalSec = Math.floor(frame / FPS);
    const f = frame % FPS;
    const s = totalSec % 60;
    const m = Math.floor(totalSec / 60) % 60;
    const h = Math.floor(totalSec / 3600);
    const pad = (n) => String(n).padStart(2, "0");
    return `${{pad(h)}}:${{pad(m)}}:${{pad(s)}}:${{pad(f)}}`;
  }}

  function hexToRgba(hex, alpha) {{
    const clean = hex.replace("#", "");
    const n = parseInt(clean.length === 3 ? clean.split("").map(c => c + c).join("") : clean, 16);
    const r = (n >> 16) & 255;
    const g = (n >> 8) & 255;
    const b = n & 255;
    return `rgba(${{r}},${{g}},${{b}},${{alpha}})`;
  }}

  function findScene(frame) {{
    for (const s of MANIFEST.scenes) {{
      if (frame >= s.startFrame && frame < s.endFrame) return s;
    }}
    return MANIFEST.scenes[MANIFEST.scenes.length - 1];
  }}

  function esc(str) {{
    return String(str || "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }}

  function renderBackground(frame, scene, localP) {{
    const t = frame / FPS;
    ctx.fillStyle = PAL.background;
    ctx.fillRect(0, 0, W, H);

    // Moving dual aurora radial glows
    const ox1 = W * (0.28 + 0.16 * Math.sin(t * 0.42 + scene.index * 1.1));
    const oy1 = H * (0.32 + 0.14 * Math.cos(t * 0.35 + scene.index * 0.7));
    const r1 = Math.max(W, H) * (0.58 + 0.08 * Math.sin(t * 0.6));
    const g1 = ctx.createRadialGradient(ox1, oy1, 0, ox1, oy1, r1);
    g1.addColorStop(0, hexToRgba(PAL.primary, 0.24 * (0.7 + 0.3 * scene.energy)));
    g1.addColorStop(0.55, hexToRgba(PAL.secondary, 0.08));
    g1.addColorStop(1, "rgba(0,0,0,0)");
    ctx.fillStyle = g1;
    ctx.fillRect(0, 0, W, H);

    const ox2 = W * (0.74 + 0.14 * Math.cos(t * 0.38 + scene.index * 1.5));
    const oy2 = H * (0.68 + 0.15 * Math.sin(t * 0.44 + scene.index * 0.9));
    const r2 = Math.max(W, H) * 0.52;
    const g2 = ctx.createRadialGradient(ox2, oy2, 0, ox2, oy2, r2);
    g2.addColorStop(0, hexToRgba(PAL.accent, 0.22));
    g2.addColorStop(0.5, hexToRgba(PAL.primary, 0.06));
    g2.addColorStop(1, "rgba(0,0,0,0)");
    ctx.fillStyle = g2;
    ctx.fillRect(0, 0, W, H);

    // Subtle perspective grid
    ctx.save();
    ctx.strokeStyle = hexToRgba(PAL.text, 0.045);
    ctx.lineWidth = 1;
    const spacing = Math.round(Math.min(W, H) / 14);
    const shiftX = (t * 24 * (0.6 + scene.energy)) % spacing;
    const shiftY = (t * 16) % spacing;
    for (let x = -spacing; x < W + spacing; x += spacing) {{
      ctx.beginPath();
      ctx.moveTo(x + shiftX, 0);
      ctx.lineTo(x + shiftX, H);
      ctx.stroke();
    }}
    for (let y = -spacing; y < H + spacing; y += spacing) {{
      ctx.beginPath();
      ctx.moveTo(0, y + shiftY);
      ctx.lineTo(W, y + shiftY);
      ctx.stroke();
    }}
    ctx.restore();

    // Waveform energy ribbon for wave_visualizer / outro / energetic scenes
    const waveCount = scene.archetype === "wave_visualizer" ? 4 : 2;
    for (let k = 0; k < waveCount; k++) {{
      ctx.beginPath();
      const baseY = H * (scene.archetype === "wave_visualizer" ? 0.56 + (k - 1.5) * 0.08 : 0.80 + k * 0.04);
      const amp = U * (scene.archetype === "wave_visualizer" ? 7.5 : 3.2) * (0.75 + 0.25 * Math.sin(t * 2 + k));
      for (let x = 0; x <= W; x += 24) {{
        const nx = x / W;
        const y = baseY
          + Math.sin(nx * Math.PI * (3 + k) + t * (1.8 + k * 0.45) + scene.index) * amp
          + Math.cos(nx * Math.PI * 6 - t * 1.3 + k) * (amp * 0.35);
        if (x === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }}
      ctx.strokeStyle = hexToRgba(k % 2 === 0 ? PAL.primary : PAL.accent, scene.archetype === "wave_visualizer" ? 0.42 : 0.16);
      ctx.lineWidth = scene.archetype === "wave_visualizer" ? 3.5 : 2.0;
      ctx.stroke();
    }}

    // Procedural floating connected particles
    const pts = [];
    for (const pt of particles) {{
      const px = ((pt.x + t * pt.speed * 0.28 + Math.sin(t * 0.5 + pt.phase) * 0.025) % 1 + 1) % 1;
      const py = ((pt.y - t * pt.speed * 0.18 + Math.cos(t * 0.4 + pt.phase) * 0.02) % 1 + 1) % 1;
      const x = px * W;
      const y = py * H;
      pts.push({{ x, y, pt }});

      const pulse = 0.72 + 0.28 * Math.sin(t * 2.4 + pt.phase);
      ctx.beginPath();
      ctx.arc(x, y, pt.r * pt.z * pulse, 0, Math.PI * 2);
      ctx.fillStyle = hexToRgba(pt.hue, 0.35 + 0.35 * pulse);
      ctx.fill();
    }}

    // Subtle constellation links
    const maxDist = Math.min(W, H) * 0.15;
    ctx.lineWidth = 1;
    for (let i = 0; i < Math.min(pts.length, 40); i++) {{
      for (let j = i + 1; j < Math.min(pts.length, 40); j++) {{
        const dx = pts[i].x - pts[j].x;
        const dy = pts[i].y - pts[j].y;
        const d = Math.hypot(dx, dy);
        if (d < maxDist) {{
          ctx.strokeStyle = hexToRgba(PAL.primary, (1 - d / maxDist) * 0.14);
          ctx.beginPath();
          ctx.moveTo(pts[i].x, pts[i].y);
          ctx.lineTo(pts[j].x, pts[j].y);
          ctx.stroke();
        }}
      }}
    }}

    // Orbital hero geometry in center background
    const cx = W * (PROFILE.layoutMode === "wide" ? 0.76 : 0.5);
    const cy = H * (PROFILE.layoutMode === "wide" ? 0.50 : 0.28);
    const baseR = U * (scene.archetype === "geometric_morph" || scene.archetype === "particle_cosmos" ? 26 : 18);
    geoLayer.innerHTML = `
      <g transform="translate(${{cx}}, ${{cy}})">
        <circle r="${{baseR * (0.95 + 0.08 * Math.sin(t * 1.4))}}" fill="none" stroke="${{hexToRgba(PAL.primary, 0.22)}}" stroke-width="2" stroke-dasharray="14 10" transform="rotate(${{(t * 18) % 360}})" />
        <circle r="${{baseR * 1.28}}" fill="none" stroke="${{hexToRgba(PAL.accent, 0.15)}}" stroke-width="1.5" stroke-dasharray="4 14" transform="rotate(${{(-t * 12) % 360}})" />
        <polygon points="${{Array.from({{ length: 6 }}, (_, k) => {{
          const ang = (k / 6) * Math.PI * 2 + t * 0.35 + scene.index * 0.4;
          const rr = baseR * (0.68 + 0.12 * Math.sin(t * 2 + k));
          return `${{(Math.cos(ang) * rr).toFixed(1)}},${{(Math.sin(ang) * rr).toFixed(1)}}`;
        }}).join(" ")}}" fill="${{hexToRgba(PAL.primary, 0.06)}}" stroke="${{hexToRgba(PAL.secondary, 0.30)}}" stroke-width="2" />
      </g>
    `;
  }}

  function renderSceneContent(scene, localFrame, localP, enter, exit) {{
    const slideY = (1 - enter) * U * 5.2 - exit * U * 3.0;
    const opacity = Math.min(1, enter * 1.15) * (1 - exit * 0.9);
    const scale = 0.96 + 0.04 * enter;
    const baseStyle = `opacity:${{opacity.toFixed(4)}};transform:translate3d(0,${{slideY.toFixed(2)}}px,0) scale(${{scale.toFixed(4)}});`;

    const isCentered = ["kinetic_title", "editorial_quote", "chapter_card", "outro_cta", "particle_cosmos", "wave_visualizer"].includes(scene.archetype);

    if (scene.archetype === "data_infographic" || scene.archetype === "split_comparison") {{
      const metrics = scene.metrics || [
        {{ label: "Frame Rate", value: 60, unit: "FPS" }},
        {{ label: "Audio Clock", value: 48, unit: "kHz" }},
        {{ label: "Sync Accuracy", value: 99, unit: "%" }},
        {{ label: "Quality Score", value: 96, unit: "pts" }}
      ];
      const metricHtml = metrics.map((m, i) => {{
        const mp = easeOutExpo(Math.max(0, Math.min(1, (localP - i * 0.07) * 2.4)));
        const shownVal = Math.round(m.value * mp);
        const pct = Math.min(100, Math.max(8, (m.value > 100 ? 92 : m.value) * mp));
        return `<div class="metric-card" style="opacity:${{mp.toFixed(3)}};transform:translateY(${{((1 - mp) * 20).toFixed(1)}}px)">
          <div class="metric-value">${{shownVal}}<span class="metric-unit">${{esc(m.unit || "")}}</span></div>
          <div class="metric-label">${{esc(m.label)}}</div>
          <div class="bar-track"><div class="bar-fill" style="width:${{pct.toFixed(1)}}%"></div></div>
        </div>`;
      }}).join("");

      return `<div class="scene-card" style="${{baseStyle}}">
        <div class="split-grid">
          <div style="display:flex;flex-direction:column;gap:calc(var(--unit)*2.4)">
            <div class="eyebrow"><span class="eyebrow-dot"></span>${{esc(scene.subtitle)}}</div>
            <h1 class="headline">${{esc(scene.title)}}</h1>
            <p class="body-copy">${{esc(scene.body)}}</p>
          </div>
          <div class="glass-panel">
            <div class="metrics-grid">${{metricHtml}}</div>
          </div>
        </div>
      </div>`;
    }}

    if (scene.archetype === "process_diagram") {{
      const steps = scene.highlights || ["Creative Brief", "Chromium 60 FPS", "Audio Mastering", "FFprobe QC"];
      const stepHtml = steps.map((label, i) => {{
        const sp = easeOutCubic(Math.max(0, Math.min(1, (localP - i * 0.08) * 2.6)));
        return `<div class="process-step" style="opacity:${{sp.toFixed(3)}};transform:translateY(${{((1 - sp) * 28).toFixed(1)}}px)">
          <div class="step-num">0${{i + 1}}</div>
          <div class="step-title">${{esc(label)}}</div>
        </div>`;
      }}).join("");

      return `<div class="scene-card" style="${{baseStyle}}">
        <div class="eyebrow"><span class="eyebrow-dot"></span>${{esc(scene.subtitle)}}</div>
        <h1 class="headline">${{esc(scene.title)}}</h1>
        <div class="process-list">${{stepHtml}}</div>
      </div>`;
    }}

    if (scene.archetype === "editorial_quote") {{
      return `<div class="scene-card" style="align-items:center;text-align:center;${{baseStyle}}">
        <div class="quote-mark">“</div>
        <h1 class="headline headline-centered" style="max-width:16ch">${{esc(scene.body || scene.title)}}</h1>
        <div class="eyebrow"><span class="eyebrow-dot"></span>${{esc(scene.subtitle)}}</div>
      </div>`;
    }}

    if (scene.archetype === "outro_cta") {{
      return `<div class="scene-card" style="align-items:center;text-align:center;${{baseStyle}}">
        <div class="eyebrow"><span class="eyebrow-dot"></span>${{esc(scene.subtitle)}}</div>
        <h1 class="headline headline-centered">${{esc(scene.title)}}</h1>
        <p class="body-copy" style="margin-inline:auto">${{esc(scene.body || "Zero-install pure-generative cloud video production operated by AI agents via MCP.")}}</p>
        <div class="cta-pill">▶ RENDERKITFRAM · 60 FPS CFR</div>
      </div>`;
    }}

    return `<div class="scene-card" style="${{isCentered ? "align-items:center;text-align:center;" : ""}}${{baseStyle}}">
      <div class="eyebrow"><span class="eyebrow-dot"></span>${{esc(scene.subtitle)}}</div>
      <h1 class="headline ${{isCentered ? "headline-centered" : ""}}">${{esc(scene.title)}}</h1>
      <p class="body-copy" style="${{isCentered ? "margin-inline:auto;" : ""}}">${{esc(scene.body)}}</p>
    </div>`;
  }}

  function renderFrame(frame) {{
    const clampedFrame = Math.max(0, Math.min(TOTAL_FRAMES - 1, Math.round(frame)));
    const scene = findScene(clampedFrame);
    const localFrame = clampedFrame - scene.startFrame;
    const localP = scene.durationFrames > 1 ? localFrame / (scene.durationFrames - 1) : 1;
    const transFrames = Math.max(6, Math.min(scene.transitionDurationFrames || 18, Math.floor(scene.durationFrames / 3)));

    const enter = easeOutCubic(Math.min(1, localFrame / transFrames));
    const exit = scene.index < MANIFEST.scenes.length - 1
      ? easeInOutQuad(Math.max(0, (localFrame - (scene.durationFrames - transFrames)) / transFrames))
      : 0;

    renderBackground(clampedFrame, scene, localP);
    shell.innerHTML = renderSceneContent(scene, localFrame, localP, enter, exit);

    // Subtle flash/glow curtain on transition boundaries
    if (localFrame < transFrames && scene.index > 0) {{
      const a = (1 - localFrame / transFrames) * 0.28;
      curtain.style.background = `radial-gradient(circle at 50% 50%, ${{hexToRgba(PAL.primary, a)}}, rgba(0,0,0,${{a * 1.4}}))`;
      curtain.style.opacity = "1";
    }} else {{
      curtain.style.opacity = "0";
    }}

    // HUD updates
    const globalP = TOTAL_FRAMES > 1 ? (clampedFrame / (TOTAL_FRAMES - 1)) * 100 : 100;
    timelineFill.style.width = `${{globalP.toFixed(2)}}%`;
    hudScene.textContent = `SCENE ${{String(scene.index + 1).padStart(2, "0")}} / ${{String(MANIFEST.scenes.length).padStart(2, "0")}} · ${{scene.archetype.replace(/_/g, " ").toUpperCase()}}`;
    hudTC.textContent = `${{formatTC(clampedFrame)}} · F${{String(clampedFrame).padStart(4, "0")}}`;

    // Live burned-in captions synced to narration segments
    const activeNar = (MANIFEST.audio?.narration?.segments || []).find(
      (n) => clampedFrame >= n.startFrame && clampedFrame < n.endFrame
    );
    if (activeNar && MANIFEST.audio?.narration?.enabled) {{
      subBar.style.display = "block";
      subText.textContent = activeNar.text;
    }} else {{
      subBar.style.display = "none";
    }}

    return {{ frame: clampedFrame, sceneId: scene.id, width: W, height: H, fps: FPS }};
  }}

  window.__RKF_SEEK__ = renderFrame;
  window.__RKF_READY__ = true;
  renderFrame(0);
}})();
</script>
</body>
</html>
"""
