import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildSite, LANGUAGES } from '../scripts/build.mjs';
import { phrases } from '../scripts/i18n.mjs';
import { signupButtons } from '../scripts/signup.mjs';
const withoutCalculator = (html) => html.replace(/<input type="number" [^>]*(?:data-in="(?:students|trials|show|join|leave|tuition)"|data-loc)[^>]*>/g, ''); // the calculators' boxes never leave the page


const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const english = readFileSync(join(root, 'src', 'index.html'), 'utf8');
const out = mkdtempSync(join(tmpdir(), 'hon-website-i18n-'));
buildSite({ outDir: out, env: { HON_WEBSITE_APP_URL: 'https://app.example.test' } });
process.on('exit', () => rmSync(out, { recursive: true, force: true }));
const page = (lang) => readFileSync(join(out, lang === 'en' ? '' : lang, 'index.html'), 'utf8');
const visible = (html) => html.replace(/<(script|style)[\s\S]*?<\/\1>/g, ' ').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');

// Words each language uses for the status labels and for claims the owner has not approved.
const WORDS = {
  ko: { soon: /곧 제공/, launch: /출시와 함께|함께 출시/, banned: [/평생/, /무료 \d+개월/, /지금 이용 가능/, /\d+개의? (영상|이미지)/], guarantee: /30일 환불 보장/, texting: /문자 무제한 포함/ },
  es: { soon: /próximamente/, launch: /en el lanzamiento|llega con hon os/, banned: [/de por vida/i, /meses gratis/i, /disponible ahora/i, /(?<![\d$.,])\d+ (videos|imágenes)/i], guarantee: /Garantía de devolución de 30 días/, texting: /Mensajes de texto ilimitados incluidos/ },
};

for (const lang of LANGUAGES) {
  const dict = JSON.parse(readFileSync(join(root, 'src', 'i18n', `${lang}.json`), 'utf8'));

  test(`${lang}: the dictionary covers every English phrase and has no stale entries`, () => {
    // Both the pre-launch and the launch wording of the sign-up buttons need translations.
    const needed = [...new Set([...phrases(signupButtons(english, false)), ...phrases(english)])];
    assert.deepEqual(needed.filter((k) => !(k in dict)), [], 'missing translations');
    assert.deepEqual(Object.keys(dict).filter((k) => !needed.includes(k)), [], 'stale translations');
  });

  test(`${lang}: whole-sentence translations keep their inline markup`, () => {
    for (const [key, val] of Object.entries(dict)) {
      const tags = (s) => (s.match(/<\/?(em|b)\b/g) ?? []).sort().join();
      assert.equal(tags(val), tags(key), `markup kept in "${val}"`);
    }
  });

  test(`${lang}: page is marked with its language and current link`, () => {
    const html = page(lang);
    assert.match(html, new RegExp(`<html lang="${lang}">`));
    assert.match(html, new RegExp(`data-lang="${lang}" aria-current="page"`));
    assert.doesNotMatch(html, /data-lang="en" aria-current/);
  });

  test(`${lang}: same prices, links and status labels as English`, () => {
    const html = page(lang), text = visible(html);
    for (const price of ['$249', '$2,097', '$199.20', '$1,494', '$30', '$60', '$120', '12,000']) assert.ok(html.includes(price), price);
    assert.ok(html.includes('href="#pricing"'));
    assert.ok(html.includes('href="https://app.example.test/auth/login"'));
    for (const m of html.matchAll(/<article[^>]*data-status="(soon|launch)"[^>]*>[\s\S]*?<\/article>/g)) {
      assert.match(m[0], WORDS[lang][m[1]], `${lang} card labelled ${m[1]}`);
    }
    // $149 was the retired Core plan; it may appear only as an extra-location price inside the locations block.
    const outsideLocations = visible(html.replace(/<div class="locs"[\s\S]*?<!-- \/locs -->/, ' '));
    assert.ok(outsideLocations.length < text.length, 'the location block is on the page');
    for (const bad of [/\$149\b/, /\bCore\b/, /\bComplete\b/, /\bEssential\b/, ...WORDS[lang].banned]) assert.doesNotMatch(outsideLocations, bad);
    assert.doesNotMatch(withoutCalculator(html), /<form\b|<input\b/i);
    assert.match(text, WORDS[lang].guarantee);
    assert.match(text, WORDS[lang].texting);
  });
}

test('English page marks English as current', () => {
  assert.match(page('en'), /data-lang="en" aria-current="page"/);
});
