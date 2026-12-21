// Where trails are persisted, in this browser only.
//
// The panel and the 3D scene never touch storage directly: they hand a trail to
// this module and read trails back from it, so the engine behind those calls is
// a detail of this file. Today that engine is localStorage.
//
// A trail is a document with a stable `uid` because nothing else survives a
// rebuild: image ids are catalog indices, renumbered every time the pipeline
// runs. Steps are therefore stored by filename, which the pipeline never
// rewrites.
//
// A trail also belongs to exactly one archive. The same filename can name
// different pictures in two sets, so a record carries its `set` and is only
// ever read back for that set: without it, a trail built in one archive
// reappears truncated in another and the next edit there writes the truncation
// home.
//
// The payload keeps the shape (`landscape-trails-v1`: a trail array plus the
// number the next trail is named with) with `uid` and `set` added per trail and
// that counter split per set. A build without this module still reads the
// trails; it numbers new ones from 1 and ignores their archive.

const STORAGE_KEY = 'landscape-trails-v1';
// A tombstone only has to outlive the moment an older tab could still write the
// trail back. After that it is dead weight in the payload.
const TOMBSTONE_TTL_MS = 30 * 24 * 60 * 60 * 1000;

/**
 * @typedef {Object} TrailRecord
 * @property {string} uid          Stable identity, assigned once.
 * @property {string} set          The archive the trail belongs to.
 * @property {string} name
 * @property {string} description  '' when the visitor left none.
 * @property {number} [color]      Kept for the trail's life; absent in old payloads.
 * @property {string[]} filenames  Steps in order, by filename.
 * @property {number} [createdAt]  ms; orders a merged collection.
 * @property {number} [updatedAt]  ms; decides which copy wins a conflict.
 * @property {number} [deletedAt]  ms; a deletion is a record, not a hole.
 */

/** A fresh identity for a trail. */
export function newTrailUid() {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  const bytes = new Uint8Array(16);
  if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
    crypto.getRandomValues(bytes);
  } else {
    // Only for a browser without WebCrypto at all: identity, not secrecy.
    for (let i = 0; i < bytes.length; i++) bytes[i] = Math.floor(Math.random() * 256);
  }
  return Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('');
}

function normalize(raw) {
  return {
    uid: typeof raw?.uid === 'string' && raw.uid ? raw.uid : newTrailUid(),
    set: typeof raw?.set === 'string' && raw.set ? raw.set : undefined,
    name: typeof raw?.name === 'string' ? raw.name : '',
    description: typeof raw?.description === 'string' ? raw.description : '',
    // A trail saved before colours existed has none: the caller picks one and
    // writes it back, so this must not invent a value here.
    ...(Number.isFinite(raw?.color) ? { color: raw.color } : {}),
    ...(Number.isFinite(raw?.createdAt) ? { createdAt: raw.createdAt } : {}),
    ...(Number.isFinite(raw?.updatedAt) ? { updatedAt: raw.updatedAt } : {}),
    ...(Number.isFinite(raw?.deletedAt) ? { deletedAt: raw.deletedAt } : {}),
    filenames: Array.isArray(raw?.filenames)
      ? raw.filenames.filter(filename => typeof filename === 'string' && filename)
      : [],
  };
}

// Reading `localStorage` throws outright in a browser that blocks it (private
// mode, third-party context), so it is resolved once, defensively.
function browserStorage() {
  try {
    return typeof localStorage !== 'undefined' ? localStorage : null;
  } catch {
    return null;
  }
}

/**
 * A trail store backed by `storage` (localStorage by default).
 *
 * Exported as a factory so the behaviour can be exercised without a browser;
 * `trailStore` below is the instance the app uses.
 */
