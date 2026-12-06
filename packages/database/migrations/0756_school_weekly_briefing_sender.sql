BEGIN;

-- Weekly briefing sender (Slice B of HON_WEEKLY_BRIEFING.md, email only). 0257 kept the owner switch and send hour, each
-- staff member's "Email me" and the fixed counts-only template; nothing was sent. This migration adds:
--   * hon.school_briefing_issues: one row per school, week (the Monday date in school time) and staff member. QUEUED rows
--     carry the email built at queue time with that person's own Command Center authority; SKIPPED rows say why.
--     Settled rows (SENT, FAILED, UNKNOWN, SKIPPED) never change. The address is never stored: it is read from the
--     person's own account at claim time.
--   * queue_due_school_briefings / claim_school_briefing_issues / record_school_briefing_result: worker only (infra 013).
--     Mondays from the send hour until six hours later, school time; outside that window nothing is written, so a late
--     worker or a switch turned on late never sends a stale briefing. A lost answer or an expired lease is UNKNOWN and is
--     never resent; a retryable error is tried at most three times.
--   * read_school_briefing_history: the last four weeks' counts for anyone who can open the briefing card.
-- SMS stays reserved (0257 keeps sms_enabled false).

CREATE TABLE hon.school_briefing_issues (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL, school_id uuid NOT NULL, principal_id uuid NOT NULL REFERENCES hon.principals(id),
  week_date date NOT NULL CHECK (extract(isodow FROM week_date) = 1),
  status text NOT NULL CHECK (status IN ('QUEUED','SENDING','SENT','FAILED','UNKNOWN','SKIPPED')),
  skip_reason text CHECK (skip_reason IN ('NO_ACCESS','NO_EMAIL','OFF','LATE')),
  subject text CHECK (subject IS NULL OR (length(subject) BETWEEN 1 AND 200 AND subject !~ '[[:cntrl:]]')),
  body text CHECK (body IS NULL OR length(body) BETWEEN 1 AND 4000),
  attempt_count integer NOT NULL DEFAULT 0 CHECK (attempt_count BETWEEN 0 AND 3),
  next_attempt_at timestamptz NOT NULL DEFAULT now(),
  lease_token uuid, lease_expires_at timestamptz,
  provider_message_id text CHECK (provider_message_id IS NULL OR length(provider_message_id) BETWEEN 1 AND 200),
  created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (organization_id, school_id, principal_id, week_date),
  FOREIGN KEY (school_id, organization_id) REFERENCES hon.schools(id, organization_id),
  CHECK ((status = 'SKIPPED') = (skip_reason IS NOT NULL)),
  CHECK (status = 'SKIPPED' OR subject IS NOT NULL),
  CHECK ((subject IS NULL) = (body IS NULL)),
  CHECK ((status = 'SENDING') = (lease_token IS NOT NULL AND lease_expires_at IS NOT NULL)),
  CHECK ((status = 'SENT') = (provider_message_id IS NOT NULL))
);
CREATE INDEX school_briefing_issues_due ON hon.school_briefing_issues (next_attempt_at, id) WHERE status = 'QUEUED';
CREATE INDEX school_briefing_issues_school_week ON hon.school_briefing_issues (organization_id, school_id, week_date);
ALTER TABLE hon.school_briefing_issues ENABLE ROW LEVEL SECURITY;
ALTER TABLE hon.school_briefing_issues FORCE ROW LEVEL SECURITY;

-- Guard: never removed; identity, week and email never change; settled rows never change; only the worker's own
-- transitions (QUEUED -> SENDING or SKIPPED OFF, SENDING -> QUEUED/SENT/FAILED/UNKNOWN) are allowed.
CREATE FUNCTION hon.guard_school_briefing_issue() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, hon AS $$
BEGIN
  IF TG_OP IN ('DELETE','TRUNCATE') THEN RAISE EXCEPTION 'SCHOOL_BRIEFING_IMMUTABLE' USING ERRCODE = '42501'; END IF;
  IF (NEW.id, NEW.organization_id, NEW.school_id, NEW.principal_id, NEW.week_date, NEW.subject, NEW.body, NEW.created_at)
       IS DISTINCT FROM (OLD.id, OLD.organization_id, OLD.school_id, OLD.principal_id, OLD.week_date, OLD.subject, OLD.body, OLD.created_at)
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

