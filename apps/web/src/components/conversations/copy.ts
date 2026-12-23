import type { Language } from '@hon/design-system';
import type { ConversationDeliveryState } from '@hon/contracts';

export type ConversationsCopy = {
  title: string; intro: string; chooseSchool: string; loading: string; hidden: string; show: string; refresh: string;
  deniedTitle: string; denied: string; sessionEnded: string; unavailable: string; unknownSend: string; unknownUpdate: string;
  inbox: string; unread: (n: number) => string; empty: string; emptyFiltered: string; more: string;
  filterStatus: string; statusOpen: string; statusClosed: string; statusAll: string; unreadOnly: string; search: string; searchHint: string; apply: string;
  unknownContact: string; theyWrote: string; youReplied: string; media: (n: number) => string; closedBadge: string; newBadge: (n: number) => string;
  thread: (name: string) => string; older: string; contact: string; staff: string; you: string;
  person: string; noPerson: string; twoPeople: (n: number) => string; lead: string; noLead: string; appointment: string; noAppointment: string;
  consent: string; consentIn: string; consentOut: string; consentNone: string; noSender: string; openLeads: string; openPeople: string;
  markRead: (n: number) => string; markedRead: string; close: string; reopen: string; closed: string; reopened: string;
  tags: string; tagsHint: string; saveTags: string; tagsSaved: string;
  reply: (name: string) => string; replyHint: string; send: string; sending: string; queued: string; cannotReply: string; readOnly: string;
  counter: (n: number, max: number) => string;
  back: string; showContact: string; hideContact: string; segments: (n: number) => string; insertTag: string; history: string; noMessages: string; pickConversation: string;
  visitor: string; visitorEmail: string; visitorPhone: string; notGiven: string; visitorNote: string;
  possibleMatch: (name: string, by: 'EMAIL' | 'MOBILE') => string; linkMatch: string; linked: string; unknownLink: string;
  webChatOff: string; webChatSent: string; webChatHint: string;
  /** 0814 Chad on this conversation. */
  chad: { title: string; needsStaff: string; staffMode: string; aiMode: string; takeOver: string; handBack: string; tookOver: string; handedBack: string;
    suggests: string; useReply: string; dismiss: string; dismissed: string; unknown: string; reason: Record<string, string> };
  delivery: Record<ConversationDeliveryState, string>;
  refusal: Record<string, string>;
};

