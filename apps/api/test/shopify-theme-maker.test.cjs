const { test } = require('node:test');
const assert = require('node:assert/strict');
const { inflateRawSync, crc32 } = require('node:zlib');
const { readFileSync, readdirSync } = require('node:fs');
const { join } = require('node:path');
const contracts = require('@hon/contracts');
const { buildZip } = require('../dist/commerce/shopify/shopify-theme-zip.js');
const maker = require('../dist/commerce/shopify/shopify-theme-maker.js');
const { ShopifyService } = require('../dist/commerce/shopify/shopify.service.js');

// TM1 theme maker: a theme zip built from the template in the repository. Nothing here calls Shopify or a database.
const SCHOOL = '44444444-4444-4444-8444-444444444444';
const SHOP = 'theme-maker.myshopify.com';
const TEMPLATE = join(__dirname, '..', 'theme-templates', 'proshop');

/** Reads a zip back from its central directory, checking every CRC, so the test does not trust the writer. */
function unzip(zip) {
  const end = zip.length - 22;
  assert.equal(zip.readUInt32LE(end), 0x06054b50, 'end record');
  const count = zip.readUInt16LE(end + 10), files = new Map();
  let at = zip.readUInt32LE(end + 16);
  for (let i = 0; i < count; i++) {
    assert.equal(zip.readUInt32LE(at), 0x02014b50, 'central header');
    const method = zip.readUInt16LE(at + 10), crc = zip.readUInt32LE(at + 16), packed = zip.readUInt32LE(at + 20), size = zip.readUInt32LE(at + 24);
    const nameLength = zip.readUInt16LE(at + 28), local = zip.readUInt32LE(at + 42), name = zip.subarray(at + 46, at + 46 + nameLength).toString('utf8');
    assert.equal(zip.readUInt32LE(local), 0x04034b50, 'local header');
    const start = local + 30 + zip.readUInt16LE(local + 26) + zip.readUInt16LE(local + 28), raw = zip.subarray(start, start + packed);
    const data = method === 8 ? inflateRawSync(raw) : Buffer.from(raw);
    assert.equal(data.length, size, name); assert.equal(crc32(data), crc, name);
    files.set(name, data);
    at += 46 + nameLength + zip.readUInt16LE(at + 30) + zip.readUInt16LE(at + 32);
  }
  return files;
}
function templateFiles(dir = TEMPLATE, prefix = '', out = []) {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    if (e.isDirectory()) templateFiles(join(dir, e.name), `${prefix}${e.name}/`, out); else out.push(`${prefix}${e.name}`);
  }
  return out;
}
const build = o => maker.buildTheme({ style: 'proshop', primaryColor: '#0A2D6E', accentColor: '#0F8A2A', hero3d: false, ...o });
const jsonOf = (files, name) => JSON.parse(files.get(name).toString('utf8'));

test('TM1 zip: round trips, is deterministic and refuses unsafe names', () => {
  const entries = [{ name: 'b/two.txt', data: Buffer.from('two '.repeat(500)) }, { name: 'a.bin', data: Buffer.from([0, 1, 2, 3]) }, { name: 'empty.txt', data: Buffer.alloc(0) }];
  const zip = buildZip(entries), files = unzip(zip);
  assert.deepEqual([...files.keys()], ['a.bin', 'b/two.txt', 'empty.txt'], 'sorted by name');
  assert.equal(files.get('b/two.txt').toString(), 'two '.repeat(500));
  assert.ok(zip.length < 400, 'repeated text is deflated');
  assert.ok(zip.equals(buildZip([...entries].reverse())), 'same bytes whatever the input order');
  for (const name of ['../x', '/x', 'a/../b', 'a\\b', 'a b', '', './x', 'x/.'])
    assert.throws(() => buildZip([{ name, data: Buffer.from('x') }]), /ZIP_NAME_INVALID/, JSON.stringify(name));
  assert.throws(() => buildZip([{ name: 'A.txt', data: Buffer.from('x') }, { name: 'a.txt', data: Buffer.from('y') }]), /ZIP_NAME_INVALID/, 'duplicates differ only by case');
  assert.throws(() => buildZip([]), /ZIP_ENTRIES_INVALID/);
});

