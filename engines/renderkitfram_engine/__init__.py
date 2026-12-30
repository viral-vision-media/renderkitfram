"""renderkitfram production plane: Chromium/Playwright 60 FPS visual engine, audio mastering, FFmpeg assembly, and FFprobe QC."""

__version__ = "1.0.0"
LOCKED_FPS = 60
LOCKED_SAMPLE_RATE = 48000
SAMPLES_PER_FRAME = LOCKED_SAMPLE_RATE // LOCKED_FPS  # Exact integer: 800
