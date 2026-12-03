import type { EmailBlockKind } from '@hon/contracts';

/** Email designer copy (en, ko, es). ko and es are typed against en, so a missing key fails `pnpm check`. */
export interface EmailDesignerCopy {
  design: string; plain: string; modeLabel: string; plainHint: string;
  blocksTitle: string; previewTitle: string; empty: string; add: string; kinds: Record<EmailBlockKind, string>;
  moveUp: string; moveDown: string; remove: string;
  headingField: string; textField: string; labelField: string; linkField: string; linkHint: string; linkBad: string;
  pickPicture: string; pickVideo: string; noPictures: string; noVideos: string; libraryDenied: string; libraryUnavailable: string; reading: string;
  missingPicture: string; missingVideo: string; videoNote: string;
  useCheckout: string; noCheckouts: string; checkoutsDenied: string; checkoutsUnavailable: string;
  subjectPreview: string; noSubject: string; previewNote: string;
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
  useCheckout: 'Use a checkout page', noCheckouts: 'No live checkout pages yet.', checkoutsDenied: 'You can’t see checkout pages.',
  checkoutsUnavailable: 'Checkout pages aren’t available right now.',
  subjectPreview: 'Subject', noSubject: '(no subject yet)', previewNote: 'Tags like {{first_name}} fill in for each person when it’s sent.',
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
  useCheckout: '결제 페이지 사용', noCheckouts: '아직 공개된 결제 페이지가 없습니다.', checkoutsDenied: '결제 페이지를 볼 권한이 없습니다.',
  checkoutsUnavailable: '지금은 결제 페이지를 쓸 수 없습니다.',
  subjectPreview: '제목', noSubject: '(아직 제목 없음)', previewNote: '{{first_name}} 같은 태그는 보낼 때 사람마다 채워집니다.',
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
  useCheckout: 'Usar una página de pago', noCheckouts: 'Aún no hay páginas de pago publicadas.', checkoutsDenied: 'No puedes ver las páginas de pago.',
  checkoutsUnavailable: 'Las páginas de pago no están disponibles ahora.',
  subjectPreview: 'Asunto', noSubject: '(sin asunto aún)', previewNote: 'Etiquetas como {{first_name}} se llenan para cada persona al enviar.',
};

export function emailDesignerCopy(language: string): EmailDesignerCopy {
  const base = (language || 'en').toLowerCase().split('-')[0];
  return base === 'ko' ? ko : base === 'es' ? es : en;
}
