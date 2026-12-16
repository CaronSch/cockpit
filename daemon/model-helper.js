/**
 * Runs Cockpit's one-shot omp helpers without a journal, collecting model usage but never keeping their prompts or replies.
 */
import { tmpdir } from 'node:os';
import { createFrameDecoder } from './frame-decoder.js';

export const HELPER_FEATURES = /** @type {const} */ (['recaps', 'reply-suggestions', 'decision-reviews', 'fork-titles', 'connector-suggestions', 'spotlight-ask']);
/** @typedef {typeof HELPER_FEATURES[number]} HelperFeature */
/** @typedef {[input: number, output: number, cacheRead: number, cacheWrite: number, cost: number]} Tokens */
/** @typedef {Record<'input' | 'output' | 'cacheRead' | 'cacheWrite' | 'cost' | 'requests', number>} UsageTotals */
/** @typedef {Record<string, Partial<Record<HelperFeature, Record<string, UsageTotals>>>>} HelperDays */
/** @typedef {(feature: HelperFeature, at: number, model: string, tokens: Tokens) => void} RecordHelperUsage */

/** @param {unknown} value */
const num = (value) => typeof value === 'number' && Number.isFinite(value) ? value : 0;
/** @param {any} usage untrusted JSON @returns {Tokens} */
export const tokensOf = (usage) => [num(usage?.input), num(usage?.output), num(usage?.cacheRead), num(usage?.cacheWrite), num(usage?.cost?.total)];
/** @param {unknown} provider @param {unknown} model */
export const modelName = (provider, model) => typeof provider === 'string' ? `${provider}/${model}` : String(model ?? 'unknown');

/** @param {UsageTotals} totals @param {number} input @param {number} output @param {number} cacheRead @param {number} cacheWrite @param {number} cost */
export function addUsage(totals, input, output, cacheRead, cacheWrite, cost) {
  totals.input += input;
  totals.output += output;
  totals.cacheRead += cacheRead;
  totals.cacheWrite += cacheWrite;
  totals.cost += cost;
}

/**
 * `overlay` names the settings overlay helpers load with `--config` as they start (the account
 * order, accounts.js), or null.
 * @param {string} ompPath @param {RecordHelperUsage} record @param {() => string | null} [overlay]
 */
export function createModelHelper(ompPath, record, overlay = () => null) {
  /**
   * Each completed assistant message has its own usage, including tool rounds before the final
   * answer and requests in a run that later fails. `turn_end` and `agent_end` repeat messages.
   * @param {HelperFeature} feature @param {string} input
   * @param {{ systemPrompt: string, timeoutMs: number, subject?: string, cwd?: string }} options
   */
  return async function runHelper(feature, input, { systemPrompt, timeoutMs, subject = 'model', cwd = tmpdir() }) {
    const config = overlay();
    const proc = Bun.spawn(
      [ompPath, '-p', '--mode', 'json', '--no-session', '--no-tools', '--no-skills', '--no-rules', '--no-extensions', '--no-lsp', '--no-title', ...(config ? ['--config', config] : []),
        // With --no-tools these are the whole tool surface, not just the built-in subset.
        ...(feature === 'spotlight-ask' ? ['--tools', 'read,grep,glob', '--auto-approve', '--thinking', 'low'] : ['--model', '@smol', '--thinking', 'off']),
        '--system-prompt', systemPrompt, input],
      { cwd, stdin: 'ignore', stdout: 'pipe', stderr: 'pipe', timeout: timeoutMs },
    );
    const decoder = createFrameDecoder();
    let answer = '';
    let failure = '';
    /** @param {ReturnType<typeof decoder.push>} frames */
    const consume = (frames) => {
      for (const result of frames) {
        if (!result.ok || result.frame.type !== 'message_end') continue;
        const { message } = result.frame;
        if (message?.role !== 'assistant') continue;
        if (message.usage && typeof message.provider === 'string' && typeof message.model === 'string') {
          record(feature, Number.isFinite(message.timestamp) ? message.timestamp : Date.now(), modelName(message.provider, message.model), tokensOf(message.usage));
        }
        answer = '';
        for (const part of Array.isArray(message.content) ? message.content : []) {
          if (part?.type === 'text' && typeof part.text === 'string') answer += `${part.text}\n`;
        }
        failure = typeof message.errorMessage === 'string' ? message.errorMessage : '';
      }
    };
    const read = async () => {
      for await (const chunk of proc.stdout) consume(decoder.push(chunk));
      consume(decoder.end());
    };
    const [, errors, code] = await Promise.all([read(), new Response(proc.stderr).text(), proc.exited]);
    if (proc.signalCode) throw new Error(`the ${subject} took longer than ${Math.round(timeoutMs / 1000)} s`);
    if (code !== 0) throw new Error(errors.trim().split('\n').at(-1) || failure || `the ${subject} exited with ${code}`);
    return answer;
  };
}

/** @typedef {ReturnType<typeof createModelHelper>} RunModelHelper */
