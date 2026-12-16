/**
 * DOM for one transcript item of the agent pane (messages, tool cards, shell runs, notes,
 * compactions, unrecognised frames), a stretch of folded work (visibility.js `compactWork`), quiet
 * scheduled runs folded into a line (scheduled-runs.js `foldQuietRuns`), and a turn's decision
 * review, built from text nodes only.
 */
import { button, el } from '../ui/dom.js';
import { clockIcon } from '../ui/icons.js';
import { json, shortCount } from '../ui/format.js';
import { formQuestion } from './html-form.js';
import { renderAttachment, renderMarkdown } from './markdown-dom.js';
import { splitAttachments } from './message.js';
import { readScheduled } from './scheduled-runs.js';
import { isNarration } from './visibility.js';
import { timeOfDay } from '../timeline/time.js';
/** @import { Block, CompactionCause, CompactionItem, Item, ToolRun } from './transcript.js' */
/** @import { Review } from './decisions.js' */
/** @import { WorkItem } from './visibility.js' */
/** @import { RunsItem } from './scheduled-runs.js' */

/**
 * `open` remembers which collapsible parts the user expanded, so redrawing an item while
 * it streams keeps them as they were. `sender`, if given, names who sent a prompt another
 * agent sent (a subagent window knows: its parent, or an agent writing to it). `dataFiles` lets
 * the agent's own replies, and nothing else here, draw charts from the files they name
 * (markdown-dom.js): a prompt may hold text from elsewhere.
 * @typedef {{ tools: ReadonlyMap<string, ToolRun>, open: Set<string>, sender?: (item: Extract<Item, { kind: 'user' }>) => string, dataFiles?: boolean }} ItemContext
 */

/** One turn of a spinner, in ms (styles/omp.css `.omp-spin`). */
const SPIN_MS = 1400;
/**
 * A run still going shows a small spinner before it; how one ended shows in its colour. A work
 * line is redrawn with every event of its run: each new spinner takes up the page clock's phase,
 * so the spin carries on through the redraws instead of starting over each time.
 * @param {string} status
 */
function spinnerIf(status) {
  if (status !== 'running') return [];
  const spin = el('span', 'omp-spin');
  spin.style.animationDelay = `${-(performance.now() % SPIN_MS)}ms`;
  return [spin];
}
const NOTE_INLINE_CHARS = 200;

