"""
Unit tests for the overlap relaxation used by every free-form landscape view.
"""

import sys
from pathlib import Path

import numpy as np

# Add backend to Python path
sys.path.insert(0, str(Path(__file__).parent.parent / "backend"))

from layout import relax_overlaps, nearest_neighbor_distances


MIN_SEP = 4.0


def min_pairwise_distance(coords: np.ndarray) -> float:
    return float(nearest_neighbor_distances(coords).min())


def test_separates_a_dense_blob():
    """The pathological case: everything crammed into a tiny cube."""
    rng = np.random.default_rng(0)
    coords = rng.normal(scale=0.05, size=(500, 3))

    out = relax_overlaps(coords, min_separation=MIN_SEP, verbose=False)

    assert out.shape == coords.shape
    assert min_pairwise_distance(out) >= MIN_SEP * 0.999


def test_separates_exact_duplicates():
    """Identical images project to identical coordinates and have no
    separating direction; they must still be pulled apart."""
    coords = np.zeros((50, 3))

    out = relax_overlaps(coords, min_separation=MIN_SEP, verbose=False)

    assert np.isfinite(out).all()
    assert min_pairwise_distance(out) >= MIN_SEP * 0.999


def test_leaves_a_well_spread_layout_alone():
    """A layout that already clears the threshold must not be rescaled, so
    existing projections keep their look."""
    grid = np.array([[x, y, z]
                     for x in range(6) for y in range(6) for z in range(6)],
                    dtype=float) * (MIN_SEP * 2)

    out = relax_overlaps(grid, min_separation=MIN_SEP, verbose=False)

    np.testing.assert_allclose(out, grid - grid.mean(axis=0), atol=1e-9)


def test_preserves_structure():
    """Relaxation is a local correction: the ordering of pairwise distances
    must survive, otherwise the projection no longer means anything."""
    from scipy.spatial.distance import pdist
    from scipy.stats import spearmanr

    rng = np.random.default_rng(3)
    # Three well-separated clusters of tightly-packed points.
    centers = np.array([[0.0, 0, 0], [30, 0, 0], [0, 30, 0]])
    coords = np.vstack([c + rng.normal(scale=1.0, size=(80, 3)) for c in centers])

    out = relax_overlaps(coords, min_separation=MIN_SEP, verbose=False)

    correlation = spearmanr(pdist(coords), pdist(out)).statistic
    assert correlation > 0.95


def test_handles_degenerate_inputs():
    """Fewer than two points, or a disabled threshold, must be no-ops."""
    single = np.array([[1.0, 2.0, 3.0]])
    np.testing.assert_allclose(relax_overlaps(single, verbose=False), single)

    pair = np.array([[0.0, 0, 0], [1.0, 0, 0]])
    out = relax_overlaps(pair, min_separation=0, verbose=False)
    np.testing.assert_allclose(out, pair - pair.mean(axis=0))


def test_does_not_mutate_input():
    rng = np.random.default_rng(7)
    coords = rng.normal(scale=0.1, size=(100, 3))
    original = coords.copy()

    relax_overlaps(coords, min_separation=MIN_SEP, verbose=False)

    np.testing.assert_array_equal(coords, original)


def test_separates_2d_coords_including_duplicates():
    """2D UMAP layouts (n, 2) must relax cleanly even with coincident points."""
    rng = np.random.default_rng(11)
    coords = np.vstack([
        rng.normal(scale=0.05, size=(120, 2)),
        np.zeros((10, 2)),
    ])

    out = relax_overlaps(coords, min_separation=MIN_SEP, verbose=False)

    assert out.shape == (130, 2)
    assert np.isfinite(out).all()
    assert min_pairwise_distance(out) >= MIN_SEP * 0.999

