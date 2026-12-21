// Client-side Parallax: the archive laid out on a plane of two formula axes.
//
// A Parallax formula projects every image onto one axis built from the
// archive's own vocabulary ("oil on canvas" - "photograph"). The viewer draws
// two of those axes, so a map is a pair of formulas.
//
// The expensive half happens in the pipeline:
//
//   * backend/prebake_parallax.py bakes the vocabulary, the image rows and each
//     preset's *finished* layout — projected, softened and overlap-relaxed in
//     Python, where it takes ~1 s per preset instead of ~17 s in the browser.
//   * Switching a preset is therefore a lookup, and only a custom formula is
//     computed here: a projection (a few ms) plus a planar relaxation (~150 ms
//     on 10k images) run in a worker so the map never freezes.
//
// Artifacts (version 2), all inside the selected set (js/sets.js prefixes the
// path), all fetched on first entry into Parallax rather than at boot:
//
//   output/parallax.json      vocabulary, presets, artifact shape
//   output/parallax_words.bin vocabulary words as r-vectors (float32)
//   output/parallax_dots.bin  every image as an r-vector (int16 + one scale)
//   output/parallax_2d.bin    each preset's finished plane (float32, x/y)

import { dataPath } from './sets.js';

const ARTIFACT_VERSION = 2;

const META_URL = dataPath('output/parallax.json');
const WORDS_URL = dataPath('output/parallax_words.bin');
const DOTS_URL = dataPath('output/parallax_dots.bin');
const LAYOUTS_URL = dataPath('output/parallax_2d.bin');

// Minimum distance between image centres (3-unit quads plus a gutter).
export const MIN_SEPARATION = 4.0;

let artifacts = null;
let loading = null;
let worker = null;
let workerUnavailable = false;
let requestSeq = 0;
const pending = new Map();

/**
 * Fetch what the panel and the presets need: the vocabulary, the preset
 * formulas and one finished layout per preset. The image rows stay in the
 * worker, so the 2 MB they weigh never reach the main thread.
 *
 * @returns {Promise<{meta: object, layouts: Map<string, Float32Array>}>}
 */
export function ensureParallax() {
  if (artifacts) return Promise.resolve(artifacts);
  if (loading) return loading;

  loading = (async () => {
    const [metaResponse, layoutsResponse] = await Promise.all([
      fetch(META_URL),
      fetch(LAYOUTS_URL),
    ]);
    if (!metaResponse.ok || !layoutsResponse.ok) {
      throw new Error(
        'Parallax artifacts missing — run python backend/prebake_parallax.py'
      );
    }

    const meta = await metaResponse.json();
    if (meta.version !== ARTIFACT_VERSION) {
      throw new Error(
        `Parallax artifacts are version ${meta.version}, expected ${ARTIFACT_VERSION} — re-run the bake`
      );
    }

    const flat = new Float32Array(await layoutsResponse.arrayBuffer());
    const stride = meta.count * 2;
    if (flat.length !== meta.layouts.length * stride) {
      throw new Error(
        `Parallax layouts out of sync (${flat.length} values, expected ${meta.layouts.length * stride}) — re-run the bake`
      );
    }

    const layouts = new Map();
    meta.layouts.forEach((name, i) => {
      layouts.set(name, flat.subarray(i * stride, (i + 1) * stride));
    });

    return { meta, layouts };
  })()
    .then((data) => (artifacts = data))
    .catch((error) => {
      // Let a later attempt retry rather than caching the failure.
      loading = null;
      throw error;
    });

  return loading;
}

/** Vocabulary and presets the Parallax panel should offer. */
export async function loadParallaxVocabulary() {
  const { meta } = await ensureParallax();
  return { words: meta.words, presets: meta.presets };
}

/**
 * Lay the archive out on the plane of two formulas.
 *
 * A preset resolves to its baked layout; anything else is projected and
 * relaxed in the worker, so the caller always gets positions without ever
 * blocking on the relaxation.
 *
 * @param {string} formulaX e.g. '"portrait" - "landscape"'
 * @param {string} formulaY
 * @returns {Promise<{positions: Float32Array|Float64Array|null, distortion: number,
 *                    preset: string|null, error?: string}>}
 */
