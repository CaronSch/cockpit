/**
 * How far along a running shell command is, as its agent guesses: a side question through omp's
 * `btw`, answered from the conversation's context (where the agent wrote the command) and the
 * output the question carries, and never added to the conversation. It is asked again as the
 * command runs on: every 15 s for its first two minutes, every minute until it has run fifteen,
 * then every five. An answer that is not a number from 0 to 100 leaves the last guess standing.
 *
 * omp answers one side question at a time and refuses a second. A guess is sent marked `guess`,
 * so the daemon cancels it before any other side question, from any page, and refuses it while
 * another is on its way or answered (omp-session.js `sideQuestion`): it is asked again at the
 * next turn.
 * A sleeping conversation is never woken for a guess, and a window not shown, or in a browser tab
 * not shown, asks none: its next draw asks.
 */
/** @import { DaemonClient } from '../daemon/client.js' */
/** @import { SideAnswer } from './transcript.js' */

/** The wait before the next guess, the command having run `ran` ms. @param {number} ran */
const nextIn = (ran) => (ran < 2 * 60_000 ? 15_000 : ran < 15 * 60_000 ? 60_000 : 5 * 60_000);

/**
 * The percentage answer `text` gives: a lone number from 0 to 100, with `%` or `~` if the model
 * adds them; null for anything else (prose may hold numbers that are no percentage).
 * @param {string} text
 */
function percentOf(text) {
  const match = /^[~≈]?\s*(\d{1,3}(?:\.\d+)?)\s*%?\.?$/.exec(text.trim());
  const value = match ? Number(match[1]) : NaN;
  return value >= 0 && value <= 100 ? Math.round(value) : null;
}

/**
 * A guess on its way: its session, and omp's id for its topic once omp has taken it (`taken`
 * resolves with that id, or null if omp did not take it).
 * @typedef {{ session: string, id: string | null, taken: Promise<string | null> }} Pending
 */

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
  /** When the command guessed about started (epoch ms), while one is tracked. @type {number | null} */
  let since = null;
  /** The latest guess, and when it came. @type {{ percent: number, at: number } | null} */
  let guess = null;
  /** The guess on its way. @type {Pending | null} */
  let pending = null;
  /** The next guess's timer. */
  let timer = /** @type {ReturnType<typeof setTimeout> | 0} */ (0);

  /** Asks again once the command's pace says. */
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
      if (pending !== asking) return; // stopped meanwhile: `stop` cancels it
      if (id) asking.id = id;
      else {
        // Another side question is running: try again at the next turn.
        pending = null;
        later();
      }
    });
  }

  return {
    /**
     * Keeps guessing about the command, running since `started` (epoch ms). Called with every
     * draw while it runs. @param {number} started
     */
    track(started) {
      since = started;
      if (!timer && !pending) ask();
    },
    /** Stops guessing, cancelling a guess on its way: the command is no longer shown running, or the window is gone. */
    stop() {
      clearTimeout(timer);
      timer = 0;
      const was = pending;
      pending = null;
      since = null;
      guess = null;
      // omp names the guess's topic only once it has taken it: one stopped before then is cancelled after.
      void was?.taken.then((id) => (id ? daemon.rpc(was.session, { type: 'btw_cancel', recordId: id }).catch(() => {}) : undefined));
    },
    /** The latest guess, if any. */
    guess: () => guess,
    /** Takes in a guess once its answer has ended (or was cancelled); call whenever the conversation's state changes. */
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
