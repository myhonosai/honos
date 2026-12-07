BEGIN;

-- Weekly and daily briefing sender (Slice B of HON_WEEKLY_BRIEFING.md, email only). 0257 kept the owner switch and send
-- hour, each staff member's "Email me" and the fixed counts-only template; nothing was sent. This migration adds:
--   * "Email me daily" (owner, 2026-12-06): school_briefing_subscriptions.daily_email_enabled and the own-person command
--     set_my_daily_school_briefing. The daily email is yesterday's school day: new leads, new sign-ups, cancellations,
--     revenue (payments recorded or collected online), appointments booked, check-ins, new Google reviews and open tasks.
--   * hon.school_briefing_issues: one row per school, kind (WEEKLY on Mondays, DAILY every day), send date (school time)
--     and staff member. QUEUED rows carry the email (subject, text and the figures the HTML card is drawn from) built at
--     queue time with that person's own Command Center authority; SKIPPED rows say why.
--     Settled rows (SENT, FAILED, UNKNOWN, SKIPPED) never change. The address is never stored: it is read from the
--     person's own account at claim time.
--   * queue_due_school_briefings / claim_school_briefing_issues / record_school_briefing_result: worker only (infra 013).
--     From the send hour until six hours later, school time (weekly: Mondays); outside that window nothing is written, so a late
--     worker or a switch turned on late never sends a stale briefing. A lost answer or an expired lease is UNKNOWN and is
--     never resent; a retryable error is tried at most three times.
--   * read_school_briefing_history: the last four weeks' counts for anyone who can open the briefing card, the reader's
--     own latest result and whether the reader gets the daily email.
-- SMS stays reserved (0257 keeps sms_enabled false).

-- Shape of the figures an email carries: an array of 1 to 12 objects with exactly a label and a value, each one line of
-- 1 to 60 characters with no control characters or angle brackets.
CREATE FUNCTION hon.school_briefing_figures_ok(p jsonb) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path = pg_catalog AS $$
  SELECT jsonb_typeof(p) = 'array' AND jsonb_array_length(p) BETWEEN 1 AND 12
    AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(p) e WHERE jsonb_typeof(e) <> 'object'
      OR (SELECT array_agg(k ORDER BY k) FROM jsonb_object_keys(e) k) IS DISTINCT FROM ARRAY['label','value']
      OR jsonb_typeof(e->'label') <> 'string' OR jsonb_typeof(e->'value') <> 'string'
      OR length(e->>'label') NOT BETWEEN 1 AND 60 OR length(e->>'value') NOT BETWEEN 1 AND 60
      OR (e->>'label') ~ '[[:cntrl:]<>]' OR (e->>'value') ~ '[[:cntrl:]<>]')
$$;

ALTER TABLE hon.school_briefing_subscriptions ADD COLUMN daily_email_enabled boolean NOT NULL DEFAULT false;

CREATE TABLE hon.school_briefing_issues (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL, school_id uuid NOT NULL, principal_id uuid NOT NULL REFERENCES hon.principals(id),
  kind text NOT NULL CHECK (kind IN ('WEEKLY','DAILY')),
  send_date date NOT NULL,
  status text NOT NULL CHECK (status IN ('QUEUED','SENDING','SENT','FAILED','UNKNOWN','SKIPPED')),
  skip_reason text CHECK (skip_reason IN ('NO_ACCESS','NO_EMAIL','OFF','LATE','BUILD_FAILED')),
  -- Written as one flat AND (no BETWEEN) so the stored text is the same after pg_dump/pg_restore (011 pins it by md5).
  subject text CHECK (subject IS NULL OR (length(subject) >= 1 AND length(subject) <= 200 AND subject !~ '[[:cntrl:]]')),
  body text CHECK (body IS NULL OR length(body) BETWEEN 1 AND 4000),
  -- What the HTML card shows: 1 to 12 {label, value} pairs of short plain text (the text part says the same).
  figures jsonb CHECK (figures IS NULL OR hon.school_briefing_figures_ok(figures)),
  attempt_count integer NOT NULL DEFAULT 0 CHECK (attempt_count BETWEEN 0 AND 3),
  next_attempt_at timestamptz NOT NULL DEFAULT now(),
  lease_token uuid, lease_expires_at timestamptz,
  provider_message_id text CHECK (provider_message_id IS NULL OR length(provider_message_id) BETWEEN 1 AND 200),
  created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (organization_id, school_id, principal_id, kind, send_date),
  CHECK (kind = 'DAILY' OR extract(isodow FROM send_date) = 1),
  CHECK ((subject IS NULL) = (figures IS NULL)),
  FOREIGN KEY (school_id, organization_id) REFERENCES hon.schools(id, organization_id),
  CHECK ((status = 'SKIPPED') = (skip_reason IS NOT NULL)),
  CHECK (status = 'SKIPPED' OR subject IS NOT NULL),
  CHECK ((subject IS NULL) = (body IS NULL)),
  CHECK ((status = 'SENDING') = (lease_token IS NOT NULL AND lease_expires_at IS NOT NULL)),
  CHECK ((status = 'SENT') = (provider_message_id IS NOT NULL))
);
CREATE INDEX school_briefing_issues_due ON hon.school_briefing_issues (next_attempt_at, id) WHERE status = 'QUEUED';
CREATE INDEX school_briefing_issues_school_date ON hon.school_briefing_issues (organization_id, school_id, send_date);
ALTER TABLE hon.school_briefing_issues ENABLE ROW LEVEL SECURITY;
ALTER TABLE hon.school_briefing_issues FORCE ROW LEVEL SECURITY;

