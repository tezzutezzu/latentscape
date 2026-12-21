// Trail management: state, panel rendering, 3D lines + highlight, persistence.
import * as THREE from 'three';
import { Line2 } from 'three/addons/lines/Line2.js';
import { LineMaterial } from 'three/addons/lines/LineMaterial.js';
import { LineSegmentsGeometry } from 'three/addons/lines/LineSegmentsGeometry.js';
import { S, MAX_TRAIL_LEN, TRAIL_COLORS, IMAGE_SIZE, emphasizedTrailIndex } from './state.js';
import { trailStore, newTrailUid } from './trail-store.js';
import { dataPath, SET } from './sets.js';
import { focusImage } from './camera.js';
import { showToast } from './toast.js';
import { t } from './i18n.js';
import { updateTrailDim, TRAIL_DIM_OPACITY } from './scene.js';
import { createTrailRingMaterial, updateSelectionHighlightTime } from './selection-highlight.js';

let trailsPanelEl = null;
let trailsToggleEl = null;
// The two picture commands share one slot under the selected image: only the
// one the current state calls for is visible.
let addToTrailBtn = null;
let newTrailBtn = null;
// The metadata card owns the moment a picture's commands may appear: they show
// with it and leave with it, so a click on the map does not flash a button the
// viewer is not ready to read yet.
let infoPanelEl = null;
// Measured when a command appears: its label changes with the language, which
// is a reload, not a frame. They are measured apart because the labels differ.
const pictureCommandSizes = new Map();
// A discard is the only destructive command in the panel, so it is the only
// thing that asks for confirmation.
let confirmingDiscard = false;
// The trail whose name and description are open in the head's edit form, or -1
// when the head shows the trail itself. A render during editing must keep both
// the form and whatever has been typed into it.
let editingTrailIndex = -1;
let dragState = null;
// The copy of the dragged step that rides the pointer, while the real step
// stays in the column as the empty slot it is about to drop into.
let dragGhost = null;
// Set for a moment after a reorder, so the pointerup that ends a drag does not
// land as a click on the thumbnail and fly the camera to it.
let suppressPanelClickUntil = 0;
// The whole column folds on click, except where the click has its own job:
// a button or field, or a trail step, which is also a drag handle.
const PANEL_CONTROL_SELECTOR =
  'button, a, input, select, textarea, label, [role="button"], ' +
  '[contenteditable="true"], .trail-step';

// The path is a thick line, not a hairline. Three's basic Line ignores
// `linewidth` on every WebGL driver, so trails are drawn with the Line2 addon,
// whose width is measured in screen pixels: the trail keeps its weight as the
// camera flies, like a drawn route rather than a physical cable.
const TRAIL_LINE_WIDTH = 2;
// Points sampled per image-to-image span. The curve is emitted as straight
// micro-segments (that is what Line2 draws), so this is what keeps the bends
// round instead of faceted. Long spans — a trail that jumps across the map —
// get more samples; short ones do not waste them.
const TRAIL_SAMPLE_SPACING = 1.0;
const TRAIL_MIN_SAMPLES_PER_SPAN = 6;
const TRAIL_MAX_SAMPLES_PER_SPAN = 32;
const TRAIL_MAX_SEGMENTS = (MAX_TRAIL_LEN - 1) * TRAIL_MAX_SAMPLES_PER_SPAN;
// Length of a Bézier control handle as a fraction of the span it serves. The
// handle points along the chord of the point's neighbours, so both spans that
// share a point leave it in the same direction: the joins are smooth. Keeping
// the length tied to the span (rather than to the neighbour distances) is what
// stops two images that sit almost on top of each other from looping.
const TRAIL_BEZIER_TENSION = 1 / 3;

// Gap between the picture's lower edge and its command, in pixels.
const PICTURE_COMMAND_GAP = 12;

const _mirrorStart = new THREE.Vector3();
const _mirrorEnd = new THREE.Vector3();
const _addView = new THREE.Vector3();
const _addNdc = new THREE.Vector3();
// The trail colour the ring material currently carries, so the per-frame update
// can skip rewriting the uniform.
let appliedHaloTint = undefined;

function createTrailLine() {
  const geom = new LineSegmentsGeometry();
  // One interleaved buffer for every segment a full trail can draw. It is
  // written in place each update: `instanceCount` says how much of it is live,
  // so growing a trail never reallocates a GPU buffer.
  const buffer = new THREE.InstancedInterleavedBuffer(
    new Float32Array(TRAIL_MAX_SEGMENTS * 6),
    6,
    1
  );
  geom.setAttribute('instanceStart', new THREE.InterleavedBufferAttribute(buffer, 3, 0));
  geom.setAttribute('instanceEnd', new THREE.InterleavedBufferAttribute(buffer, 3, 3));
  geom.instanceCount = 0;

  const material = new LineMaterial({
    color: TRAIL_COLORS[0],
    linewidth: TRAIL_LINE_WIDTH,
    worldUnits: false,
    // The trail dim fades the routes that are not the subject, so the line has
    // to blend rather than stay an opaque stroke.
    transparent: true,
  });
  material.resolution.set(
    S.renderer?.domElement.clientWidth || window.innerWidth,
    S.renderer?.domElement.clientHeight || window.innerHeight
  );

  const line = new Line2(geom, material);
  line.frustumCulled = false;
  S.scene.add(line);
  return line;
}

// Every trail keeps the colour it was given when it was created, so the line,
// the halo and the panel rule are the same ink today and in a later session.
// Those colours live on the trail objects (`trail.color`), assigned from the
// palette by `pickTrailColor()`.
function trailColor(trail) {
  return trail && trail.color !== undefined ? trail.color : TRAIL_COLORS[0];
}

function pickTrailColor() {
  const used = new Set(S.trails.map(trail => trailColor(trail)));
  const free = TRAIL_COLORS.find(color => !used.has(color));
  // A wall full of trails can exhaust the palette; then the counter spreads the
  // repeats evenly rather than piling them all on the first colour.
  return free !== undefined
    ? free
    : TRAIL_COLORS[S.trailCounter % TRAIL_COLORS.length];
}

// Each line carries its trail's colour; the one the panel is about stays at
// full strength while the others fade with the rest of the cloud, so a preview
// or an open trail reads as the subject and not as one route among many.
function updateTrailLineStyles() {
  const emphasized = emphasizedTrailIndex();
  S.trailLines.forEach((line, i) => {
    line.material.color.setHex(trailColor(S.trails[i]));
    line.material.opacity = emphasized >= 0 && i !== emphasized
      ? TRAIL_DIM_OPACITY
      : 1;
  });
}

