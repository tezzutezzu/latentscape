// The viewer as a guest in another page (`?embed=1`).
//
// The host and the viewer talk over postMessage, same origin only. Messages
// carry `source` so neither side mistakes the other's traffic (or a browser
// extension's) for its own.
//
//   host → viewer   { source: 'latentscape-host', type: 'tool:set', state }
//                   `state` is what js/ui.js applyToolState() takes.
//   viewer → host   { source: 'latentscape', type: 'tool:ready' }
//                   { source: 'latentscape', type: 'viewer:key', key }
//                     PageUp / PageDown, so a presenter clicker keeps working
//                     while the viewer has the focus.
//                   { source: 'latentscape', type: 'tool:release' }
//                     ESC with nothing left to close: hand the keys back.
import { S } from './state.js';
import { applyToolState } from './ui.js';

const HOST_SOURCE = 'latentscape-host';
const TOOL_SOURCE = 'latentscape';
const FORWARDED_KEYS = new Set(['PageUp', 'PageDown']);

function post(message) {
  if (window.parent === window) return;
  window.parent.postMessage({ source: TOOL_SOURCE, ...message }, window.location.origin);
}

export function initEmbed() {
  document.body.classList.add('is-embedded');

  window.addEventListener('message', (event) => {
    if (event.origin !== window.location.origin) return;
    const data = event.data;
    if (!data || data.source !== HOST_SOURCE) return;
    if (data.type === 'tool:set') applyToolState(data.state);
  });

  // Capture phase: read the state *before* js/ui.js handles the same ESC,
  // otherwise a press that closes the selection would look like an idle one.
  window.addEventListener('keydown', (event) => {
    if (FORWARDED_KEYS.has(event.key)) {
      event.preventDefault();
      post({ type: 'viewer:key', key: event.key });
      return;
    }
    if (event.key !== 'Escape') return;
    const helpOpen = document.getElementById('help-overlay')?.classList.contains('visible');
    if (S.selectedInstanceId === null && !helpOpen) post({ type: 'tool:release' });
  }, { capture: true });

  post({ type: 'tool:ready' });
}
