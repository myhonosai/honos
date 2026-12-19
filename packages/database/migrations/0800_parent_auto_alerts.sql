BEGIN;

-- Automatic parent app alerts (0800, assigned by the coordinator 2026-12-15; docs/architecture/REFERRALS_ANNOUNCEMENTS_V2.md,
-- piece 3). The owner asked for a page to set up notifications to the parent app (David, 2026-12-15).
--   U1  Per school, four switches, all OFF until staff with family_messages.manage turn one on: a new invoice, a payment
--       received, a belt test result, and a class reminder (a booked class starting within 2 hours). Turning a switch on
--       records when; only things that happen after that (and in the last 24 hours) are ever alerted, so nothing old is
--       sent. Turning it off stops every alert of that kind not yet sent (SKIPPED SWITCHED_OFF).
--   U2  The phone text never carries an amount, a name or a result: the school's name and one fixed line per kind. The
--       data carries only the kind and the app screen to open, never an id of an invoice, payment, student or class.
--   U3  An alert goes to the live phones (0601 rules) of the student's family only (0658 family check), once per family and
--       source, within 24 hours (a reminder only until the class starts). It is checked again when leased: a voided invoice
--       or payment, a cancelled booking or session is SKIPPED WITHDRAWN.
--   U4  The switches are a versioned command with exact-request idempotency, an audit row and an ids-only outbox event.
-- Nothing sends unless the API is configured to (HON_PARENT_PUSH_APPROVED). The worker discovers and fans out inside its
-- 0601 claim; it gains no new function. The runtime gains EXECUTE on the read and the command only, and no table privilege.
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname=current_user AND (rolsuper OR rolbypassrls)
    AND rolname NOT IN ('hon_runtime','anon','authenticated','service_role')) THEN
    RAISE EXCEPTION 'Parent auto alerts require a trusted migration owner';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname='hon_runtime' AND (rolsuper OR rolbypassrls OR rolcreaterole OR rolcreatedb OR rolinherit OR rolreplication))
    OR EXISTS (SELECT 1 FROM pg_auth_members WHERE member=(SELECT oid FROM pg_roles WHERE rolname='hon_runtime')) THEN
    RAISE EXCEPTION 'Parent auto alerts require a restricted runtime';
  END IF;
  IF to_regprocedure('hon.claim_parent_push_deliveries(integer,integer)') IS NULL
    OR to_regprocedure('hon.parent_push_principal_in_family(uuid,uuid,uuid,uuid)') IS NULL
    OR to_regprocedure('hon.school_announcement_principal_reached(uuid,uuid,uuid,jsonb)') IS NULL
    OR to_regclass('hon.invoice_payment_records') IS NULL OR to_regclass('hon.testing_candidates') IS NULL OR to_regclass('hon.class_bookings') IS NULL THEN
    RAISE EXCEPTION 'Parent auto alerts require 0030, 0240, 0329, 0601, 0658 and 0799';
  END IF;
END $$;

-- ---------- the switches ----------
-- A switch is on when its *_since time is set: the time it was turned on.
CREATE TABLE hon.parent_auto_alert_settings (
  school_id uuid PRIMARY KEY,
  organization_id uuid NOT NULL,
  invoice_since timestamptz,
  payment_since timestamptz,
  belt_since timestamptz,
  reminder_since timestamptz,
  version integer NOT NULL DEFAULT 1 CHECK (version BETWEEN 1 AND 999999999),
  updated_by_principal_id uuid NOT NULL REFERENCES hon.principals(id) ON DELETE RESTRICT,
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  FOREIGN KEY (school_id,organization_id) REFERENCES hon.schools(id,organization_id) ON DELETE RESTRICT
);
ALTER TABLE hon.parent_auto_alert_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE hon.parent_auto_alert_settings FORCE ROW LEVEL SECURITY;
CREATE TRIGGER parent_auto_alert_settings_no_truncate BEFORE TRUNCATE ON hon.parent_auto_alert_settings
  FOR EACH STATEMENT EXECUTE FUNCTION hon.guard_membership_activation_evidence();

CREATE FUNCTION hon.guard_parent_auto_alert_settings() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,hon AS $$
BEGIN
  IF TG_OP='DELETE' THEN RAISE EXCEPTION 'Parent alert switches are never deleted' USING ERRCODE='55000'; END IF;
  IF TG_OP='INSERT' THEN
    IF NEW.version<>1 THEN RAISE EXCEPTION 'Parent alert switches start at version 1' USING ERRCODE='55000'; END IF;
    RETURN NEW;
  END IF;
  IF NEW.school_id<>OLD.school_id OR NEW.organization_id<>OLD.organization_id OR NEW.version<>OLD.version+1 THEN
    RAISE EXCEPTION 'Parent alert switches move one version at a time' USING ERRCODE='55000';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER parent_auto_alert_settings_guard BEFORE INSERT OR UPDATE OR DELETE ON hon.parent_auto_alert_settings
  FOR EACH ROW EXECUTE FUNCTION hon.guard_parent_auto_alert_settings();

