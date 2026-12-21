"""
Extract factual metadata from image files.

Everything here is *measured or read* from the file: EXIF tags the camera or
authoring tool actually wrote, IPTC/XMP descriptive records a person or a
cataloguing tool wrote, pixel dimensions, a content hash, and filesystem
stats.

Nothing is inferred: descriptions come from what the file itself carries.

Embedded metadata is read from `images_original/` (see `_pixel_source`): the
`images/` copies are downscaled thumbnails, and the tooling that produced them
stripped every metadata segment, so reading them yields empty records.
"""

from pathlib import Path
from PIL import Image
from PIL.ExifTags import TAGS
from PIL import IptcImagePlugin
import hashlib
from typing import Dict, Any, List, Optional, Union
from xml.etree import ElementTree
import os
from datetime import datetime


# IPTC IIM datasets worth surfacing, by (record, dataset). Record 2 is the
# application record that carries all the descriptive fields.
IPTC_FIELDS = {
    (2, 5): "object_name",
    (2, 10): "urgency",
    (2, 15): "category",
    (2, 20): "supplemental_categories",
    (2, 25): "keywords",
    (2, 40): "special_instructions",
    (2, 55): "date_created",
    (2, 60): "time_created",
    (2, 62): "digital_creation_date",
    (2, 63): "digital_creation_time",
    (2, 80): "creator",
    (2, 85): "creator_title",
    (2, 90): "city",
    (2, 92): "sub_location",
    (2, 95): "province",
    (2, 100): "country_code",
    (2, 101): "country",
    (2, 105): "headline",
    (2, 110): "credit",
    (2, 115): "source",
    (2, 116): "copyright",
    (2, 120): "caption",
    (2, 122): "writer",
}

# Datasets that legitimately repeat per image, so they stay lists.
IPTC_REPEATABLE = {(2, 20), (2, 25)}

# (2, 0) is the IIM version marker and (1, 90) is the "Coded Character Set"
# record — an ESC sequence announcing UTF-8, not content. Neither is text.
_IPTC_SKIP = {(2, 0), (1, 90)}

XMP_NS = {
    "dc": "http://purl.org/dc/elements/1.1/",
    "photoshop": "http://ns.adobe.com/photoshop/1.0/",
    "Iptc4xmpCore": "http://iptc.org/std/Iptc4xmpCore/1.0/xmlns/",
    "xmp": "http://ns.adobe.com/xap/1.0/",
    "rdf": "http://www.w3.org/1999/02/22-rdf-syntax-ns#",
}

# XMP properties that carry the same information as `IPTC_FIELDS`, so an
# archive written by Lightroom/Bridge (which may write XMP only) is not lost.
XMP_DC_ALT = {"title": "title", "description": "description", "rights": "copyright"}
XMP_DC_BAG = {"subject": "keywords"}
XMP_DC_SEQ = {"creator": "creator", "contributor": "contributor"}
XMP_PHOTOSHOP_SIMPLE = {
    "Headline": "headline",
    "Credit": "credit",
    "Source": "source",
    "City": "city",
    "State": "province",
    "Country": "country",
    "CaptionWriter": "writer",
    "DateCreated": "date_created",
    "Category": "category",
    "Urgency": "urgency",
    "AuthorsPosition": "creator_title",
}
XMP_IPTC_CORE_SIMPLE = {
    "Location": "sub_location",
    "CountryCode": "country_code",
}
XMP_XMP_SIMPLE = {
    "CreatorTool": "creator_tool",
    "CreateDate": "create_date",
    "Rating": "rating",
    "Label": "label",
}


