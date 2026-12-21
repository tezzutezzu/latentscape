// The maths behind Parallax: formula parsing, projection onto the plane, the
// planar layout and its distortion score.
//
// Everything here is pure — no DOM, no fetch — so the same code runs in the
// browser's Parallax worker, in its inline fallback and under node --test.
//
// The vocabulary and the image rows arrive as artifacts baked by
// backend/prebake_parallax.py, both expressed in an orthonormal basis of the
// vocabulary's span. Because that basis is orthonormal, projecting here is
// plain vector arithmetic: norms, dot products and Gram-Schmidt behave exactly
// as they do in the original 512 dimensions.

import { relaxPlane } from './parallax-relax.js';

// Landscape spread per axis (world units), matching prebake_parallax.standardize.
export const TARGET_SPREAD = 60.0;

// Minimum distance between image centres; quads are IMAGE_SIZE (3.0) wide.
export const MIN_SEPARATION = 4.0;

// Points sampled for the distortion metric; same sample size as the bake.
export const DISTORTION_SAMPLES = 500;

// Words the parser reserves as function names, mirroring parallax.py.
const FUNCTIONS = new Set(['avg', 'norm', 'ortho', 'tag', 'img', 'text']);

// Anything allowed in an unquoted token. Python uses str.isalnum(), which is
// Unicode-aware, so tokens with accents must survive too.
const TOKEN_CHAR = /[\p{L}\p{N}_.:]/u;
const NUMBER = /^\d+(\.\d+)?$/;

/**
 * Unpack the vocabulary into a Float64Array of r-vectors (row-major).
 *
 * @param {Float32Array} wordDirs Flat (words × dims) array, as shipped.
 * @param {string[]} words
 * @param {number} dims
 * @returns {{vectors: Float64Array, index: Map<string, number>}}
 */
export function wordSpace(wordDirs, words, dims) {
  const vectors = new Float64Array(wordDirs.length);
  for (let i = 0; i < wordDirs.length; i++) vectors[i] = wordDirs[i];
  return { vectors, index: new Map(words.map((word, i) => [word, i])) };
}

/**
 * Evaluate one formula into a direction vector in word space.
 *
 * A port of parallax.py's FormulaParser, except that a text term resolves to a
 * baked word vector instead of a CLIP text embedding, and `img(...)` selectors
 * are rejected — the UI can only produce vocabulary words.
 */
export function parseFormula(expr, wordSpaceData, dims) {
  const tokens = tokenize(expr);
  if (!tokens.length) throw new Error(`Empty formula expression: '${expr}'`);

  const { vectors, index } = wordSpaceData;
  const resolver = (kind, value) => {
    if (kind !== 'text' && kind !== 'tag') {
      throw new Error(`'${kind}(...)' is not available in the browser build`);
    }
    const at = index.get(value) ?? index.get(value.toLowerCase());
    if (at === undefined) {
      throw new Error(`Unknown word "${value}" — rebuild the Parallax artifacts`);
    }
    return vectors.slice(at * dims, (at + 1) * dims);
  };

  const parsed = parseExpression(tokens, 0, resolver);
  if (parsed.pos !== tokens.length) {
    throw new Error(`Could not parse formula: '${expr}'`);
  }
  if (typeof parsed.value === 'number') {
    throw new Error(`Formula '${expr}' does not name a word`);
  }
  return parsed.value;
}

/**
 * Turn two formulas into orthonormal axes.
 *
 * Gram-Schmidt over the pair: the second axis keeps only what is perpendicular
 * to the first, so the plane's coordinates are independent.
 */
export function formulaAxes(formulaX, formulaY, wordSpaceData, dims) {
  const vx = parseFormula(formulaX, wordSpaceData, dims);
  const vy = parseFormula(formulaY, wordSpaceData, dims);

  const ux = normalize(vx);
  const vyPrime = subtract(vy, scale(ux, dotProduct(vy, ux)));
  return [ux, normalize(vyPrime)];
}

/**
 * Project every image onto the two axes, as a flat (n * 2) array.
 *
 * @param {Int16Array} dots     Flat (n × dims) image rows, quantised.
 * @param {number} count
 * @param {number} dims
 * @param {number} scale        The single scale `dots` were divided by.
 * @param {Float64Array[]} axes
 * @returns {Float64Array} Interleaved x, y — not yet standardised.
 */
