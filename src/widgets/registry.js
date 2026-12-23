import { leaf } from '../layout/grid-model.js';
import omp from './omp.js';
import terminal from './terminal.js';
import sessions from './sessions.js';
import scratchpad from './scratchpad.js';
import github from './github.js';
import file from './file.js';
import setup from './setup.js';
import backup, { backupAvailable } from './backup.js';
import timeline from './timeline.js';
import plan from './plan.js';
import subagent from './subagent.js';
import shell from './shell.js';
import scheduled from './scheduled.js';
import runs from './runs.js';
import campaigns from './campaigns.js';

/** Widgets the palette can add, keyed by type. */
// A window owns nothing but its settings: closing it ends nothing, but `closed()` runs when its user closes it, `destroy()` whenever it goes.
/** @import { Leaf, LeafParams } from '../layout/grid-model.js' */
/** @import { DragEndResult } from '../interaction/drag-controller.js' */
/** @import { Atom } from '../state/atom.js' */
/** What a window's agent is doing: its icon turns while `working`, goes amber while `asking`. @typedef {'working' | 'asking' | null} WindowActivity */
/**
 * This screen's windows: `windows` in screen order, `used` the window of each type used last
 * (`showWidget`'s), `pointed` the one under the pointer, else the focused one.
 * @typedef {{ windows: Leaf[], used: Readonly<Record<string, string>>, pointed: string | null }} ScreenWindows
 */
/** A window that shows `params` already (`same`), or shows nothing yet and may (`blank`). @typedef {{ same: (params: LeafParams) => boolean, blank: (params: LeafParams) => boolean }} TabMatch */
/**
 * - `setParams` merges into the settings; `paramsChanged()` follows, whoever changed them.
 * - `addWidget` opens a window beside the largest; `openTab` a tab right of this one; `showWidget`
 *   shows `params` in the window of `type` used last (or a new one); `showInTab` brings forward the
 *   one that shows them (`same`), else fills a `blank` one, else opens a tab beside it.
 * - `dragWidget` lets the user drop a new window as from the palette; `into` shows it in a window
 *   of `type` dropped on.
 * - `setUnread` lights the border and tab dot; `setActivity` the icon; `setDraft` puts a pencil by
 *   the title and tab name while the user has something there unsent; `setLabel` names what it
 *   shows; `setCrumb` puts a quiet prefix before it in the head (the project), in the type's place.
 * - `headActions` holds the window's own controls in its head (they never drag it); `headInfo`,
 *   where the host has one (the phone), takes the window's readings under its title.
 * - `setHoverCard(fill)` gives the window a card that opens under its title (or tab) while the
 *   pointer rests there or the keyboard focuses it; `fill(card)` draws it just before each showing,
 *   and setting a fill while it shows redraws it. null takes the card away.
 * - `outline(ids)` outlines those windows.
 * - `workspace` is the workspace shown (null on the phone or signed out); `shown` is false while
 *   stacked behind another tab, and `shownChanged()` follows its flips, so hidden work can wait.
 * @typedef {{
 *   readonly params: LeafParams,
 *   setParams(patch: LeafParams): void,
 *   addWidget(type: string, params: LeafParams): void,
 *   showWidget(type: string, params: LeafParams): void,
 *   showInTab(type: string, params: LeafParams, match: TabMatch): void,
 *   openTab(type: string, params: LeafParams): void,
 *   dragWidget(type: string, params: LeafParams, event: PointerEvent, options?: { label?: string, into?: boolean, onEnd?: (result: DragEndResult) => void }): void,
 *   setUnread(unread: boolean): void,
 *   setActivity(activity: WindowActivity): void,
 *   setDraft(draft: boolean): void,
 *   setLabel(text: string | null): void,
 *   setCrumb(text: string | null): void,
 *   readonly headActions: HTMLElement,
 *   readonly headInfo?: HTMLElement,
 *   readonly screen: Pick<Atom<ScreenWindows>, 'get' | 'subscribe'>,
 *   setHoverCard(fill: ((card: HTMLElement) => void) | null): void,
 *   outline(ids: readonly string[]): void,
 *   readonly workspace: string | null,
 *   readonly shown: boolean,
 * }} WidgetContext
 */
/**
 * `description` (a few words) puts the window in the + Window palette: only windows a person opens
 * on their own have one, not those opened from an agent's chips. `newParams` gives a new window its
 * starting settings; `newTab` puts a + in its head that opens another of its type as a tab beside
 * it, with settings drawn from this one's.
 * @typedef {{ type: string, title: string, icon: () => SVGElement, description?: string,
 *   available?: () => boolean,
 *   newParams?: () => LeafParams,
 *   newTab?: (params: LeafParams) => LeafParams,
 *   mount(body: HTMLElement, ctx: WidgetContext): WidgetInstance }} WidgetDef
 */
/** @typedef {{ destroy(): void, paramsChanged?(): void, shownChanged?(): void, closed?(): void }} WidgetInstance */

/** @type {readonly WidgetDef[]} */
const DEFS = [omp, terminal, sessions, timeline, scheduled, runs, campaigns, plan, subagent, shell, scratchpad, github, file, setup, ...(backupAvailable ? [backup] : [])];

/** @type {Readonly<Record<string, WidgetDef>>} */
export const WIDGETS = Object.freeze(Object.fromEntries(DEFS.map((def) => [def.type, def])));

/** A new window of `type`, with `params` or else its own starting settings. @param {string} type @param {LeafParams} [params] */
export function newWidgetLeaf(type, params) {
  const fresh = leaf(`w_${crypto.randomUUID().slice(0, 8)}`, type);
  const start = params ?? WIDGETS[type]?.newParams?.();
  return start ? { ...fresh, params: start } : fresh;
}
