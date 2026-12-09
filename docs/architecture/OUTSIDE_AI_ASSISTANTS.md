# Connect your own AI assistant (migrations 0768, 0769) and chat-style setup (0770 reserved)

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

### Chat-style setup (0770 reserved; owner choice pending: HON or Kai guides it)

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
4. **0769**: contact-task assignee + task email; task tools for assistants.
5. **0770**: chat-style setup.

Each PR has tests; DB work has a disposable-local proof; independent review before merge; migration PRs merge in their
queue slot.
