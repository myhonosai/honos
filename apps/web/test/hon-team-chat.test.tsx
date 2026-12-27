import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { HonAnalystAgentKey, HonConversationReadiness, HonConversationThread, HonConversationTurn, HonTurnReceipt } from '@hon/contracts';
import {
  TEAM_CHAT_TITLE_PREFIX, TEAM_PLAN_QUESTION, latestTeamChat, parseTeamAddress, teamCanPlan, teamChatMessages, teamChatTitle, teamMemberState, teamPlanRequest,
  teamRoundTargets, teamSpokenParts, teamTalkers, teamTurnRequest, routeTeamQuestion, teamHandoff,
} from '../src/components/hon-command/hon-team-chat-model';
import { newTeamRound, runTeamRound, type TeamRoundDeps } from '../src/components/hon-command/hon-team-chat-round';
import { HonTeamChatView, type HonTeamChatViewProps } from '../src/components/hon-command/hon-team-chat';
import { HonConversationError, prepareTurn } from '../src/components/hon-command/hon-conversation-http';
import { teamChatText } from '../src/components/hon-command/hon-team-chat-copy';
import { HON_AGENT_VOICES } from '../src/components/hon-command/hon-voice';

const id = (n: number) => `${String(n).repeat(8)}-${String(n).repeat(4)}-4${String(n).repeat(3)}-8${String(n).repeat(3)}-${String(n).repeat(12)}`;
const AT = '2026-11-17T01:00:00.000Z';
const SCHOOL = { organizationId: id(1), schoolId: id(2) };
const readiness = (over: Partial<HonConversationReadiness> = {}): HonConversationReadiness => ({ contract: true, providerRoute: true, entitlement: true, authorization: true,
  availableAgentKeys: ['marcus'], honReply: true, businessPerformance: true, availableAnalystKeys: ['alex', 'jordan', 'lena'] as HonAnalystAgentKey[], asOf: AT, ...over });
const turn = (n: number, role: HonConversationTurn['role'], text: string | null, over: Partial<HonConversationTurn> = {}): HonConversationTurn => ({
  turnId: id(n), role, text, createdAt: AT, status: 'COMPLETED', reason: null, references: { workItemId: null, actionRequestId: null, invocationId: null }, replyDetail: null, ...over });
const thread = (turns: HonConversationTurn[]): HonConversationThread => ({ id: id(5), title: `${TEAM_CHAT_TITLE_PREFIX}Kids program`, createdAt: AT, updatedAt: AT, turnCount: turns.length / 2, status: 'COMPLETED', turns });
const Q = 'How do we grow the kids program?';
const ROUND = thread([turn(1, 'HUMAN', Q), turn(1, 'hon', 'HON view.'), turn(2, 'HUMAN', Q), turn(2, 'claire', 'Claire view.'), turn(3, 'HUMAN', Q), turn(3, 'jordan', 'Jordan view.')]);

describe('team chat: who can talk', () => {
  it('lists HON and each analyst readiness offers, in team order', () => {
    expect(teamTalkers(readiness())).toEqual(['hon', 'claire', 'alex', 'jordan', 'lena', 'marcus']);
    expect(teamTalkers(readiness({ businessPerformance: false, availableAnalystKeys: ['jordan'], availableAgentKeys: [] }))).toEqual(['hon', 'jordan']);
    expect(teamTalkers(readiness({ honReply: false }))).toEqual([]);
    expect(teamTalkers(null)).toEqual([]);
    // 0806: Maya (whole at-risk list), Marcus, Chad and Kai talk when readiness offers them; in team order.
    expect(teamTalkers(readiness({ availableAnalystKeys: ['maya'] as HonAnalystAgentKey[], availableAgentKeys: ['kai', 'chad', 'marcus'] })))
      .toEqual(['hon', 'claire', 'marcus', 'chad', 'maya', 'kai']);
  });
  it('shows Marcus, Chad, Maya and Kai as able to chat when offered, and anyone not offered as not available', () => {
    const talkers = teamTalkers(readiness({ businessPerformance: false, availableAnalystKeys: ['maya'] as HonAnalystAgentKey[], availableAgentKeys: ['marcus', 'chad', 'kai'] }));
    expect(['marcus', 'chad', 'maya', 'kai'].map((k) => teamMemberState(k as never, talkers))).toEqual(['TALKS', 'TALKS', 'TALKS', 'TALKS']);
    expect(teamMemberState('jordan', talkers)).toBe('NOT_AVAILABLE');
    expect(teamMemberState('hon', talkers)).toBe('TALKS');
    const none = teamTalkers(readiness({ availableAnalystKeys: [], availableAgentKeys: [] }));
    expect(['marcus', 'chad', 'maya', 'kai'].map((k) => teamMemberState(k as never, none))).toEqual(Array(4).fill('NOT_AVAILABLE'));
  });
});

