// Camera flight helpers and the focus/selection logic.
import * as THREE from 'three';
import { S, IMAGE_SIZE } from './state.js';
import { updateSelectionDim, updateTrailDim, updateFog } from './scene.js';
import { HIRES_PLACEHOLDER } from './data.js';
import { infoFields, authoredTitle } from './info-fields.js';
import { dataPath } from './sets.js';
import { gridHome } from './grid.js';

const hiresLoader = new THREE.TextureLoader();

// Incremented on every setHires/clearHires call. A load callback that finds the
// token has moved on is stale (the user selected something else, or deselected,
// while the download was in flight) and must not touch the uniforms.
let hiresToken = 0;
const INFO_PANEL_EXIT_MS = 280;
const INFO_PANEL_REVEAL_DELAY_MS = 100;
const INFO_PANEL_MIN_IMAGE_HEIGHT = 120;
const INFO_PANEL_ZOOM_DISMISS_RATIO = 0.94;
let infoShowTimer = null;
let infoHideTimer = null;
let infoRenderTimer = null;
let infoPanelGeneration = 0;
let infoRevealRequestedFor = null;
let infoRevealDelayElapsed = false;
let infoDismissedByZoom = false;
let selectedImageMaxHeight = 0;

// Show the high-res original (from images_original/) on the focused quad
// instead of its low-res atlas tile. Falls back to the 256px images/ file.
function setHires(instanceId) {
  if (!S.instancedMesh) return;
  const attr = S.instancedMesh.geometry.attributes.aUseHires;
  if (!attr) return;

  // Drop the previous quad back to its atlas tile straight away, but leave the
  // new one on its atlas tile too until the original has actually decoded.
  // Flipping aUseHires early would sample a placeholder or a disposed texture.
  if (S.hiresInstance !== null && S.hiresInstance !== undefined) {
    attr.setX(S.hiresInstance, 0);
    attr.needsUpdate = true;
  }
  S.hiresInstance = null;

  const item = S.catalogData[instanceId];
  if (!item) return;
  const filename = item.filename;
  const material = S.instancedMesh.material;
  const token = ++hiresToken;

  const load = (url) => {
    const tex = hiresLoader.load(url, () => {
      if (token !== hiresToken) {
        tex.dispose(); // superseded while loading
        return;
      }
      // Deliberately left at the default NoColorSpace so the texture uploads
      // as RGBA8 and samples as raw sRGB bytes, matching the atlas path in
      // data.js. Setting SRGBColorSpace here uploads SRGB8_ALPHA8, which makes
      // the GPU linearise on sample with nothing downstream to re-encode ->
      // the focused sprite comes out visibly crushed against its own tile.
      const previous = S.hiresTexture;
      material.uniforms.uHiresTexture.value = tex;
      // The quad is square; tell the shader how to centre-crop the original so
      // it matches the atlas tile instead of being squashed to fit.
      material.uniforms.uHiresAspect.value =
        tex.image && tex.image.height ? tex.image.width / tex.image.height : 1.0;
      S.hiresTexture = tex;

      // Only swap the quad over once the new texture is bound, then release the
      // old one - disposing it while still bound would leave a dangling unit.
      S.hiresInstance = instanceId;
      attr.setX(instanceId, 1);
      attr.needsUpdate = true;

      if (previous) previous.dispose();
    }, undefined, () => {
      // Original missing -> fall back to the 256px source file.
      if (token !== hiresToken) return;
      if (!url.includes('images/')) {
        load(dataPath(`images/${filename}`));
      }
    });
  };

  load(dataPath(`images_original/${filename}`));
}

function clearHires() {
  if (!S.instancedMesh) return;
  hiresToken++; // invalidate any in-flight load
  const attr = S.instancedMesh.geometry.attributes.aUseHires;
  if (attr && S.hiresInstance !== null && S.hiresInstance !== undefined) {
    attr.setX(S.hiresInstance, 0);
    attr.needsUpdate = true;
  }
  S.hiresInstance = null;
  if (S.hiresTexture) {
    S.hiresTexture.dispose();
    S.hiresTexture = null;
  }
  const uniforms = S.instancedMesh.material.uniforms;
  if (uniforms.uHiresTexture) {
    // Keep a valid 1x1 texture bound rather than null.
    uniforms.uHiresTexture.value = HIRES_PLACEHOLDER;
  }
  if (uniforms.uHiresAspect) {
    uniforms.uHiresAspect.value = 1.0;
  }
}

