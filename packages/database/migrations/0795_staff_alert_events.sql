BEGIN;

-- 0795 (coordinator 2026-12-15): four more staff alert events on top of 0780. Doc: docs/architecture/HON_STAFF_ALERTS.md
-- ("0795 more events"). Owner approved item 5 of the Manus CRM gap list (2026-12-15).
-- 1. New kinds, each with its own per-person switch (NULL = not set yet: a school OWNER is on, everyone else off):
--    NEW_BOOKING          a family books: a class from the parent app (class_bookings source PARENT_APP, BOOKED), a booking
--                         type time or an event slot (public link or parent app). Staff-made bookings never alert.
--                         Needs schedule.session.read.
--    PAYMENT_FAILED       an autopay or staff charge attempt ends FAILED (school_pay_charge_attempts). The staff member who
--                         made the charge is not alerted (they saw it). Needs school_pay.read.
--    MEMBERSHIP_EXPIRING  an ACTIVE membership whose term ends within 7 days (school-local end date) and that has not been
--                         renewed (no other ACTIVE or DRAFT membership for the same person at the school ending later or
--                         open-ended). Found by a sweep the communication worker's claim runs at most every 15 minutes;
--                         one alert per membership, end date and person, ever. Needs billing.membership.read.
--    PROMOTION            a promotion decision becomes PROMOTED. The instructor who decided it is not alerted. Needs
--                         people.read.
-- 2. read_my_staff_alerts / set_my_staff_alerts now carry six switches. The old two-switch input still works and leaves the
--    four new switches as they are (an API deployed before the web keeps working).
-- 3. The claim re-checks the new kinds too: the record (GONE), whether it still matters (RESOLVED: booking cancelled,
--    payment later succeeded or no longer FAILED, membership renewed/ended/date changed, promotion reversed), the switch,
--    the permission, age and the address. Every new alert uses the same 60 per kind per school per hour budget.
-- Nothing is charged; no AI is called; no family is messaged. Sending still needs HON_STAFF_ALERT_EMAIL_APPROVED=true.
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname=current_user AND (rolsuper OR rolbypassrls)
    AND rolname NOT IN ('hon_runtime','anon','authenticated','service_role')) THEN RAISE EXCEPTION 'Trusted migration owner required'; END IF;
  IF to_regprocedure('hon.claim_staff_alert_emails(integer,integer)') IS NULL OR to_regclass('hon.school_pay_charge_attempts') IS NULL
    OR to_regclass('hon.school_booking_type_bookings') IS NULL OR to_regclass('hon.school_event_bookings') IS NULL
    OR to_regclass('hon.promotion_decisions') IS NULL OR to_regclass('hon.membership_plan_versions') IS NULL THEN
    RAISE EXCEPTION '0795 requires 0780, 0337, 0286, 0261 and 0030'; END IF;
END $$;

-- ---------- 1. switches ----------

ALTER TABLE hon.staff_alert_preferences
  ADD COLUMN new_bookings boolean, ADD COLUMN payment_failures boolean, ADD COLUMN expiring_memberships boolean, ADD COLUMN promotions boolean;

CREATE OR REPLACE FUNCTION hon.staff_alert_permission(p_kind text) RETURNS text
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog AS $$
  SELECT CASE p_kind WHEN 'NEW_LEAD' THEN 'people.read' WHEN 'NEW_MESSAGE' THEN 'conversation.read'
    WHEN 'NEW_BOOKING' THEN 'schedule.session.read' WHEN 'PAYMENT_FAILED' THEN 'school_pay.read'
    WHEN 'MEMBERSHIP_EXPIRING' THEN 'billing.membership.read' WHEN 'PROMOTION' THEN 'people.read' END
$$;

CREATE OR REPLACE FUNCTION hon.staff_alert_wants(p_principal uuid,p_org uuid,p_school uuid,p_kind text) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
  SELECT coalesce(
    (SELECT CASE p_kind WHEN 'NEW_LEAD' THEN x.new_leads WHEN 'NEW_MESSAGE' THEN x.new_messages WHEN 'NEW_BOOKING' THEN x.new_bookings
        WHEN 'PAYMENT_FAILED' THEN x.payment_failures WHEN 'MEMBERSHIP_EXPIRING' THEN x.expiring_memberships WHEN 'PROMOTION' THEN x.promotions END
      FROM hon.staff_alert_preferences x WHERE x.organization_id=p_org AND x.school_id=p_school AND x.principal_id=p_principal),
    EXISTS(SELECT 1 FROM hon.principal_role_grants g JOIN hon.roles r ON r.id=g.role_id AND r.organization_id=g.organization_id
      WHERE g.principal_id=p_principal AND g.organization_id=p_org AND g.school_id=p_school AND g.revoked_at IS NULL
        AND g.effective_from<=clock_timestamp() AND (g.effective_until IS NULL OR g.effective_until>clock_timestamp())
        AND r.code='OWNER' AND r.is_system_role))
$$;

