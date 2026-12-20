import { afterEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { ConversationsRefusal, loadChadReply, setChadReply } from '../src/components/conversations/http';
import { conversationsCopy } from '../src/components/conversations/copy';

// 0814: Chad's panel on a conversation. Same-origin calls, closed commands, verified answers.
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const A = '11111111-1111-4111-8111-111111111111', B = '22222222-2222-4222-8222-222222222222', C = '33333333-3333-4333-8333-333333333333', D = '44444444-4444-4444-8444-444444444444';
const scope = { organizationId: A, schoolId: B };
const view = (patch = {}) => ({ conversationId: C, mode: 'AI', needsStaff: false, version: 1, draft: { turnId: D, reply: 'We open at 4pm.', reason: 'NOT_AUTOMATIC', at: '2026-12-20T10:00:00.000Z' }, ...patch });
afterEach(() => vi.restoreAllMocks());

describe('Chad on a conversation (0814)', () => {
  it('reads the state with a plain GET and refuses a view for another conversation', async () => {
    const fetcher = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(json(200, { data: view(), meta: {} })).mockResolvedValueOnce(json(200, { data: view({ conversationId: D }), meta: {} }));
    expect((await loadChadReply(scope, C)).draft?.reply).toBe('We open at 4pm.');
    expect(fetcher.mock.calls[0]![0]).toBe(`/api/v1/organizations/${A}/schools/${B}/conversations/${C}/chad`);
    expect(fetcher.mock.calls[0]![1]).toMatchObject({ method: 'GET', credentials: 'same-origin' });
    await expect(loadChadReply(scope, C)).rejects.toThrow();
  });
  it('sends take over / hand back / dismiss as a human command with a key and a closed body', async () => {
    const fetcher = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => json(200, { data: view({ mode: 'STAFF', draft: null }), meta: { replayed: false } }));
    expect((await setChadReply(scope, C, 'TAKE_OVER', null, 'k1')).receipt.mode).toBe('STAFF');
    expect(fetcher.mock.calls[0]![1]).toMatchObject({ method: 'POST', body: JSON.stringify({ action: 'TAKE_OVER' }) });
    expect((fetcher.mock.calls[0]![1] as RequestInit).headers).toMatchObject({ 'X-HON-Human-Command': 'conversation.chad.set', 'Idempotency-Key': 'k1' });
    await setChadReply(scope, C, 'DISMISS_DRAFT', D, 'k2');
    expect(fetcher.mock.calls[1]![1]).toMatchObject({ body: JSON.stringify({ action: 'DISMISS_DRAFT', turnId: D }) });
    await expect(setChadReply(scope, C, 'DISMISS_DRAFT', null, 'k3')).rejects.toThrow();
    await expect(setChadReply(scope, C, 'SEND' as never, null, 'k3')).rejects.toThrow();
    expect(fetcher).toHaveBeenCalledTimes(2);
  });
  it('treats a gone suggestion as a definite refusal', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(json(404, { code: 'CHAD_REPLY_NOT_FOUND' }));
    const e = await setChadReply(scope, C, 'DISMISS_DRAFT', D, 'k').catch(x => x);
    expect(e).toBeInstanceOf(ConversationsRefusal); expect(e.code).toBe('CHAD_REPLY_NOT_FOUND');
  });
  it('has every Chad string and draft reason in English, Korean and Spanish', () => {
    const en = conversationsCopy('en').chad;
    for (const language of ['ko', 'es'] as const) {
      const other = conversationsCopy(language).chad;
      expect(Object.keys(other).sort()).toEqual(Object.keys(en).sort());
      expect(Object.keys(other.reason).sort()).toEqual(Object.keys(en.reason).sort());
      expect(conversationsCopy(language).refusal.CHAD_REPLY_NOT_FOUND).toBeTruthy();
    }
    // Every reason the database can give a suggested reply has words.
    const sql = readFileSync(resolve(__dirname, '../../../packages/database/migrations/0814_chad_conversation_replies.sql'), 'utf8');
    for (const reason of ['NOT_AUTOMATIC', 'AUTO_SEND_OFF', 'NEEDS_STAFF', 'HANDOFF_WORD', 'STAFF_TAKEOVER', 'TOO_LONG', 'STREAK', 'NOT_LINKED', 'ADDRESS_MISMATCH', 'MINOR', 'NO_SENDER', 'NO_CONSENT', 'CHAT_OFF']) {
      expect(sql).toContain(`'${reason}'`); expect(en.reason[reason]).toBeTruthy();
    }
  });
  it('the panel only fills the reply box; Chad never sends from the browser', () => {
    const src = readFileSync(resolve(__dirname, '../src/components/conversations/staff-conversations.tsx'), 'utf8');
    expect(src).toContain('onClick={() => setText(chad.draft!.reply)}');
    expect(src).not.toMatch(/replyConversation\([^)]*chad/);
  });
});
