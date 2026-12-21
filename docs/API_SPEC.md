# API Contracts & Schemas

Reference for the FastAPI backend (`backend/server.py`) and the JSON data
files the frontend consumes. Commands assume the project venv (`.venv/`).
Architecture and pipeline context: [`docs/ARCHITECTURE.md`](ARCHITECTURE.md),
[`docs/PIPELINE.md`](PIPELINE.md), [`docs/FRONTEND.md`](FRONTEND.md).

Base URL: `http://localhost:8000` (dev: `python -m uvicorn backend.server:app --reload`).

## Static layout

The app is static files. Everything that belongs to an archive is served under
the set's prefix, and the viewer's `?set=<slug>` (`js/sets.js`) decides which
one it reads — the same page renders any archive:

| URL | Contents |
|---|---|
| `/sets/<set>/output/…` | catalog, Parallax artifacts, optional caption/search sidecars |
| `/sets/<set>/atlases/…` | `metadata.json` + `atlas_*.jpg` |
| `/sets/<set>/images/…`, `/sets/<set>/images_original/…` | thumbnails, full-size copies |
| `/css`, `/js` | the app itself, shared by every set |

`output/` and `atlases/` are mounted no-cache; the per-image files use the
default caching. The JSON API below always describes the **default** set
(`DEFAULT_SET` in `backend/sets.py`).

---

## REST endpoints

### `GET /`
Serves `index.html` (the SPA bootstrap).

### `GET /api/status`
Service liveness + current state.

```jsonc
{
  "service": "latentscape",
  "status": {
    "images": 2000,               // number of images with embeddings
    "embeddings_ready": true,  // clip/dino matrix loaded
    "clip_dim": 512,
    "dino_dim": 768,
    "filenames": ["example_0001.jpg", "..."]
  }
}
```

### `GET /api/embeddings`
Ensures CLIP + DINOv2 embeddings exist for all images (computed **once**,
cached to `sets/<set>/output/embeddings_cache/*.npy`, never redone). Returns the
same `status` object as `/api/status` once ready.

**Errors**
- `404` — no images found in the default set's `images/`.
- `500` — no valid embeddings could be produced.

### Parallax artifacts (static, no endpoint)

Parallax is a **plane**: a map is a pair of axis formulas (X and Y), and the
viewer draws it in 2D. `GET /api/parallax` and `GET /api/vocabulary` no longer
exist; `backend/prebake_parallax.py` bakes four files:

| Path | Format | Contents |
|---|---|---|
| `sets/<set>/output/parallax.json` | JSON | `version` (2), `count`, `dims`, `words`, `presets`, `layouts`, `distortions`, `scale` |
| `sets/<set>/output/parallax_words.bin` | little-endian `float32`, `words × dims` | the vocabulary in the same basis as the rows |
| `sets/<set>/output/parallax_dots.bin` | little-endian `int16`, `count × dims` | every image in the word space; multiply by `scale` to recover it |
| `sets/<set>/output/parallax_2d.bin` | little-endian `float32`, `layouts × count × 2` | each preset's finished layout, x/y interlaced |

A set built before Parallax existed (or never baked) has no such files, and the
viewer shows the bake's error instead of entering the panel.

```jsonc
{
  "version": 2,
  "count": 10000,                              // rows the viewer shows
  "dims": 100,                                 // rank of the vocabulary
  "words": ["abstract", "animal", "..."],      // the only words a formula may use
  "presets": {
    "Portrait vs Landscape": {
      "x": "\"portrait\" - \"landscape\"",
      "y": "\"bright\" - \"dark\""
    }
  },
  "layouts": ["Portrait vs Landscape", "..."], // block order in parallax_2d.bin
  "distortions": { "Portrait vs Landscape": 0.261 },
  "scale": 8.70471921046543e-06                // the int16 rows were divided by this
}
```

`dims` is the rank of the vocabulary matrix: the words are expressed in an
orthonormal basis of their own span, so `dot(word, word)` and Gram-Schmidt are
plain Euclidean operations. Projecting an image is `row · axis`, where the axis
is a signed sum of vocabulary rows.

