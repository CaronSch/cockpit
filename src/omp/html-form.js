/** The HTML `<form>` an omp `form` request carries, and the data a filled-in one submits. */

/** @typedef {'code' | 'strong' | 'em' | 'mark'} SpanStyle */
/** @typedef {{ text: string, style?: SpanStyle }} Span */
/** @typedef {{ kind: 'image', src: string, alt: string } | { kind: 'svg', markup: string, alt: string }} Picture */
/** @typedef {{ value: string, label: Span[], checked: boolean, disabled: boolean, pictures?: Picture[] }} ChoiceOption */
/**
 * @typedef {{ kind: 'choice', name: string, multi: boolean, select: boolean, other: boolean, label: Span[], options: ChoiceOption[], required: boolean }} ChoiceField
 */
/**
 * @typedef {{ kind: 'text', name: string, type: string, multiline: boolean, label: Span[], value: string, placeholder: string,
 *   required: boolean, min?: number, max?: number, pattern?: string, minLength?: number, maxLength?: number, rows: number }} TextField
 */
/** @typedef {ChoiceField | TextField} FormField */
/**
 * @typedef {{ kind: 'text', spans: Span[], heading: boolean }
 *   | { kind: 'list', items: Span[][], ordered: boolean }
 *   | { kind: 'pre', text: string }
 *   | { kind: 'table', rows: Span[][][], headerRows: number }
 *   | Picture
 *   | { kind: 'mermaid', source: string }
 *   | { kind: 'field', field: FormField }} FormBlock
 */
/** @typedef {{ title: Span[], blocks: FormBlock[], fieldset: boolean }} FormSection */
/** @typedef {{ name: string, blocks: FormBlock[], yes: string, no: string }} SwipeCard */
/**
 * @typedef {{ sections: FormSection[], fields: FormField[], hidden: [string, string][], cards: SwipeCard[] }} HtmlForm
 */
/** @typedef {string | number | boolean | string[]} HtmlFormValue */
/** @typedef {Record<string, HtmlFormValue>} HtmlFormData */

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

/** @param {Span[]} spans @param {string} text @param {SpanStyle | undefined} style */
function appendSpan(spans, text, style) {
  if (!text) return;
  const last = spans.at(-1);
  if (last && last.style === style) last.text += text;
  else spans.push(style ? { text, style } : { text });
}

/** @param {Span[]} spans */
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

/** @param {readonly Span[]} spans */
export const spansText = (spans) => spans.map((span) => span.text).join('');

/** @param {Span[][]} parts @returns {Span[]} */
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

/** @param {Element} control */
function choiceGroupKey(control) {
  const type = (control.getAttribute('type') ?? '').toLowerCase();
  if (control.localName !== 'input' || (type !== 'radio' && type !== 'checkbox')) return undefined;
  return `${type}\0${control.getAttribute('name') ?? ''}`;
}

/** @param {Element} control */
function isField(control) {
  const type = (control.getAttribute('type') ?? '').toLowerCase();
  return control.localName !== 'input' || (type !== 'hidden' && !IGNORED_INPUTS.has(type));
}

/** @param {string} text */
const flattenLine = (text) => text.replace(/\s+/g, ' ').trim();

/** @param {Element} svg */
function svgTitle(svg) {
  const label = svg.getAttribute('aria-label');
  if (label) return label.trim();
  const title = childElements(svg).find((child) => child.localName === 'title');
  return (title?.textContent ?? '').replace(/\s+/g, ' ').trim();
}

/** @param {Element} pre */
function mermaidSource(pre) {
  const code = pre.children.length === 1 && pre.children[0].localName === 'code' ? pre.children[0] : undefined;
  const classes = `${pre.getAttribute('class') ?? ''} ${code?.getAttribute('class') ?? ''}`;
  return /(?:^|\s)(?:language-)?mermaid(?:\s|$)/i.test(classes) ? (pre.textContent ?? '').trim() : undefined;
}

/** @param {Element} element @param {'yes' | 'no'} name */
const sideLabel = (element, name) => element.getAttribute(name)?.replace(/\s+/g, ' ').trim() || undefined;

/** @param {Element} control */
const placeholderAttr = (control) => (control.getAttribute('placeholder') ?? '').replace(/[^\S\n]*\r?\n\s*/g, ' ');