-- Guard: never removed; identity, kind, date and email never change; settled rows never change; only the worker's own
-- transitions (QUEUED -> SENDING or SKIPPED OFF, SENDING -> QUEUED/SENT/FAILED/UNKNOWN) are allowed.
CREATE FUNCTION hon.guard_school_briefing_issue() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, hon AS $$
BEGIN
  IF TG_OP IN ('DELETE','TRUNCATE') THEN RAISE EXCEPTION 'SCHOOL_BRIEFING_IMMUTABLE' USING ERRCODE = '42501'; END IF;
  IF (NEW.id, NEW.organization_id, NEW.school_id, NEW.principal_id, NEW.kind, NEW.send_date, NEW.subject, NEW.body, NEW.figures, NEW.created_at)
       IS DISTINCT FROM (OLD.id, OLD.organization_id, OLD.school_id, OLD.principal_id, OLD.kind, OLD.send_date, OLD.subject, OLD.body, OLD.figures, OLD.created_at)
     OR OLD.status IN ('SENT','FAILED','UNKNOWN','SKIPPED')
     OR NOT ((OLD.status = 'QUEUED' AND NEW.status IN ('SENDING','SKIPPED'))
          OR (OLD.status = 'SENDING' AND NEW.status IN ('QUEUED','SENT','FAILED','UNKNOWN')))
     OR NEW.attempt_count < OLD.attempt_count THEN
    RAISE EXCEPTION 'SCHOOL_BRIEFING_IMMUTABLE' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER guarded BEFORE UPDATE OR DELETE ON hon.school_briefing_issues FOR EACH ROW EXECUTE FUNCTION hon.guard_school_briefing_issue();
CREATE TRIGGER no_truncate BEFORE TRUNCATE ON hon.school_briefing_issues FOR EACH STATEMENT EXECUTE FUNCTION hon.guard_school_briefing_issue();

-- One account email, or NULL when it is not a plain single address.
CREATE FUNCTION hon.school_briefing_address(p_principal uuid) RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, hon AS $$
  SELECT CASE WHEN u.email::text ~ '^[A-Za-z0-9._%+''-]{1,64}@[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}$' AND length(u.email::text) <= 254
    THEN u.email::text END
  FROM hon.principals p JOIN hon.users u ON u.id = p.user_id
  WHERE p.id = p_principal AND p.is_active AND p.principal_type = 'HUMAN_USER'
$$;

-- Money for the daily email: one currency as "$1,234.50" (USD) or "EUR 1,234.50"; several as "USD 5.00 + EUR 3.00".
CREATE FUNCTION hon.school_briefing_money(p_amounts jsonb) RETURNS text
LANGUAGE sql IMMUTABLE SET search_path = pg_catalog AS $$
  SELECT coalesce(left(string_agg(CASE WHEN jsonb_array_length(p_amounts) = 1 AND a->>'currency' = 'USD' THEN '$' ELSE (a->>'currency') || ' ' END
      || to_char((a->>'minor')::numeric / 100, 'FM999,999,999,990.00'), ' + ' ORDER BY a->>'currency'), 60), '$0.00')
  FROM jsonb_array_elements(coalesce(p_amounts, '[]'::jsonb)) a
$$;

