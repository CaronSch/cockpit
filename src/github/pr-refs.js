/** Pull requests named in text the workbench shows (an agent's reply, a pull request's description). */

export const REPO = /^[A-Za-z0-9][A-Za-z0-9-]*\/(?!\.\.?$)[\w.-]+$/;
const PULL_URL = /^https:\/\/github\.com\/([A-Za-z0-9][A-Za-z0-9-]*\/(?!\.\.?\/)[\w.-]+)\/pull\/(\d+)(?:[/?#].*)?$/;
const SHORT_REF = /(^|[\s([{])((?:[A-Za-z0-9][A-Za-z0-9-]*\/[\w.-]+)?)#(\d+)(?![\w-])/g;

/** @param {string} href @returns {{ repo: string, number: number } | null} */
export function pullOfUrl(href) {
  const match = PULL_URL.exec(href);
  return match ? { repo: match[1], number: Number(match[2]) } : null;
}

/** @import { PullHost } from '../../daemon/settings.js' */

/** The user's other Git hosts (Settings), as matchers. @type {{ name: string, match: RegExp }[]} */
let elsewhere = [];

/** @param {readonly PullHost[]} hosts */
export function setPullHosts(hosts) {
  elsewhere = hosts.map(({ name, pattern }) => ({
    name,
    match: new RegExp(`^${pattern.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace('\\{n\\}', '(\\d+)')}(?:[&/?#].*)?$`),
  }));
}

/** A pull request on one of the user's other hosts. @param {string} href @returns {{ host: string, number: number } | null} */
export function elsewherePull(href) {
  for (const { name, match } of elsewhere) {
    const found = match.exec(href);
    if (found) return { host: name, number: Number(found[1]) };
  }
  return null;
}

/** @typedef {{ text: string } | { text: string, number: number, repo: string | null }} TextRun */

/** @param {string} text @returns {TextRun[]} */
export function splitRefs(text) {
  /** @type {TextRun[]} */
  const parts = [];
  let at = 0;
  for (const match of text.matchAll(SHORT_REF)) {
    const repo = match[2] || null;
    if (repo && !REPO.test(repo)) continue;
    const start = match.index + match[1].length;
    if (start > at) parts.push({ text: text.slice(at, start) });
    const ref = `${match[2]}#${match[3]}`;
    parts.push({ text: ref, number: Number(match[3]), repo });
    at = start + ref.length;
  }
  if (at < text.length || !parts.length) parts.push({ text: text.slice(at) });
  return parts;
}
