import * as THREE from 'three';
import { S, SHORTCUTS, VIEW_OPTIONS } from './state.js';
import { t, applyStaticTranslations, setDocumentLanguage } from './i18n.js';
import { resetView, deselect, focusImage, stepSelection, refocusSelection } from './camera.js';
import { startTrail, addToTrail, toggleTrailsPanel } from './trails.js';
import { recalculateTargets, pickInstance } from './scene.js';
import { layoutFor, loadParallaxVocabulary } from './parallax.js';
import { showToast } from './toast.js';

// ---------------------------------------------------------------------------
// Help overlay
// ---------------------------------------------------------------------------
let helpVisible = false;

function renderHelp() {
  const list = document.getElementById('help-list');
  list.innerHTML = SHORTCUTS.filter(s => !s.hidden).map(s =>
    `<div class="help-key"><span class="kbd">${s.keys}</span><span>${t(s.key)}</span></div>`
  ).join('');
}

function toggleHelp() {
  helpVisible = !helpVisible;
  document.getElementById('help-overlay').classList.toggle('visible', helpVisible);
}

// 2D and Grid are both read flat-on, so orbiting is meaningless there: the left
// button pans instead. Grid additionally takes the wheel (see js/grid.js) and
// scrolls the sheet.
function applyViewBindings(key) {
  const flat = key === '2d' || key === 'grid';
  S.controls.enableRotate = !flat;
  S.controls.mouseButtons.LEFT = flat ? THREE.MOUSE.PAN : THREE.MOUSE.ROTATE;
  S.controls.touches.ONE = flat ? THREE.TOUCH.PAN : THREE.TOUCH.ROTATE;

  // The idle drift orbits the camera, which would swing a contact sheet off
  // its frontal framing. Grid is read straight on, so pin it.
  if (key === 'grid') S.controls.autoRotate = false;
}

// The 3D switch is the only view control left (Cronologia lives in the
// dropdown), so its state is derived from S.viewMode. The sheet is a flat
// reading surface with no depth to switch on, so the switch is hidden there.
function syncViewUI() {
  const toggle = document.getElementById('toggle-3d');
  if (!toggle) return;
  toggle.checked = S.viewMode === '3d';
  // Parallax and the chronological sheet have no 3D: the switch leaves the
  // card in both.
  const noDepth = S.viewMode === 'grid' || S.activeModel === 'parallax';
  toggle.closest('.switch').classList.toggle('hidden', noDepth);
}

function setViewMode(key) {
  if (S.viewMode === key) return;
  // Parallax is a plane — there is no 3D layout of it to show. Refuse the
  // switch and snap the control back instead of leaving it checked.
  if (key === '3d' && S.activeModel === 'parallax') {
    syncViewUI();
    return;
  }
  // Remember the map view (2D or 3D) so the dropdown can return to it after
  // Cronologia.
  if (S.viewMode !== 'grid') returnView = S.viewMode;
  S.viewMode = key;
  syncViewUI();
  syncModelUI();
  recalculateTargets();
  applyViewBindings(key);

  // The decade rail is the grid's table of contents; it means nothing elsewhere.
  // Entering grid leaves its visibility to layoutGrid (an archive with no
  // dated images gets no rail at all).
  const decadeRail = document.getElementById('decade-rail');
  if (decadeRail && key !== 'grid') decadeRail.classList.add('hidden');

  // Switching mode moves every image, so a selected picture would be left
  // behind by the reset. Follow it instead: the camera lands on it in its new
  // place, with the new mode's own framing. Nothing selected → the usual
  // overview, which is what resetView is for.
  //
  // Cronologia is the exception: it is a contact sheet read as a whole, so it
  // opens on its home framing rather than diving into whichever cell happened
  // to be selected in the map.
  if (key === 'grid' || !refocusSelection()) resetView();
}

const VIEW_CYCLE = VIEW_OPTIONS;

function toggleView() {
  const next = VIEW_CYCLE[(VIEW_CYCLE.indexOf(S.viewMode) + 1) % VIEW_CYCLE.length];
  setViewMode(next);
}

