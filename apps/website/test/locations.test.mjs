// "More than one location?" in the Pricing chapter: per-location prices and a cost calculator.
// The prices printed on the page must match locations.js, and the first location must match the plan cards.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const src = readFileSync(new URL('../src/locations.js', import.meta.url), 'utf8');
const html = readFileSync(new URL('../src/index.html', import.meta.url), 'utf8');
const siteJs = readFileSync(new URL('../src/site.js', import.meta.url), 'utf8');
const css = readFileSync(new URL('../src/story.css', import.meta.url), 'utf8');
const sandbox = {}; vm.runInNewContext(src, { window: sandbox, globalThis: sandbox, Intl, Math, Number, isFinite, String });
const L = sandbox.HONLocations;
const block = html.match(/<div class="locs"[\s\S]*?<!-- \/locs -->/)?.[0] ?? '';
const usd = (cents) => '$' + (cents / 100).toLocaleString('en-US', { minimumFractionDigits: cents % 100 ? 2 : 0, maximumFractionDigits: 2 });

test('the first location is the plan price: $249 / $2,097, Founder $199.20 / $1,494', () => {
  assert.deepEqual({ ...L.location(0) }, { month: 24900, year: 209700, founderMonth: 19920, founderYear: 149400 });
});

test('Founder pays 20% less a month on every location; yearly keeps the first location ratios', () => {
  for (let i = 0; i < L.TIERS.length + 2; i++) {
    const p = L.location(i);
    assert.equal(p.founderMonth, p.month * 0.8, `founder month, location ${i + 1}`);
    assert.equal(p.founderYear, p.month * 6, `founder year, location ${i + 1}`);
    assert.equal(p.year, Math.round((p.month / 100) * 12 * 2097 / 2988) * 100, `year, location ${i + 1}`);
    assert.equal(p.year % 100, 0, 'yearly prices are whole dollars');
  }
});

test('owner price 2026-12-19: $197 a month ($1,659 a year) for every extra location; Founder $157.60 ($1,182)', () => {
  assert.deepEqual([...L.TIERS], [249, 197]);
  assert.deepEqual({ ...L.location(1) }, { month: 19700, year: 165900, founderMonth: 15760, founderYear: 118200 });
  assert.deepEqual({ ...L.location(9) }, { ...L.location(1) });
});

test('owner 2026-12-19: every location gets its own 12,000 credits a month', () => {
  assert.match(block, /its own 12,000 Creative Studio credits a month/);
});

test('every location after the first costs less, and the last price repeats', () => {
  for (let i = 1; i < L.TIERS.length; i++) assert.ok(L.TIERS[i] < L.TIERS[0]);
  assert.deepEqual({ ...L.location(L.TIERS.length + 5) }, { ...L.location(L.TIERS.length - 1) });
});

test('the total adds each location in order', () => {
  for (const n of [1, 2, 3, 7, 50]) {
    const q = L.quote(n);
    let m = 0, y = 0, fm = 0, fy = 0;
    for (let i = 0; i < n; i++) { const p = L.location(i); m += p.month; y += p.year; fm += p.founderMonth; fy += p.founderYear; }
    assert.deepEqual({ ...q }, { locations: n, month: m, year: y, founderMonth: fm, founderYear: fy });
  }
});

test('the location count is a whole number from 1 to 50', () => {
  for (const [given, want] of [[0, 1], [-4, 1], [2.7, 2], [51, 50], [1e9, 50], ['abc', 1], [NaN, 1], [Infinity, 1], ['3', 3]]) {
    assert.equal(L.count(given), want, String(given));
  }
});

test('the price table on the page matches locations.js, monthly and yearly', () => {
  assert.ok(block, 'the location block is in the Pricing chapter');
  const pricing = html.match(/<section id="pricing"[\s\S]*?<\/section>/)[0];
  assert.ok(pricing.includes(block));
  const rows = [...block.matchAll(/<tr data-loc-tier="(\d)">([\s\S]*?)<\/tr>/g)];
  assert.equal(rows.length, L.TIERS.length, 'one row per price step');
  for (const [, tier, row] of rows) {
    const p = L.location(Number(tier) - 1);
    const shown = [...row.matchAll(/<span data-show="(y|m)"><b>([^<]+)<\/b> <small>(a year|a month)<\/small><\/span>/g)].map((m) => [m[1], m[2], m[3]]);
    assert.deepEqual(shown, [
      ['y', usd(p.year), 'a year'], ['m', usd(p.month), 'a month'],
      ['y', usd(p.founderYear), 'a year'], ['m', usd(p.founderMonth), 'a month'],
    ], `row ${tier}`);
  }
});

test('the calculator starts at 3 locations and its printed totals match (works without JavaScript)', () => {
  const box = block.match(/<input [^>]*data-loc[^>]*>/)[0];
  assert.match(box, /type="number"/); assert.match(box, /min="1"/); assert.match(box, /max="50"/); assert.match(box, /value="3"/);
  const q = L.quote(3);
  const out = (name) => block.match(new RegExp(`data-loc-out="${name}">([^<]+)<`))[1];
  assert.equal(out('month'), usd(q.month));
  assert.equal(out('year'), usd(q.year));
  assert.equal(out('founder-month'), usd(q.founderMonth));
  assert.equal(out('founder-year'), usd(q.founderYear));
  assert.match(block, /aria-live="polite"/);
  assert.match(block, /Nothing you type leaves this page\./);
});

test('the calculator sends and stores nothing', () => {
  assert.doesNotMatch(src, /fetch\(|XMLHttpRequest|sendBeacon|localStorage|sessionStorage|document\.cookie/);
  assert.match(html, /<script src="\/locations\.js" defer><\/script>/);
});

test('the Yearly/Monthly switch also switches the location prices', () => {
  assert.match(block, /^<div class="locs" data-period="y"/, 'yearly shows first, like the plan cards');
  assert.match(siteJs, /\.locs\[data-period\]/);
  assert.match(css, /\.locs\[data-period="y"\] \[data-show="m"\],\.locs\[data-period="m"\] \[data-show="y"\]\{display:none\}/);
});
