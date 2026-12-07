import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const src = join(root, 'src');
const html = readFileSync(join(src, 'index.html'), 'utf8');
const section = html.match(/<section id="compare"[\s\S]*?<\/section>/)?.[0] ?? '';
const pricing = html.match(/<section id="pricing"[\s\S]*?<\/section>/)?.[0] ?? '';
const plain = (s) => s.replace(/<[^>]+>/g, ' ').replace(/&amp;/g, '&').replace(/&ndash;/g, '–').replace(/\s+/g, ' ').trim();

// Each competitor's top published plan (owner, 2026-12-05), list prices from each company's own
// pricing page, checked 5 December 2026 (SPEC.md). Mindbody removed (owner, 2026-12-05).
const TOP = 497;
const BARS = [
  { key: 'hon-founder', name: 'HON OS, Founder 50', price: 199.2, label: '$199.20' },
  { key: 'hon', name: 'HON OS', price: 249, label: '$249' },
  { key: 'highlevel', name: 'HighLevel', price: 497, label: '$497' },
  { key: 'spark', name: 'Spark Membership', price: 199, label: '$199' },
  { key: 'gymdesk', name: 'Gymdesk', price: 240, label: '$240' },
  { key: 'mystudio', name: 'MyStudio', price: 239, label: '$239' },
];
// Named as plain text: the site links only to its own pages and the app (see the link tests).
const SOURCES = {
  highlevel: 'gohighlevel.com/pricing',
  spark: 'sparkmembership.com/pricing',
  gymdesk: 'gymdesk.com/pricing',
  mystudio: 'mystudio.io/pricing',
};
// Checkmark chart (owner, 2026-12-05): feature on the left, one mark per product; every HON
// feature is listed and HON is ✓ on every row (owner decision card, 2026-12-05).
// y = included in the plan shown, a = extra cost (add-on, usage charge or price not published), n = not listed.
const PRODUCTS = ['HON OS', 'HighLevel', 'Spark Membership', 'Gymdesk', 'MyStudio'];
// Grouped under four headings (owner, 2026-12-05).
const GROUPS = {
  'School management': {
    'Belt testing and promotions': ['y', 'n', 'y', 'y', 'y'],
    'Curriculum library': ['y', 'y', 'y', 'n', 'n'],
    'Memberships and recurring billing': ['y', 'y', 'y', 'y', 'y'],
    'Class schedule and attendance': ['y', 'n', 'y', 'y', 'y'],
    'Check-in kiosk': ['y', 'n', 'y', 'y', 'y'],
    'Online payments from families': ['y', 'y', 'y', 'y', 'y'],
  },
  'Marketing and growth': {
    'Lead pipeline': ['y', 'y', 'y', 'y', 'y'],
    'Trial class booking': ['y', 'y', 'y', 'y', 'y'],
    'Texting': ['y', 'a', 'y', 'a', 'a'],
    'Email marketing': ['y', 'a', 'y', 'y', 'y'],
    'Social media posting': ['y', 'y', 'n', 'n', 'n'],
    'Facebook and Google ads': ['y', 'y', 'n', 'n', 'n'],
    'Google review requests': ['y', 'y', 'n', 'y', 'n'],
    'Website builder': ['y', 'y', 'y', 'y', 'y'],
  },
  'AI and content creation': {
    'AI assistant': ['y', 'a', 'y', 'n', 'a'],
    'AI agent that plans and runs your ads': ['y', 'n', 'n', 'n', 'n'],
    'AI design studio with monthly credits': ['y', 'a', 'n', 'n', 'n'],
  },
  'Apps and access': {
    'Parent and family portal': ['y', 'y', 'y', 'y', 'y'],
    'Mobile app for members': ['y', 'a', 'y', 'a', 'y'],
    'English, Korean and Spanish': ['y', 'n', 'n', 'n', 'n'],
  },
};
const MATRIX = Object.assign({}, ...Object.values(GROUPS));
const MARK = { y: ['✓', 'Included'], a: ['+', 'Extra cost'], n: ['–', 'Not listed'] };

function bar(key) {
  const m = section.match(new RegExp(`<li[^>]*data-product="${key}"[^>]*>[\\s\\S]*?</li>`));
  assert.ok(m, `bar for ${key}`);
  return m[0];
}

test('the comparison sits right before pricing (owner, 2026-12-06)', () => {
  assert.ok(section, 'compare section exists');
  const at = (id) => html.indexOf(`id="${id}"`);
  assert.ok(at('grow') < at('compare') && at('compare') < at('pricing') && at('pricing') < at('faq'));
  assert.match(html, /<\/section>\s*<section id="pricing"/);
  assert.ok(html.slice(at('compare'), at('pricing')).split('<section').length === 2, 'nothing between compare and pricing');
});