-- The daily figures for one school day [p_from, p_to), computed only after the caller proved the recipient may open the
-- Command Center (reporting.view). Definitions follow the 0331 school reports: a sign-up is a membership whose term started
-- that day; a cancellation is the one audit row each cancellation writes; revenue is staff-recorded tuition payments
-- received that day plus online payments that succeeded that day (operational totals, not accounting figures); check-ins
-- are present, late or make-up attendance at classes that started that day. Open tasks is the Command Center's count now.
CREATE FUNCTION hon.school_briefing_daily_figures(p_org uuid, p_school uuid, p_from timestamptz, p_to timestamptz, p_day date, p_metrics jsonb)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, hon AS $$
  SELECT jsonb_build_array(
    jsonb_build_object('label', 'New leads', 'value', (SELECT count(*) FROM hon.crm_leads l
      WHERE l.organization_id = p_org AND l.school_id = p_school AND l.created_at >= p_from AND l.created_at < p_to)::text),
    jsonb_build_object('label', 'New sign-ups', 'value', (SELECT count(*) FROM hon.memberships m
      WHERE m.organization_id = p_org AND m.school_id = p_school AND m.state <> 'DRAFT'
        AND m.term_started_at >= p_from AND m.term_started_at < p_to)::text),
    jsonb_build_object('label', 'Cancellations', 'value', (SELECT count(DISTINCT a.entity_id) FROM hon.audit_events a
      WHERE a.organization_id = p_org AND a.school_id = p_school AND a.action_code = 'billing.membership.cancel'
        AND a.result = 'SUCCEEDED' AND a.entity_type = 'MEMBERSHIP' AND a.occurred_at >= p_from AND a.occurred_at < p_to)::text),
    jsonb_build_object('label', 'Revenue', 'value', hon.school_briefing_money((SELECT jsonb_agg(jsonb_build_object('currency', z.currency, 'minor', z.minor))
      FROM (SELECT y.currency, sum(y.minor) AS minor FROM (
          SELECT r.currency::text AS currency, r.amount_minor::bigint AS minor FROM hon.invoice_payment_records r
            WHERE r.organization_id = p_org AND r.school_id = p_school AND r.voided_at IS NULL AND r.received_on = p_day
          UNION ALL
          SELECT x.currency::text, x.amount_minor::bigint FROM hon.payment_attempts x
            WHERE x.organization_id = p_org AND x.school_id = p_school AND x.state = 'SUCCEEDED'
              AND coalesce(x.reconciled_at, x.initiated_at) >= p_from AND coalesce(x.reconciled_at, x.initiated_at) < p_to) y
        GROUP BY y.currency) z))),
    jsonb_build_object('label', 'Appointments booked', 'value', (SELECT count(*) FROM hon.crm_appointments c
      WHERE c.organization_id = p_org AND c.school_id = p_school AND c.created_at >= p_from AND c.created_at < p_to)::text),
    jsonb_build_object('label', 'Check-ins', 'value', (SELECT count(*) FROM hon.class_sessions cs
      JOIN hon.attendance_records ar ON ar.class_session_id = cs.id AND ar.organization_id = p_org AND ar.school_id = p_school
      WHERE cs.organization_id = p_org AND cs.school_id = p_school AND cs.status <> 'CANCELLED'
        AND cs.starts_at >= p_from AND cs.starts_at < p_to AND ar.status IN ('PRESENT','LATE','MAKEUP'))::text),
    jsonb_build_object('label', 'New reviews', 'value', (SELECT count(*) FROM hon.school_google_reviews g
      WHERE g.organization_id = p_org AND g.school_id = p_school AND g.reviewed_at >= p_from AND g.reviewed_at < p_to)::text),
    jsonb_build_object('label', 'Open tasks', 'value', CASE
      WHEN p_metrics->'outstandingWorkItems'->>'availability' = 'AVAILABLE' AND jsonb_typeof(p_metrics->'outstandingWorkItems'->'count') = 'number'
        THEN p_metrics->'outstandingWorkItems'->>'count' ELSE 'not available yet' END))
$$;

-- The weekly figures: the 0257 template's lines, as {label, value} pairs for the HTML card.
CREATE FUNCTION hon.school_briefing_weekly_figures(p_metrics jsonb) RETURNS jsonb
LANGUAGE sql IMMUTABLE SET search_path = pg_catalog AS $$
  SELECT jsonb_agg(jsonb_build_object('label', x.label, 'value', CASE
      WHEN p_metrics->x.k->>'availability' = 'AVAILABLE' AND jsonb_typeof(p_metrics->x.k->'count') = 'number'
        THEN p_metrics->x.k->>'count' ELSE 'not available yet' END) ORDER BY x.n)
  FROM (VALUES (1, 'newLeads24h', 'New leads in the last 24 hours'), (2, 'upcomingTrials24h', 'Trial classes in the next 24 hours'),
    (3, 'upcomingTestingEvents30d', 'Testing events in the next 30 days'), (4, 'membershipTermsEnding30d', 'Renewals due in the next 30 days'),
    (5, 'paidInvoicesCreated30d', 'Paid invoices in the last 30 days'), (6, 'pendingActionApprovals', 'Actions waiting for approval'),
    (7, 'outstandingWorkItems', 'Open HON work items'), (8, 'unansweredInquiries', 'Unanswered inquiries'),
    (9, 'attendanceDecline', 'Attendance trend'), (10, 'revenue', 'Revenue')) x(n, k, label)
