/**
 * What omp's journals say the agents did, for Stats (stats.js, src/ui/stats.js): every prompt, model request, tool call, subagent and compaction in every journal, omp's own and the archive's, each counted once.
 *
 * A journal only grows, but for its `title` line, which omp rewrites in place at the same length
 * (it is padded), so each one is read on from where the last look stopped, and its first line
 * again. One whose inode changed, or that shrank, is read whole. What each journal held is kept
 * in `<stateDir>/stats-journals.json` (keyed by its path under its root, which archiving keeps),
 * so a daemon restart reads only what was written since.
 *
 * A fork or rewind starts its journal with copies of its source's entries, and forking copies the
 * subagent journals in the conversation's folder whole: an entry is counted once, by its id and
 * time, which copies keep. Prompts count only in a conversation's own journal, never a subagent's
 * (its first message is its assignment). A prompt sent while the agent worked (its last request
 * called tools, under ten minutes before) is a steer. A turn's time is the agent's active time from
 * the prompt that began it to the response that ended it: each wait between its requests counts up
 * to half an hour (a session asleep mid-turn resumes days later), and a request's own time only when
 * under twenty minutes (one written as its session resumed says when it was cut short, not how long
 * it took). Tool output is most of a journal: only a result's head and tail are read, for its tool
 * and whether it failed.
 *
 * Cockpit's own records (comments and questions on replies, `/btw` answers, plans, decision
 * reviews, forks) are counted from the state directory as they are now.
 *
 * Run as a worker (stats.js): a first read of many journals takes seconds, which the daemon's own
 * thread must never spend. It answers `{ type: 'scan', roots, stateDir }` with `{ stats }` (or
 * `{ error }`), and `{ type: 'close' }` by keeping what it read and ending.
 */
import { mkdir, readdir, rename, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { isContinueDirective, isResearchPrompt } from '../src/omp/message.js';
import { dayKey } from '../src/stats/derive.js';
import { readScheduled } from '../src/omp/scheduled-runs.js';
import { estimatedCost, modelName, onUnpricedModel, setModelRates, tokensOf } from '../src/omp/spend.js';
import { skillInvoked, usesOf } from './connector-usage.js';
import { addUsage, HELPER_FEATURES } from './model-helper.js';
/** @import { HelperDays } from './model-helper.js' */
/** @import { Usage } from '../src/omp/spend.js' */
/** @import { SpendFeature } from '../src/stats/spend-chart.js' */

const VERSION = 4;
const STEER_WITHIN_MS = 10 * 60_000;
const TURN_ENDS = new Set(['stop', 'aborted', 'error', 'length']);
const TURN_GAP_MAX_MS = 30 * 60_000;
const REQUEST_MAX_MS = 20 * 60_000;
/** Kept again once this much was read since: a restart then reads little twice. */
const SAVE_AFTER_BYTES = 64 * 1024 * 1024;
/** Enough of a line for its type, id, time, role and a tool result's tool. */
const HEAD_BYTES = 512;
/** Enough of a tool result's end for its `isError`. */
const TAIL_BYTES = 160;
const TITLE_BYTES = 4096;
const NEWLINE = 10;
const LINE_TYPE = /^\{"type":"(\w+)"/;
const ROLE = /"message":\{"role":"(\w+)"/;
const ID = /"id":"([^"]+)"/;
const STAMP = /"timestamp":"([^"]+)"/;
const TOOL = /"toolName":"([^"]+)"/;
const PARSED = new Set(['title', 'session', 'message', 'compaction', 'model_usage', 'thinking_level_change']);
const decoder = new TextDecoder();

/** @type {ReadonlyMap<string, SpendFeature>} */
const SIDE_FEATURES = new Map([
  ['btw', 'btw'], ['title', 'session-titles'], ['title-fork', 'fork-titles'], ['recap', 'recaps'],
  ['cache-warm', 'cache-warm'], ['auto-thinking', 'auto-thinking'], ['composer-prediction', 'composer-prediction'],
  ['job-caption', 'background-jobs'], ['job-widget', 'background-jobs'], ['task-completion-probe', 'subagents'],
  ['skill-description', 'skill-descriptions'], ['web-search', 'web-search'],
]);

/** @param {string} purpose @returns {SpendFeature} */
const sideFeature = (purpose) => purpose === 'compaction' || purpose.startsWith('compaction:') ? 'compaction' : SIDE_FEATURES.get(purpose) ?? 'unattributed';

/** @typedef {'sessions' | 'scheduled' | 'research' | 'mixed'} TurnFeature */

/**
 * A prompt: its key (entry id and time), when it was sent, its kind (`p` began a turn, `t` a
 * steer, `c` omp's continue directive, a `.`, `s` a scheduled prompt), its words and images, and
 * the agent's active time in the turn it began (0 for none).
 * @typedef {[key: string, at: number, kind: 'p' | 't' | 'c' | 's', words: number, images: number, turnMs: number]} PromptFact
 */