test('TM1 template: a neutral theme with Dawn\'s licence and nothing from the store it came from', () => {
  const names = templateFiles();
  assert.ok(names.includes('LICENSE.md') && names.includes('layout/theme.liquid') && names.includes('sections/hon-hero-3d.liquid'));
  assert.equal(names.filter(n => /^assets\/tex-/.test(n) || /(^|\/)ima-/.test(n)).length, 0, 'no store textures or ima- files');
  const own = names.filter(n => /(^|\/)hon-/.test(n) || ['templates/index.json', 'sections/header-group.json', 'config/settings_data.json', 'README.md'].includes(n));
  assert.ok(own.length >= 14);
  for (const n of own) {
    const text = readFileSync(join(TEMPLATE, n), 'utf8');
    assert.doesNotMatch(text, /\bima\b|ima-|ideal martial|dojang|winter|shop_images|myshopify\.com/i, n);
  }
  const info = JSON.parse(readFileSync(join(TEMPLATE, 'config/settings_schema.json'), 'utf8'));
  assert.equal(info[0].theme_name, 'HON Pro Shop');
  assert.deepEqual(info[1].settings.map(s => s.id), ['hon_primary', 'hon_accent', 'hon_highlight']);
  assert.match(readFileSync(join(TEMPLATE, 'LICENSE.md'), 'utf8'), /Shopify/);
  assert.match(readFileSync(join(TEMPLATE, 'layout/theme.liquid'), 'utf8'), /\{% render 'hon-brand' %\}/);
});

test('TM1 build: every template file, the school colors in the settings, the same bytes each time', () => {
  const built = build({ primaryColor: '#C8102E', accentColor: '#1D4ED8' }), files = unzip(built.zip);
  assert.equal(built.fileName, 'hon-pro-shop-theme.zip');
  assert.deepEqual([...files.keys()].sort(), templateFiles().sort(), 'the zip holds exactly the template, at the zip root');
  assert.ok(built.zip.length > 300_000 && built.zip.length < contracts.SHOPIFY_THEME_FILE_MAX_BYTES, `size ${built.zip.length}`);
  assert.ok(built.zip.equals(build({ primaryColor: '#C8102E', accentColor: '#1D4ED8' }).zip), 'deterministic');
  const data = jsonOf(files, 'config/settings_data.json'), text = files.get('config/settings_data.json').toString();
  assert.equal(data.current.hon_primary, '#C8102E'); assert.equal(data.current.hon_accent, '#1D4ED8');
  assert.equal(data.current.logo, undefined, 'no logo from another store');
  for (const c of Object.values(maker.THEME_TEMPLATE_COLORS)) assert.ok(!text.includes(c), `template color ${c} is replaced`);
  assert.equal(data.current.color_schemes['scheme-3'].settings.background, '#C8102E');
  assert.equal(data.current.color_schemes['scheme-1'].settings.button, '#1D4ED8');
  assert.equal(data.current.color_schemes['scheme-1'].settings.button_label, '#FFFFFF');
  // Only the settings differ from the template; every other file is byte for byte the template's.
  for (const [name, bytes] of files) if (name !== 'config/settings_data.json') assert.ok(bytes.equals(readFileSync(join(TEMPLATE, name))), name);
});

