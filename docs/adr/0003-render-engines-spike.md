# 0003. Render engines: Chromium vs Obscura (Spike B)

Date: 2026-12-07 · Status: **superseded by ADR 0007** (Obscura dropped; Chromium only)

## Context

The PRD makes Chromium the default engine and Obscura an opt-in lite engine, subject to a spike: render 20 representative sites with both engines and confirm Ghostery blocking, cosmetic filtering and `route()` interception work over Obscura's CDP.

Harness: `apps/worker/spike/engines.ts`, sites in `apps/worker/spike/sites.ts`. Each site gets a fresh `BrowserContext` (1280×800), Ghostery `fromPrebuiltAdsAndTracking`, and a second `page.route('**/*')` handler that counts requests and falls back (the hook the SSRF guard will use). Navigation waits for `load` plus 1 s. Memory is the peak summed RSS of every process under the harness, sampled every 100 ms. Summing double-counts shared pages, so treat it as a relative number between engines, not an absolute footprint.

Run:

```bash
CHROME_PATH=/usr/bin/google-chrome pnpm --filter @repo/worker spike chromium
OBSCURA_BIN=/path/to/obscura pnpm --filter @repo/worker spike obscura
```

Results: `apps/worker/spike/results/<engine>.json`; screenshots in `results/<engine>/` (gitignored).

## Results: Chromium

Cloud container, Playwright Chromium build 1243 (behind `/usr/bin/google-chrome`), headless, one context at a time. Nav includes the 1 s settle wait.

| # | Site | Kind | Nav (ms) | Shot (ms) | Peak RSS (MB) | Requests | Blocked |
|---|---|---|---|---|---|---|---|
| 00 | example.com | static | 1426 | 36 | 804 | 2 | 0 |
| 01 | news.ycombinator.com | static | 1756 | 55 | 818 | 7 | 0 |
| 02 | en.wikipedia.org/wiki/Web_scraping | docs | 1847 | 82 | 872 | 36 | 1 |
| 03 | developer.mozilla.org/…/CSS_grid_layout | docs | 1565 | 42 | 1009 | 77 | 1 |
| 04 | css-tricks.com/…/complete-guide-grid | css-grid | 4024 | 164 | 1305 | 137 | 8 |
| 05 | gridbyexample.com/examples | css-grid | 2706 | 47 | 1021 | 60 | 2 |
| 06 | react.dev | spa | 1733 | 67 | 896 | 66 | 0 |
| 07 | vercel.com | spa | 1741 | 84 | 1003 | 111 | 4 |
| 08 | github.com/vercel/next.js | spa | 2289 | 69 | 1048 | 144 | 3 |
| 09 | stripe.com | font-heavy | 1855 | 271 | 1295 | 109 | 4 |
| 10 | fonts.google.com/specimen/Inter | font-heavy | 2344 | 43 | 1005 | 27 | 0 |
| 11 | www.apple.com | font-heavy | 1649 | 67 | 1025 | 45 | 0 |
| 12 | www.theguardian.com/international | cookie-wall | 2425 | 92 | 1036 | 111 | 12 |
| 13 | www.bbc.com/news | cookie-wall | 2107 | 157 | 1032 | 109 | 13 |
| 14 | www.spiegel.de | cookie-wall | 2323 | 117 | 1036 | 38 | 0 |
| 15 | www.lemonde.fr | cookie-wall | 2269 | 97 | 1049 | 42 | 4 |
| 16 | unsplash.com | lazy-load | 1472 | 28 | 876 | 2 | 0 |
| 17 | medium.com | lazy-load | 1578 | 32 | 923 | 8 | 1 |
| 18 | www.cnn.com | news | 1342 | 32 | 872 | 1 | 0 |
| 19 | stackoverflow.com/questions | news | 1627 | 612 | 952 | 68 | 2 |

Median nav 1.8 s, p95 2.7 s. Median peak RSS ~1.0 GB, max 1.3 GB.

Findings:

1. **All 20 navigated and captured.** `route()` saw every request alongside Ghostery's own handler, so the SSRF guard can be a plain `route()` handler that calls `route.fallback()` to chain with Ghostery.
2. **Bot walls are the biggest fidelity problem, not rendering.** Unsplash ("Access Denied"), Medium ("Sorry, you have been blocked") and CNN ("Unknown Error") served block pages to headless Chrome from a datacenter IP, yet each counted as a success. Phase 2 needs a block-page heuristic (tiny request count, known phrases) and a decision on metering such renders; stealth is out of scope for the PRD.
3. **The prebuilt ads+tracking lists don't remove cookie walls.** On the Guardian the consent modal stays on screen with its content blanked. Phase 2 should use Ghostery's full prebuilt lists (cookie/annoyance filters) plus our own hide rules. Spiegel and Le Monde showed no consent wall from this IP, so the cookie-wall test set must be checked from an EU egress or replaced.
4. **Memory:** ~1 GB summed RSS per render at concurrency 1 confirms the PRD's 1–2 GB worker size for Chromium; recycle contexts or the browser to cap growth (peak rose to 1.3 GB on heavy pages).

