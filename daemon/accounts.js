/** Accounts: each provider's accounts, balanced or in fallback order, for the Accounts window (src/ui/accounts.js). */
import { Refused } from './refused.js';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createFrameDecoder } from './frame-decoder.js';
import { loadStateFile } from './state-file.js';

const RPC_TIMEOUT_MS = 20_000;
const USAGE_TIMEOUT_MS = 30_000;
const RETRY_MS = 60_000;
const MAX_NICKNAME = 40;
/** omp's default reserve (`retry.usageReservePct`). */
const RESERVE = 0.1;
const RESERVE_PCT = RESERVE * 100;
/** How far through its five-hour window omp ranks an account behind cooler ones (rank.ts). */
const HOT = 0.85;
/** Identity fields as omp's `matchesAuthAccountSelector` compares them. */
const SELECTOR_FIELDS = /** @type {const} */ (['email', 'accountId', 'projectId', 'orgId']);

/** @typedef {{ email?: string, accountId?: string, projectId?: string, orgId?: string }} AccountSelector */
/** @typedef {'balance' | 'fallback'} AccountsMode */
/** @typedef {{ mode: AccountsMode, order: AccountSelector[] }} ProviderChoice */
/** @typedef {{ providers: Record<string, ProviderChoice>, names: Record<string, string> }} AccountsChoices */
/** @typedef {{ label: string, window: string, tier: string | null, used: number | null, resetsAt: number | null }} AccountLimit */
/** @typedef {{ kind: 'limit', until: number | null } | { kind: 'reserve' } | { kind: 'hot' } | null} AccountState */
/** @typedef {{ key: string, credentialId: number, type: 'oauth' | 'api_key', label: string, org: string | null, plan: string | null, nickname: string | null, routable: boolean, limits: AccountLimit[], state: AccountState, next: boolean }} AccountView */
/** @typedef {{ id: string, name: string, mode: AccountsMode, accounts: AccountView[] }} ProviderAccounts */
/** @typedef {{ providers: ProviderAccounts[], errors: string[] }} AccountsView */
/** @typedef {Omit<AccountView, 'nickname' | 'next'> & { provider: string, identity: AccountSelector | null, selector: AccountSelector | null }} ListedAccount */
/** @typedef {{ provider: string, account: AccountSelector, priority: number, reclaimAbovePct?: number }} OwnPolicy */
/** @import { AccountPicks } from './account-picks.js' */

/** @param {unknown} value @returns {value is string} */
const text = (value) => typeof value === 'string' && value.length > 0;
/** @param {unknown} err */
const reason = (err) => (err instanceof Error ? err.message : String(err));

/** @param {Record<string, unknown>} meta @returns {AccountSelector | null} */
function identityOf(meta) {
  /** @type {AccountSelector} */
  const identity = {};
  for (const field of SELECTOR_FIELDS) if (text(meta[field])) identity[field] = meta[field];
  return Object.keys(identity).length ? identity : null;
}

/**
 * Email (+orgId) only: omp matches policies against the stored credential, so a usage-only field (e.g. Copilot accountId)
 * would make Fallback silently ignored.
 * @param {AccountSelector | null} identity @returns {AccountSelector | null}
 */
const selectorOf = (identity) => (identity?.email ? { email: identity.email, ...(identity.orgId ? { orgId: identity.orgId } : {}) } : null);

/** @param {AccountSelector} selector @param {AccountSelector} identity */
const matches = (selector, identity) => SELECTOR_FIELDS.every((f) => selector[f] === undefined || selector[f] === identity[f]);

/** @param {string} provider @param {AccountSelector | null} selector @param {number} credentialId */
const accountKey = (provider, selector, credentialId) =>
  selector ? [provider, ...SELECTOR_FIELDS.filter((f) => selector[f]).map((f) => `${f}:${selector[f]}`)].join('|') : `${provider}|credential:${credentialId}`;

/** @param {AccountSelector} a @param {AccountSelector} b */
const sameSelector = (a, b) => SELECTOR_FIELDS.every((f) => a[f] === b[f]);

/** The selector an account key names, if the key is one `accountKey` made from a selector. @param {string} provider @param {string} key @returns {AccountSelector | null} */
export function selectorOfKey(provider, key) {
  const [head, ...fields] = key.split('|');
  if (head !== provider || !fields.length) return null;
  /** @type {Record<string, string>} */
  const selector = {};
  for (const field of fields) {
    const at = field.indexOf(':');
    const name = field.slice(0, at);
    if (at < 1 || !SELECTOR_FIELDS.some((f) => f === name)) return null;
    selector[name] = field.slice(at + 1);
  }
  const parsed = selectorOf(selector);
  return parsed && accountKey(provider, parsed, 0) === key ? parsed : null;
}