test('TM1 build: light colors stay readable; the 3D hero is only there when asked for', () => {
  // A light main color is darkened until white text passes 4.5:1; a dark one is untouched.
  const light = build({ primaryColor: '#FFD100', accentColor: '#FFD100' });
  assert.notEqual(light.primaryColor, '#FFD100'); assert.ok(maker.contrastWithWhite(light.primaryColor) >= 4.5);
  assert.equal(build({ primaryColor: '#0A2D6E' }).primaryColor, '#0A2D6E');
  // A light accent keeps its exact color and gets dark button text instead.
  assert.equal(light.accentColor, '#FFD100');
  const schemes = jsonOf(unzip(light.zip), 'config/settings_data.json').current.color_schemes;
  assert.equal(schemes['scheme-1'].settings.button, '#FFD100');
  assert.notEqual(schemes['scheme-1'].settings.button_label, '#FFFFFF');
  assert.ok(maker.contrastWithWhite(schemes['scheme-1'].settings.button_label) >= 4.5, 'the button text is dark');
  assert.equal(maker.isLightAccent('#0F8A2A'), false); assert.equal(maker.isLightAccent('#FFD100'), true);

  const plain = jsonOf(unzip(build({}).zip), 'templates/index.json'), with3d = jsonOf(unzip(build({ hero3d: true }).zip), 'templates/index.json');
  assert.equal(plain.sections.hero.type, 'hon-hero');
  assert.ok(!JSON.stringify(plain).includes('hon-hero-3d'));
  assert.equal(with3d.sections.hero.type, 'hon-hero-3d'); assert.equal(with3d.sections.hero.settings.show_snow, false);
  assert.deepEqual(with3d.order, plain.order);
  for (const bad of [{ primaryColor: 'red' }, { accentColor: '#fff' }, { style: 'other' }, { style: '../proshop' }]) assert.throws(() => build(bad), /THEME_OPTIONS_INVALID/);
});

test('TM1 contract: closed input, and a file that must be a zip of the stated size', () => {
  const ok = { schoolId: SCHOOL, style: 'proshop', primaryColor: null, accentColor: '#FFD100', hero3d: false, heroHeading: null, heroText: 'Gear for our students', heroLabel: 'New', heroButton: null, heroShipNote: null, heroListTitle: null, heroPhoto: null, sections: ['shipping', 'band'] };
  assert.deepEqual(JSON.parse(JSON.stringify(contracts.validateShopifyThemeDownload(ok))), ok);
  assert.deepEqual([...contracts.validateShopifyThemeDownload({ ...ok, sections: ['band', 'tiles', 'shipping'] }).sections], ['shipping', 'tiles', 'band'], 'kept in the style\'s own order');
  for (const bad of [{ heroHeading: 'x'.repeat(41) }, { heroText: 'x'.repeat(161) }, { heroHeading: '' }, { heroHeading: 'two\nlines' }, { heroLabel: 'x'.repeat(31) }, { heroButton: 'x'.repeat(25) }, { heroShipNote: 'x'.repeat(61) }, { heroListTitle: 'x'.repeat(25) }, { sections: ['hero'] }, { sections: ['band', 'band'] }, { sections: 'band' }, { sections: undefined }])
    assert.throws(() => contracts.validateShopifyThemeDownload({ ...ok, ...bad }), /SHOPIFY_INPUT_INVALID/, JSON.stringify(bad).slice(0, 50));
  for (const bad of [{ style: 'dawn' }, { primaryColor: '#c8102e' }, { accentColor: 'gold' }, { hero3d: 'yes' }, { schoolId: 'x' }, { shopDomain: SHOP }])
    assert.throws(() => contracts.validateShopifyThemeDownload({ ...ok, ...bad }), /SHOPIFY_INPUT_INVALID/, JSON.stringify(bad));
  const zip = buildZip([{ name: 'a.txt', data: Buffer.from('a') }]);
  const file = { schoolId: SCHOOL, style: 'proshop', primaryColor: '#0A2D6E', accentColor: '#FFD100', hero3d: false, fileName: 'hon-pro-shop-theme.zip', bytes: zip.length, zipBase64: zip.toString('base64') };
  contracts.verifyShopifyThemeFile(file);
  for (const bad of [{ bytes: zip.length + 3 }, { fileName: '../x.zip' }, { fileName: 'theme.exe' }, { zipBase64: Buffer.from('not a zip at all, really').toString('base64'), bytes: 24 },
    { primaryColor: null }, { zipBase64: file.zipBase64.slice(0, -4) + '<b>=' }, { extra: 1 }])
    assert.throws(() => contracts.verifyShopifyThemeFile({ ...file, ...bad }), /SHOPIFY_RESPONSE_INVALID/, JSON.stringify(bad).slice(0, 60));
});