test('shows a monthly list price bar for HON OS and each of the four competitors', () => {
  const keys = [...section.matchAll(/data-product="([a-z-]+)"/g)].map((m) => m[1]);
  assert.deepEqual(keys, BARS.map((b) => b.key));
  for (const b of BARS) {
    const li = bar(b.key);
    assert.ok(plain(li).startsWith(b.name), `${b.key} named ${b.name}`);
    assert.match(plain(li), new RegExp(`${b.label.replace('$', '\\$')}(?![\\d.])`), `${b.key} shows ${b.label}`);
    const w = Number(li.match(/--w:([\d.]+)%/)?.[1]);
    assert.equal(w, Math.round((b.price / TOP) * 1000) / 10, `${b.key} bar width matches its price`);
  }
  assert.match(plain(section), /a month/i);
  assert.doesNotMatch(plain(section), /a year|per year|yearly|annual/i, 'monthly comparison only');
});

test('HON prices in the comparison equal the pricing section', () => {
  for (const p of ['$249', '$199.20']) assert.ok(pricing.includes(p) && section.includes(p), p);
});

test("compares with each competitor's top published plan and says what is extra", () => {
  assert.match(plain(section), /top published plan/);
  assert.doesNotMatch(plain(section), /for one school with about 200/, 'the basis does not imply every plan is a one-school price');
  assert.match(plain(bar('highlevel')), /Founder plan, the top published plan, made for agencies and resellers with many client accounts/);
  assert.match(plain(bar('highlevel')), /Enterprise is priced by quote/);
  assert.match(plain(bar('highlevel')), /AI Employee is still an add-on/);
  assert.match(plain(bar('gymdesk')), /priced by size: Large Gym plan for 151.250 active members with your own processor/);
  assert.match(plain(bar('gymdesk')), /\$200 with Gymdesk Payments/);
  assert.match(plain(bar('mystudio')), /Scale plan, the top plan/);
});

test('every competitor price names its own pricing page and the date it was checked', () => {
  const foot = section.match(/<p class="source"[\s\S]*?<\/p>/)?.[0] ?? '';
  for (const [key, url] of Object.entries(SOURCES)) assert.ok(plain(foot).includes(url), `${key} source named`);
  assert.doesNotMatch(section, /<a\b/, 'no links out of the site');
  assert.match(plain(foot), /5 December 2026/);
  assert.match(plain(foot), /trademarks of their owners/);
  assert.match(plain(foot), /not connected/);
});

test('feature chart: features on the left, a checkmark-style mark for each product', () => {
  const table = section.match(/<table class="cmp"[\s\S]*?<\/table>/)?.[0] ?? '';
  assert.ok(table, 'feature chart');
  const heads = [...table.match(/<thead>[\s\S]*?<\/thead>/)[0].matchAll(/<th scope="col"[^>]*>([\s\S]*?)<\/th>/g)].map((m) => plain(m[1]));
  assert.deepEqual(heads, ['Feature', ...PRODUCTS]);
  const rows = [...table.matchAll(/<tr>\s*<th scope="row">([\s\S]*?)<\/th>([\s\S]*?)<\/tr>/g)];
  assert.deepEqual(rows.map((r) => plain(r[1])), Object.keys(MATRIX));
  for (const r of rows) {
    const cells = [...r[2].matchAll(/<td class="(?:us )?(y|a|n)">([\s\S]*?)<\/td>/g)];
    assert.deepEqual(cells.map((c) => c[1]), MATRIX[plain(r[1])], `${plain(r[1])} marks`);
    for (const [, v, inner] of cells) {
      assert.equal(inner, `<i aria-hidden="true">${MARK[v][0]}</i><span class="sr">${MARK[v][1]}</span>`, `${plain(r[1])} ${v} mark has a screen-reader label`);
    }
  }
  const order = [...table.matchAll(/<tr class="grp"><th scope="colgroup" colspan="6">([^<]+)<\/th><\/tr>|<th scope="row">([^<]+)<\/th>/g)].map((m) => m[1] ? `# ${m[1]}` : m[2]);
  assert.deepEqual(order, Object.entries(GROUPS).flatMap(([g, rows]) => [`# ${g}`, ...Object.keys(rows)]), 'rows sit under their headings');
  assert.match(section, /<div class="cmp-scroll" role="region" aria-label="[^"]+" tabindex="0">/);
  const legend = plain(section.match(/<ul class="cmp-key"[\s\S]*?<\/ul>/)?.[0] ?? '');
  for (const v of ['y', 'a', 'n']) assert.ok(legend.includes(MARK[v][1]), `legend explains ${MARK[v][1]}`);
});

test('HON lists every feature with a check, and Mindbody is no longer compared', () => {
  for (const f of Object.keys(MATRIX)) assert.equal(MATRIX[f][0], 'y', f);
  assert.doesNotMatch(section, /mindbody/i);
});

test('fair wording: no superiority claims about competitors', () => {
  assert.doesNotMatch(plain(section), /\b(best|cheapest|beats?|better than|worse|#1|number one|hidden fees?)\b/i);
});

test('the old yearly cost chart is gone from the site source', () => {
  for (const f of readdirSync(src).filter((n) => /\.(html|js|json)$/.test(n))) {
    assert.doesNotMatch(readFileSync(join(src, f), 'utf8'), /What a year of HON OS/i, f);
  }
});
