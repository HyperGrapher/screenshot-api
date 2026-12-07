import { marked } from 'marked';

const STYLE = `
  :root { color-scheme: light dark; }
  body { font: 16px/1.6 system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif; color: #1f2328;
    background: #fff; margin: 0; padding: 32px 24px; }
  main { max-width: 800px; margin: 0 auto; }
  h1, h2 { border-bottom: 1px solid #d1d9e0; padding-bottom: .3em; }
  code, pre { font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: 85%;
    background: #f6f8fa; border-radius: 6px; }
  code { padding: .2em .4em; }
  pre { padding: 16px; overflow: auto; } pre code { padding: 0; background: none; }
  blockquote { margin: 0; padding: 0 1em; color: #59636e; border-left: .25em solid #d1d9e0; }
  table { border-collapse: collapse; } th, td { border: 1px solid #d1d9e0; padding: 6px 13px; }
  img { max-width: 100%; }
  @media (prefers-color-scheme: dark) {
    body { color: #f0f6fc; background: #0d1117; }
    h1, h2, th, td { border-color: #3d444d; } code, pre { background: #151b23; }
    blockquote { color: #9198a1; border-color: #3d444d; }
  }
`;

/** Render Markdown as a complete, styled HTML document (GitHub-flavoured, light/dark aware). */
export function renderMarkdown(markdown: string): string {
  const body = marked.parse(markdown, { async: false, gfm: true });
  return `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><style>${STYLE}</style></head><body><main>${body}</main></body></html>`;
}
