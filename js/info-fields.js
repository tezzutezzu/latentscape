// What the metadata card says, and in which order.
//
// The card is one heading (the object's name) plus the blocks a set asks for.
// An archive declares them in `sets/<set>/config.json`:
//
//   { "info": { "fields": [
//       { "field": "creator" },
//       { "field": "date", "label": "Datazione" },
//       { "field": "caption", "type": "prose" },
//       { "source": "exif.Make", "label": "Fotocamera" }
//   ] } }
//
// `field` names a curated block — it knows how to read IPTC/XMP and the
// caption index, and its label is translated. `source` reads one path out of
// the image's metadata (or out of the catalog entry, for `filename` and the
// like) and needs a label of its own: that is the set's content, not interface
// copy, so it is never translated. A set with no config, or with no `fields`,
// gets every curated block — an archive never loses its card by omission.
import { t } from './i18n.js';
import { S } from './state.js';
import { authoredKeywords, splitEraKeywords } from './data.js';

// First value that is actually there. IPTC and XMP overlap, and either can be
// absent, so every field is read as "this carrier, else that one".
export function first(...values) {
  return values.find(v => v !== undefined && v !== null && v !== '');
}

const iptcOf = (metadata) => (metadata && metadata.iptc) || {};
const xmpOf = (metadata) => (metadata && metadata.xmp) || {};

// The card's heading: what the object is called, or the filename when the
// archive gives it no name at all.
export function authoredTitle(metadata) {
  return first(
    iptcOf(metadata).object_name,
    xmpOf(metadata).title,
    iptcOf(metadata).headline,
    xmpOf(metadata).headline,
  ) || '';
}

// The description at the top of the info card: the archive's own text when it
// has one. An optional caption sidecar can fill the same slot, and the curated
// `caption` block prefers it only when the archive says nothing.
function authoredDescription(metadata) {
  return iptcOf(metadata).caption
    || xmpOf(metadata).description
    || xmpOf(metadata).caption
    || '';
}

// When the picture was digitised. `DateCreated` is when the scan was made, not
// when the picture was taken.
function scanDate(metadata) {
  return first(iptcOf(metadata).date_created, xmpOf(metadata).date_created);
}

// IPTC writes dates as YYYYMMDD; XMP uses ISO. Normalise to ISO, and pass
// anything unrecognised through untouched rather than mangling it.
function formatIptcDate(value) {
  if (typeof value !== 'string') return value;
  const compact = /^(\d{4})(\d{2})(\d{2})$/.exec(value.trim());
  return compact ? `${compact[1]}-${compact[2]}-${compact[3]}` : value;
}

/**
 * The curated blocks, keyed by the id a set writes in its config.
 *
 * Each one answers `build(metadata, data)`, returning the value to show, and
 * `label(metadata)` for the heading over it. `prose` marks the long-form ones
 * (the card gives them a different measure). Derivations live here rather than
 * in the renderer so a block means the same thing wherever it is asked for.
 */
export const CURATED_FIELDS = {
  creator: {
    label: () => t('info.creator'),
    build: (metadata) => first(iptcOf(metadata).creator, xmpOf(metadata).creator),
  },
  date: {
    // In a scanned archive a bare year is filed as a keyword, but it is the
    // date of the picture, not a keyword.
    label: () => t('info.date'),
    build: (metadata) => splitEraKeywords(authoredKeywords(metadata)).years.join(', '),
  },
  digitised: {
    // Said plainly only when the date really is the scan's: a 2026 scan date
    // must not read as the date of a 1940 photograph.
    label: (metadata) => (
      scanDate(metadata) && scanDate(metadata) === first(iptcOf(metadata).digital_creation_date)
        ? t('info.digitised')
        : t('info.date')
    ),
    build: (metadata) => formatIptcDate(scanDate(metadata)),
  },
  caption: {
    label: () => t('info.caption'),
    build: (metadata, data) => authoredDescription(metadata) || data.caption || '',
    prose: true,
  },
  keywords: {
    label: () => t('info.keywords'),
    build: (metadata) => splitEraKeywords(authoredKeywords(metadata)).keywords,
  },
  aiCaption: {
    // When an optional caption sidecar repeats the archive's own text, this
    // block stays hidden.
    label: () => t('info.aiCaption'),
    build: (metadata, data) => (
      data.caption && data.caption.trim() !== authoredDescription(metadata).trim()
        ? data.caption
        : ''
    ),
  },
  tags: {
    label: () => t('info.tags'),
    build: (metadata, data) => data.tags || [],
  },
  credit: {
    label: () => t('info.credit'),
    build: (metadata) => first(iptcOf(metadata).credit, xmpOf(metadata).credit),
  },
  location: {
    label: () => t('info.location'),
    build: (metadata) => [
      first(iptcOf(metadata).city, xmpOf(metadata).city),
      first(iptcOf(metadata).sub_location, xmpOf(metadata).sub_location),
      first(iptcOf(metadata).province, xmpOf(metadata).province),
      first(iptcOf(metadata).country, xmpOf(metadata).country),
    ].filter(Boolean).join(', '),
  },
  copyright: {
    label: () => t('info.copyright'),
    build: (metadata) => first(iptcOf(metadata).copyright, xmpOf(metadata).copyright),
  },
};