describe('team chat: addressing', () => {
  it('picks one teammate or everyone from the start of a message', () => {
    expect(parseTeamAddress('@Jordan how full is Tuesday?')).toEqual({ to: 'jordan', text: 'how full is Tuesday?' });
    expect(parseTeamAddress('Lena, any campaign ideas?')).toEqual({ to: 'lena', text: 'any campaign ideas?' });
    expect(parseTeamAddress('Hey Alex what should I focus on')).toEqual({ to: 'alex', text: 'what should I focus on' });
    expect(parseTeamAddress('Everyone: plan the open house')).toEqual({ to: 'everyone', text: 'plan the open house' });
    expect(parseTeamAddress('Todos, ¿qué hacemos?')).toEqual({ to: 'everyone', text: '¿qué hacemos?' });
    expect(parseTeamAddress('ask claire about revenue')).toEqual({ to: 'claire', text: 'about revenue' });
    expect(parseTeamAddress('Marcus, which source brings leads?')).toEqual({ to: 'marcus', text: 'which source brings leads?' });
    expect(parseTeamAddress('@Chad how many follow-ups are late?')).toEqual({ to: 'chad', text: 'how many follow-ups are late?' });
    expect(parseTeamAddress('Maya: who might quit?')).toEqual({ to: 'maya', text: 'who might quit?' });
    expect(parseTeamAddress('hey Kai what should we test next')).toEqual({ to: 'kai', text: 'what should we test next' });
  });
  it('leaves ordinary sentences, unknown names and bare names alone', () => {
    expect(parseTeamAddress('Jordan said classes are full')).toEqual({ to: null, text: 'Jordan said classes are full' });
    expect(parseTeamAddress('Bob, write a campaign')).toEqual({ to: null, text: 'Bob, write a campaign' });
    expect(parseTeamAddress('Marcus said leads are up')).toEqual({ to: null, text: 'Marcus said leads are up' });
    expect(parseTeamAddress('@Jordan')).toEqual({ to: null, text: '@Jordan' });
    expect(parseTeamAddress('  What is new?  ')).toEqual({ to: null, text: 'What is new?' });
  });
  it('sends everyone to every talker in order and one teammate only when they can talk', () => {
    const talkers = teamTalkers(readiness({ availableAnalystKeys: ['jordan'] }));
    expect(teamRoundTargets('everyone', talkers)).toEqual(['hon', 'claire', 'jordan', 'marcus']);
    expect(teamRoundTargets('marcus', talkers)).toEqual(['marcus']);
    expect(teamRoundTargets('kai', talkers)).toEqual([]);
    expect(teamRoundTargets('jordan', talkers)).toEqual(['jordan']);
    expect(teamRoundTargets('lena', talkers)).toEqual([]);
  });
  it('builds the exact ordinary turns: HON a standard question, analysts a bare delegation, the plan a detailed HON question', () => {
    expect(teamTurnRequest('hon', 'Hi')).toEqual({ text: 'Hi', delegation: null, replyMode: 'STANDARD' });
    expect(teamTurnRequest('lena', 'Hi')).toEqual({ text: 'Hi', delegation: { agentKey: 'lena' } });
    expect(teamPlanRequest()).toEqual({ text: TEAM_PLAN_QUESTION, delegation: null, replyMode: 'DETAILED' });
    expect(() => prepareTurn(SCHOOL, id(5), teamPlanRequest())).not.toThrow();
    for (const k of ['claire', 'alex', 'jordan', 'lena', 'marcus', 'chad', 'maya', 'kai'] as const) expect(() => prepareTurn(SCHOOL, id(5), teamTurnRequest(k, Q))).not.toThrow();
    expect(teamTurnRequest('marcus', 'Hi')).toEqual({ text: 'Hi', delegation: { agentKey: 'marcus' } });
    expect(teamTurnRequest('maya', 'Hi')).toEqual({ text: 'Hi', delegation: { agentKey: 'maya' } });
  });
  it('titles and finds team chats', () => {
    expect(teamChatTitle('  What   should we do  ')).toBe(`${TEAM_CHAT_TITLE_PREFIX}What should we do`);
    expect(teamChatTitle('x'.repeat(200)).length).toBeLessThanOrEqual(TEAM_CHAT_TITLE_PREFIX.length + 60);
    const items = [{ id: id(3), title: 'Question', createdAt: AT, updatedAt: AT, turnCount: 1, status: 'COMPLETED' as const }, { id: id(4), title: `${TEAM_CHAT_TITLE_PREFIX}A`, createdAt: AT, updatedAt: AT, turnCount: 1, status: 'COMPLETED' as const }];
    expect(latestTeamChat(items)?.id).toBe(id(4));
    expect(latestTeamChat(items.slice(0, 1))).toBeNull();
  });
});

