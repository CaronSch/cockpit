/**
 * How an agent window's transcript scrolls: it follows new output, but holds a response the
 * agent is writing (or the unread line) at its top; arrows go to the latest and back to where
 * the response or the unread part starts, and ⌘↑ / ⌘↓ step through responses.
 */
import { button, el, svg } from '../ui/dom.js';
import * as frame from '../ui/frame.js';
import { responseTarget } from './response-nav.js';
/** @import { WidgetContext } from '../widgets/registry.js' */

const BOTTOM_SLACK_PX = 24;
/** Room left above a message's start where the transcript holds it. */
const TOP_SLACK_PX = 12;
const HOLD_SLACK_PX = 4;
const JUMP_MS = 150;
/** ⌘ on Apple's keyboards, Ctrl elsewhere. */
export const MAC = /Mac|iPhone|iPad/.test(navigator.platform);

/** A ring (whose arc spins while the agent works) round an arrow. @param {'down' | 'up'} direction */
function jumpIcon(direction) {
  const icon = svg('svg', { viewBox: '0 0 28 28', 'aria-hidden': 'true' });
  icon.append(
    svg('circle', { class: 'omp-jump-track', cx: '14', cy: '14', r: '13' }),
    svg('path', { class: 'omp-jump-arrow', d: direction === 'down' ? 'M14 8.5v11M9.5 15l4.5 4.5 4.5-4.5' : 'M14 19.5v-11M9.5 13l4.5-4.5 4.5 4.5' }),
  );
  return icon;
}

/**
 * @param {{ transcript: HTMLElement, node: HTMLElement, ctx: WidgetContext, nodeOf: (key: string) => HTMLElement | null,
 *   streaming: () => boolean, unread: () => boolean, markRead: () => void, complete: () => void }} o
 *   `nodeOf` finds a drawn entry; `complete` draws whatever a partial draw left out.
 */
export function createFollow({ transcript, node, ctx, nodeOf, streaming, unread, markRead, complete }) {
  let following = true;
  /** The agent's message the transcript ends with (not narration), held at its start. @type {string | null} */
  let ending = null;
  /** The ending message the reader went on from, to the bottom. @type {string | null} */
  let released = null;
  let atBottom = true;
  /** The unread line's key, the one following let go of, and the one weighed as it first showed. @type {string | null} */
  let lineKey = null;
  /** @type {string | null} */
  let lineReleased = null;
  /** @type {string | null} */
  let lineWeighed = null;
  /** @type {string[]} */
  let responses = [];
  /** @type {string | null} */
  let lastResponse = null;
  /** The agent was drawn at work since its last response: the next one ended here. */
  let sawWork = false;
  /** The start the top arrow is offered for, and the one whose arrow was taken away. @type {string | null} */
  let topOffered = null;
  /** @type {string | null} */
  let topTaken = null;

  const startOf = (/** @type {string} */ key) => nodeOf(`response:${key}`) ?? nodeOf(key);
  const below = (/** @type {HTMLElement} */ at) => at.getBoundingClientRect().top - transcript.getBoundingClientRect().top - transcript.clientTop;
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
  /** A line just drawn holds only if it showed where the transcript was going, or right above the response held. */
  function weighLine() {
    const at = lineKey !== null && lineKey !== lineWeighed ? nodeOf(lineKey) : null;
    if (!at?.isConnected) return;
    lineWeighed = lineKey;
    const end = following && ending && ending !== released ? startOf(ending) : null;
    const target = !following ? transcript.scrollTop : end?.isConnected ? topAt(end) : bottom();
    if (at.nextElementSibling !== end && topAt(at) < target - HOLD_SLACK_PX) lineReleased = lineKey;
  }
  /**
   * Reads what to do next from where the transcript is, not from who moved it, so the browser's
   * own scroll anchoring changes nothing.
   */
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

  /** A quick glide to `target()`, re-aimed each frame: the browser's smooth scroll takes longer the further it goes. @param {() => number} target @param {() => void} done */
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
  // Pressing it is not coming into the window (which would read it, and hide it, first), and keeps the focus.
  topBtn.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    e.stopPropagation();
  });
  const topWrap = el('div', 'omp-jump-wrap omp-jump-wrap-top');
  topWrap.hidden = true;
  topWrap.append(topBtn);
  const toLine = () => topOffered !== null && topOffered === lineKey;
  const topTarget = () => (toLine() ? nodeOf(/** @type {string} */ (lineKey)) : lastResponse ? startOf(lastResponse) : null);
  /** Offers the top arrow (the unread line's while there is news unread, else the latest response's) and places it once laid out. @param {boolean} pin */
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
  /** The user reads on their own (typing, scrolling): the arrow goes for good. */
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

  /** Follows new output: to the bottom, or to the unread line or the ending message's start. */
  function pin() {
    if (!following || !ctx.shown) return;
    const line = lineHold();
    const hold = line ? topAt(line) : ending === released ? null : holdAt();
    transcript.scrollTop = hold ?? transcript.scrollHeight;
    atBottom = hold === null || bottom() - hold < BOTTOM_SLACK_PX;
  }
  /** After every window drew (ui/frame.js): pinned, then the arrows placed. */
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
  // Heights change after a draw (dialogs, composer, streaming, images, diagrams): only the
  // transcript's box and its last item are watched, as watching thousands costs every frame.
  const resizes = new ResizeObserver(() => {
    pin();
    if (jumpWrap.hidden !== atBottom) drawJump();
  });
  resizes.observe(transcript);
  transcript.addEventListener('load', () => frame.measure(settle), { capture: true });
  /** @type {Element | null} */
  let watched = null;

  /** Scrolls so the previous or next response starts at the top (omp/response-nav.js). @param {'previous' | 'next'} direction */
  function toResponse(direction) {
    const oldest = transcript.firstElementChild;
    const was = oldest?.getBoundingClientRect().top ?? 0;
    complete();
    if (oldest) transcript.scrollTop += oldest.getBoundingClientRect().top - was;
    const origin = transcript.getBoundingClientRect().top + transcript.clientTop - transcript.scrollTop;
    const tops = responses.flatMap((key) => {
      const at = startOf(key);
      return at?.isConnected ? [at.getBoundingClientRect().top - origin - TOP_SLACK_PX] : [];
    });
    const max = bottom();
    const target = responseTarget(tops, transcript.scrollTop, max, direction);
    transcript.scrollTop = target >= max ? transcript.scrollHeight : target;
    locate();
  }
  /** ⌘↑ / ⌘↓ (Ctrl elsewhere), the message box too; an open suggestion list keeps its arrows. @param {KeyboardEvent} e */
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
    /** The last item drawn, whose growth re-pins. @param {Element | null} last */
    watch(last) {
      if (last === watched) return;
      if (watched) resizes.unobserve(watched);
      if (last) resizes.observe(last);
      watched = last;
    },
    /** What the user sends shows as it lands: follow the end again, past the line and any hold. */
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
