// Installation configuration.
//
// This is the one file a deployment is expected to edit for its own identity:
// title, language and which mode the viewer opens on. Everything else under js/
// is shared, and css/theme.css carries the colours and typography.

// The touch-only controls are not configured here: they describe the hardware,
// not the deployment's identity, so they are the `?touch=1` URL switch
// (js/params.js).

// Language of the interface: 'it' | 'en'. Every string the UI shows lives in
// js/i18n.js; this is only the choice. A value that is not supported falls back to
// 'en' (with a console warning), and `?lang=` on the URL overrides it for review
// without editing this file. Changing it takes a reload.
export const LANGUAGE = 'en';

// Which archive under `sets/` this installation opens on (`?set=` overrides it
// for one visit). A set is one folder holding `images/`, `images_original/`,
// `output/` and `atlases/` — see js/sets.js and backend/sets.py.
export const DEFAULT_SET = 'default';

export const INSTALLATION = {
  // Browser tab / document title.
  title: 'Latentscape',

  // Which mode the viewer opens on.
  defaultModel: 'clip', // 'clip' (semantic) | 'dino' (visual) | 'color'
  defaultView: '3d', // '2d' | '3d'
};
