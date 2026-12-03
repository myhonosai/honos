import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { emailBodyHasDesign, parseEmailBlocks, serializeEmailBlocks } from '@hon/contracts';
import { newBlastDraft } from '../src/components/school-blasts/format';
import { SchoolBlastsView, type SchoolBlastsViewProps } from '../src/components/school-blasts/view';
import { EmailDesigner } from '../src/components/email-designer/designer';
import { emailDesignerCopy } from '../src/components/email-designer/copy';

// Email designer M1: an email blast is written as blocks inside Email > Send > New blast; the body stays the same text lines.
beforeEach(() => { vi.stubGlobal('window', new EventTarget()); });
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

const P = 'ab0c8d0e-4b8a-4c1e-9b7a-2d6f5e4c3b2a', V = 'cd0c8d0e-4b8a-4c1e-9b7a-2d6f5e4c3b2a', TOKEN = 'T'.repeat(43);
const asset = (assetId: string, kind: 'IMAGE' | 'VIDEO') => ({ assetId, kind, mediaType: kind === 'IMAGE' ? 'image/png' : 'video/mp4', title: kind === 'IMAGE' ? 'Mat day' : 'Kata clip',
  byteSize: 10, width: 640, height: 480, copyState: kind === 'VIDEO' ? 'DONE' : null, durationMs: null, state: 'READY', version: 2, linkToken: TOKEN,
  createdAt: '2026-11-22T08:00:00.000Z', readyAt: '2026-11-22T08:00:01.000Z', updatedAt: '2026-11-22T08:00:01.000Z' }) as never;
const BODY = `# Spring belt test\n\nHi {{first_name}},\nSee you Saturday.\n\n{{picture:${P}}}\n\n{{video:${V}}}\n\n---\n\n[Save my spot](https://app.example.test/checkout/${'a1'.repeat(24)})`;
const pictures = { state: 'READY' as const, assets: [asset(P, 'IMAGE'), asset(V, 'VIDEO')] };
function props(over: Partial<SchoolBlastsViewProps> = {}): SchoolBlastsViewProps {
  return { language: 'en', waiting: false, concealed: false, hasSchool: true, list: { state: 'READY', blasts: [] }, selected: null,
    draft: { ...newBlastDraft('EMAIL'), name: 'Belt test', subject: 'Belt test this Saturday', body: BODY },
    dirty: true, problems: [], preview: null, scheduleLocal: '', scheduleValid: false, ask: null, outcome: null, locked: false, canRetry: false, pictures, ...over };
}

it('an email draft opens in Design: one block per part of the body, add buttons for every block kind, and a preview', () => {
  const html = renderToStaticMarkup(<SchoolBlastsView {...props()}/>);
  expect(html).toContain('data-testid="email-designer"');
  expect(html).toMatch(/aria-pressed="true"[^>]*data-email-mode="DESIGN"/);
  expect(html).toMatch(/aria-pressed="false"[^>]*data-email-mode="PLAIN"/);
  expect([...html.matchAll(/data-block="([A-Z]+)"/g)].map(m => m[1])).toEqual(['HEADING', 'TEXT', 'PICTURE', 'VIDEO', 'DIVIDER', 'BUTTON']);
  for (const kind of ['HEADING', 'TEXT', 'PICTURE', 'VIDEO', 'BUTTON', 'DIVIDER']) expect(html).toContain(`data-add-block="${kind}"`);
  // The plain body box is not shown in Design; the merge tag row still is.
  expect(html).not.toContain('data-field="body"');
  expect(html).toContain('data-merge="first_name"');
  // Preview: heading, text with the tag as written, picture, video poster, rule and button.
  expect(html).toContain('data-testid="email-preview"');
  expect(html).toMatch(/<h2[^>]*>Spring belt test<\/h2>/);
  expect(html).toContain(`src="/m/${TOKEN}"`);
  expect(html).toContain(`src="/m/${TOKEN}/poster"`);
  expect(html).toMatch(/data-preview-button="">Save my spot</);
  expect(html).toContain('Belt test this Saturday');
});

it('Plain text keeps the old body box and pickers; texts never show the designer', () => {
  const plain = renderToStaticMarkup(<SchoolBlastsView {...props({ emailMode: 'PLAIN' })}/>);
  expect(plain).toContain('data-field="body"');
  expect(plain).not.toContain('data-testid="email-designer"');
  expect(plain).toContain('Headings start with');
  const sms = renderToStaticMarkup(<SchoolBlastsView {...props({ draft: { ...newBlastDraft('SMS'), name: 'x', body: '# not a heading in a text' } })}/>);
  expect(sms).not.toContain('email-designer');
  expect(sms).not.toContain('data-email-modes');
});

it('a picture or video that is not in the library asks to be chosen; a button link that is not https says so', () => {
  const html = renderToStaticMarkup(<EmailDesigner language="en" body={`{{picture:${P}}}\n\nGo: http://plain.test`} subject="" locked={false}
    pictures={{ state: 'READY', assets: [] }} checkouts={null} checkoutsOpen={false} onBody={() => undefined} onOpenCheckouts={() => undefined} checkoutLink={(x) => x}/>);
  expect(html).toContain('Choose a picture for this block.');
  expect(html).toContain('(no subject yet)');
  // "Go: http://plain.test" is not a button line, so it stays text.
  expect([...html.matchAll(/data-block="([A-Z]+)"/g)].map(m => m[1])).toEqual(['PICTURE', 'TEXT']);
});

it('the body reads back unchanged, and design lines are what make the email formatted', () => {
  expect(serializeEmailBlocks(parseEmailBlocks(BODY))).toBe(BODY);
  expect(emailBodyHasDesign(BODY)).toBe(true);
  expect(emailBodyHasDesign('Hi {{first_name}},\nsee you.')).toBe(false);
});

it('the designer speaks Korean and Spanish', () => {
  expect(emailDesignerCopy('ko').kinds.BUTTON).toBe('버튼');
  expect(emailDesignerCopy('es-MX').design).toBe('Diseño');
  expect(emailDesignerCopy('fr').design).toBe('Design');
});
