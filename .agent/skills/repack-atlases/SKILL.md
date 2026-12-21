---
name: repack-atlases
description: Rebuild WebGL atlas sheets (images_original/ → atlases/*.jpg + metadata.json) after the image set changes.
---

# Repack atlas sheets

Packs images into 4096×4096 JPEG sheets (256px tiles, 16×16 = 256 tiles per
sheet) plus `atlases/metadata.json`.

```bash
python pack.py                     # default set (default)
python pack.py --set paintings     # another archive under sets/
```

The file list comes from `images/`; pixels come from `images_original/` when
present (true aspect ratio), falling back to `images/`. Thumbnails are always
`.jpg`, so `pack.py` matches originals by stem — `shot.jpg` finds `shot.png`.

Sheets are written to `atlases/.tmp/` and moved into `atlases/` only after every
sheet saves, with `metadata.json` published last. An interrupted run leaves the
previous atlases intact.

## Knobs

```bash
ATLAS_SIZE=1024 python pack.py --set paintings   # 4×4 tiles — smoke test only
ATLAS_SIZE=8192 python pack.py --set paintings   # fewer, larger sheets
ATLAS_QUALITY=82 python pack.py --set paintings  # smaller files, softer
```

Each 8192 sheet needs ~256 MB of VRAM; check the target machine before using it
for a live demo. The viewer holds a second texture for the focused image.

## Check the sheet count

`ceil(images / (ATLAS_SIZE/256)²)` sheets plus one hi-res texture must fit in
the 16 texture units WebGL2 guarantees. A 10k-image set needs
`ATLAS_SIZE=8192` (11 sheets) rather than 4096 (42).
