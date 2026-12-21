"""
Embedding extraction with CLIP and DINOv2
"""

import torch
import torch.nn.functional as F
import numpy as np
from PIL import Image
import open_clip
from torchvision import transforms
from tqdm import tqdm
from pathlib import Path
from typing import List, Dict, Optional
import hashlib
import os

from config import Config


class EmbeddingExtractor:
    """Extract embeddings from images"""

    def __init__(self, config: Config):
        self.config = config
        self.device = self._setup_device()
        self.cache_dir = Path(config.output.output_embeddings)
        self.cache_dir.mkdir(parents=True, exist_ok=True)

        self.clip_model, self.clip_preprocess = self._load_clip()
        self.dino_model, self.dino_preprocess = self._load_dino()

    def _model_identity(self, model_name: str) -> str:
        """Identity of the model that produced an embedding.

        Included in cache keys so that changing a model variant or its
        pretrained weights invalidates the cache instead of silently
        reusing stale embeddings.
        """
        if model_name == "clip":
            identity = f"clip|{self.config.model.clip_model_name}|{self.config.model.clip_pretrained}"
        elif model_name == "dino":
            identity = f"dino|{self.config.model.dino_model_name}"
        else:
            identity = model_name
        return hashlib.sha256(identity.encode()).hexdigest()[:12]

    def _setup_device(self):
        """Setup compute device"""
        if self.config.model.use_mps and torch.backends.mps.is_available():
            device = torch.device("mps")
            print("🚀 Using Apple Silicon GPU (MPS)")
        elif self.config.model.use_cuda and torch.cuda.is_available():
            device = torch.device("cuda")
            print("🚀 Using NVIDIA GPU (CUDA)")
        else:
            device = torch.device("cpu")
            print("⚠️ Using CPU")
        return device

    def _load_clip(self):
        """Load CLIP model with fallback pretrained weights"""
        print("Loading CLIP model...")

        pretrained_options = [
            self.config.model.clip_pretrained,
            "laion2b_s34b_b79k",
            "openai",
            "laion400m_e32"
        ]

        last_error = None
        for pretrained in pretrained_options:
            try:
                print(f"  Trying pretrained: {pretrained}")
                model, _, preprocess = open_clip.create_model_and_transforms(
                    self.config.model.clip_model_name,
                    pretrained=pretrained,
                    device=self.device
                )
                model.eval()
                print(f"✅ Loaded CLIP with pretrained: {pretrained}")
                return model, preprocess
            except Exception as e:
                last_error = e
                print(f"  Failed: {e}")
                continue

        raise RuntimeError(f"Could not load CLIP model: {last_error}")

    def _load_dino(self):
        """Load DINOv2 model with fallback variants"""
        print("Loading DINOv2 model...")

        dino_variants = [
            self.config.model.dino_model_name,
            "dinov2_vitb14",
            "dinov2_vits14"
        ]

        model = None
        last_error = None

        for variant in dino_variants:
            try:
                print(f"  Trying {variant}...")
                model = torch.hub.load("facebookresearch/dinov2", variant)
                model.to(self.device).eval()
                print(f"✅ Loaded DINOv2: {variant}")
                break
            except Exception as e:
                last_error = e
                print(f"  Failed to load {variant}: {e}")
                continue

        if model is None:
            print(f"⚠️ Could not load DINOv2: {last_error}")
            print("Using ResNet50 as fallback for visual features...")
            return self._load_resnet_fallback()

        preprocess = transforms.Compose([
            transforms.Resize(256, interpolation=transforms.InterpolationMode.BICUBIC),
            transforms.CenterCrop(224),
            transforms.ToTensor(),
            transforms.Normalize(
                mean=[0.485, 0.456, 0.406],
                std=[0.229, 0.224, 0.225]
            ),
        ])

        return model, preprocess

    def _load_resnet_fallback(self):
        """Load ResNet50 as fallback for visual features"""
        print("Loading ResNet50 fallback...")
        try:
            import torchvision.models as models
            model = models.resnet50(weights=models.ResNet50_Weights.IMAGENET1K_V1)
            model = torch.nn.Sequential(*list(model.children())[:-1])
            model.to(self.device).eval()

            preprocess = transforms.Compose([
                transforms.Resize(256),
                transforms.CenterCrop(224),
                transforms.ToTensor(),
                transforms.Normalize(
                    mean=[0.485, 0.456, 0.406],
                    std=[0.229, 0.224, 0.225]
                ),
            ])

            print("✅ Loaded ResNet50 fallback")
            return model, preprocess
        except Exception as e:
            print(f"⚠️ Could not load ResNet50: {e}")
            return None, None

    def _get_cache_key(self, image_path: str, image_hash: str, model_name: str) -> str:
        """Generate cache key for an image-model pair"""
        return f"{model_name}_{self._model_identity(model_name)}_{image_hash}"

    def _image_hash(self, image_path: str) -> str:
        """MD5 hash of image file contents"""
        with open(image_path, 'rb') as f:
            content = f.read()
        return hashlib.md5(content).hexdigest()

    def _load_cached_embedding(self, image_path: str, image_hash: str, model_name: str) -> Optional[np.ndarray]:
        """Load cached embedding if exists"""
        cache_path = self.cache_dir / f"{self._get_cache_key(image_path, image_hash, model_name)}.npy"
        if cache_path.exists():
            try:
                return np.load(cache_path, allow_pickle=False)
            except Exception as e:
                print(f"⚠️ Could not load cached {model_name} for {Path(image_path).name}: {e}")
        return None

    def _save_cached_embedding(self, image_path: str, image_hash: str, model_name: str, embedding: np.ndarray):
        """Save embedding to cache (atomically to avoid corrupt files on interruption)"""
        if not self.config.output.save_embeddings:
            return
        cache_path = self.cache_dir / f"{self._get_cache_key(image_path, image_hash, model_name)}.npy"
        # np.save appends '.npy' unless present, so the temp path must end in .npy
        tmp_path = self.cache_dir / f"{cache_path.stem}.tmp.npy"
        try:
            np.save(tmp_path, embedding)
            os.replace(tmp_path, cache_path)
        except Exception as e:
            print(f"⚠️ Could not save cached {model_name} for {Path(image_path).name}: {e}")

    def extract_clip_embedding(self, image: Image.Image) -> np.ndarray:
        """Extract CLIP embedding (normalized)"""
        with torch.no_grad():
            image_input = self.clip_preprocess(image).unsqueeze(0).to(self.device)
            embedding = self.clip_model.encode_image(image_input)
            embedding = F.normalize(embedding, dim=-1)
            return embedding.cpu().numpy().squeeze()

    def extract_dino_embedding(self, image: Image.Image) -> np.ndarray:
        """Extract DINOv2 embedding (normalized)"""
        if self.dino_model is None:
            return np.zeros(768)

        with torch.no_grad():
            image_input = self.dino_preprocess(image).unsqueeze(0).to(self.device)
            embedding = self.dino_model(image_input)
            if len(embedding.shape) == 3:
                embedding = embedding.squeeze(-1).squeeze(-1)
            embedding = F.normalize(embedding, dim=-1)
            return embedding.cpu().numpy().squeeze()

    def process_image(self, image_path: str, cached_only: bool = False) -> Dict[str, np.ndarray]:
        """Process a single image and extract all embeddings"""
        try:
            image = Image.open(image_path).convert("RGB")
            if image.size[0] < 10 or image.size[1] < 10:
                print(f"⚠️ Image too small: {Path(image_path).name}")
                return None

            image_hash = self._image_hash(image_path)
            embeddings = {}
            for model_name, extract in [("clip", self.extract_clip_embedding),
                                        ("dino", self.extract_dino_embedding)]:
                cached = self._load_cached_embedding(image_path, image_hash, model_name)
                if cached is not None:
                    embeddings[model_name] = cached
                elif cached_only:
                    return None
                else:
                    embeddings[model_name] = extract(image)
                    self._save_cached_embedding(image_path, image_hash, model_name, embeddings[model_name])

            return embeddings
        except Exception as e:
            print(f"⚠️ Error processing {Path(image_path).name}: {e}")
            return None

    def process_batch(self, image_paths: List[str], cached_only: bool = False) -> Dict[str, Dict[str, np.ndarray]]:
        """Process a batch of images"""
        all_embeddings = {}
        failed_count = 0

        for path in tqdm(image_paths, desc="Extracting embeddings", unit="img"):
            embeddings = self.process_image(path, cached_only=cached_only)
            if embeddings is not None:
                all_embeddings[path] = embeddings
            else:
                failed_count += 1

        if failed_count > 0:
            print(f"⚠️ Failed to process {failed_count} images")

        return all_embeddings


def prune_embedding_cache(cfg: Config, image_paths: List[str]) -> int:
    """Delete cached embeddings for images no longer in the input folder.

    Returns the number of removed files. Also clears stale .npy.tmp files
    left over from interrupted writes.
    """
    cache_dir = Path(cfg.output.output_embeddings)
    if not cache_dir.exists():
        return 0

    present_hashes = set()
    for image_path in image_paths:
        path = Path(image_path)
        if path.is_file():
            present_hashes.add(hashlib.md5(path.read_bytes()).hexdigest())
    removed = 0
    for f in cache_dir.iterdir():
        if f.name.endswith(".tmp.npy"):
            f.unlink(missing_ok=True)
            removed += 1
            continue
        if f.suffix != ".npy":
            continue
        # New key format: <model>_<model_id>_<image_hash>.npy
        parts = f.stem.split("_")
        image_hash = parts[-1]
        if image_hash not in present_hashes:
            f.unlink(missing_ok=True)
            removed += 1
    return removed
