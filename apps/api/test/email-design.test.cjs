const { test } = require('node:test');
const assert = require('node:assert/strict');
const { SendGridEmailProvider } = require('../dist/communication/delivery/sendgrid-email-provider.js');
const { emailDesignLines, renderEmailWithPictures } = require('../dist/communication/delivery/email-pictures.js');
const all = (body) => emailDesignLines(body, body);
const { parseEmailBlocks, serializeEmailBlocks, emailBodyHasDesign, emailButtonUrl } = require('@hon/contracts');

// Email designer M1: heading, button and divider lines in a school email become HTML; the body stays plain text lines.
const A = '3f0c8d0e-4b8a-4c1e-9b7a-2d6f5e4c3b2a';
const TOKEN = 'T'.repeat(43);
const ORIGIN = 'https://app.example.test';
const picture = { assetId: A, kind: 'IMAGE', token: TOKEN, title: 'Mat', width: 1200, height: 800 };
const approved = { SENDGRID_API_KEY: 'SG.test', HON_EMAIL_FROM: 'notices@hon.example', HON_EMAIL_SEND_APPROVED: 'true', HON_PUBLIC_ORIGIN: ORIGIN };
const request = (over = {}) => ({
  deliveryId: '11111111-1111-4111-8111-111111111111', messageId: '55555555-5555-4555-8555-555555555555',
  organizationId: '33333333-3333-4333-8333-333333333333', schoolId: '44444444-4444-4444-8444-444444444444',
  channel: 'EMAIL', recipientAddress: 'ada@example.test', schoolName: 'Day School', attempt: 1,
  content: '# Belt test <Saturday>\n\nHi Ada,\nBring your gi & water.\n\n---\n\n[Sign up now](https://app.example.test/checkout/' + 'a1'.repeat(24) + ')', ...over,
});

test('blocks read and write the body lines, and a body reads back as the same blocks', () => {
  const body = `# Spring belt test\n\nHi {{first_name}},\nSee you there.\n\n{{picture:${A}}}\n\n{{video:${A}}}\n\n---\n\n[Book a spot](https://example.test/book?x=1)`;
  const blocks = parseEmailBlocks(body);
  assert.deepEqual(blocks.map(b => b.kind), ['HEADING', 'TEXT', 'PICTURE', 'VIDEO', 'DIVIDER', 'BUTTON']);
  assert.deepEqual(blocks[1], { kind: 'TEXT', text: 'Hi {{first_name}},\nSee you there.' });
  assert.deepEqual(blocks[5], { kind: 'BUTTON', label: 'Book a spot', url: 'https://example.test/book?x=1' });
  assert.equal(serializeEmailBlocks(blocks), body);
  assert.deepEqual(parseEmailBlocks(serializeEmailBlocks(blocks)), blocks);
  // Old plain bodies are one text block per paragraph.
  assert.deepEqual(parseEmailBlocks('Hi\nthere\n\nBye'), [{ kind: 'TEXT', text: 'Hi\nthere' }, { kind: 'TEXT', text: 'Bye' }]);
});

test('a heading or button that would not read back is written as plain text; empty blocks are left out', () => {
  assert.equal(serializeEmailBlocks([{ kind: 'BUTTON', label: 'Go', url: 'http://plain.test' }]), 'Go: http://plain.test');
  assert.equal(serializeEmailBlocks([{ kind: 'BUTTON', label: 'Go', url: 'javascript:alert(1)' }]), 'Go: javascript:alert(1)');
  assert.equal(serializeEmailBlocks([{ kind: 'BUTTON', label: '[Go]\nnow', url: 'https://a.test' }]), '[Go now](https://a.test)');
  assert.equal(serializeEmailBlocks([{ kind: 'HEADING', text: 'x'.repeat(150) }]), `# ${'x'.repeat(100)}`);
  assert.equal(serializeEmailBlocks([{ kind: 'HEADING', text: ' ' }, { kind: 'TEXT', text: '\n\n' }, { kind: 'BUTTON', label: '', url: '' }]), '');
  assert.equal(emailButtonUrl(' https://a.test/x '), 'https://a.test/x');
  for (const bad of ['http://a.test', 'https://a.test/"><script>', 'https://a .test', `https://${'a'.repeat(500)}.test`]) assert.equal(emailButtonUrl(bad), null, bad);
  assert.equal(emailBodyHasDesign('Hi\n# not at start? yes it is'), true);
  assert.equal(emailBodyHasDesign('Hi\n#nospace\n[x] (https://a.test)\n----'), false);
});

