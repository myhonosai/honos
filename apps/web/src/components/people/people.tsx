'use client';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { validatePersonRecordUpdateInput, validateStudentBirthDateUpdateInput, type PersonRecord, type PersonRecordUpdateInput,
  type SchoolContactCard, type SchoolContactField, type SchoolContactOptions, type StudentBirthDateUpdateInput } from '@hon/contracts';
import { useLocale } from '../localization/provider';
import { useSchoolShell } from '../school-shell/context';
import { concealShellPrivateNow, onShellPrivacyEvent } from '../school-shell/privacy';
import { HON_SCHOOL_CONTEXT_CHANGED_EVENT, HON_SESSION_INVALIDATED_EVENT } from '../session-invalidation';
import { PersonRecordError, peopleApi, sameEmail, type PeopleApi } from './http';
import { attemptOutcome, type ListState, type RecordState, type SaveOutcome } from './model';
import { PeopleView, type BirthDraft, type ContactDraft } from './view';
import { AddContact, watchContactHold } from './add-contact';
import { BeltEditor } from './belt-editor';
import { DuplicateContact, watchDuplicateHold, type DuplicateDone } from './duplicate-contact';
import type { DuplicateCapsule } from './duplicate-contact-http';
import type { ContactAdded, ContactCapsule } from './add-contact-http';
import { PersonConsents } from './consents';
import { consentApi, type ConsentApi } from './consent-http';
import { NO_CONTACT_FILTERS, contactAdminApi, contactsApi, type ContactAdminApi, type ContactFilters, type ContactsApi } from './contacts-http';
import { ContactActions, type ContactChange } from './contact-actions';
import type { CardState, CardTab, FamilyItem, MembershipItem } from './contact-card';
import { MembershipPanel } from './membership-panel';
import { NewMembershipTools } from './new-membership';
import { initialCardTarget } from './card-link';
import { cardUrl, readCardMode, writeCardMode, type CardMode } from './card-panel';
import { CardFamilyAccess } from './card-family-access';
import { GuardianSuggestion } from './card-family-guardian';
import { CardFamilyMessages } from './card-family-messages';
import { CardTexts } from './card-texts';
import { CardFamilyTools } from './card-family-tools';
import { CardQuickSend } from './card-quick-send';
import { CardAppointments } from './card-appointments';
import { CardTags } from './card-tags';
import { CardNotesView, CardWorkSummary, CardWorkTasksView, useContactWork, workFor } from './card-work';
import { workApi, type WorkApi } from './card-work-http';
import { tagsApi, type TagsApi } from './tags-http';

/** The open contact's email, only when the card is read and that person is a guardian of the family shown. */
export function guardianEmail(card: CardState, family: FamilyItem): string | null {
  if (card.state !== 'READY') return null;
  const person = card.card.person;
  return family.members.some(m => m.personId === person.personId && m.role === 'GUARDIAN') ? person.email : null;
}
/** Keeps the open card (or none) in the address without a navigation, so a reload or a shared link reopens it. */
function showCardInAddress(target: { personId: string; tab: CardTab } | null): void {
  try {
    const location = globalThis.location, history = globalThis.history;
    if (!location || !history) return;
    const next = cardUrl(location.pathname, location.search, target);
    if (next !== `${location.pathname}${location.search}`) history.replaceState(history.state, '', next);
  } catch { /* the address is a convenience; the page works without it */ }
}
import { ContactHeadPhoto, PersonPhoto, initialsOf } from './photo';
import { PersonProfileDetails } from './profile-details';
import { detailsApi, type DetailsApi } from './profile-details-http';
import { AgreementLinkPanel } from '../agreement-link/send-panel';
import { ContactCustomFields } from '../contact-fields/contact-custom-fields';
import { contactFieldsApi } from '../contact-fields/http';
import { ContactMessageHistory } from '../contact-history/contact-history';
import { photoApi, type PhotoApi } from './photo-http';
import { membershipDetailsApi, type MembershipDetailsApi } from './membership-details-http';
import { MembershipFacts, type MembershipDetailsState } from './membership-facts';

/**
 * A save whose outcome is not known yet: the exact request and key, in memory only, so "Try again" replays it.
 * Both commands replace whole values and carry the version they were read at, so dropping a kept request (Reload,
 * opening another person, concealment) can never apply anything twice or overwrite a newer change: a later save
 * from a stale read is refused as a version conflict.
 */
type Pending = Readonly<{ schoolId: string; personId: string; key: string }
  & ({ command: 'contact'; input: PersonRecordUpdateInput } | { command: 'birthDate'; input: StudentBirthDateUpdateInput })>;
type Lock = 'NONE' | 'SENDING' | 'KEPT';
const newKey = () => globalThis.crypto.randomUUID();
const lower = (v: string) => v.toLowerCase();
const NO_DETAILS: MembershipDetailsState = { state: 'NONE' };

