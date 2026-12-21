#!/usr/bin/env python
"""One-command build: a folder of images in, a rendered map out.

    python backend/build.py --from ~/Pictures/archive --set my-archive --fast

The steps are the same CLIs a maintainer can run by hand, in the order the
viewer needs them:

  1. import      copy source images into sets/<set>/images_original/
  2. thumbnails  256x256 working copies in sets/<set>/images/
  3. catalog     embeddings -> UMAP -> color -> metadata -> landscape_catalog_3d.json
  4. atlases     pack.py -> sets/<set>/atlases/
  5. parallax    backend/prebake_parallax.py -> sets/<set>/output/parallax_*.bin

Everything is cacheable, so re-running after adding a few images only pays for
the new work. Pass `--skip-*` to stop before a heavy step and read its own
`--help`.
"""

from __future__ import annotations

import argparse
import shutil
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]

SUPPORTED = {".jpg", ".jpeg", ".png", ".webp"}


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        description="Import images and build every asset the viewer needs.",
        formatter_class=argparse.RawDescriptionHelpFormatter,
        epilog=(
            "Examples:\n"
            "  python backend/build.py --from ~/Pictures/archive --set archive --fast\n"
            "  python backend/build.py --set archive          # rebuild from images/\n"
        ),
    )
    parser.add_argument("--from", dest="source", default=None,
                        help="Folder of images to import into the set")
    parser.add_argument("--set", dest="set_name", default=None,
                        help="Archive under sets/ to build (default: sets/default)")
    parser.add_argument("--fast", action="store_true",
                        help="Smaller models and faster UMAP parameters")
    parser.add_argument("--limit", type=int, default=None,
                        help="Process at most N images")
    parser.add_argument("--seed", type=int, default=42,
                        help="Random seed for --limit sampling")
    parser.add_argument("--force", action="store_true",
                        help="Overwrite imported images and existing thumbnails")
    parser.add_argument("--skip-thumbnails", action="store_true",
                        help="Use the files already in images/ as-is")
    parser.add_argument("--skip-atlases", action="store_true",
                        help="Do not run pack.py")
    parser.add_argument("--skip-parallax", action="store_true",
                        help="Do not bake the Parallax artifacts")
    parser.add_argument("--skip-metadata", action="store_true",
                        help="Skip EXIF/IPTC/XMP extraction")
    parser.add_argument("--skip-color", action="store_true",
                        help="Skip the average-color view")
    parser.add_argument("--skip-projections", action="store_true",
                        help="Skip UMAP (writes zero positions)")
    return parser


def run(script: str, *args: str) -> None:
    """Run one pipeline CLI with this interpreter, from the project root."""
    command = [sys.executable, str(ROOT / script), *args]
    print(f"\n$ {' '.join(command)}\n", flush=True)
    subprocess.run(command, cwd=ROOT, check=True)


def image_files(folder: Path) -> list[Path]:
    if not folder.is_dir():
        return []
    return sorted(path for path in folder.iterdir()
                  if path.is_file() and path.suffix.lower() in SUPPORTED)


def import_images(source: Path, destination: Path, force: bool) -> tuple[int, int]:
    """Copy supported files into images_original/, skipping existing names."""
    destination.mkdir(parents=True, exist_ok=True)
    copied = skipped = 0
    for path in image_files(source):
        target = destination / path.name
        if target.exists() and not force:
            skipped += 1
            continue
        if target.resolve() != path.resolve():
            shutil.copy2(path, target)
        copied += 1
    return copied, skipped


def main() -> int:
    args = build_parser().parse_args()

    sys.path.insert(0, str(ROOT / "backend"))
    from sets import DEFAULT_SET, set_root, sets_hint

    set_name = args.set_name or DEFAULT_SET
    try:
        set_dir = set_root(set_name)
    except ValueError as error:
        print(f"✗ {error}\n  {sets_hint()}")
        return 1
    root = ROOT / set_dir
    originals = root / "images_original"
    images = root / "images"

    if args.source:
        source = Path(args.source).expanduser().resolve()
        if not source.is_dir():
            print(f"✗ Source folder does not exist: {source}")
            return 1
        if not image_files(source):
            print(f"✗ No .jpg/.jpeg/.png/.webp files in {source}")
            return 1
        copied, skipped = import_images(source, originals, args.force)
        print(f"📥 Imported {copied} image(s) into {originals.relative_to(ROOT)}"
              f" ({skipped} already there)")

    if not image_files(images) and not image_files(originals):
        print(f"✗ Set '{set_name}' has no images.")
        print(f"  Put files in sets/{set_name}/images/ or run with --from <folder>.")
        print(f"  {sets_hint()}")
        return 1

    if image_files(originals) and not args.skip_thumbnails:
        thumb_args = ["--set", set_name]
        if args.force:
            thumb_args.append("--force")
        run("backend/thumbnails.py", *thumb_args)

    catalog_args = ["--set", set_name]
    if args.fast:
        catalog_args.append("--fast")
    if args.limit:
        catalog_args += ["--limit", str(args.limit), "--seed", str(args.seed)]
    if args.skip_metadata:
        catalog_args.append("--skip-metadata")
    if args.skip_color:
        catalog_args.append("--skip-color")
    if args.skip_projections:
        catalog_args.append("--skip-projections")
    run("backend/main.py", *catalog_args)

    if not args.skip_atlases:
        run("pack.py", "--set", set_name)
    if not args.skip_parallax:
        run("backend/prebake_parallax.py", "--set", set_name)

    print("\n" + "=" * 60)
    print("✅ Build complete")
    print("=" * 60)
    print(f"   python -m uvicorn backend.server:app --reload")
    print(f"   open http://localhost:8000/?set={set_name}")
    return 0


if __name__ == "__main__":
    try:
        sys.exit(main())
    except subprocess.CalledProcessError as error:
        print(f"\n✗ Step failed with exit code {error.returncode}: {error.cmd[-1]}")
        sys.exit(error.returncode)
    except KeyboardInterrupt:
        print("\nCancelled.")
        sys.exit(130)