// Debug panel: hosts the live render controls (see setupScene in scene.js). It
// is a tuning surface, so it starts hidden, is never persisted, and ⇧D is its
// only reveal toggles.
let debugPanelEl = null;

function toggleDebugPanel(force) {
  if (!debugPanelEl) return;
  const open = force === undefined ? debugPanelEl.classList.contains('hidden') : force;
  debugPanelEl.classList.toggle('hidden', !open);
}

// Monotonic counter so a stale (out-of-order) Parallax response never
// overwrites a newer one when the user changes the formula rapidly.
let parallaxRequestSeq = 0;

// The first entry loads the vocabulary and the baked preset layouts; the
// promise is kept so a second entry does not fetch again, and dropped on
// failure so a retry can succeed.
let parallaxEntry = null;

async function enterParallax() {
  if (!parallaxEntry) {
    parallaxEntry = (async () => {
      const vocabulary = await loadParallaxVocabulary();
      populateAxisDropdowns(vocabulary);
    })().catch((error) => {
      parallaxEntry = null;
      throw error;
    });
  }

  try {
    await parallaxEntry;
  } catch (error) {
    showToast(error.message || t('parallax.failed'));
    return;
  }
  // The visitor may have left Parallax while the artifacts were loading.
  if (S.activeModel === 'parallax') applyParallaxFormula();
}

async function applyParallaxFormula() {
  const fx = readAxisFormula('x');
  const fy = readAxisFormula('y');

  if (!fx || !fy) {
    showToast(t('parallax.pickWords'));
    return;
  }

  const seq = ++parallaxRequestSeq;
  const result = await layoutFor(fx, fy);
  // Ignore responses that arrived after a newer request was made
  if (seq !== parallaxRequestSeq) return;

  if (result.error || !result.positions) {
    showToast(result.error || t('parallax.failed'));
    return;
  }

  // A bake made for another catalog would put every image on someone else's
  // point, so the row count is the one thing worth checking.
  if (result.positions.length !== S.catalogData.length * 2) {
    showToast(t('parallax.failed'));
    return;
  }

  S.parallaxPositions = result.positions;
  S.parallaxAxes = {
    x: parseAxisFormula(fx),
    y: parseAxisFormula(fy),
  };

  const badge = document.getElementById('parallax-distortion-badge');
  if (badge) {
    // The metric is a 0..1 fraction, so scale it before showing a percentage.
    badge.textContent = t('parallax.distortion', {
      value: `${(result.distortion * 100).toFixed(1)}%`,
    });
  }

  if (S.activeModel === 'parallax') {
    recalculateTargets();
  }
}

// ---------------------------------------------------------------------------
// Mode selection (the single dropdown)
// ---------------------------------------------------------------------------
// The dropdown is the mode picker: two embedding layouts, the average-colour
// layout, the chronological sheet and — last — the Parallax projection editor,
// which expands its panel underneath the card.
let parallaxReturnModel = 'clip';

// The map view to return to when Cronologia is left (2D or 3D).
let returnView = '2d';

function syncModelUI() {
  const select = document.getElementById('model-select');
  if (select) {
    select.value = S.viewMode === 'grid' ? 'grid' : S.activeModel;
  }

  const section = document.getElementById('parallax-section');
  if (section) section.classList.toggle('hidden', S.activeModel !== 'parallax');
  // The visual menu has no 3D/2D choice while Parallax owns the map (same rule
  // as Cronologia), so the row leaves the card.
  const menu = document.getElementById('af-menu');
  if (menu) menu.classList.toggle('is-parallax', S.activeModel === 'parallax');
  syncViewUI();
}

function setModel(key) {
  if (key === 'grid') {
    setChronology();
    return;
  }
  if (key === S.activeModel && S.viewMode !== 'grid') return;
  if (S.activeModel !== 'parallax') parallaxReturnModel = S.activeModel;

  S.activeModel = key;
  // A model is a projection of the map, so leaving the sheet shows the map (or
  // the 3D cloud) that was up before Cronologia was picked.
  if (S.viewMode === 'grid') setViewMode(returnView);
  // Parallax is a plane: entering it leaves the 3D cloud for the map.
  if (key === 'parallax') setViewMode('2d');

  syncModelUI();
  if (key === 'parallax') enterParallax();

  recalculateTargets();
  // A different projection scatters every image just as a view switch does, so
  // the selected picture is followed into its new place instead of dropped.
  if (!refocusSelection()) resetView();
}

