'use client';
import React, { useEffect, useRef, useState, type FormEvent } from 'react';
import { PersonRecordError, peopleApi, type PersonSummary } from '../people/http';
import { COMPOSE_MAX, COMPOSE_SUBJECT_MAX, ComposeRefusal, composeOk, createDraft, loadContactFieldTagValues, loadContactMergeValues, personalizeCheckoutLinks, queueDraft, sendLaterOk, type ComposeChannel, type ComposeDraft, type ComposeScope } from './compose-http';
import { ScheduledMessages, fromLocalInput, localInputValue, whenText } from './scheduled-messages';
import s from '../comms-kit/comms.module.css';
import { CONTACT_TAG_KEYS, MERGE_TAGS, emptyContactTags, fieldTag, fieldTagKeys, fillMergeTags, insertAt, mergeTagsIn, unknownMergeTags, type FieldTagValues } from '../comms-kit/merge-tags';
import type { SchoolContactField, SchoolContactMergeValues } from '@hon/contracts';
import { contactFieldsApi } from '../contact-fields/http';
import { smsSegments } from '../comms-kit/sms-segments';
import { initials } from '../comms-kit/initials';
import { InsertLinks } from '../comms-kit/insert-links';
import { insertLink } from '../school-blasts/format';

type Step = Readonly<{ kind: 'create'; key: string } | { kind: 'queue'; draft: ComposeDraft; key: string }>;
type Outcome = 'QUEUED' | 'SCHEDULED' | 'NOT_SCHEDULED' | 'CONSENT' | 'ACCESS' | 'INVALID' | 'CONFLICT' | 'NOT_DRAFT' | 'LINK' | 'UNCERTAIN';
/** MT2: the picked contact's merge tag values, read only once the message uses one of those tags. */
type ContactValues = Readonly<{ personId: string; state: 'LOADING' | 'FAILED' } | { personId: string; state: 'READY'; values: SchoolContactMergeValues; fields: FieldTagValues }>;
type Search = Readonly<{ state: 'IDLE' | 'LOADING' | 'DENIED' | 'UNAVAILABLE' } | { state: 'READY'; items: readonly PersonSummary[] }>;
const CHANNEL: Record<ComposeChannel, string> = { SMS: 'Text', EMAIL: 'Email' };
const BY: Record<ComposeChannel, string> = { SMS: 'texts', EMAIL: 'emails' };
const nameOf = (p: PersonSummary) => `${p.givenName} ${p.familyName}`;
const addressOf = (p: PersonSummary, channel: ComposeChannel) => channel === 'SMS' ? p.phoneE164 : p.email;

/** One-to-one sends fill these from the chosen contact; "Your name" is for group sends, which render on the server. */
const ONE_TO_ONE_TAGS = MERGE_TAGS.filter(tag => tag.key !== 'staff_name');
const SEARCH_WAIT_MS = 300;

/**
 * Texts > Send (and Email > Send, TE4): type a name, pick one contact, write (merge tags filled from that contact, shown in
 * the preview exactly as sent), confirm, Send. Was "New text or email" on Texts & email (L4). Create-then-queue with the
 * existing human commands; the server checks permission and consent. An uncertain step keeps only its own key for an exact
 * retry; any edit starts a new message. Nothing is stored in the browser.
 */