/** Every block, in the order the default card reads them. */
export const CURATED_FIELD_IDS = Object.keys(CURATED_FIELDS);

const TYPES = new Set(['text', 'prose', 'chips']);

// A malformed entry is a configuration mistake, not a runtime error: it is
// reported once and skipped, like an unknown `?set=`.
const warned = new Set();
function warnOnce(key, message) {
  if (warned.has(key)) return;
  warned.add(key);
  console.warn(`config.json: ${message}`);
}

/**
 * Read one dotted path out of the image's metadata, falling back to the
 * catalog entry itself — `filename` and `dominantColor.hex` live there, not in
 * the extracted metadata. `metadata.` prefixes are tolerated so a path copied
 * from the catalog dump still resolves.
 */
function readSource(source, metadata, data) {
  const segments = source.replace(/^metadata\./, '').split('.').filter(Boolean);
  for (const root of [metadata, data]) {
    let node = root;
    for (const segment of segments) node = node?.[segment];
    if (node !== undefined && node !== null && node !== '') return node;
  }
  return '';
}

/**
 * One value, shaped the way the renderer wants it: an array for chips,
 * a string for text. Objects are not shown — a GPS dictionary or an EXIF blob
 * is not something to read in a side card — and neither is a boolean flag.
 */
function shape(value, type) {
  if (Array.isArray(value)) {
    const items = value.map(String).map(v => v.trim()).filter(Boolean);
    if (type === 'text' || type === 'prose') return items.join(', ');
    return items;
  }
  if (typeof value === 'number') return String(value);
  if (typeof value !== 'string') return '';
  const text = value.trim();
  if (type === 'chips') return text ? [text] : '';
  return text;
}

// The set's list is read once per boot: the config is fetched before the first
// selection, and a render never re-parses it.
let specsFor = undefined;
let cachedSpecs = null;

function activeSpecs() {
  if (specsFor === S.setConfig && cachedSpecs) return cachedSpecs;
  specsFor = S.setConfig;
  cachedSpecs = buildSpecs(S.setConfig);
  return cachedSpecs;
}

function buildSpecs(config) {
  const declared = config?.info?.fields;
  if (declared === undefined) {
    return CURATED_FIELD_IDS.map(field => ({ field }));
  }
  if (!Array.isArray(declared) || declared.length === 0) {
    warnOnce('fields', '"info.fields" must be a non-empty list; showing every field');
    return CURATED_FIELD_IDS.map(field => ({ field }));
  }

  const specs = [];
  for (const entry of declared) {
    // A bare string is the short form of `{ "field": … }`.
    const spec = typeof entry === 'string' ? { field: entry } : entry;
    if (!spec || typeof spec !== 'object') {
      warnOnce(String(entry), `ignored a field that is not an object: ${JSON.stringify(entry)}`);
      continue;
    }
    const isCurated = typeof spec.field === 'string';
    const isSource = typeof spec.source === 'string';
    if (isCurated === isSource) {
      warnOnce(JSON.stringify(spec), 'a field needs exactly one of "field" or "source"');
      continue;
    }
    if (isCurated && !CURATED_FIELDS[spec.field]) {
      warnOnce(`field:${spec.field}`, `unknown field "${spec.field}" — known: ${CURATED_FIELD_IDS.join(', ')}`);
      continue;
    }
    if (isSource && (typeof spec.label !== 'string' || !spec.label.trim())) {
      warnOnce(`label:${spec.source}`, `"${spec.source}" needs a label`);
      continue;
    }
    if (spec.type !== undefined && !TYPES.has(spec.type)) {
      warnOnce(`type:${JSON.stringify(spec)}`, `unknown type "${spec.type}" — known: text, prose, chips`);
      continue;
    }
    specs.push(spec);
  }
  return specs;
}

/**
 * The card's blocks, in reading order, for one image: the set's fields with
 * their labels and values, empty ones dropped rather than rendered as dashes.
 *
 * @returns {Array<{label: string, value: string|string[], prose: boolean}>}
 */
export function infoFields(metadata, data) {
  const blocks = [];
  for (const spec of activeSpecs()) {
    const curated = spec.field ? CURATED_FIELDS[spec.field] : null;
    const label = spec.label?.trim()
      || (curated ? curated.label(metadata) : spec.source.split('.').pop());
    const raw = curated ? curated.build(metadata, data) : readSource(spec.source, metadata, data);
    const prose = spec.type === 'prose' || (spec.type === undefined && Boolean(curated?.prose));
    const value = shape(raw, spec.type);
    const empty = Array.isArray(value) ? value.length === 0 : value === '';
    if (empty) continue;
    blocks.push({ label, value, prose });
  }
  return blocks;
}