// The trail context is what routes are drawn for: the open trail, or the
// expanded catalogue where the cards can be read and hovered. The folded panel
// is chrome only, so the map carries no saved path then.
function trailContextOpen() {
  if (S.activeTrailIndex >= 0) return true;
  return Boolean(trailsPanelEl) &&
    trailsPanelEl.dataset.view === 'list' &&
    trailsPanelEl.classList.contains('is-open');
}

// Turn the trail's images into the segments that draw its curve.
//
// Every image-to-image span is a cubic Bézier that starts and ends on the two
// pictures (a trail is the order you visited them). Each endpoint's handle
// points along the chord between that point's neighbours, and both spans that
// share a point take the same direction, so the curve is smooth where they
// meet. Handle length is a fraction of the span itself
// (`TRAIL_BEZIER_TENSION`), which keeps two images sitting almost on top of
// each other from making the curve loop.
//
// Writes `segments * 6` floats (start xyz, end xyz) into `out` and returns the
// number of segments.
function writeTrailCurve(ids, out) {
  const n = ids.length;
  if (n < 2) return 0;

  let segments = 0;
  for (let i = 0; i < n - 1; i++) {
    const a = S.currentPositions[ids[i]];
    const b = S.currentPositions[ids[i + 1]];
    if (!a || !b) continue;

    // At the ends of the trail the missing neighbour is mirrored, so the curve
    // leaves and arrives along the span itself.
    const prev = i > 0
      ? S.currentPositions[ids[i - 1]]
      : _mirrorStart.copy(a).multiplyScalar(2).sub(b);
    const next = i + 2 < n
      ? S.currentPositions[ids[i + 2]]
      : _mirrorEnd.copy(b).multiplyScalar(2).sub(a);
    if (!prev || !next) continue;

    // Unit tangent at each end of the span, from the chord across that point.
    let tanAX = b.x - prev.x;
    let tanAY = b.y - prev.y;
    let tanAZ = b.z - prev.z;
    let length = Math.hypot(tanAX, tanAY, tanAZ) || 1;
    tanAX /= length;
    tanAY /= length;
    tanAZ /= length;

    let tanBX = next.x - a.x;
    let tanBY = next.y - a.y;
    let tanBZ = next.z - a.z;
    length = Math.hypot(tanBX, tanBY, tanBZ) || 1;
    tanBX /= length;
    tanBY /= length;
    tanBZ /= length;

    // Control points: a third of the span along those tangents. Two images on
    // the same spot give a zero span, so the handles vanish with it.
    const span = Math.hypot(b.x - a.x, b.y - a.y, b.z - a.z);
    const reach = TRAIL_BEZIER_TENSION * span;
    const c1x = a.x + tanAX * reach;
    const c1y = a.y + tanAY * reach;
    const c1z = a.z + tanAZ * reach;
    const c2x = b.x - tanBX * reach;
    const c2y = b.y - tanBY * reach;
    const c2z = b.z - tanBZ * reach;

    // Samples follow the span's length, so a short hop is not over-drawn and a
    // long jump still bends smoothly.
    const samples = Math.max(
      TRAIL_MIN_SAMPLES_PER_SPAN,
      Math.min(
        TRAIL_MAX_SAMPLES_PER_SPAN,
        Math.ceil(span / TRAIL_SAMPLE_SPACING)
      )
    );

    let px = a.x;
    let py = a.y;
    let pz = a.z;
    for (let s = 1; s <= samples; s++) {
      // Cubic Bézier in Bernstein form, written out as weights so nothing is
      // allocated per sample — this runs every frame, for every trail.
      const t = s / samples;
      const r = 1 - t;
      const w0 = r * r * r;
      const w1 = 3 * r * r * t;
      const w2 = 3 * r * t * t;
      const w3 = t * t * t;

      const x = w0 * a.x + w1 * c1x + w2 * c2x + w3 * b.x;
      const y = w0 * a.y + w1 * c1y + w2 * c2y + w3 * b.y;
      const z = w0 * a.z + w1 * c1z + w2 * c2z + w3 * b.z;

      const o = segments * 6;
      out[o] = px;
      out[o + 1] = py;
      out[o + 2] = pz;
      out[o + 3] = x;
      out[o + 4] = y;
      out[o + 5] = z;
      segments++;

      px = x;
      py = y;
      pz = z;
    }
  }
  return segments;
}

// Gap between the image's outline and the ring quad's edge, in world units per
// side. This is what sets the trail glow's width: its material ramps from the
// quad's edge to zero `2 * margin` inward, so the glow peaks on the image
// outline.
const SELECTION_RING_MARGIN = 0.4;

// The halo around the images of the active trail is the app's highlight colour,
// so it is read from the same `--accent` token the rest of the UI uses: an
// installation that overrides the token in `css/theme.css` gets a matching halo
// without touching JS. The chrome is monochrome, so that token is ink.
//
// Resolved once: the ring colour is read on every frame that has no trail to
// tint, and `getComputedStyle` would force a style recalc each time. The token
// is static per installation, so caching it is safe.
let accentColorValue = null;
function accentColor() {
  if (accentColorValue === null) {
    accentColorValue = getComputedStyle(document.documentElement)
      .getPropertyValue('--accent').trim() || '#000000';
  }
  return accentColorValue;
}

// How far a ring is pulled towards the camera, so it never z-fights the image
// it frames.
const RING_CAMERA_BACKSET = 0.05;

// A zero-scale instance is the cheapest way to retire a ring slot: the quad
// collapses to a point, so it rasterises nothing.
function hideRing(mesh, slot) {
  S.selDummy.position.set(0, 0, -1000);
  S.selDummy.scale.set(0, 0, 0);
  S.selDummy.updateMatrix();
  mesh.setMatrixAt(slot, S.selDummy.matrix);
}

// The image quad's half width/height for instance `id` (quads are aspect-fitted
// to their image). Falls back to a square before the catalog's data lands.
function quadHalfOf(id) {
  return {
    halfW: S.quadHalf ? S.quadHalf[id * 2] : IMAGE_SIZE / 2,
    halfH: S.quadHalf ? S.quadHalf[id * 2 + 1] : IMAGE_SIZE / 2,
  };
}

// Frames one image in ring slot `slot`. `camDir` is the camera's forward vector
// for this frame (rings are billboards, so they need it). `margin` is the gap
// per side between the image outline and the quad's edge.
function placeRing(mesh, slot, id, camDir, margin = SELECTION_RING_MARGIN) {
  const p = S.currentPositions[id];
  S.selDummy.position.copy(p).addScaledVector(camDir, -RING_CAMERA_BACKSET);
  S.selDummy.quaternion.copy(S.camera.quaternion);
  const { halfW, halfH } = quadHalfOf(id);
  S.selDummy.scale.set((halfW + margin) * 2, (halfH + margin) * 2, 1);
  S.selDummy.updateMatrix();
  mesh.setMatrixAt(slot, S.selDummy.matrix);
}