-- ---------- the alerts the worker found ----------
CREATE TABLE hon.parent_auto_alerts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL,
  school_id uuid NOT NULL,
  kind text NOT NULL CHECK (kind IN ('INVOICE','PAYMENT','BELT_RESULT','CLASS_REMINDER')),
  source_id uuid NOT NULL,
  family_id uuid NOT NULL,
  due_until timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  fanned_out_at timestamptz,
  UNIQUE (kind,source_id,family_id),
  FOREIGN KEY (school_id,organization_id) REFERENCES hon.schools(id,organization_id) ON DELETE RESTRICT
);
CREATE INDEX parent_auto_alerts_due ON hon.parent_auto_alerts(created_at,id) WHERE fanned_out_at IS NULL;
ALTER TABLE hon.parent_auto_alerts ENABLE ROW LEVEL SECURITY;
ALTER TABLE hon.parent_auto_alerts FORCE ROW LEVEL SECURITY;
CREATE TRIGGER parent_auto_alerts_no_truncate BEFORE TRUNCATE ON hon.parent_auto_alerts
  FOR EACH STATEMENT EXECUTE FUNCTION hon.guard_membership_activation_evidence();

CREATE FUNCTION hon.guard_parent_auto_alert() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,hon AS $$
BEGIN
  IF TG_OP='DELETE' THEN RAISE EXCEPTION 'Parent alerts are never deleted' USING ERRCODE='55000'; END IF;
  IF TG_OP='INSERT' THEN
    IF NEW.fanned_out_at IS NOT NULL THEN RAISE EXCEPTION 'A new parent alert starts waiting' USING ERRCODE='55000'; END IF;
    RETURN NEW;
  END IF;
  IF (NEW.id,NEW.organization_id,NEW.school_id,NEW.kind,NEW.source_id,NEW.family_id,NEW.due_until,NEW.created_at)
      IS DISTINCT FROM (OLD.id,OLD.organization_id,OLD.school_id,OLD.kind,OLD.source_id,OLD.family_id,OLD.due_until,OLD.created_at)
    OR OLD.fanned_out_at IS NOT NULL OR NEW.fanned_out_at IS NULL THEN
    RAISE EXCEPTION 'A parent alert can only be fanned out once' USING ERRCODE='55000';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER parent_auto_alerts_guard BEFORE INSERT OR UPDATE OR DELETE ON hon.parent_auto_alerts
  FOR EACH ROW EXECUTE FUNCTION hon.guard_parent_auto_alert();

-- ---------- when a belt test result was given ----------
-- testing_candidates has no time of its own for the result (updated_at moves on any later edit), so the time a result was
-- given is kept here by a trigger. Only results given after 0800 are known; older ones are never alerted.
CREATE TABLE hon.parent_auto_alert_belt_results (
  candidate_id uuid PRIMARY KEY REFERENCES hon.testing_candidates(id) ON DELETE CASCADE,
  organization_id uuid NOT NULL,
  school_id uuid NOT NULL,
  result text NOT NULL CHECK (result IN ('PASSED','NOT_PASSED','DEFERRED')),
  given_at timestamptz NOT NULL
);
CREATE INDEX parent_auto_alert_belt_results_given ON hon.parent_auto_alert_belt_results(school_id,given_at);
ALTER TABLE hon.parent_auto_alert_belt_results ENABLE ROW LEVEL SECURITY;
ALTER TABLE hon.parent_auto_alert_belt_results FORCE ROW LEVEL SECURITY;
CREATE TRIGGER parent_auto_alert_belt_results_no_truncate BEFORE TRUNCATE ON hon.parent_auto_alert_belt_results
  FOR EACH STATEMENT EXECUTE FUNCTION hon.guard_membership_activation_evidence();

CREATE FUNCTION hon.parent_auto_alert_record_belt_result() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
BEGIN
  IF NEW.result::text IN ('PASSED','NOT_PASSED','DEFERRED') AND (TG_OP='INSERT' OR OLD.result IS DISTINCT FROM NEW.result) THEN
    INSERT INTO hon.parent_auto_alert_belt_results(candidate_id,organization_id,school_id,result,given_at)
      VALUES(NEW.id,NEW.organization_id,NEW.school_id,NEW.result::text,clock_timestamp())
      ON CONFLICT (candidate_id) DO UPDATE SET result=EXCLUDED.result, given_at=EXCLUDED.given_at;
  END IF;
  RETURN NULL;
END $$;
CREATE TRIGGER testing_candidates_parent_alert_result AFTER INSERT OR UPDATE OF result ON hon.testing_candidates
  FOR EACH ROW EXECUTE FUNCTION hon.parent_auto_alert_record_belt_result();

-- ---------- deliveries may carry an automatic alert ----------
ALTER TABLE hon.parent_push_deliveries ADD COLUMN auto_alert_id uuid REFERENCES hon.parent_auto_alerts(id) ON DELETE RESTRICT;
ALTER TABLE hon.parent_push_deliveries DROP CONSTRAINT parent_push_deliveries_one_item;
ALTER TABLE hon.parent_push_deliveries ADD CONSTRAINT parent_push_deliveries_one_item CHECK (num_nonnulls(announcement_id,message_id,auto_alert_id)=1);
ALTER TABLE hon.parent_push_deliveries ADD CONSTRAINT parent_push_deliveries_auto_device UNIQUE (auto_alert_id,device_id);

