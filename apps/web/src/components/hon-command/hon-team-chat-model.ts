/**
 * Team chat (owner ask 2026-11-17): the AI team as one group chat on the school Dashboard. Pure model, no I/O.
 *
 * One HON conversation is shown as a group chat. "Everyone" sends the same question to HON and then to every specialist
 * who can answer in text for this person now (readiness decides); "take turns" sends to one teammate. Every message is
 * an ordinary turn on the existing conversation API, so the server re-checks the person, school, capability and AI
 * limits for each one. "Make a plan together" asks HON (detailed) to combine the team's answers (migration 0451 lets HON
 * read the answers this person may see). 0806: Marcus, Chad, Kai and Maya (the whole at-risk list, counts only) answer too.
 */
import {
  HON_ANALYST_AGENTS, HON_CHAT_SPECIALISTS, type HonAnalystAgentKey, type HonChatSpecialistKey, type HonConversationReadiness, type HonConversationSummary, type HonConversationThread,
  type HonConversationTurn, type HonTurnRequest,
} from '@hon/contracts';
import { honAgentVoice, type HonSpokenPart } from './hon-voice';

/** Teammates who answer in text in the team chat (0806: all nine). */
export type TeamTalker = 'hon' | HonAnalystAgentKey | HonChatSpecialistKey;
/** 'team' (default, owner 2026-12-18): HON listens and the teammate whose area the question is in answers. */
export type TeamAddress = 'team' | 'everyone' | TeamTalker;
export type TeamMemberKey = TeamTalker;

/** Order on screen and in an "Everyone" round: HON first, then the analysts, then Marcus, Chad, Maya and Kai. */
export const TEAM_TALKERS: readonly TeamTalker[] = ['hon', 'claire', 'alex', 'jordan', 'lena', 'marcus', 'chad', 'maya', 'kai'];
export const TEAM_MEMBERS: readonly TeamMemberKey[] = TEAM_TALKERS;
export const TEAM_NAMES: Readonly<Record<TeamMemberKey, string>> = {
  hon: 'HON', claire: 'Claire', alex: 'Alex', jordan: 'Jordan', lena: 'Lena', marcus: 'Marcus', chad: 'Chad', maya: 'Maya', kai: 'Kai',
};
/** Team chat conversations are ordinary HON conversations whose title starts with this. */
export const TEAM_CHAT_TITLE_PREFIX = 'Team chat: ';
export const TEAM_PLAN_QUESTION = 'Make one plan from what the team said: numbered steps, who each point comes from, and what each teammate could look at next.';

/**
 * Who can talk in text for this person now: HON when admitted, each analyst when readiness offers them, and Marcus, Chad
 * and Kai when readiness offers them (0806: the same readiness that admits their drafts; the server re-checks every turn).
 */
export function teamTalkers(readiness: HonConversationReadiness | null): TeamTalker[] {
  if (!readiness || readiness.honReply !== true) return [];
  const analysts: TeamTalker[] = HON_ANALYST_AGENTS.filter((k) => k === 'claire' ? readiness.businessPerformance === true : (readiness.availableAnalystKeys ?? []).includes(k));
  const chat: TeamTalker[] = HON_CHAT_SPECIALISTS.filter((k) => (readiness.availableAgentKeys ?? []).includes(k));
  return TEAM_TALKERS.filter((k) => k === 'hon' || analysts.includes(k) || chat.includes(k));
}

/** What a member can do in this chat: talk now, or not available for this person (role, switch, plan or limits). */
export type TeamMemberState = 'TALKS' | 'NOT_AVAILABLE';
export function teamMemberState(key: TeamMemberKey, talkers: readonly TeamTalker[]): TeamMemberState {
  return (talkers as readonly string[]).includes(key) ? 'TALKS' : 'NOT_AVAILABLE';
}

