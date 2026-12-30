#!/usr/bin/env bash
set -euo pipefail

# Pre-optimize an Instabox sandbox (agent-browser template) as a renderkitfram 60 FPS worker.
# Run once per sandbox or before taking a reusable Instabox snapshot!

REPO_URL="${RENDERKITFRAM_REPO_URL:-https://github.com/viral-vision-media/renderkitfram.git}"
BASE_DIR="/data/home/renderkitfram"
mkdir -p "$BASE_DIR/jobs" "$BASE_DIR/cache"

echo "[renderkitfram] Installing FFmpeg, FFprobe, audio tools, and libs..."
sudo apt-get update -qq
sudo DEBIAN_FRONTEND=noninteractive apt-get install -y -qq \
  ffmpeg espeak-ng libsndfile1 git curl fonts-inter fonts-dejavu-core

# Optional locked audio engines (SuperCollider, Csound, FAUST) — install gracefully if available
sudo DEBIAN_FRONTEND=noninteractive apt-get install -y -qq csound faust || true

echo "[renderkitfram] Cloning/updating renderkitfram repository..."
if [ -d "$BASE_DIR/repo/.git" ]; then
  git -C "$BASE_DIR/repo" pull --ff-only
else
  git clone --depth 1 "$REPO_URL" "$BASE_DIR/repo"
fi

echo "[renderkitfram] Installing Python production engine dependencies..."
python3 -m pip install --upgrade pip -q
python3 -m pip install -q pydantic numpy scipy soundfile Pillow playwright

# Reuse preinstalled Chromium in agent-browser template; install Playwright fallback if missing
if ! command -v chromium >/dev/null && ! command -v chromium-browser >/dev/null && ! command -v google-chrome >/dev/null; then
  python3 -m playwright install chromium
fi

echo "[renderkitfram] Verifying runtime plugin availability..."
cd "$BASE_DIR/repo"
PYTHONPATH=engines python3 -m renderkitfram_engine.cli health
echo "[renderkitfram] Instabox worker bootstrap complete!"
