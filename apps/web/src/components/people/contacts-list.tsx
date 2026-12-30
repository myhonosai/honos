import React, { useEffect, useId, useRef, useState } from 'react';
import { SCHOOL_CONTACT_ENDS_WITHIN, SCHOOL_CONTACT_MEMBERSHIP_FILTERS, SCHOOL_CONTACT_SEGMENTS, SCHOOL_CONTACT_SORTS, SCHOOL_CONTACT_TYPES, type SchoolContactOptions,
  type SchoolContactField, type SchoolContactSort } from '@hon/contracts';
import { CONTACT_QUERY_MAX, NO_BELT, NO_CONTACT_FILTERS, contactFiltersOk, type ContactFilters } from './contacts-http';
import { contactsText, type ContactsKey } from './contacts-copy';
import type { ListState } from './model';
import { ContactsTable, type ContactTags } from './contacts-table';
import { ContactsExport, type ContactExport } from './contacts-export-panel';
import styles from './people.module.css';
import own from './contacts-list.module.css';

type PeopleT = (key: 'searchLabel' | 'searchButton' | 'listLoading' | 'listDenied' | 'listUnavailable' | 'listRetry' | 'noEmail' | 'noPhone') => string;
export type ContactsListProps = Readonly<{
  language: string; list: ListState; filters: ContactFilters; options: SchoolContactOptions | null; selectedId: string | null; pt: PeopleT;
  /** 0804: the school's active custom fields, for the custom field filter (none: the filter is not shown). */
  fields?: readonly SchoolContactField[] | undefined;
  onOpen?: ((personId: string) => void) | undefined; onFilters?: ((filters: ContactFilters) => void) | undefined; onMore?: (() => void) | undefined;
  /** Tags on the table and the select-many tag actions (0416); without it the table shows no tags column. */
  tags?: ContactTags | undefined; onTagsChanged?: (() => void) | undefined;
  /** Manus gap 3 (owner 2026-12-15): Export the whole filtered list as CSV with a column picker. */
  exporter?: ContactExport | undefined;
}>;
const SOON_DAYS = 30;
const DAY = 86_400_000;

/** How many filters in the panel are set (search, segment and sort are shown on their own; a range counts once). */
export function activeFilterCount(f: ContactFilters): number {
  return [f.rankId, f.programId, f.planId, f.endsWithinDays || f.endsFrom || f.endsTo, f.membership, f.ageMin || f.ageMax, f.tag, f.contactType, f.fieldId].filter(Boolean).length;
}
/** C4: age groups for a martial arts school, as [min, max] ('' = open). */
export const CONTACT_AGE_BANDS: readonly (readonly [string, string])[] = [['3', '5'], ['6', '8'], ['9', '12'], ['13', '17'], ['18', '']];
const bandKey = (min: string, max: string) => `${min}-${max}`;
const CLEAR_PANEL: Partial<ContactFilters> = { rankId: NO_CONTACT_FILTERS.rankId, programId: '', planId: '', endsWithinDays: '', membership: '', endsFrom: '', endsTo: '',
  ageMin: '', ageMax: '', tag: '', contactType: '', fieldId: '', fieldValue: '' };

/** The end-date badge for a row: soon (within 30 days), later, or already ended. */
export function endBadge(language: string, endsAt: string | null, now = Date.now()): Readonly<{ tone: 'soon' | 'later' | 'ended'; text: string }> | null {
  if (!endsAt) return null;
  const at = Date.parse(endsAt);
  if (!Number.isFinite(at)) return null;
  const date = new Intl.DateTimeFormat(language, { dateStyle: 'medium' }).format(new Date(at));
  if (at <= now) return { tone: 'ended', text: contactsText(language, 'ended', { date }) };
  return at - now <= SOON_DAYS * DAY ? { tone: 'soon', text: contactsText(language, 'endsSoon', { date }) } : { tone: 'later', text: contactsText(language, 'ends', { date }) };
}

/** The contacts card body: search, segment chips with counts, student filters, rows with plan, belt and end date, and paging. */
/** How long typing pauses before the list searches. */
export const SEARCH_PAUSE_MS = 350;

