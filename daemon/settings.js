/** The daemon's settings, shared by every page, kept in one small file in the state directory. */
import { BROWSER_CHOICES } from './browser.js';
import { loadStateFile } from './state-file.js';
/** @import { BrowserChoice } from './browser.js' */

const VERSION = 1;

/** @typedef {'off' | 'cockpit' | 'claude'} MemoryStore */
/** @type {readonly MemoryStore[]} */
const MEMORY_STORES = Object.freeze(['off', 'cockpit', 'claude']);

/**
 * @typedef {{ idleCompaction: boolean, decisionReview: boolean, improvementHints: boolean, adhd: boolean, plans: boolean, memory: MemoryStore, browser: BrowserChoice, setupDone: boolean, remote: boolean, phoneUnlockMinutes: number, riskNotice: boolean, thinkingLevel: string | null, model: ModelPick | null, pullHosts: PullHost[], mirrorModel: MirrorPick | null, agents: boolean, workerMemoryWrites: boolean, harnessInstructions: Record<string, boolean>, harnessMayLead: Record<string, boolean>, maxChildrenPerParent: number, maxLiveWorkers: number, agentHopCap: number, approvalTimeoutMinutes: number }} DaemonSettings
 */

/** A Git host other than GitHub whose pull request links show as such: `pattern` is a link with `{n}` for the number. @typedef {{ name: string, pattern: string }} PullHost */

/** @param {unknown} h @returns {h is PullHost} */
const isPullHost = (h) =>
  typeof h === 'object' && h !== null &&
  'name' in h && typeof h.name === 'string' && h.name.trim().length > 0 && h.name.length <= 40 &&
  'pattern' in h && typeof h.pattern === 'string' && h.pattern.length <= 300 && /^https:\/\/[^\s/]+\S*$/.test(h.pattern) && h.pattern.split('{n}').length === 2;

/** @typedef {{ provider: string, modelId: string }} ModelPick */
/** The model prompts are mirrored to, as omp knows it, with its name for display. @typedef {ModelPick & { name: string }} MirrorPick */

/** @param {unknown} value @returns {boolean} */
const isModelPick = (value) =>
  value !== null &&
  typeof value === 'object' &&
  'provider' in value && typeof value.provider === 'string' && value.provider.length > 0 &&
  'modelId' in value && typeof value.modelId === 'string' && value.modelId.length > 0;

const THINKING_LEVELS = Object.freeze(['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'auto']);

/** @type {Readonly<DaemonSettings>} */
const DEFAULT_SETTINGS = Object.freeze({
  idleCompaction: true, decisionReview: false, improvementHints: true, adhd: false, plans: true,
  memory: /** @type {MemoryStore} */ ('off'), browser: 'isolated', setupDone: false, remote: false,
  phoneUnlockMinutes: 0, riskNotice: false, thinkingLevel: null, model: null, pullHosts: [], mirrorModel: null,
  agents: false, workerMemoryWrites: false, harnessInstructions: Object.freeze({}), harnessMayLead: Object.freeze({}),
  maxChildrenPerParent: 3, maxLiveWorkers: 6, agentHopCap: 8, approvalTimeoutMinutes: 5,
});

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
  model: (value) => value === null || isModelPick(value),
  pullHosts: (value) => Array.isArray(value) && value.length <= 20 && value.every(isPullHost),
  mirrorModel: (value) => value === null || (isModelPick(value) && typeof (/** @type {any} */ (value)).name === 'string'),
  agents: (value) => typeof value === 'boolean',
  workerMemoryWrites: (value) => typeof value === 'boolean',
  harnessInstructions: (value) =>
    value !== null && typeof value === 'object' && !Array.isArray(value) &&
    Object.entries(value).every(([k, v]) => typeof k === 'string' && k.length > 0 && typeof v === 'boolean'),
  harnessMayLead: (value) =>
    value !== null && typeof value === 'object' && !Array.isArray(value) &&
    Object.entries(value).every(([k, v]) => typeof k === 'string' && k.length > 0 && typeof v === 'boolean'),
  maxChildrenPerParent: (value) => Number.isInteger(value) && /** @type {number} */ (value) >= 1 && /** @type {number} */ (value) <= 50,
  maxLiveWorkers: (value) => Number.isInteger(value) && /** @type {number} */ (value) >= 1 && /** @type {number} */ (value) <= 100,
  agentHopCap: (value) => Number.isInteger(value) && /** @type {number} */ (value) >= 1 && /** @type {number} */ (value) <= 50,
  approvalTimeoutMinutes: (value) => Number.isInteger(value) && /** @type {number} */ (value) >= 1 && /** @type {number} */ (value) <= 60,
});

/** @param {any} value @returns {value is Partial<DaemonSettings>} */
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
    read: (data) => {
      const saved = { ...data?.settings };
      // Kept by Cockpit while a new conversation could start mirrored; dropped so those files still load.
      delete saved.mirrorNewConversations;
      return data?.version === VERSION && data.settings && isSettingsPatch(saved) ? { ...DEFAULT_SETTINGS, ...saved } : null;
    },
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
