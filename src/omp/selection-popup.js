/** Actions on highlighted transcript text. */
import { button, el, iconButton } from '../ui/dom.js';
import { crossIcon } from '../ui/icons.js';
import { autosize } from '../ui/autosize.js';
import { renderMarkdown } from './markdown-dom.js';
import { snapToWords } from '../ui/word-snap.js';
import { withMentions } from './file-suggest.js';
import { onSelectionIn } from './selection-watch.js';
import { MAC } from './follow.js';
import { locate, sameWords, underlineCode } from './annotation-marks.js';
/** @import { SideAnswer } from './transcript.js' */
/** @import { ListDir } from './file-suggest.js' */
/** @import { Anchor } from './annotation-marks.js' */
/** @import { Annotation, AnnotationPatch, AnnotationQA, NewAnnotation } from '../../daemon/annotations.js' */

const GAP_PX = 6;
const EDGE_PX = 8;
const INPUT_MAX_PX = 320;
/** On a touch screen, so the reply stays in view over the keyboard. */
const TOUCH_INPUT_MAX_PX = 120;
const BLOCK = '.omp-md > *, .gh-item-body > *, .gh-line, .gh-thread';
const ASK_KEY = MAC ? '⌥↵' : 'Alt+↵';
/** Where a tap picks a sentence: an agent's reply, not a control in it. */
const REPLY = '.omp-assistant > .omp-md';
const CONTROL = 'a[href], button, input, textarea, select, summary, label, [tabindex], [role="button"], .md-pr-ref, .md-file-ref, .md-wiki-link, .omp-quote-panel';
/** What a sentence keeps to: it never runs on into the next paragraph, item or cell. */
const SENTENCE_BLOCK = 'p, li, td, th, h1, h2, h3, h4, h5, h6, pre, dt, dd';
const SENTENCES = new Intl.Segmenter(undefined, { granularity: 'sentence' });
/** What an open box is about: the box takes the selection, so the passage is marked instead. One for every window. */
let pending = /** @type {Highlight | null} */ (null);
/** @param {Range} range */
function markPending(range) {
  if (!pending) CSS.highlights.set('omp-quote-pending', (pending = new Highlight()));
  pending.add(range);
  underlineCode('omp-quote-pending', pending);
}
/** @param {Range} range */
function unmarkPending(range) {
  if (!pending?.delete(range)) return;
  underlineCode('omp-quote-pending', pending);
}

/** `before`: a control's text (a block's Copy) just ahead of it, which no tap picks but a quote across it keeps, as a selection does, so its mark still matches. */
/** @typedef {{ range: Range, text: string, run: number, before: string }} Sentence */

/**
 * A reply's sentences in order, each within one run of its block's text.
 * @param {Element} reply
 * @returns {Sentence[]}
 */
function sentencesOf(reply) {
  /** @type {Sentence[]} */
  const out = [];
  /** @type {Text[]} */
  let nodes = [];
  /** @type {Element | null} */
  let block = null;
  let run = 0;
  let before = '';
  const flush = () => {
    const text = nodes.map((n) => n.data).join('');
    /** @param {number} at @returns {[Text, number]} */
    const point = (at) => {
      for (const node of nodes) {
        if (at <= node.length) return [node, at];
        at -= node.length;
      }
      const last = nodes[nodes.length - 1];
      return [last, last.length];
    };
    for (const { segment, index } of SENTENCES.segment(text)) {
      const start = index + (segment.length - segment.trimStart().length);
      const end = index + segment.trimEnd().length;
      if (end <= start) continue;
      const range = document.createRange();
      range.setStart(...point(start));
      range.setEnd(...point(end));
      out.push({ range, text: text.slice(start, end), run, before });
      before = '';
    }
    nodes = [];
    run++;
  };
  const skip = { acceptNode: (/** @type {Node} */ n) => (n.parentElement?.closest('.omp-quote-panel') ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT) };
  for (const md of reply.querySelectorAll(':scope > .omp-md')) {
    const walker = document.createTreeWalker(md, NodeFilter.SHOW_TEXT, skip);
    for (let n = /** @type {Text | null} */ (walker.nextNode()); n; n = /** @type {Text | null} */ (walker.nextNode())) {
      if (n.parentElement?.closest('button')) {
        if (nodes.length) flush();
        block = null;
        before += n.data;
        continue;
      }
      const own = n.parentElement?.closest(SENTENCE_BLOCK) ?? md;
      if (own !== block && nodes.length) flush();
      block = own;
      nodes.push(n);
    }
    if (nodes.length) flush();
    block = null;
  }
  return out;
}

