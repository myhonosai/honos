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

// Competitor list prices from each company's own pricing page, checked 5 December 2026 (SPEC.md).
const BARS = [
  { key: 'hon-founder', name: 'HON OS, Founder 50', price: 199.2, label: '$199.20' },
  { key: 'hon', name: 'HON OS', price: 249, label: '$249' },
  { key: 'highlevel', name: 'HighLevel', price: 97, label: '$97' },
  { key: 'spark', name: 'Spark Membership', price: 199, label: '$199' },
  { key: 'gymdesk', name: 'Gymdesk', price: 200, label: '$200' },
  { key: 'mindbody', name: 'Mindbody', price: 79, label: '$79' },
  { key: 'mystudio', name: 'MyStudio', price: 79, label: '$79' },
];
// Named as plain text: the site links only to its own pages and the app (see the link tests).
const SOURCES = {
  highlevel: 'gohighlevel.com/pricing',
  spark: 'sparkmembership.com/pricing',
  gymdesk: 'gymdesk.com/pricing',
  mindbody: 'mindbodyonline.com/business/pricing',
  mystudio: 'mystudio.io/pricing',
};
const FEATURES = ['Built for martial arts', 'AI assistant', 'Texting', 'Website', 'Payments', 'Mobile app'];

function bar(key) {
  const m = section.match(new RegExp(`<li[^>]*data-product="${key}"[^>]*>[\\s\\S]*?</li>`));
  assert.ok(m, `bar for ${key}`);
  return m[0];
}

test('the comparison sits after pricing and before the questions', () => {
  assert.ok(section, 'compare section exists');
  const at = (id) => html.indexOf(`id="${id}"`);
  assert.ok(at('pricing') < at('compare') && at('compare') < at('faq'));
});

test('shows a monthly list price bar for HON OS and each of the five competitors', () => {
  const keys = [...section.matchAll(/data-product="([a-z-]+)"/g)].map((m) => m[1]);
  assert.deepEqual(keys, BARS.map((b) => b.key));
  for (const b of BARS) {
    const li = bar(b.key);
    assert.ok(plain(li).startsWith(b.name), `${b.key} named ${b.name}`);
    assert.match(plain(li), new RegExp(`\\${b.label}(?![\\d.])`), `${b.key} shows ${b.label}`);
    const w = Number(li.match(/--w:([\d.]+)%/)?.[1]);
    assert.equal(w, Math.round((b.price / 249) * 1000) / 10, `${b.key} bar width matches its price`);
  }
  assert.match(plain(section), /a month/i);
  assert.doesNotMatch(plain(section), /a year|per year|yearly|annual/i, 'monthly comparison only');
});

test('HON prices in the comparison equal the pricing section', () => {
  for (const p of ['$249', '$199.20']) assert.ok(pricing.includes(p) && section.includes(p), p);
});

test('names the plan behind each competitor price and what is extra', () => {
  assert.match(plain(bar('highlevel')), /Starter/);
  assert.match(plain(bar('gymdesk')), /151.250 active members/);
  assert.match(plain(bar('gymdesk')), /\$240 with your own processor/);
  assert.match(plain(bar('mindbody')), /Starter/);
  assert.match(plain(bar('mindbody')), /by quote/);
  assert.match(plain(bar('mystudio')), /Essentials/);
  assert.match(plain(bar('mystudio')), /Growth \$159, Scale \$239/);
});

test('every competitor price names its own pricing page and the date it was checked', () => {
  const foot = section.match(/<p class="source"[\s\S]*?<\/p>/)?.[0] ?? '';
  for (const [key, url] of Object.entries(SOURCES)) assert.ok(plain(foot).includes(url), `${key} source named`);
  assert.doesNotMatch(section, /<a\b/, 'no links out of the site');
  assert.match(plain(foot), /5 December 2026/);
  assert.match(plain(foot), /trademarks of their owners/);
  assert.match(plain(foot), /not connected/);
});

test('feature table has the six rows with a cell for each product', () => {
  const table = section.match(/<table class="cmp"[\s\S]*?<\/table>/)?.[0] ?? '';
  assert.ok(table, 'feature table');
  const heads = [...table.match(/<thead>[\s\S]*?<\/thead>/)[0].matchAll(/<th scope="col"[^>]*>([\s\S]*?)<\/th>/g)].map((m) => plain(m[1]));
  assert.deepEqual(heads, ['Feature', 'HON OS', 'HighLevel', 'Spark Membership', 'Gymdesk', 'Mindbody', 'MyStudio']);
  const rows = [...table.matchAll(/<tr>\s*<th scope="row">([\s\S]*?)<\/th>([\s\S]*?)<\/tr>/g)];
  assert.deepEqual(rows.map((r) => plain(r[1])), ['Monthly price', ...FEATURES]);
  for (const r of rows) assert.equal((r[2].match(/<td\b/g) ?? []).length, 6, `${plain(r[1])} has six cells`);
  assert.match(section, /<div class="cmp-scroll" role="region" aria-label="[^"]+" tabindex="0">/);
});

test('HON cells claim only what the rest of the page already says', () => {
  const table = section.match(/<table class="cmp"[\s\S]*?<\/table>/)?.[0] ?? '';
  const honCells = [...table.matchAll(/<tr>\s*<th scope="row">[\s\S]*?<\/th>\s*<td[^>]*>([\s\S]*?)<\/td>/g)].map((m) => plain(m[1]));
  const row = (name) => honCells[['Monthly price', ...FEATURES].indexOf(name)];
  assert.match(row('Texting'), /no limit/i);
  assert.match(row('Texting'), /soon/i, 'texting is not claimed as live');
  assert.match(row('AI assistant'), /no per-message charge/i);
  assert.match(row('Payments'), /no HON fee/i);
  assert.match(row('Mobile app'), /soon/i, 'the family store app is not claimed as live');
});

test('fair wording: no superiority claims about competitors', () => {
  assert.doesNotMatch(plain(section), /\b(best|cheapest|beats?|better than|worse|#1|number one|hidden fees?)\b/i);
});

test('the old yearly cost chart is gone from the site source', () => {
  for (const f of readdirSync(src).filter((n) => /\.(html|js|json)$/.test(n))) {
    assert.doesNotMatch(readFileSync(join(src, f), 'utf8'), /What a year of HON OS/i, f);
  }
});
