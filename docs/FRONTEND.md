# Frontend & Rendering

The viewer is a single `index.html` plus ES modules under `js/`, rendered with
Three.js r185. This page covers how the data reaches the GPU — the asset merge,
the instanced mesh and its shader, and the camera framing. The overlays, the
copy and every interaction live in [`docs/UI_SPEC.md`](UI_SPEC.md); the assets
themselves are produced by the pipeline in [`docs/PIPELINE.md`](PIPELINE.md) and
described in [`docs/API_SPEC.md`](API_SPEC.md).

---

## Modules

| Path | Responsibility |
|---|---|
| `js/sets.js` | The `?set=` switch and `dataPath()` — the one place that knows data lives under `sets/<set>/`. |
| `index.html` | Bootstrap + import map: `three` on jsDelivr. |
| `js/main.js` | Bootstrap + animation loop. |
| `js/config.js` | Installation identity: title, `LANGUAGE`, default model/view. The only JS a deployment edits. |
| `js/params.js` | URL switches read at boot: `?touch=1` turns on the touch-only controls (`IS_TOUCHSCREEN_ONLY`, off by default). |
| `js/state.js` | Single shared state object `S`, constants, shortcut registry (labels as i18n keys). |
| `js/data.js` | Loads/merges catalog + atlases (+ optional caption/search sidecars); builds the instanced image mesh + shader. |
| `js/scene.js` | Renderer/camera/controls, the Cartesian's axis labels, position animation, selection dim, render debug GUI (fog, fade, render scale). |
| `js/camera.js` | Camera flights (`resetView`, `deselect`, `zoomToSelection`, `zoomOutToOverview`, `focusImage`, `refocusSelection`), hi-res texture swap. |
| `js/parallax.js` | Fetches the baked artifacts on first use, resolves a preset to its baked layout, and drives the worker for a custom formula. |
| `js/parallax-layout.js` | The Pure maths of a custom plane: formula parser, projection, standardise/soften, distortion. No DOM, so the worker and `node --test` share it. |
| `js/parallax-relax.js` | Planar overlap relaxation (counting-sort grid over typed arrays) — the only relaxation the browser runs. |
| `js/parallax-layout.worker.js` | Runs a custom formula's projection + relaxation off the main thread, holding the 2 MB of image rows itself. |
| `js/selection-highlight.js` | Ring shader for the trail highlight: a soft world-unit glow that writes depth so rings further back are rejected. |
| `js/trail-store.js` | Where trails are stored: load/save/remove one document per trail (`uid`), scoped to its set, steps keyed by filename. The only file that touches localStorage. |
| `js/fps.js` | Frame-rate readout for the render debug panel. |

---

## Data merge (`js/data.js`)

The browser fetches the catalog and atlas metadata in parallel and merges by **filename**. Two optional sidecars are merged when present.
All of them go through `dataPath()` (`js/sets.js`), which prefixes the selected
set, so they live under `sets/<set>/`:

1. `output/landscape_catalog_3d.json` — positions + metadata (source of truth for layout).
2. `atlases/metadata.json` — `gridDim` / `atlasSize` / `tileSize` + per-image
   `atlasIndex` / `uvOffset` / `aspect`.
3. `output/captions.json` (optional) — captions, alt captions, keywords, tags, confidence.
4. `output/search_index.json` (optional) — richer search text/tokens.

`S.catalogData` is the merged array; `S.currentPositions` / `S.targetPositions`
are parallel `THREE.Vector3` arrays used by the animation loop. The Parallax
artifacts are **not** part of this merge and not fetched at boot: `js/parallax.js`
loads them the first time the panel is entered.

### Atlas decoding and upload

The sheets dominate boot, and they are handled in two separate phases so that
neither one blocks the page for seconds:

- **Decode** — each sheet is fetched as a blob and decoded with
  `createImageBitmap(blob, { imageOrientation: 'flipY' })`, which runs on a
  worker. The bitmap is wrapped in a `THREE.Texture` with `flipY = false`,
  because three bakes the flip at decode time for `ImageBitmap` sources and
  skips `UNPACK_FLIP_Y_WEBGL` for them (`loadAtlasTexture` in `js/data.js`). If
  `createImageBitmap` is missing or refuses the file, it falls back to
  `TextureLoader`.