// --- camera flights ---------------------------------------------------------
//
// Every flight claims an id from S.cameraFlightId. A flight whose id has been
// superseded stops on its next frame, so a new one can always take over
// mid-air. This is what lets arrow-key navigation retarget continuously
// instead of ignoring every press until the previous 1.2s flight lands.

// Where the flight currently in the air is headed, or null when the camera is
// at rest. Arrow stepping reads this so it can inherit the framing the camera
// is settling into rather than a half-interpolated one.
let pendingOffset = null;

// The same destination as a pose. `pendingOffset` alone cannot put the camera
// back, and that is exactly what a deselect needs: mid-flight the live position
// is half way to somewhere.
let pendingPose = null;

// `follow` names an image that is still moving — `{ index, anchor }`, where
// `anchor` is where that image is headed. A layout transition eases every
// instance toward its new place while the camera flies, so a flight aimed at a
// fixed point would let the subject slide out of frame on the way.
//
// Following anchors the subject instead: every frame the aim point is the
// image's live position, and only the eye's offset from it is interpolated. The
// picture therefore keeps its place on screen from the first frame — what
// changes is the angle and the distance, which is exactly what the new mode is
// about — and it lands framed against the info card.
function startFlight(endPos, endTarget, duration, easePower = 3, onArrive = null, follow = null) {
  const flightId = ++S.cameraFlightId;
  const startPos = S.camera.position.clone();
  const startTarget = S.controls.target.clone();
  const startTime = performance.now();

  const followIndex = follow ? follow.index : null;
  // Aim point and eye, relative to the subject at both ends of the flight.
  const targetOffset = follow ? endTarget.clone().sub(follow.anchor) : null;
  const endEyeOffset = follow ? endPos.clone().sub(follow.anchor) : null;
  const startEyeOffset = follow ? startPos.clone().sub(startTarget) : null;
  const aim = new THREE.Vector3();
  const offsetNow = new THREE.Vector3();

  S.isAnimating = true;
  pendingOffset = endEyeOffset && targetOffset
    ? endEyeOffset.clone().sub(targetOffset)
    : endPos.clone().sub(endTarget);
  pendingPose = { position: endPos.clone(), target: endTarget.clone() };

  function step(now) {
    if (flightId !== S.cameraFlightId) return; // a newer flight took over

    const progress = Math.min((now - startTime) / duration, 1);
    const eased = 1 - Math.pow(1 - progress, easePower);

    const live = followIndex !== null ? S.currentPositions[followIndex] : null;
    if (live) {
      aim.copy(live).add(targetOffset);
      offsetNow.copy(startEyeOffset).lerp(endEyeOffset, eased);
      S.camera.position.copy(aim).add(offsetNow);
      S.controls.target.copy(aim);
      pendingOffset.copy(offsetNow);
      pendingPose = { position: S.camera.position.clone(), target: aim.clone() };
    } else {
      S.camera.position.lerpVectors(startPos, endPos, eased);
      S.controls.target.lerpVectors(startTarget, endTarget, eased);
    }

    // A following flight is not over when its duration is: the layout keeps
    // easing the subject into place, so the camera stays glued to it until the
    // layout itself settles. Otherwise the picture would drift out from under a
    // camera that had already stopped.
    if (progress < 1 || (live && !S.layoutSettled)) {
      requestAnimationFrame(step);
    } else {
      if (!live) {
        S.camera.position.copy(endPos);
        S.controls.target.copy(endTarget);
      }
      S.controls.update();
      S.isAnimating = false;
      pendingOffset = null; // at rest: the live offset is authoritative again
      pendingPose = null;
      if (onArrive) onArrive();
    }
  }

  requestAnimationFrame(step);
}

// Place the camera on its default framing immediately, with no flight. Used
// once at startup: the scene is created before the catalog exists, so the
// camera would otherwise stay at its placeholder position.
export function snapToDefaultView() {
  if (S.viewMode === 'grid' && S.grid) {
    const home = gridHome();
    S.camera.position.copy(home.position);
    S.controls.target.copy(home.target);
  } else {
    S.camera.position.copy(S.defaultCameraPos);
    S.controls.target.copy(S.defaultTarget);
  }
  S.controls.update();
}

