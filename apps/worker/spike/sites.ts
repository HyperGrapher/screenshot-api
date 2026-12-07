// Spike B corpus: 20 representative pages (PRD: "Render engines" → spike).
export interface Site {
  url: string;
  kind:
    | 'static'
    | 'spa'
    | 'cookie-wall'
    | 'font-heavy'
    | 'css-grid'
    | 'lazy-load'
    | 'news'
    | 'docs';
}

export const SITES: Site[] = [
  { url: 'https://example.com/', kind: 'static' },
  { url: 'https://news.ycombinator.com/', kind: 'static' },
  { url: 'https://en.wikipedia.org/wiki/Web_scraping', kind: 'docs' },
  { url: 'https://developer.mozilla.org/en-US/docs/Web/CSS/CSS_grid_layout', kind: 'docs' },
  { url: 'https://css-tricks.com/snippets/css/complete-guide-grid/', kind: 'css-grid' },
  { url: 'https://gridbyexample.com/examples/', kind: 'css-grid' },
  { url: 'https://react.dev/', kind: 'spa' },
  { url: 'https://vercel.com/', kind: 'spa' },
  { url: 'https://github.com/vercel/next.js', kind: 'spa' },
  { url: 'https://stripe.com/', kind: 'font-heavy' },
  { url: 'https://fonts.google.com/specimen/Inter', kind: 'font-heavy' },
  { url: 'https://www.apple.com/', kind: 'font-heavy' },
  { url: 'https://www.theguardian.com/international', kind: 'cookie-wall' },
  { url: 'https://www.bbc.com/news', kind: 'cookie-wall' },
  { url: 'https://www.spiegel.de/', kind: 'cookie-wall' },
  { url: 'https://www.lemonde.fr/', kind: 'cookie-wall' },
  { url: 'https://unsplash.com/', kind: 'lazy-load' },
  { url: 'https://medium.com/', kind: 'lazy-load' },
  { url: 'https://www.cnn.com/', kind: 'news' },
  { url: 'https://stackoverflow.com/questions', kind: 'news' },
];
