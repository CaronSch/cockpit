/** The form a window starts something in a directory from (an agent, a shell): a heading, one path field with Start inside it that suggests folders as it is typed, and the latest conversations' folders as rows, each a click from starting there. */
import { button, el } from './dom.js';
import { errorMessage, tildeHome } from './format.js';
import { folderIcon } from './icons.js';
import { createSuggestions } from '../omp/suggestions.js';
import { createFileSuggest } from '../omp/file-suggest.js';
import { PLAIN_PATH } from '../omp/file-mention.js';
import { recentDirs } from '../omp/recent-dirs.js';
import { listConversations } from '../sessions/running.js';
/** @import { DaemonClient } from '../daemon/client.js' */

/**
 * @param {{ daemon: DaemonClient, title: string, recentLabel: (dir: string) => string, cwd: string | null,
 *   start: (dir: string) => Promise<void>, failed?: string | null, note?: string | null, choice?: HTMLElement | null }} o
 *   `recentLabel` names a recent folder's row for screen readers; `cwd` is the path offered, else
 *   the daemon's default; `failed` says why an earlier start failed; `note` says what else
 *   starting does; `choice` is what else to pick (an agent window's harness).
 * @returns {HTMLFormElement}
 */
export function directoryForm({ daemon, title, recentLabel, cwd, start, failed = null, note = null, choice = null }) {
  const form = el('form', 'omp-setup');
  const input = el('input', 'omp-setup-input');
  input.type = 'text';
  input.spellcheck = false;
  input.autocomplete = 'off';
  input.placeholder = '~/code/project';
  input.setAttribute('aria-label', 'Directory');
  // Read as the daemon reads a new session's directory (relative to home).
  const suggestions = createSuggestions();
  const folders = createFileSuggest({
    draft: input,
    syntax: PLAIN_PATH,
    foldersOnly: true,
    // Enter starts in the folder typed; it takes a suggestion only once the arrows picked one.
    enter: 'moved',
    list: suggestions,
    listDir: (dir) => daemon.listFiles(dir),
    replace: (from, to, text) => input.setRangeText(text, from, to, 'end'),
  });
  input.addEventListener('focus', () => folders.update());
  input.addEventListener('input', () => folders.update());
  input.addEventListener('blur', () => folders.close());
  input.addEventListener('keydown', (e) => {
    if (e.isComposing) return;
    if (suggestions.key(e)) {
      if (e.key === 'Enter') folders.close();
    } else if (e.key === 'Escape' && suggestions.open) {
      e.preventDefault();
      folders.close();
    }
  });
  if (cwd) input.value = cwd;
  else {
    // The default may arrive while the user types: never write over it.
    let typed = false;
    input.addEventListener('input', () => (typed = true), { once: true });
    daemon
      .config()
      .then((c) => {
        if (typed || input.value) return;
        input.value = c.defaultCwd;
        // Selected so typing replaces it, but not focused: that would raise a phone's keyboard.
        input.setSelectionRange(0, input.value.length);
        folders.update();
      })
      .catch(() => {});
  }
  const submit = el('button', 'btn btn-accent', 'Start');
  submit.type = 'submit';
  const error = el('p', 'omp-error', failed ?? '');
  error.hidden = !failed;
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    const dir = input.value.trim();
    if (!dir || submit.disabled) return;
    folders.close();
    submit.disabled = true;
    error.hidden = true;
    start(dir)
      .catch((err) => {
        error.textContent = errorMessage(err);
        error.hidden = false;
      })
      .finally(() => (submit.disabled = false));
  });
  const recent = el('div', 'omp-recent');
  recent.setAttribute('role', 'group');
  recent.setAttribute('aria-label', 'Recent folders');
  Promise.all([daemon.config(), daemon.history()])
    .then(([c, past]) => {
      for (const dir of recentDirs(listConversations(past, daemon.sessions(), { directory: null }))) {
        const shown = tildeHome(dir, c.home);
        const row = button('omp-recent-dir', '', () => {
          input.value = dir;
          form.requestSubmit();
        });
        const words = el('span', 'omp-recent-words');
        words.append(el('span', 'omp-recent-name', dir.split('/').filter(Boolean).at(-1) ?? dir), el('span', 'omp-recent-path', shown));
        row.append(folderIcon(), words);
        row.setAttribute('aria-label', recentLabel(shown));
        recent.append(row);
      }
    })
    .catch(() => {});
  // The list drops down over what is below, so nothing moves as it opens and closes.
  const field = el('div', 'omp-setup-field');
  const box = el('div', 'omp-setup-box');
  box.append(input, submit);
  field.append(box, suggestions.root);
  form.append(
    el('h2', 'omp-setup-title', title),
    el('p', 'omp-muted', note ?? 'Pick a recent folder, or type a path.'),
    ...(choice ? [choice] : []),
    field,
    error,
    recent,
  );
  // A touch screen keeps its keyboard down, so the recent folders stay in view, until the field is tapped.
  if (matchMedia('(pointer: fine)').matches) queueMicrotask(() => input.focus());
  return form;
}