-- The signed-in direct human at the session school who can see at least one kind of alert there (0364 staff rules).
CREATE OR REPLACE FUNCTION hon.require_staff_alert_actor(p_subject text) RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE org uuid:=hon.current_organization_id(); school uuid:=hon.current_school_id(); actor uuid;
BEGIN
  IF p_subject IS NULL OR length(p_subject) NOT BETWEEN 1 AND 200 OR btrim(p_subject)<>p_subject
    OR p_subject IS DISTINCT FROM current_setting('app.hon_external_subject',true)
    OR current_setting('app.hon_principal_type',true) IS DISTINCT FROM 'HUMAN_USER'
    OR current_setting('app.hon_source',true) IS DISTINCT FROM 'HUMAN_UI'
    OR nullif(current_setting('app.hon_action_request_id',true),'') IS NOT NULL
    OR nullif(current_setting('app.hon_delegated_by_principal_id',true),'') IS NOT NULL
    OR org IS NULL OR school IS NULL THEN RAISE EXCEPTION 'STAFF_ALERT_FORBIDDEN' USING ERRCODE='42501'; END IF;
  SELECT p.id INTO actor FROM hon.users u JOIN hon.principals p ON p.user_id=u.id
    WHERE u.external_subject=p_subject AND p.id=nullif(current_setting('app.hon_principal_id',true),'')::uuid;
  IF NOT EXISTS(SELECT 1 FROM unnest(ARRAY['people.read','conversation.read','schedule.session.read','school_pay.read','billing.membership.read']) k
      WHERE hon.conversation_staff_has(actor,org,school,k)) THEN
    RAISE EXCEPTION 'STAFF_ALERT_FORBIDDEN' USING ERRCODE='42501'; END IF;
  RETURN actor;
END $$;

