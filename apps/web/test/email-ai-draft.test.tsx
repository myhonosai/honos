import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { EMAIL_DRAFT_COMMAND, serializeEmailBlocks, validateEmailDraft, type EmailDraftOption, type EmailDraftView } from '@hon/contracts';
import { EmailAiBox, emailDraftNotice, emailDraftOptions, newEmailDraftKey } from '../src/components/email-designer/ai-draft';
import { EmailDraftError, emailDraftApi, emailDraftLanguage, type EmailDraftApi } from '../src/components/email-designer/draft-http';
import { EmailDesigner, draftBlock } from '../src/components/email-designer/designer';
import { EmailPreview } from '../src/components/email-designer/preview';
import { emailDesignerCopy } from '../src/components/email-designer/copy';
import { aiControlText } from '../src/components/hq-ai-control/copy';

// Email designer M2 (0731): "Describe your email". Marcus writes a subject and blocks; the person picks pictures, videos and links.
const id = (n: string) => `${n.repeat(8)}-${n.repeat(4)}-4${n.repeat(3)}-8${n.repeat(3)}-${n.repeat(12)}`;
const scope = { organizationId: id('1'), schoolId: id('2') };
const url = `/api/v1/organizations/${scope.organizationId}/schools/${scope.schoolId}/marketing/email-drafts`;
const option: EmailDraftOption = { subject: 'Summer camp is here, {{first_name}}', blocks: [
  { kind: 'HEADING', text: 'Summer camp, July 7 to 11' }, { kind: 'TEXT', text: 'Hi {{first_name}},\nKids 5 to 12 learn, play and make friends.' },
  { kind: 'PICTURE', text: 'Kids in uniforms at last year\'s camp' }, { kind: 'VIDEO', text: '' }, { kind: 'DIVIDER', text: '' }, { kind: 'BUTTON', text: 'Save a spot' }] };
const view = (over: Partial<EmailDraftView> = {}): EmailDraftView => ({ id: id('a'), status: 'RESULT_RECORDED', reason: null, brief: { brief: 'Summer camp', language: 'en' }, mine: true,
  draft: { options: [option, { ...option, subject: 'Camp week' }] }, problems: [], createdAt: '2026-12-03T00:00:00.000Z', updatedAt: '2026-12-03T00:00:00.000Z', ...over });
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

