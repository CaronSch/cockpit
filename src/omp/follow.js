/** How an agent window's transcript scrolls. */
import { button, el, svg } from '../ui/dom.js';
import * as frame from '../ui/frame.js';
import { responseTarget } from './response-nav.js';
/** @import { WidgetContext } from '../widgets/registry.js' */

const BOTTOM_SLACK_PX = 24;
const TOP_SLACK_PX = 12;
const HOLD_SLACK_PX = 4;
const JUMP_MS = 150;
export const MAC = /Mac|iPhone|iPad/.test(navigator.platform);

/** @param {'down' | 'up'} direction */
function jumpIcon(direction) {
  const icon = svg('svg', { viewBox: '0 0 28 28', 'aria-hidden': 'true' });
  icon.append(
    svg('circle', { class: 'omp-jump-track', cx: '14', cy: '14', r: '13' }),
    svg('path', { class: 'omp-jump-arrow', d: direction === 'down' ? 'M14 8.5v11M9.5 15l4.5 4.5 4.5-4.5' : 'M14 19.5v-11M9.5 13l4.5-4.5 4.5 4.5' }),
  );
  return icon;
}

/**
 * @param {{ transcript: HTMLElement, dock: HTMLElement, node: HTMLElement, ctx: WidgetContext, nodeOf: (key: string) => HTMLElement | null,
 *   streaming: () => boolean, unread: () => boolean, markRead: () => void, complete: () => void }} o
 *   `dock` is what stays under the transcript's end: where it floats over the transcript (the
 *   phone), its height reaches the transcript as `--omp-dock`. `nodeOf` finds a drawn entry;
 *   `complete` draws whatever a partial draw left out.
 */
