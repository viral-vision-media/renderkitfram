import { LOCKED_FPS, LOCKED_SAMPLE_RATE, type AspectRatioFormat, type AspectRatioProfile } from "./types.ts";

export const STANDARD_RENDER_PROFILES: Record<Exclude<AspectRatioFormat, "custom">, AspectRatioProfile> = {
  landscape: {
    id: "landscape_1080p60",
    format: "landscape",
    aspectRatio: "16:9",
    width: 1920,
    height: 1080,
    layoutMode: "wide",
    safeMarginPct: { top: 6, right: 6, bottom: 8, left: 6 },
    fps: LOCKED_FPS,
    codec: "h264",
    pixelFormat: "yuv420p",
    audioCodec: "aac",
    sampleRate: LOCKED_SAMPLE_RATE,
    bitrateKbps: 10000,
    description: "First-class 16:9 widescreen production format at locked 60 FPS CFR."
  },
  portrait: {
    id: "portrait_1080p60",
    format: "portrait",
    aspectRatio: "9:16",
    width: 1080,
    height: 1920,
    layoutMode: "vertical",
    safeMarginPct: { top: 10, right: 7, bottom: 14, left: 7 },
    fps: LOCKED_FPS,
    codec: "h264",
    pixelFormat: "yuv420p",
    audioCodec: "aac",
    sampleRate: LOCKED_SAMPLE_RATE,
    bitrateKbps: 10000,
    description: "First-class 9:16 vertical format (Reels/Shorts/TikTok) with adapted vertical composition at locked 60 FPS CFR."
  },
  square: {
    id: "square_1080p60",
    format: "square",
    aspectRatio: "1:1",
    width: 1080,
    height: 1080,
    layoutMode: "square",
    safeMarginPct: { top: 7, right: 7, bottom: 9, left: 7 },
    fps: LOCKED_FPS,
    codec: "h264",
    pixelFormat: "yuv420p",
    audioCodec: "aac",
    sampleRate: LOCKED_SAMPLE_RATE,
    bitrateKbps: 8000,
    description: "1:1 square feed format with balanced radial composition at locked 60 FPS CFR."
  },
  social_portrait: {
    id: "social_portrait_1080x1350_60",
    format: "social_portrait",
    aspectRatio: "4:5",
    width: 1080,
    height: 1350,
    layoutMode: "tall",
    safeMarginPct: { top: 8, right: 7, bottom: 10, left: 7 },
    fps: LOCKED_FPS,
    codec: "h264",
    pixelFormat: "yuv420p",
    audioCodec: "aac",
    sampleRate: LOCKED_SAMPLE_RATE,
    bitrateKbps: 8500,
    description: "4:5 social portrait format optimized for feed visibility at locked 60 FPS CFR."
  }
};

function gcd(a: number, b: number): number {
  let x = Math.abs(Math.round(a));
  let y = Math.abs(Math.round(b));
  while (y !== 0) {
    const t = y;
    y = x % y;
    x = t;
  }
  return x || 1;
}

export function resolveRenderProfile(
  input: string | { width: number; height: number; bitrateKbps?: number }
): AspectRatioProfile {
  if (typeof input === "string") {
    const key = input.toLowerCase().trim();
    if (key === "16:9" || key === "landscape" || key === "landscape_1080p60") {
      return STANDARD_RENDER_PROFILES.landscape;
    }
    if (key === "9:16" || key === "portrait" || key === "vertical" || key === "portrait_1080p60") {
      return STANDARD_RENDER_PROFILES.portrait;
    }
    if (key === "1:1" || key === "square" || key === "square_1080p60") {
      return STANDARD_RENDER_PROFILES.square;
    }
    if (key === "4:5" || key === "social_portrait" || key === "social_portrait_1080x1350_60") {
      return STANDARD_RENDER_PROFILES.social_portrait;
    }
    throw new Error(`Unsupported render profile: "${input}". Use 16:9, 9:16, 1:1, 4:5, or custom {width, height}.`);
  }

  // Ensure even dimensions for yuv420p H.264 compatibility
  const width = Math.max(256, Math.min(3840, Math.round(input.width / 2) * 2));
  const height = Math.max(256, Math.min(3840, Math.round(input.height / 2) * 2));
  const d = gcd(width, height);
  const ratio = width / height;
  const layoutMode: AspectRatioProfile["layoutMode"] =
    ratio >= 1.3 ? "wide" : ratio <= 0.72 ? "vertical" : ratio < 0.9 ? "tall" : "square";

  return {
    id: `custom_${width}x${height}_60`,
    format: "custom",
    aspectRatio: `${width / d}:${height / d}`,
    width,
    height,
    layoutMode,
    safeMarginPct: layoutMode === "vertical"
      ? { top: 10, right: 7, bottom: 14, left: 7 }
      : { top: 6, right: 6, bottom: 8, left: 6 },
    fps: LOCKED_FPS,
    codec: "h264",
    pixelFormat: "yuv420p",
    audioCodec: "aac",
    sampleRate: LOCKED_SAMPLE_RATE,
    bitrateKbps: input.bitrateKbps ?? Math.min(20000, Math.max(4000, Math.round((width * height * 60) / 12000))),
    description: `Custom ${width}x${height} (${width / d}:${height / d}) profile at locked 60 FPS CFR.`
  };
}
