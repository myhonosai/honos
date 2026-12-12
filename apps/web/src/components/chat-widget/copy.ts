import type { Language } from '@hon/design-system';

export interface ChatWidgetCopy {
  title: string; intro: string; loading: string; unavailable: string; denied: string; stale: string; invalid: string; saved: string;
  on: string; heading: string; headingHint: string; greeting: string; greetingHint: string; save: string; saving: string;
  codeTitle: string; codeHelp: string; copy: string; copied: string; newCode: string; newCodeHelp: string; offNote: string; notLive: string; readOnly: string;
}
const en: ChatWidgetCopy = {
  title: 'Chat bubble for your own website',
  intro: 'Put a chat bubble on your own website (WordPress, Wix, Squarespace and others). Visitors type a question, and it lands here in Texts with your other chats.',
  loading: 'Loading the chat bubble…', unavailable: 'The chat bubble could not be loaded. Please try again.', denied: 'You do not have access to the chat bubble.',
  stale: 'Someone else just changed the chat bubble. The latest is shown; make your change again.', invalid: 'Check the heading (up to 80 characters) and greeting (up to 300).',
  saved: 'Saved.', on: 'Show the chat bubble on my website', heading: 'Heading', headingHint: 'Shown at the top of the chat, like "Questions? Ask us".',
  greeting: 'Greeting', greetingHint: 'The first message visitors see.', save: 'Save', saving: 'Saving…',
  codeTitle: 'Code for your website', codeHelp: 'Copy this line and paste it into your website\'s footer or an HTML/Embed block that shows on every page.',
  copy: 'Copy the code', copied: 'Copied.', newCode: 'Make a new code', newCodeHelp: 'Only if the old code was put somewhere it should not be. The old code stops working at once; chats already open carry on.',
  offNote: 'The bubble is off. Websites with the code show nothing until you turn it on.', notLive: 'Your school is not live yet, so the bubble stays hidden for now.',
  readOnly: 'Only staff who can manage chats can change this.',
};
const ko: ChatWidgetCopy = {
  title: '내 웹사이트용 채팅 버블',
  intro: '학원 웹사이트(WordPress, Wix, Squarespace 등)에 채팅 버블을 넣으세요. 방문자가 보낸 질문은 여기 문자 화면에 다른 채팅과 함께 들어옵니다.',
  loading: '채팅 버블을 불러오는 중…', unavailable: '채팅 버블을 불러오지 못했습니다. 다시 시도해 주세요.', denied: '채팅 버블에 접근할 권한이 없습니다.',
  stale: '다른 사람이 방금 채팅 버블을 바꿨습니다. 최신 내용이 표시되었으니 다시 변경해 주세요.', invalid: '제목(80자 이내)과 인사말(300자 이내)을 확인하세요.',
  saved: '저장했습니다.', on: '내 웹사이트에 채팅 버블 표시', heading: '제목', headingHint: '채팅 맨 위에 표시됩니다. 예: "궁금한 점을 물어보세요".',
  greeting: '인사말', greetingHint: '방문자가 처음 보는 메시지입니다.', save: '저장', saving: '저장 중…',
  codeTitle: '웹사이트에 넣을 코드', codeHelp: '이 한 줄을 복사해 웹사이트의 푸터나 모든 페이지에 보이는 HTML/Embed 블록에 붙여 넣으세요.',
  copy: '코드 복사', copied: '복사했습니다.', newCode: '새 코드 만들기', newCodeHelp: '이전 코드가 잘못된 곳에 쓰였을 때만 사용하세요. 이전 코드는 즉시 멈추고, 이미 진행 중인 채팅은 계속됩니다.',
  offNote: '버블이 꺼져 있습니다. 켜기 전에는 코드를 넣은 웹사이트에 아무것도 보이지 않습니다.', notLive: '학원이 아직 운영 중이 아니어서 버블이 당분간 숨겨집니다.',
  readOnly: '채팅을 관리할 수 있는 직원만 바꿀 수 있습니다.',
};
const es: ChatWidgetCopy = {
  title: 'Burbuja de chat para tu propio sitio web',
  intro: 'Pon una burbuja de chat en tu propio sitio web (WordPress, Wix, Squarespace y otros). Las preguntas de los visitantes llegan aquí, en Textos, junto con tus otros chats.',
  loading: 'Cargando la burbuja de chat…', unavailable: 'No se pudo cargar la burbuja de chat. Inténtalo de nuevo.', denied: 'No tienes acceso a la burbuja de chat.',
  stale: 'Otra persona acaba de cambiar la burbuja de chat. Se muestra lo último; vuelve a hacer tu cambio.', invalid: 'Revisa el título (hasta 80 caracteres) y el saludo (hasta 300).',
  saved: 'Guardado.', on: 'Mostrar la burbuja de chat en mi sitio web', heading: 'Título', headingHint: 'Se muestra arriba del chat, por ejemplo "¿Preguntas? Escríbenos".',
  greeting: 'Saludo', greetingHint: 'El primer mensaje que ven los visitantes.', save: 'Guardar', saving: 'Guardando…',
  codeTitle: 'Código para tu sitio web', codeHelp: 'Copia esta línea y pégala en el pie de página de tu sitio o en un bloque HTML/Embed que aparezca en todas las páginas.',
  copy: 'Copiar el código', copied: 'Copiado.', newCode: 'Crear un código nuevo', newCodeHelp: 'Solo si el código anterior se puso donde no debía. El código anterior deja de funcionar al instante; los chats abiertos continúan.',
  offNote: 'La burbuja está apagada. Los sitios con el código no muestran nada hasta que la enciendas.', notLive: 'Tu escuela aún no está activa, así que la burbuja queda oculta por ahora.',
  readOnly: 'Solo el personal que puede gestionar chats puede cambiar esto.',
};
const copy: Record<Language, ChatWidgetCopy> = { en, ko, es };
export function chatWidgetCopy(language: Language): ChatWidgetCopy { return copy[language] ?? en; }
