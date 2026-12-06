import type { EmailBlockKind } from '@hon/contracts';

/** Email designer copy (en, ko, es). ko and es are typed against en, so a missing key fails `pnpm check`. */
export interface EmailDesignerCopy {
  design: string; plain: string; modeLabel: string; plainHint: string;
  blocksTitle: string; previewTitle: string; empty: string; add: string; kinds: Record<EmailBlockKind, string>;
  moveUp: string; moveDown: string; remove: string;
  headingField: string; textField: string; labelField: string; linkField: string; linkHint: string; linkBad: string;
  pickPicture: string; pickVideo: string; noPictures: string; noVideos: string; libraryDenied: string; libraryUnavailable: string; reading: string;
  missingPicture: string; missingVideo: string; videoNote: string;
  useCheckout: string; personalLink: string; personalLinkHint: string; noCheckouts: string; checkoutsDenied: string; checkoutsUnavailable: string;
  subjectPreview: string; noSubject: string; previewNote: string;
  /** "Describe your email" (0731). {n} and {left} are filled in. */
  ai: {
    title: string; intro: string; placeholder: string; ask: string; working: string; options: string; use: string; replaces: string; used: string;
    suggests: string; pendingPicture: string; pendingVideo: string; cost: string; costNoLimit: string; included: string; off: string; forbidden: string; stopped: string;
    invalid: string; rejected: string; failed: string; busy: string; noCredits: string; unknown: string; session: string; blocks: string;
  };
}

