'use client';

import Link from 'next/link';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { FAMILY_DEFAULT_HON_INTERFACE_THEME, HON_INTERFACE_THEMES, type HonInterfaceTheme } from '@hon/design-system';
import { loadParentBilling, ParentBillingAccessError } from './parent-billing-http';
import { loadParentJourney, ParentJourneyAccessError } from './parent-journey-http';
import { loadParentTestingStatus, ParentTestingStatusAccessError } from './parent-testing-status-http';
import { loadParentPlannedAbsenceHistory, ParentPlannedAbsenceHistoryAccessError } from './parent-planned-absence-history-http';
import { loadParentLibrary, LibraryUiError } from './curriculum-library-http';
import type { ParentFamilyChoices, SelectParentFamilyInput } from '@hon/contracts';
import { chooseParentFamily, loadParentFamilyChoices, ParentFamilyPickerAccessError } from './parent-family-picker-http';
import { ParentFamilyPicker } from './parent-family-picker';
import s from './parent-home.module.css';

export type ParentHomeReadState =
  | { kind: 'loading' }
  | { kind: 'ready' }
  | { kind: 'unavailable'; message: string }
  | { kind: 'access-lost'; message: string };

const loading: ParentHomeReadState = { kind: 'loading' };
/** 0471: the families this parent is linked to. Hidden until verified; hidden again whenever content is concealed. */
type FamilyState = { kind: 'hidden' } | ({ kind: 'ready' } & ParentFamilyChoices);
const CHOOSE_FIRST: ParentHomeReadState = { kind: 'unavailable', message: 'Choose a school and family above to open this.' };

function UnavailableCard({ title, children }: { title: string; children: React.ReactNode }) {
  return <section className={`${s.card} ${s.unavailable}`} aria-labelledby={`${title.toLowerCase().replaceAll(' ', '-')}-heading`}>
    <p className={s.eyebrow}>UNAVAILABLE</p><h2 id={`${title.toLowerCase().replaceAll(' ', '-')}-heading`}>{title}</h2><p>{children}</p>
  </section>;
}

function HomeCard({ title, eyebrow, description, href, note }: { title: string; eyebrow: string; description: string; href: string; note: string }) {
  return <section className={s.card} aria-labelledby={`${title.toLowerCase().replaceAll(' ', '-')}-heading`}>
    <p className={s.eyebrow}>{eyebrow}</p><h2 id={`${title.toLowerCase().replaceAll(' ', '-')}-heading`}>{title}</h2><p>{description}</p>
    <Link href={href} prefetch={false} className={s.cardLink}>Open {title}</Link><p className={s.note}>{note}</p>
  </section>;
}

function DomainCard({ title, eyebrow, description, href, note, state }: { title: string; eyebrow: string; description: string; href: string; note: string; state: ParentHomeReadState }) {
  if (state.kind === 'ready') return <HomeCard title={title} eyebrow={eyebrow} description={description} href={href} note={note} />;
  if (state.kind === 'loading') return null;
  return <UnavailableCard title={title}>{state.message}</UnavailableCard>;
}

/**
 * A page-level composition only. It never receives family, child, school, or
 * billing selectors, and it intentionally discards successful response data.
 * Each destination rechecks its own fixed family-scope read boundary.
 */
export function ParentHomeCards({ journey, testing, billing, plannedAbsences, curriculumLibrary }: { journey: ParentHomeReadState; testing: ParentHomeReadState; billing: ParentHomeReadState; plannedAbsences: ParentHomeReadState; curriculumLibrary: ParentHomeReadState }) {
  return <div className={s.cards}>
    {journey.kind === 'ready' && <>
      <HomeCard title="Schedule" eyebrow="COMING UP" description="See your child’s classes and bookings for the next 30 days." href="/parent/journey#schedule" note="Times show in your own time zone." />
      <HomeCard title="Book a class" eyebrow="CLASSES" description="Book your child into open classes for the next two weeks, or cancel a booking you made." href="/parent/classes" note="Only classes your child is enrolled in and that take bookings are shown. View-only family members can look but not book." />
      <HomeCard title="Events & bookings" eyebrow="EVENTS" description="Book a time at a school event or a family booking such as a belt test, or cancel one you made." href="/parent/bookings" note="Bookings use your family name and sign-in email." />
      <HomeCard title="Student Journey" eyebrow="PROGRESS" description="See what your child is learning, their belt and what the school has shared." href="/parent/journey" note="Your school decides what is shared here." />
      <HomeCard title="Face check-in consent" eyebrow="OPTIONAL" description="Read your school's face check-in consent form, sign it for your child, or withdraw." href="/parent/face-check-in" note="Nothing happens unless you sign. Your child can always check in with a card or by name instead." />
      <HomeCard title="Documents" eyebrow="FORMS" description="Read your school’s documents and policies, and confirm the ones that ask you to." href="/parent/documents" note="Nothing is confirmed until you choose to." />
    </>}
    {journey.kind === 'unavailable' && <UnavailableCard title="Student Journey">{journey.message}</UnavailableCard>}
    {plannedAbsences.kind !== 'access-lost' && <DomainCard title="Planned Absences" eyebrow="AWAY FROM CLASS" description="Tell the school ahead of time when your child will miss class, and see whether they approved it." href="/parent/planned-absences" note="Your school reviews each request." state={plannedAbsences} />}
    {testing.kind !== 'access-lost' && <DomainCard title="Testing Status" eyebrow="BELT TESTS" description="See where your child stands for an upcoming belt test." href="/parent/testing" note="Your school decides who is ready to test." state={testing} />}
    {curriculumLibrary.kind !== 'access-lost' && <DomainCard title="Curriculum References" eyebrow="PRACTICE AT HOME" description="Videos and links your school shared for your child’s current belt." href="/parent/curriculum-library" note="Links open on the site they come from." state={curriculumLibrary} />}
    {billing.kind !== 'access-lost' && <DomainCard title="Billing" eyebrow="MEMBERSHIP" description="See your child’s membership and invoices." href="/parent/billing" note="Card details are never shown here." state={billing} />}
  </div>;
}

