"""
Unit tests for Parallax algebraic formula engine
"""

import sys
from pathlib import Path
import numpy as np
import pytest

# Add backend to Python path
sys.path.insert(0, str(Path(__file__).parent.parent / "backend"))

from parallax import FormulaParser, gram_schmidt_orthogonalization, calculate_distortion, ParallaxEngine
from config import Config


def dummy_vector_resolver(term_type: str, value: str) -> np.ndarray:
    """Mock vector resolver for test terms."""
    vectors = {
        "portrait": np.array([1.0, 0.0, 0.0, 0.0]),
        "landscape": np.array([0.0, 1.0, 0.0, 0.0]),
        "bright": np.array([0.0, 0.0, 1.0, 0.0]),
        "dark": np.array([0.0, 0.0, -1.0, 0.0]),
        "artistic": np.array([0.5, 0.5, 0.0, 0.0]),
    }
    return vectors.get(value, np.array([0.1, 0.1, 0.1, 0.1]))


def test_formula_parser():
    parser = FormulaParser(dummy_vector_resolver)

    # Test basic subtraction: "portrait" - "landscape"
    vec = parser.parse_and_evaluate('"portrait" - "landscape"')
    expected = np.array([1.0, -1.0, 0.0, 0.0])
    assert np.allclose(vec, expected), f"Expected {expected}, got {vec}"

    # Test function: avg("portrait", "landscape")
    vec_avg = parser.parse_and_evaluate('avg("portrait", "landscape")')
    expected_avg = np.array([0.5, 0.5, 0.0, 0.0])
    assert np.allclose(vec_avg, expected_avg), f"Expected {expected_avg}, got {vec_avg}"

    # Test function: norm("portrait" - "landscape")
    vec_norm = parser.parse_and_evaluate('norm("portrait" - "landscape")')
    expected_norm = np.array([1.0 / np.sqrt(2), -1.0 / np.sqrt(2), 0.0, 0.0])
    assert np.allclose(vec_norm, expected_norm), f"Expected {expected_norm}, got {vec_norm}"


def test_gram_schmidt():
    vx = np.array([1.0, 1.0, 0.0])
    vy = np.array([1.0, 0.0, 0.0])
    vz = np.array([0.0, 0.0, 1.0])

    ux, uy, uz = gram_schmidt_orthogonalization(vx, vy, vz)

    # Check orthogonality (dot products close to 0)
    assert abs(np.dot(ux, uy)) < 1e-6
    assert abs(np.dot(ux, uz)) < 1e-6
    assert abs(np.dot(uy, uz)) < 1e-6

    # Check unit lengths
    assert abs(np.linalg.norm(ux) - 1.0) < 1e-6
    assert abs(np.linalg.norm(uy) - 1.0) < 1e-6
    assert abs(np.linalg.norm(uz) - 1.0) < 1e-6


def test_distortion_metric():
    np.random.seed(42)
    embeddings = np.random.randn(20, 10)
    projected = np.random.randn(20, 3)

    score = calculate_distortion(embeddings, projected)
    assert 0.0 <= score <= 1.0, f"Distortion score {score} out of bounds"


if __name__ == "__main__":
    test_formula_parser()
    test_gram_schmidt()
    test_distortion_metric()
    print("✅ All Parallax unit tests passed!")


# ---------------------------------------------------------------------------
# The bake's own helpers
#
# The artifacts have to agree with the viewer row-for-row, and the plane has to
# be laid out the same way a custom formula is — these are the two places where
# being slightly wrong is invisible until an image sits on someone else's point.
# ---------------------------------------------------------------------------

import json

from prebake_parallax import (
    layout_distortion,
    orthogonalize_pair,
    overlap_pairs,
    relax_2d,
    soften_axis,
    viewer_rows,
)


def test_viewer_rows_follow_the_atlas_order_and_drop_repeated_scans(tmp_path):
    catalog = [
        {"filename": "a.jpg", "metadata": {"hash": "one"}},
        {"filename": "b.jpg", "metadata": {"hash": "two"}},
        {"filename": "a-copy.jpg", "metadata": {"hash": "one"}},
        {"filename": "c.jpg", "metadata": {"hash": "three"}},
    ]
    atlas = tmp_path / "metadata.json"
    atlas.write_text(json.dumps({"items": [
        {"filename": "c.jpg"},
        {"filename": "a.jpg"},
        {"filename": "a-copy.jpg"},
        {"filename": "b.jpg"},
    ]}))

    assert viewer_rows(catalog, atlas) == ["c.jpg", "a.jpg", "b.jpg"]


def test_viewer_rows_fall_back_to_catalog_order_without_an_atlas(tmp_path):
    catalog = [
        {"filename": "a.jpg", "metadata": {"hash": "one"}},
        {"filename": "b.jpg", "metadata": {"hash": "two"}},
    ]
    assert viewer_rows(catalog, tmp_path / "missing.json") == ["a.jpg", "b.jpg"]


def test_the_second_axis_is_perpendicular_to_the_first():
    vx = np.array([1.0, 1.0, 0.0])
    vy = np.array([1.0, 0.0, 0.0])

    ux, uy = orthogonalize_pair(vx, vy)

    assert abs(np.linalg.norm(ux) - 1.0) < 1e-6
    assert abs(np.linalg.norm(uy) - 1.0) < 1e-6
    assert abs(np.dot(ux, uy)) < 1e-6


def test_distortion_ignores_a_uniform_scale_and_the_origin():
    # Both normalise by their own maximum, so moving or resizing the plane
    # cannot change the figure the badge shows.
    rng = np.random.default_rng(1)
    dirs = rng.normal(size=(60, 8)).astype(np.float32)
    plane = rng.normal(size=(60, 2))

    assert layout_distortion(dirs, plane) == pytest.approx(
        layout_distortion(dirs, plane * 3.0 + 17.0), rel=1e-9)


def test_a_collapsed_plane_distorts_more_than_a_spread_one():
    rng = np.random.default_rng(2)
    dirs = rng.normal(size=(80, 8)).astype(np.float32)
    plane = rng.normal(size=(80, 2))

    spread = layout_distortion(dirs, plane)
    collapsed = layout_distortion(dirs, np.zeros_like(plane))

    assert 0.0 <= spread <= 1.0
    assert collapsed > spread


def test_relaxation_clears_every_overlap_in_the_plane():
    rng = np.random.default_rng(0)
    # Two knots, exactly the shape a formula projection produces.
    plane = np.concatenate([
        rng.normal(scale=0.4, size=(120, 2)),
        rng.normal(scale=0.4, size=(120, 2)) + [3.0, 0.0],
    ])

    relaxed = relax_2d(soften_axis(plane))

    assert overlap_pairs(relaxed, 4.0) == 0
