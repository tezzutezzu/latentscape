# UI & Interaction

Everything the user sees and clicks lives in HTML overlays above the full-window
canvas, plus the keyboard/touch wiring that drives them. The rendering pipeline
behind them is in [`docs/FRONTEND.md`](FRONTEND.md).

## Modules

| Path | Responsibility |
|---|---|
| `css/style.css` | All shared UI styles. |
| `css/menu.css` | Settings card and its mode select. |
| `css/trails-panel.css` | Trails overlay and metadata-card transitions. |
| `css/theme.css` | Installation theme: overrides the `:root` design tokens, loaded after `style.css`. |
| `js/i18n.js` | The dictionaries (`en`, `it`), `t()` with plurals, and the static-markup pass (`data-i18n*`). |
| `js/ui.js` | Keyboard/click wiring, view controls (3D switch + Chronology), the always-visible settings card, render debug panel, Parallax panel controller. |
| `js/menu.js` | The settings card: the view selector and the 3D/2D segmented switch. |
| `js/grid.js` | Grid view: chronological contact-sheet layout (`layoutGrid`), precomputed decade index + rail, and wheel scrolling, with the camera pinned frontal. |
| `js/search.js` | `SearchEngine` (inverted index) + `SearchUIController` (spotlight). |
| `js/virtual-keyboard.js` | On-screen text deck for the `?touch=1` installation. |
| `js/arrow-pad.js` | On-screen arrow pad, gated by the same `?touch=1` switch. |
| `js/overview.js` | Overview button: shown while an image is selected (never in Chronology), pulls back to the whole archive in the current viewing direction (`zoomOutToOverview` in `js/camera.js`). |
| `js/trails.js` | Trails: state, panel, cubic Bézier curves drawn as thick `Line2` strokes + the trail rings. |
| `js/trail-store.js` | Trail persistence: `load`/`save`/`remove` one document per trail (`uid`, scoped to its set, steps keyed by filename). The only file that touches localStorage. |
| `js/toast.js` | Transient status messages. |
| `js/idle.js` | Idle auto-rotate: 10s countdown, stops on input, resets to the default view of the current layout. Grid mode is exempt — reading a contact sheet is idle by definition. |
| `tests/test_i18n.py` | Asserts the two dictionaries share one key set and that no copy is stray or unused. |

---

## UI layout

Everything the user can click lives in HTML overlays above the canvas — no
`autoPlace`/`position: fixed` widgets and no popovers that need dismissing.

### Boot

`#loading` (`css/style.css`) is the whole boot screen: nine black rectangles at
a 4:3 ratio, scattered at varied sizes on a 60 px stage. Each one flies in from
outside the stage — its offset points away from the centre, far enough that it
starts clear of every edge — and settles into place in turn, then holds and
fades out while the next cycle begins. It is indeterminate on purpose: the
atlas sheets are decoded off-thread and uploaded one per frame (`js/data.js`),
so the honest thing to show is "not ready yet", not a figure that would sit
frozen at 100% for seconds. The arrangement is hand-placed and deterministic,
and every tile and offset is sized in units of the stage, so the stage size
alone scales the mark; under `prefers-reduced-motion: reduce` the tiles skip the
motion and sit in place at full opacity. The tiles are `aria-hidden`; a visually
hidden `loader.loading` label carries the status for screen readers.

`<body class="is-loading">` keeps every other element invisible until the first
layout is on screen and the panels are wired; `js/main.js` takes the class off at
the end of boot. A failed load leaves it on, with the error rendered inside
`#loading` (replacing the tiles), so a broken catalog never shows dead chrome.

### Settings card

