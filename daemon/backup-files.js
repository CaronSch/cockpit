/**
 * The files a backup can carry, in either direction. A name in the backup is relative to one
 * of four known roots, never a path chosen by the sender. The same rules prune the walk and
 * admit restored files. In particular there is no fallback for a new file beside the daemon's
 * token or omp's databases, and Claude projects contribute only their memory directories, as
 * Cockpit's memory only its projects' folders (not a cleanup's or an import's copies beside them).
 */
import { createReadStream } from 'node:fs';
import { lstat, readdir } from 'node:fs/promises';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import { Writable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { createGunzip } from 'node:zlib';
import { ASSET_NAME, PAD_ID } from '../src/scratchpad/blocks.js';
import { OMP_ID } from './unread.js';

/** @typedef {{ state: string, agent: string, sessions: string, claude: string, home: string }} BackupRoots */
/** @typedef {{ path: string, group: string, file: string, size: number, mtime: number, mode: number }} BackupFile */

export class BackupRefused extends Error {
  status = 400;
}

export const GROUPS = [
  { id: 'memories', label: 'Memories', detail: 'Cockpit’s memory of each project, every Claude project’s memory folder, and omp’s memories, lessons and learned skills. Learned skills can run code.' },
  { id: 'sessions', label: 'Conversations', detail: 'Active omp and ACP journals, subagents and their files, including tool output.' },
  { id: 'archive', label: 'Archived conversations', detail: 'Cockpit, ACP and omp archives, including compressed journals and their files.' },
  { id: 'blobs', label: 'Shared conversation files', detail: 'All omp blobs, including images and compaction pages. Shared by active and archived conversations.' },
  { id: 'notes', label: 'Notes', detail: 'Scratchpads and the images and files in them.' },
  { id: 'attachments', label: 'Attachments', detail: 'Files dropped or pasted into agent messages.' },
  { id: 'workspaces', label: 'Workspaces', detail: 'Window layouts, their settings and where conversations started.' },
  { id: 'settings', label: 'Cockpit settings', detail: 'Daemon preferences, connector choices, account order and nicknames, dismissed risk notices, and your improvement catalog and answers to its hints.' },
  { id: 'agent', label: 'Agent setup', detail: 'omp and Claude settings, custom ACP harness profiles, instructions, skills, commands, agents and extensions. May contain secrets or run code.' },
  { id: 'metadata', label: 'Conversation details', detail: 'Pins, unread marks, forks, recaps, plans, comments, side questions, reviews, problems and stats.' },
  { id: 'automation', label: 'Automation', detail: 'Scheduled prompts and past runs, and Bugbot watches. These can send messages to agents.' },
  { id: 'browser', label: 'This browser', detail: 'Unsent drafts and preferences from this browser profile.' },
];

const ROOTS = /** @type {const} */ (['state', 'agent', 'sessions', 'claude']);
const STATE = new Map([
  ['workspaces.json', 'workspaces'], ['origins.json', 'workspaces'],
  ['settings.json', 'settings'], ['connectors.json', 'settings'], ['accounts.json', 'settings'], ['risks-seen.json', 'settings'], ['improvements.json', 'settings'],
  ['harnesses.json', 'agent'],
  ['pins.json', 'metadata'], ['unread.json', 'metadata'], ['forks.json', 'metadata'],
  ['recaps.json', 'metadata'], ['problems.json', 'metadata'], ['stats.json', 'metadata'],
  ['schedule.json', 'automation'], ['bugbot.json', 'automation'],
]);
const PER_CONVERSATION = new Set(['annotations', 'asides', 'decisions', 'plans']);
const AGENT_CONFIG = new Set([
  'AGENTS.md', 'RULES.md', 'SYSTEM.md', 'SYSTEM_TEMPLATE.md', 'APPEND_SYSTEM.md', 'TITLE_SYSTEM.md', 'PERSONALITY.md',
  'config.yml', 'config.yaml', 'settings.json', 'mcp.json', '.mcp.json', 'models.yml', 'models.yaml', 'models.json',
  'keybindings.yml', 'keybindings.yaml', 'keybindings.json', 'lsp.json', 'lsp.yml', 'lsp.yaml',
]);
const CLAUDE_CONFIG = new Set(['CLAUDE.md', 'CLAUDE.local.md', 'settings.json', 'settings.local.json', 'keybindings.json', 'mcp.json', '.mcp.json']);
const CUSTOM = new Set(['skills', 'agents', 'commands', 'extensions', 'rules', 'hooks', 'prompts']);
const OMP_CUSTOM = new Set(['themes', 'instructions', 'tools', 'modules']);
const JOURNAL = /\.jsonl(?:\.gz)?$/;
// What omp writes beside a journal (session/artifacts.ts, task/executor.ts): subagent journals and
// answers, and tool output as `<n>.<tool>.log` or `<n>.log`.
const ARTIFACT = /(?:\.jsonl|\.md|^\d+(?:\.[\w-]+)?\.log)(?:\.gz)?$/;
const SESSION_DATA = new Set(['local', 'blobs', 'btw-history', 'url-search']);
// omp keeps a bare hash for reads, sometimes also a copy with a display extension (gc-cli.ts).
const BLOB = /^[a-f0-9]{64}(?:\.[A-Za-z0-9][A-Za-z0-9._-]{0,31})?$/;

/** Reject traversal, separators, control characters and malformed UTF-8.
 * @param {string} name */
function portable(name) {
  return !!name && name !== '.' && name !== '..' && !/[\\:\x00-\x1f\x7f\uD800-\uDFFF]/u.test(name);
}

/** Even a user-maintained tree can have a checkout, runtime state or credentials in it.
 * @param {string} name */
function excluded(name) {
  // Names such as auth.md and tokens.md are valid memory topics and notes, not sign-in stores.
  if (name.endsWith('.md')) return false;
  return /^(?:\.git|\.hg|\.svn|\.project-move|\.DS_Store|node_modules|vendor|\.?venv|__pycache__|\.?cache|\.?tmp|logs|\.ssh|\.aws|\.gnupg|\.netrc|\.npmrc|\.pypirc|package-lock\.json|pnpm-lock\.yaml)$/i.test(name) ||
    /^\.?(?:env|secrets?|credentials?|auth|oauth|tokens?|api[-_]?keys?|private[-_]?keys?|id_(?:rsa|ed25519|ecdsa|dsa))(?:\.|$)/i.test(name) ||
    /(?:~|\.(?:lockb?|tmp|swp|bak|pyc|key|pem|p12|pfx|jks|db|sqlite3?)(?:[.-].*)?)$/i.test(name);
}

/** A directory is admitted only to reach files in a group, never as an archive entry itself.
 * @param {string[]} parts @param {boolean} directory */
function groupOf(parts, directory) {
  const [root, folder, name, child] = parts;
  const depth = parts.length;
  const archive = (root === 'agent' || root === 'state') && folder === 'archive';
  const acpSessions = root === 'state' && (folder === 'agy' || folder === 'acp');
  if (root === 'sessions' || archive || acpSessions) {
    if ((archive || acpSessions) && depth === 2) return directory ? (archive ? 'archive' : 'sessions') : undefined;
    if (archive && name !== 'sessions' && !(root === 'state' && (name === 'agy' || name === 'acp'))) return;
    if (acpSessions && name !== 'sessions') return;
    const group = archive ? 'archive' : 'sessions';
    // [<project>, <journal>.jsonl[.gz]] or [<project>, <journal>, …]: what omp or ACP keeps of a conversation.
    const tree = parts.slice(archive || acpSessions ? 3 : 1);
    // omp reads `.mcp.json`, `.omp/` and the like in a directory as its project's configuration.
    if (tree.some(part => part.startsWith('.'))) return;
    if (tree.length < 2) return directory ? group : undefined;
    if (tree.length === 2) return directory || JOURNAL.test(tree[1]) ? group : undefined;
    // Below the journal: its subagents' folders, journals and answers, tool output, and omp's
    // folders of files (agents' local:// files, edit blobs, side questions, fetched pages).
    if (directory || tree.slice(2, -1).some(part => SESSION_DATA.has(part)) || ARTIFACT.test(tree[tree.length - 1])) return group;
    return;
  }
  if (root === 'agent' && folder === 'blobs') {
    if (directory ? depth === 2 : depth === 3 && BLOB.test(name)) return 'blobs';
    return;
  }
  if (/\.log(?:\.gz)?$/i.test(parts[depth - 1])) return;
  if (root === 'state') {
    if (depth === 2 && !directory) return STATE.get(folder);
    if (PER_CONVERSATION.has(folder) || folder === 'workspaces') {
      if (directory ? depth === 2 : depth === 3 && name.endsWith('.json') && (folder === 'workspaces' || OMP_ID.test(name.slice(0, -5)))) {
        return folder === 'workspaces' ? 'workspaces' : 'metadata';
      }
    } else if (folder === 'scratchpads') {
      if (depth === 2 || (depth === 3 && !directory && name.endsWith('.md') && PAD_ID.test(name.slice(0, -3)))) return 'notes';
      if (name.endsWith('.assets') && PAD_ID.test(name.slice(0, -7)) && (directory ? depth === 3 : depth === 4 && ASSET_NAME.test(child))) return 'notes';
    } else if (folder === 'attachments') {
      if (depth === 2 || (/^\d{4}-\d{2}-\d{2}$/.test(name) && (directory ? depth === 3 : depth === 4 && ASSET_NAME.test(child)))) return 'attachments';
    } else if (folder === 'memory') {
      // A project's folder is named by its key (letters, digits and `-`, as Claude Code's).
      if (depth === 2 ? directory : /^[A-Za-z0-9-]+$/.test(name) && (directory || depth > 3)) return 'memories';
    }
    return;
  }
  if (root !== 'agent' && root !== 'claude') return;
  if (depth === 2 && !directory) return (root === 'agent' ? AGENT_CONFIG : CLAUDE_CONFIG).has(folder) ? 'agent' : undefined;
  if (root === 'claude' && folder === 'projects') {
    if (depth < 4 ? directory : child === 'memory' && (directory || depth > 4)) return 'memories';
    return;
  }
  if (root === 'agent' && (folder === 'memories' || folder === 'managed-skills')) return 'memories';
  if (CUSTOM.has(folder) || (root === 'agent' && OMP_CUSTOM.has(folder))) return 'agent';
}

/** Resolve only a file the inventory could emit. No decoding or normalization of archive names.
 * @param {BackupRoots} roots @param {string} path */
export function destination(roots, path) {
  const parts = path.split('/');
  const root = ROOTS.find((id) => id === parts[0]);
  const group = root && parts.length > 1 && parts.every((part) => portable(part) && !excluded(part)) && groupOf(parts, false);
  if (!root || !group) throw new BackupRefused(`Unsafe or unsupported backup path: ${path}`);
  return { file: resolve(roots[root], ...parts.slice(1)), group };
}

/** Whether a backup can put files of names it chooses in `dir`, outside Agent setup: an agent
 * started there would read them as its project's instructions or configuration, MCP servers
 * included. No agent works in Cockpit's or omp's stores, so a journal naming one is refused.
 * Compared case-insensitively, as the Mac's file system does.
 * @param {BackupRoots} roots @param {string} dir */
export function holdsBackupFiles(roots, dir) {
  const folded = resolve(dir.trim()).normalize().toLowerCase();
  return ROOTS.some((root) => {
    const path = relative(resolve(roots[root]).normalize().toLowerCase(), folded);
    if (!path || path === '..' || path.startsWith('..' + sep) || isAbsolute(path)) return false;
    const group = groupOf([root, ...path.split(sep)], true);
    return !!group && group !== 'agent';
  });
}

/** @param {string} path */
export const existing = path => lstat(path).catch((/** @type {NodeJS.ErrnoException} */ e) => {
  if (e.code !== 'ENOENT') throw e;
});

/** A root can itself be nested under a link, notably sessions inside a linked agent directory.
 * @param {BackupRoots} roots @param {string} dir */
export async function blockedDirectory(roots, dir) {
  let root = dir;
  for (const base of Object.values(roots)) if (root.startsWith(base + sep)) root = base;
  let path = root;
  for (const part of ['', ...relative(root, dir).split(sep)]) {
    path = join(path, part);
    const info = await existing(path);
    if (!info?.isDirectory()) return { path, info };
    if (path === dir) break;
  }
}

/** @param {BackupRoots} roots */
export async function inventory(roots) {
  /** @type {BackupFile[]} */
  const files = [];
  /** @type {string[]} */
  const warnings = [];

  /** @param {string} dir @param {string} prefix */
  async function walk(dir, prefix) {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      const name = entry.name;
      if (excluded(name)) continue;
      const path = `${prefix}/${name}`;
      const parts = path.split('/');
      const group = groupOf(parts, entry.isDirectory()) ?? (entry.isSymbolicLink() && groupOf(parts, true));
      if (!group) continue;
      if (!portable(name)) {
        warnings.push(`Skipped a non-portable name: ${path}`);
        continue;
      }
      const file = resolve(dir, name);
      const info = await lstat(file);
      if (info.isSymbolicLink()) warnings.push(`Skipped symbolic link: ${path}`);
      else if (entry.isDirectory() && info.isDirectory()) await walk(file, path);
      else if (entry.isFile() && info.isFile()) files.push({ path, group, file, size: info.size, mtime: info.mtimeMs, mode: info.mode & 0o777 });
      else warnings.push(`Skipped a special or changed file: ${path}`);
    }
  }

  // Missing roots are normal on a fresh installation.
  for (const root of ROOTS) {
    const dir = resolve(roots[root]);
    const blocked = await blockedDirectory(roots, dir);
    if (!blocked) await walk(dir, root);
    else if (blocked.info) warnings.push(`Skipped ${root}: ${blocked.path} is ${blocked.info.isSymbolicLink() ? 'a symbolic link' : 'not a directory'}.`);
  }
  return { files, warnings };
}

