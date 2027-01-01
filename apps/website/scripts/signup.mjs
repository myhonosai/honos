// Pre-launch wording for the sign-up buttons (owner decision 2026-11-28, "See founder pricing").
// Sign-up is not open yet and there is no launch list, so until HON_WEBSITE_SIGNUP_OPEN=1 every
// "Start a new school" link points at the pricing section instead of the app's closed sign-up page:
//   - links outside the pricing cards read "See founder pricing" and scroll to #pricing;
//   - the pricing cards already sit in #pricing, so their button becomes a plain "Sign-up opens at launch" note.
// At launch, set HON_WEBSITE_SIGNUP_OPEN=1 on the website host and redeploy: the source markup is used as written.

const START = /<a(?: class="([^"]*)")? href="\{\{APP_URL\}\}\/account\/start">Start a new school(\s*<span>[^<]*<\/span>)?<\/a>/g;

export const signupOpen = (env) => env.HON_WEBSITE_SIGNUP_OPEN === '1';

/** Returns the English page with the pre-launch buttons, or unchanged when sign-up is open. */
export function signupButtons(html, open) {
  // Once sign-up is open, the "opens at launch" notes beside the buttons are no longer true.
  if (open) return html.replace('no automatic charge. Sign-up opens at launch.', 'no automatic charge').replace(/\s*<p class="fine">sign-up opens at launch<\/p>/, '');
  return html.replace(START, (m, cls, note = '') => {
    if (/(^|\s)cta(\s|$)/.test(cls ?? '')) return '<p class="cta soon-note">Sign-up opens at launch</p>';
    return `<a${cls === undefined ? '' : ` class="${cls}"`} href="#pricing">See founder pricing${note}</a>`;
  });
}
