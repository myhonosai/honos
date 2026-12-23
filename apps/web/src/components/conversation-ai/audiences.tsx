'use client';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import type { Language } from '@hon/design-system';
import {
  CONVERSATION_AI_AUDIENCE_INSTRUCTIONS_MAX, CONVERSATION_AI_AUDIENCE_MODES, conversationAiTextOk,
  type ConversationAiAudienceMode, type ConversationAiAudiences, type ConversationAiAudiencesInput,
} from '@hon/contracts';
import { TrainAiAccessError, TrainAiRefusal, commandAttempt, loadAudiences, saveAudiences, type TrainAiScope } from './http';
import s from './setup.module.css';

type Group = 'leads' | 'members';
type Draft = Record<Group, { mode: ConversationAiAudienceMode; instructions: string }>;
type Copy = {
  title: string; intro: string; group: Record<Group, { title: string; who: string; placeholder: string }>;
  mode: Record<ConversationAiAudienceMode, string>; note: string; save: string; saved: string; invalid: string; conflict: string;
  unknown: string; failed: string; denied: string; readOnly: string;
};
export const audiencesCopy: Record<Language, Copy> = {
  en: {
    title: 'Who is texting', intro: 'Chad checks each contact: new people and leads get help booking a trial; current members get answers about their classes, never a sales pitch. He also reads the last few messages so short replies like “Saturday works” make sense.',
    group: {
      leads: { title: 'New people and leads', who: 'Unknown numbers, website chat visitors, leads and past members.', placeholder: 'e.g. Invite them to a free trial class and ask the student’s age.' },
      members: { title: 'Current members', who: 'Students and paying families with an active, paused or ending membership.', placeholder: 'e.g. Billing and schedule changes go to the front desk.' },
    },
    mode: { FOLLOW: 'Same as channel setting', ASSIST: 'Suggest replies only', OFF: 'Don’t answer' },
    note: 'Instructions for Chad (optional)', save: 'Save', saved: 'Saved.', invalid: 'Instructions can be up to 600 characters.',
    conflict: 'This changed since you opened it. Reload and try again.', unknown: 'We could not confirm the save. Press Save again to retry safely.',
    failed: 'These settings are not available right now.', denied: 'You do not have access to these settings.', readOnly: 'Only staff who can set up the AI can change this.',
  },
  ko: {
    title: '누가 문자하나요', intro: 'Chad는 연락처를 확인합니다. 신규 문의와 리드에게는 체험 수업 예약을 돕고, 현재 회원에게는 판매 권유 없이 수업 관련 답을 합니다. 최근 메시지도 읽어 “토요일 좋아요” 같은 짧은 답을 이해합니다.',
    group: {
      leads: { title: '신규 문의와 리드', who: '모르는 번호, 웹사이트 채팅 방문자, 리드, 이전 회원.', placeholder: '예: 무료 체험 수업을 안내하고 학생 나이를 물어보세요.' },
      members: { title: '현재 회원', who: '활성, 일시정지 또는 종료 예정 회원권이 있는 학생과 결제 가족.', placeholder: '예: 결제와 일정 변경은 프런트 데스크로 넘기세요.' },
    },
    mode: { FOLLOW: '채널 설정과 같게', ASSIST: '답장 제안만', OFF: '답하지 않기' },
    note: 'Chad에게 주는 안내 (선택)', save: '저장', saved: '저장했습니다.', invalid: '안내는 600자까지 쓸 수 있습니다.',
    conflict: '연 뒤에 바뀌었습니다. 새로고침 후 다시 시도하세요.', unknown: '저장을 확인하지 못했습니다. 저장을 다시 누르면 안전하게 다시 시도합니다.',
    failed: '지금은 이 설정을 볼 수 없습니다.', denied: '이 설정에 접근할 수 없습니다.', readOnly: 'AI 설정 권한이 있는 직원만 바꿀 수 있습니다.',
  },
  es: {
    title: 'Quién escribe', intro: 'Chad revisa cada contacto: a personas nuevas y prospectos les ayuda a reservar una clase de prueba; a los miembros actuales les responde sobre sus clases, sin vender. También lee los últimos mensajes para entender respuestas cortas como “el sábado me sirve”.',
    group: {
      leads: { title: 'Personas nuevas y prospectos', who: 'Números desconocidos, visitantes del chat web, prospectos y ex miembros.', placeholder: 'p. ej. Invítalos a una clase de prueba gratis y pregunta la edad del alumno.' },
      members: { title: 'Miembros actuales', who: 'Alumnos y familias que pagan con una membresía activa, en pausa o por terminar.', placeholder: 'p. ej. Pagos y cambios de horario van a recepción.' },
    },
    mode: { FOLLOW: 'Igual que el canal', ASSIST: 'Solo sugerir respuestas', OFF: 'No responder' },
    note: 'Instrucciones para Chad (opcional)', save: 'Guardar', saved: 'Guardado.', invalid: 'Las instrucciones pueden tener hasta 600 caracteres.',
    conflict: 'Esto cambió desde que lo abriste. Recarga e inténtalo de nuevo.', unknown: 'No pudimos confirmar el guardado. Pulsa Guardar otra vez para reintentar con seguridad.',
    failed: 'Estos ajustes no están disponibles ahora.', denied: 'No tienes acceso a estos ajustes.', readOnly: 'Solo el personal que configura la IA puede cambiar esto.',
  },
};
const GROUPS: readonly Group[] = ['leads', 'members'];
const newKey = () => crypto.randomUUID();
const draftOf = (a: ConversationAiAudiences): Draft => ({
  leads: { mode: a.leads.mode, instructions: a.leads.instructions ?? '' }, members: { mode: a.members.mode, instructions: a.members.instructions ?? '' } });