const en: ConversationsCopy = {
  title: 'Inbox', chooseSchool: 'Choose a school to see its conversations.',
  intro: 'Texts to your school number and Facebook and Instagram messages, in one place. Email has its own page.',
  loading: 'Loading conversations…', hidden: 'Conversations are hidden.', show: 'Show conversations', refresh: 'Refresh',
  deniedTitle: 'Not available for your role', denied: 'You need the conversations permission at this school.', sessionEnded: 'Your session has ended. Sign in again.',
  unavailable: 'Conversations are unavailable right now. Try again in a moment.',
  unknownSend: 'We could not confirm the reply. It may or may not be queued. Refresh before sending again; sending the same text again will not send it twice.',
  unknownUpdate: 'We could not confirm the change. It may have been saved. Refresh to see the current state.',
  inbox: 'Inbox', unread: n => (n === 1 ? '1 unread' : `${n} unread`), empty: 'No messages yet. Texts to the school number and Facebook or Instagram messages show up here.', emptyFiltered: 'No conversations match these filters.', more: 'Show more',
  filterStatus: 'Status', statusOpen: 'Open', statusClosed: 'Closed', statusAll: 'All', unreadOnly: 'Unread only', search: 'Search', searchHint: 'Name, number or tag', apply: 'Apply',
  unknownContact: 'Unknown number', theyWrote: 'They wrote', youReplied: 'School replied', media: n => (n === 1 ? '1 picture' : `${n} pictures`), closedBadge: 'Closed', newBadge: n => `${n} new`,
  thread: name => `Conversation with ${name}`, older: 'Show earlier messages', contact: 'Contact', staff: 'School staff', you: 'You',
  person: 'Person', noPerson: 'Not linked to a person yet.', twoPeople: n => `${n} people at this school have this number, so HON did not pick one.`,
  lead: 'Lead', noLead: 'No open lead.', appointment: 'Next appointment', noAppointment: 'None booked.',
  consent: 'Texting consent', consentIn: 'Agreed to texts', consentOut: 'Opted out', consentNone: 'Not recorded', noSender: 'This school has no active texting number yet.',
  openLeads: 'Open Leads', openPeople: 'Open People',
  markRead: n => `Mark read (${n} new)`, markedRead: 'Marked read.', close: 'Close conversation', reopen: 'Reopen', closed: 'Conversation closed.', reopened: 'Conversation reopened.',
  tags: 'Tags', tagsHint: 'Up to 10, separated by commas', saveTags: 'Save tags', tagsSaved: 'Tags saved.',
  reply: name => `Reply to ${name}`, replyHint: 'Plain text, up to 1,600 characters. Long texts go out in several parts.', send: 'Send reply', sending: 'Sending…',
  queued: 'Reply queued. It is sent from the school number once the delivery checks pass.',
  cannotReply: 'Replies need a linked person who agreed to texts and an active school number.', readOnly: 'You can read conversations. Changing them needs the manage permission.',
  counter: (n, max) => `${n} / ${max}`,
  visitor: 'Website visitor', visitorEmail: 'Email', visitorPhone: 'Mobile', notGiven: 'Not given',
  visitorNote: 'What the visitor typed in the website chat. HON has not checked it.',
  possibleMatch: (name, by) => `Possible match: ${name} has the same ${by === 'EMAIL' ? 'email' : 'mobile number'}. Link only if you are sure it is them.`,
  linkMatch: 'Link to this person', linked: 'Linked.', unknownLink: 'We could not confirm the link. Refresh to see the current state.',
  webChatOff: 'Website chat is off (the Chat section was removed from the published website), so replies cannot reach the visitor.',
  webChatSent: 'Reply sent. It shows in the visitor’s chat window on your website.', webChatHint: 'Shows in the visitor’s chat window. No text or email is sent.',
  delivery: { QUEUED: 'Queued', CANCELLED: 'Cancelled', PENDING: 'Waiting to send', SENDING: 'Sending', ACCEPTED: 'Sent', DELIVERED: 'Delivered', BOUNCED: 'Not delivered', FAILED: 'Failed', SUPPRESSED: 'Not sent (opted out or quiet hours)', UNKNOWN: 'Unknown' },
  chad: { title: 'Chad (AI)', needsStaff: 'Chad handed this conversation to staff.', staffMode: 'Staff have taken over. Chad will not send replies here until handed back, but may still suggest one.',
    aiMode: 'Chad answers new messages here when Conversation AI is on for this channel.', takeOver: 'Take over', handBack: 'Hand back to Chad',
    tookOver: 'You took over. Chad will not answer here.', handedBack: 'Handed back to Chad.', suggests: 'Chad suggests this reply',
    useReply: 'Use this reply', dismiss: 'Dismiss', dismissed: 'Suggestion dismissed.', unknown: 'We could not confirm that change. Refresh to see the current state.',
    reason: { NOT_AUTOMATIC: 'This channel is set to Assist.', AUDIENCE_LIMITED: 'Chad only suggests replies for this contact’s group (new people or members).', AUTO_SEND_OFF: 'Automatic sending is off for this school.', NEEDS_STAFF: 'Chad thinks a person should answer.',
      HANDOFF_WORD: 'The message used a hand-off word.', STAFF_TAKEOVER: 'Staff took over.', TOO_LONG: 'The reply was too long to send.',
      GUARD_LINK: 'It has a link, so a person checks it first.', GUARD_EMAIL: 'It has an email address, so a person checks it first.',
      GUARD_PHONE: 'It has a phone number, so a person checks it first.', GUARD_MONEY: 'It mentions money, so a person checks it first.',
      STREAK: 'Chad has replied 5 times in a row.', NOT_LINKED: 'Not linked to a person yet.', ADDRESS_MISMATCH: 'The number does not match the linked person.',
      MINOR: 'The person is under 18.', NO_SENDER: 'No active texting number.', NO_CONSENT: 'No texting consent.', CHAT_OFF: 'Website chat is off.' } },
  refusal: {
    CHAD_REPLY_NOT_FOUND: 'That suggested reply is no longer waiting.',
    CONVERSATION_CHAT_OFF: 'Website chat is off, so the reply was not sent. Add the Chat section back to the website and publish to turn it on.',
    VALIDATION_FAILED: 'That was not accepted. Replies are plain text of 1 to 1,600 characters; tags are letters, numbers, spaces or dashes.',
    CONVERSATION_NOT_FOUND: 'That conversation is not available.', CONVERSATION_VERSION_CONFLICT: 'The conversation changed. It has been reloaded; try again.',
    IDEMPOTENCY_KEY_REUSED: 'This could not be matched to the earlier attempt. Refresh and try again.',
    CONVERSATION_NOT_LINKED: 'Link this conversation to a person, or create a lead from it, before replying.',
    CONVERSATION_ADDRESS_MISMATCH: 'The linked person’s mobile number is not this conversation’s number.',
    CONVERSATION_NO_SENDER: 'This school has no active texting number yet.',
    CONVERSATION_CONSENT_REQUIRED: 'This person has not agreed to receive texts from the school. Record their texting consent first.',
    CONVERSATION_CHANNEL_UNSUPPORTED: 'Replies on this channel are not available yet.',
    CONVERSATION_ASSIGNEE_INVALID: 'That staff member cannot see conversations at this school.',
    CONVERSATION_LINK_INVALID: 'That person or lead does not belong to this conversation’s number at this school.',
    CONVERSATION_ALREADY_LINKED: 'This conversation is already linked to a person.',
    CONVERSATION_PIPELINE_INVALID: 'Choose an open stage of one of this school’s pipelines.',
  },
  back: 'Back', showContact: 'Contact details', hideContact: 'Hide details', segments: n => (n === 1 ? '1 text' : `${n} texts`), insertTag: 'Insert', history: 'All messages with this person', noMessages: 'No messages yet.', pickConversation: 'Pick a conversation on the left.',
};

