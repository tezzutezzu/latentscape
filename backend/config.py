"""
Configuration settings for the Latentscape generator

An archive is a **set** under ``sets/`` (see ``sets.py``). The CLI's ``--set``
chooses which one a run reads and writes, so every path below is derived from
the set root rather than from the repository root.
"""

from dataclasses import dataclass, field, replace
from typing import Optional, Tuple, Dict
from pathlib import Path

from sets import DEFAULT_SET, SET_DIRS, set_root


@dataclass
class ModelConfig:
    """Configuration for embedding models"""
    clip_model_name: str = "ViT-B-32"
    clip_pretrained: str = "laion2b_s34b_b79k"
    dino_model_name: str = "dinov2_vitb14"
    use_mps: bool = True
    use_cuda: bool = False


@dataclass
class ProjectionConfig:
    """Configuration for dimensionality reduction"""
    umap_n_neighbors: int = 30
    umap_min_dist: float = 2.8
    umap_spread: float = 8.0
    umap_random_state: int = 42
    umap_metric: str = "cosine"

    # Multiplier applied to the raw UMAP output before overlap relaxation. It is
    # the blunt "how big is the whole cloud" knob: UMAP's own numbers decide
    # relative structure, this decides absolute size. Part of the projection
    # cache key, so changing it recomputes instead of reusing a stale layout.
    umap_coord_scale: float = 1.0

    # Minimum world-space distance between two image centres. Quads are 3.0
    # units wide (IMAGE_SIZE in js/state.js), so 4.0 leaves a comfortable gutter.
    min_separation: float = 4.0


@dataclass
class OutputConfig:
    """Configuration for output data.

    The paths here are *names inside a set*; ``Config.__post_init__`` prefixes
    them with the set root, so consumers keep using them as plain paths.
    """
    output_json: str = "output/landscape_catalog_3d.json"
    output_embeddings: str = "output/embeddings_cache"
    save_embeddings: bool = True
    projections_cache: str = "output/projections_cache"
    parallax_json: str = "output/parallax.json"
    parallax_dots: str = "output/parallax_dots.bin"
    parallax_words: str = "output/parallax_words.bin"
    parallax_layouts: str = "output/parallax_2d.bin"


@dataclass
class ParallaxConfig:
    """Configuration for Parallax algebraic formula projections.

    Each preset is a **pair** of axes: the viewer lays Parallax out on a plane,
    so a preset is what the panel shows as Axis X and Axis Y.
    """
    gram_schmidt: bool = True
    presets: Dict[str, Dict[str, str]] = field(default_factory=lambda: {
        "Portrait vs Landscape": {
            "x": '"portrait" - "landscape"',
            "y": '"bright" - "dark"',
        },
        "Monochrome vs Color": {
            "x": '"monochrome" - "colorful"',
            "y": '"simple" - "complex"',
        },
        "Classical vs Modern": {
            "x": '"classical painting" - "modern art"',
            "y": '"warm colors" - "cool colors"',
        }
    })


@dataclass
class VocabularyConfig:
    """How the Parallax vocabulary is drawn from the archive (backend/vocabulary.py).

    The words can come from curated keywords and optional caption records, plus
    whatever the presets spell out. `size` is what the baked artifacts pay for —
    every word is one dimension of `parallax_dots.bin`.
    """
    size: int = 100
    # Share of the budget curated keywords may take before optional caption
    # records fill the rest. Keywords are concepts already; captions are prose.
    keyword_share: float = 0.55
    keyword_min_ratio: float = 0.002
    caption_min_ratio: float = 0.01
    caption_max_ratio: float = 0.35


@dataclass
class Config:
    """Main configuration"""
    model: ModelConfig = field(default_factory=ModelConfig)
    projection: ProjectionConfig = field(default_factory=ProjectionConfig)
    output: OutputConfig = field(default_factory=OutputConfig)
    parallax: ParallaxConfig = field(default_factory=ParallaxConfig)
    vocabulary: VocabularyConfig = field(default_factory=VocabularyConfig)

    # Which archive this run reads and writes (`--set`).
    set_name: str = DEFAULT_SET
    # Overrides, both resolved against the set root unless given:
    # a different folder of images (`--images-dir`) and a different catalog
    # path (`--output`).
    images_dir: Optional[str] = None
    output_override: Optional[str] = None

    # Resolved by __post_init__; never passed in.
    data_root: Path = field(init=False)
    image_folder: str = field(init=False)
    images_original: str = field(init=False)
    atlases: str = field(init=False)

    image_extensions: Tuple[str, ...] = ("*.jpg", "*.jpeg", "*.png", "*.webp", "*.JPG", "*.JPEG", "*.PNG", "*.WEBP")

    stopwords: frozenset = frozenset({
        'a', 'an', 'the', 'of', 'on', 'at', 'in', 'for', 'with',
        'without', 'and', 'or', 'but', 'by', 'from', 'to', 'into',
        'is', 'are', 'was', 'were', 'has', 'have', 'had', 'been', 'being',
        'be', 'it', 'its', 'this', 'that', 'these', 'those', 'there',
        'their', 'as', 'out', 'up', 'down', 'over', 'under', 'about',
        'above', 'below', 'like', 'one', 'two', 'some', 'of', 'his', 'her'
    })

    def __post_init__(self):
        """Resolve every path against the set root and create the directories.

        Always derived from the constants above (never from the current field
        values), so ``dataclasses.replace`` — which re-runs this — is
        idempotent for ``--fast``, ``--set`` and friends.
        """
        root = set_root(self.set_name)
        self.data_root = root
        self.image_folder = self.images_dir or str(root / "images")
        self.images_original = str(root / "images_original")
        self.atlases = str(root / "atlases")
        self.output = replace(
            self.output,
            output_json=self.output_override or str(root / "output" / "landscape_catalog_3d.json"),
            output_embeddings=str(root / "output" / "embeddings_cache"),
            projections_cache=str(root / "output" / "projections_cache"),
            parallax_json=str(root / "output" / "parallax.json"),
            parallax_dots=str(root / "output" / "parallax_dots.bin"),
            parallax_words=str(root / "output" / "parallax_words.bin"),
            parallax_layouts=str(root / "output" / "parallax_2d.bin"),
        )

        root.mkdir(parents=True, exist_ok=True)
        for name in SET_DIRS:
            (root / name).mkdir(parents=True, exist_ok=True)
        # Cache dirs are written by the pipeline without asking; an
        # `--images-dir` override is created by find_images when it is missing,
        # so nothing outside the set root is created here.
        for path in (self.output.output_embeddings, self.output.projections_cache):
            Path(path).mkdir(parents=True, exist_ok=True)
        Path("logs").mkdir(parents=True, exist_ok=True)


# Default configuration
config = Config()

