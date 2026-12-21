"""Where an archive lives.

A **set** is one folder under ``sets/`` holding the four directories the
pipeline writes: ``images/``, ``images_original/``, ``output/`` and
``atlases/``. Every archive is a set, so nothing downstream needs a "root means
the default archive" special case: every path is built from a set root, and
``?set=`` in the viewer picks which one.

Stdlib-only and side-effect free on purpose: ``pack.py`` and ``build.py``
share it without importing the dataclass config, which creates directories at
import time.
"""

from __future__ import annotations

import re
from pathlib import Path

SETS_DIR = Path("sets")
DEFAULT_SET = "default"

# Keep in sync with js/sets.js. A name goes straight into a URL and into a
# filesystem path, so: lowercase, no dots, no separators.
NAME_RE = re.compile(r"^[a-z0-9][a-z0-9-]*$")

# What makes a directory a set, in pipeline order.
SET_DIRS = ("images", "images_original", "atlases", "output")


def is_valid_name(name: str) -> bool:
    return bool(NAME_RE.match(name or ""))


def set_root(name: str = DEFAULT_SET) -> Path:
    """The set's directory. Relative to the current working directory, like
    every other path in the pipeline."""
    if not is_valid_name(name):
        raise ValueError(
            f"Invalid set name {name!r}: lowercase letters, digits and dashes only."
        )
    return SETS_DIR / name


def list_sets() -> list[str]:
    """Every set that exists on disk, sorted — what a mistyped ``--set`` is
    compared against."""
    if not SETS_DIR.is_dir():
        return []
    return sorted(
        path.name
        for path in SETS_DIR.iterdir()
        if path.is_dir() and is_valid_name(path.name) and (path / "images").is_dir()
    )


def sets_hint() -> str:
    """One line naming the sets that exist, for error messages."""
    found = list_sets()
    return f"Available sets: {', '.join(found)}" if found else "No sets under sets/ yet."
