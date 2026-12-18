// Saved settings: the new key turrifex.settings.v1 and the one-time move from the old sixmaking.settings.v1.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readStoredSettings, writeStoredSettings, SETTINGS_KEY } from '../src/storage.js';

const OLD_KEY = 'sixmaking.settings.v1';

function fakeStorage(initial = {}) {
  const data = new Map(Object.entries(initial));
  return {
    data,
    getItem: (k) => (data.has(k) ? data.get(k) : null),
    setItem: (k, v) => data.set(k, String(v)),
    removeItem: (k) => data.delete(k),
  };
}

test('the new key is turrifex.settings.v1', () => {
  assert.equal(SETTINGS_KEY, 'turrifex.settings.v1');
});

test('settings under the new key are read', () => {
  const st = fakeStorage({ [SETTINGS_KEY]: '{"mode":"sixth"}' });
  assert.deepEqual(readStoredSettings(st), { mode: 'sixth' });
});

test('old settings are moved to the new key once and the old key is removed', () => {
  const st = fakeStorage({ [OLD_KEY]: '{"language":"hu","size":4}' });
  assert.deepEqual(readStoredSettings(st), { language: 'hu', size: 4 });
  assert.equal(st.getItem(SETTINGS_KEY), '{"language":"hu","size":4}');
  assert.equal(st.getItem(OLD_KEY), null);
  assert.deepEqual(readStoredSettings(st), { language: 'hu', size: 4 });
});

test('the new key wins over the old one, which is then left alone', () => {
  const st = fakeStorage({ [SETTINGS_KEY]: '{"size":5}', [OLD_KEY]: '{"size":4}' });
  assert.deepEqual(readStoredSettings(st), { size: 5 });
  assert.equal(st.getItem(OLD_KEY), '{"size":4}');
});

test('nothing stored, broken JSON or no storage gives null', () => {
  assert.equal(readStoredSettings(fakeStorage()), null);
  assert.equal(readStoredSettings(fakeStorage({ [SETTINGS_KEY]: '{oops' })), null);
  const broken = fakeStorage({ [OLD_KEY]: 'not json' });
  assert.equal(readStoredSettings(broken), null);
  assert.equal(broken.getItem(OLD_KEY), 'not json'); // unreadable old data is not deleted
  assert.equal(readStoredSettings(null), null);
  const throwing = { getItem() { throw new Error('blocked'); } };
  assert.equal(readStoredSettings(throwing), null);
});

test('writeStoredSettings saves under the new key and reports failure', () => {
  const st = fakeStorage();
  assert.equal(writeStoredSettings(st, { size: 4 }), true);
  assert.equal(st.getItem(SETTINGS_KEY), '{"size":4}');
  assert.equal(st.getItem(OLD_KEY), null);
  assert.equal(writeStoredSettings(null, {}), false);
});

test('the player name (milestone 5) is saved with the other settings under the same key', () => {
  const st = fakeStorage({ [SETTINGS_KEY]: JSON.stringify({ language: 'hu', size: 4 }) });
  const s = readStoredSettings(st); // settings saved before names: no name yet, everything else kept
  assert.equal(s.name, undefined);
  assert.equal(writeStoredSettings(st, { ...s, name: 'Bálint' }), true);
  assert.deepEqual(readStoredSettings(st), { language: 'hu', size: 4, name: 'Bálint' });
  assert.deepEqual([...st.data.keys()], [SETTINGS_KEY]);
});

test('settings version 2: Up selects fewer disks for everyone, once; a typed name counts as confirmed', async () => {
  const { upgradeSettings, SETTINGS_VERSION } = await import('../src/storage.js');
  assert.equal(SETTINGS_VERSION, 2);
  assert.equal(upgradeSettings(null), null);
  // version 1 (no settingsVersion): the arrow choice is reset to the new default
  assert.deepEqual(upgradeSettings({ arrowUpMore: true, size: 4 }), { arrowUpMore: false, size: 4, settingsVersion: 2 });
  assert.equal(upgradeSettings({ name: 'Bálint' }).nameSeen, true);
  assert.equal(upgradeSettings({ name: 'Guest4821' }).nameSeen, undefined); // a generated guest name was never confirmed
  // already version 2: a choice made since is kept
  assert.deepEqual(upgradeSettings({ arrowUpMore: true, settingsVersion: 2 }), { arrowUpMore: true, settingsVersion: 2 });
  const input = { arrowUpMore: true };
  upgradeSettings(input);
  assert.deepEqual(input, { arrowUpMore: true }); // pure: the stored object is not changed
});
