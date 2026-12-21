"""
Prebake the Parallax projection into static artifacts.

The Parallax panel lets the user build a *pair* of axis formulas out of a fixed
vocabulary of words (``"portrait" - "landscape"``). Evaluating one used to
require a round-trip to a Python server, because the words must be turned into
CLIP *text* embeddings and the images projected onto them. That made the whole
app impossible to host as static files.

Parallax is laid out on a plane, so a preset is two axes, and each preset's
finished layout — projected, softened and relaxed — is baked too. Switching
presets in the viewer is then a lookup instead of ~17 s of relaxation in the
browser.

This script bakes four artifacts:

  output/parallax.json       vocabulary, presets, artifact shape
  output/parallax_words.bin  the vocabulary as r-vectors (float32)
  output/parallax_dots.bin   every image as an r-vector (int16 + one scale)
  output/parallax_2d.bin     each preset's relaxed 2D layout (float32)

The trick
---------
Shipping the CLIP image embeddings would cost n x 512 floats (a few MB
for thousands of images). But every axis the UI can build is a linear combination of vocabulary
word vectors, and a projection onto such an axis only needs each image's
coordinates *within the span of those words*.

So take an orthonormal basis Q (512 x r) of that span and bake

  * ``parallax_words.bin``  = V @ Q, the vocabulary words as r-vectors, and
  * ``parallax_dots.bin``   = E @ Q, every image as an r-vector.

They are written into the set that holds the catalog (``--set NAME``, default
``default``).

Because Q is orthonormal, working in r-space is an isometry: norms, dot
products and Gram-Schmidt behave exactly as they do in 512 dimensions. That
keeps the browser-side code to plain vector arithmetic instead of coefficient
algebra against a Gram matrix, which is badly conditioned whenever the
vocabulary contains near-synonyms.

The rows are stored as int16 with a single shared scale: the browser only needs
the dot products with the axes, and the quantisation error is ~4e-5 relative,
which is ~0.01 world units after standardisation. Rows follow the catalog's
order, so no filename table is shipped.

Run it after building that set's catalog (it reads the cached image
embeddings):

    python backend/prebake_parallax.py --set paintings
"""

import argparse
import json
import hashlib
import sys
from dataclasses import replace
from pathlib import Path

import numpy as np

from config import config
from layout import relax_overlaps
from parallax import FormulaParser, ParallaxEngine
from sets import DEFAULT_SET, sets_hint
from vocabulary import build_vocabulary, preset_words

# Matches the epsilon ParallaxEngine.project_formula uses when normalising.
NORM_EPS = 1e-8

# Directions weaker than this fraction of the strongest are dropped, so that
# duplicate vocabulary words ("bright" / "bright colors") collapse rather than
# producing a singular basis.
RANK_EPS = 1e-6

# Agreement required between the word-space route and the 512-d reference,
# in world units (the layout spans ~60). The floor here is float32: CLIP's text
# encoder returns float32 vectors, so an axis differs by ~1e-7 and z-scoring a
# projection with sigma ~0.02 stretches that by ~2600x, giving ~1e-4. Anything
# actually wrong (bad sign, wrong word, missing term) moves points by order 1.
REFERENCE_TOLERANCE = 1e-2

# Knee of the per-axis softening, in world units. Inside ±AXIS_SOFTEN the plane
# stays almost metric; beyond it the sparse tail is compressed instead of
# stretching the whole sheet. Mirrors js/parallax-layout.js.
AXIS_SOFTEN = 25.0

# Points sampled for the distortion badge, same as the browser's reader.
LAYOUT_SAMPLES = 500

# Relaxation passes per preset. Above layout.relax_overlaps' default because
# this runs once per bake and a leftover overlap is permanent in the artifact:
# 10k images settle at 400 passes except the densest preset, which needs ~1000.
LAYOUT_ITERATIONS = 1200

# Bumped if the artifact layout changes, so a stale bake is detectable.
ARTIFACT_VERSION = 2

ROOT = Path(__file__).resolve().parent.parent