test('TM1 service: the storefront read decides who may download; a connected store gets its saved colors', async () => {
  const req = { honIdentity: { externalSubject: 'owner-1' } };
  const view = over => ({ schoolId: SCHOOL, connected: true, shopDomain: SHOP, settings: { primaryColor: '#C8102E', accentColor: null, sizeGuideTitle: null, sizeGuideText: null, pickupNote: null },
    settingsVersion: 1, savedAt: '2026-12-01T10:00:00.000Z', publishedVersion: null, publishedAt: null, publishStatus: 'NEVER', failureCode: null, busy: false, ...over });
  const calls = [];
  const service = raw => new ShopifyService({ async callShopify(op, params) { calls.push([op, params]); if (raw instanceof Error) throw raw; return raw; } }, null);
  const body = { schoolId: SCHOOL, style: 'proshop', primaryColor: null, accentColor: null, hero3d: false, heroHeading: null, heroText: null, heroLabel: null, heroButton: null, heroShipNote: null, heroListTitle: null, heroPhoto: null, sections: ['shipping', 'tiles', 'featured', 'band'] };

  const file = await service(view()).themeDownload(req, body);
  assert.deepEqual(calls, [['storefront', ['owner-1', SCHOOL]]], 'one read, as the signed-in person, and no write');
  assert.equal(file.primaryColor, '#C8102E', 'the saved storefront color'); assert.equal(file.accentColor, maker.THEME_TEMPLATE_COLORS.accent);
  const zip = Buffer.from(file.zipBase64, 'base64');
  assert.equal(zip.length, file.bytes);
  assert.equal(jsonOf(unzip(zip), 'config/settings_data.json').current.hon_primary, '#C8102E');
  // What the person typed reaches the theme; sections they left out do not.
  const custom = await service(view()).themeDownload(req, { ...body, heroHeading: 'Tiger Dojo Shop', sections: ['featured'] });
  const home = jsonOf(unzip(Buffer.from(custom.zipBase64, 'base64')), 'templates/index.json');
  assert.equal(home.sections.hero.settings.heading, 'Tiger Dojo Shop'); assert.deepEqual(home.order, ['hero', 'featured']);
  // Colors typed on the page win over the saved ones.
  assert.equal((await service(view()).themeDownload(req, { ...body, primaryColor: '#111111', accentColor: '#FFD100' })).primaryColor, '#111111');

  const refused = async (svc, b, status, code) => assert.rejects(() => svc.themeDownload(req, b), e => e.getStatus() === status && e.getResponse().code === code);
  await refused(service(view({ connected: false, shopDomain: null, settings: null, settingsVersion: null, savedAt: null })), body, 409, 'SHOPIFY_NOT_CONNECTED');
  await refused(service(Object.assign(new Error('SHOPIFY_FORBIDDEN'), { code: '42501' })), body, 403, 'SHOPIFY_FORBIDDEN');
  await refused(service(view()), { ...body, style: 'x' }, 400, 'SHOPIFY_INVALID');
  await refused(service(view()), { ...body, extra: true }, 400, 'SHOPIFY_INVALID');
  await assert.rejects(() => service(view()).themeDownload({}, body), e => e.getStatus() === 403, 'no signed-in person');
});