export function ContactsList(props: ContactsListProps): React.ReactElement {
  const { language, list, filters, options, selectedId, pt, onOpen, onFilters, onMore } = props;
  const t = (key: ContactsKey, vars?: Readonly<Record<string, string | number>>) => contactsText(language, key, vars);
  const base = useId();
  const counts = list.state === 'READY' ? list.counts : null;
  const [bad, setBad] = useState(false);
  // Only a set the server accepts is sent; an impossible range keeps the last good list and says so.
  const set = (patch: Partial<ContactFilters>) => {
    const next = { ...filters, ...patch };
    if (!contactFiltersOk(next)) { setBad(true); return; }
    setBad(false); onFilters?.(next);
  };
  const active = activeFilterCount(filters);
  const [showFilters, setShowFilters] = useState(active > 0);
  const field = props.fields?.find(f => f.fieldId === filters.fieldId) ?? null;
  const busy = list.state === 'LOADING';
  const band = filters.ageMin || filters.ageMax ? bandKey(filters.ageMin, filters.ageMax) : '';
  const [customAge, setCustomAge] = useState(false);
  const ageValue = customAge || (band && !CONTACT_AGE_BANDS.some(([a, b]) => bandKey(a, b) === band)) ? 'CUSTOM' : band;
  const [rangeEnds, setRangeEnds] = useState(false);
  // Search as the desk types (UX review 2026-12-26); Enter still searches at once.
  const typing = useRef<ReturnType<typeof setTimeout> | undefined>(undefined), latest = useRef(filters);
  latest.current = filters;
  useEffect(() => () => clearTimeout(typing.current), []);
  // The pause ends against the filters as they are then, so a chip pressed meanwhile is kept.
  const typed = (query: string) => { clearTimeout(typing.current); typing.current = setTimeout(() => { if (query !== latest.current.query) onFilters?.({ ...latest.current, query }); }, SEARCH_PAUSE_MS); };
  const endsValue = rangeEnds || filters.endsFrom || filters.endsTo ? 'RANGE' : filters.endsWithinDays;
  return <>
    <form className={styles.search} role="search" onSubmit={e => { e.preventDefault(); clearTimeout(typing.current); set({ query: String(new FormData(e.currentTarget).get('query') ?? '') }); }}>
      <label htmlFor={`${base}-q`}>{pt('searchLabel')}</label>
      <div className={styles.searchRow}>
        <input id={`${base}-q`} name="query" type="search" maxLength={CONTACT_QUERY_MAX} autoComplete="off" defaultValue={filters.query} onChange={e => typed(e.currentTarget.value)}/>
        <button type="submit" className={styles.secondary} disabled={busy}>{pt('searchButton')}</button>
      </div>
    </form>
    <div className={own.sortRow}>
      <label htmlFor={`${base}-sort`}>{t('sortLabel')}</label>
      <select id={`${base}-sort`} value={filters.sort} disabled={busy} data-testid="contact-sort"
        onChange={e => set({ sort: e.currentTarget.value as SchoolContactSort })}>
        {SCHOOL_CONTACT_SORTS.map(s => <option key={s} value={s}>{t(`sort${s}`)}</option>)}
      </select>
    </div>
    <div className={styles.segments} role="group" aria-label={t('segmentsLabel')} data-testid="contact-segments">
      {SCHOOL_CONTACT_SEGMENTS.map(segment => <button key={segment} type="button" className={styles.chip} aria-pressed={filters.segment === segment}
        data-segment={segment} disabled={busy} onClick={() => set({ segment })}>
        {t(segment)}{counts ? <span className={styles.count}>{counts[segment]}</span> : null}
      </button>)}
    </div>
    {/* Owner 2026-12-30: the filter bar folds (replaces C5's always open); closed until a filter is set, the count stays on the button. */}
    <section className={`${styles.filters} ${own.bar}`} aria-labelledby={`${base}-filters`} data-testid="contact-filters">
      <h3 className={styles.foldHead}>
        <button type="button" id={`${base}-filters`} className={`${styles.foldButton} ${own.barTitle}`} aria-expanded={showFilters} aria-controls={`${base}-filters-body`}
          data-testid="contact-filters-toggle" onClick={() => setShowFilters(was => !was)}>
          <span>{active ? t('filtersOn', { n: active }) : t('filters')}</span><span className={styles.foldIcon} aria-hidden="true">{showFilters ? '−' : '+'}</span>
        </button>
      </h3>
      <div id={`${base}-filters-body`} className={own.barBody} data-testid="contact-filters-body" hidden={!showFilters}>
      <div className={own.barGrid}>
        <Select id={`${base}-rank`} label={t('belt')} value={filters.rankId} any={t('any')} disabled={busy} onChange={rankId => set({ rankId })}
          choices={[[NO_BELT, t('noBelt')], ...(options?.ranks ?? []).map(r => [r.rankId, `${r.curriculum}: ${r.rank}`] as const)]}/>
        <Select id={`${base}-type`} label={t('contactType')} value={filters.contactType} any={t('any')} disabled={busy}
          onChange={v => set({ contactType: v as ContactFilters['contactType'] })} choices={SCHOOL_CONTACT_TYPES.map(v => [v, t(`type${v}`)])}/>
        <Select id={`${base}-membership`} label={t('membership')} value={filters.membership} any={t('any')} disabled={busy}
          onChange={m => set({ membership: m as ContactFilters['membership'] })} choices={SCHOOL_CONTACT_MEMBERSHIP_FILTERS.map(m => [m, t(`mem${m}`)])}/>
        <Select id={`${base}-program`} label={t('program')} value={filters.programId} any={t('any')} disabled={busy} onChange={programId => set({ programId })}
          choices={(options?.programs ?? []).map(p => [p.programId, p.name])}/>
        <Select id={`${base}-plan`} label={t('plan')} value={filters.planId} any={t('any')} disabled={busy} onChange={planId => set({ planId })}
          choices={(options?.plans ?? []).map(p => [p.planId, p.name])}/>
        <Select id={`${base}-ends`} label={t('endsWithin')} value={endsValue} any={t('any')} disabled={busy}
          onChange={v => { setRangeEnds(v === 'RANGE'); if (v !== 'RANGE') set({ endsWithinDays: v as ContactFilters['endsWithinDays'], endsFrom: '', endsTo: '' }); else if (filters.endsWithinDays) set({ endsWithinDays: '' }); }}
          choices={[...SCHOOL_CONTACT_ENDS_WITHIN.map(n => [String(n), t('days', { n })] as const), ['RANGE', t('endsBetween')]]}/>
        <Select id={`${base}-age`} label={t('age')} value={ageValue} any={t('any')} disabled={busy}
          onChange={v => { setCustomAge(v === 'CUSTOM'); if (v === '') set({ ageMin: '', ageMax: '' });
            else if (v !== 'CUSTOM') { const [min = '', max = ''] = v.split('-'); set({ ageMin: min, ageMax: max }); } }}
          choices={[...CONTACT_AGE_BANDS.map(([a, b]) => [bandKey(a, b), b ? t('ageBand', { min: a, max: b }) : t('ageAdults')] as const), ['CUSTOM', t('ageCustom')]]}/>
        {(options?.tags?.length || filters.tag) ? <Select id={`${base}-tag`} label={t('tag')} value={filters.tag} any={t('any')} disabled={busy} onChange={tag => set({ tag })}
          choices={(options?.tags ?? []).map(tag => [tag, tag])}/> : null}
        {(props.fields?.length || filters.fieldId) ? <Select id={`${base}-field`} label={t('customField')} value={filters.fieldId} any={t('any')} disabled={busy}
          onChange={fieldId => set({ fieldId, fieldValue: '' })} choices={(props.fields ?? []).map(f => [f.fieldId, f.label])}/> : null}
        {field ? (field.kind === 'CHOICE' || field.kind === 'YES_NO'
          ? <Select id={`${base}-field-value`} label={t('fieldValue')} value={filters.fieldValue} any={t('fieldAnyValue')} disabled={busy}
            onChange={fieldValue => set({ fieldValue })}
            choices={field.kind === 'CHOICE' ? field.choices.map(c => [c, c]) : [['YES', t('fieldYes')], ['NO', t('fieldNo')]]}/>
          : <FieldValue key={field.fieldId} id={`${base}-field-value`} label={t('fieldValue')} kind={field.kind} value={filters.fieldValue} placeholder={t('fieldAnyValue')}
            disabled={busy} onCommit={fieldValue => set({ fieldValue })}/>) : null}
      </div>
      {endsValue === 'RANGE' ? <div className={styles.filterGrid} data-testid="contact-ends-range">
        <DateField id={`${base}-ends-from`} label={t('endsFrom')} value={filters.endsFrom} disabled={busy} onChange={endsFrom => set({ endsFrom })}/>
        <DateField id={`${base}-ends-to`} label={t('endsTo')} value={filters.endsTo} disabled={busy} onChange={endsTo => set({ endsTo })}/>
      </div> : null}
      {ageValue === 'CUSTOM' ? <div className={styles.filterGrid} data-testid="contact-age-range">
        <AgeField id={`${base}-age-min`} label={t('ageFrom')} value={filters.ageMin} disabled={busy} onCommit={ageMin => set({ ageMin })}/>
        <AgeField id={`${base}-age-max`} label={t('ageTo')} value={filters.ageMax} disabled={busy} onCommit={ageMax => set({ ageMax })}/>
      </div> : null}
      {bad ? <p className={own.bad} role="alert">{t('badRange')}</p> : null}
      {active ? <button type="button" className={styles.secondary} disabled={busy}
        onClick={() => { setBad(false); setCustomAge(false); setRangeEnds(false); set(CLEAR_PANEL); }}>{t('clear')}</button> : null}
      <p className={styles.meta}>{t('filterHelp')}</p>
      </div>
    </section>
    <Rows {...props} t={t}/>
  </>;
}