CREATE OR REPLACE FUNCTION hon.guard_parent_push_delivery() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,hon AS $$
BEGIN
  IF TG_OP='DELETE' THEN RAISE EXCEPTION 'Parent push deliveries are never deleted' USING ERRCODE='55000'; END IF;
  IF TG_OP='INSERT' THEN
    IF NEW.status<>'QUEUED' OR NEW.attempts<>0 OR NEW.ticket_id IS NOT NULL OR NEW.sent_at IS NOT NULL THEN
      RAISE EXCEPTION 'A new parent push delivery starts queued' USING ERRCODE='55000'; END IF;
    RETURN NEW;
  END IF;
  IF NEW.id<>OLD.id OR NEW.organization_id<>OLD.organization_id OR NEW.school_id<>OLD.school_id
    OR NEW.announcement_id IS DISTINCT FROM OLD.announcement_id OR NEW.message_id IS DISTINCT FROM OLD.message_id
    OR NEW.auto_alert_id IS DISTINCT FROM OLD.auto_alert_id
    OR NEW.device_id<>OLD.device_id OR NEW.created_at<>OLD.created_at OR NEW.attempts<OLD.attempts
    OR (OLD.ticket_id IS NOT NULL AND NEW.ticket_id IS DISTINCT FROM OLD.ticket_id)
    OR (OLD.sent_at IS NOT NULL AND NEW.sent_at IS DISTINCT FROM OLD.sent_at)
    OR NOT ((OLD.status='QUEUED' AND NEW.status IN ('SENDING','SKIPPED'))
      OR (OLD.status='SENDING' AND NEW.status IN ('SENT','FAILED','UNKNOWN','QUEUED'))
      OR (OLD.status='SENT' AND NEW.status IN ('CHECKING','UNKNOWN'))
      OR (OLD.status='CHECKING' AND NEW.status IN ('DELIVERED','FAILED','SENT','UNKNOWN'))) THEN
    RAISE EXCEPTION 'A parent push delivery can only move forward' USING ERRCODE='55000';
  END IF;
  RETURN NEW;
END $$;

-- ---------- what each kind says and opens (U2) ----------
CREATE FUNCTION hon.parent_auto_alert_text(kind text) RETURNS text
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog AS $$
  SELECT CASE kind WHEN 'INVOICE' THEN 'You have a new invoice in the app.' WHEN 'PAYMENT' THEN 'Your payment was received. Thank you!'
    WHEN 'BELT_RESULT' THEN 'A belt test result is ready in the app.' WHEN 'CLASS_REMINDER' THEN 'Reminder: you have a class in the next 2 hours.' END
$$;
CREATE FUNCTION hon.parent_auto_alert_screen(kind text) RETURNS text
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog AS $$
  SELECT CASE kind WHEN 'CLASS_REMINDER' THEN 'schedule' ELSE 'home' END
$$;

-- The families of a membership's student (the participant as a STUDENT family member).
CREATE FUNCTION hon.parent_auto_alert_membership_families(org uuid, school uuid, membership uuid) RETURNS SETOF uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
  SELECT DISTINCT fm.family_id FROM hon.memberships m
  JOIN hon.family_members fm ON fm.person_id=m.participant_person_id AND fm.organization_id=m.organization_id AND fm.school_id=m.school_id
    AND fm.member_role='STUDENT'::hon.family_member_role
  WHERE m.id=membership AND m.organization_id=org AND m.school_id=school
$$;
-- The families of a student profile.
CREATE FUNCTION hon.parent_auto_alert_student_families(org uuid, school uuid, student uuid) RETURNS SETOF uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
  SELECT DISTINCT fm.family_id FROM hon.student_profiles sp
  JOIN hon.family_members fm ON fm.person_id=sp.person_id AND fm.organization_id=sp.organization_id AND fm.school_id=sp.school_id
    AND fm.member_role='STUDENT'::hon.family_member_role
  WHERE sp.id=student AND sp.organization_id=org AND sp.school_id=school
$$;