test('heading, divider and button lines become HTML; the text part reads naturally; everything is escaped', () => {
  const { text, html } = renderEmailWithPictures(request().content, [], ORIGIN, all(request().content));
  assert.equal(text, 'Belt test <Saturday>\n\nHi Ada,\nBring your gi & water.\n\n---\n\nSign up now: https://app.example.test/checkout/' + 'a1'.repeat(24));
  assert.match(html, /<h2 [^>]*>Belt test &lt;Saturday&gt;<\/h2>/);
  assert.match(html, /<hr /);
  assert.match(html, new RegExp(`<a href="${ORIGIN}/checkout/${'a1'.repeat(24)}" style="[^"]*background:#1f2933[^"]*">Sign up now</a>`));
  assert.equal(html.includes('<script'), false);
  // Any https button link is allowed; it is escaped into the attribute.
  const other = renderEmailWithPictures('[Our site](https://dojo.example/?a=1&b=2)', [], ORIGIN, new Set([0])).html;
  assert.ok(other.includes('href="https://dojo.example/?a=1&amp;b=2"'));
  // Pictures still work beside design lines.
  assert.match(renderEmailWithPictures(`# Hi\n{{picture:${A}}}`, [picture], ORIGIN, new Set([0])).html, /<h2 [\s\S]*<img src=/);
  // Without design lines the same text stays a paragraph.
  assert.equal(renderEmailWithPictures(request().content, [], ORIGIN).html.includes('<h2'), false);
});

test('a school email blast with design lines gets a designed HTML part even without pictures; a plain one gets only its words as HTML (0792)', () => {
  const provider = new SendGridEmailProvider(() => approved, async () => { throw new Error('no network'); });
  const designed = provider.requestBody(request({ designTemplate: request().content }));
  assert.deepEqual(designed.content.map(c => c.type), ['text/plain', 'text/html']);
  assert.match(designed.content[1].value, /<h2 /);
  const plain = provider.requestBody(request({ designTemplate: 'Hi {{first_name}},\nSee you.', content: 'Hi Ada,\nSee you.' }));
  assert.deepEqual(plain.content[0], { type: 'text/plain', value: 'Hi Ada,\nSee you.' });
  assert.equal(plain.content[1].value.includes('<h2'), false); assert.ok(plain.content[1].value.includes('Hi Ada,<br>'));
});

test('0731: any other school email has no design, so outside text on its own line never becomes a styled button or heading', () => {
  const provider = new SendGridEmailProvider(() => approved, async () => { throw new Error('no network'); });
  const pasted = '# Urgent\n\n[Pay now](https://evil.example/pay)\n\n---';
  for (const over of [{}, { designTemplate: null }, { designTemplate: 7 }]) {
    const body = provider.requestBody(request({ ...over, content: pasted }));
    assert.deepEqual(body.content[0], { type: 'text/plain', value: pasted }, JSON.stringify(over));
    // 0792: the HTML copy is the same words, escaped; no heading, no button, no divider.
    const html = body.content[1].value;
    assert.ok(html.includes('# Urgent') && !/<h2|<hr|<table|background/.test(html), html);
  }
});

