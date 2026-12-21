#!/usr/bin/env python3
"""Assemble the static viewer and selected built sets for Cloudflare Pages."""

from __future__ import annotations

import argparse
import os
import shutil
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent
DIST = ROOT / "dist"
MARKER = DIST / ".deploy-dist"
MAX_FILE_BYTES = 25 * 1024 * 1024
SUPPORTED_IMAGES = {".jpg", ".jpeg", ".png", ".webp"}

sys.path.insert(0, str(ROOT / "backend"))
from sets import DEFAULT_SET, is_valid_name, set_root  # noqa: E402

APP_FILES = ("index.html",)
APP_DIRS = ("css", "js")
REQUIRED_SET_FILES = (
    "output/landscape_catalog_3d.json",
    "atlases/metadata.json",
)
OPTIONAL_SET_FILES = (
    "output/captions.json",
    "output/search_index.json",
    "output/parallax.json",
    "output/parallax_2d.bin",
    "output/parallax_dots.bin",
    "output/parallax_words.bin",
)
HEADERS = """\
/*
  X-Content-Type-Options: nosniff
  Referrer-Policy: strict-origin-when-cross-origin
  Cache-Control: public, max-age=0, must-revalidate

/sets/*/output/*.bin
  Content-Type: application/octet-stream
"""


def _file(files: list[tuple[Path, str]], source: Path, relative: str) -> None:
    if source.is_symlink():
        raise SystemExit(f"✗ Refusing to publish a symbolic link: {source}")
    if not source.is_file():
        raise SystemExit(f"✗ Missing deployment file: {source}")
    files.append((source, relative))


def app_files() -> list[tuple[Path, str]]:
    """Collect the public viewer (HTML, CSS and JS)."""
    files = []
    for relative in APP_FILES:
        _file(files, ROOT / relative, relative)

    for directory in APP_DIRS:
        source_dir = ROOT / directory
        if not source_dir.is_dir():
            raise SystemExit(f"✗ Missing app directory: {directory}/")
        for source in sorted(source_dir.rglob("*")):
            relative = source.relative_to(ROOT).as_posix()
            if (
                source.is_file()
                and not source.is_symlink()
                and not source.name.startswith(".")
            ):
                files.append((source, relative))
    return files


def _set_image_files(directory: Path) -> list[Path]:
    if not directory.is_dir() or directory.is_symlink():
        return []
    return sorted(
        path for path in directory.iterdir()
        if path.is_file()
        and not path.is_symlink()
        and path.suffix.lower() in SUPPORTED_IMAGES
    )


def set_files(name: str, include_originals: bool) -> list[tuple[Path, str]]:
    """Collect one set's public artifacts in the viewer's expected layout."""
    if not is_valid_name(name):
        raise SystemExit(f"✗ Invalid set name: {name!r}")
    relative_root = set_root(name)
    root = ROOT / relative_root
    if root.is_symlink() or not (root / "images").is_dir():
        raise SystemExit(f"✗ No set {name!r} under {ROOT / relative_root}.")

    files = []
    for relative in REQUIRED_SET_FILES:
        _file(files, root / relative, f"{relative_root.as_posix()}/{relative}")

    for relative in OPTIONAL_SET_FILES:
        source = root / relative
        if source.exists():
            _file(files, source, f"{relative_root.as_posix()}/{relative}")

    config = root / "config.json"
    if config.exists():
        _file(files, config, f"{relative_root.as_posix()}/config.json")

    thumbnails = _set_image_files(root / "images")
    if not thumbnails:
        raise SystemExit(f"✗ No supported thumbnails in {relative_root}/images.")
    for source in thumbnails:
        _file(files, source, f"{relative_root.as_posix()}/images/{source.name}")

    atlas_dir = root / "atlases"
    atlas_sheets = sorted(
        source for source in atlas_dir.glob("atlas_*.jpg")
        if source.is_file() and not source.is_symlink()
    ) if atlas_dir.is_dir() and not atlas_dir.is_symlink() else []
    if not atlas_sheets:
        raise SystemExit(f"✗ No atlas sheets in {relative_root}/atlases.")
    for source in atlas_sheets:
        _file(files, source, f"{relative_root.as_posix()}/atlases/{source.name}")

    if include_originals:
        originals = _set_image_files(root / "images_original")
        if not originals:
            print(f"  ⚠ {name}: no full-size originals found; the viewer will use thumbnails.")
        for source in originals:
            _file(files, source, f"{relative_root.as_posix()}/images_original/{source.name}")

    return files


def check_pages_limits(files: list[tuple[Path, str]]) -> int:
    total_bytes = 0
    oversized = []
    for source, relative in files:
        size = source.stat().st_size
        total_bytes += size
        if size > MAX_FILE_BYTES:
            oversized.append((relative, size))
    if oversized:
        details = ", ".join(
            f"{name} ({size / 1024 / 1024:.1f} MiB)"
            for name, size in oversized[:5]
        )
        raise SystemExit(
            f"✗ Cloudflare Pages limits each file to 25 MiB; oversized: {details}"
        )
    return total_bytes


def prepare_dist() -> None:
    if DIST.is_symlink():
        raise SystemExit(f"✗ Refusing to replace symbolic-link output directory: {DIST}")
    if DIST.exists():
        if not MARKER.is_file() or MARKER.is_symlink():
            raise SystemExit(
                f"✗ {DIST} exists but was not created by this deploy script; "
                "move it aside before continuing."
            )
        shutil.rmtree(DIST)
    DIST.mkdir(parents=True)
    MARKER.write_text("generated by deploy.py\n", encoding="utf-8")


def link_or_copy(source: Path, destination: Path) -> None:
    destination.parent.mkdir(parents=True, exist_ok=True)
    try:
        os.link(source, destination)
    except OSError:
        shutil.copy2(source, destination)


def assemble(names: list[str], include_originals: bool) -> tuple[int, int]:
    if len(set(names)) != len(names):
        raise SystemExit("✗ Each --set name may be supplied only once.")
    if DEFAULT_SET not in names:
        raise SystemExit(
            f"✗ The viewer opens on {DEFAULT_SET!r}; include it in the deployment."
        )

    files = app_files()
    for name in names:
        files.extend(set_files(name, include_originals))
    total_bytes = check_pages_limits(files)

    prepare_dist()
    for source, relative in files:
        link_or_copy(source, DIST / relative)
    (DIST / "_headers").write_text(HEADERS, encoding="utf-8")
    return len(files), total_bytes


def main() -> int:
    parser = argparse.ArgumentParser(description="Assemble a Cloudflare Pages static deployment.")
    parser.add_argument(
        "--set",
        dest="sets",
        action="append",
        metavar="NAME",
        help=f"Built set under sets/ to publish; repeatable (default: {DEFAULT_SET})",
    )
    parser.add_argument(
        "--no-originals",
        action="store_true",
        help="Omit full-size images; zooming then uses the 256px thumbnail.",
    )
    args = parser.parse_args()
    names = args.sets or [DEFAULT_SET]
    file_count, total_bytes = assemble(names, include_originals=not args.no_originals)
    print(
        f"✓ dist/ assembled: {file_count} files, "
        f"{total_bytes / 1024 / 1024:.1f} MiB; sets: {', '.join(names)}"
    )
    print("  Python backend is intentionally not included.")
    print(
        "\nDeploy to your Cloudflare Pages project with:\n"
        "  npx wrangler pages deploy dist --project-name latentscape --branch main"
    )
    return 0


if __name__ == "__main__":
    try:
        sys.exit(main())
    except KeyboardInterrupt:
        sys.exit(130)
