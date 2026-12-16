'use client';
import React, { useCallback, useEffect, useId, useRef, useState } from 'react';
import type { RankSetupProgram, RankSetupStudent, StaffRankSetup } from '@hon/contracts';
import { RankSetupRefusal, rankSetupApi } from '../rank-setup/http';
import { PickerError, pickerApi, type PickerScope, type PickerStudent } from '../school-pickers/http';
import styles from './people.module.css';

/**
 * Belt on the contact card (David, 2026-12-11: "i made rank but can't edit rank on contact card"). Shown in Edit profile under
 * "Program and rank". It finds the open contact's student profile (by person id, under curriculum.progress.record), reads the
 * school's programs and placements (rank setup, curriculum.manage), and sends only the existing 0070 commands: place in a
 * program with a starting belt, or change the current belt (version-checked). The server decides every permission.
 */
const en = {
  title: 'Belt', loading: 'Reading belts…', notStudent: 'Only students have a belt. Start a membership or add them to a family as a student first.',
  denied: 'Your access does not include changing belts at this school.', unavailable: 'Belts could not be read right now.', reload: 'Try again',
  noPrograms: 'No programs with belts yet.', setUp: 'Set up ranks', noProgress: 'Placing students on belts needs permission to record student progress. Ask your school owner to add it to your role.',
  beltIn: 'Belt in {program}', noBelt: 'No belt yet', save: 'Save belt', saving: 'Saving…',
  addTo: 'Add to a program', program: 'Program', startBelt: 'Belt they wear today', add: 'Add',
  saved: 'Belt saved: {belt}.', added: 'Added to {program}.', note: 'This is a correction or a first placement. Promotions after a test are recorded in Tests > Promotions.',
};
type Key = keyof typeof en;
const ko: Record<Key, string> = {
  title: '띠', loading: '띠 정보를 읽는 중…', notStudent: '띠는 수련생만 가질 수 있습니다. 먼저 회원권을 시작하거나 가족에 수련생으로 추가하세요.',
  denied: '이 학교에서 띠를 바꿀 권한이 없습니다.', unavailable: '지금은 띠 정보를 읽을 수 없습니다.', reload: '다시 시도',
  noPrograms: '아직 띠가 있는 프로그램이 없습니다.', setUp: '급 설정', noProgress: '수련생을 띠에 배정하려면 진도 기록 권한이 필요합니다. 학교 소유자에게 역할에 추가해 달라고 요청하세요.',
  beltIn: '{program} 띠', noBelt: '아직 띠 없음', save: '띠 저장', saving: '저장 중…',
  addTo: '프로그램에 추가', program: '프로그램', startBelt: '현재 띠', add: '추가',
  saved: '띠를 저장했습니다: {belt}.', added: '{program}에 추가했습니다.', note: '수정이나 첫 배정용입니다. 심사 후 승급은 심사 > 승급에서 기록합니다.',
};
const es: Record<Key, string> = {
  title: 'Cinturón', loading: 'Leyendo cinturones…', notStudent: 'Solo los alumnos tienen cinturón. Primero inicia una membresía o añádelo a una familia como alumno.',
  denied: 'Tu acceso no incluye cambiar cinturones en esta escuela.', unavailable: 'No se pudieron leer los cinturones ahora.', reload: 'Reintentar',
  noPrograms: 'Todavía no hay programas con cinturones.', setUp: 'Configurar rangos', noProgress: 'Para asignar cinturones necesitas permiso para registrar el progreso. Pide al dueño de la escuela que lo añada a tu rol.',
  beltIn: 'Cinturón en {program}', noBelt: 'Sin cinturón todavía', save: 'Guardar cinturón', saving: 'Guardando…',
  addTo: 'Añadir a un programa', program: 'Programa', startBelt: 'Cinturón que usa hoy', add: 'Añadir',
  saved: 'Cinturón guardado: {belt}.', added: 'Añadido a {program}.', note: 'Esto es una corrección o una primera asignación. Los ascensos tras un examen se registran en Exámenes > Ascensos.',
};
const ALL: Record<string, Record<Key, string>> = { en, ko, es };
export function beltText(language: string, key: Key, vars: Record<string, string> = {}): string {
  return (ALL[language] ?? en)[key].replace(/\{(\w+)\}/g, (_, n: string) => vars[n] ?? '');
}