-- U1/U3 discovery: new alerts for switches that are on, for things after the switch went on and within 24 hours (or, for a
-- reminder, a booked class starting within 2 hours). Ones already found are left out, so a backlog moves on. Invoices carry no issue time: a new invoice is one issued within 24
-- hours of being created (0558 creates and issues in one command; 0322/0760 insert it issued). At most 500 of each kind a call; the rest are found on the next call.
CREATE FUNCTION hon.parent_auto_alert_discover(at timestamptz) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
BEGIN
  INSERT INTO hon.parent_auto_alerts(organization_id,school_id,kind,source_id,family_id,due_until)
    SELECT i.organization_id,i.school_id,'INVOICE',i.id,f.family,i.created_at+interval '24 hours'
    FROM hon.parent_auto_alert_settings s
    JOIN hon.invoices i ON i.school_id=s.school_id AND i.organization_id=s.organization_id AND i.status='ISSUED'
      AND i.created_at>greatest(s.invoice_since,at-interval '24 hours') AND i.membership_id IS NOT NULL
    CROSS JOIN LATERAL hon.parent_auto_alert_membership_families(i.organization_id,i.school_id,i.membership_id) f(family)
    WHERE s.invoice_since IS NOT NULL
      AND NOT EXISTS(SELECT 1 FROM hon.parent_auto_alerts x WHERE x.kind='INVOICE' AND x.source_id=i.id AND x.family_id=f.family) ORDER BY i.created_at LIMIT 500
    ON CONFLICT DO NOTHING;
  INSERT INTO hon.parent_auto_alerts(organization_id,school_id,kind,source_id,family_id,due_until)
    SELECT r.organization_id,r.school_id,'PAYMENT',r.id,f.family,r.recorded_at+interval '24 hours'
    FROM hon.parent_auto_alert_settings s
    JOIN hon.invoice_payment_records r ON r.school_id=s.school_id AND r.organization_id=s.organization_id AND r.voided_at IS NULL
      AND r.recorded_at>greatest(s.payment_since,at-interval '24 hours')
    JOIN hon.invoices i ON i.id=r.invoice_id AND i.organization_id=r.organization_id AND i.school_id=r.school_id AND i.membership_id IS NOT NULL
    CROSS JOIN LATERAL hon.parent_auto_alert_membership_families(i.organization_id,i.school_id,i.membership_id) f(family)
    WHERE s.payment_since IS NOT NULL
      AND NOT EXISTS(SELECT 1 FROM hon.parent_auto_alerts x WHERE x.kind='PAYMENT' AND x.source_id=r.id AND x.family_id=f.family) ORDER BY r.recorded_at LIMIT 500
    ON CONFLICT DO NOTHING;
  INSERT INTO hon.parent_auto_alerts(organization_id,school_id,kind,source_id,family_id,due_until)
    SELECT c.organization_id,c.school_id,'BELT_RESULT',c.id,f.family,g.given_at+interval '24 hours'
    FROM hon.parent_auto_alert_settings s
    JOIN hon.parent_auto_alert_belt_results g ON g.school_id=s.school_id AND g.organization_id=s.organization_id
      AND g.given_at>greatest(s.belt_since,at-interval '24 hours') AND g.given_at<=at
    JOIN hon.testing_candidates c ON c.id=g.candidate_id AND c.school_id=g.school_id AND c.organization_id=g.organization_id
      AND c.result IN ('PASSED','NOT_PASSED','DEFERRED')
    JOIN hon.student_curriculum_enrollments e ON e.id=c.student_curriculum_enrollment_id AND e.organization_id=c.organization_id AND e.school_id=c.school_id
    CROSS JOIN LATERAL hon.parent_auto_alert_student_families(e.organization_id,e.school_id,e.student_profile_id) f(family)
    WHERE s.belt_since IS NOT NULL
      AND NOT EXISTS(SELECT 1 FROM hon.parent_auto_alerts x WHERE x.kind='BELT_RESULT' AND x.source_id=c.id AND x.family_id=f.family) ORDER BY g.given_at LIMIT 500
    ON CONFLICT DO NOTHING;
  INSERT INTO hon.parent_auto_alerts(organization_id,school_id,kind,source_id,family_id,due_until)
    SELECT b.organization_id,b.school_id,'CLASS_REMINDER',b.id,f.family,cs.starts_at
    FROM hon.parent_auto_alert_settings s
    JOIN hon.class_sessions cs ON cs.school_id=s.school_id AND cs.organization_id=s.organization_id AND cs.status<>'CANCELLED'
      AND cs.starts_at>at AND cs.starts_at<=at+interval '2 hours' AND cs.starts_at>s.reminder_since
    JOIN hon.class_bookings b ON b.class_session_id=cs.id AND b.organization_id=cs.organization_id AND b.school_id=cs.school_id AND b.status='BOOKED'
    CROSS JOIN LATERAL hon.parent_auto_alert_student_families(b.organization_id,b.school_id,b.student_profile_id) f(family)
    WHERE s.reminder_since IS NOT NULL
      AND NOT EXISTS(SELECT 1 FROM hon.parent_auto_alerts x WHERE x.kind='CLASS_REMINDER' AND x.source_id=b.id AND x.family_id=f.family) ORDER BY cs.starts_at LIMIT 500
    ON CONFLICT DO NOTHING;
END $$;

-- U1/U3 at lease time: why an automatic alert must not be sent now, or NULL.
CREATE FUNCTION hon.parent_auto_alert_skip(a hon.parent_auto_alerts, at timestamptz) RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
  SELECT CASE
    WHEN NOT EXISTS(SELECT 1 FROM hon.parent_auto_alert_settings s WHERE s.school_id=a.school_id AND s.organization_id=a.organization_id
      AND CASE a.kind WHEN 'INVOICE' THEN s.invoice_since WHEN 'PAYMENT' THEN s.payment_since WHEN 'BELT_RESULT' THEN s.belt_since ELSE s.reminder_since END IS NOT NULL)
      THEN 'SWITCHED_OFF'
    WHEN a.due_until<=at THEN 'STALE'
    WHEN a.kind='INVOICE' AND NOT EXISTS(SELECT 1 FROM hon.invoices i WHERE i.id=a.source_id AND i.status='ISSUED') THEN 'WITHDRAWN'
    WHEN a.kind='PAYMENT' AND NOT EXISTS(SELECT 1 FROM hon.invoice_payment_records r WHERE r.id=a.source_id AND r.voided_at IS NULL) THEN 'WITHDRAWN'
    WHEN a.kind='BELT_RESULT' AND NOT EXISTS(SELECT 1 FROM hon.testing_candidates c WHERE c.id=a.source_id AND c.result IN ('PASSED','NOT_PASSED','DEFERRED')) THEN 'WITHDRAWN'
    WHEN a.kind='CLASS_REMINDER' AND NOT EXISTS(SELECT 1 FROM hon.class_bookings b JOIN hon.class_sessions cs ON cs.id=b.class_session_id
      WHERE b.id=a.source_id AND b.status='BOOKED' AND cs.status<>'CANCELLED') THEN 'WITHDRAWN'
  END
