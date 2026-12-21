#!/usr/bin/env python
"""
Main execution script for generating the Latentscape map.

Steps (each independently skippable/resumable):
  1. Extract CLIP + DINOv2 embeddings (cached to the set's
     output/embeddings_cache/, computed ONCE per image — the server never
     recomputes them)
  2. Compute UMAP projections (cached to the set's output/projections_cache/)
  3. Extract average color
  4. Extract metadata
  5. Export to JSON

Parallax is a separate step too: run backend/prebake_parallax.py afterwards. It
owns the vocabulary and the preset layouts, so the catalog no longer carries a
Parallax column. `backend/build.py` runs both steps for you.
"""

import json
import glob
import random
import argparse
import sys
import os
import time
from datetime import datetime
from dataclasses import replace
from pathlib import Path

import numpy as np
from tqdm import tqdm

from config import Config, config
from sets import DEFAULT_SET, sets_hint
from embeddings import EmbeddingExtractor, prune_embedding_cache
from projections import ProjectionEngine
from layout import relax_overlaps
from metadata import MetadataExtractor


def print_header(text):
    """Print a formatted section header"""
    print("\n" + "=" * 60)
    print(f" {text}")
    print("=" * 60)


def print_success(text):
    """Print success message with checkmark"""
    print(f"✅ {text}")


def print_info(text):
    """Print info message"""
    print(f"ℹ️  {text}")


def print_warning(text):
    """Print warning message"""
    print(f"⚠️  {text}")


def build_parser():
    """Build the command-line interface"""
    parser = argparse.ArgumentParser(description="Generate the Latentscape map")
    parser.add_argument("--images-dir", default=None, help="Folder containing images")
    parser.add_argument("--set", dest="set_name", default=DEFAULT_SET,
                        help=f"Which archive under sets/ to build (default: {DEFAULT_SET})")
    parser.add_argument("--limit", type=int, default=None, help="Process at most N images")
    parser.add_argument("--seed", type=int, default=42, help="Random seed for --limit sampling")
    parser.add_argument("--output", default=None, help="Override output JSON path")
    parser.add_argument("--fast", action="store_true",
                        help="Use smaller models and faster projection parameters")
    parser.add_argument("--skip-embeddings", action="store_true",
                        help="Do not run the models; load embeddings from cache only")
    parser.add_argument("--skip-projections", action="store_true",
                        help="Skip UMAP (outputs zero positions)")
    parser.add_argument("--skip-color", action="store_true", help="Skip color extraction")
    parser.add_argument("--skip-metadata", action="store_true", help="Skip metadata extraction")
    parser.add_argument("--clear-cache", action="store_true",
                        help="Delete all cached embeddings/projections and exit")
    parser.add_argument("--prune-cache", action="store_true",
                        help="Delete cache entries for images no longer present and exit")
    parser.add_argument("--reset", action="store_true",
                        help="Reset the system: remove generated catalogs, atlases, caches, and images")
    return parser


def build_config(args) -> Config:
    """Resolve CLI args into a Config instance without mutating the default"""
    cfg = config
    if getattr(args, "set_name", None):
        cfg = replace(cfg, set_name=args.set_name)
    if args.fast:
        cfg = replace(
            cfg,
            model=replace(config.model, clip_model_name="ViT-B-32", dino_model_name="dinov2_vits14"),
            projection=replace(config.projection, umap_n_neighbors=5),
        )
    if args.images_dir:
        cfg = replace(cfg, images_dir=args.images_dir)
    if args.output:
        cfg = replace(cfg, output_override=args.output)
    return cfg


