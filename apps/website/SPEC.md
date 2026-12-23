# HON OS marketing website: spec and plan

Status: W1 (first slice). Not deployed. Owner approval is needed before any hosting is set up.

## Goal

A public marketing site for HON OS that tells a martial arts school owner what HON OS does, what it costs, and how to start, and that never claims more than the product does today.

Source of truth for every claim: `/mnt/project-files/website/HON_OS_WEBSITE_SUMMARY.md` (project file, checked against `main`). The visual design comes from David's "HON OS" design page made in a separate Claude session (dark "dojo floor" look, Volt accent).

## Scope of W1

- A static, single-page site in `apps/website` (plain HTML, CSS and a little JavaScript; no framework, no runtime dependencies).
- Sections: hero, "replaces" strip, run your school, AI team, get paid, grow, made for your team, pricing, inside HON HQ, FAQ, start, footer.
- Status labels on every feature that is not on `main`: "coming soon" or "soon". The AI team is shown as "launching with HON OS" / "at launch", because no real AI model is switched on.
- Pricing (owner-approved): HON OS $249/month or $2,097/year. Founder 50: $199.20/month or $1,494/year, kept while the school stays subscribed; a cancelled or lapsed founder school returns at the standard price. 14-day free trial, no automatic charge. 12,000 Creative Studio credits a month; top-ups $30/$60/$120. No HON fee on tuition.
- Calls to action: "Start a new school" links to the app's `/account/start`; "Sign in" links to the app's `/auth/login`. The app address is set at build time (`HON_WEBSITE_APP_URL`). Sign-up is switched off today, so the copy says sign-up opens at launch.
- No forms and no data collection. The design page's email box is removed (it went nowhere). The student-growth calculator's six number boxes (2026-12-10) are not a form: `calc.js` works them out in the browser and sends and stores nothing.
- Search engines are told not to index the site (`noindex`) unless the build sets `HON_WEBSITE_INDEXABLE=1`, so a preview can't be found before launch.

## Out of scope (later slices)

- Privacy policy, terms and contact pages (need owner/legal text).
- Replacing the app's old `/pricing` page (Core $149 / Complete / lifetime). It must not be linked from the site.
- Hosting: a Render static site, only with David's OK. `render.yaml` is not changed in W1.
- Cookie banner, social links (no accounts named yet). Analytics: Cloudflare Web Analytics (cookieless, 2026-12-10), see HOSTING.md.

## Before going live

- David confirms the source and licence of the five photos (one shows a child) and they are recorded here.
- Online family tuition payments stay "coming soon" until family checkout is built.

## W2: Korean and Spanish, self-hosted fonts

- `/ko/` and `/es/` are generated at build time from the English page and `src/i18n/ko.json` / `es.json` (English phrase to translation). The build and tests fail if any English phrase lacks a translation or a dictionary entry is stale, so English copy can't change without both translations. Sentences with inline markup are translated whole (`data-t`).
- A language switcher (header on wider screens, footer everywhere) with `hreflang` alternates. Pages use root paths, so the site is served from the root of its domain.
- Fonts (Geist, Geist Mono, Instrument Serif, latin subsets, SIL OFL 1.1) are served from `/fonts`; Korean text uses the visitor's system Korean font. The page loads nothing from other hosts.
- Translations are Claude's and need a native-speaker read before launch, as the summary already notes for Korean and Spanish pricing and legal wording.

## Must never appear (checked by tests)

- Old plans or prices: Core, Complete, Essential, $149, lifetime plans.
- 30-day money-back or refund terms, specific Champions Club prizes or free months, texting allowances, a HON payment processor, customer counts, "available now".
- Any `<form>` or email input.

## Plan