$$;

-- ---------- worker claim: 0799 plus automatic alerts; one more column, the app screen for an automatic alert ----------
DROP FUNCTION hon.claim_parent_push_deliveries(integer,integer);
CREATE FUNCTION hon.claim_parent_push_deliveries(p_limit integer, p_lease_seconds integer)
RETURNS TABLE(delivery_id uuid, lease_token uuid, expo_token text, title text, body text, push_kind text, announcement_id uuid, thread_id uuid, attempts integer,
  alert_screen text)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE at timestamptz:=clock_timestamp(); a hon.school_announcements; r hon.parent_push_requests; u hon.parent_auto_alerts; q record; reason text; tok uuid;
BEGIN
  IF p_limit IS NULL OR p_limit NOT BETWEEN 1 AND 100 OR p_lease_seconds IS NULL OR p_lease_seconds NOT BETWEEN 30 AND 300 THEN
    RAISE EXCEPTION 'INVALID_PARENT_PUSH_INPUT' USING ERRCODE='22023'; END IF;
  UPDATE hon.parent_push_deliveries x SET status='UNKNOWN',failure_code='LEASE_EXPIRED',lease_token=NULL,lease_until=NULL,finished_at=at
    WHERE x.status='SENDING' AND x.lease_until<=at;
  -- Announcements staff asked to push: published, live for under 24 hours, fanned out once to the live phones the audience reaches.
  FOR a IN SELECT s.* FROM hon.school_announcements s JOIN hon.parent_push_requests pr ON pr.announcement_id=s.id AND pr.fanned_out_at IS NULL
      WHERE s.status='PUBLISHED' AND coalesce(s.visible_from,s.published_at)<=at AND coalesce(s.visible_from,s.published_at)>at-interval '24 hours'
      AND NOT EXISTS(SELECT 1 FROM hon.parent_push_fanouts f WHERE f.announcement_id=s.id)
      ORDER BY coalesce(s.visible_from,s.published_at), s.id LIMIT 20 FOR UPDATE OF s, pr SKIP LOCKED LOOP
    UPDATE hon.parent_push_requests pr SET fanned_out_at=at WHERE pr.announcement_id=a.id;
    INSERT INTO hon.parent_push_fanouts(announcement_id,organization_id,school_id) VALUES(a.id,a.organization_id,a.school_id)
      ON CONFLICT DO NOTHING;
    IF FOUND THEN
      INSERT INTO hon.parent_push_deliveries(organization_id,school_id,announcement_id,device_id)
        SELECT a.organization_id,a.school_id,a.id,d.id FROM hon.parent_push_devices d
        WHERE d.organization_id=a.organization_id AND d.school_id=a.school_id AND d.revoked_at IS NULL
          AND hon.parent_push_principal_live_at(d.principal_id,a.organization_id,a.school_id)
          AND hon.school_announcement_principal_reached(d.principal_id,a.organization_id,a.school_id,a.audience);
    END IF;
  END LOOP;
  -- Family message replies staff asked to push: under 24 hours, fanned out once to that family's live phones only.
  FOR r IN SELECT x.* FROM hon.parent_push_requests x WHERE x.kind='FAMILY_MESSAGE' AND x.fanned_out_at IS NULL AND x.requested_at>at-interval '24 hours'
      ORDER BY x.requested_at, x.id LIMIT 50 FOR UPDATE SKIP LOCKED LOOP
    UPDATE hon.parent_push_requests pr SET fanned_out_at=at WHERE pr.id=r.id;
    INSERT INTO hon.parent_push_deliveries(organization_id,school_id,message_id,device_id)
      SELECT r.organization_id,r.school_id,r.message_id,d.id FROM hon.parent_push_devices d
      WHERE d.organization_id=r.organization_id AND d.school_id=r.school_id AND d.revoked_at IS NULL
        AND hon.parent_push_principal_in_family(d.principal_id,r.organization_id,r.school_id,r.family_id)
      ON CONFLICT DO NOTHING;
  END LOOP;
  -- 0800: automatic alerts for switches that are on, fanned out once to that family's live phones only.
  PERFORM hon.parent_auto_alert_discover(at);
  -- Ones whose 24 hours ran out before they were fanned out are closed without a delivery, so none stays open.
  UPDATE hon.parent_auto_alerts y SET fanned_out_at=at WHERE y.id IN (SELECT x.id FROM hon.parent_auto_alerts x
    WHERE x.fanned_out_at IS NULL AND x.due_until<=at ORDER BY x.created_at, x.id LIMIT 1000 FOR UPDATE SKIP LOCKED);
  FOR u IN SELECT x.* FROM hon.parent_auto_alerts x WHERE x.fanned_out_at IS NULL AND x.due_until>at
      ORDER BY x.created_at, x.id LIMIT 200 FOR UPDATE SKIP LOCKED LOOP
    UPDATE hon.parent_auto_alerts y SET fanned_out_at=at WHERE y.id=u.id;
    IF hon.parent_auto_alert_skip(u,at) IS NULL THEN
      INSERT INTO hon.parent_push_deliveries(organization_id,school_id,auto_alert_id,device_id)
        SELECT u.organization_id,u.school_id,u.id,d.id FROM hon.parent_push_devices d
        WHERE d.organization_id=u.organization_id AND d.school_id=u.school_id AND d.revoked_at IS NULL
          AND hon.parent_push_principal_in_family(d.principal_id,u.organization_id,u.school_id,u.family_id)
        ON CONFLICT DO NOTHING;
    END IF;
  END LOOP;
  FOR q IN SELECT x.id, x.announcement_id ann, x.message_id msg, x.auto_alert_id auto, x.attempts tries, d.expo_token tokn, d.principal_id pid, d.revoked_at drev,
        s.status astatus, coalesce(s.visible_from,s.published_at) apub, s.title atitle, s.audience aaud, m.created_at mat, m.family_id mfam, m.thread_id mthr,
        u2 AS alert, x.organization_id org, x.school_id sch, sc.name sname
      FROM hon.parent_push_deliveries x JOIN hon.parent_push_devices d ON d.id=x.device_id
      LEFT JOIN hon.school_announcements s ON s.id=x.announcement_id
      LEFT JOIN hon.family_messages m ON m.id=x.message_id
      LEFT JOIN hon.parent_auto_alerts u2 ON u2.id=x.auto_alert_id
      JOIN hon.schools sc ON sc.id=x.school_id AND sc.organization_id=x.organization_id
      WHERE x.status='QUEUED' ORDER BY x.created_at, x.id LIMIT p_limit FOR UPDATE OF x SKIP LOCKED LOOP
    reason:=CASE WHEN q.ann IS NOT NULL AND q.astatus IS DISTINCT FROM 'PUBLISHED' THEN 'WITHDRAWN'
      WHEN (q.ann IS NOT NULL AND q.apub<=at-interval '24 hours') OR (q.msg IS NOT NULL AND (q.mat IS NULL OR q.mat<=at-interval '24 hours')) THEN 'STALE'
      WHEN q.auto IS NOT NULL AND hon.parent_auto_alert_skip(q.alert,at) IS NOT NULL THEN hon.parent_auto_alert_skip(q.alert,at)
      WHEN q.drev IS NOT NULL THEN 'DEVICE_REVOKED'
      WHEN NOT hon.parent_push_principal_live_at(q.pid,q.org,q.sch) THEN 'NOT_LIVE'
      WHEN q.msg IS NOT NULL AND NOT hon.parent_push_principal_in_family(q.pid,q.org,q.sch,q.mfam) THEN 'NOT_LIVE'
      WHEN q.auto IS NOT NULL AND NOT hon.parent_push_principal_in_family(q.pid,q.org,q.sch,(q.alert).family_id) THEN 'NOT_LIVE'
      WHEN q.ann IS NOT NULL AND NOT hon.school_announcement_principal_reached(q.pid,q.org,q.sch,q.aaud) THEN 'NOT_LIVE' END;
    IF reason IS NOT NULL THEN
      UPDATE hon.parent_push_deliveries SET status='SKIPPED',failure_code=reason,finished_at=at WHERE id=q.id;
    ELSE
      tok:=gen_random_uuid();
      UPDATE hon.parent_push_deliveries SET status='SENDING',lease_token=tok,lease_until=at+make_interval(secs=>p_lease_seconds),
        attempts=q.tries+1 WHERE id=q.id;
      delivery_id:=q.id; lease_token:=tok; expo_token:=q.tokn; title:=left(q.sname,100); attempts:=q.tries+1;
      IF q.ann IS NOT NULL THEN
        body:=q.atitle; push_kind:='school_announcement'; announcement_id:=q.ann; thread_id:=NULL; alert_screen:=NULL;
      ELSIF q.msg IS NOT NULL THEN
        body:='You have a new message from the school.'; push_kind:='school_message'; announcement_id:=NULL; thread_id:=q.mthr; alert_screen:=NULL;
      ELSE
        body:=hon.parent_auto_alert_text((q.alert).kind); push_kind:='school_update'; announcement_id:=NULL; thread_id:=NULL;
        alert_screen:=hon.parent_auto_alert_screen((q.alert).kind);
      END IF;
      RETURN NEXT;
    END IF;
  END LOOP;
