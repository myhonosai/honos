'use client';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { CREATIVE_DESIGN_SIZES, creativeDesignPhotoIds, type CreativeDesign, type CreativeDesignSummary } from '@hon/contracts';
import { useLocale } from '../localization/provider';
import { useSchoolShell } from '../school-shell/context';
import { onShellPrivacyEvent } from '../school-shell/privacy';
import { PickerError, pickerApi, type PickerCandidate } from '../school-pickers/http';
import { BeltTestError, beltTestApi } from '../belt-tests/http';
import type { BeltTestDetail, BeltTestPage } from '@hon/contracts';
import { DesignsAccessError, loadDesign, loadDesignPhoto, loadDesigns, type DesignsScope } from './http';
import { designFields, fillCertificates, type CertificateValues, type MeasureLine } from './certificate-fields';
import { fontFor, exportScale, paintPage, type PhotoSource } from './paint';
import { fontsInDocument, loadDesignFonts, shippedFont } from './fonts';
import { buildPrintPdf, type PdfImage } from './pdf';
import { decodePhoto } from './photos';
import { downloadName } from './editor';
import s from './design-editor.module.css';

/**
 * Print belt certificates for a test day (0741, docs/architecture/BELT_CERTIFICATE_MAKER.md). Pick a certificate design
 * and a test day; every student who PASSED and was PROMOTED there is listed and ticked. "Download PDF" makes one letter
 * page per ticked student, with the fill-in fields filled, in this browser only: nothing is stored, sent or uploaded, and
 * no grade, rank or certificate record changes. The designs list needs creative.design.read and the student list needs
 * testing.certificate.read; the server checks both for this exact school on every read.
 */