/** @param {Record<string, ProviderChoice>} providers @param {unknown[]} kept @returns {unknown[]} */
export function accountPolicies(providers, kept = []) {
  const fallback = Object.entries(providers).filter(([, choice]) => choice.mode === 'fallback' && choice.order.length);
  const ours = new Set(fallback.map(([provider]) => provider));
  return [...kept.filter((policy) => !ours.has(/** @type {any} */ (policy)?.provider)), ...fallback.flatMap(([provider, { order }]) => ownPolicies(provider, order))];
}

/** @param {string} provider @param {AccountSelector[]} order @returns {OwnPolicy[]} */
const ownPolicies = (provider, order) => order.map((account, i) => ({ provider, account, priority: (order.length - i) * 10 }));

/**
 * A conversation's policies: each picked account ahead of its provider's order, and taking the conversation back from
 * the account omp pinned it to (omp keeps a session on its account across restarts) while above `reclaimAbovePct`.
 * omp still moves a conversation off a picked account at its limit or reserve, and passes it over, without moving off
 * it, while its five-hour window is nearly used.
 * @param {Record<string, ProviderChoice>} providers the order in force, or none when omp refused it
 * @param {ReadonlyArray<readonly [string, AccountSelector]>} picked
 * @param {unknown[]} kept the user's own policies
 * @param {number} reservePct omp's `retry.usageReservePct`, which `reclaimAbovePct` must exceed
 * @returns {unknown[]}
 */
export function pickPolicies(providers, picked, kept, reservePct) {
  const reclaim = Math.floor(reservePct) + 1;
  const pickedProviders = new Set(picked.map(([provider]) => provider));
  const rest = accountPolicies(
    Object.fromEntries(Object.entries(providers).filter(([provider]) => !pickedProviders.has(provider))),
    kept.filter((policy) => !pickedProviders.has(/** @type {any} */ (policy)?.provider)),
  );
  const own = picked.flatMap(([provider, selector]) => {
    const choice = providers[provider];
    const after = choice?.mode === 'fallback' ? choice.order.filter((s) => !sameSelector(s, selector)) : [];
    const [first, ...others] = ownPolicies(provider, [selector, ...after]);
    return [reclaim <= 100 ? { ...first, reclaimAbovePct: reclaim } : first, ...others];
  });
  return [...rest, ...own];
}

/**
 * Drops selectors omp would refuse to start on (matching two identities, or one already named); unmatched ones stay.
 * @param {AccountSelector[]} order @param {AccountSelector[]} identities
 */
function unambiguous(order, identities) {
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

/** @param {AccountSelector[]} order @param {AccountSelector[]} selectors @param {AccountSelector[]} identities */
function completeOrder(order, selectors, identities) {
  const kept = unambiguous(order, identities);
  const named = new Set(kept.flatMap((selector) => identities.filter((identity) => matches(selector, identity))));
  const added = selectors.filter((selector) => {
    const hits = identities.filter((identity) => matches(selector, identity));
    return hits.length === 1 && !named.has(hits[0]);
  });
  return [...kept, ...added];
}

/** @param {AccountLimit[]} limits @returns {AccountState} */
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
  tier: text(limit?.scope?.tier) ? limit.scope.tier : text(limit?.scope?.modelId) ? limit.scope.modelId : null,
  used: Number.isFinite(limit?.amount?.usedFraction) ? limit.amount.usedFraction : limit?.status === 'exhausted' ? 1 : null,
  resetsAt: Number.isFinite(limit?.window?.resetsAt) ? limit.window.resetsAt : null,
});

/**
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
  /** @type {Error | null} */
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
    // omp prints its `XError: …` line after the source it quotes.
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

/** @param {string} ompPath @returns {Promise<{ reports: Map<string, any>, unreported: Array<{ provider: string, identity: AccountSelector }> }>} */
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