END $$;

-- ---------- staff page: the switches ----------
CREATE FUNCTION hon.require_parent_auto_alerts_actor(subject text) RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
BEGIN
  BEGIN
    RETURN hon.require_family_messages_actor(subject);
  EXCEPTION WHEN insufficient_privilege THEN
    RAISE EXCEPTION 'PARENT_ALERTS_FORBIDDEN' USING ERRCODE='42501';
  END;
END $$;

CREATE FUNCTION hon.parent_auto_alert_settings_json(org uuid, school uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
  SELECT jsonb_build_object(
    'invoiceIssued',coalesce(s.invoice_since IS NOT NULL,false),'paymentReceived',coalesce(s.payment_since IS NOT NULL,false),
    'beltResult',coalesce(s.belt_since IS NOT NULL,false),'classReminder',coalesce(s.reminder_since IS NOT NULL,false),
    'version',coalesce(s.version,0),'updatedAt',hon.family_message_time(s.updated_at),
    'sentLast7Days',(SELECT jsonb_build_object(
      'invoiceIssued',count(*) FILTER (WHERE u.kind='INVOICE'),'paymentReceived',count(*) FILTER (WHERE u.kind='PAYMENT'),
      'beltResult',count(*) FILTER (WHERE u.kind='BELT_RESULT'),'classReminder',count(*) FILTER (WHERE u.kind='CLASS_REMINDER'))
      FROM hon.parent_push_deliveries d JOIN hon.parent_auto_alerts u ON u.id=d.auto_alert_id
      WHERE d.organization_id=org AND d.school_id=school AND d.status IN ('SENT','CHECKING','DELIVERED') AND d.sent_at>clock_timestamp()-interval '7 days'))
  FROM (SELECT 1) one LEFT JOIN hon.parent_auto_alert_settings s ON s.school_id=school AND s.organization_id=org
$$;

CREATE FUNCTION hon.read_parent_auto_alert_settings(subject text) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE actor uuid; result jsonb;
BEGIN
  actor:=hon.require_parent_auto_alerts_actor(subject);
  result:=hon.parent_auto_alert_settings_json(hon.current_organization_id(),hon.current_school_id());
  IF hon.require_parent_auto_alerts_actor(subject) IS DISTINCT FROM actor THEN RAISE EXCEPTION 'PARENT_ALERTS_FORBIDDEN' USING ERRCODE='42501'; END IF;
  RETURN result;
END $$;

-- U4: set all four switches at the expected version (0 when never set). A switch turned on records now; one left on keeps
-- its time; one turned off clears it.
CREATE FUNCTION hon.set_parent_auto_alert_settings(subject text, p jsonb, key text, request uuid, correlation uuid) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE actor uuid; prior jsonb; s hon.parent_auto_alert_settings; found_row boolean; expected integer; result jsonb; ids jsonb; before jsonb;
  org uuid:=hon.current_organization_id(); school uuid:=hon.current_school_id(); at timestamptz:=clock_timestamp();
BEGIN
  IF jsonb_typeof(p) IS DISTINCT FROM 'object'
    OR (SELECT array_agg(k ORDER BY k) FROM jsonb_object_keys(p) k) IS DISTINCT FROM ARRAY['beltResult','classReminder','expectedVersion','invoiceIssued','paymentReceived']
    OR jsonb_typeof(p->'expectedVersion') IS DISTINCT FROM 'number' OR (p->>'expectedVersion') !~ '^(0|[1-9][0-9]{0,8})$'
    OR jsonb_typeof(p->'invoiceIssued') IS DISTINCT FROM 'boolean' OR jsonb_typeof(p->'paymentReceived') IS DISTINCT FROM 'boolean'
    OR jsonb_typeof(p->'beltResult') IS DISTINCT FROM 'boolean' OR jsonb_typeof(p->'classReminder') IS DISTINCT FROM 'boolean'
    OR NOT hon.membership_command_args_ok(subject,key,request,correlation) OR key ~ '[[:cntrl:]]' THEN
    RAISE EXCEPTION 'VALIDATION_FAILED' USING ERRCODE='22023'; END IF;
  expected:=(p->>'expectedVersion')::integer;
  actor:=hon.require_parent_auto_alerts_actor(subject);
  prior:=hon.family_message_begin(actor,key,encode(sha256(convert_to('parent_auto_alerts.set:'||expected||':'||(p->>'invoiceIssued')||':'||(p->>'paymentReceived')
    ||':'||(p->>'beltResult')||':'||(p->>'classReminder'),'UTF8')),'hex'));
  IF prior IS NOT NULL THEN
    IF hon.require_parent_auto_alerts_actor(subject) IS DISTINCT FROM actor THEN RAISE EXCEPTION 'PARENT_ALERTS_FORBIDDEN' USING ERRCODE='42501'; END IF;
    RETURN jsonb_build_object('receipt',prior,'replayed',true);
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('hon.parent_auto_alert_settings:'||school::text,0));
  SELECT * INTO s FROM hon.parent_auto_alert_settings x WHERE x.school_id=school AND x.organization_id=org FOR UPDATE;
  found_row:=FOUND;
  IF coalesce(s.version,0)<>expected THEN RAISE EXCEPTION 'VERSION_CONFLICT' USING ERRCODE='40001'; END IF;
  before:=jsonb_build_object('invoiceIssued',s.invoice_since IS NOT NULL,'paymentReceived',s.payment_since IS NOT NULL,
    'beltResult',s.belt_since IS NOT NULL,'classReminder',s.reminder_since IS NOT NULL,'version',coalesce(s.version,0));
  IF found_row THEN
    UPDATE hon.parent_auto_alert_settings x SET
      invoice_since=CASE WHEN (p->>'invoiceIssued')::boolean THEN coalesce(x.invoice_since,at) END,
      payment_since=CASE WHEN (p->>'paymentReceived')::boolean THEN coalesce(x.payment_since,at) END,
      belt_since=CASE WHEN (p->>'beltResult')::boolean THEN coalesce(x.belt_since,at) END,
      reminder_since=CASE WHEN (p->>'classReminder')::boolean THEN coalesce(x.reminder_since,at) END,
      version=x.version+1, updated_by_principal_id=actor, updated_at=at
      WHERE x.school_id=school RETURNING * INTO s;
  ELSE
    INSERT INTO hon.parent_auto_alert_settings(school_id,organization_id,invoice_since,payment_since,belt_since,reminder_since,updated_by_principal_id,updated_at)
      VALUES(school,org,CASE WHEN (p->>'invoiceIssued')::boolean THEN at END,CASE WHEN (p->>'paymentReceived')::boolean THEN at END,
        CASE WHEN (p->>'beltResult')::boolean THEN at END,CASE WHEN (p->>'classReminder')::boolean THEN at END,actor,at) RETURNING * INTO s;
  END IF;
  result:=hon.parent_auto_alert_settings_json(org,school);
  ids:=jsonb_build_object('invoiceIssued',s.invoice_since IS NOT NULL,'paymentReceived',s.payment_since IS NOT NULL,
    'beltResult',s.belt_since IS NOT NULL,'classReminder',s.reminder_since IS NOT NULL,'version',s.version);
  INSERT INTO hon.audit_events(organization_id,school_id,actor_principal_id,source,action_code,entity_type,entity_id,prior_state,next_state,result,request_id,correlation_id)
    VALUES(org,school,actor,'HUMAN_UI','parent_auto_alerts.set','PARENT_AUTO_ALERT_SETTINGS',school,before,ids,'SUCCEEDED',request,correlation);
  INSERT INTO hon.outbox_events(organization_id,school_id,event_type,schema_version,aggregate_type,aggregate_id,aggregate_version,correlation_id,causation_id,payload)
    VALUES(org,school,'parent_auto_alerts.updated',1,'PARENT_AUTO_ALERT_SETTINGS',school,s.version,correlation,request,ids);
  UPDATE hon.idempotency_records SET status='COMPLETED',response_status=200,response_body=result
    WHERE organization_id=org AND school_id=school AND principal_id=actor AND idempotency_key=key;
  IF hon.require_parent_auto_alerts_actor(subject) IS DISTINCT FROM actor THEN RAISE EXCEPTION 'PARENT_ALERTS_FORBIDDEN' USING ERRCODE='42501'; END IF;
  RETURN jsonb_build_object('receipt',result,'replayed',false);
