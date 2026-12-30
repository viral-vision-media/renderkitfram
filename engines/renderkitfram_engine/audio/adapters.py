"""Audio engine adapters — SuperCollider, Csound and FAUST — behind one availability-detected interface.

Each adapter: (a) detects whether its engine is actually installed, (b) generates a *real* program for
the requested score in that engine's language, (c) renders offline (no real-time audio device needed)
to 48 kHz stereo, and (d) raises loudly so the caller can fall back to the built-in procedural
composer and *report* the substitution. Nothing is faked when an engine is absent.

Verification status (see docs/limitations.md)
-----------------------------------------------
* Csound / SuperCollider / FAUST need the native Debian packages that the Instabox bootstrap
  installs (`apt-get install csound supercollider faust`). This development sandbox has no root, so
  the generators are exercised for program validity only; end-to-end rendering is verified by the
  sandbox bootstrap health report (`rkf-cli health`).
"""
from __future__ import annotations

import math
import shutil
import subprocess
from pathlib import Path

from .. import SAMPLE_RATE as SR
from ..manifest import ProductionManifest
from .bgm import MOOD_STYLE, PROGRESSIONS, resolve_mood, root_hz

MAX_SCORE_BARS = 4096


def _binary(*names: str) -> str | None:
    for n in names:
        p = shutil.which(n)
        if p:
            return p
    return None


def adapter_status() -> dict[str, dict]:
    return {
        "supercollider": {"available": bool(_binary("scsynth") and _binary("sclang")), "scsynth": _binary("scsynth"), "sclang": _binary("sclang")},
        "csound": {"available": bool(_binary("csound")), "binary": _binary("csound")},
        "faust": {"available": bool(_binary("faust") and _binary("g++")), "binary": _binary("faust")},
    }


def _to_48k_float(src: Path, dst: Path, seconds: float) -> None:
    subprocess.run(
        ["ffmpeg", "-y", "-loglevel", "error", "-i", str(src), "-ar", str(SR), "-ac", "2", "-c:a", "pcm_f32le",
         "-af", f"apad=whole_dur={seconds:.6f},atrim=0:{seconds:.6f}", str(dst)],
        check=True, capture_output=True, timeout=900,
    )


def _plan(manifest: ProductionManifest) -> dict:
    bgm = manifest.audio.bgm
    mood = resolve_mood(bgm.mood)
    bpm = int(bgm.bpm)
    bar_sec = 240.0 / bpm
    minor = bgm.key.lower().endswith(("min", "m"))
    return {
        "mood": mood, "style": MOOD_STYLE[mood], "barSec": bar_sec, "beat": bar_sec / 4, "seconds": manifest.seconds,
        "bars": min(MAX_SCORE_BARS, max(1, math.ceil(manifest.seconds / bar_sec))), "root": root_hz(bgm.key),
        "chords": PROGRESSIONS["minor" if minor else "major"],
    }


# ================================================================ Csound

CSOUND_ORCHESTRA = """sr = 48000
ksmps = 32
nchnls = 2
0dbfs = 1.0

instr pad ; p3 dur, p4 freq, p5 amp
  idur = p3
  icnt = int(idur / 0.1)
  aenv linseg 0, 0.5, 1, idur - 1.0, 1, 0.5, 0
  a1 oscili p5, p4, 1
  a2 oscili p5 * 0.6, p4 * 1.004, 1
  a3 oscili p5 * 0.5, p4 * 0.5, 1
  a4 oscili p5 * 0.22, p4 * 2, 1
  al = (a1 + a4) * aenv
  ar = (a2 + a3) * aenv
  out al, ar
endin

instr bass ; p4 freq
  aenv expon 1, p3, 0.001
  a1 oscili 0.7, p4, 1
  out a1 * aenv, a1 * aenv
endin

instr pluck ; p4 freq, p5 pan
  aenv linseg 0, 0.004, 1, p3 * 0.6, 0.0001, p3 * 0.4, 0
  a1 oscili 0.35, p4, 1
  a2 oscili 0.12, p4 * 2, 1
  asig = (a1 + a2) * aenv
  out asig * (1 - p5), asig * p5
endin

instr kick
  kf linseg 150, 0.05, 45
  aenv linseg 1, p3, 0.0001
  a1 oscili 0.9, kf, 1
  out a1 * aenv, a1 * aenv
endin

instr hat
  aenv linseg 0, 0.002, 0.4, 0.03, 0.0001, p3 - 0.032, 0
  anoise rand 1
  a1 butterhp anoise, 7000
  out a1 * aenv, a1 * aenv * 0.8
endin
"""