def artifact_paths(cfg):
    """The set's catalog and the four Parallax artifacts it produces."""
    return (
        ROOT / cfg.output.output_json,
        ROOT / cfg.output.parallax_json,
        ROOT / cfg.output.parallax_dots,
        ROOT / cfg.output.parallax_words,
        ROOT / cfg.output.parallax_layouts,
    )


def clip_cache_key(cfg, filename: str) -> str:
    """Embedding cache key for the ``images/`` file of a catalog entry.

    Mirrors EmbeddingExtractor._get_cache_key: the hash is the md5 of the file
    the embedding was extracted from, which is the ``images/`` copy (the catalog
    stores the same hash under metadata.hash).
    """
    image_path = ROOT / cfg.image_folder / filename
    image_hash = hashlib.md5(image_path.read_bytes()).hexdigest()
    identity = hashlib.sha256(
        f"clip|{cfg.model.clip_model_name}|{cfg.model.clip_pretrained}".encode()
    ).hexdigest()[:12]
    return f"clip_{identity}_{image_hash}"


def viewer_rows(catalog, atlas_path):
    """The rows the viewer shows, in the viewer's order.

    js/data.js walks `atlases/metadata.json` and drops repeated content hashes:
    two scans of one print share an embedding, so they would land on exactly the
    same point. The artifacts must be row-for-row identical to that list, or a
    layout would be assigned to the wrong picture — hence the same order and the
    same rule here.
    """
    by_name = {record["filename"]: record for record in catalog}

    order = list(by_name)
    if atlas_path.exists():
        order = [item["filename"] for item in json.loads(atlas_path.read_text())["items"]]

    rows = []
    seen = set()
    for name in order:
        record = by_name.get(name)
        if record is None:
            continue
        content_hash = (record.get("metadata") or {}).get("hash")
        if content_hash:
            if content_hash in seen:
                continue
            seen.add(content_hash)
        rows.append(name)
    return rows


def load_image_embeddings(cfg, filenames):
    """Load the cached, L2-normalised CLIP embedding for every catalog entry."""
    cache_dir = ROOT / cfg.output.output_embeddings
    rows = []
    missing = []
    for filename in filenames:
        path = cache_dir / f"{clip_cache_key(cfg, filename)}.npy"
        if not path.exists():
            missing.append(filename)
            continue
        rows.append(np.load(path, allow_pickle=False))

    if missing:
        raise SystemExit(
            f"✗ {len(missing)} image embeddings missing from {cache_dir}.\n"
            f"  First missing: {missing[0]}\n"
            "  Rebuild the catalog first: python backend/main.py"
        )

    embeddings = np.stack(rows).astype(np.float64)
    # The cached vectors are already normalised; repeat it to match
    # project_formula exactly, which always renormalises before projecting.
    embeddings /= np.linalg.norm(embeddings, axis=1, keepdims=True) + NORM_EPS
    return embeddings


def vocabulary_and_presets(cfg, records, size=None):
    """Every word the UI can produce.

    `records` can carry curated keywords/captions from an optional sidecar; the
    default build passes an empty list, so the vocabulary is the words the
    presets spell out. `build_vocabulary` keeps the door open without making
    captioning a dependency.
    """
    vocabulary = cfg.vocabulary
    words = build_vocabulary(
        records,
        cfg.parallax.presets,
        size=size or vocabulary.size,
        keyword_share=vocabulary.keyword_share,
        keyword_min_ratio=vocabulary.keyword_min_ratio,
        caption_min_ratio=vocabulary.caption_min_ratio,
        caption_max_ratio=vocabulary.caption_max_ratio,
    )
    return sorted(words), cfg.parallax.presets


def report_vocabulary(cfg, words):
    """One line, so a bake says where its words came from."""
    presets = set(preset_words(cfg.parallax.presets))
    from_presets = [w for w in words if w in presets]
    print(f"📖 Vocabulary: {len(words)} words ({len(from_presets)} from presets)")