function Select({ id, label, value, any, choices, disabled, onChange }: { id: string; label: string; value: string; any: string; disabled: boolean;
  choices: readonly (readonly [string, string])[]; onChange: (value: string) => void }) {
  return <div className={styles.filterField}>
    <label htmlFor={id}>{label}</label>
    <select id={id} value={value} disabled={disabled || (!choices.length && !value)} onChange={e => onChange(e.currentTarget.value)}>
      <option value="">{any}</option>
      {choices.map(([v, text]) => <option key={v} value={v}>{text}</option>)}
    </select>
  </div>;
}

/** 0804: a TEXT, NUMBER or DATE custom field value, applied when the box is left or Enter is pressed. Empty = any value. */
function FieldValue({ id, label, kind, value, placeholder, disabled, onCommit }: { id: string; label: string; kind: SchoolContactField['kind']; value: string;
  placeholder: string; disabled: boolean; onCommit: (value: string) => void }) {
  const commit = (v: string) => { if (v.trim() !== value) onCommit(v.trim()); };
  return <div className={styles.filterField}>
    <label htmlFor={id}>{label}</label>
    <input id={id} type={kind === 'DATE' ? 'date' : kind === 'NUMBER' ? 'number' : 'text'} defaultValue={value} placeholder={placeholder} maxLength={200}
      disabled={disabled} autoComplete="off" onBlur={e => commit(e.currentTarget.value)}
      onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); commit(e.currentTarget.value); } }}/>
  </div>;
}