function setChronology() {
  if (S.viewMode === 'grid') return;
  // The sheet is ordered by date, not by the projection, so entering it leaves
  // the Parallax editor (the dropdown then reads "Cronologia", not a formula).
  if (S.activeModel === 'parallax') S.activeModel = parallaxReturnModel;
  setViewMode('grid');
}

// One call that puts the viewer in a described state, for a host page driving
// it from outside (js/embed.js). Every field is optional:
//   model  'clip' | 'dino' | 'color' | 'grid' | 'parallax'
//   view   '2d' | '3d' (ignored by 'grid', which is its own view)
//   trails true expands the trails catalogue, false collapses it
//   reset  true drops the selection and returns to the home framing
// It goes through the same functions as the dropdown, the switch and the
// shortcuts, so the UI never disagrees with what is on screen.
export function applyToolState({ model, view, trails, reset } = {}) {
  if (reset) deselect();
  if (model) setModel(model);
  if (view && model !== 'grid') setViewMode(view);
  if (trails !== undefined) toggleTrailsPanel(Boolean(trails));
  if (reset) resetView();
}

// Fallback for the window between entering Parallax and the artifacts landing.
// The baked `presets` in output/parallax.json are the source of truth; these
// must match backend/config.py.
const PARALLAX_DEFAULT_PRESETS = {
  "Portrait vs Landscape": { x: '"portrait" - "landscape"', y: '"bright" - "dark"' },
  "Monochrome vs Color": { x: '"monochrome" - "colorful"', y: '"simple" - "complex"' },
  "Classical vs Modern": { x: '"classical painting" - "modern art"', y: '"warm colors" - "cool colors"' }
};

let parallaxPresets = null;

function getParallaxPresets() {
  return parallaxPresets || PARALLAX_DEFAULT_PRESETS;
}

function parseAxisFormula(formula) {
  const match = String(formula).trim().match(/^\s*["']([^"']+)["']\s*(?:-\s*["']([^"']+)["'])?\s*$/);
  return match ? { to: match[1], from: match[2] || '' } : { to: '', from: '' };
}

function setAxisFormula(axis, formula) {
  const { to, from } = parseAxisFormula(formula);
  const toEl = document.getElementById(`parallax-${axis}-to`);
  const fromEl = document.getElementById(`parallax-${axis}-from`);
  if (toEl) toEl.value = to;
  if (fromEl) fromEl.value = from || '';
}

function readAxisFormula(axis) {
  const to = document.getElementById(`parallax-${axis}-to`).value;
  const from = document.getElementById(`parallax-${axis}-from`).value;
  return to ? (from ? `"${to}" - "${from}"` : `"${to}"`) : '';
}

function populateAxisDropdowns({ words = [], presets = null } = {}) {
  // The vocabulary ships with the prebaked Parallax artifacts. This runs on the
  // first entry into Parallax, not at boot: nothing is downloaded for a visitor
  // who never opens the panel.
  if (presets) parallaxPresets = presets;

  // Always include every word mentioned in the presets as a fallback
  const seen = new Set(words.map(w => String(w).toLowerCase()));
  Object.values(getParallaxPresets()).forEach(p =>
    ['x', 'y'].forEach(axis => {
      const { to, from } = parseAxisFormula(p[axis]);
      if (to) seen.add(to.toLowerCase());
      if (from) seen.add(from.toLowerCase());
    })
  );
  const vocab = [...seen];

  const options = vocab.map(v => `<option value="${v}">${v}</option>`).join('');
  ['x', 'y'].forEach(axis => {
    const toEl = document.getElementById(`parallax-${axis}-to`);
    const fromEl = document.getElementById(`parallax-${axis}-from`);
    if (toEl) toEl.innerHTML = options;
    if (fromEl) fromEl.innerHTML = `<option value="">${t('parallax.none')}</option>${options}`;
  });

  const firstPreset = Object.values(getParallaxPresets())[0];
  if (firstPreset) {
    setAxisFormula('x', firstPreset.x);
    setAxisFormula('y', firstPreset.y);
  }
}