**Rows are the viewer's rows, in order.** The bake walks `atlases/metadata.json`
and drops repeated content hashes exactly as `js/data.js` does, so row *i* of
`parallax_dots.bin` is `catalogData[i]` — no filename table ships. A stale bake
therefore shows up as a row-count mismatch, which the client refuses.

A preset's layout is the projection z-scored to spread 60, softened (`asinh`,
knee 25) and overlap-relaxed to a 4-unit centre distance — all at bake time,
which is why switching presets is a lookup. A custom formula runs the same three
steps in the browser (`js/parallax-layout.js`), off the main thread.

### Static mounts
The app mounts `/css` and `/js`, plus, per existing set, `/sets/<set>/output`,
`/sets/<set>/atlases`, `/sets/<set>/images` and `/sets/<set>/images_original`.
CORS is wide open (`allow_origins=["*"]`), so artifacts can also be served by a
separate static host.

`/`, `/css`, `/js` and each set's `/sets/<set>/output` and
`/sets/<set>/atlases` send `Cache-Control: no-cache`
(`NoCacheStaticFiles`): without it browsers apply heuristic freshness to ES
modules and can keep running a stale module next to a fresh one after an edit,
and a repack can leave an old atlas sheet next to new UV metadata. Revalidation
still returns `304` on an unchanged file. `/images` and `/images_original` keep
the default caching. A production deploy could serve content-hashed atlas names
with immutable caching instead.

`GET /sets/<set>/config.json` is the one per-set file served by hand rather than
by a directory mount: mounting `sets/<set>/` whole would also publish
`output/embeddings_cache`. It is `no-cache`, `404` when the set ships none, and
the name is validated with `sets.is_valid_name` before it reaches the
filesystem.

---

## Trails (local)

Trails are the visitor's own sequences of images. They live in this browser's
`localStorage` under `landscape-trails-v1`; nothing is uploaded.

| Piece | Role |
|---|---|
| `js/trail-store.js` | The only file that touches storage. Owns the payload, `uid` identity, per-set counters and tombstones. |
| `js/trails.js` | Builds the panel and the 3D `Line2` strokes; never talks to storage. |

### Payload

```jsonc
{
  "trailCounter": 3,                     // legacy payloads only, read once
  "trailCounters": { "default": 3 },     // per-set counter, device-local
  "trails": [
    {
      "uid": "1b0e…",                    // stable for the trail's life
      "set": "default",                  // the archive it belongs to
      "name": "Trail 3",
      "description": "",
      "color": 336699,
      "filenames": ["a.jpg", "b.jpg"],   // steps by filename
      "createdAt": 1700000000000,
      "updatedAt": 1700000000000,
      "deletedAt": null                  // a tombstone, not a hole
    }
  ]
}
```

Steps are filenames because catalog ids are array indices and change on every
rebuild. A deletion is a tombstone so an older tab cannot silently resurrect the
trail; tombstones are dropped after 30 days.

---

## Data file schemas

### `sets/<set>/output/landscape_catalog_3d.json`
Produced by `backend/main.py`. **Array** of per-image records. `url` is relative
to the set root, the same string for every set:

