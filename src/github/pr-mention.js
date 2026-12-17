/** `#` pull request mentions typed in the agent pane's message box: the one the caret ends, the pull requests and repositories that match what is typed, and the text that completes it, kept free of the DOM so they can be tested. */
/** @import { PullSummary, RepoSummary } from '../../daemon/wire.js' */

const TYPED_REPO = /^[A-Za-z0-9][\w.-]*(?:\/[\w.-]+)?$/;
const QUERY = /(?:^|\s)(?:([A-Za-z0-9][\w.-]*(?:\/[\w.-]+)?)#|#)([^\s#]*)$/;

/** @typedef {{ start: number, end: number, repo: string | null, query: string }} PullQuery */

/** @param {string} text @param {number} caret @returns {PullQuery | null} */
export function pullQueryAt(text, caret) {
  const before = text.slice(0, caret);
  const match = QUERY.exec(before);
  if (!match) return null;
  const start = caret - match[0].trimStart().length;
  if (match[1]) return { start, end: caret, repo: match[1], query: match[2] };
  const colon = match[2].indexOf(':');
  const named = colon > 0 ? match[2].slice(0, colon) : '';
  if (named && TYPED_REPO.test(named)) return { start, end: caret, repo: named, query: match[2].slice(colon + 1) };
  return { start, end: caret, repo: null, query: match[2] };
}

/** @param {readonly PullSummary[]} prs @param {string} query @returns {PullSummary[]} */
export function matchPulls(prs, query) {
  const q = query.trim().toLowerCase();
  if (!q) return [...prs];
  if (/^\d+$/.test(q)) return prs.filter((pr) => String(pr.number).startsWith(q));
  const words = q.split(/[\s_-]+/).filter(Boolean);
  const holding = prs.filter((pr) => words.every((w) => pr.title.toLowerCase().includes(w)));
  const starts = (/** @type {PullSummary} */ pr) => pr.title.toLowerCase().startsWith(q);
  return [...holding.filter(starts), ...holding.filter((pr) => !starts(pr))];
}

/** @param {string} repo */
const nameOf = (repo) => repo.slice(repo.indexOf('/') + 1);

/**
 * @param {readonly RepoSummary[]} repos @param {string} query @param {string | null} own @returns {RepoSummary[]}
 */
export function matchRepos(repos, query, own) {
  const q = query.trim().toLowerCase();
  if (!q || /^\d+$/.test(q)) return [];
  const others = repos.filter((r) => r.repo !== own && nameOf(r.repo).toLowerCase().includes(q));
  const starts = (/** @type {RepoSummary} */ r) => nameOf(r.repo).toLowerCase().startsWith(q);
  return [...others.filter(starts), ...others.filter((r) => !starts(r))];
}

/** @param {string} typed @param {readonly RepoSummary[]} repos @returns {string | null} */
export function resolveRepo(typed, repos) {
  if (typed.includes('/')) return typed;
  const name = typed.toLowerCase();
  return repos.find((r) => nameOf(r.repo).toLowerCase() === name)?.repo ?? null;
}

/** @param {string} repo @param {string | null} own */
export function completeRepo(repo, own) {
  const sameOwner = own !== null && repo.split('/')[0] === own.split('/')[0];
  return `${sameOwner ? nameOf(repo) : repo}#`;
}

/** @param {number} number @param {string | null} repo @param {string | null} own */
export const completePull = (number, repo, own) => `${repo && repo !== own ? repo : ''}#${number} `;