/**
 * A model request: key, start, `provider/model`, tokens (input, output, cache read, cache written),
 * cost in dollars, how long it took, why it stopped (`side:<purpose>` for omp's own, as a title's)
 * and the tools it called, then what the request was for.
 * @typedef {[key: string, at: number, model: string, ...tokens: Usage, ms: number, stop: string, tools: string[], feature: SpendFeature]} RequestFact
 */
/**
 * Anything else: a subagent spawned (`agent`, its agent), a tool call that failed (`error`, the
 * tool), a `!` command (`shell`), a `compaction`, a thinking level set (`thinking`, the level),
 * an MCP tool used (`mcp`, its `mcp__…` command), a skill used (`skill`, its name), a program an
 * agent ran in `bash` (`command`, its name: `programsOf`).
 * @typedef {[key: string, at: number, type: 'agent' | 'error' | 'shell' | 'compaction' | 'thinking' | 'mcp' | 'skill' | 'command', what: string]} EventFact
 */
/**
 * One journal as read so far: `rel` is its path under its root, `offset` where its next line
 * starts; `pending` the prompt whose turn runs (-1: none) and `turnAt` its last activity;
 * `lastStop`, `lastAt` its last request's. `feature` is the source of the prompts in the current turn.
 * @typedef {{ rel: string, ino: number, size: number, mtimeMs: number, offset: number, cwd: string | null, title: string | null, branched: boolean,
 *   prompts: PromptFact[], requests: RequestFact[], events: EventFact[], pending: number, turnAt: number, lastStop: string | null, lastAt: number, feature: TurnFeature | null, retryFeature: TurnFeature | null }} Journal
 */

const zeroTotals = () => ({
  prompts: 0,
  steers: 0,
  continues: 0,
  scheduled: 0,
  words: 0,
  images: 0,
  turns: 0,
  agentMs: 0,
  requests: 0,
  sideRequests: 0,
  helperRequests: 0,
  input: 0,
  output: 0,
  cacheRead: 0,
  cacheWrite: 0,
  cost: 0,
  modelMs: 0,
  aborted: 0,
  errored: 0,
  toolCalls: 0,
  toolErrors: 0,
  subagents: 0,
  subagentRequests: 0,
  shells: 0,
  compactions: 0,
  thinkingChanges: 0,
  conversations: 0,
  branched: 0,
  first: 0,
  last: 0,
});
/** @typedef {ReturnType<typeof zeroTotals>} JournalTotals */

const zeroRecords = () => ({ comments: 0, questions: 0, answers: 0, asides: 0, plans: 0, planDecisions: 0, planRevisions: 0, reviewedTurns: 0, flaggedDecisions: 0, forks: 0 });
/** Cockpit's own records, as the state directory holds them now. @typedef {ReturnType<typeof zeroRecords>} CockpitRecords */

/** Combined input, output, cache reads and cache writes, and omp's estimated cost. @typedef {{ tokens: number, cost: number }} Spend */
/** @typedef {{ day: string, prompts: number, requests: number, cost: number, input: number, output: number, cacheRead: number, cacheWrite: number, tools: number, agentMs: number, models: Record<string, Spend>, features: Partial<Record<SpendFeature, Spend>> }} DayStats */
/** @typedef {{ title: string | null, cwd: string | null, cost: number, prompts: number, requests: number, agentMs: number, first: number, last: number }} ConversationStats */
/** `ms`: time spent on requests timed (under REQUEST_MAX_MS), `timedOutput` their output tokens: their ratio is the model's speed. @typedef {{ name: string, requests: number, input: number, output: number, cacheRead: number, cacheWrite: number, cost: number, ms: number, timedOutput: number }} ModelStats */
/** A record set: its size (`value`), when, by which model, in which conversation. @typedef {{ value: number, at: number, model: string | null, title: string | null }} Feat */
/**
 * Everything the journals say, summed: `days` oldest first (only days with something in them);
 * `hours` the prompts by hour of the week, Monday 0:00 first (local time); the lists most first.
 * `uses`: how often the agents of each directory used each MCP tool (by command) and skill
 * (connector-usage.js), for the Connectors window. `commands`: the programs agents ran in `bash`
 * (improvements.js reads which CLIs a user's agents work with).
 * `scan`: how many journals and bytes there are, how much this look read and how long it took.
 * @typedef {{
 *   totals: JournalTotals, days: DayStats[], hours: number[], models: ModelStats[],
 *   tools: Array<{ name: string, calls: number, errors: number }>, commands: Array<{ name: string, count: number }>, agents: Array<{ name: string, count: number }>,
 *   thinking: Array<{ name: string, count: number }>, stops: Array<{ name: string, count: number }>,
 *   projects: Array<{ cwd: string, prompts: number, cost: number, requests: number, conversations: number }>,
 *   conversations: ConversationStats[],
 *   records: { costliestRequest: Feat | null, longestTurn: Feat | null, longestReply: Feat | null, biggestContext: Feat | null, slowestRequest: Feat | null },
 *   uses: Array<{ cwd: string, mcp: Record<string, number>, skill: Record<string, number> }>,
 *   cockpit: CockpitRecords, scan: { journals: number, bytes: number, read: number, ms: number },
 * }} JournalStats
 */