/** @param {Item} item @param {ItemContext} ctx @returns {HTMLElement} */
export function renderItem(item, ctx) {
  switch (item.kind) {
    case 'user': {
      const node = el('div', `omp-msg omp-user${item.byAgent ? ' is-agent' : ''}`);
      node.dataset.key = item.key;
      // The user's own prompts need no label (the band and its edge say it); another agent's do.
      if (item.byAgent) node.append(el('div', 'omp-role', ctx.sender?.(item) ?? 'another agent →'));
      // A scheduled prompt shows as its line, folded: the prompt itself, without the opening the
      // daemon sent it with, is a click away.
      const scheduled = item.byAgent ? null : readScheduled(item.text);
      if (scheduled) node.append(collapsible(ctx, item.key, 'omp-scheduled-prompt', scheduledLine(scheduled), () => [promptBody(scheduled.prompt, item.images)]));
      else node.append(promptBody(item.text, item.images));
      // The pane acts on it (omp/rewind.js); the user's own prompts can be reworded, not an agent's.
      if (!item.byAgent) {
        const rewind = button('omp-rewind-btn', 'Rewind');
        node.append(rewind);
      }
      return node;
    }
    case 'assistant': {
      // What the agent said on its way shows softer than its response (visibility.js).
      const node = el('div', `omp-msg omp-assistant${isNarration(item) ? ' is-narration' : ''}`);
      // Names the message for the annotations on its text (annotation-marks.js); every piece of it carries it.
      if (item.at !== null) node.dataset.at = String(item.at);
      // And for the paths in its text, which name the files its agent worked on nearest it (omp/tool-files.js).
      node.dataset.key = item.key;
      item.blocks.forEach((block, i) => node.append(renderBlock(block, `${item.key}:${i}`, ctx)));
      if (!item.ended && item.blocks.length === 0) node.append(statusLine('muted', '…'));
      if (item.errorMessage) node.append(statusLine('error', item.errorMessage));
      else if (item.stopReason === 'aborted') node.append(statusLine('muted', 'aborted'));
      else if (item.stopReason === 'length') node.append(statusLine('muted', 'stopped: output length limit'));
      return node;
    }
    case 'tool': {
      const run = ctx.tools.get(item.toolCallId);
      return toolCard(item.key, null, run, ctx);
    }
    case 'bash': {
      const node = el('div', `omp-bash is-${item.status}`);
      const head = el('div', 'omp-bash-head');
      head.append(...spinnerIf(item.status), el('code', 'omp-bash-cmd', `${item.language === 'bash' ? '$' : '>>>'} ${item.command}`));
      if (item.exitCode !== null && item.exitCode !== 0) head.append(statusLine('muted', `exit ${item.exitCode}`, 'span'));
      if (item.status === 'cancelled') head.append(statusLine('muted', 'cancelled', 'span'));
      node.append(head);
      if (item.output) node.append(el('pre', 'omp-pre', item.output));
      if (item.truncated) node.append(statusLine('muted', 'output truncated'));
      if (item.error) node.append(statusLine('error', item.error));
      return node;
    }
    case 'note': {
      // A slash command's multi-line output is the answer to what was asked: show it open.
      if (item.source === 'command' && item.detail) return el('pre', 'omp-pre omp-command-output', item.detail);
      const cls = `omp-note is-${item.level}${item.hidden ? ' is-hidden' : ''}`;
      const label = [item.source, item.text].filter(Boolean).join(': ');
      const [firstLine, ...moreLines] = label.split('\n');
      // A multi-line or very long note (omp's startup notice lists every tool) shows its
      // first line; the rest is one click away.
      const long = moreLines.length > 0 || firstLine.length > NOTE_INLINE_CHARS;
      if (!item.detail && !long) return el('div', cls, label);
      const detail = [long ? label : '', item.detail ?? ''].filter(Boolean).join('\n\n');
      return collapsible(ctx, item.key, cls, [clip(firstLine || item.source)], () => [el('pre', 'omp-pre', detail)]);
    }
    case 'unrecognised':
      return collapsible(ctx, item.key, 'omp-unrecognised', [`unrecognised: ${item.label}`], () => [el('pre', 'omp-pre', item.raw)]);
    case 'side': {
      // A `/btw` question and its answer, apart from the conversation, which neither joins.
      const node = el('div', `omp-side is-${item.status}`);
      const head = el('div', 'omp-side-head');
      head.append(...spinnerIf(item.status), el('span', 'omp-side-label', 'btw'), el('span', 'omp-side-question', item.question));
      node.append(head);
      if (item.answer) {
        const answer = el('div', 'omp-md omp-side-answer');
        answer.append(renderMarkdown(item.answer));
        node.append(answer);
      } else if (item.status === 'running') node.append(statusLine('muted', 'Thinking…'));
      if (item.status === 'error') node.append(statusLine('error', item.error ?? 'The question failed.'));
      else if (item.status === 'cancelled' || item.status === 'interrupted') node.append(statusLine('muted', item.answer ? 'Stopped.' : 'Stopped before it answered.'));
      return node;
    }
    case 'compaction':
      return renderCompaction(item, ctx);
  }
}

/** What the daemon's idle compaction (daemon/idle-compaction.js) says while it runs, and once it did. */
export const IDLE_COMPACTING = 'Compacting while idle, before the prompt cache expires…';
export const IDLE_COMPACTED = 'Compacted while idle, before the prompt cache expired · turn off in Config';

/**
 * What a compaction's line says while it runs and once it compacted, by why it ran; one read
 * from history (no cause) says what one near the limit does.
 * @type {Record<NonNullable<CompactionCause>, [string, string]>}
 */
const COMPACTION_SAYS = {
  limit: ['Compacting context…', 'Context compacted'],
  overflow: ['Context overflowed · compacting…', 'Context compacted'],
  incomplete: ['Reply cut short · compacting…', 'Context compacted'],
  asked: ['Compacting context…', 'Context compacted'],
  idle: [IDLE_COMPACTING, IDLE_COMPACTED],
};

/** How long something ran, to the second: `42s`, `1m 20s`, `1h 5m`. @param {number} ms */
function took(ms) {
  const s = Math.max(0, Math.floor(ms / 1000));
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  return m < 60 ? `${m}m ${s % 60}s` : `${Math.floor(m / 60)}h ${m % 60}m`;
}

/**
 * A compaction: a line across the transcript, what happened in its middle. While it runs, a
 * light sweeps in along the line from both sides, and the middle says how large the context is
 * and how long it has run (`tickCompactions` keeps that current: omp reports nothing more until
 * it is done). Once done, how far it shrank the context, the summary the agent now works from a
 * click away; one that failed says why a click away.
 * @param {CompactionItem} item @param {ItemContext} ctx @returns {HTMLElement}
 */
