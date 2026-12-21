"""
FastAPI backend for the Latentscape viewer.

Connects the static frontend to the embedding pipeline:

  GET /api/status      - cache / model / image state
  GET /api/embeddings  - ensure CLIP + DINOv2 embeddings exist (computed ONCE,
                         cached to output/embeddings_cache/*.npy, never redone)
  (Parallax is no longer a server feature: the projection ships prebaked by
  backend/prebake_parallax.py and runs in the browser.)

Image embeddings are computed once and are only needed to (re)build artifacts;
the running app itself is pure static files under /css, /js and, per archive,
/sets/<set>/{output,atlases,images,images_original}. Run the CLIs
(backend/main.py, pack.py, backend/prebake_parallax.py) to (re)generate those.

`?set=<slug>` on the viewer URL picks the archive (js/sets.js); the API below
always describes the default set in backend/sets.py.

Launch: uvicorn backend.server:app --reload
"""

import sys
from pathlib import Path

# Allow running as `uvicorn backend.server:app` from the project root while
# keeping the sibling modules' plain `from config import ...` imports working.
sys.path.insert(0, str(Path(__file__).parent))

import glob
import threading
from typing import Dict, List, Optional

import numpy as np
from fastapi import FastAPI, HTTPException, Query
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles

from config import Config, config
from embeddings import EmbeddingExtractor
from sets import is_valid_name, list_sets, set_root

class LandscapeService:
    """Lazy, once-only access to the cached image embeddings."""

    def __init__(self, cfg: Config):
        self.cfg = cfg
        self._lock = threading.Lock()
        self._extractor: Optional[EmbeddingExtractor] = None
        self._paths: List[str] = []
        self._clip_matrix: Optional[np.ndarray] = None
        self._dino_matrix: Optional[np.ndarray] = None

    # -- image discovery -----------------------------------------------------
    def find_images(self) -> List[str]:
        paths = []
        for ext in self.cfg.image_extensions:
            paths.extend(glob.glob(f"{self.cfg.image_folder}/{ext}"))
        # Deterministic order so ids stay stable across requests
        return sorted(paths)

    # -- once-only embedding computation -------------------------------------
    def ensure_embeddings(self) -> Dict:
        """Compute CLIP+DINO embeddings for all images exactly once.

        The per-image .npy cache in output/embeddings_cache/ guarantees that
        recomputation is skipped: this is fast on every call after the first.
        """
        with self._lock:
            if self._clip_matrix is not None:
                return self._status()

            paths = self.find_images()
            if not paths:
                raise HTTPException(
                    status_code=404,
                    detail=f"No images found in {self.cfg.image_folder}",
                )

            if self._extractor is None:
                self._extractor = EmbeddingExtractor(self.cfg)

            results = self._extractor.process_batch(paths)
            clip_list, dino_list, kept = [], [], []
            for path in paths:
                embs = results.get(path)
                if embs and 'clip' in embs and 'dino' in embs:
                    clip_list.append(embs['clip'])
                    dino_list.append(embs['dino'])
                    kept.append(path)
                elif embs and 'clip' in embs:
                    # DINO missing -> the CLIP half is still usable
                    clip_list.append(embs['clip'])
                    dino_list.append(np.zeros(768))
                    kept.append(path)

            if not kept:
                raise HTTPException(status_code=500, detail="No valid embeddings could be produced")

            self._paths = kept
            self._clip_matrix = np.stack(clip_list)
            self._dino_matrix = np.stack(dino_list) if dino_list else None
            return self._status()

    def _status(self) -> Dict:
        return {
            "images": len(self._paths),
            "embeddings_ready": self._clip_matrix is not None,
            "clip_dim": int(self._clip_matrix.shape[1]) if self._clip_matrix is not None else 0,
            "dino_dim": int(self._dino_matrix.shape[1]) if self._dino_matrix is not None else 0,
            "filenames": [Path(p).name for p in self._paths],
        }

app = FastAPI(title="Latentscape Backend")
service = LandscapeService(config)

# Developer-friendly: allows opening index.html from file:// or a separate port.
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_methods=["*"],
    allow_headers=["*"],
)


@app.get("/api/status")
def api_status():
    return {"service": "latentscape", "status": service._status()}


@app.get("/api/embeddings")
def api_embeddings():
    """Generate (once, cached) CLIP + DINOv2 embeddings for all images."""
    return service.ensure_embeddings()


# -- static frontend ---------------------------------------------------------
class NoCacheStaticFiles(StaticFiles):
    """StaticFiles that always revalidates.

    uvicorn sends no Cache-Control, so browsers apply heuristic freshness
    (10% of the file's age) to ES modules and keep running a stale js/ for
    weeks after an edit — the page then mixes two module versions and fails
    with a confusing TypeError. `no-cache` still allows a 304, so revalidation
    costs one conditional request per file.
    """

    async def get_response(self, path, scope):
        response = await super().get_response(path, scope)
        response.headers["Cache-Control"] = "no-cache"
        return response


def _mount_if_exists(path: str, file_cls=StaticFiles, **options):
    if Path(path).is_dir():
        app.mount(f"/{path}", file_cls(directory=path, **options), name=path)


# Everything that is regenerated must revalidate: the JS, the catalog/Parallax
# artifacts and the atlas sheets are rebuilt independently, and a stale mix
# fails confusingly (an old 8192 sheet sampled with new 4096 UVs renders
# garbage). A 304 makes revalidation almost free. Only the per-image files keep
# the default caching; a production deploy with hashed filenames could make the
# atlases immutable instead.
for _dir in ("css", "js"):
    _mount_if_exists(_dir, NoCacheStaticFiles)

# One archive per set, all under /sets/<set>/ — the viewer adds that prefix
# when the URL carries ?set= (js/sets.js). Same cache policy per set as the
# single-archive layout had: artifacts revalidate, images may be cached.
for _name in list_sets():
    for _sub in ("output", "atlases"):
        _mount_if_exists(str(set_root(_name) / _sub), NoCacheStaticFiles)
    for _sub in ("images", "images_original"):
        _mount_if_exists(str(set_root(_name) / _sub))


@app.get("/sets/{name}/config.json")
def set_config(name: str):
    """The set's own presentation choices (which metadata its card shows).

    Served by hand rather than by mounting the whole set directory: that would
    also publish the pipeline's caches. A set without the file is normal — the
    viewer then shows every field.
    """
    if not is_valid_name(name):
        raise HTTPException(status_code=404)
    path = set_root(name) / "config.json"
    if not path.is_file():
        raise HTTPException(status_code=404)
    return FileResponse(path, media_type="application/json",
                        headers={"Cache-Control": "no-cache"})


@app.get("/")
def index():
    return FileResponse("index.html", headers={"Cache-Control": "no-cache"})
