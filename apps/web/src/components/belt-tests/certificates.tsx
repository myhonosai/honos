'use client';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import type { CreativeDesignDocument } from '@hon/contracts';
import { useLocale } from '../localization/provider';
import { useSchoolShell } from '../school-shell/context';
import { onShellPrivacyEvent } from '../school-shell/privacy';
import { brandingApi } from '../school-branding/http';
import { CertificatePrint } from '../design-editor/certificate-print';
import { CERTIFICATE_FONTS, CERTIFICATE_TEMPLATE_IDS, certificateDocument, certificateStyle, certificateWords, uploadedCertificateDocument, type CertificateTemplateId } from '../design-editor/certificate-templates';
import { Preview } from '../design-editor/gallery';
import { loadDesignFonts } from '../design-editor/fonts';
import { DesignsAccessError, DesignsRefusal, addDesignPhoto, saveDesign, type DesignsScope } from '../design-editor/http';
import { preparePhoto } from '../design-editor/photos';
import { NO_BRAND, type Brand } from '../design-editor/templates';
import base from '../school-calendar/school-calendar.module.css';
import s from './belt-tests.module.css';
import g from '../design-editor/design-editor.module.css';

/**
 * Belt certificates (0757), a merge flow: 1) choose a design: one of six ready looks, your own uploaded certificate (a PNG
 * or JPG; the fields are placed on top and can be moved in the editor), or design one in HON's editor; 2) pick a test,
 * tick the students and download one PDF, one page per student. Making a design saves an ordinary Creative Studio design
 * (creative.design.manage, checked by the server); printing sends and saves nothing. The older certificate record form
 * stays one link away.
 */
const WORDS = {
  en: {
    title: 'Belt certificates', intro: 'Choose a certificate design, then merge the students from a test and download one PDF to print.',
    step1: '1. Choose a design', step2: '2. Merge students and download',
    templates: 'Start from a ready look', use: 'Use this look', upload: 'Upload your own design', uploadHint: 'A PNG or JPG of your certificate (landscape, 11 x 8.5 in). We place Student name, New rank, Instructor and Date on top; open it in the editor to move them onto your lines.',
    pick: 'Choose a picture', inHon: 'Design it in HON', inHonHint: 'Open the design editor to change words, colors, pictures and where each field goes.',
    openEditor: 'Open the chosen design in the editor', newBlank: 'Start a blank certificate in the editor',
    making: 'Making your design…', made: '“{name}” is ready and chosen below.', uploaded: 'Your design is ready and chosen below. Open it in the editor to move the fields if needed.',
    tooBig: 'This picture could not be made small enough. Try a smaller JPG.', notPicture: 'Choose a PNG or JPG picture.',
    denied: 'You need permission to make designs at this school. You can still print with a design someone made.', failed: 'This did not save. Try again.',
    records: 'Certificate records', recordsHint: 'Keep a formal record of an issued certificate (older form).',
    uploadName: 'My certificate design',
  },
  ko: {
    title: '승급 증서', intro: '증서 디자인을 고른 다음 심사의 수련생을 합쳐 PDF 하나로 내려받아 인쇄하세요.',
    step1: '1. 디자인 고르기', step2: '2. 수련생 합치고 내려받기',
    templates: '준비된 디자인으로 시작', use: '이 디자인 사용', upload: '내 디자인 올리기', uploadHint: '증서의 PNG 또는 JPG (가로, 11 x 8.5인치). 수련생 이름, 새 띠, 사범, 날짜를 위에 넣어 드립니다. 편집기에서 열어 위치를 옮기세요.',
    pick: '사진 고르기', inHon: 'HON에서 디자인하기', inHonHint: '디자인 편집기를 열어 글자, 색, 사진, 각 항목의 위치를 바꾸세요.',
    openEditor: '고른 디자인을 편집기에서 열기', newBlank: '편집기에서 빈 증서 시작',
    making: '디자인을 만드는 중…', made: '“{name}”이(가) 준비되어 아래에서 선택되었습니다.', uploaded: '디자인이 준비되어 아래에서 선택되었습니다. 필요하면 편집기에서 항목 위치를 옮기세요.',
    tooBig: '사진을 충분히 작게 만들지 못했습니다. 더 작은 JPG로 해 보세요.', notPicture: 'PNG 또는 JPG 사진을 고르세요.',
    denied: '이 도장에서 디자인을 만들 권한이 없습니다. 다른 사람이 만든 디자인으로 인쇄할 수는 있습니다.', failed: '저장하지 못했습니다. 다시 시도하세요.',
    records: '증서 기록', recordsHint: '발급한 증서의 공식 기록을 남깁니다 (이전 양식).',
    uploadName: '내 증서 디자인',
  },
  es: {
    title: 'Certificados de cinturón', intro: 'Elige un diseño de certificado, combina a los alumnos de un examen y descarga un PDF para imprimir.',
    step1: '1. Elige un diseño', step2: '2. Combina alumnos y descarga',
    templates: 'Empieza con un estilo listo', use: 'Usar este estilo', upload: 'Sube tu propio diseño', uploadHint: 'Un PNG o JPG de tu certificado (horizontal, 11 x 8.5 in). Ponemos Nombre del alumno, Nuevo grado, Instructor y Fecha encima; ábrelo en el editor para moverlos a tus líneas.',
    pick: 'Elegir imagen', inHon: 'Diséñalo en HON', inHonHint: 'Abre el editor para cambiar textos, colores, fotos y dónde va cada campo.',
    openEditor: 'Abrir el diseño elegido en el editor', newBlank: 'Empezar un certificado en blanco en el editor',
    making: 'Creando tu diseño…', made: '“{name}” está listo y elegido abajo.', uploaded: 'Tu diseño está listo y elegido abajo. Ábrelo en el editor para mover los campos si hace falta.',
    tooBig: 'No se pudo reducir la imagen lo suficiente. Prueba un JPG más pequeño.', notPicture: 'Elige una imagen PNG o JPG.',
    denied: 'Necesitas permiso para crear diseños en esta escuela. Aún puedes imprimir con un diseño que otra persona hizo.', failed: 'No se guardó. Inténtalo de nuevo.',
    records: 'Registros de certificados', recordsHint: 'Guarda un registro formal de un certificado emitido (formulario anterior).',
    uploadName: 'Mi diseño de certificado',
  },
} as const;
type Key = keyof typeof WORDS.en;
export function certificateStudioText(language: string, key: Key, vars: Record<string, string> = {}): string {
  const table = (WORDS as Record<string, Record<Key, string>>)[language.slice(0, 2)] ?? WORDS.en;
  return table[key].replace(/\{(\w+)\}/g, (whole, name: string) => vars[name] ?? whole);
}
/** The name a template design gets: “Belt certificate · Classic”. */
export function templateDesignName(language: string, id: CertificateTemplateId): string {
  const w = certificateWords(language);
  return `${w.name} · ${w.styles[certificateStyle(id)]}`;
}

