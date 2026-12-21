"""The embedding cache pruner must keep entries for images that still exist."""

import hashlib
import sys
from pathlib import Path
from types import SimpleNamespace

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "backend"))

from embeddings import prune_embedding_cache  # noqa: E402


def test_prune_keeps_current_images_and_removes_stale_entries(tmp_path):
    cache = tmp_path / "cache"
    cache.mkdir()
    current = tmp_path / "keep.jpg"
    current.write_bytes(b"current image")
    removed_image = tmp_path / "gone.jpg"
    removed_image.write_bytes(b"removed image")

    keep_hash = hashlib.md5(current.read_bytes()).hexdigest()
    stale_hash = hashlib.md5(removed_image.read_bytes()).hexdigest()
    keep_cache = cache / f"clip_abc123_{keep_hash}.npy"
    stale_cache = cache / f"clip_abc123_{stale_hash}.npy"
    partial_cache = cache / f"clip_abc123_{keep_hash}.tmp.npy"
    unrelated = cache / "notes.txt"
    keep_cache.write_bytes(b"keep")
    stale_cache.write_bytes(b"stale")
    partial_cache.write_bytes(b"partial")
    unrelated.write_text("not a cache entry")

    cfg = SimpleNamespace(output=SimpleNamespace(output_embeddings=str(cache)))

    removed = prune_embedding_cache(cfg, [str(current)])

    assert removed == 2
    assert keep_cache.exists()
    assert not stale_cache.exists()
    assert not partial_cache.exists()
    assert unrelated.exists()
