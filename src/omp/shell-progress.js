/**
 * How far along a running shell command is, as its agent guesses: a side question through omp's
 * `btw`, answered from the conversation's context (where the agent wrote the command) and the
 * output the question carries, and never added to the conversation. It is asked again as the
 * command runs on: every 15 s for its first two minutes, every minute until it has run fifteen,
 * then every five. An answer that is not a number from 0 to 100 leaves the last guess standing.
 *
 * omp answers one side question at a time: a guess on its way when the user asks a question of
 * their own is cancelled first (`yieldTo`), and a guess that finds another question running is
 * asked again at the next turn. A sleeping conversation is never woken for a guess, and a window
 * not shown asks none: its next draw asks.
 */
/** @import { DaemonClient } from '../daemon/client.js' */
/** @import { SideAnswer } from './transcript.js' */

/** How long after a guess the next is asked: until the command has run `[0]` ms, every `[1]` ms. */
const PACE = /** @type {const} */ ([
  [2 * 60_000, 15_000],
  [15 * 60_000, 60_000],
  [Infinity, 5 * 60_000],
]);

/** The wait before the next guess, the command having run `ran` ms. @param {number} ran */
const nextIn = (ran) => (PACE.find(([until]) => ran < until) ?? PACE[PACE.length - 1])[1];

/**
 * The percentage answer `text` gives: a lone number from 0 to 100, with `%` or `~` if the model
 * adds them; null for anything else (prose may hold numbers that are no percentage).
 * @param {string} text
 */
export function percentOf(text) {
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
 *   onChange: () => void,
 * }} options `session`: the one holding the conversation now, if any; `answers`: a topic's
 *   answers so far, as the conversation's transcript has them; `shown`: whether the window is;
 *   `onChange`: a guess came in.
 */
export function shellProgress({ daemon, session, answers, shown, onChange }) {
  /** The command guessed about: when it started, and the side question to ask for it now. @type {{ since: number, question: () => string } | null} */
  let tracked = null;
  /** The latest guess, and when it came. @type {{ percent: number, at: number } | null} */
  let guess = null;
  /** The guess on its way. @type {Pending | null} */
  let pending = null;
  /** The next guess's timer. */
  let timer = /** @type {ReturnType<typeof setTimeout> | 0} */ (0);

  /** Asks again once the command's pace says. */
  function later() {
    clearTimeout(timer);
    if (!tracked) return;
    timer = setTimeout(() => {
      timer = 0;
      if (shown()) ask();
    }, nextIn(Date.now() - tracked.since));
  }

  function ask() {
    const held = session();
    if (!tracked || !held) return later();
    /** omp's id for the guess's topic once it has taken it; null if it did not. */
    const taken = daemon.rpc(held, { type: 'btw', question: tracked.question() }).then(
      (res) => (res.success && typeof res.data?.record?.id === 'string' ? res.data.record.id : null),
      () => null,
    );
    /** @type {Pending} */
    const asking = { session: held, id: null, taken };
    pending = asking;
    void taken.then((id) => {
      if (pending !== asking) return; // dropped meanwhile: `drop` cancels it
      if (id) asking.id = id;
      else {
        // Another side question is running: try again at the next turn.
        pending = null;
        later();
      }
    });
  }

  /** Forgets the guess on its way; resolves once omp has heard it cancelled. */
  function drop() {
    clearTimeout(timer);
    timer = 0;
    const was = pending;
    pending = null;
    if (!was) return Promise.resolve();
    // omp names the guess's topic only once it has taken it: one dropped before then is cancelled after.
    return was.taken.then((id) => (id ? daemon.rpc(was.session, { type: 'btw_cancel', recordId: id }).then(() => {}, () => {}) : undefined));
  }

  return {
    /**
     * Keeps guessing about a command running since `since` (epoch ms), with `question`, the
     * side question for it as it is now. Called with every draw while it runs.
     * @param {number} since @param {() => string} question
     */
    track(since, question) {
      tracked = { since, question };
      if (!timer && !pending) ask();
    },
    /** Stops guessing: the command is no longer shown running. */
    stop() {
      if (!tracked) return;
      void drop();
      tracked = null;
      guess = null;
    },
    /** The latest guess, if any. */
    guess: () => guess,
    /** Takes in a guess once its answer has ended; call whenever the conversation's state changes. */
    refresh() {
      const id = pending?.id;
      if (!id) return;
      const answer = answers(id)?.[0];
      if (!answer || answer.status === 'running') return;
      pending = null;
      const percent = answer.status === 'complete' ? percentOf(answer.answer) : null;
      if (percent !== null) {
        guess = { percent, at: Date.now() };
        onChange();
      }
      later();
    },
    /** Makes way for a question of the user's: cancels the guess on its way, and waits a turn before the next. */
    async yieldTo() {
      await drop();
      later();
    },
    destroy() {
      void drop();
      tracked = null;
    },
  };
}
