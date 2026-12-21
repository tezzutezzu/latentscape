// Grid view: a flat, scrollable contact sheet of every image.
//
// It is not a separate renderer. The grid is just another assignment of
// `S.targetPositions`, so picking, the trail rings, the hi-res swap and the
// info panel all keep working exactly as they do in 3D and 2D. What is
// different is the camera: it is locked frontal and the wheel scrolls the sheet
// vertically instead of dollying, because a contact sheet is read top to
// bottom, not orbited. Cells are ordered chronologically and the decade rail
// jumps between the eras.
import * as THREE from 'three';
import { S, IMAGE_SIZE } from './state.js';
import { t } from './i18n.js';

const GRID_COLUMNS = 5;

// Gap between cells, as a fraction of the largest quad edge. Quads are
// contain-fitted to IMAGE_SIZE on their long side, so a cell of IMAGE_SIZE plus
// this gap can never let two images touch.
const GRID_GAP = IMAGE_SIZE * 0.18;

// Breathing room around the outer images of the sheet, as a fraction of their
// span. Deliberately small: a contact sheet reads edge to edge, and the wheel is
// reserved for scrolling, so this framing is the only zoom the grid ever has.
const GRID_FIT_MARGIN = 1.02;

// World units scrolled per unit of wheel deltaY. A trackpad notch is ~100, and
// one notch should move roughly four fifths of a row.
const SCROLL_PER_DELTA = 0.008;

/**
 * Assign every image to a grid cell and record where each decade starts.
 *
 * The sheet is chronological, top to bottom: the archive's era (an authored
 * keyword) is the only date that describes the photograph, so it is the sort
 * key. Undated images go last, in catalog order, because there is nothing
 * honest to sort them by.
 */
export function layoutGrid() {
  const count = S.catalogData.length;
  if (!count) {
    S.grid = null;
    renderDecadeRail();
    return null;
  }

  const cols = Math.min(GRID_COLUMNS, count);
  const rows = Math.ceil(count / cols);
  const cell = IMAGE_SIZE + GRID_GAP;

  const order = S.catalogData.map((_, i) => i).sort((a, b) => {
    const yearA = S.catalogData[a].year;
    const yearB = S.catalogData[b].year;
    if (yearA === null && yearB === null) return a - b;
    if (yearA === null) return 1;
    if (yearB === null) return -1;
    return yearA - yearB || a - b;
  });

  S.grid = {
    cols,
    rows,
    cell,
    width: cols * cell,
    height: rows * cell,
    // Catalog index for each slot, top-left to bottom-right.
    order,
    // Precomputed jump points: one per decade, with the slots it spans, so a
    // click on the rail scrolls straight to it instead of searching the sheet.
    decades: [],
  };

  order.forEach((instanceId, slot) => {
    const col = slot % cols;
    const row = Math.floor(slot / cols);
    S.targetPositions[instanceId].set(
      (col - (cols - 1) / 2) * cell,
      ((rows - 1) / 2 - row) * cell,
      0
    );
  });

  let current = null;
  order.forEach((instanceId, slot) => {
    const year = S.catalogData[instanceId].year;
    if (year === null) return;
    const decade = Math.floor(year / 10) * 10;
    if (!current || current.decade !== decade) {
      // The rail label is the one date string the interface writes itself, so
      // it follows the language — always with the full four-digit decade, since
      // a host of two-digit labels on the same track is unreadable.
      current = {
        decade,
        label: t('grid.decade', { decade: String(decade) }),
        firstSlot: slot,
        lastSlot: slot,
      };
      S.grid.decades.push(current);
    } else {
      current.lastSlot = slot;
    }
  });

  renderDecadeRail();
  return S.grid;
}

/** Row that brings the middle of a decade's band to the centre of the view. */
function decadeRow(decade) {
  if (!S.grid) return 0;
  const slot = (decade.firstSlot + decade.lastSlot) / 2;
  return Math.floor(slot / S.grid.cols);
}

// --- decade rail ------------------------------------------------------------
//
// The rail is a scrollbar, not a list of buttons: the sheet's decades are
// sampled along one continuous track, so a decade with many images gets the
// room it takes up and the thumb shows where the camera is. Labels that would
// collide (too few images between two eras) are dropped rather than stacked.

// Air required between two labels, in pixels, before the lower one steps aside.
const LABEL_GAP = 6;

// Heights measured when the rail was last laid out, so the animation loop can
// place the thumb without reading layout every frame. The track and the labels
// share a band inside the panel (see the CSS), so the two stay in step.
let trackHeight = 0;
let labelsHeight = 0;
let activeDecade = null;