/** @param {Element} element @param {string} name */
function numberAttr(element, name) {
  const raw = element.getAttribute(name);
  if (raw === null || raw.trim() === '') return undefined;
  const value = Number(raw);
  return Number.isFinite(value) ? value : undefined;
}

/** @param {string} name @returns {Span[]} */
const nameLabel = (name) => (name ? [{ text: name.replace(/[_-]+/g, ' ') }] : []);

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

/** @param {string} html */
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

/** @param {string} html @returns {HtmlForm} */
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
  /**
   * Radio and checkbox groups by `type\0name`: their section, its block count after their latest option,
   * and the pictures right before each option, given to the options once the whole form is read.
   * @type {Map<string, { field: ChoiceField, section: FormSection, after: number, before: Picture[][] }>}
   */
  const groups = new Map();
  /** @type {Map<string, Element>} */
  const labelFor = new Map();
  /** @type {FormSection} */
  let section = { title: [], blocks: [], fieldset: false };
  sections.push(section);
  /** @type {Span[]} */
  let inline = [];
  let fieldsetDepth = 0;
  let inCard = false;

  /** @param {boolean} heading */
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
        if (inCard) break;
        fieldset(node);
        return;
      case 'booldeck':
        if (!inCard) deck(node);
        return;
      case 'card':
        if (inCard) return;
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

  /** @param {Element} element */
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

  /** @param {Element} element */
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
    const rowKeys = rows.map((row) => cellsOf(row).flatMap((cell) => [...cell.querySelectorAll(CONTROLS)].filter(isField).map(choiceGroupKey)));
    const merged = rows.some((row) =>
      cellsOf(row).some((cell) =>
        ['rowspan', 'colspan'].some((name) => {
          const span = Number.parseInt(cell.getAttribute(name) ?? '1', 10);
          return !Number.isNaN(span) && span !== 1;
        }),
      ),
    );
    const hasText = rows.map((row) => cellsOf(row).some((cell) => !cell.querySelector(CONTROLS) && spansOf(cell).length > 0));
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
      const optionRow = !inCard && hasText[index] && keys.length > 0 && keys.every(isRowOption);
      if (text.length > 0 && !optionRow) section.blocks.push({ kind: 'text', spans: text, heading: false });
      const asked = section.blocks.at(-1)?.kind === 'text' || section.title.length > 0;
      const captioned = !inCard && (new Set(keys.filter(isRowOption)).size > 1 || !asked);
      cells.forEach((cell, column) => {
        for (const each of cell.querySelectorAll(CONTROLS)) {
          const key = choiceGroupKey(each);
          const own = each.closest('label');
          const spans = own && cell.contains(own) ? spansOf(own) : spansOf(cell);
          let label = spans.length > 0 ? spans : (header[column] ?? []);
          if (optionRow) {
            const named = spans.length > 0 ? spans : detachedLabel(each);
            label = joinSpans([cellTexts.includes(spansText(named)) ? [] : named, text]);
          } else if (spans.length === 0 && isRowOption(key)) {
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

  /** @param {Element} element */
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
      if (!multi && !options.some((option) => option.checked)) {
        const first = options.find((option) => !option.disabled);
        if (first) first.checked = true;
      }
      addField({ kind: 'choice', name, multi, select: true, other: false, label: own, options, required });
      return;
    }
    if (tag === 'textarea') {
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
        const since = group.section === section ? section.blocks.slice(group.after) : [];
        group.before.push(since.every(isPicture) ? since : []);
        group.field.options.push(option);
        group.field.required ||= required;
        group.section = section;
        group.after = section.blocks.length;
        return;
      }
      /** @type {ChoiceField} */
      const field = { kind: 'choice', name, multi: type === 'checkbox', select: false, other: false, label: [], options: [option], required };
      const lead = picturesAt(section.blocks, section.blocks.length, -1);
      addField(field);
      groups.set(key, { field, section, after: section.blocks.length, before: [lead] });
      return;
    }
    addField({ kind: 'text', name, type, multiline: false, label: own.length > 0 ? own : nameLabel(name), value: value ?? '', placeholder: placeholderAttr(element), required,
      min: numberAttr(element, 'min'), max: numberAttr(element, 'max'), pattern: element.getAttribute('pattern') ?? undefined,
      minLength: numberAttr(element, 'minlength'), maxLength: numberAttr(element, 'maxlength'), rows: 1 });
  }

  /** @param {FormField} field */
  function addField(field) {
    fields.push(field);
    section.blocks.push({ kind: 'field', field });
  }

  const ids = new Set([...root.querySelectorAll(CONTROLS)].flatMap((element) => (element.id ? [element.id] : [])));
  for (const element of root.querySelectorAll('label')) {
    const target = element.getAttribute('for');
    if (target && ids.has(target) && !labelFor.has(target)) labelFor.set(target, element);
  }
  children(root, undefined);
  flush(false);
  /** @type {Set<FormBlock>} */
  const taken = new Set();
  for (const group of groups.values()) {
    const { options } = group.field;
    // Only pictures between options say each option has its own; one before or after them all may be the question's.
    if (!group.before.slice(1).some((run) => run.length > 0)) continue;
    const trailing = picturesAt(group.section.blocks, group.after, 1);
    const ownAfter = trailing.length > 0 || group.before[0].length === 0;
    options.forEach((option, i) => {
      const run = ownAfter ? (i + 1 < options.length ? group.before[i + 1] : trailing) : group.before[i];
      if (run.length === 0) return;
      option.pictures = run;
      for (const picture of run) taken.add(picture);
    });
  }
  if (taken.size > 0) for (const each of sections) each.blocks = each.blocks.filter((block) => !taken.has(block));
  for (const field of fields) {
    if (field.kind !== 'choice' || field.select || field.options.length < 2) continue;
    field.other = !field.options.some((option) => /^\s*other\b/i.test(spansText(option.label)));
  }
  return { sections: sections.filter((s) => s.blocks.length > 0 || s.title.length > 0), fields, hidden, cards };
}