const en: EmailDesignerCopy = {
  design: 'Design', plain: 'Plain text', modeLabel: 'How to write this email',
  plainHint: 'Plain text shows the email as written lines. Headings start with "# ", buttons look like [Label](https://link) and "---" is a divider.',
  blocksTitle: 'Email blocks', previewTitle: 'Preview', empty: 'This email is empty. Add a block to start.', add: 'Add',
  kinds: { HEADING: 'Heading', TEXT: 'Text', PICTURE: 'Picture', VIDEO: 'Video', BUTTON: 'Button', DIVIDER: 'Divider' },
  moveUp: 'Move up', moveDown: 'Move down', remove: 'Remove',
  headingField: 'Heading', textField: 'Text', labelField: 'Button words', linkField: 'Button link',
  linkHint: 'Paste a link that starts with https://, or use one of your checkout pages.', linkBad: 'The button needs a link that starts with https://.',
  pickPicture: 'Choose a picture', pickVideo: 'Choose a video', noPictures: 'No pictures yet. Upload some in Marketing > Pictures for emails.',
  noVideos: 'No ready videos yet. Upload one in Marketing > Pictures for emails.', libraryDenied: 'You can’t see the picture library.',
  libraryUnavailable: 'The picture library isn’t available right now.', reading: 'Loading…',
  missingPicture: 'Choose a picture for this block.', missingVideo: 'Choose a video for this block.',
  videoNote: 'The email shows the video’s picture. Tapping it opens the video.',
  personalLink: 'Personal link for each person', personalLinkHint: 'Fills in their name and email on the page and puts the order on their contact. People without an email get the plain link.',
  useCheckout: 'Use a checkout page', noCheckouts: 'No live checkout pages yet.', checkoutsDenied: 'You can’t see checkout pages.',
  checkoutsUnavailable: 'Checkout pages aren’t available right now.',
  subjectPreview: 'Subject', noSubject: '(no subject yet)', previewNote: 'Tags like {{first_name}} fill in for each person when it’s sent.',
  ai: {
    title: 'Describe your email', intro: 'Tell Marcus what the email is for. He writes up to three options with a subject and blocks. You add the pictures, videos and links.',
    placeholder: 'Invite parents to summer camp, kids 5 to 12, July 7 to 11, sign up by June 20', ask: 'Write with Marcus', working: 'Marcus is writing…',
    options: 'Options from Marcus', use: 'Use this option', replaces: 'Using an option replaces the subject and blocks below.',
    used: 'Option added. Choose the pictures, videos and button links, then save.', suggests: 'Marcus suggests:',
    pendingPicture: 'Picture goes here', pendingVideo: 'Video goes here', cost: 'Each AI email uses {n} creative credits. You have {left}.', costNoLimit: 'Each AI email uses {n} creative credits. Your school has no limit.',
    included: 'Included in your plan\'s AI for now.', off: 'AI email writing is not switched on yet. Nothing is sent. Add blocks yourself below.',
    forbidden: 'AI email writing needs blast sending and Marcus on your account, and the Complete plan.',
    stopped: 'AI help is paused or not available for this school right now. Nothing was sent.', invalid: 'Describe the email in up to 600 characters.',
    rejected: 'The answer was not a usable email, so nothing changed. Try saying it a little differently.',
    failed: 'Marcus could not write this. Try again, or add blocks yourself.', busy: 'That request is still being handled. Wait a moment before trying again.',
    noCredits: 'Not enough creative credits for an AI email. Nothing was sent.',
    unknown: 'The answer did not come back. It is held for HON to check and is never sent again.', session: 'Your sign-in ended. Sign in again to use AI.',
    blocks: '{n} blocks',
  },
};
const ko: EmailDesignerCopy = {
  design: '디자인', plain: '일반 텍스트', modeLabel: '이메일 작성 방식',
  plainHint: '일반 텍스트는 이메일을 줄 단위로 보여 줍니다. 제목은 "# "로 시작하고, 버튼은 [문구](https://링크), "---"는 구분선입니다.',
  blocksTitle: '이메일 블록', previewTitle: '미리 보기', empty: '이메일이 비어 있습니다. 블록을 추가해 시작하세요.', add: '추가',
  kinds: { HEADING: '제목', TEXT: '글', PICTURE: '사진', VIDEO: '동영상', BUTTON: '버튼', DIVIDER: '구분선' },
  moveUp: '위로', moveDown: '아래로', remove: '삭제',
  headingField: '제목', textField: '글', labelField: '버튼 문구', linkField: '버튼 링크',
  linkHint: 'https://로 시작하는 링크를 붙여 넣거나 결제 페이지를 고르세요.', linkBad: '버튼에는 https://로 시작하는 링크가 필요합니다.',
  pickPicture: '사진 고르기', pickVideo: '동영상 고르기', noPictures: '아직 사진이 없습니다. 마케팅 > 이메일용 사진에서 올리세요.',
  noVideos: '준비된 동영상이 없습니다. 마케팅 > 이메일용 사진에서 올리세요.', libraryDenied: '사진 보관함을 볼 권한이 없습니다.',
  libraryUnavailable: '지금은 사진 보관함을 쓸 수 없습니다.', reading: '불러오는 중…',
  missingPicture: '이 블록에 넣을 사진을 고르세요.', missingVideo: '이 블록에 넣을 동영상을 고르세요.',
  videoNote: '이메일에는 동영상 사진이 보이고, 누르면 동영상이 열립니다.',
  personalLink: '받는 사람마다 개인 링크', personalLinkHint: '페이지에 이름과 이메일을 미리 채우고 주문을 해당 연락처에 연결합니다. 이메일이 없는 사람은 일반 링크를 받습니다.',
  useCheckout: '결제 페이지 사용', noCheckouts: '아직 공개된 결제 페이지가 없습니다.', checkoutsDenied: '결제 페이지를 볼 권한이 없습니다.',
  checkoutsUnavailable: '지금은 결제 페이지를 쓸 수 없습니다.',
  subjectPreview: '제목', noSubject: '(아직 제목 없음)', previewNote: '{{first_name}} 같은 태그는 보낼 때 사람마다 채워집니다.',
  ai: {
    title: '이메일 설명하기', intro: '이메일의 목적을 Marcus에게 알려 주세요. 제목과 블록으로 된 안을 최대 세 개 써 드립니다. 사진, 동영상, 링크는 직접 넣으세요.',
    placeholder: '학부모에게 여름 캠프 안내, 5~12세, 7월 7일~11일, 6월 20일까지 신청', ask: 'Marcus에게 쓰기 요청', working: 'Marcus가 쓰는 중…',
    options: 'Marcus의 제안', use: '이 안 사용', replaces: '안을 사용하면 아래의 제목과 블록이 바뀝니다.',
    used: '안을 넣었습니다. 사진, 동영상, 버튼 링크를 고른 뒤 저장하세요.', suggests: 'Marcus 제안:',
    pendingPicture: '여기에 사진', pendingVideo: '여기에 동영상', cost: 'AI 이메일 하나에 크리에이티브 크레딧 {n}개를 씁니다. 남은 크레딧: {left}개.', costNoLimit: 'AI 이메일 하나에 크리에이티브 크레딧 {n}개를 씁니다. 이 학교는 한도가 없습니다.',
    included: '지금은 요금제의 AI에 포함되어 있습니다.', off: 'AI 이메일 쓰기가 아직 켜지지 않았습니다. 아무것도 보내지 않습니다. 아래에서 직접 블록을 추가하세요.',
    forbidden: 'AI 이메일 쓰기에는 단체 발송 권한, 계정의 Marcus, Complete 요금제가 필요합니다.',
    stopped: '지금은 이 학교에서 AI 도움이 일시 중지되었거나 사용할 수 없습니다. 아무것도 보내지 않았습니다.', invalid: '이메일을 600자 이내로 설명해 주세요.',
    rejected: '쓸 수 있는 이메일이 아니어서 아무것도 바뀌지 않았습니다. 조금 다르게 말해 보세요.',
    failed: 'Marcus가 쓰지 못했습니다. 다시 시도하거나 직접 블록을 추가하세요.', busy: '요청을 아직 처리하고 있습니다. 잠시 후 다시 시도하세요.',
    noCredits: 'AI 이메일에 쓸 크리에이티브 크레딧이 부족합니다. 아무것도 보내지 않았습니다.',
    unknown: '답이 돌아오지 않았습니다. HON이 확인할 때까지 보관되며 다시 보내지 않습니다.', session: '로그인이 끝났습니다. AI를 쓰려면 다시 로그인하세요.',
    blocks: '블록 {n}개',
  },
};
const es: EmailDesignerCopy = {
  design: 'Diseño', plain: 'Texto simple', modeLabel: 'Cómo escribir este correo',
  plainHint: 'El texto simple muestra el correo en líneas. Los títulos empiezan con "# ", los botones son [Texto](https://enlace) y "---" es un separador.',
  blocksTitle: 'Bloques del correo', previewTitle: 'Vista previa', empty: 'Este correo está vacío. Agrega un bloque para empezar.', add: 'Agregar',
  kinds: { HEADING: 'Título', TEXT: 'Texto', PICTURE: 'Foto', VIDEO: 'Video', BUTTON: 'Botón', DIVIDER: 'Separador' },
  moveUp: 'Subir', moveDown: 'Bajar', remove: 'Quitar',
  headingField: 'Título', textField: 'Texto', labelField: 'Texto del botón', linkField: 'Enlace del botón',
  linkHint: 'Pega un enlace que empiece con https:// o usa una de tus páginas de pago.', linkBad: 'El botón necesita un enlace que empiece con https://.',
  pickPicture: 'Elegir una foto', pickVideo: 'Elegir un video', noPictures: 'Aún no hay fotos. Súbelas en Marketing > Fotos para correos.',
  noVideos: 'Aún no hay videos listos. Sube uno en Marketing > Fotos para correos.', libraryDenied: 'No puedes ver la biblioteca de fotos.',
  libraryUnavailable: 'La biblioteca de fotos no está disponible ahora.', reading: 'Cargando…',
  missingPicture: 'Elige una foto para este bloque.', missingVideo: 'Elige un video para este bloque.',
  videoNote: 'El correo muestra la imagen del video. Al tocarla se abre el video.',
  personalLink: 'Enlace personal para cada persona', personalLinkHint: 'Completa su nombre y correo en la página y vincula el pedido a su contacto. Quien no tenga correo recibe el enlace normal.',
  useCheckout: 'Usar una página de pago', noCheckouts: 'Aún no hay páginas de pago publicadas.', checkoutsDenied: 'No puedes ver las páginas de pago.',
  checkoutsUnavailable: 'Las páginas de pago no están disponibles ahora.',
  subjectPreview: 'Asunto', noSubject: '(sin asunto aún)', previewNote: 'Etiquetas como {{first_name}} se llenan para cada persona al enviar.',
  ai: {
    title: 'Describe tu correo', intro: 'Dile a Marcus para qué es el correo. Escribe hasta tres opciones con asunto y bloques. Tú agregas las fotos, los videos y los enlaces.',
    placeholder: 'Invita a los padres al campamento de verano, niños de 5 a 12, del 7 al 11 de julio, inscripción antes del 20 de junio', ask: 'Escribir con Marcus', working: 'Marcus está escribiendo…',
    options: 'Opciones de Marcus', use: 'Usar esta opción', replaces: 'Usar una opción reemplaza el asunto y los bloques de abajo.',
    used: 'Opción agregada. Elige las fotos, los videos y los enlaces de los botones, y guarda.', suggests: 'Marcus sugiere:',
    pendingPicture: 'Aquí va una foto', pendingVideo: 'Aquí va un video', cost: 'Cada correo con IA usa {n} créditos creativos. Tienes {left}.', costNoLimit: 'Cada correo con IA usa {n} créditos creativos. Tu escuela no tiene límite.',
    included: 'Por ahora está incluido en la IA de tu plan.', off: 'La escritura de correos con IA aún no está activada. No se envía nada. Agrega bloques tú mismo abajo.',
    forbidden: 'Escribir correos con IA necesita permiso para enviar envíos masivos y a Marcus en tu cuenta, y el plan Complete.',
    stopped: 'La ayuda de IA está en pausa o no está disponible para esta escuela ahora. No se envió nada.', invalid: 'Describe el correo en 600 caracteres como máximo.',
    rejected: 'La respuesta no era un correo utilizable, así que nada cambió. Intenta decirlo de otra forma.',
    failed: 'Marcus no pudo escribirlo. Inténtalo de nuevo o agrega bloques tú mismo.', busy: 'Esa solicitud aún se está procesando. Espera un momento antes de volver a intentarlo.',
    noCredits: 'No hay suficientes créditos creativos para un correo con IA. No se envió nada.',
    unknown: 'La respuesta no volvió. Queda guardada para que HON la revise y nunca se vuelve a enviar.', session: 'Tu sesión terminó. Vuelve a iniciar sesión para usar la IA.',
    blocks: '{n} bloques',
  },
};

export function emailDesignerCopy(language: string): EmailDesignerCopy {
  const base = (language || 'en').toLowerCase().split('-')[0];
  return base === 'ko' ? ko : base === 'es' ? es : en;
}