const ko: ConversationsCopy = {
  title: '받은 메시지함', chooseSchool: '대화를 보려면 학교를 선택하세요.',
  intro: '학교 번호로 온 문자와 Facebook, Instagram 메시지를 한곳에서 봅니다. 이메일은 별도 페이지에 있습니다.',
  loading: '대화를 불러오는 중…', hidden: '대화가 숨겨져 있습니다.', show: '대화 보기', refresh: '새로고침',
  deniedTitle: '현재 역할로는 사용할 수 없습니다', denied: '이 학교의 대화 권한이 필요합니다.', sessionEnded: '세션이 끝났습니다. 다시 로그인하세요.',
  unavailable: '지금은 대화를 불러올 수 없습니다. 잠시 후 다시 시도하세요.',
  unknownSend: '답장을 확인하지 못했습니다. 대기열에 들어갔는지 알 수 없습니다. 다시 보내기 전에 새로고침하세요. 같은 내용을 다시 보내도 두 번 발송되지 않습니다.',
  unknownUpdate: '변경 사항을 확인하지 못했습니다. 저장되었을 수 있습니다. 새로고침하여 현재 상태를 확인하세요.',
  inbox: '받은 대화', unread: n => `읽지 않음 ${n}`, empty: '아직 메시지가 없습니다. 학교 번호로 온 문자와 Facebook, Instagram 메시지가 여기에 표시됩니다.', emptyFiltered: '조건에 맞는 대화가 없습니다.', more: '더 보기',
  filterStatus: '상태', statusOpen: '진행 중', statusClosed: '종료', statusAll: '전체', unreadOnly: '읽지 않은 대화만', search: '검색', searchHint: '이름, 번호 또는 태그', apply: '적용',
  unknownContact: '알 수 없는 번호', theyWrote: '받은 문자', youReplied: '학교 답장', media: n => `사진 ${n}장`, closedBadge: '종료', newBadge: n => `새 문자 ${n}`,
  thread: name => `${name} 님과의 대화`, older: '이전 메시지 보기', contact: '연락처', staff: '학교 직원', you: '나',
  person: '사람', noPerson: '아직 연결된 사람이 없습니다.', twoPeople: n => `이 학교에 이 번호를 가진 사람이 ${n}명이라 HON이 한 명을 고르지 않았습니다.`,
  lead: '리드', noLead: '진행 중인 리드가 없습니다.', appointment: '다음 예약', noAppointment: '예약 없음.',
  consent: '문자 수신 동의', consentIn: '문자 수신 동의함', consentOut: '수신 거부', consentNone: '기록 없음', noSender: '이 학교에는 아직 사용 중인 문자 번호가 없습니다.',
  openLeads: '리드 열기', openPeople: '사람 열기',
  markRead: n => `읽음으로 표시 (새 문자 ${n})`, markedRead: '읽음으로 표시했습니다.', close: '대화 종료', reopen: '다시 열기', closed: '대화를 종료했습니다.', reopened: '대화를 다시 열었습니다.',
  tags: '태그', tagsHint: '쉼표로 구분, 최대 10개', saveTags: '태그 저장', tagsSaved: '태그를 저장했습니다.',
  reply: name => `${name} 님에게 답장`, replyHint: '일반 텍스트, 최대 1,600자. 긴 문자는 여러 개로 나뉘어 발송됩니다.', send: '답장 보내기', sending: '보내는 중…',
  queued: '답장이 대기열에 들어갔습니다. 발송 확인을 통과하면 학교 번호로 보내집니다.',
  cannotReply: '답장하려면 문자 수신에 동의한 연결된 사람과 사용 중인 학교 번호가 필요합니다.', readOnly: '대화를 볼 수 있습니다. 변경하려면 관리 권한이 필요합니다.',
  counter: (n, max) => `${n} / ${max}`,
  visitor: '웹사이트 방문자', visitorEmail: '이메일', visitorPhone: '휴대폰', notGiven: '입력 안 함',
  visitorNote: '방문자가 웹사이트 채팅에 입력한 내용입니다. HON이 확인하지 않았습니다.',
  possibleMatch: (name, by) => `일치 가능: ${name}님의 ${by === 'EMAIL' ? '이메일' : '휴대폰 번호'}가 같습니다. 본인이 확실할 때만 연결하세요.`,
  linkMatch: '이 사람과 연결', linked: '연결했습니다.', unknownLink: '연결을 확인하지 못했습니다. 새로 고쳐 현재 상태를 확인하세요.',
  webChatOff: '웹사이트 채팅이 꺼져 있어(게시된 웹사이트에서 채팅 섹션이 삭제됨) 답장이 방문자에게 전달되지 않습니다.',
  webChatSent: '답장을 보냈습니다. 웹사이트의 방문자 채팅 창에 표시됩니다.', webChatHint: '방문자의 채팅 창에 표시됩니다. 문자나 이메일은 보내지 않습니다.',
  delivery: { QUEUED: '대기 중', CANCELLED: '취소됨', PENDING: '발송 대기', SENDING: '보내는 중', ACCEPTED: '보냄', DELIVERED: '전달됨', BOUNCED: '전달 안 됨', FAILED: '실패', SUPPRESSED: '보내지 않음 (수신 거부 또는 조용한 시간)', UNKNOWN: '알 수 없음' },
  chad: { title: 'Chad (AI)', needsStaff: 'Chad가 이 대화를 직원에게 넘겼습니다.', staffMode: '직원이 맡았습니다. 다시 넘길 때까지 Chad는 답장을 보내지 않지만 답장을 제안할 수는 있습니다.',
    aiMode: '이 채널에 대화 AI가 켜져 있으면 Chad가 새 메시지에 답합니다.', takeOver: '직접 맡기', handBack: 'Chad에게 다시 넘기기',
    tookOver: '직접 맡았습니다. Chad는 여기서 답하지 않습니다.', handedBack: 'Chad에게 다시 넘겼습니다.', suggests: 'Chad가 제안한 답장',
    useReply: '이 답장 사용', dismiss: '닫기', dismissed: '제안을 닫았습니다.', unknown: '변경을 확인하지 못했습니다. 새로 고쳐 현재 상태를 확인하세요.',
    reason: { NOT_AUTOMATIC: '이 채널은 보조 모드입니다.', AUDIENCE_LIMITED: '이 연락처 그룹(신규 또는 회원)에는 Chad가 답장 제안만 합니다.', AUTO_SEND_OFF: '이 학교의 자동 보내기가 꺼져 있습니다.', NEEDS_STAFF: 'Chad는 사람이 답해야 한다고 판단했습니다.',
      HANDOFF_WORD: '메시지에 넘김 단어가 있습니다.', STAFF_TAKEOVER: '직원이 맡았습니다.', TOO_LONG: '답장이 너무 길어 보내지 않았습니다.',
      GUARD_LINK: '링크가 있어 사람이 먼저 확인합니다.', GUARD_EMAIL: '이메일 주소가 있어 사람이 먼저 확인합니다.',
      GUARD_PHONE: '전화번호가 있어 사람이 먼저 확인합니다.', GUARD_MONEY: '금액이 있어 사람이 먼저 확인합니다.',
      STREAK: 'Chad가 연속 5번 답했습니다.', NOT_LINKED: '아직 사람과 연결되지 않았습니다.', ADDRESS_MISMATCH: '번호가 연결된 사람과 다릅니다.',
      MINOR: '18세 미만입니다.', NO_SENDER: '사용 중인 문자 번호가 없습니다.', NO_CONSENT: '문자 수신 동의가 없습니다.', CHAT_OFF: '웹사이트 채팅이 꺼져 있습니다.' } },
  refusal: {
    CHAD_REPLY_NOT_FOUND: '그 제안 답장은 더 이상 없습니다.',
    CONVERSATION_CHAT_OFF: '웹사이트 채팅이 꺼져 있어 답장을 보내지 않았습니다. 웹사이트에 채팅 섹션을 다시 추가하고 게시하면 켜집니다.',
    VALIDATION_FAILED: '받아들여지지 않았습니다. 답장은 1~1,600자의 일반 텍스트이고, 태그는 글자, 숫자, 공백, 하이픈만 쓸 수 있습니다.',
    CONVERSATION_NOT_FOUND: '이 대화를 사용할 수 없습니다.', CONVERSATION_VERSION_CONFLICT: '대화가 바뀌어 다시 불러왔습니다. 다시 시도하세요.',
    IDEMPOTENCY_KEY_REUSED: '이전 시도와 맞출 수 없습니다. 새로고침 후 다시 시도하세요.',
    CONVERSATION_NOT_LINKED: '답장하기 전에 이 대화를 사람과 연결하거나 리드를 만드세요.',
    CONVERSATION_ADDRESS_MISMATCH: '연결된 사람의 휴대폰 번호가 이 대화의 번호와 다릅니다.',
    CONVERSATION_NO_SENDER: '이 학교에는 아직 사용 중인 문자 번호가 없습니다.',
    CONVERSATION_CONSENT_REQUIRED: '이 사람은 학교 문자 수신에 동의하지 않았습니다. 먼저 문자 수신 동의를 기록하세요.',
    CONVERSATION_CHANNEL_UNSUPPORTED: '이 채널의 답장은 아직 지원되지 않습니다.',
    CONVERSATION_ASSIGNEE_INVALID: '그 직원은 이 학교의 대화를 볼 수 없습니다.',
    CONVERSATION_LINK_INVALID: '그 사람이나 리드는 이 학교에서 이 대화의 번호와 맞지 않습니다.',
    CONVERSATION_ALREADY_LINKED: '이 대화는 이미 사람과 연결되어 있습니다.',
    CONVERSATION_PIPELINE_INVALID: '이 학교 파이프라인의 진행 중인 단계를 고르세요.',
  },
  back: '뒤로', showContact: '연락처 정보', hideContact: '정보 숨기기', segments: n => `문자 ${n}건`, insertTag: '삽입', history: '이 사람과 주고받은 모든 메시지', noMessages: '아직 메시지가 없습니다.', pickConversation: '왼쪽에서 대화를 고르세요.',
};