$$;

-- The daily email: subject "Daily summary, Dec 4, 2026: <school>", a fixed text part over the figures (no names).
CREATE FUNCTION hon.school_briefing_daily_email(p_figures jsonb, p_school_name text, p_day date) RETURNS jsonb
LANGUAGE plpgsql IMMUTABLE SET search_path = pg_catalog AS $$
DECLARE sname text := left(btrim(regexp_replace(coalesce(p_school_name, ''), '[[:cntrl:]<>]+', ' ', 'g')), 120);
  day_text text := trim(to_char(p_day, 'Mon')) || ' ' || extract(day FROM p_day)::int || ', ' || extract(year FROM p_day)::int;
  lines text[] := ARRAY[]::text[]; e jsonb;
BEGIN
  IF sname = '' THEN sname := 'your school'; END IF;
  lines := lines || format('Daily summary for %s, %s.', sname, day_text) || ''::text;
  FOR e IN SELECT x FROM jsonb_array_elements(p_figures) x LOOP lines := lines || ((e->>'label') || ': ' || (e->>'value')); END LOOP;
  lines := lines || ''::text || 'Counts only: this email never includes a student, family or lead name.'::text
    || 'To stop these emails, open HON and turn off "Email me daily" under Weekly briefing.'::text;
  RETURN jsonb_build_object('subject', left('Daily summary, ' || day_text || ': ' || sname, 200), 'text', left(array_to_string(lines, E'\n'), 4000));
END $$;

