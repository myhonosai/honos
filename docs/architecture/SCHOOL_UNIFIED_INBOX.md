# School inbox: texts, Facebook and Instagram in one place (IN1)

Owner ask (David, 2026-12-03, GHL quality audit answer #5): "inbox together for sms, social media, could be together
but i believe email should be separate because it needs more things added in and designs as well." Plus the audit's
finding that pages need Refresh buttons instead of updating on their own.

## Scope (IN1, frontend only, no migration)

- The Texts > Conversations page (`/staff/texts`) becomes **Inbox**: texts to the school number (0364) and Facebook
  Messenger, Instagram DMs and comments on the school's posts (0435 social inbox, which had no screen) in one list,
  newest activity first.
- **Email stays its own page** (`/staff/email`); nothing about email changes.
- **Live**: the list and the open conversation update on their own every 15 seconds while the tab is visible, and
  at once when the person comes back to the tab. The Refresh button goes away. Polling stops while the tab is hidden,
  the page is concealed by the privacy screen, the school changes or the session ends.
- Channel chips: **All**, **Texts**, **Facebook**, **Instagram**. Open/Closed applies to texts only, so those chips
  show only under Texts. "Unread only" applies to both (social `view=UNREAD`). Search is server-side for texts and
  matches name, page name and preview on the loaded social rows.
- Opening a social conversation shows its messages, and lets a person with `marketing.social.inbox`:
  reply (up to 2,000 characters), mark read, hide or unhide a comment, and settle a reply whose outcome is not known
  ("It was sent" / "It was not sent"). The composer explains why it is closed: replying from HON not turned on
  (`inboxEnabled` false), inbox off for that account, or Messenger/Instagram 24-hour window passed.
- A person without the social inbox permission sees texts only (a 403 on the social read just leaves social rows out).
  A social read that fails shows one quiet line; texts still work.

Not in IN1 (later pieces): assign a social conversation to staff, link it to a lead or person (needs pickers),
AI reply drafts, server push (SSE) instead of polling, a nav badge with the unread count.

## Security boundary

- Unchanged server authority. Every read and command goes to the existing APIs with the shell's school scope: 0364
  `conversation.read/manage`, 0435 `marketing.social.inbox` with the `marketing.social.inbox.*` human command headers
  and an Idempotency-Key on each command (none on reads, which the API refuses). Answers are checked with the existing
  `verifySocial*` contract verifiers. The browser stores nothing, calls no provider, and renders text only.
- A lost reply answer keeps the same key so "Send again" cannot send twice; a changed text gets a new key.
- Polling reads are discarded if the school, privacy state or a command moved on while they were in flight.

## Tests

`apps/web/test/school-inbox-ui.test.tsx`: social inbox http (paths, headers, key rules, verified answers, error
kinds), merge and live-merge helpers, the poll timer (visible only, stops on hide), copy in en/ko/es, and the page
showing channel chips without a Refresh button.
