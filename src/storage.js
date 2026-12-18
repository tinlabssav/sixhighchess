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

/** Level ids of the computer opponent (the same list as BOT_LEVEL_IDS in src/bot.js, which test/bot.test.js checks). */
const OPPONENT_LEVELS = ['beginner', 'easy', 'medium', 'hard'];

/**
 * The New game window's opponent choice (milestone 8), cleaned from saved settings: opponent 'person' | 'computer',
 * botLevel (default 'easy'), botColor 'random' | 'r' | 'w' (the person's colour against the computer).
 */
export function opponentSettings(stored) {
  const s = stored && typeof stored === 'object' ? stored : {};
  return {
    opponent: s.opponent === 'computer' ? 'computer' : 'person',
    botLevel: OPPONENT_LEVELS.includes(s.botLevel) ? s.botLevel : 'easy',
    botColor: ['random', 'r', 'w'].includes(s.botColor) ? s.botColor : 'random',
  };
}

/**
 * Version of the saved settings object (its `settingsVersion` field; missing means 1). upgradeSettings() brings older
 * objects up to date once, and the page saves the result.
 *   2: the Up arrow key selects fewer disks (Down more) for everyone (`arrowUpMore: false`), and `nameSeen` is set for a
 *      name that was typed in Settings (not a generated guest name), so the first-visit name window does not ask again.
 */
export const SETTINGS_VERSION = 2;

/** A copy of the saved settings brought up to SETTINGS_VERSION (null stays null). Pure. */
export function upgradeSettings(stored) {
  if (!stored || typeof stored !== 'object') return null;
  const s = { ...stored };
  const version = Number.isInteger(s.settingsVersion) ? s.settingsVersion : 1;
  if (version < 2) {
    s.arrowUpMore = false;
    if (typeof s.name === 'string' && s.name && !/^Guest\d{4}$/.test(s.name)) s.nameSeen = true;
  }
  s.settingsVersion = Math.max(version, SETTINGS_VERSION);
  return s;
}
