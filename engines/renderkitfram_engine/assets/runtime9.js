/* renderkitfram runtime v9 — THE FOURTH DIMENSION + MOTION-DESIGN LAYER (v3.5).
 *   hyperdimensional   true 4D geometry (tesseract, 16-cell, 24-cell, 120-cell, 5-cell, hypersphere) rotating through
 *                      the six rotation planes of 4-space and projected 4D → 3D → 2D with depth-graded glow
 *   fractal_3d         raymarched 3D fractals in GLSL: mandelbulb, quaternion Julia set, Menger sponge
 *   kinetic_captions   word-by-word pop captions (the social-video format): boxed / plain / outline, highlights, beat-synced
 *   hud_scifi          animated sci-fi HUD: rotating rings, ticks, radar sweep, brackets, leader-line labels, readouts
 *   logo_sting         brand reveal: mask-wipe wordmark / monogram, gradient light sweep, particle burst, shine ring
 *   split_flap_board   airport split-flap board: every cell flips through the alphabet into place
 *   extrude_text       pseudo-3D extruded display type with a travelling specular sweep and slow 3D drift
 *   shape_choreography a grid of shapes dancing to a field (wave, ripple, spiral, pulse, checkers)
 *   orbit_system       2.5D orbital system: a glowing core, tilted orbits, travelling nodes with trails and labels
 *   marquee_wall       rows of giant outlined type scrolling in alternating directions behind a statement
 * Loaded after runtime8.js. Every kind is a pure function of the frame index. */
