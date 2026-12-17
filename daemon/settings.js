/**
 * The daemon's settings, shared by every page (a page's own look is kept per browser: src/ui/settings.js), kept in one small file in the state directory.
 */
import { BROWSER_CHOICES } from './browser.js';
import { loadStateFile } from './state-file.js';
/** @import { BrowserChoice } from './browser.js' */

const VERSION = 1;

/**
 * Where agents keep project memory.
 * @typedef {'off' | 'cockpit' | 'claude'} MemoryStore
 */
/** @type {readonly MemoryStore[]} */
const MEMORY_STORES = Object.freeze(['off', 'cockpit', 'claude']);

/**
 * @typedef {{ idleCompaction: boolean, decisionReview: boolean, improvementHints: boolean, adhd: boolean, plans: boolean, memory: MemoryStore, browser: BrowserChoice, setupDone: boolean, remote: boolean, phoneUnlockMinutes: number, riskNotice: boolean, thinkingLevel: string | null, model: ModelPick | null }} DaemonSettings
 */

/**
 * The exact model selection omp's `set_model` command takes.
 * @typedef {{ provider: string, modelId: string }} ModelPick
 */

/** The levels omp's `--thinking` takes. */
const THINKING_LEVELS = Object.freeze(['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'auto']);

/** @type {Readonly<DaemonSettings>} */
const DEFAULT_SETTINGS = Object.freeze({ idleCompaction: true, decisionReview: false, improvementHints: true, adhd: false, plans: true, memory: /** @type {MemoryStore} */ ('off'), browser: 'isolated', setupDone: false, remote: false, phoneUnlockMinutes: 0, riskNotice: false, thinkingLevel: null, model: null });

const MAX_PHONE_UNLOCK_MINUTES = 24 * 60;

/** @type {Readonly<Record<keyof DaemonSettings, (value: unknown) => boolean>>} */
const VALID = Object.freeze({
  idleCompaction: (value) => typeof value === 'boolean',
  decisionReview: (value) => typeof value === 'boolean',
  improvementHints: (value) => typeof value === 'boolean',
  adhd: (value) => typeof value === 'boolean',
  plans: (value) => typeof value === 'boolean',
  memory: (value) => MEMORY_STORES.includes(/** @type {MemoryStore} */ (value)),
  browser: (value) => BROWSER_CHOICES.includes(/** @type {BrowserChoice} */ (value)),
  setupDone: (value) => typeof value === 'boolean',
  remote: (value) => typeof value === 'boolean',
  phoneUnlockMinutes: (value) => Number.isInteger(value) && /** @type {number} */ (value) >= 0 && /** @type {number} */ (value) <= MAX_PHONE_UNLOCK_MINUTES,
  riskNotice: (value) => typeof value === 'boolean',
  thinkingLevel: (value) => value === null || THINKING_LEVELS.includes(/** @type {string} */ (value)),
  model: (value) => value === null || (
    typeof value === 'object' &&
    'provider' in value && typeof value.provider === 'string' && value.provider.length > 0 &&
    'modelId' in value && typeof value.modelId === 'string' && value.modelId.length > 0
  ),
});

/**
 * Known keys only, each with a valid value.
 * @param {any} value parsed untrusted JSON @returns {value is Partial<DaemonSettings>}
 */
export function isSettingsPatch(value) {
  return (
    value !== null &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    Object.entries(value).every(([key, set]) => Object.hasOwn(VALID, key) && VALID[/** @type {keyof DaemonSettings} */ (key)](set))
  );
}

/**
 * Only a brand-new install defaults memory to `cockpit`, so existing installs load nothing new until the user picks.
 * @param {{ file: string, firstRun?: boolean }} options
 */
export async function loadSettings({ file, firstRun = false }) {
  const fresh = firstRun && !(await Bun.file(file).exists());
  const settings = await loadStateFile({
    file,
    what: 'a settings file',
    initial: /** @type {DaemonSettings} */ ({ ...DEFAULT_SETTINGS }),
    read: (data) => (data?.version === VERSION && isSettingsPatch(data.settings) ? { ...DEFAULT_SETTINGS, ...data.settings } : null),
    write: (all) => ({ version: VERSION, settings: all }),
  });
  if (fresh) await settings.set({ ...settings.get(), memory: 'cockpit' });
  return {
    all: settings.get,
    /** @param {Partial<DaemonSettings>} patch */
    set: (patch) => settings.set({ ...settings.get(), ...patch }),
    subscribe: settings.subscribe,
  };
}

/** @typedef {Awaited<ReturnType<typeof loadSettings>>} SettingsStore */