// How far the camera steps back when a picture is left: the focused framing
// times this, so you keep the picture and its neighbours in view instead of
// being thrown back to the whole cloud.
const DESELECT_PULLBACK = 2.0;

function hasSelection() {
  return S.selectedInstanceId !== null && S.selectedInstanceId >= 0;
}

function currentPose() {
  // Mid-flight the live camera is half way to somewhere; what the user is
  // heading for is the flight's destination.
  if (S.isAnimating && pendingPose) {
    return { position: pendingPose.position.clone(), target: pendingPose.target.clone() };
  }
  return { position: S.camera.position.clone(), target: S.controls.target.clone() };
}

// Everything "no image is selected" means, for the scene and the UI. The camera
// is deliberately left alone: callers decide where (if anywhere) it goes.
function clearSelectionState() {
  S.selectedInstanceId = null;
  notifySelectionChange();
  clearHires();
  updateSelectionDim();
  // The trail dim exempts the selected image, so it has to be recomputed now
  // that there no longer is one.
  updateTrailDim();
  // Drop the selection's fog ramp and refit the layout one.
  updateFog();
  infoRevealRequestedFor = null;
  infoRevealDelayElapsed = false;
  infoDismissedByZoom = false;
  selectedImageMaxHeight = 0;
  infoPanelGeneration++;
  if (infoRenderTimer) clearTimeout(infoRenderTimer);
  infoRenderTimer = null;
  hideInfoPanel();
  infoPanelSize = null;
}

export function resetView() {
  // Deselect unconditionally. This used to sit behind an isAnimating guard,
  // which stranded the high-res sprite on screen when clicking away mid-flight.
  clearSelectionState();

  // The grid's "home" is the top of the sheet, framed so all columns fit; it
  // depends on the viewport, so it is recomputed rather than stored.
  if (S.viewMode === 'grid' && S.grid) {
    const home = gridHome();
    startFlight(home.position, home.target, 800);
    return;
  }

  startFlight(S.defaultCameraPos.clone(), S.defaultTarget.clone(), 800);
}

/**
 * Drop the selection and step back: the camera keeps its angle and its target,
 * and pulls away until the picture sits among its neighbours again. This is
 * what ESC and the panel's ✕ do — a full trip home is the second ESC, because
 * losing the whole neighbourhood after a single key is disorienting.
 *
 * Returns false when nothing was selected, so the caller can fall back to a
 * real reset (which is the only thing ESC means at that point).
 */
export function deselect() {
  if (!hasSelection()) return false;

  // Read before clearing: it is the pose the pull-back starts from, and the
  // flight's destination when the camera is still settling from a pick.
  const from = currentPose();
  clearSelectionState();

  const offset = from.position.clone().sub(from.target);
  const distance = offset.length();
  const target = Math.min(distance * DESELECT_PULLBACK, S.controls.maxDistance);
  const end = from.target.clone().add(offset.normalize().multiplyScalar(target));

  startFlight(end, from.target.clone(), 600);
  return true;
}

/**
 * The overview button's flight: pull back until the whole archive is framed
 * again, keeping the direction the user is looking from and leaving the picture
 * they were on in the middle of the screen, so zooming out costs no bearings.
 * The selection is dropped on the way out — there is nothing framed to act on
 * once every image is in view again.
 *
 * 2D and Cronologia have no depth to pull back through, and the sheet's home is
 * recomputed rather than stored, so both take the plain reset.
 */
export function zoomOutToOverview() {
  if (S.viewMode !== '3d' || !S.defaultCameraPos || !S.defaultTarget || !S.camera || !S.controls) {
    resetView();
    return;
  }

  // Mid-flight the live camera is half way to somewhere; the pose we are
  // headed for is what the user is actually looking at.
  const pose = currentPose();
  const id = S.selectedInstanceId;
  const pivot = id !== null && id !== undefined && id >= 0 && S.currentPositions[id]
    ? S.currentPositions[id].clone()
    : pose.target.clone();

  // Distance of the home framing: the zoom-out lands on the same scale as the
  // initial view, never closer than where the user already is.
  const overview = S.defaultCameraPos.distanceTo(S.defaultTarget);

  const dir = new THREE.Vector3().subVectors(pose.position, pose.target);
  if (dir.lengthSq() < 1e-6) dir.subVectors(S.defaultCameraPos, S.defaultTarget);
  dir.normalize();
  const distance = Math.min(
    Math.max(overview, pose.position.distanceTo(pivot)),
    S.controls.maxDistance,
  );

  clearSelectionState();
  startFlight(pivot.clone().addScaledVector(dir, distance), pivot, 800);
}

