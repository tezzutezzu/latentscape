---
name: frontend-threejs
description: Frontend conventions for Three.js r185 (ES modules), the instanced-mesh shader, selection dim, spotlight and UI wiring.
---

# Frontend / Three.js conventions

## Imports (Three.js r185, ES modules)
There is **no global `THREE`** and **no `three.min.js`** in r185. The import
map in `index.html` resolves:

```html
<script type="importmap">
{ "imports": {
    "three":         "https://cdn.jsdelivr.net/npm/three@0.185.0/build/three.module.js",
    "three/addons/": "https://cdn.jsdelivr.net/npm/three@0.185.0/examples/jsm/"
} }
</script>
```

Every file that uses the library must import it:

```js
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
```

Do **not** add a `<script src="...three.min.js">` tag — it doesn't exist in
r185.

## Color space
sRGB textures (atlas/hi-res JPEGs) must set `texture.colorSpace =
THREE.SRGBColorSpace`. The old `texture.encoding = THREE.sRGBEncoding` is
**removed**. Renderer output already defaults to sRGB.

> Current exception: `setupScene()` sets `THREE.ColorManagement.enabled =
> false` and the atlas `colorSpace` line in `data.js` is commented out. This is
> deliberate — ask before "fixing" it.

## Shared state
All modules read/write the single `S` object from `js/state.js` (Three objects,
positions, `viewMode`, `activeModel`, `selectedInstanceId`, `highlightSet`,
trails, parallax state).

## Instanced mesh & shader (`js/data.js`)
- One `THREE.InstancedMesh`, one quad per image, `frustumCulled = false`.
- Uniforms: `uTextures[]` atlas array, `uHiresTexture`, `uHiresAspect`,
  `uDimAmount`.
- **`uTextures[]` holds one sampler per atlas sheet**, and the fragment shader
  is generated as a chain of constant-index `if (index == N)` lookups (GLSL ES
  forbids dynamic sampler-array indexing). Sheets are fetched in parallel with
  `Promise.all`, so the array order matches `atlasIndex`.
- A sheet costs a texture unit, plus one for the hires texture. `assertAtlasFits()`
  checks `MAX_TEXTURE_SIZE` and `MAX_TEXTURE_IMAGE_UNITS` before uploading and
  throws an error naming the `ATLAS_SIZE=` to repack with — without it a too-big
  sheet is a silent black viewport.
- Per-instance attributes: `aUvOffset`, `aAtlasIndex`, `aUseHires`, `aDim`,
  `aTrailOpacity`, `aAspect`.
- Positions live in `S.currentPositions` / `S.targetPositions`; the animation
  loop eases current → target in `updatePositions()`.

### Billboarding is on the GPU
`instanceMatrix` carries **translation only**. The vertex shader transforms the
quad centre into view space and offsets by the local XY:

```glsl
vec4 mvPosition = modelViewMatrix * instanceMatrix * vec4(0.0, 0.0, 0.0, 1.0);
mvPosition.xy += position.xy * fit;
```

In view space the camera looks down −Z, so an XY offset is parallel to the near
plane by definition. Two consequences:

- **Camera movement alone never dirties the instance buffer.** `updatePositions()`
  early-outs on `S.layoutSettled`, which only `recalculateTargets()` clears.
  Don't reintroduce per-frame `setMatrixAt` for orientation.
- **`InstancedMesh.raycast()` no longer works** — with rotation-free matrices it
  would intersect quads lying flat in the XY plane, not the billboards on
  screen. Use `pickInstance(raycaster)` in `js/scene.js`, which intersects
  analytically against the camera basis.

### Quads are not square
Quads are contain-fitted to each image's true aspect:
`fit = vec2(min(1, aAspect), min(1, 1/aAspect))`. See the `repack-atlases`
skill for the `pack.py` side of the contract.

