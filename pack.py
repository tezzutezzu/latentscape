"""
Pack images into WebGL atlas sheets.

Tiles are a fixed square grid (so a tile's position is derivable from its index
and `uvOffset` stays a single vec2), but images are **letterboxed** into their
tile rather than centre-cropped: the whole image is preserved and the unused
strip is left black. Each tile records the source image's aspect ratio so the
renderer can shape its quad to match and sample only the used sub-rect - the
black padding is never drawn.

Pixels are read from `images_original/` when available, because `images/` holds
256x256 thumbnails that have *already* been squared off; letterboxing those
would just pad an image whose sides were already thrown away. The file list
still comes from `images/` so tile ids stay aligned with the catalog built by
backend/main.py.

Everything is relative to the set's root (``sets/<set>/``), so the same command
repacks any archive:

    python pack.py --set paintings
"""

import argparse
import os
import glob
import json
import math
import re
import shutil
import sys
from pathlib import Path

from PIL import Image, ImageOps

sys.path.insert(0, str(Path(__file__).resolve().parent / "backend"))
from sets import DEFAULT_SET, set_root, sets_hint  # noqa: E402  (needs sys.path)

_parser = argparse.ArgumentParser(description="Pack a set's images into WebGL atlas sheets.")
_parser.add_argument("--set", dest="set_name", default=DEFAULT_SET,
                     help=f"Which archive under sets/ to pack (default: {DEFAULT_SET})")
_args = _parser.parse_args()

_SET_ROOT = set_root(_args.set_name)
INPUT_FOLDER = str(_SET_ROOT / "images")              # canonical file list (ids must match the catalog)
ORIGINAL_FOLDER = str(_SET_ROOT / "images_original")  # preferred pixel source (true aspect ratio)
OUTPUT_FOLDER = str(_SET_ROOT / "atlases")            # Output folder for WebGL assets
TMP_FOLDER = os.path.join(OUTPUT_FOLDER, ".tmp")   # staging area for the current run
# Sheet edge in pixels. 4096 is the largest size every WebGL2 GPU is required
# to support (MAX_TEXTURE_SIZE), so it is the default: an 8192 sheet fails
# outright on phones and mid-range Android GPUs that cap at 4096, and costs
# 256 MB of VRAM against 64 MB per sheet here. More images simply means more
# sheets, which the renderer already handles per-instance.
ATLAS_SIZE = int(os.environ.get("ATLAS_SIZE", 4096))
TILE_SIZE = 256
GRID_DIM = ATLAS_SIZE // TILE_SIZE    # 16 tiles per row/col = 256 images per atlas

# JPEG quality. At a 256px tile, 85 is visually indistinguishable from 90
# (PSNR ~34.8 dB against the pre-resize canvas) for ~20% fewer bytes.
ATLAS_QUALITY = int(os.environ.get("ATLAS_QUALITY", 85))

os.makedirs(OUTPUT_FOLDER, exist_ok=True)

# Sheets are written to TMP_FOLDER and only moved into OUTPUT_FOLDER once every
# one of them saved, so an interrupted run leaves the previous atlases (and the
# metadata that describes them) untouched and still viewable.
if os.path.isdir(TMP_FOLDER):
    shutil.rmtree(TMP_FOLDER)
os.makedirs(TMP_FOLDER)

valid_extensions = ('.jpg', '.jpeg', '.png', '.webp')
if not os.path.exists(INPUT_FOLDER):
    print(f"Input folder '{INPUT_FOLDER}' does not exist.\n   {sets_hint()}")
    sys.exit(1)

image_files = sorted([f for f in os.listdir(INPUT_FOLDER) if f.lower().endswith(valid_extensions)])

total_images = len(image_files)
if total_images == 0:
    print(f"No images found in '{INPUT_FOLDER}/'.\n   {sets_hint()}")
    sys.exit(1)

total_atlases = math.ceil(total_images / (GRID_DIM * GRID_DIM))

# Each sheet costs one texture unit in the fragment shader, plus one for the
# focused image's high-res texture. WebGL2 only guarantees 16, so a large
# archive needs bigger sheets rather than more of them.
if total_atlases + 1 > 16:
    print(f"  ⚠️ {total_atlases} sheets + 1 hires texture exceed the 16 texture units "
          f"WebGL2 guarantees.\n     Repack with a larger ATLAS_SIZE "
          f"(e.g. ATLAS_SIZE={min(16384, ATLAS_SIZE * 2)} python pack.py).")

have_originals = os.path.isdir(ORIGINAL_FOLDER)
# Thumbnails are always .jpg, so an original named shot.png must still be
# found by stem; otherwise the atlas silently falls back to the square copy.
originals_by_stem = {}
if have_originals:
    for path in Path(ORIGINAL_FOLDER).iterdir():
        if path.is_file() and path.suffix.lower() in valid_extensions:
            originals_by_stem.setdefault(path.stem, str(path))