// A unit plane with `count` instanced slots. The per-instance scale carries the
// quad's actual width and height, since images are no longer square.
function createRingMesh(material, count) {
  const mesh = new THREE.InstancedMesh(new THREE.PlaneGeometry(1, 1), material, count);
  // Rings draw AFTER the images. The image material is transparent now (for the
  // proximity fade), so it lands in the transparent pass; a ring at renderOrder
  // -1 would be drawn first and, because it writes depth across its whole quad,
  // would depth-reject the photo it frames. At +1 the halo is painted over the
  // image edge, which is what the material already expects.
  mesh.renderOrder = 1;
  for (let i = 0; i < count; i++) hideRing(mesh, i);
  mesh.instanceMatrix.needsUpdate = true;
  mesh.frustumCulled = false;
  S.scene.add(mesh);
  return mesh;
}

function createSelectionHighlightMesh() {
  S.selectionHighlightMesh = createRingMesh(
    createTrailRingMaterial({ color: accentColor(), margin: SELECTION_RING_MARGIN }),
    MAX_TRAIL_LEN
  );
}

// `id` is the picture the trail begins with. The panel's ＋ New Trail and the
// N key pass none: a trail starts empty, and its pictures are chosen on the map
// one at a time (the add command under the selection).
export function startTrail(id) {
  S.trailCounter++;
  editingTrailIndex = -1;
  const trail = {
    // The identity a stored trail keeps for its whole life; the position in
    // S.trails is session state and shifts as trails are made and deleted.
    uid: newTrailUid(),
    name: t('trails.defaultName', { n: S.trailCounter }),
    // The description is the user's own note on the trail; it starts empty.
    description: '',
    imageIds: id === undefined || id === null || id < 0 ? [] : [id],
    // Fixed now and kept forever: the trail looks the same while it is being
    // built and every time it is opened later, whatever happens to the others.
    color: pickTrailColor(),
  };
  S.trails.push(trail);
  S.activeTrailIndex = S.trails.length - 1;
  S.selectedTrailIndex = S.activeTrailIndex;
  S.previewTrailIndex = -1;
  S.trailsOverview = false;
  S.trailLines.push(createTrailLine());
  updateTrailLineStyles();
  renderTrailsPanel();
  // Being on a trail means seeing it: the rail opens itself so its images and
  // its commands are reachable without a keyboard. The detail view already
  // replaces the catalogue body, so this only has to record that it is open.
  trailsPanelEl?.classList.add('is-open');
  syncTrailsPanel();
  // The counter is stored with the trail it names, so the next session keeps
  // counting from here instead of reusing a number.
  trailStore.setCounter(SET, S.trailCounter);
  persistTrail(trail);
  updateTrailDim();
  showToast(t('trails.started', { name: trail.name }));
}

// The picture's own command, shared by the panel and the shortcut: the kiosk has
// no keyboard, so starting a trail must not require one.
function startNewTrail() {
  startTrail();
}

// Drops one image from the active trail. The commands never call this for the
// last picture — that is a discard, and the panel confirms it first — so the
// trail keeps at least one step here; a stray call that empties it removes it
// rather than leaving a card with nothing to show.
function removeFromActiveTrail(id) {
  if (S.activeTrailIndex < 0) return;
  const trail = S.trails[S.activeTrailIndex];
  const at = trail.imageIds.indexOf(id);
  if (at === -1) return;

  trail.imageIds.splice(at, 1);
  if (trail.imageIds.length === 0) {
    removeTrail(S.activeTrailIndex);
    return;
  }
  renderTrailsPanel();
  persistTrail(trail);
  updateTrailDim();
  showToast(t('trails.toastCount', { name: trail.name, count: trail.imageIds.length }));
}

function showTrailList(open = true) {
  if (S.activeTrailIndex >= 0) return;
  S.selectedTrailIndex = -1;
  S.previewTrailIndex = -1;
  S.trailsOverview = open;
  if (trailsPanelEl) {
    trailsPanelEl.dataset.view = 'list';
    trailsPanelEl.classList.toggle('is-open', open);
  }
  syncTrailsPanel();
  renderTrailsPanel();
  updateTrailLineStyles();
  updateTrailDim();
}

function showTrailDetail(index) {
  const trail = S.trails[index];
  if (!trail) return;
  S.previewTrailIndex = -1;
  if (editingTrailIndex !== index) editingTrailIndex = -1;
  S.trailsOverview = false;
  S.selectedTrailIndex = index;
  // Every trail is editable: opening one is all it takes.
  S.activeTrailIndex = index;
  if (trailsPanelEl) trailsPanelEl.dataset.view = 'trail';
  syncTrailsPanel();
  updateTrailLineStyles();
  renderTrailsPanel();
  updateTrailDim();
  const lastId = trail.imageIds[trail.imageIds.length - 1];
  if (lastId !== undefined) focusImage(lastId);
}

// Keep the catalogue and detail actions aligned with the state, including
// selections changed from the scene or keyboard.
function updateTrailActions() {
  const viewed = S.activeTrailIndex >= 0 ? S.trails[S.activeTrailIndex] : null;
  const cancel = document.getElementById('trail-cancel-btn');
  const back = document.getElementById('trail-back-btn');

  if (cancel) cancel.hidden = !viewed;
  if (back) back.hidden = !viewed;
}

// Leaving a trail keeps it: only the destructive command removes one.
function goBackToCatalogue() {
  editingTrailIndex = -1;
  S.activeTrailIndex = -1;
  S.selectedTrailIndex = -1;
  showTrailList(true);
}

export function addToTrail(id) {
  if (S.trails.length === 0 || S.activeTrailIndex < 0) {
    startTrail(id);
    return;
  }
  const trail = S.trails[S.activeTrailIndex];
  // A trail is a set of images walked in order: the same image twice would be
  // a detour back to somewhere it has already been, which is never what the
  // trail means. Refuse it and say so, rather than silently ignoring the tap.
  if (trail.imageIds.includes(id)) {
    showToast(t('trails.alreadyIn', { name: trail.name }));
    return;
  }
  trail.imageIds.push(id);
  if (trail.imageIds.length > MAX_TRAIL_LEN) {
    trail.imageIds = trail.imageIds.slice(-MAX_TRAIL_LEN);
  }
  renderTrailsPanel();
  persistTrail(trail);
  updateTrailDim();
  showToast(t('trails.toastCount', { name: trail.name, count: trail.imageIds.length }));
}