def load_clip_text_encoder(device):
    """CLIP model only.

    EmbeddingExtractor loads DINOv2 as well, which the text encoder does not
    need and which costs a multi-hundred-megabyte download. The pretrained
    fallback list mirrors EmbeddingExtractor._load_clip.
    """
    import open_clip

    last_error = None
    for pretrained in (
        config.model.clip_pretrained,
        "laion2b_s34b_b79k",
        "openai",
        "laion400m_e32",
    ):
        try:
            print(f"  Loading CLIP ({pretrained})...")
            model, _, _ = open_clip.create_model_and_transforms(
                config.model.clip_model_name, pretrained=pretrained, device=device
            )
            model.eval()
            return model
        except Exception as exc:  # noqa: BLE001 - mirrors embeddings.py behaviour
            last_error = exc
            print(f"  Failed: {exc}")
    raise SystemExit(f"✗ Could not load CLIP model: {last_error}")


def word_basis(word_vectors):
    """Orthonormal basis of the row space of the vocabulary matrix.

    Returns (Q, word_dirs, rank) where Q is 512 x r with orthonormal columns
    and word_dirs is m x r with each word expressed in that basis.
    """
    _, singular, vt = np.linalg.svd(word_vectors, full_matrices=False)
    rank = int((singular > singular[0] * RANK_EPS).sum())
    q = vt[:rank].T
    return q, word_vectors @ q, rank


def formula_to_direction(formula, word_dirs, word_index):
    """Turn a preset formula into a direction vector in word space.

    Only the ``"a" - "b"`` shape the presets use is handled here; the browser
    parser covers the full grammar. Kept deliberately small because this path
    exists only to cross-check the bake.
    """
    import re

    terms = re.findall(r'([+-]?)\s*"([^"]+)"', formula)
    if not terms:
        raise SystemExit(f"✗ Could not parse preset formula: {formula!r}")
    axis = np.zeros(word_dirs.shape[1])
    for sign, word in terms:
        if word not in word_index:
            raise SystemExit(f"✗ Preset word {word!r} is not in the vocabulary")
        axis += (-1.0 if sign == "-" else 1.0) * word_dirs[word_index[word]]
    return axis


def standardize(coords):
    """z-score each axis, then scale to the landscape's 60-unit spread.

    This is the step that makes the projection readable, and the one that
    amplifies any error in the axes: a projection whose values have a standard
    deviation of ~0.01 is stretched by a factor of ~6000.
    """
    means = coords.mean(axis=0)
    stds = coords.std(axis=0)
    stds = np.where(stds < 1e-6, 1.0, stds)
    return ((coords - means) / stds) * 60.0


def orthogonalize_pair(vx, vy):
    """Gram-Schmidt over two axes: the plane Parallax is laid out on."""
    ux = vx / (np.linalg.norm(vx) + 1e-8)
    vy_prime = vy - np.dot(vy, ux) * ux
    return ux, vy_prime / (np.linalg.norm(vy_prime) + 1e-8)


def soften_axis(coords):
    """Compress the sparse tail of each axis, keeping the core almost metric."""
    medians = np.median(coords, axis=0)
    return np.arcsinh((coords - medians) / AXIS_SOFTEN) * AXIS_SOFTEN


def relax_2d(coords):
    """Push colliding neighbours apart on the plane, returning (n, 2).

    The relaxation is three-dimensional, so the plane is laid out on the
    horizontal one (Y = 0) and collapsed back; the choice of plane changes
    nothing about the result.
    """
    flat = np.column_stack([coords[:, 0], np.zeros(coords.shape[0]), coords[:, 1]])
    relaxed = relax_overlaps(
        flat,
        min_separation=config.projection.min_separation,
        iterations=LAYOUT_ITERATIONS,
        verbose=False,
        label="parallax",
    )
    return relaxed[:, [0, 2]]


def layout_2d(coords):
    """The browser's pipeline, applied at bake time: standardise, soften, relax."""
    return relax_2d(soften_axis(standardize(coords)))


def overlap_pairs(coords, min_separation):
    """How many pairs of image centres still sit closer than `min_separation`."""
    from scipy.spatial import cKDTree

    return int(cKDTree(coords).query_pairs(min_separation, output_type="ndarray").shape[0])


