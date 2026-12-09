import React from 'react';
import type { AssistantConnection, AssistantConnectionsPage, AssistantLocation, CreateAssistantSecretLinkResult } from '@hon/contracts';
import { assistantCopy, type AssistantCopy, type AssistantOutcomeKind } from './copy';
import styles from '../membership-changes/membership-changes.module.css';

export type AssistantReadState = { state: 'LOADING' | 'DENIED' | 'UNAVAILABLE' } | { state: 'READY'; read: AssistantConnectionsPage };
export type AssistantOutcome = null | Readonly<{ kind: AssistantOutcomeKind }>;
export type AssistantSettingsViewProps = Readonly<{
  language: string; waiting: boolean; concealed: boolean; hasSchool: boolean; read: AssistantReadState; outcome: AssistantOutcome;
  locked: boolean; canRetry: boolean;
  /** The answer to "Make a secret address", held in memory only until Done. */
  secret: CreateAssistantSecretLinkResult | null;
  /** Which text was just copied (the connector or secret address), for the Copied label. */
  copied: 'CONNECTOR' | 'SECRET' | null;
  confirming: string | null; editing: string | null;
  onCopy?: ((what: 'CONNECTOR' | 'SECRET', text: string) => void) | undefined;
  onCreate?: ((label: string, schoolIds: string[], allowTasks: boolean) => void) | undefined; onDismissSecret?: (() => void) | undefined;
  onAskDisconnect?: ((connectionId: string) => void) | undefined; onConfirmDisconnect?: (() => void) | undefined; onCancelDisconnect?: (() => void) | undefined;
  onEditLocations?: ((connectionId: string | null) => void) | undefined; onSaveLocations?: ((connectionId: string, schoolIds: string[]) => void) | undefined;
  onRefresh?: (() => void) | undefined; onTryAgain?: (() => void) | undefined;
}>;

const instant = (language: string, value: string) => { try { return new Date(value).toLocaleString(language, { dateStyle: 'medium', timeStyle: 'short' }); } catch { return value; } };
const CALM: readonly AssistantOutcomeKind[] = ['SENDING', 'CREATED', 'DISCONNECTED', 'SAVED'];
/** Tool names as the owner reads them in Recent activity. */
const TOOL_NAMES: Record<string, string> = { list_locations: 'Locations', school_overview: 'School overview', search_contacts: 'Contacts', list_memberships: 'Memberships',
  list_membership_plans: 'Membership plans', list_classes: 'Classes', list_attendance: 'Attendance', members_not_seen: 'Members not seen', list_invoices: 'Invoices', list_tasks: 'Tasks' };
const toolName = (tool: string) => TOOL_NAMES[tool] ?? tool;
const ticked = (form: HTMLFormElement) => new FormData(form).getAll('schoolId').map(String);

function LocationBoxes({ name, locations, checked, disabled }: { name: string; locations: readonly AssistantLocation[]; checked: (id: string) => boolean; disabled: boolean }) {
  return <>{locations.map(l => <label key={l.schoolId} style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
    <input type="checkbox" name="schoolId" value={l.schoolId} defaultChecked={checked(l.schoolId)} disabled={disabled} data-assistant-location={`${name}:${l.schoolId}`} />
    <span>{l.name}</span></label>)}</>;
}