```jsonc
[
  {
    "id": 0,
    "url": "images/example_0001.jpg",
    "filename": "example_0001.jpg",
    "dominantColor": { "r": 76, "g": 69, "b": 59, "hex": "#4c453b" },
    "metadata": {
      "filename": "example_0001.jpg",
      "hash": "3788542bb2b8c16ad14c17c2dac452a6",
      // Measured on images_original/ when present, so these are the source
      // dimensions and the source aspect, not the thumbnail's.
      "dimensions": { "width": 1500, "height": 1046, "aspect_ratio": 1.434 },
      "file_stats": { "file_size_bytes": 20788, "file_size_mb": 0.019, "created": "ISO", "modified": "ISO", "accessed": "ISO" },
      "exif": { "Artist": "Example Archive", "XResolution": 300.0 },
      // Present only when the file carries the record.
      "iptc": {
        "keywords": ["1940", "Family Portraits"],
        "creator": "Example Archive",
        "city": "Sample City", "province": "Sample Region", "country": "Sample Country",
        "caption": "Example Archive",
        "date_created": "20260319",
        "unmapped": { "2:103": "job-4471" }   // datasets outside the known map
      },
      "xmp": {
        "creator": "Example Archive",
        "description": "Example Archive",
        "keywords": ["1940", "Family Portraits"]
      }
    },
    "search_text": "example_0001",
    "search_tokens": ["example_0001"],
    "umapPos3D":      { "x": 33.25,  "y": -61.36, "z": -28.47 },  // CLIP UMAP, 3D
    "dinoUmapPos3D":  { "x": -47.22, "y": 95.25,  "z": 93.51 },   // DINO UMAP, 3D
    "colorPos3D":     { "x": -0.74,  "y": -0.97,  "z": -1.05 },   // avg RGB, z-scored ×2

    // Separate 2-component UMAP fits of the same embeddings, used by the 2D
    // view. The two UMAP axes land on Three.js (x, z) with y pinned to 0, so
    // the 2D view is a horizontal plane and toggle to 3D keeps the azimuth.
    // Each is relaxed independently of its 3D counterpart.
    "umapPos2D":      { "x": 12.04,  "y": 0, "z": -8.31 },
    "dinoUmapPos2D":  { "x": -20.77, "y": 0, "z": 15.62 },
    "colorPos2D":     { "x": 0.31,   "y": 0, "z": -0.44 }
  }
]
```

### IPTC and XMP

`metadata.iptc` holds the IPTC IIM datasets written into the JPEG's Photoshop
APP13 block, renamed to readable keys (`object_name`, `headline`, `caption`,
`keywords`, `creator`, `credit`, `source`, `copyright`, `city`, `province`,
`country`, `date_created`, …). Multi-valued datasets (`keywords`,
`supplemental_categories`) are arrays; every other field is a string. Any
dataset outside that map is preserved verbatim under `unmapped` keyed
`"record:dataset"`, so nothing the file declares is lost.

`metadata.xmp` holds the same IPTC Core / Dublin Core properties from the
embedded XMP packet (`dc:title`, `dc:description`, `dc:subject`, `dc:creator`,
`dc:rights`, `photoshop:*`, `Iptc4xmpCore:*`). Archives written by Lightroom or
Bridge often carry XMP only, so both are read and merged when present. XMP
packets containing a DTD are rejected.

Both blocks are **omitted entirely** when the file carries no such record, so an
untagged archive produces exactly the previous catalog shape.

> **Note:** older catalogs may also carry `cluster`, `tsnePos3D`,
> `dinoTsnePos3D`, and `thumbnail` (base64 data URI). The current producer
> does not write these; the frontend tolerates their absence.

### `output/captions.json` (optional)
Not produced by the default build. If a deployment adds one (from an external
captioner), the viewer merges it by filename. **Array** keyed by `id`:

```jsonc
[
  {
    "id": 0,
    "filename": "example_0001.jpg",
    "caption": "there is a man with long blue hair wearing a red tie and a white shirt",
    "alt_captions": ["...", "..."],
    "keywords": ["man", "long", "blue", "hair", "..."],
    "tags": ["portrait", "photograph", "dark", "vintage", "colorful"],
    "caption_confidence": 0.319
  }
]
```

`alt_captions`, `tags` and `caption_confidence` are optional. The viewer
tolerates any missing field.

### `output/search_index.json` (optional)
An optional sidecar with richer search terms, keyed by `id`:

```jsonc
[
  {
    "id": 0,
    "filename": "example_0001.jpg",
    "caption": "...",
    "keywords": ["..."],
    "tags": ["..."],
    "search_text": "example_0001 there is a man ...",
    "search_tokens": ["is", "photo", "tie", "..."]
  }
]
```

### `atlases/metadata.json`
Written by `pack.py`. `gridDim` = tiles per atlas row (`atlasSize / tileSize =
4096 / 256 = 16`); `items` give each image's sheet + UV offset (WebGL
bottom-left origin) + source aspect ratio:

```jsonc
{
  "gridDim": 16,
  "atlasSize": 4096,
  "tileSize": 256,
  "items": [
    { "id": 0, "filename": "painting_00035.jpg", "atlasIndex": 0,
      "uvOffset": [0.0, 0.96875], "aspect": 2.687664 }
  ]
}
```

`aspect` is `width / height` of the **original** image (read from
`images_original/`). Tiles are a fixed square grid, but the image inside each
tile is **letterboxed** (contain-fitted, remainder black) rather than
centre-cropped, so nothing is thrown away. The renderer uses `aspect` to shape
the quad and to sample only the used sub-rect, so the padding is never drawn.
`atlasSize` / `tileSize` are what the shader needs to inset sampling by exactly
one atlas texel and avoid JPEG ringing across the letterbox edge.

### `sets/<set>/config.json`
Hand-authored, **not** produced by the pipeline: the set's own presentation
choices. It is optional — a set without one shows every curated field — and
lives at the set root next to `images/`, so a rebuild never touches it.
`js/info-fields.js` is the only reader; `tests/test_set_config.py` checks the
shape of every file under `sets/`.

```jsonc
{
  "info": {
    "fields": [
      { "field": "creator" },
      { "field": "date", "label": "Datazione" },
      { "field": "caption", "type": "prose" },
      { "source": "exif.Make", "label": "Fotocamera" },
      "tags"
    ]
  }
}
```

Each entry is one block of the metadata card, rendered in this order; empty
values are dropped, never shown as dashes.

- `field` — a curated block, whose label is translated (`t('info.…')`) and
  whose value is derived from IPTC/XMP and `output/captions.json`:
  `creator`, `date`, `digitised`, `caption`, `keywords`, `aiCaption`, `tags`,
  `credit`, `location`, `copyright`. A bare string is the short form
  (`"tags"`).
- `source` — a dotted path read from the image's `metadata` in the catalog,
  falling back to the catalog entry itself (`filename`, `dominantColor.hex`).
  A leading `metadata.` is tolerated. It **requires** `label`: that is the set's
  content, not interface copy, so it is never translated.
- `label` — overrides the heading. `type` — `text` | `prose` | `chips`;
  default: an array renders as chips, a string as one line, and `caption`
  as prose.

Objects and booleans are not rendered (a GPS dictionary is not a side-card
fact); a missing path or an unknown `field` is skipped with one `console.warn`
listing the known ids. Omitting `info` or `info.fields` shows every curated
block, so a mistake can never empty a card.

---

## Cache file formats

| Path | Format | Key |
|---|---|---|
| `output/embeddings_cache/<model>_<model_id12>_<md5>.npy` | `numpy` 1-D float vector | `clip`/`dino` + model identity + image md5 |
| `output/projections_cache/umap_<sha256>.npy` | `numpy` N×3 or N×2 coords | sha256 of (embedding array, params, `n_components`) |

`main.py --prune-cache` removes entries for images no longer present and stale
`.tmp` files; `--clear-cache` deletes all embeddings + projections.

---

## Parallax formula grammar

Accepted by `FormulaParser` (see `backend/parallax.py`, and `js/parallax-layout.js`
for the browser's port):

- **Text concepts:** quoted strings, e.g. `"portrait"`, `'landscape'`. In the
  viewer these resolve to baked vocabulary words, so a word outside the
  vocabulary is an error rather than a new embedding.
- **Tags:** `tag("monochrome")` — same resolver.
- **Operators:** `+`, `-`, `*`, `/` (scalar), `( )`.
- **Functions:** `avg(v1, ...)`, `norm(v)`, `ortho(v, u)`.
- **Images:** `img(0)` / `img("example_0001.jpg")` — reference implementation only;
  the browser build rejects them because it ships no image embeddings.

Example: `"oil painting" - "photograph"` defines an axis from "photograph"
toward "oil painting".

---

## Error responses

FastAPI returns `{"detail": "<message>"}` for HTTP errors. Common cases:

| Code | Cause |
|---|---|
| `404` | the default set's `images/` is empty or missing |
| `500` | Embedding computation failed for every image |