function renderCompaction(item, ctx) {
  const [running, compacted] = COMPACTION_SAYS[item.cause ?? 'limit'];
  const cls = `omp-compaction is-${item.status}`;
  /** @param {Node[]} head @param {(() => Node[]) | null} [body] */
  const line = (head, body = null) => {
    if (body) return collapsible(ctx, item.key, cls, head, body);
    const row = el('div', 'omp-compaction-head');
    row.append(...head);
    const node = el('div', cls);
    node.append(row);
    return node;
  };
  const title = (/** @type {string} */ text) => el('span', 'omp-compaction-title', text);
  const facts = (/** @type {string} */ text) => el('span', 'omp-compaction-facts', text);
  const { tokensBefore: before, tokensAfter: after, startedAt, endedAt, summary, error } = item;
  switch (item.status) {
    case 'running': {
      const head = [...spinnerIf('running'), title(running)];
      if (before !== null) head.push(facts(`${shortCount(before)} tokens`));
      if (startedAt !== null) {
        const time = el('span', 'omp-compaction-facts omp-compaction-time', took(Date.now() - startedAt));
        time.dataset.since = String(startedAt);
        head.push(time);
      }
      return line(head);
    }
    case 'done': {
      const head = [title(compacted)];
      if (before !== null) head.push(facts(after !== null ? `${shortCount(before)} → ${shortCount(after)} tokens` : `${shortCount(before)} tokens`));
      if (!summary) return line(head);
      return line(head, () => {
        const caption = ['Summary of the earlier conversation, which the agent works from now'];
        if (startedAt !== null && endedAt !== null) caption.push(`took ${took(endedAt - startedAt)}`);
        const text = el('div', 'omp-md omp-compaction-summary');
        text.append(renderMarkdown(summary));
        return [el('div', 'omp-compaction-caption', caption.join(' · ')), text];
      });
    }
    case 'failed':
      return line([title('Compaction failed')], error ? () => [el('div', 'omp-compaction-error', error)] : null);
    case 'aborted':
      return line([title('Compaction stopped')]);
    case 'skipped':
      return line([title('Compaction skipped')]);
  }
}

/**
 * Says again how long each compaction running under `root` has run.
 * @param {ParentNode} root
 */
export function tickCompactions(root) {
  for (const time of /** @type {NodeListOf<HTMLElement>} */ (root.querySelectorAll('.omp-compaction-time'))) time.textContent = took(Date.now() - Number(time.dataset.since));
}

/** A prompt's text, the files it was sent with as themselves (images as thumbnails), not as their paths. @param {string} message @param {number} [images] */
function promptBody(message, images = 0) {
  const body = el('div', 'omp-md');
  const { text, files } = splitAttachments(message);
  body.append(renderMarkdown(text, { files: true }));
  if (files.length) {
    const attached = el('div', 'omp-attachments');
    attached.append(...files.map(renderAttachment));
    body.append(attached);
  }
  if (images) body.append(statusLine('muted', `[${images} image${images === 1 ? '' : 's'}]`));
  return body;
}

/** What a prompt not yet in the conversation says of when it goes. */
const PENDING_SAYS = {
  steering: 'Pending · next step',
  followUp: 'Pending · after this turn',
  sending: 'Sending…',
  compacting: 'Sends once the context is compacted',
};

/**
 * A prompt not yet in the conversation, at the end of the transcript, as the prompt it will be,
 * dimmed, with when it goes beside it: one omp holds to send later (a steer reaches the agent at
 * its next step, a follow-up once the turn ends; Send now stops the step under way and sends it,
 * Cancel takes it back), or one sent that omp has yet to start on (`sending`, `compacting`: omp
 * compacts the conversation first). A continue reads as the `.` it was sent as, and a scheduled
 * prompt as its line.
 * @param {string} text @param {keyof typeof PENDING_SAYS} which @param {boolean} continues
 * @param {{ sendNow: () => void, cancel: () => void } | null} actions
 */
