# Architecture & data flow

Interactive 3D viewer that turns a folder of images into an explorable
semantic landscape. Every image gets CLIP + DINOv2 embeddings, is placed in
2D/3D by UMAP or Parallax projections, and is rendered as an instanced mesh in
a single page (`index.html`, Three.js r185, ES modules).

This page is the map. The detail lives in:

| Doc | Covers |
|---|---|
| [PIPELINE.md](PIPELINE.md) | Pipeline steps, modules, caching, overlap relaxation |
| [FRONTEND.md](FRONTEND.md) | Data merge, instanced mesh, shader, camera, conventions |
| [UI_SPEC.md](UI_SPEC.md) | Overlays, selection, trails, localization |
| [API_SPEC.md](API_SPEC.md) | REST endpoints, JSON/binary schemas, cache formats |

## Data flow

```mermaid
flowchart TD
    SRC["sets/&lt;set&gt;/images/*.jpg"] --> DISCOVER["main.py · discovery"]
    DISCOVER --> EMB["main.py · embeddings<br/>CLIP ViT-B-32 + DINOv2"]
    EMB --> PROJ["main.py · UMAP<br/>CLIP, DINO, color"]
    EMB --> META["main.py · metadata<br/>EXIF · IPTC · XMP"]
    PROJ --> EXPORT["main.py · export<br/>landscape_catalog_3d.json"]
    META --> EXPORT
    EXPORT --> PACK["pack.py<br/>atlas sheets + aspect ratios"]
    EMB --> PARA["prebake_parallax.py<br/>Parallax artifacts"]
    EXPORT --> FE["index.html (browser, Three.js)"]
    PACK --> FE
    PARA --> FE
    FE --> API["backend/server.py (local dev only)"]
```

`backend/build.py` runs the whole chain in order. The app itself is static
files: nothing at runtime calls Python.

## Archives ("sets")

Every archive is a **set**: one folder under `sets/` holding the directories
the pipeline writes.

```
sets/<set>/images/           256px thumbnails; canonical file list, ids match the catalog
sets/<set>/images_original/  full-size sources; EXIF/IPTC/XMP and true aspect ratio
sets/<set>/output/            catalog, Parallax artifacts, embedding/projection caches
sets/<set>/atlases/           atlas_*.jpg + metadata.json
sets/<set>/config.json       optional: which metadata the info card shows
```

There is no repository-level data directory, so nothing can silently read the
wrong archive.

| Layer | Chooses the set with |
|---|---|
| `backend/sets.py` | `DEFAULT_SET` + the naming rule (`^[a-z0-9][a-z0-9-]*$`) |
| CLIs (`build.py`, `main.py`, `prebake_parallax.py`, `pack.py`) | `--set NAME` |
| Viewer | `?set=NAME` (`js/sets.js`, default from `js/config.js`) |

`Config.__post_init__` resolves every path from the set root (`data_root`,
`image_folder`, `images_original`, `atlases`, and the `output.*` artifacts), so
consumers keep using plain paths.

## Two modes

**Build time** (`backend/main.py` + `pack.py` + `prebake_parallax.py`):
produces every static asset the frontend needs. Cacheable/resumable; rerunning
is fast and safe to interrupt.

**Runtime** (`backend/server.py`): serves the static frontend plus a small JSON
API for local development. Image embeddings are computed once and cached on
disk; the viewer only reads artifacts. Creating a set or rebuilding an existing
one is a single CLI command (`backend/build.py`).

## Where the code lives

| Layer | Entry point | Deep dive |
|---|---|---|
| Build orchestrator | `backend/build.py` | [PIPELINE.md](PIPELINE.md) |
| Pipeline | `backend/main.py`, `pack.py`, `backend/prebake_parallax.py` | [PIPELINE.md](PIPELINE.md) |
| Runtime API | `backend/server.py` | [API_SPEC.md](API_SPEC.md) |
| Viewer boot & rendering | `index.html`, `js/main.js`, `js/data.js`, `js/scene.js` | [FRONTEND.md](FRONTEND.md) |
| Overlays & input | `css/`, `js/ui.js`, `js/i18n.js`, `js/trails.js` | [UI_SPEC.md](UI_SPEC.md) |
