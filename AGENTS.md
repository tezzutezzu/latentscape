# Agent Guide

Local image-similarity map: CLIP + DINOv2 embeddings → UMAP / Parallax
projections → a static Three.js r185 viewer. No cloud APIs, no database, no
accounts.

This file is the operating contract for coding agents. Humans can read it too;
the short version for them is [`README.md`](README.md).

## First moves

1. Read this file, then [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md).
2. Check `git status` before editing. Generated artifacts must stay untracked.
3. Use `.venv/bin/python` (or activate `.venv`) for every Python command.
4. Prefer the existing CLI over a new script. `backend/build.py` is the front
   door; each step also has its own `--help`.

## Commands

```bash
python backend/build.py --from <folder> --set <name> --fast  # import + full build
python backend/build.py --set <name>                         # rebuild from images/
python backend/main.py --set <name>                          # catalog only
python pack.py --set <name>                                  # atlases only
python backend/prebake_parallax.py --set <name>              # Parallax only
python -m uvicorn backend.server:app --reload                # dev server
python -m pytest tests/ -v                                   # Python tests
npm test                                                     # JS tests (node --test)
.venv/bin/python deploy.py                                   # assemble the default set for Pages
```

`build.py` flags: `--limit N --seed S`, `--force`, `--skip-thumbnails`,
`--skip-atlases`, `--skip-parallax`, `--skip-metadata`, `--skip-color`,
`--skip-projections`. Every other CLI takes `--set NAME` (default: `default`).

## Where to look

| Topic | Doc |
|---|---|
| System map and data flow | [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) |
| Pipeline, caches, overlap relaxation | [`docs/PIPELINE.md`](docs/PIPELINE.md) |
| Rendering, shader, camera, install seams | [`docs/FRONTEND.md`](docs/FRONTEND.md) |
| REST + catalog/atlas/Parallax schemas | [`docs/API_SPEC.md`](docs/API_SPEC.md) |
| UI layout, selection, trails, i18n | [`docs/UI_SPEC.md`](docs/UI_SPEC.md) |
| Task-sized workflows | [`.agent/skills/`](.agent/skills/README.md) |
| Machine-readable index | [`llms.txt`](llms.txt) |

## Invariants (do not regress)

- **Every archive is a set under `sets/`.** A set is one folder holding
  `images/`, `images_original/`, `output/` and `atlases/`. `backend/sets.py`
  owns the naming rule; CLIs take `--set`, the viewer takes `?set=`; the default
  lives in exactly two places: `DEFAULT_SET` in `backend/sets.py` and
  `js/config.js`.
- **Image-set agnostic.** Never hardcode a dataset's path, filenames, image
  count or checkout location in code, docs or skills. The repository ships no
  images and no generated assets.
- **Generated vs authored.** `sets/<set>/output/`, `sets/<set>/atlases/`,
  `sets/<set>/images*/` are generated and gitignored. `sets/<set>/config.json`
  is authored (which fields the info card shows) and is the only tracked file
  inside a set.
- **Cacheable pipeline.** Embeddings and projections are keyed by content hash
  + model identity and written atomically. Keep that property when adding a
  step; re-running must be fast and interrupt-safe.
- **One place per concern.** `js/trail-store.js` is the only file that touches
  localStorage. `js/i18n.js` owns every UI string; `js/info-fields.js` is the
  only reader of a set's `config.json`.
- **No hardcoded UI copy.** Every label, toast, title and `aria-label` goes
  through `t('area.key')`, and static markup carries `data-i18n*`.
  `tests/test_i18n.py` enforces key parity and no orphans — remove a key when
  its last use disappears.
- **Three.js r185, ES modules only.** No global `THREE`, no `three.min.js`.
  Import `* as THREE from 'three'`; `OrbitControls` comes from
  `three/addons/controls/OrbitControls.js`. sRGB textures use
  `texture.colorSpace = THREE.SRGBColorSpace`.
- **No captioning dependency.** The map, metadata card, filename search, color
  view and Parallax presets work without BLIP or `transformers`.

## Repository map

| Path | What it is |
|---|---|
| `backend/build.py` | One-command orchestrator: import, thumbnails, catalog, atlases, Parallax. |
| `backend/main.py` | Embeddings → UMAP → color → metadata → catalog JSON. |
| `backend/embeddings.py` | CLIP + DINOv2 extraction, per-image `.npy` cache, device setup. |
| `backend/projections.py` | UMAP with PCA fallback, fingerprint cache. |
| `backend/layout.py` | Overlap relaxation shared by every 2D/3D layout. |
| `backend/parallax.py` | Formula parser + reference Parallax engine. |
| `backend/prebake_parallax.py` | Bakes the browser-side Parallax artifacts. |
| `backend/metadata.py` | EXIF, IPTC IIM, XMP, dimensions, content hash. |
| `backend/server.py` | FastAPI static mounts + `GET /api/*` for local development. |
| `pack.py` | Letterboxes images into 4096² WebGL atlas sheets. |
| `deploy.py` | Assembles a viewer-only Cloudflare Pages bundle from built sets. |
| `index.html`, `js/`, `css/` | Static viewer (no build step). |
| `tests/` | Python tests; `tests/js/` runs under `node --test`. |
| `.agent/skills/` | Repeatable task workflows. |

## Workflow expectations

- **Change one layer at a time.** Pipeline changes get a pipeline test; UI copy
  changes get `tests/test_i18n.py`; shader/camera changes get a browser check.
- **Verify, don't assume.** For a pipeline change, run the smallest build that
  proves it (e.g. `--limit 3 --fast` on a scratch set). For a frontend change,
  load the page and look at it.
- **Keep the original archive out of the repo.** Never add images, catalogs,
  atlases, caches or model weights to git.
- **Remove temporary files.** Scratch data belongs in `tmp/` (gitignored).
- **Ask before deleting authored files.** Generated files can be regenerated;
  authored docs, code and set configs cannot.

## Built with agents

Agents are a first-class audience: the commands are deterministic, the docs are
machine-readable, and `.agent/skills/` encodes the repeatable workflows. If you
are an agent working here, leave the repository in a state where the next agent
can run the tests and rebuild the map from the docs alone. If you change an
invariant, update this file and the relevant `docs/` page in the same change.