def layout_distortion(image_dirs, coords, sample_size=LAYOUT_SAMPLES):
    """How well the plane preserves word-space distances (0 = perfect).

    Mirrors js/parallax.js: deterministic stride sampling, cosine distances in
    the word space, Euclidean distances in the plane, each normalised by its
    maximum, then RMSE.
    """
    count = image_dirs.shape[0]
    if count < 3:
        return 0.0

    sample = min(count, sample_size)
    indices = np.arange(sample) * count // sample
    unit = image_dirs[indices]
    unit = unit / (np.linalg.norm(unit, axis=1, keepdims=True) + 1e-8)
    original = 1.0 - unit @ unit.T

    diff = coords[indices][:, None, :] - coords[indices][None, :, :]
    projected = np.sqrt((diff ** 2).sum(axis=-1))

    max_original = float(original.max())
    max_projected = float(projected.max())
    max_original = max_original if max_original > 0 else 1.0
    max_projected = max_projected if max_projected > 0 else 1.0

    rmse = np.sqrt(np.mean((original / max_original - projected / max_projected) ** 2))
    return float(np.clip(rmse, 0.0, 1.0))


INT16_MAX = 32767


def image_scale(image_dirs):
    """One shared scale for the int16 rows, so their dot products stay valid."""
    peak = float(np.abs(image_dirs).max())
    return peak / INT16_MAX if peak > 0 else 1.0


def quantize(image_dirs, scale):
    return np.round(image_dirs / scale).astype(np.int16)


def reference_direction(formula, engine):
    """Evaluate a preset formula with the reference parser, in 512 dimensions."""
    parser = FormulaParser(lambda _kind, value: engine.get_text_embedding(value))
    return parser.parse_and_evaluate(formula)


def verify(presets, words, word_dirs, image_dirs, embeddings, engine):
    """Cross-check the baked projections against ParallaxEngine.

    Two numbers per preset:

    * ``exact``  — float64 word space vs float64 512-d space. This is the proof
      that the basis change is exact; it should be floating-point noise.
    * ``stored`` — the same after the int16 rounding the artifact ships. This is
      the accuracy the browser really gets.
    """
    word_index = {word: i for i, word in enumerate(words)}
    scale = image_scale(image_dirs)
    dirs_stored = quantize(image_dirs, scale).astype(np.float64) * scale
    summary = []

    for name, preset in presets.items():
        axes = [formula_to_direction(preset[a], word_dirs, word_index) for a in "xy"]
        ux, uy = orthogonalize_pair(*axes)
        coeffs = np.column_stack([image_dirs @ ux, image_dirs @ uy])
        stored = np.column_stack([dirs_stored @ ux, dirs_stored @ uy])

        # Reference: real 512-d vectors through parallax.py's own routine.
        vx, vy = (reference_direction(preset[a], engine) for a in "xy")
        rx, ry = orthogonalize_pair(vx, vy)
        reference = np.column_stack([embeddings @ rx, embeddings @ ry])

        exact = float(np.abs(standardize(coeffs) - standardize(reference)).max())
        stored_delta = float(np.abs(standardize(stored) - standardize(reference)).max())
        summary.append((name, exact, stored_delta))
        print(f"   {name}: exact {exact:.1e}, int16 {stored_delta:.1e}")

    return summary


def parse_args():
    parser = argparse.ArgumentParser(description="Bake the viewer's Parallax artifacts")
    parser.add_argument("--set", dest="set_name", default=DEFAULT_SET,
                        help=f"Which archive under sets/ to bake (default: {DEFAULT_SET})")
    parser.add_argument("--vocabulary-size", type=int, default=None,
                        help="Words to draw from the archive (default: config.vocabulary.size)")
    return parser.parse_args()


