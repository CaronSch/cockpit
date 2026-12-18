/** Actions on highlighted transcript text. */
import { button, el } from '../ui/dom.js';
import { autosize } from '../ui/autosize.js';
import { renderMarkdown } from './markdown-dom.js';
import { snapToWords } from '../ui/word-snap.js';
import { withMentions } from './file-suggest.js';
import { onSelectionIn } from './selection-watch.js';
/** @import { SideAnswer } from './transcript.js' */
/** @import { ListDir } from './file-suggest.js' */
/** @import { Anchor } from './annotation-marks.js' */
/** @import { Annotation, AnnotationPatch, AnnotationQA, NewAnnotation } from '../../daemon/annotations.js' */

const GAP_PX = 6;
const EDGE_PX = 8;
const INPUT_MAX_PX = 200;
const BLOCK = '.omp-md > *, .gh-item-body > *, .gh-line, .gh-thread';
/** What an open box is about: the box takes the selection, so the passage is marked instead. One for every window. */
let pending = /** @type {Highlight | null} */ (null);
/** @param {Range} range */
function markPending(range) {
  if (!pending) CSS.highlights.set('omp-quote-pending', (pending = new Highlight()));
  pending.add(range);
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
 *   canAsk?: () => boolean,
 * }} options `host`: the positioned element the buttons float in; `transcript`: where selections
 * count, and where the box goes; `cite` says where a selection is, for the comment or question
 * on it (e.g. a file and its lines); `listDir`, if given, lists the folders `@` paths typed in
 * the box name, to suggest their entries; `annotations` keeps comments (with `anchor`, handed to
 * `onComment`) and questions, and edits them; without `onComment`, only Ask is offered; `dock`,
 * if given, is where the box goes instead of into the transcript; `canAsk`, if given, says
 * whether Ask is offered now (an agent without side questions has none).
 * Call `refresh()` whenever the session's state changes, so a shown thread keeps up.
 */
