/**
 * Accounts: the accounts omp is signed in to, several per provider if wanted, and how omp spreads
 * a provider's conversations over them, for the Accounts window (src/ui/accounts.js).
 *
 * omp keeps every account it signs in to (a second `omp login anthropic` adds one) and pins each
 * conversation to one, as a prompt cache belongs to one account. Balance is omp's own way: a new
 * conversation goes to the account whose quota most needs spending before it resets, one that hit
 * its limit is skipped until it resets. Fallback is an order: omp's `auth.accountPolicies` with a
 * priority per account, so omp moves on only once an account is blocked, in its reserve or nearly
 * through its five-hour window, and a running conversation stays where it went.
 *
 * Accounts are listed from omp itself: its RPC lists every stored credential (`get_logout_accounts`
 * for each provider signed in to, on a short-lived `omp --mode rpc` that loads nothing), and
 * `omp usage --json` gives each subscription account its identity (email, organisation), plan
 * and limits. Only an account with an identity can be named in a policy, so only those can be
 * ordered. Signing out is the same RPC's `logout`: omp has no command for it.
 *
 * The choices (each provider's mode and order, and the nicknames) are kept in `accounts.json`;
 * the order outlives a switch to Balance, for going back. While a provider is on Fallback they
 * reach omp as an overlay (`overlay()`, loaded with `--config` by every omp the daemon launches,
 * helpers too), never by writing omp's config: an overlay replaces omp's own
 * `auth.accountPolicies`, so the policies omp's config holds for the providers not on Fallback
 * here are carried into it. omp refuses to start on a policy it cannot tell apart from another
 * (two naming one account), and refuses a running agent's requests on one, so an order reaches
 * agents only once omp started with it (`checkHealth`), and each listing (every time the window
 * reads, after every login, and after omp failed as the order may explain) drops what an account
 * signed in since made ambiguous and puts a new account at the end of its provider's order, so
 * the numbers the window shows are the priorities omp follows. Changes run one at a time.
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createFrameDecoder } from './frame-decoder.js';
import { loadStateFile } from './state-file.js';

const RPC_TIMEOUT_MS = 20_000;
const USAGE_TIMEOUT_MS = 30_000;
/** How long until a check that could not run omp at all runs again. */
const RETRY_MS = 60_000;
const MAX_NICKNAME = 40;
/** omp's default reserve (`retry.usageReservePct`): the share of a limit an account keeps back. */
const RESERVE = 0.1;
/** How far through its five-hour window omp ranks an account behind cooler ones (rank.ts). */
const HOT = 0.85;
/** The identity fields an omp account policy may name, as `matchesAuthAccountSelector` compares them. */
const SELECTOR_FIELDS = /** @type {const} */ (['email', 'accountId', 'projectId', 'orgId']);

/** Which account a policy names: every identity field set must match. @typedef {{ email?: string, accountId?: string, projectId?: string, orgId?: string }} AccountSelector */
/** @typedef {'balance' | 'fallback'} AccountsMode */
/** A provider's choice: its mode, and its order (kept while on Balance, for going back). @typedef {{ mode: AccountsMode, order: AccountSelector[] }} ProviderChoice */
/** @typedef {{ providers: Record<string, ProviderChoice>, names: Record<string, string> }} AccountsChoices */
/** One limit of an account, as omp measured it; `tier`: the models it is for, null for all of them. @typedef {{ label: string, window: string, tier: string | null, used: number | null, resetsAt: number | null }} AccountLimit */
/**
 * What Cockpit reads in an account's limits for all models (not what omp decided): a limit
 * reached (until when), under omp's reserve, or nearly through its five-hour window; null when none.
 * @typedef {{ kind: 'limit', until: number | null } | { kind: 'reserve' } | { kind: 'hot' } | null} AccountState
 */
/**
 * One account as the Accounts window shows it. `key` names it to the window; `routable`: it has
 * an identity, so Fallback can order it; `next`: on Fallback, the first in order Cockpit reads as
 * free, so the one a new conversation goes to.
 * @typedef {{ key: string, credentialId: number, type: 'oauth' | 'api_key', label: string, org: string | null, plan: string | null, nickname: string | null, routable: boolean, limits: AccountLimit[], state: AccountState, next: boolean }} AccountView
 */