const es: ConversationsCopy = {
  title: 'Bandeja de entrada', chooseSchool: 'Elige una escuela para ver sus conversaciones.',
  intro: 'Textos al número de la escuela y mensajes de Facebook e Instagram, en un solo lugar. El correo tiene su propia página.',
  loading: 'Cargando conversaciones…', hidden: 'Las conversaciones están ocultas.', show: 'Mostrar conversaciones', refresh: 'Actualizar',
  deniedTitle: 'No disponible para tu función', denied: 'Necesitas el permiso de conversaciones en esta escuela.', sessionEnded: 'Tu sesión terminó. Inicia sesión otra vez.',
  unavailable: 'Las conversaciones no están disponibles ahora. Inténtalo de nuevo en un momento.',
  unknownSend: 'No pudimos confirmar la respuesta. Puede que esté o no en la cola. Actualiza antes de enviarla otra vez; enviar el mismo texto otra vez no la enviará dos veces.',
  unknownUpdate: 'No pudimos confirmar el cambio. Puede que se haya guardado. Actualiza para ver el estado actual.',
  inbox: 'Bandeja', unread: n => (n === 1 ? '1 sin leer' : `${n} sin leer`), empty: 'Todavía no hay mensajes. Aquí aparecen los textos al número de la escuela y los mensajes de Facebook o Instagram.', emptyFiltered: 'Ninguna conversación coincide con estos filtros.', more: 'Mostrar más',
  filterStatus: 'Estado', statusOpen: 'Abiertas', statusClosed: 'Cerradas', statusAll: 'Todas', unreadOnly: 'Solo sin leer', search: 'Buscar', searchHint: 'Nombre, número o etiqueta', apply: 'Aplicar',
  unknownContact: 'Número desconocido', theyWrote: 'Escribió', youReplied: 'La escuela respondió', media: n => (n === 1 ? '1 imagen' : `${n} imágenes`), closedBadge: 'Cerrada', newBadge: n => `${n} nuevos`,
  thread: name => `Conversación con ${name}`, older: 'Mostrar mensajes anteriores', contact: 'Contacto', staff: 'Personal de la escuela', you: 'Tú',
  person: 'Persona', noPerson: 'Todavía no está vinculada a una persona.', twoPeople: n => `${n} personas de esta escuela tienen este número, así que HON no eligió a ninguna.`,
  lead: 'Prospecto', noLead: 'Ningún prospecto abierto.', appointment: 'Próxima cita', noAppointment: 'Ninguna reservada.',
  consent: 'Consentimiento de textos', consentIn: 'Aceptó recibir textos', consentOut: 'Se dio de baja', consentNone: 'No registrado', noSender: 'Esta escuela todavía no tiene un número de texto activo.',
  openLeads: 'Abrir Prospectos', openPeople: 'Abrir Personas',
  markRead: n => `Marcar como leída (${n} nuevos)`, markedRead: 'Marcada como leída.', close: 'Cerrar conversación', reopen: 'Reabrir', closed: 'Conversación cerrada.', reopened: 'Conversación reabierta.',
  tags: 'Etiquetas', tagsHint: 'Hasta 10, separadas por comas', saveTags: 'Guardar etiquetas', tagsSaved: 'Etiquetas guardadas.',
  reply: name => `Responder a ${name}`, replyHint: 'Texto simple, hasta 1,600 caracteres. Los textos largos salen en varias partes.', send: 'Enviar respuesta', sending: 'Enviando…',
  queued: 'Respuesta en cola. Se envía desde el número de la escuela cuando pasan las revisiones de envío.',
  cannotReply: 'Para responder hace falta una persona vinculada que aceptó recibir textos y un número de escuela activo.', readOnly: 'Puedes leer las conversaciones. Para cambiarlas necesitas el permiso de gestión.',
  counter: (n, max) => `${n} / ${max}`,
  visitor: 'Visitante del sitio web', visitorEmail: 'Correo', visitorPhone: 'Celular', notGiven: 'No lo dio',
  visitorNote: 'Lo que el visitante escribió en el chat del sitio web. HON no lo ha verificado.',
  possibleMatch: (name, by) => `Posible coincidencia: ${name} tiene el mismo ${by === 'EMAIL' ? 'correo' : 'número de celular'}. Vincule solo si está seguro de que es esa persona.`,
  linkMatch: 'Vincular a esta persona', linked: 'Vinculado.', unknownLink: 'No pudimos confirmar el vínculo. Actualice para ver el estado actual.',
  webChatOff: 'El chat del sitio web está apagado (se quitó la sección de chat del sitio publicado), así que las respuestas no llegan al visitante.',
  webChatSent: 'Respuesta enviada. Aparece en la ventana de chat del visitante en su sitio web.', webChatHint: 'Aparece en la ventana de chat del visitante. No se envía texto ni correo.',
  delivery: { QUEUED: 'En cola', CANCELLED: 'Cancelado', PENDING: 'Esperando envío', SENDING: 'Enviando', ACCEPTED: 'Enviado', DELIVERED: 'Entregado', BOUNCED: 'No entregado', FAILED: 'Falló', SUPPRESSED: 'No enviado (baja u horario de silencio)', UNKNOWN: 'Desconocido' },
  chad: { title: 'Chad (IA)', needsStaff: 'Chad pasó esta conversación al personal.', staffMode: 'El personal tomó el control. Chad no enviará respuestas aquí hasta que se la devuelvan, pero puede sugerir una.',
    aiMode: 'Chad responde los mensajes nuevos aquí cuando la IA de conversaciones está activa en este canal.', takeOver: 'Tomar el control', handBack: 'Devolver a Chad',
    tookOver: 'Tomó el control. Chad no responderá aquí.', handedBack: 'Devuelto a Chad.', suggests: 'Chad sugiere esta respuesta',
    useReply: 'Usar esta respuesta', dismiss: 'Descartar', dismissed: 'Sugerencia descartada.', unknown: 'No pudimos confirmar el cambio. Actualice para ver el estado actual.',
    reason: { NOT_AUTOMATIC: 'Este canal está en modo Asistente.', AUDIENCE_LIMITED: 'Chad solo sugiere respuestas para el grupo de este contacto (nuevos o miembros).', AUTO_SEND_OFF: 'El envío automático está apagado en esta escuela.', NEEDS_STAFF: 'Chad cree que debe responder una persona.',
      HANDOFF_WORD: 'El mensaje usó una palabra de traspaso.', STAFF_TAKEOVER: 'El personal tomó el control.', TOO_LONG: 'La respuesta era demasiado larga para enviarla.',
      GUARD_LINK: 'Tiene un enlace; una persona lo revisa primero.', GUARD_EMAIL: 'Tiene un correo; una persona lo revisa primero.',
      GUARD_PHONE: 'Tiene un teléfono; una persona lo revisa primero.', GUARD_MONEY: 'Menciona dinero; una persona lo revisa primero.',
      STREAK: 'Chad respondió 5 veces seguidas.', NOT_LINKED: 'Aún no está vinculada a una persona.', ADDRESS_MISMATCH: 'El número no coincide con la persona vinculada.',
      MINOR: 'La persona es menor de 18 años.', NO_SENDER: 'No hay un número de texto activo.', NO_CONSENT: 'Sin consentimiento para textos.', CHAT_OFF: 'El chat del sitio web está apagado.' } },
  refusal: {
    CHAD_REPLY_NOT_FOUND: 'Esa respuesta sugerida ya no está pendiente.',
    CONVERSATION_CHAT_OFF: 'El chat del sitio web está apagado, así que la respuesta no se envió. Vuelva a añadir la sección de chat al sitio y publíquelo para encenderlo.',
    VALIDATION_FAILED: 'No se aceptó. Las respuestas son texto simple de 1 a 1,600 caracteres; las etiquetas usan letras, números, espacios o guiones.',
    CONVERSATION_NOT_FOUND: 'Esa conversación no está disponible.', CONVERSATION_VERSION_CONFLICT: 'La conversación cambió y se volvió a cargar. Inténtalo otra vez.',
    IDEMPOTENCY_KEY_REUSED: 'No se pudo relacionar con el intento anterior. Actualiza e inténtalo otra vez.',
    CONVERSATION_NOT_LINKED: 'Vincula esta conversación a una persona, o crea un prospecto con ella, antes de responder.',
    CONVERSATION_ADDRESS_MISMATCH: 'El celular de la persona vinculada no es el número de esta conversación.',
    CONVERSATION_NO_SENDER: 'Esta escuela todavía no tiene un número de texto activo.',
    CONVERSATION_CONSENT_REQUIRED: 'Esta persona no aceptó recibir textos de la escuela. Registra primero su consentimiento.',
    CONVERSATION_CHANNEL_UNSUPPORTED: 'Las respuestas en este canal todavía no están disponibles.',
    CONVERSATION_ASSIGNEE_INVALID: 'Esa persona del personal no puede ver las conversaciones de esta escuela.',
    CONVERSATION_LINK_INVALID: 'Esa persona o prospecto no corresponde al número de esta conversación en esta escuela.',
    CONVERSATION_ALREADY_LINKED: 'Esta conversación ya está vinculada a una persona.',
    CONVERSATION_PIPELINE_INVALID: 'Elige una etapa abierta de uno de los embudos de esta escuela.',
  },
  back: 'Atrás', showContact: 'Datos del contacto', hideContact: 'Ocultar datos', segments: n => (n === 1 ? '1 mensaje' : `${n} mensajes`), insertTag: 'Insertar', history: 'Todos los mensajes con esta persona', noMessages: 'Todavía no hay mensajes.', pickConversation: 'Elige una conversación a la izquierda.',
};

const copy: Record<Language, ConversationsCopy> = { en, ko, es };
export function conversationsCopy(language: Language): ConversationsCopy { return copy[language] ?? en; }
