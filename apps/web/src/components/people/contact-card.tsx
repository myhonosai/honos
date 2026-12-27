import React, { useState } from 'react';
import type { SchoolContactCard } from '@hon/contracts';
import { cardText, codeLabel, type CardKey } from './contact-card-copy';
import { contactsText } from './contacts-copy';
import { duplicateContactText } from './duplicate-contact-copy';
import { endBadge } from './contacts-list';
import { Fold } from './fold';
import { cardPlanName, rowPlanLabel } from './plan-label';
import { tableText } from './contacts-table-copy';
import styles from './people.module.css';

/** The contact card (C2, 0522) as read for the open person. */
export type CardState =
  | Readonly<{ state: 'NONE' }> | Readonly<{ state: 'LOADING' }> | Readonly<{ state: 'UNAVAILABLE' }> | Readonly<{ state: 'READY'; card: SchoolContactCard }>;
export const CARD_TABS = ['overview', 'notes', 'family', 'appointments', 'tasks', 'membership', 'billing', 'messages', 'timeline'] as const;
export type CardTab = typeof CARD_TABS[number];
/**
 * Five tabs on the card (UX review 2026-12-26: nine tabs wrapped onto two lines). Each tab shows its parts one under
 * the other; every part keeps its own name, so a link to any part (?tab=billing) opens the tab that holds it.
 */
export const CARD_GROUPS = [['overview', 'appointments'], ['family'], ['notes', 'tasks'], ['membership', 'billing'], ['messages', 'timeline']] as const satisfies readonly (readonly CardTab[])[];
const GROUP_LABEL: Partial<Record<CardTab, CardKey>> = { notes: 'groupNotes', membership: 'groupMembership', messages: 'groupMessages' };
export const cardGroup = (tab: CardTab): readonly CardTab[] => CARD_GROUPS.find(g => (g as readonly CardTab[]).includes(tab)) ?? CARD_GROUPS[0];
type T = (key: CardKey, vars?: Readonly<Record<string, string | number>>) => string;