export function createLocalTrailStore(storage = browserStorage()) {
  // Insertion order is the order the visitor built the trails in, which is also
  // the order the catalogue lists them in; a Map gives upsert-by-uid and that
  // order in the same structure. It holds every set: a trail is found by uid,
  // and only `load` filters by archive.
  const records = new Map();
  // The number the next trail is named with, per set: a visitor starting in a
  // fresh archive expects "Trail 1", not a number carried over from another.
  const counters = new Map();
  // The single counter of the pre-set payload, claimed by the first set that
  // loads (see `claimLegacy`).
  let legacyCounter = 0;
  let loaded = false;

  function read() {
    if (!storage) return null;
    try {
      const parsed = JSON.parse(storage.getItem(STORAGE_KEY) || 'null');
      return parsed && typeof parsed === 'object' ? parsed : null;
    } catch {
      return null;
    }
  }

  function write() {
    if (!storage) return;
    const trailCounters = {};
    for (const [set, value] of counters) trailCounters[set] = value;
    try {
      storage.setItem(STORAGE_KEY, JSON.stringify({
        trailCounters,
        trails: [...records.values()],
      }));
    } catch (err) {
      console.warn('Could not persist trails:', err);
    }
  }

  function ensureLoaded() {
    if (loaded) return;
    loaded = true;
    const payload = read();
    if (!payload) return;

    legacyCounter = Number.isFinite(payload.trailCounter) ? payload.trailCounter : 0;
    for (const [set, value] of Object.entries(payload.trailCounters || {})) {
      if (Number.isFinite(value)) counters.set(set, value);
    }

    let migrated = false;
    const stored = Array.isArray(payload.trails) ? payload.trails : [];
    for (const raw of stored) {
      const record = normalize(raw);
      // Two records can only share a uid if the payload was written by
      // something else: keep both rather than silently merging them.
      while (records.has(record.uid)) {
        record.uid = newTrailUid();
        migrated = true;
      }
      if (record.uid !== raw?.uid) migrated = true;
      records.set(record.uid, record);
    }

    // Drop tombstones no older tab can still need.
    const staleBefore = Date.now() - TOMBSTONE_TTL_MS;
    for (const [uid, record] of records) {
      if (record.deletedAt && record.deletedAt < staleBefore) {
        records.delete(uid);
        migrated = true;
      }
    }

    // Identity is assigned once and written back at once: a uid that changed
    // between sessions would be a different trail on every reload.
    if (migrated) write();
  }

  // Trails written before records knew their archive, and the one counter that
  // numbered them, go to the first set that opens them. They could only have
  // been matched against whatever catalog was on screen at the time, so no
  // better claim exists — and until now the first set to load would have shown
  // them anyway.
  function claimLegacy(set) {
    let changed = false;
    for (const record of records.values()) {
      if (record.set !== undefined) continue;
      record.set = set;
      changed = true;
    }
    if (legacyCounter > 0) {
      counters.set(set, Math.max(counters.get(set) ?? 0, legacyCounter));
      legacyCounter = 0;
      changed = true;
    }
    if (changed) write();
  }

  function counterFor(set) {
    const stored = (set && counters.get(set)) ?? legacyCounter;
    const count = set
      ? [...records.values()].filter(record => record.set === set && !record.deletedAt).length
      : records.size;
    // Never below the number of trails that exist, whatever the payload said.
    return Math.max(stored, count);
  }

  return {
    /**
     * The trails of one archive, oldest first, plus the number to name its next
     * one. Without `set` every record is returned, which is what tooling and
     * the tests want; the app always names its set.
     */
    load({ set } = {}) {
      ensureLoaded();
      if (set) claimLegacy(set);
      return {
        counter: counterFor(set),
        trails: [...records.values()]
          .filter(record => !record.deletedAt && (!set || record.set === set))
          .map(record => ({ ...record, filenames: [...record.filenames] })),
      };
    },

    /** Insert or replace one trail; the others are left exactly as they are. */
    save(record) {
      ensureLoaded();
      if (!record || typeof record.uid !== 'string' || !record.uid) return;
      if (!record.set) {
        // A record with no archive could never be loaded back.
        console.warn('Refusing to store a trail with no set:', record);
        return;
      }
      const existing = records.get(record.uid);
      const now = Date.now();
      // Stamped here rather than by the caller: `updatedAt` is what decides
      // which side of a concurrent edit wins when two copies are reconciled.
      const stored = normalize({
        ...record,
        createdAt: record.createdAt ?? existing?.createdAt ?? now,
        updatedAt: now,
      });
      records.set(record.uid, stored);
      write();
    },

    remove(uid) {
      ensureLoaded();
      const record = records.get(uid);
      if (!record) return;
      // A tombstone, not a hole: an older tab holding the trail must be able
      // to learn that it was deleted, which a missing node cannot say.
      const now = Date.now();
      const tombstone = { ...record, updatedAt: now, deletedAt: now };
      records.set(uid, tombstone);
      write();
    },

    /** Every record, tombstones included. Useful for debugging and tests. */
    dump() {
      ensureLoaded();
      return [...records.values()].map(record => ({
        ...record,
        filenames: [...record.filenames],
      }));
    },

    /**
     * Persist the number the next trail of `set` is named with. It is
     * device-local state (it labels new trails), not part of any document.
     */
    setCounter(set, value) {
      ensureLoaded();
      if (!set || !Number.isFinite(value)) return;
      if (value <= (counters.get(set) ?? 0)) return;
      counters.set(set, value);
      write();
    },
  };
}

export const trailStore = createLocalTrailStore();
