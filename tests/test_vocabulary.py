"""Guard rails for backend/vocabulary.py.

The vocabulary is derived from the archive, so the rules that turn keywords and
captions into words are worth pinning down: they decide what the Parallax
dropdowns can say.
"""

import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "backend"))

from vocabulary import (  # noqa: E402
    PROSE_STOP,
    build_vocabulary,
    caption_terms,
    keyword_terms,
    preset_words,
)

PRESETS = {
    "Test": {
        "x": '"portrait" - "landscape"',
        "y": '"bright" - "dark"',
    },
}


def records(*rows):
    return [{"filename": f"{i}.jpg", "keywords": kws, "caption": caption}
            for i, (kws, caption) in enumerate(rows)]


def test_years_and_department_paths_are_not_keywords():
    terms = keyword_terms(records(
        (["1800", "ca. 1770", "19th century", "late 18th century", "silver",
          "metalwork-silver", "french, paris", "medals and plaquettes",
          "oil on canvas", "medieval art"], "a caption"),
    ))
    assert "silver" in terms
    assert "oil on canvas" in terms          # a phrase, not a path
    assert "medieval art" in terms
    for dropped in ("1800", "ca. 1770", "19th century", "late 18th century",
                    "metalwork-silver", "french, paris", "medals and plaquettes"):
        assert dropped not in terms, dropped


def test_cataloguing_placeholders_are_dropped():
    terms = keyword_terms(records((["date unknown", "unknown", "bronze"], "c")))
    assert list(terms) == ["bronze"]


def test_caption_ratio_bounds_drop_tail_and_boilerplate():
    rows = [([] , "always porcelain") for _ in range(5)]
    rows += [([], "always something") for _ in range(4)]
    rows += [([], "always rare") for _ in range(1)]
    terms = caption_terms(records(*rows), min_ratio=0.4, max_ratio=0.8)
    assert "porcelain" in terms              # 5 of 10
    assert "always" not in terms             # 10 of 10: boilerplate
    assert "rare" not in terms               # 1 of 10: the tail


def test_prose_stop_is_language_level():
    # The filter is about English prose, not about one archive: the generic
    # nouns every wall text repeats are in it.
    assert {"time", "work", "small", "important"} <= PROSE_STOP


def test_preset_words_always_survive():
    captions = records((["bronze"], "bronze sculpture"))
    words = build_vocabulary(captions, PRESETS)
    assert {"portrait", "landscape", "bright", "dark"} <= set(words)


def test_size_is_respected_and_near_duplicates_collapse():
    keywords = [[f"concept{i}"] for i in range(40)]
    keywords += [["silver"], ["silvers"]]     # not a plural pair, both kept
    keywords += [["painting"], ["paintings"]]
    captions = records(*[(kws, "nothing here") for kws in keywords])
    words = build_vocabulary(captions, PRESETS, size=20)
    assert len(words) <= 20
    assert not ({"painting", "paintings"} <= set(words))


def test_keywords_come_before_caption_words():
    captions = records(
        (["bronze"], "porcelain porcelain porcelain"),
        (["bronze"], "porcelain porcelain porcelain"),
        (["bronze"], "porcelain porcelain porcelain"),
        (["bronze"], "porcelain porcelain porcelain"),
    )
    words = build_vocabulary(captions, PRESETS, size=8, keyword_share=0.5,
                             keyword_min_ratio=0.1, caption_max_ratio=1.0)
    assert "bronze" in words
    assert words.index("bronze") < words.index("porcelain")


def test_preset_words_are_read_from_the_formulas():
    assert preset_words(PRESETS) == ["portrait", "landscape", "bright", "dark"]
    assert preset_words({}) == []


def test_no_vocabulary_without_any_source():
    # An archive with neither keywords nor captions still gets working axes.
    assert set(build_vocabulary([], PRESETS)) == set(preset_words(PRESETS))
