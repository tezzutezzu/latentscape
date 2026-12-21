// URL switches, read once at boot.
//
// `?touch=1` says "this machine has a touch screen and no keyboard": the
// on-screen arrow pad and the on-screen keyboard in the search exist only for
// that case, and both are switched on by this one flag. Without it (or with
// `?touch=0`) the viewer is the plain desktop one, with the arrow keys and
// shortcuts as the only way to move. It is a URL switch rather than a value in
// js/config.js because it describes the hardware the page runs on, not the
// deployment's identity; a kiosk opens its start URL with it.
//
// `?embed=1` says the viewer runs inside another page: no
// idle reset, and it takes orders over postMessage (js/embed.js).
//
// `?set=<slug>` picks which archive under `sets/` is loaded (js/sets.js). It is
// a URL switch because it describes which corpus is on screen, not the
// installation's identity: one deployment can ship several archives and link
// to each of them.
const params = (() => {
  try {
    return new URLSearchParams(window.location.search);
  } catch {
    return new URLSearchParams();
  }
})();

export { params };

function isOn(name) {
  return ['1', 'true', 'on', 'yes'].includes((params.get(name) ?? '').toLowerCase());
}

export const IS_TOUCHSCREEN_ONLY = isOn('touch');

export const IS_EMBEDDED = isOn('embed');