function renderDecadeRail() {
  const rail = document.getElementById('decade-rail');
  if (!rail) return;

  const decades = (S.grid && S.grid.decades) || [];
  const rows = S.grid ? Math.max(S.grid.rows, 1) : 1;
  const labels = rail.querySelector('.decade-labels');
  labels.replaceChildren(...decades.map(decade => {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'decade-label';
    button.dataset.decade = String(decade.decade);
    // Where the era sits in the sheet, as a 0–1 share of the scroll track.
    button.dataset.position = String(
      rows > 1 ? decadeRow(decade) / (rows - 1) : 0
    );
    button.textContent = decade.label;
    button.title = t('grid.jumpTo', { decade: decade.label });
    button.addEventListener('click', (event) => {
      event.stopPropagation();
      scrollToRow(decadeRow(decade));
    });
    return button;
  }));

  // An archive with no dated images has nothing to jump to.
  rail.classList.toggle('hidden', decades.length === 0);

  layoutDecadeRail();
  activeDecade = null;
  updateDecadeRailActive();
}

/**
 * Hang the rail under the settings card and lay the labels along the track.
 *
 * The card's footprint is read rather than assumed: it changes width on narrow
 * screens and grows when the Parallax editor opens. The rail then takes all the
 * height left below it, because a longer track is what keeps era labels apart
 * in the first place.
 */
export function layoutDecadeRail() {
  const rail = document.getElementById('decade-rail');
  const panel = document.getElementById('ui-panel');
  if (!rail || !panel || rail.classList.contains('hidden')) return;

  const card = panel.getBoundingClientRect();
  const top = card.bottom + 16;
  rail.style.left = `${card.left}px`;
  rail.style.top = `${top}px`;
  rail.style.height = `${Math.max(120, window.innerHeight - top - 24)}px`;

  const track = rail.querySelector('.decade-track');
  const labels = rail.querySelector('.decade-labels');
  trackHeight = track ? track.clientHeight : 0;
  labelsHeight = labels ? labels.clientHeight : 0;
  placeDecadeLabels();
  updateDecadeRailActive();
}

/** Drop every label whose centre would sit too close to the one above it. */
function placeDecadeLabels() {
  const rail = document.getElementById('decade-rail');
  if (!rail || !labelsHeight) return;

  let floor = -Infinity;
  rail.querySelectorAll('.decade-label').forEach(label => {
    const y = Number(label.dataset.position) * labelsHeight;
    label.style.top = `${y}px`;
    // Measured shown: a display:none label has no height to space against.
    label.classList.remove('hidden');
    const half = (label.offsetHeight || 14) / 2;
    if (y - half < floor + LABEL_GAP) {
      label.classList.add('hidden');
    } else {
      floor = y + half;
    }
  });
}

// Which row is at the centre of the view, from where the camera is aimed.
function centredRow() {
  if (!S.grid || !S.controls) return 0;
  return (S.grid.rows - 1) / 2 - S.controls.target.y / S.grid.cell;
}

export function updateDecadeRailActive() {
  const rail = document.getElementById('decade-rail');
  const thumb = rail && rail.querySelector('.decade-thumb');
  if (!rail || !thumb || !S.grid || !S.controls || !trackHeight) return;

  syncDecadeThumb(thumb);

  const row = centredRow();
  const slot = Math.round(row) * S.grid.cols;
  const decade = S.grid.decades.find(
    d => slot >= d.firstSlot && slot <= d.lastSlot + S.grid.cols - 1
  );
  const key = decade ? decade.decade : null;
  if (key === activeDecade) return;
  activeDecade = key;

  rail.querySelectorAll('.decade-label').forEach(label => {
    label.classList.toggle('active', Number(label.dataset.decade) === key);
  });
}

/**
 * Thumb length is the share of the sheet that is on screen; its travel is the
 * share that has been scrolled. Together they make the rail read as a
 * scrollbar for the contact sheet.
 */
function syncDecadeThumb(thumb) {
  const distance = S.camera.position.distanceTo(S.controls.target);
  const { min, max } = gridScrollRange(distance);
  const content = S.grid.rows * S.grid.cell;
  const share = content > 0
    ? THREE.MathUtils.clamp(visibleHeight(distance) / content, 0, 1)
    : 1;
  const height = Math.min(Math.max(share * trackHeight, 24), trackHeight);
  const travel = Math.max(trackHeight - height, 0);
  const scrolled = max > min
    ? THREE.MathUtils.clamp((max - S.controls.target.y) / (max - min), 0, 1)
    : 0;

  thumb.style.height = `${height}px`;
  thumb.style.top = `${scrolled * travel}px`;
}

