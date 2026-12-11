'use client';
import React, { useEffect, useState } from 'react';
import type { BeltTestDetail, BeltTestStudent, BeltTestSummary } from '@hon/contracts';
import { beltTestApi, type BeltTestApi } from './http';
import { useShellSchool } from '../school-shell/page-school';
import styles from './candidate-picker.module.css';
export const pickerStack = styles.stack;

export interface PickedCandidate { testId: string; candidateId: string; studentName: string; testName: string }
const RESULT: Record<string, string> = { PENDING: 'Not graded yet', PASSED: 'Passed', DEFERRED: 'Try again later', NOT_PASSED: 'Not passed', WITHDRAWN: 'Not testing' };
const day = (iso: string) => new Date(iso).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });
export const studentName = (s: BeltTestStudent) => `${s.givenName} ${s.familyName}`.trim();

/**
 * Pick a belt test, then a student testing in it, from the school the shell verified. This replaces typing testing
 * event and candidate record IDs on the older scorecard and certificate pages. It reads the same belt test list the
 * Belt tests page shows; the server still checks the school and permission on every read.
 */
export function BeltTestCandidatePicker({ onPick, api = beltTestApi }: { onPick: (picked: PickedCandidate | null) => void; api?: BeltTestApi }): React.ReactElement | null {
  const scope = useShellSchool();
  const [tests, setTests] = useState<BeltTestSummary[] | null>(null), [testId, setTestId] = useState(''), [detail, setDetail] = useState<BeltTestDetail | null>(null);
  const [candidateId, setCandidateId] = useState(''), [state, setState] = useState<'LOADING' | 'READY' | 'FAILED'>('LOADING');
  const org = scope?.organizationId ?? '', school = scope?.schoolId ?? '';

  useEffect(() => {
    if (!org || !school) return; const abort = new AbortController(); setState('LOADING'); setTests(null); setTestId(''); setDetail(null); setCandidateId('');
    api.read({ organizationId: org, schoolId: school }, null, abort.signal, () => !abort.signal.aborted)
      .then(page => { if (!abort.signal.aborted) { setTests(page.tests); setState('READY'); } }, () => { if (!abort.signal.aborted) setState('FAILED'); });
    return () => abort.abort();
  }, [org, school, api]);

  useEffect(() => {
    if (!org || !school || !testId) { setDetail(null); return; } const abort = new AbortController(); setDetail(null); setState('LOADING');
    api.read({ organizationId: org, schoolId: school }, testId, abort.signal, () => !abort.signal.aborted)
      .then(page => { if (!abort.signal.aborted) { setDetail(page.test); setState('READY'); } }, () => { if (!abort.signal.aborted) setState('FAILED'); });
    return () => abort.abort();
  }, [org, school, testId, api]);

  if (!scope) return null;
  const students = (detail?.students ?? []).filter(s => s.candidateId);
  function chooseStudent(value: string) {
    setCandidateId(value);
    const student = students.find(s => s.candidateId === value);
    onPick(student && detail ? { testId: detail.testId, candidateId: value, studentName: studentName(student), testName: detail.name } : null);
  }
  return <div className={styles.stack}>
    <label>Belt test<select value={testId} disabled={!tests} onChange={e => { setTestId(e.target.value); setCandidateId(''); onPick(null); }}>
      <option value="">{tests ? (tests.length ? 'Choose a belt test' : 'No belt tests yet') : 'Loading belt tests…'}</option>
      {tests?.map(t => <option key={t.testId} value={t.testId}>{t.name} · {day(t.startsAt)}</option>)}
    </select></label>
    {testId && <label>Student<select value={candidateId} disabled={!detail} onChange={e => chooseStudent(e.target.value)}>
      <option value="">{detail ? (students.length ? 'Choose a student' : 'Nobody is testing in this belt test yet') : 'Loading students…'}</option>
      {students.map(s => <option key={s.candidateId!} value={s.candidateId!}>{studentName(s)}{s.result ? ` · ${RESULT[s.result] ?? s.result}` : ''}</option>)}
    </select></label>}
    {state === 'FAILED' && <p role="alert">We couldn&apos;t load your belt tests. Refresh to try again.</p>}
  </div>;
}
