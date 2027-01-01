import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync, statSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const src = join(root, 'src');
const html = readFileSync(join(src, 'index.html'), 'utf8');
const text = html
  .replace(/<script[\s\S]*?<\/script>/g, ' ')
  .replace(/<style[\s\S]*?<\/style>/g, ' ')
  .replace(/<[^>]+>/g, ' ')
  .replace(/&amp;/g, '&')
  .replace(/\s+/g, ' ');

/** Returns the markup of the element carrying data-agent="name". */
function agentCard(name) {
  const m = html.match(new RegExp(`<article[^>]*data-agent="${name}"[^>]*>[\\s\\S]*?</article>`));
  assert.ok(m, `card for ${name} is on the page`);
  return m[0];
}

test('shows the owner-approved prices', () => {
  for (const price of ['$249', '$2,097', '$199.20', '$1,494', '$30', '$60', '$120', '12,000']) {
    assert.ok(html.includes(price), `${price} is on the page`);
  }
  assert.match(text, /14-day free trial/i);
  assert.match(text, /no automatic charge/i);
  assert.match(text, /standard price/i, 'says a cancelled founder school returns at the standard price');
});

test('never shows retired plans or prices', () => {
  // $149 was the retired Core plan; it may appear only as an extra-location price in the "More than one location?" block.
  const outsideLocations = text.replace(/More than one location\?[\s\S]*?Nothing you type leaves this page\./, ' ');
  assert.ok(outsideLocations.length < text.length, 'the location block is on the page');
  for (const bad of [/\$149\b/, /\bCore\b/, /\bComplete\b/, /\bEssential\b/, /lifetime/i]) {
    assert.doesNotMatch(outsideLocations, bad);
  }
});

test('makes no claim the owner has not approved yet', () => {
  for (const bad of [
    /free months?/i, /available now/i, /\b\d+ (videos|images|avatars)\b/i, /\$15\b/,
    /\b\d[\d,]* (schools|students|members) (use|trust|run)/i, /texts? (a|per) month/i,
    /payment processor of our own|hon pay\b/i,
  ]) {
    assert.doesNotMatch(text, bad, `page must not say ${bad}`);
  }
});

test('marks every AI specialist as in the app now, since all eight answer in the live app', () => {
  for (const name of ['chad', 'marcus', 'claire', 'kai', 'maya', 'alex', 'jordan', 'lena']) {
    assert.match(agentCard(name), /data-status="live"/, `${name} is shown as live`);
    assert.match(agentCard(name), /in the app now/i, `${name} is shown as in the app now`);
    assert.doesNotMatch(agentCard(name), /at launch/i, `${name} no longer says at launch`);
    assert.doesNotMatch(agentCard(name), /coming soon|class="card mate later"/i, `${name} is no longer coming soon`);
  }
  // Only claim what the specialists do today: no staffing or merchandise work exists.
  assert.doesNotMatch(agentCard('jordan'), /staffing/i);
  assert.doesNotMatch(agentCard('lena'), /merchandise/i);
  assert.match(agentCard('hon'), /in the app now/i);
});

test('orders the AI team with HON first and Kai last', () => {
  const order = [...html.matchAll(/<article[^>]*data-agent="([a-z]+)"/g)].map((m) => m[1]);
  assert.deepEqual(order, ['hon', 'chad', 'marcus', 'alex', 'maya', 'jordan', 'claire', 'lena', 'kai']);
});

test('shows the billing, lead ads and campaign revenue features as built (0758-0765, live 2026-12)', () => {
  for (const built of ['Autopay with saved cards and failed-payment retries', 'Card-expiry notices, one payer for several students, sibling discounts',
    'Meta and Google lead ads straight into your CRM', 'Campaign-to-revenue reporting']) {
    assert.match(html, new RegExp(`<li>${built}</li>`));
  }
  assert.doesNotMatch(html, /<em>soon<\/em>/);
});

test('shows built features without a soon tag', () => {
  // Event slot booking (0261) and Creative Studio AI images and video are built and on.
  assert.match(html, /<li>Event and sale-day slot booking<\/li>/);
  assert.match(html, /<li>AI images and video<\/li>/);
  assert.doesNotMatch(html, /(Event and sale-day slot booking|AI images and video)<em>soon/);
});

