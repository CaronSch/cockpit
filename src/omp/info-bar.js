/** The row of quiet chips under an agent window's head. */
import { button, el, setText } from '../ui/dom.js';
import { agoPrecise } from '../timeline/time.js';

/**
 * @typedef {{ cwd: string, harness?: string | null, progress: { done: number, total: number } | null,
 *   context: number | null, cost: number, lastAt: number | null, error: boolean, signIn: boolean }} Info
 */

/** @param {() => boolean} shown */
export function createInfoBar(shown) {
  const root = el('div', 'omp-info');
  const cwd = el('span', 'chip omp-cwd');
  const harness = el('span', 'chip omp-harness-tag');
  harness.hidden = true;
  const progress = el('span', 'chip omp-progress');
  const bar = el('progress');
  bar.setAttribute('aria-label', 'Tasks done');
  const count = el('span');
  progress.append(bar, count);
  const context = el('span', 'chip omp-meter');
  const cost = el('span', 'chip omp-meter');
  const last = el('span', 'chip omp-meter');
  const error = el('span', 'chip omp-badge-error', 'error');
  const signIn = button('btn btn-quiet omp-sign-in', 'Sign in');
  root.append(cwd, harness, progress, context, cost, last, error, signIn);

  /** @type {number | null} */
  let lastAt = null;
  const tick = () => {
    last.hidden = lastAt === null;
    if (lastAt !== null) setText(last, `${agoPrecise(Date.now() - lastAt)} ago`);
  };
  const timer = setInterval(() => shown() && tick(), 1000);

  return {
    root,
    signIn,
    /** @param {Info} info */
    draw(info) {
      setText(cwd, info.cwd);
      cwd.hidden = !info.cwd;
      setText(harness, info.harness ?? '');
      harness.hidden = !info.harness;
      progress.hidden = !info.progress;
      if (info.progress) {
        bar.max = info.progress.total;
        bar.value = info.progress.done;
        setText(count, `${info.progress.done}/${info.progress.total}`);
      }
      setText(context, info.context !== null ? `${info.context.toFixed(1)}% context` : '');
      setText(cost, info.cost > 0 ? `$${info.cost < 1 ? info.cost.toFixed(3) : info.cost.toFixed(2)}` : '');
      lastAt = info.lastAt;
      tick();
      error.hidden = !info.error;
      signIn.hidden = !info.signIn;
    },
    destroy: () => clearInterval(timer),
  };
}
