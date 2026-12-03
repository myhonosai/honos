import type { Language } from '@hon/design-system';
import type { SocialMessageStatus } from '@hon/contracts';

export type SocialInboxCopy = {
  channels: string; chAll: string; chTexts: string; chFacebook: string; chInstagram: string; chWebChat: string; chEmail: string; live: string;
  socialUnavailable: string; socialNone: string; socialOpen: string; emptyChannel: string;
  kind: { FACEBOOK_DM: string; FACEBOOK_COMMENT: string; INSTAGRAM_DM: string; INSTAGRAM_COMMENT: string };
  onAccount: (name: string) => string; hiddenBadge: string; you: string;
  markRead: (n: number) => string; markedRead: string;
  reply: (name: string) => string; replyCommentHint: string; replyDmHint: string; send: string; sending: string; sent: string; notSent: string; unknownSend: string;
  notEnabled: string; inboxOff: string; windowClosed: string;
  hide: string; unhide: string; hidden: string; shown: string; hideFailed: string; hideUnknown: string;
  status: Record<SocialMessageStatus, string>; wasSent: string; wasNotSent: string; settled: string;
  counter: (n: number, max: number) => string; noMessages: string;
  denied: string; sessionEnded: string; unavailable: string; limit: string;
  refusal: Record<string, string>;
};

const en: SocialInboxCopy = {
  channels: 'Channel', chAll: 'All', chTexts: 'Texts', chFacebook: 'Facebook', chInstagram: 'Instagram', chWebChat: 'Website chat', chEmail: 'Email', live: 'Live: updates on its own',
  socialUnavailable: 'Facebook and Instagram messages could not load right now. Texts still work.',
  socialNone: 'No Facebook or Instagram messages yet. Connect a Page and turn on its inbox in Social accounts.', socialOpen: 'Social accounts',
  emptyChannel: 'Nothing here yet.',
  kind: { FACEBOOK_DM: 'Messenger', FACEBOOK_COMMENT: 'Facebook comment', INSTAGRAM_DM: 'Instagram message', INSTAGRAM_COMMENT: 'Instagram comment' },
  onAccount: name => `on ${name}`, hiddenBadge: 'Hidden', you: 'You',
  markRead: n => `Mark read (${n} new)`, markedRead: 'Marked read.',
  reply: name => `Reply to ${name}`, replyCommentHint: 'Your reply shows under their comment.', replyDmHint: 'Up to 2,000 characters. Sent from the school\'s Page.',
  send: 'Send reply', sending: 'Sending…', sent: 'Reply sent.', notSent: 'Facebook or Instagram did not take the reply. Nothing was sent; you can try again.',
  unknownSend: 'We could not confirm the reply. Press Send again: the same text will not go out twice.',
  notEnabled: 'Replying to Facebook and Instagram from HON is not turned on yet. You can read messages here and reply in the Facebook or Instagram app.',
  inboxOff: 'The inbox is off for this account. Turn it on in Social accounts to reply here.',
  windowClosed: 'Messenger and Instagram only allow a reply within 24 hours of their last message. Reply in the Facebook or Instagram app instead.',
  hide: 'Hide comment', unhide: 'Show comment', hidden: 'Comment hidden.', shown: 'Comment shown again.', hideFailed: 'Facebook or Instagram did not take that. Nothing changed.',
  hideUnknown: 'We could not confirm that. Check again in a moment.',
  status: { RECEIVED: 'Received', SENDING: 'Sending', SENT: 'Sent', FAILED: 'Not sent', UNKNOWN: 'Not confirmed' },
  wasSent: 'It was sent', wasNotSent: 'It was not sent', settled: 'Saved.',
  counter: (n, max) => `${n} / ${max}`, noMessages: 'No messages yet.',
  denied: 'You need the social inbox permission at this school.', sessionEnded: 'Your session has ended. Sign in again.',
  unavailable: 'This conversation is unavailable right now. It will try again on its own.', limit: 'Too many tries. Wait a minute and try again.',
  refusal: {
    SOCIAL_INBOX_NOT_ENABLED: 'Replying to Facebook and Instagram from HON is not turned on yet. Nothing was sent.',
    SOCIAL_INBOX_OFF: 'The inbox is off for this account. Turn it on in Social accounts first. Nothing was sent.',
    SOCIAL_REPLY_WINDOW_CLOSED: 'Messenger and Instagram allow a reply only within 24 hours of their last message. Nothing was sent.',
    SOCIAL_INBOX_STATE: 'This already moved on. It has been reloaded.', SOCIAL_VERSION_CONFLICT: 'Someone changed this conversation. It has been reloaded; try again.',
    SOCIAL_CONVERSATION_NOT_FOUND: 'That conversation is not available.', SOCIAL_MESSAGE_NOT_FOUND: 'That message is not available.',
    SOCIAL_INVALID: 'That was not accepted. Replies are plain text of 1 to 2,000 characters.', IDEMPOTENCY_KEY_REUSED: 'This could not be matched to the earlier try. Try again.',
  },
};