def validate_embeddings(paths, embeddings, embedding_name):
    """Validate embeddings and remove bad ones"""
    valid_paths = []
    valid_embeddings = []

    for idx, (path, emb) in enumerate(zip(paths, embeddings)):
        # Check if embedding is valid
        if emb is None:
            print(f"⚠️ Skipping {Path(path).name}: No {embedding_name} embedding")
            continue

        if not isinstance(emb, np.ndarray):
            print(f"⚠️ Skipping {Path(path).name}: Not a numpy array")
            continue

        if len(emb.shape) != 1:
            print(f"⚠️ Skipping {Path(path).name}: Wrong shape ({emb.shape})")
            continue

        # Check for NaN or Inf
        if np.isnan(emb).any() or np.isinf(emb).any():
            print(f"⚠️ Skipping {Path(path).name}: Contains NaN or Inf")
            continue

        valid_paths.append(path)
        valid_embeddings.append(emb)

    # Check if we have consistent dimensions
    if valid_embeddings:
        # Get first embedding dimension
        first_dim = valid_embeddings[0].shape[0]

        # Filter out any with different dimensions
        final_paths = []
        final_embeddings = []

        for path, emb in zip(valid_paths, valid_embeddings):
            if emb.shape[0] == first_dim:
                final_paths.append(path)
                final_embeddings.append(emb)
            else:
                print(f"⚠️ Skipping {Path(path).name}: Dimension mismatch ({emb.shape[0]} != {first_dim})")

        return final_paths, final_embeddings

    return [], []


def extract_simple_color(image_path: str) -> tuple:
    """Extract average color of image (fastest method)"""
    try:
        from PIL import Image
        img = Image.open(image_path).convert("RGB")
        img_array = np.array(img)
        avg_color = img_array.mean(axis=(0, 1))
        return tuple(int(c) for c in avg_color)
    except Exception:
        return (128, 128, 128)


# ============================================================
# Pipeline steps
# ============================================================

def cfg_hint(cfg) -> str:
    """Where the run looked, plus which sets exist — the usual cause is a
    mistyped or not-yet-built --set."""
    return f"   Looked in {cfg.image_folder}\n   {sets_hint()}"


def find_images(cfg):
    """Find all supported images in the images folder"""
    if not os.path.exists(cfg.image_folder):
        print_warning(f"Image folder '{cfg.image_folder}' not found!")
        print_info(f"Creating directory: {cfg.image_folder}")
        os.makedirs(cfg.image_folder)
        print(f"\n❌ No images found in {cfg.image_folder}/")
        print(f"Please add some JPG or PNG images there and run again.\n{cfg_hint(cfg)}")
        sys.exit(1)

    image_paths = []
    for ext in cfg.image_extensions:
        image_paths.extend(glob.glob(f"{cfg.image_folder}/{ext}"))

    # Deduplicate (case-insensitive filesystems can match both *.jpg and *.JPG) and sort
    seen = set()
    unique_paths = []
    for p in sorted(image_paths):
        norm = os.path.normcase(os.path.abspath(p))
        if norm not in seen:
            seen.add(norm)
            unique_paths.append(p)
    image_paths = unique_paths

    if not image_paths:
        print(f"\n❌ No images found in {cfg.image_folder}/")
        print("Supported formats: JPG, JPEG, PNG")
        print(f"Please add some images and run again.\n{cfg_hint(cfg)}")
        sys.exit(1)

    return image_paths


def apply_limit(image_paths, limit, seed):
    """Limit the number of images (reproducible sampling)"""
    if not limit or len(image_paths) <= limit:
        return image_paths
    random.seed(seed)
    return random.sample(image_paths, limit)


def step_extract_embeddings(cfg, image_paths, cached_only=False):
    """Step 1: extract CLIP + DINOv2 embeddings with validation"""
    print_header("1️⃣ EXTRACTING EMBEDDINGS")
    if cached_only:
        print_info("Loading embeddings from cache only (--skip-embeddings)")

    extractor = EmbeddingExtractor(cfg)
    all_embeddings = extractor.process_batch(image_paths, cached_only=cached_only)

    clip_list, dino_list, paths = [], [], []
    error_paths = []
    for path, embs in all_embeddings.items():
        if embs is None or 'clip' not in embs or 'dino' not in embs:
            error_paths.append((path, "Missing embedding type"))
            continue
        clip_list.append(embs['clip'])
        dino_list.append(embs['dino'])
        paths.append(path)

    if error_paths:
        print(f"\n⚠️ Skipped {len(error_paths)} images due to errors:")
        for path, reason in error_paths[:5]:
            print(f"   - {Path(path).name}: {reason}")
        if len(error_paths) > 5:
            print(f"   ... and {len(error_paths) - 5} more")

    if not paths:
        print_warning("No embeddings could be loaded!")
        print_info("If you used --skip-embeddings, run once without it first.")
        sys.exit(1)

    # Single validation pass (shape, NaN/Inf, dimension consistency)
    print_info("Validating embedding dimensions...")
    paths, clip_list = validate_embeddings(paths, clip_list, "CLIP")
    paths, dino_list = validate_embeddings(paths, dino_list, "DINO")

    if not paths:
        print_warning("No valid images after dimension validation!")
        sys.exit(1)

    clip_embeddings = np.stack(clip_list)
    dino_embeddings = np.stack(dino_list)

    print_success(f"Extracted embeddings for {len(paths)} images")
    print_info(f"CLIP embedding dims: {clip_embeddings.shape[1]}")
    print_info(f"DINO embedding dims: {dino_embeddings.shape[1]}")
    return paths, clip_embeddings, dino_embeddings, extractor.clip_model