-- The six switches (on/off as they act now) and which of them this person may turn on.
CREATE OR REPLACE FUNCTION hon.staff_alert_view(p_actor uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
  WITH s AS (SELECT hon.current_organization_id() org, hon.current_school_id() school)
  SELECT jsonb_build_object(
    'newLeads',hon.staff_alert_wants(p_actor,s.org,s.school,'NEW_LEAD'),
    'newMessages',hon.staff_alert_wants(p_actor,s.org,s.school,'NEW_MESSAGE'),
    'newBookings',hon.staff_alert_wants(p_actor,s.org,s.school,'NEW_BOOKING'),
    'paymentFailures',hon.staff_alert_wants(p_actor,s.org,s.school,'PAYMENT_FAILED'),
    'expiringMemberships',hon.staff_alert_wants(p_actor,s.org,s.school,'MEMBERSHIP_EXPIRING'),
    'promotions',hon.staff_alert_wants(p_actor,s.org,s.school,'PROMOTION'),
    'canLeads',hon.conversation_staff_has(p_actor,s.org,s.school,'people.read'),
    'canMessages',hon.conversation_staff_has(p_actor,s.org,s.school,'conversation.read'),
    'canBookings',hon.conversation_staff_has(p_actor,s.org,s.school,'schedule.session.read'),
    'canPaymentFailures',hon.conversation_staff_has(p_actor,s.org,s.school,'school_pay.read'),
    'canExpiringMemberships',hon.conversation_staff_has(p_actor,s.org,s.school,'billing.membership.read'),
    'canPromotions',hon.conversation_staff_has(p_actor,s.org,s.school,'people.read'),
    'version',coalesce((SELECT x.version FROM hon.staff_alert_preferences x WHERE x.organization_id=s.org
      AND x.school_id=s.school AND x.principal_id=p_actor),0))
  FROM s
$$;

-- Own switches. Input exactly {newLeads,newMessages} (0780 form: the other four stay as they are) or all six booleans
-- {newLeads,newMessages,newBookings,paymentFailures,expiringMemberships,promotions}. Per-person idempotency key; audit with
-- before and after values; outbox event marked internalOnly. Turning a switch on needs that kind's permission; off never does.
-- Saving pins every switch to the value shown, so an owner's default stays what they saw.
CREATE OR REPLACE FUNCTION hon.set_my_staff_alerts(p_subject text,p_input jsonb,p_key text,p_request uuid,p_correlation uuid) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE org uuid:=hon.current_organization_id(); school uuid:=hon.current_school_id(); actor uuid; fp text; reserved boolean;
  prior hon.idempotency_records%ROWTYPE; before jsonb; next jsonb; saved hon.staff_alert_preferences%ROWTYPE; result jsonb; k text;
  six constant text[]:=ARRAY['expiringMemberships','newBookings','newLeads','newMessages','paymentFailures','promotions'];
  kinds constant jsonb:='{"newLeads":"NEW_LEAD","newMessages":"NEW_MESSAGE","newBookings":"NEW_BOOKING","paymentFailures":"PAYMENT_FAILED","expiringMemberships":"MEMBERSHIP_EXPIRING","promotions":"PROMOTION"}';
BEGIN
  IF p_input IS NULL OR jsonb_typeof(p_input)<>'object'
    OR (SELECT array_agg(x ORDER BY x) FROM jsonb_object_keys(p_input) x) NOT IN (ARRAY['newLeads','newMessages'],six)
    OR EXISTS(SELECT 1 FROM jsonb_each(p_input) e WHERE jsonb_typeof(e.value)<>'boolean')
    OR p_key IS NULL OR length(p_key) NOT BETWEEN 1 AND 200 OR btrim(p_key)<>p_key OR p_key ~ '[[:cntrl:]]'
    OR p_request IS NULL OR p_correlation IS NULL OR p_request::text IS DISTINCT FROM current_setting('app.hon_request_id',true) THEN
    RAISE EXCEPTION 'STAFF_ALERT_INVALID' USING ERRCODE='22023'; END IF;
  actor:=hon.require_staff_alert_actor(p_subject);
  fp:=encode(sha256(convert_to('staff-alerts:'||p_input::text,'UTF8')),'hex');
  INSERT INTO hon.idempotency_records(organization_id,school_id,principal_id,idempotency_key,request_fingerprint,status,expires_at)
    VALUES(org,school,actor,p_key,fp,'IN_PROGRESS',clock_timestamp()+interval '24 hours')
    ON CONFLICT(organization_id,school_id,principal_id,idempotency_key) DO NOTHING RETURNING true INTO reserved;
  IF NOT coalesce(reserved,false) THEN
    SELECT * INTO prior FROM hon.idempotency_records WHERE organization_id=org AND school_id=school AND principal_id=actor AND idempotency_key=p_key FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'IDEMPOTENCY_IN_PROGRESS' USING ERRCODE='40001'; END IF;
    IF prior.request_fingerprint<>fp THEN RAISE EXCEPTION 'IDEMPOTENCY_KEY_REUSED' USING ERRCODE='23505'; END IF;
    IF prior.status<>'COMPLETED' OR jsonb_typeof(prior.response_body) IS DISTINCT FROM 'object' THEN
      RAISE EXCEPTION 'IDEMPOTENCY_IN_PROGRESS' USING ERRCODE='40001'; END IF;
    RETURN jsonb_build_object('record',hon.staff_alert_view(actor),'replayed',true);
  END IF;
  before:=hon.staff_alert_view(actor);
  next:=(SELECT jsonb_object_agg(x,coalesce(p_input->x,before->x)) FROM unnest(six) x);
  FOREACH k IN ARRAY six LOOP
    IF (next->>k)::boolean AND NOT (before->>k)::boolean
      AND NOT hon.conversation_staff_has(actor,org,school,hon.staff_alert_permission(kinds->>k)) THEN
      RAISE EXCEPTION 'STAFF_ALERT_FORBIDDEN' USING ERRCODE='42501'; END IF;
  END LOOP;
  INSERT INTO hon.staff_alert_preferences(organization_id,school_id,principal_id,new_leads,new_messages,new_bookings,payment_failures,expiring_memberships,promotions)
    VALUES(org,school,actor,(next->>'newLeads')::boolean,(next->>'newMessages')::boolean,(next->>'newBookings')::boolean,
      (next->>'paymentFailures')::boolean,(next->>'expiringMemberships')::boolean,(next->>'promotions')::boolean)
    ON CONFLICT(organization_id,school_id,principal_id) DO UPDATE SET new_leads=EXCLUDED.new_leads,new_messages=EXCLUDED.new_messages,
      new_bookings=EXCLUDED.new_bookings,payment_failures=EXCLUDED.payment_failures,expiring_memberships=EXCLUDED.expiring_memberships,
      promotions=EXCLUDED.promotions,version=hon.staff_alert_preferences.version+1,updated_at=clock_timestamp()
    RETURNING * INTO saved;
  INSERT INTO hon.audit_events(organization_id,school_id,actor_principal_id,source,action_code,entity_type,entity_id,prior_state,next_state,result,request_id,correlation_id)
    VALUES(org,school,actor,'HUMAN_UI','staff.alerts.set','STAFF_ALERT_PREFERENCE',actor,
      (SELECT jsonb_object_agg(x,before->x) FROM unnest(six) x),next||jsonb_build_object('version',saved.version),'SUCCEEDED',p_request,p_correlation);
  INSERT INTO hon.outbox_events(organization_id,school_id,event_type,schema_version,aggregate_type,aggregate_id,aggregate_version,correlation_id,causation_id,payload)
    VALUES(org,school,'staff.alerts.set',2,'STAFF_ALERT_PREFERENCE',actor,saved.version,p_correlation,p_request,
      next||jsonb_build_object('internalOnly',true));
  result:=jsonb_build_object('record',hon.staff_alert_view(actor));
  UPDATE hon.idempotency_records SET status='COMPLETED',response_status=200,response_body=result
    WHERE organization_id=org AND school_id=school AND principal_id=actor AND idempotency_key=p_key;
  IF hon.require_staff_alert_actor(p_subject) IS DISTINCT FROM actor THEN RAISE EXCEPTION 'STAFF_ALERT_FORBIDDEN' USING ERRCODE='42501'; END IF;
  RETURN result||jsonb_build_object('replayed',false);
END $$;
COMMENT ON FUNCTION hon.set_my_staff_alerts(text,jsonb,text,uuid,uuid) IS
'Only a direct human staff member at the exact school while paid access is live: set their own email alert switches (new leads, messages, bookings, failed payments, expiring memberships, promotions). Turning one on needs that kind''s permission. Idempotent, audited.';
COMMENT ON FUNCTION hon.read_my_staff_alerts(text) IS
'The signed-in staff member''s own email alert switches at the session school (a school OWNER is on until they turn one off), and which they may turn on.';

-- ---------- 2. queue rows for the new kinds ----------

ALTER TABLE hon.staff_alert_emails ADD COLUMN record_source text, ADD COLUMN record_id uuid, ADD COLUMN record_due date;
ALTER TABLE hon.staff_alert_emails DROP CONSTRAINT staff_alert_emails_check, DROP CONSTRAINT staff_alert_emails_kind_check,
  DROP CONSTRAINT staff_alert_emails_skip_reason_check;
ALTER TABLE hon.staff_alert_emails
  ADD CONSTRAINT staff_alert_emails_kind_check CHECK (kind IN ('NEW_LEAD','NEW_MESSAGE','NEW_BOOKING','PAYMENT_FAILED','MEMBERSHIP_EXPIRING','PROMOTION')),
  ADD CONSTRAINT staff_alert_emails_skip_reason_check CHECK (skip_reason IN ('OFF','NO_ACCESS','NO_EMAIL','LATE','GONE','REASSIGNED','ALREADY_SEEN','RESOLVED')),
  ADD CONSTRAINT staff_alert_emails_record_check CHECK (
    (kind='NEW_LEAD' AND lead_id IS NOT NULL AND conversation_id IS NULL AND message_id IS NULL AND record_source IS NULL AND record_id IS NULL AND record_due IS NULL)
    OR (kind='NEW_MESSAGE' AND lead_id IS NULL AND conversation_id IS NOT NULL AND message_id IS NOT NULL AND record_source IS NULL AND record_id IS NULL AND record_due IS NULL)
    OR (kind='NEW_BOOKING' AND record_source IN ('CLASS_BOOKING','TYPE_BOOKING','EVENT_BOOKING') AND (record_due IS NULL OR record_source='CLASS_BOOKING'))
    OR (kind='PAYMENT_FAILED' AND record_source='CHARGE_ATTEMPT' AND record_due IS NULL)
    OR (kind='MEMBERSHIP_EXPIRING' AND record_source='MEMBERSHIP' AND record_due IS NOT NULL)
    OR (kind='PROMOTION' AND record_source='PROMOTION_DECISION' AND record_due IS NULL)),
  ADD CONSTRAINT staff_alert_emails_record_ids_check CHECK (kind IN ('NEW_LEAD','NEW_MESSAGE')
    OR (lead_id IS NULL AND conversation_id IS NULL AND message_id IS NULL AND record_id IS NOT NULL));
-- One alert per record (and, for a membership, per end date) and person, ever.
CREATE UNIQUE INDEX staff_alert_emails_record ON hon.staff_alert_emails(kind,record_id,recipient_principal_id,coalesce(record_due,date '2000-01-01'))
  WHERE record_id IS NOT NULL;

CREATE OR REPLACE FUNCTION hon.guard_staff_alert_email() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,hon AS $$
BEGIN
  IF TG_OP IN ('DELETE','TRUNCATE') THEN RAISE EXCEPTION 'STAFF_ALERT_EMAIL_IMMUTABLE' USING ERRCODE='42501'; END IF;
  IF (NEW.id,NEW.organization_id,NEW.school_id,NEW.recipient_principal_id,NEW.kind,NEW.lead_id,NEW.conversation_id,NEW.message_id,NEW.created_at,
        NEW.record_source,NEW.record_id,NEW.record_due)
       IS DISTINCT FROM (OLD.id,OLD.organization_id,OLD.school_id,OLD.recipient_principal_id,OLD.kind,OLD.lead_id,OLD.conversation_id,OLD.message_id,OLD.created_at,
        OLD.record_source,OLD.record_id,OLD.record_due)
     OR OLD.status IN ('SENT','FAILED','UNKNOWN','SKIPPED')
     OR NOT ((OLD.status='QUEUED' AND NEW.status IN ('SENDING','SKIPPED')) OR (OLD.status='SENDING' AND NEW.status IN ('QUEUED','SENT','FAILED','UNKNOWN')))
     OR NEW.attempt_count<OLD.attempt_count THEN
    RAISE EXCEPTION 'STAFF_ALERT_EMAIL_IMMUTABLE' USING ERRCODE='42501'; END IF;
  RETURN NEW;
END $$;

-- Queue one alert per recipient for a record (bookings, payments, memberships, promotions): every staff member of the
-- school (at most 50) who can see that kind and has it on, except p_exclude (the person who did it). At most 60 rows of this
-- kind per school per hour; a record already alerted to a person is skipped. Returns how many rows it wrote.
CREATE FUNCTION hon.staff_alert_queue_record(p_org uuid,p_school uuid,p_kind text,p_source text,p_record uuid,p_due date,p_exclude uuid) RETURNS integer
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE room integer; written integer;
BEGIN
  room:=60-(SELECT count(*) FROM hon.staff_alert_emails e WHERE e.school_id=p_school AND e.kind=p_kind AND e.created_at>now()-interval '1 hour')::integer;
  IF room<=0 THEN RETURN 0; END IF;
  INSERT INTO hon.staff_alert_emails(organization_id,school_id,recipient_principal_id,kind,record_source,record_id,record_due,status)
  SELECT p_org,p_school,c.pid,p_kind,p_source,p_record,p_due,'QUEUED'
  FROM (SELECT DISTINCT g.principal_id AS pid FROM hon.principal_role_grants g
        WHERE g.organization_id=p_org AND g.school_id=p_school AND g.revoked_at IS NULL
          AND g.effective_from<=clock_timestamp() AND (g.effective_until IS NULL OR g.effective_until>clock_timestamp())
          AND g.principal_id IS DISTINCT FROM p_exclude
        ORDER BY g.principal_id LIMIT 50) c
  WHERE hon.staff_alert_wants(c.pid,p_org,p_school,p_kind) AND hon.conversation_staff_has(c.pid,p_org,p_school,hon.staff_alert_permission(p_kind))
  LIMIT room
  ON CONFLICT DO NOTHING;
  GET DIAGNOSTICS written=ROW_COUNT;
  RETURN written;
END $$;

-- Bookings families make. A queue problem never blocks the booking (a warning only).
CREATE FUNCTION hon.staff_alert_on_booking() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
BEGIN
  BEGIN
    -- A class booking made again from the parent app (0329 re-books a cancelled row in place) is a new booking: the UTC day
    -- of the re-booking keeps it apart from the first alert (one alert per booking per day).
    PERFORM hon.staff_alert_queue_record(NEW.organization_id,NEW.school_id,'NEW_BOOKING',TG_ARGV[0],NEW.id,
      CASE WHEN TG_OP='UPDATE' THEN (now() AT TIME ZONE 'UTC')::date END,NULL);
  EXCEPTION WHEN OTHERS THEN RAISE WARNING 'staff alert not queued for a booking (%)',SQLSTATE;
  END;
  RETURN NULL;
END $$;
CREATE TRIGGER staff_alert AFTER INSERT ON hon.class_bookings FOR EACH ROW
  WHEN (NEW.source='PARENT_APP' AND NEW.status='BOOKED') EXECUTE FUNCTION hon.staff_alert_on_booking('CLASS_BOOKING');
CREATE TRIGGER staff_alert_rebook AFTER UPDATE OF status ON hon.class_bookings FOR EACH ROW
  WHEN (NEW.source='PARENT_APP' AND NEW.status='BOOKED' AND OLD.status IS DISTINCT FROM 'BOOKED') EXECUTE FUNCTION hon.staff_alert_on_booking('CLASS_BOOKING');
CREATE TRIGGER staff_alert AFTER INSERT ON hon.school_booking_type_bookings FOR EACH ROW
  WHEN (NEW.status='BOOKED') EXECUTE FUNCTION hon.staff_alert_on_booking('TYPE_BOOKING');
CREATE TRIGGER staff_alert AFTER INSERT ON hon.school_event_bookings FOR EACH ROW
  WHEN (NEW.status='BOOKED') EXECUTE FUNCTION hon.staff_alert_on_booking('EVENT_BOOKING');

-- A charge attempt that ends FAILED (inserted FAILED or moved to FAILED). The person who made the charge is not alerted.
CREATE FUNCTION hon.staff_alert_on_charge() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
BEGIN
  BEGIN
    PERFORM hon.staff_alert_queue_record(NEW.organization_id,NEW.school_id,'PAYMENT_FAILED','CHARGE_ATTEMPT',NEW.id,NULL,NEW.created_by_principal_id);
  EXCEPTION WHEN OTHERS THEN RAISE WARNING 'staff alert not queued for a failed payment (%)',SQLSTATE;
  END;
  RETURN NULL;
END $$;
CREATE TRIGGER staff_alert_insert AFTER INSERT ON hon.school_pay_charge_attempts FOR EACH ROW
  WHEN (NEW.state='FAILED') EXECUTE FUNCTION hon.staff_alert_on_charge();
CREATE TRIGGER staff_alert_update AFTER UPDATE OF state ON hon.school_pay_charge_attempts FOR EACH ROW
  WHEN (NEW.state='FAILED' AND OLD.state IS DISTINCT FROM 'FAILED') EXECUTE FUNCTION hon.staff_alert_on_charge();

-- A promotion decision that becomes PROMOTED. The instructor who decided it is not alerted.
CREATE FUNCTION hon.staff_alert_on_promotion() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
BEGIN
  BEGIN
    PERFORM hon.staff_alert_queue_record(NEW.organization_id,NEW.school_id,'PROMOTION','PROMOTION_DECISION',NEW.id,NULL,NEW.instructor_principal_id);
  EXCEPTION WHEN OTHERS THEN RAISE WARNING 'staff alert not queued for a promotion (%)',SQLSTATE;
  END;
  RETURN NULL;
END $$;
CREATE TRIGGER staff_alert_insert AFTER INSERT ON hon.promotion_decisions FOR EACH ROW
  WHEN (NEW.status='PROMOTED') EXECUTE FUNCTION hon.staff_alert_on_promotion();
CREATE TRIGGER staff_alert_update AFTER UPDATE OF status ON hon.promotion_decisions FOR EACH ROW
  WHEN (NEW.status='PROMOTED' AND OLD.status IS DISTINCT FROM 'PROMOTED') EXECUTE FUNCTION hon.staff_alert_on_promotion();

-- ---------- 3. expiring memberships ----------

-- The membership's end as a school-local date, or null when it is not an ACTIVE membership ending within 7 days that nobody
-- renewed (another ACTIVE or DRAFT membership for the same person at the school that is open-ended or ends later).
CREATE FUNCTION hon.staff_alert_membership_due(p_membership uuid) RETURNS date
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
  SELECT (m.term_ends_at AT TIME ZONE coalesce(s.timezone,'UTC'))::date
  FROM hon.memberships m JOIN hon.schools s ON s.id=m.school_id AND s.organization_id=m.organization_id
  WHERE m.id=p_membership AND m.state='ACTIVE' AND m.term_ends_at>now() AND m.term_ends_at<=now()+interval '7 days'
    AND NOT EXISTS(SELECT 1 FROM hon.memberships o WHERE o.school_id=m.school_id AND o.participant_person_id=m.participant_person_id
      AND o.id<>m.id AND o.state IN ('ACTIVE','DRAFT') AND (o.term_ends_at IS NULL OR o.term_ends_at>m.term_ends_at))
$$;

-- When the last expiring-membership sweep ran (one row).
CREATE TABLE hon.staff_alert_sweeps (
  id boolean PRIMARY KEY DEFAULT true CHECK (id),
  last_run_at timestamptz NOT NULL
);
ALTER TABLE hon.staff_alert_sweeps ENABLE ROW LEVEL SECURITY; ALTER TABLE hon.staff_alert_sweeps FORCE ROW LEVEL SECURITY;
INSERT INTO hon.staff_alert_sweeps(id,last_run_at) VALUES(true,'-infinity');

-- At most every 15 minutes: queue MEMBERSHIP_EXPIRING for memberships that end within 7 days (500 per sweep, soonest first).
-- Never raises: a sweep problem never stops the alert emails being claimed. Returns how many rows it wrote.
CREATE FUNCTION hon.staff_alert_sweep_expiring() RETURNS integer
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE m record; written integer:=0; ran boolean;
BEGIN
  UPDATE hon.staff_alert_sweeps SET last_run_at=now() WHERE id AND last_run_at<=now()-interval '15 minutes' RETURNING true INTO ran;
  IF NOT coalesce(ran,false) THEN RETURN 0; END IF;
  BEGIN
    -- Memberships already queued for their current end date are skipped, and each school gets at most 50 per sweep, so one
    -- large school (or one where nobody has the alert on) never holds back the others.
    FOR m IN SELECT y.id,y.organization_id,y.school_id,y.due FROM (
        SELECT x.id,x.organization_id,x.school_id,x.term_ends_at,hon.staff_alert_membership_due(x.id) due,
          row_number() OVER (PARTITION BY x.school_id ORDER BY x.term_ends_at,x.id) n
        FROM hon.memberships x
        WHERE x.state='ACTIVE' AND x.term_ends_at>now() AND x.term_ends_at<=now()+interval '7 days'
          AND hon.staff_alert_membership_due(x.id) IS NOT NULL AND NOT EXISTS(SELECT 1 FROM hon.staff_alert_emails e WHERE e.kind='MEMBERSHIP_EXPIRING' AND e.record_id=x.id
            AND e.record_due=hon.staff_alert_membership_due(x.id))) y
        WHERE y.n<=50 ORDER BY y.term_ends_at,y.id LIMIT 2000 LOOP
      IF m.due IS NOT NULL THEN
        written:=written+hon.staff_alert_queue_record(m.organization_id,m.school_id,'MEMBERSHIP_EXPIRING','MEMBERSHIP',m.id,m.due,NULL);
      END IF;
    END LOOP;
  EXCEPTION WHEN OTHERS THEN RAISE WARNING 'expiring membership alerts not queued (%)',SQLSTATE; RETURN 0;
  END;
  RETURN written;
END $$;

-- ---------- 4. worker ----------

-- Where a charge failed, in plain words.
CREATE FUNCTION hon.staff_alert_failure_label(p_class text) RETURNS text
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog AS $$
  SELECT CASE p_class WHEN 'DECLINED' THEN 'Card declined' WHEN 'AUTHENTICATION_REQUIRED' THEN 'The payer needs to confirm the payment'
    WHEN 'INSUFFICIENT_FUNDS' THEN 'Not enough funds' WHEN 'EXPIRED_CARD' THEN 'Card expired' WHEN 'NOT_SENT' THEN 'The charge could not be sent'
    ELSE 'Payment failed' END
$$;

-- Money as people read it: $120.00 for US dollars, 120.00 EUR otherwise.
CREATE FUNCTION hon.staff_alert_money(p_minor bigint,p_currency text) RETURNS text
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog AS $$
  SELECT CASE WHEN p_currency='USD' THEN '$'||to_char(p_minor/100.0,'FM999,999,999,990.00')
    ELSE to_char(p_minor/100.0,'FM999,999,999,990.00')||' '||p_currency END
$$;

-- Claim due alerts (0780 rules, plus the four new kinds). First runs the expiring-membership sweep (at most every 15
-- minutes). A lost lease is UNKNOWN (never resent). Re-checked now: age (2 hours, LATE), the record (GONE), whether it
-- still matters (RESOLVED), the switch (OFF), staff access + paid access (NO_ACCESS), for a message the assignee
-- (REASSIGNED) and whether staff already read it (ALREADY_SEEN), and one plain sign-in address (NO_EMAIL). Subject and text
-- are built here; the API adds the HTML card from the same fields. open_path is a fixed HON path with ids only.
CREATE OR REPLACE FUNCTION hon.claim_staff_alert_emails(p_limit integer,p_lease_seconds integer)
RETURNS TABLE (email_id uuid, lease_token uuid, organization_id uuid, school_id uuid, school_name text, recipient_address text, subject text,
  body text, attempt integer, kind text, contact_name text, source_label text, preview text, open_path text)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
#variable_conflict use_column
DECLARE v_row hon.staff_alert_emails; l hon.crm_leads; c hon.school_conversations; m hon.school_conversation_messages;
  v_address text; v_token uuid; v_school text; v_zone text; v_name text; v_label text; v_preview text; v_skip text; v_path text;
  v_found boolean; v_done boolean; v_person uuid; v_when timestamptz; v_what text; v_word text;
BEGIN
  IF p_limit IS NULL OR p_lease_seconds IS NULL OR p_limit<1 OR p_limit>100 OR p_lease_seconds<15 OR p_lease_seconds>300 THEN
    RAISE EXCEPTION 'INVALID_SAAS_INPUT' USING ERRCODE='22023'; END IF;
  PERFORM hon.staff_alert_sweep_expiring();
  UPDATE hon.staff_alert_emails SET status='UNKNOWN', lease_token=NULL, lease_expires_at=NULL, updated_at=now()
    WHERE status='SENDING' AND lease_expires_at<=now();
  FOR v_row IN SELECT e.* FROM hon.staff_alert_emails e WHERE e.status='QUEUED' AND e.next_attempt_at<=now()
    ORDER BY e.next_attempt_at, e.id FOR UPDATE OF e SKIP LOCKED LIMIT p_limit
  LOOP
    l:=NULL; c:=NULL; m:=NULL; v_skip:=NULL; v_name:=NULL; v_label:=NULL; v_preview:=NULL; v_path:=NULL;
    v_found:=false; v_done:=false; v_person:=NULL; v_when:=NULL; v_what:=NULL;
    SELECT s.name, coalesce(s.timezone,'UTC') INTO v_school, v_zone FROM hon.schools s WHERE s.id=v_row.school_id;
    IF v_row.kind='NEW_LEAD' THEN
      SELECT * INTO l FROM hon.crm_leads x WHERE x.id=v_row.lead_id AND x.school_id=v_row.school_id;
      v_found:=l.id IS NOT NULL;
    ELSIF v_row.kind='NEW_MESSAGE' THEN
      SELECT * INTO c FROM hon.school_conversations x WHERE x.id=v_row.conversation_id AND x.school_id=v_row.school_id;
      SELECT * INTO m FROM hon.school_conversation_messages x WHERE x.id=v_row.message_id AND x.conversation_id=v_row.conversation_id;
      v_found:=c.id IS NOT NULL AND m.id IS NOT NULL;
    ELSIF v_row.record_source='CLASS_BOOKING' THEN
      SELECT true, b.status<>'BOOKED', sp.person_id, cs.starts_at, cs.name INTO v_found, v_done, v_person, v_when, v_what
        FROM hon.class_bookings b JOIN hon.class_sessions cs ON cs.id=b.class_session_id JOIN hon.student_profiles sp ON sp.id=b.student_profile_id
        WHERE b.id=v_row.record_id AND b.school_id=v_row.school_id;
      v_path:='/staff/schedule';
    ELSIF v_row.record_source='TYPE_BOOKING' THEN
      SELECT true, b.status='CANCELLED', b.family_name, b.starts_at, t.name INTO v_found, v_done, v_name, v_when, v_what
        FROM hon.school_booking_type_bookings b JOIN hon.school_booking_types t ON t.id=b.type_id
        WHERE b.id=v_row.record_id AND b.school_id=v_row.school_id;
      v_path:='/staff/schedule';
    ELSIF v_row.record_source='EVENT_BOOKING' THEN
      SELECT true, b.status='CANCELLED', b.family_name, sl.starts_at, ev.title INTO v_found, v_done, v_name, v_when, v_what
        FROM hon.school_event_bookings b JOIN hon.school_event_slots sl ON sl.id=b.slot_id JOIN hon.school_events ev ON ev.id=b.event_id
        WHERE b.id=v_row.record_id AND b.school_id=v_row.school_id;
      v_path:='/staff/schedule';
    ELSIF v_row.kind='PAYMENT_FAILED' THEN
      SELECT true, a.state<>'FAILED' OR EXISTS(SELECT 1 FROM hon.school_pay_charge_attempts o WHERE o.cycle_id=a.cycle_id AND o.state='SUCCEEDED'),
          ba.responsible_person_id, hon.staff_alert_failure_label(a.failure_class), hon.staff_alert_money(a.amount_minor,a.currency)
        INTO v_found, v_done, v_person, v_label, v_preview
        FROM hon.school_pay_charge_attempts a JOIN hon.billing_accounts ba ON ba.id=a.billing_account_id
        WHERE a.id=v_row.record_id AND a.school_id=v_row.school_id;
      v_path:='/staff/billing/autopay';
    ELSIF v_row.kind='MEMBERSHIP_EXPIRING' THEN
      SELECT true, hon.staff_alert_membership_due(x.id) IS DISTINCT FROM v_row.record_due, x.participant_person_id,
          coalesce((SELECT v.display_name FROM hon.membership_plans p JOIN hon.membership_plan_versions v ON v.plan_id=p.id AND v.version=p.current_version
            WHERE p.school_id=x.school_id AND p.plan_code=x.plan_code),x.plan_code)
        INTO v_found, v_done, v_person, v_label
        FROM hon.memberships x WHERE x.id=v_row.record_id AND x.school_id=v_row.school_id;
      v_preview:='Ends '||to_char(v_row.record_due,'FMDay, FMMonth FMDD');
      v_path:='/staff/people?person='||v_person::text;
    ELSIF v_row.kind='PROMOTION' THEN
      SELECT true, d.status<>'PROMOTED', sp.person_id, tr.name, pr.name INTO v_found, v_done, v_person, v_label, v_preview
        FROM hon.promotion_decisions d JOIN hon.student_curriculum_enrollments en ON en.id=d.student_curriculum_enrollment_id
          JOIN hon.student_profiles sp ON sp.id=en.student_profile_id JOIN hon.curriculum_ranks tr ON tr.id=d.target_rank_id
          LEFT JOIN hon.curriculum_ranks pr ON pr.id=d.prior_rank_id
        WHERE d.id=v_row.record_id AND d.school_id=v_row.school_id;
      v_preview:=CASE WHEN v_preview IS NULL THEN NULL ELSE 'Was '||v_preview END;
      v_path:='/staff/people?person='||v_person::text;
    END IF;
    v_skip:=CASE
      WHEN v_row.created_at<now()-interval '2 hours' THEN 'LATE'
      WHEN NOT coalesce(v_found,false) THEN 'GONE'
      WHEN coalesce(v_done,false) THEN 'RESOLVED'
      WHEN NOT hon.staff_alert_wants(v_row.recipient_principal_id,v_row.organization_id,v_row.school_id,v_row.kind) THEN 'OFF'
      WHEN NOT hon.conversation_staff_has(v_row.recipient_principal_id,v_row.organization_id,v_row.school_id,hon.staff_alert_permission(v_row.kind)) THEN 'NO_ACCESS'
      WHEN v_row.kind='NEW_MESSAGE' AND c.assigned_principal_id IS NOT NULL AND c.assigned_principal_id<>v_row.recipient_principal_id THEN 'REASSIGNED'
      WHEN v_row.kind='NEW_MESSAGE' AND c.unread=0 THEN 'ALREADY_SEEN' END;
    IF v_skip IS NULL THEN
      v_address:=hon.school_briefing_address(v_row.recipient_principal_id);
      IF v_address IS NULL THEN v_skip:='NO_EMAIL'; END IF;
    END IF;
    IF v_skip IS NOT NULL THEN
      UPDATE hon.staff_alert_emails SET status='SKIPPED', skip_reason=v_skip, updated_at=now() WHERE id=v_row.id; CONTINUE; END IF;
    v_token:=gen_random_uuid();
    UPDATE hon.staff_alert_emails SET status='SENDING', lease_token=v_token, lease_expires_at=now()+make_interval(secs=>p_lease_seconds),
      attempt_count=attempt_count+1, updated_at=now() WHERE id=v_row.id RETURNING * INTO v_row;
    IF v_row.kind='NEW_LEAD' THEN
      SELECT nullif(btrim(x.given_name||' '||x.family_name),'') INTO v_name FROM hon.people x WHERE x.id=l.primary_person_id;
      v_label:=hon.staff_alert_source_label(l.source_code);
      v_path:='/staff/people?person='||l.primary_person_id::text;
    ELSIF v_row.kind='NEW_MESSAGE' THEN
      SELECT nullif(btrim(x.given_name||' '||x.family_name),'') INTO v_name FROM hon.people x WHERE x.id=c.person_id;
      IF v_name IS NULL AND c.channel='WEB_CHAT' THEN
        SELECT w.visitor_name INTO v_name FROM hon.school_web_chat_sessions w WHERE w.conversation_id=c.id; END IF;
      v_name:=coalesce(v_name,c.contact_address);
      v_label:=CASE c.channel WHEN 'WEB_CHAT' THEN 'Website chat' ELSE 'Text message' END;
      v_preview:=btrim(regexp_replace(left(m.body,160),'[[:cntrl:]]+',' ','g'));
      IF char_length(m.body)>160 THEN v_preview:=v_preview||'...'; END IF;
      IF v_preview='' THEN v_preview:=CASE WHEN m.media_count>0 THEN '(picture)' ELSE NULL END; END IF;
      v_path:='/staff/texts?conversation='||c.id::text;
    ELSE
      IF v_person IS NOT NULL THEN
        SELECT nullif(btrim(x.given_name||' '||x.family_name),'') INTO v_name FROM hon.people x WHERE x.id=v_person; END IF;
      IF v_row.kind='NEW_BOOKING' THEN
        v_label:=left(coalesce(nullif(btrim(regexp_replace(v_what,'[[:cntrl:]]+',' ','g')),''),'A booking'),120);
        v_preview:=to_char(v_when AT TIME ZONE v_zone,'FMDay, FMMonth FMDD "at" FMHH12:MI AM');
      END IF;
    END IF;
    v_name:=left(btrim(regexp_replace(coalesce(v_name,'Someone new'),'[[:cntrl:]]+',' ','g')),120);
    v_word:=CASE v_row.kind WHEN 'NEW_LEAD' THEN 'new lead' WHEN 'NEW_MESSAGE' THEN 'new message' WHEN 'NEW_BOOKING' THEN 'new booking'
      WHEN 'PAYMENT_FAILED' THEN 'failed payment' WHEN 'MEMBERSHIP_EXPIRING' THEN 'expiring membership' ELSE 'promotion' END;
    email_id:=v_row.id; lease_token:=v_token; organization_id:=v_row.organization_id; school_id:=v_row.school_id; school_name:=v_school;
    recipient_address:=v_address; attempt:=v_row.attempt_count; kind:=v_row.kind; contact_name:=v_name; source_label:=v_label; preview:=v_preview;
    open_path:=v_path;
    subject:=left(CASE v_row.kind WHEN 'NEW_LEAD' THEN 'New lead: '||v_name
      WHEN 'NEW_MESSAGE' THEN CASE WHEN c.channel='WEB_CHAT' THEN 'New website chat from '||v_name ELSE 'New text from '||v_name END
      WHEN 'NEW_BOOKING' THEN 'New booking: '||v_name WHEN 'PAYMENT_FAILED' THEN 'Payment failed: '||v_name
      WHEN 'MEMBERSHIP_EXPIRING' THEN 'Membership ending soon: '||v_name ELSE 'Promoted: '||v_name END,200);
    body:=CASE v_row.kind
      WHEN 'NEW_LEAD' THEN 'A new lead just came in at '||v_school||'.'||E'\n\n'||'Name: '||v_name||E'\n'||'From: '||v_label
      WHEN 'NEW_MESSAGE' THEN 'A new message just came in at '||v_school||'.'||E'\n\n'||'From: '||v_name||E'\n'||'Channel: '||v_label
        ||CASE WHEN v_preview IS NULL THEN '' ELSE E'\n'||'Message: '||v_preview END
      WHEN 'NEW_BOOKING' THEN 'A family just booked at '||v_school||'.'||E'\n\n'||'Name: '||v_name||E'\n'||'Booked: '||v_label
        ||CASE WHEN v_preview IS NULL THEN '' ELSE E'\n'||'When: '||v_preview END
      WHEN 'PAYMENT_FAILED' THEN 'A payment just failed at '||v_school||'.'||E'\n\n'||'Payer: '||v_name||E'\n'||'Amount: '||v_preview||E'\n'||'Why: '||v_label
      WHEN 'MEMBERSHIP_EXPIRING' THEN 'A membership ends within a week at '||v_school||' and has not been renewed.'||E'\n\n'||'Member: '||v_name
        ||E'\n'||'Plan: '||v_label||E'\n'||v_preview
      ELSE 'A student was just promoted at '||v_school||'.'||E'\n\n'||'Student: '||v_name||E'\n'||'New belt: '||v_label
        ||CASE WHEN v_preview IS NULL THEN '' ELSE E'\n'||v_preview END END
      ||E'\n\n'||CASE v_row.kind WHEN 'NEW_LEAD' THEN 'Open HON to reply quickly. ' WHEN 'NEW_MESSAGE' THEN 'Open HON to reply quickly. ' ELSE 'Open HON to see the details. ' END
      ||'You get this email because your '||v_word||' alerts are on; you can turn them off in HON.';
    RETURN NEXT;
  END LOOP;
END $$;

-- ---------- grants ----------

DO $$ DECLARE r text; f text; BEGIN
  EXECUTE 'REVOKE ALL ON TABLE hon.staff_alert_sweeps FROM PUBLIC';
  FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker','hon_communication_worker','hon_automation_worker') LOOP
    EXECUTE format('REVOKE ALL ON TABLE hon.staff_alert_sweeps FROM %I',r); END LOOP;
  FOREACH f IN ARRAY ARRAY['hon.staff_alert_queue_record(uuid,uuid,text,text,uuid,date,uuid)','hon.staff_alert_on_booking()','hon.staff_alert_on_charge()',
    'hon.staff_alert_on_promotion()','hon.staff_alert_membership_due(uuid)','hon.staff_alert_sweep_expiring()','hon.staff_alert_failure_label(text)',
    'hon.staff_alert_money(bigint,text)'] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC',f);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker','hon_communication_worker','hon_automation_worker') LOOP
      EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I',f,r); END LOOP;
  END LOOP;
END $$;

COMMIT;