def build_csound_score(manifest: ProductionManifest) -> str:
    p = _plan(manifest)
    lines = ["f1 0 4096 10 1"]  # sine table (GEN10)
    for b in range(p["bars"]):
        t = b * p["barSec"]
        chord = p["chords"][b % len(p["chords"])]
        for j, semi in enumerate(chord):
            lines.append(f'i1 {t:.4f} {p["barSec"]:.4f} {p["root"] * 2 ** (semi / 12) * (2 if j == 3 else 1):.3f} 0.16')
        if p["style"]["bass"] > 0:
            lines.append(f'i2 {t:.4f} {p["beat"] * 1.8:.4f} {p["root"] * 2 ** (chord[0] / 12) * 0.5:.3f}')
            if p["style"]["drums"] >= 0.7:
                lines.append(f'i2 {t + p["beat"] * 2:.4f} {p["beat"] * 1.8:.4f} {p["root"] * 2 ** (chord[0] / 12) * 0.5:.3f}')
        if p["style"]["arp"] > 0:
            for k in range(8):
                semi = chord[(k + b) % len(chord)] + (12 if k % 2 else 0)
                lines.append(f'i3 {t + k * p["beat"] / 2:.4f} {p["beat"] * 0.45:.4f} {p["root"] * 2 ** (semi / 12) * 2:.3f} {0.3 + 0.4 * ((k * 7 + b) % 5) / 4:.3f}')
        if p["style"]["drums"] > 0:
            for i in (range(4) if p["style"]["drums"] >= 0.7 else (0, 2)):
                lines.append(f'i4 {t + i * p["beat"]:.4f} 0.25')
        if p["style"]["hat"] > 0:
            for k in range(8):
                lines.append(f'i5 {t + k * p["beat"] / 2:.4f} 0.05')
    return f'f0 {p["seconds"]:.4f}\ne\n' + "\n".join(lines) + "\n"


def render_bgm_csound(manifest: ProductionManifest, out_wav: Path, work_dir: Path, timeout: int = 600) -> dict:
    """Render the BGM through Csound's offline engine (`.csd` orchestra + generated score)."""
    cs = _binary("csound")
    if not cs:
        raise RuntimeError("csound binary not installed")
    work_dir.mkdir(parents=True, exist_ok=True)
    raw = work_dir / "csound_raw.wav"
    csd = work_dir / "rkf_score.csd"
    opts = f'-o "{raw}" -W -r 48000 -k 48000 -d -m0'
    csd.write_text(f"<CsoundSynthesizer>\n<CsOptions>\n{opts}\n</CsOptions>\n<CsInstruments>\n{CSOUND_ORCHESTRA}</CsInstruments>\n<CsScore>\n{build_csound_score(manifest)}</CsScore>\n</CsoundSynthesizer>\n", encoding="utf-8")
    proc = subprocess.run([cs, str(csd)], capture_output=True, text=True, timeout=timeout)
    if proc.returncode != 0 or not raw.exists():
        raise RuntimeError(f"csound failed ({proc.returncode}): {(proc.stderr or proc.stdout)[-300:]}")
    _to_48k_float(raw, out_wav, manifest.seconds)
    p = _plan(manifest)
    return {"engine": "csound", "bars": p["bars"], "mood": p["mood"]}


# ================================================================ SuperCollider (NRT via sclang)

SC_SYNTHDEFS = r"""
|outDir|
Server.default = Server.local;
Server.default.options.sampleRate = 48000;
Server.default.options.numOutputBusChannels = 2;
SynthDef("rkfpad", { arg freq = 220, gate = 1, amp = 0.2;
  var env = EnvGen.kr(Env.asr(0.5, 1, 0.8), gate, doneAction: Done.free);
  var sig = Mix([SinOsc.ar(freq), SinOsc.ar(freq * 1.004, 0.4), SinOsc.ar(freq * 0.5), Saw.ar(freq * 2) * 0.12]);
  Out.ar(0, Pan2.ar(LPF.ar(sig, 5200) * env * amp, 0));
}).writeDefFile(outDir);
SynthDef("rkfbass", { arg freq = 110, gate = 1, amp = 0.5;
  var env = EnvGen.kr(Env.perc(0.01, 0.9), gate, doneAction: Done.free);
  Out.ar(0, Pan2.ar(SinOsc.ar(freq) * env * amp, 0));
}).writeDefFile(outDir);
SynthDef("rkfpluck", { arg freq = 440, pan = 0, gate = 1;
  var env = EnvGen.kr(Env.perc(0.005, 0.35), gate, doneAction: Done.free);
  Out.ar(0, Pan2.ar((SinOsc.ar(freq) + 0.3 * SinOsc.ar(freq * 2)) * env * 0.3, pan));
}).writeDefFile(outDir);
0.exit;
"""


