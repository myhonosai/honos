'use client';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  CREATIVE_DESIGN_LIMITS, CREATIVE_DESIGN_SIZE_CODES, blankCreativeDesignDocument, creativeDesignNameOk,
  type CreativeDesign, type CreativeDesignList, type SchoolOrganizationDesign, type CreativeDesignSizeCode, type CreativeDesignStatus, type CreativeDesignSummary, type CreativeDesignsQuery,
} from '@hon/contracts';
import { useLocale } from '../localization/provider';
import { useSchoolShell } from '../school-shell/context';
import { onShellPrivacyEvent } from '../school-shell/privacy';
import {
  DesignsAccessError, DesignsRefusal, DesignsUnknown, addDesignPhoto, loadDesign, loadDesignPhoto, loadDesigns, saveDesign, setDesignStatus, type DesignsScope,
} from './http';
import { DesignEditor, type EditorApi } from './editor';
import { CANVA_RETURN_KEY, canvaApi, readCanvaReturn } from './canva-http';
import { designTvApi } from './tv-http';
import { DesignCommands } from './commands';
import { NO_BRAND, type Brand, type TemplateCopy } from './templates';
import { anyTemplateDocument, anyTemplateName, type AnyTemplateId } from './certificate-templates';
import { TemplateGallery } from './gallery';
import { DesignAiBox, type AiChoice } from './ai-draft';
import { designDraftApi, type DesignDraftApi } from './draft-http';
import { brandingApi } from '../school-branding/http';
import { readOrganizationMarketing, schoolOrganizationMarketingApi, type SchoolOrganizationMarketingApi } from '../organization-crm/http';
import { designText, sizeMeasure, sizeName, type DesignKey } from './copy';
import { useDesignWords } from './words';
import s from './design-editor.module.css';

export type DesignsApi = EditorApi & Readonly<{
  list: (scope: DesignsScope, query: CreativeDesignsQuery, signal?: AbortSignal) => Promise<CreativeDesignList>;
  get: (scope: DesignsScope, designId: string, signal?: AbortSignal) => Promise<CreativeDesign>;
  /** The school's accent color and contact line, when this person may read branding; otherwise nothing (never an error). */
  brand?: (scope: DesignsScope, signal: AbortSignal, owned: () => boolean) => Promise<Brand>;
  /** E4a "Describe your design" (schools only): without it the box is not shown. */
  ai?: DesignDraftApi;
  /** 0753 (schools only): designs this location has from its organization, and Take update. Without it no badges are shown. */
  organization?: SchoolOrganizationMarketingApi;
}>;
export const DESIGNS_API: DesignsApi = {
  list: loadDesigns, get: loadDesign, save: saveDesign, setStatus: setDesignStatus, addPhoto: addDesignPhoto, photo: loadDesignPhoto,
  brand: async (scope, signal, owned) => {
    const b = await brandingApi.read(scope, signal, owned);
    return { accent: b.accentColor ? b.accentColor.toUpperCase() : null, contactLine: b.contactLine };
  },
  ai: designDraftApi,
  canva: canvaApi,
  tv: designTvApi,
  organization: schoolOrganizationMarketingApi,
};

type Load = 'LOADING' | 'READY' | 'DENIED' | 'SESSION' | 'UNAVAILABLE';
type Open = { state: 'NONE' } | { state: 'LOADING'; designId: string } | { state: 'READY'; design: CreativeDesign } | { state: 'FAILED'; designId: string };
const failure = (error: unknown): Load => error instanceof DesignsAccessError ? (error.reason === 'SESSION' ? 'SESSION' : 'DENIED') : 'UNAVAILABLE';