-- Worker: write this week's row for every subscriber of every school whose Monday send hour passed less than six hours
-- ago (school time). Each body is built from read_school_command_center with the subscriber's own subject, so only a
-- person who may see the Command Center today gets the numbers; anyone else is SKIPPED NO_ACCESS.
CREATE FUNCTION hon.school_briefing_queue_at(p_limit integer, p_at timestamptz) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, hon AS $$
DECLARE r record; v_mail jsonb; v_metrics jsonb; n_queued integer := 0; n_skipped integer := 0; v_reason text;
BEGIN
  IF p_at IS NULL OR p_limit IS NULL OR p_limit < 1 OR p_limit > 200 THEN RAISE EXCEPTION 'INVALID_SAAS_INPUT' USING ERRCODE = '22023'; END IF;
  IF NOT pg_try_advisory_xact_lock(hashtextextended('hon.queue_due_school_briefings', 0)) THEN
    RETURN jsonb_build_object('queued', 0, 'skipped', 0, 'busy', true);
  END IF;
  FOR r IN
    SELECT st.organization_id, st.school_id, sub.principal_id, s.name AS school_name, u.external_subject,
      (date_trunc('day', p_at AT TIME ZONE s.timezone))::date AS week_date
    FROM hon.school_briefing_settings st
    JOIN hon.schools s ON s.id = st.school_id AND s.organization_id = st.organization_id
    JOIN hon.organizations o ON o.id = s.organization_id
    JOIN pg_timezone_names tz ON tz.name = s.timezone
    JOIN hon.school_briefing_subscriptions sub ON sub.organization_id = st.organization_id AND sub.school_id = st.school_id AND sub.email_enabled
    JOIN hon.principals p ON p.id = sub.principal_id
    LEFT JOIN hon.users u ON u.id = p.user_id
    WHERE st.enabled AND s.status = 'ACTIVE' AND o.status = 'ACTIVE'
      AND extract(isodow FROM p_at AT TIME ZONE s.timezone) = 1
      AND (p_at AT TIME ZONE s.timezone)::time >= make_time(st.send_hour, 0, 0)
      AND (p_at AT TIME ZONE s.timezone)::time < make_time(st.send_hour, 0, 0) + interval '6 hours'
      AND NOT EXISTS (SELECT 1 FROM hon.school_briefing_issues i WHERE i.organization_id = st.organization_id AND i.school_id = st.school_id
        AND i.principal_id = sub.principal_id AND i.week_date = (date_trunc('day', p_at AT TIME ZONE s.timezone))::date)
    ORDER BY st.organization_id, st.school_id, sub.principal_id
    LIMIT p_limit
  LOOP
    v_mail := NULL; v_reason := NULL;
    IF hon.school_briefing_address(r.principal_id) IS NULL OR r.external_subject IS NULL THEN
      v_reason := CASE WHEN r.external_subject IS NULL OR NOT EXISTS (SELECT 1 FROM hon.principals p WHERE p.id = r.principal_id AND p.is_active)
        THEN 'NO_ACCESS' ELSE 'NO_EMAIL' END;
    ELSE
      BEGIN
        v_metrics := hon.read_school_command_center(r.external_subject, r.organization_id, r.school_id)->'metrics';
        v_mail := hon.school_briefing_email(v_metrics, r.school_name);
      EXCEPTION WHEN insufficient_privilege THEN v_reason := 'NO_ACCESS';
      END;
    END IF;
    IF v_reason IS NULL THEN
      INSERT INTO hon.school_briefing_issues (organization_id, school_id, principal_id, week_date, status, subject, body, next_attempt_at)
      VALUES (r.organization_id, r.school_id, r.principal_id, r.week_date, 'QUEUED', v_mail->>'subject', v_mail->>'text', now());
      n_queued := n_queued + 1;
    ELSE
      INSERT INTO hon.school_briefing_issues (organization_id, school_id, principal_id, week_date, status, skip_reason)
      VALUES (r.organization_id, r.school_id, r.principal_id, r.week_date, 'SKIPPED', v_reason);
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
-- the school is active (otherwise SKIPPED OFF), that the row is under 12 hours old (otherwise SKIPPED LATE), and reads the
-- address fresh from the account (none: SKIPPED NO_EMAIL).
CREATE FUNCTION hon.claim_school_briefing_issues(p_limit integer, p_lease_seconds integer)
RETURNS TABLE (issue_id uuid, lease_token uuid, organization_id uuid, school_id uuid, school_name text, recipient_address text, subject text,
  body text, attempt integer)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, hon AS $$