/** @param {FormBlock} block @returns {block is Picture} */
const isPicture = (block) => block.kind === 'image' || block.kind === 'svg';

/**
 * The run of pictures in `blocks` from `at` forwards (step 1) or before it backwards (step -1).
 * @param {FormBlock[]} blocks @param {number} at @param {1 | -1} step @returns {Picture[]}
 */
function picturesAt(blocks, at, step) {
  /** @type {Picture[]} */
  const run = [];
  for (let i = step === 1 ? at : at - 1; i >= 0 && i < blocks.length; i += step) {
    const block = blocks[i];
    if (!isPicture(block)) break;
    if (step === 1) run.push(block);
    else run.unshift(block);
  }
  return run;
}

/** @param {ChoiceField} field */
const isArrayChoice = (field) => field.multi && field.options.length > 1;

/**
 * @param {ChoiceField} field
 * @param {ReadonlySet<number>} checked
 * @param {string} [other]
 * @returns {HtmlFormValue | undefined}
 */
export function choiceValue(field, checked, other) {
  const typed = field.other ? other?.trim() : undefined;
  const values = field.options.flatMap((option, index) => (checked.has(index) && !option.disabled ? [option.value] : []));
  if (isArrayChoice(field)) return typed ? [...values, typed] : values;
  return typed || values[0];
}

/** @param {TextField} field @param {string} text @returns {HtmlFormValue} */
export function textValue(field, text) {
  if ((field.type === 'number' || field.type === 'range') && text.trim() !== '') {
    const number = Number(text);
    if (Number.isFinite(number)) return number;
  }
  return text;
}

/** @param {FormField} field @param {HtmlFormValue | undefined} value */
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

/** @param {string} pattern */
function compilePattern(pattern) {
  try {
    return new RegExp(`^(?:${pattern})$`, 'v');
  } catch {
    return undefined;
  }
}

/** @param {HtmlForm} form @returns {Map<FormField, string>} */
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

/** @param {SwipeCard} card */
function cardQuestion(card) {
  const title = card.blocks.find((block) => block.kind === 'text');
  if (title?.kind === 'text') return flattenLine(spansText(title.spans));
  for (const block of card.blocks) if ((block.kind === 'image' || block.kind === 'svg') && block.alt) return flattenLine(block.alt);
  return card.name;
}

/** @param {string} html */
export function formQuestion(html) {
  const form = parseHtmlForm(html);
  const questions = fieldQuestions(form);
  const field = form.fields.find((f) => f.name);
  if (field) return questions.get(field) ?? field.name;
  const card = form.cards.find((c) => c.name);
  return card ? cardQuestion(card) : null;
}