function removeTrail(index) {
  editingTrailIndex = -1;
  const line = S.trailLines[index];
  if (line) {
    S.scene.remove(line);
    line.geometry.dispose();
    line.material.dispose();
  }
  S.trailLines.splice(index, 1);
  const removed = S.trails.splice(index, 1)[0];
  if (S.activeTrailIndex === index) {
    S.activeTrailIndex = -1;
  } else if (S.activeTrailIndex > index) {
    S.activeTrailIndex--;
  }
  // The selected trail may be the one that just went away, or sit after it.
  // Losing the selected trail clears the selection rather than promoting a
  // neighbour: dimming around an unrelated trail would be a surprise.
  if (S.selectedTrailIndex === index) {
    S.selectedTrailIndex = -1;
  } else if (S.selectedTrailIndex > index) {
    S.selectedTrailIndex--;
  }
  if (S.previewTrailIndex === index) {
    S.previewTrailIndex = -1;
  } else if (S.previewTrailIndex > index) {
    S.previewTrailIndex--;
  }
  updateTrailLineStyles();
  renderTrailsPanel();
  // The record goes, not just the card: a deleted trail must not come back on
  // the next load.
  if (removed) trailStore.remove(removed.uid);
  updateTrailDim();
  showToast(removed
    ? t('trails.deletedToast', { name: removed.name })
    : t('trails.deletedFallback'));
}

// Trail names are typed by the user into a prompt, so they must never be
// interpolated into markup raw.
function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, (c) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  }[c]));
}

// The catalog's filenames are raw (spaces and all) and live inside the current
// set, so the thumbnail URL is the set path plus the encoded name.
function thumbUrl(filename) {
  return dataPath(`images/${encodeURIComponent(filename)}`);
}

function thumbLoading() {
  return ' loading="lazy"';
}

function renderCurrentTrail(index) {
  const row = document.getElementById('trails-current');
  const empty = document.getElementById('trail-detail-empty');
  const trail = index >= 0 ? S.trails[index] : null;
  if (!row) return;
  if (!trail) {
    row.replaceChildren();
    row.style.removeProperty('--row-color');
    if (empty) empty.hidden = true;
    return;
  }
  if (empty) empty.hidden = trail.imageIds.length > 0;

  // The connector line and the selected frame use the trail's colour, the same
  // one its line has in the scene.
  const color = trailColor(trail);
  row.style.setProperty('--row-color', `#${color.toString(16).padStart(6, '0')}`);

  const editable = index === S.activeTrailIndex;
  row.innerHTML = trail.imageIds.map((id, position) => {
    const item = S.catalogData[id];
    if (!item) return '';
    const selected = id === S.selectedInstanceId ? 'selected' : '';
    const stepTitle = t('trails.stepTitle', {
      n: position + 1,
      filename: item.filename,
    });
    const removeButton = editable
      ? `<button class="trail-step-remove" type="button" data-remove-instance="${id}"
                 title="${t('trails.removeImageTitle')}"
                 aria-label="${t('trails.removeImageTitle')}">×</button>`
      : '';
    return `
      <div class="trail-step ${selected}" data-instance="${id}" role="listitem"
           tabindex="0" aria-label="${escapeHtml(stepTitle)}"
           title="${t('trails.dragHint')}">
        <span class="trail-step-number" data-drag-handle aria-hidden="true">${position + 1}</span>
        <button class="trail-current-item" type="button" data-focus-instance="${id}"
                title="${escapeHtml(item.filename)}">
          <img src="${thumbUrl(item.filename)}" alt="" draggable="false"${thumbLoading()}>
        </button>
        ${removeButton}
      </div>
    `;
  }).join('');

  const selected = row.querySelector('.trail-step.selected');
  if (selected) selected.scrollIntoView({ block: 'nearest' });
}

function renderTrailList() {
  const list = document.getElementById('trails-list');
  const empty = document.getElementById('trails-empty');
  if (!list) return;
  if (empty) empty.hidden = S.trails.length > 0;

  list.innerHTML = S.trails.map((trail, index) => {
    const image = S.catalogData[trail.imageIds[trail.imageIds.length - 1]];
    const selected = index === S.activeTrailIndex || index === S.selectedTrailIndex;
    const highlighted = index === S.previewTrailIndex;
    const countLabel = t('trails.cardCount', { count: trail.imageIds.length });
    // Same colour the scene draws this trail with: the 2px rule and the
    // thumbnail frame use it.
    const color = trailColor(trail);
    const rowColor = `#${color.toString(16).padStart(6, '0')}`;
    return `
      <div class="trail-item${selected ? ' active' : ''}${highlighted ? ' highlighted' : ''}"
           data-trail-index="${index}" style="--row-color: ${rowColor}">
        <button class="trail-select" type="button" data-open-trail="${index}"
                title="${t('trails.openTitle')}: ${escapeHtml(trail.name)}">
          <span class="trail-thumb">
            ${image ? `<img src="${thumbUrl(image.filename)}" alt="" draggable="false"${thumbLoading()}>` : ''}
          </span>
          <span class="trail-meta">
            <span class="trail-name">${escapeHtml(trail.name)}</span>
            <span class="trail-count">${countLabel}</span>
          </span>
        </button>
        <button class="trail-delete" type="button" data-delete-trail="${index}"
                title="${t('trails.deleteTitle')}"
                aria-label="${t('trails.deleteTitle')}: ${escapeHtml(trail.name)}">×</button>
      </div>
    `;
  }).join('');
}

