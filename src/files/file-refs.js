/** Text files and folders named in text the workbench shows (an agent's reply). */

const TEXT_EXTENSIONS = new Set(
  (
    'md markdown mdx txt text log rst adoc json jsonl ndjson json5 yaml yml toml ini cfg conf csv tsv xml ' +
    'html htm css scss sass less js mjs cjs jsx ts mts cts tsx vue svelte py pyi go rs rb java kt kts scala ' +
    'swift c h cc cpp cxx hpp hh m mm cs fs sh bash zsh fish ps1 sql proto graphql gql tf hcl lua php pl r ' +
    'dart ex exs erl hs clj zig nim jl sol move cairo vy diff patch'
  ).split(' '),
);

/** @param {string} path */
export function isTextPath(path) {
  const name = path.slice(path.lastIndexOf('/') + 1);
  const dot = name.lastIndexOf('.');
  return dot > 0 && TEXT_EXTENSIONS.has(name.slice(dot + 1).toLowerCase());
}

const FILE_REF = /(^|[\s([{"'`])((?:~|\.{1,2})?\/?(?:[\w@+.-]+\/)*[\w@+-][\w@+.-]*\.[A-Za-z0-9]+)(?::(\d+)(?::\d+)?)?(?=$|[\s)\]}"'`,;!?]|[.:](?:\s|$))/g;
const PRODUCT_NAME = /^[A-Z][a-z]+\.js$/;

/** @param {string} path */
const isRef = (path) => isTextPath(path) && (path.includes('/') || !PRODUCT_NAME.test(path));

/**
 * A folder is only taken where prose rarely puts a slash: from home, `./` or `../`, under a root
 * a machine's files live in (so `/api/files` stays a route), or as a relative path ending in `/`
 * whose first name is longer than a letter (so `w/` stays shorthand; `and/or`, `1/2`, dates and
 * `owner/repo` never end in one). A URL never starts at a boundary, so none is taken.
 */
const FOLDER_REF =
  /(^|[\s([{"'`])((?:~|\.{1,2})(?:\/[\w@+.-]+)*\/?|\/(?:Users|home|tmp|var|opt|etc|private|usr|Volumes|mnt|srv)(?:\/[\w@+.-]+)*\/?|[\w@+.-][\w@+.-]+\/(?:[\w@+.-]+\/)*)(?=$|[\s)\]}"'`,;!?]|[.:](?:\s|$))/g;

/** @param {string} path */
const isFolder = (path) => path.includes('/') && (path.endsWith('/') || !(path.lastIndexOf('.') > path.lastIndexOf('/') + 1));

/** @typedef {{ text: string } | { text: string, path: string, line: number | null, folder?: true }} FileRun */

/** @param {string} text @param {RegExp} pattern @param {(match: RegExpMatchArray) => FileRun | null} take @returns {FileRun[]} */
function split(text, pattern, take) {
  /** @type {FileRun[]} */
  const parts = [];
  let at = 0;
  for (const match of text.matchAll(pattern)) {
    const run = take(match);
    if (!run) continue;
    const start = /** @type {number} */ (match.index) + match[1].length;
    if (start > at) parts.push({ text: text.slice(at, start) });
    parts.push(run);
    at = start + run.text.length;
  }
  if (at < text.length || !parts.length) parts.push({ text: text.slice(at) });
  return parts;
}

/** @param {string} text @returns {FileRun[]} */
export function splitFileRefs(text) {
  const files = split(text, FILE_REF, (match) =>
    isRef(match[2]) ? { text: match[0].slice(match[1].length), path: match[2], line: match[3] ? Number(match[3]) : null } : null,
  );
  return files.flatMap((run) =>
    'path' in run ? [run] : split(run.text, FOLDER_REF, (match) => (isFolder(match[2]) ? { text: match[2], path: match[2], line: null, folder: true } : null)),
  );
}

/** @param {string} code @returns {{ path: string, line: number | null, folder?: true } | null} */
export function fileRefOf(code) {
  const parts = splitFileRefs(code.trim());
  return parts.length === 1 && 'path' in parts[0] ? parts[0] : null;
}

/** @param {string} path @param {string | null} cwd */
export const placedPath = (path, cwd) => (/^[~/]/.test(path) || !cwd ? path : `${cwd.replace(/\/$/, '')}/${path.replace(/^\.\//, '')}`);

/** @param {string} path @param {string | null} cwd @param {Iterable<string>} files */
export function fullPath(path, cwd, files) {
  if (!/^(?:[~/]|\.\.\/)/.test(path)) {
    const tail = path.replace(/^\.\//, '');
    for (const file of files) if (file === tail || file.endsWith(`/${tail}`)) return file;
  }
  return placedPath(path, cwd);
}
