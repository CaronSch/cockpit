/** Subagents as omp names them, what agents say to them, and the chips that open one in a Subagent window (widgets/subagent.js). */
import { linkWindow } from '../ui/window-link.js';
import { contentText } from './transcript.js';
/** @import { WidgetContext } from '../widgets/registry.js' */

const MAIN_AGENT = 'Main';

/** @param {string} parent @param {string} id */
export const subagentJournal = (parent, id) => `${parent.replace(/\.jsonl$/, '')}/${id}.jsonl`;

/** @param {string} file */
export const subagentId = (file) => file.slice(file.lastIndexOf('/') + 1).replace(/\.jsonl$/, '');

/** @param {string} id */
export function parentOf(id) {
  const dot = id.lastIndexOf('.');
  return dot > 0 ? id.slice(0, dot) : MAIN_AGENT;
}

/** @param {string | null} self @param {string} name */
export const childId = (self, name) => (self === null || name.startsWith(`${self}.`) ? name : `${self}.${name}`);

/** @param {HTMLElement} chip @param {WidgetContext} ctx @param {string} file */
export function linkSubagent(chip, ctx, file) {
  linkWindow(chip, ctx, { type: 'subagent', params: () => ({ file }), same: (shown) => shown.file === file, label: () => subagentId(file) });
  chip.setAttribute('aria-label', `Subagent ${subagentId(file)}: follow its work`);
}

const IRC_IN_PROMPT = /<irc\b[^>]*\bagent="([^"]+)"[^>]*>\n?([\s\S]*?)\n?<\/irc>/;

/** @param {any} message @param {string} parent @returns {{ message: any, from: string | null }} */
export function asSent(message, parent) {
  if (message?.role === 'custom' && message.customType === 'irc:incoming' && typeof message.details?.message === 'string') {
    const from = typeof message.details.from === 'string' ? message.details.from : null;
    return { message: { role: 'user', content: message.details.message, attribution: 'agent', timestamp: message.timestamp }, from };
  }
  if (message?.role !== 'user' || (message.attribution !== 'agent' && message.synthetic !== true)) return { message, from: null };
  if (message.synthetic === true) return { message, from: 'omp' };
  const irc = IRC_IN_PROMPT.exec(contentText(message.content));
  return irc ? { message: { ...message, content: irc[2] }, from: irc[1] } : { message, from: parent };
}