test('TM2 home page: typed text is escaped, sections can be left out, and nothing changes unless asked', () => {
  const template = JSON.parse(readFileSync(join(TEMPLATE, 'templates/index.json'), 'utf8'));
  const home = o => jsonOf(unzip(build(o).zip), 'templates/index.json');
  assert.deepEqual(home({}), template, 'no choices: the template home page');
  assert.deepEqual(home({ heroHeading: null, heroText: null, sections: ['shipping', 'tiles', 'featured', 'band'] }), template);

  // Typed text goes into plain text settings exactly as typed; the sections escape it wherever they print it.
  const typed = home({ heroHeading: '<script>alert(1)</script> & "Co"', heroText: "Kids' gear {{ shop.name }} <b>bold</b>", heroLabel: 'Fall <2026>', heroButton: 'Shop "now" & save' }).sections.hero;
  assert.equal(typed.type, 'hon-hero');
  assert.deepEqual([typed.settings.heading, typed.settings.text, typed.settings.kicker, typed.settings.button_label],
    ['<script>alert(1)</script> & "Co"', "Kids' gear {{ shop.name }} <b>bold</b>", 'Fall <2026>', 'Shop "now" & save']);
  assert.equal(typed.settings.shipped_photo, false);
  const escapedWherePrinted = (file, fields) => {
    const liquid = readFileSync(join(TEMPLATE, file), 'utf8');
    for (const field of fields) {
      const printed = [...liquid.matchAll(new RegExp(`\\{\\{-? section\\.settings\\.${field}\\b([^}]*)\\}\\}`, 'g'))];
      assert.ok(printed.length >= 1, `${file} prints ${field}`);
      for (const m of printed) assert.match(m[1], /\| escape/, `${file}: ${field} is escaped where it is printed`);
    }
  };
  escapedWherePrinted('sections/hon-hero.liquid', ['kicker', 'heading', 'text', 'button_label']);
  escapedWherePrinted('sections/hon-hero-3d.liquid', ['kicker', 'heading', 'ship_note', 'button_label', 'list_title']);

  const some = home({ sections: ['tiles', 'band'] });
  assert.deepEqual(some.order, ['hero', 'tiles', 'band']); assert.deepEqual(Object.keys(some.sections), ['hero', 'tiles', 'band']);
  assert.deepEqual(home({ sections: [] }).order, ['hero'], 'the hero always stays');

  // With the 3D hero every field is plain text that the section itself escapes; the line of text has no place there.
  const hero = home({ hero3d: true, heroHeading: 'Tiger <Dojo>', heroText: 'ignored', heroLabel: 'Fall drop', heroButton: 'See all', heroShipNote: 'Ships in <2> weeks', heroListTitle: 'Pick one' }).sections.hero;
  assert.equal(hero.type, 'hon-hero-3d'); assert.equal(hero.blocks, undefined);
  assert.deepEqual([hero.settings.heading, hero.settings.kicker, hero.settings.button_label, hero.settings.ship_note, hero.settings.list_title],
    ['Tiger <Dojo>', 'Fall drop', 'See all', 'Ships in <2> weeks', 'Pick one']);
  assert.doesNotMatch(JSON.stringify(template) + JSON.stringify(hero), /\d[–-]\d weeks|About 1 week/, 'no delivery-time promise by default');

  for (const bad of [{ heroHeading: 'x'.repeat(41) }, { heroText: 'x'.repeat(161) }, { heroHeading: '   ' }, { heroLabel: 'x'.repeat(31) }, { heroButton: '' }, { sections: ['hero'] }]) assert.throws(() => build(bad), /THEME_OPTIONS_INVALID/);
});

/** A tiny but real JPEG header: SOI, a baseline frame header with the given size, then padding and EOI. */
function jpeg(width, height, bytes = 600) {
  const sof = Buffer.from([0xff, 0xc0, 0x00, 0x11, 0x08, height >> 8, height & 255, width >> 8, width & 255, 0x03, 1, 0x22, 0, 2, 0x11, 1, 3, 0x11, 1]);
  const app0 = Buffer.from([0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0, 1, 1, 0, 0, 1, 0, 1, 0, 0]);
  return Buffer.concat([Buffer.from([0xff, 0xd8]), app0, sof, Buffer.alloc(Math.max(0, bytes - 41), 0x11), Buffer.from([0xff, 0xd9])]);
}

