/**
 * Runs Cockpit's one-shot omp helpers without a journal, collecting model usage but never keeping their prompts or replies.
 */
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createFrameDecoder } from './frame-decoder.js';
import { modelName, tokensOf } from '../src/omp/spend.js';
/** @import { Usage } from '../src/omp/spend.js' */

/** Keeps Ask to its tools and given folders. */
const ASK_GUARD = join(import.meta.dir, 'ask-guard.js');
/** A name no MCP source defines: `--only-mcp` with it loads no server. */
const NO_MCP_SERVER = 'cockpit-no-mcp-server';

export const HELPER_FEATURES = /** @type {const} */ (['recaps', 'reply-suggestions', 'decision-reviews', 'fork-titles', 'connector-suggestions', 'spotlight-ask', 'model-rates', 'improvements']);
/** @typedef {typeof HELPER_FEATURES[number]} HelperFeature */
/** @typedef {Record<'input' | 'output' | 'cacheRead' | 'cacheWrite' | 'cost' | 'requests', number>} UsageTotals */
/** @typedef {Record<string, Partial<Record<HelperFeature, Record<string, UsageTotals>>>>} HelperDays */
/** @typedef {(feature: HelperFeature, at: number, model: string, tokens: Usage) => void} RecordHelperUsage */

/** @param {UsageTotals} totals @param {number} input @param {number} output @param {number} cacheRead @param {number} cacheWrite @param {number} cost */
export function addUsage(totals, input, output, cacheRead, cacheWrite, cost) {
  totals.input += input;
  totals.output += output;
  totals.cacheRead += cacheRead;
  totals.cacheWrite += cacheWrite;
  totals.cost += cost;
}

/**
 * `overlay` names the `--config` settings overlay (account order), or null.
 * @param {string} ompPath @param {RecordHelperUsage} record @param {() => string | null} [overlay]
 */
export function createModelHelper(ompPath, record, overlay = () => null) {
  /**
   * Usage is recorded per message_end (incl. tool rounds and failed runs); `turn_end`/`agent_end` repeat messages. `onTool` hears each tool
   * call as it starts; `signal` stops the run.
   * @param {HelperFeature} feature @param {string} input
   * @param {{ systemPrompt: string, timeoutMs: number, subject?: string, cwd?: string, readRoots?: readonly string[], onTool?: (name: string, args: unknown) => void, signal?: AbortSignal }} options
   */
  return async function runHelper(feature, input, { systemPrompt, timeoutMs, subject = 'model', cwd = tmpdir(), readRoots = [], onTool, signal }) {
    const ask = feature === 'spotlight-ask';
    const web = feature === 'model-rates';
    const config = overlay();
    const proc = Bun.spawn(
      [ompPath, '-p', '--mode', 'json', '--no-session', '--no-skills', '--no-rules', '--no-extensions', '--no-lsp', '--no-title', ...(config ? ['--config', config] : []),
        ...(ask
          ? // omp refuses --no-tools beside -e, so: no MCP server, and the guard extension refuses other tools and bounds reads.
            ['--only-mcp', NO_MCP_SERVER, '--tools', 'read,grep,glob', '-e', ASK_GUARD, '--auto-approve', '--thinking', 'low']
          : web
            ? ['--only-mcp', NO_MCP_SERVER, '--tools', 'web_search', '--model', '@smol', '--thinking', 'off']
            : ['--no-tools', '--model', '@smol', '--thinking', 'off']),
        '--system-prompt', systemPrompt, input],
      { cwd, env: ask ? { ...process.env, COCKPIT_ASK_ROOTS: JSON.stringify(readRoots) } : process.env, stdin: 'ignore', stdout: 'pipe', stderr: 'pipe', timeout: timeoutMs, signal },
    );
    const decoder = createFrameDecoder();
    let answer = '';
    let failure = '';
    /** @param {ReturnType<typeof decoder.push>} frames */
    const consume = (frames) => {
      for (const result of frames) {
        if (!result.ok) continue;
        if (result.frame.type === 'tool_execution_start' && typeof result.frame.toolName === 'string') onTool?.(result.frame.toolName, result.frame.args);
        if (result.frame.type !== 'message_end') continue;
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
    if (signal?.aborted) throw new Error(`the ${subject} was stopped`);
    if (proc.signalCode) throw new Error(`the ${subject} took longer than ${Math.round(timeoutMs / 1000)} s`);
    if (code !== 0) throw new Error(errors.trim().split('\n').at(-1) || failure || `the ${subject} exited with ${code}`);
    return answer;
  };
}

/** @typedef {ReturnType<typeof createModelHelper>} RunModelHelper */
