#!/usr/bin/env bun
/** Executable test fixture standing in for a `pi` or `omp` mirror runner. */
import { appendFileSync } from 'node:fs';

const logFile = process.env.FAKE_MIRROR_LOG;
const delayMs = Number(process.env.FAKE_MIRROR_DELAY_MS ?? '0');
const stdin = await new Response(Bun.stdin.stream()).text();
if (delayMs > 0) await Bun.sleep(delayMs);
if (logFile) {
  appendFileSync(
    logFile,
    `${JSON.stringify({ argv: process.argv.slice(2), stdin, cwd: process.cwd(), active: process.env.COCKPIT_MIRROR_ACTIVE, offline: process.env.PI_OFFLINE })}\n`,
  );
}