export function createFollow({ transcript, dock, node, ctx, nodeOf, streaming, unread, markRead, complete }) {
  let following = true;
  /** @type {string | null} */
  let ending = null;
  /** @type {string | null} */
  let released = null;
  let atBottom = true;
  /** @type {string | null} */
  let lineKey = null;
  /** @type {string | null} */
  let lineReleased = null;
  /** @type {string | null} */
  let lineWeighed = null;
  /** @type {string[]} */
  let responses = [];
  /** @type {string | null} */
  let lastResponse = null;
  let sawWork = false;
  /** @type {string | null} */
  let topOffered = null;
  /** @type {string | null} */
  let topTaken = null;

  const startOf = (/** @type {string} */ key) => nodeOf(`response:${key}`) ?? nodeOf(key);
  // Where the visible part starts: the phone's head floats over the transcript's top (phone.css).
  const viewTop = () => transcript.getBoundingClientRect().top + transcript.clientTop + (parseFloat(getComputedStyle(transcript).scrollPaddingTop) || 0);
  const below = (/** @type {HTMLElement} */ at) => at.getBoundingClientRect().top - viewTop();
  const bottom = () => transcript.scrollHeight - transcript.clientHeight;
  const topAt = (/** @type {HTMLElement} */ at) => Math.max(0, Math.min(bottom(), transcript.scrollTop + below(at) - TOP_SLACK_PX));
  function holdAt() {
    const at = ending ? startOf(ending) : null;
    return at?.isConnected ? topAt(at) : null;
  }
  function lineHold() {
    const at = lineKey !== null && lineKey !== lineReleased ? nodeOf(lineKey) : null;
    return at?.isConnected ? at : null;
  }
  function weighLine() {
    const at = lineKey !== null && lineKey !== lineWeighed ? nodeOf(lineKey) : null;
    if (!at?.isConnected) return;
    lineWeighed = lineKey;
    const end = following && ending && ending !== released ? startOf(ending) : null;
    const target = !following ? transcript.scrollTop : end?.isConnected ? topAt(end) : bottom();
    if (at.nextElementSibling !== end && topAt(at) < target - HOLD_SLACK_PX) lineReleased = lineKey;
  }
  function locate() {
    const top = transcript.scrollTop;
    atBottom = bottom() - top < BOTTOM_SLACK_PX;
    const line = lineHold();
    if (line) {
      const at = topAt(line);
      if (top < at + HOLD_SLACK_PX) {
        following = top > at - HOLD_SLACK_PX;
        return;
      }
      lineReleased = lineKey;
    }
    const hold = holdAt();
    const atHold = hold !== null && Math.abs(top - hold) < HOLD_SLACK_PX;
    following = atHold || atBottom;
    if (atBottom && !atHold) released = ending;
    else if (atHold && !atBottom) released = null;
  }

  /** @param {() => number} target @param {() => void} done */
  function glide(target, done) {
    const from = transcript.scrollTop;
    const start = performance.now();
    const instant = matchMedia('(prefers-reduced-motion: reduce)').matches;
    const step = (/** @type {number} */ now) => {
      const t = instant ? 1 : Math.min(1, (now - start) / JUMP_MS);
      transcript.scrollTop = from + (target() - from) * (1 - (1 - t) ** 3);
      if (t < 1) return void requestAnimationFrame(step);
      done();
    };
    requestAnimationFrame(step);
  }

  const jump = button('omp-jump', '', () => {
    following = false;
    glide(bottom, () => {
      locate();
      drawJump();
    });
  });
  jump.setAttribute('aria-label', 'Latest');
  jump.append(jumpIcon('down'));
  const jumpWrap = el('div', 'omp-jump-wrap');
  jumpWrap.hidden = true;
  jumpWrap.append(jump);
  function drawJump() {
    jumpWrap.hidden = atBottom;
    if (!atBottom) jump.classList.toggle('is-working', streaming());
  }

  const topBtn = button('omp-jump omp-jump-top', '', toTop);
  topBtn.setAttribute('aria-label', 'Start of the response');
  topBtn.append(jumpIcon('up'));
  topBtn.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    e.stopPropagation();
  });
  const topWrap = el('div', 'omp-jump-wrap omp-jump-wrap-top');
  topWrap.hidden = true;
  topWrap.append(topBtn);
  const toLine = () => topOffered !== null && topOffered === lineKey;
  const topTarget = () => (toLine() ? nodeOf(/** @type {string} */ (lineKey)) : lastResponse ? startOf(lastResponse) : null);
  /** @param {boolean} pin */
  function drawTop(pin) {
    if (streaming()) sawWork = true;
    if (lineKey !== null && unread()) {
      if (lineKey !== topTaken) topOffered = lineKey;
    } else if (!streaming() && lastResponse && (sawWork || unread())) {
      sawWork = false;
      topOffered = lastResponse;
    }
    frame.measure(pin ? settle : placeTop);
  }
  function placeTop() {
    const at = topTarget();
    const line = toLine();
    const offered = line || (topOffered === lastResponse && !streaming());
    const hide = !(at?.isConnected && offered && topOffered !== topTaken && below(at) < 0);
    const label = line ? 'Where the unread part starts' : 'Start of the response';
    if (hide === topWrap.hidden && label === topBtn.getAttribute('aria-label')) return;
    return () => {
      topWrap.hidden = hide;
      topBtn.setAttribute('aria-label', label);
    };
  }
  function takeTop() {
    if (!topOffered || (topOffered !== lastResponse && !toLine())) return;
    topTaken = topOffered;
    topWrap.hidden = true;
  }
  function toTop() {
    const at = topTarget();
    const line = toLine() ? lineKey : null;
    takeTop();
    markRead();
    if (!at?.isConnected) return;
    following = false;
    glide(
      () => transcript.scrollTop + below(at) - TOP_SLACK_PX,
      () => {
        if (line !== null && line === lineKey) lineReleased = null;
        locate();
        drawJump();
      },
    );
  }

  function pin() {
    if (!following || !ctx.shown) return;
    const line = lineHold();
    const hold = line ? topAt(line) : ending === released ? null : holdAt();
    transcript.scrollTop = hold ?? transcript.scrollHeight;
    atBottom = hold === null || bottom() - hold < BOTTOM_SLACK_PX;
  }
  function settle() {
    if (!ctx.shown) return;
    weighLine();
    pin();
    const top = placeTop();
    if (jumpWrap.hidden === atBottom) return top;
    return () => {
      top?.();
      drawJump();
    };
  }
  const resizes = new ResizeObserver((entries) => {
    if (entries.some((entry) => entry.target === dock)) transcript.style.setProperty('--omp-dock', `${dock.offsetHeight}px`);
    pin();
    if (jumpWrap.hidden !== atBottom) drawJump();
  });
  // The border box, so the room kept for the dock (padding) is no resize to observe again.
  resizes.observe(transcript, { box: 'border-box' });
  resizes.observe(dock);
  transcript.addEventListener('load', () => frame.measure(settle), { capture: true });
  /** @type {Element | null} */
  let watched = null;

  /** @param {'previous' | 'next'} direction */
  function toResponse(direction) {
    const oldest = transcript.firstElementChild;
    const was = oldest?.getBoundingClientRect().top ?? 0;
    complete();
    if (oldest) transcript.scrollTop += oldest.getBoundingClientRect().top - was;
    const origin = viewTop() - transcript.scrollTop;
    const tops = responses.flatMap((key) => {
      const at = startOf(key);
      return at?.isConnected ? [at.getBoundingClientRect().top - origin - TOP_SLACK_PX] : [];
    });
    const max = bottom();
    const target = responseTarget(tops, transcript.scrollTop, max, direction);
    transcript.scrollTop = target >= max ? transcript.scrollHeight : target;
    locate();
  }
  /** @param {KeyboardEvent} e */
  const onNavKey = (e) => {
    if (e.defaultPrevented || e.isComposing || e.shiftKey || e.altKey || (e.key !== 'ArrowUp' && e.key !== 'ArrowDown')) return;
    if (MAC ? !e.metaKey || e.ctrlKey : !e.ctrlKey || e.metaKey) return;
    e.preventDefault();
    toResponse(e.key === 'ArrowUp' ? 'previous' : 'next');
  };

  transcript.addEventListener('scroll', () => {
    locate();
    drawJump();
    drawTop(false);
  });
  node.addEventListener('keydown', takeTop);
  node.addEventListener('keydown', onNavKey);
  for (const type of ['wheel', 'touchmove']) transcript.addEventListener(type, takeTop, { passive: true });

  return {
    jumpWrap,
    topWrap,
    onNavKey,
    toResponse,
    drawJump,
    drawTop,
    /** What the last draw put where. @param {{ responses: string[], lastResponse: string | null, ending: string | null, lineKey: string | null }} m */
    mark(m) {
      ({ responses, lastResponse, ending, lineKey } = m);
    },
    /** @param {Element | null} last */
    watch(last) {
      if (last === watched) return;
      if (watched) resizes.unobserve(watched);
      if (last) resizes.observe(last);
      watched = last;
    },
    followEnd() {
      following = true;
      released = ending;
      lineReleased = lineKey;
      frame.measure(settle);
    },
    destroy() {
      resizes.disconnect();
      frame.cancel(settle);
      frame.cancel(placeTop);
    },
  };
}
