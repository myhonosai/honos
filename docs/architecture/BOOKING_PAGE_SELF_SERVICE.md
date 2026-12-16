# Booking page self-service (0797)

Owner request (2026-12-15, Manus gap list item 7, approved): after booking, a family can change the time, add it to Google,
Apple or Outlook calendar and invite a friend; the page shows what to bring, an FAQ and a map. Today the booking type page
(0286, `/book/t/<link id>`) lets a family book and cancel with the booking code only.

## Scope

- **P1 Page sections.** Each booking type gets an optional `page`: `whatToBring` (up to 1,000 characters, line breaks
  allowed), `faq` (up to 8 question and answer pairs; question one line up to 200, answer up to 1,000 with line breaks) and
  `mapAddress` (one line, up to 200). Staff edit them in the booking type editor. The public read returns them. The page
  shows "What to bring", the FAQ as expandable rows, and the address with an "Open in Maps" link
  (`https://www.google.com/maps/search/?api=1&query=<address>`). No map is embedded, so the page loads nothing from a map
  provider until the family taps the link.
  - The staff save input takes `page` as an optional key. Omitted on create it is empty; omitted on edit the saved page is
    kept, so an older page that does not know the key never wipes it.
- **P2 Find my booking.** With the booking code, a family reads their own booking: time (UTC and school-local), length and
  status. Nothing else (no name, contact or answers) is returned. Unknown codes answer `INVALID`. Code attempts share the
  0286 cancel counter (300 an hour per type), so a guessing run is throttled the same way.
- **P3 Change the time (reschedule).** With the code and a new time, a BOOKED booking that has not started moves to another
  time the type offers now (the 0286 time rule, which since 0796 also skips closure days), if that time has a spot. The type
  must be ACTIVE and OPEN. Results: `RESCHEDULED` (new time), `INVALID`, `STARTED`, `CLOSED`, `TIME_NOT_OFFERED`, `FULL`,
  `LIMIT` (a booking may change time at most 5 times) and `RATE_LIMITED`. Asking for the time it already has answers
  `RESCHEDULED` and changes nothing, so a retry after a lost answer is safe. The type row lock serializes it with bookings,
  so spot counts hold. Audit `schedule.booking_type.booking.reschedule` and an internal-only outbox event
  `schedule.booking_type.booking_rescheduled` with ids only. Nobody is contacted.
  - The booking keeps its code, contact, answers and waiver. New columns `reschedule_count` (0-5) and `rescheduled_at`.
    The booking guard allows a time change only as a reschedule: BOOKED stays BOOKED, the count goes up by one and
    `rescheduled_at` is set.
- **P4 Add to calendar** (web only). After booking, and after finding a booking, the page offers Google Calendar and
  Outlook links and an `.ics` download (Apple Calendar and others). The event has the type name, the school name, the
  time, and the address when the type has one. It is built in the browser from what the page already shows.
- **P5 Invite a friend** (web only). Shares the booking page link (the system share sheet where the browser has one,
  otherwise copy) with a short line. The link names no family.
- **P6 Manage link.** After booking, the page shows a private link `/book/t/<link id>#code=<code>`. The code is in the
  fragment, so it is never sent to the server or written to logs; opening the link fills the code and finds the booking.

Out of scope: staff-side reschedule (staff already edit bookings by status), messages to families, the class booking
page (parent app) and events (0261).

## Security

- Public functions stay link-id only and answer `INVALID` for a suspended school or lapsed entitlement (0286 posture);
  both new ones are added to `OPEN_BY_DESIGN` in the entitlement coverage proof.
- No new table. New columns are private like their tables. Runtime gets EXECUTE on the two new public functions only.
- Contract keys: `page` is new on the staff booking type read and the public read. Contract validators are closed, so the
  migration, hon-api and hon-web must deploy together.

## Plan

1. Migration `0797_booking_page_self_service.sql`: columns, guard redefinition, page input helper, staff input/save/json,
   public read, the two public functions, grants; 010/011 pins.
2. Contracts: `page` types and validators, find and reschedule outcomes.
3. API: two public routes on the booking type public controller, both on the fixed public call list.
4. Web: page sections, staff editor fields, find/change/cancel card, add to calendar, invite a friend, manage link;
   en/ko/es copy.
5. Proof `test-booking-page-self-service.mjs` (crm-lead-close) and the 0286 proof updated for the new keys.
