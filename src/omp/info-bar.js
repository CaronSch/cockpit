/** The row of quiet chips under an agent window's head: its directory, todo progress, context, spend, and how long ago its latest message was. */
import { button, el, setText } from '../ui/dom.js';
import { clockIcon } from '../ui/icons.js';
import { agoPrecise } from '../timeline/time.js';

/**
 * @typedef {{ cwd: string, progress: { done: number, total: number } | null,
 *   context: number | null, cost: number, lastAt: number | null, error: boolean, signIn: boolean }} Info
 */

/** @param {() => boolean} shown whether the window shows, so the clock ticks only then */
export function createInfoBar(shown) {
  const root = el('div', 'omp-info');
  const cwd = el('span', 'chip omp-cwd');
  const progress = el('span', 'chip omp-progress');
  const bar = el('progress');
  bar.setAttribute('aria-label', 'Tasks done');
  const count = el('span');
  progress.append(bar, count);
  const context = el('span', 'chip omp-meter');
  const cost = el('span', 'chip omp-meter');
  const lastText = el('span');
  const last = el('span', 'chip omp-meter');
  last.append(clockIcon(), lastText);
  const error = el('span', 'chip omp-badge-error', 'error');
  // Shown only while the session's model has no account signed in to talk to it with.
  const signIn = button('btn btn-quiet omp-sign-in', 'Sign in');
  root.append(cwd, progress, context, cost, last, error, signIn);

  /** @type {number | null} */
  let lastAt = null;
  const tick = () => {
    last.hidden = lastAt === null;
    if (lastAt !== null) setText(lastText, `${agoPrecise(Date.now() - lastAt)} ago`);
  };
  const timer = setInterval(() => shown() && tick(), 1000);

  return {
    root,
    signIn,
    /** @param {Info} info */
    draw(info) {
      setText(cwd, info.cwd);
      cwd.hidden = !info.cwd;
      progress.hidden = !info.progress;
      if (info.progress) {
        bar.max = info.progress.total;
        bar.value = info.progress.done;
        setText(count, `${info.progress.done}/${info.progress.total}`);
      }
      setText(context, info.context !== null ? `ctx ${info.context.toFixed(1)}%` : '');
      setText(cost, info.cost > 0 ? `$${info.cost < 1 ? info.cost.toFixed(3) : info.cost.toFixed(2)}` : '');
      lastAt = info.lastAt;
      tick();
      error.hidden = !info.error;
      signIn.hidden = !info.signIn;
    },
    destroy: () => clearInterval(timer),
  };
}