/** @param {number} x @param {number} y @returns {{ node: Node, offset: number } | null} */
function caretAt(x, y) {
  if (document.caretPositionFromPoint) {
    const at = document.caretPositionFromPoint(x, y);
    return at && { node: at.offsetNode, offset: at.offset };
  }
  const at = document.caretRangeFromPoint(x, y);
  return at && { node: at.startContainer, offset: at.startOffset };
}

/**
 * The sentence at a point of the reply text `md`: the one under it or, past the last one or where no
 * text is, the nearest.
 * @param {readonly Sentence[]} list @param {Element} md @param {number} x @param {number} y
 */
function sentenceAt(list, md, x, y) {
  const caret = caretAt(x, y);
  const under = caret && md.contains(caret.node) ? list.findIndex((s) => s.range.comparePoint(caret.node, caret.offset) <= 0) : -1;
  if (under !== -1) return under;
  let nearest = -1;
  let least = Infinity;
  list.forEach((s, i) => {
    for (const r of s.range.getClientRects()) {
      const away = Math.hypot(Math.max(r.left - x, 0, x - r.right), Math.max(r.top - y, 0, y - r.bottom));
      if (away < least) [nearest, least] = [i, away];
    }
  });
  return nearest;
}

/** The first and last of `list` that `range` reaches into; null when none. @param {readonly Sentence[]} list @param {Range} range */
function spanOf(list, range) {
  const within = (/** @type {Sentence} */ s) => s.range.compareBoundaryPoints(Range.START_TO_END, range) === 1 && s.range.compareBoundaryPoints(Range.END_TO_START, range) === -1;
  const lo = list.findIndex(within);
  return lo === -1 ? null : { lo, hi: list.findLastIndex(within) };
}

/**
 * @typedef {{
 *   send(quote: string, question: string, topic?: string): Promise<{ id: string, turn: number } | { error: string }>,
 *   answers(id: string): SideAnswer[] | undefined,
 *   cancel(id: string): void,
 * }} SideQuestions
 */
/** @typedef {{ queue(quote: string, question: string, cite: string | null): void }} QueuedQuestions */

/**
 * @typedef {{
 *   anchor(range: Range, quote: string): Anchor | null,
 *   add(annotation: NewAnnotation): Promise<string | null>,
 *   update(id: string, patch: AnnotationPatch): Promise<void>,
 *   remove(id: string): Promise<void>,
 * }} AnnotationStore
 */

/**
 * @typedef {{ question: string, topic: string | null, turn: number | null, error: string | null, kept: AnnotationQA | null }} Asked
 */
/** A comment or question typed by a quote and not sent: the quote, its anchor, and the text. @typedef {{ quote: string, at: number, occurrence: number, text: string }} Pending */

/**
 * @param {{
 *   host: HTMLElement,
 *   transcript: HTMLElement,
 *   onComment?: (quote: string, comment: string, cite: string | null, anchor: Anchor | null) => void,
 *   ask: SideQuestions | QueuedQuestions,
 *   cite?: (range: Range) => string | null,
 *   listDir?: ListDir,
 *   annotations?: AnnotationStore,
 *   dock?: HTMLElement,
 *   tapDock?: HTMLElement,
 *   canAsk?: () => boolean,
 *   onDraft?: () => void,
 * }} options `host`: the positioned element the box floats in; `transcript`: where selections
 * count, and where the box goes; `cite` says where a selection is, for the comment or question
 * on it (e.g. a file and its lines); `listDir`, if given, lists the folders `@` paths typed in
 * the box name, to suggest their entries; `annotations` keeps comments (with `anchor`, handed to
 * `onComment`) and questions, and edits them; without `onComment`, only Ask is offered; `dock`,
 * if given, is where the box goes instead of into the transcript; `canAsk`, if given, says
 * whether Ask is offered now (an agent without side questions has none); `onDraft`, if given,
 * hears what a box holds unsent change: typing in it, or its opening or closing (`drafted`,
 * `pending`; `restore` reopens one kept from before).
 * A selection gets a box at once, focused, where ⌘C still copies the selection: Enter comments,
 * ⌥↵ asks. Given `tapDock` (a touch screen), a selection is left to the system's own
 * menu instead: tapping a sentence of a reply quotes it, tapping its neighbours grows or shrinks
 * the quote, and the box, focused, sits in `tapDock`, as does every other box.
 * Call `refresh()` whenever the session's state changes or the transcript is redrawn, so a shown
 * thread keeps up and an open box finds its passage again.
 */
