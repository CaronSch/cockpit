/**
 * Side questions about selected text, through omp's `btw` (selection-popup.js `SideQuestions`):
 * answered from the conversation's context and never added to it. For the agent window, and for
 * the windows that show something else of a conversation and ask its agent about it (a
 * subagent's work, a shell command it runs). omp answers one at a time: each makes way for
 * itself first over a shell command's progress guess (shell-progress.js `makeWay`).
 */
import { errorMessage } from '../ui/format.js';
import { composeAsk, composeSideQuestion } from './message.js';
import { makeWay } from './shell-progress.js';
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
 * }} options `wake`: the conversation's session once it is ready (started first, if it sleeps);
 *   `session`: the one holding it now, if any; `answers`: a topic's answers so far, as the
 *   conversation's transcript has them; `from`: where the quote is from when it is not the
 *   conversation itself, said to the agent with the question.
 * @returns {SideQuestions}
 */
export function btwQuestions({ daemon, wake, session, answers, from = () => null }) {
  return {
    async send(quote, question, topic) {
      const command = topic === undefined ? { type: 'btw', question: composeAsk(quote, question, from()) } : { type: 'btw', question: composeSideQuestion(question), recordId: topic };
      try {
        const held = await wake();
        await makeWay(held);
        const res = await daemon.rpc(held, command);
        const record = res.success ? res.data?.record : null;
        if (typeof record?.id !== 'string') return { error: res.error ?? 'The agent did not take the question.' };
        // omp's record is the topic's first turn; the question just taken is its newest.
        return { id: record.id, turn: Array.isArray(record.followUps) ? record.followUps.length : 0 };
      } catch (err) {
        return { error: errorMessage(err) };
      }
    },
    answers,
    cancel(id) {
      const held = session();
      if (held) daemon.rpc(held, { type: 'btw_cancel', recordId: id }).catch(() => {});
    },
  };
}
