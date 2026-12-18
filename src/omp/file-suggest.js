/** Path suggestions in the agent pane's text boxes. */
import { el } from '../ui/dom.js';
import { fileIcon, folderIcon } from '../ui/icons.js';
import { MENTIONS, commonPrefix, matchEntries } from './file-mention.js';
import { createSuggestions } from './suggestions.js';
/** @import { DirEntry, MentionQuery, PathSyntax } from './file-mention.js' */
/** @import { DirListing } from '../../daemon/wire.js' */
/** @import { Suggestions } from './suggestions.js' */

/** @typedef {(dir: string) => Promise<DirListing>} ListDir */

const MAX_ROWS = 50;

/**
 * @param {{
 *   draft: HTMLTextAreaElement | HTMLInputElement,
 *   syntax: PathSyntax,
 *   foldersOnly?: boolean,
 *   enter?: true | 'moved',
 *   list: Suggestions,
 *   listDir: (dir: string) => Promise<DirListing>,
 *   replace: (start: number, end: number, text: string) => void,
 * }} options `syntax` says how paths are written in `draft`; `foldersOnly` leaves files out;
 * `enter` is when Enter takes the selected row (`SuggestOptions`), always unless told;
 * `listDir` lists a folder as typed in a path; `replace` puts `text` in the draft in place of
 * `start`…`end`, leaving the caret after it.
 */
export function createFileSuggest({ draft, syntax, foldersOnly = false, enter = true, list, listDir, replace }) {
  /** @type {Map<string, Promise<DirListing>>} */
  const listings = new Map();
  let showing = '';

  function current() {
    const caret = draft.selectionStart;
    return caret !== null && caret === draft.selectionEnd ? syntax.at(draft.value, caret) : null;
  }
  /** @param {MentionQuery} q */
  const key = (q) => `${q.start}:${q.quote}${q.dir}`;

  /** @param {string} dir */
  function listing(dir) {
    let pending = listings.get(dir);
    if (!pending) {
      pending = listDir(dir);
      listings.set(dir, pending);
      pending.catch(() => listings.delete(dir));
    }
    return pending;
  }

  /** @param {MentionQuery} shown @param {(q: MentionQuery) => string} text */
  function complete(shown, text) {
    const q = current();
    if (q && key(q) === key(shown)) replace(q.start, q.end, text(q));
    update();
  }

  /** @param {MentionQuery} q @param {DirListing} found */
  function draw(q, found) {
    if (syntax.ended?.(q, found.entries)) return list.hide();
    const matches = matchEntries(foldersOnly ? found.entries.filter((e) => e.isDir) : found.entries, q.segment);
    const shown = matches.slice(0, MAX_ROWS);
    const more = matches.length - shown.length;
    const note = found.truncated
      ? `Only the first ${found.entries.length} entries of this folder are listed`
      : more > 0
        ? `${more} more: type to narrow`
        : undefined;
    /** @param {DirEntry} entry */
    const pick = (entry) => () => complete(q, (now) => syntax.complete(now, entry));
    list.show(
      shown.map((entry) => ({
        cells: [
          entry.isDir ? folderIcon() : fileIcon(),
          entry.isDir ? el('span', 'omp-suggestion-path is-dir', `${entry.name}/`) : el('span', 'omp-suggestion-path', entry.name),
        ],
        pick: pick(entry),
      })),
      {
        enter,
        note,
        tab(moved, selected) {
          const prefix = moved ? null : commonPrefix(matches, q.segment);
          if (prefix) complete(q, (now) => syntax.extend(now, prefix));
          else selected.pick();
        },
      },
    );
  }

  function close() {
    showing = '';
    listings.clear();
    list.hide();
  }

  function update() {
    const q = current();
    if (!q) {
      if (showing) close();
      return false;
    }
    const at = `${key(q)}/${q.segment}`;
    showing = at;
    listing(q.dir).then(
      (found) => {
        if (showing === at) draw(q, found);
      },
      () => {
        if (showing === at) list.hide();
      },
    );
    return true;
  }

  return { update, close };
}

/**
 * @param {HTMLInputElement | HTMLTextAreaElement} field
 * @param {ListDir | undefined} listDir
 * @param {{ syntax?: PathSyntax, enter?: true | 'moved' }} [options] how paths are written in
 * `field`, `@` mentions unless told; `enter` as for `createFileSuggest`.
 * @returns {HTMLElement}
 */
export function withMentions(field, listDir, { syntax = MENTIONS, enter = true } = {}) {
  if (!listDir) return field;
  const list = createSuggestions();
  const files = createFileSuggest({
    draft: field,
    syntax,
    enter,
    list,
    listDir,
    replace(start, end, text) {
      field.setRangeText(text, start, end, 'end');
      field.dispatchEvent(new Event('input'));
    },
  });
  field.spellcheck = false;
  field.addEventListener('input', () => files.update());
  field.addEventListener('blur', () => files.close());
  /** @type {HTMLElement} */ (field).addEventListener('keydown', (e) => {
    if (e.isComposing || list.key(e)) return;
    if (e.key === 'Escape' && list.open) {
      e.preventDefault();
      e.stopPropagation();
      files.close();
    }
  });
  const wrap = el('div', 'omp-mention-field');
  wrap.append(field, list.root);
  return wrap;
}