#variable_conflict use_column
DECLARE v_row hon.school_briefing_issues; v_address text; v_token uuid; v_school text;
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
            AND sub.principal_id = v_row.principal_id AND sub.email_enabled AND s.status = 'ACTIVE' AND o.status = 'ACTIVE')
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
    v_token := gen_random_uuid();
    UPDATE hon.school_briefing_issues SET status = 'SENDING', lease_token = v_token,
      lease_expires_at = now() + make_interval(secs => p_lease_seconds), attempt_count = attempt_count + 1, updated_at = now()
    WHERE id = v_row.id RETURNING * INTO v_row;
    SELECT s.name INTO v_school FROM hon.schools s WHERE s.id = v_row.school_id;
    issue_id := v_row.id; lease_token := v_token; organization_id := v_row.organization_id; school_id := v_row.school_id;
    school_name := v_school; recipient_address := v_address; subject := v_row.subject; body := v_row.body;
    attempt := v_row.attempt_count;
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

-- The briefing card: the last four weeks at this school, counts only (no names, no addresses).
CREATE FUNCTION hon.read_school_briefing_history(p_subject text) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, hon AS $$
DECLARE actor uuid := hon.school_briefing_actor(p_subject, 'READ'); org uuid := hon.current_organization_id(); school uuid := hon.current_school_id();
  v_weeks jsonb;
BEGIN
  SELECT coalesce(jsonb_agg(w ORDER BY w->>'weekDate' DESC), '[]'::jsonb) INTO v_weeks FROM (
    SELECT jsonb_build_object('weekDate', to_char(i.week_date, 'YYYY-MM-DD'),
      'sent', count(*) FILTER (WHERE i.status = 'SENT'),
      'waiting', count(*) FILTER (WHERE i.status IN ('QUEUED','SENDING')),
      'notSent', count(*) FILTER (WHERE i.status IN ('FAILED','UNKNOWN')),
      'skipped', count(*) FILTER (WHERE i.status = 'SKIPPED')) w
    FROM hon.school_briefing_issues i
    WHERE i.organization_id = org AND i.school_id = school
      AND i.week_date >= (SELECT (date_trunc('day', now() AT TIME ZONE s.timezone))::date - 27 FROM hon.schools s WHERE s.id = school)
    GROUP BY i.week_date) x;
  PERFORM hon.school_briefing_actor(p_subject, 'READ');
  RETURN jsonb_build_object('weeks', v_weeks, 'mine', (SELECT CASE i.status WHEN 'SENDING' THEN 'QUEUED' ELSE i.status END
    FROM hon.school_briefing_issues i WHERE i.organization_id = org AND i.school_id = school AND i.principal_id = actor
    ORDER BY i.week_date DESC LIMIT 1));
END $$;

DO $$ DECLARE r text; f regprocedure; BEGIN
  REVOKE ALL ON TABLE hon.school_briefing_issues FROM PUBLIC;
  FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker',
      'hon_communication_worker','hon_automation_worker') LOOP
    EXECUTE format('REVOKE ALL ON TABLE hon.school_briefing_issues FROM %I', r);
  END LOOP;
  FOREACH f IN ARRAY ARRAY['hon.guard_school_briefing_issue()','hon.school_briefing_address(uuid)','hon.school_briefing_queue_at(integer,timestamptz)',
    'hon.queue_due_school_briefings(integer)',
    'hon.claim_school_briefing_issues(integer,integer)','hon.record_school_briefing_result(uuid,uuid,text,text)',
    'hon.read_school_briefing_history(text)']::regprocedure[] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', f);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker',
        'hon_communication_worker','hon_automation_worker') LOOP
      EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I', f, r);
    END LOOP;
  END LOOP;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'hon_runtime') THEN
    GRANT EXECUTE ON FUNCTION hon.read_school_briefing_history(text) TO hon_runtime;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'hon_communication_worker') THEN
    GRANT EXECUTE ON FUNCTION hon.queue_due_school_briefings(integer), hon.claim_school_briefing_issues(integer,integer),
      hon.record_school_briefing_result(uuid,uuid,text,text) TO hon_communication_worker;
  END IF;
END $$;

COMMIT;
