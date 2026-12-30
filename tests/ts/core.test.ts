import { describe, expect, it } from "vitest";
import {
  buildTimelineChunks,
  computeContentHash,
  CORE_PLUGIN_CATALOGUE,
  createProductionManifest,
  framesToAudioSamples,
  LOCKED_FPS,
  LOCKED_SAMPLE_RATE,
  PluginRegistry,
  resolveRenderProfile,
  SAMPLES_PER_FRAME,
  secondsToFrames,
  verifyTimelineIntegrity
} from "../../core/src/index.ts";

describe("renderkitfram locked 60 FPS timeline clock", () => {
  it("enforces exact integer 800 audio samples per video frame at 60 FPS / 48 kHz", () => {
    expect(LOCKED_FPS).toBe(60);
    expect(LOCKED_SAMPLE_RATE).toBe(48000);
    expect(SAMPLES_PER_FRAME).toBe(800);
    expect(secondsToFrames(10)).toBe(600);
    expect(framesToAudioSamples(600)).toBe(480000);
  });

  it("splits long-form timelines into contiguous non-overlapping chunks", () => {
    const chunks = buildTimelineChunks(secondsToFrames(12.5), 5);
    expect(chunks.length).toBe(3);
    expect(chunks[0].startFrame).toBe(0);
    expect(chunks[0].endFrame).toBe(300);
    expect(chunks[1].startFrame).toBe(300);
    expect(chunks[2].endFrame).toBe(750);
    expect(chunks[2].endSample).toBe(750 * 800);
  });
});

describe("multi-aspect-ratio profiles", () => {
  it("resolves all four mandatory profiles with responsive layout modes", () => {
    const l = resolveRenderProfile("16:9");
    const p = resolveRenderProfile("9:16");
    const s = resolveRenderProfile("1:1");
    const t = resolveRenderProfile("4:5");

    expect(l.width).toBe(1920);
    expect(l.height).toBe(1080);
    expect(l.layoutMode).toBe("wide");

    expect(p.width).toBe(1080);
    expect(p.height).toBe(1920);
    expect(p.layoutMode).toBe("vertical");

    expect(s.width).toBe(1080);
    expect(s.height).toBe(1080);
    expect(t.width).toBe(1080);
    expect(t.height).toBe(1350);
  });

  it("supports custom even resolutions locked at 60 FPS", () => {
    const c = resolveRenderProfile({ width: 1281, height: 721 });
    expect(c.width % 2).toBe(0);
    expect(c.height % 2).toBe(0);
    expect(c.fps).toBe(60);
  });
});

describe("pure-generative creative planner", () => {
  it("creates valid multi-scene 60 FPS manifest with >=3 intentional SFX cues and dual formats", () => {
    const manifest = createProductionManifest(
      {
        title: "Quantum Future",
        brief: "Explain how quantum networks connect the globe with cinematic visuals.",
        durationSeconds: 15,
        aspectRatios: ["16:9", "9:16"],
        bgmEnabled: true,
        sfxEnabled: true,
        voiceoverEnabled: true,
        voice: "af_heart",
        language: "en",
        chunkDurationSeconds: 5,
        generatePreview: true,
        generateThumbnail: true,
        preserveStems: true,
        publishToGithubRelease: true,
        publishToGallery: true
      },
      "proj_test1"
    );

    expect(manifest.fps).toBe(60);
    expect(manifest.totalFrames).toBe(900);
    expect(manifest.totalAudioSamples).toBe(720000);
    expect(manifest.profiles.length).toBe(2);
    expect(manifest.scenes.length).toBeGreaterThanOrEqual(3);
    expect(manifest.audio.sfx.length).toBeGreaterThanOrEqual(3);
    expect(manifest.audio.narration.segments.length).toBe(manifest.scenes.length);

    const integrity = verifyTimelineIntegrity(manifest.totalFrames, manifest.scenes);
    expect(integrity.valid).toBe(true);
  });

  it("produces deterministic SHA-256 content hashes", async () => {
    const h1 = await computeContentHash({ a: 1, b: 2 });
    const h2 = await computeContentHash({ b: 2, a: 1 });
    expect(h1).toBe(h2);
    expect(h1.length).toBe(64);
  });
});

describe("plugin registry", () => {
  it("covers all 10 required plugin categories", () => {
    const reg = new PluginRegistry(CORE_PLUGIN_CATALOGUE);
    const categories = Object.keys(reg.listCategories());
    expect(categories).toEqual(
      expect.arrayContaining([
        "browser_renderer",
        "visual_generation",
        "asset_processing",
        "tts",
        "music_generation",
        "sound_effects",
        "subtitles",
        "video_encoding",
        "storage",
        "quality_assurance"
      ])
    );
  });
});
