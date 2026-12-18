/**
 * Harness profiles: built-in (`omp`, `agy`) and user-defined ACP profiles in `harnesses.json`.
 *
 * A user profile names an ACP command (an argument array) and a base (`agy` or `generic`), never
 * credentials or shell strings: a profile with base `agy` gets Antigravity's reducer quirks and
 * provider; `generic` speaks plain ACP. Built-in `agy` keeps its own
 * journal directory (`<state>/agy/sessions`); user profiles share `<state>/acp/sessions` with
 * their profile id in each journal's header. A removed profile's conversations stay listed and
 * readable, but cannot wake.
 */
import { statSync } from 'node:fs';
import { homedir } from 'node:os';
import { ACP_BASE_CAPABILITIES, OMP_CAPABILITIES, acpHint, quirksFor, verifiedModesFor } from '../src/acp/profile.js';
import { resolvePath } from './files.js';
import { Refused } from './refused.js';
import { loadStateFile } from './state-file.js';
/** @import { AcpBase, AcpProfileHint, AcpQuirks, Capability, ModeFreedom } from '../src/acp/profile.js' */

const VERSION = 1;
const PROFILE_ID = /^[a-z0-9][a-z0-9._-]{0,39}$/;
const BUILTIN_IDS = new Set(['omp', 'agy']);
const MAX_NAME = 60;

/** Why a harness profile change was refused, as an HTTP status. */
export class HarnessRefused extends Refused {}

/**
 * One user-defined ACP harness profile as stored in `<state>/harnesses.json`.
 * @typedef {{ id: string, name: string, command: string[], base: AcpBase }} UserHarnessProfile
 */

/**
 * A harness as exposed to the UI over the wire (`/api/harnesses`, `hello`, `harnesses` event).
 * @typedef {{
 *   id: string,
 *   name: string,
 *   builtin: boolean,
 *   kind: 'omp' | 'acp',
 *   base: AcpBase | null,
 *   provider: string | null,
 *   command: string[],
 *   installed: boolean,
 *   capabilities: readonly Capability[],
 *   instructionChannel: 'agy-meta' | null,
 * }} HarnessInfo
 */

/**
 * Everything `acp-session.js` needs to launch and run one ACP profile.
 * @typedef {{
 *   id: string,
 *   name: string,
 *   builtin: boolean,
 *   base: AcpBase,
 *   provider: string | null,
 *   command: string[],
 *   installed: boolean,
 *   capabilities: readonly Capability[],
 *   quirks: AcpQuirks,
 *   verifiedModes: Readonly<Record<string, ModeFreedom>>,
 *   root: string,
 *   idMode: 'harness' | 'cockpit',
 * }} AcpProfile
 */

/** @param {unknown} v */
const isValidName = (v) => typeof v === 'string' && v.trim().length > 0 && v.trim().length <= MAX_NAME && !/[\x00-\x1f\x7f]/.test(v);

/** @param {unknown} v @returns {v is AcpBase} */
const isValidBase = (v) => v === 'agy' || v === 'generic';

/** @param {unknown} v @returns {v is string[]} */
const isValidCommand = (v) =>
  Array.isArray(v) &&
  v.length > 0 &&
  typeof v[0] === 'string' &&
  v[0].trim().length > 0 &&
  v.every((arg) => typeof arg === 'string' && !arg.includes('\0'));

/** @param {any} p @returns {p is UserHarnessProfile} */
const isProfile = (p) =>
  p !== null &&
  typeof p === 'object' &&
  typeof p.id === 'string' &&
  PROFILE_ID.test(p.id) &&
  !BUILTIN_IDS.has(p.id) &&
  isValidName(p.name) &&
  isValidCommand(p.command) &&
  isValidBase(p.base);