const ko: SocialInboxCopy = {
  channels: '채널', chAll: '전체', chTexts: '문자', chFacebook: 'Facebook', chInstagram: 'Instagram', chWebChat: '웹사이트 채팅', chEmail: '이메일', live: '실시간: 자동으로 업데이트됩니다',
  socialUnavailable: '지금은 Facebook과 Instagram 메시지를 불러올 수 없습니다. 문자는 그대로 사용할 수 있습니다.',
  socialNone: '아직 Facebook이나 Instagram 메시지가 없습니다. 소셜 계정에서 페이지를 연결하고 받은 메시지함을 켜세요.', socialOpen: '소셜 계정',
  emptyChannel: '아직 아무것도 없습니다.',
  kind: { FACEBOOK_DM: 'Messenger', FACEBOOK_COMMENT: 'Facebook 댓글', INSTAGRAM_DM: 'Instagram 메시지', INSTAGRAM_COMMENT: 'Instagram 댓글' },
  onAccount: name => `${name}에서`, hiddenBadge: '숨김', you: '나',
  markRead: n => `읽음으로 표시 (새 메시지 ${n}개)`, markedRead: '읽음으로 표시했습니다.',
  reply: name => `${name}님에게 답장`, replyCommentHint: '답장은 댓글 아래에 표시됩니다.', replyDmHint: '최대 2,000자. 학원 페이지에서 보내집니다.',
  send: '답장 보내기', sending: '보내는 중…', sent: '답장을 보냈습니다.', notSent: 'Facebook 또는 Instagram이 답장을 받지 않았습니다. 아무것도 보내지 않았으니 다시 시도할 수 있습니다.',
  unknownSend: '답장을 확인하지 못했습니다. 다시 보내기를 누르세요. 같은 내용은 두 번 보내지지 않습니다.',
  notEnabled: 'HON에서 Facebook과 Instagram에 답장하는 기능은 아직 켜지지 않았습니다. 여기서 읽고 Facebook 또는 Instagram 앱에서 답장하세요.',
  inboxOff: '이 계정의 받은 메시지함이 꺼져 있습니다. 여기서 답장하려면 소셜 계정에서 켜세요.',
  windowClosed: 'Messenger와 Instagram은 상대의 마지막 메시지 후 24시간 안에만 답장할 수 있습니다. Facebook 또는 Instagram 앱에서 답장하세요.',
  hide: '댓글 숨기기', unhide: '댓글 보이기', hidden: '댓글을 숨겼습니다.', shown: '댓글을 다시 보이게 했습니다.', hideFailed: 'Facebook 또는 Instagram이 받지 않았습니다. 바뀐 것은 없습니다.',
  hideUnknown: '확인하지 못했습니다. 잠시 후 다시 확인하세요.',
  status: { RECEIVED: '받음', SENDING: '보내는 중', SENT: '보냄', FAILED: '보내지 못함', UNKNOWN: '확인 안 됨' },
  wasSent: '보내졌음', wasNotSent: '보내지지 않았음', settled: '저장했습니다.',
  counter: (n, max) => `${n} / ${max}`, noMessages: '아직 메시지가 없습니다.',
  denied: '이 학원의 소셜 받은 메시지함 권한이 필요합니다.', sessionEnded: '세션이 끝났습니다. 다시 로그인하세요.',
  unavailable: '지금은 이 대화를 볼 수 없습니다. 자동으로 다시 시도합니다.', limit: '시도가 너무 많습니다. 1분 후 다시 시도하세요.',
  refusal: {
    SOCIAL_INBOX_NOT_ENABLED: 'HON에서 Facebook과 Instagram에 답장하는 기능은 아직 켜지지 않았습니다. 아무것도 보내지 않았습니다.',
    SOCIAL_INBOX_OFF: '이 계정의 받은 메시지함이 꺼져 있습니다. 먼저 소셜 계정에서 켜세요. 아무것도 보내지 않았습니다.',
    SOCIAL_REPLY_WINDOW_CLOSED: 'Messenger와 Instagram은 마지막 메시지 후 24시간 안에만 답장할 수 있습니다. 아무것도 보내지 않았습니다.',
    SOCIAL_INBOX_STATE: '이미 진행되었습니다. 다시 불러왔습니다.', SOCIAL_VERSION_CONFLICT: '다른 사람이 이 대화를 바꿨습니다. 다시 불러왔으니 다시 시도하세요.',
    SOCIAL_CONVERSATION_NOT_FOUND: '이 대화는 볼 수 없습니다.', SOCIAL_MESSAGE_NOT_FOUND: '이 메시지는 볼 수 없습니다.',
    SOCIAL_INVALID: '받아들여지지 않았습니다. 답장은 1~2,000자의 일반 텍스트입니다.', IDEMPOTENCY_KEY_REUSED: '이전 시도와 맞출 수 없습니다. 다시 시도하세요.',
  },
};