-- Worker: write today's rows. WEEKLY: subscribers with "Email me" on, on Mondays. DAILY: subscribers with "Email me daily"
-- on, every day, covering yesterday (school time). Both from the send hour until six hours later (school time). Each email
-- is built only after read_school_command_center succeeds with the subscriber's own subject, so only a person who may see
-- the Command Center today gets the numbers; anyone else is SKIPPED NO_ACCESS.
CREATE FUNCTION hon.school_briefing_queue_at(p_limit integer, p_at timestamptz) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, hon AS $$
DECLARE r record; v_mail jsonb; v_metrics jsonb; v_figures jsonb; n_queued integer := 0; n_skipped integer := 0; v_reason text;
BEGIN
  IF p_at IS NULL OR p_limit IS NULL OR p_limit < 1 OR p_limit > 200 THEN RAISE EXCEPTION 'INVALID_SAAS_INPUT' USING ERRCODE = '22023'; END IF;
  IF NOT pg_try_advisory_xact_lock(hashtextextended('hon.queue_due_school_briefings', 0)) THEN
    RETURN jsonb_build_object('queued', 0, 'skipped', 0, 'busy', true);
  END IF;
  FOR r IN
    SELECT st.organization_id, st.school_id, sub.principal_id, s.name AS school_name, s.timezone, u.external_subject, k.kind,
      (date_trunc('day', p_at AT TIME ZONE s.timezone))::date AS send_date
    FROM hon.school_briefing_settings st
    JOIN hon.schools s ON s.id = st.school_id AND s.organization_id = st.organization_id
    JOIN hon.organizations o ON o.id = s.organization_id
    JOIN pg_timezone_names tz ON tz.name = s.timezone
    JOIN hon.school_briefing_subscriptions sub ON sub.organization_id = st.organization_id AND sub.school_id = st.school_id
    CROSS JOIN (VALUES ('WEEKLY'), ('DAILY')) k(kind)
    JOIN hon.principals p ON p.id = sub.principal_id
    LEFT JOIN hon.users u ON u.id = p.user_id
    WHERE st.enabled AND s.status = 'ACTIVE' AND o.status = 'ACTIVE'
      AND ((k.kind = 'WEEKLY' AND sub.email_enabled AND extract(isodow FROM p_at AT TIME ZONE s.timezone) = 1)
        OR (k.kind = 'DAILY' AND sub.daily_email_enabled))
      AND (p_at AT TIME ZONE s.timezone)::time >= make_time(st.send_hour, 0, 0)
      AND (p_at AT TIME ZONE s.timezone)::time < make_time(st.send_hour, 0, 0) + interval '6 hours'
      AND NOT EXISTS (SELECT 1 FROM hon.school_briefing_issues i WHERE i.organization_id = st.organization_id AND i.school_id = st.school_id
        AND i.principal_id = sub.principal_id AND i.kind = k.kind AND i.send_date = (date_trunc('day', p_at AT TIME ZONE s.timezone))::date)
    ORDER BY st.organization_id, st.school_id, sub.principal_id, k.kind
    LIMIT p_limit
  LOOP
    v_mail := NULL; v_figures := NULL; v_reason := NULL;
    IF hon.school_briefing_address(r.principal_id) IS NULL OR r.external_subject IS NULL THEN
      v_reason := CASE WHEN r.external_subject IS NULL OR NOT EXISTS (SELECT 1 FROM hon.principals p WHERE p.id = r.principal_id AND p.is_active)
        THEN 'NO_ACCESS' ELSE 'NO_EMAIL' END;
    ELSE
      BEGIN
        v_metrics := hon.read_school_command_center(r.external_subject, r.organization_id, r.school_id)->'metrics';
        IF r.kind = 'WEEKLY' THEN
          v_mail := hon.school_briefing_email(v_metrics, r.school_name);
          v_figures := hon.school_briefing_weekly_figures(v_metrics);
        ELSE
          -- Yesterday's school day, midnight to midnight in the school's own time zone.
          v_figures := hon.school_briefing_daily_figures(r.organization_id, r.school_id,
            ((r.send_date - 1)::timestamp AT TIME ZONE r.timezone), (r.send_date::timestamp AT TIME ZONE r.timezone), r.send_date - 1, v_metrics);
          v_mail := hon.school_briefing_daily_email(v_figures, r.school_name, r.send_date - 1);
        END IF;
      EXCEPTION
        WHEN insufficient_privilege THEN v_reason := 'NO_ACCESS';
        -- One row that cannot be built (bad data, a broken reader) is settled as SKIPPED BUILD_FAILED so it never
        -- stalls the rest of this tick or the next ones; the person simply gets no email for that day.
        WHEN OTHERS THEN v_reason := 'BUILD_FAILED';
      END;
    END IF;
    IF v_reason IS NULL THEN
      INSERT INTO hon.school_briefing_issues (organization_id, school_id, principal_id, kind, send_date, status, subject, body, figures, next_attempt_at)
      VALUES (r.organization_id, r.school_id, r.principal_id, r.kind, r.send_date, 'QUEUED', v_mail->>'subject', v_mail->>'text', v_figures, now());
      n_queued := n_queued + 1;
    ELSE
      INSERT INTO hon.school_briefing_issues (organization_id, school_id, principal_id, kind, send_date, status, skip_reason)
      VALUES (r.organization_id, r.school_id, r.principal_id, r.kind, r.send_date, 'SKIPPED', v_reason);
      n_skipped := n_skipped + 1;
    END IF;
  END LOOP;
  RETURN jsonb_build_object('queued', n_queued, 'skipped', n_skipped, 'busy', false);
END $$;

-- The worker's entry point: the queue at the database's own clock. (The private _at form exists so the proof can show the
-- Monday window without waiting for a Monday; nobody but the migration owner can run it.)
CREATE FUNCTION hon.queue_due_school_briefings(p_limit integer) RETURNS jsonb
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, hon AS $$
  SELECT hon.school_briefing_queue_at(p_limit, now())
$$;

-- Worker: lease due rows. Before each send it checks again that the switch and the person's "Email me" are still on and
-- the school is active (otherwise SKIPPED OFF), that the row is under 12 hours old (otherwise SKIPPED LATE), reads the
-- address fresh from the account (none: SKIPPED NO_EMAIL), and that the person may still open the Command Center with
-- their own authority (otherwise SKIPPED NO_ACCESS), so access that ends between queue and send stops the email.
CREATE FUNCTION hon.claim_school_briefing_issues(p_limit integer, p_lease_seconds integer)
RETURNS TABLE (issue_id uuid, lease_token uuid, organization_id uuid, school_id uuid, school_name text, recipient_address text, subject text,
  body text, attempt integer, kind text, send_date date, figures jsonb)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, hon AS $$