export function projectPlane(dots, count, dims, scale, [ux, uy]) {
  const coords = new Float64Array(count * 2);
  for (let i = 0; i < count; i++) {
    const base = i * dims;
    let x = 0;
    let y = 0;
    for (let d = 0; d < dims; d++) {
      const value = dots[base + d];
      x += value * ux[d];
      y += value * uy[d];
    }
    coords[i * 2] = x * scale;
    coords[i * 2 + 1] = y * scale;
  }
  return coords;
}

/**
 * The browser's half of the layout pipeline: standardise, soften, relax.
 *
 * The presets go through the same three steps at bake time
 * (prebake_parallax.layout_2d), so a custom formula lands on a plane built the
 * same way as a preset's.
 *
 * @param {Float64Array} coords Interleaved projected coordinates.
 * @param {number} minSeparation
 * @returns {Float64Array} Interleaved plane positions.
 */
export function layoutPlane(coords, minSeparation = MIN_SEPARATION) {
  return relaxPlane(softenPlane(standardizePlane(coords)), minSeparation);
}

/** z-score each axis, then scale to the landscape's 60-unit spread. */
function standardizePlane(coords) {
  const n = coords.length >> 1;
  const out = new Float64Array(coords.length);

  for (let axis = 0; axis < 2; axis++) {
    let mean = 0;
    for (let i = 0; i < n; i++) mean += coords[i * 2 + axis];
    mean /= n;

    let sumSquares = 0;
    for (let i = 0; i < n; i++) {
      const delta = coords[i * 2 + axis] - mean;
      sumSquares += delta * delta;
    }
    // Population standard deviation, matching numpy's default.
    const std = Math.sqrt(sumSquares / n);
    const divisor = std < 1e-6 ? 1 : std;
    for (let i = 0; i < n; i++) {
      out[i * 2 + axis] = ((coords[i * 2 + axis] - mean) / divisor) * TARGET_SPREAD;
    }
  }
  return out;
}

// Knee of the axis compression, in world units. Inside ±AXIS_SOFTEN the mapping
// is almost linear (the layout stays metric); beyond it the sparse tail is
// compressed logarithmically instead of stretching the whole sheet.
export const AXIS_SOFTEN = 25.0;

/** Compress the sparse tail of each axis, keeping the core almost metric. */
function softenPlane(coords) {
  const n = coords.length >> 1;
  const out = new Float64Array(coords.length);
  const axis = new Float64Array(n);

  for (let a = 0; a < 2; a++) {
    for (let i = 0; i < n; i++) axis[i] = coords[i * 2 + a];
    const median = medianOf(axis);
    for (let i = 0; i < n; i++) {
      out[i * 2 + a] = Math.asinh((axis[i] - median) / AXIS_SOFTEN) * AXIS_SOFTEN;
    }
  }
  return out;
}

function medianOf(values) {
  const sorted = Float64Array.from(values).sort();
  return sorted.length ? sorted[sorted.length >> 1] : 0;
}

/**
 * How well the plane preserves word-space distances.
 *
 * 0 = perfect preservation, 1 = high distortion. Deterministic stride sampling
 * (the reference used an unseeded random sample, which made the badge jitter
 * between identical formulas). Mirrors prebake_parallax.layout_distortion.
 *
 * @param {Int16Array} dots
 * @param {number} count
 * @param {number} dims
 * @param {number} scale
 * @param {Float64Array} coords Interleaved plane positions.
 * @param {number} sampleSize
 * @returns {number}
 */
