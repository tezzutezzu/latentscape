// Frame-rate readout for the debug panel.
//
// The counter costs two integer operations per frame. The DOM is touched at
// most twice a second, and not at all while the panel is hidden, so leaving
// this wired into the render loop costs nothing when the panel is closed.

// Long enough to average out a single slow frame, short enough to react.
const SAMPLE_MS = 500;

let frames = 0;
let windowStart = 0;
let panelEl = null;
let readoutEl = null;

export function initFpsMeter() {
  panelEl = document.getElementById('debug-panel');
  readoutEl = document.getElementById('debug-fps');
}

/**
 * Called once per rendered frame with the frame's timestamp.
 *
 * Counting happens whether or not the panel is open — the number should reflect
 * the renderer, not the panel — but the readout is only written while the panel
 * is visible.
 */
export function tickFps(now) {
  if (!readoutEl) return;

  frames++;
  if (windowStart === 0) {
    windowStart = now;
    return;
  }

  const elapsed = now - windowStart;
  if (elapsed < SAMPLE_MS) return;

  // Counting continues while the panel is closed; only the write is skipped,
  // so reopening it shows a live figure on the next flush.
  if (!panelEl || !panelEl.classList.contains('hidden')) {
    readoutEl.textContent = `${Math.round((frames * 1000) / elapsed)} fps`;
  }

  frames = 0;
  windowStart = now;
}

// The renderer keeps drawing while the tab is backgrounded in some cases, but
// requestAnimationFrame pauses. Resetting on visibility change stops the first
// frame after returning from reporting a huge elapsed gap as ~0 fps.
export function resetFpsWindow() {
  frames = 0;
  windowStart = 0;
}
