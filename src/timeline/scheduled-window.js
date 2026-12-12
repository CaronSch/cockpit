/**
 * The Scheduled prompt window (widgets/scheduled.js) and the Scheduled runs window
 * (widgets/runs.js) as other windows open them: what a prompt is called, the settings for one,
 * and the controls that show a prompt, or a conversation's runs, in one (the agent window's
 * Scheduled line).
 */
import { linkWindow } from '../ui/window-link.js';
import { duration } from './time.js';
/** @import { WidgetContext } from '../widgets/registry.js' */
/** @import { ScheduledTask } from '../../daemon/wire.js' */

const NAME_CHARS = 60;

/** What names a scheduled prompt: the start of its first line. @param {string} prompt */
export function scheduledName(prompt) {
  const line = prompt.trim().split('\n')[0].trim();
  return line.length > NAME_CHARS ? `${line.slice(0, NAME_CHARS - 1)}…` : line;
}

/**
 * What a control that shows scheduled prompt `task`, running `when`, says to a screen reader.
 * @param {ScheduledTask} task @param {string} when
 */
export const scheduledLabel = (task, when) =>
  `Prompt scheduled for ${when}${task.every ? `, then every ${duration(task.every.ms)}` : ''}${task.notify ? ', notifies you' : ''}: ${scheduledName(task.prompt)}. Opens it to read and edit`;

/**
 * Has `control` show scheduled prompt `task` in a Scheduled prompt window (ui/window-link.js): a
 * click shows it as a tab, a drag places it.
 * @param {HTMLElement} control @param {WidgetContext} ctx @param {ScheduledTask} task
 */
export function linkScheduled(control, ctx, task) {
  const name = scheduledName(task.prompt);
  linkWindow(control, ctx, { type: 'scheduled', params: () => ({ id: task.id, name }), same: (shown) => shown.id === task.id, label: () => name });
}

/**
 * Has `control` show the scheduled runs of the conversation kept in journal `sessionFile` (null:
 * of every conversation) in a Scheduled runs window (ui/window-link.js): a click shows it as a
 * tab, a drag places it. `name` is the conversation's, read as the control is used.
 * @param {HTMLElement} control @param {WidgetContext} ctx @param {() => { sessionFile: string | null, name: string | null } | null} runs
 */
export function linkRuns(control, ctx, runs) {
  linkWindow(control, ctx, {
    type: 'runs',
    params: runs,
    same: (shown, wanted) => (shown.sessionFile ?? null) === wanted.sessionFile,
    label: (wanted) => (typeof wanted.name === 'string' ? `Scheduled runs · ${wanted.name}` : 'Scheduled runs'),
  });
}