// Distance the camera parks at when an image is picked in the grid. The quad is
// IMAGE_SIZE (3.0) across the long side; at ~3.6 units it fills most of a 60°
// frame without hitting the zoom-in limit (ZOOM_IN_DISTANCE, 1.6).
const GRID_FOCUS_DISTANCE = 3.6;

// `keepOffset` centres the image without changing where you are looking from.
// Used by arrow-key stepping: yanking the camera back to a fixed angle on every
// press makes walking through neighbours disorienting.
//
// `followIndex` names the instance the position belongs to, so the flight can
// re-aim at it while a layout transition is still moving it.
function zoomToSelection(position, keepOffset = false, followIndex = null, onArrive = null) {
  const target = position.clone();

  let end = null;
  if (keepOffset) {
    // While a flight is in the air the live camera position is half way to
    // somewhere; using it would compound the error on every keypress. Use
    // where that flight was headed instead. At rest, whatever the user has
    // orbited/zoomed to is intentional, so take it verbatim.
    const offset = pendingOffset
      ? pendingOffset.clone()
      : S.camera.position.clone().sub(S.controls.target);

    if (offset.lengthSq() > 1e-6) {
      offset.clampLength(S.controls.minDistance, S.controls.maxDistance);
      end = target.clone().add(offset);
    }
  }

  if (!end) {
    if (S.viewMode === 'grid') {
      // The point of picking a cell on a contact sheet is to look at that
      // picture: step in until it fills the frame, frontal, at a distance that
      // clears the zoom-in limit.
      end = new THREE.Vector3(target.x, target.y, target.z + GRID_FOCUS_DISTANCE);
    } else {
      // In 2D view the layout sits in the XY plane facing +Z, so step straight back along +Z.
      // 3D keeps the original 4:5 elevation but at ~4.5 units instead of ~6.4,
      // so the photo fills more of the frame when you land on it.
      end = S.viewMode === '2d'
        ? new THREE.Vector3(target.x, target.y, target.z + 3.5)
        : new THREE.Vector3(target.x, target.y + 2.8, target.z + 3.5);
    }
  }

  // The subject's own destination: a following flight re-derives both from it
  // every frame.
  const anchor = target.clone();
  if (!keepOffset) fitFocusForInfoCard(end, target);
  shiftForInfoCard(end, target);
  startFlight(end, target, keepOffset ? 450 : 1200, 3, onArrive,
    followIndex === null ? null : { index: followIndex, anchor });
}

const WORLD_UP = new THREE.Vector3(0, 1, 0);

// Below this width the card becomes a bottom sheet (CSS), so it is not placed
// beside the picture at all. Cached: the per-frame pass asks this every frame.
const NARROW_INFO = window.matchMedia('(max-width: 1100px)');

// Horizontal gap between the picture and the card beside it, in pixels. Shared
// with layoutInfoPanel so the framing and the placement agree.
const INFO_CARD_GAP = 18;
// Breathing room kept between the card's band and the canvas edge, matching
// layoutInfoPanel's clamp.
const INFO_CARD_MARGIN = 16;

function trailsSafeRight(width) {
  const panel = document.getElementById('trails-panel');
  if (!panel) return width;
  const rect = panel.getBoundingClientRect();
  return Math.max(0, Math.min(width, rect.left - 10));
}

/**
 * Pull the focus framing back just enough that the picture fits in the band
 * left of its card. On a wide canvas the usual focus distance already fits, so
 * this does nothing; on a narrower one it avoids the card covering the picture.
 *
 * Only the deliberate focus framing is adjusted (not `keepOffset` steps or a
 * manual zoom), so stepping between images keeps the distance the user chose.
 */
