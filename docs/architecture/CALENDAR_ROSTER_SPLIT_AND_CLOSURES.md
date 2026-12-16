# Calendar: "this and all future" moves and closure days (0796)

Owner ask (David, 2026-12-15, Manus gap list item 6, approved with all 14 items): change a whole class series from the
calendar and close the school. The proposed fix on the approved list was: ask "just this one or all future?" on move or edit,
and add closure days that cancel classes and block bookings, show on the public booking page, and can send an optional
notice to families. The coordinator allocated migration **0796**. It merges after 0795.

## Spec

**Objective.** On Classes > Calendar, a manager drags or resizes a class that belongs to a roster. The page asks whether the
change is for **just this class** (the 0567 move, unchanged) or for **this and all future classes** of the roster. In Settings >
Block-out dates, a manager can mark a block-out as a **closure**. A closure cancels the classes on those days, keeps families
and appointment pages from booking them, shows on the school's public calendars, and is followed by an optional announcement
to families in the HON Family app.

**Who.** Both changes need the existing `schedule.session.manage` permission at the current school (the Roster page and
0583 rule). The family notice uses the existing announcement command, which needs `family_messages.manage`. There is no new
permission.

### F. This and all future (roster split)

- **F1 When it is offered.** The class is SCHEDULED, has not started, has no attendance, has not been moved on its own
  (0567 detachment), and its current roster is ACTIVE. The calendar cards read gains `rosterFuture` (true when all of these
  hold), and the page only asks the question for such cards.
- **F2 What it does.** The new pattern is the roster's pattern with the dragged class's new start time and length. Its
  weekday replaces the old weekday when the class moves to another day. The new day must be within 6 days of the old one and
  must not already be another weekday of the roster (`CALENDAR_ROSTER_DAY_TAKEN`). The cutover date C is the earlier of the
  class's old and new school dates.
  - The roster is split. The old roster ends on the day before C (or on its first date, when it starts on or after C), with
    the reason "Continued as a new roster from C". A new roster starts on C with the new pattern and copies the old roster's
    program, name, room, capacity, booking rule, kind, lead instructor, ongoing switch and last date. The last date moves by
    the same number of days as the class, when the class moved later.
  - Every class of the old roster on or after C moves to the new pattern and is **adopted** by the new roster. This covers
    classes with booked students, which keep their bookings. Future classes that are CANCELLED move too and stay cancelled,
    so a closure removed later brings them back at the new time. A future class moved on its own, or with attendance, is
    adopted where it is (not moved), so the new roster never adds a second class on its day; the receipt counts it as kept.
    A class whose new local time does not exist (a daylight-saving gap) or would already have started stays where it is,
    and the receipt reports it. Adopted classes follow later changes to the new
    roster, like its own classes. Nothing contacts families.
  - The new roster is then filled from C through the old roster's last filled date (shifted the same way), so that a weekday
    the old roster did not use still gets its classes. A date the new roster already adopted is never filled twice.
- **F3 Adoption.** A new private table `class_series_adoptions(series_id, local_date, class_session_id)` is insert-only and
  never rewritten. The current roster of a class is its latest adoption, otherwise its occurrence. The 0251 fill, the 0239
  fill, the 0567 apply-future, the 0251 series JSON (future count) and the 0736 calendar cards read use the current roster.
- **F4 Command.** `move_calendar_roster_from(subject, session, {expectedVersion, expectedRosterVersion, startsAt, endsAt})`.
  It is a direct human command with the 0567 checks: idempotency key, exact replay and key-reuse refusal, row locks, a version
  check on both the class and the roster (`VERSION_CONFLICT`), audit and outbox events with ids only, and authority checked
  again after the last write. The receipt has the old and new roster ids, the moved, kept and created counts, and the skipped
  dates.

### C. Closure days

- **C1 A closure is a block-out with `cancelsClasses` on.** A block-out add takes an optional `cancelClasses` (default
  false). Plain block-outs keep the 0583/0607 behaviour exactly.
- **C2 Saving a closure cancels that period's classes.** This covers every class of the school whose school-local start
  date is in the closure, is SCHEDULED, starts in the future and has no attendance. The class becomes CANCELLED with the
  reason "Closed: label". Its BOOKED and WAITLISTED bookings become CANCELLED. Two kinds of class are kept and listed in the
  receipt instead: a class with a class-pass booking (the pass use must be given back from Class passes, which only the 0117
  command may do) and a class with a checked-in booking. At most 500 classes are cancelled per closure; a closure that would
  need more is refused (`CALENDAR_SETTINGS_LIMIT`). The receipt has the cancelled class and booking counts and the kept
  classes (id, name, start, reason). Each cancellation is recorded in `calendar_closure_cancellations`. A class that another
  ACTIVE closure already cancelled in the period is recorded on the new closure too, so a class covered by two closures
  stays cancelled until both are removed. The block-out's `cancelledClasses` counts every recorded class that is still
  cancelled, so it can be higher than the receipt's own count.
