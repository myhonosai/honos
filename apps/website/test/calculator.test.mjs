// Student-growth calculator (marketing plan free tool): the math is the page's own estimate model, inputs are clamped,
// and the tool sends and stores nothing.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const src = readFileSync(new URL('../src/calc.js', import.meta.url), 'utf8');
const html = readFileSync(new URL('../src/index.html', import.meta.url), 'utf8');
const sandbox = {}; vm.runInNewContext(src, { window: sandbox, globalThis: sandbox, Intl, Math, Number, isFinite });
const C = sandbox.HONCalc;

test('the model is the page estimate: leave, then join, month by month for 12 months', () => {
  const r = C.project({ students: 100, trials: 20, show: 50, join: 50, leave: 5, tuition: 100 });
  let s = 100; for (let m = 0; m < 12; m++) s = s * 0.95 + 5;
  assert.equal(r.now.path.length, 12);
  assert.ok(Math.abs(r.now.end - s) < 1e-9);
  assert.equal(r.now.joins, 5);
  // With HON OS: show-up +10 points, leaving x 2.9/3.7, joining unchanged.
  let h = 100; const leave = 5 * 2.9 / 3.7; for (let m = 0; m < 12; m++) h = h * (1 - leave / 100) + 20 * 0.6 * 0.5;
  assert.ok(Math.abs(r.hon.end - h) < 1e-9);
  assert.equal(r.extra, Math.round(h) - Math.round(s));
  assert.equal(r.extraTuition, r.extra * 100);
  assert.ok(r.extra > 0);
});

test('the printed assumptions match the estimate section above', () => {
  assert.equal(C.SHOW_LIFT, 10);
  assert.ok(Math.abs(3.7 * C.LEAVE_FACTOR - 2.9) < 1e-12);
  const text = html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
  assert.match(text, /assume reminders lift show-ups to 60% and absence alerts cut leaving to 2\.9% a month/);
  assert.match(text, /trial reminders add 10 points to the show-up rate, and absence alerts cut the leaving rate by about a fifth \(3\.7% becomes 2\.9%\)/);
  for (const [name, value] of [['students', '100'], ['trials', '26'], ['show', '50'], ['join', '66'], ['leave', '3.7'], ['tuition', '150']])
    assert.match(html, new RegExp(`value="${value.replace('.', '\\.')}" data-in="${name}"`), name);
});

test('inputs are clamped: no negatives, no show-up over 100%, nothing that is not a number', () => {
  const r = C.project({ students: -5, trials: 'x', show: 95, join: 140, leave: 99, tuition: 1e9 });
  assert.deepEqual({ ...r.input }, { students: 0, trials: 0, show: 95, join: 100, leave: 30, tuition: 1000 });
  assert.equal(C.project({ students: 10, trials: 10, show: 95, join: 100, leave: 0, tuition: 0 }).hon.joins, 10, 'show-up stops at 100%');
  assert.equal(C.project({}).extra, 0);
});

test('the tool sends and stores nothing, and every box is a bounded number', () => {
  assert.doesNotMatch(src, /fetch|XMLHttpRequest|sendBeacon|localStorage|sessionStorage|cookie|WebSocket|\.submit\(/);
  for (const [name, [lo, hi]] of Object.entries(C.LIMITS))
    assert.match(html, new RegExp(`<input type="number" [^>]*min="${lo}" max="${hi}"[^>]*data-in="${name}">`), name);
  assert.match(html, /<script src="\/calc\.js" defer><\/script>/);
  assert.doesNotMatch(html.match(/<section class="chart-sec calc-sec" id="calculator">[\s\S]*?<\/section>/)[0], /<script|on[a-z]+="/i, 'no inline script (CSP)');
});