export function renderPending(text, which, continues, actions) {
  const node = el('div', `omp-msg omp-user is-pending${actions ? '' : ' is-sent'}`);
  const side = el('div', 'omp-pending-side');
  side.append(el('span', 'omp-pending-label', PENDING_SAYS[which]));
  if (actions) side.append(button('omp-pending-btn', 'Send now', actions.sendNow), button('omp-pending-btn', 'Cancel', actions.cancel));
  const scheduled = continues ? null : readScheduled(text);
  /** @type {HTMLElement} */
  let body;
  if (continues) body = el('div', 'omp-md', '. (continue)');
  else if (scheduled) {
    // Not a fold of the transcript's (nothing remembers it open): the prompt opens in place, for a look before Send now or Cancel.
    const line = el('summary', 'omp-scheduled-line');
    line.append(...scheduledLine(scheduled));
    body = el('details', 'omp-scheduled-prompt');
    body.append(line, promptBody(scheduled.prompt));
  } else body = promptBody(text);
  node.append(body, side);
  return node;
}

/** A scheduled prompt as one line: a clock, `Scheduled` (and `quiet`), then its title. @param {{ quiet: boolean, title: string }} scheduled */
const scheduledLine = ({ quiet, title }) => [clockIcon(), el('span', 'omp-scheduled-kind', quiet ? 'Scheduled · quiet' : 'Scheduled'), el('span', 'omp-scheduled-title', title)];

/**
 * A stretch of the agent's work as one line: how it went (still going, how many failed), how
 * many tool calls and which (`edit ×2`), opening to the thinking and tool calls themselves, and
 * the notes omp sent meanwhile but does not display. A stretch of thinking alone (`Thought`)
 * opens to the thought itself, not to a fold of its own. A stretch of those notes alone (as a
 * session starts: the tools omp mounted) says where they came from: `From omp · xdev`.
 * `live`: the turn is still running and this is its latest stretch, so the agent is still at it.
 * @param {WorkItem} work @param {ItemContext} ctx @param {boolean} [live] @returns {HTMLElement}
 */
export function renderWork(work, ctx, live = false) {
  /** @type {Array<{ name: string, status: ToolRun['status'] }>} */
  const calls = [];
  /** @type {string[]} */
  const notes = [];
  for (const part of work.parts) {
    if (part.kind === 'note') {
      if (!notes.includes(part.source)) notes.push(part.source);
      continue;
    }
    if (part.kind === 'tool') {
      const run = ctx.tools.get(part.toolCallId);
      calls.push({ name: run?.name || 'tool', status: run?.status ?? 'running' });
      continue;
    }
    for (const block of part.blocks) {
      if (block.kind !== 'toolCall') continue;
      const run = block.id ? ctx.tools.get(block.id) : undefined;
      calls.push({ name: run?.name || block.name || 'tool', status: run?.status ?? (block.id ? 'pending' : 'running') });
    }
  }
  const onlyNotes = notes.length > 0 && work.parts.every((p) => p.kind === 'note');
  const failed = calls.filter((c) => c.status === 'error').length;
  const going = !onlyNotes && (live || calls.some((c) => c.status === 'running') || work.parts.some((p) => p.kind === 'assistant' && !p.ended));
  /** Each run of one tool once, counted: `read, edit ×2, bash`. */
  const names = calls.reduce((/** @type {Array<{ name: string, n: number }>} */ acc, c) => {
    const last = acc.at(-1);
    if (last?.name === c.name) last.n++;
    else acc.push({ name: c.name, n: 1 });
    return acc;
  }, []);
  const label = onlyNotes
    ? `From omp · ${notes.join(', ')}`
    : calls.length
      ? `${going ? 'Working' : 'Worked'} · ${calls.length} step${calls.length === 1 ? '' : 's'} · ${names.map((n) => (n.n > 1 ? `${n.name} ×${n.n}` : n.name)).join(', ')}`
      : going
        ? 'Thinking'
        : 'Thought';
  const head = [...spinnerIf(going ? 'running' : ''), el('span', 'omp-work-summary', label)];
  if (failed) head.push(el('span', 'omp-work-failed', `${failed} failed`));
  /** @param {WorkItem['parts'][number]} part @returns {HTMLElement[]} */
  const show = (part) =>
    calls.length === 0 && part.kind === 'assistant'
      ? part.blocks.flatMap((b) => (b.kind === 'thinking' ? [el('div', 'omp-thinking-text', b.redacted ? 'Thinking (redacted)' : b.text)] : []))
      : [renderItem(part, ctx)];
  return collapsible(ctx, work.key, `omp-work${going ? ' is-running' : ''}`, head, () => work.parts.flatMap(show));
}

