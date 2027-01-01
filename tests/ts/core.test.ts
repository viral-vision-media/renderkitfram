import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  ALLOWED_FPS, BGM_MOODS, CORE_PLUGIN_CATALOGUE, PLUGIN_CATEGORIES, SCENE_KINDS, SFX_KINDS, STANDARD_RENDER_PROFILES, VISUAL_SYSTEMS,
  createProductionManifest, formatTimecode, requiredCapabilitiesFor, resolveRenderProfile, samplesPerFrame, secondsToFrames, verifyTimelineIntegrity
} from "../../core/src/index.ts";
import { ERROR_RESPONSES, RenderKitError, redactSecrets, retryPolicyFor } from "../../core/src/index.ts";
import { errorResponse } from "../../apps/gateway/src/mcp-server.ts";
import { zodToJsonSchema } from "../../apps/gateway/src/zod-json.ts";
import { submitVideoJobSchema, batchJobSchema, generatePalette, validateManifestShape } from "../../core/src/index.ts";
import catalogueJson from "../../core/src/engine-catalogue.json";

const brief = "A crisp explainer about deterministic 60 FPS rendering with sound.";

describe("platform standards", () => {
  it("locks 60 FPS and 48 kHz with an exact integer samples-per-frame", () => {
    expect(samplesPerFrame(60)).toBe(800);
    expect(secondsToFrames(3, 60)).toBe(180);
    expect([...ALLOWED_FPS]).toEqual([24, 25, 30, 50, 60]);
  });
  it("keeps frame-precise timecodes", () => {
    expect(formatTimecode(0, 60)).toMatch(/^00:00:00/);
    expect(formatTimecode(3600, 60)).toMatch(/00:01:00/);
  });
});

describe("profiles", () => {
  it("exposes the four first-class aspect profiles plus UHD with responsive layout modes", () => {
    const ids = Object.keys(STANDARD_RENDER_PROFILES);
    expect(ids).toEqual(["16:9", "9:16", "1:1", "4:5", "16:9@4k"]);
    expect(resolveRenderProfile("16:9")).toMatchObject({ width: 1920, height: 1080, layoutMode: "wide" });
    expect(resolveRenderProfile("9:16")).toMatchObject({ width: 1080, height: 1920, layoutMode: "vertical" });
    expect(resolveRenderProfile("1:1")).toMatchObject({ width: 1080, height: 1080, layoutMode: "square" });
    expect(resolveRenderProfile("4:5")).toMatchObject({ width: 1080, height: 1350, layoutMode: "tall" });
  });
  it("supports custom resolutions within bounds", () => {
    expect(resolveRenderProfile({ width: 1200, height: 900 }, 60)).toMatchObject({ width: 1200, height: 900 });
  });
});