(() => {
  "use strict";
  const C = window.__RKF_CORE__;
  if (!C) return;
  const { W, H, U, FPS, PAL, LAYOUT, LIGHT, clamp, lerp, easeOutCubic, easeInOutQuad, easeOutExpo, easeOutBack, easeInOutCubic, mulberry32, hashFrame, hexToRgb, rgba, mix, esc, fmtNum, u, fs, splitWords, kineticWords, fadeUp, AUDIO, lib } = C;
  const R = C.register, DOC = C.doc;
  const TAU = Math.PI * 2;
  const num = (v, d) => (v == null || isNaN(Number(v)) ? d : Number(v));
  const clampv = (v, lo, hi, d) => (v == null || isNaN(Number(v)) ? d : Math.max(lo, Math.min(hi, Number(v))));
  const P3 = () => [PAL.primary, PAL.secondary, PAL.accent];
  const SCRIM = LIGHT ? "rgba(255,255,255," : "rgba(0,0,0,";
  const INK = LIGHT ? "#ffffff" : "#000000";
  const mixA = (a, b, t, al) => { const A = hexToRgb(a), B = hexToRgb(b); return `rgba(${Math.round(lerp(A[0], B[0], t))},${Math.round(lerp(A[1], B[1], t))},${Math.round(lerp(A[2], B[2], t))},${al})`; }; // rgba() takes hex only; mix() returns rgb()
  const beat = (sc, lf) => (AUDIO.has ? AUDIO.beat(sc.startFrame + lf) : 0);
  const lvl = (sc, lf) => (AUDIO.has ? AUDIO.level(sc.startFrame + lf) : 0);
  const spring = (x, o = 1.0) => { x = clamp(x); if (x <= 0) return 0; if (x >= 1) return 1; const env = Math.exp(-4.2 * x); return 1 + Math.sin((x * 1.9 - 0.35) * Math.PI) * 0.18 * o * env - Math.exp(-9 * x) * 0.02; };

  // ---------------------------------------------------------------- shared full-frame canvas plumbing
  function caption(sc, lp, o = {}) {
    const p = clamp((lp - (o.delay || 0)) / (o.dur || 0.32));
    const pos = o.pos || "bottom";
    const size = num(o.size, fs(4.6, 5.0, 4.2, 4.4));
    return `<div class="cap-block ${pos}"><div class="stack" style="align-items:${LAYOUT === "wide" ? "flex-start" : "center"};text-align:${LAYOUT === "wide" ? "left" : "center"}">${sc.subtitle ? `<div class="eyebrow" style="${fadeUp(p * 1.2)}"><span class="dot"></span>${esc(sc.subtitle)}</div>` : ""}${sc.title ? `<div class="h" style="font-size:${u(size)};max-width:${LAYOUT === "wide" ? 22 : 14}ch">${kineticWords(splitWords(sc.title), p, { rise: 1.6 })}</div>` : ""}${sc.body ? `<p class="body" style="${fadeUp(clamp((p - 0.15) / 0.3))};text-align:inherit;max-width:${LAYOUT === "wide" ? 56 : 36}ch">${esc(sc.body)}</p>` : ""}</div></div>`;
  }
  function canvasKind(kind, desc, params, draw, opts = {}) {
    DOC(kind, desc, params, opts.libs || []);
    R(kind, (sc, lf, lp, en, st) => {
      st.capOpts = opts.capSize === 0 ? null : { pos: sc.visual.caption || opts.cap || "bottom", delay: 0.1, size: opts.capSize || fs(4.6, 5.0, 4.2, 4.4) };
      st.after = () => { st.canvas = C.content.querySelector(".full-wrap canvas"); st.ctx = st.canvas.getContext("2d"); st.capEl = C.content.querySelector(".full-wrap .cap-block"); };
      st.frame = (lf2, lp2) => {
        const canvas = st.canvas; if (!canvas) return;
        const ctx = st.ctx;
        ctx.setTransform(1, 0, 0, 1, 0, 0); ctx.globalCompositeOperation = "source-over"; ctx.globalAlpha = 1; ctx.filter = "none"; ctx.shadowBlur = 0; ctx.setLineDash([]);
        ctx.clearRect(0, 0, canvas.width, canvas.height);
        try { draw(ctx, sc, lf2, lp2, st, canvas); } catch (e) { window.__RKF_ERRORS__.push(`${kind}: ${e && (e.stack || e.message)}`); }
        if (st.capEl && st.capOpts) { st.capEl.outerHTML = caption(sc, lp2, st.capOpts); st.capEl = C.content.querySelector(".full-wrap .cap-block"); }
      };
      const scale = clamp(num(sc.visual.renderScale, opts.scale || 1), 0.1, 1);
      const cw = Math.max(2, Math.round(W * scale)), ch = Math.max(2, Math.round(H * scale));
      return `<div class="full-wrap"><canvas class="full gen-canvas ${kind}" width="${cw}" height="${ch}"></canvas>${st.capOpts ? caption(sc, lp, st.capOpts) : ""}</div>`;
    }, { live: false });
  }

  // ================================================================ 1. HYPERDIMENSIONAL (4D)
  const SHAPES4 = {};
  function build4(name) {
    if (SHAPES4[name]) return SHAPES4[name];
    let V = [], E = [];
    const key = (v) => v.join(",");
    if (name === "tesseract") { for (let i = 0; i < 16; i++) V.push([0, 1, 2, 3].map((b) => ((i >> b) & 1 ? 0.5 : -0.5))); }
    else if (name === "16cell") { for (let a = 0; a < 4; a++) for (const s of [-1, 1]) { const v = [0, 0, 0, 0]; v[a] = s * 0.75; V.push(v); } }
    else if (name === "24cell") { for (let a = 0; a < 4; a++) for (let b = a + 1; b < 4; b++) for (const sa of [-1, 1]) for (const sb of [-1, 1]) { const v = [0, 0, 0, 0]; v[a] = sa * 0.55; v[b] = sb * 0.55; V.push(v); } }
    else if (name === "5cell") { const r5 = Math.sqrt(5); V = [[1, 1, 1, -1 / r5], [1, -1, -1, -1 / r5], [-1, 1, -1, -1 / r5], [-1, -1, 1, -1 / r5], [0, 0, 0, r5 - 1 / r5]]; }   // regular 4-simplex (edge 2√2)
    else if (name === "120cell") {
      // The 120-cell is the dual of the 600-cell: its 600 vertices are the centres of the 600-cell's 600 tetrahedral
      // cells. 600-cell (circumradius 1): 16 half-coordinates, 8 unit axes, and the even permutations of (φ, 1, 1/φ, 0)/2.
      const p = (1 + Math.sqrt(5)) / 2, V6 = [];
      for (let i = 0; i < 16; i++) V6.push([0, 1, 2, 3].map((b) => ((i >> b) & 1 ? 0.5 : -0.5)));
      for (let a = 0; a < 4; a++) for (const sg of [-1, 1]) { const v = [0, 0, 0, 0]; v[a] = sg; V6.push(v); }
      const base = [p / 2, 1 / 2, 1 / (2 * p), 0];
      for (const perm of [[0, 1, 2, 3], [0, 2, 3, 1], [0, 3, 1, 2], [1, 0, 3, 2], [1, 2, 0, 3], [1, 3, 2, 0], [2, 0, 1, 3], [2, 1, 3, 0], [2, 3, 0, 1], [3, 0, 2, 1], [3, 1, 0, 2], [3, 2, 1, 0]])
        for (const s0 of [-1, 1]) for (const s1 of [-1, 1]) for (const s2 of [-1, 1]) { const v = [0, 0, 0, 0]; v[perm[0]] = s0 * base[0]; v[perm[1]] = s1 * base[1]; v[perm[2]] = s2 * base[2]; V6.push(v); }
      const L = 1 / p, adj = V6.map(() => new Set());
      for (let i = 0; i < V6.length; i++) for (let j = i + 1; j < V6.length; j++) { let d = 0; for (let k = 0; k < 4; k++) d += (V6[i][k] - V6[j][k]) ** 2; if (Math.abs(Math.sqrt(d) - L) < 1e-3 * L) { adj[i].add(j); adj[j].add(i); } }
      const cells = new Set();
      for (let i = 0; i < V6.length; i++) for (const j of adj[i]) {
        if (j < i) continue;
        const common = [...adj[i]].filter((x) => adj[j].has(x) && x > j);
        for (let a = 0; a < common.length; a++) for (let b = a + 1; b < common.length; b++) if (adj[common[a]].has(common[b])) cells.add([i, j, common[a], common[b]].sort((x, y) => x - y).join(","));
      }
      for (const key of cells.keys()) { const q = key.split(",").map(Number); V.push([0, 1, 2, 3].map((k) => (V6[q[0]][k] + V6[q[1]][k] + V6[q[2]][k] + V6[q[3]][k]) / 4)); }
    }
    const seen = new Set(); const V2 = [];
    for (const v of V) { const k = key(v.map((x) => x.toFixed(5))); if (!seen.has(k)) { seen.add(k); V2.push(v); } }
    V = V2;
    if (name === "5cell") { for (let i = 0; i < V.length; i++) for (let j = i + 1; j < V.length; j++) E.push([i, j]); }
    else if (name === "120cell") { let dmin = 9; for (let i = 0; i < V.length; i++) for (let j = i + 1; j < V.length; j++) { let d = 0; for (let k = 0; k < 4; k++) d += (V[i][k] - V[j][k]) ** 2; dmin = Math.min(dmin, Math.sqrt(d)); } for (let i = 0; i < V.length; i++) for (let j = i + 1; j < V.length; j++) { let d = 0; for (let k = 0; k < 4; k++) d += (V[i][k] - V[j][k]) ** 2; if (Math.sqrt(d) < dmin * 1.05) E.push([i, j]); } }
    else if (name === "16cell") { for (let i = 0; i < V.length; i++) for (let j = i + 1; j < V.length; j++) { let opp = true; for (let k = 0; k < 4; k++) if (V[i][k] + V[j][k] !== 0) opp = false; if (!opp) E.push([i, j]); } }
    else { const dmin = { tesseract: 1.08, "24cell": 1.08, "120cell": 0.42, "5cell": 1.4 }[name] || 1.08; /* edge length of the unit-radius polytope × 1.08 */ for (let i = 0; i < V.length; i++) for (let j = i + 1; j < V.length; j++) { let d = 0; for (let k = 0; k < 4; k++) d += (V[i][k] - V[j][k]) ** 2; d = Math.sqrt(d); if (d < dmin) E.push([i, j]); } }
    const rmax = Math.max(...V.map((v) => Math.hypot(...v)));
    V = V.map((v) => v.map((x) => x / rmax));
    SHAPES4[name] = { V, E };
    return SHAPES4[name];
  }
  window.__RKF_CORE__.build4 = build4;   // exported for the geometry test (vertex / edge counts, regular edges)
  canvasKind("hyperdimensional", "True 4D geometry: a tesseract (hypercube), 16-cell, 24-cell, 120-cell, 5-cell or hypersphere rotated through the six rotation planes of four-dimensional space and projected 4D → 3D → 2D with depth-graded glow, motion trails and beat-synced rotation. The shape continuously turns 'inside out' — a rotation only possible in 4D.", "visual.shape=tesseract|16cell|24cell|120cell|5cell|hypersphere,visual.spin=[xy,zw,xw,yz] (the planes to rotate in) or four speeds,visual.size,visual.glow,visual.trails,visual.points,visual.react,visual.colorMode=depth|palette|mono,renderScale", (ctx, sc, lf, lp, st) => {
    const v = sc.visual, t = lf / FPS, wide = LAYOUT === "wide";
    const shape = ["tesseract", "16cell", "24cell", "120cell", "5cell", "hypersphere"].includes(v.shape) ? v.shape : "tesseract";
    // visual.spin is either the names of the rotation planes to use (xy, zw, xw, yz) or four speeds for them
    // (in that order). Named planes rotate alone — a single zw rotation is the classic "turning inside out".
    // a round polytope such as the 120-cell is projected orthographically from 4-space: with a perspective, the
    // vertices near the camera in 4-space are magnified 3.7× against the far ones and its 720 edges fly apart
    const dense = shape === "120cell";
    const PLANES = ["xy", "zw", "xw", "yz"], DEF_SPIN = [0.21, 0.33, 0.17, 0.11];
    const rawSpin = Array.isArray(v.spin) ? v.spin : [];
    let spin = rawSpin.some((x) => typeof x === "string" || Number.isNaN(Number(x)))
      ? PLANES.map((pl, i) => (rawSpin.map((x) => String(x).toLowerCase()).includes(pl) ? DEF_SPIN[i] : 0))
      : PLANES.map((_pl, i) => num(rawSpin[i], DEF_SPIN[i]));
    if (!spin.some((x) => x !== 0)) spin = DEF_SPIN;
    const react = num(v.react, 0.6), b = react * beat(sc, lf), l = react * lvl(sc, lf);
    const tt = t * (1 + 0.35 * l);
    const a1 = tt * spin[0] * TAU, a2 = tt * spin[1] * TAU, a3 = tt * spin[2] * TAU, a4 = tt * spin[3] * TAU;
    const size = Math.min(W, H) * num(v.size, wide ? 0.47 : 0.5) * (shape === "120cell" ? 0.55 : 1)   // round: its full radius projects outward, unlike a tesseract's corners * (1 + 0.06 * b) * easeOutBack(clamp(lp / 0.25), 1.2);
    const cx = W / 2, cy = H * (wide ? 0.5 : 0.46), k = clamp(lp * 3);
    const rot = (p, i, j, a) => { const c = Math.cos(a), s = Math.sin(a), x = p[i], y = p[j]; p[i] = c * x - s * y; p[j] = s * x + c * y; };
    const project = (p, phase) => { // 4D rotation → perspective to 3D → perspective to 2D
      const q = p.slice();
      rot(q, 0, 1, a1 + phase); rot(q, 2, 3, a2 + phase * 1.3); rot(q, 0, 3, a3 - phase * 0.7); rot(q, 1, 2, a4 + phase * 0.5);
      const dw = 1.6, s4 = dense ? 0.85 : 1 / (dw - q[3] * 0.6);   // dense: orthographic in 4-space — a clean round wireframe
      let x = q[0] * s4, y = q[1] * s4, z = q[2] * s4;
      const yaw = Math.sin(t * 0.25) * 0.5, pitch = 0.35 + Math.cos(t * 0.2) * 0.2;
      let x2 = x * Math.cos(yaw) - z * Math.sin(yaw), z2 = x * Math.sin(yaw) + z * Math.cos(yaw);
      let y2 = y * Math.cos(pitch) - z2 * Math.sin(pitch), z3 = y * Math.sin(pitch) + z2 * Math.cos(pitch);
      const dz = 1.15, s3 = 1 / (dz - z3 * 0.2);
      return [cx + x2 * size * s3, cy + y2 * size * s3, q[3], z3, s3];
    };
    const mode = v.colorMode || "depth", cols = P3();
    const colFor = (d) => { // d in [-1, 1]: far → near
      const white = LIGHT ? "#000000" : "#ffffff";
      if (mode === "mono") return mixA(PAL.text, white, (d + 1) / 2, 1);
      if (mode === "palette") return mixA(cols[0], cols[2], 0.5 + 0.5 * d, 1);
      return d < 0 ? mixA(PAL.secondary, PAL.primary, 0.5 + d, 1) : mixA(PAL.primary, white, d * 0.75, 1);
    };
    ctx.globalCompositeOperation = "lighter";
    ctx.lineCap = "round";
    if (shape === "hypersphere") {
      const n = Math.round(clampv(v.points, 40, 900, 420)), g = Math.PI * (3 - Math.sqrt(5));
      if (!st.sph) st.sph = Array.from({ length: n }, (_, i) => { const y = 1 - (2 * i + 1) / n, r = Math.sqrt(1 - y * y), th = g * i, p = Math.PI * (3 - Math.sqrt(5)); const yy = (i % 7) / 7 * 2 - 1; return [Math.cos(th) * r * Math.sqrt(1 - yy * yy), y * Math.sqrt(1 - yy * yy), Math.sin(th) * r * Math.sqrt(1 - yy * yy), yy]; });
      const pts = st.sph.map((p) => project(p, 0)).sort((a, b) => a[3] - b[3]);
      for (const [x, y, w, z, s] of pts) { const d = clamp(w * 0.5 + z * 0.5, -1, 1); ctx.fillStyle = colFor(d).replace(/,[\d.]+\)$/, `,${((0.3 + 0.6 * (d + 1) / 2) * k).toFixed(3)})`); ctx.beginPath(); ctx.arc(x, y, (0.9 + 2.4 * (d + 1) / 2) * U * 0.28 * s, 0, TAU); ctx.fill(); }
      for (let ring = 0; ring < 6; ring++) { // great circles in the six rotation planes
        const [i, j] = [[0, 1], [2, 3], [0, 3], [1, 2], [0, 2], [1, 3]][ring];
        ctx.beginPath(); let first = true;
        for (let s = 0; s <= 96; s++) { const a = s / 96 * TAU, p = [0, 0, 0, 0]; p[i] = Math.cos(a); p[j] = Math.sin(a); const [x, y, w, z] = project(p, 0); if (first) { ctx.moveTo(x, y); first = false; } else ctx.lineTo(x, y); }
        ctx.strokeStyle = rgba(cols[ring % 3], 0.22 * k); ctx.lineWidth = U * 0.12; ctx.stroke();
      }
    } else {
      const { V, E } = build4(shape);
      // dense shapes (the 120-cell has 1,200 edges): no ghost trails — a phase offset scatters them across the frame —
      // and a lower per-edge alpha so additive blending keeps the palette instead of blowing out to white
      const dense = shape === "120cell", edgeAlpha = Math.min(1, Math.sqrt(96 / Math.max(E.length, 96)));
      const ghosts = v.trails && !dense ? [0.05, 0.11] : [0];
      const drawPass = (phase, alphaMul, lwMul, dots = true) => {
        const proj = V.map((p) => project(p, phase));
        const segs = E.map(([i, j]) => [proj[i], proj[j]]).sort((a, b) => (a[0][3] + a[1][3]) - (b[0][3] + b[1][3]));
        for (const [a, c] of segs) {
          const d = clamp(((a[2] + c[2]) * 0.5 + (a[3] + c[3]) * 0.5), -1, 1);
          const near = (d + 1) / 2;
          ctx.strokeStyle = colFor(d).replace(/,[\d.]+\)$/, `,${((0.35 + 0.65 * near) * alphaMul * edgeAlpha * k).toFixed(3)})`);
          ctx.lineWidth = (U * (0.3 + 0.5 * near) * (dense ? 0.7 : 1)) * lwMul;
          ctx.beginPath(); ctx.moveTo(a[0], a[1]); ctx.lineTo(c[0], c[1]); ctx.stroke();
        }
        if (phase === 0 && dots) for (const [x, y, w, z, s] of proj) { const d = clamp(w * 0.5 + z * 0.5, -1, 1), near = (d + 1) / 2; ctx.fillStyle = rgba(LIGHT ? INK : "#ffffff", (0.35 + 0.55 * near) * k); ctx.beginPath(); ctx.arc(x, y, U * (0.14 + 0.34 * near) * (shape === "120cell" ? 0.7 : 1), 0, TAU); ctx.fill(); }
      };
      for (let g = ghosts.length - 1; g >= 0; g--) drawPass(ghosts[g], g ? 0.22 / g : 1, g ? 0.6 : 1);
      if (v.glow !== false) { // the glow is an additive halo of two wide, faint strokes; canvas shadowBlur cost 400–900 ms a frame in a software GPU
        const gs = num(v.glow, 1);
        drawPass(0, 0.07 * gs, 3.6, false); drawPass(0, 0.10 * gs, 2.0, false);
      }
    }
    ctx.globalCompositeOperation = "source-over";
    const label = `${shape === "hypersphere" ? "3-SPHERE" : shape.toUpperCase()} · ROTATING IN 4D`;
    ctx.font = `600 ${U * 1.05}px 'JetBrains Mono', ui-monospace, monospace`;
    ctx.fillStyle = rgba(PAL.text, 0.55 * k); ctx.textAlign = "center"; ctx.textBaseline = "middle";
    ctx.fillText(label, cx, cy + size * (shape === "120cell" ? 1.25 : 1.15) + U * 1.2);
  }, { cap: "bottom", scale: 1 });

  // ================================================================ 2. FRACTAL 3D (GLSL raymarch)
  // The raymarcher is specialised per fractal at build time (one small program per mode instead of one program
  // that branches between four): a software GL pipeline such as SwiftShader compiles the whole fragment shader as
  // one routine, so every removed branch and uniform makes every mode cheaper.
  const FRACTAL_HEAD = `
    uniform float uPower; uniform vec3 uJuliaC; uniform float uGlow;
    vec2 rot(vec2 p, float a) { float c = cos(a), s = sin(a); return vec2(c * p.x - s * p.y, s * p.x + c * p.y); }`;
  // Mandelbulb in its own number system (White–Nylander triplex algebra): a triplex is (sinθ cosφ, sinθ sinφ, cosθ)
  // scaled by r and its angles add under multiplication, so a power of two is a chain of squarings — square roots and
  // multiply-adds instead of acos / atan / pow / sin / cos per iteration. The same set, a fraction of the work.
  const BULB_FAST = (sq, P) => `
    vec3 sq3(vec3 z) { float x2 = z.x * z.x, y2 = z.y * z.y, z2 = z.z * z.z, s = sqrt(x2 + y2) + 1e-9; return vec3(2.0 * z.z * (x2 - y2) / s, 4.0 * z.z * z.x * z.y / s, z2 - x2 - y2); }
    float map(vec3 p) {
      p.xz = rot(p.xz, iTime * 0.12); p.xy = rot(p.xy, 0.35 + 0.1 * sin(iTime * 0.2));
      vec3 z = p; float dr = 1.0, r = 0.0;
      for (int i = 0; i < 9; i++) {
        r = length(z); if (r > 2.0) break;
        vec3 zn = ${sq};
        dr = ${P}.0 * sqrt(dot(zn, zn) / max(dot(z, z), 1e-20)) * dr + 1.0;
        z = zn + p;
      }
      return 0.5 * log(r) * r / dr;
    }`;
  const BULB_TRIG = `
    float map(vec3 p) {
      p.xz = rot(p.xz, iTime * 0.12); p.xy = rot(p.xy, 0.35 + 0.1 * sin(iTime * 0.2));
      vec3 z = p; float dr = 1.0, r = 0.0;
      for (int i = 0; i < 9; i++) { r = length(z); if (r > 2.0) break; float th = acos(clamp(z.z / r, -1.0, 1.0)) * uPower, ph = atan(z.y, z.x) * uPower; dr = pow(r, uPower - 1.0) * uPower * dr + 1.0; float zr = pow(r, uPower); z = zr * vec3(sin(th) * cos(ph), sin(ph) * sin(th), cos(th)) + p; }
      return 0.5 * log(r) * r / dr;
    }`;
  const JULIA_GLSL = `
    float map(vec3 p) {
      p.xz = rot(p.xz, iTime * 0.12); p.xy = rot(p.xy, 0.35 + 0.1 * sin(iTime * 0.2));
      vec4 z = vec4(p, 0.0); float dr = 1.0, r = 0.0; vec4 c = vec4(uJuliaC, 0.0);
      for (int i = 0; i < 10; i++) { r = length(z); if (r > 2.0) break; dr = 2.0 * r * dr + 1.0; z = vec4(z.x * z.x - dot(z.yzw, z.yzw), 2.0 * z.x * z.yzw) + c; }
      return 0.5 * log(r) * r / dr;
    }`;
  const MENGER_GLSL = `
    float map(vec3 p) {
      p.xz = rot(p.xz, iTime * 0.12); p.xy = rot(p.xy, 0.35 + 0.1 * sin(iTime * 0.2));
      float d = max(abs(p.x) - 1.0, max(abs(p.y) - 1.0, abs(p.z) - 1.0)); float s = 1.0;
      for (int m = 0; m < 4; m++) { vec3 a = mod(p * s, 2.0) - 1.0; s *= 3.0; vec3 r = abs(1.0 - 3.0 * abs(a)); float da = max(r.x, r.y), db = max(r.y, r.z), dc = max(r.z, r.x); float c = (min(da, min(db, dc)) - 1.0) / s; d = max(d, c); }
      return d * 0.9;
    }`;

  const FRACTAL_TAIL = (bR) => `
    vec3 normalAt(vec3 p) { vec2 e = vec2(0.0008, -0.0008); return normalize(e.xyy * map(p + e.xyy) + e.yyx * map(p + e.yyx) + e.yxy * map(p + e.yxy) + e.xxx * map(p + e.xxx)); }
    void mainImage(out vec4 fragColor, in vec2 fragCoord) {
      vec2 uv = (fragCoord - 0.5 * iResolution.xy) / iResolution.y;
      float boost = 1.0 + iAudio.w * 0.08 * iProgress;
      vec3 ro = vec3(0.0, 0.2, -3.1) / boost, rd = normalize(vec3(uv, 1.6));
      vec3 bg = mix(iPalette[1] * 0.07, iPalette[0] * 0.025, uv.y + 0.5) * (1.0 - 0.45 * length(uv));
      vec3 col = bg;
      // Every fractal lies inside a bounding sphere around the origin (each mode rotates about the origin, so the
      // bound holds while it turns): a ray that misses it is background at once, a ray that hits it starts marching
      // at the entry point and stops at the exit — the same image for a fraction of the work.
      float hb = dot(ro, rd), disc = hb * hb - (dot(ro, ro) - ${bR} * ${bR});
      if (disc > 0.0) {
        float sq = sqrt(disc), t0 = max(0.0, -hb - sq), t1 = min(6.0, -hb + sq);
        float t = t0, d; int steps = 0; bool hit = false;
        for (int i = 0; i < 72; i++) { if (t > t1) break; vec3 p = ro + rd * t; d = map(p); if (d < 0.0006) { hit = true; break; } t += d * 0.9; steps = i; }
        if (hit) {
          vec3 p = ro + rd * t, n = normalAt(p), ldir = normalize(vec3(0.6, 0.8, -0.5));
          float dif = clamp(dot(n, ldir), 0.0, 1.0), rim = pow(1.0 - clamp(dot(n, -rd), 0.0, 1.0), 3.0);
          float trap = clamp(t * 0.35 + 0.3 * sin(p.x * 2.0 + p.y * 1.3), 0.0, 1.0);
          vec3 base = mix(iPalette[0], iPalette[2], trap); base = mix(base, iPalette[1], 0.35 * (0.5 + 0.5 * sin(p.z * 3.0)));
          float ao = 1.0 - float(steps) / 68.0;
          vec3 lit = base * (0.25 + 0.9 * dif) * (0.5 + 0.5 * ao) + iPalette[2] * rim * 0.55 * uGlow + vec3(1.0) * pow(clamp(dot(reflect(-ldir, n), -rd), 0.0, 1.0), 24.0) * 0.5;
          col = mix(lit, bg, clamp(t / 6.0, 0.0, 1.0) * 0.6);
        }
      }
      col = pow(col, vec3(0.4545));
      fragColor = vec4(col, 1.0);
    }`;
  function fractalGLSL(mode, power) {
    const pn = Math.round(power), pow2 = Math.abs(power - pn) < 1e-6 && pn >= 2 && pn <= 16 && (pn & (pn - 1)) === 0;
    let map;
    if (mode === "mandelbulb") {
      const k = Math.log2(pn); let chain = "z"; for (let i = 0; i < k; i++) chain = `sq3(${chain})`;
      map = pow2 ? BULB_FAST(chain, pn) : BULB_TRIG;
    } else map = mode === "julia" ? JULIA_GLSL : MENGER_GLSL;
    const bR = mode === "mandelbulb" ? "1.6" : mode === "julia" ? "2.0" : "1.8";
    return FRACTAL_HEAD + map + FRACTAL_TAIL(bR);
  }
  DOC("fractal_3d", "Raymarched 3D fractal in GLSL: a mandelbulb, a 4D quaternion Julia set or a Menger sponge, orbit-lit with rim glow and palette from the film. Heavy: renders at renderScale 0.4 by default (lower it for speed, raise it for crispness).", "visual.fractal=mandelbulb|julia|menger,visual.power,visual.julia=[x,y,z],visual.glow,renderScale", ["three"]);
  R("fractal_3d", (sc, lf, lp, en, st) => {
    const v = sc.visual, f = v.fractal || {};
    const scale = clamp(num(v.renderScale, 0.4), 0.05, 1);
    st.capOpts = { pos: v.caption || "bottom", delay: 0.1 };
    st.after = () => {
      const canvas = C.content.querySelector(".full-wrap canvas"), capEl = C.content.querySelector(".full-wrap .cap-block");
      const T = lib("three"); if (!T || !canvas) { if (canvas) canvas.replaceWith(`<div class="lib-missing">three</div>`); return; }
      const cw = canvas.width, chh = canvas.height;
      const renderer = new T.WebGLRenderer({ canvas, antialias: false, alpha: false, preserveDrawingBuffer: true, powerPreference: "high-performance" });
      renderer.setPixelRatio(1); renderer.setSize(cw, chh, false);
      const scene = new T.Scene(), cam = new T.OrthographicCamera(-1, 1, 1, -1, 0, 1);
      const fv = sc.visual;
      const mode = ["mandelbulb", "julia", "menger"].includes(String(fv.fractal)) ? String(fv.fractal) : "mandelbulb";
      const uniforms = { iTime: { value: 0 }, iResolution: { value: new T.Vector2(cw, chh) }, iProgress: { value: 0 }, iAudio: { value: new T.Vector4(0, 0, 0, 0) }, uMode: { value: mode }, uPower: { value: num(fv.power, 8) }, uJuliaC: { value: new T.Vector3(...(Array.isArray(fv.julia) ? fv.julia : [-0.45, 0.55, 0.4])) }, uGlow: { value: num(fv.glow, 1) }, iPalette: { value: [PAL.primary, PAL.secondary, PAL.accent, PAL.text, PAL.muted || PAL.text].map((c) => { const [r, g, b] = hexToRgb(c); return new T.Vector3(r / 255, g / 255, b / 255); }) } };
      const frag = `precision highp float; uniform float iTime; uniform vec2 iResolution; uniform float iProgress; uniform vec4 iAudio; uniform vec3 iPalette[5]; varying vec2 vUv; ${fractalGLSL(mode, num(fv.power, 8))}\nvoid main() { mainImage(gl_FragColor, vUv * iResolution); }`;
      const material = new T.ShaderMaterial({ uniforms, vertexShader: "varying vec2 vUv; void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }", fragmentShader: frag, depthTest: false, depthWrite: false });
      const mesh = new T.Mesh(new T.PlaneGeometry(2, 2), material); scene.add(mesh);
      st.sh = { renderer, scene, cam, uniforms, capEl };
      st.dispose = () => { try { mesh.geometry.dispose(); material.dispose(); renderer.dispose(); renderer.forceContextLoss && renderer.forceContextLoss(); } catch (e) { /* ignore */ } };
    };
    st.frame = (lf2, lp2) => {
      const s = st.sh; if (!s) return;
      const fr = Math.max(12, Math.round(num(sc.visual.frameRate, 30)));
      const step = Math.floor(lf2 / (FPS / fr)) * (FPS / fr);
      // Speed: every shader input is taken at the quantised step, so on a 60 fps timeline half the frames have
      // exactly the inputs of the frame before — the WebGL frame is then reused instead of raymarched again
      const qf = Math.max(0, Math.min(sc.durationFrames - 1, step));
      if (s.lastStep === qf) { if (s.capEl) { s.capEl.outerHTML = caption(sc, lp2, st.capOpts); s.capEl = C.content.querySelector(".full-wrap .cap-block"); } return; }
      s.lastStep = qf;
      s.uniforms.iTime.value = (sc.startFrame + qf) / FPS; s.uniforms.iProgress.value = qf / Math.max(1, sc.durationFrames);
      s.uniforms.iAudio.value.set(AUDIO.level(sc.startFrame + qf), AUDIO.band(sc.startFrame + qf, "low"), AUDIO.band(sc.startFrame + qf, "mid"), AUDIO.beat(sc.startFrame + qf));
      if (s.capEl) { s.capEl.outerHTML = caption(sc, lp2, st.capOpts); s.capEl = C.content.querySelector(".full-wrap .cap-block"); }
      s.renderer.render(s.scene, s.cam);
    };
    const cw = Math.max(2, Math.round(W * scale)), ch = Math.max(2, Math.round(H * scale));
    return `<div class="full-wrap"><canvas class="full fractal-canvas" width="${cw}" height="${ch}"></canvas>${caption(sc, lp, st.capOpts)}</div>`;
  }, { live: false });

  // ================================================================ 3. KINETIC CAPTIONS
  R("kinetic_captions", (sc, lf, lp) => {
    const v = sc.visual || {}, t = lf / FPS, wide = LAYOUT === "wide";
    const text = String(v.text || sc.body || sc.title || "Every word lands");
    const words = splitWords(text).slice(0, 40);
    const style = ["boxed", "plain", "outline"].includes(v.style) ? v.style : "boxed";
    const hl = new Set((Array.isArray(v.highlight) ? v.highlight : []).map((w) => String(w).toLowerCase()));
    const size = num(v.size, wide ? 8.2 : 12.5);   // hooks are read on a phone: ~8 % of the height per line in 9:16
    const perLine = Math.round(clampv(v.wordsPerLine, 2, 6, wide ? 4 : 3));
    const lines = []; for (let i = 0; i < words.length; i += perLine) lines.push(words.slice(i, i + perLine));
    const lead = num(v.lead, 0.12); // fraction of the scene used before the first word and after the last
    const span = clamp(1 - 2 * lead, 0.2, 1), b = num(v.react, 0.5) * beat(sc, lf);
    const pos = v.position || "center";
    const linesHtml = lines.map((ln, li) => {
      const lh = ln.map((w, i) => {
        const idx = li * perLine + i, at = lead + span * (idx / Math.max(1, words.length - 1 || 1)) * 0.8;
        const p = spring(clamp((lp - at) / 0.08), 1.6);
        if (p <= 0) return `<span class="kc-w kc-hidden">${esc(w)}</span>`;
        const isHl = hl.has(w.toLowerCase().replace(/[^\p{L}\p{N}]/gu, "")) || (!hl.size && /^[\d.%x×+-]+$/u.test(w.replace(/[^\p{L}\p{N}%×+.\\-]/gu, "")) && /\d/.test(w));
        const rot = ((hashFrame(Math.round(at * 1000), idx) - 0.5) * 6).toFixed(2);
        const sc1 = (0.6 + 0.4 * p) * (1 + 0.08 * b);
        const cls = style === "outline" ? "kc-w kc-outline" : style === "plain" ? "kc-w kc-plain" : "kc-w";
        return `<span class="${cls}${isHl ? " kc-hl" : ""}" style="opacity:${Math.min(1, p * 2.2).toFixed(3)};transform:translate3d(0,${((1 - p) * U * 1.2).toFixed(2)}px,0) scale(${sc1.toFixed(4)}) rotate(${rot}deg)">${esc(w)}</span>`;
      }).join("");
      return `<div class="kc-line">${lh}</div>`;
    }).join("");
    const bar = v.progress !== false && sc.durationFrames > 60 ? `<div class="kc-bar" style="position:absolute;top:calc(var(--safe-top) + ${u(0.4)});left:calc(var(--safe-left) + ${u(2)});width:calc(100% - ${u(4)} - var(--safe-right));height:${u(0.5)};background:${rgba(PAL.text, 0.12)};border-radius:${u(1)};overflow:hidden"><div style="height:100%;width:${(lp * 100).toFixed(2)}%;background:linear-gradient(90deg,${PAL.primary},${PAL.accent})"></div></div>` : "";
    return `<div class="kc kc-${style}" style="position:absolute;inset:0;display:flex;flex-direction:column;justify-content:${pos === "bottom" ? "flex-end" : pos === "top" ? "flex-start" : "center"};align-items:center;padding:calc(var(--safe-top) + ${u(1)}) calc(var(--safe-left) + ${u(2)}) calc(var(--safe-bottom) + ${u(1)}) calc(var(--safe-right) + ${u(2)});font-size:${u(size)};--kc-accent:${PAL.accent};--kc-bg:${SCRIM}0.72)">${bar}<div class="kc-lines">${linesHtml}</div></div>`;
  });
  DOC("kinetic_captions", "Word-by-word pop captions — the social-video format: big bold words arrive one by one through the scene with a spring pop, highlighted key words in the accent colour, optional progress bar, beat-synced pulse. Styles: boxed (each word on a dark pill), plain, outline.", "title,body,visual.text,visual.style=boxed|plain|outline,visual.highlight[word],visual.size,visual.wordsPerLine,visual.lead,visual.position=center|bottom|top,visual.progress,visual.react");

  // ================================================================ 4. HUD SCI-FI
  canvasKind("hud_scifi", "Animated sci-fi HUD: rotating dashed rings with tick marks, a radar sweep with fading trail, corner brackets that converge, leader-line labels from items with live readouts and a beat-reactive core.", "visual.items[{label,value}],visual.rings,visual.sweep,visual.readouts,visual.react,visual.coreLabel", (ctx, sc, lf, lp, st) => {
    const v = sc.visual, t = lf / FPS, wide = LAYOUT === "wide";
    const items = (Array.isArray(v.items) ? v.items : [{ label: "SIGNAL", value: "98%" }, { label: "ORBIT", value: "STABLE" }, { label: "CORE", value: "ONLINE" }, { label: "VECTOR", value: "0.42" }]).slice(0, 8).map((it) => (typeof it === "object" ? it : { label: String(it) }));
    const cols = P3(), b = num(v.react, 0.6) * beat(sc, lf), k = easeOutCubic(clamp(lp / 0.3));
    const cx = W / 2, cy = H * (wide ? 0.5 : 0.44), R0 = Math.min(W, H) * num(v.rings === false ? 0 : 0.3, 0.3) * (1 + 0.04 * b) * k;
    ctx.lineCap = "round";
    const nR = clampv(v.rings, 0, 5, 3);
    for (let i = 0; i < nR; i++) {
      const r = R0 * (0.55 + i * 0.25), dir = i % 2 ? -1 : 1, a0 = t * (0.15 + 0.1 * i) * dir;
      ctx.beginPath(); ctx.arc(cx, cy, r, a0, a0 + TAU * (0.62 + 0.08 * Math.sin(t + i))); ctx.strokeStyle = rgba(cols[i % 3], 0.75 * k); ctx.lineWidth = U * (0.22 - i * 0.03); ctx.stroke();
      ctx.setLineDash([U * 0.4, U * 1.1]); ctx.beginPath(); ctx.arc(cx, cy, r + U * 0.7, -a0 * 1.4, -a0 * 1.4 + TAU); ctx.strokeStyle = rgba(PAL.text, 0.25 * k); ctx.lineWidth = U * 0.08; ctx.stroke(); ctx.setLineDash([]);
      const ticks = 36; for (let q = 0; q < ticks; q++) { const a = q / ticks * TAU + a0 * 0.5, long = q % 9 === 0; const r1 = r + U * 1.3, r2 = r1 + U * (long ? 0.9 : 0.4); ctx.beginPath(); ctx.moveTo(cx + Math.cos(a) * r1, cy + Math.sin(a) * r1); ctx.lineTo(cx + Math.cos(a) * r2, cy + Math.sin(a) * r2); ctx.strokeStyle = rgba(long ? PAL.accent : PAL.text, (long ? 0.8 : 0.35) * k); ctx.lineWidth = U * 0.1; ctx.stroke(); }
    }
    if (v.sweep !== false) { // radar sweep with a fading trail
      const r = R0 * 1.25, a = t * 1.4 % TAU;
      const g = ctx.createConicGradient ? ctx.createConicGradient(a - 1.2, cx, cy) : null;
      if (g) { g.addColorStop(0, rgba(PAL.primary, 0)); g.addColorStop(0.18, rgba(PAL.primary, 0.28 * k)); g.addColorStop(0.19, rgba(PAL.primary, 0)); g.addColorStop(1, rgba(PAL.primary, 0)); ctx.fillStyle = g; ctx.beginPath(); ctx.arc(cx, cy, r, 0, TAU); ctx.fill(); }
      ctx.beginPath(); ctx.moveTo(cx, cy); ctx.lineTo(cx + Math.cos(a) * r, cy + Math.sin(a) * r); ctx.strokeStyle = rgba(PAL.accent, 0.8 * k); ctx.lineWidth = U * 0.12; ctx.stroke();
    }
    const coreR = U * 2.6 * (1 + 0.15 * b) * k;
    const g2 = ctx.createRadialGradient(cx, cy, 0, cx, cy, coreR * 2.2); g2.addColorStop(0, rgba(PAL.accent, 0.9 * k)); g2.addColorStop(0.4, rgba(PAL.primary, 0.35 * k)); g2.addColorStop(1, rgba(PAL.primary, 0)); ctx.fillStyle = g2; ctx.beginPath(); ctx.arc(cx, cy, coreR * 2.2, 0, TAU); ctx.fill();
    ctx.fillStyle = rgba(LIGHT ? INK : "#ffffff", k); ctx.beginPath(); ctx.arc(cx, cy, coreR * 0.35, 0, TAU); ctx.fill();
    ctx.font = `800 ${U * 1.9}px 'Inter', system-ui, sans-serif`; ctx.textAlign = "center"; ctx.textBaseline = "middle"; ctx.fillStyle = rgba(PAL.text, 0.9 * k);
    ctx.fillText(String(v.coreLabel || sc.title || "").slice(0, 18), cx, cy + R0 * 1.25 + U * 2.4);
    // leader-line labels in a left and a right column — never under the top or the bottom edge — spread evenly
    // from top to bottom, each label with its value below it (the value is the readout; it gets the big type)
    const nIt = items.length, perSide = Math.ceil(nIt / 2), spread = wide ? 0.38 : 0.9, yTop = U * 9, yBot = H - U * 12;
    const labR = Math.min(R0 * 1.45 + U * 1.2, W * (wide ? 0.31 : 0.24));
    items.forEach((it, i) => {
      const side = i % 2 ? 1 : -1, rank = Math.floor(i / 2), frac = perSide > 1 ? rank / (perSide - 1) : 0.5;
      const a = (side > 0 ? -spread + 2 * spread * frac : Math.PI + spread - 2 * spread * frac) + Math.sin(t * 0.4 + i) * 0.015;
      const p = easeOutCubic(clamp((lp - 0.15 - i * 0.08) / 0.4));
      if (p <= 0) return;
      const dx = side, x1 = cx + Math.cos(a) * labR, y1 = clamp(cy + Math.sin(a) * labR, yTop, yBot);
      const x2 = clamp(x1 + dx * U * 3 * p, U * 2, W - U * 2), y2 = y1, aa = Math.atan2(y1 - cy, x1 - cx);
      ctx.strokeStyle = rgba(cols[i % 3], 0.85 * p); ctx.lineWidth = U * 0.1; ctx.beginPath(); ctx.moveTo(cx + Math.cos(aa) * R0 * 1.25, cy + Math.sin(aa) * R0 * 1.25); ctx.lineTo(x1, y1); ctx.lineTo(x2, y2); ctx.stroke();
      ctx.fillStyle = rgba(cols[i % 3], p); ctx.beginPath(); ctx.arc(x1, y1, U * 0.28, 0, TAU); ctx.fill();
      ctx.textAlign = dx > 0 ? "left" : "right";
      ctx.font = `700 ${U * (wide ? 1.9 : 1.6)}px 'JetBrains Mono', ui-monospace, monospace`;
      ctx.fillStyle = rgba(PAL.text, 0.95 * p); ctx.fillText(String(it.label || "").toUpperCase().slice(0, wide ? 24 : 18), x2 + dx * U * 0.6, y2 - U * (wide ? 1.5 : 1.3));
      const flicker = Math.floor(lf / 9) % 5 === 0 && hashFrame(Math.floor(lf / 9), i) < 0.3;
      ctx.font = `800 ${U * 3.6}px 'JetBrains Mono', ui-monospace, monospace`;
      ctx.fillStyle = rgba(cols[(i + 1) % 3], (flicker ? 0.4 : 0.95) * p); ctx.fillText(it.value != null ? String(it.value).slice(0, 10) : fmtNum(Math.round(100 * (0.5 + 0.5 * Math.sin(t * 0.7 + i))) / 1) + "%", x2 + dx * U * 0.6, y2 + U * (wide ? 1.5 : 1.3));
    });
    // corner brackets converge on entry
    const m = U * (3 + (1 - easeOutExpo(clamp(lp / 0.4))) * 10), L = U * 3;
    const corners = [[m, m, 1, 1], [W - m, m, -1, 1], [m, H - m, 1, -1], [W - m, H - m, -1, -1]];
    for (const [x, y, sx, sy] of corners) { ctx.strokeStyle = rgba(PAL.accent, 0.8 * k); ctx.lineWidth = U * 0.2; ctx.beginPath(); ctx.moveTo(x + sx * L, y); ctx.lineTo(x, y); ctx.lineTo(x, y + sy * L); ctx.stroke(); }
    if (v.readouts !== false) { ctx.textAlign = "left"; ctx.font = `500 ${U * 0.95}px 'JetBrains Mono', ui-monospace, monospace`; ctx.fillStyle = rgba(PAL.text, 0.5 * k); for (let r = 0; r < 3; r++) { let s = ""; for (let c = 0; c < 14; c++) s += "0123456789ABCDEF"[Math.floor(hashFrame(Math.floor(lf / 6), r * 31 + c) * 16)]; ctx.fillText(s, m + U * 0.6, m + U * (1.2 + r * 1.1)); } }
  }, { cap: "bottom", capSize: fs(0, 0, 0, 0) });

  // ================================================================ 5. LOGO STING
  canvasKind("logo_sting", "Brand reveal: a wordmark or monogram wipes in through a mask, a gradient light sweep crosses it, particles burst from the centre and a shine ring expands — with a tagline rising underneath.", "title,visual.logoText,visual.monogram,visual.tagline,visual.particles,visual.sweep,visual.ring", (ctx, sc, lf, lp, st) => {
    const v = sc.visual, t = lf / FPS, wide = LAYOUT === "wide", cols = P3();
    const text = String(v.logoText || sc.title || "BRAND");
    const word = v.monogram ? text.split(/\s+/).map((w) => w[0]).join("").slice(0, 3).toUpperCase() : text;
    const k = easeOutExpo(clamp(lp / 0.3));
    if (v.particles !== false) {
      if (!st.pt) { const rng = mulberry32((sc.seed || 3) + 21); st.pt = Array.from({ length: 90 }, () => ({ a: rng() * TAU, sp: 0.25 + rng() * 0.75, s: 0.4 + rng() * 1.2, c: Math.floor(rng() * 3), ph: rng() * TAU })); }
      const cx = W / 2, cy = H * (wide ? 0.5 : 0.45), burst = clamp((lp - 0.05) / 0.9);
      ctx.globalCompositeOperation = "lighter";
      for (const p of st.pt) { const r = burst * p.sp * Math.min(W, H) * 0.55, x = cx + Math.cos(p.a) * r, y = cy + Math.sin(p.a) * r * 0.7 + burst * U * 2; const a = (1 - burst) * 0.9; if (a <= 0) continue; ctx.fillStyle = rgba(cols[p.c], a); ctx.beginPath(); ctx.arc(x, y, U * 0.22 * p.s * (1 + 0.3 * Math.sin(t * 4 + p.ph)), 0, TAU); ctx.fill(); }
      ctx.globalCompositeOperation = "source-over";
    }
    if (v.ring !== false) { const rr = easeOutCubic(clamp((lp - 0.1) / 0.9)) * Math.min(W, H) * 0.6; ctx.beginPath(); ctx.arc(W / 2, H * (wide ? 0.5 : 0.45), rr, 0, TAU); ctx.strokeStyle = rgba(PAL.accent, (1 - clamp((lp - 0.1) / 0.9)) * 0.7); ctx.lineWidth = U * 0.25; ctx.stroke(); }
    // the mark itself: layered text = extrusion (depth), gradient sweep on the face
    const mono = !!v.monogram;
    let size = U * num(v.size, mono ? 22 : wide ? 11 : 13);
    ctx.font = `800 ${size}px 'Inter', system-ui, sans-serif`;
    while (ctx.measureText(word).width > W * 0.82 && size > U * 3) { size *= 0.94; ctx.font = `800 ${size}px 'Inter', system-ui, sans-serif`; }
    const cx = W / 2, cy = H * (wide ? 0.5 : 0.45), tw = ctx.measureText(word).width;
    ctx.textAlign = "center"; ctx.textBaseline = "middle";
    const depth = U * (mono ? 1.4 : 0.9), drift = Math.sin(t * 0.8) * 0.3;
    ctx.save();
    ctx.beginPath(); ctx.rect(cx - tw / 2 - U * 2, cy - size, (tw + U * 4) * k, size * 2); ctx.clip(); // mask wipe
    for (let d = 6; d >= 1; d--) { ctx.fillStyle = mix(PAL.primary, LIGHT ? "#ffffff" : "#000000", 0.55 + d * 0.06); ctx.fillText(word, cx + d * depth * 0.12 + drift * d, cy + d * depth * 0.16); }
    const sweep = v.sweep === false ? -1 : clamp((lp - 0.25) / 0.55);
    const g = ctx.createLinearGradient(cx - tw / 2, 0, cx + tw / 2, 0);
    const hi = LIGHT ? "#ffffff" : "#ffffff";
    g.addColorStop(0, PAL.primary); g.addColorStop(0.5, PAL.secondary); g.addColorStop(1, PAL.accent);
    if (sweep >= 0) { g.addColorStop(clamp(sweep - 0.12), PAL.primary); g.addColorStop(clamp(sweep), hi); g.addColorStop(clamp(sweep + 0.12), PAL.secondary); }
    ctx.fillStyle = g; ctx.fillText(word, cx + drift, cy);
    if (v.glow !== false) { ctx.globalCompositeOperation = "lighter"; ctx.shadowBlur = U * 3; ctx.shadowColor = PAL.primary; ctx.globalAlpha = 0.55 * k; ctx.fillStyle = PAL.primary; ctx.fillText(word, cx + drift, cy); ctx.fillText(word, cx + drift, cy); ctx.shadowBlur = 0; ctx.globalAlpha = 1; ctx.globalCompositeOperation = "source-over"; }
    ctx.restore();
    const barP = easeOutExpo(clamp((lp - 0.35) / 0.4));
    ctx.fillStyle = PAL.accent; ctx.fillRect(cx - tw / 2 * barP, cy + size * 0.62 + U * 0.6, tw * barP, U * 0.25);
    const tag = String(v.tagline || sc.subtitle || "");
    if (tag) { ctx.font = `500 ${U * 1.5}px 'Inter', system-ui, sans-serif`; ctx.fillStyle = rgba(PAL.text, clamp((lp - 0.5) / 0.3)); ctx.fillText(tag, cx, cy + size * 0.62 + U * 2.6); }
  }, { cap: "bottom", capSize: fs(0, 0, 0, 0) });

  // ================================================================ 6. SPLIT FLAP
  R("split_flap_board", (sc, lf, lp) => {
    const v = sc.visual || {}, wide = LAYOUT === "wide";
    const text = String(v.text || sc.title || "DEPARTURES").toUpperCase();
    const chars = Array.from(text).slice(0, wide ? 18 : 12);
    const cols = clampv(v.columns, 6, 18, wide ? 12 : 9), rows = Math.ceil(chars.length / cols);
    const size = num(v.size, wide ? 11 : 12), cells = [];
    const stagger = num(v.stagger, 0.035), cycles = Math.round(clampv(v.flips, 3, 14, 7));
    const AL = " ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789-.&'";
    chars.forEach((ch, i) => {
      const at = 0.05 + i * stagger, p = clamp((lp - at) / 0.22);
      const target = AL.indexOf(ch) >= 0 ? AL.indexOf(ch) : 0;
      const shown = p >= 1 ? target : Math.floor(p * cycles * AL.length + target) % AL.length;
      const f = p >= 1 ? 1 : (p * cycles) % 1; // fraction of the current flip
      const topCh = AL[shown], botCh = AL[(shown + 1) % AL.length];
      const flip = p < 1 ? f : 0;
      cells.push(`<div class="sf-cell" style="width:${u(size * 0.74)};height:${u(size)};font-size:${u(size * 0.7)};opacity:${Math.min(1, p * 3 + 0.2).toFixed(2)}"><div class="sf-half sf-top"><span>${esc(topCh)}</span></div><div class="sf-half sf-bot"><span>${esc(p < 1 ? botCh : topCh)}</span></div>${p < 1 ? `<div class="sf-flap sf-top" style="transform:rotateX(${(-90 * easeInOutQuad(flip)).toFixed(1)}deg)"><span>${esc(topCh)}</span></div><div class="sf-flap sf-bot" style="transform:rotateX(${(90 - 90 * easeInOutQuad(flip)).toFixed(1)}deg)"><span>${esc(botCh)}</span></div>` : ""}</div>`);
    });
    const grid = [];
    for (let r = 0; r < rows; r++) grid.push(`<div class="sf-row">${cells.slice(r * cols, (r + 1) * cols).join("")}</div>`);
    const sub = sc.subtitle ? `<div class="eyebrow" style="${fadeUp(clamp(lp * 4))};margin-bottom:${u(1.2)}"><span class="dot"></span>${esc(sc.subtitle)}</div>` : "";
    return `<div class="stack" style="width:100%;height:100%;align-items:center;justify-content:center">${sub}<div class="sf-board" style="--sf-accent:${PAL.accent};transform:scale(${(0.92 + 0.08 * easeOutBack(clamp(lp / 0.3))).toFixed(4)})">${grid.join("")}</div>${sc.body ? `<p class="body" style="${fadeUp(clamp((lp - 0.6) / 0.3))};margin-top:${u(1.6)}">${esc(sc.body)}</p>` : ""}</div>`;
  });
  DOC("split_flap_board", "Airport split-flap departure board: every cell mechanically flips through the alphabet and settles on its letter, left to right, with a stagger — a tactile, very 'designed' way to announce a title or a list.", "title,subtitle,body,visual.text,visual.columns,visual.size,visual.stagger,visual.flips");

  // ================================================================ 7. EXTRUDE TEXT
  canvasKind("extrude_text", "Pseudo-3D extruded display type: dozens of stacked layers give the letters real depth with side shading, a specular light sweep travels across the face and the whole block drifts in 3D; beats punch the scale.", "title,visual.text,visual.depth,visual.sweep,visual.rotate,visual.color,visual.react", (ctx, sc, lf, lp, st) => {
    const v = sc.visual, t = lf / FPS, wide = LAYOUT === "wide", cols = P3();
    const text = String(v.text || sc.title || "BIG");
    const b = num(v.react, 0.5) * beat(sc, lf), k = easeOutExpo(clamp(lp / 0.3));
    let size = U * num(v.size, wide ? 26 : 30);
    ctx.font = `800 ${size}px 'Inter', system-ui, sans-serif`;
    while (ctx.measureText(text).width > W * 0.86 && size > U * 4) { size *= 0.93; ctx.font = `800 ${size}px 'Inter', system-ui, sans-serif`; }
    const lines = text.split(/\\n|\n/).slice(0, 3), lh = size * 1.02, cx = W / 2, cy = H * (wide ? 0.5 : 0.46);
    ctx.textAlign = "center"; ctx.textBaseline = "middle";
    const yaw = Math.sin(t * 0.6) * num(v.rotate, 0.35), pitch = Math.cos(t * 0.45) * num(v.rotate, 0.35) * 0.5 + 0.25;
    const depth = U * num(v.depth, 4.0), layers = 40, face = v.color === "accent" ? PAL.accent : v.color === "secondary" ? PAL.secondary : PAL.primary;
    const scale = (0.9 + 0.1 * easeOutBack(clamp(lp / 0.35), 1.3)) * (1 + 0.05 * b);
    ctx.save(); ctx.translate(cx, cy); ctx.scale(scale * k, scale * k); ctx.translate(-cx, -cy);
    for (let d = layers; d >= 0; d--) {
      const f = d / layers, ox = Math.sin(yaw) * depth * f, oy = -Math.sin(pitch) * depth * f * 0.5 - f * depth * 0.35;
      const sh = 0.25 + 0.65 * (1 - f);
      ctx.fillStyle = d === 0 ? face : mix(face, LIGHT ? "#ffffff" : "#000000", 0.75 - 0.5 * (1 - f));
      lines.forEach((ln, li) => ctx.fillText(ln, cx + ox, cy + (li - (lines.length - 1) / 2) * lh + oy));
    }
    // specular sweep across the face (clipped to the glyphs)
    const sw = v.sweep === false ? -1 : ((lp * 1.4 - 0.2) % 1.4);
    if (sw >= 0 && sw <= 1) { const g = ctx.createLinearGradient(cx - W * 0.3 + sw * W * 0.6, 0, cx - W * 0.2 + sw * W * 0.6, 0); g.addColorStop(0, "rgba(255,255,255,0)"); g.addColorStop(0.5, "rgba(255,255,255,0.85)"); g.addColorStop(1, "rgba(255,255,255,0)"); ctx.fillStyle = g; lines.forEach((ln, li) => ctx.fillText(ln, cx, cy + (li - (lines.length - 1) / 2) * lh)); }
    ctx.restore();
    if (sc.body) { ctx.font = `500 ${U * 1.7}px 'Inter', system-ui, sans-serif`; ctx.fillStyle = rgba(PAL.text, clamp((lp - 0.4) / 0.3)); ctx.fillText(sc.body, cx, cy + lines.length * lh / 2 + U * 3.4); }
  }, { cap: "bottom", capSize: fs(0, 0, 0, 0) });

  // ================================================================ 8. SHAPE CHOREOGRAPHY
  canvasKind("shape_choreography", "Motion-graphics statement: a grid of shapes (circle, square, triangle, ring, plus, diamond) dancing to a field — wave, ripple, spiral, pulse or checkers — with beat-synced accents and a palette gradient.", "visual.pattern=wave|ripple|spiral|pulse|checkers,visual.shape,visual.cols,visual.speed,visual.react,visual.colorMode", (ctx, sc, lf, lp, st) => {
    const v = sc.visual, t = lf / FPS, cols = P3(), pattern = ["wave", "ripple", "spiral", "pulse", "checkers"].includes(v.pattern) ? v.pattern : "wave";
    const n = Math.round(clampv(v.cols, 6, 26, LAYOUT === "wide" ? 14 : 9)), speed = num(v.speed, 1), b = num(v.react, 0.5) * beat(sc, lf);
    const shape = ["circle", "square", "triangle", "ring", "plus", "diamond"].includes(v.shape) ? v.shape : "circle";
    const cell = Math.min(W / (n + 1), H / (n + 1)), gw = cell * n, gh = cell * n, x0 = (W - gw) / 2 + cell / 2, y0 = (H - gh) / 2 + cell / 2;
    const k = clamp(lp * 3);
    for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
      const nx = (i - (n - 1) / 2) / ((n - 1) / 2), ny = (j - (n - 1) / 2) / ((n - 1) / 2), r = Math.hypot(nx, ny);
      let f;
      if (pattern === "wave") f = 0.5 + 0.5 * Math.sin(nx * 4 + ny * 2 - t * 2.2 * speed);
      else if (pattern === "ripple") f = 0.5 + 0.5 * Math.sin(r * 7 - t * 3 * speed);
      else if (pattern === "spiral") f = 0.5 + 0.5 * Math.sin(Math.atan2(ny, nx) * 3 + r * 6 - t * 1.6 * speed);
      else if (pattern === "pulse") f = 0.5 + 0.5 * Math.sin(t * 3 * speed) * (1 - r * 0.5) + 0.3 * b;
      else f = ((i + j + Math.floor(t * 2 * speed)) % 2) ? 0.85 : 0.2;
      f = clamp(f + 0.25 * b * (1 - r * 0.4));
      const x = x0 + i * cell, y = y0 + j * cell, s = cell * (0.18 + 0.3 * f) * (0.4 + 0.6 * k), rot = f * TAU * (pattern === "spiral" ? 0.5 : 0.15) + t * 0.2 * speed;
      const ci = Math.floor(f * 2.99), colA = v.colorMode === "mono" ? mixA(PAL.text, PAL.text, 0, 0.25 + 0.65 * f) : mixA(cols[ci], cols[(ci + 1) % 3], (f * 3) % 1, 0.3 + 0.6 * f), colS = v.colorMode === "mono" ? mixA(PAL.text, PAL.text, 0, 0.9) : mixA(cols[ci], cols[(ci + 1) % 3], (f * 3) % 1, 0.95);
      ctx.save(); ctx.translate(x, y); ctx.rotate(rot);
      ctx.fillStyle = colA; ctx.strokeStyle = colS; ctx.lineWidth = U * 0.16;
      ctx.beginPath();
      if (shape === "square") ctx.rect(-s, -s, s * 2, s * 2);
      else if (shape === "triangle") { ctx.moveTo(0, -s * 1.1); ctx.lineTo(s, s * 0.8); ctx.lineTo(-s, s * 0.8); ctx.closePath(); }
      else if (shape === "diamond") { ctx.moveTo(0, -s * 1.2); ctx.lineTo(s * 1.2, 0); ctx.lineTo(0, s * 1.2); ctx.lineTo(-s * 1.2, 0); ctx.closePath(); }
      else if (shape === "plus") { const p = s * 0.35; ctx.rect(-p, -s, p * 2, s * 2); ctx.rect(-s, -p, s * 2, p * 2); }
      else if (shape === "ring") { ctx.arc(0, 0, s, 0, TAU); ctx.stroke(); ctx.beginPath(); ctx.arc(0, 0, s * 0.55, 0, TAU); ctx.stroke(); ctx.beginPath(); }
      else ctx.arc(0, 0, s, 0, TAU);
      if (shape !== "ring") { ctx.fill(); ctx.stroke(); }
      ctx.restore();
    }
  }, { cap: "bottom" });

  // ================================================================ 9. ORBIT SYSTEM
  canvasKind("orbit_system", "2.5D orbital system: a glowing core, tilted elliptical orbits, nodes travelling along them with fading trails, leader-line labels from items and soft connection lines to the core — the explainer's 'ecosystem / platform / solar system' picture.", "visual.items[{label,color}],visual.orbits,visual.speed,visual.tilt,visual.trails,visual.coreLabel,visual.react", (ctx, sc, lf, lp, st) => {
    const v = sc.visual, t = lf / FPS, wide = LAYOUT === "wide", cols = P3();
    const items = (Array.isArray(v.items) ? v.items : ["Plan", "Create", "Render", "Verify", "Publish"]).slice(0, 10).map((it) => (typeof it === "object" ? it : { label: String(it) }));
    const n = clampv(v.orbits, 1, 6, Math.min(3, Math.ceil(items.length / 2))), speed = num(v.speed, 1), b = num(v.react, 0.5) * beat(sc, lf);
    const k = easeOutCubic(clamp(lp / 0.35)), cx = W / 2, cy = H * (wide ? 0.5 : 0.44), base = Math.min(W, H) * (wide ? 0.17 : 0.2) * (1 + 0.05 * b) * k;
    const tilt = num(v.tilt, 0.38);
    if (!st.nodes) { const rng = mulberry32((sc.seed || 5) + 9); st.nodes = []; for (let o = 0; o < n; o++) { const per = items.length ? Math.max(1, Math.round(items.length / n)) : 2 + (o % 2); for (let q = 0; q < per; q++) st.nodes.push({ o, a: rng() * TAU + q / per * TAU, sp: (0.35 + 0.12 * o) * (o % 2 ? -1 : 1) * speed, s: 0.7 + rng() * 0.6, idx: st.nodes.length }); } }
    const pos = (nd) => { const R = base * (1 + nd.o * 0.55), a = nd.a + t * nd.sp * TAU; const x = Math.cos(a) * R, z = Math.sin(a) * R; return [cx + x, cy + z * tilt, z / R]; };
    const draw = (alpha, lw) => {
      for (let o = 0; o < n; o++) { ctx.beginPath(); ctx.ellipse(cx, cy, base * (1 + o * 0.55), base * (1 + o * 0.55) * tilt, 0, 0, TAU); ctx.strokeStyle = rgba(PAL.text, 0.16 * alpha * k); ctx.lineWidth = U * 0.08; ctx.stroke(); }
      const ps = st.nodes.map((nd) => [nd, ...pos(nd)]).sort((p, q) => p[3] - q[3]);
      for (const [nd, x, y, dz] of ps) {
        const col = items[nd.idx] && items[nd.idx].color ? items[nd.idx].color : cols[nd.idx % 3];
        if (v.trails !== false) for (let g = 1; g <= 5; g++) { const [tx, ty] = pos({ ...nd, a: nd.a - g * 0.09 * Math.sign(nd.sp) }); ctx.beginPath(); ctx.arc(tx, ty, U * 0.32 * nd.s * (1 - g / 6), 0, TAU); ctx.fillStyle = rgba(col, (1 - g / 6) * 0.5 * alpha * k); ctx.fill(); }
        ctx.strokeStyle = rgba(col, 0.35 * alpha * k); ctx.lineWidth = U * 0.07; ctx.beginPath(); ctx.moveTo(cx, cy); ctx.lineTo(x, y); ctx.stroke();
        const g = ctx.createRadialGradient(x, y, 0, x, y, U * 1.6 * nd.s); g.addColorStop(0, rgba(col, 0.9 * alpha * k)); g.addColorStop(1, rgba(col, 0)); ctx.fillStyle = g; ctx.beginPath(); ctx.arc(x, y, U * 1.6 * nd.s, 0, TAU); ctx.fill();
        ctx.fillStyle = rgba(LIGHT ? INK : "#ffffff", alpha * k); ctx.beginPath(); ctx.arc(x, y, U * 0.42 * nd.s * lw, 0, TAU); ctx.fill();
        if (items[nd.idx] && items[nd.idx].label) { const p = easeOutCubic(clamp((lp - 0.2 - nd.idx * 0.07) / 0.4)); if (p > 0) { ctx.font = `700 ${U * 1.7}px 'Inter', system-ui, sans-serif`; ctx.textAlign = "left"; ctx.textBaseline = "middle"; ctx.fillStyle = rgba(PAL.text, 0.9 * p * k); ctx.fillText(String(items[nd.idx].label).toUpperCase(), x + U * 1.1, y - U * 0.9); } }
      }
    };
    draw(1, 1);
    const g = ctx.createRadialGradient(cx, cy, 0, cx, cy, U * 5); g.addColorStop(0, rgba(PAL.accent, 0.95 * k)); g.addColorStop(0.5, rgba(PAL.primary, 0.4 * k)); g.addColorStop(1, rgba(PAL.primary, 0)); ctx.fillStyle = g; ctx.beginPath(); ctx.arc(cx, cy, U * 5, 0, TAU); ctx.fill();
    ctx.fillStyle = rgba(LIGHT ? INK : "#ffffff", k); ctx.beginPath(); ctx.arc(cx, cy, U * 1.1 * (1 + 0.1 * b), 0, TAU); ctx.fill();
    ctx.font = `800 ${U * 1.5}px 'Inter', system-ui, sans-serif`; ctx.textAlign = "center"; ctx.fillStyle = rgba(PAL.text, 0.95 * k); ctx.fillText(String(v.coreLabel || sc.title || "").slice(0, 16), cx, cy + base * 2.2 + U * 2.2);
  }, { cap: "bottom" });

  // ================================================================ 10. MARQUEE WALL
  R("marquee_wall", (sc, lf, lp) => {
    const v = sc.visual || {}, t = lf / FPS, wide = LAYOUT === "wide";
    const items = (Array.isArray(v.items) && v.items.length ? v.items : [sc.title || "MORE", "FAST", "LOUD", "NOW"]).map(String).slice(0, 8);
    const rows = Math.round(clampv(v.rows, 3, 9, wide ? 6 : 7)), size = num(v.size, wide ? 9 : 10), cols = [PAL.primary, PAL.secondary, PAL.accent];
    const rowsHtml = Array.from({ length: rows }, (_, r) => {
      const dir = r % 2 ? 1 : -1, sp = (0.08 + 0.05 * ((r * 7) % 3)) * num(v.speed, 1), text = (items[r % items.length] + "  ·  ").repeat(12);
      const off = ((t * sp * dir) % 1 + 1) % 1 * 100;
      const outline = r % 3 === 1;
      return `<div class="mq-row" style="font-size:${u(size)};transform:translate3d(${(dir < 0 ? -off : off - 50).toFixed(2)}%,0,0);color:${outline ? "transparent" : rgba(cols[r % 3], 0.9)};${outline ? `-webkit-text-stroke:${u(0.14)} ${rgba(PAL.text, 0.55)}` : ""}">${esc(text)}</div>`;
    }).join("");
    const k = easeOutCubic(clamp(lp / 0.4));
    return `<div style="position:absolute;inset:0;overflow:hidden;opacity:${k.toFixed(3)}"><div style="position:absolute;inset:-28%;display:flex;flex-direction:column;justify-content:center;gap:${u(0.4)};transform:rotate(${num(v.angle, -6).toFixed(1)}deg)">${rowsHtml}</div><div style="position:absolute;inset:0;background:radial-gradient(ellipse at 50% 50%, ${SCRIM}0.78) 0%, ${SCRIM}0.55) 38%, ${SCRIM}0.15) 70%, transparent 100%)"></div>${sc.title ? `<div style="position:absolute;inset:0;display:flex;align-items:center;justify-content:center;text-align:center;padding:0 ${u(4)}"><div class="h" style="position:relative;font-size:${u(num(v.titleSize, wide ? 10 : 11))};max-width:${wide ? 18 : 12}ch;color:${PAL.text};text-shadow:0 ${u(0.4)} ${u(2.4)} ${SCRIM}0.6">${kineticWords(splitWords(sc.title), clamp((lp - 0.1) / 0.5), { rise: 2.4, stagger: 0.07 })}</div></div>` : ""}</div>`;
  });
  DOC("marquee_wall", "Rows of giant type (filled and outlined) scrolling in alternating directions on a tilted wall behind a centred statement — the hype / announcement look. Items repeat along each row.", "title,visual.items[word],visual.rows,visual.size,visual.speed,visual.angle,visual.titleSize");
})();