/**
 * Quiet scheduled runs in a row (scheduled-runs.js `foldQuietRuns`) as one line, as quiet as a
 * stretch of work: a clock, how many checks ran and between which times, and the first line of
 * the last one's answer, or a spinner while it is still going. A click opens it, the runs' own
 * items then following it, and another folds them again. The line shows which at once and tells
 * `onToggle`, so it keeps the focus while the transcript draws the runs, or takes them away.
 * @param {RunsItem} item @param {(open: boolean) => void} onToggle @returns {HTMLElement}
 */
export function renderRuns(item, onToggle) {
  const { runs } = item;
  const last = runs[runs.length - 1];
  const times = runs.flatMap((r) => (r.at === null ? [] : [timeOfDay(r.at)]));
  const span = times.length === 0 ? null : times[0] === times[times.length - 1] ? times[0] : `${times[0]}–${times[times.length - 1]}`;
  const label = [runs.length === 1 ? 'Quiet check' : `${runs.length} quiet checks`, span].filter(Boolean).join(' · ');
  const answer = el('span', 'omp-runs-answer');
  const head = button('omp-fold-head');
  head.append(clockIcon(), el('span', 'omp-runs-summary', label), ...spinnerIf(last.going ? 'running' : ''), answer);
  // Its line looks as a fold's does (`collapsible`), its runs following it rather than inside it.
  const node = el('div', 'omp-fold omp-runs');
  node.append(head);
  /** @param {boolean} open */
  const show = (open) => {
    node.classList.toggle('is-open', open);
    head.setAttribute('aria-expanded', String(open));
    answer.textContent = open ? 'fold again' : last.going ? 'running…' : last.answer ? clip(last.answer.trim().split('\n')[0]) : 'no answer';
  };
  show(item.open);
  head.addEventListener('click', () => {
    const open = !node.classList.contains('is-open');
    show(open);
    onToggle(open);
  });
  return node;
}

/**
 * A turn's decision review (omp/decisions.js), where the turn ends: the decisions the agent
 * took without its user, a sentence each, or that the review is under way or failed.
 * @param {Review} review @returns {HTMLElement}
 */
export function renderReview(review) {
  const node = el('section', `omp-decisions is-${review.status}`);
  if (review.status === 'pending') node.append(el('div', 'omp-decisions-head', 'Reviewing decisions…'));
  else if (review.status === 'failed') node.append(el('div', 'omp-decisions-head', `Decision review failed: ${review.error}`));
  else {
    const head = el('div', 'omp-decisions-head', 'Decided without you');
    const list = el('ol', 'omp-decisions-list');
    for (const decision of review.decisions) list.append(el('li', '', decision));
    node.setAttribute('aria-label', 'Decisions the agent took without you');
    node.append(head, list);
  }
  return node;
}

/** @param {Block} block @param {string} id @param {ItemContext} ctx @returns {HTMLElement} */
function renderBlock(block, id, ctx) {
  switch (block.kind) {
    case 'text': {
      const node = el('div', 'omp-md');
      node.append(renderMarkdown(block.text, { reply: id, files: true, dataFiles: ctx.dataFiles }));
      return node;
    }
    case 'thinking':
      return collapsible(ctx, id, 'omp-thinking', [block.redacted ? 'Thinking (redacted)' : 'Thinking'], () => [
        el('div', 'omp-thinking-text', block.text),
      ]);
    case 'toolCall':
      return toolCard(id, block, block.id ? ctx.tools.get(block.id) : undefined, ctx);
    case 'other':
      return collapsible(ctx, id, 'omp-unrecognised', [`[${block.type}]`], () => [el('pre', 'omp-pre', json(block.raw))]);
  }
}

/**
 * @param {string} id @param {Extract<Block, { kind: 'toolCall' }> | null} block
 * @param {ToolRun | undefined} run @param {ItemContext} ctx
 */