#variable_conflict use_column
DECLARE v_row hon.school_briefing_issues; v_address text; v_token uuid; v_school text; v_subject text; v_allowed boolean;
BEGIN
  IF p_limit IS NULL OR p_lease_seconds IS NULL OR p_limit < 1 OR p_limit > 100 OR p_lease_seconds < 15 OR p_lease_seconds > 300 THEN
    RAISE EXCEPTION 'INVALID_SAAS_INPUT' USING ERRCODE = '22023';
  END IF;
  UPDATE hon.school_briefing_issues SET status = 'UNKNOWN', lease_token = NULL, lease_expires_at = NULL, updated_at = now()
  WHERE status = 'SENDING' AND lease_expires_at <= now();
  FOR v_row IN
    SELECT i.* FROM hon.school_briefing_issues i WHERE i.status = 'QUEUED' AND i.next_attempt_at <= now()
    ORDER BY i.next_attempt_at, i.id FOR UPDATE OF i SKIP LOCKED LIMIT p_limit
  LOOP
    IF NOT EXISTS (SELECT 1 FROM hon.school_briefing_settings st
          JOIN hon.schools s ON s.id = st.school_id AND s.organization_id = st.organization_id
          JOIN hon.organizations o ON o.id = s.organization_id
          JOIN hon.school_briefing_subscriptions sub ON sub.organization_id = st.organization_id AND sub.school_id = st.school_id
          WHERE st.organization_id = v_row.organization_id AND st.school_id = v_row.school_id AND st.enabled
            AND sub.principal_id = v_row.principal_id AND s.status = 'ACTIVE' AND o.status = 'ACTIVE'
            AND CASE v_row.kind WHEN 'DAILY' THEN sub.daily_email_enabled ELSE sub.email_enabled END)
       THEN
      UPDATE hon.school_briefing_issues SET status = 'SKIPPED', skip_reason = 'OFF', updated_at = now() WHERE id = v_row.id;
      CONTINUE;
    END IF;
    IF v_row.created_at < now() - interval '12 hours' THEN
      UPDATE hon.school_briefing_issues SET status = 'SKIPPED', skip_reason = 'LATE', updated_at = now() WHERE id = v_row.id;
      CONTINUE;
    END IF;
    v_address := hon.school_briefing_address(v_row.principal_id);
    IF v_address IS NULL THEN
      UPDATE hon.school_briefing_issues SET status = 'SKIPPED', skip_reason = 'NO_EMAIL', updated_at = now() WHERE id = v_row.id;
      CONTINUE;
    END IF;
    SELECT u.external_subject INTO v_subject FROM hon.principals p JOIN hon.users u ON u.id = p.user_id
    WHERE p.id = v_row.principal_id AND p.is_active;
    v_allowed := v_subject IS NOT NULL;
    IF v_allowed THEN
      BEGIN
        PERFORM hon.read_school_command_center(v_subject, v_row.organization_id, v_row.school_id);
      EXCEPTION WHEN insufficient_privilege THEN v_allowed := false;
      END;
    END IF;
    IF NOT v_allowed THEN
      UPDATE hon.school_briefing_issues SET status = 'SKIPPED', skip_reason = 'NO_ACCESS', updated_at = now() WHERE id = v_row.id;
      CONTINUE;
    END IF;
    v_token := gen_random_uuid();
    UPDATE hon.school_briefing_issues SET status = 'SENDING', lease_token = v_token,
      lease_expires_at = now() + make_interval(secs => p_lease_seconds), attempt_count = attempt_count + 1, updated_at = now()
    WHERE id = v_row.id RETURNING * INTO v_row;
    SELECT s.name INTO v_school FROM hon.schools s WHERE s.id = v_row.school_id;
    issue_id := v_row.id; lease_token := v_token; organization_id := v_row.organization_id; school_id := v_row.school_id;
    school_name := v_school; recipient_address := v_address; subject := v_row.subject; body := v_row.body;
    attempt := v_row.attempt_count; kind := v_row.kind; send_date := v_row.send_date; figures := v_row.figures;
    RETURN NEXT;
  END LOOP;
END $$;

