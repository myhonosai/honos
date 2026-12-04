import { afterEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { ConversationDetail } from '@hon/contracts';
import { canReplyTo } from '../src/components/conversations/staff-conversations';
import { conversationsCopy } from '../src/components/conversations/copy';
import { CONVERSATION_REFUSALS, ConversationsRefusal, linkConversation } from '../src/components/conversations/http';

// 0733 website chat in the inbox (docs/architecture/SCHOOL_WEBSITE_CHAT.md): reply box, visitor details, possible match link.
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const A = '11111111-1111-4111-8111-111111111111', B = '22222222-2222-4222-8222-222222222222', C = '33333333-3333-4333-8333-333333333333';
const P = '44444444-4444-4444-8444-444444444444', L = '55555555-5555-4555-8555-555555555555', S = '66666666-6666-4666-8666-666666666666';
const T = '2026-12-03T05:00:00.000Z';
const scope = { organizationId: A, schoolId: B };
const row = (patch = {}) => ({ conversationId: C, channel: 'WEB_CHAT', contactAddress: `web:${S}`, contactName: 'Sam', personId: null, leadId: null, leadStatus: null, leadStage: null,
  status: 'OPEN', unread: 0, tags: [], assignedTo: null, lastMessage: null, lastMessageAt: T, lastInboundAt: T, version: 3, ...patch });
const visitor = (patch = {}) => ({ name: 'Sam', email: 'sam@example.invalid', phone: null, chatOn: true, lastVisitorAt: T, possibleMatch: null, ...patch });
const contact = (patch = {}) => ({ person: null, lead: null, nextAppointment: null, peopleWithNumber: 0, schoolCanText: false, visitor: visitor(), ...patch });
const detail = (patch: { canManage?: boolean; channel?: string; contact?: object } = {}) =>
  ({ conversation: row(patch.channel ? { channel: patch.channel, contactAddress: '+15125550100' } : {}), contact: patch.contact ?? contact(), messages: [], hasOlder: false,
    canManage: patch.canManage ?? true }) as unknown as ConversationDetail;
afterEach(() => vi.restoreAllMocks());

describe('website chat reply box', () => {
  it('opens for a manager while the website chat is on, with no link, consent or texting number needed', () => {
    expect(canReplyTo(detail())).toBe(true);
    expect(canReplyTo(detail({ canManage: false }))).toBe(false);
    expect(canReplyTo(detail({ contact: contact({ visitor: visitor({ chatOn: false }) }) }))).toBe(false);
    expect(canReplyTo(null)).toBe(false);
  });
  it('keeps the texting rule for SMS: a linked person who agreed to texts and an active number', () => {
    const person = { personId: P, givenName: 'Ada', familyName: 'Lee', phone: '+15125550100', email: null, smsConsent: 'OPTED_IN' };
    expect(canReplyTo(detail({ channel: 'SMS', contact: { ...contact({ person, schoolCanText: true }), visitor: undefined } }))).toBe(true);
    expect(canReplyTo(detail({ channel: 'SMS', contact: { ...contact({ person: { ...person, smsConsent: 'NONE' }, schoolCanText: true }) } }))).toBe(false);
    expect(canReplyTo(detail({ channel: 'SMS', contact: contact({ schoolCanText: true }) }))).toBe(false);
  });
});

describe('linking a possible match', () => {
  it('sends the link command with its key, version, person and lead, and checks the receipt', async () => {
    const fetcher = vi.spyOn(globalThis, 'fetch').mockResolvedValue(json(200, { data: { conversation: row({ personId: P, leadId: L, version: 4 }),
      contact: contact({ person: { personId: P, givenName: 'Ada', familyName: 'Lee', phone: null, email: 'ada@example.invalid', smsConsent: 'NONE' } }) }, meta: { replayed: false } }));
    const out = await linkConversation(scope, C, 3, P, L, 'key-1');
    expect(out.receipt.conversation.personId).toBe(P);
    const [url, init] = fetcher.mock.calls[0]!;
    expect(url).toBe(`/api/v1/organizations/${A}/schools/${B}/conversations/${C}/link`);
    expect(init).toMatchObject({ method: 'POST', credentials: 'same-origin', body: JSON.stringify({ expectedVersion: 3, personId: P, leadId: L }) });
    expect((init as RequestInit).headers).toMatchObject({ 'X-HON-Human-Command': 'conversation.link', 'Idempotency-Key': 'key-1' });
    await expect(linkConversation(scope, C, 3, 'nope', null, 'k')).rejects.toThrow();
    expect(fetcher).toHaveBeenCalledTimes(1);
  });
  it('refuses a receipt that is not linked, and reads CONVERSATION_CHAT_OFF as a definite refusal', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(json(200, { data: { conversation: row(), contact: contact() }, meta: { replayed: false } }))
      .mockResolvedValueOnce(json(422, { code: 'CONVERSATION_CHAT_OFF' }));
    await expect(linkConversation(scope, C, 3, P, null, 'k')).rejects.toThrow();
    const refusal = await linkConversation(scope, C, 3, P, null, 'k').catch(e => e);
    expect(refusal).toBeInstanceOf(ConversationsRefusal); expect(refusal.code).toBe('CONVERSATION_CHAT_OFF');
  });
});

describe('website chat copy and screen', () => {
  it('has every new string and refusal in English, Korean and Spanish', () => {
    for (const language of ['en', 'ko', 'es'] as const) {
      const c = conversationsCopy(language);
      for (const key of ['visitor', 'visitorEmail', 'visitorPhone', 'notGiven', 'visitorNote', 'linkMatch', 'linked', 'unknownLink', 'webChatOff', 'webChatSent', 'webChatHint'] as const)
        expect(c[key], `${language} ${key}`).toBeTruthy();
      expect(c.possibleMatch('Ada Lee', 'EMAIL')).toContain('Ada Lee');
      for (const code of CONVERSATION_REFUSALS) expect(c.refusal[code], `${language} ${code}`).toBeTruthy();
    }
  });
  it('shows the visitor details and the possible match only for a website chat, and links only by staff action', () => {
    const source = readFileSync(resolve(__dirname, '../src/components/conversations/staff-conversations.tsx'), 'utf8');
    expect(source).toContain('data-web-chat-visitor');
    expect(source).toContain('data-possible-match');
    expect(source).toMatch(/onClick=\{\(\) => void link\(open\.conversation, visitor\.possibleMatch!\.personId, visitor\.possibleMatch!\.leadId\)\}/);
    expect(source.match(/linkConversation\(/g)).toHaveLength(1);
  });
});