function fitFocusForInfoCard(end, target) {
  if (NARROW_INFO.matches || !infoPanelSize || !infoPanelSize.width) return;

  const canvas = S.renderer && S.renderer.domElement;
  if (!canvas || !canvas.clientWidth || !canvas.clientHeight) return;

  const width = canvas.clientWidth;
  const height = canvas.clientHeight;
  const availableWidth = width - infoPanelSize.width - INFO_CARD_GAP - 2 * INFO_CARD_MARGIN;
  if (availableWidth <= 0) return;

  const id = S.selectedInstanceId;
  const halfWorld = S.quadHalf && id !== null && id >= 0
    ? S.quadHalf[id * 2]
    : IMAGE_SIZE / 2;

  // A billboard's screen width is 2·half · height / (2·distance·tan(fov/2)).
  const tanHalfFov = Math.tan((S.camera.fov * Math.PI) / 360);
  const required = (halfWorld * height) / (tanHalfFov * availableWidth);
  const distance = end.distanceTo(target);
  if (distance >= required) return;

  end.sub(target).setLength(required).add(target);
}

/**
 * Slide the flight sideways so the picture and its metadata card read as one
 * centred composition: the pair (picture + gap + card) is centred in the
 * window, which leaves the picture itself just left of centre.
 *
 * The card follows the picture rather than sitting in a fixed corner, so the
 * flight cannot measure a panel rect without chasing its own placement. Instead
 * it reserves the card's width on the right and centres the pair in the width
 * that is left; `layoutInfoPanel` then places the card beside it.
 * The pull-back is a screen-space shift, so the framing distance is unchanged.
 */
function shiftForInfoCard(end, target) {
  if (!infoPanelSize || !infoPanelSize.width) return;
  if (NARROW_INFO.matches) return;

  const canvas = S.renderer && S.renderer.domElement;
  if (!canvas || !canvas.clientWidth || !canvas.clientHeight) return;

  const width = canvas.clientWidth;
  const height = canvas.clientHeight;
  // Centre of the picture for a pair centred in the window: half the leftover
  // width plus half the picture.
  const desiredCenterX =
    (width - infoPanelSize.width - INFO_CARD_GAP) / 2;
  const dx = desiredCenterX - width / 2;
  if (Math.abs(dx) < 1) return;

  const distance = end.distanceTo(target);
  const worldPerPixel =
    (2 * distance * Math.tan((S.camera.fov * Math.PI) / 360)) / height;
  const forward = target.clone().sub(end).normalize();
  const right = new THREE.Vector3().crossVectors(forward, WORLD_UP);
  if (right.lengthSq() < 1e-8) right.set(1, 0, 0);
  right.normalize();

  // Moving the eye by -dx along the camera's right moves the picture right by
  // dx pixels on screen; both ends move so the angle is preserved.
  const offset = right.multiplyScalar(-dx * worldPerPixel);
  end.add(offset);
  target.add(offset);
}

// The info card is placed beside the selected image, so its screen-space size
// is measured once per render rather than read back from the DOM every frame.
let infoPanelSize = null;

function hideInfoPanel() {
  const panel = document.getElementById('info-panel');
  if (!panel) return;
  if (infoShowTimer) clearTimeout(infoShowTimer);
  if (infoHideTimer) clearTimeout(infoHideTimer);
  infoShowTimer = null;
  infoRevealRequestedFor = null;
  infoRevealDelayElapsed = false;
  document.body.classList.remove('info-open');
  panel.classList.remove('is-visible');
  panel.classList.add('is-leaving');
  infoHideTimer = window.setTimeout(() => {
    if (!panel.classList.contains('is-visible')) {
      panel.style.display = 'none';
      panel.style.visibility = '';
      panel.classList.remove('is-leaving');
    }
    infoHideTimer = null;
  }, INFO_PANEL_EXIT_MS);
}

function prepareInfoPanel(instanceId) {
  const panel = document.getElementById('info-panel');
  if (!panel) return;
  const exiting = panel.classList.contains('is-visible') ||
    panel.classList.contains('is-leaving');
  hideInfoPanel();
  if (infoRenderTimer) clearTimeout(infoRenderTimer);
  const generation = ++infoPanelGeneration;
  const render = () => {
    infoRenderTimer = null;
    if (generation !== infoPanelGeneration || S.selectedInstanceId !== instanceId) return;
    renderInfoPanel(instanceId);
  };
  if (exiting) {
    infoRenderTimer = window.setTimeout(render, INFO_PANEL_EXIT_MS);
  } else {
    render();
  }
}

