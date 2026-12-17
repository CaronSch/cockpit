/** Plain-text forms of a parsed Markdown table: a cell's text without its formatting, and the table as CSV. */
/** @import { Inline, TableBlock } from './markdown.js' */

/** @param {Inline[]} inlines @returns {string} */
export function inlineText(inlines) {
  return inlines
    .map((node) => {
      if (node.type === 'text' || node.type === 'code') return node.text;
      if (node.type === 'break') return '\n';
      if (node.type === 'math') return node.tex;
      if (node.type === 'image') return node.alt;
      if (node.type === 'wikilink') return node.label;
      return inlineText(node.children);
    })
    .join('');
}

/** @param {string} field */
const csvField = (field) => (/[",\r\n]|^\s|\s$/.test(field) ? `"${field.replaceAll('"', '""')}"` : field);

/** @param {TableBlock} table */
export function tableCsv(table) {
  return [table.head, ...table.rows].map((row) => row.map((cell) => csvField(inlineText(cell))).join(',')).join('\n');
}
