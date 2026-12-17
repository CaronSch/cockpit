/** Per-browser preferences in localStorage; storage may be missing or refuse, so a failed write lasts until reload. */

/** The value kept under `key`, or null. @param {string} key */
export function readPref(key) {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

/** Keeps `value` under `key`; null removes it. @param {string} key @param {string | null} value */
export function writePref(key, value) {
  try {
    if (value === null) localStorage.removeItem(key);
    else localStorage.setItem(key, value);
  } catch {}
}
