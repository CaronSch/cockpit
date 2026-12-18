/** Actions on highlighted transcript text. */
import { button, el } from '../ui/dom.js';
import { autosize } from '../ui/autosize.js';
import { renderMarkdown } from './markdown-dom.js';
import { snapToWords } from '../ui/word-snap.js';
import { withMentions } from './file-suggest.js';
import { onSelectionIn } from './selection-watch.js';
import { MAC } from './follow.js';
/** @import { SideAnswer } from './transcript.js' */
/** @import { ListDir } from './file-suggest.js' */
/** @import { Anchor } from './annotation-marks.js' */
/** @import { Annotation, AnnotationPatch, AnnotationQA, NewAnnotation } from '../../daemon/annotations.js' */

const GAP_PX = 6;
const EDGE_PX = 8;
const INPUT_MAX_PX = 200;
const BLOCK = '.omp-md > *, .gh-item-body > *, .gh-line, .gh-thread';
const ASK_KEY = MAC ? '⌥↵' : 'Alt+↵';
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
 * }} options `host`: the positioned element the box floats in; `transcript`: where selections
 * count, and where the box goes; `cite` says where a selection is, for the comment or question
 * on it (e.g. a file and its lines); `listDir`, if given, lists the folders `@` paths typed in
 * the box name, to suggest their entries; `annotations` keeps comments (with `anchor`, handed to
 * `onComment`) and questions, and edits them; without `onComment`, only Ask is offered; `dock`,
 * if given, is where the box goes instead of into the transcript; `canAsk`, if given, says
 * whether Ask is offered now (an agent without side questions has none).
 * A selection gets a box at once, unfocused so the selection still copies: typing fills it, Enter
 * comments, ⌥↵ asks. Call `refresh()` whenever the session's state changes, so a shown thread keeps up.
 */
export function attachSelectionPopup({ host, transcript, onComment, ask, cite = () => null, listDir, annotations, dock, canAsk = () => true }) {
  const queued = 'queue' in ask ? ask : null;
  const side = 'queue' in ask ? null : ask;
  const pop = el('div', 'omp-quote-pop');
  pop.hidden = true;
  host.append(pop);
  const panel = el('div', 'omp-quote-panel');
  /** `offer`: the box floats by a selection, unfocused, so the selection can still be copied; `typing`: it has focus. */
  /** @type {'closed' | 'offer' | 'typing' | 'editing' | 'thread'} */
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
    preview = null;
    drawThread = null;
    if (quoteRange) pending?.delete(quoteRange);
    quoteRange = null;
    quoteAt = null;
    mode = 'closed';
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

  /** The quote's last line, where the box floats; null once it is out of the transcript. */
  function quoteEnd() {
    const rects = quoteRange?.getClientRects();
    return rects?.length ? rects[rects.length - 1] : null;
  }

  /** Enter comments, the ask key asks; with only one of them, Enter does it. */
  function offerBox() {
    if ((mode === 'editing' || mode === 'typing') && drafted()) return;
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
    const hint = onComment ? (asks ? `↵ Comment · ${ASK_KEY} Ask` : '↵ Comment') : '↵ Ask';
    pop.replaceChildren(withMentions(box, listDir), el('span', 'omp-quote-hint', hint));
    mode = 'offer';
    place(found.end);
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
  }

  /** @param {{ below: Element } | { inside: Element }} at */
  function insertPanel(at) {
    if (quoteRange) markPending(quoteRange);
    if ('below' in at) at.below.after(panel);
    else at.inside.append(panel);
    panel.scrollIntoView({ block: 'nearest' });
  }

  /** @param {string} placeholder @param {() => void} enter @param {(() => void) | null} [alt] what the ask key does */
  function field(placeholder, enter, alt = null) {
    const box = el('textarea', 'omp-quote-input');
    box.rows = 1;
    box.placeholder = placeholder;
    box.setAttribute('aria-label', placeholder);
    box.addEventListener('input', () => autosize(box, { max: INPUT_MAX_PX }));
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
    panel.replaceChildren(el('blockquote', 'omp-quote-preview', preview ?? quote), withMentions(box, listDir), actions);
    insertPanel(at);
    autosize(box, { max: INPUT_MAX_PX });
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

  let pressed = false;
  const onPointerDown = () => {
    pressed = true;
  };
  /** @param {PointerEvent} e */
  const onPointerUp = (e) => {
    pressed = false;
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
    if (!end) return close();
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
  /**
   * Typing with a selection shown writes into its box; ⌘C and the rest stay the page's, so the
   * selection copies as ever. Space scrolls, as before.
   * @param {KeyboardEvent} e
   */
  const onTypeIn = (e) => {
    if (mode !== 'offer' || pop.hidden || e.defaultPrevented || e.isComposing) return;
    const target = /** @type {HTMLElement} */ (e.target);
    if (target.isContentEditable || target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement) return;
    if (e.key === 'Escape') return close();
    if (e.metaKey || e.ctrlKey || e.altKey || e.key.length !== 1 || e.key === ' ' || !selection()) return;
    const box = pop.querySelector('textarea');
    if (!box) return;
    e.preventDefault();
    e.stopPropagation();
    box.focus({ preventScroll: true });
    box.setRangeText(e.key, box.selectionStart, box.selectionEnd, 'end');
    box.dispatchEvent(new Event('input', { bubbles: true }));
  };
  /** @param {PointerEvent} e */
  const onOutside = (e) => {
    const target = /** @type {Node} */ (e.target);
    if (pop.contains(target) || panel.contains(target)) return;
    if (drafted()) return;
    if ((mode === 'typing' || mode === 'editing' || mode === 'thread') && !running()) close();
  };
  document.addEventListener('pointerdown', onPointerDown, true);
  document.addEventListener('pointerup', onPointerUp, true);
  document.addEventListener('pointercancel', onPointerCancel, true);
  transcript.addEventListener('scroll', onScroll);
  pop.addEventListener('keydown', onKeyDown);
  panel.addEventListener('keydown', onKeyDown);
  const offSelection = onSelectionIn(transcript, onSelectionChange);
  document.addEventListener('keydown', onTypeIn);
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
      if (annotation.kind === 'comment') return openBox(at, annotation);
      asked = annotation.thread.map((qa) => ({ question: qa.question, topic: null, turn: null, error: null, kept: qa }));
      threadNote = Promise.resolve(annotation.id);
      savedThread = JSON.stringify(annotation.thread);
      insertPanel(at);
      openThread();
    },
    /** @param {string} about @param {string} shown */
    askAbout(about, shown) {
      if (!side || drafted() || running()) return;
      close();
      quote = about;
      quoteCite = null;
      quoteAnchor = null;
      preview = shown;
      openBox({ inside: dock ?? transcript }, null);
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
      document.removeEventListener('keydown', onTypeIn);
      document.removeEventListener('pointerdown', onOutside, true);
      pop.remove();
    },
  };
}