const WORDS = {
  en: {
    title: 'Print belt certificates', intro: 'Pick a certificate design and a test day. Every student who passed and was promoted is ticked. Untick anyone you do not want, then download one PDF to print on letter paper.',
    design: 'Certificate design', noDesigns: 'No certificate designs yet. In Creative Studio, make a new design in the Certificate size and pick a certificate look.',
    makeOne: 'Make a certificate design', testDay: 'Test day', noStudents: 'No students have passed and been promoted yet. Grade the test and record the promotions first.',
    students: 'Students', all: 'Tick all', none: 'Untick all', instructor: 'Instructor name', date: 'Date on the certificate',
    preview: 'Preview', download: 'Download PDF ({count})', making: 'Making PDF…', unknownTags: 'These tags are not fill-in fields and will print as typed: {tags}',
    noFields: 'This design has no fill-in fields, so every certificate will be the same. Open it and add Student name and New rank.',
    deniedDesigns: 'You do not have access to designs at this school.', deniedStudents: 'You do not have access to testing certificates at this school.',
    unavailable: 'This could not be loaded. Try again in a moment.', session: 'Your session ended. Sign in again.', noSchool: 'Choose a school first.',
    loading: 'Loading…', photosLoading: 'Pictures in the design are still loading. Try again in a moment.', fontsFallback: 'A font could not load, so a similar font was used.',
    who: 'Who gets a certificate', whoTesting: 'Everyone testing (print before the test)', whoPromoted: 'Only students promoted', noTesting: 'Nobody is marked Testing on this test yet. Mark students on the Belt tests page.',
    nothingSent: 'Nothing is sent or saved. Printing does not change any grade, rank or certificate record.',
  },
  ko: {
    title: '승급 증서 인쇄', intro: '증서 디자인과 심사일을 고르세요. 합격하고 승급한 수련생이 모두 선택됩니다. 원하지 않는 수련생은 선택을 해제하고 PDF 하나를 내려받아 레터 용지에 인쇄하세요.',
    design: '증서 디자인', noDesigns: '증서 디자인이 아직 없습니다. 크리에이티브 스튜디오에서 증서 크기로 새 디자인을 만들고 증서 모양을 고르세요.',
    makeOne: '증서 디자인 만들기', testDay: '심사일', noStudents: '아직 합격하고 승급한 수련생이 없습니다. 먼저 심사 결과와 승급을 기록하세요.',
    students: '수련생', all: '모두 선택', none: '모두 해제', instructor: '사범 이름', date: '증서 날짜',
    preview: '미리 보기', download: 'PDF 내려받기 ({count})', making: 'PDF 만드는 중…', unknownTags: '다음 태그는 자동 입력 항목이 아니어서 그대로 인쇄됩니다: {tags}',
    noFields: '이 디자인에는 자동 입력 항목이 없어 모든 증서가 같습니다. 디자인을 열어 수련생 이름과 새 띠를 넣으세요.',
    deniedDesigns: '이 도장의 디자인에 접근할 권한이 없습니다.', deniedStudents: '이 도장의 심사 증서에 접근할 권한이 없습니다.',
    unavailable: '불러오지 못했습니다. 잠시 후 다시 시도하세요.', session: '세션이 끝났습니다. 다시 로그인하세요.', noSchool: '먼저 도장을 선택하세요.',
    loading: '불러오는 중…', photosLoading: '디자인의 사진을 아직 불러오는 중입니다. 잠시 후 다시 시도하세요.', fontsFallback: '글꼴 하나를 불러오지 못해 비슷한 글꼴을 사용했습니다.',
    who: '증서 받을 사람', whoTesting: '응시자 모두 (심사 전에 인쇄)', whoPromoted: '승급한 수련생만', noTesting: '이 심사에 응시로 표시된 수련생이 아직 없습니다. 승급 심사 화면에서 표시하세요.',
    nothingSent: '아무것도 보내거나 저장하지 않습니다. 인쇄해도 심사 결과, 띠, 증서 기록은 바뀌지 않습니다.',
  },
  es: {
    title: 'Imprimir certificados de cinturón', intro: 'Elige un diseño de certificado y un día de examen. Cada alumno que aprobó y fue promovido queda marcado. Desmarca a quien no quieras y descarga un PDF para imprimir en papel carta.',
    design: 'Diseño del certificado', noDesigns: 'Aún no hay diseños de certificado. En Creative Studio, crea un diseño nuevo en tamaño Certificado y elige un estilo de certificado.',
    makeOne: 'Crear un diseño de certificado', testDay: 'Día de examen', noStudents: 'Ningún alumno ha aprobado y sido promovido todavía. Primero califica el examen y registra las promociones.',
    students: 'Alumnos', all: 'Marcar todos', none: 'Desmarcar todos', instructor: 'Nombre del instructor', date: 'Fecha en el certificado',
    preview: 'Vista previa', download: 'Descargar PDF ({count})', making: 'Creando PDF…', unknownTags: 'Estas etiquetas no son campos y se imprimirán tal cual: {tags}',
    noFields: 'Este diseño no tiene campos, así que todos los certificados serán iguales. Ábrelo y agrega Nombre del alumno y Nuevo grado.',
    deniedDesigns: 'No tienes acceso a los diseños de esta escuela.', deniedStudents: 'No tienes acceso a los certificados de examen de esta escuela.',
    unavailable: 'No se pudo cargar. Inténtalo de nuevo en un momento.', session: 'Tu sesión terminó. Inicia sesión de nuevo.', noSchool: 'Primero elige una escuela.',
    loading: 'Cargando…', photosLoading: 'Las fotos del diseño aún se están cargando. Inténtalo de nuevo en un momento.', fontsFallback: 'Una fuente no se pudo cargar, así que se usó una parecida.',
    who: 'Quién recibe certificado', whoTesting: 'Todos los que presentan (imprimir antes del examen)', whoPromoted: 'Solo alumnos promovidos', noTesting: 'Nadie está marcado como Presenta en este examen. Márcalos en la página de Exámenes de cinturón.',
    nothingSent: 'No se envía ni se guarda nada. Imprimir no cambia ninguna calificación, grado ni registro de certificado.',
  },
} as const;
type Key = keyof typeof WORDS.en;
export function certificatePrintText(language: string, key: Key, vars: Record<string, string> = {}): string {
  const table = (WORDS as Record<string, Record<Key, string>>)[language.slice(0, 2)] ?? WORDS.en;
  return table[key].replace(/\{(\w+)\}/g, (whole, name: string) => vars[name] ?? whole);
}

/** One test day, from the certificate list (newest first). */
export type TestDay = Readonly<{ testingEventId: string; name: string; startsAt: string }>;
export function testDays(rows: readonly PickerCandidate[]): TestDay[] {
  const seen = new Map<string, TestDay>();
  for (const r of rows) if (!seen.has(r.testingEventId.toLowerCase())) seen.set(r.testingEventId.toLowerCase(), { testingEventId: r.testingEventId, name: r.testingEventName, startsAt: r.startsAt });
  return [...seen.values()];
}
/** The fill-in values for one student. */
export function certificateValues(row: PickerCandidate, extra: Readonly<{ date: string; schoolName: string; instructor: string }>): CertificateValues {
  return { student_name: `${row.givenName} ${row.familyName}`, rank: row.targetRankName, program: row.curriculumName, date: extra.date, school_name: extra.schoolName, instructor: extra.instructor };
}
export function dayLabel(language: string, startsAt: string): string {
  return new Intl.DateTimeFormat(language, { dateStyle: 'long' }).format(new Date(startsAt));
}

