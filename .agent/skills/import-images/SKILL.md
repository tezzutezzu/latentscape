---
name: import-images
description: Bring a folder of images into a set — originals into images_original/, 256px working thumbnails into images/ — before building the catalog and atlases.
---

# Import a new image set

A set needs two views of the same files:

| Folder | Contents | Read by |
|---|---|---|
| `images_original/` | untouched full-size files | `pack.py` (true aspect ratio), `backend/metadata.py` (EXIF/IPTC/XMP) |
| `images/` | 256×256 centre-cropped JPEGs | `backend/main.py` (the models), the trail panel |

`images/` is the **canonical file list**: ids come from its sorted filenames, so
it must hold exactly one thumbnail per original. Thumbnails are always `.jpg`;
originals may be `.jpg`, `.jpeg`, `.png` or `.webp`.

## Fast path

`backend/build.py --from` copies the originals, builds thumbnails, then runs the
whole pipeline:

```bash
python backend/build.py --from ~/Pictures/archive --set archive --fast
```

## Manual path

```bash
# 1. originals
mkdir -p sets/<set>/images_original
cp <your-folder>/* sets/<set>/images_original/

# 2. thumbnails (skips files that already have one)
python backend/thumbnails.py --set <set>
```

`--force` rewrites existing thumbnails; `--size` / `--quality` change geometry
and JPEG quality. Existing thumbnails are skipped, so a re-run only pays for new
files.

Filenames decide ids. Rename before importing if order matters. Check for
undecodable files first:

```bash
.venv/bin/python - <<'PY'
from PIL import Image
Image.open("path/to/suspect.jpg").verify()
PY
```

## Follow-ups

1. [`rebuild-catalog`](../rebuild-catalog/SKILL.md) — embeddings, projections,
   catalog.
2. [`repack-atlases`](../repack-atlases/SKILL.md) — atlas tiles.
3. `python backend/prebake_parallax.py --set <set>` — Parallax artifacts.

Or just run `python backend/build.py --set <set>` to do all three.