export function attachSelectionPopup({ host, transcript, onComment, ask, cite = () => null, listDir, annotations, dock, canAsk = () => true }) {
  const queued = 'queue' in ask ? ask : null;
  const side = 'queue' in ask ? null : ask;
  const pop = el('div', 'omp-quote-pop');
  pop.hidden = true;
  host.append(pop);
  const panel = el('div', 'omp-quote-panel');
  /** @type {'closed' | 'buttons' | 'editing' | 'thread'} */
  let mode = 'closed';
  /** @type {Record<string, () => void>} */
  let keyed = {};
  let quote = '';
  /** @type {string | null} */
  let preview = null;
  /** @type {string | null} */
  let quoteCite = null;
  /** @type {Anchor | null} */
  let quoteAnchor = null;
  /** @type {Range | null} */
  let quoteRange = null;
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
  const drafted = () => {
    const text = panel.querySelector('textarea')?.value.trim();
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
    preview = null;
    drawThread = null;
    if (quoteRange) pending?.delete(quoteRange);
    quoteRange = null;
    mode = 'closed';
    keyed = {};
    pop.hidden = true;
    pop.replaceChildren();
    panel.replaceChildren();
    panel.remove();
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
    if (dock) return { inside: dock };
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

  /** @param {string} label @param {string} key @param {() => void} onClick */
  function actionButton(label, key, onClick) {
    const action = button('btn btn-quiet', label, onClick);
    action.title = `${label} (${key.toUpperCase()})`;
    action.setAttribute('aria-keyshortcuts', key.toUpperCase());
    action.addEventListener('pointerdown', (e) => e.preventDefault());
    keyed[key] = onClick;
    return action;
  }

  function offerButtons() {
    if (mode === 'editing' && drafted()) return;
    const found = selection();
    if (mode === 'thread' && (!found || running() || drafted())) return;
    if (!found) {
      if (mode === 'buttons') close();
      return;
    }
    if (mode === 'buttons' && found.text === quote) return;
    close();
    quote = found.text;
    quoteCite = cite(found.range);
    quoteAnchor = annotations?.anchor(found.range, found.text) ?? null;
    quoteRange = found.range.cloneRange();
    pop.replaceChildren(
      ...(onComment ? [actionButton('Comment', 'c', () => openBox(found.at, 'comment'))] : []),
      ...(canAsk() ? [actionButton('Ask', 'a', () => openBox(found.at, 'ask'))] : []),
    );
    mode = 'buttons';
    place(found.end);
  }

  /** @param {{ below: Element } | { inside: Element }} at */
  function insertPanel(at) {
    if (quoteRange) markPending(quoteRange);
    if ('below' in at) at.below.after(panel);
    else at.inside.append(panel);
    panel.scrollIntoView({ block: 'nearest' });
  }

  /** @param {string} placeholder @param {() => void} enter */
  function field(placeholder, enter) {
    const box = el('textarea', 'omp-quote-input');
    box.rows = 1;
    box.placeholder = placeholder;
    box.setAttribute('aria-label', placeholder);
    box.addEventListener('input', () => autosize(box, { max: INPUT_MAX_PX }));
    box.addEventListener('keydown', (e) => {
      if (e.isComposing || e.defaultPrevented) return;
      if (e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault();
        enter();
      }
    });
    return box;
  }

  /**
   * @param {{ below: Element } | { inside: Element }} at
   * @param {'comment' | 'ask'} action
   * @param {Annotation | null} [editing]
   */
  function openBox(at, action, editing = null) {
    mode = 'editing';
    pop.hidden = true;
    const submit = () => {
      const text = box.value.trim();
      if (editing) {
        if (!text) void annotations?.remove(editing.id);
        else if (text !== editing.comment) void annotations?.update(editing.id, { comment: text });
        close();
        return;
      }
      if (!text) return;
      document.getSelection()?.removeAllRanges();
      if (action === 'comment') {
        onComment?.(quote, text, quoteCite, quoteAnchor);
        close();
      } else if (queued) {
        queued.queue(quote, text, quoteCite);
        close();
      } else {
        openThread();
        askInThread(text);
      }
    };
    const box = field(
      action === 'comment' ? 'Your comment on this…' : queued ? 'Your question about this; it goes to the agent with your review…' : 'Ask about this; the answer stays out of the chat…',
      submit,
    );
    const go = button('btn btn-accent', action === 'comment' ? (queued ? 'Add comment' : 'Comment') : queued ? 'Add question' : 'Ask', submit);
    if (editing) box.value = prefilled = editing.comment ?? '';
    const sync = () => {
      go.disabled = !editing && !box.value.trim();
    };
    box.addEventListener('input', sync);
    sync();
    const actions = el('div', 'omp-quote-actions');
    actions.append(button('btn btn-quiet', 'Cancel', close), go);
    panel.replaceChildren(el('blockquote', 'omp-quote-preview', preview ?? quote), withMentions(box, listDir), actions);
    insertPanel(at);
    autosize(box, { max: INPUT_MAX_PX });
    box.focus({ preventScroll: true });
  }

  /** @param {string | null} [reopened] */
  function openThread(reopened = null) {
    mode = 'thread';
    const thread = el('div', 'omp-ask-thread');
    thread.setAttribute('aria-live', 'polite');
    const askBtn = button('btn btn-accent', 'Ask');
    const closeBtn = button('btn btn-quiet', 'Close', close);
    const send = () => {
      const text = box.value.trim();
      if (!text || running()) return;
      box.value = '';
      autosize(box, { max: INPUT_MAX_PX });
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
    if (reopened) {
      const removeBtn = button('btn btn-quiet omp-quote-remove', 'Remove', () => {
        void annotations?.remove(reopened);
        close();
      });
      actions.append(removeBtn, closeBtn, askBtn);
    } else actions.append(closeBtn, askBtn);
    panel.replaceChildren(el('blockquote', 'omp-quote-preview', preview ?? quote), thread, withMentions(box, listDir), actions);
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
      wasRunning = busy;
      if (changed && panel.isConnected) panel.scrollIntoView({ block: 'nearest' });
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
    void side.send(quote, question, topic ?? undefined).then((result) => {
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

  let pressed = false;
  const onPointerDown = () => {
    pressed = true;
  };
  const onPointerUp = () => {
    pressed = false;
    const sel = document.getSelection();
    const within = sel && sel.rangeCount ? sel.getRangeAt(0).commonAncestorContainer : null;
    if (sel && within && transcript.contains(within) && !panel.contains(within)) snapToWords(sel);
    offerButtons();
  };
  const onPointerCancel = () => {
    pressed = false;
  };
  const onSelectionChange = () => {
    if (!pressed) offerButtons();
    else if (mode === 'buttons' && !selection()) close();
  };
  const onScroll = () => {
    if (mode !== 'buttons') return;
    const found = selection();
    if (!found) return close();
    const view = transcript.getBoundingClientRect();
    if (found.end.bottom < view.top || found.end.top > view.bottom) pop.hidden = true;
    else place(found.end);
  };
  /** @param {KeyboardEvent} e */
  const onKeyDown = (e) => {
    if (e.key !== 'Escape' || e.defaultPrevented) return;
    e.stopPropagation();
    close();
  };
  /** @param {KeyboardEvent} e */
  const onShortcut = (e) => {
    if (mode !== 'buttons' || pop.hidden || e.defaultPrevented || e.isComposing || e.repeat) return;
    if (e.metaKey || e.ctrlKey || e.altKey || e.shiftKey) return;
    const target = /** @type {HTMLElement} */ (e.target);
    if (target.isContentEditable || target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement) return;
    const press = keyed[e.key.toLowerCase()];
    if (!press || !selection()) return;
    e.preventDefault();
    e.stopPropagation();
    press();
  };
  /** @param {PointerEvent} e */
  const onOutside = (e) => {
    const target = /** @type {Node} */ (e.target);
    if (pop.contains(target) || panel.contains(target)) return;
    if (drafted()) return;
    if ((mode === 'editing' || mode === 'thread') && !running()) close();
  };
  document.addEventListener('pointerdown', onPointerDown, true);
  document.addEventListener('pointerup', onPointerUp, true);
  document.addEventListener('pointercancel', onPointerCancel, true);
  transcript.addEventListener('scroll', onScroll);
  pop.addEventListener('keydown', onKeyDown);
  panel.addEventListener('keydown', onKeyDown);
  const offSelection = onSelectionIn(transcript, onSelectionChange);
  document.addEventListener('keydown', onShortcut);
  document.addEventListener('pointerdown', onOutside, true);

  return {
    /** @param {Annotation} annotation @param {Range} range */
    open(annotation, range) {
      if (drafted() || running()) return;
      const at = spot(range.endContainer);
      if (!at) return;
      close();
      quote = annotation.quote;
      quoteCite = null;
      quoteAnchor = { at: annotation.at, occurrence: annotation.occurrence };
      if (annotation.kind === 'comment') return openBox(at, 'comment', annotation);
      asked = annotation.thread.map((qa) => ({ question: qa.question, topic: null, turn: null, error: null, kept: qa }));
      threadNote = Promise.resolve(annotation.id);
      savedThread = JSON.stringify(annotation.thread);
      insertPanel(at);
      openThread(annotation.id);
    },
    /** @param {string} about @param {string} shown */
    askAbout(about, shown) {
      if (!side || drafted() || running()) return;
      close();
      quote = about;
      quoteCite = null;
      quoteAnchor = null;
      preview = shown;
      openBox({ inside: dock ?? transcript }, 'ask');
    },
    refresh() {
      drawThread?.();
    },
    close,
    destroy() {
      close();
      document.removeEventListener('pointerdown', onPointerDown, true);
      document.removeEventListener('pointerup', onPointerUp, true);
      document.removeEventListener('pointercancel', onPointerCancel, true);
      transcript.removeEventListener('scroll', onScroll);
      offSelection();
      document.removeEventListener('keydown', onShortcut);
      document.removeEventListener('pointerdown', onOutside, true);
      pop.remove();
    },
  };
}