describe('team chat: HON leads (owner 2026-12-18)', () => {
  const all = teamTalkers(readiness());
  it('sends a question to the one teammate whose area it is, else HON', () => {
    expect(routeTeamQuestion('What did we do in revenue this month?', all)).toBe('claire');
    expect(routeTeamQuestion('Which classes have no instructor?', all)).toBe('jordan');
    expect(routeTeamQuestion('Any campaign ideas for the open house?', all)).toBe('lena');
    expect(routeTeamQuestion('What should we focus on this week?', all)).toBe('alex');
    expect(routeTeamQuestion('Is everyone here?', all)).toBe('hon');
    expect(routeTeamQuestion('Who is in the chat?', all)).toBe('hon');
    expect(routeTeamQuestion("What's today", all)).toBe('hon');
    expect(routeTeamQuestion('Hello', all)).toBe('hon');
    expect(teamRoundTargets('team', all, 'How was revenue?')).toEqual(['claire']);
    expect(teamRoundTargets('team', all, 'Is everyone here?')).toEqual(['hon']);
  });
  it('moves a question to the nearest teammate who can chat, and never asks one who cannot', () => {
    // Marcus is not in chat here (his switch is off): marketing goes to Lena; without Lena, to HON.
    const noMarcus = all.filter((k) => k !== 'marcus');
    expect(routeTeamQuestion('How is our marketing doing?', noMarcus)).toBe('lena');
    expect(routeTeamQuestion('How is our marketing doing?', ['hon', 'claire'])).toBe('hon');
    expect(routeTeamQuestion('How was revenue?', ['hon', 'jordan'])).toBe('hon');
    // When Marcus can chat (0806), marketing is his; leads go to Chad, at-risk students to Maya, curriculum to Kai.
    expect(routeTeamQuestion('How is our marketing doing?', all)).toBe('marcus');
    const nine = teamTalkers(readiness({ availableAnalystKeys: ['alex', 'jordan', 'lena', 'maya'] as HonAnalystAgentKey[], availableAgentKeys: ['marcus', 'kai', 'chad'] }));
    expect(nine).toHaveLength(9);
    expect([routeTeamQuestion('Which leads need a follow-up?', nine), routeTeamQuestion('Who is at risk of leaving?', nine), routeTeamQuestion('What is in the yellow belt curriculum?', nine)]).toEqual(['chad', 'maya', 'kai']);
  });
  it('review: ties go to HON, and without HON an unmatched question goes to the first teammate who can chat', () => {
    expect(routeTeamQuestion('Who made the schedule?', all)).toBe('jordan');
    expect(routeTeamQuestion('How much revenue do the kids classes bring?', all)).toBe('hon');
    expect(teamRoundTargets('team', ['claire', 'jordan'] as never, 'Hello')).toEqual(['claire']);
    expect(teamRoundTargets('team', [], 'Hello')).toEqual([]);
  });
  it('matches short words whole: "add" is not "ad"', () => {
    expect(routeTeamQuestion('Can you add a note?', all)).toBe('hon');
  });
  it('"team" means HON leads, "everyone" still asks everyone', () => {
    expect(parseTeamAddress('Team, who is here?')).toEqual({ to: 'team', text: 'who is here?' });
    expect(parseTeamAddress('Everyone, plan the open house')).toEqual({ to: 'everyone', text: 'plan the open house' });
  });
  it('reads HON\'s hand-off line only for a teammate in the chat who has not answered yet', () => {
    expect(teamHandoff('HANDOFF: jordan\nJordan will take this one.', all)).toBe('jordan');
    expect(teamHandoff('handoff: Claire\nClaire will answer.', all)).toBe('claire');
    expect(teamHandoff('HANDOFF: marcus\nMarcus will answer.', all)).toBe('marcus');
    expect(teamHandoff('HANDOFF: marcus\nMarcus will answer.', all.filter((k) => k !== 'marcus'))).toBeNull();
    expect(teamHandoff('HANDOFF: jordan\n...', all, ['hon', 'jordan'])).toBeNull();
    expect(teamHandoff('HANDOFF: hon', all)).toBeNull();
    expect(teamHandoff('Jordan can help. HANDOFF: jordan', all)).toBeNull();
    expect(teamHandoff(null, all)).toBeNull();
  });
  it('never shows or reads the hand-off line', () => {
    const t = thread([turn(1, 'HUMAN', 'Which classes are empty?'), turn(1, 'hon', 'HANDOFF: jordan\nJordan will take this one.')]);
    expect(teamChatMessages(t)[1]).toMatchObject({ kind: 'agent', key: 'hon', text: 'Jordan will take this one.' });
    expect(teamSpokenParts([{ key: 'hon', reply: 'HANDOFF: jordan\nJordan will take this one.' }], (n) => `${n} says:`)[0]!.text).toBe('HON says: Jordan will take this one.');
    expect(teamSpokenParts([{ key: 'hon', reply: 'HANDOFF: jordan' }], (n) => `${n} says:`)).toEqual([]);
  });
  it('tells the server who is in the chat, only for rounds HON leads', () => {
    const led = prepareTurn(SCHOOL, id(5), teamTurnRequest('hon', 'hi'), { team: ['jordan', 'hon', 'olivia'] });
    expect(led.team).toBe('hon,jordan');
    expect('team' in prepareTurn(SCHOOL, id(5), teamTurnRequest('hon', 'hi'))).toBe(false);
  });
});