function renderTrailsPanel() {
  if (!trailsPanelEl) return;
  // A render rebuilds the steps under a drag: whatever the pointer was holding
  // no longer exists, so let go rather than leave a copy floating forever.
  if (dragState) cancelDrag();
  const viewingIndex = S.activeTrailIndex >= 0
    ? S.activeTrailIndex
    : S.selectedTrailIndex;
  const viewing = viewingIndex >= 0 && Boolean(S.trails[viewingIndex]);
  trailsPanelEl.dataset.view = viewing ? 'trail' : 'list';
  // Only an open trail can be reordered; the class gives the thumbnails their
  // grab cursor and stops the browser from claiming the gesture as a scroll.
  trailsPanelEl.classList.toggle('is-editing', S.activeTrailIndex >= 0);

  // The edit mode belongs to the trail it was opened on: opening another one,
  // or leaving the trail, closes the form instead of carrying it over.
  if (editingTrailIndex >= 0 && editingTrailIndex !== viewingIndex) {
    editingTrailIndex = -1;
  }
  const editing = viewing && editingTrailIndex === viewingIndex;
  const trail = viewing ? S.trails[viewingIndex] : null;
  const name = document.getElementById('trail-name-btn');
  const heading = document.getElementById('trail-detail-name');
  const editForm = document.getElementById('trail-edit-form');
  if (name) name.textContent = trail ? trail.name : '';
  if (heading) heading.hidden = editing;
  if (editForm) {
    editForm.hidden = !editing;
    if (editing) {
      // Filled only when the form opens: renders also follow a selection or a
      // reorder, and none of them may overwrite the field being typed into.
      if (!editForm.dataset.open) {
        document.getElementById('trail-name-input').value = trail.name;
        document.getElementById('trail-description-input').value = trail.description || '';
        editForm.dataset.open = 'true';
      }
    } else {
      delete editForm.dataset.open;
    }
  }

  renderTrailList();
  renderCurrentTrail(viewing ? viewingIndex : -1);
  updateTrailActions();
  // The trail commands step aside while its identity is being edited: discarding
  // is not a decision to make with unsaved fields on screen.
  const actions = document.getElementById('trail-detail-actions');
  if (actions) actions.hidden = editing;

  const message = document.getElementById('trail-confirm-message');
  const confirmYes = document.getElementById('trail-confirm-yes');
  const confirmNo = document.getElementById('trail-confirm-no');
  if (message) {
    message.hidden = !confirmingDiscard;
    if (confirmingDiscard && trail) {
      // A trail that was just started has nothing to count yet.
      message.textContent = trail.imageIds.length === 0
        ? t('trails.discardEmpty', { name: trail.name })
        : t('trails.discardMessage', {
          name: trail.name,
          count: trail.imageIds.length,
        });
    }
  }
  if (confirmYes) confirmYes.hidden = !confirmingDiscard;
  if (confirmNo) confirmNo.hidden = !confirmingDiscard;
  if (confirmingDiscard) {
    for (const id of [
      'trail-back-btn',
      'trail-cancel-btn',
    ]) {
      const element = document.getElementById(id);
      if (element) element.hidden = true;
    }
  }
}

function clamp(value, min, max) {
  return Math.min(Math.max(value, min), max);
}

// The picture carries one command at a time, and it belongs to the picture, not
// to the column: it sits under the selected image and follows it through
// flights, orbits and zoom, like the metadata card beside it. While a trail is
// open it adds the picture to it; with no trail open it is the way to start one.
// It is shown only while that card is on screen: the two are one reading of the
// same picture, and the card's own delay, flight and zoom-out rules decide when
// that is.
function hidePictureCommands() {
  if (addToTrailBtn && !addToTrailBtn.hidden) addToTrailBtn.hidden = true;
  if (newTrailBtn && !newTrailBtn.hidden) newTrailBtn.hidden = true;
}

function layoutPictureCommand() {
  if (!infoPanelEl) infoPanelEl = document.getElementById('info-panel');
  const infoVisible = Boolean(infoPanelEl?.classList.contains('is-visible'));
  const id = S.selectedInstanceId;
  const shown = infoVisible && id !== null && id >= 0;
  const trail = S.activeTrailIndex >= 0 ? S.trails[S.activeTrailIndex] : null;
  let button = null;
  if (!confirmingDiscard && shown) {
    if (trail) {
      if (!trail.imageIds.includes(id)) button = addToTrailBtn;
    } else {
      button = newTrailBtn;
    }
  }

  const position = button ? S.currentPositions?.[id] : null;
  const canvas = S.renderer?.domElement;
  const width = canvas?.clientWidth || 0;
  const height = canvas?.clientHeight || 0;
  if (!button || !position || !width || !height) {
    hidePictureCommands();
    return;
  }

  if (button === addToTrailBtn) {
    const label = t('trails.addCurrent', { name: trail.name });
    if (button.textContent !== label) {
      button.textContent = label;
      pictureCommandSizes.delete(button);
    }
  }

  _addView.copy(position).applyMatrix4(S.camera.matrixWorldInverse);
  const depth = -_addView.z;
  if (depth <= S.camera.near) {
    hidePictureCommands();
    return;
  }

  if (addToTrailBtn && addToTrailBtn !== button) addToTrailBtn.hidden = true;
  if (newTrailBtn && newTrailBtn !== button) newTrailBtn.hidden = true;
  if (button.hidden) button.hidden = false;
  // Read the box only when it can have changed (first show, or after a resize
  // reset the cached size): the placement runs every frame.
  let size = pictureCommandSizes.get(button);
  if (!size) {
    size = { width: button.offsetWidth, height: button.offsetHeight };
    pictureCommandSizes.set(button, size);
  }

  _addNdc.copy(position).project(S.camera);
  const centerX = (_addNdc.x * 0.5 + 0.5) * width;
  const centerY = (-_addNdc.y * 0.5 + 0.5) * height;
  // Billboards face the camera, so their world half-extents map straight onto
  // the screen; this is the same mapping the metadata card uses.
  const pixelsPerUnit =
    height / (2 * Math.tan((S.camera.fov * Math.PI) / 360) * depth);
  const halfH = (S.quadHalf ? S.quadHalf[id * 2 + 1] : IMAGE_SIZE / 2) * pixelsPerUnit;

  const { width: buttonW, height: buttonH } = size;
  // The trails column owns the right edge while it is open, so the command
  // stops short of it instead of sliding under the panel.
  const panel = document.getElementById('trails-panel');
  const safeRight = panel
    ? Math.min(width, panel.getBoundingClientRect().left - 10)
    : width;
  const left = clamp(centerX - buttonW / 2, 8,
    Math.max(8, safeRight - buttonW - 8));
  const top = clamp(centerY + halfH + PICTURE_COMMAND_GAP, 8,
    Math.max(8, height - buttonH - 8));

  const leftPx = `${Math.round(left)}px`;
  const topPx = `${Math.round(top)}px`;
  // Writing the same value every frame would keep the style engine busy.
  if (button.style.left !== leftPx) button.style.left = leftPx;
  if (button.style.top !== topPx) button.style.top = topPx;
}

