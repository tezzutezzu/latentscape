# Contributing

Thanks for helping. This project is small enough to keep the loop short:
change one layer, run the matching test, look at the map.

## Setup

```bash
python3 -m venv .venv
source .venv/bin/activate
pip install -r requirements.txt
```

Python 3.10+ is expected. Node.js 18+ is only needed for `npm test` (the JS
tests use `node --test`; there are no npm dependencies to install).

## A useful first run

```bash
python backend/build.py --from <a-folder-of-images> --set dev --fast --limit 20
python -m uvicorn backend.server:app --reload
# http://localhost:8000/?set=dev
```

`--limit` keeps the feedback loop cheap. Remove it when you need a realistic
layout.

## Tests

```bash
python -m pytest tests/ -v
npm test
```

Run the smallest test that covers your change while iterating, then the full
Python suite before opening a pull request. `tests/test_i18n.py` is strict: it
checks that both dictionaries have the same keys and that no key is orphaned,
so remove a string when its last use disappears.

## Conventions

- **Every archive is a set under `sets/`.** Never hardcode a dataset path,
  filename or image count. The default lives in `backend/sets.py` and
  `js/config.js`.
- **Generated files are regenerated, not edited.** Catalogs, atlases, caches
  and Parallax binaries belong to `sets/<set>/output|atlases/` and are
  gitignored.
- **No hardcoded UI copy.** Use `t('area.key')` from `js/i18n.js`; static
  markup uses `data-i18n*`.
- **Three.js is r185, ES modules only.** Import `* as THREE from 'three'`;
  the import map is in `index.html`.
- **Heavy work is cached and atomic.** Keep the content-hash keys when adding a
  pipeline step.

## Agent-assisted contributions

This project is developed with AI coding agents and welcomes agent-assisted
changes. If you use one:

1. Point it at [`AGENTS.md`](AGENTS.md) first.
2. Keep the human-readable rationale in the pull request: what changed, what
   was verified, and which commands produced the evidence.
3. Do not let an agent commit generated artifacts, model weights or images.

Disclosing that a change was agent-assisted is welcome; it is not a reason to
skip tests.