/** Plain words for a refused create or status change. */
export function refusalKey(error: unknown): DesignKey {
  if (error instanceof DesignsAccessError) return error.reason === 'SESSION' ? 'session' : 'readOnly';
  if (error instanceof DesignsUnknown) return 'saveUnknown';
  if (error instanceof DesignsRefusal) {
    if (error.code === 'CREATIVE_DESIGN_NAME_TAKEN') return 'refusedName';
    if (error.code === 'CREATIVE_DESIGN_LIMIT') return 'refusedLimit';
    if (error.code === 'VERSION_CONFLICT') return 'conflict';
  }
  return 'refusedOther';
}

/** The create command a new design sends: the trimmed name and a blank page per side. Null while the name is not usable. */
export function createInput(name: string, sizeCode: CreativeDesignSizeCode, template: AnyTemplateId | null = null, language = 'en', brand: Brand = NO_BRAND, copy: TemplateCopy | null = null) {
  const trimmed = name.trim();
  if (!creativeDesignNameOk(trimmed)) return null;
  return { designId: null, expectedVersion: 0, name: trimmed, sizeCode,
    document: template ? anyTemplateDocument(template, sizeCode, language, brand, copy) : blankCreativeDesignDocument(sizeCode) };
}

/**
 * Creative Studio designs for the school the shell verified. The list and each design are read again from the server;
 * the server re-checks creative.design.read / creative.design.manage for every call. A create or status change whose
 * outcome is unknown keeps its key, so pressing the button again replays it instead of making a second design.
 */