const ADDRESS_WORDS: Readonly<Record<string, TeamAddress>> = {
  everyone: 'everyone', everybody: 'everyone', all: 'everyone', todos: 'everyone', 모두: 'everyone', team: 'team', equipo: 'team', 팀: 'team',
  hon: 'hon', claire: 'claire', alex: 'alex', jordan: 'jordan', lena: 'lena', marcus: 'marcus', chad: 'chad', maya: 'maya', kai: 'kai',
};
const LEAD = /^\s*(?:@|(?:hey|hi|ok|okay|ask|oye|헤이)\s+)?([\p{L}]+)\s*(?:[,:;.!?-]\s*|\s+)/iu;

/**
 * "@Jordan ...", "Jordan, ...", "Hey Alex ..." or "Everyone, ..." picks who the message is for. A bare word that is not a
 * teammate's name, or a name with nothing after it, leaves the message and the current choice unchanged.
 */
export function parseTeamAddress(raw: string): { to: TeamAddress | null; text: string } {
  const text = raw.trim();
  const m = LEAD.exec(text);
  if (!m) return { to: null, text };
  const word = m[1]!.toLowerCase();
  const to = ADDRESS_WORDS[word];
  const explicit = /^\s*(?:@|(?:hey|hi|ok|okay|ask|oye|헤이)\s+)/iu.test(text) || /[,:;]/.test(m[0]);
  if (!to || !explicit) return { to: null, text };
  const rest = text.slice(m[0].length).trim();
  return rest ? { to, text: rest } : { to: null, text };
}

/**
 * Owner 2026-12-18: "team chat shouldn't have all agents answer. HON is the main listener; when a question falls under another
 * agent's part, that agent answers" (revenue -> Claire, marketing -> Marcus, ...). Each teammate's area as words a question
 * about it uses. A word matches at the start of a word ("class" matches "classes"); words of three letters or less match whole ("ad" never matches "add"). Questions about the team itself stay with HON.
 */