function DateField({ id, label, value, disabled, onChange }: { id: string; label: string; value: string; disabled: boolean; onChange: (value: string) => void }) {
  return <div className={styles.filterField}>
    <label htmlFor={id}>{label}</label>
    <input id={id} className={own.input} type="date" value={value} disabled={disabled} onChange={e => onChange(e.currentTarget.value)}/>
  </div>;
}

/** A whole age 0-120, sent when the field is left or Enter is pressed (not on every key). */
function AgeField({ id, label, value, disabled, onCommit }: { id: string; label: string; value: string; disabled: boolean; onCommit: (value: string) => void }) {
  const commit = (raw: string) => { const v = raw.trim(); if (v !== value) onCommit(v); };
  return <div className={styles.filterField}>
    <label htmlFor={id}>{label}</label>
    <input id={id} key={value} className={own.input} type="number" inputMode="numeric" min={0} max={120} step={1} defaultValue={value} disabled={disabled}
      onBlur={e => commit(e.currentTarget.value)} onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); commit(e.currentTarget.value); } }}/>
  </div>;
}

function Rows({ language, list, filters, selectedId, pt, onOpen, onMore, onFilters, tags, onTagsChanged, exporter, t }: ContactsListProps & { t: (key: ContactsKey, vars?: Readonly<Record<string, string | number>>) => string }) {
  if (list.state === 'LOADING') return <ul className={own.skeleton} role="status" aria-busy="true" aria-label={pt('listLoading')}>{[0, 1, 2, 3, 4].map(n => <li key={n}><i /><i /></li>)}</ul>;
  if (list.state === 'DENIED') return <p className={styles.meta} role="status">{pt('listDenied')}</p>;
  if (list.state === 'UNAVAILABLE') return <p className={styles.meta} role="alert">{pt('listUnavailable')}{onFilters
    ? <> <button type="button" className={styles.secondary} onClick={() => onFilters(filters)}>{pt('listRetry')}</button></> : null}</p>;
  if (!list.rows.length) return <p className={styles.meta} data-testid="people-list-empty">{t('none')}</p>;
  const total = list.counts[filters.segment];
  return <>
    {exporter ? <div className={own.exportRow}><ContactsExport language={language} filters={list.filters} total={total} exporter={exporter}/></div> : null}
    {exporter ? <p className={styles.meta}><a href="/staff/people/duplicates" data-testid="contacts-find-duplicates">{t('findDuplicates')}</a></p> : null}
    <ContactsTable language={language} rows={list.rows} selectedId={selectedId} noEmail={pt('noEmail')} noPhone={pt('noPhone')} onOpen={onOpen}
      tags={tags} onTagsChanged={onTagsChanged}/>
    <p className={styles.meta} role="status">{t('shown', { shown: list.rows.length, total })}</p>
    {list.nextCursor ? <div className={styles.actions}>
      {list.more === 'FAILED' ? <p className={styles.meta} role="status">{t('moreFailed')}</p> : null}
      <button type="button" className={styles.secondary} disabled={list.more === 'LOADING'} onClick={onMore}>
        {list.more === 'LOADING' ? t('loadingMore') : list.more === 'FAILED' ? t('tryMore') : t('showMore')}
      </button>
    </div> : null}
  </>;
}
