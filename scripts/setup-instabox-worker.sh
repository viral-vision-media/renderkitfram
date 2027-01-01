#!/usr/bin/env bash
# renderkitfram worker bootstrap — idempotent. Turns a fresh Instabox sandbox (agent-browser template)
# into a pre-optimized production worker: FFmpeg, eSpeak-NG, Python engine + Chromium for Playwright,
# optional Csound/SuperCollider/FAUST, optional Kokoro-82M neural narration.
#
# Invoked by the Instabox pool (infrastructure/instabox/src/pool.ts) in the background with:
#   RKF_GATEWAY_URL   gateway base URL the worker daemon polls (public URL, no secret)
#   RKF_WORKER_KEY    scoped worker key (claim/report/upload only — never a gateway/admin secret)
#   RKF_ENGINE_VERSION  engine version tag used for the bootstrap marker / snapshot name
#   RKF_REPO_URL      git clone URL (default: the public renderkitfram repository)
#   RKF_KOKORO        "1" (default) installs the neural narration model, "0" skips it
#   RKF_MARKER        marker file written only after every step verified OK
# The script is re-runnable: finished steps are skipped, failed steps abort with "BOOTSTRAP FAILED".
set -euo pipefail

REPO_URL="${RKF_REPO_URL:-https://github.com/viral-vision-media/renderkitfram.git}"
BASE_DIR="/data/home/renderkitfram"
ENGINE_VERSION="${RKF_ENGINE_VERSION:-3.3.3}"
MARKER="${RKF_MARKER:-$BASE_DIR/.bootstrap-ok}"
KOKORO="${RKF_KOKORO:-1}"
export KOKORO_MODEL_DIR="${KOKORO_MODEL_DIR:-$BASE_DIR/models/kokoro}"
export DEBIAN_FRONTEND=noninteractive PIP_DISABLE_PIP_VERSION_CHECK=1 PIP_NO_CACHE_DIR=1

log() { echo "[renderkitfram $(date -u +%H:%M:%S)] $*"; }
on_error() { echo "BOOTSTRAP FAILED at line $1: $2 (see above)"; exit 1; }
trap 'on_error "$LINENO" "$BASH_COMMAND"' ERR

mkdir -p "$BASE_DIR/jobs" "$BASE_DIR/cache" "$BASE_DIR/models"
[ -f "$MARKER" ] && grep -q "engine=$ENGINE_VERSION" "$MARKER" && { log "already bootstrapped ($MARKER)"; exit 0; }

# A re-bootstrap (new engine version) fetches the new checkout below; the daemon of the previous checkout must
# not survive it (the gateway starts a fresh one afterwards).
pkill -f renderkitfram_engine >/dev/null 2>&1 || true  # the daemon AND orphaned render children (multiprocessing workers don't carry the cli pattern)

log "system packages: ffmpeg espeak-ng fonts + audio engines"
# defined unconditionally: a re-run on an image that already has the tools would otherwise expand an unset
# $SUDO under `set -u` ("unbound variable") and report BOOTSTRAP FAILED
SUDO=""; [ "$(id -u)" -ne 0 ] && SUDO="sudo"
if ! command -v ffmpeg >/dev/null || ! command -v ffprobe >/dev/null || ! command -v espeak-ng >/dev/null; then
  $SUDO apt-get update -qq
  $SUDO apt-get install -y -qq ffmpeg espeak-ng libsndfile1 git curl fonts-inter fonts-dejavu-core \
    libnss3 libnspr4 libatk1.0-0 libatk-bridge2.0-0 libcups2 libdrm2 libxkbcommon0 libxcomposite1 \
    libxdamage1 libxfixes3 libxrandr2 libgbm1 libpango-1.0-0 libcairo2 libx11-xcb1 \
    libxcb1 libxext6 libxi6 libxtst6 libglib2.0-0 libdbus-1-3 2>&1 | tail -3
  # ALSA: Debian 13 / Ubuntu 24.04 name it libasound2t64, older releases libasound2
  $SUDO apt-get install -y -qq libasound2t64 >/dev/null 2>&1 || $SUDO apt-get install -y -qq libasound2 >/dev/null 2>&1 || log "optional libasound unavailable on this image"
fi
# Optional offline synthesis engines (plugin adapters degrade gracefully when absent). Each package is tried on
# its own; the old `csound || sclang || faust || install $pkg` chain stopped after the first one installed.
declare -A RKF_ENGINE_BIN=([csound]=csound [supercollider]=sclang [faust]=faust)
for pkg in csound supercollider faust; do
  if ! command -v "${RKF_ENGINE_BIN[$pkg]}" >/dev/null 2>&1; then
    $SUDO apt-get install -y -qq "$pkg" >/dev/null 2>&1 || log "optional engine $pkg unavailable on this image (adapter stays optional)"
  fi
done
export PATH="$HOME/.local/bin:$PATH"

log "engine checkout $ENGINE_VERSION (main)"
if [ -d "$BASE_DIR/repo/.git" ]; then
  git -C "$BASE_DIR/repo" fetch --depth 1 origin main -q
  git -C "$BASE_DIR/repo" reset --hard origin/main -q
else
  git clone --depth 1 "$REPO_URL" "$BASE_DIR/repo" -q
fi

log "python engine dependencies"
python3 -m pip install -q --upgrade pip >/dev/null 2>&1 || true
# Newer base images mark the system Python "externally managed" (PEP 668) and refuse plain pip installs.
# In a disposable sandbox that protection buys nothing, so it is overridden; images without the flag
# (older pip) take the plain install.
python3 -m pip install -q --break-system-packages -r "$BASE_DIR/repo/engines/renderkitfram_engine/requirements.txt" 2>&1 | tail -2 \
  || python3 -m pip install -q -r "$BASE_DIR/repo/engines/renderkitfram_engine/requirements.txt" 2>&1 | tail -2

log "chromium for playwright"
PYTHONPATH="$BASE_DIR/repo/engines" python3 -m playwright install chromium 2>&1 | tail -2
# Best effort: system libs the bundled Chromium needs (no-op when already present).
python3 -m playwright install-deps chromium >/dev/null 2>&1 || log "playwright install-deps skipped (libraries already present or not needed)"

if [ "$KOKORO" = "1" ]; then
  log "kokoro-82M narration model (one-time download)"
  if [ ! -f "$BASE_DIR/models/kokoro-v1.0.onnx" ]; then
    PYTHONPATH="$BASE_DIR/repo/engines" python3 - <<'PY' 2>&1 | tail -2
from renderkitfram_engine.audio import ensure_kokoro_model, provider_availability
ready = bool(ensure_kokoro_model())
print("kokoro model ready:", ready, provider_availability()["kokoro"]["engine"] or "unavailable")
PY
  fi
fi

log "verifying engine health"
cd "$BASE_DIR/repo"
PYTHONPATH=engines python3 -m renderkitfram_engine.cli health
PYTHONPATH=engines python3 -m renderkitfram_engine.cli plugins

echo "engine=$ENGINE_VERSION bootstrap=$(date -u +%Y-%m-%dT%H:%M:%SZ) host=$(hostname)" > "$MARKER"
log "BOOTSTRAP OK"
