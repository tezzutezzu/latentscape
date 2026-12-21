// Overlap relaxation on a plane.
//
// A projection has no notion of the frontend's 3-unit image quads, so dense
// regions collapse into an unreadable pile. This spreads neighbouring points to
// at least `minSeparation` apart in two stages:
//
//   1. Global rescale — the plane is scaled up (never down) until it holds
//      enough area for that spacing. A uniform scale is a similarity
//      transform, so it cannot distort the projection at all.
//   2. Local relaxation — remaining collisions are pushed apart along the line
//      joining each pair, moving points only as far as they must.
//
// Stage 1 targets `n * separation² * AREA_SLACK` of plane area. For points
// spread at random, the median nearest-neighbour distance at density λ is
// 0.5 / √λ, so 4·separation² per point puts it exactly at the separation — the
// same density the Python bake settles on, and enough room for stage 2 to
// clear every pair.
//
// Stage 2 is a counting-sort grid (cells of one separation, so every closer
// pair is in adjacent cells) over typed arrays. Measured on 10.5k points it
// clears every pair in ~150 ms, where the previous string-keyed Map grid took
// 17 s and never converged.

// Area per point, in squared separations. See the note above.
const AREA_SLACK = 4.0;

// Target slack: settling just past the threshold stops the pair query from
// re-triggering on the same pair next pass.
const TARGET_SLACK = 1.02;

// Passes are cheap and the loop stops as soon as a pass finds no pair; this is
// only a safety valve for a genuinely over-dense input.
const MAX_PASSES = 400;

/**
 * Spread a set of plane positions so no two sit closer than `minSeparation`.
 *
 * @param {Float64Array} coords Flat (n * 2) interleaved positions; not modified.
 * @param {number} minSeparation Minimum distance between two centres.
 * @param {number} iterations Safety valve on the relaxation passes.
 * @returns {Float64Array} A new, centred (n * 2) array.
 */
export function relaxPlane(coords, minSeparation, iterations = MAX_PASSES) {
  const n = coords.length >> 1;
  const out = Float64Array.from(coords);
  if (n < 2) return out;

  centerPlane(out);
  if (!(minSeparation > 0)) return out;

  rescaleToArea(out, minSeparation);

  const target = minSeparation * TARGET_SLACK;
  const separationSq = minSeparation * minSeparation;
  const displacement = new Float64Array(n * 2);

  // Grid buffers, grown on demand and reused across passes.
  let counts = new Int32Array(0);
  let starts = new Int32Array(0);
  const order = new Int32Array(n);
  const cellOf = new Int32Array(n);

  for (let pass = 0; pass < iterations; pass++) {
    const extent = boundsOf(out);
    const columns = Math.floor((extent.maxX - extent.minX) / minSeparation) + 1;
    const rows = Math.floor((extent.maxY - extent.minY) / minSeparation) + 1;
    const cells = columns * rows;

    if (starts.length < cells + 1) {
      counts = new Int32Array(cells);
      starts = new Int32Array(cells + 1);
    } else {
      counts.fill(0, 0, cells);
    }

    // Counting sort: bucket, prefix-sum, place. No allocation per pass.
    for (let i = 0; i < n; i++) {
      const gx = clampCell((out[i * 2] - extent.minX) / minSeparation, columns);
      const gy = clampCell((out[i * 2 + 1] - extent.minY) / minSeparation, rows);
      const cell = gx * rows + gy;
      cellOf[i] = cell;
      counts[cell]++;
    }
    let sum = 0;
    for (let c = 0; c < cells; c++) {
      starts[c] = sum;
      sum += counts[c];
    }
    starts[cells] = sum;
    for (let c = 0; c < cells; c++) counts[c] = starts[c];
    for (let i = 0; i < n; i++) order[counts[cellOf[i]]++] = i;

    displacement.fill(0);
    let pairs = 0;

    for (let i = 0; i < n; i++) {
      const gx = clampCell((out[i * 2] - extent.minX) / minSeparation, columns);
      const gy = clampCell((out[i * 2 + 1] - extent.minY) / minSeparation, rows);
      const ix = out[i * 2];
      const iy = out[i * 2 + 1];

      for (let ox = -1; ox <= 1; ox++) {
        const column = gx + ox;
        if (column < 0 || column >= columns) continue;
        for (let oy = -1; oy <= 1; oy++) {
          const row = gy + oy;
          if (row < 0 || row >= rows) continue;
          const cell = column * rows + row;

          for (let k = starts[cell]; k < starts[cell + 1]; k++) {
            const j = order[k];
            if (j <= i) continue;

            const dx = out[j * 2] - ix;
            const dy = out[j * 2 + 1] - iy;
            const distanceSq = dx * dx + dy * dy;
            if (distanceSq > separationSq) continue;
            pairs++;

            let sx;
            let sy;
            if (distanceSq < 1e-18) {
              // Coincident centres (identical images) have no separating
              // direction: derive a deterministic one so a rerun matches.
              const hash = Math.sin(i * 12.9898 + j * 78.233) * 43758.5453;
              const angle = (hash - Math.floor(hash)) * Math.PI * 2;
              sx = Math.cos(angle) * target * 0.5;
              sy = Math.sin(angle) * target * 0.5;
            } else {
              const distance = Math.sqrt(distanceSq);
              const push = ((target - distance) * 0.5) / distance;
              sx = dx * push;
              sy = dy * push;
            }

            displacement[i * 2] -= sx;
            displacement[i * 2 + 1] -= sy;
            displacement[j * 2] += sx;
            displacement[j * 2 + 1] += sy;
          }
        }
      }
    }

    for (let i = 0; i < n; i++) {
      out[i * 2] += displacement[i * 2];
      out[i * 2 + 1] += displacement[i * 2 + 1];
    }
    if (!pairs) break;
  }

  centerPlane(out);
  return out;
}

/** Cell index for a coordinate, clamped into the grid. */
function clampCell(value, count) {
  const cell = Math.floor(value);
  if (!(cell > 0)) return 0;
  return cell < count ? cell : count - 1;
}

function boundsOf(coords) {
  const n = coords.length >> 1;
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;

  for (let i = 0; i < n; i++) {
    const x = coords[i * 2];
    const y = coords[i * 2 + 1];
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
  }
  return { minX, maxX, minY, maxY };
}

function rescaleToArea(coords, separation) {
  const n = coords.length >> 1;
  const { minX, maxX, minY, maxY } = boundsOf(coords);
  const area = Math.max((maxX - minX) * (maxY - minY), 1e-9);
  const wanted = n * separation * separation * AREA_SLACK;
  const factor = Math.sqrt(wanted / area);
  // Only ever expand: shrinking a well-spread layout would manufacture
  // collisions that stage 2 then has to undo.
  if (factor > 1) {
    for (let i = 0; i < coords.length; i++) coords[i] *= factor;
  }
}

function centerPlane(coords) {
  const n = coords.length >> 1;
  let sumX = 0;
  let sumY = 0;
  for (let i = 0; i < n; i++) {
    sumX += coords[i * 2];
    sumY += coords[i * 2 + 1];
  }
  sumX /= n;
  sumY /= n;
  for (let i = 0; i < n; i++) {
    coords[i * 2] -= sumX;
    coords[i * 2 + 1] -= sumY;
  }
}