def main():
    import torch

    args = parse_args()
    cfg = replace(config, set_name=args.set_name)
    (catalog_path, meta_path, dots_path, words_path, layouts_path) = artifact_paths(cfg)

    if not catalog_path.exists():
        raise SystemExit(
            f"✗ No catalog at {catalog_path}.\n"
            f"  Build one first: python backend/main.py --set {cfg.set_name}\n"
            f"  {sets_hint()}"
        )

    catalog = json.loads(catalog_path.read_text())
    filenames = viewer_rows(catalog, ROOT / cfg.atlases / "metadata.json")
    print(f"📚 Set {cfg.set_name}: {len(filenames)} images "
          f"({len(catalog) - len(filenames)} repeated scans dropped)")

    print("🔢 Loading cached CLIP image embeddings...")
    embeddings = load_image_embeddings(cfg, filenames)
    print(f"   {embeddings.shape[0]} × {embeddings.shape[1]} (L2-normalised)")

    records = []
    words, presets = vocabulary_and_presets(cfg, records, args.vocabulary_size)
    report_vocabulary(cfg, words)

    # CPU keeps the bake reproducible across machines.
    device = "cpu"
    print("🔤 Encoding vocabulary with CLIP text encoder...")
    model = load_clip_text_encoder(device)

    # Encode through the reference engine so the prompt and normalisation
    # cannot drift: same text, same device, same single-row batches.
    engine = ParallaxEngine(config, clip_model=model)
    engine.device = torch.device(device)
    word_vectors = np.stack([engine.get_text_embedding(w) for w in words])

    q, word_dirs, rank = word_basis(word_vectors)
    image_dirs = embeddings @ q
    print(f"🧭 Word space: {len(words)} words → {rank} dimensions")

    print("\n🔍 Verifying against ParallaxEngine...")
    summary = verify(presets, words, word_dirs, image_dirs, embeddings, engine)

    worst_exact = max(row[1] for row in summary)
    worst_stored = max(row[2] for row in summary)
    if worst_exact > REFERENCE_TOLERANCE:
        raise SystemExit(
            "✗ The orthonormal basis is not equivalent to the 512-d projection "
            f"(max |Δ| {worst_exact:.1e}); the artifacts would be wrong."
        )

    print("\n🗺  Baking preset layouts...")
    word_index = {word: i for i, word in enumerate(words)}
    layouts = []
    distortions = {}
    for name, preset in presets.items():
        axes = [formula_to_direction(preset[a], word_dirs, word_index) for a in "xy"]
        ux, uy = orthogonalize_pair(*axes)
        projected = np.column_stack([image_dirs @ ux, image_dirs @ uy])
        coords = layout_2d(projected)
        residual = overlap_pairs(coords, config.projection.min_separation)
        distortions[name] = layout_distortion(image_dirs, coords)
        layouts.append(coords.astype(np.float32))
        print(f"   {name}: {residual} overlapping pairs, "
              f"distortion {distortions[name]:.2%}, "
              f"extent {np.ptp(coords[:, 0]):.0f} × {np.ptp(coords[:, 1]):.0f}")

    scale = image_scale(image_dirs)
    meta = {
        "version": ARTIFACT_VERSION,
        "count": len(filenames),
        "dims": int(rank),
        "words": words,
        "presets": presets,
        "layouts": list(presets),
        "distortions": distortions,
        # Int16 rows are `value / scale`; the browser multiplies the dot
        # products back by it.
        "scale": float(scale),
    }
    meta_path.write_text(json.dumps(meta, separators=(",", ":")))
    # Explicit little-endian so the browser's typed arrays read it on any host.
    np.asarray(word_dirs, dtype="<f4").tofile(words_path)
    quantize(image_dirs, scale).astype("<i2").tofile(dots_path)
    np.concatenate(layouts).astype("<f4").tofile(layouts_path)

    print("\n✓ Wrote:")
    for path in (meta_path, words_path, dots_path, layouts_path):
        print(f"   {path.relative_to(ROOT)}  ({path.stat().st_size / 1024:.1f} KB)")
    print(f"\n   exact vs reference:   {worst_exact:.1e}")
    print(f"   int16 artifact:       {worst_stored:.1e}  (world units, spread ≈ 60)")


if __name__ == "__main__":
    try:
        main()
    except KeyboardInterrupt:
        print("\nCancelled.")
        sys.exit(130)
