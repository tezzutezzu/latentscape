// Three.js scene setup, instanced-mesh animation and camera framing.
import { S, IMAGE_SIZE, emphasizedTrailIndex } from './state.js';
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { GUI } from 'three/addons/libs/lil-gui.module.min.js';
import { layoutGrid, gridFitDistance } from './grid.js';

// Where the axis names sit, as a fraction of the map's half extent beyond it.
const AXIS_LABEL_GAP = IMAGE_SIZE;

// Keeps a clamped label fully inside the viewport.
const AXIS_LABEL_MARGIN = 20;

let axisLabels = null;
const _axisPoint = new THREE.Vector3();

function axisLabelElements() {
  if (axisLabels) return axisLabels;
  const ends = ['x-to', 'x-from', 'y-to', 'y-from'];
  const found = ends.map((end) => document.querySelector(`#axis-labels [data-end="${end}"]`));
  if (found.some((el) => !el)) return null;
  axisLabels = {
    'x-to': found[0], 'x-from': found[1], 'y-to': found[2], 'y-from': found[3],
  };
  return axisLabels;
}

// Half-sizes, measured once per label text: the clamp below has to know how
// much room the label needs, and measuring every frame would force a layout.
const labelSizes = new WeakMap();

function placeAxisLabel(element, x, y, text, width, height) {
  if (!text) {
    element.classList.remove('is-visible');
    return;
  }

  if (element.textContent !== text) element.textContent = text;
  let size = labelSizes.get(element);
  if (!size || size.text !== text) {
    size = {
      text,
      halfWidth: element.offsetWidth / 2,
      halfHeight: element.offsetHeight / 2,
    };
    labelSizes.set(element, size);
  }

  // Clamped so the whole label stays inside the viewport once the map is
  // zoomed past its ends.
  _axisPoint.set(x, y, 0).project(S.camera);
  const minX = AXIS_LABEL_MARGIN + size.halfWidth;
  const maxX = Math.max(minX, width - AXIS_LABEL_MARGIN - size.halfWidth);
  const minY = AXIS_LABEL_MARGIN + size.halfHeight;
  const maxY = Math.max(minY, height - AXIS_LABEL_MARGIN - size.halfHeight);
  const screenX = Math.min(Math.max((_axisPoint.x * 0.5 + 0.5) * width, minX), maxX);
  const screenY = Math.min(Math.max((-_axisPoint.y * 0.5 + 0.5) * height, minY), maxY);

  element.style.left = `${screenX}px`;
  element.style.top = `${screenY}px`;
  element.classList.add('is-visible');
}

/**
 * Name the two formula axes at the ends of the map.
 *
 * Called every frame: the labels are pinned to world points past each end of
 * the cloud, projected with the live camera, so they follow a pan and a zoom.
 * Only the Cartesian has axes to name, and only in its flat view.
 */
export function updateAxisLabels() {
  const labels = axisLabelElements();
  if (!labels) return;

  const axes = S.parallaxAxes;
  const canvas = S.renderer && S.renderer.domElement;
  if (S.activeModel !== 'parallax' || S.viewMode !== '2d' || !axes || !canvas) {
    for (const element of Object.values(labels)) element.classList.remove('is-visible');
    return;
  }

  const width = canvas.clientWidth;
  const height = canvas.clientHeight;
  const halfX = S.extent2D ? S.extent2D.x / 2 : 0;
  const halfY = S.extent2D ? S.extent2D.z / 2 : 0;
  const gap = AXIS_LABEL_GAP;

  placeAxisLabel(labels['x-to'], halfX + gap, 0, axes.x.to, width, height);
  placeAxisLabel(labels['x-from'], -(halfX + gap), 0, axes.x.from, width, height);
  placeAxisLabel(labels['y-to'], 0, halfY + gap, axes.y.to, width, height);
  placeAxisLabel(labels['y-from'], 0, -(halfY + gap), axes.y.from, width, height);
}

