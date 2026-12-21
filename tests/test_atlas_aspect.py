"""Regression lock for non-square images through `pack.py`.

Every image the project has shipped with is square, so the aspect-dependent
paths (letterbox geometry, the `aspect` field in `metadata.json`, the renderer's
contain-fit) were never exercised. This builds a deliberately non-square set and
asserts, from the packed pixels themselves, that each image is letterboxed
rather than centre-cropped or stretched.

No model download and no torch: only Pillow and a subprocess.
"""

import json
import os
import subprocess
import sys
from pathlib import Path

import pytest
from PIL import Image

REPO_ROOT = Path(__file__).resolve().parents[1]
# Every archive lives in a set (backend/sets.py); the packer is told which one.
SET = "archive"
TILE = 256
# Small sheets keep the test fast; the packing logic is size-independent.
TEST_ATLAS_SIZE = 1024

# Quadrant colours. Telling the four corners apart is what proves the packer
# kept the whole frame instead of cropping the middle.
QUADRANTS = {
    "tl": (220, 30, 30),
    "tr": (30, 200, 30),
    "bl": (30, 30, 220),
    "br": (220, 200, 30),
}

CASES = {
    "square_512.jpg": (512, 512),
    "square_256.jpg": (256, 256),
    "portrait_300x600.jpg": (300, 600),
    "panorama_1200x300.jpg": (1200, 300),
    "extreme_1600x200.jpg": (1600, 200),
}

# Upscaled well past its own size by the packer; shape only, no quadrants.
TINY = {"tiny_1x1.png": (1, 1)}


def _quadrant_image(size):
    w, h = size
    half_w, half_h = w // 2, h // 2
    img = Image.new("RGB", size)
    img.paste(Image.new("RGB", (half_w, half_h), QUADRANTS["tl"]), (0, 0))
    img.paste(Image.new("RGB", (w - half_w, half_h), QUADRANTS["tr"]), (half_w, 0))
    img.paste(Image.new("RGB", (half_w, h - half_h), QUADRANTS["bl"]), (0, half_h))
    img.paste(Image.new("RGB", (w - half_w, h - half_h), QUADRANTS["br"]), (half_w, half_h))
    return img


def _run_pack(work_dir, atlas_size=TEST_ATLAS_SIZE):
    return subprocess.run(
        [sys.executable, str(REPO_ROOT / "pack.py"), "--set", SET],
        cwd=work_dir,
        env=dict(os.environ, ATLAS_SIZE=str(atlas_size)),
        capture_output=True,
        text=True,
    )


def _set_dir(work_dir):
    return Path(work_dir) / "sets" / SET


def _write_archive(folder):
    folder.mkdir(parents=True, exist_ok=True)
    for name, size in CASES.items():
        _quadrant_image(size).save(folder / name, quality=95)
    for name, size in TINY.items():
        Image.new("RGB", size, (255, 255, 255)).save(folder / name)


@pytest.fixture(scope="module")
def packed(tmp_path_factory):
    work = tmp_path_factory.mktemp("archive")
    _write_archive(_set_dir(work) / "images")
    proc = _run_pack(work)
    assert proc.returncode == 0, proc.stdout + proc.stderr
    sheet = _set_dir(work) / "atlases" / "atlas_0.jpg"
    meta = json.loads((_set_dir(work) / "atlases" / "metadata.json").read_text())
    return meta, Image.open(sheet).convert("RGB"), work


def _content_box(size):
    """Where the letterboxed image sits inside its tile, in tile pixels."""
    w, h = size
    aspect = w / h
    if aspect >= 1:
        cw, ch = TILE, max(1, round(TILE / aspect))
    else:
        cw, ch = max(1, round(TILE * aspect)), TILE
    left, top = (TILE - cw) // 2, (TILE - ch) // 2
    return left, top, left + cw, top + ch


