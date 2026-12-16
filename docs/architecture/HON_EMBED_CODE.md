# Embed code for lead forms and the chat bubble (ranked backlog #4)

Ranked against GHL (2026-12-10, `/mnt/project-files/backlog/RANKED_VS_GHL_2026-12-10.md`): most schools already have a
website (WordPress, Wix, Squarespace). GHL gives them one line of code that puts its form or chat widget on that site.
HON's lead forms only open as a separate page, and the chat bubble only works on a HON-built website. This piece closes
that gap in two parts.

## Part A: lead forms on any website (no migration)

- **What the school sees.** Under each *published* lead form (Marketing > Lead forms), a box "Put this form on your
  website" with one line to copy:
  `<script src="https://app.myhonos.com/embed.js" data-hon-form="<publicId>" async></script>`
  plus the plain link for sites that do not allow scripts. A short note says where to paste it (an "HTML" or "Embed"
  block in WordPress, Wix, Squarespace).
- **What the visitor sees.** The form appears where the line was pasted, full width of that spot, in a frame that grows
  to fit the form (no inner scroll bar). Submitting works exactly as on the form page (same consent boxes, honeypot,
  rate limits, idempotent retry). The lead arrives with the form's usual source, so instant staff alerts (#3) fire.
- **How.** `embed.js` (static, ~2 KB, no dependencies) finds its own `<script>` tag, reads `data-hon-form`, checks it is
  48 hex characters, and inserts an `<iframe>` pointing at `/embed/form/<publicId>` on the origin the script came from.
  The framed page renders the same form component without page chrome. It reports its height to the parent with
  `postMessage({ type: 'hon-embed-height', height })`; `embed.js` accepts only messages whose `origin` is HON's origin and
  whose `source` is that very iframe, and only a whole number from 200 to 4,000.
- **Security.** The framed page is on HON's origin, so the outside site cannot read or change it (same-origin policy);
  it needs no cookies and has no signed-in data. Today hon-web sends no framing rule at all, so any page of the staff app
  could be framed by another site (clickjacking). This part adds `Content-Security-Policy: frame-ancestors 'self'` and
  `X-Frame-Options: SAMEORIGIN` to every hon-web page **except** `/embed/*`, which allow any site
  (`frame-ancestors *`). `/embed/*` pages never read a session.

## Part B: the chat bubble on any website (migration 0781)

- **What the school sees.** Texts page, at the bottom: "Chat bubble for your own website". A switch, a heading (up to 80
  characters), a greeting (up to 300) and, after the first save, the line to copy:
  `<script src="https://app.myhonos.com/embed.js" data-hon-chat="<code>" async></script>`
  The code is 24 random bytes in hex, made by the database on the first save. "Make a new code" replaces it; the old line
  stops working at once, and visitors already chatting keep their chat. Staff with conversation.read see the settings and
  the code; only conversation.manage changes them. EN/KO/ES.
- **What the visitor sees.** The same round button and panel as on HON websites (0733), bottom right. Chats land in the
  Texts inbox as "Website chat" (and, with #3, staff alerts fire for them).
- **Database (0781).** New table `hon.school_chat_widgets` (one per school: public code, enabled, heading, greeting,
  version; forced deny-all RLS, no client privilege, guard trigger: no delete/truncate, school fixed, version +1).
  `school_web_chat_sessions.website_id` becomes nullable with a new `widget_id`, exactly one set
  (`school_web_chat_sessions_one_place`). The live check for a session (`school_chat_session_live`) is the website rule
  (0733) or the bubble rule (switch on, school live and entitled). Public definer functions
  `read_chat_widget_face`, `start_chat_widget_chat`, `send_chat_widget_chat`, `read_chat_widget_chat` share the 0733
  limits (3 new chats per address an hour across site and bubble, 30 per school, 8 messages per chat a minute) and token
  model; a bubble token never opens a HON-site chat or another school's chat. Staff: `read_school_chat_widget`
  (conversation.read) and `set_school_chat_widget` (conversation.manage; idempotent; `CHAT_WIDGET_STALE` on a version
  mismatch; audit `conversation.chat_widget.set` records only enabled, newCode and version). `conversation_contact_json`
  and `reply_school_conversation` (0733) are replaced so staff replies work for bubble chats and stop when it is off.
- **API.** `GET /v1/public/chat-widget/<code>/face` (200 or 404), `POST .../start`, `POST|GET .../messages`, through the
  same strict transport as `/v1/public/site-chat`. Staff: `GET|POST /v1/organizations/<org>/schools/<school>/chat-widget`
  (POST needs `X-HON-Human-Command: chat-widget` and an Idempotency-Key).
- **Web.** `embed.js` with `data-hon-chat` adds one hidden 88x88 corner frame of `/embed/chat/<code>` (one per page). The
  page reads the face; if the bubble is off it tells embed.js `off` and the frame stays hidden. Otherwise it shows the
  0733 bubble and reports `closed` or `open`; embed.js then sizes the frame (88x88, or up to 400x700). Only those three
  words cross the frame boundary, and only from HON's origin and that frame.

## Not in this piece

AI answering chats (backlog #7), multi-step forms (#8), per-site allowed-domains lists, styling the frame from the
outside page.

## Tests

Part A: embed.js unit tests (bad ids ignored, iframe src and attributes, height message accepted only from the frame and
HON's origin, range checked), the embed form page renders without chrome, header rules (`/embed/*` frameable, everything
else `'self'`), the staff copy box. Part B: DB proof for the widget (switch, rotate, limits, isolation from the 0733 site
path, staff permissions, 011 block), API transport tests, web tests.
