import { describe, expect, it } from 'vitest';
import { curlSnippet, nodeSnippet, pythonSnippet } from './snippets';

const p = { url: "https://example.com/?a=b&c='d'", format: 'jpeg' };

describe('snippets', () => {
  it('curl quotes single quotes safely', () => {
    const s = curlSnippet('http://api', p);
    expect(s).toContain("'url=https://example.com/?a=b&c='\\''d'\\'''");
    expect(s).toContain('-o screenshot.jpeg');
  });
  it('node and python carry every parameter', () => {
    expect(nodeSnippet('http://api', p)).toContain('"format": "jpeg"');
    expect(pythonSnippet('http://api', p)).toContain('"format": "jpeg"');
  });
});