test('TM3 hero photo: a real JPEG ships in assets and is switched on; anything else is refused', async () => {
  const photo = jpeg(2000, 1000), base64 = photo.toString('base64');
  const files = unzip(build({ heroPhoto: base64 }).zip);
  assert.ok(files.get('assets/hon-hero-photo.jpg').equals(photo), 'the photo ships byte for byte');
  assert.equal(jsonOf(files, 'templates/index.json').sections.hero.settings.shipped_photo, true);
  const liquid = readFileSync(join(TEMPLATE, 'sections/hon-hero.liquid'), 'utf8');
  assert.match(liquid, /if img == blank and section\.settings\.shipped_photo/, 'a photo picked in Shopify wins over the shipped one');
  assert.match(liquid, /'hon-hero-photo\.jpg' \| asset_url/);
  // Without a photo nothing is added; with the 3D hero the photo has no place and is left out.
  assert.equal(unzip(build({}).zip).has('assets/hon-hero-photo.jpg'), false);
  const three = unzip(build({ heroPhoto: base64, hero3d: true }).zip);
  assert.equal(three.has('assets/hon-hero-photo.jpg'), false); assert.equal(jsonOf(three, 'templates/index.json').sections.hero.type, 'hon-hero-3d');

  const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47]), Buffer.alloc(600)]);
  const noEnd = Buffer.from(photo); noEnd[noEnd.length - 1] = 0;
  const noFrame = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xda, 0, 4, 0, 0]), Buffer.alloc(600), Buffer.from([0xff, 0xd9])]);
  for (const [bad, why] of [[png, 'not a JPEG'], [noEnd, 'no end marker'], [noFrame, 'no frame header'], [jpeg(100, 100), 'too small'], [jpeg(5000, 1000), 'too wide'],
    [jpeg(2000, 1000, maker.THEME_HERO_PHOTO.maxBytes + 1), 'too many bytes'], [Buffer.from('<svg onload=alert(1)>'.repeat(20)), 'markup']])
    assert.throws(() => build({ heroPhoto: bad.toString('base64') }), /THEME_OPTIONS_INVALID/, why);
  assert.throws(() => build({ heroPhoto: base64.slice(0, -2) + '!!' }), /THEME_OPTIONS_INVALID/, 'not base64');

  // Contract: only base64 that starts like a JPEG, within the size limit.
  const ok = { schoolId: SCHOOL, style: 'proshop', primaryColor: null, accentColor: null, hero3d: false, heroHeading: null, heroText: null, heroLabel: null, heroButton: null,
    heroShipNote: null, heroListTitle: null, heroPhoto: base64, sections: [] };
  assert.equal(contracts.validateShopifyThemeDownload(ok).heroPhoto, base64);
  for (const bad of [png.toString('base64'), 'data:image/jpeg;base64,' + base64, base64 + '=', 42, '/9j/' + 'A'.repeat(Math.ceil(contracts.SHOPIFY_THEME_PHOTO_MAX_BYTES / 3) * 4)])
    assert.throws(() => contracts.validateShopifyThemeDownload({ ...ok, heroPhoto: bad }), /SHOPIFY_INPUT_INVALID/, String(bad).slice(0, 30));

  // Service: a picture that passes the contract but is not a real JPEG is a 400, not a server fault.
  const view = { schoolId: SCHOOL, connected: true, shopDomain: SHOP, settings: null, settingsVersion: null, savedAt: null, publishedVersion: null, publishedAt: null, publishStatus: 'NEVER', failureCode: null, busy: false };
  const service = new ShopifyService({ async callShopify() { return view; } }, null), req = { honIdentity: { externalSubject: 'owner-1' } };
  const fake = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(600)]).toString('base64');
  await assert.rejects(() => service.themeDownload(req, { ...ok, heroPhoto: fake }), e => e.getStatus() === 400 && e.getResponse().code === 'SHOPIFY_INVALID');
  const good = await service.themeDownload(req, ok);
  assert.ok(unzip(Buffer.from(good.zipBase64, 'base64')).has('assets/hon-hero-photo.jpg'));
});