- **Upload** — an 8192² sheet is 256 MiB of RGBA, so `loadCatalog` uploads one
  sheet per frame (`renderer.initTexture` followed by a frame yield) instead of
  leaving all of them to the first render. The loader keeps painting, and the
  overlay spends its first half on decoding and its second on uploading.

---

## Instanced mesh + shader

One `THREE.InstancedMesh` (one quad per image) with a custom `ShaderMaterial`:

- `uTextures[]` — array of atlas textures. Both these and `uHiresTexture` are
  left at the default `NoColorSpace`, so they upload as `RGBA8` and sample as
  raw sRGB bytes. The shader is a plain passthrough with no output re-encode,
  so setting `colorSpace = SRGBColorSpace` on either one makes the GPU
  linearise on sample and visibly crushes the image.
- `uHiresTexture` / `uHiresAspect` — per-focus hi-res texture (from
  `images_original/`) and its aspect ratio.
- `uDimAmount` / per-instance `aDim` — search dimming. While an active search
  result set exists, every image outside it fades toward the pale end of the
  palette (`mix(rgb, vec3(0.88), aDim * uDimAmount)`) — the viewport is light,
  so washing out reads as receding. The set follows the live query
  (`SearchUIController.applyLiveDim` runs on every `input` event, not on the
  debounced result render), so images start fading as soon as a character is
  typed. Focus and deselection set no dim, so the scene sits at full brightness
  whenever no search is running.
- Per-instance attributes: `aUvOffset`, `aAtlasIndex`, `aUseHires`, `aDim`,
  `aTrailOpacity`, `aAspect`.

### Depth cues and ambient motion

The instance shader (`js/data.js`) carries two independent, individually
tunable effects:

- **Fog** — a linear view-depth ramp toward the viewport colour, with the ramp
  auto-fitted to the cloud's *depth distribution* (not its radius) so it
  survives projection-scale changes. Off in 2D and grid, where depth is
  constant. While an image is selected the ramp re-anchors on it (measured from
  the live camera, so it builds during the flight in and follows a dolly) and
  the amount is multiplied by `S.focusFogScale`, so everything behind the
  selected photo recedes.
- **Proximity fade** — opacity ramps to zero inside a distance band, so a photo
  dissolves instead of being clipped through as the camera flies into it.
  Discarded below 1% alpha so a faded quad cannot still write depth.
- **Trail dim** — `vTrailOpacity` (from the per-instance `aTrailOpacity`) is
  `1` everywhere, except that `updateTrailDim()` drops every image outside the
  active, selected or previewed trail to `TRAIL_DIM_OPACITY`. Expanded catalogue
  mode keeps the union of all trail members visible. It multiplies the final
  alpha, so it composes with the two fades above instead of fighting them.

Because the fade needs alpha, the image material is `transparent: true`; the
trail rings consequently draw with `renderOrder = 1`, after the images.

The halo drawn around the images of the emphasized trail — the selected one
included — takes its colour from the `--accent` token (`accentColor()` in
`js/trails.js`), so `css/theme.css` restyles it along with the rest of the UI.
A focused image outside a trail carries no ring: the camera flies to it and the
caption card opens instead.

### Render debug panel

The live render knobs are exposed through lil-gui in `js/scene.js`: render
scale, the fog ramp (amount, on-selection multiplier, focus reach), the
proximity-fade band and the zoom (wheel speed, zoom-in distance). The panel also
carries the fps readout (`js/fps.js`).

It is a tuning surface, not part of the normal workflow, so it starts `hidden`
and `⇧D` is its only reveal; its `✕` closes it again. The GUI is created with
`container: '#debug-panel-body'` so it lives inside a real panel instead of
lil-gui's `autoPlace` `position: fixed` overlay in the top-right of the
viewport, which used to sit on top of the rest of the UI permanently.

Rendering is **direct**: `animate()` calls `S.renderer.render(scene, camera)`
on the default framebuffer — there is no `EffectComposer` and no
post-processing, so the renderer keeps `antialias: true` and MSAA resolves the
quad edges. SSAO used to live in a composer pass and was removed: against
camera-facing billboards that seldom occlude one another it was 40 depth taps
per pixel shading almost nothing, plus a full-resolution depth texture per
ping-pong target.

### Aspect-ratio handling

Most images are not square, and centre-cropping destroys useful pixels. So
`pack.py` **letterboxes** into its square atlas tile and records the source
`aspect`; the vertex shader then does the inverse:

- The quad is contain-fitted — `fit = vec2(min(1, aAspect), min(1, 1/aAspect))`
  scales the billboard offset, so a 2:1 image is a 2:1 quad.
- UVs map to only the used sub-rect of the tile, inset by one atlas texel
  (`gridDim / atlasSize`). The inset matters: the letterbox edge is a hard black
  boundary and JPEG rings across it.

The black padding is therefore never rasterised, which is why the atlases stay
**JPEG** — an alpha channel would multiply the ~20 MB/sheet cost for no visible
benefit.

Because quads are no longer uniform, `buildInstancedMesh()` also writes
`S.quadHalf` (a `Float32Array(count * 2)` of half-extents). `pickInstance()`
(`js/scene.js`) and the selection rings (`js/trails.js`) read it so the hit box
and the borders match what is actually drawn — otherwise a wide panorama would
absorb clicks across the whole square box it barely occupies.

---

## Layout targets, camera and zoom

`updatePositions()` eases current→target each frame; `recalculateTargets()`
rebuilds targets from the active model (`clip`/`dino`/`parallax`) and view mode
(`2d`/`grid`/`3d`). The app opens on the **3D**
landscape with the semantic (`clip`) model. The first layout is snapped, not
eased (`snapToLayout`), so the opening frame is already settled. Parallax is a
plane and only has a 2D view: entering it forces the map, hides the 3D switch,
and reads its targets from `S.parallaxPositions`, a flat `(n × 2)` array the
panel writes. A preset's array is a slice of the baked `parallax_2d.bin`, so
switching presets costs nothing; a custom formula arrives from the worker in
~150 ms.

The zoom range is derived from that framing rather than fixed. `fitDefaultCamera()`
sets `controls.maxDistance` to the fitted distance times `ZOOM_OUT_MARGIN`
(1.3), so the wheel stops just past the point where the whole layout already
fits instead of dollying through empty space; the grid derives its own limit
from `gridFitDistance()`. Zoom-in stops at `ZOOM_IN_DISTANCE` (1.6 world units,
roughly half a quad height) so a picture can overflow the frame, and the near
plane follows the radius — `updateClipPlanes()`, called from the frame loop,
keeps `near = clamp(distance × 0.02, 0.05, 10)` so depth precision at the
overview is not spent on a near plane close enough for the deepest zoom. The
proximity-fade band (`S.fadeFrom` / `S.fadeTo`, 0.3 / 1.1) has to stay below
`ZOOM_IN_DISTANCE`, or the picture being leant into dissolves.

---

## Installation seams

A deployment — another archive, another institution — is expected to change its
identity in exactly two files:

- `js/config.js`: `<title>`, `LANGUAGE` and which model / view the viewer opens
  on. `js/state.js` seeds `S.viewMode` / `S.activeModel` from it, and
  `applyInstallationConfig()` (`js/ui.js`, called first thing in `js/main.js`)
  applies the language: `<html lang>`, the title and every `data-i18n*` in the
  markup. Wording lives in `js/i18n.js`, not here.
- `css/theme.css`: overrides of the `:root` design tokens only (`--accent`,
  `--scene-bg`, `--radius`, fonts), loaded after `style.css`. It ships empty.
  The shipped values are flat: `--radius` is `0` and the `--shadow-*` tokens are
  `none`, so a panel's edge is its hairline; the chrome is monochrome
  (`--accent` is ink) with `#a3a3a3` secondary text and `#d6d6d6` rules.

Everything else is shared on purpose: an installation only edits these two
files, so upstream changes merge without fighting the branding.

---

## Conventions & gotchas

- **Three.js r185 is ES-module only.** No global `THREE`; every file that uses
  it does `import * as THREE from 'three'`, and `OrbitControls` comes from
  `three/addons/controls/OrbitControls.js`. The import map lives in
  `index.html` (`three@0.185.0` on jsdelivr).
- **One storage seam.** Nothing but `js/trail-store.js` touches localStorage;
  trails reach every other module through it.
- **Color space:** sRGB textures must set `texture.colorSpace =
  THREE.SRGBColorSpace` (the old `texture.encoding` is gone). Renderer output
  defaults to sRGB.
- **Module boundaries are the exports.** A function that only its own file
  calls is not exported — the `import` statements are then the whole dependency
  graph, and a reader can tell a module's surface from its `export` lines. Watch
  for this when a helper's last outside caller disappears.