/** Builds the closed edit body from the form, or says why it cannot be sent. Never sends an unchanged record. */
export function contactInput(schoolId: string, record: PersonRecord, draft: ContactDraft): PersonRecordUpdateInput | 'INVALID' | 'UNCHANGED' {
  const email = draft.email.trim(), phone = draft.phone.replace(/[\s().-]/g, '');
  let input: PersonRecordUpdateInput;
  try {
    input = validatePersonRecordUpdateInput({ schoolId, personId: record.personId, expectedVersion: record.version, givenName: draft.givenName,
      familyName: draft.familyName, email: email === '' ? null : email, phoneE164: phone === '' ? null : phone });
  } catch { return 'INVALID'; }
  return input.givenName === record.givenName && input.familyName === record.familyName && sameEmail(input.email, record.email) && input.phoneE164 === record.phoneE164
    ? 'UNCHANGED' : input;
}
export function birthDateInput(schoolId: string, record: PersonRecord, draft: BirthDraft): StudentBirthDateUpdateInput | 'INVALID' | 'UNCHANGED' | null {
  const version = record.student?.version;
  if (!record.student || version === undefined) return null;
  let input: StudentBirthDateUpdateInput;
  try { input = validateStudentBirthDateUpdateInput({ schoolId, personId: record.personId, expectedVersion: version, birthDate: draft.birthDate, reason: draft.reason }); }
  catch { return 'INVALID'; }
  return input.birthDate === record.student.birthDate ? 'UNCHANGED' : input;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** The person id in ?person=<uuid>, lower-cased, or null for anything else. */
/** 0793: the card's More details panel. Its save raises the person's version, so `onSaved` must re-read the card. */
export function contactDetailsPanel(school: Readonly<{ organizationId: string; schoolId: string }>, personId: string, language: string, onSaved: () => void): React.ReactElement {
  return <ContactCustomFields key={`fields:${school.schoolId.toLowerCase()}:${personId}`} scope={{ organizationId: school.organizationId, schoolId: school.schoolId }}
    personId={personId} language={language} onSaved={onSaved}/>;
}

export function contactDeepLink(search: string): string | null {
  try { const v = new URLSearchParams(search).getAll('person'); return v.length === 1 && UUID.test(v[0]!) ? v[0]!.toLowerCase() : null; } catch { return null; }
}

/**
 * People for the school the shell verified: search, read one person, correct name and contact details, and correct
 * a child's birth date. Blur, a hidden tab, page hide, a school change or a session end hide the page at once, retire
 * every read and drop any kept save; reads start again only after the shell re-verifies the school.
 */
export function People({ api = peopleApi, consents = consentApi, contacts = contactsApi, admin = contactAdminApi, photos = photoApi, details = detailsApi, memberships = membershipDetailsApi, tags = tagsApi, work: workClient = workApi, sessionSubject = null }: { api?: PeopleApi; consents?: ConsentApi; tags?: TagsApi; work?: WorkApi;
  contacts?: ContactsApi; admin?: ContactAdminApi; photos?: PhotoApi; details?: DetailsApi; memberships?: MembershipDetailsApi;
  /** The verified signed-in subject, for the family access checks inside the card (they re-check identity before each step). */
  sessionSubject?: string | null }): React.ReactElement {
  const { preferences } = useLocale();
  const shell = useSchoolShell();
  const selection = shell.phase === 'READY' ? shell.selection : null;
  const [list, setList] = useState<ListState>({ state: 'LOADING' });
  const [filters, setFilters] = useState<ContactFilters>(NO_CONTACT_FILTERS);
  // The rank, program and plan choices, read once with the first page for this school.
  const [options, setOptions] = useState<SchoolContactOptions | null>(null);
  const [listRefresh, setListRefresh] = useState(0);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [record, setRecord] = useState<RecordState>({ state: 'NONE' });
  const [recordRefresh, setRecordRefresh] = useState(0);
  const [card, setCard] = useState<CardState>({ state: 'NONE' });
  const [cardTab, setCardTab] = useState<CardTab>('overview');
  const [cardRefresh, setCardRefresh] = useState(0);
  const [memberDetails, setMemberDetails] = useState<MembershipDetailsState>({ state: 'NONE' });
  // Side or full screen: remembered in this browser only, read after mount so the server render and the first paint agree.
  const [cardMode, setCardMode] = useState<CardMode>('SIDE');
  useEffect(() => { setCardMode(readCardMode()); }, []);
  const cardGeneration = useRef(0);
  // A card read again after a membership change keeps showing the card meanwhile, so the open panel and its answer stay.
  const quietCard = useRef(false);
  // A People link (for example from the membership report) names a card to open, once, after the school is verified.
  const linkHandled = useRef(false);
  const [actionNotice, setActionNotice] = useState<string | null>(null);
  const [outcome, setOutcome] = useState<SaveOutcome>(null);
  const [lock, setLock] = useState<Lock>('NONE');
  const listGeneration = useRef(0), recordGeneration = useRef(0);
  // Advances only when the page is concealed, so a save answer is shown unless private display was retired meanwhile.
  const privacy = useRef(0);
  const pending = useRef<Pending | null>(null);
  const sending = useRef(false);
  const selected = useRef<string | null>(null);
  const lastSchool = useRef<string | null>(null);
  const drop = useCallback(() => { pending.current = null; setLock(sending.current ? 'SENDING' : 'NONE'); }, []);
  // Cleared on unmount: a save started by this People view never speaks for a later one.
  const mounted = useRef(false);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; privacy.current++; pending.current = null; }; }, []);

  useEffect(() => onShellPrivacyEvent(() => {
    concealShellPrivateNow(); listGeneration.current++; recordGeneration.current++; privacy.current++;
    cardGeneration.current++;
    setList({ state: 'LOADING' }); setRecord(prior => prior.state === 'NONE' ? prior : { state: 'LOADING' }); setCard(prior => prior.state === 'NONE' ? prior : { state: 'LOADING' }); setOutcome(null); setActionNotice(null); drop();
  }, [HON_SESSION_INVALIDATED_EVENT, HON_SCHOOL_CONTEXT_CHANGED_EVENT]), [drop]);

  const school = selection ? lower(selection.schoolId) : null;
  useEffect(() => {
    if (school !== null && lastSchool.current !== null && school !== lastSchool.current) {
      selected.current = null; setSelectedId(null); showCardInAddress(null); setFilters(NO_CONTACT_FILTERS); setOptions(null); setOutcome(null); drop();
    }
    if (school !== null) lastSchool.current = school;
  }, [school, drop]);

  useEffect(() => {
    const current = ++listGeneration.current;
    setList({ state: 'LOADING' });
    if (!selection) return;
    const abort = new AbortController(), signal = AbortSignal.any([abort.signal, AbortSignal.timeout(15000)]);
    contacts.list({ organizationId: selection.organizationId, schoolId: selection.schoolId }, filters, null, options === null, signal).then(
      page => {
        if (current !== listGeneration.current) return;
        if (page.options) setOptions(page.options);
        setList({ state: 'READY', filters, counts: page.counts, rows: page.rows, nextCursor: page.nextCursor, more: 'IDLE' });
      },
      error => { if (current === listGeneration.current) setList({ state: error instanceof PersonRecordError && error.kind === 'DENIED' ? 'DENIED' : 'UNAVAILABLE' }); });
    return () => { abort.abort(); };
  }, [selection?.organizationId, selection?.schoolId, filters, listRefresh, contacts]); // eslint-disable-line react-hooks/exhaustive-deps

  // The next page continues the same filters; a filter change, a reload or concealment retires it (the generation moves on).
  const onMore = useCallback(() => {
    if (!selection || list.state !== 'READY' || !list.nextCursor || list.more === 'LOADING') return;
    const current = listGeneration.current, shown = list;
    setList({ ...shown, more: 'LOADING' });
    contacts.list({ organizationId: selection.organizationId, schoolId: selection.schoolId }, shown.filters, shown.nextCursor, false, AbortSignal.timeout(15000)).then(
      page => {
        if (current !== listGeneration.current) return;
        const seen = new Set(shown.rows.map(r => r.personId));
        setList({ ...shown, counts: page.counts, rows: [...shown.rows, ...page.rows.filter(r => !seen.has(r.personId))], nextCursor: page.nextCursor, more: 'IDLE' });
      },
      () => { if (current === listGeneration.current) setList({ ...shown, more: 'FAILED' }); });
  }, [selection?.organizationId, selection?.schoolId, list, contacts]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    const current = ++recordGeneration.current;
    if (!selectedId) { setRecord({ state: 'NONE' }); return; }
    setRecord({ state: 'LOADING' });
    if (!selection) return;
    const abort = new AbortController(), signal = AbortSignal.any([abort.signal, AbortSignal.timeout(15000)]);
    api.read(selection.schoolId, selectedId, signal).then(
      value => { if (current === recordGeneration.current) setRecord({ state: 'READY', record: value }); },
      error => {
        if (current !== recordGeneration.current) return;
        const kind = error instanceof PersonRecordError ? error.kind : 'UNKNOWN';
        setRecord({ state: kind === 'DENIED' ? 'DENIED' : kind === 'MISSING' ? 'MISSING' : 'UNAVAILABLE' });
      });
    return () => { abort.abort(); };
  }, [selection?.schoolId, selectedId, recordRefresh, api]); // eslint-disable-line react-hooks/exhaustive-deps

  // The contact card is read with the record and again after a save; a denied or missing person shows the record's own message.
  useEffect(() => {
    const current = ++cardGeneration.current, quiet = quietCard.current;
    quietCard.current = false;
    if (!selectedId) { setCard({ state: 'NONE' }); return; }
    if (!quiet) setCard({ state: 'LOADING' });
    if (!selection) return;
    const abort = new AbortController(), signal = AbortSignal.any([abort.signal, AbortSignal.timeout(15000)]);
    contacts.card({ organizationId: selection.organizationId, schoolId: selection.schoolId }, selectedId, signal).then(
      value => { if (current === cardGeneration.current) setCard({ state: 'READY', card: value }); },
      error => {
        if (current !== cardGeneration.current) return;
        const kind = error instanceof PersonRecordError ? error.kind : 'UNKNOWN';
        setCard(kind === 'DENIED' || kind === 'MISSING' || kind === 'SESSION' ? { state: 'NONE' } : { state: 'UNAVAILABLE' });
      });
    return () => { abort.abort(); };
  }, [selection?.organizationId, selection?.schoolId, selectedId, recordRefresh, cardRefresh, contacts]); // eslint-disable-line react-hooks/exhaustive-deps

  // 0659: price, next payment, payer and (receivables readers only) paid and due, read once the card shows the membership tab.
  // Read again with every card read, so a change made from the tab shows here too; a stale answer for another person is dropped.
  const detailsFor = card.state === 'READY' && card.card.membership.allowed && card.card.membership.items.length ? card.card.person.personId : null;
  useEffect(() => {
    if (!selection || !detailsFor) { setMemberDetails({ state: 'NONE' }); return; }
    const abort = new AbortController(), signal = AbortSignal.any([abort.signal, AbortSignal.timeout(15000)]);
    setMemberDetails(prior => prior.state === 'READY' && lower(prior.personId) === lower(detailsFor) ? prior : { state: 'LOADING' });
    memberships.read({ organizationId: selection.organizationId, schoolId: selection.schoolId }, detailsFor, signal).then(
      details => { if (!signal.aborted) setMemberDetails({ state: 'READY', personId: detailsFor, details }); },
      () => { if (!signal.aborted) setMemberDetails({ state: 'UNAVAILABLE' }); });
    return () => { abort.abort(); };
  }, [selection?.organizationId, selection?.schoolId, detailsFor, card, memberships]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (linkHandled.current || !selection) return;
    linkHandled.current = true;
    const target = initialCardTarget(globalThis.location?.search ?? '');
    if (!target) return;
    selected.current = target.personId; setSelectedId(target.personId); setCardTab(target.tab); setRecordRefresh(value => value + 1);
  }, [selection]);

  const send = useCallback(async () => {
    const request = pending.current;
    if (!request || sending.current || !selection || lower(selection.schoolId) !== request.schoolId) return;
    sending.current = true; const shown = privacy.current;
    setLock('SENDING'); setOutcome({ kind: 'SENDING', command: request.command });
    let next: SaveOutcome, keep: boolean, saved: PersonRecord | null = null;
    try {
      const signal = AbortSignal.timeout(30000), owned = () => mounted.current && shown === privacy.current
        && pending.current?.key === request.key && selected.current === request.personId && lastSchool.current === request.schoolId;
      if (request.command === 'contact') {
        const result = await api.update(request.input, request.key, signal, owned);
        saved = result.person; next = { kind: 'SAVED', command: 'contact', fields: result.changedFields };
      } else {
        const result = await api.updateBirthDate(request.input, request.key, signal, owned);
        saved = result.person; next = { kind: 'SAVED', command: 'birthDate', enrollmentCorrected: result.enrollmentCorrected };
      }
      keep = false;
    } catch (error) { ({ outcome: next, keep } = attemptOutcome(error, request.command)); }
    finally { sending.current = false; }
    if (pending.current?.key === request.key) pending.current = keep ? request : null;
    setLock(pending.current ? 'KEPT' : 'NONE');
    if (saved) setListRefresh(value => value + 1);
    // Concealed meanwhile, or another person opened: the answer is not shown; the saved record is read again on return.
    if (shown !== privacy.current || selected.current !== request.personId) {
      setOutcome(prior => prior?.kind === 'SENDING' ? null : prior); setRecordRefresh(value => value + 1); return;
    }
    setOutcome(next);
    if (saved) {
      // A replayed receipt saved before 0218 has no student version: read the record again rather than guess it.
      if (saved.student && saved.student.version === undefined) setRecordRefresh(value => value + 1);
      else setRecord({ state: 'READY', record: saved });
    }
  }, [api, selection?.schoolId]); // eslint-disable-line react-hooks/exhaustive-deps

  const current = record.state === 'READY' ? record.record : null;
  const start = useCallback((next: Pending) => { pending.current = next; void send(); }, [send]);
  const onSaveContact = useCallback((draft: ContactDraft) => {
    if (lock !== 'NONE' || pending.current || sending.current || !selection || !current || !current.canEdit) return;
    const input = contactInput(selection.schoolId, current, draft);
    if (input === 'INVALID' || input === 'UNCHANGED') { setOutcome({ kind: input === 'INVALID' ? 'LOCAL_INVALID' : 'LOCAL_UNCHANGED', command: 'contact' }); return; }
    start({ schoolId: lower(selection.schoolId), personId: current.personId, key: newKey(), command: 'contact', input });
  }, [lock, selection?.schoolId, current, start]); // eslint-disable-line react-hooks/exhaustive-deps
  const onSaveBirth = useCallback((draft: BirthDraft) => {
    if (lock !== 'NONE' || pending.current || sending.current || !selection || !current || !current.canEdit) return;
    const input = birthDateInput(selection.schoolId, current, draft);
    if (input === null) return;
    if (input === 'INVALID' || input === 'UNCHANGED') { setOutcome({ kind: input === 'INVALID' ? 'LOCAL_INVALID' : 'LOCAL_UNCHANGED', command: 'birthDate' }); return; }
    start({ schoolId: lower(selection.schoolId), personId: current.personId, key: newKey(), command: 'birthDate', input });
  }, [lock, selection?.schoolId, current, start]); // eslint-disable-line react-hooks/exhaustive-deps
  const onOpen = useCallback((personId: string) => {
    selected.current = personId; setSelectedId(personId); setCardTab('overview'); setOutcome(null); setActionNotice(null); drop(); setRecordRefresh(value => value + 1);
    showCardInAddress({ personId, tab: 'overview' });
  }, [drop]);
  // Closing puts the card away and drops any kept save for that person (a later save from a stale read is refused anyway).
  const onClose = useCallback(() => {
    selected.current = null; setSelectedId(null); setCardTab('overview'); setOutcome(null); setActionNotice(null); drop(); showCardInAddress(null);
  }, [drop]);
  const onCardMode = useCallback((mode: CardMode) => { setCardMode(mode); writeCardMode(mode); }, []);
  const onCardTab = useCallback((tab: CardTab) => {
    setCardTab(tab); if (selected.current) showCardInAddress({ personId: selected.current, tab });
  }, []);
  // After a delete, restore or merge: read the list and the card again; a merge opens the person who was kept.
  const onContactChanged = useCallback((change: ContactChange, notice: string) => {
    if (!mounted.current) return;
    setListRefresh(n => n + 1);
    if (change.kind === 'MERGED' && change.keepPersonId !== selected.current) { selected.current = change.keepPersonId; setSelectedId(change.keepPersonId); showCardInAddress({ personId: change.keepPersonId, tab: 'overview' }); setCardTab('overview'); setOutcome(null); drop(); }
    setRecordRefresh(n => n + 1); setActionNotice(notice);
  }, [drop]);
  const actionsSlot = useCallback((c: SchoolContactCard) => selection ? <ContactActions key={`${lower(selection.schoolId)}:${c.person.personId}:${c.overview.segment}`}
    language={preferences.language} scope={{ organizationId: selection.organizationId, schoolId: selection.schoolId }} card={c} onChanged={onContactChanged}
    api={admin} contacts={contacts}/> : null,
  [selection?.organizationId, selection?.schoolId, preferences.language, onContactChanged, admin, contacts]); // eslint-disable-line react-hooks/exhaustive-deps
  // After a membership is started, paused, resumed, cancelled or a refund recorded: read the card and the list again.
  const onMembershipChanged = useCallback(() => { if (!mounted.current) return; quietCard.current = true; setCardRefresh(n => n + 1); setListRefresh(n => n + 1); }, []);
  const shownDetails: MembershipDetailsState = memberDetails.state === 'READY' && (!detailsFor || lower(memberDetails.personId) !== lower(detailsFor)) ? NO_DETAILS : memberDetails;
  const membershipSlot = useCallback((m: MembershipItem) => selection ? <>
    <MembershipFacts language={preferences.language} details={shownDetails} membershipId={m.membershipId}/>
    <MembershipPanel key={`${lower(selection.schoolId)}:${m.membershipId}`} language={preferences.language}
      scope={{ organizationId: selection.organizationId, schoolId: selection.schoolId }} item={m} onChanged={onMembershipChanged}/></> : null,
  [selection?.organizationId, selection?.schoolId, preferences.language, onMembershipChanged, shownDetails]); // eslint-disable-line react-hooks/exhaustive-deps
  // A student's card suggests the family guardian's saved email (owner, 2026-12-02); a guardian's card suggests their own.
  const familySlot = useCallback((family: FamilyItem) => selection && sessionSubject ? <GuardianSuggestion key={`${lower(selection.schoolId)}:${family.familyId}`}
    read={api.read} schoolId={selection.schoolId} card={card} family={family} ownEmail={guardianEmail(card, family)}
    render={suggested => <CardFamilyAccess language={preferences.language} scope={{ organizationId: selection.organizationId, schoolId: selection.schoolId }}
      sessionSubject={sessionSubject} familyId={family.familyId} suggestedEmail={suggested}/>}/> : null,
  [selection?.organizationId, selection?.schoolId, preferences.language, sessionSubject, card, api]); // eslint-disable-line react-hooks/exhaustive-deps
  // Family tab: add someone or start a family (David, 2026-12-15). A save reads the card and the list again.
  const onFamilyChanged = useCallback(() => { if (!mounted.current) return; quietCard.current = true; setCardRefresh(n => n + 1); setListRefresh(n => n + 1); }, []);
  const familyToolsSlot = useCallback((c: SchoolContactCard, onNewPerson: (() => void) | undefined) => selection ? <CardFamilyTools
    key={`family-tools:${lower(selection.schoolId)}:${c.person.personId}`} language={preferences.language}
    scope={{ organizationId: selection.organizationId, schoolId: selection.schoolId }} card={c} onChanged={onFamilyChanged} onNewPerson={onNewPerson}/> : null,
  [selection?.organizationId, selection?.schoolId, preferences.language, onFamilyChanged]); // eslint-disable-line react-hooks/exhaustive-deps
  const appointmentsSlot = useCallback((c: SchoolContactCard, fallback: React.ReactNode) => selection ? <CardAppointments
    key={`appointments:${lower(selection.schoolId)}:${c.person.personId}`} language={preferences.language}
    scope={{ organizationId: selection.organizationId, schoolId: selection.schoolId }} personId={c.person.personId} name={c.person.givenName}
    onChanged={onFamilyChanged} fallback={fallback}/> : fallback,
  [selection?.organizationId, selection?.schoolId, preferences.language, onFamilyChanged]); // eslint-disable-line react-hooks/exhaustive-deps
  const messagesSlot = useCallback((c: SchoolContactCard) => selection ? <>
    {/* David, 2026-12-15: send a quick text or email from the card, not only open the inbox. */}
    <CardQuickSend key={`quick:${lower(selection.schoolId)}:${c.person.personId}`} language={preferences.language}
      scope={{ organizationId: selection.organizationId, schoolId: selection.schoolId }} card={c} schoolName={shell.schoolName}/>
    <CardTexts key={`${lower(selection.schoolId)}:${c.person.personId}`} language={preferences.language}
      scope={{ organizationId: selection.organizationId, schoolId: selection.schoolId }} personId={c.person.personId}/>
    {c.family.allowed && c.family.families.length ? <CardFamilyMessages key={`${lower(selection.schoolId)}:${c.person.personId}`} language={preferences.language}
      scope={{ organizationId: selection.organizationId, schoolId: selection.schoolId }} familyIds={c.family.families.map(f => f.familyId)}/> : null}
  </> : null, [selection?.organizationId, selection?.schoolId, preferences.language, shell.schoolName]); // eslint-disable-line react-hooks/exhaustive-deps
  // New membership and Renew (0624) at the top of the membership tab; the server decides who can have which plan.
  // 0499: send the family a link to sign the membership agreement, in the card's membership tab (students only; its own read decides access).
  const agreementRecord = record.state === 'READY' && selectedId && lower(record.record.personId) === lower(selectedId) && record.record.student ? record.record.personId : null;
  const agreementSlot = useCallback(() => selection && agreementRecord ? <AgreementLinkPanel key={`agreement:${lower(selection.schoolId)}:${agreementRecord}`}
    language={preferences.language} schoolId={selection.schoolId} personId={agreementRecord}/> : null,
  [selection?.schoolId, agreementRecord, preferences.language]); // eslint-disable-line react-hooks/exhaustive-deps
  // A prospect's Membership tab offers "Make … a student" (David, 2026-12-15); the card names them and says if they are in a family.
  const membershipPerson = useMemo(() => card.state === 'READY' && selectedId && lower(card.card.person.personId) === lower(selectedId)
    ? { givenName: card.card.person.givenName, familyName: card.card.person.familyName, inAFamily: card.card.family.allowed && card.card.family.families.length > 0 } : undefined,
  [card, selectedId]);
  const membershipTools = useCallback((items: readonly MembershipItem[]) => selection && selectedId ? <NewMembershipTools key={`${lower(selection.schoolId)}:${selectedId}`}
    language={preferences.language} scope={{ organizationId: selection.organizationId, schoolId: selection.schoolId, personId: selectedId }} items={items}
    onChanged={onMembershipChanged} person={membershipPerson}/> : null,
  [selection?.organizationId, selection?.schoolId, selectedId, preferences.language, onMembershipChanged, membershipPerson]); // eslint-disable-line react-hooks/exhaustive-deps
  // Deep link /staff/people?person=<id> (global search): open that contact's card once the school is verified. Read once per mount;
  // the id is never authority (the card and record reads re-check the person against the verified school).
  const deepLink = useRef<string | null | undefined>(undefined);
  useEffect(() => {
    if (deepLink.current === undefined) deepLink.current = contactDeepLink(typeof window === 'undefined' ? '' : window.location?.search ?? '');
    if (!selection || !deepLink.current) return;
    const personId = deepLink.current;
    deepLink.current = null;
    onOpen(personId);
  }, [selection?.schoolId, onOpen]); // eslint-disable-line react-hooks/exhaustive-deps
  const onDiscard = useCallback(() => { setOutcome(null); drop(); setRecordRefresh(value => value + 1); }, [drop]);
  const onTryAgain = useCallback(() => { void send(); }, [send]);
  const onFilters = useCallback((next: ContactFilters) => { setFilters({ ...next, query: next.query.trim() }); setListRefresh(n => n + 1); }, []);
  const onReload = useCallback(() => setRecordRefresh(value => value + 1), []);
  // A recorded consent changes only that channel's summary, taken from the server's answer, so the contact form's consent rule is current.
  const onConsentRecorded = useCallback((channel: 'EMAIL' | 'SMS', status: 'OPTED_IN' | 'OPTED_OUT') => {
    setRecord(prior => prior.state === 'READY' ? { state: 'READY', record: { ...prior.record, consents: { ...prior.record.consents, [channel]: status } } } : prior);
  }, []);
  // A belt change re-reads the card quietly, so the overview and "Program and rank" show the new belt.
  const onBeltChanged = useCallback(() => { if (!mounted.current) return; quietCard.current = true; setCardRefresh(n => n + 1); setListRefresh(n => n + 1); }, []);
  // The photo beside the contact's name; pressing it opens Edit profile, where the photo is changed.
  const headPhotoSlot = useCallback((c: SchoolContactCard, onOpen: (() => void) | undefined, editing: boolean) => selection ? <ContactHeadPhoto
    key={`head-photo:${lower(selection.schoolId)}:${c.person.personId}`} language={preferences.language} schoolId={selection.schoolId} personId={c.person.personId}
    name={`${c.person.givenName} ${c.person.familyName}`} initials={initialsOf(c.person.givenName, c.person.familyName)} onOpen={onOpen} editing={editing} api={photos}/> : null,
  [selection?.schoolId, preferences.language, photos]); // eslint-disable-line react-hooks/exhaustive-deps
  // The contact photo (0390) and contact consent each have their own reads and commands, mounted per person.
  const consentSlot = useCallback((r: PersonRecord) => selection ? <>
    <PersonPhoto key={`photo:${lower(selection.schoolId)}:${r.personId}`} language={preferences.language} schoolId={selection.schoolId} record={r} canEdit={r.canEdit} api={photos}/>
    {/* 0656: gender, guardian, notes and more phones and emails; program and rank come from the card read (0622 sets ranks up). */}
    <PersonProfileDetails key={`details:${lower(selection.schoolId)}:${r.personId}`} language={preferences.language} schoolId={selection.schoolId} record={r} canEdit={r.canEdit} api={details}
      standing={card.state === 'READY' && lower(card.card.person.personId) === lower(r.personId) ? { programName: card.card.overview.programName, ranks: card.card.overview.ranks } : null}
      belt={<BeltEditor key={`belt:${lower(selection.schoolId)}:${r.personId}`} language={preferences.language} scope={{ organizationId: selection.organizationId, schoolId: selection.schoolId }}
        personId={r.personId} onChanged={onBeltChanged}/>}/>
    <PersonConsents key={`${lower(selection.schoolId)}:${r.personId}`} language={preferences.language}
      scope={{ organizationId: selection.organizationId, schoolId: selection.schoolId }} record={r} canEdit={r.canEdit} onRecorded={onConsentRecorded} api={consents}/>
    {/* 0424: this person's texts, emails and messages (opened on request; needs the conversations permission). */}
    <ContactMessageHistory key={`history:${lower(selection.schoolId)}:${r.personId}`} scope={{ organizationId: selection.organizationId, schoolId: selection.schoolId }} personId={r.personId}/>
  </> : null,
  [selection?.organizationId, selection?.schoolId, preferences.language, onConsentRecorded, consents, photos, details, card, onBeltChanged]); // eslint-disable-line react-hooks/exhaustive-deps

  // Tags (0416): the table's tags column and select-many actions, and the card's Tags fold. A tag change re-reads the list
  // (a tag filter may now match differently) and the open card's tags read for itself.
  const tagScope = useMemo(() => selection ? { scope: { organizationId: selection.organizationId, schoolId: selection.schoolId }, api: tags } : undefined,
    [selection?.organizationId, selection?.schoolId, tags]); // eslint-disable-line react-hooks/exhaustive-deps
  const onTagsChanged = useCallback(() => { if (mounted.current && filters.tag) setListRefresh(n => n + 1); }, [filters.tag]);
  // 0804: the school's active custom fields, for the list's custom field filter. A failed read just leaves the filter out.
  const [customFields, setCustomFields] = useState<readonly SchoolContactField[]>([]);
  useEffect(() => {
    if (!tagScope) { setCustomFields([]); return; }
    const controller = new AbortController();
    contactFieldsApi.list(tagScope.scope, controller.signal).then(list => { if (!controller.signal.aborted) setCustomFields(list.fields.filter(f => !f.archived)); },
      () => { if (!controller.signal.aborted) setCustomFields([]); });
    return () => controller.abort();
  }, [tagScope]);
  const exporter = useMemo(() => tagScope ? { scope: tagScope.scope, api: contacts, tags: tagScope.api } : undefined, [tagScope, contacts]);
  const tagsSlot = useCallback((c: SchoolContactCard) => tagScope ? <CardTags key={`tags:${lower(tagScope.scope.schoolId)}:${c.person.personId}`} language={preferences.language}
    scope={tagScope.scope} personId={c.person.personId} api={tagScope.api} onChanged={onTagsChanged}/> : null, [tagScope, preferences.language, onTagsChanged]);
  // 0793: custom fields (More details) on the Overview; the panel does its own read and saves. A save raises the person's
  // version, so the card reads itself again (onReload) and the next name/phone edit is sent at the new version.
  const detailsSlot = useCallback((c: SchoolContactCard) => selection ? contactDetailsPanel(selection, c.person.personId, preferences.language, onReload) : null,
    [selection, preferences.language, onReload]);
  // 0730 notes and tasks: one read for the open contact, shown on the Notes tab, the top of Follow-ups and the Overview.
  const work = useContactWork(selection ? selection.schoolId : null, selectedId, workClient);
  const notesSlot = useCallback((c: SchoolContactCard) => <CardNotesView key={`notes:${c.person.personId}`} language={preferences.language}
    state={workFor(work, c.person.personId)} busy={work.busy} notice={work.notice} onChange={work.note}/>, [work, preferences.language]);
  const workTasksSlot = useCallback((c: SchoolContactCard) => <CardWorkTasksView key={`tasks:${c.person.personId}`} language={preferences.language}
    state={workFor(work, c.person.personId)} busy={work.busy} notice={work.notice} onChange={work.task} onAssign={work.assign}/>, [work, preferences.language]);
  const workSummarySlot = useCallback((c: SchoolContactCard) => <CardWorkSummary language={preferences.language} state={workFor(work, c.person.personId)}/>,
    [work, preferences.language]);
  // Add contact: the new main contact's card opens (the student when there is one) and the list is read again.
  const onContactAdded = useCallback((added: ContactAdded) => {
    // Owner 2026-11-28: the student is the main contact, so the student's card opens (on Family when a parent was linked).
    if (!mounted.current) return; setListRefresh(n => n + 1); onOpen(added.mainId);
    if (added.familyId && added.adultId) { setCardTab('family'); showCardInAddress({ personId: added.mainId, tab: 'family' }); }
  }, [onOpen]);
  // Kept here, above the node that is replaced when the page conceals, so an unfinished add is never retyped as a new one.
  const addHold = useRef<ContactCapsule | null>(null);
  useEffect(() => watchContactHold(addHold), []);
  const addSlot = selection && shell.phase === 'READY'
    ? <AddContact key={`add:${lower(selection.schoolId)}`} scope={{ organizationId: selection.organizationId, schoolId: selection.schoolId }} language={preferences.language} onAdded={onContactAdded} hold={addHold}/> : null;

  // Duplicate (David, 2026-12-11): the copy's card opens with a notice, on the Family tab when it joined a family.
  const duplicateHold = useRef<DuplicateCapsule | null>(null);
  useEffect(() => watchDuplicateHold(duplicateHold), []);
  const onDuplicated = useCallback((done: DuplicateDone) => {
    if (!mounted.current) return; setListRefresh(n => n + 1); onOpen(done.added.personId); setActionNotice(done.notice);
    if (done.added.familyId) { setCardTab('family'); showCardInAddress({ personId: done.added.personId, tab: 'family' }); }
  }, [onOpen]);
  const duplicateSlot = useCallback((c: SchoolContactCard, close: () => void) => selection ? <DuplicateContact key={`dup:${lower(selection.schoolId)}:${c.person.personId}`}
    language={preferences.language} scope={{ organizationId: selection.organizationId, schoolId: selection.schoolId }} card={c} hold={duplicateHold}
    onCancel={close} onDone={done => { close(); onDuplicated(done); }}/> : null,
  [selection?.organizationId, selection?.schoolId, preferences.language, onDuplicated]); // eslint-disable-line react-hooks/exhaustive-deps

  // Keyed by the shell phase: a concealed node is replaced, never un-hidden in place.
  return <div key={shell.phase} data-shell-private="">
    <PeopleView language={preferences.language} waiting={shell.phase === 'IDLE' || shell.phase === 'LOADING'} concealed={shell.phase === 'CONCEALED'}
      hasSchool={selection !== null} list={list} record={record} selectedId={selectedId} outcome={outcome} locked={lock !== 'NONE'} canRetry={lock === 'KEPT'}
      filters={filters} options={options} card={card} cardTab={cardTab} membershipSlot={membershipSlot} membershipTools={membershipTools} agreementSlot={agreementSlot}
      cardMode={cardMode} onCardMode={onCardMode} onClose={onClose} headPhotoSlot={headPhotoSlot} onCardTab={onCardTab} familySlot={familySlot} familyToolsSlot={familyToolsSlot} appointmentsSlot={appointmentsSlot} messagesSlot={messagesSlot} tags={tagScope} customFields={customFields} exporter={exporter} onTagsChanged={onTagsChanged} tagsSlot={tagsSlot} detailsSlot={detailsSlot} notesSlot={notesSlot} workTasksSlot={workTasksSlot} workSummarySlot={workSummarySlot} actionsSlot={actionsSlot} actionNotice={actionNotice} onFilters={onFilters} onMore={onMore} onOpen={onOpen} onReload={onReload} onSaveContact={onSaveContact} onSaveBirth={onSaveBirth} onTryAgain={onTryAgain} onDiscard={onDiscard} consentSlot={consentSlot} addSlot={addSlot} duplicateSlot={duplicateSlot}/>
  </div>;
}