`#ui-panel` (`css/menu.css`): pinned to the left edge and
permanently visible — there is no gear button, no `U` shortcut and no `hidden`
class to toggle. The card is the reference menu
(`js/menu.js`) alone: a small grey `Vista` caption over a 20px value with the
view selector (`Semantic` = CLIP, `Formal` = DINOv2, `Color`, `Chronology`
= the contact sheet) on the left and the **3D / 2D segmented switch** to its
right, bottom-aligned with the value, whose thumb slides between segments (in `Chronology`, which is neither,
the switch is hidden and the card shrinks back to the width of the selector
alone). The card shares its top edge (`--panel-top`, 16px) and height
(`--panel-h`, 74px) with the trails column at rest. The select is a single list
that unfolds in place (chevron → dot)
rather than a native dropdown. Both visible controls drive the original hidden
`#model-select` and `#toggle-3d` by writing them and firing `change`, so
`js/ui.js` and the keyboard shortcuts stay the single source of truth; the
Parallax editor expands underneath when that mode is open. It hugs its content
but shrinks and scrolls internally rather than overflowing the viewport.
The list ends with `Cartesiana`: picking it opens the axis editor underneath the
card, and picking any other entry leaves it.

### Commands

`#image-count-help-panel` (bottom-right): the search command (lens
plus its `Cerca` caption) and the help `?` chip, both ink chips on the corner the
settings card and the trails column leave free.

### Trails panel

`#trails-panel` (`css/trails-panel.css`): a 200px overlay at
the upper-right of the full-window canvas. Catalogue mode collapses to a bare
title; expanding it unfolds the column down to just above the command bar and
the trail cards scroll inside it. Opening a card
switches to the tall vertical image sequence. Its header carries back on the
collapse chevron's line and the trail's own name below it — dotted-underlined,
because the name opens the trail's edit mode — closed by an ink rule. The edit
form replaces the name in place and holds two fields, the name and a
300-character description, with explicit Save and Cancel (Enter saves from the
name, Cmd/Ctrl+Enter from the description, Escape cancels); the description is
only on screen while the form is open. The images are square crops joined by a
line in the trail's colour. Every trail is editable — there is no completed
state — so
opening one makes it the open trail. Hover/focus previews highlight a trail,
steps can be removed or reordered, and back leaves the trail intact. Discarding
it is the only destructive command and confirms inline. Trail colours are
assigned internally; there is no colour picker or resume-note field. The column
carries no command of its own: both `#add-to-trail-btn` and `#new-trail-btn`
are scene overlays under the selected picture, in one slot and one weight —
add while a trail is open, new trail while none is. They appear with
`#info-panel`: the card's reveal delay, flight and zoom-out rules are theirs
too, so a click on the map does not flash a command before the reading.

---

## Localization

One switch, one dictionary. `LANGUAGE` (`js/config.js`) picks the language;
`js/i18n.js` owns every string the interface shows, in two blocks with the same
keys.

- **English is the source language.** `index.html` and the module literals are
  written in it and carry `data-i18n`, `data-i18n-title`,
  `data-i18n-aria-label` and `data-i18n-placeholder`; `applyStaticTranslations()`
  rewrites them at boot. A page whose JS never runs is still readable, and the
  markup doubles as the fallback.
- **`applyInstallationConfig()` runs first** in `js/main.js`, so the loading
  overlay and the panels are already in the right language when they appear —
  no flash of English.
- **Plurals are the dictionary's job.** `t('trails.cardCount', { count })`
  reads `trails.cardCount_one` / `_other`, chosen by `Intl.PluralRules(LANG)`;
  numbers are formatted with `Intl.NumberFormat(LANG)`. Callers never branch on
  the language.
- **A missing key degrades, loudly.** It falls back to English, then to the key
  itself, and warns once per key. `tests/test_i18n.py` makes that path rare: it
  diffs the two key sets, checks placeholders are never invented, and fails on a
  `t('…')` or `data-i18n` that no dictionary defines (and on a key nobody uses).
- **`?lang=en` overrides the flag** for review, so both languages can be checked
  against one running page. Changing the language otherwise takes a reload.

Not translated, on purpose: catalog content (titles, captions and keywords come
from the archive), the hidden render debug panel, `console.*`, and the errors
that name a build command for an operator to re-run.

---

## Selection and the info card

