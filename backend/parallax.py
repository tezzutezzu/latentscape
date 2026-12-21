"""
Parallax Engine: Visualizing and Understanding Embedding Spaces via Algebraic Formulae
Based on Parallax (arXiv:1905.12099 / uber-research/parallax)
"""

import re
import math
import hashlib
import numpy as np
from typing import Dict, List, Tuple, Any, Optional, Callable
import torch

from config import Config
from layout import relax_overlaps, DEFAULT_MIN_SEPARATION


class FormulaParser:
    """Tokenizer and evaluator for Parallax algebraic vector expressions.

    Supported syntax:
    - Quoted text strings: "portrait", 'landscape' -> CLIP text embedding
    - Tag selectors: tag("monochrome"), tag("oil painting")
    - Image selectors: img(0), img("photo_1.jpg") -> Image embedding vector
    - Operators: +, -, *, / (scalar multiplication/division)
    - Functions: avg(v1, v2, ...), norm(v), ortho(v, u)
    """

    def __init__(self, vector_resolver: Callable[[str, str], np.ndarray]):
        """
        vector_resolver(term_type, value) -> np.ndarray (vector)
        term_type: 'text', 'tag', 'img'
        """
        self.vector_resolver = vector_resolver

    def tokenize(self, expr: str) -> List[Tuple[str, str]]:
        """Tokenize expression into (type, value) tuples."""
        tokens = []
        i = 0
        expr = expr.strip()
        while i < len(expr):
            ch = expr[i]
            if ch.isspace():
                i += 1
                continue
            if ch in "+-*/(),":
                tokens.append(("OP", ch))
                i += 1
                continue
            if ch in '"\'':
                quote = ch
                i += 1
                start = i
                while i < len(expr) and expr[i] != quote:
                    i += 1
                val = expr[start:i]
                i += 1  # skip closing quote
                tokens.append(("TEXT", val))
                continue
            if ch.isalnum() or ch in "_.:":
                start = i
                while i < len(expr) and (expr[i].isalnum() or expr[i] in "_.:"):
                    i += 1
                val = expr[start:i]
                if val.lower() in ("avg", "norm", "ortho", "tag", "img", "text"):
                    tokens.append(("FUNC", val.lower()))
                elif val.replace(".", "", 1).isdigit():
                    tokens.append(("NUMBER", val))
                else:
                    tokens.append(("TEXT", val))
                continue
            i += 1
        return tokens

    def parse_and_evaluate(self, expr: str) -> np.ndarray:
        """Parse formula string and return resultant direction vector."""
        tokens = self.tokenize(expr)
        if not tokens:
            raise ValueError(f"Empty formula expression: '{expr}'")
        
        vec, pos = self._parse_expr(tokens, 0)
        return vec

    def _parse_expr(self, tokens: List[Tuple[str, str]], pos: int) -> Tuple[np.ndarray, int]:
        vec, pos = self._parse_term(tokens, pos)
        while pos < len(tokens) and tokens[pos][0] == "OP" and tokens[pos][1] in ("+", "-"):
            op = tokens[pos][1]
            right, pos = self._parse_term(tokens, pos + 1)
            if op == "+":
                vec = vec + right
            else:
                vec = vec - right
        return vec, pos

    def _parse_term(self, tokens: List[Tuple[str, str]], pos: int) -> Tuple[np.ndarray, int]:
        vec, pos = self._parse_factor(tokens, pos)
        while pos < len(tokens) and tokens[pos][0] == "OP" and tokens[pos][1] in ("*", "/"):
            op = tokens[pos][1]
            right_val, pos = self._parse_factor(tokens, pos + 1)
            # If right factor is a scalar
            if isinstance(right_val, (int, float)):
                scalar = float(right_val)
            elif isinstance(right_val, np.ndarray) and right_val.size == 1:
                scalar = float(right_val.item())
            else:
                scalar = float(np.linalg.norm(right_val))
            
            if op == "*":
                vec = vec * scalar
            else:
                vec = vec / (scalar if abs(scalar) > 1e-8 else 1e-8)
        return vec, pos

    def _parse_factor(self, tokens: List[Tuple[str, str]], pos: int) -> Tuple[Any, int]:
        if pos >= len(tokens):
            raise ValueError("Unexpected end of expression")
        
        tok_type, tok_val = tokens[pos]

        if tok_type == "NUMBER":
            return float(tok_val), pos + 1

        if tok_type == "OP" and tok_val == "(":
            vec, pos = self._parse_expr(tokens, pos + 1)
            if pos < len(tokens) and tokens[pos][0] == "OP" and tokens[pos][1] == ")":
                return vec, pos + 1
            return vec, pos

        if tok_type == "OP" and tok_val == "-":
            vec, pos = self._parse_factor(tokens, pos + 1)
            return -vec, pos

        if tok_type == "FUNC":
            func_name = tok_val
            if func_name in ("tag", "img", "text"):
                # Selector like tag("monochrome") or img(0)
                if pos + 1 < len(tokens) and tokens[pos + 1][1] == "(":
                    val_tok = tokens[pos + 2]
                    arg_val = val_tok[1]
                    pos_end = pos + 4  # FUNC ( VAL )
                    vec = self.vector_resolver(func_name, arg_val)
                    return vec, pos_end
                else:
                    raise ValueError(f"Function {func_name} expects parentheses (arg)")
            
            if func_name in ("avg", "norm", "ortho"):
                if pos + 1 < len(tokens) and tokens[pos + 1][1] == "(":
                    pos = pos + 2
                    args = []
                    while pos < len(tokens) and not (tokens[pos][0] == "OP" and tokens[pos][1] == ")"):
                        arg, pos = self._parse_expr(tokens, pos)
                        args.append(arg)
                        if pos < len(tokens) and tokens[pos][0] == "OP" and tokens[pos][1] == ",":
                            pos += 1
                    pos += 1  # skip closing ')'
                    
                    if func_name == "avg":
                        if not args:
                            raise ValueError("avg() requires at least one argument")
                        return np.mean(args, axis=0), pos
                    elif func_name == "norm":
                        v = args[0]
                        norm_val = np.linalg.norm(v)
                        return v / (norm_val if norm_val > 1e-8 else 1.0), pos
                    elif func_name == "ortho":
                        v, u = args[0], args[1]
                        u_unit = u / (np.linalg.norm(u) if np.linalg.norm(u) > 1e-8 else 1.0)
                        return v - np.dot(v, u_unit) * u_unit, pos

        if tok_type == "TEXT":
            # Default text term resolved via text encoder
            vec = self.vector_resolver("text", tok_val)
            return vec, pos + 1

        raise ValueError(f"Unrecognized token: {tok_val}")