/** The input the server will accept, or null when an instruction is too long or only spaces. */
export function audiencesInput(draft: Draft, version: number): ConversationAiAudiencesInput | null {
  const group = (g: Group) => {
    const text = draft[g].instructions.trim();
    if (text && !conversationAiTextOk(text, CONVERSATION_AI_AUDIENCE_INSTRUCTIONS_MAX)) return null;
    return { mode: draft[g].mode, instructions: text || null };
  };
  const leads = group('leads'), members = group('members');
  return leads && members ? { expectedVersion: version, leads, members } : null;
}

/**
 * 0819 "Who is texting" (docs/architecture/CONVERSATION_AI_AUDIENCES.md). Each group's setting can only make Chad do less
 * than the channel mode. The server decides who may read (conversation.read) and change (conversation.ai.configure).
 */
export function AudiencesCard({ scope, language, canConfigure }: { scope: TrainAiScope; language: Language; canConfigure: boolean }): React.ReactElement | null {
  const copy = audiencesCopy[language] ?? audiencesCopy.en;
  const [saved, setSaved] = useState<ConversationAiAudiences | null>(null), [draft, setDraft] = useState<Draft | null>(null);
  const [busy, setBusy] = useState(false), [error, setError] = useState(''), [notice, setNotice] = useState('');
  const attempt = useRef<{ fingerprint: string; key: string } | null>(null), generation = useRef(0);
  const scopeKey = `${scope.organizationId}/${scope.schoolId}`;

  const load = useCallback(async () => {
    const token = ++generation.current;
    try {
      const next = await loadAudiences(scope);
      if (generation.current !== token) return;
      setSaved(next); setDraft(draftOf(next));
    } catch (problem) {
      if (generation.current === token) setError(problem instanceof TrainAiAccessError ? copy.denied : copy.failed);
    }
  }, [scopeKey]); // eslint-disable-line react-hooks/exhaustive-deps -- reload on a new school only
  useEffect(() => { setSaved(null); setDraft(null); setError(''); setNotice(''); attempt.current = null; void load(); }, [load]);

  if (!draft || !saved) return error ? <section className={s.card}><h2>{copy.title}</h2><p className={s.meta} role="alert">{error}</p></section> : null;
  const input = audiencesInput(draft, saved.version);
  const dirty = JSON.stringify(draft) !== JSON.stringify(draftOf(saved));
  const locked = !canConfigure || busy;

  async function save(event: React.FormEvent) {
    event.preventDefault();
    if (!input || busy) { if (!input) setError(copy.invalid); return; }
    const next = commandAttempt(JSON.stringify(input), attempt.current, newKey);
    attempt.current = next;
    const token = generation.current;
    setBusy(true); setError(''); setNotice('');
    try {
      const out = await saveAudiences(scope, input, next.key);
      if (generation.current !== token) return;
      attempt.current = null; setSaved(out.receipt.audiences); setDraft(draftOf(out.receipt.audiences)); setNotice(copy.saved);
    } catch (problem) {
      if (generation.current !== token) return;
      // A definite answer ends the command; an unknown one keeps the key so the same change is not saved twice.
      if (problem instanceof TrainAiRefusal) { attempt.current = null; setError(problem.code === 'CONVERSATION_VERSION_CONFLICT' ? copy.conflict : copy.invalid); }
      else if (problem instanceof TrainAiAccessError) { attempt.current = null; setError(copy.denied); }
      else setError(copy.unknown);
    } finally { if (generation.current === token) setBusy(false); }
  }

  return <section className={s.card} aria-labelledby="ca-audiences" data-testid="conversation-ai-audiences">
    <h2 id="ca-audiences">{copy.title}</h2><p className={s.meta}>{copy.intro}</p>
    {!canConfigure && <p className={s.meta}>{copy.readOnly}</p>}
    <form className={s.form} onSubmit={e => void save(e)}>
      {GROUPS.map(g => <fieldset key={g} className={s.field} data-group={g}>
        <legend><strong>{copy.group[g].title}</strong></legend><p className={s.meta}>{copy.group[g].who}</p>
        <div className={s.segment} role="group" aria-label={copy.group[g].title}>
          {CONVERSATION_AI_AUDIENCE_MODES.map(mode => <button key={mode} type="button" aria-pressed={draft[g].mode === mode} disabled={locked}
            onClick={() => setDraft({ ...draft, [g]: { ...draft[g], mode } })}>{copy.mode[mode]}</button>)}
        </div>
        <label htmlFor={`ca-aud-${g}`}>{copy.note}</label>
        <textarea id={`ca-aud-${g}`} rows={2} maxLength={CONVERSATION_AI_AUDIENCE_INSTRUCTIONS_MAX} value={draft[g].instructions} placeholder={copy.group[g].placeholder}
          disabled={locked} onChange={e => setDraft({ ...draft, [g]: { ...draft[g], instructions: e.target.value } })} />
      </fieldset>)}
      <div className={s.actions} aria-live="polite">
        {canConfigure && <button type="submit" className={s.primary} disabled={busy || !dirty || !input}>{copy.save}</button>}
        {error && <span className={s.meta} role="alert">{error}</span>}{notice && <span className={s.meta} role="status">{notice}</span>}
      </div>
    </form>
  </section>;
}
