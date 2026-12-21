"""`backend/thumbnails.py`: import an archive's originals as pipeline thumbnails.

Thumbnails are the pipeline's canonical file list and what the models open, so
two properties matter: every source becomes exactly one 256x256 JPEG, and the
square comes from a centre crop (the originals keep the true aspect for
pack.py, so a letterboxed or stretched thumbnail would lose pixels for nothing).

No model download and no torch: only Pillow and a subprocess.
"""

import os
import subprocess
import sys
from pathlib import Path

import pytest
from PIL import Image

REPO_ROOT = Path(__file__).resolve().parents[1]
SET = "test-set"
THUMB = 256

# Portrait source: the middle band is what survives a centre crop.
MIDDLE = (20, 180, 40)
TOP = (220, 20, 20)
BOTTOM = (20, 20, 220)


def _run(work_dir, *args):
    return subprocess.run(
        [sys.executable, str(REPO_ROOT / "backend" / "thumbnails.py"), "--set", SET, *args],
        cwd=work_dir,
        env=dict(os.environ, PYTHONWARNINGS="ignore"),
        capture_output=True,
        text=True,
    )


def _set_dir(work_dir, sub):
    return Path(work_dir) / "sets" / SET / sub


def _banded_portrait(path):
    """300x600: red top, green middle square, blue bottom."""
    image = Image.new("RGB", (300, 600), MIDDLE)
    image.paste(Image.new("RGB", (300, 150), TOP), (0, 0))
    image.paste(Image.new("RGB", (300, 150), BOTTOM), (0, 450))
    image.save(path)


def _near(pixel, expected, tolerance=25):
    return all(abs(a - b) <= tolerance for a, b in zip(pixel, expected))


@pytest.fixture
def archive(tmp_path):
    originals = _set_dir(tmp_path, "images_original")
    originals.mkdir(parents=True)
    _banded_portrait(originals / "portrait.jpg")
    Image.new("RGB", (900, 300), (0, 0, 0)).save(originals / "panorama.png")
    (originals / "notes.txt").write_text("not an image")
    return tmp_path


def test_one_square_thumbnail_per_image(archive):
    proc = _run(archive)
    assert proc.returncode == 0, proc.stdout + proc.stderr

    # Sorted file order, and a .png source still lands as .jpg.
    assert sorted(p.name for p in _set_dir(archive, "images").iterdir()) == [
        "panorama.jpg", "portrait.jpg",
    ]
    for name in ("portrait.jpg", "panorama.jpg"):
        with Image.open(_set_dir(archive, "images") / name) as thumb:
            assert thumb.size == (THUMB, THUMB)


def test_square_comes_from_the_centre_not_a_letterbox(archive):
    assert _run(archive).returncode == 0

    with Image.open(_set_dir(archive, "images") / "portrait.jpg") as thumb:
        assert _near(thumb.getpixel((THUMB // 2, THUMB // 2)), MIDDLE)
        # Corners too: a letterbox would leave black padding here, and a
        # stretch would drag the red/blue bands in.
        for corner in ((2, 2), (THUMB - 3, 2), (2, THUMB - 3), (THUMB - 3, THUMB - 3)):
            assert _near(thumb.getpixel(corner), MIDDLE), corner


def test_existing_thumbnails_are_reused_unless_forced(archive):
    assert _run(archive).returncode == 0
    thumb = _set_dir(archive, "images") / "portrait.jpg"
    marker = thumb.read_bytes()

    assert _run(archive).returncode == 0
    assert thumb.read_bytes() == marker

    bigger = _run(archive, "--force", "--size", "64")
    assert bigger.returncode == 0, bigger.stdout + bigger.stderr
    with Image.open(thumb) as image:
        assert image.size == (64, 64)


def test_missing_source_is_an_error(tmp_path):
    proc = _run(tmp_path, "--from", "does-not-exist")
    assert proc.returncode != 0
    assert "does-not-exist" in proc.stdout + proc.stderr