/** @param {unknown} value */
const num = (value) => (typeof value === 'number' && Number.isFinite(value) ? value : 0);
/** @param {unknown} value */
const str = (value) => (typeof value === 'string' ? value : null);

/** @param {unknown} content @returns {string} */
function textOf(content) {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content.map((part) => (part?.type === 'text' && typeof part.text === 'string' ? part.text : '')).join('\n');
}

/** @param {string} text */
const wordCount = (text) => text.match(/\S+/g)?.length ?? 0;

/** @param {string} rel @param {number} ino @returns {Journal} */
const blank = (rel, ino) => ({ rel, ino, size: 0, mtimeMs: 0, offset: 0, cwd: null, title: null, branched: false, prompts: [], requests: [], events: [], pending: -1, turnAt: 0, lastStop: null, lastAt: 0, feature: null, retryFeature: null });
/** A subagent's journal: in its conversation's folder, not at the top of a project's. @param {string} rel */
const isSubagent = (rel) => rel.split('/').length > 2;

/** The conversation a journal is part of, by the top-level journal's path under its root, less `.jsonl`. @param {string} rel */
const conversationOf = (rel) => rel.split('/').slice(0, 2).join('/').replace(/\.jsonl$/, '');

/** The title a journal's first line holds, if it is one. @param {Journal} journal @param {Uint8Array} head */
function readTitle(journal, head) {
  const end = head.indexOf(NEWLINE);
  const line = decoder.decode(end === -1 ? head : head.subarray(0, end));
  if (!line.startsWith('{"type":"title"')) return;
  try {
    // omp's auto-titles start with a nerd-font icon (a private-use character); browsers show a box.
    const title = str(JSON.parse(line).title);
    if (title) journal.title = title.replace(/\p{Co}/gu, '').trim() || null;
  } catch {}
}