// Smoothly scroll the sheet so `row` is centred. The camera moves with the
// target, which slides the sheet past a fixed viewpoint rather than tilting it.
function scrollToRow(row) {
  if (!S.grid || !S.controls) return;

  const distance = S.camera.position.distanceTo(S.controls.target);
  const { min, max } = gridScrollRange(distance);
  const desired = ((S.grid.rows - 1) / 2 - row) * S.grid.cell;
  const endY = THREE.MathUtils.clamp(desired, min, max);
  const startY = S.controls.target.y;
  const delta = endY - startY;
  if (Math.abs(delta) < 1e-3) return;

  // Claim the camera so a flight started elsewhere cannot fight this scroll.
  const scrollId = ++S.cameraFlightId;
  const startTime = performance.now();
  const duration = 650;
  S.isAnimating = true;

  function step(now) {
    if (scrollId !== S.cameraFlightId) return;
    const progress = Math.min((now - startTime) / duration, 1);
    const eased = 1 - Math.pow(1 - progress, 3);
    moveToY(startY + delta * eased);
    if (progress < 1) {
      requestAnimationFrame(step);
    } else {
      S.isAnimating = false;
    }
  }

  requestAnimationFrame(step);
}

/** Slide the sheet vertically: the camera moves with the target, never tilts. */
function moveToY(y) {
  if (!S.grid || !S.controls) return;
  const dy = y - S.controls.target.y;
  if (dy === 0) return;
  S.controls.target.y = y;
  S.camera.position.y += dy;
  updateDecadeRailActive();
}

/**
 * Scroll to a 0–1 share of the sheet, 0 being the first row. This is the rail's
 * own mapping, so a drag or a click on the track lands where the thumb is.
 */
function scrollToFraction(fraction) {
  if (!S.grid || !S.controls) return;
  const distance = S.camera.position.distanceTo(S.controls.target);
  const { min, max } = gridScrollRange(distance);
  // A drag supersedes a flight or a label jump already in the air.
  S.cameraFlightId++;
  moveToY(max + (min - max) * THREE.MathUtils.clamp(fraction, 0, 1));
}

function visibleHeight(distance) {
  return 2 * distance * Math.tan((S.camera.fov * Math.PI) / 180 / 2);
}

// Gap kept between the sheet and the floating panels that frame it.
const GRID_PANEL_GAP = 12;

function isShown(el) {
  return Boolean(el && el.getBoundingClientRect().width);
}

/**
 * The strip of the window that the floating panels leave free, in CSS pixels.
 *
 * The renderer is the whole window and the panels hang over it: the settings
 * card and the decade rail on the left, the trails column on the right. The
 * sheet is framed inside what those leave, so neither the rail's labels nor the
 * trails column sit on a thumbnail. They are measured rather than taken from
 * the tokens because both change size (the rail only exists in this view; the
 * trails panel expands).
 *
 * A panel that ends above the first row cannot reach the sheet, so the trails
 * column — a header at the top until it is expanded — only takes width away
 * once it runs past the settings card.
 */
function gridFreeBand() {
  const width = S.renderer.domElement.clientWidth || window.innerWidth;
  const rail = document.getElementById('decade-rail');
  const trails = document.getElementById('trails-panel');
  const railRect = isShown(rail) ? rail.getBoundingClientRect() : null;
  const trailsRect = isShown(trails) ? trails.getBoundingClientRect() : null;
  const sheetTop = gridSheetTop();
  const trailsReach = trailsRect && trailsRect.bottom > sheetTop;
  return {
    width,
    left: railRect ? railRect.right + GRID_PANEL_GAP : GRID_PANEL_GAP,
    right: trailsReach ? trailsRect.left - GRID_PANEL_GAP : width - GRID_PANEL_GAP,
  };
}

/** First row's top edge in CSS pixels: below the settings card, clear of it. */
function gridSheetTop() {
  const card = document.getElementById('ui-panel');
  return isShown(card)
    ? card.getBoundingClientRect().bottom + GRID_PANEL_GAP
    : GRID_PANEL_GAP;
}

/** The page is in CSS pixels and the camera is in world units: convert. */
function pixelsToWorld(distance) {
  const height = S.renderer.domElement.clientHeight || window.innerHeight;
  return visibleHeight(distance) / height;
}

/** Distance at which all five columns fit across the band the panels leave. */
export function gridFitDistance() {
  if (!S.grid) return 500;
  const height = S.renderer.domElement.clientHeight || window.innerHeight;
  const { left, right } = gridFreeBand();
  const usable = Math.max(1, right - left);
  const vFov = (S.camera.fov * Math.PI) / 180;
  const hFov = 2 * Math.atan(Math.tan(vFov / 2) * (usable / height));
  // Fit the outer *images*, not the cell pitch: `grid.width` includes half a gap
  // past each end column, which is dead space the framing should not reserve.
  const extent = S.grid.width - GRID_GAP;
  return (extent / 2) / Math.tan(hFov / 2) * GRID_FIT_MARGIN;
}