describe("creative planner", () => {
  it.each([1, 2, 3, 6, 15, 40, 120])("plans %ss with an exact, contiguous integer-frame timeline", (seconds) => {
    const m = createProductionManifest({ title: "T", brief, durationSeconds: seconds, aspectRatios: ["16:9"] }, "prj_1");
    expect(m.fps).toBe(60);
    expect(m.totalFrames).toBe(seconds * 60);
    expect(m.totalAudioSamples).toBe(seconds * 48000);
    expect(m.scenes.length).toBeGreaterThan(0);
    expect(verifyTimelineIntegrity(m.totalFrames, m.scenes, 60).valid).toBe(true);
    m.scenes.forEach((s, i) => {
      expect(s.durationFrames).toBeGreaterThan(0);
      expect(s.startFrame).toBe(i === 0 ? 0 : m.scenes[i - 1].endFrame);
      expect(s.endFrame).toBe(s.startFrame + s.durationFrames);
    });
    expect(m.scenes.reduce((a, s) => a + s.durationFrames, 0)).toBe(m.totalFrames);
  });
  it("re-layouts the same brief into multiple profiles without re-planning the story", () => {
    const m = createProductionManifest({ title: "Multi", brief, durationSeconds: 4, aspectRatios: ["16:9", "9:16", "1:1", "4:5"] }, "prj_2");
    expect(m.profiles.map((p) => p.aspectRatio)).toEqual(["16:9", "9:16", "1:1", "4:5"]);
    expect(m.profiles.map((p) => p.layoutMode)).toEqual(["wide", "vertical", "square", "tall"]);
    expect(m.scenes[1].startFrame).toBe(m.scenes[0].endFrame);
  });
  it("honours an explicit non-60 rate only when requested", () => {
    expect(createProductionManifest({ title: "A", brief, durationSeconds: 2, fps: 30 }, "p").fps).toBe(30);
    expect(createProductionManifest({ title: "A", brief, durationSeconds: 2 }, "p").fps).toBe(60);
    expect(() => submitVideoJobSchema.parse({ title: "x", brief, fps: 48 })).toThrow();
  });
  it("plans narration, SFX cues on the frame grid and a BGM mood", () => {
    const m = createProductionManifest({ title: "Voice", brief, durationSeconds: 6, voiceoverEnabled: true, narrationScript: "First line. Second line. Third line.", aspectRatios: ["16:9"] }, "prj_3");
    expect(m.audio.narration.enabled).toBe(true);
    expect(m.audio.narration.segments.length).toBeGreaterThan(0);
    for (const c of m.audio.sfx) expect(Number.isInteger(c.frame)).toBe(true);
    expect(BGM_MOODS).toContain(m.audio.bgm.mood);
    expect(requiredCapabilitiesFor({ voiceoverEnabled: true })).toContain("narration");
    expect(requiredCapabilitiesFor({ voiceoverEnabled: false, bgmSource: "csound" })).toContain("csound");
  });
  it("respects agent-authored scenes exactly", () => {
    const m = createProductionManifest({ title: "Custom", brief, durationSeconds: 4, scenes: [{ kind: "big_stat", title: "87%", statLabel: "faster" }, { kind: "bullet_list", title: "Why", items: ["a", "b", "c"] }] }, "prj_4");
    expect(m.scenes.map((s) => s.kind)).toEqual(["big_stat", "bullet_list"]);
  });
  it("exposes the full creative library", () => {
    expect(SCENE_KINDS.length).toBeGreaterThanOrEqual(19);
    expect(VISUAL_SYSTEMS.length).toBe(9);
    expect(SFX_KINDS.length).toBeGreaterThanOrEqual(18);
    expect(CORE_PLUGIN_CATALOGUE.map((p) => p.category).filter((v, i, a) => a.indexOf(v) === i).sort()).toEqual([...PLUGIN_CATEGORIES].sort());
  });
});

describe("errors and secret hygiene", () => {
  it("maps every code to an HTTP status and retry policy", () => {
    for (const [code, r] of Object.entries(ERROR_RESPONSES)) {
      expect(r.status).toBeGreaterThanOrEqual(400);
      expect(typeof r.retry).toBe("boolean");
      expect(retryPolicyFor(code as never).maxRetries).toBeGreaterThanOrEqual(0);
    }
    const e = new RenderKitError("INSTABOX_CARD_REQUIRED", "card", { details: { actionUrl: "x", docsUrl: "y" } });
    expect(e.httpStatus).toBe(403);
    expect(e.toErrorDetails()).toMatchObject({ code: "INSTABOX_CARD_REQUIRED", docsUrl: "y", retryable: false });
    expect(errorResponse(e).status).toBe(403);
  });
  it("redacts credential-shaped strings in any payload", () => {
    const k = (prefix: string, n = 24) => prefix + "z".repeat(n); // built at runtime so the source never contains a credential-shaped literal
    const out = redactSecrets({ a: k("ibk_"), b: k("github_pat_11", 30), c: k("rkf_worker_abc_"), d: [k("cfut_")], e: "plain" }) as Record<string, unknown>;
    expect(out.a).toBe("[REDACTED]"); expect(out.b).toBe("[REDACTED]"); expect(out.c).toBe("[REDACTED]"); expect(out.d).toEqual(["[REDACTED]"]); expect(out.e).toBe("plain");
  });
});

