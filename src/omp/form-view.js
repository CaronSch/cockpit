/**
 * An omp `form` request drawn whole (the `ask` tool's question, read by html-form.js): its text,
 * lists, tables, code and pictures as the agent laid them out, every field a control that keeps
 * its answer until Submit, a free-text Other under each radio and checkbox group, and the cards
 * of a `<booldeck>` each answered Yes, No or left skipped.
 *
 * Nothing of the agent's markup reaches the page: the form is rebuilt from what html-form.js read,
 * its text set as text. A picture is shown only from this machine (`/api/file`) or a `data:`
 * image, and an inline `<svg>` only as an image, where it runs nothing and loads nothing; a picture
 * on the web is a link, never fetched, as a reply's is (markdown.js).
 */
import { button, el } from '../ui/dom.js';
import { withMentions } from './file-suggest.js';
import { renderImage } from './markdown-dom.js';
import { renderVisual } from './visuals.js';
import { OTHER_LABEL, choiceValue, fieldError, fieldQuestions, parseHtmlForm, spansText, textValue } from './html-form.js';
/** @import { ChoiceField, FormBlock, FormField, HtmlFormData, HtmlFormValue, Span, SwipeCard, TextField } from './html-form.js' */
/** @import { ListDir } from './file-suggest.js' */

/** Input types drawn as the agent asked; any other is a text box. */
const INPUT_TYPES = new Set(['text', 'number', 'date', 'time', 'datetime-local', 'month', 'week', 'email', 'url', 'tel', 'search', 'color', 'range', 'password']);
/** Text boxes that suggest `@` paths, as the message box does. */
const MENTION_TYPES = new Set(['text', 'search', 'textarea']);
/** @type {Record<NonNullable<Span['style']>, 'code' | 'strong' | 'em' | 'mark'>} */
const SPAN_TAG = { code: 'code', strong: 'strong', em: 'em', mark: 'mark' };

let uid = 0;

/**
 * Where the form's controls are read from at Submit: each named field's (or card's) value, or
 * undefined for one that submits nothing.
 * @typedef {{ name: string, value: () => HtmlFormValue | undefined }} Answer
 */

/**
 * The form `html` describes, drawn, and what it submits as filled in now.
 * @param {string} html
 * @param {{ cwd?: string | null, listDir?: ListDir }} [options] `cwd`: the session's folder, which a picture's
 *   relative path starts from; `listDir`: lists the folders `@` paths name in its text boxes
 * @returns {{ node: HTMLElement, data: () => HtmlFormData }}
 */
export function renderForm(html, options = {}) {
  const form = parseHtmlForm(html);
  const questions = fieldQuestions(form);
  const node = el('div', 'omp-form omp-md');
  /** @type {Answer[]} */
  const answers = [];
  const draw = drawer(options);

  for (const section of form.sections) {
    const part = el('div', section.fieldset ? 'omp-form-section is-fieldset' : 'omp-form-section');
    if (section.title.length > 0) part.append(spansInto(el('p', 'omp-form-legend'), section.title));
    for (const block of section.blocks) {
      if (block.kind !== 'field') {
        part.append(draw(block));
        continue;
      }
      const { field } = block;
      // Only a named control is answered: omp reads no other.
      if (!field.name) continue;
      const question = questions.get(field) ?? field.name;
      const drawn = field.kind === 'text' ? textField(field, question, options.listDir) : field.select && !field.multi ? selectField(field, question) : choiceField(field, question);
      part.append(drawn.node);
      answers.push({ name: field.name, value: drawn.value });
    }
    if (part.childElementCount > 0) node.append(part);
  }
  if (form.cards.length > 0) {
    const deck = el('div', 'omp-form-cards');
    for (const card of form.cards) {
      const drawn = cardRow(card, draw);
      deck.append(drawn.node);
      if (card.name) answers.push({ name: card.name, value: drawn.value });
    }
    node.append(deck);
  }

  return {
    node,
    data() {
      // One entry per name, as form data has: of the controls sharing a name, the last one answered
      // (omp's own form keeps the last), else the first giving anything (an empty group's `[]`). A
      // null prototype keeps a control named `__proto__` an ordinary entry, as omp's does.
      /** @type {HtmlFormData} */
      const data = Object.create(null);
      for (const { name, value } of answers) {
        const v = value();
        if (v === undefined) continue;
        const answered = Array.isArray(v) ? v.length > 0 : v !== '';
        if (answered || !Object.hasOwn(data, name)) data[name] = v;
      }
      return data;
    },
  };
}

/** `spans` appended to `node`, each in its emphasis, a line break where one has `\n`. @template {HTMLElement} T @param {T} node @param {readonly Span[]} spans @returns {T} */
function spansInto(node, spans) {
  for (const span of spans) {
    const host = span.style ? el(SPAN_TAG[span.style], span.style === 'code' ? 'md-inline-code' : undefined) : node;
    span.text.split('\n').forEach((line, i) => {
      if (i > 0) host.append(el('br'));
      if (line) host.append(line);
    });
    if (host !== node) node.append(host);
  }
  return node;
}

