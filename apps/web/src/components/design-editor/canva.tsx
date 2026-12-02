'use client';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import type { CanvaExport, CanvaStatus } from '@hon/contracts';
import { CANVA_RETURN_KEY, CanvaError, type CanvaApi } from './canva-http';
import type { DesignsScope } from './http';
import s from './design-editor.module.css';

const en = {
  title: 'Canva', intro: 'Open this design in your own Canva account to keep editing it there, then bring the finished file back.',
  connect: 'Connect Canva', reconnect: 'Connect Canva again', reconnectNote: 'Canva signed you out. Connect again to keep using it.',
  connected: 'Connected to Canva as {name}.', connectedNoName: 'Connected to Canva.', disconnect: 'Disconnect',
  send: 'Open in Canva', sending: 'Sending to Canva…', saveFirst: 'Wait for the design to save, then open it in Canva.',
  sent: 'Sent to Canva. Edit it there, then download it here.', edit: 'Edit in Canva', pdf: 'Get PDF', png: 'Get PNG', getting: 'Getting the file from Canva…',
  ready: 'Ready. These links work for 24 hours:', file: 'Page {n}', sentAt: 'Sent {when}',
  busy: 'Canva is busy. Try again in a minute.', failed: 'Canva could not do that. Nothing was changed. Try again.',
  expired: 'That Canva sign-in expired. Connect again.', tooLarge: 'This design is too large to send (20 MB at most).',
  version: 'The design changed while it was being sent. Try again.', importFailed: 'Canva could not open this design.',
};
type Key = keyof typeof en;
const ko: Record<Key, string> = {
  title: 'Canva', intro: '이 디자인을 내 Canva 계정에서 열어 계속 편집하고, 완성된 파일을 다시 가져오세요.',
  connect: 'Canva 연결', reconnect: 'Canva 다시 연결', reconnectNote: 'Canva에서 로그아웃되었습니다. 계속 사용하려면 다시 연결하세요.',
  connected: '{name} 계정으로 Canva에 연결됨.', connectedNoName: 'Canva에 연결됨.', disconnect: '연결 해제',
  send: 'Canva에서 열기', sending: 'Canva로 보내는 중…', saveFirst: '디자인이 저장될 때까지 기다린 뒤 Canva에서 여세요.',
  sent: 'Canva로 보냈습니다. 그곳에서 편집한 뒤 여기서 내려받으세요.', edit: 'Canva에서 편집', pdf: 'PDF 받기', png: 'PNG 받기', getting: 'Canva에서 파일을 가져오는 중…',
  ready: '준비됨. 이 링크는 24시간 동안 유효합니다:', file: '{n}쪽', sentAt: '{when}에 보냄',
  busy: 'Canva가 바쁩니다. 잠시 후 다시 시도하세요.', failed: 'Canva에서 처리하지 못했습니다. 변경된 것은 없습니다. 다시 시도하세요.',
  expired: 'Canva 로그인이 만료되었습니다. 다시 연결하세요.', tooLarge: '디자인이 너무 커서 보낼 수 없습니다(최대 20MB).',
  version: '보내는 동안 디자인이 바뀌었습니다. 다시 시도하세요.', importFailed: 'Canva에서 이 디자인을 열지 못했습니다.',
};
const es: Record<Key, string> = {
  title: 'Canva', intro: 'Abra este diseño en su propia cuenta de Canva para seguir editándolo allí y luego traiga el archivo terminado.',
  connect: 'Conectar Canva', reconnect: 'Conectar Canva de nuevo', reconnectNote: 'Canva cerró su sesión. Conéctese de nuevo para seguir usándolo.',
  connected: 'Conectado a Canva como {name}.', connectedNoName: 'Conectado a Canva.', disconnect: 'Desconectar',
  send: 'Abrir en Canva', sending: 'Enviando a Canva…', saveFirst: 'Espere a que se guarde el diseño y luego ábralo en Canva.',
  sent: 'Enviado a Canva. Edítelo allí y luego descárguelo aquí.', edit: 'Editar en Canva', pdf: 'Obtener PDF', png: 'Obtener PNG', getting: 'Obteniendo el archivo de Canva…',
  ready: 'Listo. Estos enlaces funcionan durante 24 horas:', file: 'Página {n}', sentAt: 'Enviado {when}',
  busy: 'Canva está ocupado. Inténtelo de nuevo en un minuto.', failed: 'Canva no pudo hacerlo. No se cambió nada. Inténtelo de nuevo.',
  expired: 'El inicio de sesión de Canva caducó. Conéctese de nuevo.', tooLarge: 'Este diseño es demasiado grande para enviarlo (máximo 20 MB).',
  version: 'El diseño cambió mientras se enviaba. Inténtelo de nuevo.', importFailed: 'Canva no pudo abrir este diseño.',
};
export const CANVA_COPY = { en, ko, es } as const;
export function canvaText(language: string, key: Key, vars: Record<string, string> = {}): string {
  const table: Record<Key, string> = language.startsWith('ko') ? ko : language.startsWith('es') ? es : en;
  return table[key].replace(/\{(\w+)\}/g, (_, k: string) => vars[k] ?? '');
}
/** Plain words for a Canva refusal. */
export function canvaErrorKey(error: unknown): Key {
  const code = error instanceof CanvaError ? error.code : '';
  if (code === 'CANVA_RECONNECT_NEEDED' || code === 'CANVA_NOT_CONNECTED') return 'reconnectNote';
  if (code === 'CANVA_CONNECT_EXPIRED' || code === 'CANVA_CONNECT_REFUSED') return 'expired';
  if (code === 'CANVA_RATE_LIMITED' || code === 'CANVA_BUSY') return 'busy';
  if (code === 'CANVA_FILE_TOO_LARGE') return 'tooLarge';
  if (code === 'CREATIVE_DESIGN_VERSION_CONFLICT') return 'version';
  if (code === 'CANVA_IMPORT_FAILED') return 'importFailed';
  return 'failed';
}

