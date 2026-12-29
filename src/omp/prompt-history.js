/** Up and Down in the agent pane's message box step through what was sent in its conversation. */
import { isContinueDirective } from './message.js';
/** @import { Item, WaitingPrompt } from './transcript.js' */

/** @param {readonly Item[]} items @param {readonly WaitingPrompt[]} [waiting] @returns {string[]} */
export function sentPrompts(items, waiting = []) {
  /** @type {string[]} */
  const sent = [];
  /** @param {string | null} text */
  const add = (text) => {
    if (text?.trim() && text !== sent.at(-1)) sent.push(text);
  };
  for (const item of items) add(item.kind === 'user' && !item.byAgent ? item.text : item.kind === 'bash' && item.language === 'bash' ? `!${item.command}` : null);
  for (const prompt of waiting) add(isContinueDirective(prompt.text) ? null : prompt.text);
  return sent.reverse();
}

/** @param {() => string[]} entries @param {() => void} readOlder asks for what was sent before them, which `entries` lists once it is read */
export function createPromptHistory(entries, readOlder) {
  /** @type {string[]} */
  let list = [];
  let index = -1;
  let shown = '';
  return {
    /**
     * @param {'older' | 'newer'} direction
     * @param {string} draft
     * @param {number} caret
     * @returns {string | null}
     */
    step(direction, draft, caret) {
      if (draft !== shown) index = -1;
      if (direction === 'older') {
        if (index === -1) {
          if (draft !== '') return null;
          list = entries();
        } else if (draft.slice(0, caret).includes('\n')) return null;
        if (index + 2 >= list.length) {
          const now = entries();
          if (index === -1 || now[index] === list[index]) list = now;
          if (index + 2 >= list.length) readOlder();
        }
        if (index + 1 >= list.length) return null;
        index++;
      } else {
        if (index === -1 || draft.slice(caret).includes('\n')) return null;
        index--;
      }
      shown = index === -1 ? '' : list[index];
      return shown;
    },
  };
}