## Results: Obscura

Obscura v0.2.8 (`obscura serve --port 9222`, release binary, no render-engine changes), same harness, same container, one context at a time. Playwright connects with `chromium.connectOverCDP`. Memory is the summed RSS of the harness's child processes; the Obscura server is a single process, so this is not like-for-like with Chromium's multi-process sum, but it is the footprint a Fly machine would see.

| # | Site | Nav (ms) | Shot (ms) | Peak RSS (MB) | Requests | Blocked |
|---|---|---|---|---|---|---|
| 00 | example.com | 1435 | 230 | 51 | 2 | 0 |
| 01 | news.ycombinator.com | 2064 | 176 | 74 | 5 | 0 |
| 02 | en.wikipedia.org | 2637 | 482 | 124 | 139 | 0 |
| 03 | developer.mozilla.org | 3499 | 377 | 131 | 49 | 1 |
| 04 | css-tricks.com | 5662 | 2585 | 169 | 124 | 6 |
| 05 | gridbyexample.com | 3383 | 188 | 131 | 81 | 3 |
| 06 | react.dev | 2382 | 1476 | 142 | 103 | 0 |
| 07 | vercel.com | 4024 | 966 | 285 | 87 | 0 |
| 08 | github.com/vercel/next.js | 3399 | 1108 | 287 | 47 | 0 |
| 09 | stripe.com | 2702 | 7785 | 307 | 112 | 0 |
| 10 | fonts.google.com | 2615 | 1781 | 296 | 37 | 0 |
| 11 | www.apple.com | 5977 | 865 | 295 | 188 | 0 |
| 12 | theguardian.com | 4015 | 1346 | 295 | 164 | 3 |
| 13 | bbc.com/news | 3847 | 523 | 294 | 101 | 0 |
| 14 | spiegel.de | 6044 | 6984 | 313 | 30 | 0 |
| 15 | lemonde.fr | 5357 | 405 | 283 | 54 | 3 |
| 16 | unsplash.com | 1468 | 1129 | 282 | 67 | 0 |
| 17 | medium.com | 3625 | 216 | 301 | 65 | 3 |
| 18 | cnn.com | 30882 | 6786 | 482 | 653 | 2 |
| 19 | stackoverflow.com | 1740 | 51 | 402 | 6 | 0 |

| | Chromium | Obscura |
|---|---|---|
| Nav median / p95 | 1.8 s / 4.0 s | 3.5 s / 30.9 s (CNN) |
| Screenshot median / p95 | 69 ms / 612 ms | 966 ms / 7.8 s |
| Peak RSS median / max | 1009 / 1305 MB | 287 / 482 MB |
| Requests blocked (sum) | 55 | 21 |

Answers to the questions:

- **`connectOverCDP` works.** Puppeteer is not needed. The PRD fallback is unnecessary.
- **`newContext`, `page.route()` and `route.fallback()` work.** The second `route()` handler saw every request (`routed` equals `requests` on all 20 sites), so an SSRF guard can chain with Ghostery as on Chromium. Contexts open and close cleanly across 20 runs.
- **Ghostery works, but less than on Chromium.** `request-blocked` fired on 7 of 20 sites (21 total vs 55). Pages differ between engines (different JS paths, different request counts), so this is not a clean comparison, but vercel.com, bbc.com and github.com blocked 0 here vs 4, 13 and 3 on Chromium. Cosmetic filtering did not hide the ad unit on gridbyexample.com, which Chromium also showed no ad for.
- **Fidelity is clearly worse.** Compared side by side on gridbyexample, react.dev, stripe.com and example.com:
  - Web fonts are not applied (Open Sans, Inter and Stripe's face fall back to a system sans), so text widths and wrapping differ.
  - Flex and grid details drift: Stripe's CTA buttons stretch to half-width, and the hero gradient text is solid yellow-green.
  - Some CSS is missing (react.dev's secondary button border, the tiled hero background on gridbyexample).
  - Non-Latin script on example.com renders as tofu boxes.
- **Bot walls:** Obscura hit a Cloudflare challenge on stackoverflow.com, which Chromium passed, and was served a normal-looking page on Unsplash with 67 requests. Block pages are still counted as successes by the harness.
- **Reliability:** cnn.com took 30.9 s with 653 requests (a nav timeout in effect), and some screenshots took 7 s (stripe, spiegel). The engine would need a hard per-job budget.
- **Memory is the one clear win:** about 3.5x lower median RSS and far less per-render startup.

## Decision

Accepted: **Chromium stays the default engine.** Obscura stays an opt-in "lite" engine behind `RenderEngine`, marketed as fast and cheap for simple pages (static, docs, article text), not for pixel fidelity. Before it ships:

- Document the limits (no reliable web fonts, layout drift, weaker blocking) next to the `engine` option in the docs.
- Run it with `--workers`, `--worker-max-rss` and `--worker-max-age` so a bad page cannot grow or hang a process.
- Re-run this spike on a newer release before the Phase 2 engine work; the project moves quickly.
- Keep the SSRF guard in our own `route()` handler, and also leave Obscura's private-network block on (it is the default).