/** Wrappers that run the program after them. */
const WRAPPERS = new Set(['sudo', 'env', 'time', 'nohup', 'exec', 'command', 'timeout', 'xargs', 'nice']);
const PROGRAM = /^[A-Za-z][A-Za-z0-9._+-]{0,31}$/;
/** A heredoc's body, from its `<<WORD` line to its closing `WORD` line: data, not commands. */
const HEREDOC = /<<-?\s*(['"]?)(\w+)\1[^\n]*\n[\s\S]*?\n\s*\2[ \t]*(?=\n|$)/g;
/** A quoted string: an argument, whatever words it holds, but for the `$(…)` a double-quoted one runs. */
const QUOTED = /'[^']*'|"(?:\\.|[^"\\])*"/g;
const SUBSTITUTION = /\$\(([^()]*)\)/g;

/**
 * The programs a shell command runs, by name, each once: the first word of each simple command
 * (split at `;`, `&&`, `||`, `|`, newlines and substitutions), past variable assignments and
 * wrappers (`sudo`, `env`, `timeout 5`…), its directory dropped; heredoc bodies and quoted
 * strings are arguments, never commands, but for the `$(…)` a double-quoted string runs. Only
 * names are kept: never the arguments, which may hold anything.
 * @param {string} command @returns {string[]}
 */
export function programsOf(command) {
  /** @type {Set<string>} */
  const found = new Set();
  /** The commands double-quoted strings run, each read on its own: the string stays one argument. @type {string[]} */
  const substituted = [];
  const bare = command.replace(HEREDOC, '').replace(QUOTED, (quoted) => {
    if (quoted[0] === '"') for (const m of quoted.matchAll(SUBSTITUTION)) substituted.push(m[1]);
    return "''";
  });
  for (const part of [bare, ...substituted].join('\n').split(/\n|;|&&|\|\||\||\$\(|`|\(/)) {
    const words = part.trim().split(/\s+/);
    let i = 0;
    while (i < words.length && (/^[A-Za-z_][A-Za-z0-9_]*=/.test(words[i]) || WRAPPERS.has(words[i]) || (i > 0 && /^(-|\d)/.test(words[i])))) i++;
    const name = words[i]?.split('/').at(-1) ?? '';
    if (PROGRAM.test(name)) found.add(name);
  }
  return [...found];
}

/**
 * The MCP tools and skills a message used, as events: each once, keyed apart from the message.
 * @param {Journal} journal @param {{ mcp: string[], skill: string[] }} uses @param {string} key @param {number} at
 */
function pushUses(journal, uses, key, at) {
  for (const name of uses.mcp) journal.events.push([`${key}#mcp:${name}`, at, 'mcp', name]);
  for (const name of uses.skill) journal.events.push([`${key}#skill:${name}`, at, 'skill', name]);
}

/** @param {Journal} journal @param {Record<string, any>} message @param {string} key @param {number} at when it was written @param {boolean} sub */
function readMessage(journal, message, key, at, sub) {
  if (message.role === 'assistant') {
    const start = Number.isFinite(message.timestamp) ? message.timestamp : at;
    /** @type {string[]} */
    const tools = [];
    for (const part of Array.isArray(message.content) ? message.content : []) {
      if (part?.type !== 'toolCall' || typeof part.name !== 'string') continue;
      tools.push(part.name);
      if (part.name === 'bash' && typeof part.arguments?.command === 'string') {
        for (const name of programsOf(part.arguments.command)) journal.events.push([`${key}#cmd${tools.length}:${name}`, at, 'command', name]);
      }
      const tasks = part.name === 'task' ? part.arguments?.tasks : null;
      if (Array.isArray(tasks)) tasks.forEach((task, i) => journal.events.push([`${key}#${i}`, at, 'agent', str(task?.agent) ?? 'task']));
    }
    pushUses(journal, usesOf(message), key, at);
    const stop = str(message.stopReason) ?? '';
    const ms = at - start;
    // A provider error can be retried without another prompt. A new prompt starts its own turn.
    const feature = journal.feature ?? journal.retryFeature;
    journal.requests.push([key, start, modelName(message.provider, message.model), ...tokensOf(message.usage), ms >= 0 && ms <= REQUEST_MAX_MS ? ms : 0, stop, tools, sub ? 'subagents' : feature ?? 'unattributed']);
    journal.feature = TURN_ENDS.has(stop) ? null : feature;
    journal.retryFeature = stop === 'error' ? feature : null;
    journal.lastStop = stop;
    journal.lastAt = at;
    const prompt = sub || journal.pending < 0 ? null : journal.prompts[journal.pending];
    if (prompt) {
      prompt[5] += Math.min(Math.max(0, at - journal.turnAt), TURN_GAP_MAX_MS);
      journal.turnAt = at;
      if (TURN_ENDS.has(stop)) journal.pending = -1;
    }
  } else if (message.role === 'bashExecution') {
    journal.events.push([key, at, 'shell', '']);
  } else if (message.role === 'user' && !sub && message.attribution !== 'agent') {
    const text = textOf(message.content);
    const when = Number.isFinite(message.timestamp) ? message.timestamp : at;
    const working = journal.lastStop === 'toolUse' && when - journal.lastAt < STEER_WITHIN_MS;
    const images = Array.isArray(message.content) ? message.content.filter((part) => part?.type === 'image').length : 0;
    if (!working) {
      journal.pending = journal.prompts.length;
      journal.turnAt = when;
    }
    journal.retryFeature = null;
    const continues = isContinueDirective(text);
    const scheduled = !continues && readScheduled(text) !== null;
    const feature = scheduled ? 'scheduled' : isResearchPrompt(text) ? 'research' : 'sessions';
    if (!continues || !journal.feature) journal.feature = journal.feature && journal.feature !== feature ? 'mixed' : feature;
    journal.prompts.push([key, when, continues ? 'c' : scheduled ? 's' : working ? 't' : 'p', wordCount(text), images, 0]);
    const invoked = skillInvoked(text);
    if (invoked) pushUses(journal, { mcp: [], skill: [invoked] }, key, at);
  }
}

/** One line of a journal (without its newline). @param {Journal} journal @param {Uint8Array} line @param {boolean} sub */
function readLine(journal, line, sub) {
  const head = decoder.decode(line.subarray(0, HEAD_BYTES));
  const type = LINE_TYPE.exec(head)?.[1];
  if (!type || !PARSED.has(type)) return;
  if (type === 'message' || type === 'compaction') {
    const role = type === 'message' ? ROLE.exec(head)?.[1] : null;
    if (role === 'toolResult' || type === 'compaction') {
      const id = ID.exec(head)?.[1];
      const stamp = STAMP.exec(head)?.[1];
      if (!id || !stamp) return;
      const key = `${id}@${stamp}`;
      if (type === 'compaction') journal.events.push([key, Date.parse(stamp), 'compaction', '']);
      else if (decoder.decode(line.subarray(Math.max(0, line.length - TAIL_BYTES))).includes('"isError":true')) journal.events.push([key, Date.parse(stamp), 'error', TOOL.exec(head)?.[1] ?? 'unknown']);
      return;
    }
    if (role !== 'user' && role !== 'assistant' && role !== 'bashExecution') return;
  }
  /** @type {any} parsed untrusted JSON */
  let entry;
  try {
    entry = JSON.parse(decoder.decode(line));
  } catch {
    return; // a torn write
  }
  const key = `${entry?.id}@${entry?.timestamp}`;
  const at = Date.parse(entry?.timestamp);
  if (type === 'title') readTitle(journal, line);
  else if (type === 'session') {
    journal.cwd = str(entry.cwd);
    journal.branched = !sub && typeof entry.parentSession === 'string';
  } else if (!Number.isFinite(at)) return;
  else if (type === 'message' && entry.message && typeof entry.message === 'object') readMessage(journal, entry.message, key, at, sub);
  else if (type === 'model_usage') {
    const purpose = str(entry.purpose) ?? 'other';
    journal.requests.push([key, at, modelName(entry.provider, entry.model), ...tokensOf(entry.usage), 0, `side:${purpose}`, [], sideFeature(purpose)]);
  } else if (type === 'thinking_level_change') journal.events.push([key, at, 'thinking', str(entry.thinkingLevel) ?? 'default']);
}

/** Reads what journal `path` gained since it was last read; how many bytes that was. @param {string} path @param {Journal} journal @param {{ size: number, mtimeMs: number }} info */
async function readJournal(path, journal, info) {
  const file = Bun.file(path);
  // The title line is rewritten in place, before the part read already.
  if (journal.offset > 0) readTitle(journal, await file.slice(0, TITLE_BYTES).bytes());
  const bytes = await file.slice(journal.offset, info.size).bytes();
  const sub = isSubagent(journal.rel);
  let start = 0;
  for (let end = bytes.indexOf(NEWLINE); end !== -1; end = bytes.indexOf(NEWLINE, start)) {
    readLine(journal, bytes.subarray(start, end), sub);
    start = end + 1;
  }
  // A last line without its newline is still being written: read with the rest next time.
  journal.offset += start;
  journal.size = info.size;
  journal.mtimeMs = info.mtimeMs;
  return bytes.length;
}

/** The journals under `root`, by their path under it (none if it does not exist). @param {string} root @returns {Promise<string[]>} */
async function journalsUnder(root) {
  try {
    return await Array.fromAsync(new Bun.Glob('**/*.jsonl').scan({ cwd: root, onlyFiles: true }));
  } catch {
    return [];
  }
}

/**
 * Sums `journals`, each entry once: in path order, so a source is counted before its copies.
 * @param {Journal[]} journals @param {HelperDays} helperDays @returns {Omit<JournalStats, 'cockpit' | 'scan'>}
 */
function summarise(journals, helperDays) {
  const list = [...journals].sort((a, b) => (a.rel < b.rel ? -1 : a.rel > b.rel ? 1 : 0));
  /** @type {Set<string>} */
  const counted = new Set();
  /** Whether `key` is counted for the first time. @param {string} key */
  const fresh = (key) => !counted.has(key) && Boolean(counted.add(key));
  const totals = zeroTotals();
  /** @type {Map<string, DayStats>} */
  const days = new Map();
  /** @param {string} key */
  const dayFor = (key) => {
    let day = days.get(key);
    if (!day) days.set(key, (day = { day: key, prompts: 0, requests: 0, cost: 0, input: 0, output: 0, cacheRead: 0, cacheWrite: 0, tools: 0, agentMs: 0, models: Object.create(null), features: {} }));
    return day;
  };
  /** @param {number} at */
  const dayOf = (at) => dayFor(dayKey(at));
  const hours = Array.from({ length: 168 }, () => 0);
  /** @type {Map<string, ModelStats>} */
  const models = new Map();
  /** @type {Map<string, { calls: number, errors: number }>} */
  const tools = new Map();
  /** @type {Map<string, number>} */
  const agents = new Map();
  /** @type {Map<string, number>} */
  const thinking = new Map();
  /** @type {Map<string, number>} */
  const stops = new Map();
  /** @type {Map<string, number>} */
  const commands = new Map();
  /** The MCP tools and skills used, by directory. @type {Map<string, { mcp: Record<string, number>, skill: Record<string, number> }>} */
  const uses = new Map();
  /** @type {Map<string, ConversationStats>} */
  const conversations = new Map();
  /** @type {JournalStats['records']} */
  const records = { costliestRequest: null, longestTurn: null, longestReply: null, biggestContext: null, slowestRequest: null };
  /** @param {keyof JournalStats['records']} name @param {number} value @param {number} at @param {string | null} model @param {ConversationStats} conversation */
  const feat = (name, value, at, model, conversation) => {
    if (value > (records[name]?.value ?? 0)) records[name] = { value, at, model, title: conversation.title };
  };
  /** @param {Map<string, number>} map @param {string} key */
  const bump = (map, key) => map.set(key, (map.get(key) ?? 0) + 1);
  /** @param {number} at */
  const seen = (at) => {
    totals.first = totals.first ? Math.min(totals.first, at) : at;
    totals.last = Math.max(totals.last, at);
  };

  /** @param {DayStats} day @param {string} model @param {SpendFeature} feature @param {number} requests @param {number} ms
   * @param {number} input @param {number} output @param {number} cacheRead @param {number} cacheWrite @param {number} reported */
  const recordSpend = (day, model, feature, requests, ms, input, output, cacheRead, cacheWrite, reported) => {
    const cost = estimatedCost(model, input, output, cacheRead, cacheWrite, reported);
    addUsage(totals, input, output, cacheRead, cacheWrite, cost);
    addUsage(day, input, output, cacheRead, cacheWrite, cost);
    const byModel = (day.models[model] ??= { tokens: 0, cost: 0 });
    const byFeature = (day.features[feature] ??= { tokens: 0, cost: 0 });
    const tokens = input + output + cacheRead + cacheWrite;
    byModel.tokens += tokens;
    byModel.cost += cost;
    byFeature.tokens += tokens;
    byFeature.cost += cost;
    let stats = models.get(model);
    if (!stats) models.set(model, (stats = { name: model, requests: 0, input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0, ms: 0, timedOutput: 0 }));
    stats.requests += requests;
    addUsage(stats, input, output, cacheRead, cacheWrite, cost);
    if (ms > 0) {
      stats.ms += ms;
      stats.timedOutput += output;
    }
    return cost;
  };

  for (const journal of list) {
    const name = conversationOf(journal.rel);
    let conversation = conversations.get(name);
    if (!conversation) conversations.set(name, (conversation = { title: null, cwd: journal.cwd, cost: 0, prompts: 0, requests: 0, agentMs: 0, first: 0, last: 0 }));
    if (!isSubagent(journal.rel)) {
      conversation.title = journal.title;
      conversation.cwd = journal.cwd ?? conversation.cwd;
      if (journal.branched) totals.branched++;
    }
    const sub = isSubagent(journal.rel);
    /** @param {number} at */
    const during = (at) => {
      conversation.first = conversation.first ? Math.min(conversation.first, at) : at;
      conversation.last = Math.max(conversation.last, at);
      seen(at);
    };

    for (const [key, at, kind, words, images, turnMs] of journal.prompts) {
      if (!fresh(key)) continue;
      during(at);
      if (kind === 's') totals.scheduled++;
      else {
        const d = new Date(at);
        hours[((d.getDay() + 6) % 7) * 24 + d.getHours()]++;
        if (kind === 'c') totals.continues++;
        else {
          totals[kind === 't' ? 'steers' : 'prompts']++;
          totals.words += words;
          totals.images += images;
          conversation.prompts++;
          dayOf(at).prompts++;
        }
      }
      if (turnMs > 0) {
        totals.turns++;
        totals.agentMs += turnMs;
        conversation.agentMs += turnMs;
        dayOf(at).agentMs += turnMs;
        feat('longestTurn', turnMs, at, null, conversation);
      }
    }

    for (const [key, at, model, input, output, cacheRead, cacheWrite, cost, ms, stop, called, feature] of journal.requests) {
      if (!fresh(key)) continue;
      during(at);
      const day = dayOf(at);
      const side = stop.startsWith('side:');
      totals[side ? 'sideRequests' : 'requests']++;
      if (sub && !side) totals.subagentRequests++;
      if (!side) conversation.requests++;
      day.requests += side ? 0 : 1;
      const spent = recordSpend(day, model, feature, 1, ms, input, output, cacheRead, cacheWrite, cost);
      conversation.cost += spent;
      if (side) continue;
      totals.modelMs += ms;
      if (stop === 'aborted') totals.aborted++;
      if (stop === 'error') totals.errored++;
      bump(stops, stop || 'unknown');
      totals.toolCalls += called.length;
      day.tools += called.length;
      for (const tool of called) {
        const t = tools.get(tool);
        if (t) t.calls++;
        else tools.set(tool, { calls: 1, errors: 0 });
      }
      feat('costliestRequest', spent, at, model, conversation);
      feat('longestReply', output, at, model, conversation);
      feat('biggestContext', input + cacheRead + cacheWrite, at, model, conversation);
      feat('slowestRequest', ms, at, model, conversation);
    }

    for (const [key, at, type, what] of journal.events) {
      if (!fresh(key)) continue;
      // A program run counts in the totals' list only, never against a day or hour.
      if (type === 'command') {
        bump(commands, what);
        continue;
      }
      // A use counts for its conversation's directory only, never in the totals.
      if (type === 'mcp' || type === 'skill') {
        if (!conversation.cwd) continue;
        let u = uses.get(conversation.cwd);
        if (!u) uses.set(conversation.cwd, (u = { mcp: {}, skill: {} }));
        u[type][what] = (u[type][what] ?? 0) + 1;
        continue;
      }
      during(at);
      if (type === 'agent') {
        totals.subagents++;
        bump(agents, what);
      } else if (type === 'error') {
        totals.toolErrors++;
        const t = tools.get(what);
        if (t) t.errors++;
        else tools.set(what, { calls: 0, errors: 1 });
      } else if (type === 'shell') totals.shells++;
      else if (type === 'compaction') totals.compactions++;
      else {
        totals.thinkingChanges++;
        bump(thinking, what);
      }
    }
  }

  for (const [key, features] of Object.entries(helperDays)) {
    const day = dayFor(key);
    for (const feature of HELPER_FEATURES) {
      for (const [model, { requests, input, output, cacheRead, cacheWrite, cost }] of Object.entries(features[feature] ?? {})) {
        totals.helperRequests += requests;
        recordSpend(day, model, feature, requests, 0, input, output, cacheRead, cacheWrite, cost);
      }
    }
  }

  /** @type {Map<string, { cwd: string, prompts: number, cost: number, requests: number, conversations: number }>} */
  const projects = new Map();
  for (const c of conversations.values()) {
    if (c.prompts > 0) totals.conversations++;
    if (!c.cwd || (c.prompts === 0 && c.cost === 0)) continue;
    let p = projects.get(c.cwd);
    if (!p) projects.set(c.cwd, (p = { cwd: c.cwd, prompts: 0, cost: 0, requests: 0, conversations: 0 }));
    p.prompts += c.prompts;
    p.cost += c.cost;
    p.requests += c.requests;
    p.conversations++;
  }
  /** @param {Map<string, number>} map */
  const ranked = (map) => [...map].map(([name, count]) => ({ name, count })).sort((a, b) => b.count - a.count);
  return {
    totals,
    days: [...days.values()].sort((a, b) => (a.day < b.day ? -1 : 1)),
    hours,
    models: [...models.values()].sort((a, b) => b.cost - a.cost || b.requests - a.requests),
    tools: [...tools].map(([name, t]) => ({ name, ...t })).sort((a, b) => b.calls - a.calls),
    commands: ranked(commands),
    agents: ranked(agents),
    thinking: ranked(thinking),
    stops: ranked(stops),
    projects: [...projects.values()].sort((a, b) => b.cost - a.cost || b.prompts - a.prompts),
    conversations: [...conversations.values()].sort((a, b) => b.cost - a.cost).slice(0, 10),
    records,
    uses: [...uses].map(([cwd, u]) => ({ cwd, ...u })),
  };
}

/**
 * Cockpit's own records in `stateDir`, each file read again only once it changed (`cache`, by path).
 * @param {string} stateDir @param {Map<string, { mtimeMs: number, counts: Partial<CockpitRecords> }>} cache
 */
async function cockpitRecords(stateDir, cache) {
  /** @type {Array<[string, (data: any) => Partial<CockpitRecords>]>} */
  const kinds = [
    ['annotations', (d) => {
      const all = Array.isArray(d?.annotations) ? d.annotations : [];
      const questions = all.filter((/** @type {any} */ a) => a?.kind === 'question');
      return { comments: all.length - questions.length, questions: questions.length, answers: questions.reduce((/** @type {number} */ n, /** @type {any} */ a) => n + (Array.isArray(a.thread) ? a.thread.length : 0), 0) };
    }],
    ['asides', (d) => ({ asides: Array.isArray(d?.asides) ? d.asides.length : 0 })],
    ['plans', (d) => {
      const log = Array.isArray(d?.plan?.log) ? d.plan.log : [];
      return { plans: d?.plan ? 1 : 0, planDecisions: log.filter((/** @type {any} */ e) => e?.kind === 'decision').length, planRevisions: log.filter((/** @type {any} */ e) => e?.kind === 'revision').length };
    }],
    ['decisions', (d) => {
      const done = Object.values(d?.reviews ?? {}).filter((/** @type {any} */ r) => r?.status === 'done');
      return { reviewedTurns: done.length, flaggedDecisions: done.reduce((/** @type {number} */ n, /** @type {any} */ r) => n + (Array.isArray(r.decisions) ? r.decisions.length : 0), 0) };
    }],
  ];
  /** @type {Array<[string, (data: any) => Partial<CockpitRecords>]>} */
  const files = [['forks.json', (d) => ({ forks: Object.keys(d?.forks ?? {}).length })]];
  for (const [dir, count] of kinds) {
    const names = await readdir(join(stateDir, dir)).catch(() => /** @type {string[]} */ ([]));
    for (const name of names) if (name.endsWith('.json')) files.push([join(dir, name), count]);
  }
  const records = zeroRecords();
  /** @type {Set<string>} */
  const present = new Set();
  for (const [name, count] of files) {
    const path = join(stateDir, name);
    const info = await stat(path).catch(() => null);
    if (!info) continue;
    present.add(path);
    let hit = cache.get(path);
    if (!hit || hit.mtimeMs !== info.mtimeMs) {
      /** @type {Partial<CockpitRecords>} */
      let counts = {};
      try {
        counts = count(JSON.parse(await Bun.file(path).text()));
      } catch {}
      cache.set(path, (hit = { mtimeMs: info.mtimeMs, counts }));
    }
    for (const [key, n] of Object.entries(hit.counts)) records[/** @type {keyof CockpitRecords} */ (key)] += n;
  }
  for (const path of cache.keys()) if (!present.has(path)) cache.delete(path);
  return records;
}

/**
 * The journals under `roots` (omp's sessions, then the archive), read as they grow, and
 * Cockpit's records in `stateDir`, where what was read is kept too.
 * @param {{ roots: string[], stateDir: string }} options
 */
export function createJournalStats({ roots, stateDir }) {
  const cacheFile = join(stateDir, 'stats-journals.json');
  /** Every journal as read so far, by its path under its root. @type {Map<string, Journal> | null} */
  let journals = null;
  /** Bytes read (and journals dropped) since what was read was last kept. */
  let unsaved = 0;
  /** @type {Map<string, { mtimeMs: number, counts: Partial<CockpitRecords> }>} */
  const recordFiles = new Map();

  /** @returns {Promise<Map<string, Journal>>} */
  async function load() {
    try {
      /** @type {any} parsed untrusted JSON */
      const data = JSON.parse(await Bun.file(cacheFile).text());
      if (data?.version === VERSION && data.journals && typeof data.journals === 'object') return new Map(Object.entries(data.journals));
    } catch {}
    return new Map();
  }

  /** Keeps what was read, unless nothing was read since it last was. */
  async function save() {
    if (!journals || unsaved === 0) return;
    unsaved = 0;
    await mkdir(stateDir, { recursive: true, mode: 0o700 });
    const tmp = `${cacheFile}.${process.pid}.tmp`;
    await writeFile(tmp, JSON.stringify({ version: VERSION, journals: Object.fromEntries(journals) }), { mode: 0o600 });
    await rename(tmp, cacheFile);
  }

  return {
    save,
    /** Reads what changed and sums it all up. @param {HelperDays} [helperDays] @returns {Promise<JournalStats>} */
    async scan(helperDays = {}) {
      const started = performance.now();
      const known = (journals ??= await load());
      /** @type {Set<string>} */
      const present = new Set();
      let bytes = 0;
      let read = 0;
      for (const root of roots) {
        for (const rel of await journalsUnder(root)) {
          if (present.has(rel)) continue; // archived and back in omp's sessions both: one is enough
          const path = join(root, rel);
          const info = await stat(path).catch(() => null);
          if (!info) continue;
          present.add(rel);
          bytes += info.size;
          let journal = known.get(rel);
          if (journal && journal.ino === info.ino && journal.size === info.size && journal.mtimeMs === info.mtimeMs) continue;
          if (!journal || journal.ino !== info.ino || info.size < journal.offset) known.set(rel, (journal = blank(rel, info.ino)));
          read += await readJournal(path, journal, info);
        }
      }
      for (const rel of known.keys()) {
        if (present.has(rel)) continue;
        known.delete(rel);
        unsaved++;
      }
      unsaved += read;
      if (unsaved >= SAVE_AFTER_BYTES) await save();
      return { ...summarise([...known.values()], helperDays), cockpit: await cockpitRecords(stateDir, recordFiles), scan: { journals: present.size, bytes, read, ms: Math.round(performance.now() - started) } };
    },
  };
}

if (!Bun.isMainThread) {
  /** @type {ReturnType<typeof createJournalStats> | null} */
  let reader = null;
  self.onmessage = async (event) => {
    /** @type {any} from the daemon's thread */
    const message = event.data;
    if (message?.type === 'close') {
      await reader?.save().catch((err) => console.error('[daemon] could not keep the journal stats:', err));
      return self.close();
    }
    try {
      reader ??= createJournalStats({ roots: message.roots, stateDir: message.stateDir });
      // Priced at the daemon's rates; the models met without any go back to it.
      setModelRates(message.rates);
      /** @type {Set<string>} */
      const unpriced = new Set();
      onUnpricedModel((model) => unpriced.add(model));
      postMessage({ stats: await reader.scan(message.helperDays), unpriced });
    } catch (err) {
      postMessage({ error: err instanceof Error ? err.message : String(err) });
    }
  };
}
