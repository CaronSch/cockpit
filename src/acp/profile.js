/**
 * Harness capabilities and ACP profile bases (`agy`, `generic`), shared by daemon and browser.
 */

/**
 * Features a conversation may support, listed on `SessionMeta.capabilities` and inferred from its
 * profile while asleep. The window shows what a session can do, and the server refuses the rest.
 * @typedef {'queue' | 'steer' | 'rewind' | 'fork' | 'btw' | 'shell' | 'models' | 'thinking' | 'compaction' | 'todo' | 'cost' | 'forms'} Capability
 */

/**
 * Base for an ACP harness profile: `agy` carries Antigravity's quirks and provider; `generic`
 * speaks plain ACP with none of them.
 * @typedef {'agy' | 'generic'} AcpBase
 */

/**
 * Harness-specific quirks driven by an ACP profile's base.
 * @typedef {{
 *   toolNameField: boolean,
 *   toolArgsField: boolean,
 *   messageId: boolean,
 *   instructionChannel: 'agy-meta' | null,
 * }} AcpQuirks
 */

/** What a lead's policy lets it do unasked: `ask` (none), `read` (read/search), `yolo` (file + shell). @typedef {'ask' | 'read' | 'yolo'} FreedomPolicy */
/** What a verified ACP mode lets an agent do unasked. @typedef {'ask' | 'read' | 'edit' | 'yolo'} ModeFreedom */

/**
 * How an ACP transcript reducer reads messages for a profile: its base (for quirks) and the
 * provider name it attaches to models (null when unknown).
 * @typedef {{ base: AcpBase, provider: string | null }} AcpProfileHint
 */

/** All capabilities omp offers. @type {readonly Capability[]} */
export const OMP_CAPABILITIES = Object.freeze([
  'queue',
  'steer',
  'rewind',
  'fork',
  'btw',
  'shell',
  'models',
  'thinking',
  'compaction',
  'todo',
  'cost',
  'forms',
]);

/** Default capabilities an ACP profile starts with before `initialize` narrows them. @type {readonly Capability[]} */
export const ACP_BASE_CAPABILITIES = Object.freeze(['queue', 'shell', 'btw', 'models', 'thinking', 'todo']);

/** @type {Readonly<Record<AcpBase, AcpQuirks>>} */
const QUIRKS = Object.freeze({
  agy: Object.freeze({
    toolNameField: true,
    toolArgsField: true,
    messageId: true,
    instructionChannel: /** @type {const} */ ('agy-meta'),
  }),
  generic: Object.freeze({
    toolNameField: false,
    toolArgsField: false,
    messageId: false,
    instructionChannel: null,
  }),
});

/**
 * Modes whose meaning a live probe has verified, by profile base. Unknown or unverified modes are
 * omitted: `agy` 1.5.32's `default` defers to local permission settings and ran edits/shell unasked
 * in live probing, so no `agy` mode is verified asking-only.
 * @type {Readonly<Record<AcpBase, Readonly<Record<string, ModeFreedom>>>>}
 */
const VERIFIED_MODES = Object.freeze({
  agy: Object.freeze({}),
  generic: Object.freeze({}),
});

/** Verified modes for ACP profile base `base`. @param {AcpBase} base @returns {Readonly<Record<string, ModeFreedom>>} */
export const verifiedModesFor = (base) => VERIFIED_MODES[base] ?? VERIFIED_MODES.generic;

/** First verified asking-only mode id in `modes`, or null if the profile has none. @param {Readonly<Record<string, ModeFreedom>>} modes @returns {string | null} */
export function askingModeOf(modes) {
  for (const [id, level] of Object.entries(modes)) if (level === 'ask') return id;
  return null;
}

/** Whether a parent with `policy` may answer an ACP permission request of `kind`. @param {FreedomPolicy} policy @param {unknown} kind */
export function policyAllowsKind(policy, kind) {
  if (policy === 'yolo') return kind === 'read' || kind === 'search' || kind === 'edit' || kind === 'execute';
  if (policy === 'read') return kind === 'read' || kind === 'search';
  return false;
}

/** Whether a worker mode of verified level `modeLevel` stays within lead `policy`. @param {ModeFreedom} modeLevel @param {FreedomPolicy} policy */
export function modeWithinPolicy(modeLevel, policy) {
  if (policy === 'yolo') return true;
  if (policy === 'read') return modeLevel === 'ask' || modeLevel === 'read';
  return modeLevel === 'ask';
}

/** Lead freedom policy implied by an ACP mode id, from `verifiedModes` (unknown/unverified → `ask`). @param {string | null} modeId @param {Readonly<Record<string, ModeFreedom>>} verifiedModes @returns {FreedomPolicy} */
export function policyFromMode(modeId, verifiedModes) {
  const level = modeId ? verifiedModes[modeId] : undefined;
  if (level === 'yolo') return 'yolo';
  if (level === 'read' || level === 'edit') return 'read';
  return 'ask';
}

/** Quirks and channels for ACP profile base `base`. @param {AcpBase} base @returns {AcpQuirks} */
export const quirksFor = (base) => QUIRKS[base] ?? QUIRKS.generic;

/** Default ACP profile hint for a harness id and optional base/provider. @param {string} harness @param {AcpBase | null} [base] @param {string | null} [provider] @returns {AcpProfileHint} */
export function acpHint(harness, base = null, provider = null) {
  const resolvedBase = base === 'agy' || base === 'generic' ? base : harness === 'agy' ? 'agy' : 'generic';
  const resolvedProvider = provider ?? (resolvedBase === 'agy' ? 'google' : harness || null);
  return { base: resolvedBase, provider: resolvedProvider };
}

/**
 * Narrows a profile's capabilities from what ACP `initialize` and `session/new` / `session/resume`
 * actually report: never adds capabilities outside `baseCaps`, only removes ones the harness says
 * it does not offer. Model and thinking pickers need config options of those categories: an
 * agent that sends none has neither.
 * @param {readonly Capability[]} baseCaps
 * @param {Record<string, any> | null} [initResult]
 * @param {Record<string, any> | null} [sessionResult]
 * @returns {Capability[]}
 */
export function narrowCapabilities(baseCaps, initResult = null, sessionResult = null) {
  const caps = new Set(baseCaps);
  const agentCaps = initResult?.agentCapabilities;
  if (agentCaps && typeof agentCaps === 'object') {
    for (const cap of [...caps]) {
      if (agentCaps[cap] === false) caps.delete(cap);
    }
    if (agentCaps.plan === false) caps.delete('todo');
  }
  if (sessionResult) {
    const options = Array.isArray(sessionResult.configOptions) ? sessionResult.configOptions : [];
    const categories = new Set(options.map((/** @type {any} */ o) => o?.category).filter((/** @type {unknown} */ c) => typeof c === 'string'));
    if (!categories.has('model')) caps.delete('models');
    if (!categories.has('thought_level')) caps.delete('thinking');
  }
  return [...caps];
}