export function setupScene() {
  const container = document.getElementById('canvas-container');
  S.scene = new THREE.Scene();
  THREE.ColorManagement.enabled = false;

  // Viewport backdrop comes from the --scene-bg custom property so the palette
  // stays tunable from CSS. Falls back if the variable is missing.
  const sceneBg = getComputedStyle(document.documentElement)
    .getPropertyValue('--scene-bg')
    .trim();
  S.scene.background = new THREE.Color(sceneBg || '#000000');
  // The renderer fills the viewport container; measurements come from its
  // actual box so embedded layouts and browser resizing stay accurate.
  const viewW = container.clientWidth || window.innerWidth;
  const viewH = container.clientHeight || window.innerHeight;
  S.camera = new THREE.PerspectiveCamera(60, viewW / viewH, 1.0, 5000);
  S.camera.position.set(0, 20, 500);

  // The frame goes straight to the default framebuffer — no post-processing —
  // so MSAA resolves the quad edges for real. high-performance asks for the
  // discrete GPU where there is one.
  S.renderer = new THREE.WebGLRenderer({
    antialias: true,
    powerPreference: 'high-performance',
  });
  S.renderer.setSize(viewW, viewH);
  S.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
  container.appendChild(S.renderer.domElement);

  // The controls are a tuning surface, not part of the normal workflow: they
  // live in the hidden debug panel (⇧D) instead of floating over the viewport.
  // Hosting the GUI in a container also keeps lil-gui from applying its
  // autoPlace fixed positioning.
  const gui = new GUI({ title: 'Rendering', container: document.getElementById('debug-panel-body') });

  // Render scale is global: it multiplies the pixel ratio for every target, so
  // it sits at the root rather than inside a feature folder.
  gui.add(S, 'renderScale', 0.5, 1, 0.05).name('Render scale').onChange(resizeViewport);

  const fogFolder = gui.addFolder('Fog');
  fogFolder.add(S, 'fogAmount', 0, 1, 0.05).name('Amount').onChange(updateFog);
  fogFolder.add(S, 'focusFogScale', 1, 3, 0.05).name('On selection').onChange(updateFog);
  fogFolder.add(S, 'focusFogSpan', 0.1, 1, 0.05).name('Focus reach').onChange(updateFog);

  const fadeFolder = gui.addFolder('Proximity fade');
  fadeFolder.add(S, 'fadeFrom', 0, 20, 0.05).name('From (gone)')
    .onChange(v => { const u = materialUniforms(); if (u) u.uFadeFrom.value = v; });
  fadeFolder.add(S, 'fadeTo', 0, 30, 0.05).name('To (opaque)')
    .onChange(v => { const u = materialUniforms(); if (u) u.uFadeTo.value = v; });

  S.controls = new OrbitControls(S.camera, S.renderer.domElement);
  S.controls.enableDamping = true;
  S.controls.dampingFactor = 0.05;
  // Well inside the ~4.5-unit focus flight, so landing on an image is never
  // clamped and there is room to lean in by hand afterwards. At 1.6 a quad of
  // IMAGE_SIZE fills ~163% of a 60° frame: you can push past its edges.
  // `near` and the proximity fade are tuned to follow this - see
  // updateClipPlanes() and S.fadeFrom in js/state.js.
  S.controls.minDistance = ZOOM_IN_DISTANCE;
  // Placeholder until a layout exists: applyZoomLimits() replaces it with the
  // fitted framing times ZOOM_OUT_MARGIN on every layout/view change.
  S.controls.maxDistance = 2000;
  S.controls.target.set(0, 0, 0);
  // Wheel and pinch zoom toward the pointer instead of the orbit target: the
  // point under the mouse stays under the mouse while the camera dollies down
  // its ray. The grid's wheel-to-scroll handler still wins there, because it
  // stops the event in the capture phase.
  S.controls.zoomToCursor = true;

  const zoomFolder = gui.addFolder('Zoom');
  zoomFolder.add(S.controls, 'zoomSpeed', 0.5, 8, 0.1).name('Wheel speed');
  zoomFolder.add(S.controls, 'minDistance', 0.2, 4, 0.05).name('Near limit');

  S.scene.add(new THREE.AmbientLight(0xffffff, 1.0));

  // Default camera position for reset
  S.defaultCameraPos = S.camera.position.clone();
  S.defaultTarget = S.controls.target.clone();

  S.dummy = new THREE.Object3D();
  S.selDummy = new THREE.Object3D();

  return S.renderer;
}

