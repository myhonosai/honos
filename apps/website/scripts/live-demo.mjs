// Builds the live demo pages: /live-demo/, /ko/live-demo/ and /es/live-demo/.
// The page shell is static HTML; src/live-demo.js draws the three demos (school app, parent app, Ask HON)
// from a made-up sample school held in the page's memory. Nothing is saved or sent, and no AI model is called.
// Korean and Spanish words, for the shell and the demos, live in src/live-demo-text.js (one file for both).
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import vm from 'node:vm';
import { page, base } from './blog.mjs';

export const DEMO_PATH = '/live-demo/';
export const DEMO_LANGS = ['en', 'ko', 'es'];

const TABS = [
  ['school', 'School app', 'What the owner and front desk use: dashboard, contacts, leads, calendar and check-in.'],
  ['parent', 'Parent app', 'What families use on their phones: book classes, see belt progress and message the school.'],
  ['hon', 'Ask HON', 'Ask HON questions about the school in plain words.'],
];

const version = (file) => createHash('sha256').update(readFileSync(file)).digest('hex').slice(0, 10);

/** The Korean and Spanish dictionaries from src/live-demo-text.js. */
export function demoText(srcDir) {
  const box = {};
  vm.runInNewContext(readFileSync(join(srcDir, 'live-demo-text.js'), 'utf8'), { window: box, globalThis: box });
  return box.HONDemoText;
}

function translator(text, lang) {
  return (s, vars = {}) => {
    if (lang === 'en') return s.replace(/\{(\w+)\}/g, (m, k) => vars[k] ?? m);
    const d = text[lang]?.[s];
    if (d === undefined) throw new Error(`live-demo-text.js: ${lang} has no translation for "${s}"`);
    return d.replace(/\{(\w+)\}/g, (m, k) => vars[k] ?? m);
  };
}

function main(lang, t) {
  const tabs = TABS.map(([id, label], i) => `<button type="button" role="tab" id="tab-${id}" aria-controls="demo-${id}" aria-selected="${i === 0}"${i === 0 ? '' : ' tabindex="-1"'}>${t(label)}</button>`).join('');
  const panels = TABS.map(([id, , about], i) => `<section id="demo-${id}" role="tabpanel" aria-labelledby="tab-${id}"${i === 0 ? '' : ' hidden'}>
      <p class="demo-about">${t(about)}</p>
      <div class="demo-stage demo-${id}" data-demo-app="${id}"></div>
    </section>`).join('\n    ');
  return `<section class="wrap live-demo" data-live-demo>
  <div class="demo-intro">
    <span class="label">${t('Live demo')}</span>
    <h1>${t('Try HON OS <em class="s">live</em>')}</h1>
    <p class="lede">${t('Click around the school app, the parent app and Ask HON. Everything runs in your browser on a made-up sample school, and nothing you do is saved or sent. Reload the page to start over.')}</p>
    <p class="mono demo-note">${t("Ask HON here answers from the sample school by fixed rules. No AI model is called in this demo. In HON OS, HON uses your school's own data.")}</p>
  </div>
  <div class="demo-bar">
    <div class="demo-tabs" role="tablist" aria-label="${t('Choose a demo')}">${tabs}</div>
    <button type="button" class="btn demo-reset" data-demo-reset>${t('Reset demo')}</button>
  </div>
  <p class="sr" role="status" aria-live="polite" data-demo-status></p>
  <noscript><p class="card demo-noscript">${t('The live demo needs JavaScript. You can still read about every feature on the <a href="{home}">home page</a>.', { home: `${base(lang)}/#school` })}</p></noscript>
  <div class="demo-panels">
    ${panels}
  </div>
  <aside class="card post-end demo-end">
    <h2>${t('Like what you see?')}</h2>
    <p>${t('See founder pricing, or talk with us about switching your school to HON OS.')}</p>
    <div class="cta-row"><a class="btn primary" href="${base(lang)}/#pricing">${t('See founder pricing')}</a><a class="btn" href="{{APP_URL}}/demo?lang=${lang}">${t('Book a demo')}</a></div>
  </aside>
</section>`;
}

/** Returns [{ file, html, kind }] for the live demo in every language, each wrapped in that language's header and footer. */
export function liveDemoPages({ homes, srcDir, app }) {
  const text = demoText(srcDir);
  const v = Object.fromEntries(['live-demo.css', 'live-demo-text.js', 'live-demo.js'].map((f) => [f, version(join(srcDir, f))]));
  return DEMO_LANGS.map((lang) => {
    const t = translator(text, lang);
    let html = page({
      lang, path: DEMO_PATH, title: `${t('Try HON OS live')} | HON OS`, ogType: 'website', home: homes[lang], main: main(lang, t),
      description: t('Try the HON OS school app, the parent app and Ask HON in your browser, on a made-up sample school. Nothing you do is saved or sent.'),
      langs: DEMO_LANGS, bodyClass: 'blog demo-page', langPath: (l) => `${base(l)}${DEMO_PATH}`,
    });
    html = html.replace('</head>', `<link rel="stylesheet" href="/live-demo.css?v=${v['live-demo.css']}">
<script src="/live-demo-text.js?v=${v['live-demo-text.js']}" defer></script>
<script src="/live-demo.js?v=${v['live-demo.js']}" defer></script>
</head>`).replaceAll('{{APP_URL}}', app);
    return { file: `${lang === 'en' ? '' : `${lang}/`}live-demo/index.html`, html, kind: 'live-demo' };
  });
}