/** A blank tab opened during the click, cut off from this page (no opener), or null when the browser blocks it. */
export function openBlankTab(open: (url: string, target: string) => Window | null = (u, t) => window.open(u, t)): Window | null {
  try {
    const tab = open('about:blank', '_blank');
    if (tab) tab.opener = null;
    return tab;
  } catch { return null; }
}

/**
 * The Canva box in a school's design editor. Hidden unless the server says Canva is switched on. Each person connects
 * their own Canva; HON never sees their Canva password, and the sign-in link is single use.
 */
export function CanvaPanel({ api, scope, designId, version, saved, name, language, build, storage }: {
  api: CanvaApi; scope: DesignsScope; designId: string; version: number; saved: boolean; name: string; language: string;
  /** The design as an editable PowerPoint file, made only when the person presses "Open in Canva". */
  build: () => Promise<Uint8Array>;
  storage?: Pick<Storage, 'setItem'> | null;
}): React.ReactElement | null {
  const t = useCallback((key: Key, vars?: Record<string, string>) => canvaText(language, key, vars), [language]);
  const [status, setStatus] = useState<CanvaStatus | null>(null);
  const [busy, setBusy] = useState<'CONNECT' | 'SEND' | 'EXPORT' | 'DISCONNECT' | null>(null);
  const [message, setMessage] = useState<{ key: Key; warn: boolean } | null>(null);
  const [files, setFiles] = useState<CanvaExport | null>(null);
  const alive = useRef(true);
  useEffect(() => () => { alive.current = false; }, []);
  const refresh = useCallback(async () => {
    try { const next = await api.status(scope, designId); if (alive.current) setStatus(next); }
    catch { if (alive.current) setStatus(null); }
  }, [api, scope, designId]);
  useEffect(() => { void refresh(); }, [refresh]);

  if (!status || !status.available) return null;
  const fail = (error: unknown) => { if (alive.current) setMessage({ key: canvaErrorKey(error), warn: true }); };
  const connect = async () => {
    setBusy('CONNECT'); setMessage(null);
    try {
      const started = await api.start(scope);
      try { (storage ?? window.sessionStorage).setItem(CANVA_RETURN_KEY, JSON.stringify({ ...scope, designId, at: Date.now() })); } catch { /* the page still works; it just reopens the list */ }
      window.location.assign(started.authorizeUrl);
    } catch (error) { fail(error); setBusy(null); }
  };
  const send = async () => {
    if (!saved) { setMessage({ key: 'saveFirst', warn: true }); return; }
    setBusy('SEND'); setMessage(null); setFiles(null);
    // Open the tab now, while the click still counts, so browsers do not block it; it is pointed at Canva once the
    // design is sent. If the browser refuses, the "Edit in Canva" link below still works.
    const tab = openBlankTab();
    try {
      const file = await build();
      const link = await api.send(scope, { designId, version, title: name, file });
      if (!alive.current) { tab?.close(); return; }
      setMessage({ key: 'sent', warn: false });
      if (tab && !tab.closed) tab.location.replace(link.editUrl);
      await refresh();
    } catch (error) { tab?.close(); fail(error); await refresh(); } finally { if (alive.current) setBusy(null); }
  };
  const fetchFile = async (linkId: string, format: 'pdf' | 'png') => {
    setBusy('EXPORT'); setMessage({ key: 'getting', warn: false }); setFiles(null);
    try { const out = await api.exportLink(scope, linkId, format); if (alive.current) { setFiles(out); setMessage({ key: 'ready', warn: false }); } }
    catch (error) { fail(error); await refresh(); } finally { if (alive.current) setBusy(null); }
  };
  const disconnect = async () => {
    setBusy('DISCONNECT'); setMessage(null);
    try { await api.disconnect(scope); } catch (error) { fail(error); } finally { await refresh(); if (alive.current) setBusy(null); }
  };
  const when = (iso: string) => new Intl.DateTimeFormat(language, { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(iso));
  const c = status.connection;

  return (
    <section className={s.canva} aria-label={t('title')}>
      <h3 className={s.canvaTitle}>{t('title')}</h3>
      <p className={s.meta}>{t('intro')}</p>
      {!c || c.status === 'NEEDS_RECONNECT' ? (
        <>
          {c ? <p className={s.notice} data-tone="warn">{t('reconnectNote')}</p> : null}
          <button type="button" className={s.button} disabled={busy !== null} onClick={() => void connect()}>{t(c ? 'reconnect' : 'connect')}</button>
        </>
      ) : (
        <>
          <p className={s.meta}>{c.displayName ? t('connected', { name: c.displayName }) : t('connectedNoName')}{' '}
            <button type="button" className={s.linkButton} disabled={busy !== null} onClick={() => void disconnect()}>{t('disconnect')}</button></p>
          <button type="button" className={s.button} disabled={busy !== null} onClick={() => void send()}>{busy === 'SEND' ? t('sending') : t('send')}</button>
          {status.links.length ? (
            <ul className={s.canvaLinks}>
              {status.links.map(link => (
                <li key={link.linkId}>
                  <span className={s.meta}>{t('sentAt', { when: when(link.sentAt) })}</span>{' '}
                  <a href={link.editUrl} target="_blank" rel="noopener noreferrer">{t('edit')}</a>{' '}
                  <button type="button" className={s.linkButton} disabled={busy !== null} onClick={() => void fetchFile(link.linkId, 'pdf')}>{t('pdf')}</button>{' '}
                  <button type="button" className={s.linkButton} disabled={busy !== null} onClick={() => void fetchFile(link.linkId, 'png')}>{t('png')}</button>
                </li>
              ))}
            </ul>
          ) : null}
        </>
      )}
      {message ? <p className={s.notice} data-tone={message.warn ? 'warn' : undefined} role={message.warn ? 'alert' : 'status'}>{t(message.key)}</p> : null}
      {files ? (
        <ul className={s.canvaLinks}>
          {files.urls.map((url, i) => <li key={url}><a href={url} target="_blank" rel="noopener noreferrer" download>{t('file', { n: String(i + 1) })} ({files.format.toUpperCase()})</a></li>)}
        </ul>
      ) : null}
    </section>
  );
}
