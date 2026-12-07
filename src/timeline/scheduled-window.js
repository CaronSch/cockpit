/**
 * The Scheduled prompt window (widgets/scheduled.js) as other windows open it: what one is called,
 * its settings for a prompt, and the controls that show a prompt in one (the agent window's
 * Scheduled line).
 */
import { linkWindow } from '../ui/window-link.js';
/** @import { WidgetContext } from '../widgets/registry.js' */
/** @import { ScheduledTask } from '../../daemon/wire.js' */

const NAME_CHARS = 60;

/** What names a scheduled prompt: the start of its first line. @param {string} prompt */
export function scheduledName(prompt) {
  const line = prompt.trim().split('\n')[0].trim();
  return line.length > NAME_CHARS ? `${line.slice(0, NAME_CHARS - 1)}…` : line;
}

/**
 * Has `control` show scheduled prompt `task` in a Scheduled prompt window (ui/window-link.js): a
 * click shows it as a tab, a drag places it.
 * @param {HTMLElement} control @param {WidgetContext} ctx @param {ScheduledTask} task
 */
export function linkScheduled(control, ctx, task) {
  const name = scheduledName(task.prompt);
  linkWindow(control, ctx, { type: 'scheduled', params: () => ({ id: task.id, name }), same: (shown) => shown.id === task.id, label: () => name });
}