export function attachSelectionPopup({ host, transcript, onComment, ask, cite = () => null, listDir, annotations, dock, tapDock, canAsk = () => true, onDraft }) {
  const inputMax = tapDock ? TOUCH_INPUT_MAX_PX : INPUT_MAX_PX;
  const queued = 'queue' in ask ? ask : null;
  const side = 'queue' in ask ? null : ask;
  const pop = el('div', 'omp-quote-pop');
  pop.hidden = true;
  host.append(pop);
  const panel = el('div', 'omp-quote-panel');
  const holder = tapDock ?? dock;
  /** `offer`: the box floats by a selection; `typing`: it has focus; `tapped`: it sits in `tapDock`. */
  /** @type {'closed' | 'offer' | 'typing' | 'tapped' | 'editing' | 'thread'} */
  let mode = 'closed';
  let quote = '';
  /** @type {string | null} */
  let preview = null;
  /** @type {string | null} */
  let quoteCite = null;
  /** @type {Anchor | null} */
  let quoteAnchor = null;
  /** @type {Range | null} */
  let quoteRange = null;
  /** @type {{ below: Element } | { inside: Element } | null} */
  let quoteAt = null;
  /** @type {Promise<string | null> | null} */
  let threadNote = null;
  /** @type {string | null} */
  let savedThread = null;
  /** @type {string | null} */
  let topic = null;
  /** @type {Asked[]} */
  let asked = [];
  let generation = 0;
  /** @type {(() => void) | null} */
  let drawThread = null;

  /** @param {Asked} entry */
  const answerTo = (entry) => entry.kept ?? (entry.turn === null || entry.topic === null ? undefined : side?.answers(entry.topic)?.[entry.turn]);
  const running = () => {
    const newest = asked.at(-1);
    return mode === 'thread' && newest !== undefined && newest.error === null && (answerTo(newest)?.status ?? 'running') === 'running';
  };

  function saveThread(stopping = false) {
    if (!annotations || !quoteAnchor) return;
    /** @type {AnnotationQA[]} */
    const thread = asked.flatMap((entry) => {
      if (entry.kept) return [entry.kept];
      if (entry.error !== null) return [{ question: entry.question, answer: '', status: /** @type {const} */ ('error'), error: entry.error }];
      const answer = answerTo(entry);
      if (entry.turn === null) return [];
      if (!answer || answer.status === 'running') {
        return [{ question: entry.question, answer: stopping ? (answer?.answer ?? '') : '', status: stopping ? /** @type {const} */ ('cancelled') : /** @type {const} */ ('interrupted'), error: null }];
      }
      return [{ question: entry.question, answer: answer.answer, status: answer.status, error: answer.error }];
    });
    const key = JSON.stringify(thread);
    if (key === savedThread) return;
    if (!threadNote) {
      // Made once omp has taken a question: one it never took is no annotation.
      if (!asked.some((entry) => entry.turn !== null)) return;
      threadNote = annotations.add({ kind: 'ask', ...quoteAnchor, quote, comment: null, thread });
    } else {
      const store = annotations;
      threadNote = threadNote.then(async (id) => {
        if (id) await store.update(id, { thread });
        return id;
      });
    }
    savedThread = key;
  }
  let prefilled = '';
  /** Set while the window goes: its unsent box stays kept, so closing it says nothing. */
  let quiet = false;
  /** Whether this box's quote was brought into view once already: after that a selection made to copy leaves the reader where they are. */
  let revealed = false;
  const drafted = () => {
    const text = (pop.querySelector('textarea') ?? panel.querySelector('textarea'))?.value.trim();
    return Boolean(text) && text !== prefilled;
  };

  function close() {
    if (topic !== null && running()) {
      saveThread(true);
      side?.cancel(topic);
    }
    generation++;
    topic = null;
    asked = [];
    threadNote = null;
    savedThread = null;
    prefilled = '';
    revealed = false;
    preview = null;
    drawThread = null;
    if (quoteRange) unmarkPending(quoteRange);
    quoteRange = null;
    quoteAt = null;
    mode = 'closed';
    pop.hidden = true;
    pop.replaceChildren();
    panel.replaceChildren();
    panel.remove();
    if (!quiet) onDraft?.();
  }

  /** The box's ×: what Esc does, for a mouse or a finger. */
  function closer() {
    const x = iconButton(crossIcon(), 'Close', close);
    x.classList.add('omp-quote-close');
    return x;
  }

  /** @param {DOMRect} rect */
  function place(rect) {
    pop.hidden = false;
    const box = host.getBoundingClientRect();
    const width = pop.offsetWidth;
    const height = pop.offsetHeight;
    const left = Math.min(Math.max(EDGE_PX, rect.right - box.left - width / 2), box.width - width - EDGE_PX);
    let top = rect.bottom - box.top + GAP_PX;
    if (top + height > box.height - EDGE_PX) top = Math.max(EDGE_PX, rect.top - box.top - height - GAP_PX);
    pop.style.left = `${Math.max(EDGE_PX, left)}px`;
    pop.style.top = `${top}px`;
  }

  /** @param {Node} node @returns {{ below: Element } | { inside: Element } | null} */
  function spot(node) {
    if (holder) return { inside: holder };
    const start = node instanceof Element ? node : node.parentElement;
    const block = start?.closest(BLOCK);
    if (block && transcript.contains(block)) {
      const list = block.parentElement?.closest('.omp-md > ul, .omp-md > ol');
      return { below: list ?? block };
    }
    let entry = start;
    while (entry && entry.parentElement !== transcript) entry = entry.parentElement;
    return entry ? { inside: entry } : null;
  }

  function selection() {
    const sel = document.getSelection();
    if (!sel || sel.isCollapsed || sel.rangeCount === 0) return null;
    const range = sel.getRangeAt(0);
    if (!transcript.contains(range.commonAncestorContainer) || panel.contains(range.commonAncestorContainer)) return null;
    const text = sel.toString().trim();
    const rects = range.getClientRects();
    const end = rects.length ? rects[rects.length - 1] : range.getBoundingClientRect();
    const at = spot(range.endContainer);
    return text && at ? { text, end, at, range } : null;
  }

  /** The quote's last line, where the box floats; null once it is out of the transcript. */
  function quoteEnd() {
    const rects = quoteRange?.getClientRects();
    return rects?.length ? rects[rects.length - 1] : null;
  }

  const held = el('p', 'omp-quote-held');
  held.setAttribute('role', 'alert');
  /**
   * A box holding text, or a question being answered, refuses another: shows why. In the dock the box
   * says so itself; one hidden with its quote out of view has the quote brought into view, once.
   */
  function reveal() {
    if (tapDock) {
      held.textContent = running() ? 'Wait for this answer, or close it.' : 'Finish or close this one first.';
      panel.querySelector('.omp-quote-actions')?.before(held);
      /** @type {HTMLTextAreaElement | null} */ (panel.querySelector('textarea:enabled'))?.focus({ preventScroll: true });
      if (!matchMedia('(prefers-reduced-motion: reduce)').matches) panel.animate({ translate: ['0', '-6px', '6px', '0'] }, 240);
      return;
    }
    if (mode !== 'typing' || !pop.hidden || !quoteRange || revealed) return;
    revealed = true;
    const start = quoteRange.startContainer;
    (start instanceof Element ? start : start.parentElement)?.scrollIntoView({ block: 'center' });
  }

  /** Enter comments, the ask key asks; with only one of them, Enter does it. */
  function offerBox() {
    if (tapDock) return;
    if ((mode === 'editing' || mode === 'typing') && drafted()) {
      if (selection()) reveal();
      return;
    }
    const found = selection();
    if (mode === 'thread' && (!found || running() || drafted())) return;
    if (!found) {
      if (mode === 'offer') close();
      return;
    }
    if (mode === 'offer' && found.text === quote) return;
    const asks = canAsk();
    if (!onComment && !asks) return;
    close();
    quote = found.text;
    quoteCite = cite(found.range);
    quoteAnchor = annotations?.anchor(found.range, found.text) ?? null;
    quoteRange = found.range.cloneRange();
    quoteAt = found.at;
    offer(found.end).focus({ preventScroll: true });
  }

  /** The box floating by the quote, whose last line is `end`. @param {DOMRect} end */
  function offer(end) {
    const asks = canAsk();
    const ask = () => submitOffer(box, 'ask');
    const box = onComment ? field('Comment…', () => submitOffer(box, 'comment'), asks ? ask : null) : field(queued ? 'Your question…' : 'Ask about this…', ask);
    box.addEventListener('focus', () => {
      if (mode !== 'offer') return;
      mode = 'typing';
      if (quoteRange) markPending(quoteRange);
    });
    box.addEventListener('input', () => {
      const end = quoteEnd();
      if (end) place(end);
    });
    // The focused box holds the page's selection now, so a copy with nothing selected in it copies the passage.
    box.addEventListener('copy', (e) => {
      if (box.selectionStart !== box.selectionEnd || !e.clipboardData) return;
      e.preventDefault();
      e.clipboardData.setData('text/plain', quote);
    });
    const hint = onComment ? (asks ? `↵ Comment · ${ASK_KEY} Ask` : '↵ Comment') : '↵ Ask';
    pop.replaceChildren(withMentions(box, listDir), el('span', 'omp-quote-hint', hint), closer());
    mode = 'offer';
    place(end);
    return box;
  }

  /**
   * A tap on a reply's sentence: it starts a quote, or, beside the quote, grows it; on its first
   * or last sentence, shrinks it.
   * @param {Element} md the reply text tapped @param {number} x @param {number} y
   */
  function tapSentence(md, x, y) {
    const reply = md.parentElement;
    if (!reply) return;
    const list = sentencesOf(reply);
    const i = sentenceAt(list, md, x, y);
    if (i === -1) return;
    let lo = i;
    let hi = i;
    const quoted = mode === 'tapped' && quoteRange ? spanOf(list, quoteRange) : null;
    if (quoted && i >= quoted.lo - 1 && i <= quoted.hi + 1) {
      ({ lo, hi } = quoted);
      if (i === lo - 1) lo = i;
      else if (i === hi + 1) hi = i;
      else if (lo === hi) {
        if (!drafted()) close();
        return;
      } else if (i === lo) lo++;
      else if (i === hi) hi--;
      else return;
    } else {
      if (drafted() || running()) return reveal();
      if (!onComment && !canAsk()) return;
      close();
      if (tapDock) tapBox(tapDock, true);
    }
    const range = document.createRange();
    range.setStart(list[lo].range.startContainer, list[lo].range.startOffset);
    range.setEnd(list[hi].range.endContainer, list[hi].range.endOffset);
    quote = list
      .slice(lo, hi + 1)
      .map((s, k, all) => (k === 0 ? '' : s.run === all[k - 1].run ? ' ' : `\n${s.before ? `${s.before}\n` : ''}`) + s.text)
      .join('');
    moveMark(range);
    quoteCite = cite(range);
    quoteAnchor = annotations?.anchor(range, quote) ?? null;
    quoteAt = spot(range.endContainer);
    const shown = panel.querySelector('.omp-quote-preview');
    if (shown) shown.textContent = quote;
    onDraft?.();
  }

  /** @param {Range} range */
  function moveMark(range) {
    if (quoteRange) unmarkPending(quoteRange);
    quoteRange = range;
    markPending(range);
  }

  /** Finds the passage again in a reply drawn anew, as a range loses its text with the nodes that held it. */
  function relocate() {
    if (!quoteRange || !quoteAnchor || sameWords(quoteRange.toString(), quote)) return;
    const range = locate(transcript, quoteAnchor, quote);
    if (!range) return;
    if (mode === 'offer') quoteRange = range;
    else moveMark(range);
    quoteAt = spot(range.endContainer);
    onScroll();
  }

  /** The tapped quote's box: its passage, a field, and a button for each thing it can do. Enter does the first. @param {HTMLElement} tapDock @param {boolean} focus */
  function tapBox(tapDock, focus) {
    mode = 'tapped';
    const asks = canAsk();
    const first = onComment ? 'comment' : 'ask';
    const box = field(onComment ? 'Comment…' : queued ? 'Your question…' : 'Ask about this…', () => submitOffer(box, first));
    const buttons = [button('btn btn-accent', onComment ? 'Comment' : 'Ask', () => submitOffer(box, first))];
    if (onComment && asks) buttons.unshift(button('btn btn-quiet', 'Ask', () => submitOffer(box, 'ask')));
    const sync = () => {
      for (const b of buttons) b.disabled = !box.value.trim();
    };
    box.addEventListener('input', sync);
    sync();
    const actions = el('div', 'omp-quote-actions');
    actions.append(...buttons);
    panel.replaceChildren(el('blockquote', 'omp-quote-preview'), withMentions(box, listDir), actions, closer());
    tapDock.append(panel);
    if (focus) box.focus({ preventScroll: true });
    return box;
  }

  /** @param {HTMLTextAreaElement} box @param {'comment' | 'ask'} action */
  function submitOffer(box, action) {
    const text = box.value.trim();
    if (!text || !quoteAt) return;
    document.getSelection()?.removeAllRanges();
    if (action === 'comment') {
      onComment?.(quote, text, quoteCite, quoteAnchor);
      return close();
    }
    if (queued) {
      queued.queue(quote, text, quoteCite);
      return close();
    }
    pop.hidden = true;
    pop.replaceChildren();
    insertPanel(quoteAt);
    openThread();
    askInThread(text);
    onDraft?.(); // asked, it is no longer unsent
  }

  /** @param {{ below: Element } | { inside: Element }} at */
  function insertPanel(at) {
    if (quoteRange) markPending(quoteRange);
    if ('below' in at) at.below.after(panel);
    else at.inside.append(panel);
    showPanel();
  }

  // The dock is always in view, and scrolling to what is in it could drag the phone's page.
  const showPanel = () => {
    if (!tapDock) panel.scrollIntoView({ block: 'nearest' });
  };

  /** @param {string} placeholder @param {() => void} enter @param {(() => void) | null} [alt] what the ask key does */
  function field(placeholder, enter, alt = null) {
    const box = el('textarea', 'omp-quote-input');
    box.rows = 3;
    box.placeholder = placeholder;
    box.setAttribute('aria-label', placeholder);
    box.addEventListener('input', () => autosize(box, { max: inputMax }));
    if (tapDock) {
      // Over a keyboard the dock may leave it less room than its text needs. It scrolls only then: a field that need not would pass the drag on to the page.
      const fit = () => (box.style.overflowY = box.scrollHeight > box.clientHeight + 1 ? 'auto' : 'hidden');
      new ResizeObserver(fit).observe(box);
      box.addEventListener('input', fit);
    }
    box.addEventListener('keydown', (e) => {
      if (e.isComposing || e.defaultPrevented) return;
      if (e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault();
        if (e.altKey && alt) alt();
        else enter();
      }
    });
    return box;
  }

  /**
   * A saved comment to edit, or (`editing` null) a question about what `askAbout` named.
   * @param {{ below: Element } | { inside: Element }} at
   * @param {Annotation | null} editing
   */
  function openBox(at, editing) {
    mode = 'editing';
    pop.hidden = true;
    const submit = () => {
      const text = box.value.trim();
      if (editing) {
        if (!text) void annotations?.remove(editing.id);
        else if (text !== editing.comment) void annotations?.update(editing.id, { comment: text });
        return close();
      }
      if (!text) return;
      openThread();
      askInThread(text);
    };
    const box = field(editing ? 'Your comment on this…' : 'Ask about this; the answer stays out of the chat…', submit);
    const go = button('btn btn-accent', editing ? 'Save' : 'Ask', submit);
    if (editing) box.value = prefilled = editing.comment ?? '';
    const sync = () => {
      go.disabled = !editing && !box.value.trim();
    };
    box.addEventListener('input', sync);
    sync();
    const actions = el('div', 'omp-quote-actions');
    actions.append(button('btn btn-quiet', 'Cancel', close), go);
    panel.replaceChildren(el('blockquote', 'omp-quote-preview', preview ?? quote), withMentions(box, listDir), actions, closer());
    insertPanel(at);
    autosize(box, { max: inputMax });
    box.focus({ preventScroll: true });
  }

  function openThread() {
    mode = 'thread';
    const thread = el('div', 'omp-ask-thread');
    thread.setAttribute('aria-live', 'polite');
    const askBtn = button('btn btn-accent', 'Ask');
    const closeBtn = button('btn btn-quiet', 'Close', close);
    const send = () => {
      const text = box.value.trim();
      if (!text || running()) return;
      box.value = '';
      autosize(box, { max: inputMax });
      askBtn.disabled = true;
      closeBtn.focus();
      askInThread(text);
    };
    const box = field('Ask a follow-up…', send);
    askBtn.addEventListener('click', send);
    box.addEventListener('input', () => {
      askBtn.disabled = !box.value.trim() || running();
    });
    askBtn.disabled = true;
    const actions = el('div', 'omp-quote-actions');
    if (annotations) {
      const store = annotations;
      const deleteBtn = button('btn btn-quiet omp-quote-remove', 'Delete', () => {
        const note = threadNote;
        if (topic !== null && running()) side?.cancel(topic);
        asked = []; // nothing left to save as stopped
        close();
        void note?.then((id) => {
          if (id) void store.remove(id);
        });
      });
      actions.append(deleteBtn);
    }
    actions.append(closeBtn, askBtn);
    panel.replaceChildren(el('blockquote', 'omp-quote-preview', preview ?? quote), thread, withMentions(box, listDir), actions, closer());
    closeBtn.focus({ preventScroll: true });

    /** @type {{ body: HTMLElement, key: string }[]} */
    const drawn = [];
    let wasRunning = false;
    drawThread = () => {
      let changed = false;
      asked.forEach((entry, i) => {
        let view = drawn[i];
        if (!view) {
          view = drawn[i] = { body: el('div', 'omp-ask-answer'), key: '' };
          thread.append(el('p', 'omp-ask-question', entry.question), view.body);
        }
        const [key, build] = answerView(entry);
        if (key === view.key) return;
        view.key = key;
        view.body.replaceChildren(...build());
        changed = true;
      });
      const busy = running();
      box.disabled = busy;
      if (wasRunning && !busy && document.activeElement === closeBtn) box.focus({ preventScroll: true });
      if (wasRunning && !busy) held.remove();
      wasRunning = busy;
      if (changed && panel.isConnected) showPanel();
      saveThread();
    };
    drawThread();
  }

  /** @param {Asked} entry @returns {[string, () => Node[]]} */
  function answerView(entry) {
    const line = (/** @type {string} */ text, cls = 'omp-ask-status') => el('p', cls, text);
    const failed = entry.error;
    if (failed !== null) return [`failed:${failed}`, () => [line(failed, 'omp-ask-error')]];
    const answer = answerTo(entry);
    if (!answer || (answer.status === 'running' && !answer.answer)) return ['waiting', () => [line('Thinking…')]];
    const { answer: text, status, error } = answer;
    return [
      `${status}:${error}:${text}`,
      () => {
        /** @type {Node[]} */
        const parts = text ? [renderMarkdown(text)] : [];
        if (status === 'error') parts.push(line(error ?? 'The question failed.', 'omp-ask-error'));
        else if (status === 'cancelled' || status === 'interrupted') parts.push(line(text ? 'Stopped.' : 'Stopped before it answered.'));
        return parts;
      },
    ];
  }

  /** @param {string} question */
  function askInThread(question) {
    if (!side) return;
    /** @type {Asked} */
    const entry = { question, topic: null, turn: null, error: null, kept: null };
    asked.push(entry);
    drawThread?.();
    const sent = generation;
    // A thread reopened from its mark has no omp topic: the new one hears what was said.
    const earlier = topic === null ? asked.flatMap((e) => (e.kept?.answer ? [`Earlier I asked: ${e.kept.question}\nYou answered: ${e.kept.answer}`] : [])) : [];
    const asking = earlier.length ? `${earlier.join('\n\n')}\n\nNow: ${question}` : question;
    void side.send(quote, asking, topic ?? undefined).then((result) => {
      if (sent !== generation) {
        if ('id' in result) side.cancel(result.id);
        return;
      }
      if ('error' in result) entry.error = result.error;
      else {
        topic = entry.topic = result.id;
        entry.turn = result.turn;
      }
      drawThread?.();
    });
  }

  /** Whether text of the transcript is selected in the reader's view. */
  const selecting = () => {
    const sel = document.getSelection();
    if (!sel || sel.isCollapsed || sel.rangeCount === 0) return false;
    const range = sel.getRangeAt(0);
    if (!range.intersectsNode(transcript)) return false;
    const at = range.getBoundingClientRect();
    const view = transcript.getBoundingClientRect();
    return at.bottom > view.top && at.top < view.bottom;
  };
  let pressed = false;
  /** Whether the last press began with text selected: its tap only clears that. */
  let pressedSelecting = false;
  const onPointerDown = () => {
    pressed = true;
    if (tapDock) pressedSelecting = selecting();
  };
  /** @param {PointerEvent} e */
  const onPointerUp = (e) => {
    pressed = false;
    if (tapDock) return;
    const target = /** @type {Node} */ (e.target);
    if (pop.contains(target) || panel.contains(target)) return;
    const sel = document.getSelection();
    const within = sel && sel.rangeCount ? sel.getRangeAt(0).commonAncestorContainer : null;
    if (sel && within && transcript.contains(within)) snapToWords(sel);
    offerBox();
  };
  const onPointerCancel = () => {
    pressed = false;
  };
  const onSelectionChange = () => {
    if (!pressed) offerBox();
    else if (mode === 'offer' && !selection()) close();
  };
  const onScroll = () => {
    if (mode !== 'offer' && mode !== 'typing') return;
    const end = quoteEnd();
    if (!end) {
      // Its passage is out of the page: what is typed on it outlives that.
      if (!drafted()) return close();
      pop.hidden = true;
      return;
    }
    const view = transcript.getBoundingClientRect();
    if (end.bottom < view.top || end.top > view.bottom) pop.hidden = true;
    else place(end);
  };
  /** @param {KeyboardEvent} e */
  const onKeyDown = (e) => {
    if (e.key !== 'Escape' || e.defaultPrevented) return;
    e.stopPropagation();
    close();
  };
  /** @param {Event} e */
  const onOutside = (e) => {
    const target = /** @type {Node} */ (e.target);
    if (pop.contains(target) || panel.contains(target)) return;
    if (drafted()) return;
    if ((mode === 'typing' || mode === 'tapped' || mode === 'editing' || mode === 'thread') && !running()) close();
  };
  /** @param {Event} e @returns {Element | null} the reply text a press is on, if not on a control in it */
  const replyText = (e) => {
    const target = e.target instanceof Element ? e.target : null;
    const md = target?.closest(REPLY);
    return md && transcript.contains(md) && !target?.closest(CONTROL) ? md : null;
  };
  /**
   * On a touch screen a click follows only a tap, never a scroll. No timing or distance is checked
   * against the press: a busy page hears the click late. One that ends a long press, which selects,
   * or clears a selection is no tap. A click a mark took (prevented) opens its annotation.
   * @param {MouseEvent} e
   */
  const onTap = (e) => {
    if (e.defaultPrevented) return;
    const md = replyText(e);
    if (!md) return onOutside(e);
    // Cleared here too, as a tap whose mousedown was prevented (below) leaves it.
    if (pressedSelecting) return document.getSelection()?.removeAllRanges();
    if (!selecting()) tapSentence(md, e.clientX, e.clientY);
  };
  /** Keeps the keyboard up while taps on the reply grow the quote being commented on. @param {MouseEvent} e */
  const onTapDown = (e) => {
    if (mode === 'tapped' && replyText(e)) e.preventDefault();
  };
  // Captured: a picked `@` suggestion fills the box with an input event that does not bubble.
  const typed = () => {
    held.remove();
    onDraft?.();
  };
  pop.addEventListener('input', typed, true);
  panel.addEventListener('input', typed, true);
  document.addEventListener('pointerdown', onPointerDown, true);
  document.addEventListener('pointerup', onPointerUp, true);
  document.addEventListener('pointercancel', onPointerCancel, true);
  transcript.addEventListener('scroll', onScroll);
  pop.addEventListener('keydown', onKeyDown);
  panel.addEventListener('keydown', onKeyDown);
  const offSelection = onSelectionIn(transcript, onSelectionChange);
  if (tapDock) {
    document.addEventListener('click', onTap);
    transcript.addEventListener('mousedown', onTapDown);
  } else document.addEventListener('pointerdown', onOutside, true);

  return {
    /** @param {Annotation} annotation @param {Range} range */
    open(annotation, range) {
      if (drafted() || running()) return reveal();
      const at = spot(range.endContainer);
      if (!at) return;
      close();
      quote = annotation.quote;
      quoteCite = null;
      quoteAnchor = { at: annotation.at, occurrence: annotation.occurrence };
      if (annotation.kind === 'comment') return openBox(at, annotation);
      asked = annotation.thread.map((qa) => ({ question: qa.question, topic: null, turn: null, error: null, kept: qa }));
      threadNote = Promise.resolve(annotation.id);
      savedThread = JSON.stringify(annotation.thread);
      insertPanel(at);
      openThread();
    },
    /** @param {string} about @param {string} shown */
    askAbout(about, shown) {
      if (!side) return;
      if (drafted() || running()) return reveal();
      close();
      quote = about;
      quoteCite = null;
      quoteAnchor = null;
      preview = shown;
      openBox({ inside: holder ?? transcript }, null);
    },
    refresh() {
      relocate();
      drawThread?.();
    },
    drafted,
    /** The comment or question typed by a quote and not sent, to keep with the draft; null without one, or once it is a thread. @returns {Pending | null} */
    pending() {
      if ((mode !== 'offer' && mode !== 'typing' && mode !== 'tapped') || !quoteAnchor || !drafted()) return null;
      const box = (mode === 'tapped' ? panel : pop).querySelector('textarea');
      return box && { quote, at: quoteAnchor.at, occurrence: quoteAnchor.occurrence, text: box.value };
    },
    /**
     * Reopens a box left unsent by its quote, now at `range`, leaving the focus where it is; false
     * when another box is open or the quote is not on the page.
     * @param {Pending} saved @param {Range} range
     */
    restore(saved, range) {
      const at = spot(range.endContainer);
      const rects = range.getClientRects();
      if (mode !== 'closed' || !at || !rects.length) return false;
      quote = saved.quote;
      quoteCite = cite(range);
      quoteAnchor = { at: saved.at, occurrence: saved.occurrence };
      quoteRange = range.cloneRange();
      quoteAt = at;
      markPending(quoteRange);
      const box = tapDock ? tapBox(tapDock, false) : offer(rects[rects.length - 1]);
      if (tapDock) {
        const shown = panel.querySelector('.omp-quote-preview');
        if (shown) shown.textContent = quote;
      } else mode = 'typing';
      box.value = saved.text;
      box.dispatchEvent(new Event('input', { bubbles: true })); // sizes it, and readies its buttons
      onScroll(); // out of view, it hides until its quote is scrolled to, as it does on a scroll
      return true;
    },
    close,
    destroy() {
      quiet = true;
      close();
      document.removeEventListener('pointerdown', onPointerDown, true);
      document.removeEventListener('pointerup', onPointerUp, true);
      document.removeEventListener('pointercancel', onPointerCancel, true);
      transcript.removeEventListener('scroll', onScroll);
      offSelection();
      document.removeEventListener('pointerdown', onOutside, true);
      document.removeEventListener('click', onTap);
      transcript.removeEventListener('mousedown', onTapDown);
      pop.remove();
    },
  };
}