describe('M2 Describe your email', () => {
  it('asks the same-origin school route with its own command and a key, and sends only the brief and language', async () => {
    const calls: [string, RequestInit][] = [];
    vi.stubGlobal('fetch', vi.fn(async (u: string, init: RequestInit) => { calls.push([u, init]); return Response.json({ data: view() }, { status: 200 }); }));
    const result = await emailDraftApi.draft(scope, 'Summer camp', 'en', id('k'));
    expect(result.draft?.options).toHaveLength(2);
    const [u, init] = calls[0]!;
    expect(u).toBe(url);
    expect(init).toMatchObject({ method: 'POST', credentials: 'same-origin', mode: 'same-origin', redirect: 'error' });
    expect(init.headers).toMatchObject({ 'X-Hon-Human-Command': EMAIL_DRAFT_COMMAND, 'Idempotency-Key': id('k') });
    expect(JSON.parse(String(init.body))).toEqual({ brief: 'Summer camp', language: 'en' });
  });

  it('refuses a bad brief before any call, keeps known codes, turns others into plain failures, and never trusts a bad answer', async () => {
    const f = vi.fn(); vi.stubGlobal('fetch', f);
    await expect(emailDraftApi.draft(scope, ' padded ', 'en', id('k'))).rejects.toMatchObject({ code: 'EMAIL_DRAFT_INVALID' });
    await expect(emailDraftApi.draft(scope, 'x'.repeat(601), 'en', id('k'))).rejects.toMatchObject({ code: 'EMAIL_DRAFT_INVALID' });
    expect(f).not.toHaveBeenCalled();
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({ code: 'EMAIL_DRAFT_SPEND_STOPPED' }, { status: 403 })));
    await expect(emailDraftApi.draft(scope, 'Camp', 'en', id('k'))).rejects.toMatchObject({ code: 'EMAIL_DRAFT_SPEND_STOPPED' });
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({ code: 'SOMETHING_ELSE' }, { status: 403 })));
    await expect(emailDraftApi.draft(scope, 'Camp', 'en', id('k'))).rejects.toMatchObject({ code: 'EMAIL_DRAFT_FORBIDDEN' });
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({ code: 'X' }, { status: 401 })));
    await expect(emailDraftApi.draft(scope, 'Camp', 'en', id('k'))).rejects.toMatchObject({ code: 'SESSION' });
    // An answer with a link field, or a picture the AI "chose", is not an email draft.
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({ data: view({ draft: { options: [{ ...option, blocks: [{ kind: 'BUTTON', text: 'Go', url: 'https://x.test' } as never] }] } }) }, { status: 200 })));
    await expect(emailDraftApi.draft(scope, 'Camp', 'en', id('k'))).rejects.toMatchObject({ code: 'EMAIL_DRAFT_UNAVAILABLE' });
    vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('offline'); }));
    await expect(emailDraftApi.draft(scope, 'Camp', 'en', id('k'))).rejects.toBeInstanceOf(EmailDraftError);
  });

  it('reads availability and price; any failure or bad price reads as off or unpriced', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({ data: { aiAvailable: true, price: { paidWith: 'CREATIVE_CREDITS', creditsPerDesign: 2, availableCredits: 40 }, requests: [] } }, { status: 200 })));
    expect(await emailDraftApi.status(scope)).toEqual({ available: true, price: { paidWith: 'CREATIVE_CREDITS', creditsPerDesign: 2, availableCredits: 40 } });
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({ data: { aiAvailable: true, price: { paidWith: 'CREATIVE_CREDITS', creditsPerDesign: 0, availableCredits: 1 }, requests: [] } }, { status: 200 })));
    expect(await emailDraftApi.status(scope)).toEqual({ available: true, price: null });
    vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('offline'); }));
    expect(await emailDraftApi.status(scope)).toEqual({ available: false, price: null });
    expect(await emailDraftApi.status({ organizationId: 'x', schoolId: scope.schoolId })).toEqual({ available: false, price: null });
  });

  it('a recorded draft offers its options; every other outcome explains itself in plain words in every language', () => {
    expect(emailDraftOptions(view())).toHaveLength(2);
    expect(emailDraftOptions(view({ status: 'APPLIED' }))).toEqual([]);
    expect(emailDraftNotice(view())).toBeNull();
    expect(emailDraftNotice(view({ status: 'BLOCKED', reason: 'CREATIVE_CREDITS_EXHAUSTED', draft: null }))).toBe('noCredits');
    expect(emailDraftNotice(view({ status: 'BLOCKED', reason: 'CREATIVE_EDIT_IN_PROGRESS', draft: null }))).toBe('busy');
    expect(emailDraftNotice(view({ status: 'CONFIGURATION_REQUIRED', draft: null }))).toBe('off');
    expect(emailDraftNotice(view({ status: 'RESULT_REJECTED', draft: null }))).toBe('rejected');
    expect(emailDraftNotice(view({ status: 'FAILED', draft: null }))).toBe('failed');
    expect(emailDraftNotice(view({ status: 'UNKNOWN', draft: null }))).toBe('unknown');
    expect(emailDraftNotice(new EmailDraftError('EMAIL_DRAFT_AI_FORBIDDEN'))).toBe('forbidden');
    expect(emailDraftNotice(new EmailDraftError('SESSION'))).toBe('session');
    expect(emailDraftNotice(new EmailDraftError('EMAIL_DRAFT_PERSISTENCE_UNKNOWN'))).toBe('unknown');
    for (const lang of ['en', 'ko', 'es']) {
      const ai = emailDesignerCopy(lang).ai;
      for (const v of Object.values(ai)) expect(v.length).toBeGreaterThan(0);
      expect(ai.cost).toContain('{n}'); expect(ai.cost).toContain('{left}');
      expect(aiControlText(lang, 'a_EMAIL_DRAFT')).toMatch(/Marcus/);
    }
    expect(emailDraftLanguage('ko-KR')).toBe('ko'); expect(emailDraftLanguage('fr')).toBe('en');
    expect(newEmailDraftKey({ getRandomValues: (b: Uint8Array) => b.fill(7) } as never)).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  });

  it('every option the database accepts becomes designer blocks: notes stay beside an empty picture or video, a button gets its words but no link', () => {
    expect(() => validateEmailDraft({ options: [option] })).not.toThrow();
    const blocks = option.blocks.map(draftBlock);
    expect(blocks).toEqual([{ kind: 'HEADING', text: 'Summer camp, July 7 to 11' }, { kind: 'TEXT', text: 'Hi {{first_name}},\nKids 5 to 12 learn, play and make friends.' },
      { kind: 'PICTURE', assetId: '', note: 'Kids in uniforms at last year\'s camp' }, { kind: 'VIDEO', assetId: '', note: '' }, { kind: 'DIVIDER' }, { kind: 'BUTTON', label: 'Save a spot', url: '' }]);
    // Until the person picks them, nothing chosen by the AI reaches the saved body: no picture, video or link line.
    const body = serializeEmailBlocks(blocks.filter(b => !('assetId' in b && !b.assetId)) as never);
    expect(body).not.toMatch(/\{\{(picture|video):|\]\(https:/);
    expect(body).toContain('# Summer camp, July 7 to 11');
  });

  it('the preview shows a dashed placeholder (with the note) for a picture or video still to choose', () => {
    const c = emailDesignerCopy('en');
    const html = renderToStaticMarkup(<EmailPreview c={c} subject="Camp" assets={new Map()} blocks={[{ kind: 'PICTURE', assetId: '', note: 'Kids at camp' }, { kind: 'VIDEO', assetId: '' }]}/>);
    expect(html).toContain('data-preview-placeholder="PICTURE"');
    expect(html).toContain('Kids at camp');
    expect(html).toContain('data-preview-placeholder="VIDEO"');
    expect(html).not.toContain('<img');
  });

  it('the designer shows the box only when given, and the box waits for the server before taking a brief', () => {
    const api: EmailDraftApi = { status: vi.fn(() => new Promise<never>(() => undefined)), draft: vi.fn(), close: vi.fn() };
    const base = { language: 'en', body: '', subject: '', locked: false, pictures: undefined, checkouts: undefined, checkoutsOpen: false,
      onBody: () => undefined, onOpenCheckouts: () => undefined, checkoutLink: (x: string) => x };
    expect(renderToStaticMarkup(<EmailDesigner {...base}/>)).not.toContain('data-testid="email-ai"');
    const html = renderToStaticMarkup(<EmailDesigner {...base} ai={{ api, scope }}/>);
    expect(html).toContain('data-testid="email-ai"');
    expect(html).toContain('Describe your email');
    expect(html).toMatch(/<textarea[^>]*disabled=""[^>]*data-email-brief=""/);
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*data-email-ask=""/);
    const ko = renderToStaticMarkup(<EmailAiBox api={api} scope={scope} language="ko" c={emailDesignerCopy('ko')} locked={false} onUse={() => undefined}/>);
    expect(ko).toContain('이메일 설명하기');
  });
});
