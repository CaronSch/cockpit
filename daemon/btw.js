/** Side questions (`/btw` and selection Ask) for ACP conversations, answered by Cockpit's helper without altering the conversation. */
import { randomBytes } from 'node:crypto';
import { applyEvent, createTranscript, seedConversation } from '../src/omp/transcript.js';
import { conversationOf } from './conversation.js';
import { Refused } from './refused.js';
import { OMP_ID } from './unread.js';
/** @import { Asides } from './asides.js' */
/** @import { Hub } from './hub.js' */
/** @import { RunModelHelper } from './model-helper.js' */
/** @import { Transcript } from '../src/omp/transcript.js' */

const MAX_CONTEXT_CHARS = 24_000;
const TIMEOUT_MS = 60_000;
const SYSTEM_PROMPT =
  'You are answering a brief side question about an ongoing coding conversation. ' +
  'The user is asking without adding this exchange to the conversation itself. ' +
  'Answer directly from the transcript below in at most three sentences or a short list; no preamble.';

/** Extracts bounded plain-text turns from `transcript`, keeping the most recent ones. @param {Transcript} transcript */
function contextFromTranscript(transcript) {
  /** @type {string[]} */
  const parts = [];
  for (const item of transcript.items) {
    if (item.kind === 'user' && !item.continues) {
      const t = item.text.trim();
      if (t) parts.push(`User:\n${t}`);
    } else if (item.kind === 'assistant') {
      const t = item.blocks
        .flatMap((b) => (b.kind === 'text' ? [b.text] : []))
        .join('\n\n')
        .trim();
      if (t) parts.push(`Assistant:\n${t}`);
    }
  }
  let out = '';
  for (let i = parts.length - 1; i >= 0; i--) {
    const chunk = parts[i];
    if (out.length + chunk.length + 2 > MAX_CONTEXT_CHARS) {
      if (!out) out = chunk.slice(-MAX_CONTEXT_CHARS);
      break;
    }
    out = out ? `${chunk}\n\n${out}` : chunk;
  }
  return out;
}

/**
 * Answers a side question (`/btw` or selection Ask) for an ACP conversation using Cockpit's helper.
 * Persists `/btw` answers (when no `quote` is given) into `asides` so they survive reloads.
 * @param {{
 *   session?: string | null,
 *   file?: string | null,
 *   question: string,
 *   quote?: string | null,
 *   from?: string | null,
 *   prior?: ReadonlyArray<{ question: string, answer: string }>,
 *   hub: Hub,
 *   asides: Asides,
 *   runHelper: RunModelHelper,
 *   now?: () => number,
 * }} options
 * @returns {Promise<{ id: string, answer: string, model: string | null, status: 'complete' }>}
 */
export async function askAcpBtw({ session = null, file = null, question, quote = null, from = null, prior = [], hub, asides, runHelper, now = Date.now }) {
  const q = question.trim();
  if (!q) throw new Refused(400, 'question is required');
  let transcript = session ? hub.transcriptOf(session) : null;
  let ompId = session ? hub.get(session)?.meta().ompId ?? null : null;
  if (!transcript && file) {
    const raw = await Bun.file(file).text().catch(() => null);
    if (raw === null) throw new Refused(404, 'conversation journal could not be read');
    const conv = conversationOf(file, raw);
    if (!conv) throw new Refused(400, 'conversation journal could not be parsed');
    ompId ??= conv.id;
    transcript = createTranscript();
    if (conv.entries) applyEvent(transcript, { kind: 'acp-history', entries: conv.entries, seq: 0, at: 0, session: '' });
    else seedConversation(transcript, conv);
  }
  const context = transcript ? contextFromTranscript(transcript) : '';
  /** @type {string[]} */
  const promptParts = [];
  if (context) promptParts.push(`Conversation so far:\n${context}`);
  if (quote?.trim()) promptParts.push(`Highlighted passage${from ? ` (${from})` : ''}:\n> ${quote.trim().replace(/\n/g, '\n> ')}`);
  if (prior.length) {
    promptParts.push(
      `Earlier side questions on this passage:\n${prior.map((p) => `Q: ${p.question}\nA: ${p.answer}`).join('\n\n')}`,
    );
  }
  promptParts.push(`Side question:\n${q}`);

  /** @type {string | null} */
  let model = null;
  const rawAnswer = (
    await runHelper('btw', promptParts.join('\n\n---\n\n'), {
      systemPrompt: SYSTEM_PROMPT,
      timeoutMs: TIMEOUT_MS,
      subject: 'side question',
      onModel: (m) => (model = m),
    })
  ).trim();
  const labelled = model ? `${rawAnswer}\n\n_Answered by ${model}_` : rawAnswer;
  const id = `acp-btw-${randomBytes(5).toString('hex')}`;
  if (!quote && ompId && OMP_ID.test(ompId)) {
    await asides.save(ompId, { id, question: q, answer: labelled, status: 'complete', error: null, createdAt: now() });
  }
  return { id, answer: labelled, model, status: 'complete' };
}