`buildInstancedMesh()` writes `S.quadHalf`, a `Float32Array(count * 2)` of
half-extents. **Anything that needs an image's on-screen size must read it**
rather than assuming `IMAGE_SIZE / 2` — currently `pickInstance()` and the
trail ring in `js/trails.js`. Both guard with a square fallback.

### GLSL ES 1.0 gotcha
`half`, `fixed` and `double` are **reserved keywords**. `vec2 half = ...;` fails
to compile. This has bitten us; name it `halfFit` or similar.

## Selection dim (`js/scene.js` → `updateSelectionDim`)
- Non-selected images are dimmed in the shader (`aDim` × `uDimAmount`).
- Priority: `S.highlightSet` (active search results) overrides
  `S.selectedInstanceId` (single focus).
- `focusImage()` / `resetView()` (in `js/camera.js`) trigger the dim update.
- The highlight set tracks the **live** search query: `applyLiveDim()` runs from
  the `input` listener, so dimming starts on the first keystroke instead of
  waiting for the 200 ms debounce or the rendered result list. `search()` caches
  per query, so `performSearch()` reuses that match set rather than rescanning.
- An empty match set means "nothing to highlight", not "dim everything".

## Trail dim (`js/scene.js` → `updateTrailDim`)
- Sibling of the search dim, but it fades **alpha** rather than washing colour:
  `vTrailOpacity` (per-instance `aTrailOpacity`) multiplies the final
  `gl_FragColor.a`, after the proximity fade.
- `1` everywhere except the images outside the active, selected or previewed
  trail — those drop to `TRAIL_DIM_OPACITY` (0.2). Expanded catalogue mode uses
  `S.trailsOverview` to keep the union of all trail members visible.
- Called from every trail mutation in `js/trails.js` (start, add, remove,
  complete, pick a card, go back, load). It is **not** a per-frame update.

## Depth cues & ambient motion (`js/data.js` shader)

Both are uniforms on the instance material, tuned from ⇧D (GUI titled
"Rendering", grouped into Fog / Proximity fade folders).

- **Fog** — linear in view depth toward `uFogColor` (initialised from
  `S.scene.background`, so it tracks the theme). `uFogNear`/`uFogFar` are
  **auto-fitted to the depth distribution**, not the bounding radius: the cloud's
  depth range is far narrower than its radius (61–124 vs 55), so a radius-based
  ramp over-fogged by more than 2×. `FOG_NEAR_QUANTILE` (0.55) starts the ramp
  past the middle; 0 disables it, and it is disabled automatically in 2D/grid
  where depth is constant and would tint everything uniformly.
- **Selection focus** — `focusRamp()` re-anchors the same two uniforms on the
  selected image: `uFogNear` becomes its view depth (so the photo itself and
  everything nearer stay clean) and `uFogFar` becomes `near + focusFogSpan ×`
  the depth left in front of the camera. It is measured from the **live**
  camera, not the fixed default framing, because it has to build up during the
  flight in and follow a dolly — which is also why `animate()` refits it every
  frame while something is selected (~2 µs, allocation-free). The amount is
  multiplied by `focusFogScale` (0.6 → 0.9 by default); multiplying rather than
  adding keeps an Amount of 0 meaning "no fog".
- **Proximity fade** — `gl_FragColor.a *= smoothstep(uFadeFrom, uFadeTo,
  vFogDepth)`, with `if (a < 0.01) discard;`. Thresholds (1 → 2.6) sit below the
  ~4.5-unit focus-flight distance and below `controls.minDistance` (3), so a
  focused image is always fully opaque and only photos you fly *into* dissolve.

**Consequence to preserve:** the proximity fade makes the image material
`transparent: true`, which moves it into the transparent pass. The trail/focus
rings therefore use `renderOrder = 1` (after the images) — at `-1` they were
drawn first and, writing depth across their whole quad, depth-rejected the photo
they frame.

## Render debug panel (`js/scene.js` + the hidden debug panel)
- The GUI carries **render scale**, the **Fog** and **Proximity fade** folders,
  and nothing else.
