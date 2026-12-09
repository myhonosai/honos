import type { HonDemoLanguage } from '@hon/contracts';

/** /demo wording (en / ko / es). The text-box wording is the consent disclosure HON_DEMO_DISCLOSURE_VERSION names. */
const en = {
  kicker: 'HON OS', title: 'Book a demo', intro: 'Tell us about your school. HON will email you to pick a time for a live walkthrough.',
  fullName: 'Your name', schoolName: 'School name', email: 'Email', phone: 'Mobile number (optional)', phoneHelp: 'US or Canada, for example (626) 555-0100.',
  students: 'How many students? (optional)', studentsAny: 'Choose…', UNDER_50: 'Under 50', FROM_50_TO_150: '50 to 150', FROM_150_TO_300: '150 to 300', OVER_300: 'Over 300',
  software: 'What do you use now? (optional)', note: 'Anything we should know? (optional)',
  emailOptIn: 'Email me HON OS news and offers. I can unsubscribe any time.',
  textOptIn: 'Text me about my demo. Up to 4 messages. Message and data rates may apply. Reply STOP to stop, HELP for help.',
  textNeedsPhone: 'Add a mobile number to get texts.',
  privacy: 'HON uses these details to set up your demo. See our', privacyLink: 'privacy policy', send: 'Request my demo', sending: 'Sending…',
  accepted: 'Thank you! HON has your request and will email you within one business day.',
  invalid: 'Please check your name, school name, email and mobile number.', rateLimited: 'Too many tries. Please try again in an hour.',
  unknown: "We couldn't confirm it was sent. Press the button again; it can't be sent twice.", language: 'Language',
};
type Key = keyof typeof en;
const ko: Record<Key, string> = {
  kicker: 'HON OS', title: '데모 신청', intro: '학교에 대해 알려 주세요. HON이 이메일로 라이브 데모 시간을 정해 드립니다.',
  fullName: '이름', schoolName: '학교 이름', email: '이메일', phone: '휴대폰 번호 (선택)', phoneHelp: '미국 또는 캐나다 번호, 예: (626) 555-0100.',
  students: '학생 수 (선택)', studentsAny: '선택…', UNDER_50: '50명 미만', FROM_50_TO_150: '50~150명', FROM_150_TO_300: '150~300명', OVER_300: '300명 초과',
  software: '현재 사용하는 프로그램 (선택)', note: '알려 주실 내용 (선택)',
  emailOptIn: 'HON OS 소식과 혜택을 이메일로 받겠습니다. 언제든지 수신 거부할 수 있습니다.',
  textOptIn: '데모 관련 문자를 받겠습니다. 최대 4건. 메시지 및 데이터 요금이 부과될 수 있습니다. 중단하려면 STOP, 도움말은 HELP로 답장하세요.',
  textNeedsPhone: '문자를 받으려면 휴대폰 번호를 입력하세요.',
  privacy: 'HON은 이 정보를 데모 준비에만 사용합니다. 자세한 내용:', privacyLink: '개인정보 처리방침', send: '데모 신청하기', sending: '보내는 중…',
  accepted: '감사합니다! HON이 신청을 받았으며 영업일 기준 하루 안에 이메일로 연락드립니다.',
  invalid: '이름, 학교 이름, 이메일, 휴대폰 번호를 확인해 주세요.', rateLimited: '시도가 너무 많습니다. 한 시간 후 다시 시도해 주세요.',
  unknown: '전송 여부를 확인하지 못했습니다. 버튼을 다시 누르세요. 두 번 접수되지 않습니다.', language: '언어',
};
const es: Record<Key, string> = {
  kicker: 'HON OS', title: 'Reserve una demo', intro: 'Cuéntenos sobre su escuela. HON le escribirá por correo para elegir un horario para la demostración en vivo.',
  fullName: 'Su nombre', schoolName: 'Nombre de la escuela', email: 'Correo electrónico', phone: 'Celular (opcional)', phoneHelp: 'EE. UU. o Canadá, por ejemplo (626) 555-0100.',
  students: '¿Cuántos alumnos? (opcional)', studentsAny: 'Elija…', UNDER_50: 'Menos de 50', FROM_50_TO_150: '50 a 150', FROM_150_TO_300: '150 a 300', OVER_300: 'Más de 300',
  software: '¿Qué usa ahora? (opcional)', note: '¿Algo que debamos saber? (opcional)',
  emailOptIn: 'Envíenme noticias y ofertas de HON OS por correo. Puedo darme de baja cuando quiera.',
  textOptIn: 'Envíenme textos sobre mi demo. Hasta 4 mensajes. Pueden aplicarse tarifas de mensajes y datos. Responda STOP para detener, HELP para ayuda.',
  textNeedsPhone: 'Agregue un celular para recibir textos.',
  privacy: 'HON usa estos datos para preparar su demo. Vea nuestra', privacyLink: 'política de privacidad', send: 'Solicitar mi demo', sending: 'Enviando…',
  accepted: '¡Gracias! HON recibió su solicitud y le escribirá en un día hábil.',
  invalid: 'Revise su nombre, el nombre de la escuela, el correo y el celular.', rateLimited: 'Demasiados intentos. Inténtelo de nuevo en una hora.',
  unknown: 'No pudimos confirmar el envío. Presione el botón otra vez; no se enviará dos veces.', language: 'Idioma',
};
export type DemoKey = Key;
export const demoText = (language: HonDemoLanguage, key: Key): string => (language === 'ko' ? ko : language === 'es' ? es : en)[key];
