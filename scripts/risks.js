#!/usr/bin/env bun
/**
 * Measures the thresholds in RISKS.md that a machine can measure (`bun run risks`): the omp, `gh`
 * and Tailscale the daemon would run, each against the newest version it was checked with, and
 * the state directory's size. It prints one line for each and exits 1 if any is crossed; that
 * threshold's section in RISKS.md says what to do. RISKS.md's other thresholds are events (a
 * telemetry feature, a second harness, wider access), which an agent recognises in its own change.
 *
 *   bun run risks
 *
 * It reads the numbers from RISKS.md's headings, so after checking Cockpit against a newer omp,
 * raising the version in that heading is the whole update. A heading it cannot find stops it with
 * an error rather than skipping the check. It finds omp, `gh`, Tailscale and the state directory
 * as daemon/main.js does: COCKPIT_OMP, COCKPIT_GH, COCKPIT_TAILSCALE and COCKPIT_STATE_DIR, else
 * the defaults.
 */
import { readdir, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { ompVersion } from '../daemon/setup.js';

const RISKS = resolve(import.meta.dir, '..', 'RISKS.md');
const ompPath = process.env.COCKPIT_OMP ?? (Bun.which('omp') ? 'omp' : join(homedir(), '.local', 'bin', 'omp'));
const ghPath = process.env.COCKPIT_GH ?? 'gh';
const tailscalePath = process.env.COCKPIT_TAILSCALE ?? 'tailscale';
const stateDir = process.env.COCKPIT_STATE_DIR ?? join(homedir(), '.cockpit');

/** The first line `argv` printed, or null if it does not run. @param {string[]} argv */
async function firstLine(argv) {
  try {
    const proc = Bun.spawn(argv, { stdin: 'ignore', stdout: 'pipe', stderr: 'ignore' });
    const [out, code] = await Promise.all([new Response(proc.stdout).text(), proc.exited]);
    return code === 0 ? out.trim().split('\n')[0] : null;
  } catch {
    return null;
  }
}

/** The dotted numbers in `text` (`omp/19.4.9` → [19, 4, 9]), or null. @param {string | null} text */
const versionOf = (text) => /\d+(?:\.\d+)+/.exec(text ?? '')?.[0].split('.').map(Number) ?? null;

/**
 * Whether `version` is newer than `checked`, comparing as many parts as `checked` names (1.104.3
 * is not past 1.104).
 * @param {number[]} version @param {number[]} checked
 */
function isPast(version, checked) {
  for (let i = 0; i < checked.length; i++) {
    if ((version[i] ?? 0) !== checked[i]) return (version[i] ?? 0) > checked[i];
  }
  return false;
}

/** Bytes of every file under `dir`. @param {string} dir */
async function sizeOf(dir) {
  const entries = await readdir(dir, { recursive: true, withFileTypes: true }).catch(() => []);
  const sizes = await Promise.all(entries.filter((e) => e.isFile()).map((e) => stat(join(e.parentPath, e.name)).then((s) => s.size, () => 0)));
  return sizes.reduce((sum, n) => sum + n, 0);
}

/**
 * The measurable thresholds: each heading's pattern (its number captured) and what it measures.
 * `measure` answers the line to print and whether the threshold is crossed, or null when there is
 * nothing to measure (the tool is not installed).
 * @type {Array<{ heading: RegExp, measure: (limit: string) => Promise<{ line: string, crossed: boolean } | null> }>}
 */
const THRESHOLDS = [
  { heading: /^## (When omp is upgraded past (\d+(?:\.\d+)+))$/m, measure: (limit) => versionPast('omp', ompVersion(ompPath), limit) },
  { heading: /^## (When `gh` is upgraded past (\d+(?:\.\d+)+).*)$/m, measure: (limit) => versionPast('gh', firstLine([ghPath, '--version']), limit) },
  { heading: /^## (When Tailscale is upgraded past (\d+(?:\.\d+)+))$/m, measure: (limit) => versionPast('Tailscale', firstLine([tailscalePath, 'version']), limit) },
  {
    heading: /^## (When `~\/\.cockpit` passes (\d+) GB)$/m,
    measure: async (limit) => {
      const bytes = await sizeOf(stateDir);
      return { line: `${stateDir}: ${Math.round(bytes / 1e6)} MB, of ${limit} GB`, crossed: bytes > Number(limit) * 1e9 };
    },
  },
];

/** @param {string} name @param {Promise<string | null>} printed @param {string} limit */
async function versionPast(name, printed, limit) {
  const version = versionOf(await printed);
  if (!version) return null;
  const crossed = isPast(version, versionOf(limit) ?? []);
  return { line: `${name} ${version.join('.')}: ${crossed ? 'newer than' : 'not newer than'} ${limit}`, crossed };
}

const risks = await Bun.file(RISKS).text();
let crossed = false;
for (const { heading, measure } of THRESHOLDS) {
  const found = heading.exec(risks);
  if (!found) throw new Error(`RISKS.md has no heading matching ${heading}: keep the measured headings' form, or update scripts/risks.js with it`);
  const result = await measure(found[2]);
  if (!result) {
    console.log(`${found[1]}: not installed here, not measured`);
    continue;
  }
  crossed ||= result.crossed;
  console.log(result.crossed ? `CROSSED  ${result.line}: read "${found[1]}" in RISKS.md` : `ok       ${result.line}`);
}
process.exit(crossed ? 1 : 0);
