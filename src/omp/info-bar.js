/** The row of quiet chips under an agent window's head. */
import { button, el, setText, svg } from '../ui/dom.js';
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
  const ring = svg('svg', { class: 'omp-ring', viewBox: '0 0 12 12', 'aria-hidden': 'true' });
  const filled = svg('circle', { class: 'omp-ring-fill', cx: '6', cy: '6', r: '4.5', pathLength: '100', transform: 'rotate(-90 6 6)' });
  ring.append(svg('circle', { class: 'omp-ring-track', cx: '6', cy: '6', r: '4.5' }), filled);
  const contextText = el('span');
  context.append(ring, contextText);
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
      context.hidden = info.context === null;
      if (info.context !== null) {
        filled.setAttribute('stroke-dasharray', `${Math.min(info.context, 100)} 100`);
        setText(contextText, `${info.context.toFixed(1)}% context`);
      }
      setText(cost, info.cost > 0 ? `$${info.cost < 1 ? info.cost.toFixed(3) : info.cost.toFixed(2)}` : '');
      lastAt = info.lastAt;
      tick();
      error.hidden = !info.error;
      signIn.hidden = !info.signIn;
    },
    destroy: () => clearInterval(timer),
  };
}