export function updateTrailAndSelection() {
  if (!S.selectionHighlightMesh) return;

  updateSelectionHighlightTime();
  layoutPictureCommand();

  // Routes belong to the trail context: the trail being viewed or edited, or the
  // expanded trails catalogue, where the cards are browsed and hovered. With
  // the column folded the map carries no saved path. A trail is also a path
  // through semantic space, which is what the 3D and 2D views show: in the grid
  // the positions are a contact sheet, and the path degenerates into lines
  // cutting across the images, so the curve is dropped there too (the rings
  // still mark members).
  const showRoutes = S.viewMode !== 'grid' && trailContextOpen();

  for (let t = 0; t < S.trails.length; t++) {
    const line = S.trailLines[t];
    line.visible = showRoutes;
    if (!line.visible) continue;
    const ids = S.trails[t].imageIds;
    const buffer = line.geometry.attributes.instanceStart.data;
    const segments = writeTrailCurve(ids, buffer.array);
    line.geometry.instanceCount = segments;
    buffer.needsUpdate = segments > 0;
  }

  // Soft halo behind the emphasized trail's images, including the selected one:
  // adding the image you are looking at is the common case, and it has to
  // confirm itself on the spot. A trail opened from the catalogue gets the same
  // halo — it is what the panel is about. The halo is the trail's own colour,
  // so the ring and the line never disagree.
  const emphasized = emphasizedTrailIndex();
  const activeIds = emphasized >= 0 ? S.trails[emphasized].imageIds : [];
  // Only write the uniform when it changes: this runs every frame.
  const tint = emphasized >= 0 ? trailColor(S.trails[emphasized]) : null;
  const uColor = S.selectionHighlightMesh.material.uniforms?.uColor;
  if (uColor && tint !== appliedHaloTint) {
    appliedHaloTint = tint;
    if (tint === null) uColor.value.set(accentColor());
    else uColor.value.setHex(tint);
  }

  const camDir = new THREE.Vector3();
  S.camera.getWorldDirection(camDir);

  let slot = 0;
  for (let i = 0; i < activeIds.length; i++) {
    placeRing(S.selectionHighlightMesh, slot++, activeIds[i], camDir);
  }
  for (let i = slot; i < MAX_TRAIL_LEN; i++) {
    hideRing(S.selectionHighlightMesh, i);
  }
  S.selectionHighlightMesh.instanceMatrix.needsUpdate = true;

}

// ---------------------------------------------------------------------------
// Persistence. Trails are stored by FILENAME so they survive catalog rebuilds;
// an image that no longer exists in the catalog is skipped on restore. The
// storage engine itself lives in js/trail-store.js.
// ---------------------------------------------------------------------------
// One trail, one document: the store upserts it, so a change never rewrites a
// trail the visitor did not touch.
function persistTrail(trail) {
  if (!trail) return;
  trailStore.save({
    uid: trail.uid,
    // A trail belongs to the archive it was built in: the same filename can
    // name a different picture in another set.
    set: SET,
    name: trail.name,
    description: trail.description || '',
    // The colour is part of the trail, not of its position in the list, so
    // reopening it in a later session draws the same line.
    color: trailColor(trail),
    filenames: trail.imageIds
      .map(id => S.imageDataMap.get(id)?.filename)
      .filter(Boolean),
  });
}

// Fill S.trails (and one line per trail) from the store, matching stored
// filenames against this catalog. Returns the number the next trail is named
// with. A trail whose images are all missing from the catalog is not shown, but
// its record is kept: rebuilding the set brings the trail back.
function readTrails() {
  const { counter, trails: records } = trailStore.load({ set: SET });

  const indexByFilename = new Map();
  S.catalogData.forEach((item, i) => indexByFilename.set(item.filename, i));

  for (const savedTrail of records) {
    const imageIds = savedTrail.filenames
      .map(fn => indexByFilename.get(fn))
      .filter(id => id !== undefined);
    // A trail whose images are all missing from this catalog is not shown, but
    // its record is kept: rebuilding the set brings the trail back. A trail
    // with no steps *yet* is different — it is one being built, and hiding it
    // would make it unreachable (and would drop the one open in the panel every
    // time a merge rebuilds the list).
    if (savedTrail.filenames.length > 0 && imageIds.length === 0) continue;
    const trail = {
      uid: savedTrail.uid,
      name: savedTrail.name || t('trails.defaultName', { n: S.trailCounter + 1 }),
      description: savedTrail.description,
      imageIds,
      // A trail saved before colours were stored falls back to a free one; the
      // rest keep the colour they were drawn with last time.
      color: savedTrail.color !== undefined ? savedTrail.color : pickTrailColor(),
    };
    S.trails.push(trail);
    S.trailLines.push(createTrailLine());
    // Write the colour back, so the next session draws this trail the same.
    if (savedTrail.color === undefined) persistTrail(trail);
  }
  return counter;
}

function loadTrails() {
  const counter = readTrails();
  if (S.trails.length === 0) return;

  S.trailCounter = Math.max(counter || 0, S.trails.length);

  // Trails come back as a catalogue, nothing else: which trail was being
  // edited, or was on screen, belongs to the session that ended. Starting with
  // no trail selected is what keeps the opening view a full, undimmed cloud —
  // picking a card is a deliberate act, so it is never done on the user's
  // behalf at boot.
  updateTrailLineStyles();
  renderTrailsPanel();
}

function syncTrailsPanel() {
  if (!trailsPanelEl || !trailsToggleEl) return;
  // The detail view counts as expanded: the control folds it away.
  const open = trailsPanelEl.dataset.view === 'trail' ||
    trailsPanelEl.classList.contains('is-open');
  trailsToggleEl.setAttribute('aria-expanded', String(open));
  const label = open ? t('trails.collapse') : t('trails.expand');
  trailsToggleEl.setAttribute('title', label);
  trailsToggleEl.setAttribute('aria-label', label);
}

export function toggleTrailsPanel(force) {
  if (!trailsPanelEl) return;
  // The detail view has no catalogue body to fold, so the control closes the
  // trail first (keeping it) and then folds the catalogue to its title.
  const fromDetail = trailsPanelEl.dataset.view === 'trail';
  if (fromDetail) goBackToCatalogue();
  const open = force === undefined
    ? !(fromDetail || trailsPanelEl.classList.contains('is-open'))
    : Boolean(force);
  trailsPanelEl.classList.toggle('is-open', open);
  S.previewTrailIndex = -1;
  S.trailsOverview = open && S.activeTrailIndex < 0 && S.selectedTrailIndex < 0;
  syncTrailsPanel();
  renderTrailsPanel();
  updateTrailLineStyles();
  updateTrailDim();
}

// The name is the way into edit mode: the trail's identity is one thing, so
// renaming and describing it happen in the same form, in the same place.
function beginTrailEdit() {
  const index = S.activeTrailIndex >= 0 ? S.activeTrailIndex : S.selectedTrailIndex;
  const trail = S.trails[index];
  const form = document.getElementById('trail-edit-form');
  if (!trail || !form) return;
  confirmingDiscard = false;
  editingTrailIndex = index;
  // Drop any field left over from a previous opening; this render fills them
  // from the trail as it is now.
  delete form.dataset.open;
  renderTrailsPanel();

  const input = document.getElementById('trail-name-input');
  if (!input) return;
  input.focus();
  input.select();
}

// Leaving the mode: Save writes both fields, Cancel drops both, and the panel
// goes back to showing the trail's name.
function finishTrailEdit(save) {
  const index = editingTrailIndex;
  if (index < 0) return;
  const trail = S.trails[index];
  const nameInput = document.getElementById('trail-name-input');
  const descriptionInput = document.getElementById('trail-description-input');
  const name = nameInput ? nameInput.value.trim() : '';
  const description = descriptionInput ? descriptionInput.value.trim() : '';
  editingTrailIndex = -1;

  let changed = false;
  if (save && trail) {
    // An empty name would leave the trail unlabelled wherever it is listed, so
    // it keeps the name it had rather than being cleared.
    if (name && name !== trail.name) {
      trail.name = name;
      changed = true;
    }
    if (description !== (trail.description || '')) {
      trail.description = description;
      changed = true;
    }
  }

  renderTrailsPanel();
  if (changed) persistTrail(trail);
}