export function distortionPlane(dots, count, dims, scale, coords, sampleSize = DISTORTION_SAMPLES) {
  if (count < 3) return 0;

  const sample = Math.min(count, sampleSize);
  const unit = [];
  for (let k = 0; k < sample; k++) {
    const index = Math.floor((k * count) / sample);
    const base = index * dims;
    const vector = new Float64Array(dims);
    let length = 0;
    for (let d = 0; d < dims; d++) {
      vector[d] = dots[base + d] * scale;
      length += vector[d] * vector[d];
    }
    length = Math.sqrt(length) + 1e-8;
    for (let d = 0; d < dims; d++) vector[d] /= length;
    unit.push(vector);
  }

  const pairs = sample * sample;
  const original = new Float64Array(pairs);
  const projected = new Float64Array(pairs);
  let maxOriginal = 0;
  let maxProjected = 0;

  for (let a = 0; a < sample; a++) {
    for (let b = 0; b < sample; b++) {
      const slot = a * sample + b;

      let similarity = 0;
      for (let d = 0; d < dims; d++) similarity += unit[a][d] * unit[b][d];
      original[slot] = 1 - similarity;
      if (original[slot] > maxOriginal) maxOriginal = original[slot];

      const pa = Math.floor((a * count) / sample) * 2;
      const pb = Math.floor((b * count) / sample) * 2;
      const dx = coords[pa] - coords[pb];
      const dy = coords[pa + 1] - coords[pb + 1];
      projected[slot] = Math.sqrt(dx * dx + dy * dy);
      if (projected[slot] > maxProjected) maxProjected = projected[slot];
    }
  }

  maxOriginal = maxOriginal > 0 ? maxOriginal : 1;
  maxProjected = maxProjected > 0 ? maxProjected : 1;

  let sum = 0;
  for (let i = 0; i < pairs; i++) {
    const delta = original[i] / maxOriginal - projected[i] / maxProjected;
    sum += delta * delta;
  }
  return Math.min(1, Math.max(0, Math.sqrt(sum / pairs)));
}

// ---------------------------------------------------------------------------
// Formula parsing
// ---------------------------------------------------------------------------

function tokenize(expr) {
  const tokens = [];
  const text = String(expr).trim();
  let i = 0;

  while (i < text.length) {
    const char = text[i];

    if (/\s/.test(char)) {
      i++;
      continue;
    }
    if ('+-*/(),'.includes(char)) {
      tokens.push({ type: 'OP', value: char });
      i++;
      continue;
    }
    if (char === '"' || char === "'") {
      const quote = char;
      i++;
      const start = i;
      while (i < text.length && text[i] !== quote) i++;
      tokens.push({ type: 'TEXT', value: text.slice(start, i) });
      i++;
      continue;
    }
    if (TOKEN_CHAR.test(char)) {
      const start = i;
      while (i < text.length && TOKEN_CHAR.test(text[i])) i++;
      const value = text.slice(start, i);
      const lower = value.toLowerCase();
      if (FUNCTIONS.has(lower)) tokens.push({ type: 'FUNC', value: lower });
      else if (NUMBER.test(value)) tokens.push({ type: 'NUMBER', value });
      else tokens.push({ type: 'TEXT', value });
      continue;
    }
    i++;
  }
  return tokens;
}

function parseExpression(tokens, pos, resolver) {
  let { value, pos: next } = parseTerm(tokens, pos, resolver);

  while (next < tokens.length && tokens[next].type === 'OP' &&
         (tokens[next].value === '+' || tokens[next].value === '-')) {
    const op = tokens[next].value;
    const right = parseTerm(tokens, next + 1, resolver);
    value = op === '+' ? add(value, right.value) : subtract(value, right.value);
    next = right.pos;
  }

  return { value, pos: next };
}

function parseTerm(tokens, pos, resolver) {
  let { value, pos: next } = parseFactor(tokens, pos, resolver);

  while (next < tokens.length && tokens[next].type === 'OP' &&
         (tokens[next].value === '*' || tokens[next].value === '/')) {
    const op = tokens[next].value;
    const right = parseFactor(tokens, next + 1, resolver);
    // Mirrors the reference: a vector on the right is used as its magnitude.
    const scalar = typeof right.value === 'number' ? right.value : norm(right.value);
    const factor = op === '*' ? scalar : 1 / safeDivisor(scalar);
    value = typeof value === 'number' ? value * factor : scale(value, factor);
    next = right.pos;
  }

  return { value, pos: next };
}

