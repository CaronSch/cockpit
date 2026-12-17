/**
 * Restarting the daemon from the inside (`bun run restart`), so an agent working on the workbench itself can take up its own changes and carry on.
 * Interrupted conversations are noted in `restart.json` and the successor wakes each from its journal.
 */
import { closeSync, fchmodSync, openSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import { homedir } from 'node:os';
import { join } from 'node:path';
/** @import { ConversationTarget } from './wire.js' */

/** Delay before stopping, so the asking agent's answer is recorded. */
export const RESTART_AFTER_MS = 1000;

export const RESUME_MESSAGE =
  'The Cockpit daemon restarted (`bun run restart`) while you were working, so your turn was cut short. Carry on where you left off.';

/** @param {string} stateDir */
const notesFile = (stateDir) => join(stateDir, 'restart.json');

/** @param {string} stateDir @param {Array<{ sessionFile: string, cwd: string }>} conversations */
export async function noteInterrupted(stateDir, conversations) {
  await Bun.write(notesFile(stateDir), JSON.stringify({ version: 1, conversations }));
}

/**
 * Starts this daemon again, detached, output to `daemon.log`. Call once the port is released.
 * @param {string} stateDir
 */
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
 * Wakes the conversations a restart interrupted; the note is used once.
 * @param {string} stateDir @param {(target: ConversationTarget, message: string) => Promise<unknown>} deliver
 */
export async function wakeInterrupted(stateDir, deliver) {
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
  for (const c of /** @type {any[]} */ (noted)) {
    if (typeof c?.sessionFile !== 'string') continue;
    const target = { sessionFile: c.sessionFile, session: null, cwd: typeof c.cwd === 'string' ? c.cwd : homedir() };
    deliver(target, RESUME_MESSAGE).catch((err) => console.error(`[daemon] could not wake ${c.sessionFile} after the restart:`, err));
  }
}