- **Rendering is direct**: `animate()` in `js/main.js` calls
  `S.renderer.render(S.scene, S.camera)`. There is no `EffectComposer`, no
  render target and no post-processing pass, so `antialias: true` on the
  renderer resolves quad edges with real MSAA. SSAO used to live here and was
  removed — camera-facing billboards rarely occlude each other, so it paid 40
  depth taps/px (plus a full-res depth texture on both ping-pong targets) to
  shade almost nothing. Do not reintroduce a composer pass without a reason.
- **Render scale** is a multiplier on `min(devicePixelRatio, 2)`, wired to
  `resizeViewport()`. Fill rate is what the frame budget spends, so this is the
  only knob that moves the whole frame at once.
- `powerPreference: 'high-performance'` asks for the discrete GPU where one
  exists.
- The GUI is constructed **with `container: #debug-panel-body`** — that is what
  stops lil-gui from appending itself to `<body>` with `autoPlace` and its
  `position: fixed` overlay. Never drop the container argument.
- The panel itself ships `hidden` and **`⇧D` is its only toggle** — there is no
  button for it anywhere in the UI. The ✕ inside the panel closes it.

## Camera flights (`js/camera.js`)
`resetView`, `deselect`, `zoomToSelection` (via `focusImage`,
`refocusSelection` and `stepSelection`) all go through one interruptible
`startFlight()` helper keyed on `S.cameraFlightId`. Do **not** guard entry with
`if (S.isAnimating) return;` — that bug made arrow-key navigation drop every
press after the first. Arrow steps pass `keepOffset: true` to preserve the
current viewing angle.

A flight can also **follow** an image (`startFlight(endPos, endTarget, ms,
ease, onArrive, { index, anchor })`). That is what keeps the selection framed
when the layout itself is moving — the 2D ↔ 3D switch and projection changes go
through `refocusSelection()`. Each frame the aim point is the image's live
`currentPositions` and only the eye offset from it is interpolated; the flight
also keeps tracking past its duration until `S.layoutSettled`. Chronology is the
exception: entering the sheet resets to its home framing instead.

## Spotlight search (`js/search.js`)
- `⌘K`/`Ctrl+K` opens it; **Esc is the only way to close it**.
- The modal is non-blocking: no backdrop blur, clicks pass through to the
  scene (`pointer-events: none` on the modal container/backdrop, `auto` on the
  box). Do not re-add backdrop-click-to-close.
- Clicking a result focuses the image but keeps the modal open.
- Search results are highlighted in-scene via `setHighlightSet(...)`, and the set
  is refreshed on every keystroke by `applyLiveDim()` — keep that call before
  the debounce so dimming never lags a keystroke behind `renderResults()`.
- Don't clear the highlight set while the query box still has text; only an
  empty query (or an empty result set) should clear it.

## UI wiring (`js/ui.js`)
- Keyboard shortcuts: `?`/`h` help, `T` trails panel, `⇧D` render debug panel,
  `N`/`A` trails, `G` cycles 2D/Grid/3D, `P` toggles Parallax, arrow keys
  neighbor navigation. Registered in `SHORTCUTS` (`js/state.js`) so the help
  overlay stays in sync.