export function ParentHome(): React.ReactElement {
  const [theme, setTheme] = useState<HonInterfaceTheme>(FAMILY_DEFAULT_HON_INTERFACE_THEME);
  const [journey, setJourney] = useState<ParentHomeReadState>(loading);
  const [testing, setTesting] = useState<ParentHomeReadState>(loading);
  const [billing, setBilling] = useState<ParentHomeReadState>(loading);
  const [plannedAbsences, setPlannedAbsences] = useState<ParentHomeReadState>(loading);
  const [curriculumLibrary, setCurriculumLibrary] = useState<ParentHomeReadState>(loading);
  const [family, setFamily] = useState<FamilyState>({ kind: 'hidden' });
  const [choosing, setChoosing] = useState(false);
  const [chooseError, setChooseError] = useState<string | null>(null);
  const generation = useRef(0);
  const pending = useRef<AbortController | null>(null);

  const conceal = useCallback((message: string) => {
    ++generation.current;
    pending.current?.abort();
    pending.current = null;
    setJourney({ kind: 'access-lost', message });
    setTesting({ kind: 'access-lost', message });
    setBilling({ kind: 'access-lost', message });
    setPlannedAbsences({ kind: 'access-lost', message });
    setCurriculumLibrary({ kind: 'access-lost', message });
    setFamily({ kind: 'hidden' });
  }, []);

  const hide = useCallback(() => {
    conceal('Family Home content is hidden. Return to this page to reverify access.');
  }, [conceal]);

  const verify = useCallback(async () => {
    const token = ++generation.current;
    pending.current?.abort();
    const controller = new AbortController();
    pending.current = controller;
    setJourney(loading); setTesting(loading); setBilling(loading); setPlannedAbsences(loading); setCurriculumLibrary(loading);

    // 0471: list the parent's families first. With several and none chosen, nothing else opens until the parent chooses.
    let families: ParentFamilyChoices | null = null;
    try { families = await loadParentFamilyChoices(controller.signal); } catch (error) {
      if (generation.current !== token || error instanceof DOMException && error.name === 'AbortError') return;
      if (error instanceof ParentFamilyPickerAccessError && error.status === 401) { conceal(error.message); return; }
      // Otherwise carry on without the list: every area below still checks its own family scope.
    }
    if (generation.current !== token) return;
    setFamily(families ? { kind: 'ready', ...families } : { kind: 'hidden' });
    if (families?.needsChoice) {
      setJourney(CHOOSE_FIRST); setTesting(CHOOSE_FIRST); setBilling(CHOOSE_FIRST); setPlannedAbsences(CHOOSE_FIRST); setCurriculumLibrary(CHOOSE_FIRST);
      return;
    }

    void loadParentJourney(controller.signal).then(() => {
      if (generation.current === token) setJourney({ kind: 'ready' });
    }).catch(error => {
      if (generation.current !== token || error instanceof DOMException && error.name === 'AbortError') return;
      if (error instanceof ParentJourneyAccessError) conceal(error.message);
      else setJourney({ kind: 'unavailable', message: error instanceof Error ? error.message : 'Student Journey is unavailable. No family result is shown.' });
    });

    void loadParentTestingStatus(controller.signal).then(() => {
      if (generation.current === token) setTesting({ kind: 'ready' });
    }).catch(error => {
      if (generation.current !== token || error instanceof DOMException && error.name === 'AbortError') return;
      if (error instanceof ParentTestingStatusAccessError) {
        if (error.status === 401) conceal(error.message);
        else setTesting({ kind: 'access-lost', message: error.message });
      } else setTesting({ kind: 'unavailable', message: error instanceof Error ? error.message : 'Testing Status is unavailable. No status is shown.' });
    });

    void loadParentLibrary(controller.signal).then(() => {
      if (generation.current === token) setCurriculumLibrary({ kind: 'ready' });
    }).catch(error => {
      if (generation.current !== token || error instanceof DOMException && error.name === 'AbortError') return;
      if (error instanceof LibraryUiError) {
        if (error.status === 401) conceal(error.message);
        else setCurriculumLibrary({ kind: 'access-lost', message: error.message });
      } else setCurriculumLibrary({ kind: 'unavailable', message: error instanceof Error ? error.message : 'Curriculum References are unavailable. No library result is shown.' });
    });

    void loadParentPlannedAbsenceHistory(controller.signal).then(() => {
      if (generation.current === token) setPlannedAbsences({ kind: 'ready' });
    }).catch(error => {
      if (generation.current !== token || error instanceof DOMException && error.name === 'AbortError') return;
      if (error instanceof ParentPlannedAbsenceHistoryAccessError) {
        if (error.status === 401) conceal(error.message);
        else setPlannedAbsences({ kind: 'access-lost', message: error.message });
      } else setPlannedAbsences({ kind: 'unavailable', message: error instanceof Error ? error.message : 'Planned absence history is unavailable. No history is shown.' });
    });

    void loadParentBilling(controller.signal).then(() => {
      if (generation.current === token) setBilling({ kind: 'ready' });
    }).catch(error => {
      if (generation.current !== token || error instanceof DOMException && error.name === 'AbortError') return;
      if (error instanceof ParentBillingAccessError) {
        if (error.status === 401) conceal(error.message);
        else setBilling({ kind: 'access-lost', message: error.message });
      } else setBilling({ kind: 'unavailable', message: error instanceof Error ? error.message : 'Billing is unavailable. No billing result is shown.' });
    });
  }, [conceal]);

  const choose = useCallback(async (input: SelectParentFamilyInput) => {
    setChoosing(true); setChooseError(null);
    try { await chooseParentFamily(input); await verify(); } catch (error) {
      if (error instanceof ParentFamilyPickerAccessError && error.status === 401) conceal(error.message);
      else setChooseError(error instanceof Error ? error.message : 'The family could not be changed. Refresh and try again.');
    } finally { setChoosing(false); }
  }, [conceal, verify]);

  useEffect(() => {
    void verify();
    const visibility = () => { if (document.visibilityState === 'hidden') hide(); else void verify(); };
    const focus = () => { if (document.visibilityState !== 'hidden') void verify(); };
    document.addEventListener('visibilitychange', visibility);
    window.addEventListener('blur', hide);
    window.addEventListener('focus', focus);
    window.addEventListener('pagehide', hide);
    return () => {
      ++generation.current;
      pending.current?.abort();
      document.removeEventListener('visibilitychange', visibility);
      window.removeEventListener('blur', hide);
      window.removeEventListener('focus', focus);
      window.removeEventListener('pagehide', hide);
    };
  }, [hide, verify]);

  const checking = [journey, testing, billing, plannedAbsences, curriculumLibrary].some(state => state.kind === 'loading');
  const familyAccessLost = journey.kind === 'access-lost';
  const mustChoose = family.kind === 'ready' && family.needsChoice;

  return <main className={`theme-${theme} ${s.page}`}><div className={s.shell}>
    <nav className={s.nav} aria-label="Parent Home navigation"><Link href="/parent" aria-current="page" className={s.wordmark}>HON <span>Parent Home</span></Link><Link href="/auth/login?for=parent" prefetch={false}>Switch account</Link></nav>
    <header className={s.header}><p className={s.eyebrow}>YOUR FAMILY</p><h1>Everything for your family, in one place.</h1><p>Classes, progress, events, forms and billing for your children.</p></header>
    <section className={s.controls} aria-label="Presentation and access"><div className={s.themes}><span>Presentation</span>{HON_INTERFACE_THEMES.map(item => <button key={item.id} type="button" aria-pressed={theme === item.id} onClick={() => setTheme(item.id)}>{item.label}</button>)}</div><button type="button" disabled={checking} onClick={() => void verify()}>{checking ? 'Checking verified access…' : 'Refresh'}</button></section>
    {family.kind === 'ready' && <ParentFamilyPicker choices={family.choices} needsChoice={family.needsChoice} busy={choosing} error={chooseError} onChoose={input => void choose(input)} />}
    <div aria-live="polite" aria-atomic="true">
      {checking && <p className={s.state} role="status">Loading Parent Home…</p>}
      {familyAccessLost && <section className={s.error} role="alert"><strong>Family access unavailable</strong><p>{journey.message}</p><Link href="/auth/login?for=parent" prefetch={false}>Sign in again</Link></section>}
    </div>
    {!familyAccessLost && !mustChoose && <ParentHomeCards journey={journey} testing={testing} billing={billing} plannedAbsences={plannedAbsences} curriculumLibrary={curriculumLibrary} />}
    <footer className={s.footer}>Only your family’s information is shown. Big-Button and Modern change how the page looks, nothing else.</footer>
  </div></main>;
}
