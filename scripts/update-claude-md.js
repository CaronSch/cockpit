#!/usr/bin/env bun
/**
 * Regenerates CLAUDE.md's code-derived block (between the markers) from the source tree;
 * `--check` exits 1 if it is stale or the file is over BUDGET.
 */
import { basename, dirname, join, resolve } from 'node:path';
/** @import { WidgetDef } from '../src/widgets/registry.js' */

const ROOT = resolve(import.meta.dir, '..');
const DOC = join(ROOT, 'CLAUDE.md');
const BEGIN = '<!-- BEGIN GENERATED: scripts/update-claude-md.js — do not edit by hand -->';
const END = '<!-- END GENERATED -->';
/** CLAUDE.md's size limit in bytes: it is in every session's context. Raising it is the owner's call. */
const BUDGET = 12_500;
/** Where a gloss may end, outside any parenthesis: a colon, a semicolon, a dash or an opening parenthesis. */
const CLAUSE_END = /:\s|;\s| — | \(/g;
const CLAUSE_MIN = 10;
const GLOSS_MAX = 85;
/** Modules whose name does not say what they are for: the map adds the opening clause of their leading comment. */
const GLOSSED = new Set([
  'src/app.js',
  'src/daemon/client.js',
  'src/omp/activity.js',
  'src/omp/cold.js',
  'src/omp/defuse-mentions.js',
  'src/omp/event-log.js',
  'src/omp/follow.js',
  'src/omp/screens.js',
  'src/omp/spend.js',
  'src/omp/tool-files.js',
  'src/omp/transcript.js',
  'src/omp/visibility.js',
  'src/render/grid-renderer.js',
  'src/sessions/links.js',
  'src/state/atom.js',
  'src/ui/click-focus.js',
  'src/ui/frame.js',
  'src/ui/orbit.js',
  'src/ui/word-snap.js',
  'src/omp/message.js',
  'src/omp/items-view.js',
  'daemon/conversation.js',
  'daemon/history.js',
  'daemon/server.js',
  'daemon/ui-files.js',
  'daemon/adhd.js',
  'daemon/asides.js',
  'daemon/clock.js',
  'daemon/deliver.js',
  'daemon/guard.js',
  'daemon/hub.js',
  'daemon/model-helper.js',
  'daemon/omp-paths.js',
  'daemon/omp-session.js',
  'daemon/origins.js',
  'daemon/projects.js',
  'daemon/sleep.js',
  'daemon/state-file.js',
  'daemon/vaults.js',
  'daemon/wire.js',
]);

/** Paths (relative to the repo) of the files in `dir` matching `pattern`. @param {string} dir @param {string} pattern */
const listFiles = (dir, pattern) => [...new Bun.Glob(pattern).scanSync(join(ROOT, dir))].map((path) => `${dir}/${path}`).sort();

/**
 * First sentence of the module's leading doc comment (the first block comment before any statement
 * but an import). @param {string} source @returns {string | null}
 */
function moduleSentence(source) {
  const lines = source.split('\n');
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    if (line === '' || line.startsWith('#!') || line.startsWith('import ')) continue;
    if (!line.startsWith('/**')) return null;
    const end = lines.findIndex((l, j) => j >= i && l.includes('*/'));
    const text = lines
      .slice(i, end + 1)
      .map((l) => l.replace(/^\s*\/\*\*\s?|\s*\*\/\s*$|^\s*\*\s?/g, '').trim())
      .join(' ')
      .replace(/\s+/g, ' ')
      .trim();
    return text.match(/^.*?\.(?=\s|$)/)?.[0] ?? text;
  }
  return null;
}

/** The sentence's opening clause; past GLOSS_MAX, cut at its last comma, else at a word. @param {string} sentence */
function gloss(sentence) {
  let text = sentence.replace(/\.$/, '');
  for (const end of text.matchAll(CLAUSE_END)) {
    const clause = text.slice(0, end.index);
    if (end.index >= CLAUSE_MIN && clause.split('(').length === clause.split(')').length) {
      text = clause;
      break;
    }
  }
  if (text.length <= GLOSS_MAX) return text;
  const comma = text.lastIndexOf(', ', GLOSS_MAX);
  return comma >= CLAUSE_MIN ? text.slice(0, comma) : `${text.slice(0, text.lastIndexOf(' ', GLOSS_MAX))}…`;
}

async function generate() {
  const byDir = (/** @type {string} */ a, /** @type {string} */ b) => dirname(a).localeCompare(dirname(b)) || a.localeCompare(b);
  const sources = ['src', 'daemon'].flatMap((top) => listFiles(top, '**/*.js').sort(byDir));
  for (const path of GLOSSED) if (!sources.includes(path)) throw new Error(`GLOSSED names ${path}, which is gone`);
  /** @type {Map<string, string[]>} */
  const dirs = new Map();
  for (const path of sources) {
    const sentence = moduleSentence(await Bun.file(join(ROOT, path)).text());
    const name = basename(path, '.js');
    const entry = !sentence ? `**${name}: no module doc comment; add one**` : GLOSSED.has(path) ? `${name} (${gloss(sentence)})` : name;
    const dir = `${dirname(path)}/`;
    (dirs.get(dir) ?? dirs.set(dir, []).get(dir) ?? []).push(entry);
  }
  const modules = [...dirs].map(([dir, entries]) => `- \`${dir}\` ${entries.join(', ')}`);

  const { WIDGETS } = await import(join(ROOT, 'src/widgets/registry.js'));
  /** @type {Readonly<Record<string, WidgetDef>>} */
  const registry = WIDGETS;
  const widgets = Object.values(registry).map((w) => `\`${w.type}\` ${w.title}`);

  return [
    BEGIN,
    '',
    '### Modules (`src/` browser, `daemon/` local daemon; each file opens with what it is for)',
    '',
    ...modules,
    '',
    `Widgets (type, title): ${widgets.join(', ')}.`,
    '',
    END,
  ].join('\n');
}

const doc = await Bun.file(DOC).text();
const start = doc.indexOf(BEGIN);
const stop = doc.indexOf(END);
if (start === -1 || stop === -1 || stop < start) {
  console.error(`[update-claude-md] CLAUDE.md is missing its generated-block markers:\n  ${BEGIN}\n  ${END}`);
  process.exit(2);
}

const next = doc.slice(0, start) + (await generate()) + doc.slice(stop + END.length);
const size = Buffer.byteLength(next);
const over = size > BUDGET;
const sizeLine = `CLAUDE.md is ${(size / 1000).toFixed(1)} KB of its ${BUDGET / 1000} KB budget`;
if (over) console.error(`[update-claude-md] ${sizeLine}: cut what the code already tells; raising BUDGET is the owner's call`);
if (process.argv.includes('--check')) {
  if (next !== doc) console.error('[update-claude-md] CLAUDE.md is stale; run: bun run claude-md');
  if (!over) console.log(`[update-claude-md] ${sizeLine}`);
  if (next !== doc || over) process.exit(1);
} else if (next !== doc) {
  await Bun.write(DOC, next);
}