END $$;

COMMENT ON TABLE hon.parent_auto_alert_settings IS '0800: per-school automatic parent app alert switches; a switch is on while its *_since time is set.';
COMMENT ON TABLE hon.parent_auto_alerts IS '0800: automatic alerts the push worker found (ids only); fanned out once to the family''s live phones.';
COMMENT ON FUNCTION hon.claim_parent_push_deliveries(integer,integer) IS
'0601/0658/0799/0800 worker: expire lost send leases as UNKNOWN; fan out once the announcements and replies staff asked to push and the automatic alerts whose switch is on; re-check and lease queued deliveries.';
COMMENT ON FUNCTION hon.set_parent_auto_alert_settings(text,jsonb,text,uuid,uuid) IS
'0800 staff command (family_messages.manage): set the four automatic parent alert switches at the exact version.';

DO $$ DECLARE r text; f text; t text;
  entry text[]:=ARRAY['hon.read_parent_auto_alert_settings(text)','hon.set_parent_auto_alert_settings(text,jsonb,text,uuid,uuid)'];
  worker_entry text:='hon.claim_parent_push_deliveries(integer,integer)';
  fns text[]:=ARRAY['hon.guard_parent_auto_alert_settings()','hon.guard_parent_auto_alert()','hon.guard_parent_push_delivery()',
    'hon.parent_auto_alert_text(text)','hon.parent_auto_alert_screen(text)','hon.parent_auto_alert_membership_families(uuid,uuid,uuid)',
    'hon.parent_auto_alert_student_families(uuid,uuid,uuid)','hon.parent_auto_alert_discover(timestamp with time zone)',
    'hon.parent_auto_alert_skip(hon.parent_auto_alerts,timestamp with time zone)','hon.require_parent_auto_alerts_actor(text)',
    'hon.parent_auto_alert_settings_json(uuid,uuid)','hon.parent_auto_alert_record_belt_result()',worker_entry]||entry; BEGIN
  FOREACH f IN ARRAY fns LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC',f);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker','hon_communication_worker') LOOP
      EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I',f,r); END LOOP;
  END LOOP;
  FOREACH t IN ARRAY ARRAY['hon.parent_auto_alert_settings','hon.parent_auto_alerts','hon.parent_auto_alert_belt_results'] LOOP
    EXECUTE format('REVOKE ALL ON TABLE %s FROM PUBLIC',t);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker','hon_communication_worker') LOOP
      EXECUTE format('REVOKE ALL ON TABLE %s FROM %I',t,r); END LOOP;
  END LOOP;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='hon_communication_worker') THEN
    GRANT EXECUTE ON FUNCTION hon.claim_parent_push_deliveries(integer,integer) TO hon_communication_worker;
  END IF;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='hon_runtime') THEN
    FOREACH f IN ARRAY entry LOOP EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO hon_runtime',f); END LOOP;
    IF EXISTS(SELECT 1 FROM unnest(fns) f2 WHERE f2<>ALL(entry) AND has_function_privilege('hon_runtime',f2,'EXECUTE'))
      OR has_table_privilege('hon_runtime','hon.parent_auto_alert_settings','SELECT') OR has_table_privilege('hon_runtime','hon.parent_auto_alerts','SELECT')
      OR has_table_privilege('hon_runtime','hon.parent_auto_alert_belt_results','SELECT') THEN
      RAISE EXCEPTION 'Parent auto alerts: runtime access is not as expected';
    END IF;
  END IF;
END $$;

COMMIT;
