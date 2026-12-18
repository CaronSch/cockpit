/** Opening a file window (widgets/file.js) from text that names a text file or a note through an Obsidian wiki link, and a terminal in a folder it names. */
import { DaemonError, getDaemon } from '../daemon/client.js';
import { fullPath } from './file-refs.js';
/** @import { LeafParams } from '../layout/grid-model.js' */
/** @import { WidgetContext } from '../widgets/registry.js' */

/** @typedef {{ path: string, line: number | null } | { wiki: string, from: string | null }} Shown */

/** @param {Shown} shown @returns {LeafParams} */
const fileParams = (shown) => ('wiki' in shown ? { path: null, line: null, wiki: shown.wiki, from: shown.from } : { path: shown.path, line: shown.line, wiki: null, from: null });

/**
 * @param {{ root: HTMLElement, ctx: WidgetContext, cwd: () => string | null, files?: (ref: HTMLElement) => Iterable<string> }} options
 * @returns {() => void} stops it
 */
export function attachFileRefs({ root, ctx, cwd, files }) {
  /** @param {EventTarget | null} target */
  function marked(target) {
    if (!(target instanceof Element)) return null;
    const ref = /** @type {HTMLElement | null} */ (target.closest('.md-file-ref, .md-wiki-link'));
    return ref && root.contains(ref) && !ref.closest('a') ? ref : null;
  }

  /** @param {HTMLElement} ref @returns {Shown | null} */
  function named(ref) {
    const wiki = ref.dataset.wiki;
    if (wiki) return { wiki, from: cwd() };
    if (!ref.dataset.path) return null;
    const line = Number(ref.dataset.line);
    return { path: fullPath(ref.dataset.path, cwd(), files?.(ref) ?? []), line: Number.isInteger(line) && line > 0 ? line : null };
  }

  /** @param {PointerEvent} event */
  function onPointerDown(event) {
    const ref = event.button === 0 ? marked(event.target) : null;
    const shown = ref && !ref.classList.contains('md-folder-ref') && named(ref);
    if (!shown) return;
    event.preventDefault();
    const name = 'wiki' in shown ? shown.wiki : shown.path;
    ctx.dragWidget('file', fileParams(shown), event, { label: name.slice(name.lastIndexOf('/') + 1), into: true });
  }

  /** @param {MouseEvent} event */
  function onClick(event) {
    const ref = event.button === 0 ? marked(event.target) : null;
    const shown = ref && named(ref);
    if (!ref || !shown) return;
    const daemon = getDaemon();
    if (ref.classList.contains('md-folder-ref') && 'path' in shown) {
      daemon
        .listFiles(shown.path)
        .then(({ dir }) => {
          ref.classList.remove('is-missing');
          ctx.showInTab('terminal', { startIn: dir }, { same: (p) => !!p.terminal && p.cwd === dir, blank: () => false });
        })
        .catch((err) => {
          if (err instanceof DaemonError && err.status === 404) ref.classList.add('is-missing');
        });
      return;
    }
    const found = 'wiki' in shown ? daemon.wikiTarget(shown.wiki, shown.from ?? '') : daemon.textFile(shown.path);
    found
      .then(({ path }) => {
        ref.classList.remove('is-missing');
        const params = fileParams('wiki' in shown ? { path, line: null } : shown);
        if (ctx.screen.get().windows.some((w) => w.widget === 'file')) ctx.showWidget('file', params);
        else ctx.openTab('file', params);
      })
      .catch((err) => {
        if (err instanceof DaemonError && err.status === 404) ref.classList.add('is-missing');
        else ctx.openTab('file', fileParams(shown));
      });
  }

  root.addEventListener('pointerdown', onPointerDown);
  root.addEventListener('click', onClick);
  return () => {
    root.removeEventListener('pointerdown', onPointerDown);
    root.removeEventListener('click', onClick);
  };
}