def gram_schmidt_orthogonalization(vx: np.ndarray, vy: np.ndarray, vz: np.ndarray) -> Tuple[np.ndarray, np.ndarray, np.ndarray]:
    """Gram-Schmidt orthogonalization for 3 direction vectors."""
    ux = vx / (np.linalg.norm(vx) if np.linalg.norm(vx) > 1e-8 else 1.0)
    
    vy_prime = vy - np.dot(vy, ux) * ux
    uy = vy_prime / (np.linalg.norm(vy_prime) if np.linalg.norm(vy_prime) > 1e-8 else 1.0)
    
    vz_prime = vz - np.dot(vz, ux) * ux - np.dot(vz, uy) * uy
    uz = vz_prime / (np.linalg.norm(vz_prime) if np.linalg.norm(vz_prime) > 1e-8 else 1.0)
    
    return ux, uy, uz


def calculate_distortion(embeddings: np.ndarray, projected_3d: np.ndarray, sample_size: int = 500) -> float:
    """Calculate distance preservation distortion between high-dim embeddings and projected 3D coords.
    
    Returns distortion score (0.0 = perfect preservation, 1.0 = high distortion).
    """
    n = embeddings.shape[0]
    if n < 3:
        return 0.0
    
    indices = np.random.choice(n, size=min(n, sample_size), replace=False)
    sub_emb = embeddings[indices]
    sub_proj = projected_3d[indices]

    # Pairwise cosine distances in original space
    sub_emb_norm = sub_emb / (np.linalg.norm(sub_emb, axis=1, keepdims=True) + 1e-8)
    dist_orig = 1.0 - np.dot(sub_emb_norm, sub_emb_norm.T)

    # Pairwise Euclidean distances in 3D projection space
    diff = sub_proj[:, np.newaxis, :] - sub_proj[np.newaxis, :, :]
    dist_proj = np.sqrt(np.sum(diff ** 2, axis=-1))

    # Normalize distances for comparison
    max_orig = np.max(dist_orig) if np.max(dist_orig) > 0 else 1.0
    max_proj = np.max(dist_proj) if np.max(dist_proj) > 0 else 1.0
    
    norm_orig = dist_orig / max_orig
    norm_proj = dist_proj / max_proj

    # Root Mean Square Error (RMSE)
    distortion = np.sqrt(np.mean((norm_orig - norm_proj) ** 2))
    return float(np.clip(distortion, 0.0, 1.0))