def build_supercollider_score(manifest: ProductionManifest) -> str:
    """A Score (array of [time, osc-event]) played back through Score.recordNRT."""
    p = _plan(manifest)
    nid = 1000
    events: list[str] = []
    for b in range(p["bars"]):
        t = b * p["barSec"]
        chord = p["chords"][b % len(p["chords"])]
        for j, semi in enumerate(chord):
            freq = p["root"] * 2 ** (semi / 12) * (2 if j == 3 else 1)
            events.append(f'[{t:.4f}, [\\s_new, \\rkfpad, {nid}, 0, 0, \\freq, {freq:.3f}, \\amp, 0.12]], [{t + p["barSec"] - 0.8:.4f}, [\\n_set, {nid}, \\gate, 0]]')
            nid += 1
        if p["style"]["bass"] > 0:
            for beat_i in (range(4) if p["style"]["drums"] >= 0.7 else (0, 2)):
                events.append(f'[{t + beat_i * p["beat"]:.4f}, [\\s_new, \\rkfbass, {nid}, 0, 0, \\freq, {p["root"] * 2 ** (chord[0] / 12) * 0.5:.3f}]]')
                nid += 1
        if p["style"]["arp"] > 0:
            for k in range(8):
                semi = chord[(k + b) % len(chord)] + (12 if k % 2 else 0)
                events.append(f'[{t + k * p["beat"] / 2:.4f}, [\\s_new, \\rkfpluck, {nid}, 0, 0, \\freq, {p["root"] * 2 ** (semi / 12) * 2:.3f}, \\pan, {0.3 + 0.4 * ((k * 7 + b) % 5) / 4:.3f}]]')
                nid += 1
    return "[\n" + ",\n".join(events) + "\n]"


def render_bgm_supercollider(manifest: ProductionManifest, out_wav: Path, work_dir: Path, timeout: int = 600) -> dict:
    """Render through SuperCollider's non-real-time server (Score.recordNRT) after compiling SynthDefs."""
    scsynth, sclang = _binary("scsynth"), _binary("sclang")
    if not scsynth or not sclang:
        raise RuntimeError("scsynth/sclang not installed")
    synth_dir = work_dir / "synthdefs"
    nrt_dir = work_dir / "nrt"
    synth_dir.mkdir(parents=True, exist_ok=True)
    nrt_dir.mkdir(parents=True, exist_ok=True)
    raw = work_dir / "sc_out.wav"
    script = work_dir / "rkf_render.scd"
    script.write_text(
        SC_SYNTHDEFS.replace("|outDir|", f'"{synth_dir}"').replace("0.exit;\n", "")
        + f"Server.local.options.sampleRate = 48000;\nScore({build_supercollider_score(manifest)}).recordNRT(\"{raw}\", \"{synth_dir}\", "
          + 'sampleRate: 48000, headerFormat: "WAVE", sampleFormat: "float", duration: '
          + f"{manifest.seconds + 0.5:.4f}, options: Server.local.options);\n0.exit;\n",
        encoding="utf-8",
    )
    proc = subprocess.run([sclang, str(script)], capture_output=True, text=True, timeout=timeout)
    if proc.returncode != 0 or not raw.exists():
        raise RuntimeError(f"SuperCollider NRT failed ({proc.returncode}): {(proc.stderr or proc.stdout)[-400:]}")
    _to_48k_float(raw, out_wav, manifest.seconds)
    p = _plan(manifest)
    return {"engine": "supercollider", "bars": p["bars"], "mood": p["mood"]}


# ================================================================ FAUST (native compiler)

FAUST_MASTER_DSP = """import("stdfaust.lib");
// renderkitfram mastering chain, expressed as block-diagram algebra:
// rumble high-pass -> low-shelf warmth -> presence peak EQ -> soft compressor -> limiter
hp        = fi.highpass(2, 30);
warmth    = fi.low_shelf(1, 180, 1.5);   // lattice ladder, 180 Hz, +1.5 dB
presence  = fi.peak_eq(1, 3000, 1.5, 1.0);
comp      = co.compressor_mono_db(5, 40, -18, 3, 5, 10);
lim       = co.limiter_1176_R4_mono(0.999);
process   = hp, warmth, presence : comp : lim;
"""

FAUST_HARNESS_CPP = r"""// Minimal non-UI host: reads interleaved float32 stereo from stdin, writes processed audio to stdout.
#include <cstdlib>
#include <iostream>
#include <vector>
#include "rkf_master.h"
int main(int argc, char** argv) {
    int block = 4096;
    rkf_master dsp;
    dsp.init(48000);
    std::vector<float> in(2 * block), out(2 * block);
    while (std::cin.read(reinterpret_cast<char*>(in.data()), in.size() * sizeof(float)) || std::cin.gcount() > 0) {
        std::streamsize got = std::cin.gcount() / static_cast<std::streamsize>(sizeof(float));
        long n = got / 2;
        float* inputs[2] = { in.data(), in.data() + 1 };
        float* outputs[2] = { out.data(), out.data() + 1 };
        dsp.compute(static_cast<int>(n), inputs, outputs);
        std::cout.write(reinterpret_cast<char*>(out.data()), n * 2 * sizeof(float));
        if (got < static_cast<std::streamsize>(in.size())) break;
    }
    return 0;
}
"""