/** @param {any} data @returns {UserHarnessProfile[] | null} */
function readHarnessesFile(data) {
  if (data?.version !== VERSION || !Array.isArray(data.profiles)) return null;
  const seen = new Set();
  /** @type {UserHarnessProfile[]} */
  const profiles = [];
  for (const p of data.profiles) {
    if (!isProfile(p) || seen.has(p.id)) return null;
    seen.add(p.id);
    profiles.push({ id: p.id, name: p.name.trim(), command: p.command.map((a, i) => (i === 0 ? a.trim() : a)), base: p.base });
  }
  return profiles;
}

/** Resolves `bin` to an executable path when installed, or null if not found. @param {string} bin @returns {string | null} */
function resolveBinary(bin) {
  const trimmed = bin.trim();
  if (!trimmed) return null;
  if (trimmed.includes('/') || trimmed.startsWith('~')) {
    const resolved = resolvePath(trimmed, homedir());
    try {
      return statSync(resolved).isFile() ? resolved : null;
    } catch {
      return null;
    }
  }
  return Bun.which(trimmed);
}

/** Builds a unique profile slug from `name`. @param {string} name @param {ReadonlySet<string>} taken */
function slugFor(name, taken) {
  const raw = name
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/^[^a-z0-9]+|[-_.]+$/g, '')
    .slice(0, 34);
  const base = raw || 'acp';
  let candidate = BUILTIN_IDS.has(base) ? `${base}-custom` : base;
  for (let n = 2; taken.has(candidate) || BUILTIN_IDS.has(candidate); n++) candidate = `${base.slice(0, 34)}-${n}`;
  return candidate;
}

/**
 * Loads `<state>/harnesses.json` and exposes the built-in and user-defined harness profiles.
 * @param {{ file: string, agyPath: string | null, agyRoot: string, acpRoot: string }} options
 */