source_note = f"'{ORIGINAL_FOLDER}/' (falling back to '{INPUT_FOLDER}/')" if have_originals \
    else f"'{INPUT_FOLDER}/'"
print(f"Packing {total_images} images into {total_atlases} atlas sheets "
      f"({ATLAS_SIZE}x{ATLAS_SIZE}, {GRID_DIM}x{GRID_DIM} tiles)...")
print(f"Reading pixels from {source_note}")
if not have_originals:
    print(f"  ⚠️ '{ORIGINAL_FOLDER}/' not found - tiles will inherit whatever "
          f"aspect ratio '{INPUT_FOLDER}/' already has.")

metadata = []
letterboxed = 0

for atlas_idx in range(total_atlases):
    # Create blank canvas for the current atlas
    atlas_img = Image.new("RGB", (ATLAS_SIZE, ATLAS_SIZE), (0, 0, 0))
    start_idx = atlas_idx * (GRID_DIM * GRID_DIM)
    end_idx = min(start_idx + (GRID_DIM * GRID_DIM), total_images)

    current_batch = image_files[start_idx:end_idx]

    for item_idx, filename in enumerate(current_batch):
        global_id = start_idx + item_idx

        # Grid coordinates inside this specific atlas sheet
        grid_x = item_idx % GRID_DIM
        grid_y = item_idx // GRID_DIM

        # Pixel positions (origin top-left for PIL)
        pixel_x = grid_x * TILE_SIZE
        pixel_y = grid_y * TILE_SIZE

        # Prefer the untouched original so the true aspect ratio survives.
        original_path = os.path.join(ORIGINAL_FOLDER, filename)
        if not os.path.exists(original_path):
            original_path = originals_by_stem.get(Path(filename).stem)
        img_path = original_path if original_path and os.path.exists(original_path) \
            else os.path.join(INPUT_FOLDER, filename)

        aspect = 1.0
        try:
            with Image.open(img_path) as img:
                img = img.convert("RGB")
                if img.height > 0:
                    aspect = img.width / img.height
                if abs(aspect - 1.0) > 1e-6:
                    letterboxed += 1
                # pad = contain (whole image kept, remainder filled);
                # fit = cover (image cropped to fill). We want contain.
                if img.size != (TILE_SIZE, TILE_SIZE):
                    img = ImageOps.pad(
                        img, (TILE_SIZE, TILE_SIZE),
                        method=Image.Resampling.LANCZOS,
                        color=(0, 0, 0),
                        centering=(0.5, 0.5),
                    )
                atlas_img.paste(img, (pixel_x, pixel_y))
        except Exception as e:
            print(f"  ⚠️ Warning: could not pack {filename}: {e}")

        # Store metadata for WebGL UV offsets (WebGL UV origin is bottom-left)
        metadata.append({
            "id": global_id,
            "filename": filename,
            "atlasIndex": atlas_idx,
            "uvOffset": [
                grid_x / GRID_DIM,
                1.0 - ((grid_y + 1) / GRID_DIM)  # Flip Y for WebGL coordinates
            ],
            # width / height of the source image. The renderer uses this to
            # shape the quad and to skip the letterbox padding.
            "aspect": round(aspect, 6),
        })

    atlas_filename = f"atlas_{atlas_idx}.jpg"
    atlas_img.save(os.path.join(TMP_FOLDER, atlas_filename),
                   quality=ATLAS_QUALITY, optimize=True)
    print(f"  ✓ Saved {atlas_filename}")

# Publish the run: move the finished sheets into place, retire sheets left over
# from a larger previous run, and write metadata last so that metadata and
# sheets always describe the same set.
for atlas_idx in range(total_atlases):
    atlas_filename = f"atlas_{atlas_idx}.jpg"
    os.replace(
        os.path.join(TMP_FOLDER, atlas_filename),
        os.path.join(OUTPUT_FOLDER, atlas_filename),
    )

for stale in glob.glob(os.path.join(OUTPUT_FOLDER, "atlas_*.jpg")):
    match = re.match(r"^atlas_(\d+)\.jpg$", os.path.basename(stale))
    if match and int(match.group(1)) >= total_atlases:
        os.remove(stale)

metadata_tmp = os.path.join(TMP_FOLDER, "metadata.json")
with open(metadata_tmp, "w") as f:
    json.dump({
        "gridDim": GRID_DIM,
        "atlasSize": ATLAS_SIZE,
        "tileSize": TILE_SIZE,
        "items": metadata,
    }, f, indent=2)
os.replace(metadata_tmp, os.path.join(OUTPUT_FOLDER, "metadata.json"))
shutil.rmtree(TMP_FOLDER)

print(f"\n{letterboxed}/{total_images} images were non-square and are letterboxed in their tile.")
print(f"Atlas creation complete! Output saved to '{OUTPUT_FOLDER}/'.")