import { afterEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { CONVERSATION_AI_AUDIENCES_COMMAND } from '@hon/contracts';
import { loadAudiences, saveAudiences, TrainAiRefusal } from '../src/components/conversation-ai/http';
import { audiencesCopy, audiencesInput } from '../src/components/conversation-ai/audiences';
import { conversationsCopy } from '../src/components/conversations/copy';

// 0819: "Who is texting" on the Conversation AI setup page.
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const A = '11111111-1111-4111-8111-111111111111', B = '22222222-2222-4222-8222-222222222222';
const scope = { organizationId: A, schoolId: B };
const empty = { leads: { mode: 'FOLLOW', instructions: null }, members: { mode: 'FOLLOW', instructions: null }, updatedAt: null, version: 0 };
afterEach(() => vi.restoreAllMocks());

describe('Who is texting (0819)', () => {
  it('reads with a plain GET and saves as its own human command with a key; an unchecked answer is never a success', async () => {
    const saved = { leads: { mode: 'FOLLOW', instructions: 'Offer a free trial.' }, members: { mode: 'ASSIST', instructions: null }, updatedAt: '2026-12-23T10:00:00.000Z', version: 1 };
    const fetcher = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(json(200, { data: empty, meta: {} }))
      .mockResolvedValueOnce(json(200, { data: { audiences: saved }, meta: { replayed: false } }))
      .mockResolvedValueOnce(json(200, { data: { audiences: { ...saved, version: 0 } }, meta: { replayed: false } }))
      .mockResolvedValueOnce(json(409, { code: 'CONVERSATION_VERSION_CONFLICT' }));
    expect(await loadAudiences(scope)).toEqual(empty);
    expect(fetcher.mock.calls[0]![0]).toBe(`/api/v1/organizations/${A}/schools/${B}/conversation-ai/audiences`);
    expect(fetcher.mock.calls[0]![1]).toMatchObject({ method: 'GET', credentials: 'same-origin' });
    const input = { expectedVersion: 0, leads: { mode: 'FOLLOW' as const, instructions: 'Offer a free trial.' }, members: { mode: 'ASSIST' as const, instructions: null } };
    expect((await saveAudiences(scope, input, 'k1')).receipt.audiences.members.mode).toBe('ASSIST');
    expect(fetcher.mock.calls[1]![1]).toMatchObject({ method: 'POST', body: JSON.stringify(input) });
    expect((fetcher.mock.calls[1]![1] as RequestInit).headers).toMatchObject({ 'X-HON-Human-Command': CONVERSATION_AI_AUDIENCES_COMMAND, 'Idempotency-Key': 'k1' });
    await expect(saveAudiences(scope, input, 'k2')).rejects.toThrow();
    await expect(saveAudiences(scope, input, 'k3')).rejects.toBeInstanceOf(TrainAiRefusal);
    await expect(saveAudiences(scope, { ...input, members: { mode: 'AUTOMATIC' as never, instructions: null } }, 'k4')).rejects.toThrow();
    expect(fetcher).toHaveBeenCalledTimes(4);
  });
  it('builds only input the server accepts: trimmed notes, blank as null, at most 600 characters', () => {
    const d = (leads: string, members = '') => ({ leads: { mode: 'FOLLOW' as const, instructions: leads }, members: { mode: 'OFF' as const, instructions: members } });
    expect(audiencesInput(d('  Offer a trial.  '), 3)).toEqual({ expectedVersion: 3, leads: { mode: 'FOLLOW', instructions: 'Offer a trial.' }, members: { mode: 'OFF', instructions: null } });
    expect(audiencesInput(d('   '), 0)?.leads.instructions).toBeNull();
    expect(audiencesInput(d('x'.repeat(601)), 0)).toBeNull();
    expect(audiencesInput(d('ok', 'x'.repeat(600)), 0)?.members.instructions).toHaveLength(600);
  });
  it('has every string in English, Korean and Spanish, and words for the new suggested-reply reason', () => {
    const keys = (o: object): string[] => Object.entries(o).flatMap(([k, v]) => v && typeof v === 'object' ? keys(v).map(x => `${k}.${x}`) : [k]).sort();
    for (const language of ['ko', 'es'] as const) expect(keys(audiencesCopy[language])).toEqual(keys(audiencesCopy.en));
    const sql = readFileSync(resolve(__dirname, '../../../packages/database/migrations/0819_chad_reply_audiences.sql'), 'utf8');
    expect(sql).toContain("'AUDIENCE_LIMITED'");
    for (const language of ['en', 'ko', 'es'] as const) expect(conversationsCopy(language).chad.reason.AUDIENCE_LIMITED).toBeTruthy();
  });
  it('is shown on the setup page next to the channel modes', () => {
    const src = readFileSync(resolve(__dirname, '../src/components/conversation-ai/train-ai.tsx'), 'utf8');
    expect(src).toContain('<AudiencesCard scope=');
  });
});
