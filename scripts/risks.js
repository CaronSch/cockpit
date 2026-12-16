#!/usr/bin/env bun
/**
 * Prints the thresholds in RISKS.md that a machine can measure (`bun run risks`), one line each,
 * and exits 1 if any is crossed; that threshold's section in RISKS.md says what to do. What they
 * are and how each is measured is daemon/risks.js, which the daemon also runs, to show a crossed
 * one in the top bar. A threshold dismissed there is printed here all the same.
 *
 *   bun run risks
 *
 * It finds omp, `gh`, Tailscale, the state directory and omp's session journals from COCKPIT_OMP,
 * COCKPIT_GH, COCKPIT_TAILSCALE, COCKPIT_STATE_DIR and COCKPIT_OMP_SESSIONS, else the defaults
 * daemon/main.js uses (with the archive in the state directory, as there): a daemon started with
 * `--omp`, `--gh` or `--tailscale` is not followed.
 */
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { measureRisks } from '../daemon/risks.js';

const ROOT = resolve(import.meta.dir, '..');
const stateDir = process.env.COCKPIT_STATE_DIR ?? join(homedir(), '.cockpit');
const ompSessions = process.env.COCKPIT_OMP_SESSIONS ?? join(process.env.PI_CODING_AGENT_DIR ?? join(homedir(), '.omp', 'agent'), 'sessions');
const results = await measureRisks({
  risks: join(ROOT, 'RISKS.md'),
  ompPath: process.env.COCKPIT_OMP ?? (Bun.which('omp') ? 'omp' : join(homedir(), '.local', 'bin', 'omp')),
  ghPath: process.env.COCKPIT_GH ?? 'gh',
  tailscalePath: process.env.COCKPIT_TAILSCALE ?? 'tailscale',
  agyPath: process.env.COCKPIT_AGY ?? (Bun.which('agy') ? 'agy' : join(homedir(), '.local', 'bin', 'agy')),
  stateDir,
  sessionRoots: [ompSessions, join(stateDir, 'archive', 'sessions')],
});
for (const { heading, measured } of results) {
  if (!measured) console.log(`${heading}: not measured here`);
  else console.log(measured.crossed ? `CROSSED  ${measured.line}: read "${heading}" in RISKS.md` : `ok       ${measured.line}`);
}
process.exit(results.some((r) => r.measured?.crossed) ? 1 : 0);
