/** The agent pane's message box. */
import { button, carriesFiles, el, iconButton, svg } from '../ui/dom.js';
import { commandIcon, crossIcon, fileIcon, plusIcon } from '../ui/icons.js';
import { errorMessage } from '../ui/format.js';
import { autosize } from '../ui/autosize.js';
import { tabIndent } from '../ui/indent.js';
import { onZoom } from '../ui/zoom.js';
import { paintMarks } from '../ui/marks-layer.js';
import { composeMessage, shellCommand } from './message.js';
/** @import { QuoteComment } from './message.js' */

/**
 * @typedef {{ kind: 'file', name: string, size: number, preview: string | null, path: string | null, stored: Promise<void> }} FileCard
 */
/**
 * `noted`: the id of the annotation kept with the comment, once the daemon answers (null: none was); `annotation` has it from then on.
 * @typedef {{ kind: 'comment', annotation: string | null, noted: Promise<string | null> } & QuoteComment} CommentCard
 */
/** @typedef {CommentCard | FileCard} Card */
/** @typedef {({ kind: 'comment', annotation: string | null } & QuoteComment) | { kind: 'file', name: string, size: number, path: string }} KeptCard */
/** @typedef {{ text: string, cards: KeptCard[] }} Kept */

// The draft and the cards and note over it never grow past this share of the pane together, nor
// does that shrink below MIN_MAX_PX; past their own share the cards scroll, so Send stays in reach.
const MAX_SHARE = 0.5;
/** On the phone, whose keyboard takes half the screen, the conversation keeps most of what is left. */
const PHONE_MAX_SHARE = 0.3;
const CARDS_SHARE = 0.25;
const MIN_MAX_PX = 120;
const EXCERPT_CHARS = 80;

/** @param {string} text */
const excerpt = (text) => {
  const line = text.replace(/\s+/g, ' ').trim();
  return line.length > EXCERPT_CHARS ? `${line.slice(0, EXCERPT_CHARS - 1)}…` : line;
};

/** @param {number} bytes */
const size = (bytes) =>
  bytes < 1024 ? `${bytes} B` : bytes < 1024 * 1024 ? `${Math.round(bytes / 1024)} KB` : `${(bytes / 1024 / 1024).toFixed(1)} MB`;

/**
 * @param {{
 *   pane: HTMLElement,
 *   upload: (file: Blob, name: string) => Promise<string>,
 *   onError: (message: string) => void,
 *   shellDir: () => { label: string, path: string } | null,
 *   preview: (card: FileCard) => void,
 *   onChange?: () => void,
 *   onAnnotation?: (id: string, comment: string | null) => void,
 * }} options `pane`: caps the draft's height and takes dropped files; `upload` stores a file
 * and answers with its path; `onError` hears about a file that could not be attached;
 * `shellDir` names the directory a shell command runs in, for shell mode's marker; `preview`
 * shows an attached file when its card is clicked; `onChange` hears whenever what the box keeps
 * (`kept`) may have changed; `onAnnotation` hears the user edit an annotated comment's card (its
 * new comment) or remove it (null).
 */