function Connection({ c, p, copy, page }: { c: AssistantConnection; p: AssistantSettingsViewProps; copy: AssistantCopy; page: AssistantConnectionsPage }) {
  const names = new Map(c.locations.map(l => [l.schoolId, l.name]));
  const live = c.status !== 'DISCONNECTED';
  return <article className={styles.form} aria-label={c.label} data-assistant-connection={c.connectionId} data-status={c.status}>
    <h3>{c.label}</h3>
    <p className={styles.meta}>
      {c.method === 'OAUTH' ? copy.viaSignIn : copy.viaSecret}{c.clientHost ? ` · ${c.clientHost}` : ''} · {c.allowTasks ? copy.canChangeTasks : copy.readOnly}
    </p>
    <p className={styles.meta}>{c.locations.map(l => l.name).join(', ')}</p>
    <p className={styles.meta}>
      {copy.connected(instant(p.language, c.createdAt))} · {c.lastUsedAt ? copy.lastUsed(instant(p.language, c.lastUsedAt)) : copy.neverUsed}
      {live ? ` · ${copy.callsToday(c.callsToday, page.limits.perDay)}` : ''}
    </p>
    {c.status === 'PENDING' ? <p className={styles.meta} data-testid="assistant-pending">{copy.statusPending}</p> : null}
    {c.status === 'DISCONNECTED' && c.disconnectedAt ? <p className={styles.meta} data-testid="assistant-disconnected">
      {copy.statusDisconnected(instant(p.language, c.disconnectedAt))}{c.disconnectReason ? ` (${copy.reasons[c.disconnectReason]})` : ''}</p> : null}
    <details data-testid="assistant-activity">
      <summary>{copy.activityTitle} ({c.recentActivity.length})</summary>
      {c.recentActivity.length === 0 ? <p className={styles.meta}>{copy.noActivity}</p>
        : <ul>{c.recentActivity.map((a, i) => <li key={`${a.at}-${i}`} data-outcome={a.outcome}>
          {instant(p.language, a.at)} · {toolName(a.tool)}{a.schoolId && names.get(a.schoolId) ? ` · ${names.get(a.schoolId)}` : ''} · {copy.outcomeLabels[a.outcome]}
          {a.detail ? ` (${a.detail})` : ''}</li>)}</ul>}
    </details>
    {live ? p.confirming === c.connectionId
      ? <div className={`${styles.notice} ${styles.warn}`} role="alertdialog" aria-labelledby={`assistant-confirm-${c.connectionId}`} data-testid="assistant-confirm">
        <p id={`assistant-confirm-${c.connectionId}`}><strong>{copy.confirmTitle}</strong></p>
        <p>{copy.confirmLead}</p>
        <div className={styles.row}>
          <button type="button" className={styles.primary} disabled={p.locked} onClick={p.onConfirmDisconnect} data-assistant-action="confirm-disconnect" autoFocus>{copy.confirmYes}</button>
          <button type="button" className={styles.secondary} disabled={p.locked} onClick={p.onCancelDisconnect}>{copy.confirmNo}</button>
        </div>
      </div>
      : p.editing === c.connectionId && c.method === 'SECRET_LINK'
        ? <form onSubmit={e => { e.preventDefault(); p.onSaveLocations?.(c.connectionId, ticked(e.currentTarget)); }} data-testid="assistant-edit-locations">
          <fieldset disabled={p.locked} style={{ border: 0, padding: 0, margin: 0 }}><legend>{copy.locationsLabel}</legend>
            <LocationBoxes name={c.connectionId} locations={page.ownerLocations} checked={id => names.has(id)} disabled={p.locked} /></fieldset>
          <div className={styles.row}>
            <button type="submit" className={styles.primary} disabled={p.locked} data-assistant-action="save-locations">{copy.saveLocations}</button>
            <button type="button" className={styles.secondary} disabled={p.locked} onClick={() => p.onEditLocations?.(null)}>{copy.confirmNo}</button>
          </div>
        </form>
        : <div className={styles.row}>
          {c.method === 'SECRET_LINK' && page.ownerLocations.length > 1 ? <button type="button" className={styles.secondary} disabled={p.locked}
            onClick={() => p.onEditLocations?.(c.connectionId)} data-assistant-action="edit-locations">{copy.changeLocations}</button> : null}
          <button type="button" className={styles.secondary} disabled={p.locked} onClick={() => p.onAskDisconnect?.(c.connectionId)} data-assistant-action="disconnect">{copy.disconnect}</button>
        </div>
      : null}
  </article>;
}