export type CertificateStudioApi = Readonly<{
  save: typeof saveDesign; addPhoto: typeof addDesignPhoto;
  brand: (scope: DesignsScope, signal: AbortSignal, owned: () => boolean) => Promise<Brand>;
  prepare: (file: File) => Promise<Awaited<ReturnType<typeof preparePhoto>>>;
}>;
const API: CertificateStudioApi = {
  save: saveDesign, addPhoto: addDesignPhoto,
  brand: async (scope, signal, owned) => { const b = await brandingApi.read(scope, signal, owned); return { accent: b.accentColor ? b.accentColor.toUpperCase() : null, contactLine: b.contactLine }; },
  prepare: async (file) => { const bitmap = await createImageBitmap(file); try { return await preparePhoto(bitmap, file.type); } finally { bitmap.close(); } },
};

export function CertificateStudio({ initialTestId = '', api = API }: { initialTestId?: string; api?: CertificateStudioApi }): React.ReactElement {
  const { preferences } = useLocale();
  const language = preferences.language;
  const t = (key: Key, vars?: Record<string, string>) => certificateStudioText(language, key, vars);
  const shell = useSchoolShell();
  const selection = shell.phase === 'READY' ? shell.selection : null;
  const scope: DesignsScope | null = useMemo(() => selection ? { organizationId: selection.organizationId, schoolId: selection.schoolId } : null,
    [selection?.organizationId, selection?.schoolId]); // eslint-disable-line react-hooks/exhaustive-deps
  const [brand, setBrand] = useState<Brand>(NO_BRAND);
  const [fontsReady, setFontsReady] = useState(0);
  const [chosen, setChosen] = useState('');
  const [reload, setReload] = useState(0);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<{ text: string; error?: boolean } | null>(null);
  const generation = useRef(0), kept = useRef<{ what: string; key: string } | null>(null);
  const file = useRef<HTMLInputElement | null>(null);

  useEffect(() => onShellPrivacyEvent(() => { ++generation.current; kept.current = null; setChosen(''); setNotice(null); setBrand(NO_BRAND); }), []);
  useEffect(() => { let alive = true; void loadDesignFonts(CERTIFICATE_FONTS).then(r => { if (alive && r.length) setFontsReady(n => n + 1); }); return () => { alive = false; }; }, []);
  useEffect(() => {
    if (!scope) return;
    const current = generation.current, abort = new AbortController(), owned = () => current === generation.current && !abort.signal.aborted;
    api.brand(scope, AbortSignal.any([abort.signal, AbortSignal.timeout(15000)]), owned).then(b => { if (owned()) setBrand(b); }, () => {});
    return () => abort.abort();
  }, [scope]); // eslint-disable-line react-hooks/exhaustive-deps

  const keyFor = (what: string) => { if (kept.current?.what !== what) kept.current = { what, key: globalThis.crypto.randomUUID() }; return kept.current.key; };
  const make = async (what: string, name: string, doc: () => Promise<CreativeDesignDocument | null>, done: (name: string) => string) => {
    if (!scope || busy) return;
    const current = generation.current;
    setBusy(true); setNotice({ text: t('making') });
    try {
      const document = await doc();
      if (!document) return;
      const receipt = await api.save(scope, { designId: null, expectedVersion: 0, name, sizeCode: 'CERTIFICATE_LETTER', document }, keyFor(what));
      kept.current = null;
      if (current !== generation.current) return;
      setChosen(receipt.design.designId); setReload(n => n + 1); setNotice({ text: done(receipt.design.name) });
    } catch (error) {
      if (error instanceof DesignsAccessError || error instanceof DesignsRefusal) kept.current = null;
      if (current === generation.current) setNotice({ text: t(error instanceof DesignsAccessError ? 'denied' : 'failed'), error: true });
    } finally { if (current === generation.current) setBusy(false); }
  };
  const pickTemplate = (id: CertificateTemplateId) => void make(`template:${id}`, templateDesignName(language, id),
    async () => certificateDocument(id, 'CERTIFICATE_LETTER', language, brand), (name) => t('made', { name }));
  const upload = (picked: File) => {
    if (!/^image\/(png|jpeg)$/.test(picked.type)) { setNotice({ text: t('notPicture'), error: true }); return; }
    void make(`upload:${picked.name}:${picked.size}:${picked.lastModified}`, t('uploadName'), async () => {
      const photo = await api.prepare(picked);
      if (!photo) { setNotice({ text: t('tooBig'), error: true }); return null; }
      const added = await api.addPhoto(scope!, { mediaType: photo.mediaType, data: photo.data }, keyFor(`photo:${picked.name}:${picked.size}:${picked.lastModified}`));
      kept.current = null;
      return uploadedCertificateDocument(added.photo.photoId, language);
    }, () => t('uploaded'));
  };

  return <section className={s.page} data-testid="certificate-studio">
    <h1 className={base.title ?? undefined}>{t('title')}</h1>
    <p className={base.intro}>{t('intro')}</p>
    {notice ? <div className={base.notice} role={notice.error ? 'alert' : 'status'} data-testid="certificate-studio-message"><p>{notice.text}</p></div> : null}

    <div className={s.panel} data-testid="certificate-step-design">
      <h2>{t('step1')}</h2>
      <h3 className={s.label}>{t('templates')}</h3>
      <div className={g.galleryGrid} style={{ maxHeight: 'none' }}>
        {CERTIFICATE_TEMPLATE_IDS.map(id => <div key={id} className={g.tile} data-template={id}>
          <Preview id={id} code="CERTIFICATE_LETTER" language={language} brand={brand} fontsReady={fontsReady} />
          <span className={g.tileLabel}>{certificateWords(language).styles[certificateStyle(id)]}</span>
          <button type="button" className={base.secondary} disabled={busy || !scope} onClick={() => pickTemplate(id)}
            aria-label={`${t('use')}: ${certificateWords(language).styles[certificateStyle(id)]}`}>{t('use')}</button>
        </div>)}
      </div>
      <div className={s.row} style={{ alignItems: 'start' }}>
        <div className={s.grow}>
          <h3 className={s.label}>{t('upload')}</h3>
          <p className={base.meta}>{t('uploadHint')}</p>
          <input ref={file} type="file" accept="image/png,image/jpeg" hidden data-testid="certificate-upload"
            onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ''; if (f) upload(f); }}/>
          <button type="button" className={base.primary} disabled={busy || !scope} onClick={() => file.current?.click()}>{t('pick')}</button>
        </div>
        <div className={s.grow}>
          <h3 className={s.label}>{t('inHon')}</h3>
          <p className={base.meta}>{t('inHonHint')}</p>
          <div className={s.links}>
            {chosen ? <a className={base.secondary} href={`/staff/creative-studio/designs?open=${encodeURIComponent(chosen)}`}>{t('openEditor')}</a> : null}
            <a className={base.secondary} href="/staff/creative-studio/designs">{t('newBlank')}</a>
          </div>
        </div>
      </div>
    </div>

    <div className={s.panel} data-testid="certificate-step-merge">
      <h2>{t('step2')}</h2>
      <CertificatePrint embedded initialDesignId={chosen} initialTestId={initialTestId} reloadKey={reload} onDesign={setChosen} />
    </div>

    <p className={base.meta}><a href="/staff/testing/certificates/records">{t('records')}</a> · {t('recordsHint')}</p>
  </section>;
}
