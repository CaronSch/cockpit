/** How far along a running shell command is, as its agent guesses. */
/** @import { DaemonClient } from '../daemon/client.js' */
/** @import { SideAnswer } from './transcript.js' */

/** @param {number} ran */
const nextIn = (ran) => (ran < 2 * 60_000 ? 15_000 : ran < 15 * 60_000 ? 60_000 : 5 * 60_000);

/** @param {string} text */
function percentOf(text) {
  const match = /^[~≈]?\s*(\d{1,3}(?:\.\d+)?)\s*%?\.?$/.exec(text.trim());
  const value = match ? Number(match[1]) : NaN;
  return value >= 0 && value <= 100 ? Math.round(value) : null;
}

/** @typedef {{ session: string, id: string | null, taken: Promise<string | null> }} Pending */

/**
 * @param {{
 *   daemon: DaemonClient,
 *   session: () => string | null,
 *   answers: (id: string) => SideAnswer[] | undefined,
 *   shown: () => boolean,
 *   question: (ran: number) => string,
 * }} options `session`: the one holding the conversation now, if any; `answers`: a topic's
 *   answers so far, as the conversation's transcript has them; `shown`: whether the window is;
 *   `question`: the side question to ask about the command, having run `ran` ms.
 */
export function shellProgress({ daemon, session, answers, shown, question }) {
  /** @type {number | null} */
  let since = null;
  /** @type {{ percent: number, at: number } | null} */
  let guess = null;
  /** @type {Pending | null} */
  let pending = null;
  let timer = /** @type {ReturnType<typeof setTimeout> | 0} */ (0);

  function later() {
    clearTimeout(timer);
    if (since === null) return;
    timer = setTimeout(() => {
      timer = 0;
      if (shown()) ask();
    }, nextIn(Date.now() - since));
  }

  function ask() {
    const held = session();
    if (since === null || !held) return later();
    const taken = daemon.rpc(held, { type: 'btw', question: question(Date.now() - since), guess: true }).then(
      (res) => (res.success && typeof res.data?.record?.id === 'string' ? res.data.record.id : null),
      () => null,
    );
    /** @type {Pending} */
    const asking = { session: held, id: null, taken };
    pending = asking;
    void taken.then((id) => {
      if (pending !== asking) return;
      if (id) asking.id = id;
      else {
        pending = null;
        later();
      }
    });
  }

  return {
    /** @param {number} started */
    track(started) {
      since = started;
      if (!timer && !pending) ask();
    },
    stop() {
      clearTimeout(timer);
      timer = 0;
      const was = pending;
      pending = null;
      since = null;
      guess = null;
      void was?.taken.then((id) => (id ? daemon.rpc(was.session, { type: 'btw_cancel', recordId: id }).catch(() => {}) : undefined));
    },
    guess: () => guess,
    // Takes in a guess once its answer has ended (or was cancelled); call whenever the conversation's state changes.
    refresh() {
      const id = pending?.id;
      if (!id) return;
      const answer = answers(id)?.[0];
      if (!answer || answer.status === 'running') return;
      pending = null;
      const percent = answer.status === 'complete' ? percentOf(answer.answer) : null;
      if (percent !== null) guess = { percent, at: Date.now() };
      later();
    },
  };
}
