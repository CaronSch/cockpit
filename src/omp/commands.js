/** The slash commands an agent window offers. */
import { btwQuestion, forkPrompt, improveId, researchPrompt, shellCommand } from './message.js';
/** @import { SlashCommand } from './transcript.js' */
/** @import { Capability } from '../acp/profile.js' */
/** @import { Harness } from '../../daemon/wire.js' */

/** @param {string} name @param {string} hint @param {string} description @returns {SlashCommand} */
const command = (name, hint, description) => ({ name, aliases: [], hint, description });

const FORK_COMMAND = command('fork', '<prompt>', 'Fork this conversation into a new tab and send the fork this prompt');
const BTW_COMMAND = command('btw', '<question>', 'Ask a side question; the answer stays out of the conversation');
const AFRESH = [
  command('new', '', 'Start a new conversation here; this one stays in Sessions'),
  command('archive', '', 'Archive this conversation and start a new one here'),
];
const RESEARCH_COMMAND = command('research', '<question>', 'Deep research: subagents search the web, every quote is checked against its page, then a sourced report');
const IMPROVE_COMMAND = command('improve', '<id>', 'Have this agent set up an improvement from your catalog, fitted to you');
const SHADOWED = new Set(['fork', 'new', 'archive', 'btw', 'research', 'improve', 'skill:cockpit-research']);

/**
 * Slash commands offered for a conversation, filtered by its capabilities and harness.
 * @param {(cap: Capability) => boolean} has
 * @param {Harness} harness
 * @param {SlashCommand[]} own
 */
export const commandsFor = (has, harness, own) => [
  ...(has('fork') ? [FORK_COMMAND] : []),
  ...(has('btw') ? [BTW_COMMAND] : []),
  ...AFRESH,
  ...(harness === 'omp' ? [RESEARCH_COMMAND, IMPROVE_COMMAND] : []),
  ...own.filter((c) => !SHADOWED.has(c.name)),
];

/**
 * Why a command or mid-turn message cannot run in this conversation, or null when it can.
 * @param {string} text @param {(cap: Capability) => boolean} has @param {Harness} harness @param {string} label @param {boolean} streaming @param {boolean} asking
 */
export function unsupportedCommand(text, has, harness, label, streaming, asking) {
  if (forkPrompt(text) !== null && !has('fork')) return `${label} conversations cannot be forked.`;
  if (btwQuestion(text) !== null && !has('btw')) return `Side questions (/btw) are not supported by ${label}. Ask in the conversation instead.`;
  if (researchPrompt(text) !== null && harness !== 'omp') return 'Deep research (/research) runs on omp.';
  if (improveId(text) !== null && harness !== 'omp') return 'Improvements (/improve) are set up by an omp agent.';
  if (shellCommand(text) !== null && !has('shell')) return `! commands are not supported by ${label}. Ask ${label} to run it, or use a Terminal window.`;
  if (!streaming || has('steer') || has('queue')) return null;
  // Worded to stay true once the turn moves on: a note is never rewritten.
  return asking
    ? `${label} was waiting for your answer to its question: this message stays in the box, so send it once the turn ends.`
    : `${label} takes one message at a time: this one stays in the box, so send it once the turn ends, or stop the turn.`;
}