function toolCard(id, block, run, ctx) {
  const status = run?.status ?? (block?.id ? 'pending' : 'running');
  const name = run?.name || block?.name || 'tool';
  const args = run?.args ?? block?.args ?? null;
  const summary = run?.intent ?? block?.intent ?? (name === 'ask' ? askSummary(args) : null) ?? argsSummary(args) ?? (block?.argsText ? block.argsText.slice(0, 120) : '');
  const head = [...spinnerIf(status), el('span', 'omp-tool-name', name)];
  if (summary) head.push(el('span', 'omp-tool-summary', summary));
  return collapsible(ctx, `tool:${run?.id ?? id}`, `omp-tool is-${status}`, head, () => {
    /** @type {HTMLElement[]} */
    const parts = [];
    const argsText = args !== null ? json(args) : block?.argsText ?? '';
    if (argsText) parts.push(el('div', 'omp-label', 'input'), el('pre', 'omp-pre', argsText));
    if (run?.result !== null && run?.result !== undefined) {
      parts.push(el('div', 'omp-label', run.status === 'error' ? 'error' : 'result'), el('pre', 'omp-pre', run.result || '(empty)'));
    } else if (run?.output) {
      parts.push(el('div', 'omp-label', 'output'), el('pre', 'omp-pre', run.output));
    } else if (status === 'pending') {
      parts.push(statusLine('muted', 'no result'));
    }
    return parts;
  });
}

/**
 * A status line inside an item (how a reply ended, an exit code, an error), styled as a
 * transcript note.
 * @param {'muted' | 'error'} level @param {string} text @param {'div' | 'span'} [tag]
 */
const statusLine = (level, text, tag = 'div') => el(tag, `omp-note is-${level}`, text);

/** Folds made so far, numbering their bodies' ids (`aria-controls`). */
let folds = 0;

/**
 * A fold: a head that opens and closes it, and a body built only once it is first opened.
 * Not a `<details>`: Chrome walks the whole document to insert a closed one (its body is
 * `content-visibility: hidden`), 40–250 ms in a busy page, and the live work row is inserted
 * anew with every streaming draw; a button and a div cost what any element does.
 * @param {ItemContext} ctx @param {string} id @param {string} className
 * @param {Array<string | Node>} summary @param {() => Node[]} body
 */
function collapsible(ctx, id, className, summary, body) {
  const fold = el('div', `omp-fold ${className}`);
  const head = button('omp-fold-head');
  head.append(...summary);
  fold.append(head);
  /** @type {HTMLElement | null} */
  let inside = null;
  /** @param {boolean} open */
  const show = (open) => {
    fold.classList.toggle('is-open', open);
    head.setAttribute('aria-expanded', String(open));
    if (open && !inside) {
      inside = el('div', 'omp-fold-body');
      inside.id = `omp-fold-${++folds}`;
      inside.append(...body());
      fold.append(inside);
      head.setAttribute('aria-controls', inside.id);
    }
  };
  show(ctx.open.has(id));
  head.addEventListener('click', () => {
    const open = !fold.classList.contains('is-open');
    if (open) ctx.open.add(id);
    else ctx.open.delete(id);
    show(open);
  });
  return fold;
}

const SUMMARY_KEYS = ['command', 'path', 'file_path', 'pattern', 'query', 'url', 'paths'];

/** One-line summary of a tool's arguments. @param {unknown} args @returns {string | null} */
function argsSummary(args) {
  if (!args || typeof args !== 'object') return null;
  const record = /** @type {Record<string, unknown>} */ (args);
  if (typeof record.i === 'string') return record.i; // omp's per-call intent field
  for (const key of SUMMARY_KEYS) {
    const value = record[key];
    if (typeof value === 'string') return clip(value);
    if (Array.isArray(value)) return clip(value.join(' '));
  }
  const first = Object.values(record).find((v) => typeof v === 'string');
  return typeof first === 'string' ? clip(first) : null;
}

/** What an `ask` call asks: its form's first question, not the start of its HTML. @param {unknown} args */
function askSummary(args) {
  const html = args && typeof args === 'object' ? /** @type {Record<string, unknown>} */ (args).html : null;
  const question = typeof html === 'string' ? formQuestion(html) : null;
  return question ? clip(question) : null;
}

/** @param {string} text */
const clip = (text) => (text.length > 120 ? `${text.slice(0, 119)}…` : text).replace(/\s+/g, ' ');

/**
 * Where a response starts after the agent's work (visibility.js `responseStarts`): a quiet
 * label and a hairline across the transcript, so the answer stands apart from what led to it.
 * `coming`, for a message still coming in that may yet be one: the mark's room, nothing shown.
 * @param {boolean} [coming]
 */
export function renderResponseMark(coming = false) {
  return el('div', coming ? 'omp-response-mark is-coming' : 'omp-response-mark', 'Response');
}

/** Where the part of the conversation its user has not read starts (unread-line.js): the unread accent across the transcript, as Slack marks it. */
export function renderUnreadLine() {
  const line = el('div', 'omp-unread-line', 'New');
  line.setAttribute('role', 'separator');
  line.setAttribute('aria-label', 'Unread from here');
  return line;
}