// Discarding removes the trail outright: there is no completion to fall back
// to, which is why the panel asks first.
function discardActiveTrail() {
  const index = S.activeTrailIndex;
  confirmingDiscard = false;
  if (index < 0) return;
  removeTrail(index);
  showTrailList(true);
}

function handlePanelClick(event) {
  const target = event.target;
  if (!(target instanceof Element)) return;
  // The panel owns every click inside it. This has to be said before the
  // handler does anything else: several commands re-render the panel, which
  // detaches `target` and would make the scene's own hit-test mistake the
  // click for one on the canvas behind it.
  event.stopPropagation();
  // A drag that ends on a thumbnail must not also select that image.
  if (performance.now() < suppressPanelClickUntil) return;

  if (target.closest('#trails-collapse-btn')) {
    toggleTrailsPanel();
  } else if (target.closest('#trail-back-btn')) {
    goBackToCatalogue();
  } else if (target.closest('#trail-name-btn')) {
    beginTrailEdit();
  } else if (target.closest('#trail-edit-save')) {
    finishTrailEdit(true);
  } else if (target.closest('#trail-edit-cancel')) {
    finishTrailEdit(false);
  } else if (target.closest('#trail-cancel-btn')) {
    confirmingDiscard = true;
    renderTrailsPanel();
  } else if (target.closest('#trail-confirm-no')) {
    confirmingDiscard = false;
    renderTrailsPanel();
  } else if (target.closest('#trail-confirm-yes')) {
    discardActiveTrail();
  } else {
    const openButton = target.closest('[data-open-trail]');
    const deleteButton = target.closest('[data-delete-trail]');
    const removeButton = target.closest('[data-remove-instance]');
    if (openButton) {
      showTrailDetail(Number(openButton.dataset.openTrail));
    } else if (deleteButton) {
      removeTrail(Number(deleteButton.dataset.deleteTrail));
    } else if (removeButton) {
      const trail = S.trails[S.activeTrailIndex];
      if (!trail) return;
      if (trail.imageIds.length === 1) {
        confirmingDiscard = true;
        renderTrailsPanel();
      } else {
        removeFromActiveTrail(Number(removeButton.dataset.removeInstance));
      }
    } else {
      const focusButton = target.closest('[data-focus-instance]');
      if (focusButton) {
        focusImage(Number(focusButton.dataset.focusInstance));
      } else if (!target.closest(PANEL_CONTROL_SELECTOR)) {
        // Anywhere else on the column — the header, the empty catalogue, the
        // padding — folds it. Controls keep their own meaning, and the fold is
        // suspended while the edit form is open: an accidental click on the
        // padding must not throw away unsaved fields.
        if (editingTrailIndex < 0) toggleTrailsPanel();
      }
    }
  }
}

function previewTrailFromEvent(event, clear = false) {
  if (!trailsPanelEl || trailsPanelEl.dataset.view !== 'list') return;
  const item = event.target instanceof Element
    ? event.target.closest('.trail-item')
    : null;
  if (clear) {
    if (item && event.relatedTarget instanceof Node && item.contains(event.relatedTarget)) return;
    S.previewTrailIndex = -1;
    S.trailsOverview = trailsPanelEl.classList.contains('is-open') &&
      S.activeTrailIndex < 0 && S.selectedTrailIndex < 0;
  } else if (item) {
    S.previewTrailIndex = Number(item.dataset.trailIndex);
    S.trailsOverview = false;
  }
  updateTrailLineStyles();
  updateTrailDim();
  document.querySelectorAll('.trail-item').forEach((row, index) => {
    row.classList.toggle('highlighted', index === S.previewTrailIndex);
  });
}

function reorderTrail(fromId, toId) {
  const trail = S.trails[S.activeTrailIndex];
  if (!trail || fromId === toId) return;
  const from = trail.imageIds.indexOf(fromId);
  const to = trail.imageIds.indexOf(toId);
  if (from < 0 || to < 0) return;
  const [id] = trail.imageIds.splice(from, 1);
  trail.imageIds.splice(to, 0, id);
  updateTrailLineStyles();
  renderTrailsPanel();
  persistTrail(trail);
  updateTrailDim();
}

function handlePanelKeydown(event) {
  const step = event.target instanceof Element
    ? event.target.closest('.trail-step')
    : null;
  if (event.key === 'Escape') {
    if (confirmingDiscard) {
      confirmingDiscard = false;
      renderTrailsPanel();
    } else if (S.activeTrailIndex >= 0) {
      goBackToCatalogue();
    } else if (S.selectedTrailIndex >= 0) {
      goBackToCatalogue();
    } else {
      toggleTrailsPanel(false);
    }
    event.preventDefault();
    event.stopPropagation();
    return;
  }
  if (!step || !event.altKey || !['ArrowUp', 'ArrowDown'].includes(event.key)) return;
  const trail = S.trails[S.activeTrailIndex];
  if (!trail) return;
  const from = trail.imageIds.indexOf(Number(step.dataset.instance));
  const to = from + (event.key === 'ArrowUp' ? -1 : 1);
  if (from < 0 || to < 0 || to >= trail.imageIds.length) return;
  event.preventDefault();
  event.stopPropagation();
  reorderTrail(trail.imageIds[from], trail.imageIds[to]);
  document.querySelector(`.trail-step[data-instance="${trail.imageIds[to]}"]`)?.focus();
}

// The hand closes on press, before any movement: on a thumbnail a press is
// the beginning of a reorder even when it turns out to be a click.
function setPressing(on) {
  trailsPanelEl?.classList.toggle('is-pressing', on);
  document.body.classList.toggle('is-trail-dragging', on);
}

// Abandon whatever a pointer is doing to the column: drop the floating copy,
// turn the placeholder back into a thumbnail, and reopen the hand.
function cancelDrag() {
  if (dragGhost) {
    dragGhost.remove();
    dragGhost = null;
  }
  if (dragState?.step) dragState.step.classList.remove('dragging');
  dragState = null;
  setPressing(false);
}

// The step's number chip is its position in the trail, so it has to follow a
// live reorder rather than wait for the next render.
function renumberSteps() {
  const steps = document.querySelectorAll('#trails-current .trail-step');
  steps.forEach((step, index) => {
    const chip = step.querySelector('.trail-step-number');
    if (chip) chip.textContent = String(index + 1);
  });
  if (dragGhost && dragState) {
    const position = Array.prototype.indexOf.call(steps, dragState.step);
    const chip = dragGhost.querySelector('.trail-step-number');
    if (chip && position >= 0) chip.textContent = String(position + 1);
  }
}

