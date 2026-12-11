/**
 * The HTML `<form>` an omp `form` request carries (the `ask` tool's question), read as omp reads it,
 * and the data a filled-in one submits.
 *
 * This is omp's own reader, ported (omp 19.4.9: `tools/html-form/parse.ts` and `data.ts`), so the
 * form drawn has the fields omp checks the answer against: which controls make one field (a radio
 * or checkbox group shares its type and name), which field submits an array, which one gets a
 * free-text "Other", and what each field asks. omp refuses an answer that names a field it does
 * not have or gives one the wrong shape, and the whole `ask` call fails with it. Keep it in step
 * with those files when omp changes them. The HTML is parsed into an inert document (`DOMParser`)
 * and only read: nothing of it reaches the page as markup.
 *
 * The tree comes from the browser's parser, not omp's (pi-utils `dom/parser.ts`, a lenient one
 * with no HTML insertion modes). Its character references are first made the ones omp decodes
 * (`asOmpDecodes`), so an option's text reads the same on both sides. Well-formed forms read the
 * same; malformed ones may not: a control straight in a `<table>`'s row (not a cell) or in a
 * `<select>` the browser moves out, and a `<form>` straight in a `<table>` it empties.
 */

/** Inline emphasis a span keeps from `<code>`, `<strong>`/`<b>`, `<em>`/`<i>` and `<mark>`. @typedef {'code' | 'strong' | 'em' | 'mark'} SpanStyle */
/** A run of inline text; `"\n"` in it is a hard line break (`<br>`). @typedef {{ text: string, style?: SpanStyle }} Span */
/** One answer of a choice field. @typedef {{ value: string, label: Span[], checked: boolean, disabled: boolean }} ChoiceOption */
/**
 * A radio group (`multi: false`), checkbox group (`multi: true`) or `<select>` (`select: true`).
 * `other`: the form offers a free-text "Other" answer (radio and checkbox groups of two or more
 * options that have none of their own). `label` is the control's own label: empty for a radio or
 * checkbox group, whose question is the text around it.
 * @typedef {{ kind: 'choice', name: string, multi: boolean, select: boolean, other: boolean, label: Span[], options: ChoiceOption[], required: boolean }} ChoiceField
 */
/**
 * A one-line `<input>` (`type` as written: `text`, `number`, `url`, …) or a `<textarea>` (`type`
 * `textarea`, `multiline`); `rows` is the rows a textarea asked for, 1 for an input.
 * @typedef {{ kind: 'text', name: string, type: string, multiline: boolean, label: Span[], value: string, placeholder: string,
 *   required: boolean, min?: number, max?: number, pattern?: string, minLength?: number, maxLength?: number, rows: number }} TextField
 */
/** @typedef {ChoiceField | TextField} FormField */
/**
 * A part of a section, in document order. A radio or checkbox group whose later options come after
 * other blocks of its section (text between options) has `optionsEnd`, the index past the last.
 * @typedef {{ kind: 'text', spans: Span[], heading: boolean }
 *   | { kind: 'list', items: Span[][], ordered: boolean }
 *   | { kind: 'pre', text: string }
 *   | { kind: 'table', rows: Span[][][], headerRows: number }
 *   | { kind: 'image', src: string, alt: string }
 *   | { kind: 'svg', markup: string, alt: string }
 *   | { kind: 'mermaid', source: string }
 *   | { kind: 'field', field: FormField, optionsEnd?: number }} FormBlock
 */
/** A `<fieldset>` (titled by its `<legend>`) or the loose content between fieldsets. @typedef {{ title: Span[], blocks: FormBlock[], fieldset: boolean }} FormSection */
/**
 * One yes/no question of a `<booldeck>`: answered `true` (yes), `false` (no) or skipped (no answer).
 * `name` is empty when the card has none; `yes` and `no` are what its sides say.
 * @typedef {{ name: string, blocks: FormBlock[], yes: string, no: string }} SwipeCard
 */
/**
 * A read form: what to draw, its fields in document order, its `<input type="hidden">` pairs, and
 * the cards of its `<booldeck>` decks (one deck, in order; the sections hold the text around it).
 * @typedef {{ sections: FormSection[], fields: FormField[], hidden: [string, string][], cards: SwipeCard[] }} HtmlForm
 */
/** What one control submits: text, a number (`number`/`range`), a group's values, or a card's verdict. @typedef {string | number | boolean | string[]} HtmlFormValue */
/** Submitted form data by control `name`, as omp's rpc docs define it. @typedef {Record<string, HtmlFormValue>} HtmlFormData */

