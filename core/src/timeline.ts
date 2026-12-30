import { LOCKED_FPS, LOCKED_SAMPLE_RATE, SAMPLES_PER_FRAME } from "./types.ts";

/**
 * Strict integer 60 FPS CFR timeline clock.
 * At 60 FPS and 48,000 Hz audio, 1 video frame = exactly 800 audio samples.
 * Zero floating-point drift across arbitrarily long videos.
 */
export function secondsToFrames(seconds: number): number {
  if (!Number.isFinite(seconds) || seconds < 0) {
    throw new Error(`Invalid duration seconds: ${seconds}`);
  }
  return Math.round(seconds * LOCKED_FPS);
}

export function framesToSeconds(frames: number): number {
  if (!Number.isInteger(frames) || frames < 0) {
    throw new Error(`Invalid frame index: ${frames}`);
  }
  return frames / LOCKED_FPS;
}

export function framesToAudioSamples(frames: number): number {
  if (!Number.isInteger(frames) || frames < 0) {
    throw new Error(`Invalid frame count: ${frames}`);
  }
  return frames * SAMPLES_PER_FRAME;
}

export function audioSamplesToFrames(samples: number): number {
  return Math.round(samples / SAMPLES_PER_FRAME);
}

export interface TimelineChunk {
  index: number;
  startFrame: number;
  endFrame: number; // exclusive
  frameCount: number;
  startSeconds: number;
  endSeconds: number;
  startSample: number;
  endSample: number;
}

export function buildTimelineChunks(totalFrames: number, chunkDurationSeconds = 5): TimelineChunk[] {
  if (!Number.isInteger(totalFrames) || totalFrames <= 0) {
    throw new Error(`totalFrames must be a positive integer, got ${totalFrames}`);
  }
  const chunkFrames = Math.max(LOCKED_FPS, Math.round(chunkDurationSeconds * LOCKED_FPS));
  const chunks: TimelineChunk[] = [];
  let cursor = 0;
  let index = 0;
  while (cursor < totalFrames) {
    const endFrame = Math.min(totalFrames, cursor + chunkFrames);
    chunks.push({
      index,
      startFrame: cursor,
      endFrame,
      frameCount: endFrame - cursor,
      startSeconds: cursor / LOCKED_FPS,
      endSeconds: endFrame / LOCKED_FPS,
      startSample: cursor * SAMPLES_PER_FRAME,
      endSample: endFrame * SAMPLES_PER_FRAME
    });
    cursor = endFrame;
    index++;
  }
  return chunks;
}

export function verifyTimelineIntegrity(totalFrames: number, scenes: Array<{ startFrame: number; endFrame: number; durationFrames: number }>): {
  valid: boolean;
  errors: string[];
} {
  const errors: string[] = [];
  if (scenes.length === 0) {
    return { valid: false, errors: ["Timeline must contain at least one scene."] };
  }
  let expectedStart = 0;
  for (let i = 0; i < scenes.length; i++) {
    const s = scenes[i];
    if (s.startFrame !== expectedStart) {
      errors.push(`Scene ${i} starts at frame ${s.startFrame}, expected ${expectedStart}.`);
    }
    if (s.endFrame - s.startFrame !== s.durationFrames) {
      errors.push(`Scene ${i} durationFrames (${s.durationFrames}) does not match endFrame-startFrame (${s.endFrame - s.startFrame}).`);
    }
    if (s.durationFrames <= 0) {
      errors.push(`Scene ${i} must have positive durationFrames.`);
    }
    expectedStart = s.endFrame;
  }
  if (expectedStart !== totalFrames) {
    errors.push(`Scenes end at frame ${expectedStart}, but manifest totalFrames is ${totalFrames}.`);
  }
  if (LOCKED_SAMPLE_RATE % LOCKED_FPS !== 0) {
    errors.push("Sample rate must be evenly divisible by FPS.");
  }
  return { valid: errors.length === 0, errors };
}

export function formatTimecode(frame: number): string {
  const totalSeconds = Math.floor(frame / LOCKED_FPS);
  const f = frame % LOCKED_FPS;
  const s = totalSeconds % 60;
  const m = Math.floor(totalSeconds / 60) % 60;
  const h = Math.floor(totalSeconds / 3600);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${pad(h)}:${pad(m)}:${pad(s)}:${pad(f)}`;
}
