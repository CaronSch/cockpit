/** Text Cockpit did not write, made safe to hand omp. */

const JOINER = '\u2060';

const MENTION_START = /(^|[\s([{<"'`])@/g;

/** @param {string} text */
export const defuseMentions = (text) => text.replace(MENTION_START, `$1${JOINER}@`);

/** @param {string} text */
export const restoreMentions = (text) => text.replaceAll(JOINER, '');
