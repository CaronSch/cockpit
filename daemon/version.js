/**
 * Cockpit's release number, from the checkout itself. The package version belongs to BASE; each
 * pull request since then advances it once. No tags to fetch, nor a package.json change that
 * would stop the workbench's own Update. Keep the rules fixed for this stretch of history.
 *
 * A merge or squash is one first-parent commit. A rebase loses that boundary: group adjacent
 * commits carrying the same (#number), otherwise count each separately. Measure breadth in
 * runtime paths, so git need only read commit and tree objects, never diff the files' contents.
 */
import pkg from '../package.json' with { type: 'json' };

const BASE = '8bfcf3a90da4a912e3696d4362635b1b53eff4ce';
const RUNTIME = ['daemon', 'src', 'styles', 'app', 'index.html', 'phone.html', 'install.sh'];
const LARGE_CHANGE = 10;

/**
 * @param {string} root the checkout the daemon runs from
 * @param {string} [base] full commit id at the package version
 */
export async function cockpitVersion(root, base = BASE) {
  // --sparse keeps even a docs-only PR; --full-history keeps the actual parents. NUL separates
  // parents, message and paths (git quotes line breaks in names). Bound the work at startup;
  // with no git, or without the complete history, show the package version, never a partial count.
  let history;
  try {
    const proc = Bun.spawn([
      'git', '--no-replace-objects', 'log', '--first-parent', '--reverse', '--full-history', '--sparse',
      '--format=%x00%P%x00%B%x00', '--no-show-signature', '--no-notes', '--no-color', '--name-only',
      '--no-renames', `${base}..HEAD`, '--', ...RUNTIME,
    ], {
      cwd: root, env: { ...process.env, GIT_NO_LAZY_FETCH: '1' }, stdout: 'pipe', stderr: 'ignore',
      timeout: 2000, maxBuffer: 16 * 1024 * 1024,
    });
    history = await new Response(proc.stdout).text();
    if (await proc.exited !== 0) return pkg.version;
  } catch {
    return pkg.version;
  }
  if (!history.startsWith(`\0${base}`)) return pkg.version;

  let [major, minor, patch] = pkg.version.split('.').map(Number);
  /** @type {{ number?: string, breaking: boolean, feature: boolean, paths: Set<string> } | undefined} */
  let pr;
  function release() {
    if (!pr) return;
    if (pr.breaking) {
      major++;
      minor = patch = 0;
    } else if (pr.feature || pr.paths.size >= LARGE_CHANGE) {
      minor++;
      patch = 0;
    } else patch++;
  }

  for (const [, message, paths] of history.matchAll(/\0[^\0]*\0([^\0]*)\0([^\0]*)/g)) {
    // GitHub's merge subject names the branch; the PR title follows it. A squash leads with it.
    const merge = /^Merge pull request #(\d+)\b.*\s*/.exec(message);
    const title = message.slice(merge?.[0].length ?? 0).split('\n', 1)[0];
    const number = merge?.[1] ?? /\(#(\d+)\)$/.exec(title)?.[1];
    if (!pr || !number || pr.number !== number) {
      release();
      pr = { number, breaking: false, feature: false, paths: new Set() };
    }
    pr.breaking ||= /^\w+(?:\([^()]+\))?!: /.test(title) || /^BREAKING[ -]CHANGE: /m.test(message);
    pr.feature ||= /^feat(?:\([^()]+\))?: /.test(title);
    for (const path of paths.split('\n')) if (path) pr.paths.add(path);
  }
  release();
  return `${major}.${minor}.${patch}`;
}
