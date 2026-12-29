/** DOM for one transcript item of the agent pane, built from text nodes only. */
import { button, el } from '../ui/dom.js';
import { askIcon, checkIcon, clockIcon, codeIcon, crossIcon, fileIcon, pencilIcon, recapIcon, searchIcon } from '../ui/icons.js';
import { openOnHover } from '../ui/hover-menu.js';
import { errorMessage, json, shortCount } from '../ui/format.js';
import { formQuestion } from './html-form.js';
import { growMarkdown, renderAttachment, renderMarkdown } from './markdown-dom.js';
import { splitAttachments } from './message.js';
import { readScheduled } from './scheduled-runs.js';
import { isNarration } from './visibility.js';
import { timeOfDay } from '../timeline/time.js';
import { KINDS, elapsed } from './running-work.js';
import { KIND_ICONS } from './running-chips.js';
import { MAC } from './follow.js';
/** @import { Block, CompactionCause, CompactionItem, Item, ToolRun } from './transcript.js' */
/** @import { Review } from './decisions.js' */
/** @import { StepPart, WholeStep } from '../../daemon/wire.js' */
/** @import { TurnItem, WorkItem } from './visibility.js' */
/** @import { RunsItem } from './scheduled-runs.js' */

/**
 * `whole` reads what a phone was sent only the start of.
 * @typedef {{ tools: ReadonlyMap<string, ToolRun>, open: Set<string>, sender?: (item: Extract<Item, { kind: 'user' }>) => string, whole?: (part: StepPart) => Promise<WholeStep> }} ItemContext
 */

const SPIN_MS = 1400;
/** @param {string} status */
function spinnerIf(status) {
  if (status !== 'running') return [];
  const spin = el('span', 'omp-spin');
  spin.style.animationDelay = `${-(performance.now() % SPIN_MS)}ms`;
  return [spin];
}
const NOTE_INLINE_CHARS = 200;
/** What a note's source is called where the code's name for it would read as jargon. @type {Readonly<Record<string, string>>} */
const NOTE_NAMES = { stopped: 'Stopped', 'async-result': 'Finished in the background', 'async-notify': 'Background output' };
/** @param {string} source */
const noteName = (source) => NOTE_NAMES[source] ?? source;

