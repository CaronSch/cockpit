/**
 * Subagents as omp names them, what agents say to them, and the chips that open one in a
 * Subagent window (widgets/subagent.js). omp keeps a subagent's journal in the folder beside its
 * parent's, named by its id (daemon/subagents.js); a subagent's own subagents are named after it
 * (`<its id>.<name>`), the main agent's by the name its task call gave them.
 */
import { contentText } from './transcript.js';
/** @import { WidgetContext } from '../widgets/registry.js' */

/** What omp calls the main agent to its subagents. */
export const MAIN_AGENT = 'Main';

/**
 * The journal of subagent `id` of the agent whose journal is `parent`.
 * @param {string} parent @param {string} id
 */
export const subagentJournal = (parent, id) => `${parent.replace(/\.jsonl$/, '')}/${id}.jsonl`;

/** A subagent's id: its journal's name. @param {string} file */
export const subagentId = (file) => file.slice(file.lastIndexOf('/') + 1).replace(/\.jsonl$/, '');

/** Who gave subagent `id` its work: the subagent whose id it extends, else the main agent. @param {string} id */
export function parentOf(id) {
  const dot = id.lastIndexOf('.');
  return dot > 0 ? id.slice(0, dot) : MAIN_AGENT;
}

/**
 * The id of a subagent agent `self` started (null: the main agent), from what its job or task
 * call named it: a job names it in full, a task call by the name the agent gave it.
 * @param {string | null} self @param {string} name
 */
export const childId = (self, name) => (self === null || name.startsWith(`${self}.`) ? name : `${self}.${name}`);

/**
 * Has `chip` show subagent journal `file` in a Subagent window, as the Plan chip shows a plan: a
 * click brings forward the window showing it, else opens one as a tab of this window; a drag
 * places one where it is dropped (a click is not a drag: drag-controller.js).
 * @param {HTMLElement} chip @param {WidgetContext} ctx @param {string} file
 */
export function linkSubagent(chip, ctx, file) {
  const params = { file };
  chip.addEventListener('pointerdown', (event) => {
    if (event.button !== 0) return;
    event.preventDefault();
    ctx.dragWidget('subagent', params, event, { label: subagentId(file) });
  });
  chip.addEventListener('click', () => {
    const showing = ctx.screen.get().windows.some((w) => w.widget === 'subagent' && w.params?.file === file);
    if (showing) ctx.showInTab('subagent', params, { same: (p) => p.file === file, blank: () => false });
    else ctx.openTab('subagent', params);
  });
  chip.setAttribute('aria-label', `Subagent ${subagentId(file)}: follow its work`);
}

/** An IRC message omp put into a prompt (as one interrupts a `wait`): who sent it, and what it says. */
const IRC_IN_PROMPT = /<irc\b[^>]*\bagent="([^"]+)"[^>]*>\n?([\s\S]*?)\n?<\/irc>/;

/**
 * A journal's message as the window shows it, and which agent sent it when one did (else null):
 * what an agent wrote to the subagent (`irc:incoming`, or a prompt carrying an IRC message)
 * shows as that agent's prompt, without omp's wrapping; omp's own nudges as omp's; any other
 * prompt an agent sent came from its parent.
 * @param {any} message @param {string} parent @returns {{ message: any, from: string | null }}
 */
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
