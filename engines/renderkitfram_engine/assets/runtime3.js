/* renderkitfram runtime v3 — framework-powered scene kinds. Loaded after runtime.js; registers new
 * components on the core (window.__RKF_CORE__). Each library is optional and only inlined into a
 * composition when a scene asks for it (see creative.py), so default compositions stay small.
 *
 * Scene kinds in this file: three_scene, shader_scene, physics_scene, sketch_scene, flat_3d, d3_viz,
 * chart_scene, code_block, formula. All parameters live under scene.visual (free-form object). */
(() => {
  "use strict";
  const C = window.__RKF_CORE__;
  if (!C) return;
  const { W, H, U, FPS, PAL, STYLE, LAYOUT, LIGHT, clamp, lerp, easeOutCubic, easeInOutQuad, easeOutExpo, easeOutBack, easeInOutCubic, mulberry32, hashFrame, hexToRgb, rgba, mix, esc, fmtNum, u, fs, colorFor, splitWords, kineticWords, fadeUp, AUDIO, lib } = C;
  const R = C.register, DOC = C.doc;
  const PAL_ARR = () => [PAL.primary, PAL.secondary, PAL.accent, PAL.text, PAL.muted || PAL.text];
  const col = (c, i) => (c ? (typeof c === "number" ? PAL_ARR()[c % PAL_ARR().length] : c) : PAL_ARR()[i % 3]);
  const P3 = (a, d = [0, 0, 0]) => Array.isArray(a) && a.length >= 3 ? a : d;
  const num = (v, d) => (v == null || isNaN(Number(v)) ? d : Number(v));

  // ------------------------------------------------------------ shared helpers
  function caption(sc, lp, o = {}) {
    const p = clamp((lp - (o.delay || 0)) / (o.dur || 0.32));
    const pos = o.pos || "bottom";
    const size = num(o.size, fs(5.2, 5.6, 4.8, 5.0));
    return `<div class="cap-block ${pos}"><div class="stack">${sc.subtitle ? `<div class="eyebrow" style="${fadeUp(p * 1.2)}"><span class="dot"></span>${esc(sc.subtitle)}</div>` : ""}${sc.title ? `<div class="h" style="font-size:${u(size)};max-width:${LAYOUT === "wide" ? 24 : 16}ch">${kineticWords(splitWords(sc.title), p, { rise: 1.6 })}</div>` : ""}${sc.body ? `<p class="body" style="${fadeUp(clamp((p - 0.15) / 0.3))};text-align:inherit">${esc(sc.body)}</p>` : ""}</div></div>`;
  }
  function fullCanvas(scale, cls, capHtml, extraStyle = "") {
    const cw = Math.max(2, Math.round(W * scale)), chh = Math.max(2, Math.round(H * scale));
    return `<div class="full-wrap"><canvas class="full ${cls || ""}" width="${cw}" height="${chh}" style="${extraStyle}"></canvas>${capHtml || ""}</div>`;
  }
  function findCanvas(st, sc, lf, lp) {
    if (!st.canvas) {
      st.canvas = C.content.querySelector(".full-wrap canvas");
      st.capEl = C.content.querySelector(".full-wrap .cap-block");
      if (!st.canvas) return null;
    }
    if (st.capEl) st.capEl.outerHTML = caption(sc, lp, st.capOpts || {});
    st.capEl = C.content.querySelector(".full-wrap .cap-block");
    return st.canvas;
  }
  // Components that mount once ({ live: false }) animate their caption from here: a caption built once at mount
  // would be frozen at its first frame (opacity 0) for the whole scene.
  function refreshCaption(st, sc, lp) {
    if (!st.capOpts) return;
    const el = C.content.querySelector(".full-wrap .cap-block");
    if (el) el.outerHTML = caption(sc, lp, st.capOpts);
  }
  const warn = (msg) => `<div class="lib-missing">${esc(msg)}</div>`;

  // ------------------------------------------------------------ three_scene (3D)
  DOC("three_scene", "Real-time 3D scene rendered with three.js (WebGL): parametric objects, PBR materials, lights, fog, floor grid, star field, orbiting camera and optional bloom.", "three,objects,lights,camera,fog,floor,stars,bloom,renderScale,background", ["three"]);
  R("three_scene", (sc, lf, lp, en, st) => {
    const v = sc.visual.three || {};
    const scale = clamp(num(sc.visual.renderScale ?? v.renderScale, 0.5), 0.1, 1);
    st.capOpts = { pos: v.caption || "bottom", delay: 0.1 };
    st.after = () => {
      const canvas = findCanvas(st, sc, lf, lp);
      const T = lib("three");
      if (!T) { canvas.replaceWith(warn("three")); return; }
      const cw = canvas.width, chh = canvas.height;
      const renderer = new T.WebGLRenderer({ canvas, antialias: v.antialias !== false && scale >= 0.5, alpha: true, preserveDrawingBuffer: true, powerPreference: "high-performance" });
      renderer.setPixelRatio(1); renderer.setSize(cw, chh, false);
      if (v.toneMapping !== "none") renderer.toneMapping = T.ACESFilmicToneMapping;
      renderer.toneMappingExposure = num(v.exposure, 1.0);
      const scene = new T.Scene();
      if (v.background) scene.background = new T.Color(v.background);
      if (v.fog) scene.fog = new T.Fog(v.fog.color || PAL.background, num(v.fog.near, 8), num(v.fog.far, 40));
      const camera = v.camera || {};
      const cam = new T.PerspectiveCamera(num(camera.fov, 42), cw / chh, 0.05, 3000);
      // lights
      const L = v.lights || [{ type: "hemisphere", intensity: 0.9 }, { type: "directional", position: [4, 8, 6], intensity: 2.4 }];
      for (const l of L) {
        const lt = (l.type || "point").toLowerCase(); const intensity = num(l.intensity, 1);
        const colr = col(l.color, 0);
        let light = null;
        if (lt === "ambient") light = new T.AmbientLight(colr, intensity);
        else if (lt === "hemisphere") light = new T.HemisphereLight(colr, col(l.groundColor, 2), intensity);
        else if (lt === "directional") { light = new T.DirectionalLight(colr, intensity * 2.4); }
        else if (lt === "point") { light = new T.PointLight(colr, intensity * 24, 0, 1.3); }
        else if (lt === "spot") { light = new T.SpotLight(colr, intensity * 60, 0, l.angle || Math.PI / 6, 0.4, 1.2); }
        else if (lt === "rect") { light = new T.RectAreaLight(colr, intensity * 6, num(l.width, 8), num(l.height, 6)); }
        if (!light) continue;
        const p = P3(l.position, [0, 8, 4]); light.position.set(p[0], p[1], p[2]);
        if (l.target) light.target.position.set(...P3(l.target));
        if (l.castShadow || v.shadows) light.castShadow = true;
        scene.add(light);
        if (l.target) scene.add(light.target);
      }
      // floor / grid
      if (v.floor) {
        const size = num(v.floor.size, 60);
        if (v.floor.grid !== false) { const grid = new T.GridHelper(size, num(v.floor.divisions, 30), col(v.floor.color, 0), col(v.floor.colorMinor, 2)); grid.material.opacity = num(v.floor.opacity, 0.5); grid.material.transparent = true; scene.add(grid); }
        if (v.floor.plane) { const mesh = new T.Mesh(new T.PlaneGeometry(size, size), new T.MeshStandardMaterial({ color: v.floor.planeColor || PAL.background, roughness: 0.9, metalness: 0.1, transparent: true, opacity: num(v.floor.planeOpacity, 1) })); mesh.rotation.x = -Math.PI / 2; mesh.position.y = -0.01; scene.add(mesh); }
        if (v.floor.position) { scene.children.forEach((c) => c.isGridHelper && c.position.set(...P3(v.floor.position))); }
      }
      // stars
      if (v.stars) {
        const n = Math.max(4, Math.min(20000, Math.round(num(v.stars.count ?? v.stars, 1500)))); const rng = mulberry32(sc.seed + 3);
        const pos = new Float32Array(n * 3); const R0 = num(v.stars.radius, 120);
        for (let i = 0; i < n; i++) { const th = rng() * Math.PI * 2, ph = Math.acos(2 * rng() - 1), r = R0 * (0.6 + 0.4 * rng()); pos[i * 3] = r * Math.sin(ph) * Math.cos(th); pos[i * 3 + 1] = r * Math.cos(ph); pos[i * 3 + 2] = r * Math.sin(ph) * Math.sin(th); }
        const geo = new T.BufferGeometry(); geo.setAttribute("position", new T.BufferAttribute(pos, 3));
        scene.add(new T.Points(geo, new T.PointsMaterial({ color: v.stars.color || PAL.text, size: num(v.stars.size, 0.35), sizeAttenuation: true, transparent: true, opacity: num(v.stars.opacity, 0.9) })));
      }
      // objects
      const objects = Array.isArray(v.objects) ? v.objects : (sc.visual.items || []).length ? [] : (v.object ? [v.object] : [{ type: "torusKnot" }]);
      const anims = [];
      const mkMat = (o) => {
        const m = { color: o.color || col(o.colorIdx, 0), emissive: o.emissive || "#000000", emissiveIntensity: num(o.emissiveIntensity, o.emissive ? 1 : 0), metalness: num(o.metalness, 0.35), roughness: num(o.roughness, 0.35), wireframe: !!o.wireframe, flatShading: !!o.flatShading, transparent: o.opacity != null || o.transparent, opacity: num(o.opacity, 1), side: o.side === "double" ? T.DoubleSide : T.FrontSide };
        return (o.transmission != null || o.clearcoat != null) ? new T.MeshPhysicalMaterial({ ...m, transmission: num(o.transmission, 0), clearcoat: num(o.clearcoat, 0), thickness: num(o.thickness, 1), ior: num(o.ior, 1.45) }) : new T.MeshStandardMaterial(m);
      };
      const mkGeo = (o) => {
        const a = Array.isArray(o.args) ? o.args : []; const t = (o.type || "box").toLowerCase();
        switch (t) {
          case "sphere": return new T.SphereGeometry(a[0] ?? 1.2, a[1] ?? 48, a[2] ?? 32);
          case "box": case "cube": return new T.BoxGeometry(a[0] ?? 1.6, a[1] ?? 1.6, a[2] ?? 1.6, a[3] ?? 1, a[4] ?? 1, a[5] ?? 1);
          case "torus": return new T.TorusGeometry(a[0] ?? 1.3, a[1] ?? 0.45, a[2] ?? 24, a[3] ?? 96);
          case "torusknot": case "knot": return new T.TorusKnotGeometry(a[0] ?? 1.1, a[1] ?? 0.34, a[2] ?? 200, a[3] ?? 24, a[4] ?? 2, a[5] ?? 3);
          case "cylinder": return new T.CylinderGeometry(a[0] ?? 0.8, a[1] ?? 0.8, a[2] ?? 2, a[3] ?? 48, a[4] ?? 1, a[5] ?? false);
          case "cone": return new T.ConeGeometry(a[0] ?? 1, a[1] ?? 2.2, a[2] ?? 48, 1, a[3] ?? false);
          case "icosahedron": return new T.IcosahedronGeometry(a[0] ?? 1.2, a[1] ?? 0);
          case "dodecahedron": return new T.DodecahedronGeometry(a[0] ?? 1.2, a[1] ?? 0);
          case "octahedron": return new T.OctahedronGeometry(a[0] ?? 1.2, a[1] ?? 0);
          case "tetrahedron": return new T.TetrahedronGeometry(a[0] ?? 1.3, a[1] ?? 0);
          case "ring": return new T.RingGeometry(a[0] ?? 0.8, a[1] ?? 1.3, a[2] ?? 64);
          case "capsule": return new T.CapsuleGeometry(a[0] ?? 0.5, a[1] ?? 1.2, a[2] ?? 8, a[3] ?? 24);
          case "plane": return new T.PlaneGeometry(a[0] ?? 2, a[1] ?? 2, a[2] ?? 1, a[3] ?? 1);
          case "circle": return new T.CircleGeometry(a[0] ?? 1, a[1] ?? 64);
          case "lathe": { const pts = (o.profile || [[0, 0], [0.8, 0.2], [1.1, 1.2], [0.6, 2.4], [0.9, 3]]).map((p) => new T.Vector2(p[0], p[1])); return new T.LatheGeometry(pts, a[0] ?? 64); }
          case "tube": { const curve = new T.CatmullRomCurve3((o.path || [[-3, 0, 0], [0, 1.2, 1], [2, -0.6, -1], [3.5, 0.4, 0.5]]).map((p) => new T.Vector3(...P3(p)))); return new T.TubeGeometry(curve, a[0] ?? 120, a[1] ?? 0.22, a[2] ?? 16, false); }
          case "terrain": { const g = new T.PlaneGeometry(a[0] ?? 14, a[1] ?? 14, a[2] ?? 80, a[3] ?? 80); g.rotateX(-Math.PI / 2); const posA = g.attributes.position; const rng = mulberry32(sc.seed + 9); const h = new Float32Array(posA.count * 3); for (let i = 0; i < posA.count; i++) { const x = posA.getX(i), z = posA.getZ(i); const y = Math.sin(x * 0.7 + rng() * 0.2) * Math.cos(z * 0.5) * 0.6 + Math.sin((x + z) * 1.7) * 0.25; posA.setY(i, y); } g.computeVertexNormals(); return g; }
          default: return new T.BoxGeometry(1.5, 1.5, 1.5);
        }
      };
      objects.forEach((o, i) => {
        const inst = o.instances ? Math.max(1, Math.min(5000, Math.round(o.instances.count || 12))) : 1;
        const geo = mkGeo(o); const mat = mkMat(o); const rng = mulberry32((sc.seed + 31 * (i + 1)) | 0);
        const baseP = P3(o.position, [0, 1, 0]); const baseR = P3(o.rotation); const baseS = Array.isArray(o.scale) ? o.scale : [o.scale ?? 1, o.scale ?? 1, o.scale ?? 1];
        const group = new T.Group(); group.position.set(baseP[0], baseP[1], baseP[2]); scene.add(group);
        for (let k = 0; k < inst; k++) {
          const mesh = new T.Mesh(geo, mat);
          const spread = o.instances ? P3(o.instances.spread, [8, 5, 8]) : [0, 0, 0];
          let ox = 0, oy = 0, oz = 0;
          if (o.instances && o.instances.grid) { const g = o.instances.grid; const gx = k % g[0], gy = Math.floor(k / (g[0] * g[2] || 1)) % g[1], gz = Math.floor(k / g[0]) % g[2]; ox = (gx - (g[0] - 1) / 2) * spread[0]; oy = (gy - (g[1] - 1) / 2) * spread[1]; oz = (gz - (g[2] - 1) / 2) * spread[2]; }
          else if (o.instances) { ox = (rng() - 0.5) * spread[0]; oy = (rng() - 0.5) * spread[1]; oz = (rng() - 0.5) * spread[2]; }
          mesh.position.set(ox, oy, oz); mesh.rotation.set(baseR[0] + (o.instances ? rng() * Math.PI : 0), baseR[1] + (o.instances ? rng() * Math.PI : 0), baseR[2]);
          mesh.scale.set(baseS[0] * (o.instances ? 0.5 + rng() : 1), baseS[1] * (o.instances ? 0.5 + rng() : 1), baseS[2] * (o.instances ? 0.5 + rng() : 1));
          if (v.shadows || o.castShadow) { mesh.castShadow = true; }
          mesh.userData = { baseR: [mesh.rotation.x, mesh.rotation.y, mesh.rotation.z], baseS: [mesh.scale.x, mesh.scale.y, mesh.scale.z], baseP: [mesh.position.x, mesh.position.y, mesh.position.z], phase: rng() * Math.PI * 2 };
          anims.push({ mesh, o }); group.add(mesh);
        }
      });
      if (v.shadows) { renderer.shadowMap.enabled = true; renderer.shadowMap.type = T.PCFSoftShadowMap; scene.traverse((c) => { if (c.isMesh && v.floor) { c.receiveShadow = true; } }); }
      // bloom
      let composer = null;
      if (v.bloom) { const strength = num(v.bloom.strength, 0.8); composer = new T.EffectComposer(renderer); composer.addPass(new T.RenderPass(scene, cam)); composer.addPass(new T.UnrealBloomPass(new T.Vector2(cw, chh), strength, num(v.bloom.radius, 0.6), num(v.bloom.threshold, 0.85))); composer.addPass(new T.OutputPass()); }
      st.three = { renderer, scene, cam, camera, anims, objects, composer, v };
      st.dispose = () => { try { scene.traverse((c) => { c.geometry && c.geometry.dispose(); c.material && (Array.isArray(c.material) ? c.material.forEach((m) => m.dispose()) : c.material.dispose()); }); composer && composer.dispose && composer.dispose(); renderer.dispose(); renderer.forceContextLoss && renderer.forceContextLoss(); } catch (e) { /* ignore */ } };
    };
    st.frame = (lf2, lp2) => {
      const s = st.three; if (!s) return;
      const t = lf2 / FPS; const c = s.camera || {};
      let pos = P3(c.position, [0, 2.6, 7.5]);
      if (c.orbit) { const r = num(c.orbit.radius, 8), a = (c.orbit.phase || 0) + t * num(c.orbit.speed, 12) * Math.PI / 180; pos = [Math.cos(a) * r + (c.orbit.center ? c.orbit.center[0] : 0), num(c.orbit.height, 2.2) + Math.sin(t * 0.4) * num(c.orbit.bob, 0) + (c.orbit.center ? c.orbit.center[1] : 0), Math.sin(a) * r + (c.orbit.center ? c.orbit.center[2] : 0)]; }
      if (c.dolly) { const k = easeInOutCubic(clamp(lp2)); pos = [lerp(pos[0], c.dolly.position[0], k), lerp(pos[1], c.dolly.position[1], k), lerp(pos[2], c.dolly.position[2], k)]; }
      if (c.intro && lf2 < FPS * 1.2) { const k = easeOutCubic(lf2 / (FPS * 1.2)); pos = [pos[0], pos[1] * (2.2 - 1.2 * k), pos[2] * (2.4 - 1.4 * k)]; }
      s.cam.position.set(pos[0], pos[1], pos[2]); s.cam.lookAt(...P3(c.lookAt, [0, 1, 0]));
      for (const { mesh, o } of s.anims) {
        const m = o.motion || {}; const ud = mesh.userData;
        const spin = m.spin || (o.spin || [0, 0, 0]); const fl = m.float || o.float; const pl = m.pulse || o.pulse; const orb = m.orbit || o.orbit;
        let rx = ud.baseR[0] + spin[0] * t * Math.PI / 180, ry = ud.baseR[1] + spin[1] * t * Math.PI / 180, rz = ud.baseR[2] + (spin[2] || 0) * t * Math.PI / 180;
        if (m.wobble) { rx += Math.sin(t * m.wobble.rate + ud.phase) * m.wobble.amplitude; ry += Math.cos(t * m.wobble.rate * 0.8 + ud.phase) * m.wobble.amplitude * 0.6; }
        mesh.rotation.set(rx, ry, rz);
        let px = ud.baseP[0], py = ud.baseP[1], pz = ud.baseP[2];
        if (fl) py += Math.sin(t * num(fl.rate, 1.2) + ud.phase) * num(fl.amplitude, 0.25);
        if (orb) { const rr = num(orb.radius, 3), aa = t * num(orb.speed, 20) * Math.PI / 180 + ud.phase; if (orb.axis === "x") { py += Math.cos(aa) * rr; pz += Math.sin(aa) * rr; } else { px += Math.cos(aa) * rr; pz += Math.sin(aa) * rr; } }
        mesh.position.set(px, py, pz);
        let sc3 = 1;
        if (pl) sc3 *= 1 + Math.sin(t * num(pl.rate, 2) + ud.phase) * num(pl.amplitude, 0.08);
        if (AUDIO.has && (o.react || s.v.react)) sc3 *= 1 + (o.react ?? s.v.react) * AUDIO.beat(lf2 + sc.startFrame) * 0.25;
        if (s.v.intro !== false) { const k = easeOutBack(clamp((lp2 - (o.delay || 0) * 0.4) / 0.25)); sc3 *= 0.001 + 0.999 * Math.max(k, 0); }
        mesh.scale.set(ud.baseS[0] * sc3, ud.baseS[1] * sc3, ud.baseS[2] * sc3);
      }
      if (s.composer) s.composer.render(); else s.renderer.render(s.scene, s.cam);
    };
    return fullCanvas(scale, "three-canvas", caption(sc, lp, st.capOpts), v.pixelated ? "image-rendering:pixelated" : "");
  }, { live: false });

  // ------------------------------------------------------------ shader_scene (GLSL)
  DOC("shader_scene", "Full-screen GLSL fragment shader (Shadertoy-style mainImage): write the body of the shader; iTime, iResolution, iFrame, iProgress, iAudio and iPalette uniforms are provided. Render at a lower renderScale for heavy shaders.", "shader,renderScale,frameRate,pixelated", ["three"]);
  R("shader_scene", (sc, lf, lp, en, st) => {
    const v = sc.visual.shader || {};
    const scale = clamp(num(v.renderScale ?? sc.visual.renderScale, 0.5), 0.05, 1);
    const code = String(v.code || "").trim() || "void mainImage(out vec4 c, in vec2 p) { vec2 uv = p / iResolution.xy; c = vec4(uv, 0.5 + 0.5 * sin(iTime), 1.0); }";
    st.after = () => {
      const canvas = findCanvas(st, sc, lf, lp);
      const T = lib("three");
      if (!T) { canvas.replaceWith(warn("three")); return; }
      const cw = canvas.width, chh = canvas.height;
      const renderer = new T.WebGLRenderer({ canvas, antialias: false, alpha: false, preserveDrawingBuffer: true, powerPreference: "high-performance" });
      renderer.setPixelRatio(1); renderer.setSize(cw, chh, false);
      const scene = new T.Scene(); const cam = new T.OrthographicCamera(-1, 1, 1, -1, 0, 1);
      const uniforms = { iTime: { value: 0 }, iFrame: { value: 0 }, iProgress: { value: 0 }, iResolution: { value: new T.Vector2(cw, chh) }, iAudio: { value: new T.Vector4(0, 0, 0, 0) }, iPalette: { value: PAL_ARR().slice(0, 5).map((c) => { const [r, g, b] = hexToRgb(c); return new T.Vector3(r / 255, g / 255, b / 255); }) } };
      const decls = [];
      for (const [k, val] of Object.entries(v.uniforms || {})) {
        if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(k)) continue;
        if (Array.isArray(val)) { const n = Math.min(4, val.length); uniforms[k] = { value: new (n === 2 ? T.Vector2 : n === 3 ? T.Vector3 : T.Vector4)(...val) }; decls.push(`uniform vec${n} ${k};`); }
        else { uniforms[k] = { value: Number(val) || 0 }; decls.push(`uniform float ${k};`); }
      }
      const frag = `precision highp float; uniform float iTime; uniform vec2 iResolution; uniform float iFrame; uniform float iProgress; uniform vec4 iAudio; uniform vec3 iPalette[5]; varying vec2 vUv; ${decls.join(" ")}\n${code}\nvoid main() { mainImage(gl_FragColor, vUv * iResolution); }`;
      const material = new T.ShaderMaterial({ uniforms, vertexShader: "varying vec2 vUv; void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }", fragmentShader: frag, depthTest: false, depthWrite: false });
      const mesh = new T.Mesh(new T.PlaneGeometry(2, 2), material); scene.add(mesh);
      st.sh = { renderer, scene, cam, uniforms, material };
      st.dispose = () => { try { mesh.geometry.dispose(); material.dispose(); renderer.dispose(); renderer.forceContextLoss && renderer.forceContextLoss(); } catch (e) { /* ignore */ } };
    };
    st.frame = (lf2, lp2) => {
      const s = st.sh; if (!s) return;
      const fr = Math.max(1, Math.round(num(sc.visual.shader.frameRate, 60)));
      const step = Math.floor(lf2 / (FPS / fr)) * (FPS / fr);
      s.uniforms.iTime.value = (sc.startFrame + step) / FPS; s.uniforms.iFrame.value = sc.startFrame + step; s.uniforms.iProgress.value = lp2;
      s.uniforms.iAudio.value.set(AUDIO.level(sc.startFrame + lf2), AUDIO.band(sc.startFrame + lf2, "low"), AUDIO.band(sc.startFrame + lf2, "mid"), AUDIO.beat(sc.startFrame + lf2));
      s.renderer.render(s.scene, s.cam);
    };
    return fullCanvas(scale, "shader-canvas", caption(sc, lp, { pos: "bottom", delay: 0.1 }), v.pixelated ? "image-rendering:pixelated" : "");
  }, { live: false });

  // ------------------------------------------------------------ physics_scene (matter-js)
  DOC("physics_scene", "Deterministic 2D rigid-body simulation (matter-js): boxes, circles, polygons, walls, gravity, restitution; bodies drop, bounce, roll and stack in sync with the timeline.", "physics,bodies,gravity,walls,restitution,friction,timeScale,substeps,trail,labels", ["matter"]);
  R("physics_scene", (sc, lf, lp, en, st) => {
    const v = sc.visual.physics || {};
    st.after = () => { st.canvas = C.content.querySelector(".full-wrap canvas"); st.ctx = st.canvas.getContext("2d"); };
    st.frame = (lf2, lp2) => {
      const canvas = st.canvas; if (!canvas) return;
      const M = lib("matter"); if (!M) { canvas.replaceWith(warn("matter")); st.canvas = null; return; }
      M.Common.random = mulberry32(sc.seed + 17);
      const bodies = v.bodies || [];
      const stepOnce = (eng) => { for (let k = 0; k < Math.max(1, Math.round(num(v.substeps, 1))); k++) M.Engine.update(eng, 1000 / FPS * num(v.timeScale, 1)); if (v.trail) { for (const b of eng.tracked) { b.__hist.push([b.position.x, b.position.y, b.angle]); if (b.__hist.length > 24) b.__hist.shift(); } } };
      const build = () => {
        const eng = M.Engine.create(); eng.gravity.x = num((v.gravity || [0, 1])[0], 0); eng.gravity.y = num((v.gravity || [0, 1])[1], 1);
        const wallOpts = { isStatic: true, restitution: 0.4, friction: 0.05, label: "wall" };
        const T0 = 400;
        if (v.walls !== false) M.Composite.add(eng.world, [M.Bodies.rectangle(W / 2, H + T0 / 2, W * 2, T0, wallOpts), M.Bodies.rectangle(W / 2, -T0 / 2, W * 2, T0, wallOpts), M.Bodies.rectangle(-T0 / 2, H / 2, T0, H * 2, wallOpts), M.Bodies.rectangle(W + T0 / 2, H / 2, T0, H * 2, wallOpts)]);
        const tracked = [];
        bodies.forEach((b, i) => {
          const x = num(b.x, 30) * U, y = num(b.y, 10) * U, w = num(b.w, 8) * U, h = num(b.h, 8) * U, r = num(b.r ?? b.d ?? 8, 8) * U * (b.d ? 0.5 : 1);
          const opts = { isStatic: !!b.isStatic, restitution: num(b.restitution ?? v.restitution, 0.55), friction: num(b.friction ?? v.friction, 0.08), frictionAir: num(b.frictionAir ?? v.frictionAir, 0.004), density: num(b.density, 0.0012), angle: num(b.angle, 0), chamfer: b.radius ? { radius: b.radius * U } : undefined, label: b.label || `b${i}` };
          let body = null; const shape = (b.shape || "box").toLowerCase();
          if (shape === "circle") body = M.Bodies.circle(x, y, r, opts);
          else if (shape === "polygon") body = M.Bodies.polygon(x, y, Math.max(3, Math.round(num(b.sides, 6))), r, opts);
          else if (shape === "trapezoid") body = M.Bodies.trapezoid(x, y, w, h, num(b.slope, 0.5), opts);
          else if (shape === "points" && Array.isArray(b.points)) body = M.Bodies.fromVertices(x, y, [b.points.map((p) => ({ x: p[0] * U, y: p[1] * U }))], opts, true);
          else body = M.Bodies.rectangle(x, y, w, h, opts);
          if (!body) return;
          body.__color = b.color || col(b.colorIdx, i % 3); body.__stroke = b.stroke; body.__hist = []; if (!body.isStatic) tracked.push(body);
          M.Composite.add(eng.world, body);
        });
        eng.tracked = tracked;
        return eng;
      };
      let eng;
      if (st.eng && st.lf !== undefined && lf2 === st.lf + 1) { eng = st.eng; stepOnce(eng); }
      else { eng = build(); for (let i = 0; i < lf2; i++) stepOnce(eng); if (st.eng) M.Engine.clear(st.eng); }
      st.eng = eng; st.lf = lf2;
      const ctx = st.ctx; ctx.setTransform(1, 0, 0, 1, 0, 0); ctx.clearRect(0, 0, W, H);
      const drawBody = (b, alpha, offset) => {
        const verts = b.vertices; if (!verts || !verts.length) return;
        ctx.beginPath(); verts.forEach((p, i) => (i ? ctx.lineTo(p.x + (offset ? offset[0] : 0), p.y + (offset ? offset[1] : 0)) : ctx.moveTo(p.x, p.y))); ctx.closePath();
        ctx.globalAlpha = alpha; ctx.fillStyle = b.__color || PAL.primary; if (b.label === "wall") ctx.fillStyle = col(v.wallColor, 2);
        ctx.fill(); if (b.__stroke !== false && b.label !== "wall") { ctx.strokeStyle = LIGHT ? "rgba(0,0,0,0.35)" : "rgba(255,255,255,0.6)"; ctx.lineWidth = Math.max(1, U * 0.12); ctx.stroke(); }
        if (b.label !== "wall" && b.__color) { // shine dot so rotation reads on squares/circles
          const c = b.position; const a = b.angle; ctx.fillStyle = "rgba(255,255,255,0.35)"; ctx.beginPath(); ctx.arc(c.x + Math.cos(a) * U * 1.4, c.y + Math.sin(a) * U * 1.4, U * 0.45, 0, Math.PI * 2); ctx.fill();
        }
        ctx.globalAlpha = 1;
      };
      if (v.trail) { // trail as dots along history
        for (const b of eng.tracked) for (let i = 0; i < b.__hist.length; i += 2) { const p = b.__hist[i]; ctx.globalAlpha = (i / b.__hist.length) * 0.35; ctx.fillStyle = b.__color || PAL.primary; ctx.beginPath(); ctx.arc(p[0], p[1], Math.max(1.5, U * 0.25), 0, Math.PI * 2); ctx.fill(); }
        ctx.globalAlpha = 1;
      }
      eng.world.bodies.forEach((b) => { if (b.label !== "wall" || v.showWalls) drawBody(b, 1, null); });
      if (v.labels) { ctx.fillStyle = PAL.text; ctx.font = `700 ${U * 1.4}px ${getComputedStyle(document.documentElement).getPropertyValue("--mono")}`; ctx.textAlign = "center"; ctx.textBaseline = "middle"; eng.world.bodies.forEach((b) => { if (b.label && b.label !== "wall" && !/^b\d+$/.test(b.label)) { ctx.save(); ctx.translate(b.position.x, b.position.y); ctx.rotate(b.angle); ctx.fillText(b.label, 0, 0); ctx.restore(); } }); }
    };
    st.dispose = () => { if (st.eng && lib("matter")) { try { lib("matter").Engine.clear(st.eng); } catch (e) { /* ignore */ } } st.eng = null; st.lf = undefined; };
    return fullCanvas(1, "physics-canvas", caption(sc, lp, { pos: "top", delay: 0.1 }));
  }, { live: false });

  // ------------------------------------------------------------ sketch_scene (rough.js)
  DOC("sketch_scene", "Hand-drawn sketch diagram (rough.js): rectangles, circles, polygons, lines, arrows and paths in pen/pencil/hachure styles, drawn progressively with a sketchy settle.", "sketch,shapes,roughness,bowing,fillStyle,strokeWidth,labels", ["rough"]);
  R("sketch_scene", (sc, lf, lp, en, st) => {
    const v = sc.visual.sketch || {};
    st.after = () => { st.canvas = C.content.querySelector(".full-wrap canvas"); st.ctx = st.canvas.getContext("2d"); };
    st.frame = (lf2, lp2) => {
      const canvas = st.canvas; if (!canvas) return;
      const rough = lib("rough"); if (!rough) { canvas.replaceWith(warn("rough")); st.canvas = null; return; }
      const rc = rough.canvas(canvas);
      const shapes = Array.isArray(v.shapes) ? v.shapes : (sc.visual.steps || splitWords(sc.title || "sketch")).map((s, i) => ({ type: "rect", x: 14 + i * 18, y: 40, w: 14, h: 12, label: s }));
      const ctx = st.ctx; ctx.setTransform(1, 0, 0, 1, 0, 0); ctx.clearRect(0, 0, W, H);
      const base = { roughness: num(v.roughness, 1.4), bowing: num(v.bowing, 1), strokeWidth: num(v.strokeWidth, 2.4), stroke: v.stroke || PAL.text, fill: v.fill || rgba(PAL.primary, 0.3), fillStyle: v.fillStyle || "hachure", fillWeight: num(v.fillWeight, 1.2), hachureGap: num(v.hachureGap, 6), hachureAngle: num(v.hachureAngle, -41), seed: (sc.seed || 3) + 5, curveFitting: 0.95 };
      shapes.forEach((s, i) => {
        const at = num(s.at, i * 0.12), p = clamp((lp2 - at) / num(s.dur, 0.3)); if (p <= 0) return;
        const o = { ...base, ...s, roughness: (s.roughness ?? base.roughness) * (1 + 2.5 * (1 - easeOutCubic(p))), fillWeight: (s.fillWeight ?? base.fillWeight), seed: (s.seed ?? base.seed) + i };
        ctx.save(); ctx.globalAlpha = clamp(p * 1.5);
        if (v.wipe !== false) { ctx.beginPath(); ctx.rect(0, 0, W * easeOutCubic(p), H); ctx.clip(); }
        const t = (s.type || "rect").toLowerCase(); const X = (n) => num(n, 0) * U;
        try {
          if (t === "rect" || t === "box") rc.rectangle(X(s.x), X(s.y), X(s.w), X(s.h), o);
          else if (t === "circle") rc.circle(X(s.x), X(s.y), X(s.d ?? s.r ? s.r * 2 : 10), o);
          else if (t === "ellipse") rc.ellipse(X(s.x), X(s.y), X(s.w), X(s.h), o);
          else if (t === "polygon" || t === "polyline" || t === "path" || t === "linearPath") { const pts = (s.points || [[10, 10], [30, 10], [20, 30]]).map((q) => [X(q[0]), X(q[1])]); if (t === "polygon") rc.polygon([pts[0], pts[2 % pts.length], pts[1 % pts.length], ...pts.slice(2)], o); else rc.linearPath(pts, o); }
          else if (t === "line") rc.line(X(s.x1 ?? s.x), X(s.y1 ?? s.y), X(s.x2 ?? s.x + 10), X(s.y2 ?? s.y), o);
          else if (t === "arc") rc.arc(X(s.x), X(s.y), X(s.d ?? 10), num(s.start, 0), num(s.stop, Math.PI * 2), !!s.closed, o);
          else if (t === "pathd" || t === "svg") rc.path(s.d, o);
          else if (t === "arrow") { rc.line(X(s.x1 ?? s.x), X(s.y1 ?? s.y), X(s.x2 ?? s.x + 20), X(s.y2 ?? s.y), o); const hx = X(s.x2 ?? s.x + 20), hy = X(s.y2 ?? s.y), a = Math.atan2(hy - X(s.y1 ?? s.y), hx - X(s.x1 ?? s.x)); const hl = X(num(s.head, 3)); rc.line(hx, hy, hx - Math.cos(a - 0.5) * hl, hy - Math.sin(a - 0.5) * hl, o); rc.line(hx, hy, hx - Math.cos(a + 0.5) * hl, hy - Math.sin(a + 0.5) * hl, o); }
          else if (t === "dot") rc.circle(X(s.x), X(s.y), X(s.d ?? 2), { ...o, fill: s.fill || PAL.accent, fillStyle: "solid", roughness: 0.6 });
        } catch (e) { window.__RKF_ERRORS__.push(`sketch shape ${t}: ${e && e.message}`); }
        ctx.restore();
      });
      if (v.labels !== false) {
        ctx.fillStyle = PAL.text;
        ctx.font = `600 ${U * num(v.labelSize, 2.2)}px ${getComputedStyle(document.documentElement).getPropertyValue("--body")}`;
        const labels = Array.isArray(v.labels) ? v.labels : shapes.filter((s) => s.label).map((s) => ({ x: s.x + (s.w || 10) / 2, y: s.y + (s.h || 10) / 2, text: s.label, at: s.at, dur: s.dur, color: s.labelColor }));
        labels.forEach((l, i) => { const p = clamp((lp2 - num(l.at, i * 0.12 + 0.08)) / 0.3); if (p <= 0) return; ctx.globalAlpha = p; ctx.fillStyle = l.color || PAL.text; ctx.textAlign = l.align || "center"; ctx.textBaseline = "middle"; ctx.fillText(String(l.text), num(l.x, 50) * U, num(l.y, 50) * U); });
        ctx.globalAlpha = 1;
      }
    };
    return fullCanvas(1, "sketch-canvas", caption(sc, lp, { pos: "top", delay: 0.1 }));
  }, { live: false });

  // ------------------------------------------------------------ flat_3d (zdog)
  DOC("flat_3d", "Flat-designer 3D illustration (Zdog): extruded circles, rects, cones, cylinders, hemispheres, polygons, shapes and polyhedra, each with its own rotation/spin, zoomable.", "zdog,shapes,rotate,spin,zoom", ["zdog"]);
  R("flat_3d", (sc, lf, lp, en, st) => {
    const v = sc.visual.zdog || {};
    st.after = () => { st.canvas = C.content.querySelector(".full-wrap canvas"); };
    st.frame = (lf2, lp2) => {
      const canvas = st.canvas; if (!canvas) return;
      const Z = lib("zdog"); if (!Z) { canvas.replaceWith(warn("zdog")); st.canvas = null; return; }
      if (!st.il) {
        const il = new Z.Illustration({ element: canvas, width: W, height: H, rotate: { x: num((v.rotate || [])[0], 0.3), y: num((v.rotate || [])[1], -0.5), z: num((v.rotate || [])[2], 0) }, zoom: num(v.zoom, 1.2) });
        const shapes = Array.isArray(v.shapes) ? v.shapes : [{ type: "cylinder", diameter: 12, length: 8, color: PAL.primary, translate: { z: -4 } }, { type: "cone", diameter: 10, length: 8, color: PAL.accent, translate: { z: 4 } }];
        shapes.forEach((s, i) => {
          const t = (s.type || "ellipse").toLowerCase(); const o = { ...s, translate: s.translate ? { x: num(s.translate.x, 0) * U, y: num(s.translate.y, 0) * U, z: num(s.translate.z, 0) * U } : { z: 0 }, color: col(s.color, i % 3) }; o.stroke = num(s.stroke, 1.5) * U;
          const scale = num(s.scale ?? (v.scale ?? 1), 1); for (const k of ["diameter", "width", "height", "length", "depth", "radius"]) if (o[k] != null) o[k] = num(o[k]) * U * scale;
          if (o.path) o.path = o.path.map((q) => ({ x: q.x * U * scale, y: q.y * U * scale, z: (q.z || 0) * U * scale, move: q.move, arc: q.arc, command: q.command, bezier: q.bezier }));
          if (o.points) o.points = o.points.map((q) => ({ x: q.x * U * scale, y: q.y * U * scale, z: (q.z || 0) * U * scale }));
          let shape = null;
          if (t === "ellipse" || t === "circle") shape = new Z.Ellipse(o);
          else if (t === "rect" || t === "rectangle") shape = new Z.Rect(o);
          else if (t === "cone") shape = new Z.Cone(o);
          else if (t === "cylinder") shape = new Z.Cylinder(o);
          else if (t === "hemisphere") shape = new Z.Hemisphere(o);
          else if (t === "polygon") shape = new Z.Polygon(o);
          else if (t === "shape") shape = new Z.Shape(o);
          else if (t === "polyhedron") shape = new Z.Polyhedron(o);
          else if (t === "tube") shape = new Z.Shape({ ...o, closed: false });
          if (!shape) return;
          shape.__spin = s.spin || [0, 0, 0]; shape.__base = { x: num(s.rotate?.[0], 0), y: num(s.rotate?.[1], 0), z: num(s.rotate?.[2], 0) }; shape.__float = s.float; il.addChild(shape);
        });
        il.__shapes = il.children; st.il = il;
      }
      const il = st.il; const t = lf2 / FPS; const spin = v.spin || [0, 0, 0]; const intro = easeOutCubic(clamp(lp2 / 0.25));
      il.rotate.x = num((v.rotate || [])[0], 0.3) + spin[0] * t * Math.PI / 180; il.rotate.y = num((v.rotate || [])[1], -0.5) + spin[1] * t * Math.PI / 180; il.rotate.z = num((v.rotate || [])[2], 0) + (spin[2] || 0) * t * Math.PI / 180;
      il.zoom = num(v.zoom, 1.2) * (0.85 + 0.15 * intro) * (v.pulse && AUDIO.has ? 1 + v.pulse * AUDIO.beat(sc.startFrame + lf2) * 0.08 : 1);
      il.children.forEach((shape) => { const s = shape.__spin; const b = shape.__base; const fl = shape.__float; shape.rotate.x = b.x + s[0] * t * Math.PI / 180; shape.rotate.y = b.y + s[1] * t * Math.PI / 180; shape.rotate.z = b.z + (s[2] || 0) * t * Math.PI / 180; if (fl) shape.translate.y = shape.__y0 ?? (shape.__y0 = shape.translate.y), shape.translate.y = shape.__y0 + Math.sin(t * num(fl.rate, 1.2) + shape.__ph) * num(fl.amplitude, 1) * U; });
      il.updateGraph(); il.renderGraph();
    };
    return fullCanvas(1, "zdog-canvas", caption(sc, lp, { pos: "bottom", delay: 0.1 }));
  }, { live: false });

  // ------------------------------------------------------------ d3_viz
  DOC("d3_viz", "Data visualization drawn with d3 (SVG): tree, radial_tree, treemap, pack, sunburst, force graph, sankey, chord, world map with markers, contour field, histogram, strip plot, matrix.", "d3,type,data,margins,title", ["d3"]);
  R("d3_viz", (sc, lf, lp, en, st) => {
    const v = sc.visual.d3 || {};
    st.capOpts = { pos: sc.visual.caption === "top" ? "top" : "bottom", delay: 0.1 };  // `visual.caption: "top"` moves it above the plot
    st.after = () => { st.host = C.content.querySelector(".full-wrap .svg-host"); };
    st.frame = (lf2, lp2) => {
      refreshCaption(st, sc, lp2);
      const host = st.host; if (!host) return;
      const d3 = lib("d3"); if (!d3) { host.innerHTML = warn("d3"); return; }
      host.innerHTML = renderD3(d3, v, sc, lf2, lp2, st);
    };
    const cap = caption(sc, lp, st.capOpts);
    return `<div class="full-wrap"><div class="svg-host" style="width:${W}px;height:${H}px">${warn("d3")}</div>${cap}</div>`;
  }, { live: false });

  function renderD3(d3, v, sc, lf2, lp2, st) {
    const type = (v.type || "tree").toLowerCase(); const m = Object.assign({ top: U * 10, right: U * 8, bottom: U * 14, left: U * 8 }, v.margins || {});
    const cw = W - m.left - m.right, chh = H - m.top - m.bottom;
    const colors = d3.scaleOrdinal(v.colors || [PAL.primary, PAL.secondary, PAL.accent, PAL.text]);
    const stroke = PAL.text; const fs2 = num(v.fontSize, 2.1) * U; let fsL = fs2; const ease = easeOutCubic;
    let inner = ""; const frame = lf2;
    const t = clamp(lp2 / 0.8);
    if (type === "tree" || type === "radial_tree" || type === "cluster") {
      const root = d3.hierarchy(v.data || { name: sc.title || "root", children: (sc.visual.items || ["A", "B", "C"]).map((n) => ({ name: n })) });
      const radial = type === "radial_tree";
      if (radial) {
        const r = Math.min(cw, chh) / 2; const lay = d3.tree().size([2 * Math.PI, r]).separation((a, b) => (a.parent === b.parent ? 1 : 2) / (a.depth || 1)); lay(root);
        let li = 0;
        root.each((d) => { d.x0 = d.x; d.y0 = d.y; if (!d.children && d.parent) d.y0 = d.y + ((li++ % 2) ? -1 : 1) * Math.min(U * 3.6, r * 0.12); });
        /* leaves are visited in circular order, so neighbours (across family boundaries too) sit on alternating radii */
        const lv = root.leaves(); const n = lv.length; const pad = U * 0.9; const base = lv.map((d) => d.x0); const rnd = st.radial; fsL = fs2;
        /* each family's leaves may spread within its own sector plus 3/4 of the gap to the next family (families stay visually apart) */
        const sectors = new Map(); lv.forEach((d, i) => { if (d.parent) { const k = d.parent.data.name; const arr = sectors.get(k) || []; arr.push(base[i]); sectors.set(k, arr); } });
        const lim = lv.map((d, i) => { const arr = sectors.get(d.parent ? d.parent.data.name : "") || [base[i], base[i]]; const unit = arr.length > 1 ? (arr[arr.length - 1] - arr[0]) / (arr.length - 1) : 2 * Math.PI / (n + root.children.length); const m = unit * 0.75; return [arr[0] - m, arr[arr.length - 1] + m]; });
        if (rnd && rnd.data === v.data && rnd.fs2 === fs2 && rnd.cw === cw && rnd.chh === chh && rnd.n === n) { fsL = rnd.fsL; lv.forEach((d, i) => { d.x0 = rnd.a[i]; d.y0 = rnd.rr[i]; }); }
        else {
          for (let att = 0; att < 4; att++) {
            /* label de-collision at this label size: rotate leaves apart (all pairs, bounded sweeps, capped per sweep) until no two boxes overlap */
            const lh = fsL * 1.3;
            const box = (d) => { const w = fsL * 0.62 * String(d.data.name || d.data.id || "").length + pad; const x = Math.cos(d.x0 - Math.PI / 2) * d.y0; const y = Math.sin(d.x0 - Math.PI / 2) * d.y0; return x >= 0 ? { x0: x, x1: x + w, y0: y - lh / 2, y1: y + lh / 2 } : { x0: x - w, x1: x, y0: y - lh / 2, y1: y + lh / 2 }; };
            let hit = true;
            for (let it = 0; it < 24 && n > 1; it++) {
              const bs = lv.map(box); const disp = new Array(n).fill(0); hit = false;
              const part = (i, j, ba, bb) => { const ox = Math.min(ba.x1, bb.x1) - Math.max(ba.x0, bb.x0); const oy = Math.min(ba.y1, bb.y1) - Math.max(ba.y0, bb.y0); if (!(ox > 0 && oy > 0)) return; const phi = (lv[i].x0 + lv[j].x0) / 2; const rate = (f) => (Math.abs(f) < 0.05 ? Infinity : Math.abs(f)); const arc = Math.min(oy / rate(Math.sin(phi)), ox / rate(Math.cos(phi))) + U * 0.1; const push = Math.min(arc, U * 8) / r * 0.5; disp[i] -= push; disp[j] += push; hit = true; };
              for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) part(i, j, bs[i], bs[j]);
              part(n - 1, 0, bs[n - 1], bs[0]);
              if (!hit) break;
              for (let i = 0; i < n; i++) lv[i].x0 = Math.max(lim[i][0], Math.min(lim[i][1], lv[i].x0 + Math.max(-0.08, Math.min(0.08, disp[i]))));
            }
            if (!hit) break;
            /* too dense for this label size: start over from the layout's own angles with smaller labels (floor: half size) */
            lv.forEach((d, i) => { d.x0 = base[i]; }); fsL = Math.max(fsL * 0.85, fs2 * 0.5);
          }
          st.radial = { data: v.data, fs2, cw, chh, n, fsL, a: lv.map((d) => d.x0), rr: lv.map((d) => d.y0) };
        }
        root.each((d) => { d.px = Math.cos(d.x0 - Math.PI / 2) * d.y0; d.py = Math.sin(d.x0 - Math.PI / 2) * d.y0; });
      }      else { d3.tree().size([cw, chh])(root); root.each((d) => { d.px = d.y; d.py = d.x; }); }
      const line = radial ? d3.linkRadial().angle((d) => d.x0).radius((d) => d.y0) : d3.linkHorizontal().x((d) => d.y).y((d) => d.x);
      inner += `<g transform="translate(${m.left + (radial ? cw / 2 : 0)},${m.top + (radial ? chh / 2 : 0)})">` + root.links().map((l, i) => { const p = ease(clamp(t * 1.4 - i * 0.04)); const dd = line(l); if (!dd) return ""; return `<path d="${dd}" fill="none" stroke="${rgba(stroke, 0.45)}" stroke-width="${U * 0.18}" pathLength="1" stroke-dasharray="1" stroke-dashoffset="${(1 - p).toFixed(3)}"/>`; }).join("") + root.descendants().map((d, i) => { const p = ease(clamp(t * 1.6 - d.depth * 0.18)); const colr = d.depth ? colors(d.depth) : PAL.accent; const lbl = d.data.name || d.data.id || ""; const anchor = radial ? (d.px > 0 ? "start" : "end") : "start"; const lx = radial ? d.px : d.px; const ly = radial ? d.py : d.py; return `<g opacity="${p.toFixed(3)}"><circle cx="${lx.toFixed(1)}" cy="${ly.toFixed(1)}" r="${(U * (d.children ? 0.55 : 0.38) * (0.6 + 0.4 * p)).toFixed(2)}" fill="${colr}"/><text x="${(lx + (anchor === "start" ? U * 0.9 : -U * 0.9)).toFixed(1)}" y="${ly.toFixed(1)}" text-anchor="${anchor}" dominant-baseline="middle" font-size="${fsL.toFixed(1)}" font-weight="600" fill="${PAL.text}" font-family="var(--body)">${esc(lbl)}</text></g>`; }).join("") + "</g>";
    } else if (type === "treemap" || type === "pack" || type === "sunburst" || type === "partition") {
      const data = v.data || { name: sc.title || "root", children: (sc.visual.metrics || [{ label: "A", value: 30 }, { label: "B", value: 70 }]).map((m0) => ({ name: m0.label, value: m0.value })) };
      const root = d3.hierarchy(data).sum((d) => d.value || 0).sort((a, b) => (b.value || 0) - (a.value || 0));
      if (type === "treemap") { d3.treemap().size([cw, chh]).paddingInner(2).paddingOuter(2).round(true)(root); inner = `<g transform="translate(${m.left},${m.top})">` + root.leaves().map((d, i) => { const p = ease(clamp(t * 1.2 - d.depth * 0.2)); const k = clamp((d.parent && d.parent.children.indexOf(d)) * 0.06); const pp = ease(clamp(t * 1.3 - k - d.depth * 0.15)); return `<g opacity="${pp.toFixed(3)}"><rect x="${(d.x0 + (d.x1 - d.x0) * (1 - pp) / 2).toFixed(1)}" y="${(d.y0 + (d.y1 - d.y0) * (1 - pp) / 2).toFixed(1)}" width="${((d.x1 - d.x0) * pp).toFixed(1)}" height="${((d.y1 - d.y0) * pp).toFixed(1)}" rx="${U * 0.5}" fill="${colors(d.data.name)}" fill-opacity="${d.depth % 2 ? 0.85 : 0.55}"/>${(d.x1 - d.x0) > U * 8 && (d.y1 - d.y0) > U * 4 ? `<text x="${(d.x0 + U * 0.8).toFixed(1)}" y="${(d.y0 + U * 2.2).toFixed(1)}" font-size="${(fs2 * 0.9).toFixed(1)}" fill="${PAL.text}" font-family="var(--body)">${esc(d.data.name)}</text>` : ""}</g>`; }).join("") + "</g>"; }
      else if (type === "pack") { d3.pack().size([cw, chh]).padding(4)(root); inner = `<g transform="translate(${m.left},${m.top})">` + root.descendants().filter((d) => d.depth <= (v.depth || 2)).map((d, i) => { const p = ease(clamp(t * 1.3 - d.depth * 0.2)); return `<g opacity="${p.toFixed(3)}"><circle cx="${d.x.toFixed(1)}" cy="${d.y.toFixed(1)}" r="${(d.r * (0.5 + 0.5 * p)).toFixed(1)}" fill="${d.children ? "none" : colors(d.data.name)}" stroke="${rgba(stroke, 0.25)}" stroke-width="1"/>${!d.children ? `<text x="${d.x.toFixed(1)}" y="${d.y.toFixed(1)}" text-anchor="middle" dominant-baseline="middle" font-size="${(fs2 * 0.85).toFixed(1)}" fill="${PAL.text}" font-family="var(--body)">${esc(d.data.name)}</text>` : ""}</g>`; }).join("") + "</g>"; }
      else { d3.partition().size([type === "sunburst" ? 2 * Math.PI : cw, type === "sunburst" ? Math.min(cw, chh) / 2 : chh])(root); const r0 = type === "sunburst" ? Math.min(cw, chh) * 0.18 : 0; const arc = d3.arc().startAngle((d) => d.x0).endAngle((d) => d.x1).padAngle(0.01).padRadius(r0 + U).innerRadius((d) => Math.max(r0, d.y0)).outerRadius((d) => d.y1); inner = `<g transform="translate(${m.left + cw / 2},${m.top + chh / 2})">` + root.descendants().filter((d) => d.depth).map((d, i) => { const p = ease(clamp(t * 1.2 - d.depth * 0.25)); const a = arc.startAngle(d.x0).endAngle(d.x0 + (d.x1 - d.x0) * p)(d); return a ? `<path d="${a}" fill="${colors(d.data.name)}" fill-opacity="${0.55 + 0.3 * (d.depth % 2)}"/>` : ""; }).join("") + (type === "sunburst" ? `<text x="0" y="0" text-anchor="middle" dominant-baseline="middle" font-size="${fs2 * 1.3}" fill="${PAL.text}" font-family="var(--display)" font-weight="700">${esc(root.data.name)}</text>` : "") + "</g>"; }
    } else if (type === "force" || type === "sankey" || type === "chord") {
      if (type === "force") {
        const data = v.data || { nodes: (sc.visual.items || ["Idea", "Build", "Ship"]).map((n) => ({ id: n })), links: [] };
        const nodes = (data.nodes || []).map((n, i) => ({ ...n, idx: i })); const links = (data.links || nodes.slice(1).map((n, i) => ({ source: nodes[0].id, target: n.id }))).map((l) => ({ ...l }));
        const key = `f:${nodes.length}:${links.length}`; const ticks = Math.min(v.ticks || 320, Math.round(lf2 * (v.ticksPerFrame || 4)) + 40);
        if (!st.sim || st.sim.key !== key) { const sim = d3.forceSimulation(nodes).force("link", d3.forceLink(links).id((d) => d.id).distance(num(v.linkDistance, 9) * U)).force("charge", d3.forceManyBody().strength(-(num(v.charge, 180)))).force("center", d3.forceCenter(cw / 2, chh / 2)).force("collide", d3.forceCollide(num(v.collide, 2.4) * U)).stop(); st.sim = { sim, key, ticks: 0, nodes, links }; }
        while (st.sim.ticks < ticks) { st.sim.sim.tick(); st.sim.ticks++; }
        const ns = st.sim.nodes, ls = st.sim.links; const p = ease(clamp(t * 1.2));
        inner = `<g transform="translate(${m.left},${m.top})">` + ls.map((l) => `<line x1="${l.source.x.toFixed(1)}" y1="${l.source.y.toFixed(1)}" x2="${l.target.x.toFixed(1)}" y2="${l.target.y.toFixed(1)}" stroke="${rgba(stroke, 0.35)}" stroke-width="${(U * 0.14 * (1 + (l.value || 1) * 0.15)).toFixed(2)}"/>`).join("") + ns.map((d, i) => `<g opacity="${p.toFixed(3)}"><circle cx="${d.x.toFixed(1)}" cy="${d.y.toFixed(1)}" r="${(U * num(d.size ?? v.nodeSize, 1.8) * (0.7 + 0.3 * p)).toFixed(2)}" fill="${colors(d.group ?? d.id)}" stroke="${PAL.background}" stroke-width="${U * 0.2}"/><text x="${d.x.toFixed(1)}" y="${(d.y + U * 3.4).toFixed(1)}" text-anchor="middle" font-size="${(fs2 * 0.8).toFixed(1)}" fill="${PAL.text}" font-family="var(--body)">${esc(d.id)}</text></g>`).join("") + "</g>";
      } else if (type === "sankey") {
        const data = v.data || { nodes: (sc.visual.metrics || [{ label: "Start", value: 100 }, { label: "Middle", value: 60 }, { label: "End", value: 40 }]).map((m0) => ({ name: m0.label })), links: [] };
        if (!data.links || data.links.length === 0) { for (let i = 0; i < data.nodes.length - 1; i++) data.links.push({ source: data.nodes[i].name, target: data.nodes[i + 1].name, value: 100 - i * 30 }); }
        const sk = d3.sankey().nodeId((d) => d.name).nodeWidth(num(v.nodeWidth, 1.6) * U).nodePadding(num(v.nodePadding, 2.4) * U).extent([[0, 0], [cw, chh]]);
        const g = sk({ nodes: data.nodes.map((d) => ({ ...d })), links: data.links.map((d) => ({ ...d })) });
        inner = `<g transform="translate(${m.left},${m.top})">` + g.links.map((l, i) => { const p = ease(clamp(t * 1.3 - i * 0.05)); return `<path d="${d3.sankeyLinkHorizontal()(l)}" fill="none" stroke="${colors(l.source.name)}" stroke-opacity="${0.5 * p}" stroke-width="${Math.max(1, l.width).toFixed(1)}"/>`; }).join("") + g.nodes.map((n, i) => { const p = ease(clamp(t * 1.2 - i * 0.08)); return `<g opacity="${p.toFixed(3)}"><rect x="${n.x0.toFixed(1)}" y="${n.y0.toFixed(1)}" width="${Math.max(2, n.x1 - n.x0).toFixed(1)}" height="${Math.max(2, n.y1 - n.y0).toFixed(1)}" fill="${colors(n.name)}"/>${n.name ? `<text x="${(n.x0 < cw / 2 ? n.x1 + U * 0.8 : n.x0 - U * 0.8).toFixed(1)}" y="${((n.y0 + n.y1) / 2).toFixed(1)}" text-anchor="${n.x0 < cw / 2 ? "start" : "end"}" dominant-baseline="middle" font-size="${fs2.toFixed(1)}" fill="${PAL.text}" font-family="var(--body)">${esc(n.name)}</text>` : ""}</g>`; }).join("") + "</g>";
      } else {
        const labels = (v.data && v.data.labels) || (sc.visual.items || ["A", "B", "C", "D"]); const n = labels.length; const mat = (v.data && v.data.matrix) || labels.map((_, i) => labels.map((_x, j) => (i === j ? 0 : (i * 7 + j * 5) % 10 + 1)));
        const r0 = Math.min(cw, chh) * 0.46, ri = r0 * 0.68; const chord = d3.chord().padAngle(0.03).sortSubgroups(d3.descending); const chords = chord(mat.map((row) => row.map((v0) => +v0 || 0)));
        const arc = d3.arc().innerRadius(ri).outerRadius(r0); const ribbon = d3.ribbon().radius(ri - U * 0.4);
        inner = `<g transform="translate(${m.left + cw / 2},${m.top + chh / 2})">` + chords.groups.map((g, i) => { const p = ease(clamp(t * 1.2 - i * 0.05)); const a = arc.startAngle(g.startAngle).endAngle(g.startAngle + (g.endAngle - g.startAngle) * p)(g); return `${a ? `<path d="${a}" fill="${colors(labels[g.index])}"/>` : ""}<text transform="rotate(${((g.startAngle + g.endAngle) / 2 * 180 / Math.PI) - 90}) translate(${r0 + U * 0.9})" ${((g.startAngle + g.endAngle) / 2) > Math.PI ? "rotate(180)" : ""} text-anchor="${((g.startAngle + g.endAngle) / 2) > Math.PI ? "end" : "start"}" dominant-baseline="middle" font-size="${fs2}" fill="${PAL.text}" font-family="var(--body)" opacity="${p.toFixed(3)}">${esc(labels[g.index])}</text>`; }).join("") + chords.map((c, i) => { const p = ease(clamp(t * 1.3 - 0.3 - i * 0.03)); return p <= 0 ? "" : `<path d="${ribbon(c)}" fill="${colors(labels[c.source.index])}" fill-opacity="${(0.65 * p).toFixed(3)}"/>`; }).join("") + "</g>";
      }
    } else if (type === "geo" || type === "map") {
      const geojson = v.data && v.data.countries ? v.data.countries : null; const world = d3.worldCountries; const countries = world ? d3.topojson.feature(world, world.objects.countries).features : [];
      const projName = v.projection || "geoNaturalEarth1"; const proj = (d3[projName] || d3.geoNaturalEarth1)().fitExtent([[U, U], [cw - U, chh - U]], { type: "Sphere" }); const path = d3.geoPath(proj);
      const rotate = v.rotate || [0, 0]; if (proj.rotate && (rotate[0] || rotate[1])) proj.rotate([-rotate[0], -rotate[1]]);
      const p = ease(clamp(t));
      inner = `<g transform="translate(${m.left},${m.top})"><path d="${path({ type: "Sphere" })}" fill="${rgba(PAL.primary, 0.08)}" stroke="${rgba(PAL.primary, 0.35)}" stroke-width="1"/>` + (v.graticule !== false ? `<path d="${path(d3.geoGraticule10())}" fill="none" stroke="${rgba(stroke, 0.12)}" stroke-width="0.8"/>` : "") + countries.map((c, i) => `<path d="${path(c)}" fill="${rgba(PAL.primary, 0.22)}" stroke="${rgba(stroke, 0.35)}" stroke-width="0.8" opacity="${(0.3 + 0.7 * ease(clamp(t * 1.5 - i * 0.004))).toFixed(3)}"/>`).join("") + (v.data && Array.isArray(v.data.markers) ? v.data.markers.map((mk, i) => { const pt = proj([mk.lon ?? mk[0], mk.lat ?? mk[1]]); if (!pt) return ""; const pp = ease(clamp(t * 2 - 0.6 - i * 0.12)); const r = U * num(mk.size, 1.2); return `<g opacity="${pp.toFixed(3)}"><circle cx="${pt[0].toFixed(1)}" cy="${pt[1].toFixed(1)}" r="${(r * (1 + 0.6 * (1 - pp))).toFixed(2)}" fill="${col(mk.color, i % 3)}" fill-opacity="${(0.85 * pp).toFixed(3)}"/><circle cx="${pt[0].toFixed(1)}" cy="${pt[1].toFixed(1)}" r="${(r * 2.6).toFixed(2)}" fill="none" stroke="${col(mk.color, i % 3)}" stroke-opacity="${(0.5 * pp).toFixed(3)}" stroke-width="1.5"/>${mk.label ? `<text x="${(pt[0] + U * 1.6).toFixed(1)}" y="${(pt[1] - U * 0.6).toFixed(1)}" font-size="${fs2.toFixed(1)}" fill="${PAL.text}" font-family="var(--body)" paint-order="stroke" stroke="${PAL.background}" stroke-width="${U * 0.25}">${esc(mk.label)}</text>` : ""}</g>`; }).join("") : "") + "</g>";
    } else if (type === "contour" || type === "topography") {
      const N = lib("noise"); const n = Math.round(num(v.resolution, 90)); const f = num(v.noiseScale, 0.045), sp = num(v.speed, 0.25); const noise = (N && st.noise3) || (N ? (st.noise3 = N.createNoise3D(mulberry32((sc.seed || 5) + 11))) : null);
      const values = new Array(n * n); const z = (sc.startFrame + lf2) / FPS * sp;
      for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) values[y * n + x] = noise ? noise(x * f * (cw / chh > 1 ? 1 : 1.6), y * f, z) : Math.sin(x * 0.3 + z) * Math.cos(y * 0.2);
      const contours = d3.contours().size([n, n]).thresholds(d3.range(-1, 1.01, 2 / num(v.levels, 14)))(values); const sc2 = d3.scaleLinear().domain([-1, 1]).range([PAL.primary, PAL.accent]);
      inner = `<g transform="translate(${m.left},${m.top}) scale(${(cw / n).toFixed(4)} ${(chh / n).toFixed(4)})">` + contours.filter((c) => d3.geoPath()(c)).map((c, i) => `<path d="${d3.geoPath()(c)}" fill="${sc2(c.value)}" fill-opacity="${(0.03 + 0.02 * (i % 3)).toFixed(3)}" stroke="${rgba(sc2(c.value), 0.55)}" stroke-width="${(U * 0.1 / (cw / n)).toFixed(3)}"/>`).join("") + "</g>";
    } else if (type === "histogram" || type === "strip" || type === "dots" || type === "matrix") {
      const values = Array.isArray(v.data) ? v.data : (v.data && Array.isArray(v.data.values)) ? v.data.values : (sc.visual.metrics || []).map((m0) => m0.value) || [3, 5, 8, 4, 9, 6];
      if (type === "matrix") { const cols = (v.data && v.data.columns) || values.slice(0, Math.ceil(Math.sqrt(values.length))); const rows = (v.data && v.data.rows) || values.slice(0, cols.length); const cellW = Math.min(cw, chh) / cols.length; const sc3 = d3.scaleLinear().domain(d3.extent(values)).range([rgba(PAL.primary, 0.15), PAL.accent]); inner = `<g transform="translate(${m.left + (cw - cellW * cols.length) / 2},${m.top})">` + cols.map((_c, i) => rows.map((_r, j) => { const val = values[(j * cols.length + i) % values.length]; const p = ease(clamp(t * 1.4 - (i + j) * 0.05)); return `<rect x="${(i * cellW).toFixed(1)}" y="${(j * cellW).toFixed(1)}" width="${(cellW * p * 0.94).toFixed(1)}" height="${(cellW * p * 0.94).toFixed(1)}" rx="${U * 0.3}" fill="${sc3(val)}"/>`; }).join("")).join("") + "</g>"; }
      else if (type === "histogram") { const bins = d3.bin().thresholds(num(v.bins, 18))(values); const x = d3.scaleLinear().domain(d3.extent(values)).range([0, cw]); const y = d3.scaleLinear().domain([0, d3.max(bins, (d) => d.length)]).range([chh, 0]); inner = `<g transform="translate(${m.left},${m.top})">` + bins.map((b, i) => { const p = ease(clamp(t * 1.3 - i * 0.03)); return `<rect x="${(x(b.x0) + 1).toFixed(1)}" y="${(chh - (chh - y(b.length)) * p).toFixed(1)}" width="${Math.max(1, x(b.x1) - x(b.x0) - 2).toFixed(1)}" height="${((chh - y(b.length)) * p).toFixed(1)}" rx="${U * 0.25}" fill="${colors(i % 3)}" fill-opacity="${b.length ? 0.85 : 0.2}"/>`; }).join("") + `<line x1="0" x2="${cw}" y1="${chh}" y2="${chh}" stroke="${rgba(stroke, 0.4)}"/>` + "</g>"; }
      else { const y = type === "dots" ? d3.scalePoint().domain(d3.range(0, 12)).range([chh, U * 2]) : null; const x = d3.scaleLinear().domain(d3.extent(values)).range([U * 2, cw - U * 2]); const rng = mulberry32((sc.seed || 3) + 7); inner = `<g transform="translate(${m.left},${m.top})">` + values.map((val, i) => { const p = ease(clamp(t * 1.4 - i * 0.03)); const cx = x(val); const cy = type === "dots" ? y(Math.floor(val * 12) % 12) + (rng() - 0.5) * U * 2 : chh / 2 + Math.sin(i * 1.7) * chh * 0.1 * (type === "strip" ? 1 : 0); return `<circle cx="${cx.toFixed(1)}" cy="${cy.toFixed(1)}" r="${(U * 0.42 * p).toFixed(2)}" fill="${colors(i % 3)}" opacity="${p.toFixed(3)}"/>`; }).join("") + `<line x1="${U * 2}" x2="${cw - U * 2}" y1="${type === "dots" ? chh : chh / 2}" y2="${type === "dots" ? chh : chh / 2}" stroke="${rgba(stroke, 0.35)}"/>` + "</g>"; }
    }
    return `<svg viewBox="0 0 ${W} ${H}" width="${W}" height="${H}">${inner}</svg>`;
  }

  // ------------------------------------------------------------ chart_scene (ECharts)
  DOC("chart_scene", "Any ECharts chart (bar, line, pie, radar, scatter, heatmap, candlestick, boxplot, gauge, funnel, treemap, sunburst, sankey, graph, tree, parallel, themeRiver…) as a full-frame animated visualization; series values reveal with the timeline.", "echarts,option,reveal", ["echarts"]);
  R("chart_scene", (sc, lf, lp, en, st) => {
    const v = sc.visual.echarts || {};
    const option = v.option || sc.visual.echartsOption || {};
    st.capOpts = sc.title || sc.body || sc.subtitle ? { pos: "top", delay: 0.1, size: fs(3.6, 3.8, 3.4, 3.6) } : null;
    st.after = () => { st.canvas = C.content.querySelector(".full-wrap canvas"); };
    st.frame = (lf2, lp2) => {
      refreshCaption(st, sc, lp2);
      const canvas = st.canvas; if (!canvas) return;
      const ec = lib("echarts"); if (!ec) { canvas.replaceWith(warn("echarts")); st.canvas = null; return; }
      if (!st.chart) { st.chart = ec.init(canvas, null, { renderer: "canvas", animation: false, devicePixelRatio: 1, useDirtyRect: false }); st.base = injectTheme(JSON.parse(JSON.stringify(option))); }
      if (st.lastReveal === 1 && lp2 >= 1) return;
      const p = easeOutCubic(clamp(lp2 / num(v.reveal, 0.55))); const o = reveal(st.base, p); st.chart.setOption(o, { lazyUpdate: false, silent: true }); st.lastReveal = lp2 >= 1 ? 1 : 0;
    };
    st.dispose = () => { if (st.chart) { try { st.chart.dispose(); } catch (e) { /* ignore */ } } st.chart = null; };
    const cap = st.capOpts ? caption(sc, lp, st.capOpts) : "";
    return fullCanvas(1, "echarts-canvas", cap);
    function injectTheme(o) {
      const mono = "Inter"; o.color = o.color || [PAL.primary, PAL.secondary, PAL.accent, PAL.text, PAL.muted]; o.backgroundColor = o.backgroundColor || "transparent";
      o.textStyle = Object.assign({ fontFamily: mono, color: PAL.text }, o.textStyle || {}); o.animation = false;
      const walk = (x) => { if (!x || typeof x !== "object") return; if (Array.isArray(x)) { x.forEach(walk); return; } for (const k of Object.keys(x)) { if (x[k] && typeof x[k] === "object") walk(x[k]); } };
      if (!o.dataset && !o.series) o.series = [{ type: "bar", data: (sc.visual.metrics || [{ label: "A", value: 50 }]).map((m0) => m0.value) }];
      walk(o); return o;
    }
    function reveal(o, p) {
      const c = JSON.parse(JSON.stringify(o));
      const tick = (v) => { const x = v * p; return Math.abs(x) >= 100 ? Math.round(x) : Math.abs(x) >= 10 ? Math.round(x * 10) / 10 : Math.round(x * 100) / 100; }; // count-up labels never show raw floats
      const series = c.series || []; series.forEach((s) => { if (s && Array.isArray(s.data)) { s.data = s.data.map((d) => typeof d === "number" ? tick(d) : (d && typeof d === "object" && d.value != null ? { ...d, value: (typeof d.value === "number" ? tick(d.value) : d.value) } : d)); } });
      if (c.dataset && Array.isArray(c.dataset.source)) c.dataset = { ...c.dataset, source: c.dataset.source.map((row) => Array.isArray(row) ? row.map((x) => typeof x === "number" ? tick(x) : x) : row) };
      return c;
    }
  }, { live: false });

  // ------------------------------------------------------------ code_block (highlight.js)
  DOC("code_block", "Source code with syntax highlighting (highlight.js, 40+ languages), line reveal / typewriter / highlight lines, line numbers and an editor-style window.", "code,language,reveal,highlightLines,showLineNumbers,filename,fontSize,caption", ["hljs"]);
  R("code_block", (sc, lf, lp, en, st) => {
    const v = sc.visual.code || {};
    const code = String(v.code ?? sc.body ?? sc.title ?? "");
    const lang = (v.language || "").toLowerCase().replace("#", "sharp").replace("c++", "cpp");
    const hl = lib("hljs");
    let html = esc(code);
    if (hl) { try { const r = hl.highlight(code, { language: lang in hl.getLanguage(lang) || hl.getLanguage(lang) ? lang : "plaintext", ignoreIllegals: true }); html = r.value; } catch (e) { html = hl.highlightAuto ? hl.highlightAuto(code).value : esc(code); } }
    const lines = Math.max(1, code.split("\n").length); const fontSize = U * num(v.fontSize, 2.05); const lh = fontSize * 1.55;
    const shown = v.reveal === "fade" ? lines : Math.max(0, Math.min(lines, Math.floor(easeInOutQuad(clamp(lp / 0.8)) * lines) + (lp > 0 ? 1 : 0)));
    const revealTypewriter = v.reveal === "typewriter";
    const total = Math.max(1, code.length); const chars = revealTypewriter ? Math.floor(easeInOutQuad(clamp(lp / 0.85)) * total) : total;
    let htmlShown = html; if (revealTypewriter) htmlShown = hl ? typewriterHtml(hl, code, lang, chars) : esc(code.slice(0, chars));
    const hlLines = Array.isArray(v.highlightLines) ? v.highlightLines : [];
    const lineBars = hlLines.map((n) => `<div class="code-hl" style="top:${(n - 1) * lh}px;height:${lh}px"></div>`).join("");
    const clip = revealTypewriter || v.reveal === "fade" ? "none" : `clip-path:inset(0 0 calc(100% - ${(shown * lh).toFixed(1)}px) 0)`;
    const nums = v.showLineNumbers !== false ? Array.from({ length: lines }, (_, i) => i + 1).join("\n") : "";
    const fileName = v.filename || v.caption || lang || "code";
    const theme = v.theme || (LIGHT ? "light" : "dark");
    return `<div class="stack code-stack" style="align-items:stretch"><div class="editor ${theme}" style="${fadeUp(en)}"><div class="editor-bar"><span class="tl r"></span><span class="tl y"></span><span class="tl g"></span><span class="editor-name">${esc(fileName)}</span><span class="editor-lang">${esc(lang || "text")}</span></div><div class="editor-body" style="font-size:${fontSize.toFixed(2)}px;line-height:${lh.toFixed(2)}px;${clip}"><div class="code-lines">${lineBars}</div>${nums ? `<pre class="code-nums">${esc(nums)}</pre>` : ""}<pre class="code-pre"><code class="hljs">${htmlShown}</code></pre></div></div>${sc.subtitle || sc.title ? `<div class="stack" style="align-items:flex-start">${eyebrowHtml(sc, lp)}${sc.title ? `<div class="h" style="font-size:${u(fs(3.6, 3.8, 3.4, 3.6))}">${kineticWords(splitWords(sc.title), clamp(lp * 1.4), { rise: 1.4 })}</div>` : ""}</div>` : ""}</div>`;
  });

  function typewriterHtml(hl, code, lang, chars) {
    const cut = code.slice(0, chars); try { return hl.highlight(cut, { language: lang, ignoreIllegals: true }).value; } catch (e) { return esc(cut); }
  }
  function eyebrowHtml(sc, lp) { return sc.subtitle ? `<div class="eyebrow" style="${fadeUp(clamp(lp * 1.5))}"><span class="dot"></span>${esc(sc.subtitle)}</div>` : ""; }
  // highlight.js language list for MCP discovery
  window.__RKF_HLJS_LANGS__ = (() => { try { const hl = window.RKF_VENDOR_hljs; return hl ? hl.listLanguages().sort() : []; } catch (e) { return []; } })();

  // ------------------------------------------------------------ formula (KaTeX)
  DOC("formula", "Typeset mathematics (KaTeX): one or more LaTeX lines (display or inline mode), revealed line by line with a caption.", "math,latex,displayMode,fontSize,align", ["katex"]);
  R("formula", (sc, lf, lp, en, st) => {
    const v = sc.visual.math || {};
    const lines = (Array.isArray(v.latex) ? [v.latex].flat() : [v.latex || sc.body || "E = mc^2"]).filter(Boolean);
    const k = lib("katex");
    const size = U * num(v.fontSize, 3.6);
    const blocks = lines.map((l, i) => { const p = clamp((lp - i * 0.18) / 0.35); let html = ""; try { html = k ? k.renderToString(String(l), { displayMode: v.displayMode !== false, throwOnError: false, output: "html", strict: false }) : esc(String(l)); } catch (e) { html = esc(String(l)); } return `<div class="math-line" style="${fadeUp(p)};font-size:${size.toFixed(2)}px">${html}</div>`; }).join("");
    return `<div class="stack math-stack" style="align-items:${v.align === "left" ? "flex-start" : "center"};text-align:${v.align === "left" ? "left" : "center"}">${eyebrowHtml(sc, lp)}${blocks}${sc.title ? `<div class="caption" style="${fadeUp(clamp((lp - 0.3) / 0.3))}">${esc(sc.title)}</div>` : ""}</div>`;
  });
})();