/**
 * Scan the copied journals, not the originals. As in omp gc, even a torn JSON line may own a
 * blob. Match bytes in bounded chunks, retaining just a reference and its left word boundary;
 * defer a match at the very end of a chunk until its right boundary is known.
 * @param {BackupFile[]} files @returns {Promise<string[]>}
 */
export async function checkBlobs(files) {
  const available = new Set();
  for (const { path, group } of files) if (group === 'blobs') available.add(path.slice('agent/blobs/'.length));
  const warnings = [];
  for (const { file, group, path } of files) {
    if ((group !== 'sessions' && group !== 'archive') || !JOURNAL.test(path)) continue;
    const missing = new Set();
    let tail = '';
    const length = 'blob:sha256:'.length + 64;
    /** @param {string} chunk */
    function scan(chunk) {
      const text = tail + chunk;
      for (const match of text.matchAll(/\bblob:sha256:([a-f0-9]{64})(?=\W)/gi)) {
        if (match.index + length < tail.length) continue;
        const hash = match[1].toLowerCase();
        if (!available.has(hash)) missing.add(hash);
      }
      tail = text.slice(-length - 1);
    }
    const input = createReadStream(file);
    const sink = new Writable({ write(bytes, _, done) { scan(bytes.toString('latin1')); done(); } });
    if (path.endsWith('.gz')) await pipeline(input, createGunzip(), sink);
    else await pipeline(input, sink);
    scan('\n');
    if (missing.size) warnings.push(`${path}: missing ${missing.size} shared file(s) (blob:sha256:${missing.values().next().value}${missing.size > 1 ? ', …' : ''}).`);
  }
  return warnings;
}
