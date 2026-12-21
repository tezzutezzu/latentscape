"""The words the Parallax panel may use.

The vocabulary is derived at bake time rather than hand-written, so a different
archive can get different axes with no code change:

  * optional keyword records (IPTC/XMP: `oil on canvas`, `bronze`,
    `medieval art`), with composite department paths and numeric time markers
    dropped, because an era is a date field, not a direction;
  * the words optional caption records use most, minus prose, using a
    language-level stoplist rather than an archive-specific one.

The default build passes no records, so the vocabulary is the words the presets
spell out. The words a preset formula names are always kept: the browser cannot
evaluate a formula whose word is missing.
"""

import re
from collections import Counter

# A bare year, as an archive files its era in the keyword list ("1800",
# "ca. 1770", "1950s"). Mirrors ERA_TOKEN in js/data.js.
ERA_TOKEN = re.compile(r"^(?:ca\.?\s*)?((?:1[0-9]|20)\d{2})s?$", re.I)
# A period written as words ("19th century", "late 18th century") or as an
# ordinal ("eighteenth"): a date, not a direction.
CENTURY_TERM = re.compile(r"\bcentur(?:y|ies)\b|\b\d+(?:st|nd|rd|th)\b", re.I)
PERIOD_WORDS = frozenset("""
eighteenth fifteenth fourteenth nineteenth seventeenth sixteenth thirteenth
twentieth eleventh twelfth tenth ninth eighth seventh sixth fifth fourth third
second first centuries century decade millennia
""".split())
# Letters, with the apostrophes an English caption uses ("bishop's").
WORD = re.compile(r"[^\W\d_]+(?:['’][^\W\d_]+)*", re.UNICODE)

# Keyword strings that are catalogue bookkeeping rather than concepts.
KEYWORD_JUNK = frozenset({"date unknown", "unknown", "undated", "no date", "n/a"})

# Longer phrases are descriptions, not directions ("polychromed terracotta
# head"), and the dropdown has to stay readable.
MAX_TERM_WORDS = 3

# Function words plus the generic vocabulary of museum prose. Language-level on
# purpose: a word here is noise in any English archive, not just this one.
PROSE_STOP = frozenset("""
about above accessories according acquired across addition admired after again
against all almost along also although among an and another any are area arm
arms around art artist artists arts as associated at attest back based be
became because become been before being below best better between big bodies
body born both bottom but by called can case center central centre century
change collection collections collector collectors considered consisted
consists contained contemporary could created decorative description design
designs developed did different display displays distinguished do does doing
done down during each earlier early edition either elaborate employed enabled
end ends entire even ever every example examples executed expensive extended
families family famous fashionable few figure figures find fine finished first
five form forms found four frequently from front further gallery gift gifts
given gives grand great ground group groups had half hand hands has have
having he head heads her here hers high highly him his hold how however
hundred important in include included includes including influence inspired
instrument instruments intended into is it item items its itself jean john
just keys kind known large larger last late later least left leg legs less lid
life like likely limited long lot low lower made mainly make makes making many
material materials may member members metropolitan middle might model models
more most mostly much museum name narrow near nearly neck need new no nor not
note now number object objects of often on once one only or order original
originally other others otherwise our out over own pair panel panels part
particularly per perhaps period personal piece pieces place played popular
popularity portion possible present prized probably process produced
production provide provides quality range rather really refers respective
respectively right same scale scene scenes season second section see seems
separate series set sets several shape shaped she should shown shows side
sides similar since single six size small smaller so some sometimes son soon
still strong style styles stylistic such surface take taken than that the
their them then there these they thick thin thing things third this those
though three through throughout time times together took top toward tradition
traditional twelve two type types typically under until up upon use used uses
using variety various very vessel vessels was way ways we well were what when
where whether which while who whole why wide will with within without work
works workshop would year years yet
""".split())


def normalise(text):
    """Lower-case, single-spaced: the same key for keywords and captions."""
    return " ".join(str(text).lower().split())