// Lift a copy of the step onto the pointer. It is a child of the panel so it
// keeps the step's own styling, but `position: fixed` (see CSS) keeps it out
// of the column's clipping and out of its flow.
function liftDragGhost() {
  const step = dragState.step;
  const rect = step.getBoundingClientRect();
  const ghost = step.cloneNode(true);
  ghost.removeAttribute('data-instance');
  ghost.removeAttribute('tabindex');
  ghost.classList.remove('dragging', 'selected');
  ghost.classList.add('trail-drag-ghost');
  ghost.setAttribute('aria-hidden', 'true');
  ghost.style.left = `${rect.left}px`;
  ghost.style.top = `${rect.top}px`;
  ghost.style.width = `${rect.width}px`;
  ghost.style.height = `${rect.height}px`;
  const rowColor = getComputedStyle(step).getPropertyValue('--row-color');
  if (rowColor) ghost.style.setProperty('--row-color', rowColor);
  trailsPanelEl.appendChild(ghost);
  dragGhost = ghost;
  dragState.moved = true;
  dragState.step.classList.add('dragging');
}

function handleDragStart(event) {
  if (dragState || S.activeTrailIndex < 0 || event.button !== 0 ||
      !(event.target instanceof Element)) return;
  // The ✕ removes an image, so it must never start a reorder.
  if (event.target.closest('.trail-step-remove')) return;
  // A reorder can start on the number chip or on the picture itself; both are
  // drag surfaces, and a press that does not move still counts as a click.
  const origin = event.target.closest('[data-drag-handle], .trail-current-item');
  const step = origin?.closest('.trail-step');
  if (!origin || !step) return;
  dragState = {
    id: Number(step.dataset.instance),
    pointerId: event.pointerId,
    startX: event.clientX,
    startY: event.clientY,
    moved: false,
    step,
  };
  setPressing(true);
  origin.setPointerCapture?.(event.pointerId);
}

function handleDragMove(event) {
  if (!dragState || dragState.pointerId !== event.pointerId) return;
  const dx = event.clientX - dragState.startX;
  const dy = event.clientY - dragState.startY;
  if (!dragState.moved && Math.hypot(dx, dy) < 5) return;
  if (!dragState.moved) liftDragGhost();
  event.preventDefault();
  // The copy stays under the finger: translate it by the pointer's travel, so
  // the point that was grabbed is still the point held.
  dragGhost.style.transform = `translate(${dx}px, ${dy}px) scale(1.04)`;
  const underPointer = document.elementFromPoint(event.clientX, event.clientY);
  const target = underPointer instanceof Element
    ? underPointer.closest('.trail-step')
    : null;
  if (!target || target === dragState.step) return;
  const box = target.getBoundingClientRect();
  const after = event.clientY > box.top + box.height / 2;
  target.parentElement?.insertBefore(dragState.step, after ? target.nextSibling : target);
  renumberSteps();
}

// Read the order back out of the column the pointer just arranged.
function commitDragOrder() {
  const row = document.getElementById('trails-current');
  const trail = S.trails[S.activeTrailIndex];
  if (!row || !trail) return;
  trail.imageIds = Array.from(row.querySelectorAll('.trail-step'), el => Number(el.dataset.instance));
  updateTrailLineStyles();
  persistTrail(trail);
  updateTrailDim();
}

function handleDragEnd(event) {
  if (!dragState || dragState.pointerId !== event.pointerId) return;
  const moved = dragState.moved;
  cancelDrag();
  if (!moved) return;
  suppressPanelClickUntil = performance.now() + 250;
  commitDragOrder();
  renderTrailsPanel();
}

export function initTrails() {
  createSelectionHighlightMesh();
  trailsPanelEl = document.getElementById('trails-panel');
  trailsToggleEl = document.getElementById('trails-collapse-btn');
  loadTrails();

  if (!trailsPanelEl) return;
  trailsPanelEl.addEventListener('click', handlePanelClick);
  trailsPanelEl.addEventListener('pointerover', event => previewTrailFromEvent(event));
  trailsPanelEl.addEventListener('pointerout', event => previewTrailFromEvent(event, true));
  trailsPanelEl.addEventListener('focusin', event => previewTrailFromEvent(event));
  trailsPanelEl.addEventListener('focusout', event => previewTrailFromEvent(event, true));
  trailsPanelEl.addEventListener('keydown', handlePanelKeydown);
  // The edit form owns the keyboard while it is open: the arrows move the
  // caret and Escape closes the form, not the trail. Enter saves from the name
  // field; in the description it is a newline, so the chord saves there.
  const editForm = document.getElementById('trail-edit-form');
  editForm?.addEventListener('submit', (event) => {
    event.preventDefault();
    finishTrailEdit(true);
  });
  editForm?.addEventListener('keydown', (event) => {
    event.stopPropagation();
    if (event.key === 'Escape') {
      event.preventDefault();
      finishTrailEdit(false);
    } else if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
      event.preventDefault();
      finishTrailEdit(true);
    }
  });
  trailsPanelEl.addEventListener('pointerdown', handleDragStart);
  trailsPanelEl.addEventListener('pointermove', handleDragMove);
  trailsPanelEl.addEventListener('pointerup', handleDragEnd);
  trailsPanelEl.addEventListener('pointercancel', handleDragEnd);
  // A window can lose focus mid-gesture (alt-tab, a native dialog) and the
  // release never arrives; let go here rather than leave a copy floating.
  window.addEventListener('blur', () => {
    if (!dragState) return;
    const moved = dragState.moved;
    cancelDrag();
    if (!moved) return;
    commitDragOrder();
    renderTrailsPanel();
  });

  // The labels wrap at the viewport edge, so their boxes are remeasured after
  // a resize rather than cached for the session.
  window.addEventListener('resize', () => { pictureCommandSizes.clear(); });

  addToTrailBtn = document.getElementById('add-to-trail-btn');
  addToTrailBtn?.addEventListener('click', (event) => {
    // It is a scene overlay, so the click must not also land on the canvas
    // (which would re-select whatever is behind the button).
    event.stopPropagation();
    if (S.selectedInstanceId !== null) addToTrail(S.selectedInstanceId);
  });
  newTrailBtn = document.getElementById('new-trail-btn');
  newTrailBtn?.addEventListener('click', (event) => {
    event.stopPropagation();
    startNewTrail();
  });

  trailsPanelEl.classList.remove('is-open');
  S.trailsOverview = false;
  syncTrailsPanel();
  renderTrailsPanel();
  window.addEventListener('selection:change', renderTrailsPanel);
}
