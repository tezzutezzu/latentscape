---
name: rebuild-catalog
description: Regenerate the landscape catalog (embeddings → projections → color → metadata → export) and the Parallax artifacts after images are added or removed.
---

# Rebuild the catalog

Rebuilds `sets/<set>/output/landscape_catalog_3d.json` from the set's `images/`.
Every step is cacheable and resumable.

## 1. Add/remove images

Put files in `sets/<set>/images/` (or import a folder with
[`import-images`](../import-images/SKILL.md)). `pack.py` and the catalog use
**sorted filenames** for stable ids — rename in place rather than shuffling.

### Duplicate scans
Two files with identical pixels share a content hash, and `js/data.js` keeps the
**first** one in filename order. Delete duplicates before rebuilding if the
surviving name matters.

## 2. Rebuild

```bash
python backend/build.py --set <set>       # catalog + atlases + Parallax
python backend/main.py --set <set>        # catalog only
```

### Useful flags

| Flag | Effect |
|---|---|
| `--limit N --seed S` | Process only N images (reproducible sampling). |
| `--fast` | Smaller DINOv2 (`dinov2_vits14`) + faster UMAP (`n_neighbors=5`). |
| `--skip-embeddings` | Rebuild from cached `.npy` vectors only (no model calls). |
| `--skip-projections` / `--skip-color` / `--skip-metadata` | Skip that step. Skipping **projections** writes zero positions; skipping color does the same for the color view. |
| `--set NAME` | Which archive under `sets/` to build (default `default`). |
| `--images-dir DIR` | Use another folder of images (still writing into the set). |
| `--output PATH` | Override the output JSON path. |
| `--prune-cache` | Delete cache entries for images no longer present, then exit. |
| `--clear-cache` | Delete all embedding/projection caches, then exit. |

### Embedded metadata
Step 5 reads EXIF, **IPTC IIM** (Photoshop APP13) and **XMP** from
`images_original/`, not from `images/` — thumbnails carry no metadata. Text from
IPTC/XMP (caption, title, keywords, creator, place) is indexed and shown on the
info card.

## 3. Follow-ups

After adding images also run:

```bash
python pack.py --set <set>
python backend/prebake_parallax.py --set <set>
```

`prebake_parallax.py` reads `output/embeddings_cache/`, so do not prune it
first. `backend/build.py` runs both for you.

## Troubleshooting
- **"No embeddings could be loaded"** → run once without `--skip-embeddings`.
- **Dim mismatch / NaN / Inf warnings** → that image is skipped; check the file.
- **UMAP slow or fails** → it falls back to PCA, then random coords; the
  pipeline still completes.
- Cache writes are atomic (temp + `os.replace`); a `.tmp` file means a run was
  interrupted — safe to delete.
