// Shared mutable application state + constants.
// All feature modules read/write the single `S` object.
import { INSTALLATION } from './config.js';

// Edge length of an image quad. Shared by the instanced geometry (js/data.js)
// and the billboard picking test (js/scene.js) so they can never drift apart.
export const IMAGE_SIZE = 3.0;
export const MAX_TRAIL_LEN = 100;

// Trail line colors. Each trail is handed one of these when it is created and
// keeps it for life, so the line, the halo around its images and its panel rule
// agree today and in a later session. Index 0 is ink; the rest are bright
// enough to be told apart on the white viewport.
export const TRAIL_COLORS = [
  0x111827, // active trail: ink, because the viewport is white
  0x22d3ee,
  0xfbbf24,
  0x4ade80,
  0xf472b6,
  0xa78bfa,
  0xfb923c,
  0x34d399,
  0x60a5fa,
  0xf87171,
];

// Single source of truth for the help overlay AND (conceptually) the keyboard
// map. `keys` is the physical key — never translated; `key` is the i18n key of
// its label. Add a shortcut here to see it in the help panel.
// `hidden` keeps a shortcut working while leaving it out of the help panel:
// Parallax and the render debugger are operator tools, not part of the walk-up
// experience, so the panel does not advertise their keys.
export const SHORTCUTS = [
  { keys: 'Click', key: 'help.click' },
  { keys: 'Drag', key: 'help.drag' },
  { keys: '⇧ + Drag', key: 'help.shiftDrag' },
  { keys: 'Scroll', key: 'help.scroll' },
  { keys: '↑ ↓ ← →', key: 'help.arrows' },
  { keys: 'ESC', key: 'help.esc' },
  { keys: '⌘K', key: 'help.search' },
  { keys: 'N', key: 'help.newTrail' },
  { keys: 'A', key: 'help.addTrail' },
  { keys: 'G', key: 'help.cycleView' },
  { keys: 'T', key: 'help.trailsPanel' },
  { keys: '⇧D', key: 'help.debug', hidden: true },
  { keys: '?', key: 'help.thisHelp' },
];

// The views the UI can reach, in `G`-cycle order. The 3D switch moves between
// `2d` and `3d`; Cronologia is an entry in the mode dropdown. Their labels are
// not here: the switch and the dropdown carry them in the markup, translated
// through js/i18n.js.
export const VIEW_OPTIONS = ['2d', 'grid', '3d'];

export const S = {
  // Three.js objects
  scene: null,
  camera: null,
  renderer: null,
  controls: null,
  defaultCameraPos: null,
  defaultTarget: null,
  instancedMesh: null,
  dummy: null,
  selDummy: null,
  hiresInstance: null,
  hiresTexture: null,

  // Position arrays (parallel to catalogData)
  currentPositions: [],
  targetPositions: [],
  imageDataMap: new Map(),
  // The current set's own presentation choices (sets/<set>/config.json), or
  // null when it ships none. Interpreted by js/info-fields.js.
  setConfig: null,

  // Data
  catalogData: [],
  gridDim: null,
  extent2D: null,

  // Multiplier on the device pixel ratio. 1 = native (capped at 2x); lowering
  // it is the one knob that scales the whole frame, since fill rate is what
  // the frame budget actually spends.
  renderScale: 1,

  // Depth fog: how far the view-depth ramp pushes an image toward the viewport
  // colour. 0 = off. Near/far are auto-fitted to the cloud in js/scene.js.
  fogAmount: 0.6,

  // Selection focus: while an image is selected the fog ramp re-anchors on it
  // and the amount is multiplied by this, so everything behind it recedes.
  // 1 = selecting changes nothing. Because it multiplies, an Amount of 0 still
  // means "no fog at all".
  focusFogScale: 1.5,

  // How far behind the selected image the focus ramp runs, as a fraction of the
  // depth left in front of the camera beyond it. Measuring the remaining depth
  // rather than using the whole ramp means the far end saturates (dissolves)
  // instead of just tinting.
  focusFogSpan: 0.45,

  // Proximity fade, in view-depth units: opacity is 0 at `fadeFrom` and fully
  // opaque at `fadeTo`. Must stay below the zoom-in limit (ZOOM_IN_DISTANCE in
  // js/scene.js, 1.6) and well below the ~4.5-unit focus-flight distance, so a
  // focused image is always fully opaque however far the user leans in.
  fadeFrom: 0.3,
  fadeTo: 1.1,

  // Grid view metrics, written by layoutGrid() in js/grid.js: columns, rows,
  // cell pitch and the sheet's world-space width/height. Null outside grid mode.
  grid: null,
  cameraFlightId: 0,

  // View / selection state. Where the app opens comes from js/config.js, so an
  // installation picks its first mode without touching the shared state.
  viewMode: INSTALLATION.defaultView,
  activeModel: INSTALLATION.defaultModel,
  // The active Cartesian plane: a flat (n * 2) array of x/y plane coordinates,
  // written by js/ui.js when a preset or a custom formula is applied, and read
  // by recalculateTargets(). Null until the first projection lands, when the
  // map keeps the positions of the model the panel was entered from.
  parallaxPositions: null,
  // The words naming the two axes — { x: { to, from }, y: { to, from } } — for
  // the labels drawn at the ends of the map (js/scene.js).
  parallaxAxes: null,
  selectedInstanceId: null,
  // Set of instance indices to keep undimmed (e.g. the active search results).
  // The selected image is exempt from this dim and from the trail dim, so it
  // always reads at full opacity.
  highlightSet: null,
  isAnimating: false,
  // False while positions are still easing toward their targets. Once every
  // instance has arrived, updatePositions() stops rebuilding and re-uploading
  // the instance matrix buffer. recalculateTargets() clears it to restart the
  // transition. Billboarding lives in the vertex shader, so camera movement
  // alone never needs to set this.
  layoutSettled: false,

  // Float32Array(count * 2) of per-instance quad half-extents in world units,
  // written by buildInstancedMesh(). Quads are contain-fitted to each image's
  // true aspect ratio, so these differ per instance. Used by pickInstance()
  // and by the selection trail ring. Null until the catalog is loaded.
  quadHalf: null,

  // Trail state
  trails: [],
  // The trail open in the panel: every trail is editable, so opening one is all
  // it takes. -1 while the catalogue is showing.
  activeTrailIndex: -1,
  // The trail the panel is about: the open one, or the card under the pointer.
  // Drives the halo, the line colour and the dimming of everything outside it.
  selectedTrailIndex: -1,
  // Temporary highlight from catalogue hover.
  previewTrailIndex: -1,
  // Expanded catalogue mode highlights the members of every trail together.
  trailsOverview: false,
  trailCounter: 0,
  trailLines: [],
  selectionHighlightMesh: null,

  // Mouse drag detection
  mouseDownPos: { x: 0, y: 0 },
  isDragging: false,
};


// The trail the panel is about: the one open in the panel, or the card under the
// pointer in the catalogue. The halo and the dimming follow this index. The
// line colour does not: a trail owns its colour from creation. -1 when no trail
// is selected.
export function emphasizedTrailIndex() {
  const {
    activeTrailIndex: active,
    selectedTrailIndex: selected,
    previewTrailIndex: preview,
    trails,
  } = S;
  if (active >= 0 && active < trails.length) return active;
  if (selected >= 0 && selected < trails.length) return selected;
  if (preview >= 0 && preview < trails.length) return preview;
  return -1;
}
