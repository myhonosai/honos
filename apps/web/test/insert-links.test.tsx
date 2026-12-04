import React from 'react';
import { describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { readFileSync } from 'node:fs';
import type { SchoolCheckoutLinks, SchoolCheckoutPages, SchoolMediaLibrary } from '@hon/contracts';
import { InsertLinks, InsertPicker, PERSONAL_COPY, personalCheckoutLink, readInsertChoices, videoChoices, type InsertApis } from '../src/components/comms-kit/insert-links';
import { MediaError } from '../src/components/school-media/http';
import { CheckoutError } from '../src/components/school-checkout/http';
import { blastProblems, insertLink, newBlastDraft } from '../src/components/school-blasts/format';

// MT1: Insert video link and Insert checkout link in one-person texts and emails and in templates (frontend only).
const id = (n: string) => `${n.repeat(8)}-${n.repeat(4)}-4${n.repeat(3)}-8${n.repeat(3)}-${n.repeat(12)}`;
const scope = { organizationId: id('1'), schoolId: id('2') };
const token = 'a'.repeat(43);
const video = (over: Record<string, unknown>) => ({ assetId: id('a'), kind: 'VIDEO', title: 'Summer camp tour', state: 'READY', copyState: 'DONE', linkToken: token, ...over });
const library = (assets: unknown[]) => ({ assets, usage: {} }) as unknown as SchoolMediaLibrary;
const pages = { pages: [
  { pageId: id('c'), status: 'PUBLISHED', content: { title: { en: 'Trial week', ko: '체험 주간' } } },
  { pageId: id('d'), status: 'DRAFT', content: { title: { en: 'Draft page' } } },
  { pageId: id('e'), status: 'PUBLISHED', content: { title: { en: 'No link yet' } } },
] } as unknown as SchoolCheckoutPages;
const publicId = 'f'.repeat(48);
const links = { links: [{ pageId: id('c'), publicId }, { pageId: id('d'), publicId: '0'.repeat(48) }] } as unknown as SchoolCheckoutLinks;
const owned = () => true;
const apis = (over: Partial<{ library: InsertApis['media']['library']; pages: InsertApis['checkout']['pages']; links: InsertApis['checkout']['links'] }> = {}): InsertApis => ({
  media: { library: over.library ?? vi.fn(async () => library([video({})])) },
  checkout: { pages: over.pages ?? vi.fn(async () => pages), links: over.links ?? vi.fn(async () => links) },
});

describe('insert choices', () => {
  it('lists only ready videos whose copy is done, as the same /v/ link blasts use', () => {
    const list = library([video({}), video({ assetId: id('b'), copyState: 'PENDING', linkToken: null }), video({ assetId: id('3'), kind: 'IMAGE' }),
      video({ assetId: id('4'), state: 'PROCESSING', copyState: null, linkToken: null })]);
    expect(videoChoices(list, 'https://app.example.test/')).toEqual([{ id: id('a'), title: 'Summer camp tour', url: `https://app.example.test/v/${token}` }]);
  });
  it('lists only Live checkout pages that have a share link, titled in the staff language', async () => {
    const read = await readInsertChoices('CHECKOUT', scope, apis(), 'https://app.example.test', 'ko', new AbortController().signal, owned);
    expect(read).toEqual({ state: 'READY', choices: [{ id: id('c'), title: '체험 주간', url: `https://app.example.test/checkout/${publicId}` }] });
  });
  it('reads videos from the media library', async () => {
    const a = apis();
    expect(await readInsertChoices('VIDEO', scope, a, 'https://x.test', 'en', new AbortController().signal, owned)).toEqual({ state: 'READY', choices: [{ id: id('a'), title: 'Summer camp tour', url: `https://x.test/v/${token}` }] });
    expect(a.media.library).toHaveBeenCalledWith(scope, expect.anything(), owned);
  });
  it('says DENIED when access is refused and UNAVAILABLE for anything else', async () => {
    const signal = new AbortController().signal;
    expect(await readInsertChoices('VIDEO', scope, apis({ library: async () => { throw new MediaError('DENIED'); } }), '', 'en', signal, owned)).toEqual({ state: 'DENIED' });
    expect(await readInsertChoices('CHECKOUT', scope, apis({ links: async () => { throw new CheckoutError('DENIED'); } }), '', 'en', signal, owned)).toEqual({ state: 'DENIED' });
    expect(await readInsertChoices('CHECKOUT', scope, apis({ pages: async () => { throw new CheckoutError('UNKNOWN'); } }), '', 'en', signal, owned)).toEqual({ state: 'UNAVAILABLE' });
    expect(await readInsertChoices('VIDEO', scope, apis({ library: async () => { throw new TypeError('offline'); } }), '', 'en', signal, owned)).toEqual({ state: 'UNAVAILABLE' });
  });
  it('puts the link where the cursor is with a space either side', () => {
    expect(insertLink('Sign up here today', 13, 13, 'https://x.test/checkout/f').text).toBe('Sign up here https://x.test/checkout/f today');
    expect(insertLink('Watch:', 6, 6, 'https://x.test/v/t').text).toBe('Watch: https://x.test/v/t');
  });
});

describe('insert picker', () => {
  it('shows each state in plain words', () => {
    expect(renderToStaticMarkup(<InsertPicker kind="VIDEO" read={{ state: 'LOADING' }} onPick={() => {}} />)).toContain('Loading');
    expect(renderToStaticMarkup(<InsertPicker kind="VIDEO" read={{ state: 'DENIED' }} onPick={() => {}} />)).toContain('does not include the school’s videos');
    expect(renderToStaticMarkup(<InsertPicker kind="CHECKOUT" read={{ state: 'READY', choices: [] }} onPick={() => {}} />)).toContain('No Live checkout pages yet');
    expect(renderToStaticMarkup(<InsertPicker kind="CHECKOUT" read={{ state: 'UNAVAILABLE' }} onPick={() => {}} />)).toContain('Checkout pages could not be loaded');
  });
  it('hands the chosen link to the caller', () => {
    const onPick = vi.fn();
    const tree = InsertPicker({ kind: 'CHECKOUT', read: { state: 'READY', choices: [{ id: id('c'), title: 'Trial week', url: 'https://x.test/checkout/f' }] }, onPick });
    const html = renderToStaticMarkup(tree);
    expect(html).toContain('Trial week');
    const find = (node: unknown): React.ReactElement<Record<string, any>> | undefined => {
      if (Array.isArray(node)) { for (const n of node) { const f = find(n); if (f) return f; } return undefined; }
      if (!React.isValidElement(node)) return undefined;
      const e = node as React.ReactElement<Record<string, any>>;
      return e.props['data-insert-choice'] ? e : find(e.props.children);
    };
    find(tree)!.props.onClick();
    expect(onPick).toHaveBeenCalledWith('https://x.test/checkout/f');
  });
  it('offers a personal checkout link (MT3) that adds the contact marker, and never for videos', () => {
    const read = { state: 'READY', choices: [{ id: id('c'), title: 'Trial week', url: `https://x.test/checkout/${publicId}` }] } as const;
    expect(personalCheckoutLink(`https://x.test/checkout/${publicId}`)).toBe(`https://x.test/checkout/${publicId}?c={{contact}}`);
    expect(renderToStaticMarkup(<InsertPicker kind="CHECKOUT" read={read} onPick={() => {}} onPersonal={() => {}} />)).toContain(PERSONAL_COPY.label);
    expect(renderToStaticMarkup(<InsertPicker kind="VIDEO" read={{ state: 'READY', choices: [] }} onPick={() => {}} onPersonal={() => {}} />)).not.toContain(PERSONAL_COPY.label);
    const onPick = vi.fn();
    const tree = InsertPicker({ kind: 'CHECKOUT', read, onPick, personal: true, onPersonal: () => {} });
    const find = (node: unknown, key: string): React.ReactElement<Record<string, any>> | undefined => {
      if (Array.isArray(node)) { for (const n of node) { const f = find(n, key); if (f) return f; } return undefined; }
      if (!React.isValidElement(node)) return undefined;
      const e = node as React.ReactElement<Record<string, any>>;
      return e.props[key] !== undefined ? e : find(e.props.children, key);
    };
    expect(find(tree, 'data-insert-personal')!.props.checked).toBe(true);
    find(tree, 'data-insert-choice')!.props.onClick();
    expect(onPick).toHaveBeenCalledWith(`https://x.test/checkout/${publicId}?c={{contact}}`);
  });
  it('lets a blast carry up to three personal checkout links but not a stray {{contact}}', () => {
    const link = `https://x.test/checkout/${publicId}?c={{contact}}`;
    const draft = (body: string) => ({ ...newBlastDraft('SMS'), name: 'Camp', body });
    expect(blastProblems(draft(`Sign up: ${link}`))).not.toContain('mergeTag');
    expect(blastProblems(draft(`${link} ${link} ${link}`))).not.toContain('mergeTag');
    expect(blastProblems(draft(`${link} ${link} ${link} ${link}`))).toContain('mergeTag');
    expect(blastProblems(draft('Hi {{contact}}'))).toContain('mergeTag');
  });
  it('shows both Insert buttons, closed, until one is pressed', () => {
    const html = renderToStaticMarkup(<InsertLinks scope={scope} onInsert={() => {}} apis={apis()} />);
    expect(html).toContain('Insert video link');
    expect(html).toContain('Insert checkout link');
    expect(html).not.toContain('data-insert-picker');
  });
});

describe('where the buttons are', () => {
  it('one-person texts and emails and the template editor offer them', () => {
    for (const file of ['../src/components/family-messages/compose.tsx', '../src/components/texts/message-templates.tsx']) {
      const source = readFileSync(new URL(file, import.meta.url), 'utf8');
      expect(source).toContain('<InsertLinks scope={scope} onInsert={insertUrl}');
      expect(source).toMatch(/insertLink\((content|draft\.body), start, end, url\)/);
    }
  });
});