// Brings every viewport-dependent buffer back in step with the canvas.
export function resizeViewport() {
  const container = document.getElementById('canvas-container');
  const width = container.clientWidth || window.innerWidth;
  const height = container.clientHeight || window.innerHeight;
  const pixelRatio = Math.min(window.devicePixelRatio, 2) * S.renderScale;

  S.camera.aspect = width / height;
  S.camera.updateProjectionMatrix();

  // The default framing depends on the viewport's aspect ratio, so keep it in
  // step; otherwise the first reset after a resize frames the cloud wrongly.
  if (S.viewMode !== 'grid') fitDefaultCamera();

  S.renderer.setPixelRatio(pixelRatio);
  S.renderer.setSize(width, height);

  // A Line2 measures its width in screen pixels, so every trail line needs to
  // know the viewport it is drawn into.
  for (const line of S.trailLines) {
    line.material?.resolution?.set(width, height);
  }
}

export function recalculateTargets() {
  if (!S.catalogData.length) return;

  // Grid is a layout of its own: catalog order in a fixed-column sheet, not a
  // projection, so none of the bounds below apply to it.
  if (S.viewMode === 'grid') {
    layoutGrid();
    if (S.grid) {
      S.extent2D = { x: S.grid.width, z: S.grid.height };
      applyZoomLimits(gridFitDistance());
    }
    S.layoutSettled = false;
    updateFog();
    return;
  }

  S.grid = null;

  // Parallax is a plane: the layout comes from the last projection the panel
  // applied (a flat (n * 2) array of x/y plane coordinates), not from the
  // catalog. Until it lands, the map keeps the positions of the model it was
  // entered from.
  const parallax = S.activeModel === 'parallax' ? S.parallaxPositions : null;

  let maxAbsX = 0;
  let maxAbsZ = 0;

  S.catalogData.forEach((item, i) => {
    const pos2D = S.activeModel === 'dino' ? item.dinoUmapPos2D :
      S.activeModel === 'color' ? item.colorPos2D : item.umapPos2D;

    // Parallax never reaches the 3D branch: entering it forces the 2D view.
    const pos3D = S.activeModel === 'dino' ? item.dinoUmapPos3D :
      S.activeModel === 'color' ? item.colorPos3D : item.umapPos3D;

    if (S.viewMode === '2d') {
      // The viewer's flat views are the XY plane, facing the camera. `pos2D.z`
      // carries the second coordinate of every 2D layout (see coord2d_xz in
      // backend/main.py), so the plane's v axis is world Y.
      const x = parallax ? parallax[i * 2] : pos2D.x;
      const y = parallax ? parallax[i * 2 + 1] : pos2D.z;
      S.targetPositions[i].set(x, y, 0);
      maxAbsX = Math.max(maxAbsX, Math.abs(x));
      maxAbsZ = Math.max(maxAbsZ, Math.abs(y));
    } else {
      S.targetPositions[i].set(pos3D.x, pos3D.y, pos3D.z);
    }
  });

  S.extent2D = {
    x: maxAbsX * 2 + IMAGE_SIZE,
    z: maxAbsZ * 2 + IMAGE_SIZE
  };

  // A new layout was requested: restart the easing loop.
  S.layoutSettled = false;

  // Framing and fog both derive from the layout, so they follow it.
  fitDefaultCamera();
  updateFog();
}

// Squared distance below which an instance counts as having reached its target.
const SETTLE_EPSILON_SQ = 1e-6;

// Direction of the default 3D view, as the unit vector of the original
// hand-picked framing (0, 20, 500): nearly head-on, tilted up a couple of
// degrees. Only the *distance* is derived from the layout.
const DEFAULT_VIEW_DIR = new THREE.Vector3(0, 20, 500).normalize();

// Breathing room around the cloud, as a fraction of the fitted distance.
const DEFAULT_FIT_MARGIN = 1.05;

// Smallest radius to fit for, so a single-image or degenerate layout does not
// put the camera inside the picture.
const MIN_FIT_RADIUS = 8;

// Closest the camera may dolly. A fixed 3.0 stopped the quad at ~87% of the
// viewport height, i.e. you could never get closer than "the whole picture".
const ZOOM_IN_DISTANCE = 1.6;

// How far past the fitted framing the camera may dolly out. A flat
// maxDistance=2000 left 6.4x of empty travel past the point where the whole
// layout already fits (3D fits at ~310, 2D at ~825 on a 1600px-wide viewport).
const ZOOM_OUT_MARGIN = 1.3;

// Near plane as a fraction of the distance to the orbit target, so depth
// precision follows the zoom: a fixed 0.1 would cost 10x the precision at the
// overview, where ~10k quads rely on the depth buffer to sort themselves.
const NEAR_RATIO = 0.02;
const NEAR_MIN = 0.05;
const NEAR_MAX = 10;

