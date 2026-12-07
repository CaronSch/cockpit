/**
 * A control that shows something in a window of its own, as the chips at the foot of an agent
 * window do (its plan, a subagent, a scheduled prompt, a shell command): a click brings forward
 * the window on this screen that shows it already, else opens one as a tab of this window; a
 * drag places one where it is dropped (a click is not a drag: drag-controller.js).
 */
/** @import { WidgetContext } from '../widgets/registry.js' */
/** @import { LeafParams } from '../layout/grid-model.js' */

/**
 * @param {HTMLElement} control @param {WidgetContext} ctx
 * @param {{
 *   type: string,
 *   params: () => LeafParams | null,
 *   same: (shown: LeafParams, params: LeafParams) => boolean,
 *   label: (params: LeafParams) => string,
 * }} link `type`: the widget; `params`: the settings of a window showing it, read as the control
 *   is used (null: nothing to show, and the control does nothing); `same`: whether a window with
 *   settings `shown` shows it already; `label`: what the drag's ghost says.
 */
export function linkWindow(control, ctx, { type, params, same, label }) {
  control.addEventListener('pointerdown', (event) => {
    const wanted = params();
    if (event.button !== 0 || !wanted) return;
    event.preventDefault();
    ctx.dragWidget(type, wanted, event, { label: label(wanted) });
  });
  control.addEventListener('click', () => {
    const wanted = params();
    if (!wanted) return;
    const shows = (/** @type {LeafParams} */ shown) => same(shown, wanted);
    const showing = ctx.screen.get().windows.some((w) => w.widget === type && w.params !== undefined && shows(w.params));
    if (showing) ctx.showInTab(type, wanted, { same: shows, blank: () => false });
    else ctx.openTab(type, wanted);
  });
}
