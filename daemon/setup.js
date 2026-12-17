/**
 * Setup (the Setup window, src/widgets/setup.js): what this machine needs before a first agent
 * can start, and what Phone access would need, plus running `omp login` for the window so a provider can be signed in to from the browser.
 * Without any provider credentials `omp --mode rpc-ui` exits at once, so the first login must happen outside a session.
 */
import { Refused } from './refused.js';
import { readTailnet } from './remote.js';
/** @import { Subprocess } from 'bun' */

const CHECK_TIMEOUT_MS = 30_000;
const MAX_LOGIN_OUTPUT = 64 * 1024;
/** Longer answers are echoed as dots: they may be credentials, and every page hears the output. */
const MAX_ECHOED_CHARS = 4;
/** Never a flag. */
const PROVIDER_ID = /^[a-z0-9][a-z0-9._-]*$/i;
/** omp writes colour codes even to a pipe when its environment forces colour. */
const ANSI = /\x1b\[[0-9;]*[A-Za-z]/g;

/** @typedef {{ ok: boolean, detail: string }} SetupCheck */

/** @typedef {{ omp: SetupCheck, models: SetupCheck, gh: SetupCheck, tailscale: SetupCheck }} SetupStatus */

/** @typedef {{ number: string, label: string }} LoginChoice */

/** @typedef {{ kind: 'pick', title: string, choices: LoginChoice[] } | { kind: 'line', prompt: string }} LoginAsk */

/** @typedef {{ running: boolean, output: string, exitCode: number | null, cancelled: boolean, ask: LoginAsk | null, url: string | null }} LoginState */

/** omp's numbered pick (cli/oauth-terminal.ts). */
const PICK_PROMPT = /^Enter number \(1-\d+\):\s*$/;
const PICK_ITEM = /^\s+(\d+)\. (.+)$/;
const LINE_PROMPT = /[:?]\s*$/;
const SIGN_IN_URL = /Open this URL in your browser:\n(https?:\/\/\S+)/g;

/**
 * What omp login waits on, from the end of its output; an unrecognised list degrades to a line prompt rather than blocking.
 * @param {string} output @returns {LoginAsk | null}
 */
export function loginAsk(output) {
  const lines = output.replaceAll('\r', '').split('\n');
  const last = /** @type {string} */ (lines.pop());
  if (!LINE_PROMPT.test(last)) return null;
  if (PICK_PROMPT.test(last)) {
    let at = lines.length - 1;
    if (lines[at] === '') at--;
    /** @type {LoginChoice[]} */
    const choices = [];
    for (let m; at >= 0 && (m = PICK_ITEM.exec(lines[at])); at--) choices.unshift({ number: m[1], label: m[2].trim() });
    if (choices.length && lines[at] === '' && lines[at - 1]?.trim()) return { kind: 'pick', title: lines[at - 1].trim(), choices };
  }
  return { kind: 'line', prompt: last.trim() };
}

/** @typedef {Record<string, string | undefined>} Env */

/** @param {string[]} argv @param {Env} env @returns {Promise<{ out: string, err: string, code: number } | null>} */
async function run(argv, env) {
  try {
    const proc = Bun.spawn(argv, { env, stdin: 'ignore', stdout: 'pipe', stderr: 'pipe', timeout: CHECK_TIMEOUT_MS });
    const [out, err, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
    return { out, err, code };
  } catch {
    return null;
  }
}

/** @param {{ out: string, err: string, code: number }} result */
const reason = (result) => (result.err || result.out).replace(ANSI, '').trim().split('\n').at(-1) || `exited with ${result.code}`;

/** @param {string} ompPath @param {Env} [env] */
export async function ompVersion(ompPath, env = process.env) {
  const result = await run([ompPath, '--version'], env);
  return result?.code === 0 ? result.out.trim() || null : null;
}

/** @param {string} ompPath */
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

/** The oldest omp checked live against Cockpit (RISKS.md); older ones may ask questions Cockpit cannot draw. */
export const OMP_MIN = '19.4.9';

/** Null when recent enough or unversioned (a local build). @param {string} version */
export function ompTooOld(version) {
  const found = /(\d+)\.(\d+)\.(\d+)/.exec(version);
  if (!found) return null;
  const min = OMP_MIN.split('.').map(Number);
  const at = found.slice(1).map(Number);
  const older = at[0] !== min[0] ? at[0] < min[0] : at[1] !== min[1] ? at[1] < min[1] : at[2] < min[2];
  return older ? `${version} is older than ${OMP_MIN}, the oldest Cockpit supports: run omp update` : null;
}

/** @param {string} ompPath @param {Env} env @returns {Promise<SetupCheck>} */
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

/** @param {string} ghPath @param {Env} env @returns {Promise<SetupCheck>} */
async function checkGh(ghPath, env) {
  const result = await run([ghPath, 'api', 'user', '--jq', '.login'], env);
  if (!result) return { ok: false, detail: `GitHub CLI not installed ("${ghPath}")` };
  if (result.code !== 0) return { ok: false, detail: reason(result) };
  return { ok: true, detail: `Signed in as ${result.out.trim()}` };
}

/** @param {string} tailscalePath @param {Env} env @returns {Promise<SetupCheck>} */
async function checkTailscale(tailscalePath, env) {
  try {
    return { ok: true, detail: `Connected as ${(await readTailnet(tailscalePath, env)).login}` };
  } catch (err) {
    return { ok: false, detail: err instanceof Error ? err.message : String(err) };
  }
}

/** @param {{ ompPath: string, ghPath: string, tailscalePath: string, env?: Env }} options */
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

  /** @param {ReadableStream<Uint8Array>} stream */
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
      /** @param {string | null} provider */
      start(provider) {
        if (login?.running) throw new Refused(409, 'a login is already running');
        if (provider !== null && !PROVIDER_ID.test(provider)) throw new Refused(400, `not a provider id: ${provider}`);
        /** @type {Subprocess<'pipe', 'pipe', 'pipe'>} */
        let started;
        try {
          started = Bun.spawn([ompPath, 'login', ...(provider ? [provider] : [])], { env, stdin: 'pipe', stdout: 'pipe', stderr: 'pipe' });
        } catch (err) {
          const said = `could not run ${ompPath}: ${err instanceof Error ? err.message : err}`;
          login = { running: false, output: `${said}\n`, exitCode: null, cancelled: false, ask: null, url: null };
          for (const fn of listeners) fn(login);
          // Thrown too: the caller's panel shows only logins it saw run.
          throw new Refused(502, said);
        }
        proc = started;
        login = { running: true, output: '', exitCode: null, cancelled: false, ask: null, url: null };
        for (const fn of listeners) fn(login);
        void Promise.all([follow(started.stdout), follow(started.stderr), started.exited]).then(([, , code]) => {
          if (proc === started) proc = null;
          update({ running: false, exitCode: code });
        });
      },
      /** Echoes long answers (keys, codes) as dots, since every page hears the output. @param {string} line */
      input(line) {
        if (!proc || !login?.running) throw new Refused(409, 'no login is running');
        append(`${line.trim().length <= MAX_ECHOED_CHARS ? line : '••••••••'}\n`);
        proc.stdin.write(`${line}\n`);
        void proc.stdin.flush();
      },
      cancel() {
        if (!proc) return;
        update({ cancelled: true });
        proc.kill();
      },
      /** @param {(login: LoginState | null) => void} fn */
      subscribe(fn) {
        listeners.add(fn);
        return () => listeners.delete(fn);
      },
    },
  };
}

/** @typedef {ReturnType<typeof createSetup>} Setup */
