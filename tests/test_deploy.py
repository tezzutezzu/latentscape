"""Cloudflare Pages packaging only includes the public viewer artifacts."""

import sys
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "backend"))
import deploy


@pytest.fixture
def site(tmp_path, monkeypatch):
    monkeypatch.setattr(deploy, "ROOT", tmp_path)
    monkeypatch.setattr(deploy, "DIST", tmp_path / "dist")
    monkeypatch.setattr(deploy, "MARKER", tmp_path / "dist" / ".deploy-dist")

    (tmp_path / "index.html").write_text("viewer")
    (tmp_path / "css").mkdir()
    (tmp_path / "css" / "style.css").write_text("viewer css")
    (tmp_path / "js").mkdir()
    (tmp_path / "js" / "main.js").write_text("viewer js")

    root = tmp_path / "sets" / deploy.DEFAULT_SET
    for directory in ("images", "images_original", "output", "atlases"):
        (root / directory).mkdir(parents=True)
    (root / "images" / "thumb.jpg").write_bytes(b"thumb")
    (root / "images_original" / "original.jpg").write_bytes(b"original")
    (root / "output" / "landscape_catalog_3d.json").write_text("[]")
    (root / "output" / "embeddings_cache").mkdir()
    (root / "output" / "embeddings_cache" / "private.npy").write_bytes(b"cache")
    (root / "atlases" / "metadata.json").write_text("{}")
    (root / "atlases" / "atlas_0.jpg").write_bytes(b"atlas")
    (root / "config.json").write_text("{}")
    return tmp_path


def test_assembly_excludes_embedding_cache(site):
    count, _ = deploy.assemble([deploy.DEFAULT_SET], include_originals=True)

    assert count > 0
    assert (deploy.DIST / "index.html").is_file()
    assert (deploy.DIST / "sets/default/images_original/original.jpg").is_file()
    assert not (deploy.DIST / "sets/default/output/embeddings_cache").exists()


def test_pages_file_limit_is_checked_before_output_is_replaced(site):
    files = deploy.set_files(deploy.DEFAULT_SET, include_originals=False)
    oversized = site / "large.jpg"
    with oversized.open("wb") as stream:
        stream.truncate(deploy.MAX_FILE_BYTES + 1)

    with pytest.raises(SystemExit, match="25 MiB"):
        deploy.check_pages_limits(files + [(oversized, "sets/default/images/large.jpg")])
    assert not deploy.DIST.exists()


def test_dist_is_not_replaced_without_ownership_marker(site):
    deploy.DIST.mkdir()
    sentinel = deploy.DIST / "keep.txt"
    sentinel.write_text("not ours")

    with pytest.raises(SystemExit, match="was not created by this deploy script"):
        deploy.prepare_dist()
    assert sentinel.read_text() == "not ours"