function selectedImageScreenHeight() {
  const id = S.selectedInstanceId;
  if (id === null || id < 0 || !S.renderer?.domElement?.clientHeight) return 0;
  const position = S.currentPositions[id];
  if (!position) return 0;
  const view = position.clone().applyMatrix4(S.camera.matrixWorldInverse);
  const depth = -view.z;
  if (depth <= S.camera.near) return 0;
  const halfHeight = S.quadHalf ? S.quadHalf[id * 2 + 1] : IMAGE_SIZE / 2;
  const pixelsPerUnit = S.renderer.domElement.clientHeight /
    (2 * Math.tan((S.camera.fov * Math.PI) / 360) * depth);
  return halfHeight * pixelsPerUnit * 2;
}

function showInfoPanel() {
  const panel = document.getElementById('info-panel');
  if (!panel || panel.style.display === 'none') return;
  if (infoHideTimer) clearTimeout(infoHideTimer);
  infoHideTimer = null;
  panel.classList.remove('is-leaving');
  panel.classList.add('is-visible');
  document.body.classList.add('info-open');
  selectedImageMaxHeight = selectedImageScreenHeight();
  layoutInfoPanel(true);
}

function tryRevealInfoPanel() {
  if (infoRevealRequestedFor !== S.selectedInstanceId ||
      !infoRevealDelayElapsed || infoDismissedByZoom || S.isAnimating) return;
  const panel = document.getElementById('info-panel');
  if (!panel || panel.style.display === 'none') return;
  if (selectedImageScreenHeight() < INFO_PANEL_MIN_IMAGE_HEIGHT) return;
  showInfoPanel();
  infoRevealRequestedFor = null;
}

function requestInfoPanelReveal(instanceId) {
  if (infoShowTimer) clearTimeout(infoShowTimer);
  infoRevealRequestedFor = instanceId;
  infoRevealDelayElapsed = false;
  infoShowTimer = window.setTimeout(() => {
    infoShowTimer = null;
    infoRevealDelayElapsed = true;
    tryRevealInfoPanel();
  }, INFO_PANEL_REVEAL_DELAY_MS);
}

// Called after each render so zooming out dismisses the card once the selected
// image has shrunk from its largest observed size.
export function updateInfoPanelVisibility() {
  if (S.selectedInstanceId === null) return;
  tryRevealInfoPanel();
  const panel = document.getElementById('info-panel');
  if (!panel?.classList.contains('is-visible')) return;
  const height = selectedImageScreenHeight();
  selectedImageMaxHeight = Math.max(selectedImageMaxHeight, height);
  if (selectedImageMaxHeight >= INFO_PANEL_MIN_IMAGE_HEIGHT &&
      height < selectedImageMaxHeight * INFO_PANEL_ZOOM_DISMISS_RATIO) {
    infoDismissedByZoom = true;
    hideInfoPanel();
  }
}

/**
 * Put the metadata card just right of the selected image, before the trails
 * overlay. Runs on every frame while a picture is selected, so the card
 * stays beside it through flights, orbits and zooms.
 *
 * The card always sits on the picture's right — it never flips to the left, so
 * its position is predictable when stepping through images. It is clamped
 * inside the canvas, clear of the trails overlay; if the picture is so wide or
 * so far right that the clamp would bring the card over it, the card wins and
 * covers the picture's edge rather than jumping to the other side.
 * Below 1100px CSS turns it into a bottom sheet, so the inline placement is
 * dropped and the media query takes over.
 *
 * `remeasure` re-reads the card's size. The text only changes on selection, so
 * the per-frame path reuses the cached size; callers that changed the viewport
 * or the viewport call it with `true`.
 */
