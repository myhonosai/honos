// Live demo page (/live-demo/, owner request 2026-12-19; made to match the real apps 2026-12-23): the school app with
// Ask HON is drawn to look like the real HON OS app, and the parent app is the real HON Family app built for the web on
// its made-up sample family. Both run in the visitor's browser. Nothing is saved or sent, and no AI model is called.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, existsSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import vm from 'node:vm';
import { buildSite } from '../scripts/build.mjs';

const src = (f) => readFileSync(new URL(`../src/${f}`, import.meta.url), 'utf8');
const script = src('live-demo.js');
const textScript = src('live-demo-text.js');
const sandbox = {};
const ctx = { window: sandbox, globalThis: sandbox, Math, Date, Intl, Number, String, Array, Object, JSON };
vm.runInNewContext(textScript, ctx);
vm.runInNewContext(script, ctx);
const TEXT = sandbox.HONDemoText;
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
  assert.match(page, /<script src="\/live-demo-text\.js\?v=[0-9a-f]{10}" defer><\/script>\n<script src="\/live-demo\.js\?v=[0-9a-f]{10}" defer><\/script>/, 'words load before the demo');
  const scripts = [...page.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/g)];
  for (const [, attrs, body] of scripts) {
    if (/type="application\/ld\+json"/.test(attrs)) continue;
    assert.match(attrs, /\ssrc="/, 'every script is a file (the CSP runs no inline script)');
    assert.equal(body.trim(), '');
  }
  assert.doesNotMatch(page, /\son[a-z]+="/i, 'no inline event handlers');
  assert.doesNotMatch(page, /<form\b|<iframe\b/i, 'no form and no embedded page');
  assert.doesNotMatch(page, /parent-app\.js[^"]*"[^>]*><\/script>/, 'the parent app is not loaded until its tab opens');
});

test('shows the school app and the parent app as tabs and says nothing is saved and no AI model is called', () => {
  for (const id of ['school', 'parent']) {
    assert.match(page, new RegExp(`role="tab"[^>]*aria-controls="demo-${id}"`), `${id} tab`);
    assert.match(page, new RegExp(`id="demo-${id}"[^>]*role="tabpanel"`), `${id} panel`);
  }
  const text = visible(page);
  assert.match(text, /nothing (you do )?is saved/i);
  assert.match(text, /sample school/i);
  assert.match(text, /no AI model/i);
  assert.match(page, /data-demo-reset/, 'has a reset button');
});

test('the parent tab carries the real HON Family web build, versioned, with its pictures and fonts', () => {
  const m = page.match(/data-demo-app="parent" data-src="(\/live-demo\/parent-app\/parent-app\.js)\?v=([0-9a-f]{10})"/);
  assert.ok(m, 'parent panel names its versioned bundle');
  assert.match(page, /<div id="root" class="p-root">/, 'the app mounts inside the phone frame');
  const bundle = read('live-demo/parent-app/parent-app.js');
  assert.ok(bundle.length > 200_000, 'the real app bundle is there');
  assert.match(bundle, /SAMPLE FAMILY/, 'it is the sample-family build');
  assert.doesNotMatch(bundle, /assets\/node_modules\//, 'package assets live under assets/modules (git ignores node_modules)');
  const assets = [...new Set([...bundle.matchAll(/"(\/live-demo\/parent-app\/assets\/[^"]+\.(?:ttf|jpg|png))"/g)].map((x) => x[1]))];
  const fonts = assets.filter((a) => /Nunito_(400Regular|600SemiBold|700Bold|800ExtraBold|900Black)\./.test(a));
  const eian = assets.filter((a) => /\/eian\/chibi-ready\./.test(a));
  for (const a of [...fonts, ...eian]) assert.ok(existsSync(join(out, a)), `${a} is copied`);
  assert.equal(fonts.length, 5, 'the five Nunito weights the app loads');
  assert.equal(eian.length, 1, "Eian's picture");
});

test('the script sends nothing and stores nothing', () => {
  for (const bad of [/\bfetch\s*\(/, /XMLHttpRequest/, /WebSocket/, /sendBeacon/, /localStorage/, /sessionStorage/, /indexedDB/, /document\.cookie/, /\beval\s*\(/, /new Function/, /\.innerHTML\s*=/, /importScripts/]) {
    assert.doesNotMatch(script, bad, `live-demo.js must not use ${bad}`);
    assert.doesNotMatch(textScript, bad, `live-demo-text.js must not use ${bad}`);
  }
});

test('the sample school is made up: 555-01xx phones and example.com emails only', () => {
  const s = D.createState(DAY);
  assert.ok(s.contacts.length >= 12);
  for (const c of s.contacts) {
    if (c.phone) assert.match(c.phone, /^\(\d{3}\) 555-01\d{2}$/, `${c.name} phone`);
    if (c.email) assert.match(c.email, /@example\.com$/, `${c.name} email`);
  }
  const all = script + textScript + visible(page) + visible(read('ko/live-demo/index.html')) + visible(read('es/live-demo/index.html'));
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

  const lead = s.contacts.find((c) => c.stage === 'New lead');
  D.moveLead(s, lead.id);
  assert.equal(lead.stage, 'Contacted', 'one step along');
  D.moveLead(s, lead.id, 'Trial done');
  assert.equal(lead.stage, 'Trial done', 'Move to… picks any stage');
  D.moveLead(s, lead.id);
  assert.equal(lead.stage, 'Won', 'after Trial done comes Won');
  assert.equal(D.moveLead(s, lead.id, 'Enrolled forever'), null, 'unknown stages are refused');
  assert.equal(lead.stage, 'Won');
  assert.equal(D.moveLead(s, s.contacts[0].id, 'Won'), null, 'students are not leads');
  const n = D.counts(s), start = D.counts(D.createState(DAY));
  assert.equal(start.won, 1, 'the sample school starts with one won and one lost lead');
  assert.equal(start.winRate, 50);
  assert.equal(n.won, 2);
  assert.equal(n.winRate, 67);
  D.moveLead(s, s.contacts.find((c) => c.stage === 'New lead').id, 'Lost');
  assert.equal(D.counts(s).winRate, 50);

  const c = s.contacts[0];
  const before = c.notes.length;
  D.addNote(s, c.id, '  Asked about the summer camp  ');
  assert.equal(c.notes.length, before + 1);
  assert.equal(c.notes[0].text, 'Asked about the summer camp');
  D.addNote(s, c.id, '   ');
  assert.equal(c.notes.length, before + 1, 'empty notes are ignored');
  assert.equal(D.addNote(s, c.id, 'x'.repeat(600)).text.length, 280, 'notes are capped');

  const fresh = D.createState(DAY);
  assert.equal(fresh.contacts.find((x) => x.id === lead.id).stage, 'New lead', 'a new state is the untouched sample school');
});

test('contact list: filter chips and search work like the real People page', () => {
  const s = D.createState(DAY);
  const all = D.filterContacts(s, 'all', '');
  assert.equal(all.length, s.contacts.length);
  assert.deepEqual([...all.map((c) => c.name)], [...all.map((c) => c.name)].sort(), 'sorted by name');
  const kids = D.filterContacts(s, 'students', '');
  assert.ok(kids.length >= 10 && kids.every((c) => D.contactType(c) === 'Student'));
  const trial = D.filterContacts(s, 'trial', '');
  assert.deepEqual([...trial.map((c) => c.stage)].sort(), ['Trial booked', 'Trial booked', 'Trial done', 'Trial done']);
  assert.ok(D.filterContacts(s, 'prospects', '').every((c) => ['New lead', 'Contacted'].includes(c.stage)));
  assert.deepEqual([...D.filterContacts(s, 'all', 'sample').map((c) => c.name)], ['Leo Sample', 'Mia Sample'], 'the same family as the parent app');
  assert.equal(D.filterContacts(s, 'all', '555-0101').length, 1, 'search by phone');
  assert.equal(D.filterContacts(s, 'students', 'zzz').length, 0);
  for (const c of D.filterContacts(s, 'students', '').filter((x) => x.kind === 'student')) assert.ok(c.ends > s.today && c.age > 0, `${c.name} has an age and a membership end date`);
});

test('dashboard counts come from the sample data', () => {
  const s = D.createState(DAY);
  const n = D.counts(s);
  assert.equal(n.active, s.contacts.filter((c) => c.status === 'active' || c.status === 'past_due').length);
  assert.equal(n.pastDue, s.contacts.filter((c) => c.status === 'past_due').length);
  assert.equal(n.trials, s.contacts.filter((c) => c.stage === 'Trial booked').length);
  assert.equal(n.notSeen, D.notSeen(s).length);
  assert.equal(n.open, D.openLeads(s).length);
  assert.ok(n.pastDue > 0 && n.trials > 0 && n.notSeen > 0 && n.newLeads > 0);
  assert.equal(n.checkins, 0);
  const cls = D.todayClasses(s)[0];
  D.checkIn(s, cls.id, cls.roster[0]);
  assert.equal(D.counts(s).checkins, 1, "today's check-ins follow the attendance page");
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
  D.moveLead(s, s.contacts.find((c) => c.stage === 'Contacted').id);
  assert.equal(D.ask(s, 'Trials this week').items.length, trials.items.length + 1);
});

test('the home page links to the live demo in its own language', () => {
  assert.match(read('index.html'), /<a class="btn[^"]*" href="\/live-demo\/"[^>]*>Try the live demo</);
  for (const lang of ['ko', 'es']) {
    const html = read(`${lang}/index.html`);
    assert.match(html, new RegExp(`<a class="btn[^"]*" href="/${lang}/live-demo/">`), `${lang} home links to /${lang}/live-demo/`);
    assert.doesNotMatch(html, /href="\/live-demo\/"/);
  }
});

test('builds Korean and Spanish pages with the same tabs, scripts and language links', () => {
  for (const lang of ['ko', 'es']) {
    const html = read(`${lang}/live-demo/index.html`);
    assert.match(html, new RegExp(`<html lang="${lang}">`));
    assert.match(html, new RegExp(`<title>${TEXT[lang]['Try HON OS live']} \\| HON OS</title>`));
    assert.match(html, new RegExp(`<link rel="canonical" href="https://site\\.example\\.test/${lang}/live-demo/">`));
    for (const id of ['school', 'parent']) assert.match(html, new RegExp(`role="tab"[^>]*aria-controls="demo-${id}"`));
    assert.ok(html.includes(TEXT[lang]['The parent app is shown in English.']), 'says the parent app is in English');
    assert.match(html, /<script src="\/live-demo-text\.js\?v=[0-9a-f]{10}" defer>/);
    assert.ok(html.includes(TEXT[lang]['Reset demo']), 'shell is translated');
    assert.ok(html.includes(`href="https://app.example.test/demo?lang=${lang}"`), 'book-a-demo opens in the same language');
    assert.ok(html.includes(`href="/${lang}/#pricing"`));
    assert.ok(read('sitemap.xml').includes(`<loc>https://site.example.test/${lang}/live-demo/</loc>`));
    for (const l of ['en', 'ko', 'es']) assert.ok(html.includes(`hreflang="${l}" href="https://site.example.test/${l === 'en' ? '' : `${l}/`}live-demo/"`) || html.includes(`hreflang="${l}" href="${l === 'en' ? '' : `/${l}`}/live-demo/"`), `${lang} page links its ${l} version`);
  }
});

test('every word the demo shows has a Korean and a Spanish translation with the same placeholders', () => {
  const keys = new Set([...sandbox.HONDemo.VOCAB, ...sandbox.HONDemo.SUGGESTIONS, ...sandbox.HONDemo.STAGES]);
  for (const m of script.matchAll(/\bt(?:ranslate\((?:lang|LANG|langOf\(s\)),|\()"((?:[^"\\]|\\.)*)"/g)) keys.add(JSON.parse(`"${m[1]}"`));
  for (const m of script.matchAll(/t\([^()"]*\?"([^"]+)":(?:[^()"]*\?"([^"]+)":)?"([^"]+)"\)/g)) m.slice(1).filter(Boolean).forEach((k) => keys.add(k));
  for (const m of script.matchAll(/\["\w+","([^"]+)"(?:,"[^"]+")*\]/g)) keys.add(m[1]);
  // Labels written as [count, "label", "line under it", view] on the dashboard, and as [name, "what they do", picture].
  for (const m of script.matchAll(/\[n\.\w+,"([^"]+)","([^"]+)"/g)) { keys.add(m[1]); keys.add(m[2]); }
  for (const m of script.matchAll(/\["[A-Z][a-z]+","([^"]+)","[a-z]+"\]/g)) keys.add(m[1]);
  assert.ok(keys.size > 120, `found ${keys.size} phrases`);
  const holes = (s) => [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort().join(',');
  for (const lang of ['ko', 'es']) {
    const missing = [...keys].filter((k) => !(k in TEXT[lang]));
    assert.deepEqual(missing, [], `${lang} is missing translations`);
    for (const k of keys) assert.equal(holes(TEXT[lang][k]), holes(k), `${lang} "${k}" keeps its placeholders`);
  }
});

test('the demo works in Korean and Spanish: answers, dates and money in that language', () => {
  for (const lang of ['ko', 'es']) {
    const s = D.createState(DAY, lang);
    assert.equal(s.lang, lang);
    assert.equal(s.classes[0].label, TEXT[lang].Today);
    for (const q of D.SUGGESTIONS) {
      const a = D.ask(s, TEXT[lang][q]);
      assert.ok(!a.suggestions, `${lang} "${TEXT[lang][q]}" is understood`);
      assert.equal(a.text, D.ask(D.createState(DAY, lang), TEXT[lang][q]).text);
    }
    assert.equal(D.ask(s, TEXT[lang]['Who is past due?']).items.length, D.pastDue(s).length);
    assert.equal(D.ask(s, TEXT[lang]["Who hasn't been in for two weeks?"]).items.length, D.notSeen(s).length);
    assert.equal(D.ask(s, TEXT[lang]['Which trials are booked this week?']).items.length, 2);
    assert.match(D.ask(s, TEXT[lang]['Write a follow-up text']).items[0], new RegExp(TEXT[lang]['Want us to save a spot?'].replace(/[?¿]/g, '.')));
    assert.doesNotMatch(JSON.stringify(D.ask(s, TEXT[lang]['Who is past due?'])), /\{\w+\}/, 'no unfilled placeholder');
  }
  // English questions still work on the translated pages.
  assert.ok(!D.ask(D.createState(DAY, 'ko'), 'Who is past due?').suggestions);
});
