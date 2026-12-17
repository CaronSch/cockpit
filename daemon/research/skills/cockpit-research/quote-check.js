/**
 * The quote check of a deep research run (`/research`): looks for each finding's quoted passage on its page, read again, so the report cites only what its sources say.
 * It reads only the public web (`refusedUrl`): a gatherer that read a hostile page may have written a URL of that page's choosing.
 */
import { readdir } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';

/**
 * omp's read tool answer (untrusted); through `eval`, an answer with no details is its text alone.
 * @typedef {{ text: string, details?: any, hasError?: boolean } | string} ReadResult
 */
/** @typedef {(path: string) => Promise<ReadResult>} Read */
/** @typedef {{ file: string, claim: string, url: string, quotes: string[] }} Finding */
/** @typedef {{ spaced: string, tight: string }} PageText */
/** @typedef {{ text: PageText } | { failed: string }} Page */
/** @typedef {'verbatim' | 'near' | 'not found' | 'page not fetched' | 'incomplete'} Status */
/** @typedef {{ finding: Finding, status: Status, why: string, trouble: { passage: string, nearest: string }[] }} Checked */

const RUN_WORDS = 6;
const NEAR_FROM = 0.5;
/** Shorter passages are not looked for without spaces, where a few letters match by chance. */
const MIN_WORDS = 4;
const SITES_AT_ONCE = 6;
const PART_LINES = 400;
/** `near` is citable once its agent has read it. */
const CITABLE = new Set(['verbatim', 'near']);
/** @type {readonly Status[]} */
const STATUSES = ['verbatim', 'near', 'not found', 'page not fetched', 'incomplete'];

/**
 * Lower case, letters and digits only, without accents, link targets, footnote marks or PDF page marks.
 * @param {string} text
 */