// ---------------------------------------------------------------------------
// Language and installation seams
// ---------------------------------------------------------------------------
// The language (`LANGUAGE` in js/config.js) and the title live in the config
// seam; every string lives in js/i18n.js. This pushes both into the static
// markup, and is called as early as possible (js/main.js) so the first frame the
// user can see is already in the right language.
export function applyInstallationConfig() {
  setDocumentLanguage();
  applyStaticTranslations();
  syncViewUI();
}

// ---------------------------------------------------------------------------
// Setup
// ---------------------------------------------------------------------------
export function setupUI() {
  renderHelp();
  // The app can boot straight into a flat view (2D is the default), so the
  // controls have to take their bindings from the initial mode instead of
  // waiting for a view button press.
  applyViewBindings(S.viewMode);
  syncModelUI();
  const helpBtn = document.getElementById('help-btn');
  const helpOverlay = document.getElementById('help-overlay');

  helpBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    toggleHelp();
  });
  helpOverlay.addEventListener('click', (e) => {
    if (e.target === helpOverlay) toggleHelp();
  });

  // Debug panel (render controls), reached only through the ⇧D shortcut.
  debugPanelEl = document.getElementById('debug-panel');
  const debugCloseBtn = document.getElementById('close-debug');
  if (debugCloseBtn) {
    debugCloseBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      toggleDebugPanel(false);
    });
  }

  // Mouse drag tracking
  S.renderer.domElement.addEventListener('pointerdown', (event) => {
    S.mouseDownPos.x = event.clientX;
    S.mouseDownPos.y = event.clientY;
    S.isDragging = false;
  });

  S.renderer.domElement.addEventListener('pointermove', (event) => {
    const dx = event.clientX - S.mouseDownPos.x;
    const dy = event.clientY - S.mouseDownPos.y;
    if (Math.sqrt(dx * dx + dy * dy) > 5) {
      S.isDragging = true;
    }
  });

  // Click / raycast handler
  window.addEventListener('click', (event) => {
    const target = event.target;

    if (S.isDragging) {
      S.isDragging = false;
      return;
    }

    // Note: no isAnimating guard here. Swallowing clicks during the 1.2s zoom
    // made deselecting feel broken, and a new flight supersedes the one in the
    // air anyway (see S.cameraFlightId), so a click mid-flight just retargets.
    if (!S.instancedMesh) return;

    // A panel can re-render itself while handling this same click — opening a
    // trail from its card does — which detaches the event target and makes
    // `closest()` miss. Hit-test the point as well, so a click that landed on
    // a panel never falls through to the scene.
    const OVERLAY_SELECTOR =
      '#info-panel, #ui-panel, #debug-panel, #trails-panel, #decade-rail, ' +
      '#help-overlay, #image-count-help-panel, #spotlight-modal, #overview-btn';
    const onOverlay = (node) =>
      node instanceof Element && node.closest(OVERLAY_SELECTOR) !== null;
    const underPointer = document.elementFromPoint(event.clientX, event.clientY);
    if (onOverlay(target) || onOverlay(underPointer)) return;

    const mouse = new THREE.Vector2();
    // Normalise against the renderer's actual box rather than the window; it
    // can differ when this viewer is embedded.
    const rect = S.renderer.domElement.getBoundingClientRect();
    mouse.x = ((event.clientX - rect.left) / rect.width) * 2 - 1;
    mouse.y = -((event.clientY - rect.top) / rect.height) * 2 + 1;

    const raycaster = new THREE.Raycaster();
    raycaster.setFromCamera(mouse, S.camera);

    // Quads are billboarded in the vertex shader, so the default InstancedMesh
    // raycast would miss; pickInstance intersects the camera-facing planes.
    const instanceId = pickInstance(raycaster);

    // A hit selects; a miss (click on empty space) does nothing at all. It used
    // to fly the camera home, which made it impossible to click-shift your
    // bearings around a selection without losing the framing. ESC is the one
    // reset (the ✕ on the info card also closes the selection).
    if (instanceId >= 0) {
      focusImage(instanceId);
    }
  });

  // Shift is OrbitControls' pan modifier: the canvas advertises it with a grab
  // cursor before the drag starts, and switches to `grabbing` while pressed.
  const setShiftPanCursor = (active) => {
    document.body.classList.toggle('is-shift-pan', active);
  };
  window.addEventListener('keydown', (event) => {
    if (event.key === 'Shift') setShiftPanCursor(event.shiftKey);
  });
  window.addEventListener('keyup', (event) => {
    if (event.key === 'Shift') setShiftPanCursor(event.shiftKey);
  });
  // A window that loses focus mid-hold never sees the keyup.
  window.addEventListener('blur', () => setShiftPanCursor(false));
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) setShiftPanCursor(false);
  });

  // Keyboard
  window.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') {
      event.preventDefault();
      if (helpVisible) {
        toggleHelp();
        return;
      }
      // Back to where the camera was before the image was picked; with nothing
      // selected there is nothing to go back to, so this is the way home.
      if (!deselect()) resetView();
      return;
    }

    // Ignore while typing in search or formula fields
    if (event.target instanceof HTMLInputElement || event.target instanceof HTMLTextAreaElement) {
      return;
    }

    // Help toggle
    if (event.key === '?' || event.key.toLowerCase() === 'h') {
      event.preventDefault();
      toggleHelp();
      return;
    }

    // Trails panel toggle
    if (event.key === 't' || event.key === 'T') {
      event.preventDefault();
      toggleTrailsPanel();
      return;
    }

    // Debug panel toggle (shifted so it cannot collide with the single-letter
    // shortcuts above).
    if (event.key === 'D' && event.shiftKey) {
      event.preventDefault();
      toggleDebugPanel();
      return;
    }

    // Trail controls
    if (event.key === 'n' || event.key === 'N') {
      // A new trail starts empty: the selected image is not added for you.
      startTrail();
      return;
    }
    if (event.key === 'a' || event.key === 'A') {
      if (S.selectedInstanceId !== null) addToTrail(S.selectedInstanceId);
      return;
    }
    if (event.key === 'g' || event.key === 'G') {
      event.preventDefault();
      toggleView();
      return;
    }

    if (S.selectedInstanceId === null) return;

    const direction = {
      ArrowUp: 'up',
      ArrowDown: 'down',
      ArrowLeft: 'left',
      ArrowRight: 'right',
    }[event.key];
    if (!direction) return;

    event.preventDefault();
    // Camera-relative neighbour search; the on-screen arrow pad calls the very
    // same function.
    stepSelection(direction);
  });

  // Close info panel: same as ESC, out of the image without losing the place.
  document.getElementById('close-info').addEventListener('click', (event) => {
    event.stopPropagation();
    if (!deselect()) resetView();
  });

  // Model dropdown (Significato / Forma / Colore / Cronologia / Parallax).
  const modelSelect = document.getElementById('model-select');
  if (modelSelect) {
    modelSelect.addEventListener('change', () => setModel(modelSelect.value));
  }

  // View control: the 3D on/off switch. Cronologia is an entry in the model
  // dropdown above, so there is no second view button.
  const toggle3D = document.getElementById('toggle-3d');
  if (toggle3D) {
    toggle3D.addEventListener('change', () => {
      setViewMode(toggle3D.checked ? '3d' : '2d');
    });
  }
  syncViewUI();

  // Parallax controls
  const presetSelect = document.getElementById('parallax-preset-select');

  if (presetSelect) {
    presetSelect.addEventListener('change', (e) => {
      const preset = getParallaxPresets()[e.target.value];
      if (preset) {
        setAxisFormula('x', preset.x);
        setAxisFormula('y', preset.y);
      }
      applyParallaxFormula();
    });
  }

  ['x', 'y'].forEach(axis => {
    const toEl = document.getElementById(`parallax-${axis}-to`);
    const fromEl = document.getElementById(`parallax-${axis}-from`);
    [toEl, fromEl].forEach(el => {
      if (el) el.addEventListener('change', () => applyParallaxFormula());
    });
  });
}