const es: SocialInboxCopy = {
  channels: 'Canal', chAll: 'Todo', chTexts: 'Textos', chFacebook: 'Facebook', chInstagram: 'Instagram', chWebChat: 'Chat del sitio web', chEmail: 'Correo', live: 'En vivo: se actualiza solo',
  socialUnavailable: 'Los mensajes de Facebook e Instagram no se pudieron cargar ahora. Los textos siguen funcionando.',
  socialNone: 'Todavía no hay mensajes de Facebook ni de Instagram. Conecta una página y activa su bandeja en Cuentas sociales.', socialOpen: 'Cuentas sociales',
  emptyChannel: 'Todavía no hay nada aquí.',
  kind: { FACEBOOK_DM: 'Messenger', FACEBOOK_COMMENT: 'Comentario de Facebook', INSTAGRAM_DM: 'Mensaje de Instagram', INSTAGRAM_COMMENT: 'Comentario de Instagram' },
  onAccount: name => `en ${name}`, hiddenBadge: 'Oculto', you: 'Tú',
  markRead: n => `Marcar como leído (${n} nuevos)`, markedRead: 'Marcado como leído.',
  reply: name => `Responder a ${name}`, replyCommentHint: 'Tu respuesta aparece debajo de su comentario.', replyDmHint: 'Hasta 2,000 caracteres. Se envía desde la página de la escuela.',
  send: 'Enviar respuesta', sending: 'Enviando…', sent: 'Respuesta enviada.', notSent: 'Facebook o Instagram no aceptó la respuesta. No se envió nada; puedes intentarlo de nuevo.',
  unknownSend: 'No pudimos confirmar la respuesta. Pulsa Enviar de nuevo: el mismo texto no saldrá dos veces.',
  notEnabled: 'Responder a Facebook e Instagram desde HON todavía no está activado. Puedes leer aquí y responder en la app de Facebook o Instagram.',
  inboxOff: 'La bandeja está apagada para esta cuenta. Actívala en Cuentas sociales para responder aquí.',
  windowClosed: 'Messenger e Instagram solo permiten responder dentro de las 24 horas de su último mensaje. Responde en la app de Facebook o Instagram.',
  hide: 'Ocultar comentario', unhide: 'Mostrar comentario', hidden: 'Comentario oculto.', shown: 'Comentario visible otra vez.', hideFailed: 'Facebook o Instagram no lo aceptó. No cambió nada.',
  hideUnknown: 'No pudimos confirmarlo. Vuelve a mirar en un momento.',
  status: { RECEIVED: 'Recibido', SENDING: 'Enviando', SENT: 'Enviado', FAILED: 'No enviado', UNKNOWN: 'Sin confirmar' },
  wasSent: 'Sí se envió', wasNotSent: 'No se envió', settled: 'Guardado.',
  counter: (n, max) => `${n} / ${max}`, noMessages: 'Todavía no hay mensajes.',
  denied: 'Necesitas el permiso de bandeja social en esta escuela.', sessionEnded: 'Tu sesión terminó. Inicia sesión de nuevo.',
  unavailable: 'Esta conversación no está disponible ahora. Lo intentará de nuevo sola.', limit: 'Demasiados intentos. Espera un minuto y vuelve a intentarlo.',
  refusal: {
    SOCIAL_INBOX_NOT_ENABLED: 'Responder a Facebook e Instagram desde HON todavía no está activado. No se envió nada.',
    SOCIAL_INBOX_OFF: 'La bandeja está apagada para esta cuenta. Actívala primero en Cuentas sociales. No se envió nada.',
    SOCIAL_REPLY_WINDOW_CLOSED: 'Messenger e Instagram solo permiten responder dentro de las 24 horas de su último mensaje. No se envió nada.',
    SOCIAL_INBOX_STATE: 'Esto ya avanzó. Se volvió a cargar.', SOCIAL_VERSION_CONFLICT: 'Alguien cambió esta conversación. Se volvió a cargar; inténtalo de nuevo.',
    SOCIAL_CONVERSATION_NOT_FOUND: 'Esa conversación no está disponible.', SOCIAL_MESSAGE_NOT_FOUND: 'Ese mensaje no está disponible.',
    SOCIAL_INVALID: 'No se aceptó. Las respuestas son texto simple de 1 a 2,000 caracteres.', IDEMPOTENCY_KEY_REUSED: 'No se pudo relacionar con el intento anterior. Inténtalo de nuevo.',
  },
};

const copy: Record<Language, SocialInboxCopy> = { en, ko, es };
export function socialInboxCopy(language: Language): SocialInboxCopy { return copy[language] ?? en; }
