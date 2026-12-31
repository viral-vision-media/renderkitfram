"""Radial-tree labels of `d3_viz` scenes: the layout shipped in the runtime must place every label without overlaps.

The radial layout block of `assets/runtime3.js` is executed verbatim through `scripts/check-d3-layout.mjs`
(skipped when Node.js is not installed)."""
from __future__ import annotations

import json
import shutil
import subprocess
from pathlib import Path

import pytest

from renderkitfram_engine import manifest as M

ROOT = Path(__file__).resolve().parents[2]
NODE = shutil.which("node")

pytestmark = pytest.mark.skipif(NODE is None, reason="Node.js is not installed")


def _family(name: str, count: int, width: int) -> dict:
    """A family whose leaves carry `count` names of `width` letters."""
    return {"name": name, "children": [{"name": f"{name[:1].lower() * width}{i}"} for i in range(count)]}


def _tree(children: list[dict]) -> dict:
    """The `visual.d3` spec of a radial tree over `children` families."""
    return {"type": "radial_tree", "data": {"name": "Root", "children": children}}


def _check(tmp_path: Path, trees: list[dict]) -> list[dict]:
    total = 60 * len(trees)
    rows = [{"id": f"s{i}", "index": i, "kind": "d3_viz", "title": f"Tree {i}", "startFrame": i * 60, "durationFrames": 60, "endFrame": (i + 1) * 60, "visual": {"d3": spec}}
            for i, spec in enumerate(trees)]
    manifest = M.ProductionManifest.model_validate({
        "projectId": "proj_layout", "title": "Layout test", "brief": "Radial tree labels.", "fps": 60, "durationSeconds": total / 60, "totalFrames": total,
        "profiles": [M.resolve_profile("16:9", 60).model_dump(mode="json")], "scenes": rows, "render": {"chunkDurationSeconds": 1, "maxParallelBrowsers": 1},
        "audio": {"bgm": {"enabled": False}, "sfx": [], "narration": {"enabled": False}}, "output": {"generateThumbnail": False, "generatePreview": False},
    })
    path = tmp_path / "layout.json"
    path.write_text(manifest.model_dump_json(), encoding="utf-8")
    run = subprocess.run([NODE, str(ROOT / "scripts" / "check-d3-layout.mjs"), str(path), "--wide", "--json"], capture_output=True, text=True, timeout=120)
    assert run.returncode in (0, 1), run.stderr
    return json.loads(run.stdout)


def test_showcase_instrument_tree_has_no_overlapping_labels(tmp_path: Path):
    brief = json.loads((ROOT / "showcase" / "renderkitfram-3min.brief.json").read_text(encoding="utf-8"))
    scene = next(s for s in brief["scenes"] if s["id"] == "orchestra")
    (report,) = _check(tmp_path, [scene["visual"]["d3"]])
    assert len(report["labels"]) == 1 + 7 + 32
    assert report["overlaps"] == []
    assert report["labelSize"] == pytest.approx(report["fontSize"] * report["height"] / 100, abs=0.01), "a tree this sparse must keep its label size"


def test_dense_trees_shrink_labels_until_every_label_fits(tmp_path: Path):
    dense = [_family(f"Family {k}", 10, 9) for k in range(6)]  # 60 leaves on one circle
    wide = [_family(f"Family {k} ", 4, 12) for k in range(14)]  # 56 long names in 14 tiny families
    reports = _check(tmp_path, [_tree(dense), _tree(wide)])
    for report in reports:
        assert report["overlaps"] == [], report["overlaps"]
        full = report["fontSize"] * report["height"] / 100
        assert full * 0.5 <= report["labelSize"] < full * 0.95, "labels were not shrunk although the tree is too dense"


def test_leaves_stay_inside_their_family_sector(tmp_path: Path):
    """Families stay visually apart: ordering every leaf by angle yields one contiguous run per family."""
    children = [_family("Keys", 5, 12), _family("Strings", 5, 10), {"name": "Bass", "children": [{"name": "Synth bass"}, {"name": "Electric bass"}, {"name": "Acoustic bass"}]},
                _family("Leads", 5, 9), {"name": "Pads", "children": [{"name": "Analog pad"}, {"name": "Soft pad"}, {"name": "Strings synth"}, {"name": "Choir"}]},
                _family("Drums", 6, 7), _family("Texture", 7, 10)]
    (report,) = _check(tmp_path, [_tree(children)])
    leaves = sorted((d for d in report["labels"] if not d["kids"]), key=lambda d: d["angle"])
    runs = [parent for i, d in enumerate(leaves) if i == 0 or leaves[i - 1]["parent"] != d["parent"] for parent in [d["parent"]]]
    assert len(runs) == 7 and sorted(runs) == sorted({d["parent"] for d in leaves})