describe('team chat: messages', () => {
  it('shows one question asked of several teammates once, then each answer', () => {
    const m = teamChatMessages(ROUND);
    expect(m.map((x) => x.kind === 'you' ? `you:${x.to.join(',')}` : x.key)).toEqual(['you:hon,claire,jordan', 'hon', 'claire', 'jordan']);
    expect(teamCanPlan(m)).toBe(true);
  });
  it('keeps separate questions separate and marks HON’s team plan', () => {
    const m = teamChatMessages(thread([...ROUND.turns, turn(4, 'HUMAN', TEAM_PLAN_QUESTION), turn(4, 'hon', '1. Do this.'), turn(6, 'HUMAN', 'Jordan only?'), turn(6, 'jordan', null, { status: 'FAILED', reason: 'RESULT_CONCEALED' })]));
    expect(m.map((x) => x.kind === 'you' ? `you:${x.to.join(',')}` : `${x.key}${x.kind === 'agent' && x.plan ? ':plan' : ''}`))
      .toEqual(['you:hon,claire,jordan', 'hon', 'claire', 'jordan', 'you:hon', 'hon:plan', 'you:jordan', 'jordan']);
    // Only a teammate answer since the last plan offers another plan; a hidden answer does not count.
    expect(teamCanPlan(m)).toBe(false);
    expect(teamCanPlan(teamChatMessages(thread([turn(1, 'HUMAN', 'Hi'), turn(1, 'hon', 'Hello.')])))).toBe(false);
    expect(teamChatMessages(null)).toEqual([]);
  });
  it('reads each answer aloud with the teammate’s name first and in their own voice', () => {
    const parts = teamSpokenParts([{ key: 'hon', reply: 'Focus on trials.' }, { key: 'jordan', reply: null }, { key: 'lena', reply: ' Run a buddy week. ' }], (name) => teamChatText('en', 'said', { name }));
    expect(parts).toEqual([{ text: 'HON says: Focus on trials.', profile: HON_AGENT_VOICES.hon }, { text: 'Lena says: Run a buddy week.', profile: HON_AGENT_VOICES.lena }]);
    expect(teamChatText('ko', 'said', { name: 'Lena' })).toBe('Lena:');
  });
});

