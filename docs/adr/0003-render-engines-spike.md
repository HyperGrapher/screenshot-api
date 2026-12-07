# 0003. Render engines: Chromium vs Obscura (Spike B)

Date: 2026-12-07 · Status: **proposed** (Chromium half done; Obscura half pending)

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

**Pending.** The v0.2.8 Linux release archive (`obscura-x86_64-linux.tar.gz`, with `obscura` and `obscura-worker`) downloads, but running a downloaded third-party binary needs the owner's approval in the session, so it has not been executed yet. To finish: approve running it (or build with `cargo build --release -p obscura-cli --bins --features render`), set `OBSCURA_BIN`, run the harness, and add a second table plus the decision below.

Questions the Obscura run must answer:

- Does `chromium.connectOverCDP` work, or is Puppeteer needed for this engine (PRD fallback)?
- Do `newContext`, `page.route()` and `route.fallback()` work over its CDP? Does Ghostery's `enableBlockingInPage` (it uses `route()` plus injected cosmetic CSS) work?
- Screenshot fidelity vs Chromium on the grid, font-heavy and SPA pages (compare the PNGs side by side).
- Peak RSS vs Chromium on the same corpus.

## Decision (provisional)

Keep Chromium as the default engine. Obscura stays opt-in and unshipped until its half of this spike is complete.
