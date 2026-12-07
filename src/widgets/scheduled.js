/**
 * A prompt an agent scheduled for its conversation (daemon/schedule.js), to read whole and edit
 * before it runs: its text, and the date and time it runs at. Opened from its chip in an agent
 * window's Scheduled line (a click shows it as a tab, a drag places it), or from the palette,
 * which lists every scheduled prompt, the soonest first, to pick one.
 *
 * Edits are saved with Save (or Cmd/Ctrl+S, Cmd/Ctrl+Enter), never by themselves, as a file
 * window's are; Revert drops them, Delete removes the prompt (it never runs). A save goes to the
 * daemon (`PATCH /api/schedule/:id`), which tells every page, so the Timeline window and the
 * agent window's Scheduled line show it at once; saved, the prompt is no longer marked missed or
 * failed. A prompt changed elsewhere meanwhile (the Timeline's own editor) shows here too, in
 * the fields their user has not edited. Once it has run, or was removed, the window says so and
 * keeps its last text to read.
 *
 * Params (persisted with the layout): `id`, the scheduled prompt (null: the list), and `name`,
 * the start of its prompt, which names the window.
 */
import { button, el, setText } from '../ui/dom.js';
import { errorMessage, tildeHome } from '../ui/format.js';
import { tabIndent } from '../ui/indent.js';
import { getDaemon } from '../daemon/client.js';
import { duration, toLocalInput, whenLabel } from '../timeline/time.js';
import { scheduledName } from '../timeline/scheduled-window.js';
/** @import { WidgetContext } from './registry.js' */
/** @import { DaemonClient } from '../daemon/client.js' */
/** @import { ScheduledTask } from '../../daemon/wire.js' */

/** How often "in 25 min" is said again while nothing changes. */
const TICK_MS = 30_000;

export default {
  type: 'scheduled',
  title: 'Scheduled prompt',
  glyph: '◷',
  description: 'A prompt an agent scheduled, to read and edit: its text, and when it runs. Opened from its chip in an agent window',
  newParams: () => ({ id: null, name: null }),

  /** @param {HTMLElement} body @param {WidgetContext} ctx */
  mount(body, ctx) {
    return createScheduledWindow(body, ctx, getDaemon());
  },
};

