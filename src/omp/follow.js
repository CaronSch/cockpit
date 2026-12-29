/** How an agent window's transcript scrolls. */
import { button, el, svg } from '../ui/dom.js';
import * as frame from '../ui/frame.js';
import { responseTarget } from './response-nav.js';
/** @import { WidgetContext } from '../widgets/registry.js' */

const BOTTOM_SLACK_PX = 24;
const TOP_SLACK_PX = 12;
const HOLD_SLACK_PX = 4;
const JUMP_MS = 150;
/** How many views of a conversation the phone keeps drawn above the reader: with fewer than the first it draws up to the second. */
const NEAR_VIEWS = 2;
const FAR_VIEWS = 5;
/** Views drawn above the end past which, back there, the phone lets the oldest go again. */
const SPARE_VIEWS = 20;
/** The runway's height: about what the entries still to draw take. */
const ENTRY_PX = 500;
const LEAST_RUNWAY_PX = 10_000;
/** A scroll is over once it has not moved for this long: iOS says nothing when a flick ends. */
const REST_MS = 120;
/** How deep into an entry what the reader reads is looked for: a reply, its text, a list, an item, its paragraph. */
const EYE_DEPTH = 6;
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

/** The first of `items`, which follow one another down the page, to end below `y`. @param {HTMLCollection} items @param {number} y */
function endingBelow(items, y) {
  let low = 0;
  let high = items.length;
  while (low < high) {
    const mid = (low + high) >> 1;
    if (items[mid].getBoundingClientRect().bottom > y) high = mid;
    else low = mid + 1;
  }
  return items[low] ?? null;
}

/**
 * @param {{ transcript: HTMLElement, dock: HTMLElement, node: HTMLElement, ctx: WidgetContext, nodeOf: (key: string) => HTMLElement | null,
 *   streaming: () => boolean, unread: () => boolean, markRead: () => void, windowed: boolean, older: () => number,
 *   undrawn: (key: string) => boolean, drawMore: () => void, drawTo: (key: string | null) => void, readEarlier: () => Promise<boolean> }} o
 *   `dock` is what stays under the transcript's end: where it floats over the transcript (the
 *   phone), its height reaches the transcript as `--omp-dock`. `nodeOf` finds a drawn entry.
 *   `windowed` (the phone): only the entries near the reader are drawn. `older` counts those above
 *   them still to draw, `undrawn` says whether an entry is one, `drawMore` asks for a draw, and
 *   `drawTo` draws at once back to an entry, or to the first (without a window, whatever a partial
 *   draw left out). `readEarlier` reads and draws the page of the conversation before the first
 *   entry, and says whether there was one.
 */
