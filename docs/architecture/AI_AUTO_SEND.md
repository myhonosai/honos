# Owners switch on automatic AI sending (migration 0813)

Owner decision 2026-12-20 (David, "Yes and yes"): staff approval stays the default, and a school owner can switch on automatic AI
sending themselves. Fully automatic means no staff member reads or approves the AI's message before it goes out. The school's
usual consent, STOP and quiet-hour checks still apply to every message.

## What exists before this change

- Chad follow-up drafts (0107/0108/0647): staff ask Chad for a draft for one lead, set a send plan (text or email, now or later),
  and a **different** staff member approves it in Approvals. Approval queues one message.
- Maya check-in drafts (0649): staff ask Maya for a check-in for one at-risk student, then read, edit and approve it themselves.
- Both queue through `hon.communication_messages` (origin `AI_APPROVED_DRAFT`). The delivery worker (0243/0248) checks consent,
  STOP and quiet hours again at send time.
- Conversation AI has an OFF / ASSIST / AUTOMATIC choice per channel (0420), but nothing answers incoming messages yet. That is a
  separate piece (owner card 2026-12-20) and is **not** part of 0813.

## Spec

S1 **Switch.** One setting per school, `hon.school_ai_auto_send` (enabled, version, who, when), OFF until an owner turns it on.
Only a direct human with the new permission `ai.auto_send.configure` (granted to OWNER only) at the session school may change it,
with `expectedVersion` (stale = 409) and an idempotency key. Every change is an append-only `hon.school_ai_auto_send_changes`
row plus an audit event. Staff who can ask Chad or Maya may read it.

S2 **Ask with "send automatically".** When the switch is ON, the person asking Chad or Maya may add `autoSend`:
- Chad: `{ channel: SMS|EMAIL, sendAt: ISO|null }` (recipient = the lead's contact).
- Maya: `{ recipient: STUDENT|BILLING_CONTACT, sendAt: ISO|null }` (channel = the one already asked for).
It is stored in `hon.ai_auto_send_requests` with the draft before the AI is called. Refused when the switch is OFF
(`AI_AUTO_SEND_OFF`) or the recipient has no consent or address on that channel now.

S3 **Send without approval.** When the AI's draft is recorded and the request carries `autoSend`, and the switch is **still** ON,
the draft queues at once, unedited:
- Chad: `hon.auto_send_chad_follow_up` moves the invocation RESULT_RECORDED -> APPROVED with no Action Engine request, writes plan v1 and
  the `ai_draft_sends` row with `approval_method = AUTOMATIC` and `approved_by` = the person who asked.
- Maya: `hon.auto_send_maya_draft` (0649's `approve_maya_check_in_draft` is unchanged) writes the `maya_check_in_sends` row with
  `approval_method = AUTOMATIC`, `edited = false`, the AI's text exactly, and closes the draft APPLIED. A rejected answer never sends.
If the switch was turned off, or consent, address or the shared daily cap (3 AI messages per person per 24 hours) fails, nothing is
sent and the draft falls back to the normal approval path. The reason is recorded in the audit event. For Chad the chosen channel and
time are kept as send plan v1, so the draft still goes out once a teammate approves it. A retry after an automatic send changes nothing.

Owner decision 2026-12-20: an automatic Chad send skips 0647's two-person rule (a different staff member approves) on purpose; only
a school whose owner turned the switch on is affected, and the audit names the person who asked.

S4 **Unchanged.** Consent, STOP, quiet hours, sender readiness and the daily cap are the same checks as an approved draft. The
person who asked can still cancel a queued message before the worker claims it. No new provider or spend.

## Screens

- Settings > "AI sending" card -> `/staff/settings/ai-sending`: "Staff approve every AI message (default)" or "AI sends on its own",
  owner only, with who changed it and when.
- Chad workbench and Maya check-in: when the switch is ON, a "Send automatically" choice (and channel/recipient, time). Copy says
  plainly that nobody will read it first.
- myhonos.com safety band: staff approval is the default; owners can switch on automatic sending; consent, STOP and quiet hours
  always apply.

## Proof

`packages/database/scripts/test-ai-auto-send.mjs`: owner-only switch, version and replay, OFF refuses autoSend, ON sends Chad and
Maya drafts without approval with method AUTOMATIC, switch turned OFF after asking falls back to approval, no-consent falls back,
edited Maya text cannot claim AUTOMATIC, other school isolation. API and web unit tests for the new inputs and the settings screen.
