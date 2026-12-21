"""Embedded metadata extraction: IPTC IIM and XMP.

There is no exiftool in the toolchain, so the fixtures are built by hand: a
genuine Photoshop APP13 image-resource block carrying IPTC IIM datasets, and a
genuine APP1 XMP packet. Both are the exact bytes a real editor writes, so this
exercises the same parser path a real archive does.

Every extraction is also checked against `images_original/`, because the
`images/` thumbnails are stripped of metadata and reading them yields nothing.
"""

import struct
import sys
from pathlib import Path

import pytest
from PIL import Image

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "backend"))

from metadata import MetadataExtractor, authored_text  # noqa: E402


def _iim(datasets):
    """Encode (record, dataset) -> value(s) pairs as IPTC IIM bytes."""
    out = b""
    for (record, dataset), values in datasets:
        if isinstance(values, str):
            values = [values]
        for value in values:
            data = value.encode("utf-8")
            out += b"\x1c" + bytes([record, dataset]) + struct.pack(">H", len(data)) + data
    return out


def _app13(iim_bytes):
    """Wrap IIM bytes in the Photoshop 3.0 APP13 resource block."""
    block = b"8BIM" + struct.pack(">H", 0x0404) + b"\x00\x00"
    block += struct.pack(">I", len(iim_bytes)) + iim_bytes
    if len(iim_bytes) % 2:
        block += b"\x00"
    payload = b"Photoshop 3.0\x00" + block
    return b"\xff\xed" + struct.pack(">H", len(payload) + 2) + payload


XMP_PACKET = b"""<?xpacket begin="\xef\xbb\xbf" id="W5M0MpCehiHzreSzNTczkc9d"?>
<x:xmpmeta xmlns:x="adobe:ns:meta/">
 <rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">
  <rdf:Description rdf:about=""
    xmlns:dc="http://purl.org/dc/elements/1.1/"
    xmlns:photoshop="http://ns.adobe.com/photoshop/1.0/"
    xmlns:Iptc4xmpCore="http://iptc.org/std/Iptc4xmpCore/1.0/xmlns/"
    xmlns:xmp="http://ns.adobe.com/xap/1.0/">
   <dc:title><rdf:Alt><rdf:li xml:lang="x-default">Cafe terrace</rdf:li></rdf:Alt></dc:title>
   <dc:description><rdf:Alt><rdf:li xml:lang="x-default">Warm evening on the terrace.</rdf:li></rdf:Alt></dc:description>
   <dc:subject><rdf:Bag><rdf:li>cafe</rdf:li><rdf:li>night</rdf:li></rdf:Bag></dc:subject>
   <dc:creator><rdf:Seq><rdf:li>Example Creator</rdf:li></rdf:Seq></dc:creator>
   <dc:rights><rdf:Alt><rdf:li xml:lang="x-default">(c) 2026 Example</rdf:li></rdf:Alt></dc:rights>
   <photoshop:Headline>Terrace</photoshop:Headline>
   <photoshop:Credit>Example Archive</photoshop:Credit>
   <photoshop:City>Amsterdam</photoshop:City>
   <Iptc4xmpCore:CountryCode>NLD</Iptc4xmpCore:CountryCode>
   <xmp:CreatorTool>Adobe Lightroom</xmp:CreatorTool>
  </rdf:Description>
 </rdf:RDF>
</x:xmpmeta>
<?xpacket end="w"?>"""


def _app1_xmp(packet):
    payload = b"http://ns.adobe.com/xap/1.0/\x00" + packet
    return b"\xff\xe1" + struct.pack(">H", len(payload) + 2) + payload


def _splice_jpeg(path, *segments):
    """Insert metadata segments straight after the SOI marker."""
    raw = path.read_bytes()
    assert raw[:2] == b"\xff\xd8"
    path.write_bytes(raw[:2] + b"".join(segments) + raw[2:])


IPTC_DATASETS = [
    ((2, 5), "Cafe terrace at night"),
    ((2, 120), "A warm evening on the terrace, painted from life."),
    ((2, 25), ["cafe", "night", "terrace"]),
    ((2, 80), "Example Creator"),
    ((2, 90), "Amsterdam"),
    ((2, 101), "Netherlands"),
    ((2, 116), "(c) 2026 Example Archive"),
    ((2, 105), ""),  # an empty dataset is present but carries no text
]


@pytest.fixture
def tagged(tmp_path):
    """A catalog layout: stripped thumbnail in images/, tagged file in originals."""
    (tmp_path / "images").mkdir()
    (tmp_path / "images_original").mkdir()

    source = tmp_path / "images_original" / "shot.jpg"
    Image.new("RGB", (64, 48), (200, 50, 50)).save(source, quality=95)
    _splice_jpeg(source, _app13(_iim(IPTC_DATASETS)), _app1_xmp(XMP_PACKET))

    # What an import pipeline's square thumbnail looks like: no metadata at all.
    Image.new("RGB", (256, 256), (200, 50, 50)).save(tmp_path / "images" / "shot.jpg")

    plain = tmp_path / "images_original" / "plain.jpg"
    Image.new("RGB", (64, 48), (10, 10, 10)).save(plain, quality=95)

    return tmp_path