function parseFactor(tokens, pos, resolver) {
  if (pos >= tokens.length) throw new Error('Unexpected end of expression');
  const token = tokens[pos];

  if (token.type === 'NUMBER') {
    return { value: parseFloat(token.value), pos: pos + 1 };
  }

  if (token.type === 'OP' && token.value === '(') {
    const inner = parseExpression(tokens, pos + 1, resolver);
    if (inner.pos < tokens.length && tokens[inner.pos].value === ')') {
      return { value: inner.value, pos: inner.pos + 1 };
    }
    return inner;
  }

  if (token.type === 'OP' && token.value === '-') {
    const operand = parseFactor(tokens, pos + 1, resolver);
    return {
      value: typeof operand.value === 'number'
        ? -operand.value
        : scale(operand.value, -1),
      pos: operand.pos,
    };
  }

  if (token.type === 'FUNC') {
    return parseFunction(token.value, tokens, pos, resolver);
  }

  if (token.type === 'TEXT') {
    return { value: resolver('text', token.value), pos: pos + 1 };
  }

  throw new Error(`Unrecognized token: ${token.value}`);
}

function parseFunction(name, tokens, pos, resolver) {
  if (name === 'tag' || name === 'img' || name === 'text') {
    if (pos + 1 < tokens.length && tokens[pos + 1].value === '(') {
      const arg = tokens[pos + 2];
      return { value: resolver(name, arg.value), pos: pos + 4 };
    }
    throw new Error(`Function ${name} expects parentheses (arg)`);
  }

  if (pos + 1 >= tokens.length || tokens[pos + 1].value !== '(') {
    throw new Error(`Function ${name} expects parentheses (arg)`);
  }

  let cursor = pos + 2;
  const args = [];
  while (cursor < tokens.length &&
         !(tokens[cursor].type === 'OP' && tokens[cursor].value === ')')) {
    const arg = parseExpression(tokens, cursor, resolver);
    args.push(arg.value);
    cursor = arg.pos;
    if (cursor < tokens.length && tokens[cursor].value === ',') cursor++;
  }
  cursor++; // skip the closing ')'

  if (name === 'avg') {
    if (!args.length) throw new Error('avg() requires at least one argument');
    const total = new Float64Array(args[0].length);
    for (const arg of args) {
      for (let i = 0; i < total.length; i++) total[i] += arg[i];
    }
    for (let i = 0; i < total.length; i++) total[i] /= args.length;
    return { value: total, pos: cursor };
  }

  if (name === 'norm') {
    return { value: normalize(args[0]), pos: cursor };
  }

  if (name === 'ortho') {
    const [v, u] = args;
    const unit = normalize(u);
    const projection = dotProduct(v, unit);
    const result = new Float64Array(v.length);
    for (let i = 0; i < result.length; i++) result[i] = v[i] - projection * unit[i];
    return { value: result, pos: cursor };
  }

  throw new Error(`Unknown function: ${name}`);
}

// ---------------------------------------------------------------------------
// Vector helpers
//
// Vectors are Float64Arrays of equal length. Plain Euclidean maths is correct
// here because the baked basis is orthonormal.
// ---------------------------------------------------------------------------

function dotProduct(a, b) {
  let sum = 0;
  for (let i = 0; i < a.length; i++) sum += a[i] * b[i];
  return sum;
}

function norm(a) {
  return Math.sqrt(dotProduct(a, a));
}

function normalize(a) {
  const length = norm(a);
  if (!(length > 1e-8)) return a;
  return scale(a, 1 / length);
}

function add(a, b) {
  requireVectors(a, b, 'add');
  const result = new Float64Array(a.length);
  for (let i = 0; i < result.length; i++) result[i] = a[i] + b[i];
  return result;
}

function subtract(a, b) {
  requireVectors(a, b, 'subtract');
  const result = new Float64Array(a.length);
  for (let i = 0; i < result.length; i++) result[i] = a[i] - b[i];
  return result;
}

function scale(a, factor) {
  const result = new Float64Array(a.length);
  for (let i = 0; i < result.length; i++) result[i] = a[i] * factor;
  return result;
}

function requireVectors(a, b, operation) {
  if (typeof a === 'number' || typeof b === 'number') {
    throw new Error(`Cannot ${operation} a number and a direction`);
  }
}

function safeDivisor(value) {
  return Math.abs(value) > 1e-8 ? value : 1e-8;
}