1. Tests first (`apps/website/test/*.test.mjs`, Node's built-in test runner): content rules above, every `#anchor` resolves, every image exists and has alt text, every link to the app goes to an allowed path through the build placeholder, the build substitutes the app address and the `noindex` guard.
2. Source: `src/index.html`, `src/styles.css`, `src/story.css`, `src/boot.js`, `src/loader.js`, `src/story.js` (scroll story and loading screen, honour reduced motion), `src/site.js`, `src/assets/*.webp` (each picture at full size and a phone size) and `src/assets/story-door-*.mp4` (door film), `src/favicon.svg`.
3. Build: `scripts/build.mjs` copies `src` to `dist`, replaces `{{APP_URL}}` and `{{ROBOTS}}`, and refuses a non-http(s) app address.
4. Wire `build` and `test` scripts so the root `pnpm build` / `pnpm test` include the site.
5. Verify in a real browser at desktop and phone widths, then review and open the PR.

## Blog (2026-11-13)

- `/blog/` lists posts newest first; each post is at `/blog/<slug>/`. Korean and Spanish live at `/ko/blog/…` and `/es/blog/…`.
- A post is a folder `src/blog/posts/<slug>/` with `en.md`, `ko.md` and `es.md`. Each file starts with front matter (`title`, `description` up to 200 characters, `date` as YYYY-MM-DD, `author`), then a small Markdown subset: `##`/`###` headings, paragraphs, `-` and `1.` lists, `>` quotes, `**bold**`, `*italic*`, and links to site paths only (for example `/#pricing`). The build fails if a language is missing, the dates differ or a link leaves the site.
- Blog pages reuse the home page header and footer of the same language, load only the stylesheet (no scripts, no background animation) and end with a "Start a new school" card. Blog-only labels are in `scripts/blog.mjs`.
- `test/blog.test.mjs` applies the same banned-claims rules to every post in all three languages and checks that every link on every page resolves.
- The two first posts are general school-owner advice written by Claude, and need David's OK and a native-speaker read like the rest of the KO/ES copy.

## Privacy Policy and Terms of Service (2026-11-17)

Owner request (David, 2026-11-17): "we need privacy policy and terms on website". Trigger: the Shopify app review asks whether HON tells merchants what data it collects and why, and whether the merchant agreement covers data protection. No such text existed.

**Status (2026-11-18):** written by Claude to the best of its ability. David supplied the company (HON OS Labs LLC), address and contact email, confirmed the refund, founder-lapse and 30-day price-notice terms, and chose not to use a lawyer ("no lawyer. just create to best ability"). Claude chose the remaining values: California law and Los Angeles County courts (no arbitration), a 30-day export window after an account closes, 24-month audit/security logs, about 7 days of rolling backups, and breach notice within 72 hours.

- Source: `src/legal/privacy.md` and `src/legal/terms.md` (front matter `title`, `description`, `updated` as YYYY-MM-DD, then the blog's Markdown subset). The Terms include the school data processing terms (HON processes student, family and staff data on the school's instructions).
- Pages: `/privacy/` and `/terms/`, English only for now (a legal translation needs a professional translator, not a dictionary). They reuse the English home page header and footer, load only the stylesheet, and carry the same `robots` tag as the rest of the site. `/privacy/` is the URL to give app stores (Shopify, Apple, Google).
- Blanks are written `[[Like this]]` and render highlighted. A page with any blank left shows a banner: "Draft for review. These terms are not yet in effect." The published pages have no blanks, so no banner.
- Links: the footer of every language has a "legal" column with Privacy and Terms (Korean and Spanish footers link to the English pages, marked `hreflang="en"`). The app's sign-in landing page links to `/privacy` and `/terms` on the app, which redirect (308) to the website pages, so `app.myhonos.com/privacy` also works as an app-store URL. The website address defaults to `https://myhonos.com` and can be set with `HON_WEBSITE_ORIGIN` (plain http(s) origin only).
- Facts in the text come from the code and architecture docs on `main` (Shopify mirror without customer contact details and `shop/redact` erase; face check-in consent, no stored camera pictures and the template retention rules; Stripe/Square payments; texting STOP/HELP; Meta/Google/Zernio connections; AI features), described as what HON does when the feature is turned on. Nothing claims a certification HON does not have.
- Tests: the legal pages build with no blanks or banner, a page with a blank shows the banner, link only to built pages, pass the same banned-claims rules, and cover each required topic (Shopify, minors and parental consent, face check-in, AI, payments, texting STOP/HELP, retention, security, subprocessors, school data processing, contact). The app tests check the landing links and the redirect, including a refused bad origin.
- Out of scope: a click-to-accept step at sign-up (needs David's decision on wording and the final text), translated legal pages, a cookie banner (the site sets no cookies and loads nothing from other hosts), and redeploying the website (David's OK).

## Pricing section redesign (2026-11-19)

Owner request (David, 2026-11-19): rework the pricing section using the patterns in three Mobbin screenshots (a Yearly/Quarterly switch with a "Save 33% on a yearly subscription" line, plan cards with a discount badge and a "Popular" badge, the original price struck through above the discounted price with "per month, billed yearly", a big rounded button, a checklist of features, and a "X has applied a 20% discount on your first year" banner). Use the patterns, not Mobbin's look: keep the site's dark style, Geist type and blue accent.

Prices are the owner-approved ones already on the page. Nothing new is invented; the per-month figures for yearly billing are the yearly price divided by 12.

| Plan | Monthly | Yearly | Yearly, per month |
| --- | --- | --- | --- |
| Founder 50 | $199.20 | $1,494 | $124.50 |
| HON OS | $249 | $2,097 | $174.75 |

- **Switch:** "Yearly" and "Monthly" (HON has no quarterly price). Yearly is selected first, as in the pattern. Under it: "Save up to 37% on a yearly subscription" (Founder 50 yearly vs monthly is 37.5%, HON OS 29.8%; figures are rounded down, never up). Without JavaScript the yearly prices show and nothing breaks.
- **Struck-through price:** always the standard monthly price, $249, labelled for screen readers as the standard monthly price. The discount badge is the saving against it, rounded down: Founder 50 yearly -50%, monthly -20%; HON OS yearly -29%; HON OS monthly has no strike and no badge.
- **Badges:** the discount badge, and "Best value" on Founder 50 instead of "Popular". HON has no customers yet, so "Popular" would be a claim we can't back.
- **Price line:** big per-month price with "per month / billed yearly" (or "billed monthly"), then the yearly total in mono.
- **Button:** big rounded "Start a new school" to the app's `/account/start` (unchanged link).
- **Checklist:** the same eight items on both cards, from what the section already says (platform, AI team with no per-message charges, 12,000 studio credits, no HON fee on tuition, 14-day trial with no automatic charge, 30-day money-back guarantee). Top-ups ($30, $60, $120) move to a line under the cards.
- **Discount banner:** shows the discount that really applies today, Founder 50: 20% off the standard price for the first 50 schools while they stay subscribed. A promo or referral variant ("{name} has applied a {n}% discount on your first year of HON OS") is built into `site.js` but switched off (`OFFER = null`), because no billing path applies promo or referral discounts yet (Champions Club records referrals only). A test keeps it off. Turning it on needs David's decision and a billing path.
- **Languages:** every new phrase is in the Korean and Spanish dictionaries; the banner variant has its own Korean and Spanish strings in `site.js`.
- **Out of scope:** live billing, founder billing (B2), checkout, the app's old `/pricing` page, redeploying the site.

## Search and AI-answer readiness (2026-11-24)

Owner request (David, 2026-11-24): optimise the marketing website for search engines, answer engines and AI search (SEO, AEO, GEO, llms.txt), without changing the design, URLs, tracking or business facts. Live baseline checked the same day: `/audit/SEO_AEO_BASELINE_2026-11-24.md` in the project files.

- **Structured data on every page** (`scripts/structured.mjs`, one JSON-LD block per page, built from what the page already shows):
  - Home (en/ko/es): Organization (name, legal name from the Terms, logo, description), WebSite, WebPage, SoftwareApplication with the four public prices as Offers, and FAQPage read from the page's own `<details>` questions in that language.
  - Blog list: CollectionPage, Blog, BreadcrumbList. Blog post: WebPage, BlogPosting (headline, description, `datePublished` and author from front matter), BreadcrumbList. Legal pages: WebPage, BreadcrumbList.
  - Never added: ratings, reviews, awards, addresses, phone numbers, staff or student details.
- **`/llms.txt`** (llmstxt.org format) generated at build from the English home page, the posts and the legal pages, with absolute links. No `llms-full.txt` (it would duplicate the site and drift).
- **Sitemap:** blog posts carry `<lastmod>` from their date. Other pages get none, since a build date is not a content date.
- **robots.txt:** unchanged. It already allows every crawler, search and training alike; changing training rules needs David's decision.
- **Korean copy:** fixes the particle after 도장 (도장를 → 도장을, 도장는 → 도장은), including the Korean H1.
- **Tests** (`test/aeo.test.mjs`): JSON-LD parses and every `@id` reference resolves; FAQ data equals the visible FAQ; data prices equal the pricing section; posts' date and headline match the page; llms.txt links are absolute and in the sitemap (or the two public app pages); key facts are in the HTML before any script runs; every internal link resolves; discovery files carry no secrets, backend hosts or email addresses.
- **Out of scope here:** deploy (deploy hold), Search Console / Bing Webmaster verification (David's accounts), external listings, AI-training robots rules, Ideal Martial Arts content (a separate school site), agent/booking protocols.

## Monthly price and feature comparison (2026-12-05)

Owner request (David, 2026-12-05, with a phone screenshot of the old "What a year of HON OS costs" chart): compare HON OS against HighLevel, Spark Membership, Gymdesk, Mindbody and MyStudio, by **monthly** price only, with a feature comparison. The yearly-cost chart is already gone from `src/` (the growth chart replaced it); the screenshot was a cached copy. This adds a new section, `#compare` (first placed after `#pricing`; moved before it on 2026-12-06).

**Rule for every competitor fact:** it comes from that company's own public pages, checked 5 December 2026, and the section names each pricing page (as text: the site links only to its own pages). List prices only; promotions (Spark's Black Friday 50% off) are left out. Where a price isn't published (Mindbody Accelerate/Ultimate, MyStudio texting) the page says "priced by quote" or "add-on", never a guessed number. No "best", "cheapest" or "better than" wording.

Comparison basis: **each competitor's top published plan**; where price depends on size, the plan for about 200 active students (David, 2026-12-05: "We should compare it to their top tier pricing"; the first version used starting plans).

| Product | Plan shown | Monthly list price | Source (checked 2026-12-05) |
| --- | --- | --- | --- |
| HON OS | Founder 50 / standard | $199.20 / $249 | this page |
| HighLevel | Founder (top published, made for agencies/resellers with many client accounts, labelled so; Enterprise by quote; AI Employee still an add-on) | $497 | gohighlevel.com/pricing |
| Spark Membership | one plan | $199 | sparkmembership.com/pricing |
| Gymdesk | Large Gym (151–250 active members), own processor (Enterprise 251+ by quote) | $240 ($200 with Gymdesk Payments) | gymdesk.com/pricing |
| MyStudio | Scale | $239 | mystudio.io/pricing/single-location |

Bars are scaled to the highest price shown ($497). Mindbody was removed from the comparison (David, 2026-12-05).

Feature chart (David, 2026-12-05: "just checkmarks, feature on left"; then "include all feature we have" and "instead of soon it should all included"): 20 rows in four groups (School management, Marketing and growth, AI and content creation, Apps and access; David 2026-12-05) covering HON's features (social media posting, Facebook and Google ads, an AI agent that plans and runs ads (David 2026-12-05; HighLevel lists Social Media Management and Ad Manager, no AI ad agent; Spark, Gymdesk and MyStudio list neither), belt testing, curriculum, leads, trials, memberships, classes and attendance, kiosk, parent portal, AI, texting, email, website builder, Google review requests, AI design studio, online family payments, member app, three languages). HON is ✓ on every row. David chose on a decision card to show online family payments and the family app as included before they are live (card option "Mark them included anyway", which named the false-advertising risk); this goes on the pre-launch risk list. Competitor marks: ✓ included in the plan shown, + extra cost (add-on, usage charge or price not published), – not listed on the company's own pages (Gymdesk llms.txt feature list, MyStudio product and pricing pages, Spark pricing/FAQ/feature pages, HighLevel pricing page). A legend under the chart; each mark has a screen-reader label. HON's website tick is backed by a Grow chapter line. Footnote says other companies' limited-time offers are not shown.

- **Chart:** horizontal bars (readable on a phone), width = price ÷ the highest price shown ($497). Values in the HTML before any script runs.
- **Chart table:** scrolls sideways on a phone with the first column fixed; real `<table>` with `scope` headers.
- **Footnote:** the pricing pages named and the date checked; processing, usage and tax not included; names are trademarks of their owners and HON OS is not connected with them.
- **Languages:** every phrase in the Korean and Spanish dictionaries. Product and plan names stay in English.
- **Tests** (`test/compare.test.mjs`): section sits right before pricing (was between pricing and FAQ until 2026-12-06); the six products and their prices; bar widths match prices; HON prices equal the pricing section; every competitor pricing page is named with the date, and there are no links out of the site; the table has the six feature rows with a cell per product; no superiority words; the old yearly chart is not in `src/`.
- **Out of scope:** redeploying the site (needs David's OK), the growth chart, the app's `/pricing` page.

Placement change (David, 2026-12-06, with a phone screenshot: "Bring this above pricing"): `#compare` now sits right before `#pricing` (after the Grow chapter), so visitors see the market comparison before HON's plans. Content unchanged. Test: compare sits between grow and pricing with no section in between.

## Student-growth calculator (2026-12-10, marketing plan free tool)
- Section `#calculator` right after "Real growth vs. HON OS". Six number boxes (students today, trial appointments a month,
  show-up %, join % of show-ups, leaving % a month, average monthly tuition), prefilled with the real school's averages.
- `src/calc.js` (versioned like the other scripts, no inline script): month by month for 12 months,
  students x (1 - leaving) + trials x show-up x join. "With HON OS" uses the estimate's printed assumptions (show-up +10
  points, leaving x 2.9/3.7, join unchanged). Shows both totals, the difference, extra monthly tuition at month 12, a
  12-month bar chart and new members a month. One button: Book a demo.
- Nothing typed is sent or stored; no email capture (a later step would need David's consent wording). Tests:
  `test/calculator.test.mjs`. Spec: `/mnt/project-files/website-calculator/SPEC.md`.

## Live demo page (2026-12-19)

Owner request (David, 2026-12-19): "Make separate page for demo". Visitors try the school app, the parent app and HON chat on sample data, and nothing is saved. Idea from a competitor that embeds try-it apps on its site.

**Spec**

- A separate page at `/live-demo/` ("Try HON OS live"). The app already has a "Book a demo" page at `app/demo`, so this page uses a different name and both stay.
- Three tabs, all running in the visitor's browser from one sample school ("Sample Martial Arts", made-up people, `555-01xx` phone numbers, `example.com` emails):
  1. **School app**: Dashboard (counts, today's classes, HON's morning note), Contacts (search, open a contact card, add a note), Leads board (move a lead to the next stage), Calendar (this week's classes, open a roster) and Check-in (tap students in).
  2. **Parent app**: a phone frame with Home (next class, belt progress), Book a class (book or cancel), Messages (send a message to the school) and Progress (stripes and attendance).
  3. **Ask HON**: a chat with suggested questions (who is past due, who hasn't been seen in two weeks, trials this week, today's classes, write a follow-up text). Answers are worked out from the sample school by fixed rules in `live-demo.js`. No AI model is called, and the page says so.
- Nothing is saved or sent: `live-demo.js` makes no network request and uses no storage (no `fetch`, `XMLHttpRequest`, `WebSocket`, `sendBeacon`, `localStorage`, `sessionStorage`, `indexedDB` or cookies). Reloading or "Reset demo" restores the sample school. There is no `<form>`: the text boxes are plain inputs handled by the script.
- Only features that exist in HON OS today are shown, with the same banned-claims rules as the rest of the site. Messages from the "school" in the parent app are labelled as demo replies.
- Korean and Spanish (2026-12-20, David): `/ko/live-demo/` and `/es/live-demo/`. Every word the demo shows goes through `t()`; translations for the shell and the demos live in `src/live-demo-text.js` (English text as key, `{name}` placeholders). The build and tests fail if a phrase lacks a Korean or Spanish translation or a translation drops a placeholder. Ask HON understands questions in all three languages. Dates, times and dollar amounts use the page language. Each home page links to the demo in its own language. Translations are Claude's and need a native-speaker read, like the rest of the KO/ES site.
- Linked from the home page hero ("Try the live demo") and the final call to action. Same header, footer, robots rule and Content-Security-Policy as the other pages: every script is a file, no inline handlers, no new hosts.
- Works with keyboard and screen readers (tabs use `role="tablist"`, live regions for chat and counts), on phones (390px) and desktops, and with reduced motion.

**Plan**

1. Tests first (`test/live-demo.test.mjs`): page builds with header/footer/robots/title, loads `live-demo.css`/`live-demo.js` with `?v=` hashes and no inline script, has the three tabs, the script has no network or storage calls, sample people use `555-01xx` and `example.com`, banned claims, home links (all three languages), sitemap entry, and the demo logic (`HONDemo` model: check-in, move lead, book class, add note, HON answers, reset) run in Node.
2. `src/live-demo.js` (model + UI, UMD like `calc.js`), `src/live-demo.css`, `scripts/live-demo.mjs` (page body, wrapped by `page()` from `blog.mjs`), build wiring, `pageGraph` kind `live-demo`.
3. Home page links plus KO/ES dictionary entries.
4. Browser check at 1440px and 390px with the site's CSP, screenshots to `/mnt/project-files/live-demo/`.
5. Independent review, PR. Deploying hon-website needs David's OK.

### Match the real apps (2026-12-23)
Owner (2026-12-23): "Demo is too different from actual thing." Spec and plan:
- **Parent app = the real app.** The HON Family app (apps/parent-mobile) is built for the web (react-native-web) and opens straight on its own made-up sample family (`web-demo.tsx`, `startInSample`). It has no HON API, no session, no push and no voice service: its only API is the in-memory sample, so nothing is saved or sent. The build is copied to `src/live-demo/parent-app/` by `npm run export:website-demo` (run it again after app changes; package assets move to `assets/modules` because git ignores `node_modules`). It mounts in a phone frame on the page (no iframe: the site CSP has `frame-ancestors 'none'`) and loads only when the Parent app tab opens. English only (KO/ES pages say so).
- **School app = drawn to look like the real one.** Same top menu (Dashboard, Ask HON, Calendar, Attendance, Contact list, Lead pipeline), page bar (school · section, page title, Big Button / Modern, search), the yellow sample banner, and the real pages' layouts: dashboard greeting with the HON orb and the eight AI teammates, "How can I help you today?", stat cards, lead outcomes, today's classes, newest leads; HON workspace; week calendar and roster; check-in; People table with All/Students/Trial/Prospects; lead pipeline with summary cards, four stage columns, Move to…, Call/Text (say the demo never calls or texts) and Book trial. Colours from packages/design-system tokens. Ask HON is in the school menu, so the page has two tabs.
- Sample family Mia and Leo Sample (parent Sam Sample) appear in both apps. Still no network, storage, AI model or inline script in the school demo.
- Tests: live-demo.test.mjs (bundle present and versioned, fonts/pictures copied, not loaded up front, contact filters, Move to…/Won/Lost and win rate, translations); parent-mobile sample-ui.test.tsx (`startInSample` opens the sample and never calls the live API). CI bundle check now also builds web.
