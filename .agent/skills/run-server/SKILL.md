---
name: run-server
description: Start the FastAPI dev server, verify endpoints, and debug common runtime failures.
---

# Run the dev server

Serves the static frontend plus a small JSON API.

```bash
python -m uvicorn backend.server:app --reload
# http://localhost:8000/?set=<set>
```

## Verify

```bash
curl -s localhost:8000/api/status
curl -s "localhost:8000/sets/default/output/landscape_catalog_3d.json" | head -c 200
curl -s "localhost:8000/sets/default/output/parallax.json" | head -c 200
```

The first `/api/embeddings` call may take a while: it computes embeddings
**once** and caches them on disk. Parallax has no endpoint — it is projected in
the browser from the baked artifacts.

## Endpoints

See [`docs/API_SPEC.md`](../../../docs/API_SPEC.md): `/`, `/api/status`,
`/api/embeddings`, `/sets/<set>/config.json`, and the per-set static mounts.

## Common failures

- **ImportError on startup** → run uvicorn from the project root.
- **`404 No images found`** → the set's `images/` is empty
  (`sets/default/images/`); check `--set` if you meant another archive.
- **Blank map / missing catalog** → run `python backend/build.py --set <set>`.
- **Parallax panel fails** → run `python backend/prebake_parallax.py --set <set>`.
- **Stale JS after an edit** → the server sends `Cache-Control: no-cache`; a
  hard reload clears a browser that cached before this policy.
