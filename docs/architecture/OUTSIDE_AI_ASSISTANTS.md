# Connect your own AI assistant (migrations 0768, 0769, 0770) and chat-style setup (0770)

Owner (David, 2026-12-08, with a screenshot of a competitor write-up "Connect Your Own AI Assistant" and "A Chat-Style
Setup With Kai"): asked to check whether HON has these and build what is missing ("Both").

Audit at main a6ffd3a (2026-12-08): no outside-assistant access of any kind (no MCP server, no school API keys or secret
links, no OAuth server, no call limits, no activity log). Contact tasks (0730) have no assignee and send no email. Setup
(0323 welcome + checklist at /staff/welcome) is a form with cards, not a conversation, and no agent leads it.

## Spec

### What the school owner sees: Settings > AI assistants (and the last step of setup)

- **Connect an assistant** with three choices:
  - **Claude** and **ChatGPT**: "Copy HON's connector address" (`https://<public origin>/mcp`). The owner pastes it into
    Claude (Settings > Connectors > Add custom connector) or ChatGPT (Apps/connectors > custom). The assistant opens
    HON's sign-in and a **consent page**. Nothing to copy except the address.
  - **Grok and others**: HON makes a **secret address** (`https://<public origin>/mcp/s/<secret>`), shown once with Copy.
    Anyone with it can use the connection, so the page says so and offers Cancel at any time.
- **Consent page** (`/oauth/authorize`, HON web, signed-in owner only): who is asking (the assistant's name and site as
  the assistant reported it, plus its return address host), the locations to share (a group owner sees every location
  of the organization where they are owner, ticks the ones to share; a single school owner sees their school,
  pre-ticked), what it can do (read the list below; "Also let it create, update and assign tasks" unticked), Allow /
  Cancel.
- **Connected assistants list**: name, how it connects (sign-in or secret address), locations, read-only or
  "can change tasks", connected date, last used, calls today of 2,000, and **Recent activity** (last 50 calls: when,
  what it read or changed, which location, allowed/refused/limited). Buttons: Allow task changes on/off, Change
  locations (secret address only; sign-in connections re-consent), **Disconnect** (stops it at once).
- Who: only a person holding the school's **OWNER** role (live grant) can connect, change or disconnect. Others do not
  see the page. An owner who loses the owner role, or a school that is archived, stops every connection that relied
  on it at the next call (checked on every call, not only at connect time).

### What an assistant can do (MCP tools)

Read-only by default. Every tool takes an optional `location` (school id from `list_locations`) and defaults to the only
location when the connection has one. Lists are paged (`cursor`, at most 50 rows). Answers are plain JSON facts.

| Tool | Gives |
|---|---|
| `list_locations` | The locations this connection may read: id, name, time zone |
| `school_overview` | Active students, active memberships, new leads this month, classes this week, attendance last 30 days, money collected this month (per currency), open tasks, members not seen in 14+ days |
| `search_contacts` | Name, kind (student / guardian / lead / adult member), email, phone, lead stage, archived or not; by name/email/phone text |
| `list_memberships` | Student, plan, state, term start/end, paused or not |
| `list_membership_plans` | Plan code, name, price and frequency options, status |
| `list_classes` | Class sessions in a date range (max 31 days): name, program, start/end in school time, capacity, booked, status |
| `list_attendance` | Attendance records in a date range (max 31 days): student, class, status, time |
| `members_not_seen` | Active members with no attendance for N days (7-120, default 14): student, last seen, membership plan |
| `list_invoices` | Invoices: number/id, person, status, total, currency, due date, amount paid |
| `list_tasks` | Contact tasks: title, contact, due, priority, status, assignee |
| `create_task` / `update_task` / `assign_task` | Only when the owner allowed task changes. Same rules as staff contact tasks (0730); assigning a staff member sends the usual task email (0769) |

Never returned: medical or allergy notes, birth dates, waiver/agreement documents, face check-in data, card or bank
details, notes text, message bodies, staff pay, HQ data, other schools. Contacts come from the location's own records
only; sample (demo) data is labelled as sample.

### Limits and safety

- 60 calls a minute and 2,000 a day per connection (counted in the database; a refused call is logged as LIMITED and
  answers a JSON-RPC error saying when to retry).
- Secret addresses and tokens are random 32-byte values shown once; only SHA-256 hashes are stored.
- OAuth: authorization code + PKCE S256 only; codes live 5 minutes, single use; access tokens 1 hour; refresh tokens 30
  days, rotated on each use (reuse of an old refresh token disconnects the connection). Clients register by Dynamic
  Client Registration (public clients, no secret) or by Client ID Metadata Document from an allowed host. Return
  addresses must be https on an allowed host list (default: claude.ai, claude.com, chatgpt.com, chat.openai.com;
  configurable `HON_ASSISTANT_REDIRECT_HOSTS`) or http://localhost / 127.0.0.1 for desktop apps.
- Every call is checked in the database: connection ACTIVE, token live, owner still OWNER at that location, location
  active and inside the connection, tool allowed (task tools need the task permission), limits. The activity row records
  the tool, location and outcome only, never the answer.
- Off switch: `HON_ASSISTANT_CONNECT_APPROVED` (default off). Until David turns it on, the MCP endpoint answers 404 and
  the settings page says "Coming soon". No paid provider is called; HON makes no AI call for these tools.

### Group owners (Organization CRM layer)

A person who is OWNER at several locations of one organization (0745 group owner) signs in once; the consent page lists
those locations and the connection holds the ticked ones. A location added later is not added automatically (the
owner reconnects or ticks it). The Organization CRM page shows the same Connected assistants list for the whole group.

### Chat-style setup (0770; David chose: HON guides it)

The welcome page becomes a conversation: the guide introduces itself the first time the school opens it, asks the same
welcome questions one at a time as chat bubbles with tap answers, then walks the checklist step by step ("Next: add your
first program - Open"), and answers questions in a box at the bottom (the existing HON reply path, so it uses the same AI
gates and limits). The form view stays one tap away. The last step offers "Connect your own AI assistant".

## Plan (small PRs, in order)

1. **0768 database**: connections, locations, secret links, OAuth clients/codes/tokens, call counters, activity; owner
   commands; per-call gate; read tools. DB proof script. (No HTTP yet.)
2. **API**: MCP endpoint (Streamable HTTP, JSON-RPC: initialize, tools/list, tools/call, ping), secret-address route,
   OAuth metadata/register/token, owner routes for the settings page; web rewrites for /mcp, /.well-known/oauth-*,
   /oauth/register, /oauth/token. Off switch.
3. **Web**: Settings > AI assistants page, consent page, Organization CRM list, setup last step.
4. **0769**: contact-task assignee + task email; task tools for assistants; the pre-switch-on hardening (below).
5. **0770**: chat-style setup. Owner choice (David, 2026-12-08): **HON guides setup**.

## 0769 spec: task assignee, task email, assistant task tools, hardening

### Assignee on contact tasks (staff and assistants)

- A contact task may have one assignee: a staff member with a live grant at that school who can read people
  (`people.read`). `contact_tasks` gains `assigned_to_principal_id`, `assigned_by_principal_id`, `assigned_at` (all null
  or all set). The task card shows "Assigned to <name>" and an Assign picker (staff who can edit people).
- New staff command `assign_school_contact_task(subject, {schoolId, personId, taskId, expectedVersion, assigneeId|null},
  key)`: same authority, idempotency, version and audit rules as 0730; only an OPEN task; null clears the assignee; the
  same assignee again is PERSON_UNCHANGED. The existing 0730 add/edit command keeps its exact input (no deploy-window break).
- The contact card read adds `assigneeId`/`assigneeName` per task and, when the reader can edit, `assignees` (id, name)
  for the picker.

### Task email

- Assigning a task to someone other than the person (or owner) assigning it queues one **task email** to the assignee's
  own sign-in address: subject "New task: <title>", the school, the contact's name, due time (school time), priority, who
  assigned it (and "using <assistant name>" when an assistant did), and an "Open contact" link. No family data beyond the
  contact's name; the title is plain text (HTML-escaped in the card).
- Queue table `contact_task_emails` (forced RLS, no runtime privilege). The communication worker (013) claims with a
  60-second lease and records SENT / retry (3 tries) / FAILED / UNKNOWN (never resent), like the 0756 briefing sender.
  A task that is no longer OPEN or no longer assigned to that person at claim time is SKIPPED; older than 24 hours is
  SKIPPED LATE.
- Off switch: `HON_CONTACT_TASK_EMAIL_APPROVED=true` on hon-api (default off; David's OK at deploy). While off nothing is
  claimed; rows wait and go LATE after 24 hours.

### Assistant task tools (only when the owner allowed task changes)

| Tool | Does |
|---|---|
| `list_staff` | Staff who can be assigned tasks at the location: id, name (read-only, always allowed) |
| `create_task` | `personId`, `title`, optional `dueAt` (UTC `YYYY-MM-DDTHH:MM:SS.sssZ`), `priority`, `assigneeId`, `requestId` |
| `update_task` | `taskId`, `expectedVersion`, optional `title`, `dueAt`, `priority`, `status` (DONE, CANCELLED, OPEN) |
| `assign_task` | `taskId`, `expectedVersion`, `assigneeId` (or null to clear) |

- The change is made as the connection's owner (their principal is the actor), only while that owner is still OWNER at
  the location, and is audited with source INTEGRATION and the connection id. `requestId` (uuid) makes create replay
  safe. Each write counts as a call and is logged (tool, location, outcome; never the title).
- Prompt-injection care: write tools only change tasks of that location; they never send anything to a family, never
  delete, and never touch notes, memberships, money or messages. Titles are plain text, 1-120 characters, no control
  characters or angle brackets. The only email is the staff task email above, to a staff member of that school.

### Hardening before switch-on (reviewer P3s on #806)

1. Client registration: a per-address hourly bucket (300/hour) on top of the minute bucket; registered DCR clients that
   never got a connection are removed after 24 hours.
2. Refresh retry grace: presenting a refresh token that was rotated in the last 30 seconds answers invalid_grant without
   disconnecting (a lost network answer is not theft); older reuse still disconnects. Trade-off: a stolen refresh token
   replayed inside those 30 seconds is not detected as reuse (it still gets nothing).
3. The consent page sends `Content-Security-Policy: frame-ancestors 'none'` and `X-Frame-Options: DENY`.
4. The consent page warns: only allow an assistant you started connecting yourself; the name is what the assistant says
   about itself and HON has not verified it.
5. Secret addresses: the API's own request log and error log write `/mcp/s/[secret]`, never the secret. (Render's edge log
   still sees the path; the settings page tells owners to prefer sign-in connections where the assistant supports them.)
6. Prompt-injection care for the write tools (above).
7. Before switch-on: privacy/terms wording for sending school data (including minors' names) to the owner's chosen AI
   assistant, and David's OK. Not code; listed on the switch-on card.
8. The database keeps its own allowed return-address host list (`assistant_allowed_hosts`, default claude.ai, claude.com,
   chatgpt.com, chat.openai.com; changed only by migration); the API's `HON_ASSISTANT_REDIRECT_HOSTS` can only narrow it.
   `/mcp` gets a per-address limit (600 a minute) before the database is asked. Claude and ChatGPT call from shared vendor
   addresses, so many schools share that bucket: watch `/mcp` 429s after switch-on and raise it if real traffic hits it
   (each connection still has its own 60 a minute and 2,000 a day in the database).
9. Trailing space in this document removed.

Each PR has tests; DB work has a disposable-local proof; independent review before merge; migration PRs merge in their
queue slot.

## 0770 spec: HON-guided chat setup, and the 0769 review follow-ups

### HON guides the welcome page as a chat (web only)

- The welcome page (/staff/welcome) opens as a chat with HON. Form view stays one tap away ("Show as a form"), and the
  chat is one tap back ("Show as a chat"). The choice lives only in the page's memory (nothing kept on the device).
- Before the welcome questions are saved, HON introduces itself ("Hi, I'm HON. I'll help you set up <school>. A few quick
  questions first: tap an answer.") and asks the same welcome questions one at a time as chat bubbles: situation,
  disciplines (tap several, then Done), goals (several, then Done), path, and only when switching: previous software and
  what to bring over. Each answer shows as the owner's bubble with a Change link back to that question. Free text
  ("Other") uses the same limits as the form. The last bubble offers Save, which is the existing welcome save (same
  version, idempotency key and errors); nothing is saved before that.
- After the answers are saved, HON shows a one-line summary with "Change answers", then walks the checklist the server
  computed: "Next: <step>" with Open (and Skip where the form allows it), the progress count, and when everything is done
  "All set". The last bubble offers "Connect your own AI assistant" (Settings > AI assistants).
- Under the chat, the existing in-place Ask HON box (the school Home one): the real HON conversation for the verified
  school, so every AI gate, limit and refusal is the existing one. Nothing new is called or charged.

### Follow-ups from the #807 review (migration 0770, before switch-on)

1. Reassigning A to B to A to B could queue two emails to B: queueing a task email now first marks any still-QUEUED email
   for that task SKIPPED (REASSIGNED).
2. `list_staff` names staff, so it is offered and answered only on connections where the owner allowed task changes
   (the same gate as the write tools); read-only connections get TASKS_NOT_ALLOWED and do not see it in tools/list.
3. The `/mcp` shared-vendor-address note and the refresh-grace trade-off are written above.

## 0776: periodic purge of old activity

Until 0776, `assistant_activity` rows older than 90 days and call windows older than 2 days were removed only when the same
connection made its next call, so a disconnected or quiet connection kept its log forever. `hon.purge_assistant_activity(limit)`
removes up to `limit` of each across all connections, oldest first. Only the communication worker can run it (013 grants it;
010 revokes it from every other role). The worker's dispatch tick calls it about once an hour with a limit of 5,000
(`AssistantActivityPurge`), so any backlog clears over the following hours. There is no switch: it only deletes rows past
their keep period.