def build_faust_dsp(manifest: ProductionManifest | None) -> str:
    warm = resolve_mood(manifest.audio.bgm.mood) in ("warm_inspirational", "lofi_study", "cinematic_ambient") if manifest else True
    return FAUST_MASTER_DSP if warm else FAUST_MASTER_DSP.replace("low_shelf(1, 180, 1.5)", "low_shelf(1, 180, 0.8)")


def apply_faust_mastering_chain(in_wav: Path, out_wav: Path, work_dir: Path, manifest: ProductionManifest | None = None, timeout: int = 300) -> dict:
    """Compile the FAUST mastering chain to native code (faust → g++), then stream the master through it."""
    faust, gpp = _binary("faust"), _binary("g++")
    if not faust or not gpp:
        raise RuntimeError("faust/g++ not installed")
    work_dir.mkdir(parents=True, exist_ok=True)
    dsp_file = work_dir / "rkf_master.dsp"
    dsp_file.write_text(build_faust_dsp(manifest) if manifest else FAUST_MASTER_DSP, encoding="utf-8")
    cpp = subprocess.run([faust, "-lang", "cpp", "-cn", "rkf_master", "-o", str(work_dir / "rkf_master.h"), str(dsp_file)], capture_output=True, text=True, timeout=timeout)
    if cpp.returncode != 0:
        raise RuntimeError(f"faust compile failed: {cpp.stderr[-300:]}")
    (work_dir / "rkf_master.cpp").write_text(FAUST_HARNESS_CPP, encoding="utf-8")
    exe = work_dir / "rkf_master"
    link = subprocess.run([gpp, "-O2", "-std=c++17", "-o", str(exe), str(work_dir / "rkf_master.cpp")], capture_output=True, text=True, timeout=timeout)
    if link.returncode != 0:
        raise RuntimeError(f"faust harness build failed: {link.stderr[-300:]}")
    to_raw = subprocess.Popen(["ffmpeg", "-v", "error", "-i", str(in_wav), "-f", "f32le", "-ac", "2", "-ar", "48000", "-"], stdout=subprocess.PIPE)
    assert to_raw.stdout is not None
    dsp = subprocess.Popen([str(exe)], stdin=to_raw.stdout, stdout=subprocess.PIPE)
    assert dsp.stdout is not None
    writer = subprocess.run(["ffmpeg", "-y", "-v", "error", "-f", "f32le", "-ac", "2", "-ar", "48000", "-i", "-", "-c:a", "pcm_f32le", str(out_wav)], stdin=dsp.stdout, capture_output=True, timeout=900)
    to_raw.stdout.close()
    dsp.wait(timeout=60)
    to_raw.wait(timeout=60)
    if writer.returncode != 0 or dsp.returncode != 0:
        raise RuntimeError("faust mastering chain run failed")
    return {"engine": "faust", "dsp": "highpass->low_shelf->peak_eq->compressor->limiter"}


def dispatch_bgm(manifest: ProductionManifest, out_wav: Path, work_dir: Path) -> dict:
    """Render BGM with the requested external engine when present; report clearly when unavailable.

    Returns {"source": engine, "available": bool, "reason": str|None} — the procedural composer runs
    afterwards only when the external engine did not produce audio."""
    source = manifest.audio.bgm.source
    if source in ("procedural", "auto"):
        return {"source": "procedural", "available": True, "reason": None}
    status = adapter_status()
    if source in ("supercollider", "csound", "faust") and not status[source]["available"]:
        return {"source": "procedural", "available": False, "reason": f"{source} engine is not installed in this sandbox; procedural composer used"}
    try:
        if source == "supercollider":
            info = render_bgm_supercollider(manifest, out_wav, work_dir)
        elif source == "csound":
            info = render_bgm_csound(manifest, out_wav, work_dir)
        else:
            from .bgm import compose_bgm  # local import to avoid cycles

            info = compose_bgm(manifest, out_wav)
            info.update(apply_faust_mastering_chain(out_wav, out_wav.with_suffix(".faust.wav"), work_dir, manifest))
            out_wav.with_suffix(".faust.wav").replace(out_wav)
            info["source"] = "faust"
        info["available"] = True
        info["source"] = source
        return info
    except Exception as err:
        return {"source": "procedural", "available": False, "reason": f"{source} render failed: {str(err)[:200]}; procedural composer used"}
