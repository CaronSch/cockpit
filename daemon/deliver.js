/** Sends a message to a conversation from outside its agent window, waking its session from its journal if asleep. */
import { Refused } from './refused.js';
import { homedir } from 'node:os';
/** @import { ConversationTarget } from './wire.js' */
/** @import { Hub } from './hub.js' */

/** Kept apart from other refusals: schedule.js and telegram.js act on it. */
export class DeliveryRefused extends Refused {}

/** @param {import('./wire.js').SessionMeta | null | undefined} meta */
const awake = (meta) => meta?.status === 'starting' || meta?.status === 'ready';

/** @param {{ hub: Hub, isArchived: (file: string) => boolean }} options */
export function createDelivery({ hub, isArchived }) {
  /** @param {string} id @returns {Promise<void>} */
  const untilReady = (id) =>
    new Promise((resolve, reject) => {
      let off = () => {};
      const check = () => {
        const meta = hub.get(id)?.meta();
        if (meta?.status === 'starting') return;
        off();
        if (meta?.status === 'ready') resolve();
        else reject(new DeliveryRefused(409, `the agent did not start: ${meta?.error ?? 'it exited'}`));
      };
      off = hub.subscribe((event) => {
        if (event.session === id && event.kind === 'session') check();
      });
      check();
    });

  /** Atomic check-and-create via `hub.wake` so concurrent deliveries never start two sessions on one journal. @param {ConversationTarget} target @returns {Promise<string>} */
  async function holder(target) {
    const own = target.session ? hub.get(target.session)?.meta() : null;
    // Unless it moved onto another journal.
    if (own && awake(own) && (!target.sessionFile || own.sessionFile === target.sessionFile)) return own.id;
    const file = target.sessionFile;
    if (!file) throw new DeliveryRefused(404, 'the conversation is gone: nothing was said in it, or its journal was moved');
    const writing = hub.writing(file);
    if (writing) return writing.id;
    if (!(await Bun.file(file).exists())) throw new DeliveryRefused(404, 'the conversation is gone: nothing was said in it, or its journal was moved');
    if (isArchived(file)) throw new DeliveryRefused(409, 'the conversation is archived: restore it to carry it on');
    const dir = await Bun.file(target.cwd).stat().catch(() => null);
    return hub.wake({ cwd: dir?.isDirectory() ? target.cwd : homedir(), resume: file }).session.id;
  }

  return {
    /**
     * Sends `message` to `target`'s conversation, waking it if need be: the session that took it.
     * @param {ConversationTarget} target @param {string} message @param {string | { from?: string, envelopeId?: string, raw?: boolean, mode?: string | null }} [fromOrOpts] @returns {Promise<string>}
     */
    async deliver(target, message, fromOrOpts = 'delivery') {
      const opts = typeof fromOrOpts === 'string' ? { from: fromOrOpts } : fromOrOpts;
      const id = await holder(target);
      await untilReady(id);
      const session = hub.get(id);
      if (!session) throw new DeliveryRefused(409, 'the agent exited before it took the message');
      const res = await session.prompt(message, 'followUp', opts);
      if (!res.ok) throw new DeliveryRefused(409, `the agent did not take the message: ${res.error}`);
      return id;
    },
  };
}

/** @typedef {ReturnType<typeof createDelivery>} Delivery */