/** @param {HTMLElement} body @param {WidgetContext} ctx @param {DaemonClient} daemon */
function createScheduledWindow(body, ctx, daemon) {
  const idOf = () => (typeof ctx.params.id === 'string' && ctx.params.id ? ctx.params.id : null);

  const root = el('div', 'sched');
  const editor = el('div', 'sched-editor');
  const head = el('div', 'sched-head');
  const when = el('input', 'omp-field sched-when');
  when.type = 'datetime-local';
  when.setAttribute('aria-label', 'Runs at');
  const dueEl = el('span', 'omp-muted sched-due');
  const statusEl = el('span', 'omp-muted sched-status');
  statusEl.setAttribute('role', 'status');
  head.append(el('span', 'omp-label', 'Runs'), when, dueEl, statusEl);
  const noteEl = el('p', 'sched-note');
  const text = el('textarea', 'sched-text');
  text.setAttribute('aria-label', 'Prompt');
  text.spellcheck = false;
  editor.append(head, noteEl, text);
  const list = el('div', 'sched-list');
  root.append(editor, list);
  body.append(root);
  tabIndent(root);

  const saveBtn = button('omp-tool-btn', 'Save', () => void save());
  const revertBtn = button('omp-tool-btn', 'Revert', revert);
  const deleteBtn = button('omp-tool-btn', 'Delete', () => void remove());
  const allBtn = button('omp-tool-btn', 'All scheduled', () => ctx.setParams({ id: null, name: null }));
  ctx.headActions.append(saveBtn, revertBtn, deleteBtn, allBtn);

  /** The prompt the fields are for. @type {string | null} */
  let shownId = null;
  /** It as the daemon has it; null once it is not scheduled (it ran, or was removed). @type {ScheduledTask | null} */
  let task = null;
  /** What the fields were last set from, so what differs is the user's edit; null until the prompt was seen. @type {{ prompt: string, when: string } | null} */
  let base = null;
  let saving = false;
  let removing = false;
  /** Why the last save or delete failed, until the next edit or try. @type {string | null} */
  let failure = null;
  let home = '';
  let listKey = '';
  let destroyed = false;

  const edited = () => base !== null && (text.value !== base.prompt || when.value !== base.when);

  /** Takes the prompt as the daemon now has it: a field its user has not edited shows the new value, an edited one keeps the edit. */
  function sync() {
    const id = idOf();
    if (id !== shownId) {
      shownId = id;
      base = null;
      failure = null;
      text.value = when.value = '';
    }
    task = (id && daemon.schedule().find((t) => t.id === id)) || null;
    if (task) {
      const next = { prompt: task.prompt, when: toLocalInput(task.dueAt) };
      if (!base || text.value === base.prompt) text.value = next.prompt;
      if (!base || when.value === base.when) when.value = next.when;
      base = next;
    }
    draw();
  }

  async function save() {
    const id = shownId;
    if (!id || !task || !base || saving || !edited()) return;
    /** @type {{ prompt?: string, dueAt?: number }} */
    const patch = {};
    const sent = text.value;
    if (sent !== base.prompt) patch.prompt = sent;
    // Unchanged, the prompt keeps its exact time: the field holds it only to the minute.
    if (when.value !== base.when) {
      const at = new Date(when.value).getTime();
      if (!Number.isFinite(at)) {
        failure = 'Not saved: pick a date and time';
        return draw();
      }
      patch.dueAt = at;
    }
    saving = true;
    failure = null;
    draw();
    try {
      const saved = await daemon.editScheduled(id, patch);
      if (shownId === id) {
        // What was typed during the save is still an edit, now of what was saved (the prompt trimmed).
        if (text.value === sent) text.value = saved.prompt;
        base = { prompt: saved.prompt, when: toLocalInput(saved.dueAt) };
        task = saved;
      }
    } catch (err) {
      if (shownId === id) failure = `Not saved: ${errorMessage(err)}`;
    } finally {
      saving = false;
    }
    if (!destroyed) draw();
  }

  function revert() {
    if (!base) return;
    text.value = base.prompt;
    when.value = base.when;
    failure = null;
    draw();
  }

  async function remove() {
    const id = shownId;
    if (!id || !task || removing) return;
    removing = true;
    failure = null;
    draw();
    try {
      await daemon.unschedule(id);
    } catch (err) {
      if (shownId === id) failure = `Not deleted: ${errorMessage(err)}`;
    } finally {
      removing = false;
    }
    if (!destroyed) sync();
  }

  /** When `task` runs, and what became of it before: said under the time. @param {ScheduledTask} task @param {number} now */
  function notes(task, now) {
    /** @type {string[]} */
    const said = [];
    if (task.missedAt !== null) said.push(`Missed ${whenLabel(task.missedAt, now)}, while the daemon was off or the Mac slept: it now runs ${whenLabel(task.dueAt, now)} unless it is moved or deleted.`);
    if (task.error) said.push(`Its last delivery failed: ${task.error}`);
    return said.join(' ');
  }

  function draw() {
    const id = idOf();
    editor.hidden = id === null;
    list.hidden = id !== null;
    allBtn.hidden = id === null;
    const changed = edited();
    saveBtn.hidden = revertBtn.hidden = id === null || !task || !changed;
    saveBtn.disabled = revertBtn.disabled = saving;
    deleteBtn.hidden = id === null || !task;
    deleteBtn.disabled = saving || removing;
    if (id === null) {
      ctx.setLabel(null);
      return drawList();
    }
    const name = task ? scheduledName(task.prompt) : typeof ctx.params.name === 'string' ? ctx.params.name : null;
    ctx.setLabel(name && changed ? `${name} •` : name);
    if (task && name !== ctx.params.name) ctx.setParams({ name });
    text.readOnly = when.disabled = !task;
    const now = Date.now();
    // Until the daemon has said what is scheduled (the page just opened), nothing is known of it.
    const gone = !task && daemon.status() === 'open';
    setText(dueEl, task ? (task.dueAt > now ? `in ${duration(task.dueAt - now)}` : 'due now') : '');
    noteEl.className = `sched-note${task?.error ? ' is-failed' : ''}`;
    setText(noteEl, task ? notes(task, now) : gone ? 'No longer scheduled: it ran, or was removed.' : 'Reading…');
    noteEl.hidden = noteEl.textContent === '';
    statusEl.className = failure ? 'omp-error sched-status' : 'omp-muted sched-status';
    setText(statusEl, saving ? 'Saving…' : removing ? 'Deleting…' : (failure ?? (changed ? 'Unsaved edits' : '')));
  }

  /** Every scheduled prompt, the soonest first: a click shows one here. */
  function drawList() {
    const now = Date.now();
    const tasks = daemon.schedule().toSorted((a, b) => a.dueAt - b.dueAt);
    const rows = tasks.map((t) => ({ id: t.id, name: scheduledName(t.prompt), when: whenLabel(t.dueAt, now), where: tildeHome(t.target.cwd, home), missed: t.missedAt !== null }));
    const key = JSON.stringify(rows);
    if (key === listKey) return;
    listKey = key;
    /** @type {HTMLElement[]} */
    const parts = [el('h2', 'sched-title', 'Scheduled prompts')];
    if (!rows.length) parts.push(el('p', 'omp-muted', 'Nothing scheduled. An agent schedules a prompt for its own conversation when asked for something later, or to check on a build, a deploy or a review.'));
    else {
      const items = el('ul', 'sched-items');
      for (const row of rows) {
        const open = button('sched-item', undefined, () => ctx.setParams({ id: row.id, name: row.name }));
        const meta = el('span', 'sched-item-meta');
        meta.append(el('span', 'sched-item-when', row.missed ? `missed · ${row.when}` : row.when), el('span', 'sched-item-where', row.where));
        open.append(el('span', 'sched-item-name', row.name), meta);
        const item = el('li');
        item.append(open);
        items.append(item);
      }
      parts.push(items);
    }
    list.replaceChildren(...parts);
  }

  const onEdit = () => {
    failure = null;
    draw();
  };
  text.addEventListener('input', onEdit);
  when.addEventListener('input', onEdit);
  root.addEventListener('keydown', (event) => {
    if (!(event.metaKey || event.ctrlKey) || event.shiftKey || event.altKey) return;
    if (event.key.toLowerCase() !== 's' && event.key !== 'Enter') return;
    event.preventDefault();
    void save();
  });

  daemon
    .config()
    .then((c) => {
      home = c.home;
      if (!destroyed) draw();
    })
    .catch(() => {});
  const offSchedule = daemon.onSchedule(sync);
  // Signed in, or the daemon back: what is scheduled is known (again).
  const offStatus = daemon.onStatus(sync);
  const tick = setInterval(draw, TICK_MS);
  sync();

  return {
    paramsChanged: sync,
    destroy() {
      destroyed = true;
      clearInterval(tick);
      offSchedule();
      offStatus();
      ctx.headActions.replaceChildren();
      root.remove();
    },
  };
}