// Where the fog ramp begins, as a quantile of the view-depth distribution:
// the nearest 55% of the cloud stays untouched and the ramp runs out to the
// furthest image. Measured on the current archive this gives ~0.18 mean fog,
// i.e. the back third recedes — a radius-based fit instead washed out half the
// cloud, because the cloud is much shallower in view depth than it is wide.
const FOG_NEAR_QUANTILE = 0.55;

const _fogScratch = new THREE.Vector3();
const _fogDepth = new THREE.Vector3();

// Uniform block of the instance material, or null before the catalog has built
// it. The debug controls exist from setupScene onwards, so they must tolerate
// being moved before any photos are on screen.
function materialUniforms() {
  const material = S.instancedMesh && S.instancedMesh.material;
  return (material && material.uniforms) || null;
}

/**
 * Fog ramp anchored on the selected image, or null when nothing is selected.
 *
 * Unlike the layout ramp below, this is measured from where the camera is *now*
 * rather than from a fixed framing. Both halves of that matter: the ramp has to
 * follow the flight in (so the effect builds instead of popping on click) and
 * to follow a dolly afterwards, and "behind the selected image" is only
 * meaningful from the current viewpoint. The cost is one dot product per image,
 * so the caller can rerun it every frame without allocating.
 *
 * The selected image lands exactly on `near`, so it is never tinted itself, and
 * everything nearer than it is outside the ramp and stays clean too.
 */
function focusRamp() {
  const id = S.selectedInstanceId;
  if (id === null || !S.camera || !S.controls) return null;
  const selected = S.currentPositions && S.currentPositions[id];
  if (!selected) return null;

  const view = _fogScratch.copy(S.controls.target).sub(S.camera.position).normalize();
  const near = _fogDepth.copy(selected).sub(S.camera.position).dot(view);
  // At or behind the near plane there is nothing sensible to ramp from.
  if (!(near > 0)) return null;

  // Depth of the furthest image still in front of the camera. Once the camera
  // has flown inside the cloud, most of it is behind the lens, so this has to
  // be measured: a bounding radius would put `far` past the back wall.
  let deepest = near;
  for (let i = 0; i < S.targetPositions.length; i++) {
    const depth = _fogDepth.copy(S.targetPositions[i]).sub(S.camera.position).dot(view);
    if (depth > deepest) deepest = depth;
  }

  const span = Math.max(1, (deepest - near) * S.focusFogSpan);
  return { near, far: near + span };
}

/**
 * Fit the fog ramp to the cloud's depth extent and push the distance fade
 * parameters to the material.
 *
 * "Auto-fit to the cloud extent" has to be measured along the view axis, not
 * from the bounding radius: the cloud's depth range (61..124) is far narrower
 * than its radius (55), so a radius-based ramp over-fogs by more than 2x.
 */
export function updateFog() {
  const material = S.instancedMesh && S.instancedMesh.material;
  const uniforms = material && material.uniforms;
  if (!uniforms || !uniforms.uFogNear) return;

  // Fog is a 3D cue. In 2D the layout is a plane at constant depth and in grid
  // it is a contact sheet, so a depth ramp would tint everything uniformly.
  if (S.viewMode !== '3d' || !S.targetPositions.length || !S.defaultCameraPos) {
    uniforms.uFogAmount.value = 0;
    return;
  }

  if (S.scene.background) uniforms.uFogColor.value.copy(S.scene.background);

  // Selection wins over the layout ramp: the whole point is that the reference
  // depth moves onto the photo being looked at.
  const focus = focusRamp();
  if (focus) {
    uniforms.uFogNear.value = focus.near;
    uniforms.uFogFar.value = focus.far;
    // Multiplied, not added: a base Amount of 0 must still mean "no fog".
    uniforms.uFogAmount.value = Math.min(1, S.fogAmount * S.focusFogScale);
    return;
  }

  const view = _fogScratch.copy(S.defaultTarget).sub(S.defaultCameraPos).normalize();
  const depths = S.targetPositions.map(p => p.clone().sub(S.defaultCameraPos).dot(view))
    .sort((a, b) => a - b);
  const last = depths.length - 1;
  const near = depths[Math.floor(FOG_NEAR_QUANTILE * last)];
  const far = depths[last];

  uniforms.uFogNear.value = near;
  // smoothstep(0, 0, x) is a step function, which would split a degenerate
  // layout in half.
  uniforms.uFogFar.value = far > near ? far : near + 1;
  uniforms.uFogAmount.value = S.fogAmount;
}

