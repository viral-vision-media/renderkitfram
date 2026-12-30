import { describe, expect, it } from "vitest";
import {
  ALLOWED_FPS, BGM_MOODS, CORE_PLUGIN_CATALOGUE, PLUGIN_CATEGORIES, SCENE_KINDS, SFX_KINDS, STANDARD_RENDER_PROFILES, VISUAL_SYSTEMS,
  createProductionManifest, formatTimecode, requiredCapabilitiesFor, resolveRenderProfile, samplesPerFrame, secondsToFrames, verifyTimelineIntegrity
} from "../../core/src/index.ts";
import { ERROR_RESPONSES, RenderKitError, redactSecrets, retryPolicyFor } from "../../core/src/index.ts";
import { errorResponse } from "../../apps/gateway/src/mcp-server.ts";
import { zodToJsonSchema } from "../../apps/gateway/src/zod-json.ts";
import { submitVideoJobSchema } from "../../core/src/index.ts";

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