def step_compute_projections(cfg, embedding_dict, skipped=False):
    """Step 2: compute UMAP projections (cached)"""
    print_header("2️⃣ COMPUTING PROJECTIONS")

    if skipped:
        print_info("Skipping projections (--skip-projections)")
        return {}

    projection_engine = ProjectionEngine(cfg)
    all_projections = projection_engine.compute_all_projections(embedding_dict)

    print_success("Computed all projections")
    for name, projs in all_projections.items():
        print_info(f"  {name}: UMAP ({projs['umap'].shape[1]}D + {projs['umap_2d'].shape[1]}D)")
    return all_projections


def step_extract_colors(valid_paths, skipped=False):
    """Step 3: extract average color features"""
    print_header("3️⃣ EXTRACTING COLOR FEATURES (SIMPLIFIED)")

    dominant_colors = []
    color_coords = []

    if skipped:
        print_info("Skipping color extraction (--skip-color)")
        dominant_colors = [(128, 128, 128)] * len(valid_paths)
        color_coords = [[128, 128, 128]] * len(valid_paths)
    else:
        for path in tqdm(valid_paths, desc="Extracting average color", unit="img"):
            try:
                r, g, b = extract_simple_color(path)
                dominant_colors.append((r, g, b))
                color_coords.append([r, g, b])
            except Exception as e:
                print_warning(f"Could not extract color for {Path(path).name}: {e}")
                dominant_colors.append((128, 128, 128))
                color_coords.append([128, 128, 128])

    color_coords = np.array(color_coords, dtype=np.float64)
    # Normalize so each channel contributes equally, then spread the cloud out
    # until no two images overlap. RGB is a small, extremely lumpy space - most
    # of an archive is near-grey - so without this the colour view collapses
    # into a single unreadable blob.
    color_coords = (color_coords - color_coords.mean(axis=0)) / (color_coords.std(axis=0) + 1e-8)
    color_coords = relax_overlaps(
        color_coords * 2.0,
        min_separation=config.projection.min_separation,
        label="color"
    )

    print_success(f"Extracted color features for {len(valid_paths)} images")
    return dominant_colors, color_coords


def step_extract_metadata(cfg, valid_paths, skipped=False):
    """Step 4: extract EXIF and filename metadata"""
    print_header("4️⃣ EXTRACTING METADATA")

    if skipped:
        print_info("Skipping metadata extraction (--skip-metadata)")
        return [{'filename': Path(p).name} for p in valid_paths]

    metadata_extractor = MetadataExtractor(original_folder=cfg.images_original)
    metadata_list = []
    for path in tqdm(valid_paths, desc="Extracting metadata", unit="img"):
        try:
            metadata_list.append(metadata_extractor.extract_all_metadata(path))
        except Exception as e:
            print_warning(f"Could not extract metadata for {Path(path).name}: {e}")
            metadata_list.append({})
    return metadata_list


def coord3d(coords, idx):
    """Extract {x,y,z} from a coords array, defaulting to zeros"""
    if coords is None or coords.shape[0] <= idx:
        return {"x": 0.0, "y": 0.0, "z": 0.0}
    return {
        "x": float(coords[idx, 0]),
        "y": float(coords[idx, 1]),
        "z": float(coords[idx, 2])
    }


