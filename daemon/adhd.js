/** "I have ADHD" mode: appends the i-have-adhd rules to every session's system prompt. */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

// Mirrors the omp extension `RULES_HEADER`.
const RULES_HEADER =
  'ADHD MODE ACTIVE. The user turned it on for every conversation; the ruleset below applies to every response. "stop adhd mode" or "normal mode" turns it off for this conversation.';

/** @param {string} content */
const withoutFrontmatter = (content) => content.replace(/^---[^\S\r\n]*\r?\n[\s\S]*?\r?\n---[^\S\r\n]*(?:\r?\n|$)/, '').trim();

const ADHD_RULES = `${RULES_HEADER}\n\n${withoutFrontmatter(readFileSync(join(import.meta.dir, 'i-have-adhd', 'SKILL.md'), 'utf8'))}`;

/** @param {string} prompt @param {boolean} adhd */
export const withAdhdRules = (prompt, adhd) => (adhd ? `${prompt}\n\n${ADHD_RULES}` : prompt);