/**
 * The range the camera's target Y may take. `max` frames the first row, `min`
 * frames the last; when the whole sheet fits on screen both collapse to 0.
 */
function gridScrollRange(distance) {
  if (!S.grid) return { min: 0, max: 0 };
  // Half-extent of the sheet, plus a margin so the first and last rows do not
  // sit flush against the viewport edge.
  const half = ((S.grid.rows - 1) / 2) * S.grid.cell + IMAGE_SIZE / 2;
  const margin = IMAGE_SIZE * 0.15;
  const visible = visibleHeight(distance);
  // The top of the sheet starts below the settings card, not under it.
  const upper = half + margin + gridSheetTop() * pixelsToWorld(distance) - visible / 2;
  const lower = -half - margin + visible / 2;
  return lower >= upper ? { min: 0, max: 0 } : { min: lower, max: upper };
}

/** Frontal camera framing the top of the sheet. */
export function gridHome() {
  const distance = gridFitDistance();
  const { max } = gridScrollRange(distance);
  // Centre the sheet in the free band rather than in the window: the rail and
  // the trails column are different widths, so their centres differ.
  const { width, left, right } = gridFreeBand();
  const x = -(((left + right) / 2) - width / 2) * pixelsToWorld(distance);
  return {
    position: new THREE.Vector3(x, max, distance),
    target: new THREE.Vector3(x, max, 0),
  };
}

/**
 * Scroll the sheet by a wheel delta. Returns false when there is nothing to
 * scroll, so the caller can fall through to OrbitControls' own zoom.
 */
function scrollGrid(deltaY) {
  if (!S.grid || !S.controls) return false;

  // Anchor on the live target rather than a stored offset: focusImage() and a
  // left-drag pan both move it, and scrolling must continue from wherever the
  // camera actually is.
  const distance = S.camera.position.distanceTo(S.controls.target);
  const { min, max } = gridScrollRange(distance);
  moveToY(THREE.MathUtils.clamp(
    S.controls.target.y - deltaY * S.grid.cell * SCROLL_PER_DELTA, min, max));
  return true;
}

/**
 * Route the wheel to scrolling while the grid is showing. Capture phase on
 * `window` because OrbitControls listens on the canvas: by the time a bubble
 * listener there ran, the camera would already have dollied.
 */
export function initGridScroll() {
  window.addEventListener('wheel', (event) => {
    if (S.viewMode !== 'grid' || !S.grid) return;
    event.preventDefault();
    event.stopPropagation();
    scrollGrid(event.deltaY);
  }, { capture: true, passive: false });
}

/**
 * Wire the decade rail: drag it like a scrollbar, and keep it hung under the
 * settings card as the card or the window changes size.
 */
export function initDecadeRail() {
  const rail = document.getElementById('decade-rail');
  const track = rail && rail.querySelector('.decade-track');
  const thumb = rail && rail.querySelector('.decade-thumb');
  if (!track || !thumb) return;

  // The Parallax editor grows the card, so the rail's top edge is measured
  // again whenever the card's footprint changes, not just on window resize.
  const panel = document.getElementById('ui-panel');
  if (panel && typeof ResizeObserver === 'function') {
    new ResizeObserver(() => layoutDecadeRail()).observe(panel);
  }
  window.addEventListener('resize', layoutDecadeRail);

  // Where a pointer sits on the track, as the share of the sheet it selects.
  // The thumb is centred on the pointer, so grabbing its middle does not jump.
  const fractionAt = (clientY) => {
    const rect = track.getBoundingClientRect();
    const travel = Math.max(rect.height - thumb.offsetHeight, 1);
    return THREE.MathUtils.clamp(
      (clientY - rect.top - thumb.offsetHeight / 2) / travel, 0, 1);
  };

  let dragId = null;
  track.addEventListener('pointerdown', (event) => {
    if (event.button !== 0) return;
    event.preventDefault();
    dragId = event.pointerId;
    track.setPointerCapture(event.pointerId);
    scrollToFraction(fractionAt(event.clientY));
  });
  track.addEventListener('pointermove', (event) => {
    if (event.pointerId !== dragId) return;
    scrollToFraction(fractionAt(event.clientY));
  });
  const endDrag = (event) => {
    if (event.pointerId !== dragId) return;
    dragId = null;
    if (track.hasPointerCapture(event.pointerId)) {
      track.releasePointerCapture(event.pointerId);
    }
  };
  track.addEventListener('pointerup', endDrag);
  track.addEventListener('pointercancel', endDrag);
}