def coord2d_xz(coords, idx):
    """Map 2D UMAP (x, y) onto Three.js horizontal plane {x, y: 0, z}"""
    if coords is None or coords.shape[0] <= idx:
        return {"x": 0.0, "y": 0.0, "z": 0.0}
    return {
        "x": float(coords[idx, 0]),
        "y": 0.0,
        "z": float(coords[idx, 1])
    }


def step_export(cfg, valid_paths, dominant_colors, metadata_list,
                all_projections, color_coords, output_path):
    """Step 5: build and write the output JSON"""
    print_header("5️⃣ EXPORTING TO JSON")
    print_info("Building output data structure...")

    output_data = []

    for idx, path in enumerate(valid_paths):
        r, g, b = dominant_colors[idx] if idx < len(dominant_colors) else (128, 128, 128)
        metadata = metadata_list[idx] if idx < len(metadata_list) else {}

        # Filename only: nothing here is inferred about what the image depicts.
        # Optional caption/search sidecars are merged by the viewer.
        search_text = Path(path).stem.lower()
        search_tokens = list(set(search_text.split()))

        clip_projs = all_projections.get('clip', {})
        dino_projs = all_projections.get('dino', {})
        color_projs = all_projections.get('color', {})

        entry = {
            "id": idx,
            "url": f"images/{Path(path).name}",
            "filename": Path(path).name,
            "dominantColor": {
                "r": int(r),
                "g": int(g),
                "b": int(b),
                "hex": f"#{int(r):02x}{int(g):02x}{int(b):02x}"
            },
            "metadata": {
                "filename": metadata.get('filename', ''),
                "hash": metadata.get('hash', ''),
                "dimensions": metadata.get('dimensions', {}),
                "file_stats": metadata.get('file_stats', {}),
                "exif": metadata.get('exif', {}),
                # Author-written description (IPTC IIM and the XMP that carries
                # the same IPTC Core fields). Omitted entirely when the file has
                # none, so archives without it keep the previous catalog shape.
                **({"iptc": metadata["iptc"]} if metadata.get('iptc') else {}),
                **({"xmp": metadata["xmp"]} if metadata.get('xmp') else {}),
            },

            # Search data from filename and metadata
            "search_text": search_text,
            "search_tokens": search_tokens,

            # CLIP + DINO UMAP projections (3D and 2D)
            "umapPos3D": coord3d(clip_projs.get('umap'), idx),
            "umapPos2D": coord2d_xz(clip_projs.get('umap_2d'), idx),
            "dinoUmapPos3D": coord3d(dino_projs.get('umap'), idx),
            "dinoUmapPos2D": coord2d_xz(dino_projs.get('umap_2d'), idx),

            # Color positions (3D RGB cloud + 2D UMAP)
            "colorPos3D": coord3d(color_coords, idx),
            "colorPos2D": coord2d_xz(color_projs.get('umap_2d'), idx),
        }

        output_data.append(entry)

    if not output_data:
        print_warning("No data to export!")
        sys.exit(1)

    output_path.parent.mkdir(parents=True, exist_ok=True)
    with open(output_path, "w") as f:
        json.dump(output_data, f, indent=2)

    print_success(f"Exported {len(output_data)} images to {output_path}")
    print_info(f"File size: {output_path.stat().st_size / (1024 * 1024):.2f} MB")
    return output_data



