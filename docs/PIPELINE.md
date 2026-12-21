# Pipeline

The Python side has two halves: a **build-time CLI** that produces every static
asset the viewer needs (cacheable and resumable), and a **runtime** FastAPI app
used only for local development. See [ARCHITECTURE.md](ARCHITECTURE.md) for how
they fit together and [API_SPEC.md](API_SPEC.md) for the file schemas.

`backend/build.py` is the one-command front door. Each step is also a CLI:

```bash
python backend/build.py --from <folder> --set <name> --fast
python backend/main.py --set <name>
python pack.py --set <name>
python backend/prebake_parallax.py --set <name>
```

## Modules

| Path | Responsibility |
|---|---|
| `backend/build.py` | Orchestrator: import → thumbnails → catalog → atlases → Parallax. |
| `backend/main.py` | Embeddings → projections → color → metadata → export. All steps skippable/resumable. |
| `backend/embeddings.py` | `EmbeddingExtractor`: CLIP + DINOv2, per-image `.npy` cache, device setup. |
| `backend/projections.py` | `ProjectionEngine`: UMAP (PCA-preprocessed, fingerprint-cached), PCA fallback. |
| `backend/layout.py` | `relax_overlaps`: rescale + pairwise relaxation so no two images occupy the same space. Shared by UMAP, color and the Parallax bake. |
| `backend/parallax.py` | `FormulaParser` + `ParallaxEngine`: algebraic formula axes, Gram-Schmidt, distortion. Reference implementation — the browser mirrors its maths. |
| `backend/vocabulary.py` | Derives the Parallax vocabulary: optional keywords/records plus the words the presets spell out. |
| `backend/prebake_parallax.py` | Bakes `parallax.json`, `parallax_words.bin`, `parallax_dots.bin` and one relaxed 2D layout per preset in `parallax_2d.bin`; verifies against `parallax.py`. |
| `backend/metadata.py` | `MetadataExtractor`: EXIF, IPTC IIM and XMP / dimensions / content hash / file stats. Facts read from the file only. |
| `backend/config.py` | All settings as dataclasses; module-level `config`. Resolves every path from the selected set's root. |
| `backend/sets.py` | `DEFAULT_SET`, the name rule, `set_root()` / `list_sets()`. Stdlib-only, shared by the CLIs. |
| `backend/server.py` | FastAPI app: static mounts + `GET /api/*`. |
| `pack.py` | Letterboxes images into 256px tiles, packs them into 4096×4096 atlas sheets + `metadata.json` (including per-image `aspect`). Reads pixels from `images_original/` when available. |

## Steps

1. **Discovery & limit** — glob the set's `images/` (`*.jpg`, `*.jpeg`,
   `*.png`, `*.webp`, case-insensitive); optional reproducible
   `--limit N --seed S`.
2. **Embeddings** (`embeddings.py`) — CLIP `ViT-B-32/laion2b_s34b_b79k` +
   DINOv2 `dinov2_vitb14`; per-image validation (shape, NaN/Inf, dimension).
   Cached per image; computed **only once**.
3. **Projections** (`projections.py`) — one UMAP per embedding type, cosine
   metric, `n_neighbors=30`, `min_dist=2.8`, `spread=8.0`, fixed seed.
   PCA-preprocessed to ≤50 dims, then **overlap relaxation**. SHA-256
   fingerprint-cached; PCA/random fallbacks.
4. **Color** — average RGB, z-scored ×2.0, then overlap relaxation →
   `colorPos3D`.
5. **Metadata** (`metadata.py`) — filename, content hash, pixel dimensions,
   EXIF, IPTC IIM, XMP, file stats. Embedded records are read from
   `images_original/` because the `images/` thumbnails are stripped. Nothing is
   inferred from filenames.
6. **Export** — `sets/<set>/output/landscape_catalog_3d.json`.
7. **Atlases** (`pack.py`) — `sets/<set>/atlases/`.
8. **Parallax** (`prebake_parallax.py`) — `sets/<set>/output/parallax_*.bin`.

`backend/main.py` skips embeddings with `--skip-embeddings`, and projections,
color and metadata with `--skip-projections`, `--skip-color` and
`--skip-metadata`. `backend/build.py` adds `--skip-thumbnails`,
`--skip-atlases` and `--skip-parallax` and forwards the catalog flags. `--fast`
swaps in `dinov2_vits14` and faster UMAP parameters.

## Caching

| Cache | Key | Invalidated by |
|---|---|---|
| Embeddings `.npy` | `model + model_identity(12 hex) + md5(image)` | model change or image change |
| Projections `.npy` | sha256 of `(embedding array, projection params)` | embedding change or param change |

All writes are atomic (temp file + `os.replace`), so an interrupted run never
corrupts a cache.

## Overlap relaxation

The frontend draws every image as a camera-facing quad `IMAGE_SIZE` (3.0) units
wide, but projection algorithms know nothing about that footprint, so dense
regions collapse into an unreadable pile. `backend/layout.py` post-processes
each free-form layout in two stages:

1. **Global rescale** — the cloud is scaled up (never down) until the 70th
   percentile of nearest-neighbour distances reaches
   `ProjectionConfig.min_separation` (4.0, matching the grid view's pitch).
   A uniform scale is a similarity transform, so it cannot distort the
   projection; layouts that are already well spread are left untouched.
2. **Local relaxation** — remaining collisions are resolved by iteratively
   pushing overlapping pairs apart along the line joining them (a 3D
   Dorling-style displacement, damped, over a cKDTree pair query). Points move
   only as far as they must.

Applied to `umapPos3D`, `dinoUmapPos3D` and `colorPos3D`, and to every Parallax
layout at bake time. The browser only relaxes a *custom* formula, with the 2D
port in `js/parallax-relax.js` — see [FRONTEND.md](FRONTEND.md). There is no
per-frame cost.

The color projection is the pathological case: average RGB is a small, lumpy
space (most archives are near-grey), so thousands of images can land in a tiny
cube. Relaxation is what keeps that view readable.

`tests/test_layout.py` covers separation, exact duplicates, structure
preservation and the no-op case.

## Conventions & gotchas

- **Python**: use `.venv/bin/python` or activate `.venv` first.
- **Determinism:** UMAP uses a fixed `random_state`; `--limit` sampling uses a
  fixed seed, so layouts are reproducible.
- **Image ordering:** catalog and atlases are ordered by sorted filename; ids
  are stable as long as the file set does not change.
- **Mixed extensions:** thumbnails are always `.jpg`, so `pack.py` and
  `metadata.py` look originals up by stem (`shot.jpg` finds `shot.png`).
