/** Restarting the daemon from the inside (`bun run restart`) so an agent can take up its own changes. */
import { closeSync, fchmodSync, openSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import { homedir } from 'node:os';
import { join } from 'node:path';
/** @import { ConversationTarget } from './wire.js' */

/** Delay so the asking agent's answer is recorded. */
export const RESTART_AFTER_MS = 1000;

const RESUME_MESSAGE =
  'The Cockpit daemon restarted (`bun run restart`) while you were working, so your turn was cut short. Carry on where you left off.';

/** @param {string} stateDir */
const notesFile = (stateDir) => join(stateDir, 'restart.json');

/** @param {string} stateDir @param {Array<{ sessionFile: string, cwd: string }>} conversations */
export async function noteInterrupted(stateDir, conversations) {
  await Bun.write(notesFile(stateDir), JSON.stringify({ version: 1, conversations }));
}

/** @param {string} stateDir */
export function startSuccessor(stateDir) {
  // Owner-only: the successor prints the sign-in link, token included.
  const log = openSync(join(stateDir, 'daemon.log'), 'a', 0o600);
  fchmodSync(log, 0o600); // a pre-existing log keeps its own mode
  try {
    spawn(process.execPath, process.argv.slice(1), { cwd: process.cwd(), env: process.env, detached: true, stdio: ['ignore', log, log] }).unref();
  } finally {
    closeSync(log);
  }
}

/**
 * @param {string} stateDir
 * @param {(target: ConversationTarget, message: string) => Promise<unknown>} deliver
 * @param {(conversations: Array<{ sessionFile: string, cwd: string }>) => Array<{ sessionFile: string, cwd: string }>} [filter]
 */
export async function wakeInterrupted(stateDir, deliver, filter) {
  const file = Bun.file(notesFile(stateDir));
  if (!(await file.exists())) return;
  /** @type {unknown[]} */
  let noted = [];
  try {
    const data = await file.json();
    if (Array.isArray(data?.conversations)) noted = data.conversations;
  } catch (err) {
    console.error('[daemon] could not read the conversations the restart interrupted:', err);
  }
  await rm(notesFile(stateDir), { force: true });
  const valid = /** @type {Array<{ sessionFile: string, cwd: string }>} */ (
    /** @type {any[]} */ (noted)
      .filter((c) => typeof c?.sessionFile === 'string')
      .map((c) => ({ sessionFile: c.sessionFile, cwd: typeof c.cwd === 'string' ? c.cwd : homedir() }))
  );
  const toWake = filter ? filter(valid) : valid;
  for (const c of toWake) {
    const target = { sessionFile: c.sessionFile, session: null, cwd: c.cwd };
    deliver(target, RESUME_MESSAGE).catch((err) => console.error(`[daemon] could not wake ${c.sessionFile} after the restart:`, err));
  }
}