export function ComposeMessage({ scope, channel, schoolName, initialContent = '', initialSubject = '', onLockChange, to, compact = false }: { scope: ComposeScope; channel: ComposeChannel; schoolName: string | null;
  initialContent?: string; /** Email only: the subject a template starts with. */ initialSubject?: string; /** True while a send is in flight or uncertain: the page must not remount this (it would lose the retry key). */ onLockChange?: (locked: boolean) => void;
  /** The contact card's own contact (David, 2026-12-15): the message goes to them, with no search and no Change. */ to?: PersonSummary | undefined;
  /** On the contact card: no side preview, the message box only. */ compact?: boolean }): React.ReactElement {
  const [query, setQuery] = useState('');
  const [search, setSearch] = useState<Search>({ state: 'IDLE' });
  const [person, setPerson] = useState<PersonSummary | null>(to ?? null);
  const [content, setContent] = useState(initialContent);
  const [subject, setSubject] = useState(channel === 'EMAIL' ? initialSubject : '');
  const [confirmed, setConfirmed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  const [sentTo, setSentTo] = useState('');
  const [contactValues, setContactValues] = useState<ContactValues | null>(null);
  // 0804: the school's active custom fields, for the tag picker and to show each value as it is sent.
  const [fieldList, setFieldList] = useState<readonly SchoolContactField[]>([]);
  // Send later (Manus gap 8): a time in this browser's local time; the message waits in HON's queue until then.
  const [later, setLater] = useState(false);
  const [laterAt, setLaterAt] = useState('');
  const [scheduledReads, setScheduledReads] = useState(0);
  const retained = useRef<Step | null>(null);
  // The exact text the retained step sends: a retry never re-fills merge tags, so the same key always carries the same text.
  const retainedText = useRef('');
  const retainedSubject = useRef<string | null>(null);
  const retainedAt = useRef<string | null>(null);
  const active = useRef(false);
  const mounted = useRef(true);
  const lookup = useRef<AbortController | null>(null);
  const searchTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const box = useRef<HTMLTextAreaElement | null>(null);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; lookup.current?.abort(); if (searchTimer.current) clearTimeout(searchTimer.current); }; }, []);
  // Read only when needed (the tag picker is opened, or the text uses a field tag), so a message without them reads nothing more.
  // A failed list read answers null (and is tried again next time), so field tags are refused rather than filled empty.
  const fieldRead = useRef<Promise<readonly SchoolContactField[] | null> | null>(null);
  function loadFields(): Promise<readonly SchoolContactField[] | null> {
    fieldRead.current ??= contactFieldsApi.list(scope, AbortSignal.timeout(15000)).then(list => {
      const active = list.fields.filter(f => !f.archived);
      if (mounted.current) setFieldList(active);
      return active;
    }, () => { fieldRead.current = null; return null; });
    return fieldRead.current;
  }

  // One-to-one sends fill tags in the browser: a tag we cannot fill here (staff name, or the school name before it loads) is refused, never sent empty.
  // An email's subject takes the same merge tags as its body and is checked the same way.
  const email = channel === 'EMAIL';
  const tagged = email ? `${subject}\n${content}` : content;
  // MT3: a personal checkout link belongs in the message, never in the subject.
  const unknownTags = [...unknownMergeTags(tagged), ...(email && subject.includes('{{contact}}') ? ['{{contact}}'] : [])];
  const personalLinks = content.includes('?c={{contact}}');
  const readyFor = person && contactValues?.personId === person.personId && contactValues.state === 'READY' ? contactValues : null;
  const valuesFor = readyFor ? readyFor.values : null;
  const fieldsFor = readyFor ? readyFor.fields : undefined;
  // 0804: custom field tags fill only once this contact's field values are read, like the contact tags.
  const usedFieldTags = fieldTagKeys(tagged).map(fieldTag);
  // MT2: the contact tags fill only once this contact's values are read; until then (or if the read failed) they are refused, never sent empty.
  const unfillable = mergeTagsIn(tagged, [...(schoolName?.trim() ? ['staff_name'] as const : ['staff_name', 'school_name'] as const), ...(valuesFor ? [] : CONTACT_TAG_KEYS)]).concat(readyFor ? [] : usedFieldTags);
  const usesContactTags = mergeTagsIn(tagged, CONTACT_TAG_KEYS).length > 0 || usedFieldTags.length > 0;
  const emptyTags = valuesFor ? emptyContactTags(tagged, valuesFor, fieldsFor) : [];
  const fill = (value: string) => person ? fillMergeTags(value, { first_name: person.givenName, last_name: person.familyName, school_name: schoolName ?? '', staff_name: '', ...(valuesFor ?? {}) }, fieldsFor) : value;
  const tagLabel = (name: string): string => MERGE_TAGS.find(tag => tag.key === name)?.label
    ?? fieldList.find(f => `field.${f.key}` === name)?.label ?? name;
  /** Reads the contact's values the first time the message uses a contact tag (and again after a failed read). */
  function ensureValues(who: PersonSummary | null, text: string): void {
    if (!who || (mergeTagsIn(text, CONTACT_TAG_KEYS).length === 0 && fieldTagKeys(text).length === 0)) return;
    if (contactValues?.personId === who.personId && contactValues.state !== 'FAILED') return;
    const asked = who.personId;
    setContactValues({ personId: asked, state: 'LOADING' });
    const needFields = fieldTagKeys(text).length > 0;
    void Promise.all([loadContactMergeValues(scope, asked),
      needFields ? loadFields().then(list => (list ? loadContactFieldTagValues(scope, asked, list) : null)) : Promise.resolve({} as FieldTagValues)]).then(([values, fields]) => {
      if (!mounted.current) return;
      setContactValues(current => current?.personId !== asked ? current
        : values && fields ? { personId: asked, state: 'READY', values, fields } : { personId: asked, state: 'FAILED' });
    });
  }
  const filled = fill(content);
  const filledSubject = email ? fill(subject).trim() : null;
  const laterDate = later ? fromLocalInput(laterAt) : null;
  const laterBad = later && laterAt !== '' && (!laterDate || !sendLaterOk(laterDate));
  const timeOk = !later || Boolean(laterDate && sendLaterOk(laterDate));
  const ready = Boolean(person && addressOf(person, channel) && unknownTags.length === 0 && unfillable.length === 0 && composeOk(person.personId, channel, filled, filledSubject) && timeOk);
  function edit(change: () => void): void {
    if (active.current) return;
    // While a send is uncertain the first message may already be queued: nothing changes until Retry or an explicit Discard.
    if (retained.current) return;
    setConfirmed(false); setOutcome(null); change();
  }
  function find(event?: FormEvent, text = query): void {
    event?.preventDefault();
    if (searchTimer.current) { clearTimeout(searchTimer.current); searchTimer.current = null; }
    if (active.current || retained.current) return;
    lookup.current?.abort(); const controller = new AbortController(); lookup.current = controller;
    setSearch({ state: 'LOADING' });
    peopleApi.search(scope, text, controller.signal)
      .then(items => { if (mounted.current && !controller.signal.aborted) setSearch({ state: 'READY', items }); })
      .catch(error => { if (mounted.current && !controller.signal.aborted) setSearch({ state: error instanceof PersonRecordError && (error.kind === 'DENIED' || error.kind === 'SESSION') ? 'DENIED' : 'UNAVAILABLE' }); });
  }
  /** Type-ahead: searching waits until typing pauses; Enter searches at once. */
  function type(value: string): void {
    setQuery(value);
    if (searchTimer.current) clearTimeout(searchTimer.current);
    if (value.trim().length >= 2) searchTimer.current = setTimeout(() => find(undefined, value), SEARCH_WAIT_MS);
  }
  function pick(next: PersonSummary): void {
    edit(() => {
      if (searchTimer.current) { clearTimeout(searchTimer.current); searchTimer.current = null; }
      lookup.current?.abort(); setPerson(next); setSearch({ state: 'IDLE' }); ensureValues(next, tagged);
    });
  }
  function insertTag(tag: string): void {
    if (!tag) return;
    edit(() => { const at = box.current?.selectionStart ?? content.length; const next = insertAt(content, at, tag).text; setContent(next); ensureValues(person, email ? `${subject}\n${next}` : next); });
  }
  /** MT1: a video or checkout page link goes where the cursor is, as plain text, the same link blasts use. */
  function insertUrl(url: string): void {
    edit(() => { const start = box.current?.selectionStart ?? content.length, end = box.current?.selectionEnd ?? start; setContent(insertLink(content, start, end, url).text); });
  }
  async function run(start: Step, to: PersonSummary, via: ComposeChannel, text: string, line: string | null, at: string | null): Promise<void> {
    active.current = true; onLockChange?.(true); setBusy(true); setOutcome(null);
    let step: Step = start;
    try {
      retained.current = step; retainedText.current = text; retainedSubject.current = line; retainedAt.current = at;
      if (step.kind === 'create') {
        // MT3: each personal checkout link gets this person's own token first; the text with the tokens is what is kept for a retry.
        const personal = await personalizeCheckoutLinks(scope, to.personId, text);
        if (personal !== text) { text = personal; retainedText.current = personal; }
        const draft = await createDraft(scope, to.personId, via, text, step.key, line, at);
        step = { kind: 'queue', draft, key: crypto.randomUUID() }; retained.current = step;
      }
      await queueDraft(scope, step.draft, step.key);
      retained.current = null;
      if (mounted.current) {
        setOutcome(at ? 'SCHEDULED' : 'QUEUED'); setSentTo(`${nameOf(to)} by ${CHANNEL[via].toLowerCase()}${at ? ` on ${whenText(at)}` : ''}`);
        setContent(''); setSubject(''); setConfirmed(false); setLater(false); setLaterAt('');
        if (at) setScheduledReads(n => n + 1);
      }
    } catch (caught) {
      if (!mounted.current) return;
      // A refusal is definite (nothing more happened); anything else, including ComposeUncertain, keeps the step for an exact retry.
      if (caught instanceof ComposeRefusal) { retained.current = null; setOutcome(caught.reason); setConfirmed(false); }
      else setOutcome('UNCERTAIN');
    } finally { active.current = false; if (mounted.current) { setBusy(false); onLockChange?.(retained.current !== null); } }
  }
  function send(event: FormEvent): void {
    event.preventDefault();
    if (active.current || !confirmed || !ready || !person || retained.current) return;
    // The time is checked again at the press: a page left open can let a picked time slip into the past.
    if (later && (!laterDate || !sendLaterOk(laterDate))) { setConfirmed(false); return; }
    void run({ kind: 'create', key: crypto.randomUUID() }, person, channel, filled, filledSubject, later && laterDate ? laterDate.toISOString() : null);
  }
  function discard(): void {
    if (active.current || outcome !== 'UNCERTAIN') return;
    retained.current = null; setOutcome(null); setConfirmed(false); setContent(''); setSubject(''); onLockChange?.(false);
  }
  function retry(): void {
    const step = retained.current;
    if (active.current || !step || outcome !== 'UNCERTAIN' || !person) return;
    void run(step, person, channel, retainedText.current, retainedSubject.current, retainedAt.current);
  }

  const who = person ? nameOf(person) : '';
  const address = person ? addressOf(person, channel) : null;
  const parts = channel === 'SMS' ? smsSegments(filled).segments : 0;
  const locked = busy || outcome === 'UNCERTAIN';
  return <div className={compact ? undefined : s.sendGrid} data-compose="" data-compact={compact ? '' : undefined}>
    <section className={`${s.panel} ${s.stack}`} aria-labelledby={compact ? undefined : 'compose-title'} aria-label={compact ? (channel === 'SMS' ? 'Send a text' : 'Send an email') : undefined}>
      {compact ? null : <h2 id="compose-title">{channel === 'SMS' ? 'Send a text' : 'Send an email'}</h2>}
      {!person && <form onSubmit={find} role="search" aria-label="Find a contact" className={s.stack}>
        <label className={s.label}>To<input className={s.field} name="composeQuery" value={query} maxLength={120} autoComplete="off" placeholder="Type a name, phone or email"
          disabled={locked} onChange={event => type(event.target.value)} /></label>
        <button type="submit" hidden disabled={locked}>Find</button>
      </form>}
      {search.state === 'LOADING' && <p className={s.muted} role="status">Finding contacts…</p>}
      {search.state === 'DENIED' && <p className={s.flash} data-tone="bad" role="alert">Your access does not include contacts at this school.</p>}
      {search.state === 'UNAVAILABLE' && <p className={s.flash} data-tone="bad" role="alert">Contacts could not be loaded. Try again.</p>}
      {search.state === 'READY' && search.items.length === 0 && <p className={s.muted}>No contact matches.</p>}
      {search.state === 'READY' && search.items.length > 0 && <ul className={s.matches} aria-label="Matching contacts">{search.items.map(item =>
        <li key={item.personId}><button type="button" className={s.row} disabled={locked} aria-pressed={person?.personId === item.personId} data-person={item.personId} onClick={() => pick(item)}>
          <span className={s.avatar} aria-hidden="true">{initials(nameOf(item))}</span>
          <span className={s.rowMain}><span className={s.rowName}>{nameOf(item)}</span>
            <span className={s.rowSub}>{addressOf(item, channel) ?? (channel === 'SMS' ? 'No mobile number' : 'No email')}</span></span>
        </button></li>)}</ul>}
      {/* The message box, merge tags and preview show from the start; Send waits for a contact. */}
      <form onSubmit={send} aria-label={person ? `Message to ${who}` : 'Message'}><fieldset disabled={locked} className={s.stack} style={{ border: 0, margin: 0, padding: 0, minWidth: 0 }}>
        {person && <div className={s.picked}><span className={s.avatar} aria-hidden="true">{initials(who)}</span>
          <span className={s.rowMain}><strong>To: {who}</strong><span className={s.rowSub}>{address ?? (channel === 'SMS' ? 'No mobile number: this contact cannot get texts' : 'No email address')}</span></span>
          {to ? null : <button type="button" className={s.ghost} onClick={() => edit(() => { setPerson(null); setQuery(''); })}>Change</button>}</div>}
        {email && <label className={s.label}>Subject<input className={s.field} name="composeSubject" value={subject} maxLength={COMPOSE_SUBJECT_MAX} autoComplete="off"
          placeholder="What this email is about" onChange={event => edit(() => { setSubject(event.target.value); ensureValues(person, `${event.target.value}\n${content}`); })} /></label>}
        {email && subject.trim() === '' && <p className={s.muted}>Add a subject so the email is easy to spot in an inbox.</p>}
        <label className={s.label} htmlFor="compose-content">Message</label>
        <textarea id="compose-content" ref={box} className={s.field} name="composeContent" rows={6} maxLength={COMPOSE_MAX} value={content} onChange={event => edit(() => { setContent(event.target.value); ensureValues(person, email ? `${subject}\n${event.target.value}` : event.target.value); })} />
        <div className={s.composerBar}>
          <span className={s.composerTools}><select aria-label="Insert a merge tag" value="" onFocus={() => void loadFields()} onChange={event => insertTag(event.target.value)}>
            <option value="">Insert…</option>{ONE_TO_ONE_TAGS.map(tag => <option key={tag.key} value={tag.tag}>{tag.label}</option>)}
            {fieldList.length > 0 && <optgroup label="Custom fields">{fieldList.map(f => <option key={f.fieldId} value={fieldTag(f.key)}>{f.label}</option>)}</optgroup>}</select>
            <span>{filled.length} / {COMPOSE_MAX}{parts > 1 ? ` · ${parts} texts` : ''}</span></span>
        </div>
        <InsertLinks scope={scope} onInsert={insertUrl} disabled={locked} />
        {unknownTags.length > 0 && <p className={s.flash} data-tone="bad" role="alert">{`Not a merge tag: ${unknownTags.join(', ')}. Use Insert to add one.`}</p>}
        {unfillable.length > 0 && (person && usesContactTags && contactValues?.personId === person.personId && contactValues.state === 'LOADING'
          ? <p className={s.muted} role="status">{`Looking up ${person.givenName}’s details for the merge tags…`}</p>
          : <p className={s.flash} data-tone="bad" role="alert">{person && usesContactTags && contactValues?.personId === person.personId && contactValues.state === 'FAILED'
            ? `${person.givenName}’s details could not be loaded for ${unfillable.join(', ')}. Edit the message to try again, or remove those tags.`
            : `This tag can't be filled in here: ${unfillable.join(', ')}. Remove it or type the words.`}</p>)}
        {personalLinks && person && <p className={s.muted} data-personal-link="">{`The checkout link is made for ${person.givenName} when you send: it fills in their name and email on the page and puts the order on their contact. Without an email on file they get the plain link.`}</p>}
        {emptyTags.length > 0 && person && <p className={s.muted} data-empty-tags="">{`${emptyTags.map(tagLabel).join(', ')} ${emptyTags.length === 1 ? 'is' : 'are'} empty for ${person.givenName}, so ${emptyTags.length === 1 ? 'it is' : 'they are'} left out. Check the preview.`}</p>}
        <fieldset className={s.stack} style={{ border: 0, margin: 0, padding: 0, minWidth: 0 }} data-send-when="">
          <legend className={s.label}>When</legend>
          <span className={s.actions}><label className={s.check}><input type="radio" name="composeWhen" checked={!later} onChange={() => edit(() => setLater(false))} /> Send now</label>
            <label className={s.check}><input type="radio" name="composeWhen" checked={later} onChange={() => edit(() => { setLater(true); if (!laterAt) setLaterAt(localInputValue(new Date(Date.now() + 60 * 60_000))); })} /> Send later</label></span>
          {later && <label className={s.label}>{`Send on (your time, ${Intl.DateTimeFormat().resolvedOptions().timeZone})`}<input className={s.field} type="datetime-local" name="composeLaterAt"
            value={laterAt} min={localInputValue(new Date())} onChange={event => edit(() => setLaterAt(event.target.value))} /></label>}
          {laterBad && <p className={s.flash} data-tone="bad" role="alert">Pick a time at least 5 minutes ahead and within 60 days.</p>}
          {later && <p className={s.muted}>HON holds the message until then and checks consent{channel === 'SMS' ? ', STOP and quiet hours' : ''} again when it goes out. You can change the time or cancel it below until it starts sending.</p>}
        </fieldset>
        {person ? <label className={s.check}><input type="checkbox" name="confirmCompose" checked={confirmed} disabled={!ready} onChange={event => { if (!active.current && ready) setConfirmed(event.target.checked); }} />
          {` ${later ? 'Schedule' : 'Send'} this to ${who} by ${CHANNEL[channel].toLowerCase()}${later && laterDate ? ` on ${whenText(laterDate.toISOString())}` : ''}`}</label>
          : <p className={s.muted}>Pick a contact above to send.</p>}
        <p className={s.actions}><button type="submit" className={s.primary} disabled={!ready || !confirmed || busy}>{busy ? (later ? 'Scheduling…' : 'Sending…') : later ? 'Schedule' : 'Send'}</button></p>
      </fieldset></form>
      <div aria-live="polite">
        {outcome === 'QUEUED' && <p className={s.flash} data-tone="ok" role="status">{`Queued to send to ${sentTo}.`}</p>}
        {outcome === 'SCHEDULED' && <p className={s.flash} data-tone="ok" role="status">{`Scheduled for ${sentTo}.`}</p>}
        {outcome === 'CONSENT' && <p className={s.flash} data-tone="bad" role="alert">{`${who} has not agreed to receive ${BY[channel]} from the school. Record their consent on `}<a href="/staff/people">their contact card</a> first.</p>}
        {outcome === 'ACCESS' && <p className={s.flash} data-tone="bad" role="alert">Not available for your role: you need permission to send messages at this school.</p>}
        {outcome === 'INVALID' && <p className={s.flash} data-tone="bad" role="alert">That message could not be sent. Check the contact and the message, then try again.</p>}
        {outcome === 'CONFLICT' && <p className={s.flash} data-tone="bad" role="alert">This message changed before it was sent. Write it again.</p>}
        {outcome === 'LINK' && <p className={s.flash} data-tone="bad" role="alert">The personal checkout link could not be made, so nothing was sent. Try again, or insert the plain checkout link.</p>}
        {outcome === 'NOT_DRAFT' && <p className={s.flash} data-tone="bad" role="alert">This message is no longer a draft. It may already have been queued, so check this person's messages before writing it again.</p>}
        {outcome === 'UNCERTAIN' && <div className={s.flash} data-tone="bad" role="alert"><p>Not sure it went through. It may already be on its way, so the message is locked. Retry sends the same message again without a duplicate.</p>
          <p className={s.actions}><button type="button" className={s.button} disabled={busy} onClick={retry}>Retry the same message</button>
            <button type="button" className={s.ghost} disabled={busy} onClick={discard}>Discard and write a new one (the first may already be on its way)</button></p></div>}
      </div>
      {person && <ScheduledMessages scope={scope} personId={person.personId} personName={who} channel={channel} refresh={scheduledReads} />}
    </section>
    {compact ? null : <aside className={`${s.panel} ${s.stack}`} aria-label="Preview">
      <h2>Preview</h2>
      {channel === 'SMS'
        ? <div className={s.phone}><ol className={s.messages} style={{ padding: 0 }}><li className={s.bubble} data-from="out"><p>{filled || 'Your text shows here as it will arrive.'}</p></li></ol></div>
        : <div className={s.emailPreview} data-email-preview=""><p className={s.muted}>{`From ${schoolName ?? 'your school'}${address ? ` to ${address}` : ''}`}</p>
          <p className={s.emailSubject}>{filledSubject || 'Subject'}</p>
          <p style={{ whiteSpace: 'pre-wrap', margin: 0 }}>{filled || 'Your email shows here as it will arrive.'}</p></div>}
      <p className={s.muted}>{person ? `Merge tags are filled in for ${who}.` : 'Pick a contact to see their name filled in.'}{email
        ? ' HON checks the email consent of this contact again before sending.'
        : ' Texts go out from the school number; HON checks consent, STOP and quiet hours again before sending.'}</p>
    </aside>}
  </div>;
}