export function createComposer({ pane, upload, onError, shellDir, preview, onChange = () => {}, onAnnotation = () => {} }) {
  const root = el('div', 'omp-composer');
  const cards = el('div', 'omp-cards');
  cards.hidden = true;
  const heldNote = el('p', 'omp-cards-note', 'These wait for your next prompt: the command runs without them.');
  heldNote.hidden = true;
  const editor = el('div', 'omp-card-editor');
  editor.hidden = true;
  const mark = el('div', 'omp-shell-mark');
  mark.id = `omp-shell-${Math.random().toString(36).slice(2)}`;
  mark.hidden = true;
  const markDir = el('span', 'omp-shell-dir');
  mark.append(el('span', 'omp-shell-label', '$ shell'), markDir, el('span', 'omp-shell-hint', 'Enter runs it as a command, not a prompt'));
  const row = el('div', 'omp-compose-row');
  const draft = el('textarea', 'omp-draft');
  draft.rows = 1;
  draft.setAttribute('aria-label', 'Message the agent');
  const marks = el('div', 'mk-layer omp-draft-marks');
  marks.setAttribute('aria-hidden', 'true');
  const field = el('div', 'omp-draft-field');
  field.append(marks, draft);
  const sendBtn = button('btn btn-accent btn-icon omp-send');
  const sendIcon = svg('svg', { viewBox: '0 0 16 16', 'aria-hidden': 'true' });
  const sendPath = svg('path');
  sendIcon.append(sendPath);
  sendBtn.append(sendIcon);
  const sendFace = (/** @type {boolean} */ isShell) => {
    sendPath.setAttribute('d', isShell ? 'M3.5 4.5 7 8l-3.5 3.5M8.5 11.5h4' : 'M8 13V3.5M3.75 7.5 8 3.25l4.25 4.25');
    sendBtn.setAttribute('aria-label', isShell ? 'Run' : 'Send');
  };
  sendFace(false);
  const picker = el('input');
  picker.type = 'file';
  picker.multiple = true;
  picker.hidden = true;
  picker.addEventListener('change', () => {
    attachFiles([...(picker.files ?? [])]);
    picker.value = '';
  });
  const commandsBtn = iconButton(commandIcon(), 'Commands', () => {
    draft.value = '/';
    draft.focus();
    draft.dispatchEvent(new Event('input'));
  });
  commandsBtn.classList.add('omp-commands');
  const tools = el('div', 'omp-compose-tools');
  tools.append(
    iconButton(plusIcon(), 'Attach files', () => picker.click()),
    commandsBtn,
  );
  const hint = el('span', 'omp-compose-hint');
  const foot = el('div', 'omp-compose-foot');
  foot.append(tools, hint, sendBtn);
  const dismissBtn = button('btn btn-quiet omp-answer-dismiss', 'Dismiss');
  const waits = el('span', 'omp-answer-waits');
  const submitBtn = button('btn btn-accent omp-answer-submit', 'Submit');
  const submitKey = el('kbd', 'omp-dialog-key', /Mac|iPhone|iPad/.test(navigator.platform) ? '⌘↵' : 'Ctrl+↵');
  submitKey.setAttribute('aria-hidden', 'true');
  submitBtn.append(submitKey);
  const answerFoot = el('div', 'omp-compose-foot omp-answer-foot');
  answerFoot.hidden = true;
  answerFoot.append(dismissBtn, waits, submitBtn);
  row.append(heldNote, cards, editor, field, foot, answerFoot, picker);
  root.append(mark, row);
  tabIndent(root);

  /** @type {Card[]} */
  let items = [];
  let shell = false;
  let answering = false;
  let destroyed = false;
  /** @type {Set<string>} */
  const previews = new Set();

  const maxHeight = () => Math.max(MIN_MAX_PX, pane.clientHeight * (pane.closest('.phone') ? PHONE_MAX_SHARE : MAX_SHARE)) - cards.offsetHeight - heldNote.offsetHeight;
  /** The marks follow the draft's scroll, and leave room for its scrollbar where one takes width. */
  const follow = () => {
    marks.style.setProperty('--draft-bar', `${draft.offsetWidth - draft.clientWidth}px`);
    marks.scrollTop = draft.scrollTop;
  };
  const fit = () => {
    cards.style.maxHeight = `${pane.clientHeight * CARDS_SHARE}px`;
    autosize(draft, { max: maxHeight() });
    follow();
  };
  const changed = () => {
    drawMode();
    paintMarks(marks, draft.value, shell);
    fit();
    onChange();
  };
  draft.addEventListener('input', changed);
  draft.addEventListener('scroll', follow);
  const resizes = new ResizeObserver(fit);
  resizes.observe(pane);
  const offZoom = onZoom(fit);

  draft.addEventListener('paste', (e) => {
    const files = e.clipboardData?.files;
    if (!files?.length) return;
    e.preventDefault();
    attachFiles([...files]);
  });

  /** @param {DragEvent} e */
  const onDragOver = (e) => {
    if (!carriesFiles(e)) return;
    e.preventDefault();
    if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy';
    pane.classList.add('is-dropping');
  };
  /** @param {DragEvent} e */
  const onDragLeave = (e) => {
    if (!(e.relatedTarget instanceof Node && pane.contains(e.relatedTarget))) pane.classList.remove('is-dropping');
  };
  /** @param {DragEvent} e */
  const onDrop = (e) => {
    pane.classList.remove('is-dropping');
    if (!carriesFiles(e)) return;
    e.preventDefault();
    attachFiles([...(e.dataTransfer?.files ?? [])]);
    draft.focus();
  };
  pane.addEventListener('dragover', onDragOver);
  pane.addEventListener('dragleave', onDragLeave);
  pane.addEventListener('drop', onDrop);

  /** @param {File[]} files */
  function attachFiles(files) {
    for (const file of files) {
      const name = file.name || 'pasted-file';
      const preview = file.type.startsWith('image/') ? URL.createObjectURL(file) : null;
      if (preview) previews.add(preview);
      /** @type {FileCard} */
      const card = { kind: 'file', name, size: file.size, preview, path: null, stored: Promise.resolve() };
      card.stored = upload(file, name).then(
        (path) => {
          card.path = path;
          drawCards();
        },
        (err) => {
          remove(card);
          onError(`Could not attach ${name}: ${errorMessage(err)}`);
        },
      );
      items = [...items, card];
    }
    drawCards();
    showLastCard();
  }

  /** @param {Card} card */
  function remove(card) {
    if (!items.includes(card)) return;
    items = items.filter((c) => c !== card);
    if (card.kind === 'file' && card.preview) {
      URL.revokeObjectURL(card.preview);
      previews.delete(card.preview);
    }
    closeEditor();
    drawCards();
  }

  /** Tells the comment's annotation of an edit, or (null) of its removal, once it has one. @param {CommentCard} card @param {string | null} comment */
  function annotate(card, comment) {
    void card.noted.then((id) => id !== null && onAnnotation(id, comment));
  }

  /** @param {Card} card */
  function cardView(card) {
    const view = el('div', `omp-card is-${card.kind}`);
    const main = button('omp-card-main');
    const removeBtn = button('omp-card-remove', '', () => {
      if (card.kind === 'comment') annotate(card, null);
      remove(card);
    });
    removeBtn.append(crossIcon());
    if (card.kind === 'comment') {
      main.append(el('span', 'omp-card-quote', `“${excerpt(card.quote)}”`), el('span', 'omp-card-text', excerpt(card.comment)));
      main.addEventListener('click', () =>
        openEditor({
          label: 'Edit comment',
          quote: card.quote,
          value: card.comment,
          onSave: (value) => {
            const comment = value.trim();
            if (comment === card.comment) return;
            annotate(card, comment || null);
            if (!comment) return remove(card);
            card.comment = comment;
            drawCards();
          },
        }),
      );
      removeBtn.setAttribute('aria-label', 'Remove comment');
    } else {
      view.classList.toggle('is-uploading', card.path === null);
      if (card.preview) {
        const thumb = el('img', 'omp-card-thumb');
        thumb.src = card.preview;
        thumb.alt = '';
        main.append(thumb);
      } else {
        const tile = el('span', 'omp-card-thumb is-file');
        tile.append(fileIcon());
        main.append(tile);
      }
      const text = el('span', 'omp-card-words');
      text.append(el('span', 'omp-card-text', card.name), el('span', 'omp-card-quote', card.path ? size(card.size) : 'uploading…'));
      main.append(text);
      main.setAttribute('aria-label', `Preview ${card.name}`);
      main.addEventListener('click', () => preview(card));
      removeBtn.setAttribute('aria-label', `Remove ${card.name}`);
    }
    view.append(main, removeBtn);
    return view;
  }

  function drawCards() {
    const held = shell && items.length > 0;
    heldNote.hidden = !held;
    cards.classList.toggle('is-held', held);
    cards.replaceChildren(...items.map(cardView));
    cards.hidden = items.length === 0;
    fit();
    onChange();
  }

  function showLastCard() {
    cards.scrollTop = cards.scrollHeight;
  }

  function drawMode() {
    const dir = shellDir();
    const next = !answering && dir !== null && shellCommand(draft.value) !== null;
    if (next === shell) return;
    shell = next;
    root.classList.toggle('is-shell', shell);
    mark.hidden = !shell;
    sendFace(shell);
    if (dir && shell) {
      markDir.textContent = `· ${dir.label}`;
      draft.setAttribute('aria-describedby', mark.id);
    } else {
      draft.removeAttribute('aria-describedby');
    }
    drawCards();
  }

  function closeEditor() {
    editor.hidden = true;
    editor.replaceChildren();
  }

  /** @param {{ label: string, quote: string, value: string, onSave: (value: string) => void }} options */
  function openEditor({ label, quote, value, onSave }) {
    const box = el('textarea', 'field omp-card-input');
    box.value = value;
    box.setAttribute('aria-label', label);
    const save = button('btn btn-accent', 'Save');
    const cancel = button('btn', 'Cancel');
    const actions = el('div', 'omp-row');
    actions.append(save, cancel);
    editor.replaceChildren(el('blockquote', 'omp-quote-preview', quote), box, actions);
    editor.hidden = false;
    const done = () => {
      closeEditor();
      draft.focus();
    };
    save.addEventListener('click', () => {
      onSave(box.value);
      done();
    });
    cancel.addEventListener('click', done);
    box.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        done();
      } else if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && !matchMedia('(pointer: coarse)').matches) {
        e.preventDefault();
        save.click();
      }
    });
    box.addEventListener('input', () => autosize(box, { max: maxHeight() }));
    autosize(box, { max: maxHeight() });
    box.focus();
  }

  return {
    root,
    tools,
    draft,
    sendBtn,
    dismissBtn,
    submitBtn,
    /**
     * Makes the box the answer to an agent's question, saying what happens if it is left (`waits`),
     * or the message box again (null).
     * @param {{ waits: string | null } | null} answer
     */
    setAnswer(answer) {
      const was = answering;
      answering = answer !== null;
      const said = answer?.waits ?? '';
      if (waits.textContent !== said) waits.textContent = said;
      if (was === answering) return;
      root.classList.toggle('is-answering', answering);
      foot.hidden = answering;
      answerFoot.hidden = !answering;
      drawMode();
    },
    /** What Enter does, shown while there is a draft. @param {string} text */
    setHint(text) {
      if (hint.textContent !== text) hint.textContent = text;
    },
    get text() {
      return draft.value;
    },
    /** @returns {Kept} */
    get kept() {
      return {
        text: draft.value,
        cards: items.flatMap((c) =>
          /** @type {KeptCard[]} */ (
            c.kind === 'comment' ? [{ kind: 'comment', quote: c.quote, comment: c.comment, annotation: c.annotation }] : c.path ? [{ kind: 'file', name: c.name, size: c.size, path: c.path }] : []
          ),
        ),
      };
    },
    /** @param {Kept} kept */
    load(kept) {
      draft.value = kept.text;
      /** @param {string} path */
      const preview = (path) => (/\.(png|jpe?g|gif|webp|avif)$/i.test(path) ? `/api/file?path=${encodeURIComponent(path)}` : null);
      items = kept.cards.map((c) => (c.kind === 'file' ? { ...c, preview: preview(c.path), stored: Promise.resolve() } : { ...c, noted: Promise.resolve(c.annotation) }));
      changed();
      drawCards();
    },
    /** @param {string} text */
    setText(text) {
      draft.value = text;
      changed();
    },
    /** Shows text in the draft without taking it as the user's: a rewrite while Optimize tries it. @param {string} text */
    show(text) {
      draft.value = text;
      paintMarks(marks, text, shell);
      fit();
    },
    /** @param {number} start @param {number} end @param {string} text */
    replace(start, end, text) {
      draft.setRangeText(text, start, end, 'end');
      changed();
    },
    /** Holds a comment at once, however long the daemon takes to keep its annotation. @param {string} quote @param {string} comment @param {Promise<string | null> | null} noted */
    addComment(quote, comment, noted) {
      /** @type {CommentCard} */
      const card = { kind: 'comment', quote, comment, annotation: null, noted: noted ?? Promise.resolve(null) };
      items = [...items, card];
      drawCards();
      showLastCard();
      void card.noted.then((id) => {
        card.annotation = id;
        // A window closed meanwhile no longer speaks for the conversation's draft.
        if (id !== null && !destroyed && items.includes(card)) onChange();
      });
    },
    /** @param {string} id @param {string | null} comment */
    annotationChanged(id, comment) {
      const card = items.find((c) => c.kind === 'comment' && c.annotation === id);
      if (!card || card.kind !== 'comment') return;
      if (comment === null) remove(card);
      else {
        card.comment = comment;
        drawCards();
      }
    },
    async settled() {
      await Promise.all(items.map((c) => (c.kind === 'file' ? c.stored : null)));
    },
    /** @param {{ withCards: boolean, draft?: (text: string) => string }} options */
    compose({ withCards, draft: sending = (text) => text }) {
      const text = draft.value;
      const taken = withCards ? items.filter((c) => c.kind !== 'file' || c.path !== null) : [];
      /** @type {QuoteComment[]} */
      const comments = [];
      /** @type {string[]} */
      const files = [];
      for (const card of taken) {
        if (card.kind === 'comment') comments.push({ quote: card.quote, comment: card.comment });
        else if (card.path) files.push(card.path);
      }
      return {
        message: withCards ? composeMessage(sending(text), comments, files) : sending(text).trim(),
        take() {
          if (draft.value === text) draft.value = '';
          items = items.filter((c) => !taken.includes(c));
          closeEditor();
          changed();
          drawCards();
          return {
            restore() {
              if (draft.value || (taken.length && items.length)) return;
              draft.value = text;
              items = [...taken, ...items];
              changed();
              drawCards();
            },
          };
        },
      };
    },
    destroy() {
      destroyed = true;
      resizes.disconnect();
      offZoom();
      pane.removeEventListener('dragover', onDragOver);
      pane.removeEventListener('dragleave', onDragLeave);
      pane.removeEventListener('drop', onDrop);
      for (const url of previews) URL.revokeObjectURL(url);
    },
  };
}

/** @typedef {ReturnType<typeof createComposer>} Composer */