export async function layoutFor(formulaX, formulaY) {
  if (!formulaX || !formulaY) {
    return { positions: null, distortion: 0, preset: null, error: 'Missing axis' };
  }

  let meta;
  let layouts;
  try {
    ({ meta, layouts } = await ensureParallax());
  } catch (error) {
    return { positions: null, distortion: 0, preset: null, error: error.message };
  }

  for (const name of meta.layouts) {
    const preset = meta.presets[name];
    if (preset && preset.x === formulaX && preset.y === formulaY) {
      return {
        positions: layouts.get(name),
        distortion: meta.distortions[name] || 0,
        preset: name,
      };
    }
  }

  try {
    const result = await customLayout(formulaX, formulaY);
    return { ...result, preset: null };
  } catch (error) {
    return { positions: null, distortion: 0, preset: null, error: error.message };
  }
}

/** Project + relax a formula pair away from the main thread. */
function customLayout(formulaX, formulaY) {
  const target = ensureWorker();
  if (!target) return inlineCustomLayout(formulaX, formulaY);

  const seq = ++requestSeq;
  return new Promise((resolve, reject) => {
    pending.set(seq, { resolve, reject });
    target.postMessage({ type: 'layout', seq, formulaX, formulaY });
  });
}

function ensureWorker() {
  if (workerUnavailable) return null;
  if (worker) return worker;
  if (typeof Worker === 'undefined') {
    workerUnavailable = true;
    return null;
  }

  try {
    worker = new Worker(new URL('./parallax-layout.worker.js', import.meta.url), {
      type: 'module',
    });
  } catch {
    worker = null;
    workerUnavailable = true;
    return null;
  }

  worker.addEventListener('message', (event) => {
    const message = event.data;
    if (message.type !== 'layout') return;
    const request = pending.get(message.seq);
    if (!request) return;
    pending.delete(message.seq);
    if (message.error) request.reject(new Error(message.error));
    else request.resolve({ positions: message.positions, distortion: message.distortion });
  });

  // A worker that dies cannot answer anything: fail what is pending and let
  // later formulas take the inline path, which needs no worker at all.
  worker.addEventListener('error', () => {
    const waiting = [...pending.values()];
    pending.clear();
    worker = null;
    workerUnavailable = true;
    for (const request of waiting) request.reject(new Error('Parallax worker failed'));
  });

  worker.postMessage({
    type: 'init',
    // Absolute: a worker resolves relative URLs against its own script, not the
    // page, so `./sets/...` would look under /js/.
    urls: {
      meta: new URL(META_URL, document.baseURI).href,
      words: new URL(WORDS_URL, document.baseURI).href,
      dots: new URL(DOTS_URL, document.baseURI).href,
    },
  });
  return worker;
}

/**
 * The same computation without a worker, for hosts that refuse to start one
 * (`file://`, a restrictive CSP). It blocks while it runs, which is exactly why
 * the worker exists — but the layout is still correct.
 */
async function inlineCustomLayout(formulaX, formulaY) {
  const { meta } = await ensureParallax();
  const [wordsResponse, dotsResponse] = await Promise.all([
    fetch(WORDS_URL),
    fetch(DOTS_URL),
  ]);
  if (!wordsResponse.ok || !dotsResponse.ok) {
    throw new Error('Parallax artifacts missing — re-run the bake');
  }

  const [{ wordSpace, formulaAxes, projectPlane, layoutPlane, distortionPlane }, words, dots] =
    await Promise.all([
      import('./parallax-layout.js'),
      wordsResponse.arrayBuffer().then((buffer) => new Float32Array(buffer)),
      dotsResponse.arrayBuffer().then((buffer) => new Int16Array(buffer)),
    ]);

  const space = wordSpace(words, meta.words, meta.dims);
  const axes = formulaAxes(formulaX, formulaY, space, meta.dims);
  const projected = projectPlane(dots, meta.count, meta.dims, meta.scale, axes);
  const positions = layoutPlane(projected, MIN_SEPARATION);
  const distortion = distortionPlane(dots, meta.count, meta.dims, meta.scale, positions);
  return { positions, distortion };
}
