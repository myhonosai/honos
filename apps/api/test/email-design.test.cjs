const { test } = require('node:test');
const assert = require('node:assert/strict');
const { SendGridEmailProvider } = require('../dist/communication/delivery/sendgrid-email-provider.js');
const { renderEmailWithPictures } = require('../dist/communication/delivery/email-pictures.js');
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
  const { text, html } = renderEmailWithPictures(request().content, [], ORIGIN);
  assert.equal(text, 'Belt test <Saturday>\n\nHi Ada,\nBring your gi & water.\n\n---\n\nSign up now: https://app.example.test/checkout/' + 'a1'.repeat(24));
  assert.match(html, /<h2 [^>]*>Belt test &lt;Saturday&gt;<\/h2>/);
  assert.match(html, /<hr /);
  assert.match(html, new RegExp(`<a href="${ORIGIN}/checkout/${'a1'.repeat(24)}" style="[^"]*background:#1f2933[^"]*">Sign up now</a>`));
  assert.equal(html.includes('<script'), false);
  // Any https button link is allowed; it is escaped into the attribute.
  const other = renderEmailWithPictures('[Our site](https://dojo.example/?a=1&b=2)', [], ORIGIN).html;
  assert.ok(other.includes('href="https://dojo.example/?a=1&amp;b=2"'));
  // Pictures still work beside design lines.
  assert.match(renderEmailWithPictures(`# Hi\n{{picture:${A}}}`, [picture], ORIGIN).html, /<h2 [\s\S]*<img src=/);
});

test('a school email blast with design lines gets an HTML part even without pictures; a plain one stays text only', () => {
  const provider = new SendGridEmailProvider(() => approved, async () => { throw new Error('no network'); });
  const designed = provider.requestBody(request({ designed: true }));
  assert.deepEqual(designed.content.map(c => c.type), ['text/plain', 'text/html']);
  assert.match(designed.content[1].value, /<h2 /);
  const plain = provider.requestBody(request({ designed: true, content: 'Hi Ada,\nSee you.' }));
  assert.deepEqual(plain.content, [{ type: 'text/plain', value: 'Hi Ada,\nSee you.' }]);
});

test('0731: any other school email stays plain text, so outside text on its own line never becomes a styled button', () => {
  const provider = new SendGridEmailProvider(() => approved, async () => { throw new Error('no network'); });
  const pasted = '# Urgent\n\n[Pay now](https://evil.example/pay)\n\n---';
  for (const over of [{}, { designed: false }, { designed: 'true' }]) {
    const body = provider.requestBody(request({ ...over, content: pasted }));
    assert.deepEqual(body.content, [{ type: 'text/plain', value: pasted }], JSON.stringify(over));
  }
});