class ParallaxEngine:
    """Parallax Projection Engine for generating interpretable algebraic projections."""

    def __init__(self, config: Config, clip_model=None):
        self.config = config
        self.clip_model = clip_model
        self.device = torch.device("cuda" if torch.cuda.is_available() else "mps" if torch.backends.mps.is_available() else "cpu")
        self.text_cache: Dict[str, np.ndarray] = {}

    def get_text_embedding(self, text: str) -> np.ndarray:
        """Encode text prompt using CLIP text encoder."""
        if text in self.text_cache:
            return self.text_cache[text]

        if self.clip_model is not None:
            try:
                import open_clip
                tokens = open_clip.tokenize([f"a photo of {text}"]).to(self.device)
                with torch.no_grad():
                    text_features = self.clip_model.encode_text(tokens)
                    text_features = torch.nn.functional.normalize(text_features, dim=-1)
                    vec = text_features.cpu().numpy().squeeze()
                    self.text_cache[text] = vec
                    return vec
            except Exception as e:
                print(f"⚠️ Text encoding fallback for '{text}': {e}")
        
        print(f"⚠️ Text encoder unavailable, using fallback for '{text}'")
        # Fallback pseudo-random reproducible vector if text encoder unavailable
        h = int(hashlib.md5(text.encode()).hexdigest(), 16)
        np.random.seed(h % (2**32))
        vec = np.random.randn(512)
        vec = vec / np.linalg.norm(vec)
        self.text_cache[text] = vec
        return vec

    def project_formula(self, formula_x: str, formula_y: str, formula_z: str,
                        embeddings: np.ndarray,
                        image_records: List[Dict[str, Any]],
                        gram_schmidt: bool = True,
                        min_separation: float = DEFAULT_MIN_SEPARATION) -> Tuple[np.ndarray, float]:
        """Project high-dimensional embeddings onto algebraic formula axes X, Y, Z."""
        
        # Build resolver for symbols
        filename_map = {rec.get("filename", ""): i for i, rec in enumerate(image_records)}
        
        def vector_resolver(term_type: str, value: str) -> np.ndarray:
            if term_type == "text":
                return self.get_text_embedding(value)
            elif term_type == "img":
                if value.isdigit():
                    idx = int(value)
                    if 0 <= idx < len(embeddings):
                        return embeddings[idx]
                elif value in filename_map:
                    return embeddings[filename_map[value]]
                raise ValueError(f"Image '{value}' not found")
            elif term_type == "tag":
                return self.get_text_embedding(value)
            return self.get_text_embedding(value)

        parser = FormulaParser(vector_resolver)

        vx = parser.parse_and_evaluate(formula_x)
        vy = parser.parse_and_evaluate(formula_y)
        vz = parser.parse_and_evaluate(formula_z)

        if gram_schmidt:
            ux, uy, uz = gram_schmidt_orthogonalization(vx, vy, vz)
        else:
            ux = vx / (np.linalg.norm(vx) + 1e-8)
            uy = vy / (np.linalg.norm(vy) + 1e-8)
            uz = vz / (np.linalg.norm(vz) + 1e-8)

        # Ensure embedding norm
        emb_norm = embeddings / (np.linalg.norm(embeddings, axis=1, keepdims=True) + 1e-8)

        # Dot product projections
        px = np.dot(emb_norm, ux)
        py = np.dot(emb_norm, uy)
        pz = np.dot(emb_norm, uz)

        coords = np.column_stack([px, py, pz])

        # Standardize coordinates via z-score normalization (subtract mean, divide by std)
        # and scale to target landscape spread (e.g., spread factor 60.0) to eliminate clumping
        means = coords.mean(axis=0)
        stds = coords.std(axis=0)
        stds = np.where(stds < 1e-6, 1.0, stds)

        target_spread = 60.0
        coords = ((coords - means) / stds) * target_spread

        # A z-score only fixes the *global* spread. A formula whose axes barely
        # discriminate still piles images on top of each other locally, so push
        # any remaining collisions apart before handing the layout to the client.
        coords = relax_overlaps(coords, min_separation=min_separation,
                                verbose=False, label="parallax")

        # Measured after relaxation so the figure describes the layout the user
        # actually sees.
        distortion = calculate_distortion(embeddings, coords)
        return coords, distortion