def preset_words(presets):
    """Every word the presets' formulas quote, in the order they appear."""
    words = []
    for axes in (presets or {}).values():
        for formula in axes.values():
            for word in re.findall(r'"([^"]+)"', str(formula)):
                word = normalise(word)
                if word and word not in words:
                    words.append(word)
    return words


def keyword_floor(captions, ratio=0.002):
    """How many records a keyword must appear in before it counts.

    A share of the archive rather than a constant: a folder of sixty
    photographs has no term in twenty of them.
    """
    return max(2, round(len(captions) * ratio))


def keyword_terms(captions, min_df=1):
    """Curated keyword terms, with identifiers and dates taken out.

    A keyword that names a *place in the catalogue's hierarchy* rather than a
    concept is dropped: "Metalwork-Silver" and "French, Paris" are paths, and
    "Medals and Plaquettes" is a department. The leaf concepts they contain
    ("silver", "bronze", "furniture") are filed as keywords of their own, so
    nothing is lost.
    """
    counts = Counter()
    for record in captions:
        seen = set()
        for raw in record.get("keywords") or ():
            term = normalise(raw)
            if not term or len(term.split()) > MAX_TERM_WORDS:
                continue
            if ERA_TOKEN.match(term) or CENTURY_TERM.search(term):
                continue
            if term in KEYWORD_JUNK:
                continue
            if term.isdigit() or "-" in term or "," in term:
                continue
            if " and " in term:
                continue
            seen.add(term)
        counts.update(seen)
    return Counter({term: n for term, n in counts.items() if n >= min_df})


def caption_terms(captions, min_ratio=0.01, max_ratio=0.35, stop=None):
    """Words the captions repeat, with the prose taken out.

    `min_ratio` drops the long tail nobody shares, `max_ratio` drops the
    boilerplate every record carries ("museum", "collection").
    """
    stop = (PROSE_STOP | PERIOD_WORDS) if stop is None else stop
    counts = Counter()
    for record in captions:
        text = normalise(record.get("caption") or "")
        words = {w for w in WORD.findall(text) if len(w) > 2 and w not in stop}
        counts.update(words)
    low = min_ratio * len(captions)
    high = max_ratio * len(captions)
    return Counter({w: n for w, n in counts.items() if low <= n <= high})


def _plural_of(word):
    return f"{word}s"


def _is_plural_form(word):
    return len(word) > 4 and word.endswith("s") and not word.endswith("ss")


def build_vocabulary(captions, presets, size=100, keyword_share=0.55,
                     keyword_min_ratio=0.002, caption_min_ratio=0.01,
                     caption_max_ratio=0.35):
    """The whole vocabulary, in a stable order.

    The keywords fill their share of the budget first — they are the archive's
    own concepts — then the captions fill the rest. A near-duplicate is skipped
    in either direction ("painting" / "paintings"): two words that close
    together buy two dimensions of the baked space and tell the same story.
    """
    words = preset_words(presets)
    seen = set(words)

    def add(term):
        term = normalise(term)
        if not term or term in seen:
            return False
        if term in PROSE_STOP or term in PERIOD_WORDS:
            return False
        if ERA_TOKEN.match(term) or CENTURY_TERM.search(term):
            return False
        if _plural_of(term) in seen:
            return False
        if _is_plural_form(term) and term[:-1] in seen:
            return False
        words.append(term)
        seen.add(term)
        return True

    keywords = keyword_terms(captions, min_df=keyword_floor(captions, keyword_min_ratio))
    # The presets are overhead, not competition: split what is left over.
    keyword_budget = max(0, int((size - len(words)) * keyword_share))
    added = 0
    for term, _ in keywords.most_common():
        if added >= keyword_budget:
            break
        if add(term):
            added += 1

    for term, _ in caption_terms(
        captions, min_ratio=caption_min_ratio, max_ratio=caption_max_ratio
    ).most_common():
        if len(words) >= size:
            break
        add(term)

    return words
