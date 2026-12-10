// Visitor counting for myhonos.com (David chose Cloudflare Web Analytics, 2026-12-10) and Google Search Console
// ownership. Both are off unless their build-time value is set on the website host:
//   HON_WEBSITE_CF_BEACON_TOKEN   the 32-character token from Cloudflare > Web Analytics > myhonos.com snippet
//   HON_WEBSITE_GOOGLE_VERIFICATION the content value of Search Console's "HTML tag" verification method
// Cloudflare Web Analytics sets no cookies and keeps no personal profile, so the site needs no consent banner.
// With the beacon on, the privacy policy's "Website visitors" paragraph is swapped for one that names it, so the
// policy can never say "no analytics" on a page that counts visits. The host's Content-Security-Policy must allow
// script-src https://static.cloudflareinsights.com and connect-src https://cloudflareinsights.com (HOSTING.md).

export const CF_SCRIPT_HOST = 'https://static.cloudflareinsights.com';
export const CF_REPORT_HOST = 'https://cloudflareinsights.com';

/** The Cloudflare token, or null when unset. Anything that is not 32 hex characters stops the build. */
export function cfBeaconToken(value) {
  if (value === undefined || value === '') return null;
  const raw = String(value).trim();
  if (!/^[a-f0-9]{32}$/i.test(raw)) throw new Error('HON_WEBSITE_CF_BEACON_TOKEN must be the 32-character hex token from the Cloudflare Web Analytics snippet');
  return raw.toLowerCase();
}

/** The Search Console verification value, or null when unset. */
export function googleVerification(value) {
  if (value === undefined || value === '') return null;
  const raw = String(value).trim();
  if (!/^[A-Za-z0-9_-]{20,100}$/.test(raw)) throw new Error('HON_WEBSITE_GOOGLE_VERIFICATION must be the content value of the Search Console HTML tag (letters, digits, - and _)');
  return raw;
}

export function analyticsSettings(env) {
  return { cf: cfBeaconToken(env.HON_WEBSITE_CF_BEACON_TOKEN), google: googleVerification(env.HON_WEBSITE_GOOGLE_VERIFICATION) };
}

/** Adds the Search Console tag to <head> and the Cloudflare beacon before </body>, when each is set. */
export function addAnalytics(html, { cf, google }) {
  let out = html;
  if (google) {
    if (!out.includes('</head>')) throw new Error('page has no </head> for the Search Console tag');
    out = out.replace('</head>', `<meta name="google-site-verification" content="${google}">\n</head>`);
  }
  if (cf) {
    if (!out.includes('</body>')) throw new Error('page has no </body> for the Cloudflare beacon');
    out = out.replace('</body>', `<script defer src="${CF_SCRIPT_HOST}/beacon.min.js" data-cf-beacon='{"token": "${cf}"}'></script>\n</body>`);
  }
  return out;
}

export const PRIVACY_OFF = 'This website sets no cookies, runs no analytics or advertising trackers and has no forms.';
export const PRIVACY_ON = 'This website sets no cookies, runs no advertising trackers and has no forms. To count visits it uses Cloudflare Web Analytics, which sets no cookies and does not build a profile of you: it records the page visited, the referring site, browser and device type, country and how fast the page loaded.';

export const PROVIDER_AFTER = '<li><strong>Hosting and database</strong>: Render (application hosting) and Supabase (database and sign-in), in the United States.</li>';
export const PROVIDER_ON = '<li><strong>Website visitor counting</strong>: Cloudflare Web Analytics, for visits to this website only.</li>';

/** Swaps the privacy policy's visitor sentence, and names Cloudflare among the service providers, when the beacon is on. Throws if either anchor moved. */
export function privacyWording(html, { cf }) {
  if (!html.includes(PRIVACY_OFF)) throw new Error('privacy policy "Website visitors" sentence changed: update scripts/analytics.mjs');
  if (!html.includes(PROVIDER_AFTER)) throw new Error('privacy policy "Hosting and database" provider line changed: update scripts/analytics.mjs');
  return cf ? html.replace(PRIVACY_OFF, PRIVACY_ON).replace(PROVIDER_AFTER, PROVIDER_AFTER + PROVIDER_ON) : html;
}
