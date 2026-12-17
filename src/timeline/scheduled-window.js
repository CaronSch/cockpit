/** The Scheduled prompt window (widgets/scheduled.js) and the Scheduled runs window (widgets/runs.js) as other windows open them: the settings for one, and the controls that show a prompt, or a conversation's runs, in one (the agent window's Scheduled line). */
import { linkWindow } from '../ui/window-link.js';
import { duration } from './time.js';
/** @import { WidgetContext } from '../widgets/registry.js' */
/** @import { ScheduledTask } from '../../daemon/wire.js' */

/** @param {ScheduledTask} task @param {string} when */
export const scheduledLabel = (task, when) =>
  `Prompt scheduled for ${when}${task.every ? `, then every ${duration(task.every.ms)}` : ''}${task.notify ? ', notifies you' : ''}: ${task.title}. Opens it to read and edit`;

/** @param {HTMLElement} control @param {WidgetContext} ctx @param {ScheduledTask} task */
export function linkScheduled(control, ctx, task) {
  linkWindow(control, ctx, { type: 'scheduled', params: () => ({ id: task.id, name: task.title }), same: (shown) => shown.id === task.id, label: () => task.title });
}

/**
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
