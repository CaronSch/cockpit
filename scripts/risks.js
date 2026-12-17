#!/usr/bin/env bun
/**
 * Prints the machine-measurable thresholds in RISKS.md (`bun run risks`), one line each, and exits 1 if any is crossed.
 * Paths come from COCKPIT_* env vars or daemon/main.js defaults; a daemon started with `--omp`, `--gh` or `--tailscale` is not followed.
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
