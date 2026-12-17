/** Pull requests named in text the workbench shows (an agent's reply, a pull request's description): a link to one on GitHub (`https://github.com/owner/repo/pull/123`, any page of it), or GitHub's own references, `owner/repo#123`, and `#123`, which names a pull request of the repository the text is about. */

export const REPO = /^[A-Za-z0-9][A-Za-z0-9-]*\/(?!\.\.?$)[\w.-]+$/;
const PULL_URL = /^https:\/\/github\.com\/([A-Za-z0-9][A-Za-z0-9-]*\/(?!\.\.?\/)[\w.-]+)\/pull\/(\d+)(?:[/?#].*)?$/;
const SHORT_REF = /(^|[\s([{])((?:[A-Za-z0-9][A-Za-z0-9-]*\/[\w.-]+)?)#(\d+)(?![\w-])/g;

/** @param {string} href @returns {{ repo: string, number: number } | null} */
export function pullOfUrl(href) {
  const match = PULL_URL.exec(href);
  return match ? { repo: match[1], number: Number(match[2]) } : null;
}

/** @typedef {{ text: string } | { text: string, number: number, repo: string | null }} TextRun */

/** @param {string} text @returns {TextRun[]} */
export function splitRefs(text) {
  /** @type {TextRun[]} */
  const parts = [];
  let at = 0;
  for (const match of text.matchAll(SHORT_REF)) {
    const repo = match[2] || null;
    if (repo && !REPO.test(repo)) continue;
    const start = match.index + match[1].length;
    if (start > at) parts.push({ text: text.slice(at, start) });
    const ref = `${match[2]}#${match[3]}`;
    parts.push({ text: ref, number: Number(match[3]), repo });
    at = start + ref.length;
  }
  if (at < text.length || !parts.length) parts.push({ text: text.slice(at) });
  return parts;
}