export type BeltApi = Readonly<{
  student(scope: PickerScope, personId: string, signal: AbortSignal): Promise<PickerStudent | null>;
  setup(schoolId: string, signal: AbortSignal): Promise<StaffRankSetup>;
  place(org: string, school: string, program: string, studentProfileId: string, rankId: string | null, key: string): Promise<void>;
  setRank(org: string, school: string, program: string, enrollmentId: string, rankId: string | null, version: number, key: string): Promise<void>;
}>;
export const beltApi: BeltApi = {
  student: (scope, personId, signal) => pickerApi.studentOfPerson(scope, personId, signal),
  setup: (schoolId, signal) => rankSetupApi.read(schoolId, signal),
  place: (org, school, program, student, rank, key) => rankSetupApi.placeStudent(org, school, program, student, rank, key),
  setRank: (org, school, program, enrollment, rank, version, key) => rankSetupApi.setStudentRank(org, school, program, enrollment, rank, version, key),
};

export type BeltRead = Readonly<{ state: 'LOADING' | 'NOT_STUDENT' | 'DENIED' | 'UNAVAILABLE' }>
  | Readonly<{ state: 'READY'; student: PickerStudent; programs: readonly RankSetupProgram[]; placements: readonly RankSetupStudent[] | null }>;
export type BeltNotice = null | Readonly<{ tone: 'ok' | 'bad'; text: string }>;

/** Which programs this student is in (with their placement) and which they could be added to. */
export function beltRows(read: Extract<BeltRead, { state: 'READY' }>): { placed: { program: RankSetupProgram; placement: RankSetupStudent }[]; open: RankSetupProgram[] } {
  const mine = (read.placements ?? []).filter(p => p.studentProfileId.toLowerCase() === read.student.studentProfileId.toLowerCase());
  const placed = read.programs.flatMap(program => { const placement = mine.find(p => p.programId.toLowerCase() === program.id.toLowerCase()); return placement ? [{ program, placement }] : []; });
  return { placed, open: read.programs.filter(p => !placed.some(x => x.program.id === p.id)) };
}

/** Pure view; the container does the reads and commands. */
export function BeltView({ language, read, busy, notice, picks, onPick, onSave, addProgram, addRank, onAddProgram, onAddRank, onAdd, onReload }: {
  language: string; read: BeltRead; busy: boolean; notice: BeltNotice; picks: Readonly<Record<string, string>>;
  onPick?: (enrollmentId: string, rankId: string) => void; onSave?: (program: RankSetupProgram, placement: RankSetupStudent) => void;
  addProgram: string; addRank: string; onAddProgram?: (id: string) => void; onAddRank?: (id: string) => void; onAdd?: () => void; onReload?: () => void;
}): React.ReactElement {
  const t = (key: Key, vars?: Record<string, string>) => beltText(language, key, vars);
  const base = useId();
  const head = <h3 id={`${base}-t`}>{t('title')}</h3>;
  const status = notice ? <p className={styles.outcome} role="status" data-tone={notice.tone}>{notice.text}</p> : null;
  if (read.state !== 'READY') return <section className={styles.beltEditor} aria-labelledby={`${base}-t`} data-testid="belt-editor">{head}
    <p className={styles.meta} role="status">{t(read.state === 'LOADING' ? 'loading' : read.state === 'NOT_STUDENT' ? 'notStudent' : read.state === 'DENIED' ? 'denied' : 'unavailable')}</p>
    {read.state === 'UNAVAILABLE' && onReload ? <button type="button" className={styles.secondary} onClick={onReload}>{t('reload')}</button> : null}</section>;
  if (!read.programs.length) return <section className={styles.beltEditor} aria-labelledby={`${base}-t`} data-testid="belt-editor">{head}
    <p className={styles.meta}>{t('noPrograms')} <a href="/staff/curriculum/ranks">{t('setUp')}</a></p></section>;
  if (read.placements === null) return <section className={styles.beltEditor} aria-labelledby={`${base}-t`} data-testid="belt-editor">{head}
    <p className={styles.meta}>{t('noProgress')}</p></section>;
  const { placed, open } = beltRows(read);
  const chosen = open.find(p => p.id === addProgram) ?? open[0];
  return <section className={styles.beltEditor} aria-labelledby={`${base}-t`} data-testid="belt-editor">{head}
    {placed.map(({ program, placement }) => { const pick = picks[placement.enrollmentId] ?? (placement.currentRankId ?? '');
      return <div key={placement.enrollmentId} className={styles.beltRow}>
        <label htmlFor={`${base}-${placement.enrollmentId}`}>{t('beltIn', { program: program.name })}</label>
        <span className={styles.headTools}>
          <select id={`${base}-${placement.enrollmentId}`} value={pick} disabled={busy} onChange={e => onPick?.(placement.enrollmentId, e.target.value)}>
            <option value="">{t('noBelt')}</option>{program.ranks.map(r => <option key={r.id} value={r.id}>{r.name}</option>)}</select>
          <button type="button" className={styles.primary} disabled={busy || pick === (placement.currentRankId ?? '')} onClick={() => onSave?.(program, placement)}>{busy ? t('saving') : t('save')}</button>
        </span></div>; })}
    {chosen ? <fieldset className={styles.beltRow} disabled={busy}><legend>{t('addTo')}</legend>
      <span className={styles.headTools}>
        <label className={styles.filterField}>{t('program')}<select value={chosen.id} onChange={e => onAddProgram?.(e.target.value)}>
          {open.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}</select></label>
        <label className={styles.filterField}>{t('startBelt')}<select value={addRank} onChange={e => onAddRank?.(e.target.value)}>
          <option value="">{t('noBelt')}</option>{chosen.ranks.map(r => <option key={r.id} value={r.id}>{r.name}</option>)}</select></label>
        <button type="button" className={styles.secondary} onClick={() => onAdd?.()}>{t('add')}</button>
      </span></fieldset> : null}
    {status}
    <p className={styles.meta}>{t('note')}</p>
  </section>;
}

