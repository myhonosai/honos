// Builds the live demo page, /live-demo/ (English only for now, like the legal pages).
// The page shell is static HTML; src/live-demo.js draws the three demos (school app, parent app, Ask HON)
// from a made-up sample school held in the page's memory. Nothing is saved or sent, and no AI model is called.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { page, base } from './blog.mjs';

export const DEMO_PATH = '/live-demo/';
const TITLE = 'Try HON OS live';
const DESCRIPTION = 'Try the HON OS school app, the parent app and Ask HON in your browser, on a made-up sample school. Nothing you do is saved or sent.';

const TABS = [
  ['school', 'School app', 'What the owner and front desk use: dashboard, contacts, leads, calendar and check-in.'],
  ['parent', 'Parent app', 'What families use on their phones: book classes, see belt progress and message the school.'],
  ['hon', 'Ask HON', 'Ask HON questions about the school in plain words.'],
];

const version = (file) => createHash('sha256').update(readFileSync(file)).digest('hex').slice(0, 10);

function main(lang) {
  const tabs = TABS.map(([id, label], i) => `<button type="button" role="tab" id="tab-${id}" aria-controls="demo-${id}" aria-selected="${i === 0}"${i === 0 ? '' : ' tabindex="-1"'}>${label}</button>`).join('');
  const panels = TABS.map(([id, label, about], i) => `<section id="demo-${id}" role="tabpanel" aria-labelledby="tab-${id}"${i === 0 ? '' : ' hidden'}>
      <p class="demo-about">${about}</p>
      <div class="demo-stage demo-${id}" data-demo-app="${id}"></div>
    </section>`).join('\n    ');
  return `<section class="wrap live-demo" data-live-demo>
  <div class="demo-intro">
    <span class="label">Live demo</span>
    <h1>Try HON OS <em class="s">live</em></h1>
    <p class="lede">Click around the school app, the parent app and Ask HON. Everything runs in your browser on a made-up sample school, and nothing you do is saved or sent. Reload the page to start over.</p>
    <p class="mono demo-note">Ask HON here answers from the sample school by fixed rules. No AI model is called in this demo. In HON OS, HON uses your school's own data.</p>
  </div>
  <div class="demo-bar">
    <div class="demo-tabs" role="tablist" aria-label="Choose a demo">${tabs}</div>
    <button type="button" class="btn demo-reset" data-demo-reset>Reset demo</button>
  </div>
  <p class="sr" role="status" aria-live="polite" data-demo-status></p>
  <noscript><p class="card demo-noscript">The live demo needs JavaScript. You can still read about every feature on the <a href="${base(lang)}/#school">home page</a>.</p></noscript>
  <div class="demo-panels">
    ${panels}
  </div>
  <aside class="card post-end demo-end">
    <h2>Like what you see?</h2>
    <p>See founder pricing, or talk with us about switching your school to HON OS.</p>
    <div class="cta-row"><a class="btn primary" href="${base(lang)}/#pricing">See founder pricing</a><a class="btn" href="{{APP_URL}}/demo?lang=en">Book a demo</a></div>
  </aside>
</section>`;
}

/** Returns { file, html } for /live-demo/, wrapped in the English home page's header and footer. */
export function liveDemoPage({ home, srcDir, app }) {
  const css = version(join(srcDir, 'live-demo.css'));
  const js = version(join(srcDir, 'live-demo.js'));
  let html = page({
    lang: 'en', path: DEMO_PATH, title: `${TITLE} | HON OS`, description: DESCRIPTION, ogType: 'website', home,
    main: main('en'), langs: ['en'], bodyClass: 'blog demo-page', langPath: (l) => `${base(l)}/`,
  });
  html = html.replace('</head>', `<link rel="stylesheet" href="/live-demo.css?v=${css}">\n<script src="/live-demo.js?v=${js}" defer></script>\n</head>`)
    .replaceAll('{{APP_URL}}', app);
  return { file: 'live-demo/index.html', html, kind: 'live-demo' };
}