/** Settings > AI assistants (0768): pure, every state comes from props. Disconnect always asks once before it sends. */
export function AssistantSettingsView(p: AssistantSettingsViewProps): React.ReactElement {
  const c = assistantCopy(p.language), read = p.read;
  const page = read.state === 'READY' ? read.read : null;
  const live = page?.connections.filter(x => x.status !== 'DISCONNECTED') ?? [];
  const gone = page?.connections.filter(x => x.status === 'DISCONNECTED') ?? [];
  const single = page?.ownerLocations.length === 1;
  return <section className={styles.page} aria-labelledby="school-assistants-title" data-assistants={page ? (page.enabled ? 'enabled' : 'off') : read.state}>
    <header className={styles.head}><div>
      <h1 id="school-assistants-title">{c.pageTitle}</h1>
      <p className={styles.intro}>{c.pageIntro}</p>
    </div></header>
    {p.concealed ? <p className={styles.notice} role="status">{c.hidden}</p>
      : p.waiting ? <p className={styles.notice} role="status">{c.checking}</p>
      : !p.hasSchool ? <p className={styles.notice} role="status">{c.chooseSchool}</p>
      : <>
        {p.outcome ? <div className={`${styles.notice} ${CALM.includes(p.outcome.kind) ? '' : styles.warn}`} role="status" data-testid="assistant-outcome" data-outcome={p.outcome.kind}>
          <p>{c.outcomes[p.outcome.kind]}</p>
          {p.canRetry ? <button type="button" className={styles.primary} onClick={p.onTryAgain}>{c.tryAgain}</button> : null}
        </div> : null}
        {read.state === 'LOADING' ? <p className={styles.meta} role="status">{c.reading}</p>
          : read.state === 'DENIED' ? <p className={styles.meta} role="status" data-testid="assistant-denied">{c.denied}</p>
          : !page ? <div className={styles.row}><p className={styles.meta} role="status">{c.unavailable}</p>
            <button type="button" className={styles.secondary} disabled={p.locked} onClick={p.onRefresh}>{c.refresh}</button></div>
          : <>
            <article className={styles.form} aria-label={c.whatTitle}>
              <h2>{c.whatTitle}</h2>
              <ul>{c.whatLines.map(line => <li key={line}>{line}</li>)}</ul>
              <p className={styles.meta}>{c.limits(page.limits.perMinute, page.limits.perDay)}</p>
            </article>
            {!page.enabled || !page.connectorUrl ? <p className={styles.notice} role="status" data-testid="assistant-not-enabled">{c.notEnabled}</p> : <>
              <article className={styles.form} aria-label={c.claudeTitle} data-testid="assistant-connector">
                <h2>{c.claudeTitle} / {c.chatgptTitle}</h2>
                <h3>{c.claudeTitle}</h3><ol>{c.claudeSteps.map(s => <li key={s}>{s}</li>)}</ol>
                <h3>{c.chatgptTitle}</h3><ol>{c.chatgptSteps.map(s => <li key={s}>{s}</li>)}</ol>
                <label htmlFor="assistant-connector-url">{c.connectorLabel}</label>
                <div className={styles.row}>
                  <input id="assistant-connector-url" readOnly value={page.connectorUrl} onFocus={e => e.currentTarget.select()} style={{ flex: 1, minWidth: 0 }} />
                  <button type="button" className={styles.secondary} onClick={() => p.onCopy?.('CONNECTOR', page.connectorUrl!)} data-assistant-action="copy-connector">
                    {p.copied === 'CONNECTOR' ? c.copied : c.copy}</button>
                </div>
              </article>
              <article className={styles.form} aria-label={c.otherTitle} data-testid="assistant-secret-form">
                <h2>{c.otherTitle}</h2>
                <p className={styles.meta}>{c.otherLead}</p>
                <p className={styles.meta} data-testid="assistant-secret-prefer">{c.otherPrefer}</p>
                {p.secret ? <div className={`${styles.notice} ${styles.warn}`} data-testid="assistant-secret">
                  <p><strong>{c.secretTitle}</strong></p>
                  {p.secret.secretUrl ? <>
                    <p>{c.secretWarn}</p>
                    <div className={styles.row}>
                      <input readOnly value={p.secret.secretUrl} aria-label={c.secretTitle} onFocus={e => e.currentTarget.select()} style={{ flex: 1, minWidth: 0 }} />
                      <button type="button" className={styles.secondary} onClick={() => p.onCopy?.('SECRET', p.secret!.secretUrl!)} data-assistant-action="copy-secret">
                        {p.copied === 'SECRET' ? c.copied : c.copy}</button>
                    </div></> : <p>{c.secretGone}</p>}
                  <button type="button" className={styles.primary} onClick={p.onDismissSecret} data-assistant-action="dismiss-secret">{c.done}</button>
                </div>
                : <form onSubmit={e => { e.preventDefault(); const f = e.currentTarget;
                    p.onCreate?.(String(new FormData(f).get('label') ?? '').trim(), single ? page.ownerLocations.map(l => l.schoolId) : ticked(f),
                      new FormData(f).get('allowTasks') === 'yes'); }}>
                  <fieldset disabled={p.locked} style={{ border: 0, padding: 0, margin: 0, display: 'grid', gap: 8 }}>
                    <label htmlFor="assistant-label">{c.nameLabel}</label>
                    <input id="assistant-label" name="label" defaultValue={c.nameDefault} required maxLength={100} />
                    {single ? null : <><span>{c.locationsLabel}</span>
                      <LocationBoxes name="new" locations={page.ownerLocations} checked={() => true} disabled={p.locked} /></>}
                    <label style={{ display: 'flex', gap: 8, alignItems: 'flex-start' }}>
                      <input type="checkbox" name="allowTasks" value="yes" data-assistant-tasks="" />
                      <span>{c.tasksChoice}</span></label>
                  </fieldset>
                  <div className={styles.row}><button type="submit" className={styles.primary} disabled={p.locked} data-assistant-action="create-secret">{c.create}</button></div>
                </form>}
              </article>
            </>}
            <h2>{c.listTitle}</h2>
            {live.length === 0 ? <p className={styles.meta} data-testid="assistant-none">{c.none}</p> : live.map(x => <Connection key={x.connectionId} c={x} p={p} copy={c} page={page} />)}
            {gone.length > 0 ? <details><summary>{c.showDisconnected(gone.length)}</summary>
              {gone.map(x => <Connection key={x.connectionId} c={x} p={p} copy={c} page={page} />)}</details> : null}
            <div className={styles.row}><button type="button" className={styles.secondary} disabled={p.locked} onClick={p.onRefresh}>{c.refresh}</button></div>
          </>}
      </>}
  </section>;
}
