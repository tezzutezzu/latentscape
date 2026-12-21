# Latentscape
![Latentscape viewer: orbiting the 3D semantic map, selecting a photo to open its info card, and browsing the chronological contact sheet](docs/assets/latentscape-demo.gif)


Turn a folder of images into an explorable 3D map.

Explore your archive through different lenses: semantic (meaning), formal (visual properties), custom axes (user-defined dimensions such as keywords or metadata fields), color and chronology.

You can also search the archive via text and create collections of images.

Every image is embedded **locally** with CLIP and DINOv2, and rendered in the browser with
Three.js. No cloud API is involved and no images leave your machine. (The
browser loads Three.js from jsDelivr and its Inter font from Google Fonts, and
the first build downloads model weights; self-host the two frontend assets if
you need a fully offline deployment.)


## Quick start

Python 3.10+ and Node.js 18+ (Node is only needed for the JS tests).

```bash
python3 -m venv .venv
source .venv/bin/activate          # Windows: .venv\Scripts\activate
pip install -r requirements.txt

python backend/build.py --from ~/Pictures/archive --set archive --fast
python -m uvicorn backend.server:app --reload
```

Open <http://localhost:8000/?set=archive>. The first run downloads the model
weights (a few hundred MB); later runs use the local cache. `--fast` uses the
smaller models — drop it for the best-quality map.

Already have images in `sets/archive/images/`? Skip `--from`:

```bash
python backend/build.py --set archive
```

## What the build produces

`backend/build.py` runs the whole pipeline in order:

| Step | Output |
|---|---|
| Import | `sets/<set>/images_original/` — your full-size files |
| Thumbnails | `sets/<set>/images/` — 256px working copies, the canonical file list |
| Catalog | `sets/<set>/output/landscape_catalog_3d.json` — CLIP/DINOv2 embeddings, UMAP 2D/3D, colors, metadata |
| Atlases | `sets/<set>/atlases/` — WebGL texture sheets and per-image aspect ratios |
| Parallax | `sets/<set>/output/parallax_*.bin` — prebaked formula-axis layouts |

Extractions are cached by content hash and model identity, so re-running after
adding a few images only pays for the new work. Every step is also a CLI of its
own: `python backend/main.py --help`, `python pack.py --help`,
`python backend/prebake_parallax.py --help`.

## How it works

- **CLIP** (`ViT-B-32`) captures semantic similarity; **DINOv2** captures
  visual similarity. Both run locally through PyTorch, on MPS/CUDA when
  available.
- **UMAP** turns each embedding set into 2D and 3D coordinates. A relaxation
  pass spaces the image quads so dense regions stay readable.
- **Parallax** projects images onto axes built from words
  (`"portrait" - "landscape"`), so the map can be rebuilt around a question.
- The frontend is static ES modules: `index.html`, `js/`, `css/`. The only
  runtime server is for local development; a built set can be hosted as files.

## Publish on Cloudflare Pages

The Pages bundle contains the static viewer and explicitly selected built sets;
it excludes the Python backend, model weights, and embedding caches.

After building the default set:

```bash
.venv/bin/python deploy.py
npx wrangler pages deploy dist --project-name latentscape --branch main
```

Replace `latentscape` with your own Cloudflare Pages project name (the same
name is used in `wrangler.toml`). The default deployment includes
`images_original/` for full-resolution focus images. Use `--no-originals` to
reduce the upload; the viewer then falls back to its 256px thumbnails. The
packager checks Cloudflare Pages' 25 MiB per-file limit before replacing
`dist/`. Deploying to your production branch replaces that deployment.

Built catalogs contain the metadata read from your files (EXIF, IPTC, XMP and
local file timestamps), including EXIF fields such as GPS coordinates even when
the info card does not display them. Review a built set before publishing it.

## Configuration

| What | Where |
|---|---|
| Default set, language, opening mode, title | `js/config.js` |
| Which archive a CLI builds / the viewer opens | `--set NAME` / `?set=NAME` |
| Which metadata the info card shows | `sets/<set>/config.json` (optional) |
| Models, UMAP parameters, vocabulary | `backend/config.py` |

The interface ships in English and Italian. `LANGUAGE` in `js/config.js`
selects one; `?lang=en` or `?lang=it` overrides it for a visit. Catalog content
is never translated.

## Common commands

```bash
python backend/build.py --from <folder> --set <name> --fast  # import + full build
python backend/build.py --set <name>                         # rebuild from images/
python backend/main.py --set <name>                          # catalog only
python pack.py --set <name>                                  # atlases only
python backend/prebake_parallax.py --set <name>              # Parallax only
python -m uvicorn backend.server:app --reload                # dev server
python -m pytest tests/ -v                                   # Python tests
npm test                                                     # JS tests
```

Useful `build.py` flags: `--limit N`, `--force`, `--skip-thumbnails`,
`--skip-atlases`, `--skip-parallax`, `--skip-metadata`, `--skip-color`,
`--skip-projections`.

## What is not included

Caption generation (BLIP) is deliberately out of scope for now. The map,
metadata cards, filename search, color view and Parallax presets all work
without it. Trail sharing is local to each browser; there is no account, no
database and no remote collection.

## Built with agents

This project is developed with AI coding agents (GitHub Copilot in VS Code and
the repository's own agent workflows) under human direction. Architecture,
review and release decisions stay with the maintainers. Agents are a
first-class audience:

- **[`AGENTS.md`](AGENTS.md)** — the working contract for any coding agent:
  project map, invariants, commands, generated-vs-authored files, tests.
- **[`.agent/skills/`](.agent/skills/README.md)** — task-sized workflows
  (import a set, rebuild the catalog, repack atlases, run the server).
- **`docs/`** — denser implementation notes for maintainers and agents:
  [architecture](docs/ARCHITECTURE.md), [pipeline](docs/PIPELINE.md),
  [frontend](docs/FRONTEND.md), [API and file schemas](docs/API_SPEC.md),
  [UI interactions](docs/UI_SPEC.md).
- **[`llms.txt`](llms.txt)** — a short machine-readable index.

The human-facing documentation stays short on purpose; details live in the
agent-readable docs linked above.

## Security

Please report vulnerabilities privately using GitHub's Security Advisories
("Report a vulnerability" under the repository's Security tab) rather than in
a public issue. See [`SECURITY.md`](SECURITY.md).

## License

MIT — see [LICENSE](LICENSE). Third-party packages and model weights are
covered in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

Commercial use, including paid workshops, client work and hosted services, is
permitted under MIT with no separate license needed. Attribution is
appreciated; the only requirement is keeping the copyright and permission
notice from [LICENSE](LICENSE) with copies of the code.