/** @param {{ file: string, dir: string, ompPath: string, agentDir: string }} options */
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
  /** Picked overlays already on disk, by file. @type {Map<string, string>} */
  const pickedWritten = new Map();
  /** @type {Set<string>} */
  let known = new Set();
  /** @type {Array<{ provider: string, identity: AccountSelector }>} */
  let unreported = [];
  let health = { key: '', passed: /** @type {string | null} */ (null), problem: /** @type {string | null} */ (null) };
  /** Only an overlay omp started with, so agents balance rather than fail while untried or refused. */
  const active = () => {
    const body = overlayText(store.get().providers);
    return body && !health.problem && body === health.passed ? body : null;
  };
  /** @type {Set<() => void>} */
  const listeners = new Set();
  const changed = () => listeners.forEach((fn) => fn());
  store.subscribe(changed);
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

  /** The user's omp config, untrusted. @returns {any} */
  function ompConfig() {
    try {
      return Bun.YAML.parse(readFileSync(join(agentDir, 'config.yml'), 'utf8'));
    } catch {
      return null;
    }
  }

  /** @returns {unknown[]} */
  function ompPolicies() {
    const policies = ompConfig()?.auth?.accountPolicies;
    return Array.isArray(policies) ? policies : [];
  }

  /** @returns {number} */
  function reservePct() {
    const pct = ompConfig()?.retry?.usageReservePct;
    return typeof pct === 'number' && Number.isFinite(pct) ? Math.max(0, Math.min(100, pct)) : RESERVE_PCT;
  }

  /** A picked account Cockpit can still name: once listed, only one it listed under that key (a new sign-in can make two match). @param {string} provider @param {string} key */
  const pickable = (provider, key) => (known.size && !known.has(key) ? null : selectorOfKey(provider, key));

  /** @param {AccountPicks} picks @returns {string | null} */
  function pickedText(picks) {
    const picked = Object.entries(picks).flatMap(([provider, key]) => {
      const selector = key === null ? null : pickable(provider, key);
      return selector ? [/** @type {const} */ ([provider, selector])] : [];
    });
    if (!picked.length) return null;
    const policies = pickPolicies(active() ? store.get().providers : {}, picked, ompPolicies(), reservePct());
    return [`# Cockpit's account order with one conversation's picks (daemon/accounts.js), over the user's omp config.`, Bun.YAML.stringify({ auth: { accountPolicies: policies } }, null, 2), ''].join('\n');
  }

  /** @param {string} text */
  async function ompStartsWith(text) {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const at = join(dir, 'candidate.yml');
    writeFileSync(at, text, { mode: 0o600 });
    await withRpc(ompPath, (send) => send({ type: 'get_state' }), at);
  }

  /** @param {Record<string, ProviderChoice>} providers */
  function overlayText(providers) {
    if (!Object.values(providers).some((c) => c.mode === 'fallback' && c.order.length)) return null;
    const policies = accountPolicies(providers, ompPolicies());
    return [`# Cockpit's account order (daemon/accounts.js), over the user's omp config.`, Bun.YAML.stringify({ auth: { accountPolicies: policies } }, null, 2), ''].join('\n');
  }

  /** @returns {Promise<{ accounts: ListedAccount[], names: Map<string, string>, errors: string[] }>} */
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
    // omp without any credential does not start its RPC.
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
    // A selector naming two accounts would make omp refuse to start.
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

  /** @param {ListedAccount[]} accounts @param {string} provider @returns {AccountSelector[]} */
  const identitiesOf = (accounts, provider) => [
    ...accounts.flatMap((a) => (a.provider === provider && a.identity ? [a.identity] : [])),
    ...unreported.flatMap((u) => (u.provider === provider ? [u.identity] : [])),
  ];
  /** @param {ListedAccount[]} accounts @param {string} provider @returns {AccountSelector[]} */
  const selectorsOf = (accounts, provider) => accounts.flatMap((a) => (a.provider === provider && a.selector ? [a.selector] : []));

  /** @returns {{ file: string, text: string } | null} */
  function overlay() {
    const body = active();
    if (!body) return null;
    if (written !== body) {
      mkdirSync(dir, { recursive: true, mode: 0o700 });
      writeFileSync(overlayFile, body, { mode: 0o600 });
      written = body;
    }
    return { file: overlayFile, text: body };
  }

  /** @param {Record<string, ProviderChoice>} providers */
  async function ompStarts(providers) {
    const candidate = overlayText(providers);
    if (candidate) await ompStartsWith(candidate);
  }

  /** @param {Record<string, ProviderChoice>} providers */
  const healthKey = (providers) => `${overlayText(providers) ?? ''}\n${[...known].sort().join('\n')}`;

  /** @type {ReturnType<typeof setTimeout> | null} */
  let retry = null;

  /** A new sign-in can make a policy ambiguous, which omp refuses. */
  async function checkHealth() {
    const providers = store.get().providers;
    const key = healthKey(providers);
    if (key === health.key) return;
    /** @type {string | null} */
    let problem = null;
    try {
      await ompStarts(providers);
    } catch (err) {
      // Blame the order only if omp starts without it; otherwise retry later.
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

  /** @param {ListedAccount[]} accounts */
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
        const ordered = listed.toSorted((a, b) => rank(a) - rank(b));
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

  /** @param {boolean} [recheck] */
  function refresh(recheck = false) {
    return serial(async () => {
      if (!Object.values(store.get().providers).some((choice) => choice.mode === 'fallback')) return;
      if (recheck) health = { ...health, key: '' };
      await reconcile((await list()).accounts);
    });
  }

  return {
    /** @param {() => void} fn */
    subscribe(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },

    view: () => serial(view),

    refresh,

    /**
     * Balance is never tried on omp, so a provider can always leave a refused order.
     * @param {string} provider @param {AccountsMode} mode @param {string[] | null} keys
     */
    choose: (provider, mode, keys) =>
      serial(async () => {
        const { accounts } = await list();
        const own = accounts.filter((a) => a.provider === provider && a.selector);
        if (!own.length && mode === 'fallback') throw new Refused(404, `${provider} has no account that can be ordered`);
        /** @type {AccountSelector[]} */
        const chosen = [];
        for (const key of new Set(keys ?? [])) {
          const account = own.find((a) => a.key === key);
          if (!account) throw new Refused(404, `${provider} has no account ${key} that can be ordered`);
          chosen.push(/** @type {AccountSelector} */ (account.selector));
        }
        const kept = store.get().providers[provider]?.order ?? [];
        const order = completeOrder(keys ? [...chosen, ...kept] : kept, selectorsOf(accounts, provider), identitiesOf(accounts, provider));
        const providers = { ...store.get().providers, [provider]: { mode, order } };
        if (mode === 'fallback') {
          await ompStarts(providers).catch((err) => {
            throw new Refused(400, `omp would not start with this order: ${reason(err)}`);
          });
        }
        // Dropping policies omp took cannot make it refuse the rest.
        const carried = active() !== null;
        if (mode === 'fallback' || carried) health = { ...health, passed: overlayText(providers), problem: null };
        await store.set({ ...store.get(), providers });
        if (mode === 'balance' && !carried) await checkHealth();
      }),

    /** @param {string} key @param {string} name */
    rename: (key, name) =>
      serial(async () => {
        if (!known.has(key)) throw new Refused(404, 'no such account');
        const choices = store.get();
        const { [key]: _, ...names } = choices.names;
        const trimmed = name.trim().slice(0, MAX_NICKNAME);
        await store.set({ ...choices, names: trimmed ? { ...names, [key]: trimmed } : names });
      }),

    /** @param {string} provider @param {number} credentialId @returns {Promise<{ warning: string | null }>} */
    remove: (provider, credentialId) =>
      serial(async () => {
        const { accounts } = await list();
        const account = accounts.find((a) => a.provider === provider && a.credentialId === credentialId);
        if (!account) throw new Refused(404, `${provider} has no account ${credentialId}`);
        const result = await withRpc(ompPath, (send) => send({ type: 'logout', providerId: provider, credentialId }));
        const choices = store.get();
        const { [account.key]: _, ...names } = choices.names;
        const choice = choices.providers[provider];
        const identity = account.identity;
        const providers = choice && identity ? { ...choices.providers, [provider]: { ...choice, order: choice.order.filter((s) => !matches(s, identity)) } } : choices.providers;
        if (active()) health = { ...health, passed: overlayText(providers) };
        // Always a new value so every page hears the account is gone.
        await store.set({ providers, names });
        return { warning: text(result?.signOutError) ? `Signed out here, but ${provider} did not confirm: ${result.signOutError}` : null };
      }),

    overlay,

    /** The overlay a conversation launches with: the account order with its picks first, or the order alone. @param {AccountPicks} picks @returns {{ file: string, text: string } | null} */
    pickOverlay(picks) {
      const body = pickedText(picks);
      if (!body) return overlay();
      const file = join(dir, `picked-${createHash('sha256').update(body).digest('hex').slice(0, 16)}.yml`);
      if (pickedWritten.get(file) !== body) {
        mkdirSync(dir, { recursive: true, mode: 0o700 });
        writeFileSync(file, body, { mode: 0o600 });
        pickedWritten.set(file, body);
      }
      return { file, text: body };
    },

    /** Refuses an account a conversation cannot prefer: unknown, unnamed by a selector, or one omp will not start with. @param {string} provider @param {string} key */
    checkPick: (provider, key) =>
      serial(async () => {
        if (!known.has(key)) await list();
        const body = known.has(key) ? pickedText({ [provider]: key }) : null;
        if (!body) throw new Refused(404, `${provider} has no account ${key} that a conversation can prefer`);
        await ompStartsWith(body).catch((err) => {
          throw new Refused(400, `omp would not start preferring this account: ${reason(err)}`);
        });
      }),
  };
}

/** @typedef {Awaited<ReturnType<typeof loadAccounts>>} Accounts */
