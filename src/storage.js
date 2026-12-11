// Reading and writing the saved settings. Pure apart from the storage object passed in (localStorage in the browser),
// so it is tested under plain Node with a fake storage.

export const SETTINGS_KEY = 'turrifex.settings.v1';
/** Keys used before the rename to Turrifex. Read once, copied to SETTINGS_KEY, then removed. */
export const LEGACY_SETTINGS_KEYS = ['sixmaking.settings.v1'];

/** Saved settings object, or null if nothing usable is stored. Never throws. */
export function readStoredSettings(storage) {
  const parse = (raw) => {
    try {
      const v = JSON.parse(raw);
      return v && typeof v === 'object' && !Array.isArray(v) ? v : null;
    } catch (e) {
      return null;
    }
  };
  try {
    const current = storage.getItem(SETTINGS_KEY);
    if (current !== null) return parse(current);
    for (const key of LEGACY_SETTINGS_KEYS) {
      const old = parse(storage.getItem(key));
      if (!old) continue;
      storage.setItem(SETTINGS_KEY, JSON.stringify(old));
      storage.removeItem(key);
      return old;
    }
  } catch (e) {
    /* storage unavailable or full */
  }
  return null;
}

/** Saves the settings object; returns false if storage is unavailable. */
export function writeStoredSettings(storage, settings) {
  try {
    storage.setItem(SETTINGS_KEY, JSON.stringify(settings));
    return true;
  } catch (e) {
    return false;
  }
}
