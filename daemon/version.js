/** Cockpit's release number, derived from the checkout: each pull request since BASE advances the package version once. */
import pkg from '../package.json' with { type: 'json' };

const BASE = '8bfcf3a90da4a912e3696d4362635b1b53eff4ce';
const RUNTIME = ['daemon', 'src', 'styles', 'app', 'index.html', 'phone.html', 'install.sh'];
const LARGE_CHANGE = 10;

/** @param {string} root @param {string} [base] */
export async function cockpitVersion(root, base = BASE) {
    // --sparse keeps docs-only PRs; --full-history keeps actual parents. NUL-separated since git quotes line breaks in names.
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
        // GitHub's merge subject names the branch and the PR title follows; a squash leads with the title. Rebases lose merges, so group by (#number).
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