function fitDefaultCamera() {
  if (!S.catalogData.length || !S.targetPositions.length) return;

  const centroid = new THREE.Vector3();
  for (const p of S.targetPositions) centroid.add(p);
  centroid.divideScalar(S.targetPositions.length);

  const tanV = Math.tan((S.camera.fov * Math.PI) / 180 / 2);
  const aspect = S.camera.aspect || 1;
  const tanH = tanV * aspect;

  let distance = MIN_FIT_RADIUS;
  for (let i = 0; i < S.targetPositions.length; i++) {
    const p = S.targetPositions[i];
    // Fit the quad, not its centre: an image at the edge of the cloud would
    // otherwise have half its width cut off by the viewport edge.
    const halfW = S.quadHalf ? S.quadHalf[i * 2] : 0;
    const halfH = S.quadHalf ? S.quadHalf[i * 2 + 1] : 0;
    const z = p.z - centroid.z;
    distance = Math.max(
      distance,
      z + (Math.abs(p.x - centroid.x) + halfW) / tanH,
      z + (Math.abs(p.y - centroid.y) + halfH) / tanV
    );
  }
  distance *= DEFAULT_FIT_MARGIN;

  S.defaultTarget = centroid.clone();
  S.defaultCameraPos = centroid.clone().addScaledVector(DEFAULT_VIEW_DIR, distance);
  applyZoomLimits(distance);
}

// Zoom-out stops just past the framing that already shows the whole layout, so
// the wheel does not spend its travel in empty space. The distance is refitted
// on every layout, model and viewport change, and the zoom-out limit follows.
function applyZoomLimits(fittedDistance) {
  S.controls.maxDistance = fittedDistance * ZOOM_OUT_MARGIN;
}

/**
 * Keep the near plane as far out as the current framing allows, and no further
 * in than the deepest zoom needs. Called every frame: moving `near` is only a
 * projection-matrix rebuild, and it is skipped unless it moved by 5%.
 */
export function updateClipPlanes() {
  if (!S.camera || !S.controls) return;
  const distance = S.camera.position.distanceTo(S.controls.target);
  const near = THREE.MathUtils.clamp(distance * NEAR_RATIO, NEAR_MIN, NEAR_MAX);
  if (Math.abs(near - S.camera.near) / S.camera.near <= 0.05) return;
  S.camera.near = near;
  S.camera.updateProjectionMatrix();
}

// Put every instance on its target immediately, with no easing. Used once, when
// the first layout is built: the app opens on a settled layout instead of
// playing a one-second morph out of the coordinates the mesh was built with.
export function snapToLayout() {
  if (!S.instancedMesh || !S.catalogData.length) return;

  for (let i = 0; i < S.catalogData.length; i++) {
    const target = S.targetPositions[i];
    S.currentPositions[i].copy(target);
    S.instancedMesh.setMatrixAt(
      i, S.dummy.matrix.makeTranslation(target.x, target.y, target.z));
  }

  S.instancedMesh.instanceMatrix.needsUpdate = true;
  S.layoutSettled = true;
}

export function updatePositions() {
  if (!S.instancedMesh) return;

  // Billboarding happens in the vertex shader, so orbiting the camera no longer
  // invalidates the instance matrices. The only reason to rebuild and re-upload
  // the buffer is an in-flight layout transition — once everything has arrived
  // we can skip the whole pass (and its ~320KB/frame upload at 5k images).
  if (S.layoutSettled) return;

  let settled = true;

  for (let i = 0; i < S.catalogData.length; i++) {
    const curr = S.currentPositions[i];
    const targ = S.targetPositions[i];

    const dx = targ.x - curr.x;
    const dy = targ.y - curr.y;
    const dz = targ.z - curr.z;

    if (dx * dx + dy * dy + dz * dz > SETTLE_EPSILON_SQ) {
      curr.x += dx * 0.06;
      curr.y += dy * 0.06;
      curr.z += dz * 0.06;
      settled = false;
    } else {
      // The easing is asymptotic and would never land exactly; snap so the
      // settled test stays true on subsequent frames.
      curr.set(targ.x, targ.y, targ.z);
    }

    S.instancedMesh.setMatrixAt(i, S.dummy.matrix.makeTranslation(curr.x, curr.y, curr.z));
  }

  S.instancedMesh.instanceMatrix.needsUpdate = true;
  S.layoutSettled = settled;
}

