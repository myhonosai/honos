// Live demo page (/live-demo/, owner request 2026-12-19): the school app, the parent app and HON chat run in the
// visitor's browser on a made-up sample school. Nothing is saved or sent, and no AI model is called.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, existsSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import vm from 'node:vm';
import { buildSite } from '../scripts/build.mjs';

const src = (f) => readFileSync(new URL(`../src/${f}`, import.meta.url), 'utf8');
const script = src('live-demo.js');
const sandbox = {};
vm.runInNewContext(script, { window: sandbox, globalThis: sandbox, Math, Date, Intl, Number, String, Array, Object, JSON });
const D = sandbox.HONDemo;
// A fixed visit day so the answers are stable: Wednesday 2026-12-16, 3:00 pm.
const DAY = new Date(2026, 11, 16, 15, 0, 0);

const out = mkdtempSync(join(tmpdir(), 'hon-website-demo-'));
buildSite({ outDir: out, env: { HON_WEBSITE_APP_URL: 'https://app.example.test', HON_WEBSITE_INDEXABLE: '1', HON_WEBSITE_ORIGIN: 'https://site.example.test' } });
process.on('exit', () => rmSync(out, { recursive: true, force: true }));
const read = (f) => readFileSync(join(out, f), 'utf8');
const page = read('live-demo/index.html');
const visible = (html) => html.replace(/<(script|style)[\s\S]*?<\/\1>/g, ' ').replace(/<[^>]+>/g, ' ').replace(/&amp;/g, '&').replace(/\s+/g, ' ');

const BANNED = [/\$149\b/, /\bCore\b/, /\bComplete\b/, /\bEssential\b/, /lifetime/i, /free months?/i, /available now/i, /\$15\b/,
  /payment processor of our own|hon pay\b/i, /\b\d[\d,]* (schools|students|members) (use|trust|run)/i, /texts? (a|per) month/i];

test('builds /live-demo/ as an English page with the site header, footer and robots rule', () => {
  assert.ok(existsSync(join(out, 'live-demo/index.html')));
  assert.match(page, /<html lang="en">/);
  assert.match(page, /<title>Try HON OS live \| HON OS<\/title>/);
  assert.match(page, /<meta name="description" content="[^"]{60,}"/);
  assert.match(page, /<meta name="robots" content="index, follow">/);
  assert.match(page, /<header>/);
  assert.match(page, /<footer>/);
  assert.match(page, /<link rel="canonical" href="https:\/\/site\.example\.test\/live-demo\/">/);
  assert.ok(read('sitemap.xml').includes('<loc>https://site.example.test/live-demo/</loc>'));
});

