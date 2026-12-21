// Which archive the viewer shows.
//
// An archive ("set") is one folder under `sets/` holding `images/`,
// `images_original/`, `output/` and `atlases/` — the four directories the
// pipeline writes. Nothing is fetched from the repository root any more, so
// this module is the only place that knows a set's data lives under a prefix:
// every request goes through `dataPath()`.
//
// `?set=<slug>` picks the archive; without it the installation's default
// (`DEFAULT_SET` in config.js) is used. The slug is validated before it reaches
// a URL, and the pattern is the one backend/sets.py enforces on disk, so a
// hand-typed value can only ever name a set that could exist.
import { DEFAULT_SET } from './config.js';
import { params } from './params.js';

const NAME = /^[a-z0-9][a-z0-9-]*$/;

const requested = params.get('set');

if (requested && !NAME.test(requested)) {
  console.warn(`Ignoring invalid ?set=${requested}; using "${DEFAULT_SET}"`);
}

export const SET = requested && NAME.test(requested) ? requested : DEFAULT_SET;

/** A path inside the current set, relative to the page. */
export function dataPath(path) {
  return `./sets/${SET}/${path}`;
}
