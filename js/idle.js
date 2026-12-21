// Idle auto-rotate: the scene ships orbiting, and after a spell with no user
// input it drops whatever is on screen, returns to the default 3D framing and
// drifts around it again. Any pointer, wheel or key input takes control back
// immediately (and restarts the countdown).
import { S } from './state.js';

const IDLE_TIMEOUT_MS = 100000;

// OrbitControls turns this into `2 * PI / 60 / 60 * speed` radians per frame
// (per update when no delta is passed, which is how js/main.js calls it), so
// 1.0 is one full orbit per minute at 60fps.
const AUTO_ROTATE_SPEED = 1.0;

let idleTimer = null;
let onIdle = null;

function scheduleIdle() {
  if (idleTimer !== null) clearTimeout(idleTimer);
  idleTimer = setTimeout(handleIdle, IDLE_TIMEOUT_MS);
}

function handleIdle() {
  idleTimer = null;
  // The grid is a reading surface, not an orbit: someone scanning a contact
  // sheet is idle by definition, and snapping them back to 3D would throw away
  // their scroll position. Stay put and keep waiting.
  if (S.viewMode === 'grid') {
    scheduleIdle();
    return;
  }
  if (onIdle) onIdle();
  // Drift only around the 3D cloud: autoRotate ignores enableRotate, so a
  // left-on flag would tilt the flat 2D map.
  if (S.controls) S.controls.autoRotate = S.viewMode === '3d';
}

// Deliberately not wired to pointermove: hovering is not interacting, and a
// resting mouse that drifts a pixel would otherwise keep the timer alive
// forever. A drag counts, because a drag starts with a pointerdown.
function handleActivity() {
  if (S.controls) S.controls.autoRotate = false;
  scheduleIdle();
}

// `idleHandler` is what "going idle" means for the rest of the app (snap back to
// the default 3D view); the drifting itself is OrbitControls' autoRotate.
export function initIdleAutoRotate(idleHandler) {
  onIdle = idleHandler;
  if (S.controls) {
    // Only the 3D cloud drifts; the app opens on the flat 2D map.
    S.controls.autoRotate = S.viewMode === '3d';
    S.controls.autoRotateSpeed = AUTO_ROTATE_SPEED;
  }
  scheduleIdle();

  // Capture phase, so clicks inside panels that stopPropagation still count as
  // user activity. `pointerup` is here too: a 10s hold on a drag button can trip
  // the countdown mid-gesture, and without it the drift would resume while the
  // user still has the button down (or has just let go).
  const options = { capture: true, passive: true };
  window.addEventListener('pointerdown', handleActivity, options);
  window.addEventListener('pointerup', handleActivity, options);
  window.addEventListener('wheel', handleActivity, options);
  window.addEventListener('keydown', handleActivity, options);
}
