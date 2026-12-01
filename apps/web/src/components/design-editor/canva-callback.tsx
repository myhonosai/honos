'use client';
import React, { useEffect, useRef, useState } from 'react';
import { useLocale } from '../localization/provider';
import { canvaApi, readCanvaReturn, type CanvaApi } from './canva-http';
import { canvaErrorKey, canvaText } from './canva';
import s from './design-editor.module.css';

export const DESIGNS_PATH = '/staff/creative-studio/designs';
const words = {
  en: { working: 'Connecting your Canva account…', denied: 'Canva was not connected. You can try again from your design.', back: 'Back to designs' },
  ko: { working: 'Canva 계정을 연결하는 중…', denied: 'Canva가 연결되지 않았습니다. 디자인에서 다시 시도할 수 있습니다.', back: '디자인으로 돌아가기' },
  es: { working: 'Conectando su cuenta de Canva…', denied: 'Canva no se conectó. Puede intentarlo de nuevo desde su diseño.', back: 'Volver a los diseños' },
} as const;

/**
 * Reads Canva's answer from the address once, removes it from the address bar and history, and hands the code and
 * state to the school the person started from. The server checks the state is theirs, unused and under 10 minutes old.
 */
export function CanvaCallback({ api = canvaApi, search, go }: { api?: CanvaApi; search?: string; go?: (path: string) => void }): React.ReactElement {
  const { preferences } = useLocale();
  const language = preferences.language;
  const w = language.startsWith('ko') ? words.ko : language.startsWith('es') ? words.es : words.en;
  const [problem, setProblem] = useState<string | null>(null);
  const once = useRef(false);
  useEffect(() => {
    if (once.current) return; once.current = true;
    const params = new URLSearchParams(search ?? window.location.search);
    try { window.history.replaceState(null, '', '/canva-callback'); } catch { /* keep going */ }
    const code = params.get('code'), state = params.get('state');
    let back = null;
    try { back = readCanvaReturn(window.sessionStorage); } catch { back = null; }
    if (!code || !state || params.get('error') || !back) { setProblem(w.denied); return; }
    api.finish({ organizationId: back.organizationId, schoolId: back.schoolId }, { code, state }).then(
      () => (go ?? (p => window.location.replace(p)))(DESIGNS_PATH),
      error => setProblem(canvaText(language, canvaErrorKey(error))));
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <div className={s.page}>
      <p className={s.notice} data-tone={problem ? 'warn' : undefined} role={problem ? 'alert' : 'status'}>{problem ?? w.working}</p>
      {problem ? <p><a href={DESIGNS_PATH}>{w.back}</a></p> : null}
    </div>
  );
}