const AREA_WORDS: Readonly<Record<Exclude<TeamMemberKey, 'hon'>, readonly string[]>> = {
  claire: ['revenue', 'money', 'sales', 'income', 'profit', 'earn', 'conversion', 'kpi', 'metric', 'performance', 'numbers', 'growth',
    'tuition', 'paid', 'payment', 'collect', '매출', '수익', 'ingreso', 'ventas', 'ganancia'],
  alex: ['priorit', 'focus', 'overall', 'big picture', 'whole school', 'biggest problem', 'what should we do', 'management', 'strategy', '우선', 'prioridad', 'enfoque'],
  jordan: ['class', 'schedule', 'instructor', 'teacher', 'coach', 'attendance', 'attend', 'session', 'capacity', 'absent', 'absence',
    'check-in', 'check in', 'calendar', 'staffing', '수업', '출석', 'clase', 'horario', 'asistencia'],
  lena: ['campaign', 'creative', 'design', 'flyer', 'poster', 'offer', 'promo', 'membership plan', 'plans', 'pricing', 'price', 'studio', 'shop',
    'merch', 'product', '캠페인', '디자인', 'campaña', 'diseño', 'oferta'],
  marcus: ['marketing', 'market', 'ad', 'ads', 'advertis', 'facebook', 'instagram', 'google', 'social', 'social post', 'seo', 'website', 'lead source',
    'promote', 'brand', '마케팅', '광고', 'mercadeo', 'publicidad', 'anuncio'],
  chad: ['lead', 'pipeline', 'follow up', 'follow-up', 'prospect', 'inquir', 'trial', 'intro', 'new student', 'sign up', 'signup', 'enroll', 'call back', '리드', '체험',
    'prospecto', 'seguimiento', 'prueba'],
  maya: ['at-risk', 'at risk', 'risk', 'retention', 'retain', 'quit', 'cancel', 'drop', 'leaving', 'renew', 'churn', 'haven\'t been', '이탈',
    'retención', 'riesgo', 'cancelar'],
  kai: ['curriculum', 'lesson', 'teach', 'technique', 'forms', 'kata', 'poomsae', 'belt', 'rank', 'promotion', 'testing', 'drill', 'warm-up', 'warm up',
    '커리큘럼', '승급', '띠', 'currículo', 'cinturón', 'técnica'],
};
/** When a teammate cannot chat with this person, the nearest teammate who can takes the question (else HON). */
const AREA_FALLBACK: Readonly<Partial<Record<TeamMemberKey, TeamMemberKey>>> = { marcus: 'lena', chad: 'claire', maya: 'alex', kai: 'jordan', alex: 'hon' };
const ABOUT_TEAM = /\b(?:who(?:'s| is)? (?:here|in (?:the|this) chat|on (?:the|my|our) team)|is (?:every(?:one|body)|the (?:whole )?team) here|who can (?:help|answer)|your team)\b|누가 있|quién está/iu;

const escapeWord = (word: string) => word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const AREA_PATTERNS = Object.fromEntries(Object.entries(AREA_WORDS).map(([key, list]) =>
  [key, list.map((w) => new RegExp(/^[a-z]/i.test(w) ? `(?:^|[^\\p{L}])${escapeWord(w)}${w.length <= 3 ? '(?![\\p{L}])' : ''}` : escapeWord(w), 'iu'))])) as Record<Exclude<TeamMemberKey, 'hon'>, RegExp[]>;

/**
 * Who answers a 'team' question: the teammate whose area matches most, moved to the nearest teammate who can chat when
 * they cannot. HON when nothing matches, two areas tie (HON decides and can hand off), or the question is about the team.
 */
export function routeTeamQuestion(text: string, talkers: readonly TeamTalker[]): TeamTalker {
  if (ABOUT_TEAM.test(text)) return 'hon';
  let best: TeamMemberKey = 'hon', score = 0;
  for (const key of TEAM_MEMBERS) {
    if (key === 'hon') continue;
    const hits = AREA_PATTERNS[key].filter((re) => re.test(text)).length;
    if (hits > score) { best = key; score = hits; } else if (hits > 0 && hits === score) best = 'hon';
  }
  const seen = new Set<TeamMemberKey>();
  while (best !== 'hon' && !(talkers as readonly string[]).includes(best) && !seen.has(best)) { seen.add(best); best = AREA_FALLBACK[best] ?? 'hon'; }
  return (talkers as readonly string[]).includes(best) ? best as TeamTalker : 'hon';
}

/** Who one message goes to, in order. A teammate who cannot talk now is never asked. 'team' asks exactly one: see routeTeamQuestion. */
export function teamRoundTargets(to: TeamAddress, talkers: readonly TeamTalker[], text: string = ''): TeamTalker[] {
  if (to === 'everyone') return TEAM_TALKERS.filter((k) => talkers.includes(k));
  // Without HON (not admitted for this person), an unmatched question goes to the first teammate who can chat.
  if (to === 'team') { const who = routeTeamQuestion(text, talkers); return talkers.includes(who) ? [who] : talkers.slice(0, 1); }
  return talkers.includes(to) ? [to] : [];
}

/** HON's hand-off marker (first line "HANDOFF: jordan"), asked for by the team chat prompt. Never shown or read aloud. */
const HANDOFF = /^\s*HANDOFF:\s*([a-z]+)\s*(?:\r?\n|$)/i;
/** The teammate HON handed the question to, when they can chat now and have not answered it yet; else null. */
export function teamHandoff(reply: string | null, talkers: readonly TeamTalker[], answered: readonly TeamTalker[] = []): TeamTalker | null {
  const m = reply ? HANDOFF.exec(reply) : null;
  const key = m?.[1]?.toLowerCase();
  if (!key || key === 'hon' || !(talkers as readonly string[]).includes(key) || (answered as readonly string[]).includes(key)) return null;
  return key as TeamTalker;
}
/** HON's answer without the hand-off line. */
export function withoutHandoff(text: string): string { return text.replace(HANDOFF, '').trim(); }

/** The exact turn for one teammate: a question to HON, or a bare analyst delegation (the server fixes it to one answer). */
export function teamTurnRequest(key: TeamTalker, text: string): HonTurnRequest {
  return key === 'hon' ? { text, delegation: null, replyMode: 'STANDARD' } : { text, delegation: { agentKey: key } };
}
export function teamPlanRequest(): HonTurnRequest { return { text: TEAM_PLAN_QUESTION, delegation: null, replyMode: 'DETAILED' }; }

export function teamChatTitle(text: string): string {
  const room = 120 - TEAM_CHAT_TITLE_PREFIX.length;
  const flat = text.replace(/\s+/g, ' ').trim();
  return TEAM_CHAT_TITLE_PREFIX + (flat.length > Math.min(room, 60) ? `${flat.slice(0, Math.min(room, 60) - 3).trimEnd()}…` : flat);
}
/** The newest team chat in the person's conversation list (the list is newest first). */
export function latestTeamChat(items: readonly HonConversationSummary[]): HonConversationSummary | null {
  return items.find((item) => item.title.startsWith(TEAM_CHAT_TITLE_PREFIX)) ?? null;
}

/** One message on screen: what you said (once, even when several teammates were asked) or one teammate's answer. */
export type TeamChatMessage =
  | { kind: 'you'; id: string; text: string; to: TeamMemberKey[]; createdAt: string }
  | { kind: 'agent'; id: string; key: TeamMemberKey; text: string | null; status: HonConversationTurn['status']; reason: string | null; createdAt: string; plan: boolean };

const memberKey = (role: string): TeamMemberKey => ((TEAM_MEMBERS as readonly string[]).includes(role) ? role : 'hon') as TeamMemberKey;

/** Collapses the same question sent to several teammates in a row into one "you" message naming all of them. */
export function teamChatMessages(thread: HonConversationThread | null): TeamChatMessage[] {
  if (!thread) return [];
  const out: TeamChatMessage[] = [];
  let lastYou: Extract<TeamChatMessage, { kind: 'you' }> | null = null;
  let answersSinceYou = 0;
  for (let i = 0; i < thread.turns.length; i++) {
    const turn = thread.turns[i]!;
    if (turn.role === 'HUMAN') {
      const next = thread.turns[i + 1];
      const to = next && next.turnId === turn.turnId && next.role !== 'HUMAN' ? memberKey(next.role) : 'hon';
      const text = turn.text ?? '';
      if (lastYou && lastYou.text === text && answersSinceYou > 0 && !lastYou.to.includes(to)) { lastYou.to.push(to); answersSinceYou = 0; continue; }
      lastYou = { kind: 'you', id: turn.turnId, text, to: [to], createdAt: turn.createdAt }; answersSinceYou = 0;
      out.push(lastYou);
      continue;
    }
    answersSinceYou++;
    out.push({ kind: 'agent', id: `${turn.turnId}-${turn.role}`, key: memberKey(turn.role), text: turn.text === null ? null : withoutHandoff(turn.text), status: turn.status, reason: turn.reason, createdAt: turn.createdAt,
      plan: turn.role === 'hon' && lastYou?.text === TEAM_PLAN_QUESTION });
  }
  return out;
}

/** "Make a plan together" is offered once at least one teammate other than HON answered since the last plan. */
export function teamCanPlan(messages: readonly TeamChatMessage[]): boolean {
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i]!;
    if (m.kind === 'agent' && m.plan) return false;
    if (m.kind === 'agent' && m.key !== 'hon' && m.status === 'COMPLETED' && m.text) return true;
  }
  return false;
}

/** What is read aloud after a round: each answer with the teammate's name first, in their own (chosen) voice. */
export function teamSpokenParts(answers: readonly { key: TeamTalker; reply: string | null }[], said: (name: string) => string,
  choices: Readonly<Partial<Record<string, number>>> = {}): HonSpokenPart[] {
  return answers.map((a) => ({ ...a, reply: a.reply === null ? null : withoutHandoff(a.reply) })).filter((a) => a.reply)
    .map((a) => ({ text: `${said(TEAM_NAMES[a.key])} ${a.reply!}`, profile: honAgentVoice(a.key, choices[a.key]) }));
}
