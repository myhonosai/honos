import React from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import { AppState } from 'react-native';
import { StaffApp } from '../src/StaffApp';
import { createStaffApi, type StaffApi } from '../src/api/client';
import { verifyConversation, verifyMyAgents, verifyTurnReceipt } from '../src/api/hon';
import { createNaturalStaffVoice, type ClipPlayer } from '../src/voice/natural-voice';
import { spokenAnswer, StaffVoiceContext, type HeardResult, type StaffVoice, type StaffVoiceFactory } from '../src/voice/voice';
import { ORG, SCHOOL_A } from './fixtures';

const CONV = '55555555-5555-4555-8555-555555555555', TURN = '66666666-6666-4666-8666-666666666666', KEY = '00000000-0000-4000-8000-000000000001';
const school = { organizationId: ORG, schoolId: SCHOOL_A, schoolName: 'North Test School' };
const SPEECH = `https://api.example.test/api/v1/organizations/${ORG}/schools/${SCHOOL_A}/agents/hon/speech`;
const WAV = 'UklGRiQAAABXQVZFZm10IBAAAAABAAEA';

describe('agent voice client', () => {
  const calls: { url: string; init: RequestInit }[] = [];
  const reply = (status: number, body: unknown) => async (url: string, init: RequestInit) => { calls.push({ url, init }); return { status, json: async () => body } as Response; };
  const client = (status: number, body: unknown) => createStaffApi({ baseUrl: 'https://api.example.test/api', getToken: async () => 't', fetchImpl: reply(status, body) as unknown as typeof fetch });
  beforeEach(() => { calls.length = 0; });

  it('reads the voice status for the school and agent, and checks it closed', async () => {
    expect(await client(200, { data: { voice: 'NATURAL', reason: null }, meta: {} }).agentVoice(school, 'hon')).toEqual({ ok: true, data: { voice: 'NATURAL', reason: null } });
    expect(calls[0]!.url).toBe(SPEECH);
    expect(calls[0]!.init.method).toBe('GET');
    expect(await client(200, { data: { voice: 'NATURAL', reason: 'PAUSED' }, meta: {} }).agentVoice(school, 'hon')).toEqual({ ok: false, state: 'unavailable' });
    expect(await client(200, { data: { voice: 'BROWSER', reason: 'NOT_INCLUDED', extra: 1 }, meta: {} }).agentVoice(school, 'hon')).toEqual({ ok: false, state: 'unavailable' });
  });

  it('asks for one clip as a native speech command with a fresh key, and maps refusals', async () => {
    const ok = await client(200, { data: { audio: WAV, mime: 'audio/wav' }, meta: {} }).agentSpeak(school, 'hon', '  Three trials.  ', KEY);
    expect(ok).toEqual({ ok: true, data: { audio: WAV, mime: 'audio/wav' } });
    const { url, init } = calls[0]!;
    expect(url).toBe(SPEECH);
    expect(init.headers).toMatchObject({ Authorization: 'Bearer t', 'X-HON-Human-Command': 'agent.speech.speak', 'Idempotency-Key': KEY, 'Content-Type': 'application/json' });
    expect(init.headers).not.toHaveProperty('Origin');
    expect(JSON.parse(String(init.body))).toEqual({ text: 'Three trials.' });
    expect(await client(429, { code: 'AGENT_SPEECH_BUSY' }).agentSpeak(school, 'hon', 'x', KEY)).toEqual({ ok: false, state: 'busy' });
    expect(await client(503, { code: 'AGENT_SPEECH_UNAVAILABLE' }).agentSpeak(school, 'hon', 'x', KEY)).toEqual({ ok: false, state: 'off' });
    expect(await client(403, { code: 'AGENT_SPEECH_FORBIDDEN' }).agentSpeak(school, 'hon', 'x', KEY)).toEqual({ ok: false, state: 'off' });
    expect(await client(401, {}).agentSpeak(school, 'hon', 'x', KEY)).toEqual({ ok: false, state: 'signed-out' });
    expect(await client(200, { data: { audio: 'not base64!', mime: 'audio/wav' }, meta: {} }).agentSpeak(school, 'hon', 'x', KEY)).toEqual({ ok: false, state: 'failed' });
    const sent = calls.length;
    // Links, empty text and a bad key never leave the phone.
    expect(await client(200, {}).agentSpeak(school, 'hon', 'see https://x.test', KEY)).toEqual({ ok: false, state: 'failed' });
    expect(await client(200, {}).agentSpeak(school, 'hon', '   ', KEY)).toEqual({ ok: false, state: 'failed' });
    expect(await client(200, {}).agentSpeak(school, 'hon', 'x', 'not-a-key')).toEqual({ ok: false, state: 'failed' });
    expect(calls.length).toBe(sent);
  });

  it('spoken answers drop list marks, emphasis and links', () => {
    expect(spokenAnswer('**Three** trials:\n- Monday\n- Tuesday https://x.test/a\n1. Call Sam')).toBe('Three trials: Monday. Tuesday. Call Sam.');
  });
});

