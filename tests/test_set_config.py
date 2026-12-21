"""Guard rails for the per-set `config.json`.

A set may choose which metadata its info card shows (see js/info-fields.js).
The file is authored by hand, so the failures that matter are shape errors: a
field that names neither a curated block nor a source path, a source with no
label (its label is content, never translated), or a type the renderer does
not know. Catching them here keeps a typo from silently emptying a card.

The curated ids live in js/info-fields.js; duplicating them would create a
second truth, so only the structure is checked here and an unknown id is
reported by the viewer.
"""

import json
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[1]
SETS = ROOT / "sets"
CONFIGS = sorted(SETS.glob("*/config.json"))
TYPES = {"text", "prose", "chips"}


def test_at_least_the_shipped_configs_are_found():
    """A glob that quietly matches nothing would make the rest vacuous."""
    assert CONFIGS, "no sets/*/config.json found"


@pytest.mark.parametrize("path", CONFIGS, ids=lambda p: p.parent.name)
def test_config_is_well_formed(path: Path):
    config = json.loads(path.read_text())
    assert isinstance(config, dict), "config.json must hold an object"

    info = config.get("info")
    if info is None:
        return
    assert isinstance(info, dict), '"info" must be an object'

    fields = info.get("fields")
    assert isinstance(fields, list), '"info.fields" must be a list'
    assert fields, '"info.fields" is empty: omit it to show every field'

    seen = set()
    for entry in fields:
        # A bare string is the short form of {"field": …}.
        spec = {"field": entry} if isinstance(entry, str) else entry
        assert isinstance(spec, dict), f"field {entry!r} must be an object or a string"

        curated = "field" in spec
        sourced = "source" in spec
        assert curated != sourced, f"{spec!r} needs exactly one of 'field' or 'source'"

        if curated:
            assert isinstance(spec["field"], str) and spec["field"].strip()
        else:
            assert isinstance(spec["source"], str) and spec["source"].strip()
            # The label is the only name a raw path will ever have on screen.
            assert isinstance(spec.get("label"), str) and spec["label"].strip(), (
                f"{spec['source']!r} needs a label"
            )

        if "type" in spec:
            assert spec["type"] in TYPES, f"{spec!r} has an unknown type"

        if "label" in spec:
            assert isinstance(spec["label"], str) and spec["label"].strip()

        key = spec.get("field") or spec.get("source")
        assert key not in seen, f"{key!r} is listed twice"
        seen.add(key)