export function layoutInfoPanel(remeasure = false) {
  const panel = document.getElementById('info-panel');
  if (!panel || panel.style.display === 'none' ||
      !document.body.classList.contains('info-open')) return;

  if (NARROW_INFO.matches) {
    panel.style.left = '';
    panel.style.top = '';
    panel.style.right = '';
    panel.style.visibility = '';
    infoPanelSize = null;
    return;
  }

  if (remeasure || !infoPanelSize) {
    infoPanelSize = { width: panel.offsetWidth, height: panel.offsetHeight };
  }

  const id = S.selectedInstanceId;
  if (id === null || id < 0) return;
  const position = S.currentPositions && S.currentPositions[id];
  if (!position) return;

  const canvas = S.renderer && S.renderer.domElement;
  if (!canvas) return;
  const width = canvas.clientWidth;
  const height = canvas.clientHeight;
  if (!width || !height) return;

  // The camera matrices were refreshed by the last render.
  const view = position.clone().applyMatrix4(S.camera.matrixWorldInverse);
  const depth = -view.z;
  if (depth <= S.camera.near) {
    if (panel.style.visibility !== 'hidden') panel.style.visibility = 'hidden';
    return;
  }
  if (panel.style.visibility !== '') panel.style.visibility = '';

  const ndc = position.clone().project(S.camera);
  const centerX = (ndc.x * 0.5 + 0.5) * width;
  const centerY = (-ndc.y * 0.5 + 0.5) * height;

  // Billboards face the camera, so their world half-extents map straight onto
  // the screen; the vertical world-to-pixel scale is the horizontal one.
  const pixelsPerUnit =
    height / (2 * Math.tan((S.camera.fov * Math.PI) / 360) * depth);
  const halfW = (S.quadHalf ? S.quadHalf[id * 2] : IMAGE_SIZE / 2) * pixelsPerUnit;

  const { width: panelW, height: panelH } = infoPanelSize;

  const safeRight = trailsSafeRight(width) - INFO_CARD_MARGIN;
  const left = clamp(centerX + halfW + INFO_CARD_GAP, INFO_CARD_MARGIN,
    Math.max(INFO_CARD_MARGIN, safeRight - panelW));

  const top = clamp(
    centerY - panelH / 2,
    INFO_CARD_MARGIN,
    Math.max(INFO_CARD_MARGIN, height - panelH - INFO_CARD_MARGIN),
  );

  const leftPx = `${Math.round(left)}px`;
  const topPx = `${Math.round(top)}px`;
  // Only touch the style when the rounded position actually changed: writing
  // the same value every frame would keep the style engine busy for nothing.
  if (panel.style.left !== leftPx) panel.style.left = leftPx;
  if (panel.style.top !== topPx) panel.style.top = topPx;
  if (panel.style.right !== 'auto') panel.style.right = 'auto';
}

function clamp(value, min, max) {
  return Math.min(Math.max(value, min), max);
}

// Anything that cares whether something is selected (the on-screen arrow pad)
// listens for this instead of polling S on every frame.
function notifySelectionChange() {
  window.dispatchEvent(new CustomEvent('selection:change'));
}

// Nearest image in a screen direction from the current selection, then a
// keep-offset flight to it. Shared by the arrow keys (js/ui.js) and the
// on-screen direction pad (js/arrow-pad.js), so both behave identically.
//
// `direction` is 'up' | 'down' | 'left' | 'right' as the user sees the screen:
// the camera basis is what makes "up" mean up on screen at any orbit angle.
export function stepSelection(direction) {
  if (S.selectedInstanceId === null || S.selectedInstanceId < 0) return false;

  const currentPos = S.currentPositions[S.selectedInstanceId];
  const cameraRight = new THREE.Vector3();
  const cameraUp = new THREE.Vector3();
  S.camera.matrixWorld.extractBasis(cameraRight, cameraUp, new THREE.Vector3());

  const targetDir = new THREE.Vector3();
  switch (direction) {
    case 'up':
      targetDir.copy(cameraUp);
      break;
    case 'down':
      targetDir.copy(cameraUp).negate();
      break;
    case 'left':
      targetDir.copy(cameraRight).negate();
      break;
    default:
      targetDir.copy(cameraRight);
      break;
  }

  let bestId = null;
  let bestScore = Infinity;

  for (let i = 0; i < S.catalogData.length; i++) {
    if (i === S.selectedInstanceId) continue;

    const candidatePos = S.currentPositions[i];
    const vec = candidatePos.clone().sub(currentPos);
    const dist = vec.length();
    if (dist === 0) continue;

    const dir = vec.clone().divideScalar(dist);
    const dot = dir.dot(targetDir);

    if (dot > 0.3) {
      const score = dist * (1 + (1 - dot) * 2);
      if (score < bestScore) {
        bestScore = score;
        bestId = i;
      }
    }
  }

  if (bestId === null) return false;

  // keepOffset: slide across the landscape at the current angle/zoom rather
  // than snapping back to the canonical framing on every step.
  focusImage(bestId, { keepOffset: true });
  return true;
}