describe('team chat: one round', () => {
  const receipt = (n: number, reply: string | null): HonTurnReceipt => ({ turnId: id(n), conversationId: id(5), status: 'COMPLETED', reason: null, delegatedAgentKeys: [], actionRequestIds: [], workItemIds: [], invocationId: null, reply, replyDetail: null });
  const harness = (fail: (key: string, attempt: number) => Error | null = () => null) => {
    const sent: { key: string; body: string }[] = []; const busy: unknown[] = []; let live = true; let refreshes = 0; const attempts = new Map<string, number>();
    const deps: TeamRoundDeps = {
      create: async () => ({ id: id(5), title: `${TEAM_CHAT_TITLE_PREFIX}Q`, createdAt: AT, updatedAt: AT, turnCount: 0, status: 'COMPLETED' }),
      sendTurn: async (prepared) => {
        const body = JSON.parse(prepared.body) as { delegation: { agentKey: string } | null };
        const who = body.delegation?.agentKey ?? 'hon'; const n = (attempts.get(prepared.key) ?? 0) + 1; attempts.set(prepared.key, n);
        sent.push({ key: prepared.key, body: prepared.body });
        const error = fail(who, n); if (error) throw error;
        return receipt(sent.length, `${who} answer`);
      },
      prepare: (conversationId, request) => prepareTurn(SCHOOL, conversationId, request),
      refresh: async () => { refreshes++; }, live: () => live, onBusy: (who) => busy.push(who), onConversation: () => {},
    };
    return { deps, sent, busy, retire: () => { live = false; }, get refreshes() { return refreshes; } };
  };
  const round = () => newTeamRound({ create: { path: '/x', key: id(7), body: '{}' }, conversationId: null, text: Q, request: (k) => teamTurnRequest(k, Q), targets: ['hon', 'claire', 'jordan'], spoken: false });

  it('HON leads: asks HON alone, then the teammate HON handed to, each once, and a resume never adds a second', async () => {
    const h = harness((who, n) => (who === 'jordan' && n === 1 ? new HonConversationError('UNKNOWN') : null));
    const send = h.deps.sendTurn;
    h.deps.sendTurn = async (p) => { const r = await send(p); return JSON.parse(p.body).delegation ? r : { ...r, reply: 'HANDOFF: jordan\nJordan will take this.' }; };
    h.deps.handoff = (reply, inRound) => teamHandoff(reply, ['hon', 'claire', 'jordan'], inRound);
    const r = newTeamRound({ create: null, conversationId: id(5), text: 'Which classes are empty?', request: (k) => teamTurnRequest(k, 'Which classes are empty?'), targets: ['hon'], spoken: false, lead: true });
    expect(await runTeamRound(r, h.deps)).toEqual({ kind: 'STALLED', state: 'UNKNOWN', who: 'jordan' });
    expect(r.steps.map((s) => s.key)).toEqual(['hon', 'jordan']);
    const jordanKey = r.steps[1]!.prepared.key;
    const out = await runTeamRound(r, h.deps);
    expect(out).toEqual({ kind: 'DONE', answers: [{ key: 'hon', reply: 'HANDOFF: jordan\nJordan will take this.' }, { key: 'jordan', reply: 'jordan answer' }] });
    expect(h.sent.map((s) => s.key)).toEqual([r.steps[0]!.prepared.key, jordanKey, jordanKey]);
  });
  it('a round HON does not lead never follows a hand-off line', async () => {
    const h = harness();
    const send = h.deps.sendTurn;
    h.deps.sendTurn = async (p) => ({ ...(await send(p)), reply: 'HANDOFF: jordan\nJordan.' });
    h.deps.handoff = (reply, inRound) => teamHandoff(reply, ['hon', 'jordan'], inRound);
    const r = newTeamRound({ create: null, conversationId: id(5), text: 'hi', request: (k) => teamTurnRequest(k, 'hi'), targets: ['hon'], spoken: false });
    expect((await runTeamRound(r, h.deps)).kind).toBe('DONE');
    expect(h.sent).toHaveLength(1);
  });
  it('creates the chat, asks HON first, then every other teammate at the same time, each once', async () => {
    const h = harness();
    let inFlight = 0, most = 0; const starts: string[] = []; const send = h.deps.sendTurn;
    h.deps.sendTurn = async (p) => {
      starts.push(`${(JSON.parse(p.body) as { delegation: { agentKey: string } | null }).delegation?.agentKey ?? 'hon'}@${inFlight}`);
      inFlight++; most = Math.max(most, inFlight); await new Promise((r) => setTimeout(r, 5)); try { return await send(p); } finally { inFlight--; }
    };
    const out = await runTeamRound(round(), h.deps);
    expect(out).toEqual({ kind: 'DONE', answers: [{ key: 'hon', reply: 'hon answer' }, { key: 'claire', reply: 'claire answer' }, { key: 'jordan', reply: 'jordan answer' }] });
    // HON starts alone (so its turn comes before the specialists' and its history holds the previous round), then the rest together.
    expect(starts).toEqual(['hon@0', 'claire@0', 'jordan@1']);
    expect(most).toBe(2);
    expect(new Set(h.sent.map((s) => s.key)).size).toBe(3);
    expect(h.busy[0]).toBe('create');
    expect(h.busy[1]).toEqual(['hon', 'claire', 'jordan']);
    expect(h.busy.at(-1)).toBeNull();
    expect(h.refreshes).toBe(3);
  });
  it('shows each specialist answer as it arrives: a slow one does not hold back a fast one', async () => {
    const h = harness();
    const send = h.deps.sendTurn; const order: string[] = [];
    h.deps.sendTurn = async (p) => {
      const who = (JSON.parse(p.body) as { delegation: { agentKey: string } | null }).delegation?.agentKey ?? 'hon';
      await new Promise((r) => setTimeout(r, who === 'claire' ? 30 : 1));
      order.push(who); return send(p);
    };
    const out = await runTeamRound(round(), h.deps);
    expect(order).toEqual(['hon', 'jordan', 'claire']);
    expect(h.busy).toEqual(['create', ['hon', 'claire', 'jordan'], ['claire', 'jordan'], ['claire'], null, null]);
    // Answers keep the team order for reading aloud.
    expect(out.kind === 'DONE' && out.answers.map((a) => a.key)).toEqual(['hon', 'claire', 'jordan']);
  });
  it('still asks the specialists when HON is refused, and a retry asks HON alone', async () => {
    const h = harness((who, attempt) => who === 'hon' && attempt === 1 ? new HonConversationError('UNKNOWN') : null);
    const r = round();
    expect(await runTeamRound(r, h.deps)).toEqual({ kind: 'STALLED', state: 'UNKNOWN', who: 'hon' });
    expect(h.sent).toHaveLength(3);
    expect((await runTeamRound(r, h.deps)).kind).toBe('DONE');
    expect(h.sent).toHaveLength(4);
    expect(h.sent[3]!.key).toBe(h.sent[0]!.key);
  });
  it('stops at an unknown outcome and resumes with the exact same request, only to who has not answered', async () => {
    const h = harness((who, attempt) => who === 'claire' && attempt === 1 ? new HonConversationError('UNKNOWN') : null);
    const r = round();
    expect(await runTeamRound(r, h.deps)).toEqual({ kind: 'STALLED', state: 'UNKNOWN', who: 'claire' });
    expect(h.sent).toHaveLength(3);
    const claireKey = h.sent.find((s) => s.body.includes('claire'))!.key;
    const out = await runTeamRound(r, h.deps);
    expect(out).toEqual({ kind: 'DONE', answers: [{ key: 'hon', reply: 'hon answer' }, { key: 'claire', reply: 'claire answer' }, { key: 'jordan', reply: 'jordan answer' }] });
    expect(h.sent).toHaveLength(4);
    expect(h.sent[3]!.key).toBe(claireKey);
  });
  it('an unknown outcome wins over a refusal, and a refusal is reported by name', async () => {
    const h = harness((who) => who === 'hon' ? new HonConversationError('FORBIDDEN', 'HON_AI_SPEND_REFUSED') : who === 'jordan' ? new HonConversationError('UNKNOWN') : null);
    expect(await runTeamRound(round(), h.deps)).toEqual({ kind: 'STALLED', state: 'UNKNOWN', who: 'jordan' });
    const k = harness((who) => who === 'hon' ? new HonConversationError('FORBIDDEN', 'HON_AI_SPEND_REFUSED') : null);
    expect(await runTeamRound(round(), k.deps)).toEqual({ kind: 'STALLED', state: 'FORBIDDEN', who: 'hon' });
  });
  it('reports a failed create without asking anyone, and does nothing once retired', async () => {
    const f = harness(); f.deps.create = async () => { throw new HonConversationError('FORBIDDEN'); };
    expect(await runTeamRound(round(), f.deps)).toEqual({ kind: 'STALLED', state: 'FORBIDDEN', who: null });
    expect(f.sent).toHaveLength(0);
    const g = harness();
    const r = round(); const send = g.deps.sendTurn;
    g.deps.sendTurn = async (p) => { const x = await send(p); g.retire(); return x; };
    expect(await runTeamRound(r, g.deps)).toEqual({ kind: 'RETIRED' });
    expect(g.refreshes).toBe(0);
  });
});