export function Designs({ api = DESIGNS_API, fixedScope, initialOpenId = '' }: { api?: DesignsApi;
  /** A design to open straight away (the certificates page links here with ?open=); the server checks it like any other. */
  initialOpenId?: string;
  /** A place with no school (HQ): its own fixed scope, which its api ignores; the server decides who may use it. */
  fixedScope?: DesignsScope }): React.ReactElement {
  const { preferences } = useLocale();
  const language = preferences.language;
  const words = useDesignWords();
  const t = useCallback((key: DesignKey, vars?: Record<string, string>) => designText(language, words[key] ?? key, vars), [language, words]);
  const shell = useSchoolShell();
  const selection = fixedScope ?? (shell.phase === 'READY' ? shell.selection : null);
  // One scope object per school, so the editor's effects do not restart on every render.
  const scope: DesignsScope | null = useMemo(() => selection ? { organizationId: selection.organizationId, schoolId: selection.schoolId } : null,
    [selection?.organizationId, selection?.schoolId]); // eslint-disable-line react-hooks/exhaustive-deps
  const [load, setLoad] = useState<Load>('LOADING');
  const [items, setItems] = useState<CreativeDesignSummary[]>([]);
  const [status, setStatus] = useState<CreativeDesignStatus>('ACTIVE');
  const [refresh, setRefresh] = useState(0);
  const [open, setOpen] = useState<Open>({ state: 'NONE' });
  const [newName, setNewName] = useState('');
  const [newSize, setNewSize] = useState<CreativeDesignSizeCode>('FLYER_LETTER');
  const [newTemplate, setNewTemplate] = useState<AnyTemplateId | ''>('');
  // A Marcus option, when one is picked instead of a gallery template.
  const [aiChoice, setAiChoice] = useState<AiChoice | null>(null);
  const [brand, setBrand] = useState<Brand>(NO_BRAND);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<DesignKey | null>(null);
  const [fromOrganization, setFromOrganization] = useState<ReadonlyMap<string, SchoolOrganizationDesign>>(new Map());
  const generation = useRef(0);
  const brandGeneration = useRef(0);
  // Create and status commands live in one privacy generation: a security event, a school change or unmount retires
  // it, and a late answer from before is dropped whole (no reopened design, no restored or cleared retry key).
  const commands = useMemo(() => new DesignCommands(api), [api]);

  useEffect(() => {
    const off = typeof window === 'undefined' ? () => {} : onShellPrivacyEvent(() => {
      ++generation.current; commands.retire(); setBusy(false); setItems([]); setOpen({ state: 'NONE' }); setNotice(null); ++brandGeneration.current; setBrand(NO_BRAND); setLoad('LOADING');
    });
    return () => { off(); ++generation.current; commands.retire(); };
  }, [commands]);

  // A different school is a new generation even if no shell event reached this page first.
  useEffect(() => () => { commands.retire(); setBusy(false); }, [commands, selection?.organizationId, selection?.schoolId]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!scope) return;
    const current = ++generation.current, abort = new AbortController();
    api.list(scope, { status }, AbortSignal.any([abort.signal, AbortSignal.timeout(15000)])).then(
      list => { if (current === generation.current) { setItems(list.designs); setLoad('READY'); } },
      error => { if (current === generation.current) setLoad(failure(error)); });
    return () => abort.abort();
  }, [selection?.organizationId, selection?.schoolId, status, refresh]); // eslint-disable-line react-hooks/exhaustive-deps

  // Brand kit: best effort. Someone without branding access simply gets no school color or contact line.
  useEffect(() => {
    setBrand(NO_BRAND);
    if (!scope || !api.brand) return;
    const current = ++brandGeneration.current, abort = new AbortController();
    const owned = () => current === brandGeneration.current && !abort.signal.aborted;
    api.brand(scope, AbortSignal.any([abort.signal, AbortSignal.timeout(15000)]), owned).then(b => { if (owned()) setBrand(b); }, () => {});
    return () => abort.abort();
  }, [selection?.organizationId, selection?.schoolId]); // eslint-disable-line react-hooks/exhaustive-deps

  // 0753: which designs came from the organization (best effort; a failed read shows no badges and changes nothing).
  useEffect(() => {
    setFromOrganization(new Map());
    if (!scope || !api.organization || fixedScope) return;
    const current = generation.current, abort = new AbortController();
    void readOrganizationMarketing(scope, AbortSignal.any([abort.signal, AbortSignal.timeout(15000)]), api.organization).then((m) => {
      if (current === generation.current && m) setFromOrganization(new Map(m.designs.map((d) => [d.designId.toLowerCase(), d])));
    });
    return () => abort.abort();
  }, [selection?.organizationId, selection?.schoolId, refresh]); // eslint-disable-line react-hooks/exhaustive-deps

  const takeUpdate = async (designId: string) => {
    if (!scope || !api.organization || busy) return;
    const current = generation.current;
    setBusy(true); setNotice(null);
    try {
      const r = await api.organization.takeDesignUpdate(scope, designId, crypto.randomUUID(), AbortSignal.timeout(30000), () => current === generation.current);
      if (current !== generation.current) return;
      setNotice(r.result === 'SKIPPED' ? 'orgTakeFailed' : 'orgTakeDone');
    } catch { if (current === generation.current) setNotice('orgTakeFailed'); }
    if (current === generation.current) { setBusy(false); setRefresh(n => n + 1); }
  };

  const openDesign = useCallback((designId: string) => {
    if (!scope) return;
    const current = generation.current;
    setOpen({ state: 'LOADING', designId });
    api.get(scope, designId, AbortSignal.timeout(15000)).then(
      design => { if (current === generation.current) setOpen({ state: 'READY', design }); },
      () => { if (current === generation.current) setOpen({ state: 'FAILED', designId }); });
  }, [api, scope?.organizationId, scope?.schoolId]); // eslint-disable-line react-hooks/exhaustive-deps

  // Opened from a link (?open=<design>): once per school.
  const openedFromLink = useRef('');
  useEffect(() => {
    if (!scope || !initialOpenId) return;
    const where = `${scope.organizationId}:${scope.schoolId}`;
    if (openedFromLink.current === where) return;
    openedFromLink.current = where; openDesign(initialOpenId);
  }, [scope, initialOpenId, openDesign]);

  // C1b: back from the Canva sign-in page, reopen the design the person was working on (this school only, once).
  useEffect(() => {
    if (!scope || !api.canva || typeof window === 'undefined') return;
    let back: ReturnType<typeof readCanvaReturn> = null;
    try { back = readCanvaReturn(window.sessionStorage); } catch { back = null; }
    if (!back || back.organizationId.toLowerCase() !== scope.organizationId.toLowerCase() || back.schoolId.toLowerCase() !== scope.schoolId.toLowerCase()) return;
    try { window.sessionStorage.removeItem(CANVA_RETURN_KEY); } catch { /* nothing to clean */ }
    openDesign(back.designId);
  }, [scope, api.canva, openDesign]);

  const create = async () => {
    const template = aiChoice ? aiChoice.template : newTemplate || null;
    const input = createInput(newName || (template ? anyTemplateName(language, template) : t('newNameDefault')), newSize, template, language, brand, aiChoice?.copy ?? null);
    const usedDraft = aiChoice?.draftId ?? null;
    if (!scope || !input || busy) return;
    setBusy(true); setNotice(null);
    const outcome = await commands.create(scope, input);
    if (outcome.kind === 'stale') return;
    setBusy(false);
    if (outcome.kind === 'saved') {
      setNewName(''); setNewTemplate(''); setAiChoice(null); setOpen({ state: 'READY', design: outcome.design });
      // Best effort: mark the Marcus draft used. The design is already saved either way.
      if (usedDraft && api.ai) void api.ai.close(scope, usedDraft, 'APPLIED', crypto.randomUUID()).catch(() => {});
    }
    else setNotice(refusalKey(outcome.error));
  };

  const changeStatus = async (row: CreativeDesignSummary, next: CreativeDesignStatus) => {
    if (!scope || busy) return;
    setBusy(true); setNotice(null);
    const outcome = await commands.setStatus(scope, row, next);
    if (outcome.kind === 'stale') return;
    setBusy(false);
    if (outcome.kind === 'saved') { setRefresh(n => n + 1); return; }
    setNotice(refusalKey(outcome.error));
    if (outcome.error instanceof DesignsRefusal) setRefresh(n => n + 1);
  };

  if (!scope) return <div className={s.page}><p className={s.notice}>{t('noSchool')}</p></div>;
  if (open.state === 'READY') {
    return (
      <div className={s.page}>
        <DesignEditor key={`${open.design.designId}:${open.design.version}`} scope={scope} design={open.design} language={language} api={api}
          onBack={() => { setOpen({ state: 'NONE' }); setRefresh(n => n + 1); }} onReload={() => openDesign(open.design.designId)} brand={brand} />
      </div>
    );
  }
  const when = (iso: string) => new Intl.DateTimeFormat(language, { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(iso));

  return (
    <div className={s.page}>
      <header className={s.head}>
        <div>
          <h1>{t('title')}</h1>
          <p className={s.intro}>{t('intro')}</p>
        </div>
      </header>
      {load === 'DENIED' || load === 'SESSION' ? <p className={s.notice} data-tone="warn" role="alert">{t(load === 'DENIED' ? 'denied' : 'session')}</p> : null}
      {load === 'UNAVAILABLE' ? (
        <p className={s.notice} data-tone="warn" role="alert">{t('unavailable')} <button type="button" className={s.secondary} onClick={() => { setLoad('LOADING'); setRefresh(n => n + 1); }}>{t('retry')}</button></p>
      ) : null}
      {notice ? <p className={s.notice} data-tone="warn" role="alert">{t(notice)}</p> : null}
      {open.state === 'FAILED' ? <p className={s.notice} data-tone="warn" role="alert">{t('unavailable')}</p> : null}
      {load === 'READY' && status === 'ACTIVE' ? (
        <section className={s.card} aria-label={t('newTitle')}>
          <h2>{t('newTitle')}</h2>
          <form className={s.newForm} onSubmit={event => { event.preventDefault(); void create(); }}>
            <label className={s.field}>{t('newName')}
              <input name="newDesignName" value={newName} maxLength={CREATIVE_DESIGN_LIMITS.name} placeholder={t('newNameDefault')} onChange={event => setNewName(event.target.value)} />
            </label>
            <label className={s.field}>{t('newSize')}
              <select name="newDesignSize" value={newSize} onChange={event => { setNewSize(event.target.value as CreativeDesignSizeCode); setNewTemplate(''); }}>
                {CREATIVE_DESIGN_SIZE_CODES.map(code => <option key={code} value={code}>{sizeName(language, code)} ({sizeMeasure(code)})</option>)}
              </select>
            </label>
            {api.ai ? <DesignAiBox api={api.ai} scope={scope} code={newSize} language={language} brand={brand} value={aiChoice?.key ?? null} onPick={setAiChoice} t={t} /> : null}
            <fieldset className={s.galleryField}>
              <legend>{t('startFrom')}</legend>
              <TemplateGallery code={newSize} language={language} brand={brand} value={aiChoice ? null : newTemplate} onChange={choice => { setAiChoice(null); setNewTemplate(choice); }} blankLabel={t('blank')} />
              <p className={s.meta}>{t('checkOffers')}</p>
            </fieldset>
            <button type="submit" className={s.button} disabled={busy}>{t('newCreate')}</button>
          </form>
        </section>
      ) : null}
      {load === 'LOADING' ? <p className={s.meta} role="status">{t('loading')}</p> : null}
      {load === 'READY' ? (
        <section className={s.card} aria-label={t(status === 'ACTIVE' ? 'listActive' : 'listArchived')}>
          <div className={s.head}>
            <h2>{t(status === 'ACTIVE' ? 'listActive' : 'listArchived')}</h2>
            <button type="button" className={s.secondary} onClick={() => { setLoad('LOADING'); setStatus(status === 'ACTIVE' ? 'ARCHIVED' : 'ACTIVE'); }}>
              {t(status === 'ACTIVE' ? 'showArchived' : 'showActive')}
            </button>
          </div>
          {items.length === 0 ? <p className={s.meta}>{t(status === 'ACTIVE' ? 'none' : 'noneArchived')}</p> : (
            <ul className={s.rows}>
              {items.map(row => { const org = fromOrganization.get(row.designId.toLowerCase()); return (
                <li key={row.designId} data-organization-mode={org?.mode}>
                  <span className={s.rowMain}>
                    <strong>{row.name}</strong>
                    <span className={s.meta}>{sizeName(language, row.sizeCode)}, {sizeMeasure(row.sizeCode)}. {t('updated', { when: when(row.updatedAt) })}</span>
                    {org ? <span className={s.meta} data-testid="design-organization">{t('orgBadge')} · {t(org.mode === 'LOCKED' ? 'orgLocked' : 'orgStarting')}
                      {org.newerVersion ? ` ${t('orgNewer')}` : ''}</span> : null}
                  </span>
                  {org?.newerVersion && row.status === 'ACTIVE' ? (
                    <button type="button" className={s.button} disabled={busy} onClick={() => void takeUpdate(row.designId)}>{t('orgTake')}</button>
                  ) : null}
                  {row.sizeCode === 'CERTIFICATE_LETTER' && !fixedScope && row.status === 'ACTIVE' ? (
                    <a className={s.secondary} href={`/staff/testing/certificates/print?design=${encodeURIComponent(row.designId)}`}>{t('printTestDay')}</a>
                  ) : null}
                  <button type="button" className={s.button} disabled={open.state === 'LOADING'} onClick={() => openDesign(row.designId)}>
                    {open.state === 'LOADING' && open.designId === row.designId ? t('loading') : t('open')}
                  </button>
                  {org?.mode === 'LOCKED' ? null : (
                    <button type="button" className={s.secondary} disabled={busy} onClick={() => void changeStatus(row, row.status === 'ACTIVE' ? 'ARCHIVED' : 'ACTIVE')}>
                      {t(row.status === 'ACTIVE' ? 'archive' : 'restore')}
                    </button>
                  )}
                </li>
              ); })}
            </ul>
          )}
        </section>
      ) : null}
    </div>
  );
}