type Load = 'LOADING' | 'READY' | 'DENIED' | 'SESSION' | 'UNAVAILABLE';
const failure = (error: unknown): Load => error instanceof DesignsAccessError ? (error.reason === 'SESSION' ? 'SESSION' : 'DENIED')
  : error instanceof PickerError && error.kind === 'DENIED' ? 'DENIED' : 'UNAVAILABLE';

export type CertificatePrintApi = Readonly<{
  designs: typeof loadDesigns; design: typeof loadDesign; photo: typeof loadDesignPhoto; students: typeof pickerApi.certificateCandidates;
  /** Belt tests (0757): the tests and one test's roster, to print for everyone marked Testing before the test. Optional. */
  tests?: (scope: DesignsScope, testId: string | null, signal: AbortSignal) => Promise<BeltTestPage>;
}>;
const API: CertificatePrintApi = { designs: loadDesigns, design: loadDesign, photo: loadDesignPhoto, students: pickerApi.certificateCandidates,
  tests: (scope, testId, signal) => beltTestApi.read(scope, testId, signal, () => true) };

/** Everyone marked Testing on a belt test, as certificate rows (their next rank is the rank printed). The roster has no student profile id; certificates never use it. */
export function testingRows(test: BeltTestDetail): PickerCandidate[] {
  const rank = new Map(test.ranks.map(r => [r.rankId, r.name]));
  return test.students.filter(x => x.testing && x.candidateId).map(x => ({
    candidateId: x.candidateId!, version: x.candidateVersion ?? 1, result: x.result ?? 'PENDING', testingEventId: test.testId, testingEventName: test.name,
    startsAt: x.testDate ?? test.startsAt, studentProfileId: '', givenName: x.givenName, familyName: x.familyName, curriculumName: test.curriculumName,
    targetRankId: x.nextRankId ?? '', targetRankName: x.nextRankId ? rank.get(x.nextRankId) ?? '' : '' }));
}
/** Test days from both lists, newest first, each once. */
export function mergeDays(a: readonly TestDay[], b: readonly TestDay[]): TestDay[] {
  const seen = new Map<string, TestDay>();
  for (const d of [...a, ...b]) if (!seen.has(d.testingEventId.toLowerCase())) seen.set(d.testingEventId.toLowerCase(), d);
  return [...seen.values()].sort((x, y) => Date.parse(y.startsAt) - Date.parse(x.startsAt));
}
type Who = 'TESTING' | 'PROMOTED';