def step_summary(cfg, valid_paths, output_path, all_projections, start_time):
    """Print summary statistics"""
    print_header("📊 SUMMARY STATISTICS")

    elapsed_time = time.time() - start_time
    hours = int(elapsed_time // 3600)
    minutes = int((elapsed_time % 3600) // 60)
    seconds = int(elapsed_time % 60)

    print(f"✅ Processed: {len(valid_paths)} images")
    print(f"📁 Output file: {output_path}")
    print(f"💾 Cache directory: {cfg.output.output_embeddings}")
    print(f"⏱️  Time taken: {hours}h {minutes}m {seconds}s")

    print(f"\n🤖 Models used:")
    print(f"  - CLIP: {cfg.model.clip_model_name}")
    print(f"  - DINOv2: {cfg.model.dino_model_name}")
    print(f"  - Color: RGB average method")

    print(f"\n📐 Projections:")
    if all_projections:
        print(f"  - UMAP (3D + 2D): n_neighbors={cfg.projection.umap_n_neighbors}, min_dist={cfg.projection.umap_min_dist}")
    else:
        print("  - skipped")

    print(f"\n📝 Next steps:")
    print("1. Start the viewer: python -m uvicorn backend.server:app --reload")
    print(f"2. Open http://localhost:8000/?set={cfg.set_name}")
    print("   (backend/build.py also runs pack.py and prebake_parallax.py)")


def clear_cache(cfg):
    """Delete all cached embeddings and projections"""
    import shutil
    for attr in ("output_embeddings", "projections_cache"):
        path = Path(getattr(cfg.output, attr))
        if path.exists():
            shutil.rmtree(path)
            path.mkdir(parents=True, exist_ok=True)
    print_success("Cleared all caches (embeddings, projections)")


def reset_system(cfg):
    """Reset the entire system: clear catalogs, atlases, caches, and images"""
    import shutil
    print_header("🧹 RESETTING SYSTEM")
    clear_cache(cfg)

    for json_file in (cfg.output.output_json,):
        p = Path(json_file)
        if p.exists():
            p.unlink()
            print_info(f"Removed {p}")

    for folder in (cfg.atlases, cfg.image_folder, cfg.images_original):
        p = Path(folder)
        if p.exists():
            shutil.rmtree(p)
        p.mkdir(parents=True, exist_ok=True)
        print_info(f"Cleaned {folder}/")

    print_success("System reset complete! Ready for new images.")


def prune_cache(cfg, image_paths):
    """Delete cache entries for images no longer in the input folder"""
    removed = prune_embedding_cache(cfg, image_paths)
    print_success(f"Pruned {removed} stale cache entries")


def main():
    start_time = time.time()
    args = build_parser().parse_args()
    cfg = build_config(args)

    print_header("🎨 LATENTSCAPE GENERATOR")
    print(f"Started at: {datetime.now().strftime('%Y-%m-%d %H:%M:%S')}")

    if args.reset:
        reset_system(cfg)
        return

    if args.clear_cache:
        clear_cache(cfg)
        return

    image_paths = find_images(cfg)
    image_paths = apply_limit(image_paths, args.limit, args.seed)
    print(f"\n📸 Found {len(image_paths)} images")
    print_info(f"Set: {cfg.set_name} ({cfg.data_root})")
    print_info(f"Image folder: {cfg.image_folder}")

    if args.prune_cache:
        prune_cache(cfg, image_paths)
        return

    # 1. Embeddings
    valid_paths, clip_embeddings, dino_embeddings, _ = step_extract_embeddings(
        cfg, image_paths, cached_only=args.skip_embeddings)

    # 2. Color (extracted before projections so 2D UMAP is also computed for color)
    dominant_colors, color_coords = step_extract_colors(valid_paths, skipped=args.skip_color)

    # 3. Projections (UMAP 3D + 2D)
    embedding_dict = {'clip': clip_embeddings, 'dino': dino_embeddings, 'color': color_coords}
    all_projections = step_compute_projections(cfg, embedding_dict, skipped=args.skip_projections)

    # 4. Metadata
    metadata_list = step_extract_metadata(cfg, valid_paths, skipped=args.skip_metadata)

    # 5. Export
    output_path = Path(cfg.output.output_json)
    output_data = step_export(cfg, valid_paths, dominant_colors, metadata_list,
                              all_projections, color_coords, output_path)

    # 6. Summary
    step_summary(cfg, valid_paths, output_path, all_projections, start_time)

    print("\n" + "=" * 60)
    print("✨ PROCESS COMPLETE! Happy exploring! 🎨")
    print("=" * 60)


if __name__ == "__main__":
    try:
        main()
    except KeyboardInterrupt:
        print("\n\n⚠️ Process interrupted by user")
        sys.exit(0)
    except Exception as e:
        print(f"\n❌ Error: {e}")
        import traceback
        traceback.print_exc()

        print("\n💡 Quick fixes:")
        print("1. Make sure all images are valid JPG/PNG files")
        print("2. Check that images are not corrupted")
        print("3. Try with fewer images (use --limit)")
        print("4. Clear cache: python backend/main.py --clear-cache")
        print("5. Use --fast for smaller models / faster parameters")

        sys.exit(1)
