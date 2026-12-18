/** The files that make up the browser UI and a version that changes whenever any of them does. */
import { extname, join } from 'node:path';

/** `app/` is served without the token because Chrome fetches a manifest without cookies. */
export const STATIC_DIRS = ['src', 'styles', 'app'];
export const PAGE_FILES = ['index.html', 'phone.html'];
/** Stable paths named by index.html's import map; nothing else of `node_modules` is served. */
export const VENDOR_FILES = /** @type {Record<string, string>} */ ({
  'vendor/temml.mjs': 'node_modules/temml/dist/temml.mjs',
  'vendor/mermaid.min.js': 'node_modules/mermaid/dist/mermaid.min.js',
  'vendor/vega.min.js': 'node_modules/vega/build/vega.min.js',
  'vendor/vega-lite.min.js': 'node_modules/vega-lite/build/vega-lite.min.js',
  'vendor/xterm.mjs': 'node_modules/@xterm/xterm/lib/xterm.mjs',
  'vendor/xterm.css': 'node_modules/@xterm/xterm/css/xterm.css',
});
export const CONTENT_TYPES = /** @type {Record<string, string>} */ ({
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.webmanifest': 'application/manifest+json',
});

const ALL_FILES = new Bun.Glob('**');

/** @param {string} root @returns {Promise<string[]>} */
async function servedFiles(root) {
  const files = [...PAGE_FILES, ...Object.values(VENDOR_FILES)];
  for (const dir of STATIC_DIRS) {
    try {
      for await (const path of ALL_FILES.scan({ cwd: join(root, dir), dot: true })) {
        if (CONTENT_TYPES[extname(path)]) files.push(join(dir, path));
      }
    } catch {}
  }
  return files.sort();
}

/** Contents re-read only when size or mtime changes. @param {string} root */
export function createUiVersion(root) {
  let signature = '';
  let version = '';
  return {
    async current() {
      const files = await servedFiles(root);
      const stats = await Promise.all(files.map((file) => Bun.file(join(root, file)).stat().catch(() => null)));
      const next = files.map((file, i) => `${file}\0${stats[i]?.size}\0${stats[i]?.mtimeMs}`).join('\n');
      if (next === signature) return version;
      const hash = new Bun.CryptoHasher('sha256');
      for (const file of files) {
        const bytes = await Bun.file(join(root, file)).bytes().catch(() => null);
        if (bytes) hash.update(`${file}\0${bytes.length}\0`).update(bytes);
      }
      signature = next;
      version = hash.digest('hex').slice(0, 16);
      return version;
    },
  };
}
