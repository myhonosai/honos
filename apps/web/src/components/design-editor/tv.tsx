'use client';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { DESIGN_TV_SECONDS, type DesignTvAction, type DesignTvLink } from '@hon/contracts';
import { TvError, tvLinkUrl, type DesignTvApi } from './tv-http';
import type { DesignsScope } from './http';
import s from './design-editor.module.css';

/** Seconds each slide stays up on the TV. */
export const TV_SECONDS = [5, 8, 10, 15, 20, 30, 45, 60] as const;

const en = {
  title: 'Show on a TV', intro: 'Make a link for the lobby TV. Open it in the TV\'s web browser and the slides play full screen, over and over. No sign-in is needed.',
  private: 'Anyone with this link can see these slides. Do not put students\' private details on them.',
  saved: 'The TV shows the last saved version and picks up changes within two minutes.',
  seconds: 'Seconds per slide', make: 'Make a TV link', copy: 'Copy link', copied: 'Link copied.', open: 'Open', newLink: 'Make a new link', off: 'Turn off',
  newNote: 'A new link stops the old one at once.', offDone: 'The TV link is off. Any TV showing it goes dark within two minutes.',
  made: 'TV link ready.', changed: 'Timing changed. TVs pick it up within two minutes.', loading: 'Loading…',
  failed: 'That did not work. Nothing was changed. Try again.', unknown: 'We could not confirm that. Check the link below before trying again.',
  archived: 'Restore this slide show to play it on a TV.', denied: 'You can see this link but only staff who can manage designs can change it.',
};
type Key = keyof typeof en;
const ko: Record<Key, string> = {
  title: 'TV에 표시', intro: '로비 TV용 링크를 만드세요. TV 웹 브라우저에서 열면 슬라이드가 전체 화면으로 계속 반복됩니다. 로그인이 필요 없습니다.',
  private: '이 링크가 있는 사람은 누구나 이 슬라이드를 볼 수 있습니다. 학생의 개인 정보를 넣지 마세요.',
  saved: 'TV에는 마지막으로 저장된 버전이 표시되며, 변경 사항은 2분 안에 반영됩니다.',
  seconds: '슬라이드당 초', make: 'TV 링크 만들기', copy: '링크 복사', copied: '링크를 복사했습니다.', open: '열기', newLink: '새 링크 만들기', off: '끄기',
  newNote: '새 링크를 만들면 이전 링크는 바로 작동하지 않습니다.', offDone: 'TV 링크를 껐습니다. 이 링크를 표시하던 TV는 2분 안에 꺼집니다.',
  made: 'TV 링크가 준비되었습니다.', changed: '시간을 바꿨습니다. TV에는 2분 안에 반영됩니다.', loading: '불러오는 중…',
  failed: '처리하지 못했습니다. 변경된 것은 없습니다. 다시 시도하세요.', unknown: '결과를 확인하지 못했습니다. 다시 시도하기 전에 아래 링크를 확인하세요.',
  archived: 'TV에서 재생하려면 이 슬라이드 쇼를 복원하세요.', denied: '이 링크를 볼 수 있지만, 디자인 관리 권한이 있는 직원만 바꿀 수 있습니다.',
};
const es: Record<Key, string> = {
  title: 'Mostrar en un televisor', intro: 'Cree un enlace para el televisor de la recepción. Ábralo en el navegador del televisor y las diapositivas se repiten a pantalla completa. No hace falta iniciar sesión.',
  private: 'Cualquiera con este enlace puede ver estas diapositivas. No ponga datos privados de los alumnos.',
  saved: 'El televisor muestra la última versión guardada y recoge los cambios en dos minutos.',
  seconds: 'Segundos por diapositiva', make: 'Crear enlace para TV', copy: 'Copiar enlace', copied: 'Enlace copiado.', open: 'Abrir', newLink: 'Crear un enlace nuevo', off: 'Apagar',
  newNote: 'Un enlace nuevo detiene el anterior al instante.', offDone: 'El enlace de TV está apagado. Los televisores que lo muestran se apagan en dos minutos.',
  made: 'Enlace de TV listo.', changed: 'Tiempo cambiado. Los televisores lo recogen en dos minutos.', loading: 'Cargando…',
  failed: 'No funcionó. No se cambió nada. Inténtelo de nuevo.', unknown: 'No pudimos confirmarlo. Revise el enlace de abajo antes de intentarlo de nuevo.',
  archived: 'Restaure esta presentación para reproducirla en un televisor.', denied: 'Puede ver este enlace, pero solo el personal que gestiona diseños puede cambiarlo.',
};
export const TV_COPY = { en, ko, es } as const;
export function tvText(language: string, key: Key): string {
  return (language.startsWith('ko') ? ko : language.startsWith('es') ? es : en)[key];
}
/** Plain words for a failed TV command: a definite refusal changed nothing; anything else may or may not have happened. */
export function tvErrorKey(error: unknown): Key {
  if (!(error instanceof TvError)) return 'unknown';
  if (error.code === 'DESIGN_TV_NOT_A_DECK') return 'archived';
  if (error.status === 403) return 'denied';
  if (error.status >= 400 && error.status < 500) return 'failed';
  return 'unknown';
}
const newKey = (): string => globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(36).slice(2)}`;

/**
 * The "Show on a TV" box in a school's slide show editor. Hidden until the link state loads (and for people who cannot
 * read it). The TV link only shows the saved deck; nothing is sent, published or charged.
 */
export function TvPanel({ api, scope, designId, active, language, origin }: {
  api: DesignTvApi; scope: DesignsScope; designId: string; active: boolean; language: string; origin?: string;
}): React.ReactElement | null {
  const t = useCallback((key: Key) => tvText(language, key), [language]);
  const [link, setLink] = useState<DesignTvLink | null | undefined>(undefined);
  const [seconds, setSeconds] = useState<number>(DESIGN_TV_SECONDS.default);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ key: Key; warn: boolean } | null>(null);
  const alive = useRef(true);
  useEffect(() => () => { alive.current = false; }, []);
  const refresh = useCallback(async () => {
    try { const state = await api.read(scope, designId); if (alive.current) { setLink(state.link); if (state.link) setSeconds(state.link.secondsPerSlide); } }
    catch { /* no answer: the box stays as it was (hidden until a first answer) */ }
  }, [api, scope, designId]);
  useEffect(() => { void refresh(); }, [refresh]);
  if (link === undefined) return null;

  const run = async (action: DesignTvAction, next: number | null, done: Key) => {
    setBusy(true); setMessage(null);
    try {
      const r = await api.set(scope, { designId, action, secondsPerSlide: next }, newKey());
      if (!alive.current) return;
      setLink(r.state.link); setMessage({ key: done, warn: false });
    } catch (error) {
      if (!alive.current) return;
      setMessage({ key: tvErrorKey(error), warn: true });
      await refresh();
    } finally { if (alive.current) setBusy(false); }
  };
  const url = link ? tvLinkUrl(origin ?? window.location.origin, link.token) : null;
  const copy = async () => {
    if (!url) return;
    try { await navigator.clipboard.writeText(url); setMessage({ key: 'copied', warn: false }); } catch { /* the link stays visible to copy by hand */ }
  };
  const secondsPicker = (
    <label className={s.meta}>{t('seconds')}{' '}
      <select value={seconds} disabled={busy || !active} onChange={e => {
        const value = Number(e.target.value); setSeconds(value);
        if (link) void run('SECONDS', value, 'changed');
      }} data-tv-seconds>
        {TV_SECONDS.map(n => <option key={n} value={n}>{n}</option>)}
      </select>
    </label>
  );
  return (
    <section className={s.canva} aria-label={t('title')} data-tv-panel>
      <h3 className={s.canvaTitle}>{t('title')}</h3>
      <p className={s.meta}>{t('intro')}</p>
      <p className={s.notice} data-tone="warn">{t('private')}</p>
      {!active ? <p className={s.meta}>{t('archived')}</p> : null}
      {secondsPicker}
      {link && url ? (
        <>
          <input className={s.tvLink} readOnly value={url} aria-label={t('title')} onFocus={e => e.currentTarget.select()} data-tv-url />
          <div className={s.toolbar}>
            <button type="button" className={s.button} onClick={() => void copy()}>{t('copy')}</button>
            <a className={s.secondary} href={url} target="_blank" rel="noopener noreferrer">{t('open')}</a>
            <button type="button" className={s.secondary} disabled={busy || !active} onClick={() => void run('NEW', seconds, 'made')} data-tv-new>{t('newLink')}</button>
            <button type="button" className={s.secondary} disabled={busy} onClick={() => void run('OFF', null, 'offDone')} data-tv-off>{t('off')}</button>
          </div>
          <p className={s.meta}>{t('saved')} {t('newNote')}</p>
        </>
      ) : (
        <button type="button" className={s.button} disabled={busy || !active} onClick={() => void run('NEW', seconds, 'made')} data-tv-make>{t('make')}</button>
      )}
      {message ? <p className={s.notice} data-tone={message.warn ? 'warn' : undefined} role={message.warn ? 'alert' : 'status'}>{t(message.key)}</p> : null}
    </section>
  );
}