/** Draws the form's content blocks (not its fields). @param {{ cwd?: string | null }} options */
function drawer(options) {
  /** @param {Exclude<FormBlock, { kind: 'field' }>} block @returns {HTMLElement} */
  return (block) => {
    switch (block.kind) {
      case 'text':
        return spansInto(el('p', block.heading ? 'md-heading' : undefined), block.spans);
      case 'list': {
        const list = el(block.ordered ? 'ol' : 'ul');
        for (const item of block.items) list.append(spansInto(el('li'), item));
        return list;
      }
      case 'pre': {
        const pre = el('pre', 'md-code');
        pre.append(el('code', undefined, block.text));
        return pre;
      }
      case 'table':
        return table(block.rows, block.headerRows);
      case 'image':
        return picture(block.src, block.alt, options.cwd ?? null);
      case 'svg': {
        // As an image, an svg runs no script and loads nothing from elsewhere.
        const img = el('img', 'omp-form-svg');
        img.src = `data:image/svg+xml,${encodeURIComponent(block.markup)}`;
        img.alt = block.alt;
        return img;
      }
      case 'mermaid':
        return renderVisual('mermaid', block.source);
    }
  };
}

/** @param {Span[][][]} rows @param {number} headerRows */
function table(rows, headerRows) {
  const node = el('table', 'md-table');
  const head = el('thead');
  const body = el('tbody');
  rows.forEach((cells, r) => {
    const tr = el('tr');
    for (const cell of cells) tr.append(spansInto(el(r < headerRows ? 'th' : 'td'), cell));
    (r < headerRows ? head : body).append(tr);
  });
  if (head.childElementCount > 0) node.append(head);
  node.append(body);
  const wrap = el('div', 'md-table-wrap');
  wrap.append(node);
  return wrap;
}

/**
 * A picture the form shows: a `data:` image as it is, a file on this machine through the daemon
 * (a path, `~/…`, a `file:` URL, or a path relative to the session's folder), and one on the web
 * as a link to it.
 * @param {string} src @param {string} alt @param {string | null} cwd
 */
function picture(src, alt, cwd) {
  if (/^data:image\//i.test(src)) {
    const img = el('img', 'omp-form-image');
    img.src = src;
    img.alt = alt;
    return img;
  }
  if (/^https?:/i.test(src)) {
    const link = el('a', undefined, alt || src);
    link.href = src;
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    const note = el('p', 'omp-form-remote');
    note.append(link, el('span', 'omp-muted', ' (a picture on the web, not loaded)'));
    return note;
  }
  const path = /^file:/i.test(src) ? fileUrlPath(src) : /^~?\//.test(src) ? src : cwd ? `${cwd.replace(/\/$/, '')}/${src.replace(/^\.\//, '')}` : null;
  if (!path) return el('p', 'md-image-missing', `${alt ? `${alt}: ` : ''}image not found (${src})`);
  const shown = renderImage(path, alt, {});
  shown.classList.add('omp-form-image');
  return shown;
}

/** @param {string} url */
function fileUrlPath(url) {
  try {
    return decodeURIComponent(new URL(url).pathname);
  } catch {
    return null;
  }
}

/**
 * A field's frame: what it asks over its control, and under it what it breaks of its rules, once
 * the user changes it (`flag`); a broken answer is still sent, as omp's own form sends it.
 * @param {FormField} field @param {string} question @param {string} role
 */
function frame(field, question, role) {
  const node = el('div', `omp-form-field is-${field.kind}`);
  node.setAttribute('role', role);
  node.setAttribute('aria-label', question);
  const error = el('p', 'omp-form-error');
  error.hidden = true;
  return {
    node,
    error,
    /** @param {HtmlFormValue | undefined} value */
    flag(value) {
      const why = fieldError(field, value);
      error.hidden = !why;
      error.textContent = why ?? '';
    },
  };
}

/** A field's own label, over its control. @param {Span[]} label */
const ownLabel = (label) => spansInto(el('span', 'omp-form-label'), label);

/**
 * A radio or checkbox group (or a multiple select, drawn as one), its options as rows and, if
 * it has one, its free-text Other last: typing there picks it.
 * @param {ChoiceField} field @param {string} question
 */
