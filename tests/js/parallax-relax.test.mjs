// js/parallax-relax.js is the only thing standing between a projection and a
// readable plane: it is what turns "ten thousand images on one spot" into a
// map. Its two promises are checked here — no pair left inside the separation,
// and a deterministic result for coincident points.
import test from 'node:test';
import assert from 'node:assert/strict';

import { relaxPlane } from '../../js/parallax-relax.js';

const SEPARATION = 4;

/** Every pair closer than `separation`, counted with a plain grid. */
function overlappingPairs(coords, separation) {
  const n = coords.length >> 1;
  const cells = new Map();
  const key = (x, y) => `${x},${y}`;

  for (let i = 0; i < n; i++) {
    const k = key(Math.floor(coords[i * 2] / separation), Math.floor(coords[i * 2 + 1] / separation));
    const bucket = cells.get(k);
    if (bucket) bucket.push(i);
    else cells.set(k, [i]);
  }

  let pairs = 0;
  for (let i = 0; i < n; i++) {
    const gx = Math.floor(coords[i * 2] / separation);
    const gy = Math.floor(coords[i * 2 + 1] / separation);
    for (let ox = -1; ox <= 1; ox++) {
      for (let oy = -1; oy <= 1; oy++) {
        const bucket = cells.get(key(gx + ox, gy + oy));
        if (!bucket) continue;
        for (const j of bucket) {
          if (j <= i) continue;
          const dx = coords[j * 2] - coords[i * 2];
          const dy = coords[j * 2 + 1] - coords[i * 2 + 1];
          if (dx * dx + dy * dy <= separation * separation) pairs++;
        }
      }
    }
  }
  return pairs;
}

/** A dense, lopsided cloud — the shape a formula projection really has. */
function denseCloud(n) {
  const coords = new Float64Array(n * 2);
  for (let i = 0; i < n; i++) {
    const t = i / n;
    coords[i * 2] = Math.sin(i * 12.9898) * 8 + t * 40;
    coords[i * 2 + 1] = Math.cos(i * 78.233) * 2;
  }
  return coords;
}

test('no two centres are left closer than the separation', () => {
  const relaxed = relaxPlane(denseCloud(2000), SEPARATION);
  assert.equal(overlappingPairs(relaxed, SEPARATION), 0);
});

test('the result is centred on the origin', () => {
  const relaxed = relaxPlane(denseCloud(500), SEPARATION);
  let sumX = 0;
  let sumY = 0;
  for (let i = 0; i < relaxed.length; i += 2) {
    sumX += relaxed[i];
    sumY += relaxed[i + 1];
  }
  assert.ok(Math.abs(sumX / (relaxed.length >> 1)) < 1e-6);
  assert.ok(Math.abs(sumY / (relaxed.length >> 1)) < 1e-6);
});

test('coincident points are split reproducibly', () => {
  const n = 40;
  const coords = new Float64Array(n * 2);
  for (let i = 0; i < n; i++) {
    coords[i * 2] = i % 4;
    coords[i * 2 + 1] = Math.floor(i / 4) % 4;
  }

  const first = relaxPlane(coords, SEPARATION);
  const second = relaxPlane(coords, SEPARATION);
  assert.deepEqual([...first], [...second]);
  assert.equal(overlappingPairs(first, SEPARATION), 0);
});

test('a spread layout is never shrunk', () => {
  const coords = new Float64Array([0, 0, 10, 0, 20, 0]);
  const relaxed = relaxPlane(coords, SEPARATION);
  let width = 0;
  for (let i = 0; i < relaxed.length; i += 2) {
    width = Math.max(width, Math.abs(relaxed[i]));
  }
  assert.ok(width >= 10, `width ${width} lost the layout's extent`);
});
