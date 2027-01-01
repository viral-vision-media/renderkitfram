/* renderkitfram runtime v6 — MOTION-DESIGN TYPOGRAPHY & 3D CARDS (DOM scenes, pure functions of the frame):
 *   kinetic_type_pro  — six typographic motion modes (word_snap, letter_cascade, mask_reveal, tracking_zoom,
 *                       wave_text, split_shift) with an optional outlined "echo" headline behind
 *   card_deck_3d       — feature cards dealt from a stack in real 3D (perspective, rotateY), then tilting
 * Loaded after runtime5.js; registers on window.__RKF_CORE__. */
(() => {
  "use strict";
  const C = window.__RKF_CORE__;
  if (!C) return;
  const { W, H, U, FPS, PAL, LAYOUT, LIGHT, clamp, lerp, easeOutCubic, easeInOutQuad, easeOutExpo, easeOutBack, easeInOutCubic, mulberry32, hashFrame, rgba, esc, u, fs, splitWords, fadeUp, AUDIO } = C;
  const R = C.register, DOC = C.doc;
  const TAU = Math.PI * 2;
  const num = (v, d) => (v == null || isNaN(Number(v)) ? d : Number(v));
  const css = (name) => getComputedStyle(document.documentElement).getPropertyValue(name).trim() || "sans-serif";
  const FONT = { display: () => css("--display"), body: () => css("--body"), mono: () => css("--mono") };
  const beat = (sc, lf) => (AUDIO.has ? AUDIO.beat(sc.startFrame + lf) : 0);
  const SCRIM = LIGHT ? "rgba(255,255,255," : "rgba(0,0,0,";
  const ic = () => window.__RKF_ICONS__;

  // ------------------------------------------------------------ kinetic_type_pro
  R("kinetic_type_pro", (sc, lf, lp) => {
    const v = sc.visual, t = lf / FPS, mode = ["word_snap", "letter_cascade", "mask_reveal", "tracking_zoom", "wave_text", "split_shift"].includes(v.mode) ? v.mode : "word_snap";
    const text = String(v.text || sc.title || ""), words = splitWords(text), accent = (v.accentWords || v.keywords || []).map((w) => String(w).toLowerCase());
    const size = num(v.fontSize, fs(7.4, 7.6, 6.4, 6.8));
    const rng = mulberry32((sc.seed || 1) + 11), accentColor = v.accentColor || PAL.accent;
    const isAcc = (w) => accent.some((k) => k && w.toLowerCase().includes(k));
    const T = 0.5; // entrance window (fraction of the scene)
    const wide = LAYOUT === "wide";
    const lineStyle = `font-size:${u(size)};max-width:${wide ? 20 : 13}ch;text-align:${v.align || "left"};letter-spacing:${v.letterSpacingEm != null ? v.letterSpacingEm + "em" : "var(--tracking)"}`;
    let inner = "", echo = "";
    const beatKick = 1 + 0.025 * beat(sc, lf);
    if (v.outline !== false && (mode === "word_snap" || mode === "tracking_zoom")) {
      // outlined echo headline sliding slowly behind the solid one
      const ep = easeOutCubic(clamp((lp - 0.1) / 0.5)), dir = v.echoDirection === "up" ? -1 : 1;
      echo = `<div aria-hidden="true" style="position:absolute;left:0;right:0;top:50%;transform:translate(0,${((-50 + dir * (6 - 4 * ep)) ).toFixed(2)}%) ;font-family:var(--display);font-weight:var(--display-weight);font-size:${u(size * 1.25)};line-height:1;letter-spacing:0.04em;white-space:nowrap;overflow:visible;-webkit-text-stroke:${Math.max(1, U * 0.12)}px ${rgba(PAL.primary, 0.55 * ep)};color:transparent;opacity:${(0.7 * ep).toFixed(3)};pointer-events:none">${esc(text)}</div>`;
    }
    if (mode === "word_snap") {
      const n = words.length, stagger = Math.min(0.1, T / Math.max(1, n + 1));
      inner = words.map((w, i) => {
        const p = easeOutBack(clamp((lp * T - i * stagger) / (stagger * 1.6)), 1.6), q = clamp(p * 1.3);
        const ang = rng() * TAU, dist = (0.5 + rng() * 0.8) * W, rot = (rng() - 0.5) * 40;
        const x = (1 - p) * Math.cos(ang) * dist, y = (1 - p) * Math.sin(ang) * dist * 0.6, r = (1 - p) * rot, bl = (1 - clamp(p)) * U * 0.8;
        const drift = Math.sin(t * 0.6 + i * 0.4) * U * 0.25 * clamp(p); // gentle floating after landing
        return `<span class="word" style="display:inline-block;margin:0 0.12em;opacity:${q.toFixed(3)};transform:translate3d(${x.toFixed(1)}px,${(y + drift).toFixed(1)}px,0) rotate(${r.toFixed(2)}deg) scale(${(0.7 + 0.3 * clamp(p) + 0.03 * (p - clamp(p))).toFixed(3)});filter:blur(${bl.toFixed(2)}px);color:${isAcc(w) ? accentColor : PAL.text}">${esc(w)}</span>`;
      }).join("");
    } else if (mode === "letter_cascade") {
      const chars = Array.from(text); const per = T / Math.max(1, chars.length + 2);
      inner = chars.map((ch, i) => { const p = easeOutBack(clamp((lp - i * per) / (per * 3)), 1.3), q = clamp(p * 1.5); const fromTop = ((i * 7 + (sc.seed || 0)) % 3) - 1; const y = (1 - p) * (fromTop ? -1 : 1) * U * 60, r = (1 - p) * ((i % 2 ? 1 : -1) * 25); return `<span class="word" style="display:inline-block;white-space:pre;opacity:${q.toFixed(3)};transform:translate3d(0,${y.toFixed(1)}px,0) rotate(${r.toFixed(1)}deg);color:${i % 5 === 2 ? PAL.primary : PAL.text}">${esc(ch)}</span>`; }).join("");
    } else if (mode === "mask_reveal") {
      const n = words.length, stagger = T / Math.max(1, n + 1);
      inner = words.map((w, i) => { const p = easeOutExpo(clamp((lp - i * stagger) / (stagger * 1.4))); return `<span class="mask" style="display:inline-block;overflow:hidden;vertical-align:bottom;padding:0.08em 0.12em;margin:0 -0.02em"><span class="word" style="display:inline-block;transform:translate3d(0,${((1 - p) * 110).toFixed(1)}%,0) rotate(${((1 - p) * 6).toFixed(2)}deg);transform-origin:0 100%;color:${isAcc(w) ? accentColor : PAL.text}">${esc(w)}</span></span>`; }).join("");
    } else if (mode === "tracking_zoom") {
      const p = easeOutExpo(clamp(lp / (T * 1.2)));
      const tr = lerp(0.65, -0.02, p), sc2 = lerp(1.35, 1, p) * beatKick, op = clamp(p * 2.2);
      inner = `<span class="word" style="display:inline-block;opacity:${op.toFixed(3)};transform:scale(${sc2.toFixed(4)});letter-spacing:${tr.toFixed(3)}em;transform-origin:${wide ? "0 50%" : "50% 50%"};white-space:${text.length > (wide ? 26 : 14) ? "normal" : "nowrap"}">${esc(text)}</span>`;   // a long title wraps instead of running off the frame
    } else if (mode === "wave_text") {
      const n = words.length;
      inner = words.map((w, i) => { const p = easeOutCubic(clamp((lp * 3 - i * 0.05))); const ph = t * 2.2 - i * 0.55, amp = U * num(v.waveAmp, 1.8); return `<span class="word" style="display:inline-block;margin:0 0.12em;opacity:${p.toFixed(3)};transform:translate3d(0,${(Math.sin(ph) * amp).toFixed(2)}px,0) rotate(${(Math.cos(ph) * 3).toFixed(2)}deg);color:${(i + Math.floor(t * 2)) % 4 === 1 ? accentColor : PAL.text}">${esc(w)}</span>`; }).join("");
      void n;
    } else { // split_shift: words slide in alternately from left / right with skew
      const n = words.length, stagger = T / Math.max(1, n + 1);
      inner = words.map((w, i) => { const p = easeOutExpo(clamp((lp - i * stagger) / (stagger * 1.5))), dir = i % 2 ? 1 : -1; return `<span class="word" style="display:inline-block;margin:0 0.12em;opacity:${clamp(p * 1.2).toFixed(3)};transform:translate3d(${((1 - p) * dir * W * 0.35).toFixed(1)}px,0,0) skewX(${((1 - p) * dir * 14).toFixed(2)}deg);color:${isAcc(w) ? accentColor : PAL.text}">${esc(w)}</span>`; }).join("");
    }
    const sub = sc.subtitle ? `<div class="eyebrow" style="${fadeUp(clamp(lp * 5))}"><span class="dot"></span>${esc(sc.subtitle)}</div>` : "";
    const body = sc.body && !v.text ? `<p class="body" style="${fadeUp(clamp((lp - 0.45) / 0.3))};max-width:${wide ? 50 : 36}ch">${esc(sc.body)}</p>` : "";
    const drift = `translate3d(0,${((0.5 - lp) * U * 1.2).toFixed(2)}px,0)`;
    return `<div class="stack" style="position:relative;align-items:${v.align === "center" ? "center" : "flex-start"};text-align:${v.align || "left"};width:100%;transform:${drift}">${sub}<div class="kt-pro" style="position:relative;${lineStyle}">${echo}<span style="position:relative;display:inline-block">${inner}</span></div>${body}</div>`;
  });
  DOC("kinetic_type_pro", "Motion-design typography with six modes: word_snap (words fly in from all sides and snap into place with overshoot), letter_cascade (letters drop and stack), mask_reveal (words rise out of clip masks), tracking_zoom (wide letter-spacing collapses while the title zooms — cinematic), wave_text (a travelling wave runs through the words), split_shift (words slide in alternately with skew). Optional outlined echo headline behind.", "title,subtitle,body,visual.mode,visual.text,visual.accentWords,visual.fontSize,visual.outline,visual.waveAmp,visual.align");

  // ------------------------------------------------------------ card_deck_3d
  R("card_deck_3d", (sc, lf, lp) => {
    const v = sc.visual, t = lf / FPS, I = ic();
    const maxCards = LAYOUT === "wide" ? 6 : LAYOUT === "vertical" ? 4 : 4;
    let items = (Array.isArray(v.items) && v.items.length ? v.items : (Array.isArray(v.cards) ? v.cards : (sc.body ? splitWords(sc.body).slice(0, 4).map((w) => ({ label: w })) : [{ label: sc.title || "Feature" }]))).slice(0, maxCards);
    items = items.map((it, i) => typeof it === "string" ? { label: it, icon: (Array.isArray(v.icons) && v.icons[i]) || I.ICON_NAMES[(sc.seed + i * 7) % I.ICON_NAMES.length] } : { label: String(it.label || it.title || ""), text: it.text ? String(it.text) : "", icon: I.ICON_NAMES.includes(it.icon) ? it.icon : I.ICON_NAMES[(sc.seed + i * 7) % I.ICON_NAMES.length] });
    const n = items.length, T = Math.min(0.62, 0.14 + n * 0.07), stagger = T / Math.max(1, n + 1);
    const cols = LAYOUT === "vertical" ? 2 : Math.min(n, 3), rows = Math.ceil(n / cols);
    const cards = items.map((it, i) => {
      const p = clamp((lp - i * stagger) / (stagger * 2.2)), e = easeOutBack(p, 1.2), q = easeOutCubic(p);
      const rotY = (1 - e) * -92, rotX = (1 - q) * 24, y = (1 - q) * U * (rows > 1 ? 6 : 10), z = (1 - q) * U * 30, op = clamp(p * 2.5);
      const iconP = easeOutCubic(clamp((p - 0.35) / 0.65));
      // after landing: a slow "hand of light" tilt travels across the deck (deterministic, like a pointer pass)
      const pass = ((lp * 0.8 + i * 0.12) % 1), tilt = clamp(p) >= 1 ? Math.sin(pass * Math.PI) : 0, glow = tilt;
      const tx = tilt * 10, rx = tilt * 8;
      const col = [PAL.primary, PAL.secondary, PAL.accent][i % 3];
      const label = it.label.length > 26 ? it.label.slice(0, 25) + "…" : it.label, text = it.text && it.text.length > 64 ? it.text.slice(0, 63) + "…" : it.text || "";
      return `<div class="deck-card" style="opacity:${op.toFixed(3)};transform:translate3d(0,${y.toFixed(1)}px,${z.toFixed(1)}px) rotateY(${(rotY + tx).toFixed(2)}deg) rotateX(${(rotX + rx).toFixed(2)}deg);border-color:${rgba(col, 0.25 + 0.55 * glow)};box-shadow:0 ${U * 2}px ${U * 4}px ${SCRIM}0.35), 0 0 ${U * 3}px ${rgba(col, 0.35 * glow)}"><div class="deck-num" style="color:${col}">${String(i + 1).padStart(2, "0")}</div><div class="deck-ico" style="opacity:${clamp(iconP * 1.5).toFixed(3)};transform:scale(${(0.6 + 0.4 * easeOutBack(iconP)).toFixed(3)})">${I.iconSvg(it.icon, iconP)}</div><div class="deck-label">${esc(label)}</div>${text && rows === 1 ? `<div style="font-size:${u(1.35)};line-height:1.3;color:${PAL.muted}">${esc(text)}</div>` : ""}</div>`;
    });
    void t;
    const sub = sc.subtitle ? `<div class="eyebrow" style="${fadeUp(clamp(lp * 5))};margin-bottom:${u(1.5)}"><span class="dot"></span>${esc(sc.subtitle)}</div>` : "";
    return `<div class="stack" style="align-items:center;text-align:center;width:100%;transform:translate3d(0,${((0.5 - lp) * U * 1.2).toFixed(2)}px,0)">${sub}${sc.title ? `<div class="h" style="font-size:${u(fs(4.2, 4.4, 4.0, 4.2))};max-width:${LAYOUT === "wide" ? 26 : 16}ch">${C.kineticWords(splitWords(sc.title), clamp(lp * 3))}</div>` : ""}<div class="deck-wrap" style="display:grid;grid-template-columns:repeat(${cols},auto);place-content:center;gap:${u(2.2)};max-width:${LAYOUT === "wide" ? "72%" : "88%"}">${cards}</div></div>`;
  });
  DOC("card_deck_3d", "Feature cards dealt from a stack in real 3D (perspective + rotateY), each carrying a self-drawing pictogram, a number and a label; after landing a light pass tilts them one after another.", "title,subtitle,visual.items[{icon,label,text}] or strings,visual.icons");
})();
