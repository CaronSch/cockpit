/** Optimize: rewrites a prompt draft with GEPA, whose judge and reflection calls a small model answers through omp. */
import { join } from 'node:path';
import { createFrameDecoder } from './frame-decoder.js';
import { defuseMentions, restoreMentions } from '../src/omp/defuse-mentions.js';
/** @import { RunModelHelper } from './model-helper.js' */

/** Pinned: `uv` fetches it from PyPI once, then runs it from its cache. */
const GEPA = 'gepa==0.1.4';
const DRIVER = join(import.meta.dir, 'prompt-optimizer.py');
/** The seed's score and about three rewrites, each scored once: well under a minute on a small model. */
const MAX_EVALS = 6;
const CALL_TIMEOUT_MS = 60_000;
const RUN_TIMEOUT_MS = 180_000;
export const MAX_DRAFT_CHARS = 8000;

const OBJECTIVE = 'Rewrite a message a user is about to send their coding agent so the agent does what the user means on the first try.';
const BACKGROUND =
  "The agent already sees the user's repository. Keep the user's intent, facts, names, paths, code and constraints exactly, and add no request or guessed fact. " +
  'Do make plain what the draft clearly implies (what to check, what must keep working), fix typos and slang, and order it so the agent reads the goal first. ' +
  'Keep their voice and language, never longer for its own sake. The result is plain text the user could have typed: no preamble, no headings or lists unless the draft has them.';
const JUDGE_SYSTEM_PROMPT =
  "You grade a message a user is about to send their coding agent, which already sees their repository. You get the user's draft and a candidate version of it, sometimes the draft itself. " +
  'Grade the candidate as the agent would receive it, 0 to 10: how surely the agent does exactly what the user means on the first try. ' +
  'Take points off for vagueness, checks or steps the draft implies but leaves unsaid, a buried goal, typos or slang, and padding. ' +
  'The candidate must keep every intent, fact, name, path, code and constraint of the draft and add no request or guessed fact; if it does not, score it 3 at most. ' +
  'Matching the draft earns nothing by itself: an unchanged draft is graded on its own clarity like any candidate. ' +
  'Reply with exactly two lines:\nSCORE: <0-10>\nFEEDBACK: <one or two sentences on what to fix>';
const REFLECT_SYSTEM_PROMPT = 'You improve the messages users send their coding agents. Follow the instructions in the message exactly.';

/** @typedef {{ text: string, improved: boolean }} Optimized */
/**
 * `tried` hears each rewrite as GEPA scores it, so the user can watch the search.
 * @typedef {(draft: string, signal: AbortSignal, tried: (candidate: string) => void) => Promise<Optimized>} OptimizePrompt
 */

/** @param {string} answer */
function parseGrade(answer) {
  const score = /SCORE:\s*(\d+(?:\.\d+)?)/i.exec(answer);
  if (!score) throw new Error('the judge gave no score');
  const feedback = /FEEDBACK:\s*([\s\S]*)/i.exec(answer)?.[1]?.trim() ?? '';
  return { score: Math.min(Math.max(Number(score[1]) / 10, 0), 1), feedback };
}

/** @param {{ runHelper: RunModelHelper, uvPath: string | null }} options @returns {OptimizePrompt} */
export function createPromptOptimizer({ runHelper, uvPath }) {
  return async function optimizePrompt(draft, signal, tried) {
    if (!uvPath) throw new Error('Optimize runs GEPA with uv, which is not installed: see docs.astral.sh/uv');
    /** omp reads a file for every `@path` in a prompt, so the draft's mentions are defused for each call and restored in rewrites. */
    const judge = async (/** @type {string} */ candidate) => {
      if (candidate !== draft) tried(candidate.trim());
      return parseGrade(
        await runHelper('prompt-optimizer', defuseMentions(`The user's draft:\n\n${draft}\n\nThe rewrite:\n\n${candidate}`), {
          systemPrompt: JUDGE_SYSTEM_PROMPT,
          timeoutMs: CALL_TIMEOUT_MS,
          subject: 'judge',
          signal,
        }),
      );
    };
    const reflect = async (/** @type {string} */ prompt) => ({
      text: restoreMentions(await runHelper('prompt-optimizer', defuseMentions(prompt), { systemPrompt: REFLECT_SYSTEM_PROMPT, timeoutMs: CALL_TIMEOUT_MS, subject: 'rewrite', signal })),
    });
    const proc = Bun.spawn([uvPath, 'run', '--no-project', '--quiet', '--with', GEPA, 'python', DRIVER], {
      stdin: 'pipe',
      stdout: 'pipe',
      stderr: 'pipe',
      timeout: RUN_TIMEOUT_MS,
      signal,
    });
    const errors = new Response(proc.stderr).text();
    /** @param {unknown} value */
    const send = (value) => {
      proc.stdin.write(`${JSON.stringify(value)}\n`);
      proc.stdin.flush();
    };
    send({ draft, objective: OBJECTIVE, background: BACKGROUND, maxEvals: MAX_EVALS });
    const decoder = createFrameDecoder();
    /** @type {Optimized | null} */
    let result = null;
    /** @param {ReturnType<typeof decoder.push>} frames */
    const answer = async (frames) => {
      for (const decoded of frames) {
        if (!decoded.ok) throw new Error(`GEPA wrote an unreadable line: ${decoded.line.slice(0, 200)}`);
        const message = decoded.frame;
        if (typeof message.done === 'string') result = { text: message.done.trim(), improved: message.improved === true };
        else send(await (message.ask === 'judge' ? judge(String(message.text)) : reflect(String(message.text))));
      }
    };
    /** A failed model call stops the driver: GEPA would otherwise take a failed rewrite as no better one. @type {unknown} */
    let failure = null;
    try {
      for await (const chunk of proc.stdout) await answer(decoder.push(chunk));
      await answer(decoder.end());
    } catch (err) {
      failure = err;
      proc.kill();
    }
    const code = await proc.exited;
    if (signal.aborted) throw new Error('Optimize was stopped');
    if (failure) throw failure;
    if (proc.signalCode) throw new Error(`Optimize took longer than ${RUN_TIMEOUT_MS / 1000} s`);
    if (code !== 0 || !result) throw new Error((await errors).trim().split('\n').at(-1) || `GEPA exited with ${code}`);
    return result;
  };
}