-- Worker: settle one send. Only the live lease counts; a late answer is not recorded (accepted false).
CREATE FUNCTION hon.record_school_briefing_result(p_issue_id uuid, p_lease_token uuid, p_outcome text, p_provider_message_id text)
RETURNS TABLE (status text, accepted boolean)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, hon AS $$
#variable_conflict use_column
DECLARE v_row hon.school_briefing_issues;
BEGIN
  IF p_issue_id IS NULL OR p_lease_token IS NULL OR p_outcome IS NULL OR p_outcome NOT IN ('ACCEPTED','RETRYABLE','FAILED','UNKNOWN')
     OR (p_outcome = 'ACCEPTED') <> (p_provider_message_id IS NOT NULL)
     OR (p_provider_message_id IS NOT NULL AND (length(p_provider_message_id) NOT BETWEEN 1 AND 200 OR p_provider_message_id ~ '[[:cntrl:]]')) THEN
    RAISE EXCEPTION 'INVALID_SAAS_INPUT' USING ERRCODE = '22023';
  END IF;
  SELECT * INTO v_row FROM hon.school_briefing_issues WHERE id = p_issue_id FOR UPDATE;
  IF v_row.id IS NULL THEN RAISE EXCEPTION 'SCHOOL_BRIEFING_NOT_FOUND' USING ERRCODE = 'P0002'; END IF;
  IF v_row.status <> 'SENDING' OR v_row.lease_token IS DISTINCT FROM p_lease_token OR v_row.lease_expires_at <= now() THEN
    IF v_row.status = 'SENDING' AND v_row.lease_token = p_lease_token THEN
      UPDATE hon.school_briefing_issues SET status = 'UNKNOWN', lease_token = NULL, lease_expires_at = NULL, updated_at = now()
      WHERE id = v_row.id RETURNING * INTO v_row;
    END IF;
    status := v_row.status; accepted := false; RETURN NEXT; RETURN;
  END IF;
  UPDATE hon.school_briefing_issues SET
    status = CASE p_outcome WHEN 'ACCEPTED' THEN 'SENT' WHEN 'RETRYABLE' THEN CASE WHEN attempt_count < 3 THEN 'QUEUED' ELSE 'FAILED' END
      WHEN 'FAILED' THEN 'FAILED' ELSE 'UNKNOWN' END,
    provider_message_id = CASE WHEN p_outcome = 'ACCEPTED' THEN p_provider_message_id END,
    next_attempt_at = CASE WHEN p_outcome = 'RETRYABLE' THEN now() + interval '2 minutes' * power(2, attempt_count) ELSE next_attempt_at END,
    lease_token = NULL, lease_expires_at = NULL, updated_at = now()
  WHERE id = v_row.id RETURNING * INTO v_row;
  status := v_row.status; accepted := true; RETURN NEXT;
END $$;

-- The briefing card: the last four weeks at this school, counts only (no names, no addresses), grouped by the Monday that
-- starts each week (weekly and daily emails together); the reader's own latest result; and whether the reader has
-- "Email me daily" on.
CREATE FUNCTION hon.read_school_briefing_history(p_subject text) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, hon AS $$
DECLARE actor uuid := hon.school_briefing_actor(p_subject, 'READ'); org uuid := hon.current_organization_id(); school uuid := hon.current_school_id();
  v_weeks jsonb; v_monday date;
BEGIN
  SELECT (date_trunc('day', now() AT TIME ZONE s.timezone))::date INTO v_monday FROM hon.schools s WHERE s.id = school AND s.organization_id = org;
  v_monday := v_monday - (extract(isodow FROM v_monday)::int - 1);
  SELECT coalesce(jsonb_agg(w ORDER BY w->>'weekDate' DESC), '[]'::jsonb) INTO v_weeks FROM (
    SELECT jsonb_build_object('weekDate', to_char(x.monday, 'YYYY-MM-DD'),
      'sent', count(*) FILTER (WHERE x.status = 'SENT'),
      'waiting', count(*) FILTER (WHERE x.status IN ('QUEUED','SENDING')),
      'notSent', count(*) FILTER (WHERE x.status IN ('FAILED','UNKNOWN')),
      'skipped', count(*) FILTER (WHERE x.status = 'SKIPPED')) w
    FROM (SELECT i.status, i.send_date - (extract(isodow FROM i.send_date)::int - 1) AS monday
      FROM hon.school_briefing_issues i
      WHERE i.organization_id = org AND i.school_id = school AND i.send_date >= v_monday - 21) x
    GROUP BY x.monday) y;
  RETURN jsonb_build_object('weeks', v_weeks,
    'mine', (SELECT CASE i.status WHEN 'SENDING' THEN 'QUEUED' ELSE i.status END
      FROM hon.school_briefing_issues i WHERE i.organization_id = org AND i.school_id = school AND i.principal_id = actor
      ORDER BY i.send_date DESC, i.created_at DESC LIMIT 1),
    'daily', coalesce((SELECT sub.daily_email_enabled FROM hon.school_briefing_subscriptions sub
      WHERE sub.organization_id = org AND sub.school_id = school AND sub.principal_id = actor), false));
END $$;

