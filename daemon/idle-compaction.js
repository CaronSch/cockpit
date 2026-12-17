/**
 * Idle compaction, as Claude Code does it: a long conversation left idle is compacted shortly before its one-hour prompt cache
 * expires, so coming back later sends a summary instead of the whole conversation at full price.
 * omp has the same logic only in its terminal UI, not RPC mode, so the daemon sends omp's `compact` itself.
 */
/** @import { SessionEvent } from './wire.js' */

export const IDLE_COMPACT_MIN_TOKENS = 200_000;
export const IDLE_COMPACT_TOKENS_FLOOR = 100_000;
/** 90% of a one-hour cache entry's life. */
export const IDLE_COMPACT_AFTER_MS = 0.9 * 60 * 60_000;
/** Later than this (machine slept), the cache entry has likely expired, so compacting would read it cold. */
const IDLE_COMPACT_LATE_MS = 60_000;

export const IDLE_COMPACT = Object.freeze({ type: 'compact' });

/** Frames after which the next request no longer reads the cached prefix. */
const PREFIX_CHANGING_FRAMES = new Set(['model_changed', 'thinking_level_changed', 'auto_compaction_start']);
/** Successful responses after which the next request no longer reads the cached prefix. */
const PREFIX_CHANGING_COMMANDS = new Set(['set_model', 'cycle_model', 'set_thinking_level', 'cycle_thinking_level', 'compact', 'branch', 'new_session', 'switch_session']);

/** @typedef {{ requestAt: number | null, dueAt: number | null }} IdleCompaction */

/** @typedef {{ afterMs: number, minTokens: number }} IdleCompactionOptions */

/** @returns {IdleCompaction} */
export const createIdleCompaction = () => ({ requestAt: null, dueAt: null });

/** @param {IdleCompaction} state @param {SessionEvent} event @param {IdleCompactionOptions} options */
export function followIdleCompaction(state, event, { afterMs, minTokens }) {
  if (event.kind !== 'frame') return;
  const { frame } = event;
  if (frame.type === 'message_start' && frame.message?.role === 'assistant') {
    state.requestAt = event.at;
  } else if (frame.type === 'message_end' && frame.message?.role === 'assistant') {
    const usage = frame.message.usage;
    const tokens = (usage?.input ?? 0) + (usage?.output ?? 0) + (usage?.cacheRead ?? 0) + (usage?.cacheWrite ?? 0);
    const oneHour = (usage?.cttl?.ephemeral1h ?? 0) > 0;
    state.dueAt = oneHour && tokens >= minTokens ? (state.requestAt ?? event.at) + afterMs : null;
    state.requestAt = null;
  } else if (frame.type === 'response' ? frame.success === true && PREFIX_CHANGING_COMMANDS.has(frame.command) : PREFIX_CHANGING_FRAMES.has(frame.type)) {
    state.dueAt = null;
  }
}

/**
 * `waiting` keeps the session awake; `null` also once it lapsed.
 * @param {IdleCompaction} state @param {number} now @returns {'due' | 'waiting' | null}
 */
export function idleCompactionNow({ dueAt }, now) {
  if (dueAt === null || now - dueAt > IDLE_COMPACT_LATE_MS) return null;
  return now < dueAt ? 'waiting' : 'due';
}
