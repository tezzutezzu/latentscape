// Overview button, in the arrow pad's corner.
//
// Pulling back to the whole archive is only meaningful with a picture in front
// of you, so the button exists exactly while an image is selected — the same
// condition the arrow pad reads. Like the pad, S is the source of truth and
// `selection:change` is only the cue to re-read it.
import { S } from './state.js';
import { zoomOutToOverview } from './camera.js';

function hasSelection() {
  return S.selectedInstanceId !== null && S.selectedInstanceId >= 0;
}

// The contact sheet is already the overview: there is nothing to pull back
// from, so Cronologia never offers the button.
function syncVisibility() {
  const btn = document.getElementById('overview-btn');
  if (btn) btn.classList.toggle('visible', hasSelection() && S.viewMode !== 'grid');
}

export function initOverview() {
  const btn = document.getElementById('overview-btn');
  if (!btn) return;

  btn.addEventListener('click', (event) => {
    // The canvas's click handler raycasts whatever is under the pointer;
    // without this the image behind the button would be picked as well.
    event.stopPropagation();
    zoomOutToOverview();
  });

  window.addEventListener('selection:change', syncVisibility);
  syncVisibility();
}