test('0731: only lines the saved blast body has as design lines are drawn; a filled merge value never becomes a button or heading', () => {
  const provider = new SendGridEmailProvider(() => approved, async () => { throw new Error('no network'); });
  const template = '# Hi {{first_name}}\n\n{{first_name}}\n\n[Book a class](https://dojo.example/book)';
  const content = '# Hi Ada\n\n[Pay now](https://evil.example/pay)\n\n[Book a class](https://dojo.example/book)';
  assert.deepEqual([...emailDesignLines(content, template)], [0, 4]);
  const html = provider.requestBody(request({ designTemplate: template, content })).content[1].value;
  assert.match(html, /<h2 [^>]*>Hi Ada<\/h2>/);
  assert.ok(html.includes('href="https://dojo.example/book"'));
  assert.equal(html.includes('href="https://evil.example/pay"'), false);
  assert.ok(html.includes('[Pay now](https://evil.example/pay)'));
  // A filled value that adds a line, or a tag-free line that differs, means the lines no longer match: nothing is design.
  assert.equal(emailDesignLines('# Hi Ada\n# Boss\n\n[Book a class](https://dojo.example/book)', '# Hi {{first_name}}\n\n[Book a class](https://dojo.example/book)').size, 0);
  assert.equal(emailDesignLines('# Hi\n[Book](https://evil.example)', '# Hi\n[Book](https://dojo.example)').size, 0);
  assert.equal(emailDesignLines(content, undefined).size, 0);
  // A merge tag inside a saved button link never fills a button's link: that line stays a paragraph.
  assert.equal(emailDesignLines('[Book](https://dojo.example/x)', '[Book](https://dojo.example/{{first_name}})').size, 0);
  assert.equal(emailDesignLines('[Hi Ada](https://dojo.example/b)', '[Hi {{first_name}}](https://dojo.example/b)').size, 1);
  // MT3 personal checkout links: the ?c={{contact}} marker on a HON checkout link stays a button, filled or dropped.
  const pid = 'a1'.repeat(24), token = 'Ab_-'.repeat(8);
  assert.equal(emailDesignLines(`[Pay](${ORIGIN}/checkout/${pid}?c=${token})`, `[Pay](${ORIGIN}/checkout/${pid}?c={{contact}})`, ORIGIN).size, 1);
  assert.equal(emailDesignLines(`[Pay](${ORIGIN}/checkout/${pid})`, `[Pay](${ORIGIN}/checkout/${pid}?c={{contact}})`, ORIGIN).size, 1);
  // Only on HON's own site: the marker on any other host (or with no known origin) stays plain text, so a contact's token
  // is never carried to another site by a button.
  assert.equal(emailDesignLines(`[Pay](https://evil.example/checkout/${pid}?c=${token})`, `[Pay](https://evil.example/checkout/${pid}?c={{contact}})`, ORIGIN).size, 0);
  assert.equal(emailDesignLines(`[Pay](${ORIGIN}.evil.example/checkout/${pid}?c=${token})`, `[Pay](${ORIGIN}.evil.example/checkout/${pid}?c={{contact}})`, ORIGIN).size, 0);
  assert.equal(emailDesignLines(`[Pay](${ORIGIN}/checkout/${pid}?c=${token})`, `[Pay](${ORIGIN}/checkout/${pid}?c={{contact}})`).size, 0);
  assert.equal(emailDesignLines(`[Pay](https://evil.example/?c=x)`, `[Pay](https://evil.example/?c={{contact}}&x={{first_name}})`).size, 0);
  // A personal checkout link written in a paragraph becomes a link with its token kept.
  assert.ok(renderEmailWithPictures(`See ${ORIGIN}/checkout/${pid}?c=${token} soon`, [], ORIGIN).html.includes(`href="${ORIGIN}/checkout/${pid}?c=${token}"`));
  // A name filled into a button's words that tries to break out of it leaves the line a plain paragraph.
  const broke = emailDesignLines('[Hi x](https://evil.example)(https://dojo.example/book)', '[Hi {{first_name}}](https://dojo.example/book)');
  const out = renderEmailWithPictures('[Hi x](https://evil.example)(https://dojo.example/book)', [], ORIGIN, broke).html;
  assert.equal(out.includes('href='), false);
});