- **C3 Later roster classes.** A roster class created later (fill, weekly top-up, a new roster) on a day of an ACTIVE closure
  is cancelled as soon as it is created, and recorded the same way. A one-off class that staff add on a closed day is kept,
  after the page asks, as today.
- **C4 Removing a closure** (0583 remove, unchanged input) brings back its cancelled classes that are still CANCELLED and
  still in the future, as SCHEDULED, unless another ACTIVE closure still covers the day or the class's roster has ended. Their bookings stay cancelled, so families book again. The receipt says how many came
  back.
- **C5 Booking.** Cancelled classes cannot be booked by staff, families or the kiosk (existing rules). Booking-type
  appointment times (0286 public pages, 0466 parent app) are not offered on closure days, and booking one is refused.
  Appointments that are already booked are not cancelled; staff see them as before.
- **C6 Public calendars** (0583 S5) gain `closures`: the label and first and last date of each ACTIVE block-out overlapping
  the next 28 days. Plain block-outs are included, because their days are already hidden from families. No other new data
  is shown.
- **C7 Staff reads.** The block-out JSON gains `cancelsClasses` and `cancelledClasses` (how many classes the closure
  cancelled and are still cancelled).
- **C8 Family notice (web only).** After a closure is saved, the page offers "Tell families" with a title and message filled
  in ("Closed Dec 24 to Dec 26: Holiday. Classes on these days are cancelled."). Staff can edit it, and can tick the phone
  alert. It is posted through the existing announcement command (0576/0658), so staff without `family_messages.manage` see
  that it is not available. Nothing is texted or emailed, and nothing is sent unless staff press Post.

**Out of scope.** Editing a class's name, room, capacity or instructor from the calendar (still on the Roster page). Cancelling
one class without a closure. Notifying families about a moved roster. Refunding class-pass uses automatically. Cancelling
booked appointments on closure days.

**Security.** Direct human commands only (HUMAN_UI, no delegation or action request). The exact current school and
organization come from the tenant transaction. Live entitlement, forced RLS, definer functions with an EXECUTE-only runtime
ACL, and no new table privilege. The runtime keeps no UPDATE on class sessions or bookings. Audit and outbox events carry ids
and counts only. Public reads gain only labels and dates.

**Deploy.** The contracts are closed, and the cards read, block-out JSON and public calendar read gain keys. Migration 0796,
hon-api and hon-web deploy together.

**Success.** A DB proof covers:
- splits with the same day, a later day, an earlier day and a roster that starts at C;
- booked classes adopted, detached and attended classes left alone, and a DST skip;
- the day-taken refusal, a stale roster version, replay and key reuse;
- a later revise of the new roster moving adopted classes, and fill not doubling adopted dates;
- closure cancel, kept classes, cancelled bookings, the 500 limit, a later fill on a closed day, restore on remove;
- booking-type times and refusal on closures;
- the public closures list, the cards `rosterFuture` flag, and cross-school isolation.

API and web unit tests cover the scope question, the closure switch, the receipt texts and the notice form.

## Plan

1. Migration 0796:
   - columns: `calendar_block_outs.cancels_classes`;
   - tables: `class_series_adoptions` and `calendar_closure_cancellations`, both forced RLS, immutable, with no runtime
     privilege;
   - helpers: `class_session_current_roster`, `calendar_closure_on`, `calendar_closure_cancel_session`;
   - an occurrence AFTER INSERT trigger for C3;
   - redefined functions: `class_series_fill_dates`, `fill_class_series`, `class_series_apply_future`,
     `class_series_json`, `read_school_calendar_cards`, `calendar_block_out_json`, `save_calendar_block_out`,
     `remove_calendar_block_out`, `school_booking_type_times`, `school_booking_type_time_ok` and
     `read_public_share_calendar`;
   - a new command, `move_calendar_roster_from`;
   - 010 grants, 011 hashes, verify-rls, the activation allowlist where needed, checksums, the manifest and the ceiling.
2. DB proof `test-calendar-roster-split-closures.mjs`, then updates to the 0567/0583/0286 proofs for the new keys and hashes.
3. Contracts: the move-future input and receipt, `rosterFuture`, block-out keys, the closure receipt and public `closures`.
4. API: route `POST .../schedule/calendar/cards/:sessionId/move-future`, and the block-out add accepting `cancelClasses`.
5. Web:
   - the scope question on drag, resize and keyboard move;
   - a closure switch and receipt on Block-out dates;
   - the Tell families form;
   - closures on the public calendar;
   - en/ko/es copy.
6. Unit tests, full API/web tests, `pnpm check`, then a PR and an independent review.
