"""Guard rails for js/i18n.js.

The dictionaries are plain ES objects, which pytest cannot import. They are
written one key per line, in both blocks, so a small brace scanner can read them
back with no JS runtime — and that is enough to catch the two failure modes that
matter: a language missing a key, and code asking for a key that no language
defines.
"""

import re
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
I18N = ROOT / "js" / "i18n.js"
HTML_FILES = (ROOT / "index.html",)


def _block(source: str, language: str) -> str:
    """Return the body of `en: { ... }` / `it: { ... }`, braces balanced."""
    match = re.search(rf"^\s{{2}}{language}:\s*\{{", source, re.M)
    assert match, f"no `{language}` block in js/i18n.js"
    start = match.end()
    depth = 1
    for index in range(start, len(source)):
        char = source[index]
        if char == "{":
            depth += 1
        elif char == "}":
            depth -= 1
            if depth == 0:
                return source[start:index]
    raise AssertionError(f"unbalanced braces in the `{language}` block")


def _entries(body: str) -> dict:
    entries = {}
    for match in re.finditer(r"^\s*'([\w.]+)':\s*'((?:[^'\\]|\\.)*)'\s*,?\s*$", body, re.M):
        entries[match.group(1)] = match.group(2)
    for match in re.finditer(r'^\s*\'([\w.]+)\':\s*"((?:[^"\\]|\\.)*)"\s*,?\s*$', body, re.M):
        entries[match.group(1)] = match.group(2)
    return entries


def dictionaries():
    source = I18N.read_text(encoding="utf-8")
    return {language: _entries(_block(source, language)) for language in ("en", "it")}


def test_both_languages_are_complete():
    dicts = dictionaries()
    for language, entries in dicts.items():
        assert entries, f"the `{language}` dictionary parsed as empty"

    missing_in_it = set(dicts["en"]) - set(dicts["it"])
    missing_in_en = set(dicts["it"]) - set(dicts["en"])
    assert not missing_in_it, f"keys missing from `it`: {sorted(missing_in_it)}"
    assert not missing_in_en, f"keys missing from `en`: {sorted(missing_in_en)}"


def test_no_empty_values():
    for language, entries in dictionaries().items():
        empty = sorted(key for key, value in entries.items() if not value.strip())
        assert not empty, f"empty `{language}` values: {empty}"


def test_placeholders_are_shared_and_never_invented():
    """A language may use fewer placeholders than another, never new ones.

    The caller passes every value either language needs, so a typo such as
    `{decades}` where the caller passes `{decade}` would render literally, which
    is what this catches. `grid.decade` is the case that made the rule: the
    label is built by the app, not by the catalogue.
    """
    en, it = dictionaries()["en"], dictionaries()["it"]
    for key in en:
        if key not in it:
            continue
        en_placeholders = set(re.findall(r"\{(\w+)\}", en[key]))
        it_placeholders = set(re.findall(r"\{(\w+)\}", it[key]))
        declared = en_placeholders | it_placeholders
        assert en_placeholders <= declared and it_placeholders <= declared
        for language, used in (("en", en_placeholders), ("it", it_placeholders)):
            invented = used - declared
            assert not invented, f"{key}: `{language}` invents {sorted(invented)}"


# A dictionary key looks like `area.name`. Matching that shape (rather than only
# `t('…')`) also catches keys held in data, such as the SHORTCUTS table, which
# stores `key: 'help.click'` for the renderer to pass to t().
_KEY_SHAPE = re.compile(r"'([a-z][a-z0-9]*\.[a-zA-Z][A-Za-z0-9]*)'")
# ...but a bare file name has the same shape: `dataPath('config.json')` names an
# artifact, not a string to translate. Keys never carry a file extension.
_FILE_SUFFIX = re.compile(r"\.(?:json|jsonc|js|css|html|md|jpg|jpeg|png|bin|npy)$")


def used_keys():
    """Every key the app asks for: t('…') calls, key literals, data-i18n* markup."""
    keys = set()
    for module in sorted((ROOT / "js").glob("*.js")):
        if module.name == "i18n.js":
            continue
        source = module.read_text(encoding="utf-8")
        keys.update(re.findall(r"\bt\('([\w.]+)'", source))
        keys.update(
            key for key in _KEY_SHAPE.findall(source)
            if not _FILE_SUFFIX.search(key)
        )

    for html_file in HTML_FILES:
        html = html_file.read_text(encoding="utf-8")
        keys.update(re.findall(
            r"data-i18n(?:-title|-aria-label|-placeholder|-html)?=\"([\w.]+)\"", html))
    return keys


def test_every_used_key_exists():
    en = dictionaries()["en"]
    missing = sorted(
        key for key in used_keys()
        if key not in en and f"{key}_one" not in en and f"{key}_other" not in en
    )
    assert not missing, f"keys used in code but not defined: {missing}"


def test_no_orphan_keys():
    """A key nothing asks for is dead copy — usually a string that moved."""
    en = dictionaries()["en"]
    used = used_keys()
    # Plural families are addressed through their base key.
    referenced = set()
    for key in used:
        if key.endswith(("_one", "_other")):
            referenced.add(key)
        else:
            referenced.add(key)
            referenced.update({f"{key}_one", f"{key}_other"})
    orphans = sorted(key for key in en if key not in referenced)
    assert not orphans, f"dictionary keys nobody uses: {orphans}"
