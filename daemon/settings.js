/**
 * The daemon's settings: what the daemon does, so every page sees and changes the same ones (a
 * page's own look is kept per browser: src/ui/settings.js). They are picked in Setup and the
 * Config menu, or remembered from what the user does (`thinkingLevel`, `model`), and kept in one small file
 * in the state directory.
 *
 * `<file>` (state-file.js): `{ version: 1, settings: { [key]: value } }`; a key it lacks has
 * its default.
 */
import { BROWSER_CHOICES } from './browser.js';
import { loadStateFile } from './state-file.js';
/** @import { BrowserChoice } from './browser.js' */

const VERSION = 1;

/**
 * Where agents keep what they learn about each project (memory/project-memory.js): `cockpit`, a
 * folder of the daemon's own; `claude`, Claude Code's, shared live with it; `off`, nowhere.
 * @typedef {'off' | 'cockpit' | 'claude'} MemoryStore
 */
/** @type {readonly MemoryStore[]} */
const MEMORY_STORES = Object.freeze(['off', 'cockpit', 'claude']);

/**
 * `idleCompaction`: compact long conversations left idle (idle-compaction.js); `decisionReview`:
 * after every turn, list the decisions the agent took without its user (decisions.js);
 * `improvementHints`: once a day, suggest improvements fitted to how the user works, on a new
 * conversation's welcome card (improvements.js); `adhd`:
 * agents shape their replies for a reader with ADHD (adhd.js); `plans`: agents keep a plan for a
 * large task, with the `plan` tool (plans.js); `memory`: where agents keep their memory of each
 * project (`MemoryStore`), `cockpit` only from a new install's first run (`loadSettings`), so an
 * existing install's agents load nothing new until its user picks a store; `browser`: which browser agents
 * drive (browser.js); `setupDone`: the user has been through Setup, so an empty screen no longer
 * opens it; `remote`: Phone access, the daemon also serving the owner's tailnet devices (remote.js);
 * `phoneUnlockMinutes`: how long the phone's passkey, once asked, lets the phone send without asking
 * again (phone-lock.js; 0: it asks before every send); `riskNotice`: the top bar says when a
 * threshold in RISKS.md is crossed, for who develops Cockpit (risks.js); `thinkingLevel` and
 * `model`: the effort and model last picked in an Agent window, for new conversations only.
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

/** The longest the phone's passkey may unlock sending for: a day. */
const MAX_PHONE_UNLOCK_MINUTES = 24 * 60;

/** Whether each setting may take a value. @type {Readonly<Record<keyof DaemonSettings, (value: unknown) => boolean>>} */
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
 * Whether `value` sets some of the settings: known keys only, each with a value it may take.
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
 * Loads the settings kept in `file` (the defaults if it does not exist yet). On a new install's
 * first run (`firstRun`: no daemon ran here before, and no file) agents keep memory in Cockpit's
 * own store, and that is kept: anywhere else memory stays off until its user picks a store.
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
    /** Changes the settings `patch` names. @param {Partial<DaemonSettings>} patch */
    set: (patch) => settings.set({ ...settings.get(), ...patch }),
    /** Hears every change, with all the settings. */
    subscribe: settings.subscribe,
  };
}

/** @typedef {Awaited<ReturnType<typeof loadSettings>>} SettingsStore */
