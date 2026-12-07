# 0004. Clean capture: ad, cookie-banner and chat blocking

Date: 2026-12-07 · Status: **accepted**

## Context

PRD Phase 2 asks for ad, tracker, cookie-banner and chat-widget blocking, with cookie banners gone on 5 known cookie-wall sites. Spike B (ADR 0003) found that Ghostery's prebuilt ads+tracking lists leave consent walls on screen, because consent platforms are first-party markup, not network requests.

## Decision

Three layers, applied per job:

1. **Network blocking (Ghostery).** `block_ads` (default on) uses the ads+tracking lists. `block_cookie_banners` switches the job to Ghostery's *full* lists, which add annotation/annoyance filters and include ads. Lists load once per worker and are shared. If they cannot be fetched the render continues unblocked and logs it (fail open on blocking only).
2. **Own hide rules** (`apps/worker/src/capture/cleaners.ts`), injected as one CSS rule per selector so a selector Chromium rejects cannot disable its neighbours:
   - named consent platforms (OneTrust, Cookiebot, Didomi, Usercentrics, Quantcast, TrustArc, Sourcepoint, Funding Choices, Osano, iubenda, CookieYes, Complianz, Klaro, tarteaucitron, CookieScript, HubSpot, …);
   - naming patterns for banners no list covers (`[class*='privacy-banner' i]`, `cookie-banner`, `consent-banner`, `cookie-consent`, `cookie-notice`, `gdpr-banner`, and `role=dialog` with a cookie/consent/privacy label);
   - `block_chats`: Intercom, HubSpot, Drift, Crisp, Tidio, Zendesk, Freshchat, Tawk.to, LiveChat, LivePerson, Olark, Chatwoot, Help Scout, Gorgias.
3. **Scroll unlock.** Consent dialogs lock `html`/`body` scrolling; with banners blocked we force `overflow:auto`, `position:static`, `height:auto` so full-page capture sees the whole page.

Injection uses `bypassCSP` on the browser context only for jobs that inject something, so a page's CSP cannot block the `<style>`/`<script>`.

`hide_selectors`, `styles` and `scripts` go through the same path. A throwing user script is logged and ignored so it cannot cost the customer the render.

## Results

`apps/worker/spike/cookie-walls.ts` renders a site with and without `block_cookie_banners`, saves both screenshots and prints the share of changed pixels. Run from this container's US datacenter egress on 2026-12-07, viewed before and after by eye:

| Site | Before | After |
| --- | --- | --- |
| theguardian.com/international | "Legal Terms and Privacy" modal, page dimmed | gone, page clear |
| spiegel.de | Sourcepoint "Welcome!" wall | gone |
| bild.de | utiq "Datenschutz und Nutzungserlebnis" wall | gone |
| lefigaro.fr | "Make a choice for your data" wall | gone |
| welt.de | utiq wall | gone |
| t-online.de | "Wie wollen Sie t-online nutzen?" wall | gone |
| theverge.com | PMC "Terms of Use / Your Privacy Rights" bar | gone (needed the `privacy-banner` pattern; vendor names alone missed it) |

Sites that showed no wall from this IP and were therefore not evidence either way: bbc.com, wired.com, corriere.it (only a local-edition tooltip), reddit, nytimes, forbes, dailymail, ft.com, telegraph.co.uk, elpais.com, zeit.de (bot walls or no consent UI). The independent.co.uk overlay is a donation prompt, which is out of scope. Whether a wall appears depends on egress IP; EU egress would show more.

## Consequences

- Attribute-contains patterns can hide legitimate content that happens to use those names. Customers can't opt out per pattern yet; if it bites, add `block_cookie_banners=strict|lists` or a per-account allowlist.
- `block_cookie_banners=true` with `block_ads=false` still blocks ads, because the full list contains them. Documented rather than split into a third list.
- The vendor list will rot. The nightly job in Phase 7 could re-run `cookie-walls.ts` against these sites and alert on a regression; it is manual for now.
- Bot walls (Cloudflare, Akamai, PerimeterX pages) are a separate problem and still undecided (HANDOFF open item).
