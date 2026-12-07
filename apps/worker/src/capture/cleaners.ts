/**
 * Own hide rules for what network blocking cannot remove: cookie-consent banners and chat
 * widgets are mostly first-party markup. Ghostery's annoyance lists catch the long tail; these
 * cover the common consent platforms and chat vendors by their stable ids and classes.
 */
export const COOKIE_BANNER_SELECTORS = [
  // OneTrust
  '#onetrust-consent-sdk',
  '#onetrust-banner-sdk',
  '.onetrust-pc-dark-filter',
  // Cookiebot
  '#CybotCookiebotDialog',
  '#CybotCookiebotDialogBodyUnderlay',
  // Didomi
  '#didomi-host',
  '.didomi-popup-container',
  '.didomi-popup-backdrop',
  // Usercentrics
  '#usercentrics-root',
  '#usercentrics-cmp-ui',
  // Quantcast Choice
  '.qc-cmp2-container',
  '#qc-cmp2-container',
  '.qc-cmp-ui-container',
  // TrustArc
  '#truste-consent-track',
  '#truste-consent-content',
  '.truste_overlay',
  '.truste_box_overlay',
  // Sourcepoint
  "[id^='sp_message_container']",
  "iframe[id^='sp_message_iframe']",
  // Funding Choices (Google)
  '.fc-consent-root',
  '.fc-dialog-overlay',
  // Osano, iubenda, Termly, CookieYes, Complianz, Klaro, tarteaucitron, Cookie Script, HubSpot
  '.osano-cm-window',
  '.osano-cm-dialog',
  '#iubenda-cs-banner',
  '.iubenda-cs-container',
  '#termly-code-snippet-support',
  '.cky-consent-container',
  '.cky-overlay',
  '.cmplz-cookiebanner',
  '#cmplz-cookiebanner-container',
  '.klaro',
  '#tarteaucitronRoot',
  '#tarteaucitronAlertBig',
  '#cookiescript_injected',
  '#hs-eu-cookie-confirmation',
  '#cookie-law-info-bar',
  '#moove_gdpr_cookie_info_bar',
  // CookieConsent (Osano's open-source plugin) and generic names
  '.cc-window',
  '.cc-banner',
  '#cc-main',
  '#cookiebanner',
  '#cookie-banner',
  '#cookie-notice',
  '#cookie-consent',
  '#cookieConsent',
  '#cookie-bar',
  '#cookiebar',
  '.cookie-banner',
  '.cookie-notice',
  '.cookie-consent',
  '.cookie-popup',
  '.cookie-bar',
  '.cookiebar',
  '#gdpr-banner',
  '#gdpr-cookie-message',
  '.gdpr-banner',
  // Naming patterns for banners no vendor list covers (e.g. The Verge's `…pmc-privacy-banner`).
  "[class*='privacy-banner' i]",
  "[id*='privacy-banner' i]",
  "[class*='cookie-banner' i]",
  "[id*='cookie-banner' i]",
  "[class*='cookiebanner' i]",
  "[class*='consent-banner' i]",
  "[id*='consent-banner' i]",
  "[class*='cookie-consent' i]",
  "[id*='cookie-consent' i]",
  "[class*='cookie-notice' i]",
  "[id*='cookie-notice' i]",
  "[class*='gdpr-banner' i]",
  "[role='dialog'][aria-label*='cookie' i]",
  "[role='dialog'][aria-label*='consent' i]",
  "[role='dialog'][aria-label*='privacy' i]",
] as const;

export const CHAT_WIDGET_SELECTORS = [
  // Intercom
  '#intercom-container',
  '.intercom-lightweight-app',
  "iframe[name='intercom-frame']",
  // HubSpot
  '#hubspot-messages-iframe-container',
  // Drift
  '#drift-widget',
  '#drift-widget-container',
  '.drift-frame-controller',
  // Crisp
  '#crisp-chatbox',
  '.crisp-client',
  // Tidio
  '#tidio-chat',
  '#tidio-chat-iframe',
  // Zendesk
  '.zEWidget-launcher',
  'iframe#launcher',
  "iframe[title*='messaging window' i]",
  // Freshchat / Freshworks
  '#fc_frame',
  '#freshworks-container',
  // Tawk.to
  '.tawk-min-container',
  "iframe[title*='chat widget' i]",
  // LiveChat, LivePerson, Olark, Chatwoot, Help Scout, Gorgias
  '#chat-widget-container',
  '#livechat-compact-container',
  '#livechat-full',
  '#LPMcontainer',
  '#olark-container',
  '.woot-widget-holder',
  '.woot--bubble-holder',
  '#beacon-container',
  '#gorgias-web-messenger-container',
] as const;

/** One rule per selector, so a selector this engine rejects cannot take its neighbours down. */
export function hideCss(selectors: readonly string[]): string {
  return selectors
    .map((s) => `${s}{display:none!important;visibility:hidden!important}`)
    .join('\n');
}

/** Consent dialogs usually lock page scroll; undo that so full-page captures see the whole page. */
export const UNLOCK_SCROLL_CSS =
  'html,body{overflow:auto!important;position:static!important;height:auto!important}';