// Scratch vectors reused across picks to avoid per-click allocation.
const _pickRight = new THREE.Vector3();
const _pickUp = new THREE.Vector3();
const _pickFwd = new THREE.Vector3();
const _pickTmp = new THREE.Vector3();
const _pickOffset = new THREE.Vector3();

// Returns the instance index under the given ray, or -1.
//
// THREE.InstancedMesh.raycast() tests the geometry as transformed by
// instanceMatrix, which now carries translation only — it would intersect
// quads lying flat in the XY plane rather than the billboards actually on
// screen. Instead we intersect analytically: every quad is parallel to the
// near plane, so the camera basis gives an exact hit test.
export function pickInstance(raycaster) {
  if (!S.instancedMesh || !S.catalogData.length) return -1;

  const m = S.camera.matrixWorld.elements;
  _pickRight.set(m[0], m[1], m[2]).normalize();
  _pickUp.set(m[4], m[5], m[6]).normalize();
  _pickFwd.set(-m[8], -m[9], -m[10]).normalize();

  const origin = raycaster.ray.origin;
  const dir = raycaster.ray.direction;

  const denom = dir.dot(_pickFwd);
  if (Math.abs(denom) < 1e-6) return -1;

  // Quads are contain-fitted to their image's aspect, so the bounds are
  // per-instance. Falling back to a square would let a wide panorama absorb
  // clicks across the whole IMAGE_SIZE box it barely occupies.
  const halves = S.quadHalf;
  const fallback = IMAGE_SIZE / 2;

  let bestId = -1;
  let bestT = Infinity;

  for (let i = 0; i < S.catalogData.length; i++) {
    const c = S.currentPositions[i];

    // Distance along the ray to the quad's plane.
    const t = _pickFwd.dot(_pickTmp.copy(c).sub(origin)) / denom;
    if (t <= 0 || t >= bestT) continue; // behind the camera, or already beaten

    const halfW = halves ? halves[i * 2] : fallback;
    const halfH = halves ? halves[i * 2 + 1] : fallback;

    // Hit point relative to the quad centre, in the camera's screen basis.
    _pickOffset.copy(dir).multiplyScalar(t).add(origin).sub(c);
    if (Math.abs(_pickOffset.dot(_pickRight)) > halfW) continue;
    if (Math.abs(_pickOffset.dot(_pickUp)) > halfH) continue;

    bestT = t;
    bestId = i;
  }

  return bestId;
}

// Dims every image that is NOT in the current highlight set (active search
// results). The selected image is exempt: it is the one the user is looking at,
// so it must never read as washed out, even when it is not a search result.
export function updateSelectionDim() {
  if (!S.instancedMesh) return;
  const attr = S.instancedMesh.geometry.attributes.aDim;
  if (!attr) return;

  const set = S.highlightSet;
  const selected = S.selectedInstanceId;
  for (let i = 0; i < S.catalogData.length; i++) {
    const dimmed = set ? !set.has(i) && i !== selected : false;
    attr.setX(i, dimmed ? 1 : 0);
  }
  attr.needsUpdate = true;
}

// Alpha an image outside the trail being viewed drops to. Low enough that the
// trail reads as the subject against the page, high enough that the rest of the
// cloud still reads as a cloud.
export const TRAIL_DIM_OPACITY = 0.2;

// Fades out images outside the trail in focus. Expanded catalogue mode instead
// keeps the union of all trail members visible; the selected image is exempt.
export function updateTrailDim() {
  if (!S.instancedMesh) return;
  const attr = S.instancedMesh.geometry.attributes.aTrailOpacity;
  if (!attr) return;

  const index = emphasizedTrailIndex();
  let members = null;
  if (index >= 0) {
    // A different trail can be open but still empty (it is being built): there
    // is nothing to put in focus, so the cloud stays whole.
    const ids = S.trails[index].imageIds;
    members = ids.length > 0 ? new Set(ids) : null;
  } else if (S.trailsOverview) {
    members = new Set(S.trails.flatMap(trail => trail.imageIds));
  }
  const selected = S.selectedInstanceId;

  for (let i = 0; i < S.catalogData.length; i++) {
    const outside = members && !members.has(i) && i !== selected;
    attr.setX(i, outside ? TRAIL_DIM_OPACITY : 1);
  }
  attr.needsUpdate = true;
}