test('loads its own versioned stylesheet and script, and nothing inline', () => {
  assert.match(page, /<link rel="stylesheet" href="\/live-demo\.css\?v=[0-9a-f]{10}">/);
  assert.match(page, /<script src="\/live-demo\.js\?v=[0-9a-f]{10}" defer><\/script>/);
  const scripts = [...page.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/g)];
  for (const [, attrs, body] of scripts) {
    if (/type="application\/ld\+json"/.test(attrs)) continue;
    assert.match(attrs, /\ssrc="/, 'every script is a file (the CSP runs no inline script)');
    assert.equal(body.trim(), '');
  }
  assert.doesNotMatch(page, /\son[a-z]+="/i, 'no inline event handlers');
  assert.doesNotMatch(page, /<form\b|<iframe\b/i, 'no form and no embedded page');
});

test('shows the three demos as tabs and says nothing is saved and no AI model is called', () => {
  for (const id of ['school', 'parent', 'hon']) {
    assert.match(page, new RegExp(`role="tab"[^>]*aria-controls="demo-${id}"`), `${id} tab`);
    assert.match(page, new RegExp(`id="demo-${id}"[^>]*role="tabpanel"`), `${id} panel`);
  }
  const text = visible(page);
  assert.match(text, /nothing (you do )?is saved/i);
  assert.match(text, /sample school/i);
  assert.match(text, /no AI model/i);
  assert.match(page, /data-demo-reset/, 'has a reset button');
});

test('the script sends nothing and stores nothing', () => {
  for (const bad of [/\bfetch\s*\(/, /XMLHttpRequest/, /WebSocket/, /sendBeacon/, /localStorage/, /sessionStorage/, /indexedDB/, /document\.cookie/, /\beval\s*\(/, /new Function/, /\.innerHTML\s*=/, /importScripts/]) {
    assert.doesNotMatch(script, bad, `live-demo.js must not use ${bad}`);
  }
});

test('the sample school is made up: 555-01xx phones and example.com emails only', () => {
  const s = D.createState(DAY);
  assert.ok(s.contacts.length >= 12);
  for (const c of s.contacts) {
    if (c.phone) assert.match(c.phone, /^\(\d{3}\) 555-01\d{2}$/, `${c.name} phone`);
    if (c.email) assert.match(c.email, /@example\.com$/, `${c.name} email`);
  }
  const all = script + visible(page);
  for (const bad of BANNED) assert.doesNotMatch(all, bad, `must not say ${bad}`);
});

test('school app: check-in, move a lead and add a note change only the in-memory state', () => {
  const s = D.createState(DAY);
  const cls = D.todayClasses(s)[0];
  assert.ok(cls, 'there are classes today');
  const kid = cls.roster[0];
  assert.equal(D.isCheckedIn(s, cls.id, kid), false);
  D.checkIn(s, cls.id, kid);
  assert.equal(D.isCheckedIn(s, cls.id, kid), true);
  D.checkIn(s, cls.id, kid);
  assert.equal(D.isCheckedIn(s, cls.id, kid), false, 'tapping again undoes it');

  const lead = s.contacts.find((c) => c.stage === 'New');
  D.moveLead(s, lead.id);
  assert.equal(lead.stage, 'Trial booked');
  D.moveLead(s, lead.id); D.moveLead(s, lead.id);
  assert.equal(lead.stage, 'Enrolled');
  D.moveLead(s, lead.id);
  assert.equal(lead.stage, 'Enrolled', 'the last stage stays');

  const c = s.contacts[0];
  const before = c.notes.length;
  D.addNote(s, c.id, '  Asked about the summer camp  ');
  assert.equal(c.notes.length, before + 1);
  assert.equal(c.notes[0].text, 'Asked about the summer camp');
  D.addNote(s, c.id, '   ');
  assert.equal(c.notes.length, before + 1, 'empty notes are ignored');
  assert.equal(D.addNote(s, c.id, 'x'.repeat(600)).text.length, 280, 'notes are capped');

  const fresh = D.createState(DAY);
  assert.equal(fresh.contacts.find((x) => x.id === lead.id).stage, 'New', 'a new state is the untouched sample school');
});

test('dashboard counts come from the sample data', () => {
  const s = D.createState(DAY);
  const n = D.counts(s);
  assert.equal(n.active, s.contacts.filter((c) => c.status === 'active' || c.status === 'past_due').length);
  assert.equal(n.pastDue, s.contacts.filter((c) => c.status === 'past_due').length);
  assert.equal(n.trials, s.contacts.filter((c) => c.stage === 'Trial booked').length);
  assert.equal(n.notSeen, D.notSeen(s).length);
  assert.ok(n.pastDue > 0 && n.trials > 0 && n.notSeen > 0);
});

test('parent app: book and cancel a class, send a message that gets a labelled demo reply', () => {
  const s = D.createState(DAY);
  const open = D.parentClasses(s).find((c) => !c.booked);
  D.toggleBooking(s, open.id);
  assert.equal(D.parentClasses(s).find((c) => c.id === open.id).booked, true);
  D.toggleBooking(s, open.id);
  assert.equal(D.parentClasses(s).find((c) => c.id === open.id).booked, false);

  const before = s.messages.length;
  const reply = D.sendParentMessage(s, 'Can Mia come Saturday?');
  assert.equal(s.messages.length, before + 2);
  assert.equal(s.messages[before].from, 'parent');
  assert.equal(reply.from, 'school');
  assert.match(reply.text, /demo/i, 'the school reply says it is a demo reply');
  assert.equal(D.sendParentMessage(s, '  '), null);
});

test('Ask HON answers from the sample school by fixed rules', () => {
  const s = D.createState(DAY);
  const pastDue = D.ask(s, 'Who is past due?');
  for (const c of s.contacts.filter((x) => x.status === 'past_due')) assert.ok(pastDue.items.some((i) => i.includes(c.name)), `${c.name} listed`);
  const gone = D.ask(s, "Who hasn't been in for two weeks?");
  assert.equal(gone.items.length, D.notSeen(s).length);
  const trials = D.ask(s, 'Trials this week');
  assert.equal(trials.items.length, s.contacts.filter((c) => c.stage === 'Trial booked').length);
  const today = D.ask(s, "What classes are on today?");
  assert.equal(today.items.length, D.todayClasses(s).length);
  const text = D.ask(s, 'Write a follow-up text');
  assert.match(text.text, /review/i, 'a draft is never sent without review');
  const unknown = D.ask(s, 'What is the meaning of life?');
  assert.ok(unknown.suggestions.length >= 4, 'unknown questions list what the demo can answer');
  // Answers change when the visitor changes the sample school.
  D.moveLead(s, s.contacts.find((c) => c.stage === 'New').id);
  assert.equal(D.ask(s, 'Trials this week').items.length, trials.items.length + 1);
});

test('the home page links to the live demo in every language', () => {
  for (const f of ['index.html', 'ko/index.html', 'es/index.html']) {
    const html = read(f);
    assert.match(html, /<a class="btn[^"]*" href="\/live-demo\/"[^>]*>/, `${f} links to /live-demo/`);
  }
  assert.match(read('ko/index.html'), /href="\/live-demo\/" hreflang="en"/, 'the English-only page is marked as English');
});

test('the follow-up draft names a real upcoming class and the parent starts with a Little Dragons booking', () => {
  const s = D.createState(DAY);
  const draft = D.ask(s, 'Write a follow-up text').items[0];
  assert.match(draft, /class is (tomorrow|on (Mon|Tue|Wed|Thu|Fri|Sat|Sun), [A-Z][a-z]{2} \d{1,2}) at \d{1,2}:\d{2} (am|pm)\./);
  const booked = D.parentClasses(s).filter((c) => c.booked);
  assert.equal(booked.length, 1);
  assert.equal(booked[0].name, 'Little Dragons');
});
