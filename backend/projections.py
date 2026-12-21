"""
Dimensionality reduction with UMAP
"""

import hashlib
import numpy as np
import os
from pathlib import Path
from sklearn.decomposition import PCA
import umap
from typing import Dict, Any
import warnings
warnings.filterwarnings('ignore')

from config import Config
from layout import relax_overlaps


class ProjectionEngine:
    """Handle dimensionality reduction with UMAP"""

    def __init__(self, config: Config):
        self.config = config
        self.random_state = config.projection.umap_random_state
        self.cache_dir = Path(config.output.projections_cache)
        self.cache_dir.mkdir(parents=True, exist_ok=True)

    def _fingerprint(self, embeddings: np.ndarray, params: Dict[str, Any]) -> str:
        """Deterministic fingerprint of embeddings + projection params.

        UMAP is expensive and deterministic for a fixed input, so results
        are cached and reused on reruns where nothing changed.
        """
        h = hashlib.sha256()
        h.update(np.ascontiguousarray(embeddings).tobytes())
        for key in sorted(params):
            h.update(f"{key}={params[key]};".encode())
        return h.hexdigest()

    def _cached_projection(self, name: str, fingerprint: str) -> np.ndarray:
        cache_path = self.cache_dir / f"{name}_{fingerprint}.npy"
        if cache_path.exists():
            try:
                return np.load(cache_path, allow_pickle=False)
            except Exception as e:
                print(f"⚠️ Could not load cached {name} projection: {e}")
        return None

    def _save_projection(self, name: str, fingerprint: str, coords: np.ndarray):
        cache_path = self.cache_dir / f"{name}_{fingerprint}.npy"
        # np.save appends '.npy' unless present, so the temp path must end in .npy
        tmp_path = self.cache_dir / f"{cache_path.stem}.tmp.npy"
        try:
            np.save(tmp_path, coords)
            os.replace(tmp_path, cache_path)
        except Exception as e:
            print(f"⚠️ Could not save cached {name} projection: {e}")

    def pca_preprocess(self, embeddings: np.ndarray, n_components: int = 50) -> np.ndarray:
        """Preprocess embeddings with PCA for faster UMAP"""
        if embeddings.shape[1] > n_components:
            n_components = min(n_components, embeddings.shape[0], embeddings.shape[1])
            pca = PCA(n_components=n_components, random_state=self.random_state)
            return pca.fit_transform(embeddings)
        return embeddings

    def umap_projection(self, embeddings: np.ndarray,
                        n_components: int = 3,
                        label: str = "umap",
                        **kwargs) -> np.ndarray:
        """UMAP projection with configurable parameters"""
        n_neighbors = min(
            self.config.projection.umap_n_neighbors,
            max(2, embeddings.shape[0] - 1)
        )
        min_separation = self.config.projection.min_separation
        coord_scale = self.config.projection.umap_coord_scale
        params = dict(
            n_components=n_components,
            n_neighbors=n_neighbors,
            min_dist=self.config.projection.umap_min_dist,
            spread=self.config.projection.umap_spread,
            metric=self.config.projection.umap_metric,
            random_state=self.random_state,
            # Part of the layout, so a change must invalidate the cache.
            min_separation=min_separation,
            coord_scale=coord_scale,
            **kwargs
        )

        fingerprint = self._fingerprint(embeddings, params)
        cached = self._cached_projection("umap", fingerprint)
        if cached is not None:
            return cached

        if embeddings.shape[1] > 50:
            embeddings = self.pca_preprocess(embeddings)

        try:
            umap_model = umap.UMAP(
                n_components=n_components,
                n_neighbors=n_neighbors,
                min_dist=self.config.projection.umap_min_dist,
                spread=self.config.projection.umap_spread,
                metric=self.config.projection.umap_metric,
                random_state=self.random_state,
                verbose=False,
                **kwargs
            )
            coords = umap_model.fit_transform(embeddings)
        except Exception as e:
            print(f"⚠️ UMAP failed: {e}. Using PCA fallback.")
            coords = PCA(n_components=n_components, random_state=self.random_state).fit_transform(embeddings)

        coords = (coords - coords.mean(axis=0)) * coord_scale
        # UMAP optimises for topology, not for the footprint of the quads the
        # frontend draws, so dense clusters land on top of each other. Push
        # colliding neighbours apart before caching.
        coords = relax_overlaps(coords, min_separation=min_separation, label=label)
        self._save_projection("umap", fingerprint, coords)
        return coords

    def compute_all_projections(self, embeddings: Dict[str, np.ndarray]) -> Dict[str, Dict[str, np.ndarray]]:
        """Compute UMAP projections for each embedding type"""
        min_samples = min((emb.shape[0] for emb in embeddings.values() if emb is not None), default=None)
        if min_samples is None or min_samples < 3:
            print("⚠️ Not enough samples for projections")
            return {}

        consistent = {}
        for name, emb in embeddings.items():
            if emb is None:
                continue
            if emb.shape[0] != min_samples:
                print(f"⚠️ Trimming {name} from {emb.shape[0]} to {min_samples} samples")
            consistent[name] = emb[:min_samples]

        projections = {}
        for name, emb in consistent.items():
            print(f"Computing projections for {name}...")
            try:
                projections[name] = {
                    'umap': self.umap_projection(emb, n_components=3, label=f"{name} umap 3d"),
                    'umap_2d': self.umap_projection(emb, n_components=2, label=f"{name} umap 2d"),
                }
            except Exception as e:
                print(f"⚠️ Could not compute projections for {name}: {e}")
                projections[name] = {
                    'umap': np.random.randn(emb.shape[0], 3) * 2.0,
                    'umap_2d': np.random.randn(emb.shape[0], 2) * 2.0,
                }

        return projections
