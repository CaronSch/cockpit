/** The slash commands an agent window offers: the workbench's own (`/fork`, `/btw`, `/new`, `/archive`, `/research`, `/improve`, which omp has only in its terminal UI or not at all) beside the harness's. */
import { btwQuestion, forkPrompt, improveId, researchPrompt, shellCommand } from './message.js';
/** @import { SlashCommand } from './transcript.js' */

/** @param {string} name @param {string} hint @param {string} description @returns {SlashCommand} */
const command = (name, hint, description) => ({ name, aliases: [], hint, description });

const AFRESH = [
  command('new', '', 'Start a new conversation here; this one stays in Sessions'),
  command('archive', '', 'Archive this conversation and start a new one here'),
];
const OMP_ONLY = [
  command('fork', '<prompt>', 'Fork this conversation into a new tab and send the fork this prompt'),
  command('btw', '<question>', 'Ask a side question; the answer stays out of the conversation'),
  ...AFRESH,
  command('research', '<question>', 'Deep research: subagents search the web, every quote is checked against its page, then a sourced report'),
  command('improve', '<id>', 'Have this agent set up an improvement from your catalog, fitted to you'),
];
/** omp's commands left out: those the workbench has its own of, and the skill `/research` starts. */
const SHADOWED = new Set(['fork', 'new', 'archive', 'btw', 'research', 'improve', 'skill:cockpit-research']);

/** Every command the box suggests. @param {boolean} agy @param {SlashCommand[]} own the harness's */
export const commandsFor = (agy, own) => (agy ? [...AFRESH, ...own] : [...OMP_ONLY, ...own.filter((c) => !SHADOWED.has(c.name))]);

/**
 * Why a message cannot go to an Antigravity conversation as typed, or null: the workbench's
 * commands but /new and /archive are omp's, and ACP has no steering.
 * @param {string} text @param {boolean} streaming @param {boolean} asking
 */
export function agyRefusal(text, streaming, asking) {
  if (forkPrompt(text) !== null) return 'an Antigravity conversation cannot be forked.';
  if (btwQuestion(text) !== null) return 'side questions (/btw) are omp’s. Ask Antigravity in the conversation instead.';
  if (researchPrompt(text) !== null) return 'deep research (/research) runs on omp.';
  if (improveId(text) !== null) return 'improvements (/improve) are set up by an omp agent.';
  if (shellCommand(text) !== null) return '! commands run through omp. Ask Antigravity to run it, or use a Terminal window.';
  if (!streaming) return null;
  // Worded to stay true once the turn moves on: a note is never rewritten.
  return asking
    ? 'Antigravity was waiting for your answer to its question: this message stays in the box, so send it once the turn ends.'
    : 'Antigravity takes one message at a time: this one stays in the box, so send it once the turn ends, or stop the turn.';
}