export function BeltEditor({ language, scope, personId, onChanged, api = beltApi, newKey = () => crypto.randomUUID() }: {
  language: string; scope: PickerScope; personId: string; onChanged?: () => void; api?: BeltApi; newKey?: () => string;
}): React.ReactElement {
  const [read, setRead] = useState<BeltRead>({ state: 'LOADING' });
  const [refresh, setRefresh] = useState(0), [busy, setBusy] = useState(false), [notice, setNotice] = useState<BeltNotice>(null);
  const [picks, setPicks] = useState<Record<string, string>>({}), [addProgram, setAddProgram] = useState(''), [addRank, setAddRank] = useState('');
  const mounted = useRef(true);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  useEffect(() => {
    const abort = new AbortController(), signal = AbortSignal.any([abort.signal, AbortSignal.timeout(15000)]);
    setRead(prior => prior.state === 'READY' ? prior : { state: 'LOADING' });
    (async () => {
      const student = await api.student(scope, personId, signal);
      if (!student) return { state: 'NOT_STUDENT' } as const;
      const setup = await api.setup(scope.schoolId, signal);
      return { state: 'READY', student, programs: setup.programs.filter(p => p.ranks.length > 0), placements: setup.students } as const;
    })().then(next => { if (!abort.signal.aborted && mounted.current) setRead(next); },
      error => { if (abort.signal.aborted || !mounted.current) return;
        const denied = (error instanceof PickerError && error.kind === 'DENIED') || (error instanceof RankSetupRefusal && error.status === 403);
        setRead({ state: denied ? 'DENIED' : 'UNAVAILABLE' }); });
    return () => { abort.abort(); };
  }, [api, scope.organizationId, scope.schoolId, personId, refresh]); // eslint-disable-line react-hooks/exhaustive-deps

  const run = useCallback((work: (key: string) => Promise<void>, ok: string) => {
    setBusy(true); setNotice(null);
    work(newKey()).then(() => { if (!mounted.current) return; setNotice({ tone: 'ok', text: ok }); setPicks({}); setAddRank(''); setRefresh(n => n + 1); onChanged?.(); },
      error => { if (!mounted.current) return; setNotice({ tone: 'bad', text: error instanceof RankSetupRefusal ? error.message : beltText(language, 'unavailable') }); setRefresh(n => n + 1); })
      .finally(() => { if (mounted.current) setBusy(false); });
  }, [newKey, onChanged, language]);

  const ready = read.state === 'READY' ? read : null;
  const open = ready ? beltRows(ready).open : [];
  const chosen = open.find(p => p.id === addProgram) ?? open[0];
  return <BeltView language={language} read={read} busy={busy} notice={notice} picks={picks} addProgram={chosen?.id ?? ''} addRank={addRank}
    onReload={() => setRefresh(n => n + 1)}
    onPick={(enrollment, rank) => setPicks(now => ({ ...now, [enrollment]: rank }))}
    onAddProgram={id => { setAddProgram(id); setAddRank(''); }} onAddRank={setAddRank}
    onSave={(program, placement) => {
      const rank = picks[placement.enrollmentId] ?? '';
      const name = program.ranks.find(r => r.id === rank)?.name ?? beltText(language, 'noBelt');
      run(key => api.setRank(scope.organizationId, scope.schoolId, program.id, placement.enrollmentId, rank || null, placement.version, key), beltText(language, 'saved', { belt: name }));
    }}
    onAdd={() => { if (!ready || !chosen) return;
      run(key => api.place(scope.organizationId, scope.schoolId, chosen.id, ready.student.studentProfileId, addRank || null, key), beltText(language, 'added', { program: chosen.name })); }}/>;
}
