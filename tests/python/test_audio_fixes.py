"""Regression tests for audio defects found in review (CHANGELOG 3.1.0). Every test asserts the measured
property the defect violated, on real synthesised audio — no mocks."""
from __future__ import annotations

import hashlib
import os
import subprocess
import sys
from pathlib import Path

import numpy as np
import pytest
import soundfile as sf

from renderkitfram_engine import SAMPLE_RATE as SR
from renderkitfram_engine.audio import dsp, drums, instruments, mixer, sfxdesign
from renderkitfram_engine.audio import bgm as bgm_lib
from renderkitfram_engine.audio import narration as nar_lib
from test_engine import make_manifest


def _peak(x: np.ndarray) -> float:
    return float(np.max(np.abs(x))) if np.size(x) else 0.0


def test_compressor_actually_compresses_stereo_input_and_links_channels():
    t = np.arange(SR // 2) / SR
    x = (np.sin(2 * np.pi * 220.0 * t) * 0.5).astype(np.float32)
    stereo = np.stack([x, x * 0.98], axis=1)
    y = dsp.compressor(stereo, threshold_db=-30.0, ratio=6.0, attack_ms=5.0, release_ms=50.0, knee_db=0.0, makeup_db=0.0)
    # before the fix lfilter ran across the two channels: the detector saw 0.008× of the signal and nothing was compressed
    assert _peak(stereo - y) > 0.05
    # steady state (after the 5 ms attack): the detector sits at −10 dB, 20 dB over threshold → ≈ 17 dB of gain reduction
    rms_in = float(np.sqrt(np.mean(stereo[len(stereo) // 2 :] ** 2)))
    rms_out = float(np.sqrt(np.mean(y[len(y) // 2 :] ** 2)))
    assert rms_out < rms_in * 0.25
    # linked: the same gain on L and R at every sample (the stereo image never shifts)
    mask = np.abs(x) > 0.05
    gain = y[mask] / stereo[mask]
    assert np.max(np.abs(gain[:, 0] - gain[:, 1])) < 1e-4
    assert y.shape == stereo.shape


def test_note_and_drum_synthesis_is_reproducible_across_processes():
    """hash() of a cache key is salted per process (PYTHONHASHSEED): seeds must come from a stable digest."""
    root = Path(instruments.__file__).resolve().parents[2]
    code = (
        "import hashlib, numpy as np; from renderkitfram_engine.audio import drums, instruments; "
        "a = instruments.play('grand_piano', 60, 0.5, 0.8, 7, cache=False); "
        "b = drums.hit('kick', 0.9, 3, cache=False); "
        "print(hashlib.sha256(a.tobytes()).hexdigest()[:16], hashlib.sha256(b.tobytes()).hexdigest()[:16])"
    )
    outs = set()
    for salt in ("0", "12345"):
        env = {**os.environ, "PYTHONPATH": str(root), "PYTHONHASHSEED": salt}
        proc = subprocess.run([sys.executable, "-c", code], env=env, capture_output=True, text=True, timeout=120)
        assert proc.returncode == 0, proc.stderr[-400:]
        outs.add(proc.stdout.strip())
    assert len(outs) == 1


def test_drum_velocity_shapes_the_level():
    full = drums.hit("kick", 1.0, 1, cache=False)
    soft = drums.hit("kick", 0.3, 1, cache=False)
    # every hit used to be normalised to the same −6 dBFS peak regardless of velocity
    assert _peak(soft) < _peak(full) * 0.75
    assert _peak(soft) > _peak(full) * 0.4


def test_bgm_volume_sets_the_stem_level(tmp_path: Path):
    t = np.arange(4 * SR) / SR
    score = np.stack([np.sin(2 * np.pi * 110.0 * t) * 0.5 + 0.3 * np.sin(2 * np.pi * 440.0 * t), np.sin(2 * np.pi * 165.0 * t) * 0.5], axis=1).astype(np.float32)
    for vol_db in (-20.0, -8.0):
        path = tmp_path / f"bgm_{int(vol_db)}.wav"
        sf.write(str(path), score, SR, subtype="FLOAT")
        bgm_lib._finish_level_and_fades(path, len(score), vol_db, 0.0, 0.0)
        data, _ = sf.read(str(path), dtype="float32")
        peak_db = 20 * np.log10(_peak(data))
        # the configured volume (minus 1 dB of true-peak headroom) is the stem's peak
        assert peak_db == pytest.approx(vol_db - 1.0, abs=0.8)


def test_mix_stem_never_exceeds_full_scale(tmp_path: Path):
    m = make_manifest(1.0, voiceover=False)
    n = m.totalFrames * m.samples_per_frame
    t = np.arange(n) / SR
    loud = (np.sin(2 * np.pi * 220.0 * t) * 1.45).astype(np.float32)  # stems hotter than full scale
    stem = np.stack([loud, loud * 0.9], axis=1)
    for name in ("bgm", "sfx", "nar"):
        sf.write(str(tmp_path / f"{name}.wav"), stem, SR, subtype="FLOAT")
    out = tmp_path / "mix.wav"
    mixer.mix_stems(m, tmp_path / "bgm.wav", tmp_path / "sfx.wav", tmp_path / "nar.wav", out)
    data, _ = sf.read(str(out), dtype="float32")
    assert data.shape[0] == n
    # a 16-bit write of a sample above 1.0 wraps to the opposite sign (a full-scale click)
    assert _peak(data) < 1.0  # 16-bit rounding of 0.999 is 0.99902 — the wrap that produced clicks lands near ±1
    assert _peak(data) > 0.5 and np.all(np.isfinite(data))


def test_delay_tail_crosses_block_boundaries_without_re_echo():
    """A ping-pong echo tail carried into the next block is added, not fed through the delay again: the
    block-wise result equals one pass of the delay over the whole signal (no repeat is weighted twice)."""
    fx = bgm_lib._BlockFx.__new__(bgm_lib._BlockFx)
    fx.block = SR  # 1 s blocks
    fx.delay_s = 0.25
    fx.taps = 8
    fx.carry_len = int(fx.delay_s * fx.taps * SR) + 2
    fx.del_carry = np.zeros((fx.carry_len, 2), dtype=np.float32)
    fx.rev_tail = np.zeros((0, 2), dtype=np.float32)
    fx.ir = np.zeros((1, 2), dtype=np.float32)
    fx.wet = 0.0
    zeros = lambda: np.zeros((fx.block, 2), dtype=np.float32)  # noqa: E731
    impulse = zeros()
    impulse[0, 0] = 1.0  # one click at t=0; repeats alternate L / R every 0.25 s
    pieces = []
    send = impulse
    for _ in range(4):
        pieces.append(fx.process(zeros(), zeros(), send))
        send = zeros()
    got = np.concatenate(pieces)
    full = zeros()[:0].reshape(0, 2)
    full = np.zeros((4 * fx.block, 2), dtype=np.float32)
    full[0, 0] = 1.0
    # the block path band-limits the delay send (no rumble, no hiss in the echoes): filter the reference the same way
    full = np.stack([dsp.lowpass(dsp.rbj_highpass(full[:, c], 250.0, 0.7071), 6500.0, 1) for c in range(2)], axis=1)
    reference = dsp.fit_length(dsp.pingpong(full, 0.25, feedback=0.36, damping=0.3, taps=8), len(got)) * 0.7
    assert np.allclose(got, reference, atol=1e-5), float(np.max(np.abs(got - reference)))
    # ping-pong: the first repeat is on the left, the second on the right
    assert abs(got[int(0.25 * SR), 0]) > 0.005 and abs(got[int(0.25 * SR), 1]) < 1e-6
    assert abs(got[int(0.5 * SR), 1]) > 0.0005 and abs(got[int(0.5 * SR), 0]) < 1e-6


def test_designed_sfx_pitched_down_does_not_end_mid_sound():
    y = sfxdesign.synthesize_designed("whoosh", 0.5, 3, 0.0, {"pitchSemitones": -7, "keepDuration": False})
    assert len(y) == int(round(0.5 * SR))
    assert _peak(y[-48:]) < 0.05 * _peak(y)


def test_ringing_notes_fade_out_instead_of_being_chopped():
    note = instruments.play("music_box", 84, 0.3, 0.9, cache=False)
    assert _peak(note[-96:]) < 0.02 * _peak(note)  # the last 2 ms are silent …
    assert _peak(note[-2400:-960]) > 0.01 * _peak(note)  # … while 20–50 ms before the end still rings (no premature cut)


def test_first_timing_span_is_kept():
    class Tok:  # start == 0.0 is falsy but real
        text, start, end = "First", 0.0, 0.05
    assert nar_lib._first_attr(Tok(), "start", "start_seconds", "start_s") == 0.0
    class Tok2:
        text, start_seconds, end = "A", 0.4, 0.5
    assert nar_lib._first_attr(Tok2(), "start", "start_seconds", "start_s") == 0.4
    assert nar_lib._first_attr(object(), "start", "start_seconds", "start_s") is None


def test_duck_curve_uses_magnitude_and_zero_disables(tmp_path: Path):
    m = make_manifest(1.0, voiceover=True)
    n = m.totalFrames * m.samples_per_frame
    t = np.arange(n) / SR
    voice = (np.sin(2 * np.pi * 200.0 * t) * 0.5).astype(np.float32)
    nar_path = tmp_path / "nar.wav"
    sf.write(str(nar_path), np.stack([voice, voice], axis=1), SR, subtype="FLOAT")
    m.audio.bgm.duckUnderVoiceDb = -9.0
    g = mixer._voice_gain_curve(m, nar_path, n)
    assert g is not None and float(g[int(0.3 * SR) :].min()) == pytest.approx(10 ** (-9 / 20), rel=0.05)  # after the 50 ms attack
    m.audio.bgm.duckUnderVoiceDb = 9.0  # a positive value must never BOOST the music under the voice
    g2 = mixer._voice_gain_curve(m, nar_path, n)
    assert g2 is not None and float(g2.max()) <= 1.0
    m.audio.bgm.duckUnderVoiceDb = 0.0
    assert mixer._voice_gain_curve(m, nar_path, n) is None


def test_bgm_progression_accepts_scale_degrees_and_explicit_chords(tmp_path: Path):
    """The documented example ([[0, 3, 7, 10], [-4, 0, 3, 7]]) used to crash the composer with a TypeError."""
    from renderkitfram_engine.audio import arrangement as A

    arr = A.plan_arrangement("cinematic_ambient", 6.0, "Dmin", 100, 7, override={"progression": [0, [0, 3, 7, 10], [-4, 0, 3, 7], 5], "mode": "dorian"})
    roots = [c.root for c in arr.chords]
    assert roots[1] == 0 and arr.chords[1].tones == [0, 3, 7, 10] and arr.chords[1].quality == "min"
    assert arr.chords[2].tones == [8, 12, 15, 19] and arr.chords[2].quality == "maj"  # bVI maj7, moved into the tonic octave
    assert len(arr.chords[0].tones) >= 3 and roots[3] == A.SCALES["dorian"][5]  # degree roots are still voiced automatically
    m = make_manifest(4.0, chunk_s=2.0)
    m.audio.bgm.progression = [[0, 3, 7, 10], [-4, 0, 3, 7]]  # exactly the tool description's example
    rep = bgm_lib.compose_bgm(m, tmp_path / "bgm.wav")
    assert rep["enabled"] and (tmp_path / "bgm.wav").stat().st_size > 1000


def test_master_honours_the_true_peak_ceiling_not_only_the_sample_peak(tmp_path: Path):
    """`alimiter` is a sample-peak limiter: a high-frequency mix limited at −1.5 dBFS still measured −1.0 dBTP
    (inter-sample peaks). The normaliser now lowers the sample ceiling until the measured true peak is inside the target."""
    m = make_manifest(6.0)
    m.audio.master.targetLufs = -14.0
    m.audio.master.truePeakDb = -1.5
    t = np.arange(int(6.0 * SR)) / SR
    # inharmonic high partials, hard on a DAC's reconstruction filter: big inter-sample overshoot
    hf = sum(np.sin(2 * np.pi * f * t + ph) for f, ph in ((13037.0, 0.0), (17127.0, 1.1), (19511.0, 2.3), (7703.0, 0.4)))
    body = (0.55 + 0.45 * np.sin(2 * np.pi * 0.7 * t)) * hf
    hits = np.zeros_like(t)
    for at in (0.5, 1.9, 3.1, 4.6):  # transient hits: the peaks the limiter has to catch
        i0 = int(at * SR)
        hits[i0 : i0 + 2400] += np.exp(-np.arange(2400) / 400.0) * np.sin(2 * np.pi * 9000.0 * np.arange(2400) / SR)
    mono = 0.75 * body / np.max(np.abs(body)) + 1.4 * hits
    x = (mono * 10 ** (-20 / 20) * 2.5).astype(np.float32)  # ≈ −20 LUFS before normalisation, peaks near full scale
    src = tmp_path / "mix.wav"
    sf.write(str(src), np.stack([x, x], axis=1), SR, subtype="FLOAT")
    res = mixer.normalize_loudness(m, src, tmp_path / "master.wav")
    after = res["after"]
    assert res["normalized"] and res["truePeakOk"] and res["limitPasses"] >= 1
    assert after["truePeakDb"] <= -1.5 + 0.1, after  # the ceiling holds for the true peak, not only for samples
    assert abs(after["integratedLufs"] + 14.0) <= 0.3, after  # and the loudness still lands on target
    assert not (tmp_path / "master.wav.tmp.wav").exists()


def test_score_analysis_carries_a_real_spectrum(tmp_path: Path):
    """Audio-reactive scenes used to get only three broadband envelopes (every third bar the same height). The
    analysis now carries 24 log-spaced bands per frame: a 110 Hz tone lights the band that contains 110 Hz, a 4 kHz
    tone the band that contains 4 kHz, silence is 0."""
    fps, seconds = 60, 3.0
    frames = int(seconds * fps)
    t = np.arange(frames * 800) / SR
    tone_a = 0.5 * np.sin(2 * np.pi * 110.0 * t)
    tone_b = 0.5 * np.sin(2 * np.pi * 4000.0 * t)
    x = np.zeros_like(t)
    x[int(0.2 * SR): int(1.4 * SR)] += tone_a[int(0.2 * SR): int(1.4 * SR)]  # 110 Hz from 0.2 s to 1.4 s
    x[int(1.6 * SR): int(2.8 * SR)] += tone_b[int(1.6 * SR): int(2.8 * SR)]  # 4 kHz from 1.6 s to 2.8 s
    src = tmp_path / "score.wav"
    sf.write(str(src), np.stack([x, x], axis=1), SR, subtype="FLOAT")
    an = mixer.analyze_score(src, fps, frames, beats=[0.6, 1.2, 1.8, 2.4], bpm=100)
    hz = np.array(an["spectrumHz"])
    assert an["spectrumHz"][0] == 40.0 and hz[-1] > 15900 and len(an["spectrum"]) == frames and len(an["spectrum"][0]) == 24 == len(hz) - 1
    S = np.array(an["spectrum"])
    low_band = int(np.searchsorted(hz, 110.0) - 1)  # the band whose edges contain 110 Hz
    high_band = int(np.searchsorted(hz, 4000.0) - 1)
    assert hz[low_band] <= 110 < hz[low_band + 1] and hz[high_band] <= 4000 < hz[high_band + 1]
    a_frames = S[int(0.4 * fps): int(1.2 * fps)]  # while the 110 Hz tone plays
    b_frames = S[int(1.8 * fps): int(2.6 * fps)]  # while the 4 kHz tone plays
    assert a_frames[:, low_band].mean() > 0.6 and a_frames[:, high_band].mean() < 0.15, (a_frames[:, low_band].mean(), a_frames[:, high_band].mean())
    assert b_frames[:, high_band].mean() > 0.6 and b_frames[:, low_band].mean() < 0.15, (b_frames[:, high_band].mean(), b_frames[:, low_band].mean())
    assert S[int(2.9 * fps):].max() < 0.05  # silence at the end: nothing dances
    assert an["envelope"][int(2.9 * fps)] < 0.01 and len(an["bands"]["low"]) == frames and an["beats"] == [0.6, 1.2, 1.8, 2.4]


def test_duck_curve_starts_at_unity_when_nobody_is_speaking(tmp_path: Path):
    """The followers used to start from a zero state: the first milliseconds of the score were muted (−67 dB at sample 0)."""
    m = make_manifest(2.0)
    m.audio.bgm.duckUnderVoiceDb = -9.0
    n = m.totalFrames * m.samples_per_frame
    t = np.arange(n) / SR
    voice = np.zeros(n, dtype=np.float32)
    voice[int(1.0 * SR) : int(1.5 * SR)] = 0.5 * np.sin(2 * np.pi * 200.0 * t[int(1.0 * SR) : int(1.5 * SR)])  # speech starts at 1.0 s
    nar = tmp_path / "nar.wav"
    sf.write(str(nar), np.stack([voice, voice], axis=1), SR, subtype="FLOAT")
    g = mixer._voice_gain_curve(m, nar, n)
    assert g is not None and float(g[0]) == pytest.approx(1.0) and float(g[: int(0.9 * SR)].min()) == pytest.approx(1.0)
    assert float(g[int(1.2 * SR) : int(1.5 * SR)].min()) <= 10 ** (-9 / 20) * 1.05  # and it still ducks under the voice