def _tile_of(sheet, meta, item_id):
    grid = meta["gridDim"]
    tile_px = meta["atlasSize"] // grid
    x = (item_id % grid) * tile_px
    y = (item_id // grid) * tile_px
    return sheet.crop((x, y, x + tile_px, y + tile_px))


def _is_black(pixel, tolerance=30):
    return max(pixel) <= tolerance


def _near(pixel, expected, tolerance=55):
    return all(abs(a - b) <= tolerance for a, b in zip(pixel, expected))


def _size_of(name):
    return CASES.get(name) or TINY[name]


def test_every_image_is_packed_in_source_order(packed):
    meta, _, _ = packed
    expected = sorted(list(CASES) + list(TINY))
    assert [item["filename"] for item in meta["items"]] == expected


def test_aspect_matches_source(packed):
    meta, sheet, _ = packed
    for item in meta["items"]:
        w, h = _size_of(item["filename"])
        assert item["aspect"] == pytest.approx(w / h, rel=1e-4), item["filename"]
        tile = _tile_of(sheet, meta, item["id"])
        assert tile.size == (TILE, TILE)


def test_non_square_images_are_letterboxed_not_cropped(packed):
    meta, sheet, _ = packed
    for item in meta["items"]:
        w, h = _size_of(item["filename"])
        if w == h:
            continue
        tile = _tile_of(sheet, meta, item["id"])
        left, top, right, bottom = _content_box((w, h))

        # Outside the content box there must be nothing but padding. Sample
        # halfway into each strip that actually exists, so JPEG ringing at the
        # boundary is irrelevant.
        padding_points = []
        if left > 0:
            padding_points.append((left // 2, TILE // 2))
        if right < TILE:
            padding_points.append(((right + TILE) // 2, TILE // 2))
        if top > 0:
            padding_points.append((TILE // 2, top // 2))
        if bottom < TILE:
            padding_points.append((TILE // 2, (bottom + TILE) // 2))

        assert padding_points, f"{item['filename']}: expected a letterbox strip"
        for x, y in padding_points:
            assert _is_black(tile.getpixel((x, y))), (
                f"{item['filename']}: expected padding at {(x, y)}, got {tile.getpixel((x, y))}"
            )

        # Inside it, all four source quadrants survive -> nothing was cropped
        # and nothing was squashed onto the wrong side.
        for fx, fy, key in ((0.2, 0.2, "tl"), (0.8, 0.2, "tr"),
                            (0.2, 0.8, "bl"), (0.8, 0.8, "br")):
            x = left + int((right - left - 1) * fx)
            y = top + int((bottom - top - 1) * fy)
            assert _near(tile.getpixel((x, y)), QUADRANTS[key]), (
                f"{item['filename']}: quadrant {key} missing at {(x, y)}, "
                f"got {tile.getpixel((x, y))}"
            )


def test_content_fills_the_long_edge(packed):
    """A centre-crop would leave the long axis short; a stretch would not fit."""
    meta, sheet, _ = packed
    for item in meta["items"]:
        w, h = _size_of(item["filename"])
        if w == h:
            continue
        tile = _tile_of(sheet, meta, item["id"])
        left, top, right, bottom = _content_box((w, h))
        mid_x, mid_y = (left + right) // 2, (top + bottom) // 2
        if w > h:
            # Wide: content must touch both horizontal edges.
            assert not _is_black(tile.getpixel((left + 1, mid_y)))
            assert not _is_black(tile.getpixel((right - 2, mid_y)))
        else:
            assert not _is_black(tile.getpixel((mid_x, top + 1)))
            assert not _is_black(tile.getpixel((mid_x, bottom - 2)))


def test_no_staging_leftovers(packed):
    _, _, work = packed
    assert not (_set_dir(work) / "atlases" / ".tmp").exists()


def test_failed_run_keeps_previous_atlases(tmp_path):
    """The packer must not clear `atlases/` before it knows the run will work."""
    (_set_dir(tmp_path) / "images").mkdir(parents=True)
    atlases = _set_dir(tmp_path) / "atlases"
    atlases.mkdir()
    marker = atlases / "atlas_0.jpg"
    marker.write_bytes(b"previous-run")

    proc = _run_pack(tmp_path)

    assert proc.returncode != 0, "an empty images/ should abort"
    assert marker.read_bytes() == b"previous-run"
    assert list(atlases.glob("*.jpg")) == [marker]
