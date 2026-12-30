"""renderkitfram production plane — Chromium/Playwright deterministic visual engine, procedural audio
studio (BGM / SFX / narration / mixing), FFmpeg mastering and FFprobe quality control.

Platform standard: constant 60 FPS (``DEFAULT_FPS``) and 48 kHz audio, both measured in integer units so
one video frame is always an exact integer number of audio samples (800 at 60 FPS)."""

__version__ = "3.0.0"
ENGINE_VERSION = __version__

DEFAULT_FPS = 60
ALLOWED_FPS = (24, 25, 30, 50, 60)
SAMPLE_RATE = 48000
SAMPLES_PER_FRAME = SAMPLE_RATE // DEFAULT_FPS  # 800 at the platform default
LOCKED_FPS = DEFAULT_FPS  # backwards-compatible alias
LOCKED_SAMPLE_RATE = SAMPLE_RATE  # backwards-compatible alias
