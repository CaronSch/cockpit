/** The page's copy of one scratchpad: every window in the page showing that pad edits this one object, so they agree as you type; it saves to the daemon after a pause and follows what other pages save. */
import { getDaemon } from '../daemon/client.js';
import { errorMessage } from '../ui/format.js';
/** @import { DaemonClient } from '../daemon/client.js' */
/** @import { Scratchpad } from '../../daemon/wire.js' */

/**
 * @typedef {'loading' | 'saved' | 'saving' | 'error' | 'conflict'} ScratchpadPhase
 * @typedef {{ text: string, phase: ScratchpadPhase, error: string | null, theirs: Scratchpad | null }} ScratchpadState
 * @typedef {{ setTimeout: typeof setTimeout, clearTimeout: typeof clearTimeout }} Timers
 */

const SAVE_DELAY_MS = 400;

/** @param {{ daemon: DaemonClient, id: string, timers?: Timers, delayMs?: number }} options */
function createScratchpadStore({ daemon, id, timers = globalThis, delayMs = SAVE_DELAY_MS }) {
  let text = '';
  /** @type {string | null} */
  let base = null;
  let dirty = false;
  /** @type {string | null} */
  let inflight = null;
  /** @type {Scratchpad | null} */
  let theirs = null;
  /** @type {string | null} */
  let error = null;
  /** @type {ReturnType<typeof setTimeout> | undefined} */
  let timer;
  /** @type {Set<() => void>} */
  const listeners = new Set();

  const notify = () => {
    for (const fn of listeners) fn();
  };

  /** @returns {ScratchpadState} */
  function state() {
    /** @type {ScratchpadPhase} */
    let phase = 'saved';
    if (theirs) phase = 'conflict';
    else if (base === null) phase = 'loading';
    else if (error && dirty) phase = 'error';
    else if (dirty || inflight !== null) phase = 'saving';
    return { text, phase, error, theirs };
  }

  function schedule() {
    timers.clearTimeout(timer);
    timer = timers.setTimeout(() => void save(), delayMs);
  }

  /** @param {{ keepalive?: boolean }} [options] */
  async function save({ keepalive = false } = {}) {
    timers.clearTimeout(timer);
    if (!dirty || inflight !== null || theirs || base === null) return;
    const sent = text;
    inflight = sent;
    notify();
    let retry = false;
    try {
      const result = await daemon.saveScratchpad(id, sent, base, { keepalive });
      error = null;
      if (result.ok) accept({ text: sent, rev: result.rev });
      else if (result.current.text === sent) accept(result.current);
      else theirs = result.current;
      retry = dirty && !theirs;
    } catch (err) {
      error = errorMessage(err);
    } finally {
      inflight = null;
      notify();
    }
    if (retry) schedule();
  }

  /** @param {Scratchpad} pad */
  function accept(pad) {
    base = pad.rev;
    if (text === pad.text) dirty = false;
  }

  /** @param {Scratchpad} pad */
  function arrive(pad) {
    if (base === null || (!dirty && inflight === null)) {
      if (pad.text !== text) {
        text = pad.text;
        dirty = false;
      }
      base = pad.rev;
    } else if (pad.text === text || pad.text === inflight) {
      accept(pad);
    } else if (pad.rev !== base) {
      theirs = pad;
    }
    notify();
  }

  async function load() {
    try {
      arrive(await daemon.scratchpad(id));
      error = null;
    } catch (err) {
      error = errorMessage(err);
    }
    notify();
    if (dirty) void save();
  }

  daemon.onScratchpad((padId, pad) => {
    if (padId === id) arrive(pad);
  });
  daemon.onStatus((status) => {
    if (status === 'open') void load();
  });
  if (daemon.status() === 'open') void load();
  globalThis.addEventListener?.('pagehide', () => void save({ keepalive: true }));

  return {
    state,
    /** @param {() => void} fn */
    subscribe(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    /** @param {string} next */
    edit(next) {
      if (next === text) return;
      text = next;
      dirty = true;
      notify();
      schedule();
    },
    flush: () => save(),
    keepMine() {
      if (!theirs) return;
      base = theirs.rev;
      theirs = null;
      dirty = true;
      void save();
    },
    takeTheirs() {
      if (!theirs) return;
      text = theirs.text;
      base = theirs.rev;
      theirs = null;
      dirty = false;
      timers.clearTimeout(timer);
      notify();
    },
  };
}

/** @typedef {ReturnType<typeof createScratchpadStore>} ScratchpadStore */

/** @type {Map<string, ScratchpadStore>} */
const stores = new Map();

/** @param {string} id */
export function getScratchpad(id) {
  let store = stores.get(id);
  if (!store) stores.set(id, (store = createScratchpadStore({ daemon: getDaemon(), id })));
  return store;
}