/** @typedef {{ id: string, name: string, mode: AccountsMode, accounts: AccountView[] }} ProviderAccounts */
/** The window's view: providers with their accounts (in their order), and what omp could not tell. @typedef {{ providers: ProviderAccounts[], errors: string[] }} AccountsView */
/**
 * An account as listed, before the choices: `identity`, all omp's usage says of who it is (what
 * tells two accounts apart, for omp's check that no policy names two), and `selector`, the policy
 * that names it, if one can.
 * @typedef {Omit<AccountView, 'nickname' | 'next'> & { provider: string, identity: AccountSelector | null, selector: AccountSelector | null }} ListedAccount
 */

/** An accounts request refused: an account or provider that is not one (404), an order omp would refuse (400). */
export class AccountsRefused extends Error {
  /** @param {number} status @param {string} message */
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

/** @param {unknown} value @returns {value is string} */
const text = (value) => typeof value === 'string' && value.length > 0;
/** @param {unknown} err */
const reason = (err) => (err instanceof Error ? err.message : String(err));

/** Who an account is, as omp's usage reports it: every field a policy may compare. @param {Record<string, unknown>} meta @returns {AccountSelector | null} */
function identityOf(meta) {
  /** @type {AccountSelector} */
  const identity = {};
  for (const field of SELECTOR_FIELDS) if (text(meta[field])) identity[field] = meta[field];
  return Object.keys(identity).length ? identity : null;
}

/**
 * The policy selector for an identity: its email and organisation, the fields omp's stored
 * identity key holds. omp matches a policy against the stored credential, and only logs one that
 * names nothing, so a field only omp's usage knows (an `accountId` it looked up, as for GitHub
 * Copilot) would leave Fallback silently ignored: an account without an email is not ordered.
 * @param {AccountSelector | null} identity @returns {AccountSelector | null}
 */
const selectorOf = (identity) => (identity?.email ? { email: identity.email, ...(identity.orgId ? { orgId: identity.orgId } : {}) } : null);

/** @param {AccountSelector} selector @param {AccountSelector} identity */
const matches = (selector, identity) => SELECTOR_FIELDS.every((f) => selector[f] === undefined || selector[f] === identity[f]);

/** The key an account goes by: its provider and identity, or its stored row's id when it has none. @param {string} provider @param {AccountSelector | null} selector @param {number} credentialId */
export const accountKey = (provider, selector, credentialId) =>
  selector ? [provider, ...SELECTOR_FIELDS.filter((f) => selector[f]).map((f) => `${f}:${selector[f]}`)].join('|') : `${provider}|credential:${credentialId}`;

/**
 * The account policies for omp's `auth.accountPolicies`: for each provider on Fallback, its order
 * as priorities, the first highest; `kept` (omp's own policies) for every other provider.
 * @param {Record<string, ProviderChoice>} providers @param {unknown[]} kept
 */
export function accountPolicies(providers, kept = []) {
  const fallback = Object.entries(providers).filter(([, choice]) => choice.mode === 'fallback' && choice.order.length);
  const ours = new Set(fallback.map(([provider]) => provider));
  return [
    ...kept.filter((policy) => !ours.has(/** @type {any} */ (policy)?.provider)),
    ...fallback.flatMap(([provider, { order }]) => order.map((account, i) => ({ provider, account, priority: (order.length - i) * 10 }))),
  ];
}

/**
 * `order` without the selectors omp would refuse to start on: one matching two of `identities`
 * (the provider's accounts with one), or one matching an account an earlier one already names.
 * A selector naming none of them stays: omp ignores it, and omp's usage may only have failed to
 * list its account this time.
 * @param {AccountSelector[]} order @param {AccountSelector[]} identities
 */
export function unambiguous(order, identities) {
  /** @type {Set<AccountSelector>} */
  const claimed = new Set();
  return order.filter((selector) => {
    const hits = identities.filter((identity) => matches(selector, identity));
    if (!hits.length) return true;
    if (hits.length > 1 || claimed.has(hits[0])) return false;
    claimed.add(hits[0]);
    return true;
  });
}

/**
 * `order` made whole: unambiguous for `identities` (every account of the provider omp's usage
 * knows), then each of `selectors` (the accounts that can be ordered) no selector kept names yet,
 * at its end in the order given, so every account omp holds has the priority its place shows.
 * One naming more than one account is not added: omp would refuse it.
 * @param {AccountSelector[]} order @param {AccountSelector[]} selectors @param {AccountSelector[]} identities
 */
export function completeOrder(order, selectors, identities) {
  const kept = unambiguous(order, identities);
  const named = new Set(kept.flatMap((selector) => identities.filter((identity) => matches(selector, identity))));
  const added = selectors.filter((selector) => {
    const hits = identities.filter((identity) => matches(selector, identity));
    return hits.length === 1 && !named.has(hits[0]);
  });
  return [...kept, ...added];
}

/** Cockpit's reading of an account's limits for all its models. @param {AccountLimit[]} limits @returns {AccountState} */
function stateOf(limits) {
  const shared = limits.filter((l) => l.tier === null && l.used !== null);
  const reached = shared.filter((l) => /** @type {number} */ (l.used) >= 1);
  if (reached.length) return { kind: 'limit', until: Math.max(...reached.map((l) => l.resetsAt ?? 0)) || null };
  if (shared.some((l) => 1 - /** @type {number} */ (l.used) <= RESERVE)) return { kind: 'reserve' };
  if (shared.some((l) => l.window === '5h' && /** @type {number} */ (l.used) >= HOT)) return { kind: 'hot' };
  return null;
}

/** @param {any} limit untrusted JSON @returns {AccountLimit} */
const limitOf = (limit) => ({
  label: text(limit?.label) ? limit.label : String(limit?.id ?? 'limit'),
  window: text(limit?.scope?.windowId) ? limit.scope.windowId : '',
  // A limit for some models only (a tier, a model) says nothing of the others.
  tier: text(limit?.scope?.tier) ? limit.scope.tier : text(limit?.scope?.modelId) ? limit.scope.modelId : null,
  used: Number.isFinite(limit?.amount?.usedFraction) ? limit.amount.usedFraction : limit?.status === 'exhausted' ? 1 : null,
  resetsAt: Number.isFinite(limit?.window?.resetsAt) ? limit.window.resetsAt : null,
});

/**
 * Runs `fn` with an RPC omp that loads nothing (no session, tools, extensions or skills) but the
 * `--config` overlay `config`, if given, ended once `fn` is done. omp that cannot start (no
 * credential at all, an overlay it refuses) rejects every command with what it said.
 * @template T
 * @param {string} ompPath @param {(send: (command: Record<string, unknown>) => Promise<any>) => Promise<T>} fn @param {string} [config]
 */
async function withRpc(ompPath, fn, config) {
  const proc = Bun.spawn([ompPath, '--mode', 'rpc', '--no-session', '--no-tools', '--no-extensions', '--no-skills', '--no-lsp', '--no-title', ...(config ? ['--config', config] : [])], {
    cwd: tmpdir(),
    stdin: 'pipe',
    stdout: 'pipe',
    stderr: 'pipe',
    timeout: RPC_TIMEOUT_MS,
  });
  /** @type {Map<string, PromiseWithResolvers<any>>} */
  const waiting = new Map();
  const decoder = createFrameDecoder();
  let said = '';
  let counter = 0;
  /** Why omp ended, once it did: what is sent after is refused at once. @type {Error | null} */
  let ended = null;
  /** @param {ReturnType<typeof decoder.push>} frames */
  const take = (frames) => {
    for (const decoded of frames) {
      if (!decoded.ok) {
        said ||= decoded.line.trim();
        continue;
      }
      const { frame } = decoded;
      const waiter = frame.type === 'response' && typeof frame.id === 'string' ? waiting.get(frame.id) : undefined;
      if (!waiter) continue;
      waiting.delete(frame.id);
      if (frame.success) waiter.resolve(frame.data);
      else waiter.reject(new Error(String(frame.error ?? `omp refused ${frame.command}`)));
    }
  };
  const errors = new Response(proc.stderr).text();
  void (async () => {
    for await (const chunk of proc.stdout) take(decoder.push(chunk));
    take(decoder.end());
    const lines = (await errors).trim().split('\n');
    // omp's own error names itself (`ConfigurationError: …`) after the source it quotes.
    ended = new Error(lines.findLast((l) => /^\w*Error: /.test(l)) || lines[0] || said || `omp exited with ${await proc.exited}`);
    for (const waiter of waiting.values()) waiter.reject(ended);
    waiting.clear();
  })();
  /** @param {Record<string, unknown>} command */
  const send = (command) => {
    if (ended) return Promise.reject(ended);
    const id = String(++counter);
    /** @type {PromiseWithResolvers<any>} */
    const waiter = Promise.withResolvers();
    waiting.set(id, waiter);
    try {
      proc.stdin.write(`${JSON.stringify({ ...command, id })}\n`);
      void proc.stdin.flush();
    } catch {}
    return waiter.promise;
  };
  try {
    return await fn(send);
  } finally {
    try {
      proc.stdin.end();
    } catch {}
    proc.kill();
  }
}

/**
 * omp's usage: its reports by `provider#credentialId` (a report omp merged for several
 * credentials of one account, `credentialIds`, stands for each of them), and the stored identity
 * of each account it has no report for, which a policy can name all the same.
 * @param {string} ompPath @returns {Promise<{ reports: Map<string, any>, unreported: Array<{ provider: string, identity: AccountSelector }> }>}
 */
async function usageReports(ompPath) {
  const proc = Bun.spawn([ompPath, 'usage', '--json'], { cwd: tmpdir(), stdin: 'ignore', stdout: 'pipe', stderr: 'pipe', timeout: USAGE_TIMEOUT_MS });
  const [out, err, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
  if (code !== 0) throw new Error(err.trim().split('\n').at(-1) || `omp usage exited with ${code}`);
  /** @type {any} */
  const data = JSON.parse(out);
  const reports = new Map();
  for (const report of Array.isArray(data?.reports) ? data.reports : []) {
    const meta = report?.metadata;
    const ids = Array.isArray(meta?.credentialIds) ? meta.credentialIds : [meta?.credentialId];
    for (const id of ids) if (text(report?.provider) && Number.isInteger(id)) reports.set(`${report.provider}#${id}`, report);
  }
  const unreported = (Array.isArray(data?.accountsWithoutUsage) ? data.accountsWithoutUsage : []).flatMap((/** @type {any} */ stored) => {
    const identity = stored?.type === 'oauth' && text(stored.provider) ? identityOf(stored) : null;
    return identity ? [{ provider: stored.provider, identity }] : [];
  });
  return { reports, unreported };
}

/**
 * Loads the choices kept in `file`; the overlay goes in `dir`. `agentDir` is omp's, whose
 * config's own account policies the overlay carries.
 * @param {{ file: string, dir: string, ompPath: string, agentDir: string }} options
 */
export async function loadAccounts({ file, dir, ompPath, agentDir }) {
  const store = await loadStateFile({
    file,
    what: 'an accounts file',
    /** @type {AccountsChoices} */
    initial: { providers: {}, names: {} },
    read: (data) => (data && typeof data.providers === 'object' && data.providers && typeof data.names === 'object' && data.names ? /** @type {AccountsChoices} */ (data) : null),
    write: (value) => value,
  });
  const overlayFile = join(dir, 'omp.yml');
  let written = '';
  /** The accounts' keys as last listed: a nickname is only for one of them. @type {Set<string>} */
  let known = new Set();
  /** Accounts omp keeps but has no usage for, by their stored identity, as last listed. @type {Array<{ provider: string, identity: AccountSelector }>} */
  let unreported = [];
  /**
   * Whether omp starts with the overlay: `key`, the overlay and the accounts it was last tried
   * with; `passed`, the overlay omp started with; `problem`, why omp would not.
   */
  let health = { key: '', passed: /** @type {string | null} */ (null), problem: /** @type {string | null} */ (null) };
  /**
   * The overlay omp takes now: only one it started with, so agents balance rather than fail
   * while one is untried (the daemon just started, an order just made whole) or refused.
   */
  const active = () => {
    const body = overlayText(store.get().providers);
    return body && !health.problem && body === health.passed ? body : null;
  };
  /** @type {Set<() => void>} */
  const listeners = new Set();
  const changed = () => listeners.forEach((fn) => fn());
  store.subscribe(changed);
  /** Changes, one at a time: each reads the accounts and the choices as the one before left them. */
  let queue = Promise.resolve();
  /** @template T @param {() => Promise<T>} fn @returns {Promise<T>} */
  const serial = (fn) => {
    const run = queue.then(fn);
    queue = run.then(
      () => {},
      () => {},
    );
    return run;
  };

  /** The policies omp's own config holds; none when it holds none or cannot be read. @returns {unknown[]} */
  function ompPolicies() {
    try {
      const config = /** @type {any} */ (Bun.YAML.parse(readFileSync(join(agentDir, 'config.yml'), 'utf8')));
      return Array.isArray(config?.auth?.accountPolicies) ? config.auth.accountPolicies : [];
    } catch {
      return [];
    }
  }

  /** The overlay's text for `providers`, null when none is on Fallback. @param {Record<string, ProviderChoice>} providers */
  function overlayText(providers) {
    if (!Object.values(providers).some((c) => c.mode === 'fallback' && c.order.length)) return null;
    const policies = accountPolicies(providers, ompPolicies());
    return [`# Cockpit's account order (daemon/accounts.js), over the user's omp config.`, Bun.YAML.stringify({ auth: { accountPolicies: policies } }, null, 2), ''].join('\n');
  }

  /**
   * Every stored account, with its identity, plan and limits where omp's usage has them, and what
   * could not be read.
   * @returns {Promise<{ accounts: ListedAccount[], names: Map<string, string>, errors: string[] }>}
   */
  async function list() {
    /** @type {string[]} */
    const errors = [];
    const [stored, usage] = await Promise.allSettled([
      withRpc(ompPath, async (send) => {
        const listed = (await send({ type: 'get_login_providers' }))?.providers;
        const providers = Array.isArray(listed) ? listed : [];
        const signedIn = providers.filter((p) => p?.authenticated && text(p.id));
        const lists = await Promise.all(
          signedIn.map((p) =>
            send({ type: 'get_logout_accounts', providerId: p.id }).catch((err) => {
              errors.push(`omp could not list the ${p.name ?? p.id} accounts: ${reason(err)}`);
              return null;
            }),
          ),
        );
        return { names: new Map(providers.filter((p) => text(p?.id) && text(p?.name)).map((p) => [p.id, p.name])), accounts: lists.flatMap((l) => (Array.isArray(l?.accounts) ? l.accounts : [])) };
      }),
      usageReports(ompPath),
    ]);
    const { reports, unreported: missing } = usage.status === 'fulfilled' ? usage.value : { reports: new Map(), unreported: [] };
    unreported = missing;
    if (usage.status === 'rejected') errors.push(`omp could not read the accounts’ usage, so none can be ordered: ${reason(usage.reason)}`);
    // omp without any credential does not start its RPC: then what its usage lists is all there is.
    if (stored.status === 'rejected' && !/No default model selected/.test(reason(stored.reason))) errors.push(`omp could not list its accounts, so only those with usage show: ${reason(stored.reason)}`);
    const rows = stored.status === 'fulfilled' ? stored.value.accounts : [...reports.entries()].map(([at, r]) => ({ provider: r.provider, credentialId: Number(at.split('#')[1]), type: 'oauth', label: r.metadata.email ?? r.provider }));
    /** @type {Map<string, ListedAccount>} */
    const accounts = new Map();
    for (const row of rows) {
      if (!text(row?.provider) || !Number.isInteger(row?.credentialId)) continue;
      const at = `${row.provider}#${row.credentialId}`;
      if (accounts.has(at)) continue;
      const meta = reports.get(at)?.metadata ?? {};
      const identity = row.type === 'oauth' ? identityOf(meta) : null;
      const selector = selectorOf(identity);
      const limits = (reports.get(at)?.limits ?? []).map(limitOf);
      accounts.set(at, {
        key: accountKey(row.provider, selector, row.credentialId),
        provider: row.provider,
        credentialId: row.credentialId,
        type: row.type === 'api_key' ? 'api_key' : 'oauth',
        label: text(meta.email) ? meta.email : text(row.label) ? row.label : row.provider,
        org: text(meta.orgName) ? meta.orgName : text(meta.orgId) ? meta.orgId : null,
        plan: text(meta.subscriptionPlan) ? meta.subscriptionPlan : text(meta.planType) ? meta.planType : null,
        identity,
        selector,
        routable: selector !== null,
        limits,
        state: stateOf(limits),
      });
    }
    const all = [...accounts.values()].sort((a, b) => a.credentialId - b.credentialId);
    // An account whose selector would also name another (one usage report for several, an email
    // in two organisations omp's usage does not tell apart, an account it has no usage for) cannot
    // be ordered.
    const shared = all.filter((account) => {
      const selector = account.selector;
      return selector && identitiesOf(all, account.provider).filter((identity) => matches(selector, identity)).length > 1;
    });
    for (const account of shared) {
      account.selector = null;
      account.routable = false;
      account.key = accountKey(account.provider, null, account.credentialId);
    }
    known = new Set(all.map((a) => a.key));
    return { accounts: all, names: stored.status === 'fulfilled' ? stored.value.names : new Map(), errors };
  }

  /** Every identity of `provider`'s accounts omp knows: those that cannot be ordered and those without usage too. @param {ListedAccount[]} accounts @param {string} provider @returns {AccountSelector[]} */
  const identitiesOf = (accounts, provider) => [
    ...accounts.flatMap((a) => (a.provider === provider && a.identity ? [a.identity] : [])),
    ...unreported.flatMap((u) => (u.provider === provider ? [u.identity] : [])),
  ];
  /** The selectors of `provider`'s accounts that can be ordered. @param {ListedAccount[]} accounts @param {string} provider @returns {AccountSelector[]} */
  const selectorsOf = (accounts, provider) => accounts.flatMap((a) => (a.provider === provider && a.selector ? [a.selector] : []));

  /**
   * Has omp start once with the overlay `providers` make; rejects with what omp said if it will
   * not. Nothing to check while no provider is on Fallback.
   * @param {Record<string, ProviderChoice>} providers
   */
  async function ompStarts(providers) {
    const candidate = overlayText(providers);
    if (!candidate) return;
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const at = join(dir, 'candidate.yml');
    writeFileSync(at, candidate, { mode: 0o600 });
    await withRpc(ompPath, (send) => send({ type: 'get_state' }), at);
  }

  /** What `health` is kept for: the overlay `providers` make, and the accounts it meets. @param {Record<string, ProviderChoice>} providers */
  const healthKey = (providers) => `${overlayText(providers) ?? ''}\n${[...known].sort().join('\n')}`;

  /** A check that could not run omp at all, waiting to run again on its own. @type {ReturnType<typeof setTimeout> | null} */
  let retry = null;

  /**
   * Tries the overlay on omp whenever it or the accounts changed since it was last tried: an
   * account signed in can make a policy name two, which omp refuses (at start, and on a running
   * agent's next request). Refused, the overlay is withheld until it passes again, and every
   * launch hears it (`changed`).
   */
  async function checkHealth() {
    const providers = store.get().providers;
    const key = healthKey(providers);
    if (key === health.key) return;
    /** @type {string | null} */
    let problem = null;
    try {
      await ompStarts(providers);
    } catch (err) {
      // The order is to blame only if omp starts without it; if not, omp could not start at all
      // (slow, being updated, signed out of everything), and it is tried again in a while.
      if (!(await withRpc(ompPath, (send) => send({ type: 'get_state' })).then(() => true, () => false))) {
        retry ??= setTimeout(() => {
          retry = null;
          void refresh().catch(() => {});
        }, RETRY_MS);
        retry.unref();
        return;
      }
      problem = `omp would not start with the account order, so agents balance the accounts until it is fixed: ${reason(err)}`;
    }
    const was = { overlay: active(), problem: health.problem };
    health = { key, passed: problem ? null : overlayText(providers), problem };
    if (active() !== was.overlay || problem !== was.problem) changed();
  }

  /**
   * Makes each provider's order whole for `accounts` (`completeOrder` on Fallback, `unambiguous`
   * on Balance, whose order waits for going back), keeping it if that changed it, then tries what
   * is kept on omp (`checkHealth`).
   * @param {ListedAccount[]} accounts
   */
  async function reconcile(accounts) {
    const choices = store.get();
    let providers = choices.providers;
    for (const [provider, choice] of Object.entries(providers)) {
      const identities = identitiesOf(accounts, provider);
      const order = choice.mode === 'fallback' ? completeOrder(choice.order, selectorsOf(accounts, provider), identities) : unambiguous(choice.order, identities);
      if (JSON.stringify(order) !== JSON.stringify(choice.order)) providers = { ...providers, [provider]: { ...choice, order } };
    }
    if (providers !== choices.providers) await store.set({ ...store.get(), providers });
    await checkHealth();
  }

  /** @returns {Promise<AccountsView>} */
  async function view() {
    const { accounts, names: providerNames, errors } = await list();
    await reconcile(accounts);
    if (health.problem) errors.push(health.problem);
    const { providers: choices, names } = store.get();
    /** @type {Map<string, ListedAccount[]>} */
    const byProvider = new Map();
    for (const account of accounts) byProvider.set(account.provider, [...(byProvider.get(account.provider) ?? []), account]);
    return {
      errors,
      providers: [...byProvider].map(([id, listed]) => {
        const choice = choices[id] ?? { mode: 'balance', order: [] };
        const rank = (/** @type {ListedAccount} */ a) => {
          const i = a.selector ? choice.order.findIndex((s) => matches(s, /** @type {AccountSelector} */ (a.selector))) : -1;
          return i < 0 ? choice.order.length : i;
        };
        // Listed by credential, so the sort keeps that among the unordered.
        const ordered = listed.toSorted((a, b) => rank(a) - rank(b));
        // What omp follows: none of it while the overlay is withheld.
        const next = choice.mode === 'fallback' && active() ? ordered.find((a) => a.routable && a.state === null) : undefined;
        return {
          id,
          name: providerNames.get(id) ?? id,
          mode: choice.mode,
          accounts: ordered.map((account) => {
            const { provider, identity, selector, ...shown } = account;
            return { ...shown, nickname: names[account.key] ?? null, next: account === next };
          }),
        };
      }),
    };
  }

  /**
   * Reads the accounts again, so an account signed in since takes its place in an order, and the
   * orders are tried on omp; `recheck` tries them even if nothing Cockpit sees changed, after omp
   * failed in a way the account order may explain. Nothing to do while no provider is on Fallback.
   * @param {boolean} [recheck]
   */
  function refresh(recheck = false) {
    return serial(async () => {
      if (!Object.values(store.get().providers).some((choice) => choice.mode === 'fallback')) return;
      if (recheck) health = { ...health, key: '' };
      await reconcile((await list()).accounts);
    });
  }

  return {
    /** Hears every change to the choices (an account signed out here among them), and to whether omp takes the overlay. @param {() => void} fn */
    subscribe(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },

    /** The accounts as the window shows them, read in turn with the changes so none reads half of one. */
    view: () => serial(view),

    refresh,

    /**
     * Sets `provider`'s mode, and its order by the accounts' keys, first first (null: the order
     * kept). Every key must be one of its accounts with an identity; those left out follow in the
     * order kept. Fallback is tried on omp before it is kept: what omp refuses is refused.
     * Balance never is, so a provider can always leave an order omp refuses.
     * @param {string} provider @param {AccountsMode} mode @param {string[] | null} keys
     */
    choose: (provider, mode, keys) =>
      serial(async () => {
        const { accounts } = await list();
        const own = accounts.filter((a) => a.provider === provider && a.selector);
        if (!own.length && mode === 'fallback') throw new AccountsRefused(404, `${provider} has no account that can be ordered`);
        /** @type {AccountSelector[]} */
        const chosen = [];
        for (const key of new Set(keys ?? [])) {
          const account = own.find((a) => a.key === key);
          if (!account) throw new AccountsRefused(404, `${provider} has no account ${key} that can be ordered`);
          chosen.push(/** @type {AccountSelector} */ (account.selector));
        }
        const kept = store.get().providers[provider]?.order ?? [];
        const order = completeOrder(keys ? [...chosen, ...kept] : kept, selectorsOf(accounts, provider), identitiesOf(accounts, provider));
        const providers = { ...store.get().providers, [provider]: { mode, order } };
        if (mode === 'fallback') {
          await ompStarts(providers).catch((err) => {
            throw new AccountsRefused(400, `omp would not start with this order: ${reason(err)}`);
          });
        }
        // Dropping policies omp took cannot make it refuse the rest: an overlay in use stays in use.
        const carried = active() !== null;
        if (mode === 'fallback' || carried) health = { ...health, passed: overlayText(providers), problem: null };
        await store.set({ ...store.get(), providers });
        if (mode === 'balance' && !carried) await checkHealth();
      }),

    /** Names the account `key` (an empty name forgets it). @param {string} key @param {string} name */
    rename: (key, name) =>
      serial(async () => {
        if (!known.has(key)) throw new AccountsRefused(404, 'no such account');
        const choices = store.get();
        const { [key]: _, ...names } = choices.names;
        const trimmed = name.trim().slice(0, MAX_NICKNAME);
        await store.set({ ...choices, names: trimmed ? { ...names, [key]: trimmed } : names });
      }),

    /**
     * Signs omp out of the account `credentialId` of `provider`, and forgets it here. omp removes
     * it even when the provider's own sign-out fails: `warning` says so.
     * @param {string} provider @param {number} credentialId @returns {Promise<{ warning: string | null }>}
     */
    remove: (provider, credentialId) =>
      serial(async () => {
        const { accounts } = await list();
        const account = accounts.find((a) => a.provider === provider && a.credentialId === credentialId);
        if (!account) throw new AccountsRefused(404, `${provider} has no account ${credentialId}`);
        const result = await withRpc(ompPath, (send) => send({ type: 'logout', providerId: provider, credentialId }));
        const choices = store.get();
        const { [account.key]: _, ...names } = choices.names;
        const choice = choices.providers[provider];
        const identity = account.identity;
        const providers = choice && identity ? { ...choices.providers, [provider]: { ...choice, order: choice.order.filter((s) => !matches(s, identity)) } } : choices.providers;
        if (active()) health = { ...health, passed: overlayText(providers) };
        // A new value even when nothing of it changed: every page hears the account is gone.
        await store.set({ providers, names });
        return { warning: text(result?.signOutError) ? `Signed out here, but ${provider} did not confirm: ${result.signOutError}` : null };
      }),

    /**
     * The overlay every omp launched now takes (written to its file if it changed), or null
     * while no provider is on Fallback, or omp refuses it (`checkHealth`).
     * @returns {{ file: string, text: string } | null}
     */
    overlay() {
      const body = active();
      if (!body) return null;
      if (written !== body) {
        mkdirSync(dir, { recursive: true, mode: 0o700 });
        writeFileSync(overlayFile, body, { mode: 0o600 });
        written = body;
      }
      return { file: overlayFile, text: body };
    },
  };
}

/** @typedef {Awaited<ReturnType<typeof loadAccounts>>} Accounts */