def _extractor(work):
    return MetadataExtractor(original_folder=str(work / "images_original"))


def test_iptc_fields_are_mapped_by_name(tagged):
    iptc = _extractor(tagged).extract_iptc(tagged / "images" / "shot.jpg")
    assert iptc["object_name"] == "Cafe terrace at night"
    assert iptc["caption"] == "A warm evening on the terrace, painted from life."
    assert iptc["keywords"] == ["cafe", "night", "terrace"]
    assert iptc["creator"] == "Example Creator"
    assert iptc["city"] == "Amsterdam"
    assert iptc["country"] == "Netherlands"
    assert iptc["copyright"] == "(c) 2026 Example Archive"
    assert "headline" not in iptc


def test_xmp_iptc_core_fields_are_mapped(tagged):
    xmp = _extractor(tagged).extract_xmp(tagged / "images" / "shot.jpg")
    assert xmp["title"] == "Cafe terrace"
    assert xmp["description"] == "Warm evening on the terrace."
    assert xmp["keywords"] == ["cafe", "night"]
    assert xmp["creator"] == "Example Creator"
    assert xmp["credit"] == "Example Archive"
    assert xmp["country_code"] == "NLD"
    assert xmp["creator_tool"] == "Adobe Lightroom"


def test_metadata_is_read_from_the_original_not_the_thumbnail(tagged):
    """The thumbnail carries no metadata segments; only the original does."""
    extractor = _extractor(tagged)
    thumbnail = tagged / "images" / "shot.jpg"

    with Image.open(thumbnail) as im:
        assert "photoshop" not in im.info and "xmp" not in im.info

    assert extractor.extract_iptc(thumbnail)
    assert extractor.extract_xmp(thumbnail)

    # Without the originals folder there is nothing to find.
    assert MetadataExtractor(original_folder=None).extract_iptc(thumbnail) == {}


def test_original_is_found_when_the_extension_differs(tagged):
    """Thumbnails are .jpg even when the original was .png."""
    original = tagged / "images_original" / "shot.jpg"
    original.rename(original.with_suffix(".png"))

    extractor = _extractor(tagged)
    assert extractor.extract_iptc(tagged / "images" / "shot.jpg")["caption"]


def test_extract_all_metadata_includes_both_carriers(tagged):
    record = _extractor(tagged).extract_all_metadata(tagged / "images" / "shot.jpg")
    assert record["iptc"]["object_name"] == "Cafe terrace at night"
    assert record["xmp"]["title"] == "Cafe terrace"
    assert record["dimensions"]["width"] == 64


def test_untagged_image_yields_no_metadata_keys(tagged):
    record = _extractor(tagged).extract_all_metadata(tagged / "images_original" / "plain.jpg")
    assert "iptc" not in record
    assert "xmp" not in record


def test_authored_text_feeds_search(tagged):
    record = _extractor(tagged).extract_all_metadata(tagged / "images" / "shot.jpg")
    text = authored_text(record)
    for expected in ("Cafe terrace at night", "Amsterdam", "Netherlands", "Example Creator"):
        assert expected in text
    # Boilerplate and workflow notes stay out of the searchable text.
    assert "(c) 2026" not in text


def test_xmp_with_a_doctype_is_rejected(tagged):
    """Legitimate XMP has no DTD; accepting one would allow entity expansion."""
    bomb = b"""<?xpacket begin="" ?><r><![CDATA[]]></r>"""
    payload = (
        b'<?xml version="1.0"?>'
        b'<!DOCTYPE r [<!ENTITY a "aaaaaaaaaa"><!ENTITY b "&a;&a;&a;&a;&a;&a;&a;&a;&a;&a;">]>'
        b'<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF '
        b'xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">'
        b'<rdf:Description xmlns:dc="http://purl.org/dc/elements/1.1/">'
        b"<dc:title>&b;</dc:title></rdf:Description></rdf:RDF></x:xmpmeta>"
    )
    del bomb
    target = tagged / "images_original" / "bomb.jpg"
    Image.new("RGB", (32, 32), (0, 0, 0)).save(target, quality=90)
    _splice_jpeg(target, _app1_xmp(payload))

    assert _extractor(tagged).extract_xmp(target) == {}


def test_malformed_iptc_does_not_raise(tagged):
    broken = tagged / "images_original" / "broken.jpg"
    Image.new("RGB", (32, 32), (0, 0, 0)).save(broken, quality=90)
    _splice_jpeg(broken, b"\xff\xed\x00\x08Photoshop 3.0\x00")
    assert _extractor(tagged).extract_iptc(broken) == {}