**Info card** (`#info-panel`): prepared by `focusImage`, a compact card in the
reference's *cartiglio* treatment — ink ground, white type, one white hairline
rule under the heading, square corners, no shadow — and `--info-w` wide by
`min(400px, 33vh)` tall, scrolling its content. Which blocks it holds is the
set's decision: `js/info-fields.js` reads `sets/<set>/config.json` and renders
the heading followed by the fields that set lists, dropping the empty ones. A
set without the file gets every curated block. `layoutInfoPanel()`
(`js/camera.js`) anchors it just right of
the selected image and re-runs every frame, so it follows the picture through
flights, orbits and zooms; it never flips to the picture's left, and is clamped
inside the canvas before the trails overlay (a picture too wide for that band
is covered by the card rather than the card moving). The
selection flight balances the pair (`shiftForInfoCard`), so the picture and its
card read as one composition centred on the window. The card transitions in
100ms after the camera arrives, transitions out immediately when another image
is selected, and dismisses when the selected image shrinks below 94% of its
largest observed screen height. It holds the heading — the object's name, or
the filename when the archive gives none — then the blocks the set asks for, in
the set's order: the curated ones are author, date (a year filed as a keyword
is a date, not a tag), the archive's own IPTC/XMP caption when present
otherwise the generated one, archive tags, the generated caption and zero-shot
tag chips, credit, place, copyright and the digitisation date; a set may also
name any IPTC/XMP/EXIF path (or a catalog field such as `filename`) with a
label of its own. See [the set config](API_SPEC.md#setsconfigjson). Below
1100px CSS turns the card
into a bottom sheet; `layoutInfoPanel` drops its inline placement. `js/ui.js`
skips the raycast for clicks inside it, and `✕` plus `ESC` leave a selection.

Leaving a picture steps back instead of going home: `deselect()` in
`js/camera.js` keeps the current target and view angle and pulls the camera to
`DESELECT_PULLBACK` times its distance, so the picture stays put with its
neighbours around it. In Chronology that reveals the surrounding cells rather
than jumping to the top of the sheet. With nothing selected, both keys fall
through to `resetView()` — the whole-cloud framing — so a second `ESC` is the
way home.

Switching the view keeps the selected picture: `setViewMode()` and `setModel()`
call `refocusSelection()` and only fall back to `resetView()` when nothing is
selected. That covers the 3D switch and a projection change, i.e. both controls
that move every image. A layout change moves every instance, so the flight is a
*following* one (`startFlight(..., follow)`): each frame the aim point is the
image's live position and only the eye's offset from it is interpolated, which
pins the picture on screen while the angle and distance animate. It also keeps
tracking past its nominal duration until `S.layoutSettled`, so the picture
cannot drift out from under a camera that has already stopped.

**Chronology is the exception.** Entering the sheet always resets to its home
framing and drops the selection: a contact sheet is read as a whole, so diving
straight into whichever cell happened to be selected in the map defeats it. The
same reset happens coming back out, since there is no selection left to follow.

The theme is flat ink on paper: `--scene-bg` is white and every surface is
square — `--radius` and the `--shadow-*` tokens are `0`/`none`, so panels are
separated by their `--border` hairline alone, never by a radius, a shadow or a
blur. `--accent` is ink, which is what the scene's trail ring draws with.

---

## Debug panel

`#debug-panel`: the only hidden panel. `⇧D` **is** the toggle
(no button anywhere in the UI) and its `✕` closes it. It sits on the right,
since the settings card owns the left. What it controls is documented in
[`docs/FRONTEND.md`](FRONTEND.md#render-debug-panel).

---

## Idle behaviour

`js/idle.js`: auto-rotate is switched on as soon as the
catalog is loaded (the loading overlay covers the frames before that). Any
pointer, wheel or key input stops it and restarts a 10s countdown (`pointerup`
included, so a long drag that trips the countdown does not resume drifting under
the user's hand); when that expires the app snaps back to the default 3D view —
`resetView()`, or `setViewMode('3d')` when it is currently in 2D — and starts (grid is left alone: it is a reading surface, not an orbit)
drifting again. Pointer *movement* deliberately does not count as input —
hovering is not interacting.

---

## Runtime flows

**Initial load:** `data.js` fetches & merges the four assets → builds the
instanced mesh → `initSearch` → `initTrails` → `setupUI` → animation loop.

**Search (spotlight):** `⌘K`/`Ctrl+K` opens a non-blocking modal (no backdrop
blur; scene stays interactive). Results come from the in-memory inverted
index. `Esc`, the ✕ in the top bar and the magnifier all close it. The top bar
carries the title on the left, the drag grip in the middle and that ✕ on the
right; dragging anywhere on the bar except the ✕ moves the box. There is no
footer: no keyboard-hint strip.
All result images are highlighted in the scene (via `S.highlightSet` → dim
everything else). The highlight set follows the live query on every `input`
event — including the 1-character suggestion phase, where no result list exists
yet — instead of waiting for the 200 ms debounce; `search()` caches per query
string, so the debounced pass reuses the very same match set. A query that
matches nothing dims nothing.

**On-screen keyboard (this installation):** no physical keyboard here, so
`IS_TOUCHSCREEN_ONLY` (the `?touch=1` URL switch, `js/params.js`; off by
default) puts a text deck
(`js/virtual-keyboard.js`) inside `#spotlight-box`: digits, QWERTY, `⌫`, space
and `↵`, no arrows. `js/search.js` sets `has-keyboard` on the box, and the CSS
keys off it to hide the results list (the matches are read in the dimmed scene)
and the `⌘K` badge. The magnifier becomes a **toggle** — together with the ✕ in
the top bar it is the way to close the search without `ESC`. Keys act on
`pointerdown` with `preventDefault()` so the search field keeps focus, and text
is inserted through `value` + an `input` event so the debounce/dimming pipeline
is reused as-is.
The same flag gates the on-screen arrow pad (`js/arrow-pad.js`): with it off the
pad is hidden and its handlers are never wired.

**Selection & view reset:** clicking an image flies to it and fills the info
card (caption, tag chips). Clicking empty space does **nothing** — it used
to fly the camera home, which made it impossible to click-drag your bearings
around a selection. `Esc` (or the ✕ on the info card) is the reset.

**Overview button:** `#overview-btn` (`js/overview.js`, styles in
`css/style.css`) sits in the arrow pad's corner, inked like the command chips,
and appears only while an image is selected — never in Chronology, which is
already an overview. It flies the camera back to the distance of the home
framing while keeping the direction you are looking from and the selected
picture at the centre (`zoomOutToOverview` in `js/camera.js`), then drops the
selection. Like the pad it steps aside when the pad is on screen, and it rises
above the info card when that card is a bottom sheet.

**Views:** the toolbar's **3D switch** moves between the projected 2D map (off)
and the 3D landscape (on). **Chronology** is an entry in the mode dropdown: it
opens the chronological contact sheet (`js/grid.js`) and hides the switch, since
a sheet has no depth to toggle; picking a model brings back the map view (2D or
3D) that was up before. `G` cycles 2D → Chronology → 3D. In the grid, cells are
ordered by the era the archive gives each picture and a decade rail hangs under
the settings card on the left edge: a white panel holding a continuous scrollbar
for the sheet, with
one label per decade placed where that decade actually sits (`layoutGrid()`
precomputes the positions). It can be dragged or clicked like any scrollbar, a
click on a label flies to that era, and labels that would collide — too few
images between two eras — are dropped. The renderer fills the window, so the
sheet is not framed against the window: `gridFitDistance()` fits it inside the
band the rail and the trails column leave free, and the first row starts below
the settings card. Picking a cell zooms in to the picture.

**Models:** the dropdown offers `Semantic` (CLIP, semantic similarity),
`Formal` (DINOv2, visual similarity), `Color`, `Chronology` and last
**Cartesiana**, which opens the projection editor. There is no keyboard shortcut
for it, and leaving it returns to the model that was showing.

**Cartesiana:** the map is a plane of two formula axes and is always 2D. Instead
of drawing axes through the origin, each axis is **named at its ends** with the
words that define it (`portrait` right and `landscape` left, `bright` up and
`dark` down); an axis with no "away" word is named at one end only. The labels
are DOM elements pinned to world points past the ends of the cloud
(`js/scene.js`), so they follow a pan and a zoom, and they take the colour of the
panel's own `X` / `Y` chips. The panel holds the preset, the distortion figure
and the two axis rows — no title, no axes switch.

**Panning:** `⇧` + drag pans in every view (OrbitControls maps the modified
left button to PAN). In the two flat views the unmodified left button pans too,
because there is nothing to orbit.

**Parallax:** the panel edits **two** axes (X and Y) and the viewer draws their
plane in 2D — entering Parallax forces the map and takes the 3D switch off the
card. A preset resolves to a layout baked with the artifacts (instant); a custom
formula is projected and relaxed in a worker, then `ui.js` stores the positions
in `S.parallaxPositions` and `recalculateTargets()` animates. Artifacts load on
first entry, never at boot. No server involved; see
[Parallax artifacts](API_SPEC.md#parallax-artifacts-static-no-endpoint).

**Trails:** `N` starts an empty trail (as does `＋ New Trail`), `A` adds the
current image, `T` expands/collapses the catalogue overlay. `#trails-panel`
never resizes the full-window canvas. Its header is only the title while
collapsed; expanding reveals the cards. Opening a card switches to the detail view: a vertical, scrollable
sequence of square, cover-cropped images, each focusable, removable and
reorderable. A new trail opens **empty** — the current selection is not added
for you — and the empty sequence says how to grow it. Neither command is a
panel command. The selected picture carries exactly one, floated under it and
placed every frame by `js/trails.js`, clear of the column: `#add-to-trail-btn`
while a trail is open (and disappears once that image is a member), and
`#new-trail-btn` while none is, so a new trail can be started from the map
alone. Both belong to the metadata card's moment: they are shown only while
`#info-panel` carries `.is-visible`, so the reveal delay, the flight and the
zoom-out dismissal apply to them unchanged. Drag a thumbnail (or
its number chip) while the trail is open, or press `Alt+Up` / `Alt+Down`. The cursor closes into `grabbing` on press; moving
lifts a copy of the step onto the pointer and leaves an empty dashed slot in
the column where it will land. A drag that moved swallows the click that
follows, so reordering never also flies to the image.

Route curves are drawn while a trail is being viewed or edited, and while the
trails catalogue is expanded — the open cards are the trail context, and
hovering or focusing one brings its curve forward while the others fade.
Folding the column removes the saved paths from the cloud. Hover/focus previews
dim around one trail; the expanded catalogue otherwise highlights the union of
all trail members. The trail detail supports renaming
and an inline discard confirmation. Back returns to the catalogue and keeps the
trail; discarding deletes it. An image can appear only once in a trail;
duplicate additions are refused with a toast. Each trail is handed a colour
from the internal palette when it is created and keeps it for life — line,
halo and panel rule — so it is the same ink while it is being built and every
time it is reopened; there is no user-facing picker, and the panel has no
resume-note label.

Trails persist through `js/trail-store.js`: one document per trail, keyed by
filename, together with its name and description, and carrying a `uid` that
outlives catalog rebuilds. A document also names the
archive it was built in, so a set only ever shows its own trails — the same
filename can name a different picture in another set. The active, selected and
previewed trail are session state and are not restored, so a reload opens on the
full, undimmed cloud with the catalogue collapsed.

Trails are local to the browser. There is no account and no remote collection:
a set only ever shows the trails this browser made for it.

**Idle:** any pointer/wheel/key input stops auto-rotate and restarts the 10s
countdown. When it expires the app returns to the default framing of the
current layout (`resetView`) and, in 3D, starts drifting again
(`js/idle.js` + the `initIdleAutoRotate` wiring in `js/main.js`).

---

## Conventions & gotchas

- **One focus rule, one meaning.** `emphasizedTrailIndex()` (`js/state.js`)
  resolves active, selected and transiently previewed trails for the halo and
  for what gets dimmed. Colour is not part of that rule: a trail owns its
  colour from creation, so it never changes when another trail is created,
  deleted or focused. Expanded catalogue mode is separate: `trailsOverview` dims around
  the union of all trail members rather than implying one selected trail.
- **No hardcoded UI copy.** Every label, toast, title and `aria-label` goes
  through `t('area.key')`, and static markup carries `data-i18n*`; see
  [Localization](#localization).