function renderInfoPanel(instanceId) {
  const data = S.imageDataMap.get(instanceId);
  if (!data) return;

  const panel = document.getElementById('info-panel');
  const body = document.getElementById('info-body');
  if (!panel || !body) return;

  // A heading, then one labelled block per field. Built with textContent
  // rather than innerHTML so catalog strings can never be parsed as markup.
  const title = document.createElement('h1');
  title.className = 'info-title';
  title.id = 'info-title';
  title.textContent = authoredTitle(data.metadata)
    || (data.filename || '').replace(/\.[^.]+$/, '');

  const blocks = infoFields(data.metadata, data).map(({ label, value, prose }) => {
    const section = document.createElement('section');
    section.className = 'info-block';

    const heading = document.createElement('h2');
    heading.className = 'info-label';
    heading.textContent = label;
    section.append(heading);

    if (Array.isArray(value)) {
      const list = document.createElement('ul');
      list.className = 'info-chips';
      for (const item of value) {
        const chip = document.createElement('li');
        chip.className = 'chip';
        chip.textContent = item;
        list.append(chip);
      }
      section.append(list);
    } else {
      const text = document.createElement('p');
      text.className = prose ? 'info-value info-prose' : 'info-value';
      text.textContent = value;
      section.append(text);
    }
    return section;
  });

  body.replaceChildren(title, ...blocks);
  if (infoHideTimer) clearTimeout(infoHideTimer);
  infoHideTimer = null;
  panel.style.display = 'block';
  panel.style.visibility = '';
  panel.classList.remove('is-leaving', 'is-visible');
  panel.scrollTop = 0;
  infoPanelSize = { width: panel.offsetWidth, height: panel.offsetHeight };
}

// `keepOffset` is forwarded to zoomToSelection - see the note there.
export function focusImage(instanceId, { keepOffset = false } = {}) {
  if (instanceId === null || instanceId < 0 || instanceId >= S.catalogData.length) return;

  const isNewSelection = S.selectedInstanceId !== instanceId;
  S.selectedInstanceId = instanceId;
  notifySelectionChange();
  setHires(instanceId);
  updateSelectionDim();
  // The new selection is exempt from the trail dim, so it has to be re-applied
  // for the image it replaced.
  updateTrailDim();
  if (isNewSelection) {
    infoDismissedByZoom = false;
    selectedImageMaxHeight = 0;
    prepareInfoPanel(instanceId);
  }
  const panel = document.getElementById('info-panel');
  const shouldReveal = isNewSelection ||
    (!infoDismissedByZoom && !panel?.classList.contains('is-visible'));
  zoomToSelection(
    S.currentPositions[instanceId],
    keepOffset,
    null,
    shouldReveal ? () => requestInfoPanelReveal(instanceId) : null,
  );
}

/**
 * Re-frame whatever is selected after the layout has been told to change (the
 * 2D ↔ 3D switch, a new projection). Every image is on its way somewhere else,
 * so the framing that centred the selection is stale.
 *
 * The flight aims at `targetPositions` — where the image is going — rather than
 * where it still is, so the camera and the picture arrive together instead of
 * the camera parking in the old spot. The mode's own offset (straight on in 2D,
 * elevated in 3D) is taken from `zoomToSelection`, so the new view reads as
 * that view and not as the old one with new depths.
 *
 * Returns false when nothing is selected, so the caller can fall back to a full
 * reset.
 */
export function refocusSelection() {
  const id = S.selectedInstanceId;
  if (id === null || id < 0 || id >= S.catalogData.length) return false;
  const destination = S.targetPositions[id] || S.currentPositions[id];
  zoomToSelection(destination.clone(), false, id, () => requestInfoPanelReveal(id));
  return true;
}