export function createFollow({ transcript, dock, node, ctx, nodeOf, streaming, unread, markRead, windowed, older, undrawn, drawMore, drawTo, readEarlier }) {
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
  let gliding = false;

  const startOf = (/** @type {string} */ key) => nodeOf(`response:${key}`) ?? nodeOf(key);
  /** The transcript's scroll padding, read again once it resizes. @type {number | null} */
  let head = null;
  // Where the visible part starts: the phone's head floats over the transcript's top (phone.css).
  const viewTop = () => transcript.getBoundingClientRect().top + transcript.clientTop + (head ??= parseFloat(getComputedStyle(transcript).scrollPaddingTop) || 0);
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
    if (lineKey !== null && lineKey !== lineWeighed && undrawn(lineKey)) lineWeighed = lineReleased = lineKey;
    const at = lineKey !== null && lineKey !== lineWeighed ? nodeOf(lineKey) : null;
    if (!at?.isConnected) return;
    lineWeighed = lineKey;
    const end = following && ending && ending !== released ? startOf(ending) : null;
    const target = !following ? transcript.scrollTop : end?.isConnected ? topAt(end) : bottom();
    if (at.nextElementSibling !== end && topAt(at) < target - HOLD_SLACK_PX) lineReleased = lineKey;
  }
  function locate() {
    // On its way through, a jump passes places it does not stay at.
    if (gliding) return;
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
    // What waited for the reader to leave it (omp.js `readIn`) is drawn now.
    if (windowed && !following && (atHold || atBottom)) drawMore();
    following = atHold || atBottom;
    if (atBottom && !atHold) released = ending;
    else if (atHold && !atBottom) released = null;
  }

  /** Where the view goes while following: null for the end. */
  function goal() {
    const line = lineHold();
    return line ? topAt(line) : ending === released ? null : holdAt();
  }

  // The phone draws a conversation back from its end, as far as the reader is near (omp.js
  // `drawTranscript`). What is drawn or changes height above them must not move the text they read,
  // and setting `scrollTop` for that would stop a flick or fight the finger. So the undrawn part has a
  // runway standing for it above the oldest entry, which gives up the height that text gains: nothing
  // scrolls. It is made whole again, or dropped once nothing is left to draw, while the scroll rests.
  const runway = el('div', 'omp-runway');
  runway.setAttribute('aria-hidden', 'true');
  let runwayPx = 0;
  let touched = false;
  let resting = true;
  /** @type {ReturnType<typeof setTimeout> | undefined} */
  let restTimer;
  /** Where this module last scrolled to, so the scroll event it makes is not taken for the reader's. */
  let put = -1;
  /** What the reader reads: the innermost element at the view's top, what holds it, then the entry below; each with its place in the scrolled text. @type {Array<{ node: Element, y: number }>} */
  let eye = [];
  /** The scroll when the reader was last looked at, or as a draw under way began. */
  let stood = 0;
  let drawing = false;

  const place = (/** @type {Element} */ at) => transcript.scrollTop + at.getBoundingClientRect().top - viewTop();
  /** @param {number} top */
  function scrollTo(top) {
    transcript.scrollTop = top;
    put = transcript.scrollTop;
  }
  /** @param {number} px */
  function setRunway(px) {
    runwayPx = px;
    runway.style.height = `${px}px`;
    if (px === 0) runway.remove();
    else if (transcript.firstElementChild !== runway) transcript.prepend(runway);
  }
  function look() {
    if (!windowed) return;
    eye = [];
    stood = transcript.scrollTop;
    const top = viewTop();
    /** @type {Element | null} */
    let at = endingBelow(transcript.children, top);
    if (at === runway) at = runway.nextElementSibling;
    const next = at?.nextElementSibling ?? null;
    for (let depth = 0; at && depth < EYE_DEPTH; depth++) {
      eye.unshift({ node: at, y: place(at) });
      if (at.getBoundingClientRect().top >= top) break;
      at = endingBelow(at.children, top);
    }
    if (next) eye.push({ node: next, y: place(next) });
  }
  /** How far what the reader reads has moved in the scrolled text since `look`. */
  function drift() {
    const held = eye.find((e) => transcript.contains(e.node) && e.node.getClientRects().length);
    return held ? place(held.node) - held.y : 0;
  }
  /** Where the reader is, though a transcript that got shorter, for good or while it is drawn, clamped the scroll. */
  const readerAt = () => (drawing || (transcript.scrollTop < stood && bottom() - transcript.scrollTop < 1) ? stood : transcript.scrollTop);
  /** Undoes what moved the text under the reader. */
  function giveWay() {
    const from = readerAt();
    const by = drift();
    const taken = runwayPx > 0 && runwayPx >= by;
    if (taken && by !== 0) setRunway(runwayPx - by);
    const to = taken ? from : from + by;
    if (Math.abs(transcript.scrollTop - to) > 0.5) scrollTo(to);
  }
  /** Gives the runway the height it should have, and says whether that moved what is under it. */
  function renewRunway() {
    const left = older();
    const px = left ? Math.max(LEAST_RUNWAY_PX, left * ENTRY_PX) : 0;
    if (runwayPx === px || (left && runwayPx > px / 2)) return false;
    setRunway(px);
    return true;
  }
  /** How much of what is drawn is above the view, once `pin` has put the view where it belongs. */
  function above() {
    const first = runwayPx ? runway.nextElementSibling : transcript.firstElementChild;
    if (!first) return -Infinity;
    return (following && resting ? (goal() ?? bottom()) : readerAt() + drift()) - place(first);
  }
  function rest() {
    if (touched) return;
    resting = true;
    drawMore();
    frame.measure(settle);
  }
  function moved() {
    resting = false;
    clearTimeout(restTimer);
    if (!touched) restTimer = setTimeout(rest, REST_MS);
  }

  /** @param {() => number} target @param {() => void} done */
  function glide(target, done) {
    gliding = true;
    const from = transcript.scrollTop;
    const start = performance.now();
    const instant = matchMedia('(prefers-reduced-motion: reduce)').matches;
    const step = (/** @type {number} */ now) => {
      const t = instant ? 1 : Math.min(1, (now - start) / JUMP_MS);
      scrollTo(from + (target() - from) * (1 - (1 - t) ** 3));
      if (t < 1) return void requestAnimationFrame(step);
      gliding = false;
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
    const hide = !(offered && topOffered !== topTaken && (at?.isConnected ? below(at) < 0 : topOffered !== null && undrawn(topOffered)));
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
    if (topOffered !== null && undrawn(topOffered)) {
      drawTo(topOffered);
      pin();
    }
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

  /** Puts the view where it belongs once what is drawn has changed: where following goes, else wherever holds the reader's text still. */
  function pin() {
    if (!ctx.shown) return;
    if (following && resting) {
      if (windowed) renewRunway();
      const hold = goal();
      scrollTo(hold ?? transcript.scrollHeight);
      atBottom = hold === null || bottom() - hold < BOTTOM_SLACK_PX;
    } else if (windowed) {
      giveWay();
      look();
      if (resting && renewRunway()) scrollTo(transcript.scrollTop + drift());
      atBottom = bottom() - transcript.scrollTop < BOTTOM_SLACK_PX;
    }
    drawing = false;
    look();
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
    if (entries.some((entry) => entry.target === transcript)) head = null;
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
  async function toResponse(direction) {
    const passed = (/** @type {string} */ key) => {
      const at = startOf(key);
      return at?.isConnected ? place(at) - TOP_SLACK_PX < transcript.scrollTop - HOLD_SLACK_PX : undrawn(key);
    };
    if (direction === 'previous') while (!responses.some(passed) && (await readEarlier()));
    if (windowed) {
      if (direction === 'previous') drawTo(responses.findLast(passed) ?? null);
      pin();
    } else {
      const oldest = transcript.firstElementChild;
      const was = oldest?.getBoundingClientRect().top ?? 0;
      drawTo(null);
      if (oldest) transcript.scrollTop += oldest.getBoundingClientRect().top - was;
    }
    const origin = viewTop() - transcript.scrollTop;
    const tops = responses.flatMap((key) => {
      const at = startOf(key);
      return at?.isConnected ? [at.getBoundingClientRect().top - origin - TOP_SLACK_PX] : [];
    });
    const max = bottom();
    const target = responseTarget(tops, transcript.scrollTop, max, direction);
    scrollTo(target >= max ? transcript.scrollHeight : target);
    locate();
    look();
  }
  /** @param {KeyboardEvent} e */
  const onNavKey = (e) => {
    if (e.defaultPrevented || e.isComposing || e.shiftKey || e.altKey || (e.key !== 'ArrowUp' && e.key !== 'ArrowDown')) return;
    if (MAC ? !e.metaKey || e.ctrlKey : !e.ctrlKey || e.metaKey) return;
    e.preventDefault();
    toResponse(e.key === 'ArrowUp' ? 'previous' : 'next');
  };

  transcript.addEventListener('scroll', () => {
    if (windowed) {
      if (Math.abs(transcript.scrollTop - put) > 1) moved();
      giveWay();
    }
    locate();
    drawJump();
    drawTop(false);
    if (!windowed) return;
    look();
    if (older() ? above() < NEAR_VIEWS * transcript.clientHeight : runwayPx && !touched && above() < 0) {
      if (older()) return drawMore();
      // The conversation's start, reached in one go: the runway above it is no place to scroll to.
      setRunway(0);
      scrollTo(transcript.scrollTop + drift());
      look();
    }
  });
  if (windowed)
    transcript.addEventListener(
      'touchstart',
      ({ target }) => {
        touched = true;
        moved();
        // On what was touched, as a redraw may take it out of the transcript under the finger.
        const lifted = (/** @type {Event} */ e) => {
          if (e instanceof TouchEvent && e.touches.length) return;
          for (const type of ['touchend', 'touchcancel']) target?.removeEventListener(type, lifted);
          touched = false;
          moved();
        };
        for (const type of ['touchend', 'touchcancel']) target?.addEventListener(type, lifted);
      },
      { passive: true },
    );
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
    atEnd: () => following,
    /** How much is drawn above the view, once it is where it belongs. */
    roomAbove: () => (following ? bottom() : transcript.scrollTop),
    /** Draws what comes before the first entry, leaving what the reader reads where it is. @param {() => void} draw */
    drawAbove(draw) {
      if (windowed || following) {
        draw();
        // At once: a scroll before the next frame would be taken for the draw's doing.
        return pin();
      }
      if (CSS.supports('overflow-anchor', 'auto')) {
        // The browser holds the text, also as the estimated heights above it become real, but not from the very top.
        if (transcript.scrollTop < 1) transcript.scrollTop = 1;
        return draw();
      }
      const top = endingBelow(transcript.children, viewTop());
      const held = top?.classList.contains('omp-earlier') ? top.nextElementSibling : top;
      const was = held?.getBoundingClientRect().top ?? 0;
      draw();
      if (held?.isConnected) transcript.scrollTop += held.getBoundingClientRect().top - was;
    },
    /** A draw begins; `drawTop` or `drawTo`'s caller puts the view right after it. */
    drawing() {
      if (!drawing) stood = transcript.scrollTop;
      drawing = windowed;
    },
    /** Keeps the view where it is, though it is at the end: what is under it opens where it was tapped. */
    stay() {
      following = false;
      look();
    },
    /** Whether older entries should be drawn now: with few left above the reader, or, once at it, until there are plenty. @param {'near' | 'far'} views */
    wantsOlder(views) {
      // Past what the runway can give up, they wait for the scroll to rest.
      if (!resting && drift() > runwayPx - transcript.clientHeight) return false;
      return above() < (views === 'near' ? NEAR_VIEWS : FAR_VIEWS) * transcript.clientHeight;
    },
    covered: () => above() >= 0,
    /** Whether an entry is so far above the end, where the reader is, that it can go again. @returns {((node: HTMLElement) => boolean) | null} */
    spare() {
      const view = transcript.clientHeight;
      if (!following || !resting || above() < SPARE_VIEWS * view) return null;
      const from = (goal() ?? bottom()) - FAR_VIEWS * view;
      return (node) => place(node) + node.offsetHeight < from;
    },
    /** Whether an entry is one the reader's text is held by. @param {HTMLElement} node */
    holds: (node) => !following && eye.some((e) => e.node === node),
    /** An entry was drawn, in place of `was` if it had been. @param {HTMLElement} made @param {HTMLElement} [was] */
    drew(made, was) {
      if (!windowed) return;
      if (was) resizes.unobserve(was);
      resizes.observe(made);
      for (const e of eye) if (e.node === was) e.node = made;
    },
    /** @param {HTMLElement} gone */
    dropped: (gone) => resizes.unobserve(gone),
    /** @param {Element | null} last */
    watch(last) {
      if (windowed || last === watched) return;
      if (watched) resizes.unobserve(watched);
      if (last) resizes.observe(last);
      watched = last;
    },
    /** Takes the unread line away, leaving what is under it where it is. @param {() => void} draw draws without it */
    lineGoes(draw) {
      // With the end in view too, what comes next is still followed.
      if (following && !atBottom && lineHold()) following = false;
      const under = lineKey === null ? null : nodeOf(lineKey)?.nextElementSibling;
      const was = under?.getBoundingClientRect().top ?? 0;
      draw();
      if (windowed) return pin();
      if (!following && under?.isConnected && was < transcript.getBoundingClientRect().bottom) transcript.scrollTop += under.getBoundingClientRect().top - was;
    },
    followEnd() {
      following = true;
      released = ending;
      lineReleased = lineKey;
      frame.measure(settle);
    },
    destroy() {
      clearTimeout(restTimer);
      resizes.disconnect();
      frame.cancel(settle);
      frame.cancel(placeTop);
    },
  };
}