/** Label of the free-text answer a radio or checkbox group gets (`ChoiceField.other`). */
export const OTHER_LABEL = 'Other';

const SKIPPED = new Set(['button', 'head', 'iframe', 'link', 'meta', 'noscript', 'script', 'style', 'template', 'title']);
const BLOCK = new Set(['address', 'article', 'aside', 'blockquote', 'dd', 'details', 'div', 'dl', 'dt', 'figure', 'figcaption', 'footer', 'header', 'li', 'main', 'nav', 'p', 'section']);
const HEADING = new Set(['h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'summary']);
/** @type {Record<string, SpanStyle>} */
const STYLE_OF = { b: 'strong', code: 'code', em: 'em', i: 'em', kbd: 'code', mark: 'mark', samp: 'code', strong: 'strong', tt: 'code' };
const IGNORED_INPUTS = new Set(['button', 'file', 'image', 'reset', 'submit']);
const CONTROLS = 'input, select, textarea';

/** @param {Node} node @returns {node is Element} */
const isElement = (node) => node.nodeType === Node.ELEMENT_NODE;
/** @param {Element} element */
const childElements = (element) => [...element.children];

/** Appends `text` to `spans`, into the last span when its style matches. @param {Span[]} spans @param {string} text @param {SpanStyle | undefined} style */
function appendSpan(spans, text, style) {
  if (!text) return;
  const last = spans.at(-1);
  if (last && last.style === style) last.text += text;
  else spans.push(style ? { text, style } : { text });
}

/**
 * Whitespace collapsed as HTML lays it out: runs become one space, spaces beside a hard break go,
 * the ends are trimmed, and empty spans drop.
 * @param {Span[]} spans
 */
function normalizeSpans(spans) {
  /** @type {Span[]} */
  const out = [];
  for (const span of spans) appendSpan(out, span.text.replace(/[^\S\n]+/g, ' ').replace(/ ?\n ?/g, '\n'), span.style);
  const first = out[0];
  if (first) first.text = first.text.replace(/^\s+/, '');
  const last = out.at(-1);
  if (last) last.text = last.text.replace(/\s+$/, '');
  return out.filter((span) => span.text !== '');
}

/** The plain text of `spans`. @param {readonly Span[]} spans */
export const spansText = (spans) => spans.map((span) => span.text).join('');

/** The non-empty parts joined into one line, separated by " · ". @param {Span[][]} parts @returns {Span[]} */
function joinSpans(parts) {
  /** @type {Span[]} */
  const joined = [];
  for (const part of parts) {
    if (part.length === 0) continue;
    if (joined.length > 0) appendSpan(joined, ' · ', undefined);
    for (const span of part) appendSpan(joined, span.text, span.style);
  }
  return joined;
}

/** The group key of a radio or checkbox: one field per type and name. Undefined for other controls. @param {Element} control */
function choiceGroupKey(control) {
  const type = (control.getAttribute('type') ?? '').toLowerCase();
  if (control.localName !== 'input' || (type !== 'radio' && type !== 'checkbox')) return undefined;
  return `${type}\0${control.getAttribute('name') ?? ''}`;
}

/** Whether a control makes a field: hidden inputs, buttons and file pickers ask nothing. @param {Element} control */
function isField(control) {
  const type = (control.getAttribute('type') ?? '').toLowerCase();
  return control.localName !== 'input' || (type !== 'hidden' && !IGNORED_INPUTS.has(type));
}

/** `text` on one line, its whitespace collapsed. @param {string} text */
const flattenLine = (text) => text.replace(/\s+/g, ' ').trim();

/** An inline svg's accessible name: its `aria-label`, else its `<title>`. @param {Element} svg */
function svgTitle(svg) {
  const label = svg.getAttribute('aria-label');
  if (label) return label.trim();
  const title = childElements(svg).find((child) => child.localName === 'title');
  return (title?.textContent ?? '').replace(/\s+/g, ' ').trim();
}

/** The source of a Mermaid `<pre class="mermaid">` or `<pre><code class="language-mermaid">`. @param {Element} pre */
function mermaidSource(pre) {
  const code = pre.children.length === 1 && pre.children[0].localName === 'code' ? pre.children[0] : undefined;
  const classes = `${pre.getAttribute('class') ?? ''} ${code?.getAttribute('class') ?? ''}`;
  return /(?:^|\s)(?:language-)?mermaid(?:\s|$)/i.test(classes) ? (pre.textContent ?? '').trim() : undefined;
}

/** A `yes`/`no` attribute, its whitespace collapsed; undefined when absent or blank. @param {Element} element @param {'yes' | 'no'} name */
const sideLabel = (element, name) => element.getAttribute(name)?.replace(/\s+/g, ' ').trim() || undefined;

/** A placeholder is one hint row: its line breaks become spaces. @param {Element} control */
const placeholderAttr = (control) => (control.getAttribute('placeholder') ?? '').replace(/[^\S\n]*\r?\n\s*/g, ' ');

/** @param {Element} element @param {string} name */
function numberAttr(element, name) {
  const raw = element.getAttribute(name);
  if (raw === null || raw.trim() === '') return undefined;
  const value = Number(raw);
  return Number.isFinite(value) ? value : undefined;
}

/** Last-resort label from a control's name: `sentry_dsn` reads `sentry dsn`. @param {string} name @returns {Span[]} */
const nameLabel = (name) => (name ? [{ text: name.replace(/[_-]+/g, ' ') }] : []);

/** The named character references omp's parser decodes (pi-utils `dom/parser.ts` `NAMED_ENTITIES`). */
const OMP_ENTITIES = Object.fromEntries(
  [
    'AElig Æ', 'Aacute Á', 'Acirc Â', 'Agrave À', 'Aring Å', 'Atilde Ã', 'Auml Ä', 'Ccedil Ç', 'ETH Ð', 'Eacute É', 'Ecirc Ê', 'Egrave È',
    'Euml Ë', 'Iacute Í', 'Icirc Î', 'Igrave Ì', 'Iuml Ï', 'Ntilde Ñ', 'Oacute Ó', 'Ocirc Ô', 'Ograve Ò', 'Oslash Ø', 'Otilde Õ', 'Ouml Ö',
    'THORN Þ', 'Uacute Ú', 'Ucirc Û', 'Ugrave Ù', 'Uuml Ü', 'Yacute Ý', 'aacute á', 'acirc â', 'aelig æ', 'agrave à', 'aring å', 'atilde ã',
    'auml ä', 'amp &', "apos '", 'bull •', 'brvbar ¦', 'ccedil ç', 'cedil ¸', 'cent ¢', 'copy ©', 'deg °', 'curren ¤', 'divide ÷',
    'emsp \u2003', 'ensp \u2002', 'euro €', 'eacute é', 'ecirc ê', 'egrave è', 'eth ð', 'euml ë', 'frac12 ½', 'frac14 ¼', 'frac34 ¾', 'gt >',
    'iacute í', 'icirc î', 'iexcl ¡', 'igrave ì', 'iquest ¿', 'iuml ï', 'hellip …', 'laquo «', 'ldquo “', 'lsquo ‘', 'lt <', 'mdash —',
    'macr ¯', 'micro µ', 'middot ·', 'nbsp \u00a0', 'ndash –', 'ntilde ñ', 'oacute ó', 'ocirc ô', 'ograve ò', 'ordf ª', 'ordm º', 'oslash ø',
    'otilde õ', 'ouml ö', 'para ¶', 'pound £', 'plusmn ±', 'quot "', 'raquo »', 'rdquo ”', 'reg ®', 'rsquo ’', 'sect §', 'shy \u00ad',
    'szlig ß', 'thorn þ', 'sup1 ¹', 'sup2 ²', 'sup3 ³', 'thinsp \u2009', 'times ×', 'trade ™', 'uacute ú', 'ucirc û', 'ugrave ù', 'uml ¨',
    'uuml ü', 'yacute ý', 'yuml ÿ', 'yen ¥',
  ].map((pair) => [pair.slice(0, pair.indexOf(' ')), pair.slice(pair.indexOf(' ') + 1)]),
);

/**
 * `html` with only the character references omp decodes left for the browser to decode the same:
 * a `;`-ended numeric one, or one of omp's names (another case of one becomes the character omp
 * reads). Any other (`&rarr;`, `&copy` without its `;`, a bare `&`) is escaped, so it stays as
 * written, as omp leaves it; a C1 numeric one (`&#150;`) becomes the control character omp reads,
 * not the windows-1252 one the browser would.
 * @param {string} html
 */
function asOmpDecodes(html) {
  return html.replace(/&(?:(#(?:x[0-9a-f]+|\d+)|[a-z][a-z0-9]+);)?/gi, (whole, /** @type {string | undefined} */ ref) => {
    if (!ref) return '&amp;';
    if (ref[0] === '#') {
      const hex = ref[1].toLowerCase() === 'x';
      const code = Number.parseInt(ref.slice(hex ? 2 : 1), hex ? 16 : 10);
      return code >= 0x80 && code <= 0x9f ? String.fromCodePoint(code) : whole;
    }
    if (Object.hasOwn(OMP_ENTITIES, ref)) return whole;
    const text = OMP_ENTITIES[ref.toLowerCase()];
    if (text === undefined) return `&amp;${whole.slice(1)}`;
    return /[<>&"']/.test(text) ? `&#${text.codePointAt(0)};` : text;
  });
}

/**
 * Reads agent-written form HTML; outside its first `<form>`, if it has one, nothing counts.
 * @param {string} html @returns {HtmlForm}
 */
export function parseHtmlForm(html) {
  const document = new DOMParser().parseFromString(asOmpDecodes(html), 'text/html');
  /** @type {Document | Element} */
  const root = document.querySelector('form') ?? document;
  /** @type {FormSection[]} */
  const sections = [];
  /** @type {FormField[]} */
  const fields = [];
  /** @type {[string, string][]} */
  const hidden = [];
  /** @type {SwipeCard[]} */
  const cards = [];
  /** Radio and checkbox groups by `type\0name`, with the section and block of their first option. @type {Map<string, { field: ChoiceField, section: FormSection, block: Extract<FormBlock, { kind: 'field' }> }>} */
  const groups = new Map();
  /** The `<label for>` naming each control, by the control's id. @type {Map<string, Element>} */
  const labelFor = new Map();
  /** @type {FormSection} */
  let section = { title: [], blocks: [], fieldset: false };
  sections.push(section);
  /** @type {Span[]} */
  let inline = [];
  let fieldsetDepth = 0;
  /** Inside a `<card>`: content only, no controls and no sections. */
  let inCard = false;

  /** Ends the inline content so far as a text block. @param {boolean} heading */
  const flush = (heading) => {
    const spans = normalizeSpans(inline);
    inline = [];
    if (spans.length > 0) section.blocks.push({ kind: 'text', spans, heading });
  };

  /** @param {Node} node @param {SpanStyle | undefined} style */
  const children = (node, style) => {
    for (const child of node.childNodes) walk(child, style);
  };

  /** @param {Node} node @param {SpanStyle | undefined} style */
  function walk(node, style) {
    if (node.nodeType === Node.TEXT_NODE) {
      appendSpan(inline, /** @type {Text} */ (node).data, style);
      return;
    }
    if (!isElement(node)) return;
    const tag = node.localName;
    if (SKIPPED.has(tag)) return;
    switch (tag) {
      case 'br':
        appendSpan(inline, '\n', undefined);
        return;
      case 'hr':
        flush(false);
        return;
      case 'input':
      case 'select':
      case 'textarea':
        control(node, undefined);
        return;
      case 'label':
        label(node, style);
        return;
      case 'fieldset':
        if (inCard) break; // a card has no sections: its fieldset is a plain block
        fieldset(node);
        return;
      case 'booldeck':
        if (!inCard) deck(node);
        return;
      case 'card':
        if (inCard) return; // a card in a card belongs to its deck on its own, not to this one
        break;
      case 'legend':
        flush(false);
        children(node, style);
        flush(true);
        return;
      case 'ul':
      case 'ol':
        list(node, tag === 'ol');
        return;
      case 'pre': {
        flush(false);
        const source = mermaidSource(node);
        // The HTML parser already drops a `<pre>`'s leading line break, as omp's reader does by hand.
        section.blocks.push(source === undefined ? { kind: 'pre', text: (node.textContent ?? '').trimEnd() } : { kind: 'mermaid', source });
        return;
      }
      case 'table':
        table(node);
        return;
      case 'img': {
        const src = node.getAttribute('src')?.trim();
        if (!src) return;
        flush(false);
        section.blocks.push({ kind: 'image', src, alt: (node.getAttribute('alt') ?? '').trim() });
        return;
      }
      case 'svg':
        flush(false);
        section.blocks.push({ kind: 'svg', markup: new XMLSerializer().serializeToString(node), alt: svgTitle(node) });
        return;
    }
    if (HEADING.has(tag)) {
      flush(false);
      children(node, style);
      flush(true);
      return;
    }
    if (BLOCK.has(tag) || tag === 'fieldset') {
      flush(false);
      children(node, style);
      flush(false);
      return;
    }
    children(node, STYLE_OF[tag] ?? style);
  }

  /** A `<booldeck>`: each `<card>` in it a `SwipeCard`; anything else in it is dropped. @param {Element} element */
  function deck(element) {
    flush(false);
    const yes = sideLabel(element, 'yes') ?? 'Yes';
    const no = sideLabel(element, 'no') ?? 'No';
    const outer = section;
    inCard = true;
    for (const card of element.querySelectorAll('card')) {
      section = { title: [], blocks: [], fieldset: false };
      children(card, undefined);
      flush(false);
      cards.push({ name: card.getAttribute('name') ?? '', blocks: section.blocks, yes: sideLabel(card, 'yes') ?? yes, no: sideLabel(card, 'no') ?? no });
    }
    inCard = false;
    section = outer;
  }

  /** The inline text of `element`, its controls left out (their label is the text around them). @param {Element} element */
  function spansOf(element) {
    /** @type {Span[]} */
    const spans = [];
    /** @param {Node} node @param {SpanStyle | undefined} style */
    const visit = (node, style) => {
      if (node.nodeType === Node.TEXT_NODE) {
        appendSpan(spans, /** @type {Text} */ (node).data, style);
        return;
      }
      if (!isElement(node)) return;
      const tag = node.localName;
      if (SKIPPED.has(tag) || tag === 'input' || tag === 'select' || tag === 'textarea' || tag === 'svg') return;
      if (tag === 'br') {
        appendSpan(spans, '\n', undefined);
        return;
      }
      // A label stays text: a picture in one reads as its alt text.
      if (tag === 'img') {
        appendSpan(spans, node.getAttribute('alt') ?? '', style);
        return;
      }
      if (BLOCK.has(tag) || HEADING.has(tag)) appendSpan(spans, ' ', undefined);
      for (const child of node.childNodes) visit(child, STYLE_OF[tag] ?? style);
    };
    for (const child of element.childNodes) visit(child, undefined);
    return normalizeSpans(spans);
  }

  /** @param {Element} element @param {SpanStyle | undefined} style */
  function label(element, style) {
    const controls = element.querySelectorAll(CONTROLS);
    if (controls.length === 0) {
      const target = element.getAttribute('for');
      if (target && labelFor.get(target) === element) return;
      children(element, style);
      return;
    }
    flush(false);
    const spans = spansOf(element);
    for (const each of controls) control(each, spans);
  }

  /** @param {Element} element */
  function fieldset(element) {
    flush(false);
    const legend = childElements(element).find((child) => child.localName === 'legend');
    if (fieldsetDepth > 0) {
      // A nested fieldset stays in the outer section; its legend becomes a heading.
      if (legend) walk(legend, undefined);
    } else {
      startSection(legend ? spansOf(legend) : [], true);
    }
    fieldsetDepth++;
    for (const child of element.childNodes) if (child !== legend) walk(child, undefined);
    flush(false);
    fieldsetDepth--;
    if (fieldsetDepth === 0) startSection([], false);
  }

  /** @param {Span[]} title @param {boolean} isFieldset */
  function startSection(title, isFieldset) {
    if (section.blocks.length === 0 && section.title.length === 0) {
      section.title = title;
      section.fieldset = isFieldset;
      return;
    }
    section = { title, blocks: [], fieldset: isFieldset };
    sections.push(section);
  }

  /** @param {Element} element @param {boolean} ordered */
  function list(element, ordered) {
    flush(false);
    if (element.querySelector(CONTROLS)) {
      // A list of controls is layout, not content: walk it as flow.
      children(element, undefined);
      flush(false);
      return;
    }
    const items = childElements(element)
      .filter((child) => child.localName === 'li')
      .map(spansOf)
      .filter((spans) => spans.length > 0);
    if (items.length > 0) section.blocks.push({ kind: 'list', items, ordered });
  }

  /** @param {Element} element */
  function table(element) {
    flush(false);
    const rows = [...element.querySelectorAll('tr')].filter((row) => row.closest('table') === element);
    /** @param {Element} row */
    const cellsOf = (row) => childElements(row).filter((cell) => cell.localName === 'td' || cell.localName === 'th');
    if (!element.querySelector(CONTROLS)) {
      const cells = rows.map((row) => cellsOf(row).map(spansOf));
      let headerRows = 0;
      while (headerRows < rows.length && (rows[headerRows].closest('thead') !== null || cellsOf(rows[headerRows]).every((cell) => cell.localName === 'th'))) headerRows++;
      if (cells.some((row) => row.length > 0)) section.blocks.push({ kind: 'table', rows: cells, headerRows });
      return;
    }
    // A table of controls. In a decision matrix (a group's options side by side in one row) each
    // row's text becomes a line, and a control with no label of its own borrows its column's
    // header. A group spread down a column, one option per row, is a list of options instead: a
    // shared header cannot tell them apart, so each is labeled by its row's text.
    const rowKeys = rows.map((row) => cellsOf(row).flatMap((cell) => [...cell.querySelectorAll(CONTROLS)].filter(isField).map(choiceGroupKey)));
    // A merged cell moves the cells after it out of their rows and columns, so neither a row's text
    // nor a column header can be trusted to label one option: a table with a rowspan or colspan
    // other than 1 (a rowspan of 0 spans to the end of its section) keeps the matrix rules.
    const merged = rows.some((row) =>
      cellsOf(row).some((cell) =>
        ['rowspan', 'colspan'].some((name) => {
          const span = Number.parseInt(cell.getAttribute(name) ?? '1', 10);
          return !Number.isNaN(span) && span !== 1;
        }),
      ),
    );
    const hasText = rows.map((row) => cellsOf(row).some((cell) => !cell.querySelector(CONTROLS) && spansOf(cell).length > 0));
    // A row without text cannot label its option. Its group still lists its options by row when at
    // least two of its rows have text; with fewer, a lone text cell is more likely a question
    // spanning the rows, so the group keeps the matrix rules.
    /** @param {string | undefined} key @returns {key is string} */
    const isRowOption = (key) =>
      !merged &&
      key !== undefined &&
      rowKeys.every((keys) => keys.indexOf(key) === keys.lastIndexOf(key)) &&
      rowKeys.filter((keys, at) => hasText[at] && keys.includes(key)).length > 1;
    /** @type {Span[][]} */
    let header = [];
    rows.forEach((row, index) => {
      const cells = cellsOf(row);
      if (cells.every((cell) => cell.localName === 'th') && !row.querySelector(CONTROLS)) {
        header = cells.map(spansOf);
        return;
      }
      const plain = cells.filter((cell) => !cell.querySelector(CONTROLS)).map(spansOf);
      const text = joinSpans(plain);
      const cellTexts = plain.map(spansText);
      const keys = rowKeys[index];
      // A row that holds only row options adds no line of its own: its text joins their labels.
      // A card drops its controls, so its rows stay text.
      const optionRow = !inCard && hasText[index] && keys.length > 0 && keys.every(isRowOption);
      if (text.length > 0 && !optionRow) section.blocks.push({ kind: 'text', spans: text, heading: false });
      // A column header captions a row option group where its first option shows, when several
      // groups share that row, or when no text or legend before the table asks the question.
      const asked = section.blocks.at(-1)?.kind === 'text' || section.title.length > 0;
      const captioned = !inCard && (new Set(keys.filter(isRowOption)).size > 1 || !asked);
      cells.forEach((cell, column) => {
        for (const each of cell.querySelectorAll(CONTROLS)) {
          const key = choiceGroupKey(each);
          const own = each.closest('label');
          const spans = own && cell.contains(own) ? spansOf(own) : spansOf(cell);
          let label = spans.length > 0 ? spans : (header[column] ?? []);
          if (optionRow) {
            // The option's own label comes first, unless one of the row's cells already reads the same.
            const named = spans.length > 0 ? spans : detachedLabel(each);
            label = joinSpans([cellTexts.includes(spansText(named)) ? [] : named, text]);
          } else if (spans.length === 0 && isRowOption(key)) {
            // A row option beside other controls takes its own label, else its row's text, which
            // also shows above it. A row without text, such as "Other: <input>", lends it the text
            // beside its other controls, else it keeps the column header.
            const named = detachedLabel(each);
            const rowLabel = named.length > 0 ? named : text.length > 0 ? text : joinSpans(cells.map((other) => (other === cell ? [] : spansOf(other))));
            if (rowLabel.length > 0) label = rowLabel;
          }
          const caption = header[column];
          if (captioned && isRowOption(key) && !groups.has(key) && caption && caption.length > 0) {
            section.blocks.push({ kind: 'text', spans: caption, heading: false });
          }
          control(each, label);
        }
      });
    });
  }

  /** The label of a control outside any `<label>` around it: its `<label for>`, else `aria-label`, `title`. @param {Element} element */
  function detachedLabel(element) {
    const named = element.id ? labelFor.get(element.id) : undefined;
    if (named) return spansOf(named);
    const text = element.getAttribute('aria-label') ?? element.getAttribute('title');
    return text ? normalizeSpans([{ text }]) : [];
  }

  /** @param {Element} element @param {Span[] | undefined} wrapping */
  function control(element, wrapping) {
    flush(false);
    if (inCard) return;
    const own = wrapping && wrapping.length > 0 ? wrapping : detachedLabel(element);
    const name = element.getAttribute('name') ?? '';
    const required = element.hasAttribute('required');
    const tag = element.localName;
    if (tag === 'select') {
      const multi = element.hasAttribute('multiple');
      const options = [...element.querySelectorAll('option')].map((option) => {
        const text = (option.textContent ?? '').replace(/\s+/g, ' ').trim();
        return { value: option.getAttribute('value') ?? text, label: [{ text }], checked: option.hasAttribute('selected'), disabled: option.hasAttribute('disabled') };
      });
      // A single select always has a choice: the first enabled option, unless one is marked.
      if (!multi && !options.some((option) => option.checked)) {
        const first = options.find((option) => !option.disabled);
        if (first) first.checked = true;
      }
      addField({ kind: 'choice', name, multi, select: true, other: false, label: own, options, required });
      return;
    }
    if (tag === 'textarea') {
      // The HTML parser already drops a textarea's leading line break, as omp's reader does by hand.
      const value = element.textContent ?? '';
      addField({ kind: 'text', name, type: 'textarea', multiline: true, label: own.length > 0 ? own : nameLabel(name), value, placeholder: placeholderAttr(element),
        required, minLength: numberAttr(element, 'minlength'), maxLength: numberAttr(element, 'maxlength'), rows: numberAttr(element, 'rows') ?? 4 });
      return;
    }
    const type = (element.getAttribute('type') ?? 'text').toLowerCase();
    const value = element.getAttribute('value');
    if (!isField(element)) {
      if (type === 'hidden' && name) hidden.push([name, value ?? '']);
      return;
    }
    if (type === 'radio' || type === 'checkbox') {
      /** @type {ChoiceOption} */
      const option = { value: value ?? 'on', label: own.length > 0 ? own : [{ text: value ?? name }], checked: element.hasAttribute('checked'), disabled: element.hasAttribute('disabled') };
      const key = /** @type {string} */ (choiceGroupKey(element));
      const group = groups.get(key);
      if (group) {
        group.field.options.push(option);
        group.field.required ||= required;
        if (group.section === section && section.blocks.at(-1) !== group.block) group.block.optionsEnd = section.blocks.length;
        return;
      }
      /** @type {ChoiceField} */
      const field = { kind: 'choice', name, multi: type === 'checkbox', select: false, other: false, label: [], options: [option], required };
      groups.set(key, { field, section, block: addField(field) });
      return;
    }
    addField({ kind: 'text', name, type, multiline: false, label: own.length > 0 ? own : nameLabel(name), value: value ?? '', placeholder: placeholderAttr(element), required,
      min: numberAttr(element, 'min'), max: numberAttr(element, 'max'), pattern: element.getAttribute('pattern') ?? undefined,
      minLength: numberAttr(element, 'minlength'), maxLength: numberAttr(element, 'maxlength'), rows: 1 });
  }

  /** @param {FormField} field */
  function addField(field) {
    /** @type {Extract<FormBlock, { kind: 'field' }>} */
    const block = { kind: 'field', field };
    fields.push(field);
    section.blocks.push(block);
    return block;
  }

  // Only a `<label for>` naming a control counts: the first one for each.
  const ids = new Set([...root.querySelectorAll(CONTROLS)].flatMap((element) => (element.id ? [element.id] : [])));
  for (const element of root.querySelectorAll('label')) {
    const target = element.getAttribute('for');
    if (target && ids.has(target) && !labelFor.has(target)) labelFor.set(target, element);
  }
  children(root, undefined);
  flush(false);
  for (const field of fields) {
    if (field.kind !== 'choice' || field.select || field.options.length < 2) continue;
    field.other = !field.options.some((option) => /^\s*other\b/i.test(spansText(option.label)));
  }
  return { sections: sections.filter((s) => s.blocks.length > 0 || s.title.length > 0), fields, hidden, cards };
}

/** Whether a choice field submits an array (a checkbox group, a multiple select) rather than one value. @param {ChoiceField} field */
export const isArrayChoice = (field) => field.multi && field.options.length > 1;

/**
 * What a choice field submits, given the indices of its checked options and, when its "Other"
 * answer is chosen, that answer's text: the text stands in for a radio's value, or joins a
 * checkbox group's array. Undefined when it submits nothing; blank Other text is no answer.
 * @param {ChoiceField} field @param {ReadonlySet<number>} checked @param {string} [other]
 * @returns {HtmlFormValue | undefined}
 */
export function choiceValue(field, checked, other) {
  const typed = field.other ? other?.trim() : undefined;
  const values = field.options.flatMap((option, index) => (checked.has(index) && !option.disabled ? [option.value] : []));
  if (isArrayChoice(field)) return typed ? [...values, typed] : values;
  return typed || values[0];
}

/** What a text field submits: a number for a numeric `number`/`range` input, else its text. @param {TextField} field @param {string} text @returns {HtmlFormValue} */
export function textValue(field, text) {
  if ((field.type === 'number' || field.type === 'range') && text.trim() !== '') {
    const number = Number(text);
    if (Number.isFinite(number)) return number;
  }
  return text;
}

/**
 * Why `value` breaks one of `field`'s rules (`required`, a number's `min`/`max`,
 * `minlength`/`maxlength`, an email's or URL's shape, `pattern`), or undefined when it breaks
 * none. omp only flags these, as the form does: a broken answer is still sent.
 * @param {FormField} field @param {HtmlFormValue | undefined} value
 */
export function fieldError(field, value) {
  if (field.kind === 'choice') {
    const empty = value === undefined || (Array.isArray(value) && value.length === 0);
    if (!field.required || !empty) return undefined;
    return isArrayChoice(field) ? 'Select at least one' : 'Required';
  }
  const text = value === undefined ? '' : String(value);
  if (text.trim() === '') return field.required ? 'Required' : undefined;
  if (field.type === 'number' || field.type === 'range') {
    const number = Number(text);
    if (!Number.isFinite(number)) return 'Enter a number';
    if (field.min !== undefined && number < field.min) return `Must be at least ${field.min}`;
    if (field.max !== undefined && number > field.max) return `Must be at most ${field.max}`;
  }
  if (field.minLength !== undefined && text.length < field.minLength) return `Needs at least ${field.minLength} characters`;
  if (field.maxLength !== undefined && text.length > field.maxLength) return `At most ${field.maxLength} characters`;
  if (field.type === 'email' && !/^[^\s@]+@[^\s@]+$/.test(text)) return 'Enter an email address';
  if (field.type === 'url' && !URL.canParse(text)) return 'Enter a full URL';
  if (field.pattern && compilePattern(field.pattern)?.test(text) === false) {
    return `Must match ${field.pattern.length > 40 ? `${field.pattern.slice(0, 39)}…` : field.pattern}`;
  }
  return undefined;
}

/** `^(?:pattern)$`, as HTML matches `pattern`; undefined for a pattern that is no regular expression. @param {string} pattern */
function compilePattern(pattern) {
  try {
    return new RegExp(`^(?:${pattern})$`, 'v');
  } catch {
    return undefined;
  }
}

/**
 * The question each field answers: its own label, else the text block right before it (`<p>Which
 * database?</p>` over a radio group), else its section's title, else a lone option's label (a
 * single checkbox), else its name.
 * @param {HtmlForm} form @returns {Map<FormField, string>}
 */
export function fieldQuestions(form) {
  /** @type {Map<FormField, string>} */
  const questions = new Map();
  for (const section of form.sections) {
    const title = spansText(section.title);
    let caption = '';
    for (const block of section.blocks) {
      if (block.kind === 'field') {
        const field = block.field;
        const lone = field.kind === 'choice' && field.options.length === 1 ? spansText(field.options[0].label) : '';
        questions.set(field, flattenLine(spansText(field.label) || caption || title || lone || field.name));
        caption = '';
        continue;
      }
      caption = block.kind === 'text' ? spansText(block.spans) : '';
    }
  }
  return questions;
}

/** The question a card asks: its first text, else its first picture's alt text, else its name. @param {SwipeCard} card */
export function cardQuestion(card) {
  const title = card.blocks.find((block) => block.kind === 'text');
  if (title?.kind === 'text') return flattenLine(spansText(title.spans));
  for (const block of card.blocks) if ((block.kind === 'image' || block.kind === 'svg') && block.alt) return flattenLine(block.alt);
  return card.name;
}

/** What a form asks first, for a notification: its first named field's question, else its first card's. @param {string} html */
export function formQuestion(html) {
  const form = parseHtmlForm(html);
  const questions = fieldQuestions(form);
  const field = form.fields.find((f) => f.name);
  if (field) return questions.get(field) ?? field.name;
  const card = form.cards.find((c) => c.name);
  return card ? cardQuestion(card) : null;
}