describe('agent natural voice', () => {
  const phoneVoice = () => ({ speak: jest.fn((_a: string, _t: string, done: (f: boolean) => void) => done(true)), stopSpeaking: jest.fn(), canListen: () => true, listen: jest.fn() }) as unknown as StaffVoice & { speak: jest.Mock };
  const player = (): ClipPlayer & { play: jest.Mock } => ({ play: jest.fn((_b: string, done: (f: boolean) => void) => { done(true); return { stop: jest.fn() }; }) });
  const flush = () => act(async () => { await Promise.resolve(); await Promise.resolve(); await Promise.resolve(); });

  it("plays the agent's own clip when the school has it", async () => {
    const phone = phoneVoice(), clips = player(), done = jest.fn();
    const api = { speechStatus: jest.fn(async () => ({ ok: true as const, data: { voice: 'NATURAL' as const, reason: null } })), speak: jest.fn(async () => ({ ok: true as const, data: { audio: WAV, mime: 'audio/wav' as const } })) };
    const voice = createNaturalStaffVoice({ api, phone, player: clips, newKey: () => KEY });
    voice.speak('claire', 'Revenue is up.', done);
    await flush();
    expect(api.speak).toHaveBeenCalledWith('claire', 'Revenue is up.', KEY);
    expect(clips.play).toHaveBeenCalledWith(WAV, expect.any(Function));
    expect(phone.speak).not.toHaveBeenCalled();
    expect(done).toHaveBeenCalledWith(true);
  });

  it("uses the phone's voice when the agent voice is off, busy or the answer is long, and remembers it", async () => {
    const phone = phoneVoice(), clips = player();
    const api = { speechStatus: jest.fn(async () => ({ ok: true as const, data: { voice: 'BROWSER' as const, reason: 'NOT_INCLUDED' as const } })), speak: jest.fn() };
    const voice = createNaturalStaffVoice({ api, phone, player: clips, newKey: () => KEY });
    voice.speak('hon', 'Hello.', jest.fn());
    await flush();
    voice.speak('hon', 'Hello again.', jest.fn());
    await flush();
    expect(api.speechStatus).toHaveBeenCalledTimes(1);
    expect(phone.speak).toHaveBeenCalledTimes(2);
    voice.speak('jordan', 'x'.repeat(700), jest.fn());
    await flush();
    expect(phone.speak).toHaveBeenCalledTimes(3);
    expect(api.speak).not.toHaveBeenCalled();
    const busy = { speechStatus: jest.fn(async () => ({ ok: true as const, data: { voice: 'NATURAL' as const, reason: null } })), speak: jest.fn(async () => ({ ok: false as const, state: 'busy' as const })) };
    const second = createNaturalStaffVoice({ api: busy, phone, player: clips, newKey: () => KEY });
    second.speak('hon', 'One.', jest.fn()); await flush();
    second.speak('hon', 'Two.', jest.fn()); await flush();
    expect(busy.speak).toHaveBeenCalledTimes(1);
    expect(clips.play).not.toHaveBeenCalled();
  });
});

