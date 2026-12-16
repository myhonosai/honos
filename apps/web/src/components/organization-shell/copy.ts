/** Organization CRM shell words (en/ko/es). */
const COPY = {
  en: { loading: 'Opening Organization CRM…', session: 'Your session ended. Sign in again to continue.', signIn: 'Sign in',
    unavailable: 'Organization CRM could not load. Check your connection and try again.', retry: 'Try again',
    none: 'You do not run a group of locations yet. Organization CRM opens for group owners.', toSchool: 'Go to School CRM',
    choose: 'Choose an organization', linkMissing: 'That link is for a group you do not run, or one that is no longer open.', locations: (n: number) => n === 1 ? '1 location' : `${n} locations` },
  ko: { loading: '조직 CRM을 여는 중…', session: '세션이 끝났습니다. 계속하려면 다시 로그인하세요.', signIn: '로그인',
    unavailable: '조직 CRM을 불러올 수 없습니다. 연결을 확인하고 다시 시도하세요.', retry: '다시 시도',
    none: '아직 운영하는 지점 그룹이 없습니다. 조직 CRM은 그룹 소유자에게 열립니다.', toSchool: '스쿨 CRM으로 가기',
    choose: '조직 선택', linkMissing: '이 링크는 운영하지 않는 그룹이거나 더 이상 열려 있지 않은 그룹입니다.', locations: (n: number) => `지점 ${n}곳` },
  es: { loading: 'Abriendo el CRM de la organización…', session: 'Tu sesión terminó. Inicia sesión de nuevo para continuar.', signIn: 'Iniciar sesión',
    unavailable: 'No se pudo cargar el CRM de la organización. Revisa tu conexión e inténtalo de nuevo.', retry: 'Reintentar',
    none: 'Todavía no diriges un grupo de sedes. El CRM de la organización se abre para dueños de grupo.', toSchool: 'Ir al CRM escolar',
    choose: 'Elige una organización', linkMissing: 'Ese enlace es de un grupo que no diriges o que ya no está abierto.', locations: (n: number) => n === 1 ? '1 sede' : `${n} sedes` },
} as const;
export type OrganizationShellCopy = (typeof COPY)['en'];
export function organizationShellText(language: string): OrganizationShellCopy {
  const l = language.slice(0, 2).toLowerCase();
  return (l === 'ko' ? COPY.ko : l === 'es' ? COPY.es : COPY.en) as OrganizationShellCopy;
}
