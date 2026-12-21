// On-screen arrow pad for installations without a keyboard.
//
// The four buttons are the arrow keys: they call the very same neighbour search
// (js/camera.js → stepSelection), so the pad and a physical keyboard cannot
// drift apart. The pad only exists while an image is selected, which is the
// only time the keys do anything — and only on `IS_TOUCHSCREEN_ONLY`, where
// there are no arrow keys to press.
import { S } from './state.js';
import { IS_TOUCHSCREEN_ONLY } from './params.js';
import { stepSelection } from './camera.js';

function setVisible(visible) {
  const pad = document.getElementById('arrow-pad');
  if (pad) pad.classList.toggle('visible', visible);
}

function syncVisibility() {
  // A selected image is the precondition for stepping; S is the source of
  // truth, the event is only the cue to re-read it.
  setVisible(S.selectedInstanceId !== null && S.selectedInstanceId >= 0);
}

export function initArrowPad() {
  const pad = document.getElementById('arrow-pad');
  if (!pad) return;

  // No touch screen, no pad: hide it and leave the handlers unwired, so there
  // are no invisible buttons to hit and no listener on every selection change.
  if (!IS_TOUCHSCREEN_ONLY) {
    pad.hidden = true;
    return;
  }

  // Act on pointerdown: immediate on touch, and preventDefault stops the tap
  // from moving focus into the button.
  pad.addEventListener('pointerdown', (event) => {
    const button = event.target.closest('button[data-dir]');
    if (!button) return;
    event.preventDefault();
    event.stopPropagation();
    stepSelection(button.dataset.dir);
  });

  // Keep a synthesised click from reaching the global click handler, which
  // raycasts into the scene.
  pad.addEventListener('click', (event) => event.stopPropagation());

  window.addEventListener('selection:change', syncVisibility);
  syncVisibility();
}
