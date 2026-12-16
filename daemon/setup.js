/**
 * Setup (the Setup window, src/widgets/setup.js): what this machine needs before a first agent
 * can start, and what Phone access would need, checked whenever the window asks, and omp's own
 * `omp login` run for the window, so a model provider can be signed in to from the browser.
 *
 * Without credentials for any provider `omp --mode rpc-ui` exits at once ("No default model
 * selected"), so an agent window cannot sign in from a session of its own (its Accounts needs one
 * awake): the first login has to happen outside a session. `omp login` is omp's terminal login: it
 * lists the providers to pick from by number, opens the provider's sign-in page in the default
 * browser, and finishes once the browser comes back to its local callback (a few providers ask
 * for a code to paste instead). It reads its answers from stdin line by line, so the window shows
 * its output as it comes and sends what its user types as lines. What omp waits on is read from
 * the end of its output (`loginAsk`): its numbered provider list, which the window offers as a
 * list to search and answers with the number picked, or a line to type. One login runs at a time,
 * for every page.
 */
import { readTailnet } from './remote.js';
/** @import { Subprocess } from 'bun' */

const CHECK_TIMEOUT_MS = 30_000;
/** How much of a login's output is kept: its last part, which a long provider list cannot push out. */
const MAX_LOGIN_OUTPUT = 64 * 1024;
/** The longest answer to a login's prompt shown as typed: a choice from a list, never a credential. */
const MAX_ECHOED_CHARS = 4;
/** A provider id as omp names one (`anthropic`, `openai-codex`): never a flag. */
const PROVIDER_ID = /^[a-z0-9][a-z0-9._-]*$/i;
/** Terminal colour codes, which omp writes even to a pipe when its environment forces colour. */
const ANSI = /\x1b\[[0-9;]*[A-Za-z]/g;

/** One thing Setup checks: whether it is there, and what to say about it. @typedef {{ ok: boolean, detail: string }} SetupCheck */

/**
 * `omp`: omp runs (its version); `models`: omp has models it may use, i.e. credentials for a
 * provider; `gh`: GitHub's CLI is signed in (only pull request windows need it); `tailscale`:
 * Tailscale runs on this Mac, which belongs to a person (only Phone access needs it,
 * daemon/remote.js).
 * @typedef {{ omp: SetupCheck, models: SetupCheck, gh: SetupCheck, tailscale: SetupCheck }} SetupStatus
 */

/** One entry of a numbered list omp waits on: the number to type, and what it stands for. @typedef {{ number: string, label: string }} LoginChoice */

/**
 * What a running `omp login` waits on: a pick from its numbered list (`title` over the
 * `choices`), or a line typed at its `prompt` (a code to paste).
 * @typedef {{ kind: 'pick', title: string, choices: LoginChoice[] } | { kind: 'line', prompt: string }} LoginAsk
 */

/**
 * The `omp login` the window runs: its output so far, whether it still runs, and how it ended
 * (`cancelled`: its user ended it); what it waits on now, and the sign-in page it opened (the
 * last one), to open in another browser or profile signed in to another account.
 * @typedef {{ running: boolean, output: string, exitCode: number | null, cancelled: boolean, ask: LoginAsk | null, url: string | null }} LoginState
 */

/** omp's numbered pick (cli/oauth-terminal.ts): its prompt, the output's unfinished last line. */
const PICK_PROMPT = /^Enter number \(1-\d+\):\s*$/;
const PICK_ITEM = /^\s+(\d+)\. (.+)$/;
/** A question omp asks (`message:`, readline's prompt): a last line not ended, ending in `:` or `?`. */
const LINE_PROMPT = /[:?]\s*$/;
/** The sign-in page omp prints as it opens it. */
const SIGN_IN_URL = /Open this URL in your browser:\n(https?:\/\/\S+)/g;

/**
 * What omp login waits on, from the end of its `output`: an unfinished last line is its prompt.
 * Its numbered list is a pick; a list that does not read as omp's leaves a line to type the
 * number at, so a changed format degrades rather than blocks.
 * @param {string} output @returns {LoginAsk | null}
 */
export function loginAsk(output) {
  const lines = output.replaceAll('\r', '').split('\n');
  const last = /** @type {string} */ (lines.pop());
  if (!LINE_PROMPT.test(last)) return null;
  if (PICK_PROMPT.test(last)) {
    // The list, a blank line under it, and over it its title and a blank line.
    let at = lines.length - 1;
    if (lines[at] === '') at--;
    /** @type {LoginChoice[]} */
    const choices = [];
    for (let m; at >= 0 && (m = PICK_ITEM.exec(lines[at])); at--) choices.unshift({ number: m[1], label: m[2].trim() });
    if (choices.length && lines[at] === '' && lines[at - 1]?.trim()) return { kind: 'pick', title: lines[at - 1].trim(), choices };
  }
  return { kind: 'line', prompt: last.trim() };
}

/** A login could not do what was asked: another one runs or none does (409), a provider is not one (400), or omp could not be run (502). */
export class LoginRefused extends Error {
  /** @param {number} status @param {string} message */
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

/** The environment Setup's commands run in. @typedef {Record<string, string | undefined>} Env */

/**
 * What `argv` printed and how it ended; null when it could not be run at all.
 * @param {string[]} argv @param {Env} env @returns {Promise<{ out: string, err: string, code: number } | null>}
 */
async function run(argv, env) {
  try {
    const proc = Bun.spawn(argv, { env, stdin: 'ignore', stdout: 'pipe', stderr: 'pipe', timeout: CHECK_TIMEOUT_MS });
    const [out, err, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
    return { out, err, code };
  } catch {
    return null;
  }
}

/** The last line a failed command wrote, as its reason. @param {{ out: string, err: string, code: number }} result */
const reason = (result) => (result.err || result.out).replace(ANSI, '').trim().split('\n').at(-1) || `exited with ${result.code}`;

/** The omp at `ompPath`'s version (`omp --version`), or null if it does not run. @param {string} ompPath @param {Env} [env] */
export async function ompVersion(ompPath, env = process.env) {
  const result = await run([ompPath, '--version'], env);
  return result?.code === 0 ? result.out.trim() || null : null;
}

/**
 * The model omp starts agents on (`omp config get modelRoles`'s `default`, `anthropic/claude-…`),
 * or null if omp does not run or names none. @param {string} ompPath
 */
export async function ompDefaultModel(ompPath) {
  const result = await run([ompPath, 'config', 'get', 'modelRoles', '--json'], process.env);
  if (result?.code !== 0) return null;
  try {
    const model = JSON.parse(result.out).value?.default;
    return typeof model === 'string' ? model : null;
  } catch {
    return null;
  }
}

/**
 * The oldest omp Cockpit supports: the one it was checked against, live (RISKS.md). omp 19.1.0 was
 * the first to send the `ask` tool's form whole (a `form` request), which an Agent window draws as
 * one card, but no omp between it and this one ran against Cockpit. An older omp may ask a question
 * Cockpit cannot draw. install.sh updates one older than this.
 */
export const OMP_MIN = '19.4.9';

/**
 * Why the omp whose `--version` printed `version` (`omp/19.4.0`) is too old, or null when it is
 * recent enough, or prints no version to compare (a build of omp's own).
 * @param {string} version
 */
export function ompTooOld(version) {
  const found = /(\d+)\.(\d+)\.(\d+)/.exec(version);
  if (!found) return null;
  const min = OMP_MIN.split('.').map(Number);
  const at = found.slice(1).map(Number);
  const older = at[0] !== min[0] ? at[0] < min[0] : at[1] !== min[1] ? at[1] < min[1] : at[2] < min[2];
  return older ? `${version} is older than ${OMP_MIN}, the oldest Cockpit supports: run omp update` : null;
}

/**
 * The providers omp has chat models for (`omp models --json`: only those it has credentials
 * for), as a check.
 * @param {string} ompPath @param {Env} env @returns {Promise<SetupCheck>}
 */
async function checkModels(ompPath, env) {
  const result = await run([ompPath, 'models', '--json'], env);
  if (!result) return { ok: false, detail: `omp is not installed ("${ompPath}")` };
  if (result.code !== 0) return { ok: false, detail: reason(result) };
  /** @type {unknown} */
  let models;
  try {
    models = JSON.parse(result.out)?.models;
  } catch {
    return { ok: false, detail: 'omp models --json did not print JSON' };
  }
  const chat = Array.isArray(models) ? models.filter((m) => m?.kind === 'chat' && typeof m.provider === 'string') : [];
  if (chat.length === 0) return { ok: false, detail: 'No model provider signed in' };
  const providers = [...new Set(chat.map((m) => /** @type {string} */ (m.provider)))].sort();
  return { ok: true, detail: `${providers.join(', ')} (${chat.length} model${chat.length === 1 ? '' : 's'})` };
}

/** Who `gh` is signed in as (`gh api user`), as a check. @param {string} ghPath @param {Env} env @returns {Promise<SetupCheck>} */
async function checkGh(ghPath, env) {
  const result = await run([ghPath, 'api', 'user', '--jq', '.login'], env);
  if (!result) return { ok: false, detail: `GitHub CLI not installed ("${ghPath}")` };
  if (result.code !== 0) return { ok: false, detail: reason(result) };
  return { ok: true, detail: `Signed in as ${result.out.trim()}` };
}

/**
 * Whether Phone access could come on: Tailscale connected on this Mac, and whose devices it would
 * let in, as a check.
 * @param {string} tailscalePath @param {Env} env @returns {Promise<SetupCheck>}
 */
async function checkTailscale(tailscalePath, env) {
  try {
    return { ok: true, detail: `Connected as ${(await readTailnet(tailscalePath, env)).login}` };
  } catch (err) {
    return { ok: false, detail: err instanceof Error ? err.message : String(err) };
  }
}

/**
 * `env`: what Setup's commands run in, the daemon's own unless given.
 * @param {{ ompPath: string, ghPath: string, tailscalePath: string, env?: Env }} options
 */
export function createSetup({ ompPath, ghPath, tailscalePath, env = process.env }) {
  /** @type {LoginState | null} */
  let login = null;
  /** @type {Subprocess<'pipe', 'pipe', 'pipe'> | null} */
  let proc = null;
  /** @type {Set<(login: LoginState | null) => void>} */
  const listeners = new Set();
  /** @param {Partial<LoginState>} patch */
  const update = (patch) => {
    const next = { .../** @type {LoginState} */ (login), ...patch };
    login = { ...next, ask: next.running ? loginAsk(next.output) : null, url: [...next.output.matchAll(SIGN_IN_URL)].at(-1)?.[1] ?? null };
    for (const fn of listeners) fn(login);
  };
  /** @param {string} text */
  const append = (text) => update({ output: (/** @type {LoginState} */ (login).output + text.replace(ANSI, '')).slice(-MAX_LOGIN_OUTPUT) });

  /** Copies `stream` into the login's output as it comes. @param {ReadableStream<Uint8Array>} stream */
  async function follow(stream) {
    const decoder = new TextDecoder();
    for await (const bytes of stream) append(decoder.decode(bytes, { stream: true }));
  }

  return {
    /** @returns {Promise<SetupStatus>} */
    async check() {
      const version = await ompVersion(ompPath, env);
      const [models, gh, tailscale] = await Promise.all([
        version ? checkModels(ompPath, env) : Promise.resolve({ ok: false, detail: 'Needs omp' }),
        checkGh(ghPath, env),
        checkTailscale(tailscalePath, env),
      ]);
      const tooOld = version ? ompTooOld(version) : null;
      const omp = !version ? { ok: false, detail: `omp not found ("${ompPath}")` } : tooOld ? { ok: false, detail: tooOld } : { ok: true, detail: version };
      return { omp, models, gh, tailscale };
    },
    login: {
      state: () => login,
      /**
       * Starts `omp login`, for `provider` if named (else omp lists them to pick from).
       * @param {string | null} provider
       */
      start(provider) {
        if (login?.running) throw new LoginRefused(409, 'a login is already running');
        if (provider !== null && !PROVIDER_ID.test(provider)) throw new LoginRefused(400, `not a provider id: ${provider}`);
        /** @type {Subprocess<'pipe', 'pipe', 'pipe'>} */
        let started;
        try {
          started = Bun.spawn([ompPath, 'login', ...(provider ? [provider] : [])], { env, stdin: 'pipe', stdout: 'pipe', stderr: 'pipe' });
        } catch (err) {
          const said = `could not run ${ompPath}: ${err instanceof Error ? err.message : err}`;
          login = { running: false, output: `${said}\n`, exitCode: null, cancelled: false, ask: null, url: null };
          for (const fn of listeners) fn(login);
          // Said to whoever asked, too: their panel shows only logins it saw run.
          throw new LoginRefused(502, said);
        }
        proc = started;
        login = { running: true, output: '', exitCode: null, cancelled: false, ask: null, url: null };
        for (const fn of listeners) fn(login);
        void Promise.all([follow(started.stdout), follow(started.stderr), started.exited]).then(([, , code]) => {
          if (proc === started) proc = null;
          update({ running: false, exitCode: code });
        });
      },
      /**
       * Sends `line` to the running login, as typed at its prompt, and shows it as a terminal
       * echoes it: a short answer (a menu number, y or n) as typed, anything longer (an API key, a
       * pasted code or redirect URL) as dots, as every page hears the output.
       * @param {string} line
       */
      input(line) {
        if (!proc || !login?.running) throw new LoginRefused(409, 'no login is running');
        append(`${line.trim().length <= MAX_ECHOED_CHARS ? line : '••••••••'}\n`);
        proc.stdin.write(`${line}\n`);
        void proc.stdin.flush();
      },
      /** Ends the running login, if there is one. */
      cancel() {
        if (!proc) return;
        update({ cancelled: true });
        proc.kill();
      },
      /** Hears every change to the login. @param {(login: LoginState | null) => void} fn */
      subscribe(fn) {
        listeners.add(fn);
        return () => listeners.delete(fn);
      },
    },
  };
}

/** @typedef {ReturnType<typeof createSetup>} Setup */