-- "Email me daily" for oneself, with the 0257 command shape (closed input, per-person idempotency key, audit, internal
-- outbox event). Turning it on needs the Command Center permission; turning it off never does.
CREATE FUNCTION hon.set_my_daily_school_briefing(p_subject text, p_input jsonb, p_key text, p_request uuid, p_correlation uuid) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, hon AS $$
DECLARE org uuid := hon.current_organization_id(); school uuid := hon.current_school_id(); actor uuid; prior jsonb; need text;
  saved hon.school_briefing_subscriptions%ROWTYPE; values_ jsonb;
BEGIN
  IF p_input IS NULL OR jsonb_typeof(p_input) <> 'object'
     OR (SELECT array_agg(k ORDER BY k) FROM jsonb_object_keys(p_input) k) IS DISTINCT FROM ARRAY['daily']
     OR jsonb_typeof(p_input->'daily') <> 'boolean' THEN
    RAISE EXCEPTION 'SCHOOL_BRIEFING_INVALID' USING ERRCODE = '22023';
  END IF;
  need := CASE WHEN (p_input->>'daily')::boolean THEN 'REPORT' ELSE 'READ' END;
  prior := hon.school_briefing_claim(p_subject, 'DAILY', p_input, p_key, p_request, p_correlation, need);
  IF prior IS NOT NULL THEN RETURN prior; END IF;
  actor := hon.school_briefing_actor(p_subject, need);
  INSERT INTO hon.school_briefing_subscriptions(organization_id, school_id, principal_id, email_enabled, daily_email_enabled)
    VALUES (org, school, actor, false, (p_input->>'daily')::boolean)
    ON CONFLICT (organization_id, school_id, principal_id) DO UPDATE SET daily_email_enabled = EXCLUDED.daily_email_enabled,
      version = hon.school_briefing_subscriptions.version + 1, updated_at = clock_timestamp()
    RETURNING * INTO saved;
  values_ := jsonb_build_object('daily', saved.daily_email_enabled);
  INSERT INTO hon.audit_events(organization_id, school_id, actor_principal_id, source, action_code, entity_type, entity_id, next_state, result, request_id, correlation_id)
    VALUES (org, school, actor, 'HUMAN_UI', 'hon.school_briefing.daily', 'SCHOOL_BRIEFING_SUBSCRIPTION', actor, values_, 'SUCCEEDED', p_request, p_correlation);
  INSERT INTO hon.outbox_events(organization_id, school_id, event_type, schema_version, aggregate_type, aggregate_id, aggregate_version, correlation_id, causation_id, payload)
    VALUES (org, school, 'hon.school_briefing.daily', 1, 'SCHOOL_BRIEFING_SUBSCRIPTION', actor, saved.version, p_correlation, p_request,
      values_ || jsonb_build_object('internalOnly', true));
  RETURN hon.school_briefing_finish(p_subject, p_key, need, actor);
END $$;

DO $$ DECLARE r text; f regprocedure; BEGIN
  REVOKE ALL ON TABLE hon.school_briefing_issues FROM PUBLIC;
  FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker',
      'hon_communication_worker','hon_automation_worker') LOOP
    EXECUTE format('REVOKE ALL ON TABLE hon.school_briefing_issues FROM %I', r);
  END LOOP;
  FOREACH f IN ARRAY ARRAY['hon.guard_school_briefing_issue()','hon.school_briefing_address(uuid)','hon.school_briefing_queue_at(integer,timestamptz)',
    'hon.queue_due_school_briefings(integer)','hon.school_briefing_figures_ok(jsonb)','hon.school_briefing_money(jsonb)',
    'hon.school_briefing_daily_figures(uuid,uuid,timestamptz,timestamptz,date,jsonb)','hon.school_briefing_weekly_figures(jsonb)',
    'hon.school_briefing_daily_email(jsonb,text,date)','hon.set_my_daily_school_briefing(text,jsonb,text,uuid,uuid)',
    'hon.claim_school_briefing_issues(integer,integer)','hon.record_school_briefing_result(uuid,uuid,text,text)',
    'hon.read_school_briefing_history(text)']::regprocedure[] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', f);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker',
        'hon_communication_worker','hon_automation_worker') LOOP
      EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I', f, r);
    END LOOP;
  END LOOP;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'hon_runtime') THEN
    GRANT EXECUTE ON FUNCTION hon.read_school_briefing_history(text), hon.set_my_daily_school_briefing(text,jsonb,text,uuid,uuid) TO hon_runtime;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'hon_communication_worker') THEN
    GRANT EXECUTE ON FUNCTION hon.queue_due_school_briefings(integer), hon.claim_school_briefing_issues(integer,integer),
      hon.record_school_briefing_result(uuid,uuid,text,text) TO hon_communication_worker;
  END IF;
END $$;

COMMIT;