describe("MCP tool schemas", () => {
  it("convert zod input schemas into JSON Schema for tools/list", () => {
    const schema = zodToJsonSchema(submitVideoJobSchema) as { type: string; properties: Record<string, { type?: string; enum?: unknown[]; items?: unknown }>; required?: string[] };
    expect(schema.type).toBe("object");
    expect(schema.properties.title.type).toBe("string");
    expect(schema.properties.aspectRatios.items).toBeDefined();
    expect(((schema.properties.fps as { anyOf: Array<{ const: number }> }).anyOf).map((x) => x.const)).toEqual([24, 25, 30, 50, 60]);
    expect(schema.required).toContain("title");
    expect(schema.required).not.toContain("fps"); // fps defaults to 60
    expect((schema.properties.fps as { default?: number }).default).toBe(60);
    expect(schema.required).not.toContain("voiceoverEnabled");
  });
});

describe("engine catalogue (generated from the Python engine)", () => {
  const fs = require("node:fs");
  const path = require("node:path");
  const vendorDir = path.resolve(__dirname, "../../engines/renderkitfram_engine/assets/vendor");
  const cat = catalogueJson;
  it("documents every scene kind with its parameters and library needs", () => {
    expect(SCENE_KINDS.length).toBeGreaterThanOrEqual(60);
    for (const k of ["three_scene", "shader_scene", "physics_scene", "sketch_scene", "flat_3d", "d3_viz", "chart_scene", "code_block", "formula", "particle_text", "spectrum_dance", "custom"]) expect(SCENE_KINDS).toContain(k);
    expect(cat.scenes.filter((s: { kind: string }) => s.kind !== "@libs").every((s: { description: string; params: string[] }) => s.description.length > 10 && Array.isArray(s.params))).toBe(true);
    for (const s of cat.scenes) for (const lib of (Array.isArray(s.libs) ? s.libs : [])) expect(fs.existsSync(path.join(vendorDir, `${lib}.js`)) || fs.existsSync(path.join(vendorDir, `${lib}.css`))).toBe(true);
  });
  it("lists instruments, drums, SFX kinds with a design stage, voices and moods", () => {
    expect(cat.instruments.length).toBe(76); // v3.5: 41 + 35 new timbres
    expect(cat.drums.length).toBe(64); // v3.5: 36 + 28 new voices
    expect(SFX_KINDS.length).toBeGreaterThanOrEqual(244); // 64 → v3.2 families (ui, stinger, mechanical, scifi, nature_bed, creature, foley, impact, whoosh …)
    for (const g of ["ui", "stinger", "transition", "sub_bass", "mechanical", "scifi", "nature_bed", "creature", "foley", "impact", "whoosh"]) expect(cat.sfx.kinds.some((k: { group: string }) => k.group === g)).toBe(true);
    expect(new Set(SFX_KINDS).size).toBe(SFX_KINDS.length); // no duplicates across families
    expect(Object.keys(cat.sfx.design)).toEqual(expect.arrayContaining(["pitchSemitones", "reverb", "drive", "reverse", "width", "punch", "space", "distortion"]));
    expect(cat.voices.kokoro.length).toBe(54);
    expect(BGM_MOODS.length).toBe(28); // v3.5: + phonk, amapiano, drum_n_bass, tech_house, reggaeton, drill, city_pop, gospel_soul
    expect(Object.keys(cat.moods)).toEqual([...BGM_MOODS]);
    expect(cat.manifestSchema.properties.scenes).toBeDefined();
  });
});