export function normalize(text) {
  return text
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/\]\([^)\s]*(?:\s+"[^"]*")?\)/g, '] ')
    .replace(/[\u00b9\u00b2\u00b3\u2070-\u2079]+/g, '')
    .normalize('NFKD')
    .toLowerCase()
    .replace(/[\u0300-\u036f'’‘`"“”*_]/g, '')
    .replace(/(?<!\d)\.|\.(?!\d)/g, ' ')
    .replace(/[^\p{L}\p{N}%$.]+/gu, ' ')
    .trim();
}

/** @param {string} text @returns {PageText} */
export function pageText(text) {
  const spaced = normalize(text);
  return { spaced: ` ${spaced} `, tight: spaced.replaceAll(' ', '') };
}

/**
 * Share of `passage` on the page, 0 to 1; the tight form catches words split by line breaks or PDFs.
 * @param {string} passage @param {PageText} page
 */
export function matchPassage(passage, page) {
  const parts = passage.split(/\.{3}|…/).map(normalize).filter(Boolean);
  if (!parts.length) return 0;
  return Math.min(
    ...parts.map((part) => {
      const words = part.split(' ');
      if (page.spaced.includes(` ${part} `) || (words.length >= MIN_WORDS && page.tight.includes(words.join('')))) return 1;
      if (words.length < RUN_WORDS) return 0;
      const runs = words.length - RUN_WORDS + 1;
      let found = 0;
      for (let i = 0; i < runs; i++) if (page.spaced.includes(` ${words.slice(i, i + RUN_WORDS).join(' ')} `)) found++;
      return found / runs;
    }),
  );
}

/**
 * A Quote line against the page; if not found whole, each double-quoted stretch is looked for alone.
 * @param {string} line @param {PageText} page @returns {{ score: number, missing: string[] }}
 */
export function matchQuote(line, page) {
  if (matchPassage(line, page) === 1) return { score: 1, missing: [] };
  const stretches = line.split(/["“”]/).map((s) => s.trim()).filter((s) => normalize(s).split(' ').length >= MIN_WORDS);
  const passages = stretches.length ? stretches : [line];
  const scores = passages.map((passage) => matchPassage(passage, page));
  return { score: Math.min(...scores), missing: passages.filter((_, i) => scores[i] < 1) };
}

/**
 * The page's text around the longest run of `passage` it holds ('' when none).
 * @param {string} passage @param {PageText} page
 */
export function nearestText(passage, page) {
  const words = normalize(passage).split(' ');
  for (const length of [8, 6, 4, 3]) {
    for (let i = 0; i + length <= words.length; i++) {
      const at = page.spaced.indexOf(` ${words.slice(i, i + length).join(' ')} `);
      if (at < 0) continue;
      const before = words.slice(0, i).join(' ').length + 40;
      return page.spaced.slice(Math.max(0, at - before), at + words.join(' ').length + 120).trim();
    }
  }
  return '';
}

/** @param {string} line */
function urlOf(line) {
  const url = /https?:\/\/\S+/.exec(line)?.[0].replace(/[.,;>]+$/, '') ?? '';
  return url.endsWith(')') && !url.includes('(') ? url.slice(0, -1) : url;
}

const LOCAL_NAME = /(?:^|\.)(?:localhost|local|internal|localdomain|lan|home\.arpa)$/;

/**
 * Why the check will not read `url`, or null. Notes URLs may be chosen by a hostile page, so only the public web is read:
 * http(s) on default ports, dotted non-local host names, no IPs, no credentials. DNS and redirects stay unchecked.
 * @param {string} url @returns {string | null}
 */
export function refusedUrl(url) {
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    return 'not a URL';
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return `not http or https (${parsed.protocol})`;
  if (parsed.username || parsed.password) return 'the URL carries a user name or password';
  const host = parsed.hostname.toLowerCase().replace(/\.$/, '');
  if (host.startsWith('[') || host.includes(':') || /^[\d.]+$/.test(host)) return 'the host is an IP address';
  if (LOCAL_NAME.test(host)) return 'the host is a local name';
  if (!host.includes('.')) return 'the host has no dot, so it is not a public name';
  if (parsed.port) return `a port is named (${parsed.port})`;
  return null;
}

/**
 * Findings of a notes file, before its Conflicts / Not found sections.
 * @param {string} text @param {string} file @returns {Finding[]}
 */
export function parseNotes(text, file) {
  const findings = text.split(/^##\s+(?:conflicts|not found)\b.*$/im)[0];
  return findings
    .split(/^###\s+/m)
    .slice(1)
    .map((block) => {
      const [claim = '', ...lines] = block.split('\n');
      /** @param {string} name */
      const field = (name) => [...lines.join('\n').matchAll(new RegExp(`^\\s*[-*]\\s*\\**${name}\\**[^:\\n]*:\\**\\s*(.*)$`, 'gim'))].map((m) => m[1].trim());
      return { file, claim: claim.trim(), url: urlOf(field('URL')[0] ?? ''), quotes: field('Quote').filter(Boolean) };
    });
}

/** @param {Finding} finding @param {Page | undefined} page @returns {Checked} */
export function check(finding, page) {
  if (!finding.url || !finding.quotes.length || !page) return { finding, status: 'incomplete', why: finding.url ? 'no Quote line' : 'no URL line', trouble: [] };
  if ('failed' in page) return { finding, status: 'page not fetched', why: page.failed, trouble: [] };
  const matches = finding.quotes.map((quote) => matchQuote(quote, page.text));
  const least = Math.min(...matches.map((m) => m.score));
  const trouble = matches.flatMap((m) => m.missing).map((passage) => ({ passage, nearest: nearestText(passage, page.text) }));
  return { finding, status: least === 1 ? 'verbatim' : least >= NEAR_FROM ? 'near' : 'not found', why: '', trouble };
}

/** @param {string} url */
export function urlKey(url) {
  const plain = url.replace(/#.*$/, '');
  try {
    return decodeURI(plain).replace(/\/$/, '');
  } catch {
    return plain.replace(/\/$/, '');
  }
}

/** @param {string} report */
export const linksOf = (report) => [...new Set([...report.matchAll(/\]\((https?:\/\/[^\s()]+(?:\([^\s()]*\)[^\s()]*)*)\)/g)].map((m) => m[1]))];

/** @param {unknown} err */
const messageOf = (err) => (err instanceof Error ? err.message : String(err));

/** omp read `details.method` values meaning no page (`raw-html` is typically a bot check). */
const UNREAD = new Set(['failed', 'blocked', 'no-content', 'image-invalid', 'image-too-large', 'raw-html']);

/** @param {ReadResult} answer @returns {Exclude<ReadResult, string>} */
const asResult = (answer) => (typeof answer === 'string' ? { text: answer } : answer);

/**
 * The page at `url`, whole: omp truncates long pages and keeps the rest as an artifact, read here part by part.
 * @param {Read} read @param {string} url @returns {Promise<{ text: string } | { failed: string }>}
 */
async function readPage(read, url) {
  try {
    const first = asResult(await read(url));
    const details = first.details ?? {};
    if (first.hasError || UNREAD.has(details.method)) {
      const notes = Array.isArray(details.notes) ? details.notes.join('; ') : '';
      return { failed: notes || (first.hasError && first.text.trim()) || `the page could not be read (${details.method ?? 'an error'})` };
    }
    const cut = details.meta?.truncation;
    let text = first.text;
    if (cut?.artifactId && cut.totalLines > 0) {
      text = '';
      for (let from = 1; from <= cut.totalLines; ) {
        const part = asResult(await read(`artifact://${cut.artifactId}:raw:${from}-${from + PART_LINES - 1}`));
        text += `${part.text}\n`;
        const next = Number(part.details?.meta?.truncation?.nextOffset);
        from = next > from ? next : from + PART_LINES;
      }
    }
    return text.trim() ? { text } : { failed: 'the page is empty' };
  } catch (err) {
    return { failed: messageOf(err) };
  }
}

/** @param {string} url */
function siteOf(url) {
  try {
    return new URL(url).host;
  } catch {
    return '';
  }
}

/**
 * A few sites at a time, one site's pages in sequence (sites asked for several at once answer partially or refuse).
 * @param {readonly string[]} urls @param {(url: string) => Promise<void>} fn
 */
async function eachSite(urls, fn) {
  const sites = [...Map.groupBy(urls, siteOf).values()];
  const worker = async () => {
    for (let site = sites.shift(); site; site = sites.shift()) for (const url of site) await fn(url);
  };
  await Promise.all(Array.from({ length: SITES_AT_ONCE }, worker));
}

/** @param {string} text @param {number} max */
const cell = (text, max) => (text.length > max ? `${text.slice(0, max - 1)}…` : text).replaceAll('|', '/').replace(/\s+/g, ' ');

/** @param {string} a @param {string} b */
const byNumber = (a, b) => (Number.parseInt(a, 10) || Infinity) - (Number.parseInt(b, 10) || Infinity) || a.localeCompare(b);

/**
 * Checks the run in `dir`, writes `sources/quote-check.md` and returns what needs the agent.
 * @param {string} dir the run's directory (`~/research/<slug>`)
 * @param {Read} read the agent's read tool: `(path) => tool.read({ path })`
 * @returns {Promise<string>}
 */
export async function quoteCheck(dir, read) {
  const root = resolve(dir.replace(/^~(?=\/|$)/, homedir()));
  const sources = join(root, 'sources');
  const files = (await readdir(sources).catch(() => [])).filter((name) => name.endsWith('.md') && name !== 'quote-check.md').sort(byNumber);
  if (!files.length) throw new Error(`no notes in ${sources}`);
  /** @type {Finding[]} */
  const findings = [];
  for (const file of files) findings.push(...parseNotes(await Bun.file(join(sources, file)).text(), file));

  const urls = [...new Set(findings.map((f) => f.url).filter(Boolean))];
  /** @type {Map<string, string>} */
  const texts = new Map();
  /** @type {Map<string, Page>} */
  const pages = new Map();
  // Non-public URLs are never read; reported as not fetched with the reason.
  for (const url of urls) {
    const why = refusedUrl(url);
    if (why) pages.set(url, { failed: `not read: ${why}` });
  }
  await eachSite(
    urls.filter((url) => !pages.has(url)),
    async (url) => {
      const page = await readPage(read, url);
      if ('text' in page) texts.set(url, page.text);
      pages.set(url, 'text' in page ? { text: pageText(page.text) } : page);
    },
  );

  // Rate-limited sites may return partial pages: re-read once, keep both readings if that finds more.
  /** @param {string} url @param {Page | undefined} page */
  const missing = (url, page) => findings.filter((f) => f.url === url).reduce((n, f) => n + check(f, page).trouble.length, 0);
  const doubtful = urls.filter((url) => texts.has(url) && missing(url, pages.get(url)) > 0);
  await eachSite(doubtful, async (url) => {
    const again = await readPage(read, url);
    if ('failed' in again) return;
    const page = { text: pageText(`${texts.get(url)}\n${again.text}`) };
    if (missing(url, page) < missing(url, pages.get(url))) pages.set(url, page);
  });

  const checked = findings.map((finding) => check(finding, pages.get(finding.url)));
  const counts = `${STATUSES.map((status) => `${checked.filter((c) => c.status === status).length} ${status}`).join(', ')}, of ${checked.length} findings on ${urls.length} pages`;
  /** @param {Checked} c */
  const title = (c) => `${c.finding.file} · ${cell(c.finding.claim, 110)}`;

  /** @type {string[]} */
  const needs = [];
  for (const [status, heading] of /** @type {const} */ ([
    ['near', 'Near: read each, and cite it only if the page has the same text'],
    ['not found', 'Not found: not citable as written'],
  ])) {
    const of = checked.filter((c) => c.status === status);
    if (!of.length) continue;
    needs.push(`## ${heading}`, '');
    for (const c of of) {
      needs.push(`### ${title(c)}`, '', c.finding.url, '');
      for (const t of c.trouble) needs.push(`- Quote: ${t.passage}`, `- Page: ${t.nearest || 'nothing like it'}`);
      needs.push('');
    }
  }
  const unread = urls.flatMap((url) => {
    const page = pages.get(url);
    return page && 'failed' in page ? [`- ${url}: ${page.failed} (${findings.filter((f) => f.url === url).length} findings)`] : [];
  });
  if (unread.length) needs.push('## Page not fetched: not citable', '', ...unread, '');
  const incomplete = checked.filter((c) => c.status === 'incomplete');
  if (incomplete.length) needs.push('## Incomplete: not citable', '', ...incomplete.map((c) => `- ${title(c)}: ${c.why}`), '');

  const report = Bun.file(join(root, 'report.md'));
  if (await report.exists()) {
    /** @type {Map<string, Status>} */
    const best = new Map();
    for (const c of checked) {
      const key = urlKey(c.finding.url);
      const known = best.get(key);
      if (!known || STATUSES.indexOf(c.status) < STATUSES.indexOf(known)) best.set(key, c.status);
    }
    const links = linksOf(await report.text());
    const unbacked = links.filter((link) => !CITABLE.has(best.get(urlKey(link)) ?? ''));
    needs.push(`## report.md: ${links.length} links, ${unbacked.length} not backed by a checked finding`, '');
    for (const link of unbacked) needs.push(`- ${link}: ${best.has(urlKey(link)) ? `its finding is "${best.get(urlKey(link))}"` : 'no finding names it'}`);
    if (unbacked.length) needs.push('');
  }

  const written = join(sources, 'quote-check.md');
  const doc = [
    '# Quote check',
    '',
    `**${counts}.**`,
    '',
    'Each finding of the notes files, with its quoted passages looked for on the page its URL names, read again. Passage and page are compared without case, punctuation, line breaks or hyphenation. The check says the words are on the page; it does not say the finding reads them fairly, or that the source is right.',
    '',
    '- **verbatim**: every passage is on the page word for word.',
    '- **near**: most of the wording is there, broken by something the comparison does not see through (a footnote mark, a damaged PDF word, words left out without an ellipsis). To be read by hand before it is cited.',
    '- **not found**: a passage is not on the page as written.',
    '- **page not fetched**: the site refused, or the URL is not the public web and was not read (the reason is given), so nothing was checked.',
    '- **incomplete**: the finding names no URL, or quotes nothing.',
    '',
  ];
  for (const file of files) {
    doc.push(`## ${file}`, '', '| Check | Finding | URL |', '|---|---|---|');
    for (const c of checked.filter((x) => x.finding.file === file)) doc.push(`| ${c.status} | ${cell(c.finding.claim, 140)} | ${c.finding.url} |`);
    doc.push('');
  }
  await Bun.write(written, `${[...doc, ...needs].join('\n').trimEnd()}\n`);
  return [`Quote check: ${counts}.`, `Written: ${written}`, '', ...needs].join('\n').trimEnd();
}
