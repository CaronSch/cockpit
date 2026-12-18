/** Side questions about selected text, through omp's `btw` or Cockpit's ACP `/api/btw` helper: answered from the conversation's context and never added to it. */
import { errorMessage } from '../ui/format.js';
import { composeAsk, composeSideQuestion } from './message.js';
/** @import { DaemonClient } from '../daemon/client.js' */
/** @import { SideQuestions } from './selection-popup.js' */
/** @import { SideAnswer } from './transcript.js' */

/**
 * @param {{
 *   daemon: DaemonClient,
 *   wake: () => Promise<string>,
 *   session: () => string | null,
 *   answers: (id: string) => SideAnswer[] | undefined,
 *   from?: () => string | null,
 *   harness?: () => string,
 *   file?: () => string | null,
 *   sideAnswers?: () => Map<string, SideAnswer[]>,
 *   onChange?: () => void,
 * }} options `wake`: the conversation's session once it is ready (started first, if it sleeps);
 *   `session`: the one holding it now, if any; `answers`: a topic's answers so far, as the
 *   conversation's transcript has them; `from`: where the quote is from when it is not the
 *   conversation itself, said to the agent with the question; `harness`: when not `'omp'`, routes
 *   through `/api/btw` and writes answers into `sideAnswers`.
 * @returns {SideQuestions}
 */
export function btwQuestions({ daemon, wake, session, answers, from = () => null, harness = () => 'omp', file = () => null, sideAnswers, onChange = () => {} }) {
  /** Tracks prior Q&A pairs for follow-ups on ACP topics, keyed by topic id. @type {Map<string, Array<{ question: string, answer: string }>>} */
  const acpTopics = new Map();
  let nextTopic = 0;

  return {
    async send(quote, question, topic) {
      if (harness() !== 'omp' && sideAnswers) {
        const id = topic ?? `acp-ask-${++nextTopic}`;
        const list = sideAnswers().get(id) ?? [];
        const turn = list.length;
        const entry = /** @type {SideAnswer} */ ({ answer: '', status: 'running', error: null });
        sideAnswers().set(id, [...list, entry]);
        onChange();
        const prior = acpTopics.get(id) ?? [];
        void daemon
          .btw({ session: session(), file: file(), question, quote, from: from(), prior })
          .then(
            (res) => {
              entry.answer = res.answer;
              entry.status = 'complete';
              acpTopics.set(id, [...prior, { question, answer: res.answer }]);
              onChange();
            },
            (err) => {
              entry.status = 'error';
              entry.error = errorMessage(err);
              onChange();
            },
          );
        return { id, turn };
      }
      const command = topic === undefined ? { type: 'btw', question: composeAsk(quote, question, from()) } : { type: 'btw', question: composeSideQuestion(question), recordId: topic };
      try {
        const res = await daemon.rpc(await wake(), command);
        const record = res.success ? res.data?.record : null;
        if (typeof record?.id !== 'string') return { error: res.error ?? 'The agent did not take the question.' };
        return { id: record.id, turn: Array.isArray(record.followUps) ? record.followUps.length : 0 };
      } catch (err) {
        return { error: errorMessage(err) };
      }
    },
    answers,
    cancel(id) {
      if (harness() !== 'omp') return;
      const held = session();
      if (held) daemon.rpc(held, { type: 'btw_cancel', recordId: id }).catch(() => {});
    },
  };
}