test('collects no data: no forms and no email boxes', () => {
  assert.doesNotMatch(html, /<form\b/i);
  // The only inputs are the two calculators' number boxes, which never leave the page (calc.js and locations.js send and store nothing).
  const inputs = [...html.matchAll(/<input\b[^>]*>/gi)].map((m) => m[0]);
  assert.equal(inputs.length, 7);
  for (const input of inputs) assert.match(input, /^<input type="number" [^>]*(data-in="(students|trials|show|join|leave|tuition)"|data-loc)[^>]*>$/);
  assert.doesNotMatch(html, /type="(email|tel|text|password)"/i);
});

test('drops the design-review controls', () => {
  assert.doesNotMatch(html, /data-accent|class="switch"|Design direction/);
});

test('every link to the app goes through the build placeholder to an allowed page', () => {
  const appLinks = [...html.matchAll(/href="(\{\{APP_URL\}\}[^"]*)"/g)].map((m) => m[1]);
  assert.ok(appLinks.length >= 3, 'has start and sign-in links');
  for (const link of appLinks) {
    assert.ok(['{{APP_URL}}/account/start', '{{APP_URL}}/auth/login', '{{APP_URL}}/demo?lang=en'].includes(link), `${link} is allowed`);
  }
  assert.ok(appLinks.includes('{{APP_URL}}/account/start'));
  assert.ok(appLinks.includes('{{APP_URL}}/auth/login'));
  assert.doesNotMatch(html, /(href|src)="(https?:)?\/\//, 'loads nothing from other hosts (fonts are self-hosted)');
  assert.doesNotMatch(html, /href="\/pricing"|\/pricing"/, 'never links the old pricing page');
});

test('every in-page anchor points at an element that exists', () => {
  const ids = new Set([...html.matchAll(/\sid="([^"]+)"/g)].map((m) => m[1]));
  for (const [, id] of html.matchAll(/href="#([^"]*)"/g)) {
    assert.ok(id && ids.has(id), `#${id} exists`);
  }
});

test('every image exists and has alt text', () => {
  const imgs = [...html.matchAll(/<img\b[^>]*>/g)].map((m) => m[0]);
  assert.ok(imgs.length >= 4);
  for (const img of imgs) {
    const srcAttr = img.match(/src="([^"]+)"/)?.[1];
    assert.ok(srcAttr && !srcAttr.startsWith('data:'), 'image is a file, not inline data');
    assert.ok(existsSync(join(src, srcAttr.replace(/^\//, ''))), `${srcAttr} exists`);
    assert.match(img, /\salt="[^"]*"/, `${srcAttr} has alt`);
    assert.match(img, /\swidth="\d+"\s[^>]*height="\d+"|\sheight="\d+"\s[^>]*width="\d+"/, `${srcAttr} has a size`);
  }
});

test('has the basics a public page needs', () => {
  assert.match(html, /^<!doctype html>/i);
  assert.match(html, /<html lang="en">/);
  assert.match(html, /<meta name="viewport"/);
  assert.match(html, /<title>HON OS[^<]*<\/title>/);
  assert.match(html, /<meta name="description" content="[^"]{40,}"/);
  assert.match(html, /<meta name="robots" content="\{\{ROBOTS\}\}"/);
  for (const file of ['/fonts/geist-latin-400-normal.woff2']) assert.ok(existsSync(join(src, file)), `${file} exists`);
  for (const face of (readFileSync(join(src, 'styles.css'), 'utf8') + readFileSync(join(src, 'story.css'), 'utf8')).matchAll(/url\("\/(fonts\/[^"]+)"\)/g)) {
    assert.ok(existsSync(join(src, face[1])), `${face[1]} exists`);
  }
  for (const file of ['styles.css', 'story.css', 'boot.js', 'loader.js', 'story.js', 'site.js', 'favicon.svg']) {
    assert.ok(html.includes(file), `${file} is referenced`);
    assert.ok(existsSync(join(src, file)), `${file} exists`);
  }
});

test('presents online family tuition payments as included (owner decision, 2026-12-05)', () => {
  const pay = html.match(/<section id="payments"[\s\S]*?<\/section>/)?.[0];
  assert.ok(pay, 'payments section exists');
  assert.doesNotMatch(pay, /Families pay you directly/);
  assert.match(pay, /<li>Online tuition payments from families<\/li>/);
  assert.match(pay, /families can pay you online through that account/);
  assert.match(pay, /Record cash, check and card-terminal payments/);
  assert.match(pay, /<li>Autopay with saved cards[^<]*<\/li>/, 'autopay is built (0758-0761)');
  const faq = html.match(/<summary>Does HON take a cut of my tuition\?<\/summary><p>([^<]*)<\/p>/)?.[1] ?? '';
  assert.match(faq, /HON takes no fee on your tuition/);
  assert.doesNotMatch(faq, /coming soon|goes straight/i);
});

test('yearly savings are stated per plan and never rounded up to a false figure', () => {
  // $2,097 vs 12 x $249 = 29.82%; $1,494 vs 12 x $199.20 = 37.5%.
  assert.doesNotMatch(html, /30% or more|save 30%|30% off/i);
  assert.match(html, /\$2,097 a year, 29% less than paying \$249 monthly/);
  assert.match(html, /\$1,494 a year, 37% less than paying \$199\.20 monthly/);
});

test('states the 30-day money-back guarantee exactly as David decided (2026-11-12)', () => {
  const g = html.match(/<div class="card guarantee"[\s\S]*?<\/div>/)?.[0] ?? '';
  assert.match(g, /30-day money-back guarantee/);
  assert.match(g, /first payment/);
  assert.match(g, /monthly or yearly/);
  assert.match(g, /within 30 days/);
  assert.match(g, /founder spot isn't returned/);
  assert.doesNotMatch(text, /refund (any|every|all)|money back any time|no questions asked/i);
});

test('the trial includes the AI team and Creative Studio, with no promised counts', () => {
  assert.match(text, /Try the full AI team and Creative Studio free for 14 days\./);
});

test('texting is unlimited and included (live since 2026-12-05); nothing else is called unlimited', () => {
  assert.match(html, /<li>Unlimited texting included<\/li>/);
  const unlimited = [...text.matchAll(/unlimited[^.]*/gi)].map((m) => m[0]);
  for (const u of unlimited) assert.match(u, /^Unlimited texting included/i, `only texting is unlimited: "${u}"`);
});

test('briefing emails are live (0756, switched on 2026-12-07) and nothing is marked soon', () => {
  assert.match(html, /<b>Daily and weekly briefing<\/b><p>A summary of your school by email, every day or every week\.<\/p>/);
  assert.doesNotMatch(html, /soon-tag|coming soon/i);
});

test('Champions Club rewards use the general wording only', () => {
  // David's card 2026-12-06: general wording, no amounts and no soon tag.
  assert.match(html, /<li>Earn rewards for verified school referrals<\/li>/);
  assert.doesNotMatch(text, /\$100|free month|welcome credit/i);
});

test('photos are small WebP files with phone-sized copies', () => {
  const imgs = [...html.matchAll(/<img\b[^>]*>/g)].map((m) => m[0]);
  assert.ok(imgs.length >= 4);
  for (const img of imgs) {
    const srcAttr = img.match(/\ssrc="([^"]+)"/)[1];
    assert.match(srcAttr, /^\/assets\/[a-z0-9-]+-\d+\.webp$/, `${srcAttr} is WebP`);
    const set = img.match(/\ssrcset="([^"]+)"/)?.[1];
    assert.ok(set, `${srcAttr} has a srcset`);
    const entries = set.split(',').map((e) => e.trim().split(/\s+/));
    assert.ok(entries.length >= 2, `${srcAttr} offers more than one size`);
    for (const [file, w] of entries) {
      assert.match(w, /^\d+w$/);
      assert.match(file, /\.webp$/);
      const path = join(src, file.replace(/^\//, ''));
      assert.ok(existsSync(path), `${file} exists`);
      assert.ok(statSync(path).size <= 90 * 1024, `${file} is at most 90 KB`);
    }
    assert.ok(entries.some(([, w]) => parseInt(w, 10) <= 800), `${srcAttr} has a phone-sized copy`);
    assert.match(img, /\ssizes="[^"]+"/, `${srcAttr} tells the browser its display size`);
  }
  // The link-preview card is a JPEG on purpose (every share preview reads it); no photo is.
  const jpgs = readdirSync(join(src, 'assets')).filter((f) => /\.jpe?g$/i.test(f) && f !== 'og-hon-os-1200.jpg');
  assert.deepEqual(jpgs, [], 'no full-size JPEGs left in the site');
});

test('the headline font is preloaded and no unused font is declared', () => {
  const css = readFileSync(join(src, 'styles.css'), 'utf8');
  const preloads = [...html.matchAll(/<link rel="preload" href="([^"]+)" as="font"/g)].map((m) => m[1]);
  assert.ok(preloads.includes('/fonts/instrument-serif-latin-400-italic.woff2'), 'headline serif preloaded');
  for (const href of preloads) assert.ok(css.includes(`url("${href}")`), `${href} is a font the CSS uses`);
  assert.doesNotMatch(css, /geist-latin-700/, 'unused Geist bold is not declared');
});

test('the scroll story keeps to the site rules: no inline script, no blob media, works without motion', () => {
  const boot = readFileSync(join(src, 'boot.js'), 'utf8');
  const loader = readFileSync(join(src, 'loader.js'), 'utf8');
  const story = readFileSync(join(src, 'story.js'), 'utf8');
  const css = readFileSync(join(src, 'story.css'), 'utf8');
  assert.doesNotMatch(html, /<script(?![^>]*\ssrc=)[^>]*>/, 'every script is a file (CSP script-src self)');
  assert.match(html, /<head>[\s\S]*<script src="\/boot\.js"><\/script>[\s\S]*<\/head>/, 'boot.js runs before first paint');
  assert.doesNotMatch(loader + story, /createObjectURL|blob:/, 'no blob: media (CSP media falls back to self)');
  assert.match(boot, /prefers-reduced-motion: reduce/, 'reduced motion shows every scene finished');
  assert.match(boot, /setTimeout\([\s\S]*remove\('loading'\)/, 'page is never left covered if loader.js fails');
  assert.match(loader, /12000/, 'loading screen lifts within 12 seconds');
  assert.match(story, /classList\.contains\('story'\)/, 'scenes animate only when boot.js allowed motion');
  assert.match(css, /#loader\{[^}]*display:none/, 'loading screen is hidden without JavaScript');
  assert.match(css, /html\.story \.scene\{height:var\(--len/, 'scenes are tall only in story mode');
  for (const v of ['story-door-1280.mp4', 'story-door-720.mp4']) {
    assert.ok(html.includes(`/assets/${v}`), `${v} is used`);
    assert.ok(statSync(join(src, 'assets', v)).size <= 4 * 1024 * 1024, `${v} is at most 4 MB`);
  }
});

test('import wording covers CSV, Excel, paper copies and attendance cards, never CSV alone', () => {
  const move = html.match(/<b>Easy move-over<\/b><p>([\s\S]*?)<\/p>/)?.[1] ?? '';
  for (const word of [/CSV/, /Excel/, /paper/i, /attendance cards/i]) assert.match(move, word, `move-over card mentions ${word}`);
  const faq = html.match(/<summary>Can I move my students over\?<\/summary><p>([\s\S]*?)<\/p>/)?.[1] ?? '';
  for (const word of [/CSV/, /Excel/, /paper/i, /attendance cards/i]) assert.match(faq, word, `FAQ answer mentions ${word}`);
  assert.doesNotMatch(html, /with a CSV file\.|from a CSV file exported|guardians from CSV</, 'no CSV-only import wording left');
  assert.match(text, /Import students from CSV, Excel or paper/);
});

test('0775: book-a-demo opens the app form in the page language, and the founder counter starts hidden with the fixed text kept', () => {
  assert.ok((html.match(/href="\{\{APP_URL\}\}\/demo\?lang=en">Book a demo<\/a>/g) ?? []).length >= 2, 'hero and final chapter');
  assert.match(html, /<p class="spots" data-founder-spots data-url="\{\{APP_URL\}\}\/api\/v1\/public\/hon\/founder-spots" hidden><\/p>/);
  assert.match(html, /the first 50 schools pay \$199\.20 a month/);
  const site = readFileSync(new URL('../src/site.js', import.meta.url), 'utf8');
  assert.match(site, /credentials:"omit"/);
  assert.match(site, /\.catch\(function\(\)\{\}\)/);
  assert.doesNotMatch(site, /innerHTML/);
});