export function formatMinor(language: string, currency: string, minor: number): string {
  try {
    const f = new Intl.NumberFormat(language, { style: 'currency', currency });
    const digits = f.resolvedOptions().maximumFractionDigits ?? 2;
    return f.format(minor / 10 ** digits);
  } catch { return `${currency} ${minor}`; }
}
const day = (language: string, at: string) => new Intl.DateTimeFormat(language, { dateStyle: 'medium' }).format(new Date(at));
const when = (language: string, at: string) => new Intl.DateTimeFormat(language, { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(at));

/** Tabs for one contact. A tab the viewer's role does not include says so; nothing is guessed. */
export type MembershipItem = SchoolContactCard['membership'] extends infer M ? M extends { items: readonly (infer I)[] } ? I : never : never;
/** The People page puts each membership's actions here (pause, cancel, start, …); the card itself only shows what the server read. */
export type MembershipSlot = (item: MembershipItem) => React.ReactNode;
/** The People page puts New membership and Renew here, at the top of the membership tab (shown even before the first membership). */
export type MembershipToolsSlot = (items: readonly MembershipItem[]) => React.ReactNode;
/** The People page puts Send agreement here, in the membership tab (students only; the panel's own read decides access). */
export type AgreementSlot = () => React.ReactNode;
export type FamilyItem = SchoolContactCard['family'] extends infer F ? F extends { families: readonly (infer I)[] } ? I : never : never;
/**
 * Slots the People page fills (owner, 2026-11-16: one Contacts page): each family gets its app access and Messages gets
 * this person's texts and family messages. Each slot does its own reads, which the server authorizes; the card only places them.
 */
export type CardSlots = Readonly<{ membershipSlot?: MembershipSlot | undefined; membershipTools?: MembershipToolsSlot | undefined;
  familySlot?: ((family: FamilyItem) => React.ReactNode) | undefined; messagesSlot?: ((card: SchoolContactCard) => React.ReactNode) | undefined;
  /** Send agreement in the membership tab (students only; the panel's own read decides access). */
  agreementSlot?: AgreementSlot | undefined;
  /** This contact's tags under Overview (0416; their own read and commands). */
  tagsSlot?: ((card: SchoolContactCard) => React.ReactNode) | undefined;
  /** 0730: this contact's notes (Notes tab), own tasks (top of Follow-ups) and the pinned note and next task (Overview). One shared read. */
  notesSlot?: ((card: SchoolContactCard) => React.ReactNode) | undefined;
  workTasksSlot?: ((card: SchoolContactCard) => React.ReactNode) | undefined;
  workSummarySlot?: ((card: SchoolContactCard) => React.ReactNode) | undefined;
  /** David, 2026-12-15: add someone to the family, or start one, from the Family tab (its own commands; the server decides access). */
  familyTools?: ((card: SchoolContactCard) => React.ReactNode) | undefined;
  /** 0793: this contact's custom fields (More details) under Overview; their own read and commands. */
  detailsSlot?: ((card: SchoolContactCard) => React.ReactNode) | undefined;
  /** Book, move and close trials (2026-12-15). Gets the read-only list to show when its own read is not allowed. */
  appointmentsSlot?: ((card: SchoolContactCard, fallback: React.ReactNode) => React.ReactNode) | undefined }>;
export function ContactCard({ language, card, initialTab = 'overview', tab: shownTab, onTab, onEditProfile, onDuplicate, onOpenPerson, headPhoto, ...slots }: { language: string; card: CardState; initialTab?: CardTab;
  /** Opens the Duplicate pop-up (David, 2026-12-11: mostly a sibling or family member; labelled "Duplicate"). */
  onDuplicate?: (() => void) | undefined;
  /** The contact's photo beside the name (David, 2026-12-11: "where is section for picture?"). */
  headPhoto?: React.ReactNode;
  /** When given, the page owns the tab (it is kept in the address); otherwise the card keeps it. */
  tab?: CardTab | undefined; onTab?: ((tab: CardTab) => void) | undefined;
  /** Opens the Edit profile pop-up; absent while the person's record cannot be edited or read yet. */
  onEditProfile?: (() => void) | undefined;
  /** Opens another contact's card (the students a parent or guardian looks after). */
  onOpenPerson?: ((personId: string) => void) | undefined } & CardSlots): React.ReactElement | null {
  const [ownTab, setOwnTab] = useState<CardTab>(initialTab);
  const tab = shownTab ?? ownTab;
  const setTab = (next: CardTab) => { setOwnTab(next); onTab?.(next); };
  const t: T = (key, vars) => cardText(language, key, vars);
  if (card.state === 'NONE') return null;
  if (card.state === 'LOADING') return <p className={styles.notice} role="status">{t('loading')}</p>;
  if (card.state === 'UNAVAILABLE') return <p className={styles.notice} role="status">{t('unavailable')}</p>;
  const c = card.card;
  const students = guardianOf(c);
  const allowed = (k: CardTab) => k === 'overview' || k === 'timeline' || (k === 'notes' ? Boolean(slots.notesSlot)
    : k === 'tasks' && slots.workTasksSlot ? true : (c[k] as { allowed: boolean }).allowed);
  return <article className={styles.card} aria-label={`${c.person.givenName} ${c.person.familyName}`} data-testid="contact-card">
    <header className={styles.personHead}>
      <span className={styles.headTools}>
        {headPhoto}
        <h2>{c.person.givenName} {c.person.familyName}</h2>
        {onEditProfile ? <button type="button" className={styles.editProfile} data-testid="contact-edit-profile" aria-haspopup="dialog" onClick={onEditProfile}>
          <span aria-hidden="true">✎</span>{t('editProfile')}</button> : null}
        {onDuplicate ? <button type="button" className={styles.editProfile} data-testid="contact-duplicate" aria-haspopup="dialog"
          aria-label={duplicateContactText(language, 'buttonLabel', { name: `${c.person.givenName} ${c.person.familyName}` })} onClick={onDuplicate}>
          <span aria-hidden="true">⧉</span>{duplicateContactText(language, 'button')}</button> : null}
      </span>
      <span className={styles.segment} data-segment={c.overview.segment}>{contactsText(language, `row${c.overview.segment}`)}</span>
      {students.length ? <p className={`${styles.meta} ${styles.guardianOf}`} data-testid="contact-guardian-of">{t('guardianOf')}{' '}
        {students.map((m, i) => <React.Fragment key={m.personId}>{i ? ', ' : ''}{onOpenPerson
          ? <button type="button" className={styles.linkButton} data-testid="contact-guardian-of-student" onClick={() => onOpenPerson(m.personId)}>{m.givenName} {m.familyName}</button>
          : <strong>{m.givenName} {m.familyName}</strong>}</React.Fragment>)}</p> : null}
    </header>
    <div className={styles.tabs} role="group" aria-label={t('tabsLabel')}>
      {CARD_GROUPS.map(g => { const k = g[0];
        return <button key={k} type="button" className={styles.tab} aria-pressed={cardGroup(tab)[0] === k} data-tab={k} data-allowed={g.some(allowed) ? 'true' : 'false'}
          onClick={() => setTab(k)}>{t(GROUP_LABEL[k] ?? k)}{k === 'messages' && c.messages.allowed ? <span className={styles.count}>{c.messages.direct + (c.messages.family ?? 0)}</span> : null}</button>; })}
    </div>
    <div className={styles.tabBody} data-testid={`contact-tab-${cardGroup(tab)[0]}`}>{cardGroup(tab).map((part, i) => i === 0 && part === 'overview'
      ? <Body key={part} language={language} c={c} tab={part} t={t} slots={slots} onOpenPerson={onOpenPerson}/>
      : <section key={part} className={styles.part} data-testid={`contact-part-${part}`} data-allowed={allowed(part) ? 'true' : 'false'}>
        {cardGroup(tab).length > 1 ? <h3 className={styles.partTitle}>{t(part)}</h3> : null}
        <Body language={language} c={c} tab={part} t={t} slots={slots} onOpenPerson={onOpenPerson}/></section>)}</div>
  </article>;
}

/**
 * Owner 2026-11-28: the student is the main contact. A parent or guardian's card names the students in their families,
 * from the family section the card already read (empty when the viewer's role does not include families).
 */
export function guardianOf(c: SchoolContactCard): readonly { personId: string; givenName: string; familyName: string }[] {
  if (!c.family.allowed) return [];
  const self = c.person.personId, seen = new Set<string>(), out: { personId: string; givenName: string; familyName: string }[] = [];
  for (const f of c.family.families) {
    if (!f.members.some(m => m.personId === self && m.role === 'GUARDIAN')) continue;
    for (const m of f.members) if (m.role === 'STUDENT' && m.personId !== self && !seen.has(m.personId)) { seen.add(m.personId); out.push(m); }
  }
  return out;
}

function Body({ language, c, tab, t, slots, onOpenPerson }: { language: string; c: SchoolContactCard; tab: CardTab; t: T; slots: CardSlots;
  onOpenPerson?: ((personId: string) => void) | undefined }): React.ReactElement {
  const slot = slots.membershipSlot, tools = slots.membershipTools, agreement = slots.agreementSlot;
  const denied = <p className={styles.meta} role="note">{t('notAllowed')}</p>;
  const none = <p className={styles.meta}>{t('none')}</p>;
  switch (tab) {
    case 'overview': {
      const o = c.overview, badge = endBadge(language, o.membershipEndsAt);
      return <><Fold id="overview-details" title={t('foldDetails')}><dl className={styles.facts2}>
        <div><dt>{t('plan')}</dt><dd>{rowPlanLabel({ planName: cardPlanName(c), planCode: null, programName: o.programName }) ?? (o.segment === 'STUDENT' ? tableText(language, 'planMissing') : t('noPlan'))}</dd></div>
        <div><dt>{t('ends')}</dt><dd>{badge ? <span className={styles.ends} data-tone={badge.tone}>{badge.text}</span> : '—'}</dd></div>
        <div><dt>{t('belt')}</dt><dd>{o.ranks.length ? o.ranks.map((r, i) => <span key={i} className={styles.rank}>
          <span className={styles.swatch} style={r.color ? { background: r.color } : undefined} aria-hidden="true"/>{r.curriculum}: {r.rank}</span>) : t('noBelt')}</dd></div>
        <div><dt>{t('added')}</dt><dd>{t('addedOn', { date: day(language, c.person.createdAt) })}{o.openLead ? ` · ${t('openLead')}` : ''}</dd></div>
      </dl></Fold>
      {slots.workSummarySlot?.(c) ?? null}
      {slots.tagsSlot?.(c) ?? null}
      {slots.detailsSlot?.(c) ?? null}</>;
    }
    case 'family': {
      if (!c.family.allowed) return denied;
      const tools = slots.familyTools?.(c) ?? null;
      if (!c.family.families.length) return <>{none}{tools}</>;
      const self = c.person.personId.toLowerCase();
      // Each other member opens their own card (as in the owner's Manus CRM), where they can be edited.
      return <>{c.family.families.map(f => <Fold key={f.familyId} id={`family-${f.familyId}`} title={f.name} count={f.members.length}>
        <ul className={styles.plain}>{f.members.map(m => <li key={m.personId} data-testid="card-family-member">
          {onOpenPerson && m.personId.toLowerCase() !== self
            ? <button type="button" className={styles.linkButton} data-testid="card-family-open" onClick={() => onOpenPerson(m.personId)}>{m.givenName} {m.familyName}</button>
            : <strong>{m.givenName} {m.familyName}</strong>} · {t(`role_${m.role}` as CardKey)}{m.billingContact ? ` · ${t('billingContact')}` : ''}</li>)}</ul>
        {slots.familySlot?.(f) ?? null}</Fold>)}{tools ? <Fold id="family-add" title={t('foldFamilyAdd')}>{tools}</Fold> : null}</>;
    }
    case 'appointments': {
      const list = !c.appointments.allowed ? denied : !c.appointments.items.length ? none
        : <Fold id="appointments" title={t('appointments')} count={c.appointments.items.length}><ul className={styles.plain}>{c.appointments.items.map((a, i) => <li key={i}>
          <strong>{when(language, a.startsAt)}</strong> · {codeLabel(language, a.type)} · {codeLabel(language, a.status)}</li>)}</ul></Fold>;
      return <>{slots.appointmentsSlot ? slots.appointmentsSlot(c, list) : list}</>;
    }
    case 'notes':
      return <>{slots.notesSlot?.(c) ?? denied}</>;
    case 'tasks': {
      // 0730: the contact's own tasks first (their own read decides access), then any lead follow-ups (0079) the card read.
      const own = slots.workTasksSlot?.(c);
      if (own) return <>{own}{c.tasks.allowed && c.tasks.items.length ? <Fold id="tasks" title={t('leadFollowUps')} count={c.tasks.items.length}><ul className={styles.plain}>{c.tasks.items.map((a, i) => <li key={i}>
        <strong>{a.title}</strong> · {t(`priority_${a.priority}` as CardKey)}{a.dueAt ? ` · ${t('due', { date: day(language, a.dueAt) })}` : ''}</li>)}</ul></Fold> : null}</>;
      if (!c.tasks.allowed) return denied;
      if (!c.tasks.items.length) return none;
      return <Fold id="tasks" title={t('tasks')} count={c.tasks.items.length}><ul className={styles.plain}>{c.tasks.items.map((a, i) => <li key={i}>
        <strong>{a.title}</strong> · {t(`priority_${a.priority}` as CardKey)}{a.dueAt ? ` · ${t('due', { date: day(language, a.dueAt) })}` : ''}</li>)}</ul></Fold>;
    }
    case 'membership': {
      // The agreement panel makes its own read, so a role that may send agreements sees it even without the membership section.
      const sign = agreement ? agreement() : null;
      if (!c.membership.allowed) return <>{denied}{sign ? <Fold id="membership-agreement" title={t('foldAgreement')}>{sign}</Fold> : null}</>;
      return <>{tools ? <Fold id="membership-start" title={t('foldStart')}>{tools(c.membership.items)}</Fold> : null}
        <Fold id="membership-list" title={t('foldMemberships')} count={c.membership.items.length}>{c.membership.items.length ? <ul className={styles.plain}>{c.membership.items.map(m => <li key={m.membershipId} data-testid="card-membership">
        <strong>{m.planName ?? m.planCode}</strong> · {codeLabel(language, m.state)}
        {m.startedAt ? ` · ${day(language, m.startedAt)}` : ''}{m.endsAt ? ` – ${day(language, m.endsAt)}` : ''}{slot ? slot(m) : null}</li>)}</ul> : none}</Fold>
        {sign ? <Fold id="membership-agreement" title={t('foldAgreement')}>{sign}</Fold> : null}</>;
    }
    case 'billing':
      if (!c.billing.allowed) return denied;
      return <>
        <p className={styles.value}><span>{t('openBalance')}:</span> <strong>{c.billing.open.length ? c.billing.open.map(o => formatMinor(language, o.currency, o.dueMinor)).join(' · ') : t('nothingOwed')}</strong></p>
        <Fold id="billing-invoices" title={t('foldInvoices')} count={c.billing.invoices.length}>{c.billing.invoices.length ? <ul className={styles.plain}>{c.billing.invoices.map((i, n) => <li key={n}>
          <strong>{day(language, i.createdAt)}</strong> · {codeLabel(language, i.status)} · {t('paidOf', { paid: formatMinor(language, i.currency, i.paidMinor), total: formatMinor(language, i.currency, i.totalMinor) })}
          {i.dueAt && i.status === 'ISSUED' ? ` · ${t('due', { date: day(language, i.dueAt) })}` : ''}</li>)}</ul> : none}</Fold>
      </>;
    case 'messages':
      // Each message section checks its own permission on the server, so the slot shows even when the counts are not allowed.
      return <>
        {c.messages.allowed ? <ul className={styles.plain}><li>{t('directMessages', { n: c.messages.direct })}</li>{c.messages.family === null ? null : <li>{t('familyMessages', { n: c.messages.family })}</li>}</ul> : denied}
        {slots.messagesSlot?.(c) ?? null}
      </>;
    case 'timeline':
      return <>
        <p className={styles.meta}>{t('timelineNote')}</p>
        <Fold id="timeline" title={t('foldEvents')} count={c.timeline.length}><ol className={styles.timeline}>{c.timeline.map((e, i) => <li key={i}><time dateTime={e.at}>{day(language, e.at)}</time>
          <span>{t(`kind_${e.kind}` as CardKey)}{e.kind === 'APPOINTMENT' || e.kind === 'ATTENDANCE' ? detail(language, e.detail) : ''}</span></li>)}</ol></Fold>
      </>;
  }
}
/** Appointment and attendance details are closed codes; payment and plan details are not shown in words here. */
function detail(language: string, value: string | null): string {
  if (!value) return '';
  return ` · ${value.split(' ').map(v => codeLabel(language, v)).join(' · ')}`;
}
