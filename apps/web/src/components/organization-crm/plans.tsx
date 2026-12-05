'use client';
import React, { useState } from 'react';
import type {
  MembershipPlanListing, MembershipPlanSetup, OrganizationCrm, OrganizationCrmCommand, OrganizationCrmMode, OrganizationCrmPlanItem,
  OrganizationMembershipPlanContentInput,
} from '@hon/contracts';
import { useLocale } from '../localization/provider';
import { MembershipPlanEditor } from '../membership-plans/editor';
import type { PlanRequest } from '../membership-plans/http';
import { optionSummary } from '../membership-plans/presentation';
import type { OrganizationCrmKey } from './copy';
import styles from '../school-calendar/school-calendar.module.css';

/**
 * Organization CRM membership plans (0747). The group writes a plan in the same editor School CRM uses; publishing sends it to
 * locations as a new plan version there. The program list is the group's own programs, so each location gets the plan on the
 * program the group sent it.
 */
type T = (key: OrganizationCrmKey, vars?: Record<string, string | number>) => string;

/** The plan as the shared editor reads a plan listing; ids are the group item's, never a location's. */
export function planListing(item: OrganizationCrmPlanItem, crm: OrganizationCrm): MembershipPlanListing {
  const c = item.content, first = c.paymentOptions[0]!;
  const freq = first.billingFrequency === 'QUARTERLY' ? 'MONTHLY' : first.billingFrequency;
  return { planId: item.itemId, planCode: c.planCode, version: item.contentVersion, displayName: c.displayName, description: c.description,
    programId: c.programItemId, availability: c.availability, currency: c.currency, priceMinor: first.priceMinor, billingFrequency: freq,
    termKind: first.termMonths === null ? 'OPEN_ENDED' : 'FIXED_MONTHS', termMonths: first.termMonths, publishedAt: '1970-01-01T00:00:00.000Z',
    programName: crm.items.find((i) => i.itemId === c.programItemId)?.name ?? null };
}
export function planSetup(item: OrganizationCrmPlanItem): MembershipPlanSetup {
  const c = item.content;
  return { planId: item.itemId, version: item.contentVersion, derived: false, classesPerWeek: c.classesPerWeek, features: c.features, paymentOptions: c.paymentOptions };
}
/** The editor's reviewed request body as group plan content (its programId is a group program item). */
export function planContentFromRequest(request: Pick<PlanRequest, 'body'>, planCode?: string): OrganizationMembershipPlanContentInput {
  const b = JSON.parse(request.body) as Record<string, unknown> & OrganizationMembershipPlanContentInput & { programId?: string | null };
  const out: OrganizationMembershipPlanContentInput = { planCode: planCode ?? b.planCode, displayName: b.displayName, availability: b.availability, currency: b.currency,
    paymentOptions: b.paymentOptions, programItemId: b.programId ?? null };
  if (b.description !== undefined) out.description = b.description;
  if (b.classesPerWeek !== undefined) out.classesPerWeek = b.classesPerWeek;
  if (b.features !== undefined) out.features = b.features;
  return out;
}

export function PlanSummary({ item, crm }: { item: OrganizationCrmPlanItem; crm: OrganizationCrm }): React.ReactElement {
  const { money } = useLocale();
  const c = item.content, program = crm.items.find((i) => i.itemId === c.programItemId)?.name;
  return <>
    {program || c.classesPerWeek ? <p className={styles.meta}>{[program, c.classesPerWeek ? `${c.classesPerWeek}×/week` : null].filter(Boolean).join(' · ')}</p> : null}
    <ul className={styles.meta} data-testid="organization-plan-options">{c.paymentOptions.map((o) => <li key={o.optionNo}>{o.label}: {optionSummary(o, c.currency, money)}</li>)}</ul>
  </>;
}

/** Add or edit one group plan. A new plan also chooses Locked or Starting point and its locations. */
export function PlanEditorPanel({ t, crm, item, busy, onCommand, onDone }: {
  t: T; crm: OrganizationCrm; item: OrganizationCrmPlanItem | null; busy: boolean;
  onCommand?: ((input: OrganizationCrmCommand, label: string) => Promise<boolean>) | undefined; onDone: () => void;
}): React.ReactElement {
  const [mode, setMode] = useState<OrganizationCrmMode>('STARTING_POINT');
  const [later, setLater] = useState(true);
  const [schoolIds, setSchoolIds] = useState<readonly string[]>(crm.locations.map((l) => l.schoolId));
  const programs = crm.items.filter((i) => i.kind === 'PROGRAM' && i.status === 'ACTIVE').map((i) => ({ programId: i.itemId, name: i.name }));
  const scope = { organizationId: crm.organizationId, schoolId: crm.locations[0]?.schoolId ?? crm.organizationId };
  const publish = (request: PlanRequest) => {
    const content = planContentFromRequest(request, item?.content.planCode);
    const input: OrganizationCrmCommand = item
      ? { operation: 'UPDATE', itemId: item.itemId, expectedRevision: item.revision, content }
      : { operation: 'CREATE', kind: 'MEMBERSHIP_PLAN', mode, sendToNewLocations: later, content,
        schoolIds: schoolIds.length === crm.locations.length ? 'ALL' : [...schoolIds] };
    void onCommand?.(input, content.displayName).then((ok) => { if (ok) onDone(); });
  };
  return <div data-testid="organization-plan-editor">
    {item ? null : <div className={styles.settingsForm}>
      <fieldset className={styles.field} data-wide="true"><legend>{t('mode')}</legend>
        {(['STARTING_POINT', 'LOCKED'] as const).map((m) => <label key={m}><input type="radio" name="plan-mode" value={m} checked={mode === m} disabled={busy} onChange={() => setMode(m)}/>
          {' '}<strong>{t(m === 'LOCKED' ? 'locked' : 'starting')}</strong> <span className={styles.meta}>{t(m === 'LOCKED' ? 'planLockedHelp' : 'planStartingHelp')}</span></label>)}
      </fieldset>
      <fieldset className={styles.field} data-wide="true"><legend>{t('sendTo')}</legend>
        {crm.locations.map((l) => <label key={l.schoolId}><input type="checkbox" checked={schoolIds.includes(l.schoolId)} disabled={busy}
          onChange={() => setSchoolIds((s) => s.includes(l.schoolId) ? s.filter((x) => x !== l.schoolId) : [...s, l.schoolId])}/> {l.name}</label>)}
        <label><input type="checkbox" name="planSendToNewLocations" checked={later} disabled={busy} onChange={(e) => setLater(e.target.checked)}/> {t('newLocations')}</label>
      </fieldset>
      <p className={styles.meta}>{t('planProgramNote')}</p>
    </div>}
    <MembershipPlanEditor scope={scope} selected={item ? planListing(item, crm) : null} setup={item ? planSetup(item) : null} programs={programs}
      disabled={busy || (!item && !schoolIds.length)} onPublish={publish} onCancel={onDone} publishNote={t('planPublishNote')}/>
  </div>;
}