/** @param {Item} item @param {ItemContext} ctx @param {HTMLElement | null} [drawn] the item's node before it changed: a reply of text keeps it, growing by what came in @returns {HTMLElement} */
export function renderItem(item, ctx, drawn = null) {
  switch (item.kind) {
    case 'user': {
      const node = el('div', `omp-msg omp-user${item.byAgent ? ' is-agent' : ''}`);
      node.dataset.key = item.key;
      if (item.byAgent) node.append(el('div', 'omp-role', ctx.sender?.(item) ?? 'another agent →'));
      const scheduled = item.byAgent ? null : readScheduled(item.text);
      if (scheduled) node.append(collapsible(ctx, item.key, 'omp-scheduled-prompt', scheduledLine(scheduled), () => [promptBody(scheduled.prompt, item.images)]));
      else node.append(promptBody(item.text, item.images));
      if (!item.byAgent) {
        const rewind = button('omp-rewind-btn', 'Rewind');
        node.append(rewind);
      }
      return node;
    }
    case 'assistant': {
      const node = drawn ?? el('div');
      node.className = `omp-msg omp-assistant${isNarration(item) ? ' is-narration' : ''}`;
      if (item.at !== null) node.dataset.at = String(item.at);
      node.dataset.key = item.key;
      const texts = item.blocks.every((block) => block.kind === 'text') ? [.../** @type {NodeListOf<HTMLElement>} */ (node.querySelectorAll(':scope > .omp-md'))].slice(0, item.blocks.length) : [];
      for (const child of [...node.children]) if (!texts.includes(/** @type {HTMLElement} */ (child))) child.remove();
      item.blocks.forEach((block, i) => {
        const body = renderBlock(block, `${item.key}:${i}`, ctx, texts[i]);
        if (body !== texts[i]) node.append(body);
      });
      if (!item.ended && item.blocks.length === 0) node.append(waitingDots());
      if (item.stopReason === 'aborted') node.append(statusLine('muted', 'Stopped'));
      else if (item.errorMessage) node.append(statusLine('error', item.errorMessage));
      else if (item.stopReason === 'length') node.append(statusLine('muted', 'Stopped: the reply reached its length limit'));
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
      if (item.source === 'command' && item.detail) return el('pre', 'omp-pre omp-command-output', item.detail);
      const cls = `omp-note is-${item.level}${item.hidden ? ' is-hidden' : ''}`;
      const label = [noteName(item.source), item.text].filter(Boolean).join(': ');
      const [firstLine, ...moreLines] = label.split('\n');
      const long = moreLines.length > 0 || firstLine.length > NOTE_INLINE_CHARS;
      if (!item.detail && !long) return el('div', cls, label);
      const detail = [long ? label : '', item.detail ?? ''].filter(Boolean).join('\n\n');
      return collapsible(ctx, item.key, cls, [clip(firstLine || item.source)], () => [el('pre', 'omp-pre', detail)]);
    }
    case 'unrecognised':
      return collapsible(ctx, item.key, 'omp-unrecognised', [`unrecognised: ${item.label}`], () => [el('pre', 'omp-pre', item.raw)]);
    case 'answer': {
      const node = el('div', 'omp-msg omp-answer');
      if (item.outcome !== 'answered') {
        node.append(el('div', 'omp-answer-none', item.outcome === 'cancelled' ? 'You dismissed the question' : 'The question timed out unanswered'));
        return node;
      }
      for (const { question, picked } of item.answers) {
        const row = el('div', 'omp-answer-row');
        if (question) row.append(el('span', 'omp-answer-question', question));
        for (const choice of picked) {
          const chip = el('span', 'omp-answer-chip');
          chip.append(checkIcon(), choice);
          row.append(chip);
        }
        node.append(row);
      }
      if (item.note) {
        const note = el('p', 'omp-answer-note');
        note.append(el('span', 'omp-answer-note-label', 'Note'), item.note);
        node.append(note);
      }
      return node;
    }
    case 'side': {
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

/** @type {Record<NonNullable<CompactionCause>, [string, string]>} */
const COMPACTION_SAYS = {
  limit: ['Compacting context…', 'Context compacted'],
  overflow: ['Context overflowed · compacting…', 'Context compacted'],
  incomplete: ['Reply cut short · compacting…', 'Context compacted'],
  asked: ['Compacting context…', 'Context compacted'],
  idle: ['Compacting while idle…', 'Compacted while idle'],
  cold: ['Compacting on resume…', 'Compacted on resume, as the prompt cache had expired'],
  switch: ['Compacting for the new model…', 'Compacted on model switch'],
};

/** @param {number} ms */
function took(ms) {
  const s = Math.max(0, Math.floor(ms / 1000));
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  return m < 60 ? `${m}m ${s % 60}s` : `${Math.floor(m / 60)}h ${m % 60}m`;
}

/** @param {CompactionItem} item @param {ItemContext} ctx @returns {HTMLElement} */
function renderCompaction(item, ctx) {
  const [running, compacted] = COMPACTION_SAYS[item.cause ?? 'limit'];
  const cls = `omp-compaction is-${item.status}`;
  /** @param {Node[]} words @param {(() => Node[]) | null} [body] @param {Node[]} [lead] */
  const line = (words, body = null, lead = []) => {
    // One run of text, so a narrow window wraps it as a sentence rather than squeezing its parts side by side.
    const text = el('span', 'omp-compaction-text');
    text.append(...words);
    const head = [...lead, text];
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
      const head = [title(running)];
      if (before !== null) head.push(facts(`${shortCount(before)} tokens`));
      if (startedAt !== null) {
        const time = el('span', 'omp-compaction-facts omp-compaction-time', took(Date.now() - startedAt));
        time.dataset.since = String(startedAt);
        head.push(time);
      }
      return line(head, null, spinnerIf('running'));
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

/** @param {ParentNode} root */
export function tickCompactions(root) {
  for (const time of /** @type {NodeListOf<HTMLElement>} */ (root.querySelectorAll('.omp-compaction-time'))) time.textContent = took(Date.now() - Number(time.dataset.since));
}

/** @param {string} message @param {number} [images] */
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

const PENDING_SAYS = {
  steering: 'Goes in after this step',
  followUp: 'Queued for when this turn ends',
  sending: 'Sending…',
  compacting: 'Sends once the context is compacted',
};

/**
 * A message omp holds for later, or one it has yet to take: dimmed, with what it waits for under it.
 * @param {string} text
 * @param {keyof typeof PENDING_SAYS} which
 * @param {boolean} continues
 * @param {{ sendNow?: () => void, edit?: () => void, cancel: () => void } | null} actions
 */
export function renderPending(text, which, continues, actions) {
  const node = el('div', `omp-msg omp-user is-pending${actions ? '' : ' is-sent'}`);
  const side = el('div', 'omp-pending-side');
  side.append(el('span', 'omp-pending-label', PENDING_SAYS[which]));
  /** @param {string} label @param {string} key @param {() => void} press */
  const keyed = (label, key, press) => {
    const b = button('omp-pending-btn', label, press);
    b.append(el('kbd', 'omp-pending-key', key));
    return b;
  };
  if (actions?.sendNow) side.append(keyed('Send now', MAC ? '⌘↵' : 'Ctrl+↵', actions.sendNow));
  if (actions?.edit) side.append(keyed('Edit', '↑', actions.edit));
  if (actions) {
    const remove = button('omp-pending-btn omp-pending-remove', '', actions.cancel);
    remove.append(crossIcon());
    remove.setAttribute('aria-label', 'Remove the queued message');
    side.append(remove);
  }
  const scheduled = continues ? null : readScheduled(text);
  /** @type {HTMLElement} */
  let body;
  if (continues) body = el('div', 'omp-md', '. (continue)');
  else if (scheduled) {
    const line = el('summary', 'omp-scheduled-line');
    line.append(...scheduledLine(scheduled));
    body = el('details', 'omp-scheduled-prompt');
    body.append(line, promptBody(scheduled.prompt));
  } else body = promptBody(text);
  node.append(body, side);
  return node;
}

/** @param {{ quiet: boolean, title: string }} scheduled */
const scheduledLine = ({ quiet, title }) => [clockIcon(), el('span', 'omp-scheduled-kind', quiet ? 'Scheduled · quiet' : 'Scheduled'), el('span', 'omp-scheduled-title', title)];

/** The step chip the pointer rests on and where, so a group drawn again under it opens that chip's list again. @type {{ id: string, x: number, y: number } | null} */
let pointed = null;

/** @param {WorkItem} work @param {ItemContext} ctx @param {boolean} [live] @returns {HTMLElement} */
export function renderWork(work, ctx, live = false) {
  /** @type {Step[]} */
  const calls = [];
  /** @type {string[]} */
  const notes = [];
  for (const part of work.parts) {
    if (part.kind === 'note') {
      if (!notes.includes(part.source)) notes.push(part.source);
      continue;
    }
    if (part.kind === 'tool') {
      calls.push(stepOf(null, ctx.tools.get(part.toolCallId)));
      continue;
    }
    for (const block of part.blocks) if (block.kind === 'toolCall') calls.push(stepOf(block, block.id ? ctx.tools.get(block.id) : undefined));
  }
  const onlyNotes = notes.length > 0 && work.parts.every((p) => p.kind === 'note');
  const going = !onlyNotes && (live || calls.some((c) => c.status === 'running') || work.parts.some((p) => p.kind === 'assistant' && !p.ended));
  /** The steps under each mark their chip shows, in the order each mark first ran, its failed steps apart. @type {Map<unknown, { ok: Step[], failed: Step[] }>} */
  const marks = new Map();
  for (const step of calls) {
    const key = stepIcon(step.name) ?? step.name;
    const group = marks.get(key) ?? { ok: [], failed: [] };
    (step.status === 'error' ? group.failed : group.ok).push(step);
    marks.set(key, group);
  }
  /** @type {HTMLElement[]} */
  const lists = [];
  const thought = onlyNotes || calls.length ? null : firstThought(work.parts);
  const label = onlyNotes ? `From omp · ${notes.map(noteName).join(', ')}` : calls.length ? (going ? 'Working' : 'Worked') : (thought ?? 'Thinking');
  const head = [...spinnerIf(going ? 'running' : ''), el('span', thought ? 'omp-work-summary omp-thought-line' : 'omp-work-summary', label)];
  if (calls.length) {
    const chips = el('span', 'omp-step-chips');
    const said = [...marks.values()].map(({ ok, failed }) => {
      const steps = [...ok, ...failed];
      const names = [...new Set(steps.map((s) => s.name))].join('/');
      return `${steps.length > 1 ? `${names} ×${steps.length}` : names}${failed.length ? `, ${failed.length} failed` : ''}`;
    });
    chips.setAttribute('aria-label', `${calls.length} step${calls.length === 1 ? '' : 's'}: ${said.join('; ')}`);
    /** A chip for steps under one mark, listing them while the pointer rests on it. @param {Step[]} steps @param {boolean} failed @param {string} id */
    const chip = (steps, failed, id) => {
      const { name } = steps[0];
      const node = el('span', failed ? 'omp-step-chip is-failed' : 'omp-step-chip');
      node.setAttribute('aria-hidden', 'true');
      node.append(stepIcon(name) ? stepMark(name) : el('span', 'omp-step-chip-name', name), el('span', 'omp-step-chip-count', String(steps.length)));
      const list = el('div', 'omp-step-list');
      list.popover = 'auto';
      list.addEventListener('beforetoggle', () => {
        if (list.childElementCount) return;
        for (const step of steps) {
          const row = el('div', `omp-step-row is-${step.status}`);
          row.append(...stepLine(step));
          list.append(row);
        }
      });
      const hover = openOnHover({ toggle: node, menu: list });
      node.addEventListener('pointermove', (e) => {
        if (e.pointerType === 'mouse') pointed = { id, x: e.clientX, y: e.clientY };
      });
      node.addEventListener('pointerleave', () => {
        if (pointed?.id === id) pointed = null;
      });
      // A step ending draws its group again under a still pointer, which fires no pointerenter.
      if (pointed?.id === id) {
        const { x, y } = pointed;
        requestAnimationFrame(() => node.isConnected && node.contains(document.elementFromPoint(x, y)) && hover.enter());
      }
      lists.push(list);
      return node;
    };
    // A mark's failed steps split into a red chip of their own, so a lone failure is just its chip in red.
    [...marks.values()].forEach(({ ok, failed }, i) => {
      if (ok.length) chips.append(chip(ok, false, `${work.key}|${i}`));
      if (failed.length) chips.append(chip(failed, true, `${work.key}|${i}|failed`));
    });
    head.push(chips);
  }
  /** @param {WorkItem['parts'][number]} part @returns {HTMLElement[]} */
  const show = (part) =>
    calls.length === 0 && part.kind === 'assistant'
      ? part.blocks.flatMap((b) => (b.kind === 'thinking' ? thinkingText(b, ctx) : []))
      : [renderItem(part, ctx)];
  const fold = collapsible(ctx, work.key, `omp-work${going ? ' is-running' : ''}`, head, () => work.parts.flatMap(show));
  // Beside the head, not in it: a click in a list must not fold the steps.
  fold.append(...lists);
  return fold;
}

/**
 * A step that is only thinking reads as its thinking's first line, without Markdown marks.
 * @param {WorkItem['parts']} parts @returns {string | null}
 */
function firstThought(parts) {
  for (const part of parts) {
    if (part.kind !== 'assistant') continue;
    for (const block of part.blocks) {
      if (block.kind !== 'thinking') continue;
      if (block.redacted) return 'Thinking (redacted)';
      const line = block.text.split('\n').find((l) => l.trim());
      if (line) return line.replace(/^\s*(?:#+\s*|[-*]\s+|>\s*)/, '').replace(/\*\*|__|`/g, '').trim();
    }
  }
  return null;
}

/** Three dots in turn, while a reply has begun but shows nothing yet. */
function waitingDots() {
  const dots = el('div', 'omp-waiting');
  dots.setAttribute('role', 'status');
  dots.setAttribute('aria-label', 'Working');
  dots.append(el('i'), el('i'), el('i'));
  return dots;
}

/** @param {TurnItem} turn @param {ItemContext} ctx */
export function renderTurn(turn, ctx) {
  const label = [turn.ms === null || turn.ms < 1000 ? 'Worked' : `Worked for ${elapsed(turn.ms)}`, turn.steps ? `${turn.steps} step${turn.steps === 1 ? '' : 's'}` : null].filter(Boolean).join(' · ');
  const head = [el('span', 'omp-work-summary', label), el('span', 'omp-turn-chevron', '›')];
  return collapsible(ctx, turn.key, 'omp-turn', head, () => turn.parts.map((p) => (p.kind === 'work' ? renderWork(p, ctx) : renderItem(p, ctx))));
}

/** @param {RunsItem} item @param {(open: boolean) => void} onToggle @returns {HTMLElement} */
export function renderRuns(item, onToggle) {
  const { runs } = item;
  const last = runs[runs.length - 1];
  const times = runs.flatMap((r) => (r.at === null ? [] : [timeOfDay(r.at)]));
  const span = times.length === 0 ? null : times[0] === times[times.length - 1] ? times[0] : `${times[0]}–${times[times.length - 1]}`;
  const label = [runs.length === 1 ? 'Quiet check' : `${runs.length} quiet checks`, span].filter(Boolean).join(' · ');
  const answer = el('span', 'omp-runs-answer');
  const head = button('omp-fold-head');
  head.append(clockIcon(), el('span', 'omp-runs-summary', label), ...spinnerIf(last.going ? 'running' : ''), answer);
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

/** @param {Review} review @returns {HTMLElement} */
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

/** @param {Block} block @param {string} id @param {ItemContext} ctx @param {HTMLElement} [text] the node a text block is drawn in already @returns {HTMLElement} */
function renderBlock(block, id, ctx, text = el('div', 'omp-md')) {
  switch (block.kind) {
    case 'text':
      growMarkdown(text, block.text, { reply: id, files: true, dataFiles: true });
      return text;
    case 'thinking':
      return collapsible(ctx, id, 'omp-thinking', [block.redacted ? 'Thinking (redacted)' : 'Thinking'], () => thinkingText(block, ctx));
    case 'toolCall':
      return toolCard(id, block, block.id ? ctx.tools.get(block.id) : undefined, ctx);
    case 'other':
      return collapsible(ctx, id, 'omp-unrecognised', [`[${block.type}]`], () => [el('pre', 'omp-pre', json(block.raw))]);
  }
}

/** Between two reads of a step that is still running. */
const READ_PAUSE_MS = 1500;
/** For a call's end and its result message, which come together, to be read at once. */
const ENDING_MS = 100;

/**
 * A step of which a phone was sent only the start. `cut` is 0 once it is whole; `take` is given what was read, and `cut` as it was when asked for.
 * @typedef {{ ctx: ItemContext, part: StepPart, body: () => HTMLElement[], cut: () => number, running: () => boolean, take: (whole: WholeStep, asked: number) => void }} CutStep
 */

/** By run or thought, as a step is drawn anew while a read of it is under way. @type {WeakMap<object, (step: CutStep) => HTMLElement[]>} */
const readers = new WeakMap();

/** @param {object} of @param {CutStep} step @returns {HTMLElement[]} its body, kept up to date while it is in sight */
function readWhole(of, step) {
  let draw = readers.get(of);
  if (!draw) readers.set(of, (draw = createReader()));
  return draw(step);
}

/** Reads a step one read at a time: a running one as it grows, then once more as it ends. */
function createReader() {
  /** @type {CutStep} */
  let step;
  /** @type {HTMLElement[]} */
  let nodes = [];
  /** @type {HTMLElement | null} */
  let note = statusLine('muted', 'Reading the rest…');
  let reading = false;
  /** @type {number | null} */
  let readAt = null;
  /** @type {ReturnType<typeof setTimeout> | undefined} */
  let timer;
  /** @type {IntersectionObserver | null} */
  let sight = null;

  const body = () => [...step.body(), ...(note ? [note] : [])];

  function plan() {
    if (reading) return;
    clearTimeout(timer);
    timer = setTimeout(waitForSight, readAt === null ? 0 : step.running() ? Math.max(0, readAt + READ_PAUSE_MS - performance.now()) : ENDING_MS);
  }

  /** Reads on once the step is in sight: not folded away, scrolled off, drawn over by a newer copy or on a hidden page. One just opened is, or about to be. */
  function waitForSight() {
    if (reading) return;
    sight?.disconnect();
    if (document.hidden) return document.addEventListener('visibilitychange', waitForSight, { once: true });
    if (readAt === null) return readOn();
    const shown = nodes[0].parentElement;
    // Off the page for good: a copy drawn later plans its own reads.
    if (!shown?.isConnected) return;
    sight = new IntersectionObserver((entries) => {
      if (!entries[entries.length - 1].isIntersecting) return;
      sight?.disconnect();
      if (document.hidden) waitForSight();
      else readOn();
    });
    sight.observe(shown);
  }

  function readOn() {
    if (step.cut()) return void read();
    readAt = performance.now();
    if (step.running()) plan();
  }

  async function read() {
    const asked = step.cut();
    let failed = false;
    reading = true;
    try {
      const whole = await step.ctx.whole?.(step.part);
      if (whole) step.take(whole, asked);
      note = null;
    } catch (err) {
      failed = true;
      note = statusLine('error', `Could not read the rest: ${errorMessage(err)}`);
    }
    reading = false;
    readAt = performance.now();
    redraw();
    if (step.running() || (step.cut() && !failed)) plan();
  }

  /** In place, so an output the user has scrolled stays where it is. */
  function redraw() {
    const was = nodes;
    nodes = body().map((node, i) => {
      const old = was[i];
      if (node === old || old?.className !== node.className || old === note) return node;
      if (old.textContent !== node.textContent) old.textContent = node.textContent;
      return old;
    });
    was[was.length - 1].after(...nodes.filter((node) => !was.includes(node)));
    for (const node of was) if (!nodes.includes(node)) node.remove();
  }

  return (/** @type {CutStep} */ now) => {
    step = now;
    nodes = body();
    plan();
    return nodes;
  };
}

/** @param {Extract<Block, { kind: 'thinking' }>} block @param {ItemContext} ctx */
function thinkingText(block, ctx) {
  const body = () => [el('div', 'omp-thinking-text', block.redacted ? 'Thinking (redacted)' : block.text)];
  if (!block.cut) return body();
  const take = (/** @type {WholeStep} */ { text }) => {
    block.text = text;
    delete block.cut;
  };
  return readWhole(block, { ctx, part: { thought: block.cut }, body, cut: () => (block.cut ? 1 : 0), running: () => false, take });
}

/**
 * @param {string} id
 * @param {Extract<Block, { kind: 'toolCall' }> | null} block
 * @param {ToolRun | undefined} run
 * @param {ItemContext} ctx
 */
function toolCard(id, block, run, ctx) {
  const step = stepOf(block, run);
  const body = () => {
    /** @type {HTMLElement[]} */
    const parts = [];
    const args = run?.args ?? block?.args ?? null;
    const argsText = args !== null ? json(args) : block?.argsText ?? '';
    if (argsText) parts.push(el('div', 'omp-label', 'input'), el('pre', 'omp-pre', argsText));
    if (run?.result !== null && run?.result !== undefined) {
      parts.push(el('div', 'omp-label', run.status === 'error' ? 'error' : 'result'), el('pre', 'omp-pre', run.result || '(empty)'));
    } else if (run?.output) {
      parts.push(el('div', 'omp-label', 'output'), el('pre', 'omp-pre', run.output));
    } else if (step.status === 'pending') {
      parts.push(statusLine('muted', 'no result'));
    }
    return parts;
  };
  return collapsible(ctx, `tool:${run?.id ?? id}`, `omp-tool is-${step.status}`, stepLine(step), () => {
    const running = () => run?.status === 'running';
    if (!run || !(run.cut || (running() && readers.has(run)))) return body();
    /** @type {CutStep['take']} */
    const take = ({ args, text }, asked) => {
      run.args = args;
      if (run.result === null) run.output = text;
      else if (run.cut === asked) run.result = text;
      if (run.cut === asked) run.cut = 0;
    };
    return readWhole(run, { ctx, part: { call: run.id }, body, cut: () => run.cut, running, take });
  });
}

/** @typedef {{ name: string, status: ToolRun['status'], intent: string | null, argument: string | null, ms: number | null }} Step */

/** What one tool call is, from its call and its run, either of which may not have arrived yet. @param {Extract<Block, { kind: 'toolCall' }> | null} block @param {ToolRun | undefined} run @returns {Step} */
function stepOf(block, run) {
  const name = run?.name || block?.name || 'tool';
  const args = run?.args ?? block?.args ?? null;
  const intent = run?.intent ?? block?.intent ?? (name === 'ask' ? askSummary(args) : null);
  const argument = intent ? null : argsSummary(args) ?? (block?.argsText ? clip(block.argsText) : null);
  const ms = run?.startedAt && run.endedAt ? run.endedAt - run.startedAt : null;
  return { name, status: run?.status ?? (block?.id ? 'pending' : 'running'), intent, argument, ms };
}

/** A step's line: its mark, its name, what it does, and how it ended. @param {Step} step @returns {HTMLElement[]} */
function stepLine({ name, status, intent, argument, ms }) {
  const line = [stepMark(name), el('span', 'omp-tool-name', name)];
  if (intent) line.push(el('span', 'omp-tool-summary', intent));
  else if (argument) line.push(el('code', 'omp-tool-summary is-argument', argument));
  const end = el('span', 'omp-tool-end', [status === 'error' ? 'failed' : '', ms === null ? '' : stepTime(ms)].filter(Boolean).join(' · '));
  end.append(...spinnerIf(status));
  line.push(end);
  return line;
}

/** Marks for single tools, before the mark of the window their kind opens in (running-chips.js). @type {Readonly<Partial<Record<string, () => SVGElement>>>} */
const STEP_ICONS = {
  read: fileIcon,
  write: pencilIcon,
  edit: pencilIcon,
  ast_edit: pencilIcon,
  grep: searchIcon,
  glob: searchIcon,
  find: searchIcon,
  ast_grep: searchIcon,
  web_search: searchIcon,
  wait: clockIcon,
  todo: recapIcon,
  ask: askIcon,
  eval: codeIcon,
};

/** @param {string} name @returns {(() => SVGElement) | undefined} */
const stepIcon = (name) => STEP_ICONS[name] ?? KIND_ICONS[KINDS[name]];

/** @param {string} name */
function stepMark(name) {
  const icon = stepIcon(name);
  const mark = el('span', 'omp-tool-mark', icon ? undefined : '•');
  if (icon) mark.append(icon());
  mark.setAttribute('aria-hidden', 'true');
  return mark;
}

/** A step under a second shows no time: nearly every read or edit is one. @param {number} ms */
const stepTime = (ms) => (ms < 1000 ? '' : ms < 10_000 ? `${(ms / 1000).toFixed(1)}s` : took(ms));

/** @param {'muted' | 'error'} level @param {string} text @param {'div' | 'span'} [tag] */
const statusLine = (level, text, tag = 'div') => el(tag, `omp-note is-${level}`, text);

let folds = 0;

/**
 * @param {ItemContext} ctx
 * @param {string} id
 * @param {string} className
 * @param {Array<string | Node>} summary
 * @param {() => Node[]} body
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

/** @param {unknown} args @returns {string | null} */
function argsSummary(args) {
  if (!args || typeof args !== 'object') return null;
  const record = /** @type {Record<string, unknown>} */ (args);
  if (typeof record.i === 'string') return record.i;
  for (const key of SUMMARY_KEYS) {
    const value = record[key];
    if (typeof value === 'string') return clip(value);
    if (Array.isArray(value)) return clip(value.join(' '));
  }
  const first = Object.values(record).find((v) => typeof v === 'string');
  return typeof first === 'string' ? clip(first) : null;
}

/** @param {unknown} args */
function askSummary(args) {
  const html = args && typeof args === 'object' ? /** @type {Record<string, unknown>} */ (args).html : null;
  const question = typeof html === 'string' ? formQuestion(html) : null;
  return question ? clip(question) : null;
}

/** @param {string} text */
const clip = (text) => (text.length > 120 ? `${text.slice(0, 119)}…` : text).replace(/\s+/g, ' ');

/** @param {boolean} [coming] */
export function renderResponseMark(coming = false) {
  return el('div', coming ? 'omp-response-mark is-coming' : 'omp-response-mark', 'Response');
}

export function renderUnreadLine() {
  const line = el('div', 'omp-unread-line', 'New');
  line.setAttribute('role', 'separator');
  line.setAttribute('aria-label', 'Unread from here');
  return line;
}
