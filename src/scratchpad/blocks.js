/** A scratchpad's text as blocks to edit: runs of text, and the images and files it references, kept free of the DOM so the round trip can be tested. */

/**
 * @typedef {{ kind: 'text', text: string }} TextBlock
 * @typedef {{ kind: 'image' | 'file', name: string, path: string }} AssetBlock
 * @typedef {TextBlock | AssetBlock} Block
 */

export const PAD_ID = /^[a-z0-9][a-z0-9-]{0,63}$/;
export const DEFAULT_PAD = 'scratchpad';
export const ASSET_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
export const IMAGE_TYPES = /** @type {Record<string, string>} */ ({
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.avif': 'image/avif',
});

const ASSET_LINE = new RegExp(`^(!?)\\[([^\\]]*)\\]\\((${PAD_ID.source.slice(1, -1)}\\.assets/${ASSET_NAME.source.slice(1, -1)})\\)$`);

const TITLE_CHARS = 80;

/** @param {string} text */
export function titleOf(text) {
  for (const raw of text.split('\n')) {
    const line = raw.trim();
    if (!line || ASSET_LINE.test(line)) continue;
    const title = line.replace(/^(#+|[-*+>]|\d+[.)])\s+/, '').trim();
    if (title) return title.length > TITLE_CHARS ? `${title.slice(0, TITLE_CHARS - 1)}…` : title;
  }
  return '';
}

/** @param {string} text @returns {Block[]} */
export function parseBlocks(text) {
  /** @type {Block[]} */
  const blocks = [];
  /** @type {string[]} */
  let run = [];
  const flush = () => {
    if (run.length) blocks.push({ kind: 'text', text: run.join('\n') });
    run = [];
  };
  for (const line of text.split('\n')) {
    const asset = ASSET_LINE.exec(line);
    if (!asset) {
      run.push(line);
      continue;
    }
    flush();
    blocks.push({ kind: asset[1] ? 'image' : 'file', name: asset[2], path: asset[3] });
  }
  flush();
  return blocks;
}

/** @param {AssetBlock} block */
const assetLine = (block) => `${block.kind === 'image' ? '!' : ''}[${block.name.replace(/[[\]\n]/g, '')}](${block.path})`;

/** @param {readonly Block[]} blocks */
export const serializeBlocks = (blocks) =>
  blocks
    .filter((b) => b.kind !== 'text' || b.text !== '')
    .map((b) => (b.kind === 'text' ? b.text : assetLine(b)))
    .join('\n');

/** @param {readonly Block[]} blocks @returns {Block[]} */
export function withGaps(blocks) {
  /** @type {Block[]} */
  const out = [];
  for (const block of blocks) {
    const previous = out.at(-1);
    if (block.kind !== 'text' && (!previous || previous.kind !== 'text')) out.push({ kind: 'text', text: '' });
    out.push(block);
  }
  if (out.at(-1)?.kind !== 'text') out.push({ kind: 'text', text: '' });
  return out;
}

/**
 * @param {readonly Block[]} blocks @param {number} index @param {number} caret @param {AssetBlock} asset
 * @returns {Block[]}
 */
export function insertAsset(blocks, index, caret, asset) {
  const target = blocks[index];
  if (!target || target.kind !== 'text') return [...blocks, asset];
  const before = target.text.slice(0, caret).replace(/\n$/, '');
  const after = target.text.slice(caret).replace(/^\n/, '');
  return blocks.toSpliced(index, 1, { kind: 'text', text: before }, asset, { kind: 'text', text: after });
}

/** @param {string} path `<id>.assets/<file>` */
export function assetUrl(path) {
  const [dir, name] = path.split('/');
  return `/api/scratchpads/${encodeURIComponent(dir.replace(/\.assets$/, ''))}/assets/${encodeURIComponent(name)}`;
}
