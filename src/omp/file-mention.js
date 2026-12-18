/** Paths typed in the agent pane, as `@` file mentions in its draft or plainly in its Directory field. */

/** @typedef {{ name: string, isDir: boolean }} DirEntry */
/**
 * @typedef {{ start: number, end: number, quote: '' | '"' | "'", dir: string, segment: string }} MentionQuery
 */
/**
 * @typedef {{
 *   at: (text: string, caret: number) => MentionQuery | null,
 *   complete: (query: MentionQuery, entry: DirEntry) => string,
 *   extend: (query: MentionQuery, segment: string) => string,
 *   ended?: (query: MentionQuery, entries: readonly DirEntry[]) => boolean,
 * }} PathSyntax
 */

const QUERY = /(?:^|\s)@(?:"([^"]*)|'([^']*)|([^\s"'@]*))$/;
const BREAKS_OPEN = /[\s@"']/;
const BREAKS_FINISHED = /[\s@"'`]|^[([{<]|[)\]}>.,;:!?]$/;

/** @param {string} text @param {number} caret @returns {MentionQuery | null} */
function mentionAt(text, caret) {
  const match = QUERY.exec(text.slice(0, caret));
  if (!match) return null;
  const quote = match[1] !== undefined ? '"' : match[2] !== undefined ? "'" : '';
  const path = match[1] ?? match[2] ?? match[3] ?? '';
  const cut = path.lastIndexOf('/') + 1;
  return { start: caret - path.length - quote.length - 1, end: caret, quote, dir: path.slice(0, cut), segment: path.slice(cut) };
}

/** @param {readonly DirEntry[]} entries @param {string} segment @returns {DirEntry[]} */
export function matchEntries(entries, segment) {
  const q = segment.toLowerCase();
  const showHidden = q.startsWith('.');
  /** @param {DirEntry} e */
  const rank = (e) => {
    const name = e.name.toLowerCase();
    return name.startsWith(q) ? 0 : name.includes(q) ? 1 : -1;
  };
  return entries
    .filter((e) => showHidden || !e.name.startsWith('.'))
    .map((entry) => ({ entry, rank: rank(entry) }))
    .filter((m) => m.rank >= 0)
    .sort((a, b) => a.rank - b.rank || Number(b.entry.isDir) - Number(a.entry.isDir) || a.entry.name.localeCompare(b.entry.name))
    .map((m) => m.entry);
}

/** @param {readonly DirEntry[]} matches @param {string} segment @returns {string | null} */
export function commonPrefix(matches, segment) {
  const names = matches.map((e) => e.name).filter((n) => n.toLowerCase().startsWith(segment.toLowerCase()));
  if (names.length < 2) return null;
  let end = segment.length;
  while (end < names[0].length && names.every((n) => n.length > end && n[end].toLowerCase() === names[0][end].toLowerCase())) end++;
  return end > segment.length ? names[0].slice(0, end) : null;
}

/**
 * @param {string} path
 * @param {MentionQuery['quote']} typed
 * @param {boolean} finished
 * @returns {MentionQuery['quote']}
 */
const quoteFor = (path, typed, finished) =>
  path.includes('"') ? "'" : typed || ((finished ? BREAKS_FINISHED : BREAKS_OPEN).test(path) ? '"' : '');

/** @param {MentionQuery} query @param {DirEntry} entry */
function completeEntry(query, entry) {
  const path = `${query.dir}${entry.name}${entry.isDir ? '/' : ''}`;
  const quote = quoteFor(path, query.quote, !entry.isDir);
  return entry.isDir ? `@${quote}${path}` : `@${quote}${path}${quote} `;
}

const TRAILING_PUNCTUATION = /[.,;:!?)]+$/;

/** @param {MentionQuery} query @param {readonly DirEntry[]} entries */
function endedByPunctuation(query, entries) {
  if (query.quote) return false;
  const name = query.segment.replace(TRAILING_PUNCTUATION, '');
  if (name === query.segment) return false;
  return name ? entries.some((e) => e.name === name) : query.dir.endsWith('/');
}

/** @param {MentionQuery} query @param {string} segment */
function extendSegment(query, segment) {
  const path = `${query.dir}${segment}`;
  return `@${quoteFor(path, query.quote, false)}${path}`;
}

/** `dir` as typed in a path, resolved against the folder `cwd` if relative and there is one. @param {string | null | undefined} cwd @param {string} dir */
export const resolveDir = (cwd, dir) => (/^[~/]/.test(dir) || !cwd ? dir : `${cwd.replace(/\/$/, '')}/${dir}`);

/** @type {PathSyntax} */
export const MENTIONS = { at: mentionAt, complete: completeEntry, extend: extendSegment, ended: endedByPunctuation };

/** @type {PathSyntax} */
export const PLAIN_PATH = {
  at(text, caret) {
    if (caret !== text.length) return null;
    const cut = text.lastIndexOf('/') + 1;
    return { start: 0, end: caret, quote: '', dir: text.slice(0, cut), segment: text.slice(cut) };
  },
  complete: (query, entry) => `${query.dir}${entry.name}${entry.isDir ? '/' : ''}`,
  extend: (query, segment) => `${query.dir}${segment}`,
};

const SHELL_SPECIAL = /[\s\\'"`$&|;<>()[\]{}*?!#~=%^,]/g;

/** A path as one shell word, its specials backslash-escaped (a leading `~/` kept as home). @param {string} path */
export function shellEscape(path) {
  const home = path.startsWith('~/') ? '~/' : '';
  return home + path.slice(home.length).replace(SHELL_SPECIAL, '\\$&');
}

/** @type {PathSyntax} Paths typed as shell arguments: the word at the caret, once it looks like a path. */
export const SHELL_PATH = {
  at(text, caret) {
    let start = caret;
    while (start > 0 && !(/\s/.test(text[start - 1]) && text[start - 2] !== '\\')) start--;
    if (start === 0 && text.startsWith('!')) start = 1;
    const path = text.slice(start, caret).replace(/\\(.)/g, '$1');
    if (!/^(\.\.?\/|~\/|\/)/.test(path) && !path.includes('/')) return null;
    const cut = path.lastIndexOf('/') + 1;
    return { start, end: caret, quote: '', dir: path.slice(0, cut), segment: path.slice(cut) };
  },
  complete: (query, entry) => shellEscape(`${query.dir}${entry.name}`) + (entry.isDir ? '/' : ' '),
  extend: (query, segment) => shellEscape(`${query.dir}${segment}`),
};