export async function loadHarnesses({ file, agyPath, agyRoot, acpRoot }) {
  const store = await loadStateFile({
    file,
    what: 'a harnesses file',
    initial: /** @type {UserHarnessProfile[]} */ ([]),
    read: readHarnessesFile,
    write: (profiles) => ({ version: VERSION, profiles }),
  });

  /** Built-in `agy` as an AcpProfile. @returns {AcpProfile} */
  const agyProfile = () => ({
    id: 'agy',
    name: 'Antigravity',
    builtin: true,
    base: 'agy',
    provider: 'google',
    command: agyPath ? [agyPath, 'acp'] : [],
    installed: agyPath !== null,
    capabilities: ACP_BASE_CAPABILITIES,
    quirks: quirksFor('agy'),
    verifiedModes: verifiedModesFor('agy'),
    root: agyRoot,
    idMode: 'harness',
  });

  /** @param {UserHarnessProfile} p @returns {AcpProfile} */
  const toAcpProfile = (p) => {
    const bin = resolveBinary(p.command[0]);
    const hint = acpHint(p.id, p.base);
    return {
      id: p.id,
      name: p.name,
      builtin: false,
      base: p.base,
      provider: hint.provider,
      // Resolved once, so a session does not depend on its cwd to find it.
      command: [bin ?? p.command[0], ...p.command.slice(1)],
      installed: bin !== null,
      capabilities: ACP_BASE_CAPABILITIES,
      quirks: quirksFor(p.base),
      verifiedModes: verifiedModesFor(p.base),
      root: acpRoot,
      idMode: 'cockpit',
    };
  };

  /** A profile as the UI shows it: a user profile with its command as typed, not as resolved. @param {AcpProfile} p @param {string[]} [command] @returns {HarnessInfo} */
  const toInfo = (p, command = p.command) => ({
    id: p.id,
    name: p.name,
    builtin: p.builtin,
    kind: 'acp',
    base: p.base,
    provider: p.provider,
    command,
    installed: p.installed,
    capabilities: p.capabilities,
    instructionChannel: p.quirks.instructionChannel,
  });

  /** All harnesses (built-in `omp`, built-in `agy`, then user profiles) for the UI. @returns {HarnessInfo[]} */
  function list() {
    /** @type {HarnessInfo} */
    const omp = {
      id: 'omp',
      name: 'omp',
      builtin: true,
      kind: 'omp',
      base: null,
      provider: null,
      command: [],
      installed: true,
      capabilities: OMP_CAPABILITIES,
      instructionChannel: null,
    };
    return [omp, toInfo(agyProfile()), ...store.get().map((p) => toInfo(toAcpProfile(p), p.command))];
  }

  /** ACP profile for `id`, or null if `id` is `omp` or unknown. @param {string} id @returns {AcpProfile | null} */
  function acp(id) {
    if (id === 'agy') return agyProfile();
    const found = store.get().find((p) => p.id === id);
    return found ? toAcpProfile(found) : null;
  }

  /** Capabilities a harness starts with (while asleep); ACP base capabilities for a removed profile. @param {string} id @returns {readonly Capability[]} */
  function capabilitiesOf(id) {
    if (id === 'omp') return OMP_CAPABILITIES;
    return acp(id)?.capabilities ?? ACP_BASE_CAPABILITIES;
  }

  /** Validates untrusted input for a user profile. @param {any} input */
  function parseInput(input) {
    if (!input || typeof input !== 'object') throw new HarnessRefused(400, 'expected { name, command, base }');
    if (!isValidName(input.name)) throw new HarnessRefused(400, `name must be 1 to ${MAX_NAME} characters, without control characters`);
    if (!isValidCommand(input.command)) throw new HarnessRefused(400, 'command must be a non-empty array of argument strings');
    if (!isValidBase(input.base)) throw new HarnessRefused(400, "base must be 'agy' or 'generic'");
    return {
      name: input.name.trim(),
      command: input.command.map((/** @type {string} */ a, /** @type {number} */ i) => (i === 0 ? a.trim() : a)),
      base: /** @type {AcpBase} */ (input.base),
    };
  }

  /** @type {Set<(harnesses: HarnessInfo[]) => void>} */
  const listeners = new Set();
  store.subscribe(() => {
    const current = list();
    for (const fn of listeners) fn(current);
  });

  return {
    list,
    acp,
    capabilitiesOf,
    /** Whether `id` is a known harness (`omp`, `agy`, or a configured user profile). @param {string} id */
    has: (id) => id === 'omp' || id === 'agy' || store.get().some((p) => p.id === id),
    /** Adds a user ACP profile and returns its info. @param {any} input @returns {Promise<HarnessInfo>} */
    async add(input) {
      const { name, command, base } = parseInput(input);
      const current = store.get();
      const next = { id: slugFor(name, new Set(current.map((p) => p.id))), name, command, base };
      await store.set([...current, next]);
      return toInfo(toAcpProfile(next), next.command);
    },
    /** Updates an existing user ACP profile. @param {string} id @param {any} input @returns {Promise<HarnessInfo>} */
    async update(id, input) {
      if (BUILTIN_IDS.has(id)) throw new HarnessRefused(400, `built-in harness "${id}" cannot be edited`);
      const current = store.get();
      const index = current.findIndex((p) => p.id === id);
      if (index === -1) throw new HarnessRefused(404, `no such harness: ${id}`);
      const { name, command, base } = parseInput(input);
      const next = { id, name, command, base };
      const updated = current.slice();
      updated[index] = next;
      await store.set(updated);
      return toInfo(toAcpProfile(next), next.command);
    },
    /** Removes a user ACP profile; its existing journals stay listed and readable. @param {string} id */
    async remove(id) {
      if (BUILTIN_IDS.has(id)) throw new HarnessRefused(400, `built-in harness "${id}" cannot be removed`);
      const current = store.get();
      if (!current.some((p) => p.id === id)) throw new HarnessRefused(404, `no such harness: ${id}`);
      await store.set(current.filter((p) => p.id !== id));
    },
    /** @param {(harnesses: HarnessInfo[]) => void} fn */
    subscribe(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    /** The user ACP sessions root, for history and backups. */
    acpRoot,
    /** The built-in agy sessions root. */
    agyRoot,
  };
}

/** @typedef {Awaited<ReturnType<typeof loadHarnesses>>} Harnesses */