describe('voice chat in the HON tab', () => {
  let n = 0;
  const newKey = jest.fn(() => `00000000-0000-4000-8000-${String(++n).padStart(12, '0')}`);
  const session = { token: async () => 't', save: async () => {}, clear: jest.fn(async () => {}), subscribe: () => () => {} };
  const readiness = { data: { contract: true, providerRoute: true, entitlement: true, authorization: true, availableAgentKeys: [], honReply: true, businessPerformance: true,
    availableAnalystKeys: ['claire'], asOf: '2026-11-22T06:00:00.000000Z' }, meta: {} };
  const receipt = (reply: string, agentKeys: string[] = []) => ({ data: { turnId: TURN, conversationId: CONV, status: 'COMPLETED', reason: null, delegatedAgentKeys: agentKeys, actionRequestIds: [],
    workItemIds: [], invocationId: null, reply, replyDetail: { mode: agentKeys.length ? 'DETAILED' : 'STANDARD', step: 1, maxSteps: 3, truncated: false, canContinue: false, continuesTurnId: null, suggestions: [], followUps: [], sources: [] } } });
  const fakeApi = (patch: Partial<StaffApi> = {}): StaffApi => ({
    whereIWork: async () => ({ ok: true, data: { kind: 'one', school } }),
    todayClasses: jest.fn(async () => ({ ok: false as const, state: 'no-staff-access' as const })), roster: jest.fn(), mark: jest.fn(), findStudents: jest.fn(),
    clock: jest.fn(async () => ({ ok: false as const, state: 'no-staff-access' as const })), punch: jest.fn(),
    myAgents: jest.fn(async () => ({ ok: true as const, data: verifyMyAgents(readiness) })),
    startConversation: jest.fn(async () => ({ ok: true as const, data: verifyConversation({ data: { id: CONV, title: 'HON Staff app', createdAt: '2026-11-22T06:00:00.000Z', updatedAt: '2026-11-22T06:00:00.000Z', turnCount: 0, status: 'READY' } }) })),
    ask: jest.fn(async () => ({ ok: true as const, data: verifyTurnReceipt(receipt('**Three** trials this week.'), CONV, 'hon') })),
    findContacts: jest.fn(), contactCard: jest.fn(), inbox: jest.fn(), conversation: jest.fn(), markRead: jest.fn(), reply: jest.fn(),
    kaiCurricula: jest.fn(), kaiAsk: jest.fn(), kaiRead: jest.fn(), kaiRetry: jest.fn(), kaiSave: jest.fn(), agentVoice: jest.fn(), agentSpeak: jest.fn(), sops: jest.fn(), sop: jest.fn(), acknowledgeSop: jest.fn(),
    ...patch,
  });
  /** A phone voice the test drives: each listen waits for the test to say what was heard; speaking finishes on a later tick. */
  const fakeVoice = () => {
    const listens: { partial(t: string): void; end(r: HeardResult): void }[] = [];
    const cancel = jest.fn();
    const voice = {
      speak: jest.fn((_a: string, _t: string, done: (f: boolean) => void) => { setTimeout(() => done(true), 0); }),
      stopSpeaking: jest.fn(),
      canListen: () => true,
      listen: jest.fn((on: { partial(t: string): void; end(r: HeardResult): void }) => { listens.push(on); return { stop: jest.fn(), cancel }; }),
    };
    return { voice, listens, cancel };
  };
  const open = async (api: StaffApi, voice: StaffVoice | null) => {
    const factory: StaffVoiceFactory | null = voice ? () => voice : null;
    await render(<StaffVoiceContext.Provider value={factory}><StaffApp api={api} session={session} version="0.1.0" newKey={newKey} /></StaffVoiceContext.Provider>);
    await fireEvent.press(await screen.findByRole('tab', { name: 'HON' }));
  };
  const heard = async (on: { end(r: HeardResult): void }, result: HeardResult) => { await act(async () => { on.end(result); }); };

  it('talk, hear the answer, and the microphone opens again for the next question', async () => {
    const api = fakeApi();
    const { voice, listens } = fakeVoice();
    await open(api, voice);
    await fireEvent.press(await screen.findByRole('button', { name: 'Talk with HON' }));
    expect(listens.length).toBe(1);
    await act(async () => { listens[0]!.partial('How many trials'); });
    expect(screen.getByDisplayValue('How many trials')).toBeTruthy();
    await heard(listens[0]!, { kind: 'heard', text: 'How many trials this week?' });
    expect(await screen.findByText('**Three** trials this week.')).toBeTruthy();
    expect(api.ask).toHaveBeenCalledWith(school, CONV, 'hon', 'How many trials this week?', expect.any(String), true);
    expect(voice.speak).toHaveBeenCalledWith('hon', 'Three trials this week.', expect.any(Function));
    await act(async () => { await new Promise(r => setTimeout(r, 5)); });
    expect(listens.length).toBe(2);
    // A short pause keeps the chat open (owner 2026-12-04, "like ChatGPT voice"): it listens again QUIET_LISTENS times.
    await heard(listens[1]!, { kind: 'nothing' });
    expect(listens.length).toBe(3);
    await heard(listens[2]!, { kind: 'nothing' });
    expect(listens.length).toBe(4);
    // Then going quiet ends the chat without a scolding note.
    await heard(listens[3]!, { kind: 'nothing' });
    expect(listens.length).toBe(4);
    expect(screen.getByRole('button', { name: 'Talk with HON' })).toBeTruthy();
    expect(screen.queryByText(/didn't catch that/)).toBeNull();
  });

  it('asks the chosen analysis agent and reads its answer in that agent’s voice', async () => {
    const api = fakeApi({ ask: jest.fn(async () => ({ ok: true as const, data: verifyTurnReceipt(receipt('Revenue is up.', ['claire']), CONV, 'claire') })) });
    const { voice, listens } = fakeVoice();
    await open(api, voice);
    await fireEvent.press(await screen.findByRole('button', { name: 'Ask Claire, Business performance' }));
    await fireEvent.press(screen.getByRole('button', { name: 'Talk with Claire' }));
    await heard(listens[0]!, { kind: 'heard', text: 'How is revenue?' });
    expect(await screen.findByText('Revenue is up.')).toBeTruthy();
    expect(voice.speak).toHaveBeenCalledWith('claire', 'Revenue is up.', expect.any(Function));
  });

  it('End stops listening; switching agent stops the chat', async () => {
    const { voice, listens, cancel } = fakeVoice();
    await open(fakeApi(), voice);
    await fireEvent.press(await screen.findByRole('button', { name: 'Talk with HON' }));
    await fireEvent.press(screen.getByRole('button', { name: 'End voice chat' }));
    expect(cancel).toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'Talk with HON' })).toBeTruthy();
    await fireEvent.press(screen.getByRole('button', { name: 'Talk with HON' }));
    expect(listens.length).toBe(2);
    await fireEvent.press(screen.getByRole('button', { name: 'Ask Claire, Business performance' }));
    expect(cancel).toHaveBeenCalledTimes(2);
    expect(screen.getByRole('button', { name: 'Talk with Claire' })).toBeTruthy();
  });

  it('going to the background ends the chat', async () => {
    const handlers: ((s: string) => void)[] = [];
    const spy = jest.spyOn(AppState, 'addEventListener').mockImplementation((_t, h) => { handlers.push(h as (s: string) => void); return { remove: jest.fn() } as never; });
    const { voice, cancel } = fakeVoice();
    await open(fakeApi(), voice);
    await fireEvent.press(await screen.findByRole('button', { name: 'Talk with HON' }));
    await act(async () => { handlers.forEach(h => h('background')); });
    expect(cancel).toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'Talk with HON' })).toBeTruthy();
    spy.mockRestore();
  });

  it('a failed question ends the chat and keeps the words to retry by tapping Ask', async () => {
    const { voice, listens } = fakeVoice();
    await open(fakeApi({ ask: jest.fn(async () => ({ ok: false as const, state: 'unknown' as const })) }), voice);
    await fireEvent.press(await screen.findByRole('button', { name: 'Talk with HON' }));
    await heard(listens[0]!, { kind: 'heard', text: 'Who is on trial?' });
    expect(await screen.findByText('Not sure it went through. Tap Ask again to retry safely.')).toBeTruthy();
    expect(screen.getByDisplayValue('Who is on trial?')).toBeTruthy();
    expect(voice.speak).not.toHaveBeenCalled();
    expect(listens.length).toBe(1);
  });

  it('a denied microphone says how to turn it on', async () => {
    const { voice, listens } = fakeVoice();
    await open(fakeApi(), voice);
    await fireEvent.press(await screen.findByRole('button', { name: 'Talk with HON' }));
    await heard(listens[0]!, { kind: 'denied' });
    expect(screen.getByText(/microphone is off for HON Staff/)).toBeTruthy();
  });

  it('no voice on the phone means no Talk button, and the keyboard tip shows instead', async () => {
    await open(fakeApi(), null);
    expect(await screen.findByLabelText('Question for HON')).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Talk with/ })).toBeNull();
    expect(screen.getByText(/microphone on your keyboard/)).toBeTruthy();
  });
});
