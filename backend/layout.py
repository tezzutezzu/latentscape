"""
Overlap relaxation for 3D scatter layouts.

Every "landscape" view (CLIP UMAP, DINO UMAP, colour, Parallax) is a point
cloud that the frontend renders as camera-facing quads of a fixed edge length
(``IMAGE_SIZE`` in js/state.js). A projection algorithm has no notion of that
footprint, so dense regions collapse into an unreadable pile: the colour
projection in particular packs 5k images into a ~12-unit cube, i.e. a median
nearest-neighbour distance of 0.06 against a quad 3.0 units wide.

This module post-processes a projection so that neighbouring images are at
least ``min_separation`` apart, in two stages:

1. **Global rescale.** The whole cloud is scaled up (never down) until the
   median nearest-neighbour distance reaches ``min_separation``. A uniform
   scale is a similarity transform, so it cannot distort the projection at
   all - it only changes how much world space the layout occupies. Layouts
   that are already well spread are left untouched.
2. **Local relaxation.** Remaining collisions are resolved by iteratively
   pushing overlapping pairs apart along the line joining them, which is a
   3D Lloyd/Dorling-style displacement. Points move only as far as they must,
   so the projection's structure is preserved.

Note: because the result is a 3D cloud viewed in perspective, images can still
*visually* occlude one another when they line up along the view axis. That is
inherent to a 3D scatter; what this guarantees is that no two images occupy the
same piece of space.
"""

import numpy as np
from scipy.spatial import cKDTree

# Default minimum spacing between image centres in world units (quads are
# IMAGE_SIZE = 3.0 units wide, so 4.0 leaves a comfortable gutter).
DEFAULT_MIN_SEPARATION = 4.0


def nearest_neighbor_distances(coords: np.ndarray) -> np.ndarray:
    """Distance from every point to its closest other point."""
    tree = cKDTree(coords)
    # k=2 because the first hit is always the query point itself.
    distances, _ = tree.query(coords, k=2)
    return distances[:, 1]


def relax_overlaps(coords,
                   min_separation: float = DEFAULT_MIN_SEPARATION,
                   iterations: int = 400,
                   reference_percentile: float = 70.0,
                   damping: float = 0.55,
                   seed: int = 0,
                   verbose: bool = True,
                   label: str = "layout") -> np.ndarray:
    """Spread `coords` so no two points sit closer than `min_separation`.

    Args:
        coords: (n, 3) array of projected positions.
        min_separation: minimum allowed distance between two image centres.
        iterations: maximum relaxation passes. Stops early once clear.
        reference_percentile: percentile of the nearest-neighbour distribution
            driven up to `min_separation` by the global rescale. The median is
            robust to the duplicate images that make the tail degenerate.
        damping: fraction of the computed correction applied per pass. Below
            1.0 to stop dense knots oscillating.
        seed: RNG seed used only to separate exactly coincident points.

    Returns:
        A new (n, 3) array, centred on the origin.
    """
    coords = np.array(coords, dtype=np.float64, copy=True)
    if coords.ndim != 2 or coords.shape[0] < 2:
        return coords

    coords -= coords.mean(axis=0)
    if min_separation <= 0:
        return coords

    rng = np.random.default_rng(seed)
    n = coords.shape[0]

    # --- Stage 1: global rescale ------------------------------------------
    nn = nearest_neighbor_distances(coords)
    reference = float(np.percentile(nn, reference_percentile))
    before_pct = 100.0 * float((nn < min_separation).mean())

    if reference > 1e-9:
        # Only ever expand. Shrinking a well-spread layout would manufacture
        # collisions that stage 2 then has to undo.
        scale = max(1.0, min_separation / reference)
        if scale > 1.0:
            coords *= scale

    # --- Stage 2: local relaxation ----------------------------------------
    # A hair of slack so points settle just clear of the threshold rather than
    # exactly on it, which would keep re-triggering the pair query.
    target = min_separation * 1.001
    passes = 0

    for passes in range(1, iterations + 1):
        tree = cKDTree(coords)
        pairs = tree.query_pairs(min_separation, output_type='ndarray')
        if pairs.shape[0] == 0:
            break

        i, j = pairs[:, 0], pairs[:, 1]
        delta = coords[j] - coords[i]
        dist = np.linalg.norm(delta, axis=1)

        # Exactly coincident points (identical or near-identical images) have
        # no separating direction; give them a random one.
        coincident = dist < 1e-9
        if coincident.any():
            delta[coincident] = rng.normal(size=(int(coincident.sum()), coords.shape[1]))
            dist[coincident] = np.linalg.norm(delta[coincident], axis=1)

        # Split the shortfall between the two points of each pair.
        push = (target - dist) * 0.5 * damping
        step = delta / dist[:, None] * push[:, None]

        displacement = np.zeros_like(coords)
        np.add.at(displacement, i, -step)
        np.add.at(displacement, j, step)
        coords += displacement

    coords -= coords.mean(axis=0)

    if verbose:
        nn_after = nearest_neighbor_distances(coords)
        after_pct = 100.0 * float((nn_after < min_separation).mean())
        extent = coords.max(axis=0) - coords.min(axis=0)
        print(f"   ↔ {label}: spread {n} points to ≥{min_separation} apart "
              f"in {passes} passes "
              f"({before_pct:.1f}% → {after_pct:.1f}% too close, "
              f"extent {extent.max():.0f})")

    return coords