describe('team chat view', () => {
  const noop = () => {};
  const props = (over: Partial<HonTeamChatViewProps> = {}): HonTeamChatViewProps => ({ language: 'en', mode: 'modern', artStyle: 'realistic', phase: 'READY',
    talkers: teamTalkers(readiness()), messages: teamChatMessages(ROUND), to: 'everyone', draft: '', busy: null, stalled: null,
    onTo: noop, onDraft: noop, onSend: noop, onPlan: noop, onNew: noop, onRetry: noop, onDismiss: noop, onRefresh: noop, ...over });
  const render = (over: Partial<HonTeamChatViewProps> = {}) => renderToStaticMarkup(<HonTeamChatView {...props(over)} />);

  it('renders the group chat with every member, who can chat, and the messages by teammate', () => {
    const html = render();
    expect(html).toContain('id="team-chat"');
    for (const k of ['everyone', 'hon', 'claire', 'alex', 'jordan', 'lena', 'marcus', 'chad', 'maya', 'kai']) expect(html).toContain(`data-member="${k}"`);
    expect(html).toMatch(/data-member="jordan" data-member-state="TALKS"/);
    expect(html).toMatch(/data-member="marcus" data-member-state="TALKS"/);
    expect(html).toMatch(/data-member="kai" data-member-state="NOT_AVAILABLE"[^>]*disabled=""/);
    expect(html).not.toContain('Not in chat yet');
    expect(html).toContain('to everyone');
    expect(html).toContain('Claire view.');
    expect(html).toMatch(/<button type="button" class="[^"]*planButton[^"]*"[^>]*>Make a plan together/);
    expect(html).not.toMatch(/planButton[^"]*" disabled=""/);
    expect(html).toContain('data-hon-private');
  });
  it('fits every mode', () => {
    for (const mode of ['modern', 'classic', 'big-button'] as const) {
      const html = render({ mode, artStyle: mode === 'big-button' ? 'chibi' : mode === 'classic' ? 'illustrated' : 'realistic' });
      expect(html).toContain(`data-mode="${mode}"`);
      expect(html).toContain(mode === 'big-button' ? 'rows="3"' : 'rows="2"');
    }
    expect(render({ artStyle: 'chibi' })).toContain('/ai/jordan');
  });
  it('locks sending while a teammate is answering or after an unknown outcome, and offers the exact retry', () => {
    expect(render({ busy: ['jordan'] })).toContain('Asking Jordan…');
    expect(render({ busy: ['claire', 'jordan'] })).toContain('Asking Claire, Jordan…');
    expect(render({ busy: ['jordan'] })).toMatch(/<textarea[^>]*disabled=""/);
    const r = newTeamRound({ create: null, conversationId: id(5), text: Q, request: (k) => teamTurnRequest(k, Q), targets: ['claire'], spoken: false });
    const html = render({ stalled: { round: r, state: 'UNKNOWN', who: 'claire' } });
    expect(html).toContain('It is not known whether Claire received this. Retry sends the exact same message');
    expect(html).toMatch(/<textarea[^>]*disabled=""/);
  });
  it('says plainly when the team cannot answer, and shows nothing private before it is ready', () => {
    expect(render({ talkers: [] })).toContain('The AI team cannot answer right now');
    expect(render({ talkers: [] })).not.toContain('<textarea');
    const loading = render({ phase: 'LOADING', messages: [] });
    expect(loading).toContain('Loading the team chat…');
    expect(loading).not.toContain('data-hon-private');
    expect(loading).not.toContain('Not for your role'); // a loading team says nothing about roles
    expect(render({ talkers: [] })).toContain('Not for your role');
    expect(render({ phase: 'SESSION', messages: [] })).toContain('Your session ended.');
  });
  it('speaks Korean and Spanish', () => {
    expect(render({ language: 'ko' })).toContain('팀 채팅');
    expect(render({ language: 'es' })).toContain('Hacer un plan juntos');
  });
});
