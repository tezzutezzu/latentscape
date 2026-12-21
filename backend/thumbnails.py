#!/usr/bin/env python
"""
Generate a set's working thumbnails (`images/`) from its originals.

The pipeline reads pixels from two places, for different reasons:

  images/          256x256 centre-cropped thumbnails. This is the canonical
                   file list (ids come from it, see backend/main.py and
                   pack.py) and what the embedding models open, so it is the
                   cheap copy to keep around.
  images_original/ full-size sources. Only pack.py (true aspect ratio) and
                   backend/metadata.py (EXIF/IPTC/XMP, which thumbnails do not
                   carry) read them.

Importing a new archive therefore means: put the originals in
`images_original/`, then run this once. Files that already have a thumbnail are
skipped, so a re-run after adding images only pays for the new ones:

    python backend/thumbnails.py --set default

A folder of images that is not in a set yet can be imported directly:

    python backend/thumbnails.py --set paintings --from ~/Pictures/paintings
"""

import argparse
import os
import sys
from pathlib import Path

from PIL import Image, ImageOps

sys.path.insert(0, str(Path(__file__).resolve().parent))
from sets import DEFAULT_SET, sets_hint, set_root  # noqa: E402

VALID_EXTENSIONS = (".jpg", ".jpeg", ".png", ".webp")


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(description="Generate a set's 256x256 thumbnails")
    parser.add_argument("--set", dest="set_name", default=DEFAULT_SET,
                        help=f"Which archive under sets/ to write (default: {DEFAULT_SET})")
    parser.add_argument("--from", dest="source", default=None,
                        help="Read from this folder instead of <set>/images_original")
    parser.add_argument("--size", type=int, default=256, help="Thumbnail edge in pixels")
    parser.add_argument("--quality", type=int, default=85, help="JPEG quality")
    parser.add_argument("--force", action="store_true",
                        help="Rewrite thumbnails that already exist")
    return parser


def thumbnail(source: Path, destination: Path, size: int, quality: int) -> None:
    """Centre-crop to a square and downscale, writing atomically.

    Thumbnails are square on purpose: they are what the models see (CLIP's
    preprocess centre-crops anyway) and what the trail panel shows, and the
    renderer gets the true aspect from `images_original/` via pack.py. EXIF
    orientation is applied first, and no metadata is carried over — the
    originals remain the only metadata source.
    """
    with Image.open(source) as opened:
        image = ImageOps.exif_transpose(opened).convert("RGB")
        image = ImageOps.fit(image, (size, size), method=Image.Resampling.LANCZOS)

    tmp = destination.with_suffix(destination.suffix + ".tmp")
    image.save(tmp, "JPEG", quality=quality, optimize=True)
    os.replace(tmp, destination)


def main() -> int:
    args = build_parser().parse_args()

    root = set_root(args.set_name)
    source_dir = Path(args.source) if args.source else root / "images_original"
    destination_dir = root / "images"

    if not source_dir.is_dir():
        print(f"Source folder '{source_dir}' does not exist.\n   {sets_hint()}")
        return 1

    files = sorted(p for p in source_dir.iterdir()
                   if p.is_file() and p.suffix.lower() in VALID_EXTENSIONS)
    if not files:
        print(f"No images found in '{source_dir}'.\n   {sets_hint()}")
        return 1

    destination_dir.mkdir(parents=True, exist_ok=True)

    written = skipped = failed = 0
    for source in files:
        destination = destination_dir / f"{source.stem}.jpg"
        if destination.exists() and not args.force:
            skipped += 1
            continue
        try:
            thumbnail(source, destination, args.size, args.quality)
            written += 1
        except Exception as error:
            print(f"  ⚠️ {source.name}: {error}")
            failed += 1

    print(f"✅ {written} thumbnails written to {destination_dir} "
          f"({skipped} already present, {failed} failed)")
    if written:
        print(f"   {args.size}x{args.size}, JPEG quality {args.quality}")
    return 0 if failed == 0 else 1


if __name__ == "__main__":
    sys.exit(main())