function choiceField(field, question) {
  const type = field.multi ? 'checkbox' : 'radio';
  const group = `omp-form-${++uid}`;
  const box = frame(field, question, field.multi ? 'group' : 'radiogroup');
  if (field.label.length > 0) box.node.append(ownLabel(field.label));
  const rows = el('div', 'omp-form-choices');
  /** @type {HTMLInputElement[]} */
  const inputs = field.options.map((option) => {
    const row = el('label', 'omp-choice');
    const input = el('input');
    input.type = type;
    input.name = group;
    input.checked = option.checked;
    input.disabled = option.disabled;
    row.append(input, spansInto(el('span', 'omp-choice-text'), option.label));
    rows.append(row);
    return input;
  });
  /** @type {{ pick: HTMLInputElement, text: HTMLInputElement } | null} */
  let other = null;
  if (field.other) {
    const row = el('label', 'omp-choice is-other');
    const pick = el('input');
    pick.type = type;
    pick.name = group;
    pick.setAttribute('aria-label', OTHER_LABEL);
    const text = el('input', 'omp-field omp-form-other');
    text.type = 'text';
    text.placeholder = `${OTHER_LABEL}…`;
    text.setAttribute('aria-label', `${question}: ${OTHER_LABEL}`);
    text.addEventListener('input', () => {
      pick.checked = text.value.trim() !== '';
      pick.dispatchEvent(new Event('change', { bubbles: true }));
    });
    pick.addEventListener('change', () => {
      if (pick.checked && !text.value.trim()) text.focus();
    });
    row.append(pick, text);
    rows.append(row);
    other = { pick, text };
  }
  box.node.append(rows, box.error);
  const value = () => {
    const checked = new Set(inputs.flatMap((input, i) => (input.checked ? [i] : [])));
    const v = choiceValue(field, checked, other?.pick.checked ? other.text.value : undefined);
    // omp takes each entry of an array as one option, once: two checked options of one value (or an
    // Other typed as one) must be one entry, or it refuses the answer.
    return Array.isArray(v) ? [...new Set(v)] : v;
  };
  rows.addEventListener('change', () => box.flag(value()));
  return { node: box.node, value };
}

/** A single select: a dropdown under its label. @param {ChoiceField} field @param {string} question */
function selectField(field, question) {
  const box = frame(field, question, 'group');
  const row = el('label', 'omp-form-row');
  if (field.label.length > 0) row.append(ownLabel(field.label));
  const select = el('select', 'omp-field omp-form-select');
  select.setAttribute('aria-label', question);
  for (const option of field.options) {
    const item = el('option', undefined, spansText(option.label));
    item.disabled = option.disabled;
    select.append(item);
  }
  select.selectedIndex = field.options.findIndex((option) => option.checked);
  row.append(select);
  box.node.append(row, box.error);
  const value = () => choiceValue(field, new Set(select.selectedIndex < 0 ? [] : [select.selectedIndex]));
  select.addEventListener('change', () => box.flag(value()));
  return { node: box.node, value };
}

/** A text box (a textarea for a multiline field) under its label. @param {TextField} field @param {string} question @param {ListDir} [listDir] */
function textField(field, question, listDir) {
  const box = frame(field, question, 'group');
  const row = el('label', 'omp-form-row');
  row.append(ownLabel(field.label));
  /** @type {HTMLInputElement | HTMLTextAreaElement} */
  let control;
  if (field.multiline) {
    const area = el('textarea', 'omp-field');
    area.rows = Math.min(Math.max(field.rows, 2), 12);
    control = area;
  } else {
    const input = el('input', 'omp-field');
    input.type = INPUT_TYPES.has(field.type) ? field.type : 'text';
    if (field.min !== undefined) input.min = String(field.min);
    if (field.max !== undefined) input.max = String(field.max);
    control = input;
  }
  control.value = field.value;
  control.placeholder = field.placeholder;
  control.setAttribute('aria-label', question);
  row.append(MENTION_TYPES.has(field.type) ? withMentions(control, listDir) : control);
  box.node.append(row, box.error);
  // Untouched, it sends the text the agent wrote, as omp's defaults do: the browser would send a
  // range's midpoint, a colour's black, or nothing for a number it cannot read.
  let touched = false;
  const value = () => textValue(field, touched ? control.value : field.value);
  control.addEventListener('input', () => {
    touched = true;
    box.flag(value());
  });
  return { node: box.node, value };
}

/**
 * A card of a `<booldeck>`: what it shows, then its two sides and Skip; none is picked until the
 * user picks one, and a skipped card submits nothing.
 * @param {SwipeCard} card @param {(block: Exclude<FormBlock, { kind: 'field' }>) => HTMLElement} draw
 */
function cardRow(card, draw) {
  const node = el('div', 'omp-form-card');
  for (const block of card.blocks) if (block.kind !== 'field') node.append(draw(block));
  /** @type {boolean | null} */
  let verdict = null;
  const sides = el('div', 'omp-form-verdict');
  sides.setAttribute('role', 'group');
  /** @param {string} label @param {boolean | null} side */
  const side = (label, side) => {
    const b = button(`omp-form-side is-${side === null ? 'skip' : side ? 'yes' : 'no'}`, label, () => {
      verdict = side;
      for (const each of sides.children) each.setAttribute('aria-pressed', String(each === b));
    });
    b.setAttribute('aria-pressed', String(side === null));
    return b;
  };
  sides.append(side(card.no, false), side('Skip', null), side(card.yes, true));
  node.append(sides);
  return { node, value: () => verdict ?? undefined };
}