describe("v3 creative control in the planner", () => {
  it("generates contrast-safe palettes instead of picking from a fixed list", async () => {
    for (const brief of ["Deep space documentary", "Ocean climate report", "Coffee heritage story", "Quarterly finance review"]) {
      const p = generatePalette(7, brief, false);
      for (const c of [p.primary, p.secondary, p.accent, p.text]) {
        expect(c).toMatch(/^#[0-9A-F]{6}$/);
        const lum = (h: string) => { const n = parseInt(h.slice(1), 16); const ch = [(n >> 16) & 255, (n >> 8) & 255, n & 255].map((v) => { const x = v / 255; return x <= 0.03928 ? x / 12.92 : Math.pow((x + 0.055) / 1.055, 2.4); }); return 0.2126 * ch[0] + 0.7152 * ch[1] + 0.0722 * ch[2]; };
        const l1 = lum(c), l2 = lum(p.background);
        expect((Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05)).toBeGreaterThanOrEqual(4.5);
      }
    }
  });
  it("passes new scene kinds, visual params, parametrized transitions, SFX design and voice direction straight through", () => {
    const m = createProductionManifest({
      title: "Shader physics explainer", brief: "A short look at shaders and physics with sound design.", durationSeconds: 6,
      scenes: [
        { kind: "shader_scene", title: "Plasma", durationSeconds: 3, visual: { shader: { code: "void mainImage(out vec4 c, in vec2 p) { c = vec4(1.0, 0.0, 0.0, 1.0); }", renderScale: 0.5 } }, transition: { type: "wipe", direction: "left", color: "#101828" } },
        { kind: "physics_scene", title: "Drop", durationSeconds: 3, visual: { physics: { bodies: [{ shape: "circle", x: 50, y: 10, r: 4 }] } }, transitionIn: "glitch" },
      ],
      sfx: [{ kind: "whoosh", atSeconds: 3, design: { pitchSemitones: -5, reverse: true }, volumeDb: -12 }, { kind: "laser", sceneId: "scene_02", atSeconds: 1 }],
      voiceoverEnabled: true,
      narration: { style: "warm", speed: 1.1, roomReverb: 0.2, segments: [{ sceneId: "scene_01", text: "Shaders paint every pixel." }, { atSeconds: 3.2, durationSeconds: 2, text: "Bodies fall with real physics." }] },
      bgm: { tracks: [{ instrument: "french_horn", gainDb: -14, pan: -0.3 }], instruments: { arp: "harp" }, drumStyle: "epic", density: 0.8 },
      manifestPatch: { render: { maxParallelPages: 4 }, audio: { master: { targetLufs: -16 } } },
    } as never, "prj_v3");
    expect(m.scenes.map((s) => s.kind)).toEqual(["shader_scene", "physics_scene"]);
    expect((m.scenes[0].visual as Record<string, unknown>).shader).toMatchObject({ renderScale: 0.5 });
    expect(m.scenes[0].transition).toMatchObject({ type: "wipe", direction: "left" });
    expect(m.scenes[1].transitionIn).toBe("glitch");
    const designed = m.audio.sfx.find((s) => s.design);
    expect(designed).toMatchObject({ kind: "whoosh", frame: 180, volumeDb: -12, design: { pitchSemitones: -5, reverse: true } }); // 3 s × 60 fps
    expect(m.audio.sfx.some((s) => s.kind === "laser" && s.frame === 240)).toBe(true); // scene_02 (frame 180) + 1 s
    expect(m.audio.narration).toMatchObject({ enabled: true, style: "warm", speed: 1.1, roomReverb: 0.2 });
    expect(m.audio.narration.segments.map((s) => s.text)).toEqual(["Shaders paint every pixel.", "Bodies fall with real physics."]);
    expect(m.audio.bgm.tracks).toEqual([{ instrument: "french_horn", gainDb: -14, pan: -0.3 }]);
    expect(m.audio.bgm.instruments).toEqual({ arp: "harp" });
    expect(m.audio.master.targetLufs).toBe(-16);
    expect(m.render.maxParallelPages).toBe(4);
    expect(m.style.audioReactivity).toBeGreaterThan(0);
    expect(verifyTimelineIntegrity(m.totalFrames, m.scenes, m.fps).valid).toBe(true);
  });
  it("rejects unknown scene kinds and SFX kinds with the nearest valid options", () => {
    expect(() => createProductionManifest({ title: "x", brief: "Unknown kinds should fail fast here.", scenes: [{ kind: "three_scene_typo" }] } as never, "prj_bad")).toThrow(/three_scene/);
    expect(() => createProductionManifest({ title: "x", brief: "Unknown sounds should fail fast here.", sfx: [{ kind: "lazer", atSeconds: 1 }] } as never, "prj_bad2")).toThrow(/Unknown SFX kind/);
    expect(() => createProductionManifest({ title: "x", brief: "Explicit durations that overrun must fail fast.", durationSeconds: 2, scenes: [{ title: "a", durationSeconds: 3 }] } as never, "prj_bad3")).toThrow(/sum to/);
  });
  it("gives a 10-minute brief a dense, varied slate with chapters that tiles exactly 36,000 frames", () => {
    const m = createProductionManifest({ title: "The story of cloud rendering", brief: "A ten minute journey through deterministic cloud rendering, sound design, physics and shaders.", durationSeconds: 600 }, "prj_long");
    expect(m.totalFrames).toBe(36000);
    expect(m.scenes.length).toBeGreaterThan(60);
    const kinds = new Set(m.scenes.map((s) => s.kind));
    expect(kinds.size).toBeGreaterThanOrEqual(12);
    expect(kinds.has("chapter_card")).toBe(true);
    expect(m.scenes.some((s) => ["three_scene", "particle_text", "plexus", "terrain_wire"].includes(s.kind))).toBe(true);
    expect(new Set(m.scenes.map((s) => s.id)).size).toBe(m.scenes.length);
    expect(verifyTimelineIntegrity(m.totalFrames, m.scenes, m.fps).valid).toBe(true);
    expect(m.scenes.every((s) => s.durationFrames >= 21)).toBe(true);
  });
  it("spreads a narration script across a long film and never repeats a line", () => {
    const lines = Array.from({ length: 60 }, (_, i) => `Line number ${i + 1} of the voice-over script explains the film.`);
    const m = createProductionManifest({ title: "Ten minutes", brief, durationSeconds: 600, voiceoverEnabled: true, narrationScript: lines.join(" ") }, "prj_nar");
    const texts = m.audio.narration.segments.map((s) => s.text);
    expect(new Set(texts).size).toBe(texts.length);
    expect(texts[0]).toBe(lines[0]);
    expect(texts[texts.length - 1]).toBe(lines[59]);
    expect(texts.filter((t) => lines.includes(t)).length).toBeGreaterThanOrEqual(59);
    expect(m.audio.narration.segments[m.audio.narration.segments.length - 1].endFrame).toBeLessThanOrEqual(m.totalFrames);
    const noScript = createProductionManifest({ title: "No script", brief, durationSeconds: 600, voiceoverEnabled: true }, "prj_nar2");
    const t2 = noScript.audio.narration.segments.map((s) => s.text.toLowerCase());
    // Without a script the voice-over speaks each piece of scene copy exactly once; long films need a script.
    expect(t2.length).toBeGreaterThan(4);
    expect(new Set(t2).size).toBe(t2.length);
  });
  it("validates manifest patches structurally", () => {
    const m = createProductionManifest({ title: "Patch", brief: "Patching must keep the timeline consistent.", durationSeconds: 4 } as never, "prj_patch");
    const broken = JSON.parse(JSON.stringify(m)) as typeof m;
    broken.scenes[1].startFrame += 3;
    expect(() => validateManifestShape(broken)).toThrow(/starts at frame/);
  });
  it("batch input accepts a hundred jobs and keeps them validated", () => {
    const jobs = Array.from({ length: 100 }, (_, i) => ({ title: `Clip ${i + 1}`, brief: `Auto-generated clip number ${i + 1} of a hundred.`, durationSeconds: 5, idempotencyKey: `burst-${i}` }));
    const parsed = batchJobSchema.parse({ jobs });
    expect(parsed.jobs.length).toBe(100);
    expect(parsed.jobs[0]).toMatchObject({ title: "Clip 1", publishToGithubRelease: true, fps: 60 });
    expect(() => batchJobSchema.parse({ jobs: jobs.concat([{ title: "x" }]) })).toThrow();
  });
  it("exposes the extended creative input in the MCP JSON schema", () => {
    const schema = zodToJsonSchema(submitVideoJobSchema);
    const props = Object.keys(schema.properties as Record<string, unknown>);
    for (const key of ["manifestPatch", "sfx", "bgm", "narration", "render", "styleParams", "palette", "scenes"]) expect(props).toContain(key);
      const scene = (schema.properties as Record<string, { items: { properties: Record<string, Record<string, unknown>> } }>).scenes.items.properties;
    expect(scene.kind.description).toMatch(/list_scene_kinds/);
    expect(scene.visual.additionalProperties).toBe(true);
    expect(String(scene.customJs.description)).toMatch(/ctx/);
  });
});

describe("v3.3 freehand layer inputs", () => {
  it("accepts partial styleParams, authored scenes, a custom recipe cue and a motif", () => {
    const ok = submitVideoJobSchema.safeParse({
      title: "Night train", brief: "a ride", styleParams: { visualSystem: "neon" },
      bgm: { motif: [{ at: 0, degree: 7, len: 3 }, [4, 9, 3]] },
      sfx: [{ kind: "custom", atSeconds: 1, recipe: { layers: [{ type: "tone", freq: 440, decay: 0.2 }] } }],
      scenes: [
        { kind: "svg_story", durationSeconds: 2, visual: { svg: "<rect width='10' height='10' data-anim='pop'/>", backdrop: "halftone", bg: "#ffffff", camera: { move: "push_in" } } },
        { kind: "step_story", durationSeconds: 2, visual: { steps: [{ svg: "<circle r='5'/>", label: "L", text: "t" }] } },
      ],
    });
    expect(ok.success).toBe(true);
    const bad = submitVideoJobSchema.safeParse({ title: "x", brief: "a", sfx: [{ kind: "custom", atSeconds: 1 }] });
    expect(bad.success).toBe(false);
  });
});

describe("v3.5 planner direction — the auto path uses the motion layer", () => {
  const motion = new Set(["marquee_wall", "shape_choreography", "extrude_text", "orbit_system", "hyperdimensional", "fractal_3d"]);
  it("a promo brief-only film is carried by two pure-motion scenes and ends on a logo sting", () => {
    const m = createProductionManifest({ title: "Midnight Radio", brief: "A launch teaser for a late-night radio show, neon nights and slow grooves", durationSeconds: 20, aspectRatios: ["16:9"] }, "prj_promo");
    const kinds = m.scenes.map((s) => s.kind);
    expect(kinds.filter((k) => motion.has(k)).length).toBe(2);
    expect(kinds[kinds.length - 1]).toBe("logo_sting");
    expect(verifyTimelineIntegrity(m.totalFrames, m.scenes, 60).valid).toBe(true);
  });
  it("a social clip opens on its hook word by word", () => {
    const m = createProductionManifest({ title: "Five sounds that make a video feel expensive", brief: "A snappy TikTok listicle with a strong hook", durationSeconds: 15, aspectRatios: ["9:16"] }, "prj_social");
    expect(m.scenes[0].kind).toBe("kinetic_captions");
    expect(m.scenes[m.scenes.length - 1].kind).toBe("logo_sting");
  });
  it("an explainer keeps its explanatory slate (motion scenes are a promo/social decision, not a global one)", () => {
    const m = createProductionManifest({ title: "How DNS works", brief: "An explainer about how domain names are resolved, step by step", durationSeconds: 20, aspectRatios: ["16:9"] }, "prj_explainer");
    expect(m.scenes.some((s) => motion.has(s.kind))).toBe(false);
  });
  it("every opening pool is reachable: nine seeds produce at least seven different slates", () => {
    const slates = new Set<string>();
    for (let i = 0; i < 9; i++) {
      const m = createProductionManifest({ title: "Studio notes", brief: "A calm overview of how a small studio plans, shoots and ships a short film each week", durationSeconds: 24, aspectRatios: ["16:9"] }, `prj_pool_${i}`);
      slates.add(m.scenes.map((s) => s.kind).join(","));
      expect(verifyTimelineIntegrity(m.totalFrames, m.scenes, 60).valid).toBe(true);
    }
    expect(slates.size).toBeGreaterThanOrEqual(7);
  });
  it("a promo with a CTA keeps the CTA as the last scene", () => {
    const m = createProductionManifest({ title: "Launch day", brief: "A product launch announcement with energy", durationSeconds: 16, aspectRatios: ["1:1"], brandText: "Start free" }, "prj_cta");
    expect(m.scenes[m.scenes.length - 1].kind).toBe("outro_cta");
  });
});

describe("v3.5 scene inputs survive the job schema", () => {
  it("keeps HUD readout values and orbit node colours in visual.items", () => {
    const ok = submitVideoJobSchema.safeParse({
      title: "HUD", brief: "a hud", scenes: [
        { kind: "hud_scifi", durationSeconds: 2, visual: { items: [{ label: "DIMENSIONS", value: "4" }, { label: "PLANES", value: 6 }], rings: 2 } },
        { kind: "orbit_system", durationSeconds: 2, visual: { items: [{ label: "Plan", color: "#ffcc00" }], orbits: 3 } },
        { kind: "hyperdimensional", durationSeconds: 2, visual: { shape: "120cell", spin: ["zw", "xy"], trails: true } },
      ],
    });
    expect(ok.success).toBe(true);
    if (!ok.success) return;
    const scenes = ok.data.scenes as Array<{ kind: string; visual: Record<string, unknown> }>;
    expect((scenes[0].visual.items as unknown[])[0]).toMatchObject({ label: "DIMENSIONS", value: "4" });
    expect((scenes[1].visual.items as unknown[])[0]).toMatchObject({ label: "Plan", color: "#ffcc00" });
    expect(scenes[2].visual).toMatchObject({ shape: "120cell", spin: ["zw", "xy"] });
  });
});

describe("v3.5.1 — the gateway and the engine agree on one version", () => {
  const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), "utf8");
  it("health, MCP server info and the sandbox bootstrap stamp are the catalogue's engine version", async () => {
    const { ENGINE_VERSION } = await import("../../apps/gateway/src/scheduler.ts");
    const { BOOTSTRAP_SCRIPT } = await import("../../apps/gateway/src/bootstrap-script.ts");
    const { SERVER_INFO } = await import("../../apps/gateway/src/mcp-server.ts");
    const v = catalogueJson.engineVersion;
    expect(ENGINE_VERSION).toBe(v);
    expect(SERVER_INFO.version).toBe(v);
    expect(BOOTSTRAP_SCRIPT).toContain(`RKF_ENGINE_VERSION:-${v}`);
    expect(read("../../scripts/setup-instabox-worker.sh")).toContain(`RKF_ENGINE_VERSION:-${v}`);
  });
  it("the Python engine declares the version the catalogue carries", () => {
    expect(read("../../engines/renderkitfram_engine/__init__.py")).toContain(`__version__ = "${catalogueJson.engineVersion}"`);
    expect(read("../../package.json")).toContain(`"version": "${catalogueJson.engineVersion}"`);
    expect(read("../../apps/gateway/package.json")).toContain(`"version": "${catalogueJson.engineVersion}"`);
  });
});