export function CertificatePrint({ initialDesignId = '', initialTestId = '', reloadKey = 0, embedded = false, onDesign, api = API }: {
  initialDesignId?: string; initialTestId?: string;
  /** Changing it reads the design list again and picks initialDesignId (a design just made on the certificates page). */
  reloadKey?: number;
  /** Inside the certificates page: no page heading. */
  embedded?: boolean;
  /** Told which design is chosen, so the page around it can link to it. */
  onDesign?: (designId: string) => void; api?: CertificatePrintApi }): React.ReactElement {
  const { preferences } = useLocale();
  const language = preferences.language;
  const t = (key: Key, vars?: Record<string, string>) => certificatePrintText(language, key, vars);
  const shell = useSchoolShell();
  const selection = shell.phase === 'READY' ? shell.selection : null;
  const scope: DesignsScope | null = useMemo(() => selection ? { organizationId: selection.organizationId, schoolId: selection.schoolId } : null,
    [selection?.organizationId, selection?.schoolId]); // eslint-disable-line react-hooks/exhaustive-deps

  const [designs, setDesigns] = useState<CreativeDesignSummary[]>([]);
  const [designLoad, setDesignLoad] = useState<Load>('LOADING');
  const [designId, setDesignId] = useState(initialDesignId);
  const [design, setDesign] = useState<CreativeDesign | null>(null);
  const [photos, setPhotos] = useState<Map<string, PhotoSource>>(new Map());
  const [days, setDays] = useState<TestDay[]>([]);
  const [dayId, setDayId] = useState('');
  const [rows, setRows] = useState<PickerCandidate[]>([]);
  const [studentLoad, setStudentLoad] = useState<Load>('LOADING');
  const [off, setOff] = useState<Set<string>>(new Set());
  const [who, setWho] = useState<Who>('PROMOTED');
  const [canTests, setCanTests] = useState(false);
  const promotedDays = useRef<TestDay[]>([]);
  const [instructor, setInstructor] = useState('');
  const [date, setDate] = useState('');
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<Key | null>(null);
  const generation = useRef(0);

  // A privacy event (sign-out, school change) clears every name on screen.
  useEffect(() => onShellPrivacyEvent(() => { ++generation.current; setRows([]); setDays([]); setDesign(null); setDesigns([]); setPhotos(new Map()); setOff(new Set()); }), []);

  // Certificate-size designs and the recent test days, once per school.
  useEffect(() => {
    if (!scope) return;
    const current = ++generation.current, abort = new AbortController(), signal = AbortSignal.any([abort.signal, AbortSignal.timeout(15000)]);
    setDesignLoad('LOADING'); setStudentLoad('LOADING');
    const promoted = api.students(scope, '', signal).then(list => testDays(list), (error: unknown) => { throw error; });
    const tests = api.tests ? api.tests(scope, null, signal).then(page => page.tests.map(x => ({ testingEventId: x.testId, name: x.name, startsAt: x.startsAt })), () => null)
      : Promise.resolve(null);
    Promise.allSettled([promoted, tests]).then(([p, b]) => {
      if (current !== generation.current) return;
      const fromPromoted = p.status === 'fulfilled' ? p.value : [], fromTests = b.status === 'fulfilled' ? b.value : null;
      if (p.status === 'rejected' && !fromTests) { setStudentLoad(failure(p.reason)); return; }
      promotedDays.current = fromPromoted;
      setCanTests(fromTests !== null);
      const found = mergeDays(fromTests ?? [], fromPromoted);
      setWho(fromTests !== null ? 'TESTING' : 'PROMOTED');
      setDays(found);
      setDayId(found.some(d => d.testingEventId === initialTestId) ? initialTestId : found[0]?.testingEventId ?? '');
      if (!found.length) { setRows([]); setStudentLoad('READY'); }
    });
    return () => abort.abort();
  }, [scope]); // eslint-disable-line react-hooks/exhaustive-deps

  // The certificate designs; again after a new design is made on the certificates page.
  useEffect(() => {
    if (!scope) return;
    const current = generation.current, abort = new AbortController();
    api.designs(scope, { status: 'ACTIVE' }, AbortSignal.any([abort.signal, AbortSignal.timeout(15000)])).then(list => {
      if (current !== generation.current) return;
      const certs = list.designs.filter(d => d.sizeCode === 'CERTIFICATE_LETTER');
      setDesigns(certs); setDesignLoad('READY');
      setDesignId(id => certs.some(d => d.designId === initialDesignId) && reloadKey ? initialDesignId : certs.some(d => d.designId === id) ? id : certs[0]?.designId ?? '');
    }, error => { if (current === generation.current) setDesignLoad(failure(error)); });
    return () => abort.abort();
  }, [scope, reloadKey]); // eslint-disable-line react-hooks/exhaustive-deps

  // The whole list for the chosen test day (the first read only shows the most recent students).
  useEffect(() => {
    if (!scope || !dayId) return;
    const current = generation.current, abort = new AbortController();
    setStudentLoad('LOADING');
    const signal = AbortSignal.any([abort.signal, AbortSignal.timeout(15000)]);
    const list = who === 'TESTING' && api.tests
      ? api.tests(scope, dayId, signal).then(page => page.test && page.test.testId === dayId ? testingRows(page.test) : [])
      : promotedDays.current.some(d => d.testingEventId === dayId) ? api.students(scope, dayId, signal) : Promise.resolve([]);
    list.then(found => {
      if (current !== generation.current) return;
      setRows(found); setOff(new Set()); setStudentLoad('READY');
      const day = days.find(d => d.testingEventId === dayId);
      if (day) setDate(dayLabel(language, day.startsAt));
    }, error => { if (current === generation.current) setStudentLoad(error instanceof BeltTestError && error.kind === 'DENIED' ? 'DENIED' : failure(error)); });
    return () => abort.abort();
  }, [scope, dayId, who]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => { onDesign?.(designId); }, [designId]); // eslint-disable-line react-hooks/exhaustive-deps

  // The chosen design, its pictures and fonts.
  useEffect(() => {
    if (!scope || !designId) { setDesign(null); return; }
    const current = generation.current, abort = new AbortController(), signal = AbortSignal.any([abort.signal, AbortSignal.timeout(15000)]);
    api.design(scope, designId, signal).then(d => {
      if (current !== generation.current || d.sizeCode !== 'CERTIFICATE_LETTER') return;
      setDesign(d); setPhotos(new Map());
      void loadDesignFonts(fontsInDocument(d.document)).then(() => { if (current === generation.current) setDesign(x => x ? { ...x } : x); });
      for (const id of creativeDesignPhotoIds(d.document)) {
        api.photo(scope, id, signal).then(p => decodePhoto(p.mediaType, p.data)).then(
          bitmap => { if (current === generation.current) setPhotos(prev => new Map(prev).set(id, bitmap)); }, () => {});
      }
    }, error => { if (current === generation.current) setDesignLoad(failure(error)); });
    return () => abort.abort();
  }, [scope, designId]); // eslint-disable-line react-hooks/exhaustive-deps

  const chosen = rows.filter(r => !off.has(r.candidateId));
  const extra = { date, schoolName: shell.schoolName ?? '', instructor };
  const fields = design ? designFields(design.document) : null;

  // Live preview of the first ticked student.
  const previewRef = useRef<HTMLCanvasElement | null>(null);
  const size = CREATIVE_DESIGN_SIZES.CERTIFICATE_LETTER;
  useEffect(() => {
    const canvas = previewRef.current, ctx = canvas?.getContext('2d');
    if (!canvas || !ctx || !design) return;
    const k = 520 / size.width, ratio = Math.min(2, window.devicePixelRatio || 1);
    canvas.width = Math.round(size.width * k * ratio); canvas.height = Math.round(size.height * k * ratio);
    const values = chosen[0] ? certificateValues(chosen[0], extra) : null;
    const page = values ? fillCertificates(design.document, [values], measureWith(ctx))[0]! : design.document.pages[0]!;
    paintPage(ctx, page, size, k * ratio, photos);
  });

  const download = async () => {
    if (!design || !chosen.length || busy) return;
    if (!creativeDesignPhotoIds(design.document).every(id => photos.has(id))) { setNotice('photosLoading'); return; }
    setBusy(true); setNotice(null);
    try {
      const wanted = fontsInDocument(design.document).filter(f => shippedFont(f));
      if ((await loadDesignFonts(wanted)).length < wanted.length) setNotice('fontsFallback');
      const k = exportScale(size), canvas = document.createElement('canvas');
      canvas.width = Math.round(size.width * k); canvas.height = Math.round(size.height * k);
      const ctx = canvas.getContext('2d');
      if (!ctx) return;
      const pages = fillCertificates(design.document, chosen.map(r => certificateValues(r, extra)), measureWith(ctx));
      const images: PdfImage[] = [];
      for (const page of pages) {
        ctx.setTransform(1, 0, 0, 1, 0, 0); ctx.clearRect(0, 0, canvas.width, canvas.height);
        paintPage(ctx, page, size, k, photos);
        const blob = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, 'image/jpeg', 0.92));
        if (!blob) return;
        images.push({ jpeg: new Uint8Array(await blob.arrayBuffer()), width: canvas.width, height: canvas.height });
      }
      canvas.width = 0; canvas.height = 0;
      const url = URL.createObjectURL(new Blob([buildPrintPdf(size, images, design.name, true) as BlobPart], { type: 'application/pdf' }));
      const a = document.createElement('a'); a.href = url; a.download = downloadName(design.name, 'certificates', 'pdf');
      document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(url), 10000);
    } finally { setBusy(false); }
  };

  if (!scope) return <div className={s.page}><p className={s.notice}>{t('noSchool')}</p></div>;
  const problem = (load: Load, denied: Key) => load === 'DENIED' ? t(denied) : load === 'SESSION' ? t('session') : load === 'UNAVAILABLE' ? t('unavailable') : null;
  const designProblem = problem(designLoad, 'deniedDesigns'), studentProblem = problem(studentLoad, 'deniedStudents');
  return (
    <div className={s.page}>
      {embedded ? null : <header className={s.head}><div><h1>{t('title')}</h1><p className={s.intro}>{t('intro')}</p></div></header>}
      {designProblem ? <p className={s.notice} data-tone="warn" role="alert">{designProblem}</p> : null}
      {studentProblem ? <p className={s.notice} data-tone="warn" role="alert">{studentProblem}</p> : null}
      {notice ? <p className={s.notice} data-tone="warn" role="status">{t(notice)}</p> : null}
      <section className={s.card} aria-label={t('design')}>
        {designLoad === 'READY' && !designs.length ? (
          <p className={s.meta}>{t('noDesigns')} <a className={s.secondary} href="/staff/creative-studio/designs">{t('makeOne')}</a></p>
        ) : (
          <label className={s.field}>{t('design')}
            <select name="certificateDesign" value={designId} onChange={event => setDesignId(event.target.value)} disabled={designLoad !== 'READY'}>
              {designs.map(d => <option key={d.designId} value={d.designId}>{d.name}</option>)}
            </select>
          </label>
        )}
        {fields && !fields.used.length ? <p className={s.meta}>{t('noFields')}</p> : null}
        {fields && fields.unknown.length ? <p className={s.meta}>{t('unknownTags', { tags: fields.unknown.join(', ') })}</p> : null}
        <label className={s.field}>{t('testDay')}
          <select name="testDay" value={dayId} onChange={event => setDayId(event.target.value)} disabled={!days.length}>
            {days.map(d => <option key={d.testingEventId} value={d.testingEventId}>{d.name} · {dayLabel(language, d.startsAt)}</option>)}
          </select>
        </label>
        {canTests ? <label className={s.field}>{t('who')}
          <select name="certificateWho" value={who} onChange={event => setWho(event.target.value as Who)}>
            <option value="TESTING">{t('whoTesting')}</option><option value="PROMOTED">{t('whoPromoted')}</option>
          </select>
        </label> : null}
        <div className={s.pair}>
          <label className={s.field}>{t('instructor')}<input name="instructor" value={instructor} maxLength={120} onChange={event => setInstructor(event.target.value)} /></label>
          <label className={s.field}>{t('date')}<input name="certificateDate" value={date} maxLength={120} onChange={event => setDate(event.target.value)} /></label>
        </div>
      </section>
      <section className={s.card} aria-label={t('students')}>
        <div className={s.head}>
          <h2>{t('students')} ({chosen.length}/{rows.length})</h2>
          <span>
            <button type="button" className={s.secondary} onClick={() => setOff(new Set())}>{t('all')}</button>{' '}
            <button type="button" className={s.secondary} onClick={() => setOff(new Set(rows.map(r => r.candidateId)))}>{t('none')}</button>
          </span>
        </div>
        {studentLoad === 'LOADING' ? <p className={s.meta} role="status">{t('loading')}</p> : null}
        {studentLoad === 'READY' && !rows.length ? <p className={s.meta}>{t(who === 'TESTING' ? 'noTesting' : 'noStudents')}</p> : null}
        <ul className={s.rows}>
          {rows.map(r => (
            <li key={r.candidateId}>
              <label className={s.rowMain}>
                <input type="checkbox" name="certificateStudent" checked={!off.has(r.candidateId)}
                  onChange={() => setOff(prev => { const next = new Set(prev); if (next.has(r.candidateId)) next.delete(r.candidateId); else next.add(r.candidateId); return next; })} />
                {' '}<strong>{r.givenName} {r.familyName}</strong> <span className={s.meta}>{r.targetRankName} · {r.curriculumName}</span>
              </label>
            </li>
          ))}
        </ul>
      </section>
      {design ? (
        <section className={s.card} aria-label={t('preview')}>
          <h2>{t('preview')}</h2>
          <canvas ref={previewRef} aria-hidden="true" style={{ width: 520, maxWidth: '100%', aspectRatio: `${size.width} / ${size.height}`, border: '1px solid #ddd' }} />
          <p><button type="button" className={s.button} disabled={busy || !chosen.length} onClick={() => void download()}>
            {busy ? t('making') : t('download', { count: String(chosen.length) })}
          </button></p>
          <p className={s.meta}>{t('nothingSent')}</p>
        </section>
      ) : null}
    </div>
  );
}

/** Measures with the real canvas and font, in design units. */
function measureWith(ctx: CanvasRenderingContext2D): MeasureLine {
  return (e, line) => { ctx.save(); ctx.setTransform(1, 0, 0, 1, 0, 0); ctx.font = fontFor(e); const w = ctx.measureText(line).width; ctx.restore(); return w; };
}
