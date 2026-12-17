/**
 * Harness capabilities and ACP profile bases (`agy`, `generic`), shared by daemon and browser.
 */

/**
 * Features a conversation may support, listed on `SessionMeta.capabilities` and inferred from its
 * profile while asleep. The window shows what a session can do, and the server refuses the rest.
 * @typedef {'queue' | 'steer' | 'rewind' | 'fork' | 'btw' | 'shell' | 'models' | 'thinking' | 'compaction' | 'todo' | 'cost' | 'forms'} Capability
 */

/**
 * Base for an ACP harness profile: `agy` carries Antigravity's quirks, instruction channel and
 * provider; `generic` speaks plain ACP with none of them.
 * @typedef {'agy' | 'generic'} AcpBase
 */

/**
 * Harness-specific quirks and channels driven by an ACP profile's base.
 * @typedef {{
 *   toolNameField: boolean,
 *   toolArgsField: boolean,
 *   messageId: boolean,
 *   instructionChannel: 'antigravity-system-prompt-append' | null,
 * }} AcpQuirks
 */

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
export const ACP_BASE_CAPABILITIES = Object.freeze(['queue', 'models', 'thinking', 'todo']);

/** @type {Readonly<Record<AcpBase, AcpQuirks>>} */
const QUIRKS = Object.freeze({
  agy: Object.freeze({
    toolNameField: true,
    toolArgsField: true,
    messageId: true,
    instructionChannel: 'antigravity-system-prompt-append',
  }),
  generic: Object.freeze({
    toolNameField: false,
    toolArgsField: false,
    messageId: false,
    instructionChannel: null,
  }),
});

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
 * it does not offer.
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
  if (sessionResult && Array.isArray(sessionResult.configOptions)) {
    const categories = new Set(sessionResult.configOptions.map((/** @type {any} */ o) => o?.category).filter((/** @type {unknown} */ c) => typeof c === 'string'));
    if (!categories.has('model')) caps.delete('models');
    if (!categories.has('thought_level')) caps.delete('thinking');
  }
  return [...caps];
}