class MetadataExtractor:
    """Extract and organize image metadata"""

    IMAGE_SUFFIXES = (".jpg", ".jpeg", ".png", ".webp")

    def __init__(self, original_folder: Optional[str] = "images_original"):
        # `images/` may hold downscaled squares; the untouched originals are the
        # only place with the true dimensions. None disables the lookup.
        self.original_folder = Path(original_folder) if original_folder else None
        self._originals = None

    def _original_index(self) -> dict[str, Path]:
        """Originals by stem, so `shot.jpg` finds `shot.png` too."""
        if self._originals is None:
            self._originals = {}
            if self.original_folder and self.original_folder.is_dir():
                for path in self.original_folder.iterdir():
                    if path.is_file() and path.suffix.lower() in self.IMAGE_SUFFIXES:
                        self._originals.setdefault(path.stem, path)
        return self._originals

    def _pixel_source(self, image_path: str) -> str:
        """The file to measure: the original when one exists, else the given path."""
        if not self.original_folder:
            return image_path
        candidate = self.original_folder / Path(image_path).name
        if candidate.exists():
            return str(candidate)
        return str(self._original_index().get(Path(image_path).stem, image_path))

    @classmethod
    def _json_safe(cls, value: Any) -> Any:
        """Coerce an EXIF value into something `json.dump` accepts.

        EXIF carries rationals (XResolution, exposure time), byte blobs and
        nested IFD dictionaries; none of those serialise as-is.
        """
        from PIL.TiffImagePlugin import IFDRational

        if isinstance(value, (str, int, float, bool)) or value is None:
            return value
        if isinstance(value, IFDRational):
            # Zero denominators give an infinite float, which JSON cannot hold.
            as_float = float(value)
            return as_float if as_float == as_float and abs(as_float) != float("inf") else str(value)
        if isinstance(value, bytes):
            return value.decode("utf-8", errors="ignore")
        if isinstance(value, dict):
            return {str(k): cls._json_safe(v) for k, v in value.items()}
        if isinstance(value, (list, tuple)):
            return [cls._json_safe(v) for v in value]
        return str(value)

    def extract_exif(self, image_path: str) -> Dict[str, Any]:
        """Extract EXIF metadata from image"""
        try:
            with Image.open(self._pixel_source(image_path)) as image:
                exifdata = image.getexif()

                metadata = {}
                for tag_id, value in exifdata.items():
                    tag = TAGS.get(tag_id, tag_id)
                    metadata[tag] = self._json_safe(value)

                return metadata
        except Exception:
            return {}

    @staticmethod
    def _decode_iim(raw: Union[bytes, List[bytes], str]) -> List[str]:
        """Decode an IPTC IIM value into its (possibly repeated) text values.

        The IIM spec says ISO-8859-1, but Photoshop and most modern tools write
        UTF-8, so try that first and fall back rather than mangling accents.
        """
        if isinstance(raw, str):
            values = [raw]
        elif isinstance(raw, list):
            values = raw
        else:
            values = [raw]
        decoded = []
        for item in values:
            if item is None:
                # An empty dataset: present in the record, but carrying no text.
                continue
            if isinstance(item, str):
                text = item
            else:
                try:
                    text = item.decode("utf-8")
                except UnicodeDecodeError:
                    text = item.decode("latin-1")
            text = text.replace("\x00", "").strip()
            if text:
                decoded.append(text)
        return decoded

    def extract_iptc(self, image_path: str) -> Dict[str, Any]:
        """Extract IPTC IIM records (titles, captions, keywords, credit, place).

        Read from the Photoshop APP13 resource block for JPEGs; Pillow also
        handles the TIFF-based carriers. Returns `{}` when the file carries no
        IPTC, which is the common case for camera JPEGs that were never
        catalogued.
        """
        try:
            with Image.open(self._pixel_source(image_path)) as image:
                info = IptcImagePlugin.getiptcinfo(image)
        except Exception:
            return {}

        if not info:
            return {}

        fields: Dict[str, Any] = {}
        unmapped: Dict[str, Any] = {}

        for (record, dataset), raw in info.items():
            if (record, dataset) in _IPTC_SKIP:
                continue
            values = self._decode_iim(raw)
            if not values:
                continue

            key = IPTC_FIELDS.get((record, dataset))
            if key is None:
                unmapped[f"{record}:{dataset}"] = values if len(values) > 1 else values[0]
                continue

            if (record, dataset) in IPTC_REPEATABLE:
                fields[key] = values
            else:
                # A non-repeatable dataset that somehow repeats keeps its last
                # value, which is what Photoshop itself shows.
                fields[key] = values[-1]

        if unmapped:
            fields["unmapped"] = unmapped
        return fields

    @staticmethod
    def _xmp_lang_text(node) -> Optional[str]:
        """Text of an rdf:Alt container, preferring the x-default entry."""
        items = node.findall(".//rdf:li", XMP_NS)
        if not items:
            return node.text.strip() if node.text else None
        for item in items:
            if item.get("{http://www.w3.org/XML/1998/namespace}lang") == "x-default":
                if item.text and item.text.strip():
                    return item.text.strip()
        for item in items:
            if item.text and item.text.strip():
                return item.text.strip()
        return None

    @classmethod
    def _xmp_list(cls, node) -> List[str]:
        return [i.text.strip() for i in node.findall(".//rdf:li", XMP_NS)
                if i.text and i.text.strip()]

    def extract_xmp(self, image_path: str) -> Dict[str, Any]:
        """Extract IPTC Core / Dublin Core fields from an embedded XMP packet.

        This is the same information as IPTC IIM in its modern carrier, and is
        often the *only* copy — Lightroom and Bridge write XMP by default and
        IPTC IIM only if you ask them to.
        """
        try:
            with Image.open(self._pixel_source(image_path)) as image:
                packet = image.info.get("xmp")
        except Exception:
            return {}

        if not packet:
            return {}
        if isinstance(packet, str):
            packet = packet.encode("utf-8")

        # XMP never contains a DTD. Refusing one blocks the entity-expansion
        # (billion laughs) class of attack before ElementTree sees the packet.
        # Scanned across the whole packet rather than a prefix so there is no
        # offset past which a DTD could hide.
        upper = packet.upper()
        if b"<!DOCTYPE" in upper or b"<!ENTITY" in upper:
            return {}

        try:
            root = ElementTree.fromstring(packet)
        except ElementTree.ParseError:
            return {}

        fields: Dict[str, Any] = {}
        for description in root.iter(f"{{{XMP_NS['rdf']}}}Description"):
            for child in description:
                tag = child.tag
                if not isinstance(tag, str) or "}" not in tag:
                    continue
                namespace, name = tag[1:].split("}", 1)

                if namespace == XMP_NS["dc"]:
                    if name in XMP_DC_ALT:
                        text = self._xmp_lang_text(child)
                        if text:
                            fields[XMP_DC_ALT[name]] = text
                    elif name in XMP_DC_BAG:
                        values = self._xmp_list(child)
                        if values:
                            fields[XMP_DC_BAG[name]] = values
                    elif name in XMP_DC_SEQ:
                        values = self._xmp_list(child)
                        if values:
                            key = XMP_DC_SEQ[name]
                            fields[key] = values if key == "contributor" else values[0]
                elif namespace == XMP_NS["photoshop"]:
                    key = XMP_PHOTOSHOP_SIMPLE.get(name)
                    if key and child.text and child.text.strip():
                        fields[key] = child.text.strip()
                elif namespace == XMP_NS["Iptc4xmpCore"]:
                    key = XMP_IPTC_CORE_SIMPLE.get(name)
                    if key and child.text and child.text.strip():
                        fields[key] = child.text.strip()
                elif namespace == XMP_NS["xmp"]:
                    key = XMP_XMP_SIMPLE.get(name)
                    if key and child.text and child.text.strip():
                        fields[key] = child.text.strip()

        return fields

    def compute_image_hash(self, image_path: str) -> str:
        """Compute MD5 hash of image"""
        with open(image_path, 'rb') as f:
            return hashlib.md5(f.read()).hexdigest()

    def get_image_dimensions(self, image_path: str) -> Dict[str, int]:
        """Get image dimensions"""
        try:
            with Image.open(image_path) as img:
                return {
                    'width': img.width,
                    'height': img.height,
                    'aspect_ratio': img.width / img.height if img.height > 0 else 0
                }
        except:
            return {'width': 0, 'height': 0, 'aspect_ratio': 0}

    def extract_file_stats(self, image_path: str) -> Dict[str, Any]:
        """Extract file system stats"""
        stat = os.stat(image_path)
        return {
            'file_size_bytes': stat.st_size,
            'file_size_mb': stat.st_size / (1024 * 1024),
            'created': datetime.fromtimestamp(stat.st_ctime).isoformat(),
            'modified': datetime.fromtimestamp(stat.st_mtime).isoformat(),
            'accessed': datetime.fromtimestamp(stat.st_atime).isoformat()
        }

    def extract_all_metadata(self, image_path: str) -> Dict[str, Any]:
        """Extract all available metadata"""
        fname = Path(image_path).name
        metadata = {
            'filename': fname,
            'filepath': str(image_path),
            'hash': self.compute_image_hash(image_path),
        }

        # EXIF data
        exif = self.extract_exif(image_path)
        if exif:
            metadata['exif'] = exif

        # IPTC IIM and XMP. Both describe the image in words a person or a
        # cataloguing tool wrote.
        iptc = self.extract_iptc(image_path)
        if iptc:
            metadata['iptc'] = iptc
        xmp = self.extract_xmp(image_path)
        if xmp:
            metadata['xmp'] = xmp

        # Image dimensions, measured on the source pixels rather than on a
        # possibly-square thumbnail.
        dimensions = self.get_image_dimensions(self._pixel_source(image_path))
        metadata['dimensions'] = dimensions

        # File stats
        file_stats = self.extract_file_stats(image_path)
        metadata['file_stats'] = file_stats

        # File extension
        metadata['extension'] = Path(image_path).suffix.lower()

        return metadata

# Fields a person or a cataloguing tool wrote, in the order they read best.
# Copyright and special instructions are deliberately absent: the first is
# mostly boilerplate and the second is internal workflow notes, so neither
# helps someone searching for what a picture shows.
AUTHORED_TEXT_FIELDS = (
    "title", "object_name", "headline", "description", "caption",
    "keywords", "creator", "credit", "source",
    "city", "sub_location", "province", "country", "country_code",
    "category", "supplemental_categories",
)


def authored_text(metadata: Dict[str, Any]) -> str:
    """Join the IPTC/XMP text of one catalog record into a single string.

    Both carriers are merged because archives are inconsistent about which one
    they use, and an image can legitimately carry one but not the other.
    """
    parts: List[str] = []
    for carrier in ("iptc", "xmp"):
        block = metadata.get(carrier) or {}
        for field in AUTHORED_TEXT_FIELDS:
            value = block.get(field)
            if not value:
                continue
            if isinstance(value, list):
                parts.extend(str(v) for v in value)
            else:
                parts.append(str(value))
    return " ".join(parts)
