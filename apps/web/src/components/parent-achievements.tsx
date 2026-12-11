'use client';
import Link from 'next/link';
import React, { useEffect, useRef, useState } from 'react';
import type { ParentAchievementAward } from '@hon/contracts';
import { loadParentAchievements } from './achievements-http';
import { loadParentFamilyChoices, ParentFamilyPickerAccessError } from './parent-family-picker-http';
import { loadParentPlannedAbsenceRequestContext, ParentPlannedAbsenceRequestAccessError } from './parent-planned-absence-request-http';
import s from './community-workbench.module.css';

type Child = { studentProfileId: string; displayName: string };
type Family = { schoolId: string; familyId: string };
type Phase = 'LOADING' | 'READY' | 'CHOOSE_FAMILY' | 'NO_CHILD_LIST' | 'SIGNED_OUT' | 'UNAVAILABLE';

const CATEGORY: Record<string, string> = { EFFORT: 'Effort', PRACTICE: 'Practice', CHARACTER: 'Character', TEAMWORK: 'Teamwork', LEARNING: 'Learning' };
/** awardedOn is a calendar date (YYYY-MM-DD); show it as that same day everywhere. */
export function awardDay(value: string): string {
  const at = Date.parse(`${value}T00:00:00Z`);
  return Number.isFinite(at) ? new Date(at).toLocaleDateString(undefined, { timeZone: 'UTC', year: 'numeric', month: 'short', day: 'numeric' }) : value;
}

/**
 * Parent achievements: the page finds the parent's current family and children by itself, so nobody types record IDs.
 * The family comes from the parent's own family list and the children from the guardian child list; the server still
 * checks live family access and the child's membership on every read.
 */
export function ParentAchievements() {
  const [phase, setPhase] = useState<Phase>('LOADING'), [family, setFamily] = useState<Family | null>(null), [children, setChildren] = useState<Child[]>([]), [child, setChild] = useState('');
  const [loaded, setLoaded] = useState(false), [items, setItems] = useState<ParentAchievementAward[]>([]), [cursor, setCursor] = useState<string | null>(null);
  const [busy, setBusy] = useState(false), [error, setError] = useState(''); const generation = useRef(0);

  async function load(scope: Family, student: string, after: string | null = null) {
    const token = ++generation.current; setChild(student); setBusy(true); setError('');
    if (!after) { setLoaded(false); setItems([]); setCursor(null); }
    try { const p = await loadParentAchievements(scope.schoolId, scope.familyId, student, after); if (generation.current === token) { setItems(previous => after ? [...previous, ...p.items] : p.items); setCursor(p.nextAfter); setLoaded(true); } }
    catch { if (generation.current === token) { if (!after) { setLoaded(false); setItems([]); setCursor(null); } setError('We couldn’t load the achievements right now. Try again in a moment.'); } }
    finally { if (generation.current === token) setBusy(false); }
  }

  useEffect(() => {
    const abort = new AbortController();
    void (async () => {
      let scope: Family;
      try {
        const families = await loadParentFamilyChoices(abort.signal);
        const current = families.choices.find(c => c.current) ?? (families.choices.length === 1 ? families.choices[0] : undefined);
        if (abort.signal.aborted) return;
        if (!current) { setPhase('CHOOSE_FAMILY'); return; }
        scope = { schoolId: current.schoolId, familyId: current.familyId }; setFamily(scope);
      } catch (e) { if (!abort.signal.aborted) setPhase(e instanceof ParentFamilyPickerAccessError && e.status === 401 ? 'SIGNED_OUT' : 'UNAVAILABLE'); return; }
      let kids: Child[];
      try { kids = (await loadParentPlannedAbsenceRequestContext(abort.signal)).children; }
      catch (e) { if (!abort.signal.aborted) setPhase(e instanceof ParentPlannedAbsenceRequestAccessError && e.status === 401 ? 'SIGNED_OUT' : 'NO_CHILD_LIST'); return; }
      if (abort.signal.aborted) return;
      setChildren(kids); setPhase('READY');
      if (kids[0]) void load(scope, kids[0].studentProfileId);
    })();
    return () => { abort.abort(); ++generation.current; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const name = children.find(c => c.studentProfileId === child)?.displayName ?? '';
  return <main className={s.page}><nav><Link href="/parent">← Family home</Link></nav>
    <header><p>Achievements</p><h1>Your child’s achievements</h1><p>Awards your school chose to share with your family.</p></header>
    {phase === 'LOADING' && <p role="status">Loading your family…</p>}
    {phase === 'CHOOSE_FAMILY' && <p role="status">Choose which family to show first on <Link href="/parent">Family home</Link>, then come back here.</p>}
    {phase === 'NO_CHILD_LIST' && <p role="status">Your family’s achievements are on <Link href="/parent/journey">your family page</Link>.</p>}
    {phase === 'SIGNED_OUT' && <p role="alert" className={s.error}>Your sign-in has ended. <a href="/auth/login?for=parent">Sign in again</a>.</p>}
    {phase === 'UNAVAILABLE' && <p role="alert" className={s.error}>We couldn’t load your family right now. Refresh to try again.</p>}
    {phase === 'READY' && children.length === 0 && <p role="status">No children are linked to your family yet. Ask your school to add them.</p>}
    {phase === 'READY' && family && children.length > 1 && <section aria-label="Choose a child"><h2>Choose a child</h2>{children.map(c => <button key={c.studentProfileId} type="button" aria-pressed={c.studentProfileId === child} disabled={busy} onClick={() => void load(family, c.studentProfileId)}>{c.displayName}</button>)}</section>}
    {error && <p role="alert" className={s.error}>{error} {family && child && <button type="button" disabled={busy} onClick={() => void load(family, child)}>Try again</button>}</p>}
    {phase === 'READY' && busy && !loaded && <p role="status">Loading achievements…</p>}
    {loaded && <section><h2>{name ? `${name}’s achievements` : 'Achievements'}</h2>{items.length === 0 && <p>No achievements shared yet. They’ll show here when your school awards one.</p>}{items.map(a => <article key={a.id}><h3>{a.definition.name}</h3><p>{awardDay(a.awardedOn)} · {CATEGORY[a.definition.category] ?? a.definition.category}</p>{a.definition.description && <p className={s.body}>{a.definition.description}</p>}</article>)}{cursor && family && <button type="button" disabled={busy} onClick={() => void load(family, child, cursor)}>Show more</button>}</section>}
  </main>;
}
