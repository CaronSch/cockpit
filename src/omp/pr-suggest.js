/** Pull request suggestions in the agent pane's message box. */
import { el } from '../ui/dom.js';
import { completePull, completeRepo, matchPulls, matchRepos, pullQueryAt, resolveRepo } from '../github/pr-mention.js';
/** @import { PullList, RepoList } from '../../daemon/wire.js' */
/** @import { Suggestions } from './suggestions.js' */

const MAX_ROWS = 30;
const MAX_REPO_ROWS = 5;

/** @param {unknown} err @returns {{ connected: false, reason: string }} */
const failed = (err) => ({ connected: false, reason: String(err) });

/**
 * @param {{
 *   draft: HTMLTextAreaElement,
 *   list: Suggestions,
 *   repos: () => Promise<RepoList>,
 *   pulls: (repo: string | null) => Promise<PullList>,
 *   replace: (start: number, end: number, text: string) => void,
 * }} options `repos` reads the conversation's repository and its owner's others; `pulls` reads
 * the pull requests of a repository (`owner/name`), or of the conversation's (null); `replace`
 * puts `text` in the draft in place of `start`…`end`, leaving the caret after it.
 */
export function createPullSuggest({ draft, list, repos, pulls, replace }) {
  /** @type {Promise<RepoList> | null} */
  let reposRead = null;
  /** @type {RepoList | null} */
  let reposKnown = null;
  /** @type {Map<string, Promise<PullList>>} */
  const pullsRead = new Map();
  let showing = -1;

  const current = () => (draft.selectionStart === draft.selectionEnd ? pullQueryAt(draft.value, draft.selectionStart) : null);

  /** @param {string | null} repo */
  function pullsOf(repo) {
    const key = repo ?? '';
    let read = pullsRead.get(key);
    if (!read) pullsRead.set(key, (read = pulls(repo).catch(failed)));
    return read;
  }

  function hide() {
    if (showing !== -1) list.hide();
    showing = -1;
  }

  function close() {
    reposRead = null;
    reposKnown = null;
    pullsRead.clear();
    hide();
  }

  function update() {
    const q = current();
    if (!q) {
      close();
      return false;
    }
    if (!reposRead) {
      const read = (reposRead = repos().catch(failed));
      void read.then((known) => {
        if (reposRead !== read) return;
        reposKnown = known;
        if (current()?.repo === null) update();
      });
    }
    void (async () => {
      const known = q.repo === null ? reposKnown : await reposRead;
      const own = known?.connected ? known.repo : null;
      const all = known?.connected ? known.repos : [];
      const repo = q.repo === null ? own : resolveRepo(q.repo, all);
      const found = q.repo === null || repo !== null ? await pullsOf(q.repo === null || repo === own ? null : repo) : null;
      const now = current();
      if (!now || now.start !== q.start || now.repo !== q.repo || now.query !== q.query) return;
      const repoRows = q.repo === null ? matchRepos(all, q.query, own).slice(0, MAX_REPO_ROWS) : [];
      const pullRows = found?.connected ? matchPulls(found.pulls, q.query).slice(0, MAX_ROWS) : [];
      if (!repoRows.length && !pullRows.length) return hide();
      const prefix = repo && repo !== own ? completeRepo(repo, own) : '#';
      showing = q.start;
      list.show(
        [
          ...repoRows.map((r) => ({
            cells: [el('span', 'omp-suggestion-name', completeRepo(r.repo, own)), el('span', 'omp-suggestion-desc', r.description), el('span', 'omp-muted', 'repository')],
            pick: () => {
              replace(q.start, draft.selectionStart, completeRepo(r.repo, own));
              close();
              update();
            },
          })),
          ...pullRows.map((pull) => ({
            cells: [
              el('span', 'omp-suggestion-name', `${prefix}${pull.number}`),
              el('span', 'omp-suggestion-desc', pull.title),
              el('span', 'omp-muted', `${pull.isDraft ? 'draft' : pull.state.toLowerCase()} · ${pull.author}`),
            ],
            pick: () => {
              replace(q.start, draft.selectionStart, completePull(pull.number, repo, own));
              close();
            },
          })),
        ],
        // A bare `#` (or `name#`) takes Enter only once the arrows picked a row: Enter otherwise sends.
        { enter: q.query ? true : 'moved' },
      );
    })();
    return true;
  }

  return { update, close };
}
