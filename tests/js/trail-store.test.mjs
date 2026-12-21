// js/trail-store.js is the only thing between a trail and storage, so the
// payload handling it owns — identity, archive, order, legacy records — is
// checked here instead of through the browser.
import test from 'node:test';
import assert from 'node:assert/strict';

import { createLocalTrailStore } from '../../js/trail-store.js';

const KEY = 'landscape-trails-v1';
const DEFAULT_SET = { set: 'default' };
const OTHER_SET = { set: 'other' };

function fakeStorage(initial) {
  const data = new Map();
  if (initial !== undefined) data.set(KEY, initial);
  return {
    getItem: key => (data.has(key) ? data.get(key) : null),
    setItem: (key, value) => { data.set(key, String(value)); },
    stored: () => JSON.parse(data.get(KEY) || 'null'),
  };
}

// The shape the localStorage-only build wrote: no `uid`, no archive.
const legacyTrail = (name, filenames) => ({ name, description: '', color: 1119911, filenames });

test('a payload written before uids existed comes back with a stable one', () => {
  const storage = fakeStorage(JSON.stringify({
    trailCounter: 2,
    trails: [legacyTrail('One', ['a.jpg', 'b.jpg'])],
  }));

  const first = createLocalTrailStore(storage).load(DEFAULT_SET);
  assert.equal(first.trails.length, 1);
  const { uid } = first.trails[0];
  assert.equal(typeof uid, 'string');
  assert.ok(uid.length > 0);
  // Assigned once and written back: a uid that changed per session would be a
  // different trail on every reload.
  assert.equal(storage.stored().trails[0].uid, uid);
  assert.equal(createLocalTrailStore(storage).load(DEFAULT_SET).trails[0].uid, uid);
  assert.deepEqual(first.trails[0].filenames, ['a.jpg', 'b.jpg']);
  // ...and it now belongs to the archive that opened it.
  assert.equal(storage.stored().trails[0].set, 'default');
});

test('legacy records are claimed by the first archive that loads them, once', () => {
  const storage = fakeStorage(JSON.stringify({
    trailCounter: 3,
    trails: [legacyTrail('One', ['a.jpg'])],
  }));

  createLocalTrailStore(storage).load(DEFAULT_SET);

  assert.equal(createLocalTrailStore(storage).load(OTHER_SET).trails.length, 0);
  // The single counter followed its trails, so the next archive starts at 1.
  assert.equal(createLocalTrailStore(storage).load(OTHER_SET).counter, 0);
});

test('a trail belongs to one archive, even when the filename exists in both', () => {
  const storage = fakeStorage();
  const store = createLocalTrailStore(storage);
  store.save({ uid: 'm', set: 'default', name: 'Default', description: '', color: 1, filenames: ['shared.jpg'] });
  store.save({ uid: 's', set: 'other', name: 'Other', description: '', color: 2, filenames: ['shared.jpg'] });

  const reopened = createLocalTrailStore(storage);
  assert.deepEqual(reopened.load(DEFAULT_SET).trails.map(trail => trail.uid), ['m']);
  assert.deepEqual(reopened.load(OTHER_SET).trails.map(trail => trail.uid), ['s']);
  assert.deepEqual(reopened.load().trails.map(trail => trail.uid), ['m', 's']);
});

test('save replaces one record and leaves the rest alone', () => {
  const storage = fakeStorage();
  const store = createLocalTrailStore(storage);
  store.save({ uid: 'a', set: 'default', name: 'One', description: '', color: 1, filenames: ['a.jpg'] });
  store.save({ uid: 'b', set: 'default', name: 'Two', description: '', color: 2, filenames: ['b.jpg'] });

  store.save({ uid: 'b', set: 'default', name: 'Two, renamed', description: '', color: 2, filenames: ['b.jpg'] });
  const after = createLocalTrailStore(storage).load(DEFAULT_SET);

  assert.deepEqual(after.trails.map(trail => trail.name), ['One', 'Two, renamed']);
  assert.deepEqual(after.trails.map(trail => trail.uid), ['a', 'b']);
});

test('remove drops only the named trail', () => {
  const storage = fakeStorage();
  const store = createLocalTrailStore(storage);
  store.save({ uid: 'a', set: 'default', name: 'One', description: '', color: 1, filenames: ['a.jpg'] });
  store.save({ uid: 'b', set: 'default', name: 'Two', description: '', color: 2, filenames: ['b.jpg'] });

  store.remove('a');

  assert.deepEqual(createLocalTrailStore(storage).load(DEFAULT_SET).trails.map(trail => trail.uid), ['b']);
});

test('the counter never goes backwards, even when every trail is deleted', () => {
  const storage = fakeStorage(JSON.stringify({
    trailCounter: 3,
    trails: [legacyTrail('Three', ['a.jpg'])],
  }));
  const store = createLocalTrailStore(storage);
  store.remove(store.load(DEFAULT_SET).trails[0].uid);

  // Deleting must not let the next trail be named with a number already used.
  assert.equal(createLocalTrailStore(storage).load(DEFAULT_SET).counter, 3);
});

test('the counter is per archive and ignores a stale write', () => {
  const storage = fakeStorage();
  const store = createLocalTrailStore(storage);

  store.setCounter('default', 7);
  store.setCounter('default', 5);

  assert.equal(createLocalTrailStore(storage).load(DEFAULT_SET).counter, 7);
  assert.equal(createLocalTrailStore(storage).load(OTHER_SET).counter, 0);
});

test('a corrupt payload reads as empty and can be written over', () => {
  const storage = fakeStorage('{not json');
  const store = createLocalTrailStore(storage);

  assert.deepEqual(store.load(DEFAULT_SET), { counter: 0, trails: [] });
  store.save({ uid: 'x', set: 'default', name: 'Fresh', description: '', color: 1, filenames: ['a.jpg'] });
  assert.equal(storage.stored().trails[0].name, 'Fresh');
});

test('no storage at all is a working, silent store', () => {
  const store = createLocalTrailStore(null);
  assert.deepEqual(store.load(DEFAULT_SET), { counter: 0, trails: [] });
  store.save({ uid: 'x', set: 'default', name: 'Fresh', description: '', color: 1, filenames: [] });
  assert.equal(store.load(DEFAULT_SET).trails.length, 1);
});

test('a deleted trail leaves a local tombstone', () => {
  const store = createLocalTrailStore(fakeStorage());
  store.save({ uid: 'a', set: 'default', name: 'One', description: '', color: 1, filenames: ['a.jpg'] });
  store.remove('a');

  assert.deepEqual(store.load(DEFAULT_SET).trails, []);
  const [tombstone] = store.dump();
  assert.equal(tombstone.uid, 'a');
  assert.ok(tombstone.deletedAt > 0);
  assert.equal(tombstone.updatedAt, tombstone.deletedAt);
});

test('save stamps the edit time and keeps the creation time', () => {
  const store = createLocalTrailStore(fakeStorage());
  store.save({ uid: 'a', set: 'default', name: 'One', description: '', color: 1, filenames: [], createdAt: 111 });
  const [first] = store.dump();

  store.save({ uid: 'a', set: 'default', name: 'Renamed', description: '', color: 1, filenames: [] });
  const [second] = store.dump();

  assert.equal(first.createdAt, 111);
  assert.ok(first.updatedAt > 0);
  assert.equal(second.createdAt, 111);
  assert.ok(second.updatedAt >= first.updatedAt);
});

