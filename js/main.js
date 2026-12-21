// Bootstrap: wire the modules together, run the animation loop.
import { S } from './state.js';
import {
  setupScene, updatePositions, resizeViewport, updateFog, updateClipPlanes,
  updateAxisLabels,
} from './scene.js';
import { loadCatalog } from './data.js';
import { initSearch } from './search.js';
import { initVirtualKeyboard } from './virtual-keyboard.js';
import { initArrowPad } from './arrow-pad.js';
import { initOverview } from './overview.js';
import { initTrails, updateTrailAndSelection } from './trails.js';
import { setupUI, applyInstallationConfig } from './ui.js';
import {
  focusImage, resetView, snapToDefaultView, layoutInfoPanel, updateInfoPanelVisibility,
} from './camera.js';
import { initIdleAutoRotate } from './idle.js';
import { initViewMenu } from './menu.js';
import { initGridScroll, initDecadeRail, updateDecadeRailActive } from './grid.js';
import { initFpsMeter, tickFps, resetFpsWindow } from './fps.js';
import { IS_EMBEDDED } from './params.js';
import { initEmbed } from './embed.js';

setupScene();
applyInstallationConfig();
initGridScroll();
initDecadeRail();
initViewMenu();
initFpsMeter();
document.addEventListener('visibilitychange', resetFpsWindow);

function animate(now = performance.now()) {
  requestAnimationFrame(animate);
  S.controls.update();
  // The near plane follows the zoom (see updateClipPlanes): it has to be refit
  // after the controls moved the camera, not before.
  updateClipPlanes();
  updatePositions();
  // The selection's fog ramp is anchored on the live camera, so it has to be
  // refitted as the camera flies in and while the user dollies around it.
  // Everything else refits it on layout or view changes instead.
  if (S.selectedInstanceId !== null) updateFog();
  updateTrailAndSelection();
  // The decade rail follows the sheet while it scrolls or a flight lands, so
  // the highlighted era always matches what is in the middle of the view.
  if (S.viewMode === 'grid') updateDecadeRailActive();
  S.renderer.render(S.scene, S.camera);
  // The Cartesian's axis names are pinned to world points and projected through
  // the camera, so they are placed once the frame's matrices are fresh — same
  // reason as the metadata card below.
  updateAxisLabels();
  // The metadata card is anchored to the selected image, so it follows it
  // through flights, orbit and zoom. The camera matrices are fresh only after
  // the render, hence the placement order.
  if (S.selectedInstanceId !== null) {
    layoutInfoPanel();
    updateInfoPanelVisibility();
  }
  tickFps(now);
}
animate();

window.addEventListener('resize', () => {
  resizeViewport();
  layoutInfoPanel(true);
});

async function start() {
  try {
    const loaded = await loadCatalog();
    if (!loaded) return;
    // The scene was built before the catalog existed, so the camera is still
    // at its placeholder distance. Put it on the framing fitted to the actual
    // layout instead of waiting for the first reset.
    snapToDefaultView();
    initSearch(focusImage);
    initVirtualKeyboard();
    initArrowPad();
    initOverview();
    initTrails();
    setupUI();
    // Idle means "stop looking at whatever you were looking at": back to the
    // home framing of the current layout. In 3D the cloud then drifts (idle.js
    // owns that); the flat views simply reset.
    //
    // When embedded in a host page, the host drives the states, so nothing may
    // move or reset on its own.
    if (IS_EMBEDDED) initEmbed();
    else initIdleAutoRotate(() => resetView());

    // Boot is complete: the first layout is on screen and the panels are
    // wired, so the chrome can come out from behind the loader.
    document.body.classList.remove('is-loading');
    document.getElementById('loading').style.display = 'none';
  } catch (err) {
    // loadCatalog already renders the error into #loading, and leaving
    // body.is-loading on keeps the dead chrome off the screen.
  }
}

start();

window.__S__ = S;
