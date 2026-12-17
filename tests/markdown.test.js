import { test, describe } from 'bun:test';
import assert from 'node:assert/strict';
import { parseInline, parseMarkdown, safeHref } from '../src/omp/markdown.js';

describe('inline', () => {
  test('raw HTML is plain text, never markup', () => {
    assert.deepEqual(parseMarkdown('<img src=x onerror=alert(1)>'), [
      { type: 'paragraph', children: [{ type: 'text', text: '<img src=x onerror=alert(1)>' }] },
    ]);
  });

});

describe('link safety', () => {
  test('http, https and mailto links become links', () => {
    assert.deepEqual(parseInline('[docs](https://example.com/a?b=1) <mailto:me@example.com>'), [
      { type: 'link', href: 'https://example.com/a?b=1', children: [{ type: 'text', text: 'docs' }] },
      { type: 'text', text: ' ' },
      { type: 'link', href: 'mailto:me@example.com', children: [{ type: 'text', text: 'me@example.com' }] },
    ]);
  });

  test('javascript:, data: and relative targets keep only their label', () => {
    assert.deepEqual(parseInline('[x](javascript:alert(1))'), [{ type: 'text', text: 'x' }]);
    assert.deepEqual(parseInline('[w](https://en.wikipedia.org/wiki/A_(b))'), [
      { type: 'link', href: 'https://en.wikipedia.org/wiki/A_(b)', children: [{ type: 'text', text: 'w' }] },
    ]);
    assert.deepEqual(parseInline('[y](data:text/html,hi)'), [{ type: 'text', text: 'y' }]);
    assert.deepEqual(parseInline('[z](/etc/passwd)'), [{ type: 'text', text: 'z' }]);
    assert.equal(safeHref('JaVaScRiPt:alert(1)'), null);
    assert.equal(safeHref('java\tscript:alert(1)'), null);
  });

  test('an image file on this machine is an image; a remote or relative one is never fetched', () => {
    assert.deepEqual(parseInline('see ![p90 [hourly]](/Users/me/chart.png) here'), [
      { type: 'text', text: 'see ' },
      { type: 'image', path: '/Users/me/chart.png', alt: 'p90 [hourly]' },
      { type: 'text', text: ' here' },
    ]);
    assert.deepEqual(parseInline('![x](~/out/a.JPEG)'), [{ type: 'image', path: '~/out/a.JPEG', alt: 'x' }]);
    assert.deepEqual(parseInline('![x](https://evil.example/?q=secret.png)'), [
      { type: 'text', text: '!' },
      { type: 'link', href: 'https://evil.example/?q=secret.png', children: [{ type: 'text', text: 'x' }] },
    ]);
    /** @param {string} source */
    const text = (source) => parseInline(source).map((n) => (n.type === 'text' ? n.text : n.type)).join('');
    assert.equal(text('![x](chart.png)'), '!x');
    assert.equal(text('![x](/etc/passwd)'), '!x', 'only image files');
  });

  test('bare URLs are linked without trailing punctuation', () => {
    assert.deepEqual(parseInline('see https://example.com/x.'), [
      { type: 'text', text: 'see ' },
      { type: 'link', href: 'https://example.com/x', children: [{ type: 'text', text: 'https://example.com/x' }] },
      { type: 'text', text: '.' },
    ]);
  });
});

describe('visuals', () => {
  test('a closed mermaid or vega-lite fence is a visual; one still streaming, or any other language, is code', () => {
    assert.deepEqual(parseMarkdown('```mermaid\nflowchart LR\n  A --> B\n```'), [{ type: 'visual', lang: 'mermaid', source: 'flowchart LR\n  A --> B' }]);
    assert.deepEqual(parseMarkdown('```vega-lite\n{"mark": "bar"}\n```\nafter'), [
      { type: 'visual', lang: 'vega-lite', source: '{"mark": "bar"}' },
      { type: 'paragraph', children: [{ type: 'text', text: 'after' }] },
    ]);
    assert.deepEqual(parseMarkdown('```mermaid\nflowchart LR'), [{ type: 'code', lang: 'mermaid', text: 'flowchart LR' }]);
    assert.deepEqual(parseMarkdown('```vega\n{}\n```'), [{ type: 'code', lang: 'vega', text: '{}' }]);
  });
});