- Panning is `⇧` + drag in every view (OrbitControls' own modifier); the two
  flat views also pan on a plain left drag. Keep both documented in
  `SHORTCUTS`.
- Zoom is **anchored under the pointer** (`controls.zoomToCursor` in
  `js/scene.js`): the wheel dollies the camera down the ray through the cursor,
  so whatever is under the mouse stays there. Don't replace it with a custom
  wheel handler; the grid's capture-phase scroll (see below) still has to win.
- **There is no settings panel/popover.** `#ui-panel` is permanently visible and
  pinned to the left edge (see below); no gear button, no `U` shortcut, no
  `hidden` class, and no outside-click dismissal. Don't reintroduce a toggle for
  it.
- Click/raycast handler ignores clicks inside panels (`#ui-panel`,
  `#debug-panel`, `#trails-panel`, `#info-panel`, `#spotlight-modal`,
  `#help-overlay`, `#image-count-help-panel`).
- **Empty-space clicks are inert.** Do not restore "click background to fly
  home", it fights with orbit-dragging around a focused image.
- **`Esc` / ✕ call `deselect()`, not `resetView()`.** `deselect()` drops the
  selection and pulls the camera back along its own view axis to
  `DESELECT_PULLBACK` (2×) the focused distance, keeping the target, so the
  picture stays where it is with its neighbours around it — in Chronology that
  reveals the surrounding cells instead of jumping to the top of the sheet.
  With nothing selected both fall back to `resetView()`, so the **second**
  `Esc` is the way home. `resetView()` keeps its refit job (view/model switch,
  idle) untouched.
- The info card is one heading and a stack of labelled blocks, in reading
  order: the object's title as `<h1>`, then `Autore`, `Data`, `Didascalia`
  (the archive's own description, else the generated caption), `Tag` (the
  archive keywords), `Didascalia AI`, `Tag AI` (zero-shot chips), then the
  remaining cataloguing rows when present (Crediti, Luogo, Copyright). No
  filename when the archive names the object, no thumbnail and no numeric
  metadata; the image itself is already on screen. A bare year in the keyword
  list is moved to the Date field instead (see `splitEraKeywords` in
  `js/data.js`).
- The info card follows the selected image: `layoutInfoPanel()` in
  `js/camera.js` projects the picture's centre to screen space every frame and
  places the card just right of it, before the trails overlay. It never flips
  to the picture's left: when the call would run past the canvas the card is
  clamped inside it, covering the picture's edge rather than jumping sides. The
  selection flight centres the picture + card pair on the window
  (`shiftForInfoCard`). It fades in 100ms after the focus flight arrives, exits
  when a different image is selected, and dismisses once zoom-out reduces the
  image below 94% of its largest observed screen height.

## Floating cards (`#ui-panel`, `#info-panel`, `css/style.css` + `index.html`)
- `#ui-panel` is anchored to the **left** edge (`top: var(--panel-top)`, 16px)
  and shows the
  reference **Visualizzazione** menu (`css/menu.css` + `js/menu.js`): a 20px
  value, with the view list (`Semantic` / `Formal` / `Color` /
  `Chronology`, in that order) on the left and the 3D / 2D segmented switch to
  its right (thumb slides; in Chronology the switch is hidden and the card
  shrinks to the selector's width). The card and
  the trails column share the same top edge and height (`--panel-top`,
  `--panel-h`). The original `#ui-panel-row`
  (`#model-select` + `#toggle-3d`) is still in the DOM, hidden: the menu writes
  those controls and fires `change`, and mirrors them every frame, so `ui.js`
  owns the state. The Parallax editor expands below. The search (lens + `Cerca`)
  and help chips live in `#image-count-help-panel`, bottom-right. `SHORTCUTS`
  entries flagged `hidden` (Parallax, debug) keep working but stay out of the
  help overlay. `#info-panel` is a **compact ink card** (`--info-w` = 360px)
  whose `left`/`top` are set by `layoutInfoPanel()` beside the selected image;
  below 1100px CSS turns it into a bottom sheet. `#canvas-container` fills the
  window (`inset: 0`), so every camera framing is centred on the *window* — the
  panels float over it instead of stealing a strip. In Chronology that would put
  the decade rail on the first column, so `gridFreeBand()` in `js/grid.js`
  measures the rail's right edge and the trails column's left edge and fits the
  sheet into the band between them (and `gridScrollRange` starts the first row
  below the settings card).
- The design system is **flat ink on paper**: `--radius` is `0`, the
  `--shadow-*` tokens are `none`, and nothing uses a blur. A white panel is
  separated from the white viewport by its `--border` hairline alone; the only
  solid surfaces are black commands with white uppercase labels. The metadata
  card inverts to an ink ground with white type and white hairline rules.
  The debug panel sits on the right to keep clear of the settings card.
- `js/camera.js` delays the card's entrance until the focus flight settles and
  uses opacity/transform transitions for entry and dismissal.
- `#info-panel` is built by `renderInfoPanel` (`js/camera.js`) as
  `<h1 class="info-title">` plus one `<section class="info-block">` per field
  (`<h2 class="info-label">` + value). Which fields those are, and in what
  order, comes from the set: `js/info-fields.js` resolves
  `sets/<set>/config.json` (`info.fields`) into labelled blocks, with the
  curated builders and any raw IPTC/XMP/EXIF path the set names. No config means
  every curated block. The title is **sticky** with a hairline
  under it: a catalogue description can run past the card's `min(400px, 33vh)`
  height, and the heading has to stay with it. Hierarchy comes from scale and
  ink, not rules — title `--fs-title`/400, labels 10px uppercase `#a3a3a3`,
  values 13px white. That hairline is the card's **only** divider: blocks are
  separated by spacing alone. Blocks are
  **stacked**, not label-left/value-right — the card cannot right-align long
  place names.
  `info.title` is gone with the labelled row: the heading *is* the title.
- Below `max-width: 1100px` the card becomes a bottom sheet, and under
  `640px` it drops to `bottom: 56px` to clear the icon cluster.
- `#trails-panel` (`css/trails-panel.css`) is a 200px right-side overlay in
  catalogue mode and a tall vertical sequence in detail mode. The column has
  no command of its own: both picture commands are scene overlays anchored
  under the selected picture (positioned per frame in `js/trails.js`), sharing
  one slot and one weight. `#add-to-trail-btn` shows while a trail is open and
  the picture is not in it yet; `#new-trail-btn` shows while no trail is open —
  it (and `N`) starts an **empty** trail, never the current selection. Both are
  gated on `#info-panel.is-visible`, so they appear and leave with the metadata
  card (delay, flight and zoom-out dismissal included). List
  cards preview on hover/focus. The detail header puts **back** on the
  collapse chevron's line, with the trail's dotted-underlined name below it —
  the name is the rename command — closed by an ink rule, and the sequence is
  a column of square, `object-fit: cover` thumbnails joined
  by a 2px line in the trail's colour: drag a thumbnail (or its number chip) to
  reorder while the trail is open, `Alt`+`↑`/`↓` from the keyboard. The cursor
  is `grabbing` from the press itself; past the movement threshold a copy of
  the step rides the pointer and the real one stays behind as a dashed empty
  slot. A pointerup that ended a drag is swallowed so it does not also fly to
  the image.
  Reordering rewrites `imageIds` and persists. Detail also supports focus,
  removal and an inline discard confirmation. Every trail is editable: there is
  no completed state, and back leaves a trail intact. Automatic trail colours
  remain internal; there is no user colour picker or resume-note label.
- Routes are drawn only while **the panel is open and a trail is being viewed
  or edited** (`updateTrailAndSelection` gates `line.visible` on both). A
  folded panel or the catalogue shows the plain cloud; the grid view also drops
  the curve, keeping only the rings.

## Localization (`js/i18n.js`)
- **Never write a user-facing string in a module.** Toasts, titles, `aria-label`s,
  button labels and info rows all go through `t('area.key')`; a literal is a bug
  that only shows up in the other language.
- Static copy stays English in `index.html` (source language and no-JS fallback)
  and is rewritten at boot from `data-i18n`, `data-i18n-title`,
  `data-i18n-aria-label`, `data-i18n-placeholder`. `data-i18n-html` exists for the
  one entry that embeds `<code>` — do not add more.
- Adding a string means **two lines**, `en` then `it`, same key, same
  placeholders. Counts use `t('key', { count })` with a `_one` / `_other` pair;
  callers never branch on the language.
- `t()` falls back to English, then to the key, and warns once — a missing key is
  visible in the console, never fatal.
- `tests/test_i18n.py` fails on: a key in one block only, an invented
  placeholder, a `t('…')`/`data-i18n` no dictionary defines, and a key nobody
  uses. Run it after touching any copy.
- Not localized, on purpose: catalog content (captions/keywords/tags), the debug
  panel and `console.*`.

## Theme
The UI is a **light** theme: white viewport, dark ink (`--text`), hairline
borders. Anything colour-bearing must therefore be re-checked for
white-on-white. The three that are not plain CSS and are easy to miss:
- the first trail colour (`js/state.js` `TRAIL_COLORS[0]`, `js/trails.js`) is
  ink, not white — each trail is handed one palette entry at creation and keeps
  it;
- the search dim target in the instanced shader (`js/data.js`) fades toward
  `vec3(0.88)`, not black;
- lil-gui (`#debug-panel-body .lil-gui`) defaults `--text-color` and
  `--title-text-color` to `#ebebeb`; both must be overridden or the debug panel
  renders near-white text on a white card. Its `--focus-color` is painted
  *behind* widgets, so it is a tint of the accent, not the accent itself.

## Trail rings (`js/trails.js`, `js/selection-highlight.js`)
- One `InstancedMesh` ring for the emphasized trail via
  `createTrailRingMaterial({ color, margin })`, filled from
  `emphasizedTrailIndex()` — the open trail or the one under the pointer — so
  opening a trail from the catalogue shows the same halo.
- The colour is the `--accent` token (`accentColor()`), not a hard-coded red:
  an installation that overrides `--accent` restyles the scene too.
- **There is no focus/selection ring.** A selected image is indicated by the
  camera flying to it and by the caption card — deliberately not by a frame
  drawn on the photo.
- The ring is a **soft world-unit glow**: `margin` sets both the quad's per-side
  border and the shader's `uFade` ramp, so the glow peaks on the image outline.
- `placeRing(mesh, slot, id, camDir, margin)` / `hideRing(mesh, slot)` are the
  only writers; rings billboard to `S.camera.quaternion`, scale to
  `(quadHalf + margin) * 2` and back off `camDir * -0.05`.
- Every image of the trail gets a ring, the selected one included — adding the
  image you are looking at is the common case and has to confirm itself.
- The ring material is `transparent: true`, and the mesh draws with
  `renderOrder = 1`: the photo material is transparent too (proximity fade), so
  the ring must be painted **after** the image it frames.
- Rings use `depthWrite: true` (the whole quad writes, alpha-0 fragments
  included), so a ring further back is depth-rejected instead of blending
  through a nearer one — the emphasized trail stays one readable outline
  rather than a stack of overlapping quads.

## Idle auto-rotate (`js/idle.js`)
- Auto-rotate is switched on once the catalog has loaded (`AUTO_ROTATE_SPEED =
  1.0` ≈ one orbit per minute at 60fps), and `initIdleAutoRotate(onIdle)`
  restarts a `IDLE_TIMEOUT_MS` (10s) countdown on any `pointerdown` /
  `pointerup` / `wheel` / `keydown`.
- Listeners are **capture-phase** so panel clicks that `stopPropagation` still
  count, and `pointermove` is deliberately excluded — hovering is not input, and
  a resting mouse would otherwise keep the countdown alive forever.
- On idle, `js/main.js` calls `resetView()` (or `setViewMode('3d')`, which
  resets on its way in, when the app is in 2D), then OrbitControls' own
  `autoRotate` drifts. Grid mode is exempt: `handleIdle` reschedules instead, so
  a contact sheet is never yanked away mid-read. The flight overwrites auto-rotate each frame because the
  animate loop calls `controls.update()` *before* the flight's rAF step.

## Parallax projection (`js/parallax.js`, `js/layout.js`)
- **Parallax is computed in the browser.** There is no `/api/parallax`; the
  inputs are two static artifacts written by `backend/prebake_parallax.py`:
  `output/parallax.json` (vocabulary, presets, filenames, `wordDirs`) and
  `output/parallax_dots.bin` (`count × dims` little-endian float32, one row per
  image). Run the bake after rebuilding the catalog.
- The words and images live in an **orthonormal basis** of the vocabulary's
  span, `dims` wide (currently 40). That is why the module is plain vector
  maths: a norm is a norm, and Gram-Schmidt needs no Gram matrix.
- `js/parallax.js` ports `parallax.py`'s tokenizer/parser (`+ - * /`, parens,
  unary minus, `avg/norm/ortho`). It rejects `img(...)`, which the UI cannot
  produce. Unknown words are a hard error — the dropdown vocabulary is the
  contract.
- Pipeline per formula: parse → Gram-Schmidt (on by default) → project →
  z-score to spread 60 → `relaxOverlaps()` → return `{filenames, positions3D,
  distortion}`.
- **`js/layout.js` is a port of `backend/layout.py`** (stage 1 global rescale,
  stage 2 damped pairwise relaxation, 400 passes) with a uniform grid instead of
  a cKDTree. It is order-sensitive by nature: two runs agree on the projection
  to ~1e-4 but can break collision ties differently, moving a handful of images
  by up to a few units. Compare layouts by structure (pairwise-distance
  correlation, min separation) rather than coordinate deltas.
- `ui.js` matches returned positions to catalog entries **by filename**, not by
  index: `catalogData` is ordered by the atlas metadata, not the catalog JSON.
- The distortion badge multiplies by 100 before `toFixed(1)` — the metric is a
  0..1 fraction.

## Grid view (`js/grid.js`)
Grid is a third `viewMode`, not a separate renderer: `layoutGrid()` writes
positions into `S.targetPositions` (5 columns, `GRID_COLUMNS`), so picking, trail
rings, the hi-res swap and the info panel all work unchanged.

- Cells are **chronological**: sorted by `item.year`, the era the archive files
  as an IPTC keyword (`js/data.js` → `imageYear`). Undated images go last in
  catalog order — the file's own EXIF date is the scan, never the photograph.
- `layoutGrid()` also precomputes `S.grid.decades` (first/last slot per decade)
  and renders `#decade-rail`: a solid white panel holding a scrollbar, not a
  button list. `layoutDecadeRail()` hangs it under `#ui-panel` and fills the
  height left below it; labels sit at
  their decade's share of the track and collide-dropped past `LABEL_GAP`; the
  thumb mirrors the visible share of the sheet; `initDecadeRail()` drags/clicks
  it into `scrollToFraction()`, while a label click animates `scrollToRow()` to
  that band and the active label follows the decade in the middle of the view.
- Cell pitch is `IMAGE_SIZE` + a gap. Quads are contain-fitted to `IMAGE_SIZE`
  on their long side, so no two cells can overlap whatever the aspect ratio.
- The camera is pinned frontal (rotate off, pan on) and `gridHome()` frames the
  top of the sheet so all columns fit the viewport width.
- The wheel **scrolls** instead of dollying: `initGridScroll()` listens on
  `window` in the capture phase, because OrbitControls listens on the canvas and
  a bubble listener would let the camera dolly first. Scrolling translates the
  camera and its target together, clamped by `gridScrollRange()`.
- Picking a cell **zooms in** (`GRID_FOCUS_DISTANCE` in `js/camera.js`): the
  contact sheet is for browsing, and after a click you want the photograph.
- Trail **curves** are hidden in grid (`trails.js`); the rings stay, since a
  path through semantic space is meaningless on a contact sheet.
- Idle auto-rotate is exempt in grid: `js/idle.js` reschedules instead of
  snapping back to 3D.

## Editing tips
- After editing any `js/` file, reload the browser (static serving — no build
  step).
- Keep the axis colors in sync between `AXIS_COLORS` (`js/scene.js`) and the
  Parallax panel CSS (`.axis-x/.axis-y/.axis-z`).
