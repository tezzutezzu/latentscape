// The Parallax layout worker.
//
// Projecting a custom formula and relaxing it are ~150 ms of arithmetic on 10k
// images: short enough to be worth doing, long enough to drop frames if it ran
// on the main thread. The worker owns the large artifacts (the image rows are
// ~2 MB), so only the finished positions travel back.
//
// Protocol — js/parallax.js is the other end:
//   in   { type: 'init', urls: { meta, words, dots } }
//   in   { type: 'layout', seq, formulaX, formulaY }
//   out  { type: 'layout', seq, positions, distortion }   |  { ..., error }

import {
  wordSpace,
  formulaAxes,
  projectPlane,
  layoutPlane,
  distortionPlane,
  MIN_SEPARATION,
} from './parallax-layout.js';

let urls = null;
let artifacts = null;
let preparing = null;

async function prepare() {
  if (artifacts) return artifacts;
  if (preparing) return preparing;

  preparing = (async () => {
    const [metaResponse, wordsResponse, dotsResponse] = await Promise.all([
      fetch(urls.meta),
      fetch(urls.words),
      fetch(urls.dots),
    ]);
    if (!metaResponse.ok || !wordsResponse.ok || !dotsResponse.ok) {
      throw new Error('Parallax artifacts missing — run python backend/prebake_parallax.py');
    }

    const meta = await metaResponse.json();
    const words = new Float32Array(await wordsResponse.arrayBuffer());
    const dots = new Int16Array(await dotsResponse.arrayBuffer());
    if (dots.length !== meta.count * meta.dims) {
      throw new Error(
        `Parallax rows out of sync (${dots.length} values, expected ${meta.count * meta.dims}) — re-run the bake`
      );
    }

    return {
      meta,
      dots,
      space: wordSpace(words, meta.words, meta.dims),
    };
  })()
    .then((data) => (artifacts = data))
    .catch((error) => {
      preparing = null;
      throw error;
    });

  return preparing;
}

self.addEventListener('message', async (event) => {
  const message = event.data;

  if (message.type === 'init') {
    urls = message.urls;
    // Fetch now, so the first custom formula does not pay for the download.
    prepare().catch(() => {});
    return;
  }

  if (message.type !== 'layout') return;

  try {
    const { meta, dots, space } = await prepare();
    const axes = formulaAxes(message.formulaX, message.formulaY, space, meta.dims);
    const projected = projectPlane(dots, meta.count, meta.dims, meta.scale, axes);
    const positions = layoutPlane(projected, MIN_SEPARATION);
    const distortion = distortionPlane(dots, meta.count, meta.dims, meta.scale, positions);
    self.postMessage(
      { type: 'layout', seq: message.seq, positions, distortion },
      [positions.buffer]
    );
  } catch (error) {
    self.postMessage({
      type: 'layout',
      seq: message.seq,
      error: String(error && error.message ? error.message : error),
    });
  }
});
