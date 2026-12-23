BEGIN;

-- 0820 (coordinator 2026-12-23): text alerts for new leads to the staff member on shift, and a no-reply escalation to the
-- owner. Doc: docs/architecture/HON_STAFF_ALERTS.md ("0820"). Owner approved the DojoChamp lead follow-up list 2026-12-23.
-- 1. hon.staff_alert_phones: each staff member's own mobile number per school, verified by a 6-digit code texted from the
--    school number (made at send time; only its hash is kept; 10 minutes, 5 tries, 3 codes per person and 20 per school per hour), and one
--    switch "text me about new leads" (off by default for everyone). read / set / verify commands: own person only,
--    idempotent, audited, internal outbox event. Turning the switch on needs people.read; off never does.
-- 2. hon.staff_alert_texts: one row per text. Kinds: VERIFY (the code), NEW_LEAD (an outside lead, same sources as 0780, to
--    everyone on shift now with a verified number and the switch on), NO_REPLY (10 minutes later nobody answered the lead:
--    to every school OWNER with a verified number and the switch on; never 9 pm to 8 am school time). 60 alert texts per
--    school per hour. hon.staff_alert_lead_checks: one row per outside lead, checked once by the sweep in the claim.
-- 3. claim_staff_alert_texts / record_staff_alert_text_result: communication worker only (infra 013). The claim re-checks
--    switch, number, access, age, the school's ACTIVE sender and (NO_REPLY) that the lead is still unanswered.
-- The API sends nothing unless HON_STAFF_ALERT_TEXT_APPROVED=true and the SMS adapter is ready. No family is texted;
-- nothing is charged; no AI is called.
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname=current_user AND (rolsuper OR rolbypassrls)
    AND rolname NOT IN ('hon_runtime','anon','authenticated','service_role')) THEN RAISE EXCEPTION 'Trusted migration owner required'; END IF;
  IF to_regprocedure('hon.require_staff_alert_actor(text)') IS NULL OR to_regprocedure('hon.staff_alert_source_label(text)') IS NULL
    OR to_regclass('hon.staff_shifts') IS NULL OR to_regclass('hon.staff_time_entries') IS NULL OR to_regclass('hon.school_text_senders') IS NULL
    OR to_regclass('hon.school_calls') IS NULL THEN
    RAISE EXCEPTION '0820 requires 0780, 0467, 0478, 0248 and 0556'; END IF;
END $$;

-- ---------- 1. own number + switch ----------

CREATE TABLE hon.staff_alert_phones (
  organization_id uuid NOT NULL, school_id uuid NOT NULL,
  principal_id uuid NOT NULL REFERENCES hon.principals(id) ON DELETE RESTRICT,
  id uuid NOT NULL DEFAULT gen_random_uuid() UNIQUE,
  phone_e164 text CHECK (phone_e164 ~ '^\+[1-9][0-9]{7,14}$'),
  verified_at timestamptz,
  code_hash text CHECK (code_hash ~ '^[0-9a-f]{64}$'),
  code_expires_at timestamptz,
  code_attempts integer NOT NULL DEFAULT 0 CHECK (code_attempts BETWEEN 0 AND 5),
  lead_texts boolean NOT NULL DEFAULT false,
  version integer NOT NULL DEFAULT 1 CHECK (version>=1),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (organization_id,school_id,principal_id),
  FOREIGN KEY (school_id,organization_id) REFERENCES hon.schools(id,organization_id) ON DELETE RESTRICT,
  CHECK (phone_e164 IS NOT NULL OR (verified_at IS NULL AND code_hash IS NULL)),
  CHECK ((code_hash IS NULL)=(code_expires_at IS NULL))
);
ALTER TABLE hon.staff_alert_phones ENABLE ROW LEVEL SECURITY; ALTER TABLE hon.staff_alert_phones FORCE ROW LEVEL SECURITY;

-- A number row keeps its person, school and id and is never removed. The worker's code write does not bump the version.
CREATE FUNCTION hon.guard_staff_alert_phone() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,hon AS $$
BEGIN
  IF TG_OP IN ('DELETE','TRUNCATE') OR (NEW.organization_id,NEW.school_id,NEW.principal_id,NEW.id) IS DISTINCT FROM (OLD.organization_id,OLD.school_id,OLD.principal_id,OLD.id)
    OR NEW.version NOT IN (OLD.version,OLD.version+1)
    OR (NEW.version=OLD.version AND (NEW.phone_e164,NEW.lead_texts,NEW.verified_at) IS DISTINCT FROM (OLD.phone_e164,OLD.lead_texts,OLD.verified_at)) THEN
    RAISE EXCEPTION 'STAFF_ALERT_PHONE_IMMUTABLE' USING ERRCODE='42501'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER guarded BEFORE UPDATE OR DELETE ON hon.staff_alert_phones FOR EACH ROW EXECUTE FUNCTION hon.guard_staff_alert_phone();
CREATE TRIGGER no_truncate BEFORE TRUNCATE ON hon.staff_alert_phones FOR EACH STATEMENT EXECUTE FUNCTION hon.guard_staff_alert_phone();

CREATE FUNCTION hon.staff_alert_phone_view(p_actor uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
  SELECT jsonb_build_object(
    'phoneE164',x.phone_e164,
    'verified',coalesce(x.verified_at IS NOT NULL,false),
    'codePending',coalesce(x.code_hash IS NOT NULL AND x.code_expires_at>clock_timestamp(),false),
    'leadTexts',coalesce(x.lead_texts,false),
    'canLeads',hon.conversation_staff_has(p_actor,hon.current_organization_id(),hon.current_school_id(),'people.read'),
    'schoolCanText',EXISTS(SELECT 1 FROM hon.school_text_senders s WHERE s.school_id=hon.current_school_id() AND s.status='ACTIVE'),
    'version',coalesce(x.version,0))
  FROM (SELECT 1) one LEFT JOIN hon.staff_alert_phones x ON x.organization_id=hon.current_organization_id()
    AND x.school_id=hon.current_school_id() AND x.principal_id=p_actor
$$;

CREATE FUNCTION hon.read_my_staff_alert_phone(p_subject text) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
BEGIN RETURN hon.staff_alert_phone_view(hon.require_staff_alert_actor(p_subject)); END $$;
COMMENT ON FUNCTION hon.read_my_staff_alert_phone(text) IS
'The signed-in staff member''s own alert mobile number at the session school (whether it is verified, whether a code is waiting), their new-lead text switch, whether they may turn it on and whether the school has an active texting number.';

-- Shared body of the two commands. SET input exactly {phoneE164 (E.164 or null), leadTexts}; a new number (or the same one
-- while unverified) queues a code. VERIFY input exactly {code: six digits}. Per-person idempotency key (0001 records); audit
-- without the number or code; outbox event marked internalOnly.
CREATE FUNCTION hon.staff_alert_phone_command(p_subject text,p_action text,p_input jsonb,p_key text,p_request uuid,p_correlation uuid) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE org uuid:=hon.current_organization_id(); school uuid:=hon.current_school_id(); actor uuid; fp text; reserved boolean;
  prior hon.idempotency_records%ROWTYPE; cur hon.staff_alert_phones%ROWTYPE; saved hon.staff_alert_phones%ROWTYPE; v_phone text;
  v_code_ok boolean; v_queued boolean:=false; result jsonb; v_event text;
BEGIN
  IF p_input IS NULL OR jsonb_typeof(p_input)<>'object' OR p_action NOT IN ('SET','VERIFY')
    OR (p_action='SET' AND ((SELECT array_agg(k ORDER BY k) FROM jsonb_object_keys(p_input) k) IS DISTINCT FROM ARRAY['leadTexts','phoneE164']
      OR jsonb_typeof(p_input->'leadTexts')<>'boolean'
      OR NOT (jsonb_typeof(p_input->'phoneE164')='null' OR (jsonb_typeof(p_input->'phoneE164')='string' AND p_input->>'phoneE164' ~ '^\+[1-9][0-9]{7,14}$'))))
    OR (p_action='VERIFY' AND ((SELECT array_agg(k ORDER BY k) FROM jsonb_object_keys(p_input) k) IS DISTINCT FROM ARRAY['code']
      OR jsonb_typeof(p_input->'code')<>'string' OR p_input->>'code' !~ '^[0-9]{6}$'))
    OR p_key IS NULL OR length(p_key) NOT BETWEEN 1 AND 200 OR btrim(p_key)<>p_key OR p_key ~ '[[:cntrl:]]'
    OR p_request IS NULL OR p_correlation IS NULL OR p_request::text IS DISTINCT FROM current_setting('app.hon_request_id',true) THEN
    RAISE EXCEPTION 'STAFF_ALERT_INVALID' USING ERRCODE='22023'; END IF;
  actor:=hon.require_staff_alert_actor(p_subject);
  fp:=encode(sha256(convert_to('staff-alert-phone:'||p_action||':'||p_input::text,'UTF8')),'hex');
  INSERT INTO hon.idempotency_records(organization_id,school_id,principal_id,idempotency_key,request_fingerprint,status,expires_at)
    VALUES(org,school,actor,p_key,fp,'IN_PROGRESS',clock_timestamp()+interval '24 hours')
    ON CONFLICT(organization_id,school_id,principal_id,idempotency_key) DO NOTHING RETURNING true INTO reserved;
  IF NOT coalesce(reserved,false) THEN
    SELECT * INTO prior FROM hon.idempotency_records WHERE organization_id=org AND school_id=school AND principal_id=actor AND idempotency_key=p_key FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'IDEMPOTENCY_IN_PROGRESS' USING ERRCODE='40001'; END IF;
    IF prior.request_fingerprint<>fp THEN RAISE EXCEPTION 'IDEMPOTENCY_KEY_REUSED' USING ERRCODE='23505'; END IF;
    IF prior.status<>'COMPLETED' OR jsonb_typeof(prior.response_body) IS DISTINCT FROM 'object' THEN
      RAISE EXCEPTION 'IDEMPOTENCY_IN_PROGRESS' USING ERRCODE='40001'; END IF;
    RETURN jsonb_build_object('record',hon.staff_alert_phone_view(actor),'replayed',true)||(prior.response_body-'record'-'replayed');
  END IF;
  SELECT * INTO cur FROM hon.staff_alert_phones x WHERE x.organization_id=org AND x.school_id=school AND x.principal_id=actor FOR UPDATE;
  IF p_action='SET' THEN
    IF (p_input->>'leadTexts')::boolean AND NOT hon.conversation_staff_has(actor,org,school,'people.read') THEN
      RAISE EXCEPTION 'STAFF_ALERT_FORBIDDEN' USING ERRCODE='42501'; END IF;
    v_phone:=p_input->>'phoneE164';
    -- A code goes out for a new number, or again for the same number while it is not verified yet.
    v_queued:=v_phone IS NOT NULL AND (cur.phone_e164 IS DISTINCT FROM v_phone OR cur.verified_at IS NULL);
    IF v_queued AND (SELECT count(*) FROM hon.staff_alert_texts t WHERE t.school_id=school AND t.recipient_principal_id=actor
        AND t.kind='VERIFY' AND t.created_at>now()-interval '1 hour')>=3
      -- and at most 20 code texts per school per hour, whoever asks.
      OR v_queued AND (SELECT count(*) FROM hon.staff_alert_texts t WHERE t.school_id=school AND t.kind='VERIFY' AND t.created_at>now()-interval '1 hour')>=20 THEN
      RAISE EXCEPTION 'STAFF_ALERT_CODE_LIMIT' USING ERRCODE='P0001'; END IF;
    INSERT INTO hon.staff_alert_phones(organization_id,school_id,principal_id,phone_e164,lead_texts)
      VALUES(org,school,actor,v_phone,(p_input->>'leadTexts')::boolean)
      ON CONFLICT(organization_id,school_id,principal_id) DO UPDATE SET phone_e164=EXCLUDED.phone_e164,lead_texts=EXCLUDED.lead_texts,
        verified_at=CASE WHEN hon.staff_alert_phones.phone_e164 IS NOT DISTINCT FROM EXCLUDED.phone_e164 THEN hon.staff_alert_phones.verified_at END,
        code_hash=CASE WHEN hon.staff_alert_phones.phone_e164 IS NOT DISTINCT FROM EXCLUDED.phone_e164 THEN hon.staff_alert_phones.code_hash END,
        code_expires_at=CASE WHEN hon.staff_alert_phones.phone_e164 IS NOT DISTINCT FROM EXCLUDED.phone_e164 THEN hon.staff_alert_phones.code_expires_at END,
        code_attempts=CASE WHEN hon.staff_alert_phones.phone_e164 IS NOT DISTINCT FROM EXCLUDED.phone_e164 THEN hon.staff_alert_phones.code_attempts ELSE 0 END,
        version=hon.staff_alert_phones.version+1,updated_at=clock_timestamp()
      RETURNING * INTO saved;
    IF v_queued THEN
      INSERT INTO hon.staff_alert_texts(organization_id,school_id,recipient_principal_id,kind,status) VALUES(org,school,actor,'VERIFY','QUEUED');
    END IF;
    v_event:='staff.alert_phone.set';
  ELSE
    IF cur.phone_e164 IS NULL OR cur.verified_at IS NOT NULL OR cur.code_hash IS NULL OR cur.code_expires_at<=clock_timestamp() OR cur.code_attempts>=5 THEN
      RAISE EXCEPTION 'STAFF_ALERT_CODE_EXPIRED' USING ERRCODE='P0001'; END IF;
    v_code_ok:=encode(sha256(convert_to(cur.id::text||':'||(p_input->>'code'),'UTF8')),'hex')=cur.code_hash;
    UPDATE hon.staff_alert_phones x SET
      verified_at=CASE WHEN v_code_ok THEN clock_timestamp() END,
      code_hash=CASE WHEN v_code_ok OR cur.code_attempts+1>=5 THEN NULL ELSE x.code_hash END,
      code_expires_at=CASE WHEN v_code_ok OR cur.code_attempts+1>=5 THEN NULL ELSE x.code_expires_at END,
      code_attempts=CASE WHEN v_code_ok THEN 0 ELSE cur.code_attempts+1 END,
      version=x.version+1,updated_at=clock_timestamp()
      WHERE x.organization_id=org AND x.school_id=school AND x.principal_id=actor RETURNING * INTO saved;
    v_event:=CASE WHEN v_code_ok THEN 'staff.alert_phone.verified' ELSE 'staff.alert_phone.code_wrong' END;
  END IF;
  INSERT INTO hon.audit_events(organization_id,school_id,actor_principal_id,source,action_code,entity_type,entity_id,prior_state,next_state,result,request_id,correlation_id)
    VALUES(org,school,actor,'HUMAN_UI',v_event,'STAFF_ALERT_PHONE',actor,
      jsonb_build_object('hasPhone',cur.phone_e164 IS NOT NULL,'verified',cur.verified_at IS NOT NULL,'leadTexts',coalesce(cur.lead_texts,false)),
      jsonb_build_object('hasPhone',saved.phone_e164 IS NOT NULL,'verified',saved.verified_at IS NOT NULL,'leadTexts',saved.lead_texts,
        'codeQueued',v_queued,'version',saved.version),
      CASE WHEN v_event='staff.alert_phone.code_wrong' THEN 'DENIED' ELSE 'SUCCEEDED' END::hon.audit_result,p_request,p_correlation);
  INSERT INTO hon.outbox_events(organization_id,school_id,event_type,schema_version,aggregate_type,aggregate_id,aggregate_version,correlation_id,causation_id,payload)
    VALUES(org,school,v_event,1,'STAFF_ALERT_PHONE',actor,saved.version,p_correlation,p_request,
      jsonb_build_object('verified',saved.verified_at IS NOT NULL,'leadTexts',saved.lead_texts,'internalOnly',true));
  result:=jsonb_build_object('record',hon.staff_alert_phone_view(actor),'codeQueued',v_queued,
    'codeAccepted',CASE WHEN p_action='VERIFY' THEN v_code_ok END);
  UPDATE hon.idempotency_records SET status='COMPLETED',response_status=200,response_body=result
    WHERE organization_id=org AND school_id=school AND principal_id=actor AND idempotency_key=p_key;
  IF hon.require_staff_alert_actor(p_subject) IS DISTINCT FROM actor THEN RAISE EXCEPTION 'STAFF_ALERT_FORBIDDEN' USING ERRCODE='42501'; END IF;
  RETURN result||jsonb_build_object('replayed',false);
END $$;

CREATE FUNCTION hon.set_my_staff_alert_phone(p_subject text,p_input jsonb,p_key text,p_request uuid,p_correlation uuid) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
BEGIN RETURN hon.staff_alert_phone_command(p_subject,'SET',p_input,p_key,p_request,p_correlation); END $$;
COMMENT ON FUNCTION hon.set_my_staff_alert_phone(text,jsonb,text,uuid,uuid) IS
'Only a direct human staff member at the exact school while paid access is live: set or remove their own alert mobile number (a new or unverified number gets a code text, 3 per hour) and their new-lead text switch (needs people.read to turn on). Idempotent, audited.';

CREATE FUNCTION hon.verify_my_staff_alert_phone(p_subject text,p_input jsonb,p_key text,p_request uuid,p_correlation uuid) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
BEGIN RETURN hon.staff_alert_phone_command(p_subject,'VERIFY',p_input,p_key,p_request,p_correlation); END $$;
COMMENT ON FUNCTION hon.verify_my_staff_alert_phone(text,jsonb,text,uuid,uuid) IS
'Only a direct human staff member at the exact school while paid access is live: check the 6-digit code texted to their own alert number (10 minutes, 5 tries). Idempotent, audited.';

-- ---------- 2. queue ----------

CREATE TABLE hon.staff_alert_texts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL, school_id uuid NOT NULL,
  recipient_principal_id uuid NOT NULL REFERENCES hon.principals(id) ON DELETE RESTRICT,
  kind text NOT NULL CHECK (kind IN ('VERIFY','NEW_LEAD','NO_REPLY')),
  -- Plain id, no foreign key (as 0780): a text never stops a lead from being removed; the claim skips it (GONE).
  lead_id uuid,
  status text NOT NULL CHECK (status IN ('QUEUED','SENDING','SENT','FAILED','UNKNOWN','SKIPPED')),
  skip_reason text CHECK (skip_reason IN ('OFF','NO_ACCESS','NO_PHONE','NO_SENDER','LATE','GONE','ANSWERED')),
  attempt_count integer NOT NULL DEFAULT 0 CHECK (attempt_count BETWEEN 0 AND 3),
  next_attempt_at timestamptz NOT NULL DEFAULT now(),
  lease_token uuid, lease_expires_at timestamptz,
  provider_message_id text CHECK (provider_message_id IS NULL OR (length(provider_message_id) BETWEEN 1 AND 200)),
  created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (school_id,organization_id) REFERENCES hon.schools(id,organization_id),
  CHECK ((kind='VERIFY')=(lead_id IS NULL)),
  CHECK ((status='SKIPPED')=(skip_reason IS NOT NULL)),
  CHECK ((status='SENDING')=(lease_token IS NOT NULL AND lease_expires_at IS NOT NULL)),
  CHECK ((status='SENT')=(provider_message_id IS NOT NULL))
);
CREATE INDEX staff_alert_texts_due ON hon.staff_alert_texts(next_attempt_at,id) WHERE status='QUEUED';
CREATE INDEX staff_alert_texts_school_time ON hon.staff_alert_texts(school_id,created_at);
CREATE UNIQUE INDEX staff_alert_texts_once ON hon.staff_alert_texts(lead_id,recipient_principal_id,kind) WHERE lead_id IS NOT NULL;
ALTER TABLE hon.staff_alert_texts ENABLE ROW LEVEL SECURITY; ALTER TABLE hon.staff_alert_texts FORCE ROW LEVEL SECURITY;
CREATE FUNCTION hon.guard_staff_alert_text() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,hon AS $$
BEGIN
  IF TG_OP IN ('DELETE','TRUNCATE') THEN RAISE EXCEPTION 'STAFF_ALERT_TEXT_IMMUTABLE' USING ERRCODE='42501'; END IF;
  IF (NEW.id,NEW.organization_id,NEW.school_id,NEW.recipient_principal_id,NEW.kind,NEW.lead_id,NEW.created_at)
       IS DISTINCT FROM (OLD.id,OLD.organization_id,OLD.school_id,OLD.recipient_principal_id,OLD.kind,OLD.lead_id,OLD.created_at)
     OR OLD.status IN ('SENT','FAILED','UNKNOWN','SKIPPED')
     OR NOT ((OLD.status='QUEUED' AND NEW.status IN ('SENDING','SKIPPED')) OR (OLD.status='SENDING' AND NEW.status IN ('QUEUED','SENT','FAILED','UNKNOWN')))
     OR NEW.attempt_count<OLD.attempt_count THEN
    RAISE EXCEPTION 'STAFF_ALERT_TEXT_IMMUTABLE' USING ERRCODE='42501'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER guarded BEFORE UPDATE OR DELETE ON hon.staff_alert_texts FOR EACH ROW EXECUTE FUNCTION hon.guard_staff_alert_text();
CREATE TRIGGER no_truncate BEFORE TRUNCATE ON hon.staff_alert_texts FOR EACH STATEMENT EXECUTE FUNCTION hon.guard_staff_alert_text();

-- One row per outside lead: when to check it for a reply and what the check found.
CREATE TABLE hon.staff_alert_lead_checks (
  lead_id uuid PRIMARY KEY,
  organization_id uuid NOT NULL, school_id uuid NOT NULL,
  due_at timestamptz NOT NULL,
  status text NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING','ANSWERED','ESCALATED','NO_ONE','QUIET','LATE','GONE')),
  checked_at timestamptz,
  FOREIGN KEY (school_id,organization_id) REFERENCES hon.schools(id,organization_id),
  CHECK ((status='PENDING')=(checked_at IS NULL))
);
CREATE INDEX staff_alert_lead_checks_due ON hon.staff_alert_lead_checks(due_at) WHERE status='PENDING';
ALTER TABLE hon.staff_alert_lead_checks ENABLE ROW LEVEL SECURITY; ALTER TABLE hon.staff_alert_lead_checks FORCE ROW LEVEL SECURITY;
CREATE FUNCTION hon.guard_staff_alert_lead_check() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,hon AS $$
BEGIN
  IF TG_OP IN ('DELETE','TRUNCATE') OR OLD.status<>'PENDING'
    OR (NEW.lead_id,NEW.organization_id,NEW.school_id,NEW.due_at) IS DISTINCT FROM (OLD.lead_id,OLD.organization_id,OLD.school_id,OLD.due_at) THEN
    RAISE EXCEPTION 'STAFF_ALERT_LEAD_CHECK_IMMUTABLE' USING ERRCODE='42501'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER guarded BEFORE UPDATE OR DELETE ON hon.staff_alert_lead_checks FOR EACH ROW EXECUTE FUNCTION hon.guard_staff_alert_lead_check();
CREATE TRIGGER no_truncate BEFORE TRUNCATE ON hon.staff_alert_lead_checks FOR EACH STATEMENT EXECUTE FUNCTION hon.guard_staff_alert_lead_check();

-- On shift now: a SCHEDULED shift covering now, or clocked in and not out (within 17 hours).
CREATE FUNCTION hon.staff_alert_on_shift(p_principal uuid,p_org uuid,p_school uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
  SELECT EXISTS(SELECT 1 FROM hon.staff_shifts s WHERE s.organization_id=p_org AND s.school_id=p_school AND s.principal_id=p_principal
      AND s.status='SCHEDULED' AND s.starts_at<=clock_timestamp() AND s.ends_at>clock_timestamp())
    OR EXISTS(SELECT 1 FROM hon.staff_time_entries e WHERE e.organization_id=p_org AND e.school_id=p_school AND e.principal_id=p_principal
      AND e.clock_out_at IS NULL AND e.clock_in_at<=clock_timestamp() AND e.clock_in_at>clock_timestamp()-interval '17 hours')
$$;

CREATE FUNCTION hon.staff_alert_is_owner(p_principal uuid,p_org uuid,p_school uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
  SELECT EXISTS(SELECT 1 FROM hon.principal_role_grants g JOIN hon.roles r ON r.id=g.role_id AND r.organization_id=g.organization_id
    WHERE g.principal_id=p_principal AND g.organization_id=p_org AND g.school_id=p_school AND g.revoked_at IS NULL
      AND g.effective_from<=clock_timestamp() AND (g.effective_until IS NULL OR g.effective_until>clock_timestamp())
      AND r.code='OWNER' AND r.is_system_role)
$$;

-- Ready for an alert text: verified number, switch on, can read people.
CREATE FUNCTION hon.staff_alert_text_ready(p_principal uuid,p_org uuid,p_school uuid) RETURNS boolean
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
  SELECT EXISTS(SELECT 1 FROM hon.staff_alert_phones x WHERE x.organization_id=p_org AND x.school_id=p_school AND x.principal_id=p_principal
      AND x.lead_texts AND x.verified_at IS NOT NULL AND x.phone_e164 IS NOT NULL)
    AND hon.conversation_staff_has(p_principal,p_org,p_school,'people.read')
$$;

-- Whether a person has answered the lead since it arrived: a human sent the contact a text or email, called them, or made
-- any audited change to the lead (reads do not count; a draft is not a text); or the lead is no longer OPEN.
CREATE FUNCTION hon.staff_alert_lead_answered(p_lead uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
  SELECT l.status<>'OPEN'
    OR EXISTS(SELECT 1 FROM hon.communication_messages m JOIN hon.principals p ON p.id=m.created_by_principal_id AND p.principal_type='HUMAN_USER'
      WHERE m.organization_id=l.organization_id AND m.school_id=l.school_id AND m.recipient_person_id=l.primary_person_id AND m.lifecycle='QUEUED'
        AND m.created_at>=l.created_at)
    OR EXISTS(SELECT 1 FROM hon.school_calls c JOIN hon.principals p ON p.id=c.staff_principal_id AND p.principal_type='HUMAN_USER'
      WHERE c.school_id=l.school_id AND c.person_id=l.primary_person_id AND c.direction='OUT' AND c.created_at>=l.created_at)
    OR EXISTS(SELECT 1 FROM hon.audit_events a JOIN hon.principals p ON p.id=a.actor_principal_id AND p.principal_type='HUMAN_USER'
      WHERE a.organization_id=l.organization_id AND a.school_id=l.school_id AND a.occurred_at>=l.created_at AND a.entity_id=l.id
        AND a.entity_type IN ('CRM_LEAD','LEAD') AND a.source='HUMAN_UI' AND a.result='SUCCEEDED' AND a.action_code !~ '\.read$')
  FROM hon.crm_leads l WHERE l.id=p_lead
$$;

-- Queue one alert text per recipient (at most 50 looked at), within 60 alert texts per school per hour. Returns rows written.
CREATE FUNCTION hon.staff_alert_text_queue(p_org uuid,p_school uuid,p_kind text,p_lead uuid) RETURNS integer
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE room integer; written integer;
BEGIN
  room:=60-(SELECT count(*) FROM hon.staff_alert_texts t WHERE t.school_id=p_school AND t.kind<>'VERIFY' AND t.created_at>now()-interval '1 hour')::integer;
  IF room<=0 THEN RETURN 0; END IF;
  INSERT INTO hon.staff_alert_texts(organization_id,school_id,recipient_principal_id,kind,lead_id,status)
  SELECT p_org,p_school,x.principal_id,p_kind,p_lead,'QUEUED'
  FROM (SELECT x.principal_id FROM hon.staff_alert_phones x WHERE x.organization_id=p_org AND x.school_id=p_school
          AND x.lead_texts AND x.verified_at IS NOT NULL ORDER BY x.principal_id LIMIT 50) x
  WHERE hon.staff_alert_text_ready(x.principal_id,p_org,p_school)
    AND CASE p_kind WHEN 'NEW_LEAD' THEN hon.staff_alert_on_shift(x.principal_id,p_org,p_school)
      ELSE hon.staff_alert_is_owner(x.principal_id,p_org,p_school) END
  LIMIT room
  ON CONFLICT DO NOTHING;
  GET DIAGNOSTICS written=ROW_COUNT;
  RETURN written;
END $$;

-- AFTER INSERT on crm_leads, the same outside sources as 0780 and never an imported row (WHEN clause on the trigger).
CREATE FUNCTION hon.staff_alert_text_on_lead() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
BEGIN
  BEGIN
    -- A reply check only where someone at the school has a confirmed number with lead texts on (nobody else could be texted).
    INSERT INTO hon.staff_alert_lead_checks(lead_id,organization_id,school_id,due_at)
      SELECT NEW.id,NEW.organization_id,NEW.school_id,NEW.created_at+interval '10 minutes'
      WHERE EXISTS(SELECT 1 FROM hon.staff_alert_phones x WHERE x.organization_id=NEW.organization_id AND x.school_id=NEW.school_id
        AND x.lead_texts AND x.verified_at IS NOT NULL)
      ON CONFLICT DO NOTHING;
    PERFORM hon.staff_alert_text_queue(NEW.organization_id,NEW.school_id,'NEW_LEAD',NEW.id);
  EXCEPTION WHEN OTHERS THEN RAISE WARNING 'staff alert text not queued for a lead (%)',SQLSTATE;
  END;
  RETURN NULL;
END $$;
CREATE TRIGGER staff_alert_text AFTER INSERT ON hon.crm_leads FOR EACH ROW
  WHEN (NEW.source_code IN ('PUBLIC_API','ZERNIO_META','GOOGLE_ADS','WALK_IN_KIOSK','FAMILY_APP') AND NOT (NEW.attribution ? 'migration'))
  EXECUTE FUNCTION hon.staff_alert_text_on_lead();

-- Check due leads once (200 per run, one run at a time): answered, quiet hours (9 pm to 8 am school time), or escalate.
CREATE FUNCTION hon.staff_alert_text_sweep() RETURNS integer
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE k hon.staff_alert_lead_checks; v_status text; v_hour integer; n integer:=0;
BEGIN
  IF NOT pg_try_advisory_xact_lock(hashtext('hon.staff_alert_text_sweep')) THEN RETURN 0; END IF;
  FOR k IN SELECT * FROM hon.staff_alert_lead_checks x WHERE x.status='PENDING' AND x.due_at<=now() ORDER BY x.due_at LIMIT 200 FOR UPDATE SKIP LOCKED LOOP
    SELECT extract(hour FROM now() AT TIME ZONE s.timezone)::integer INTO v_hour FROM hon.schools s WHERE s.id=k.school_id;
    v_status:=CASE
      WHEN NOT EXISTS(SELECT 1 FROM hon.crm_leads l WHERE l.id=k.lead_id) THEN 'GONE'
      WHEN k.due_at<now()-interval '2 hours' THEN 'LATE'
      WHEN hon.staff_alert_lead_answered(k.lead_id) THEN 'ANSWERED'
      WHEN v_hour IS NULL OR v_hour>=21 OR v_hour<8 THEN 'QUIET' END;
    IF v_status IS NULL THEN
      v_status:=CASE WHEN hon.staff_alert_text_queue(k.organization_id,k.school_id,'NO_REPLY',k.lead_id)>0 THEN 'ESCALATED' ELSE 'NO_ONE' END;
    END IF;
    UPDATE hon.staff_alert_lead_checks SET status=v_status,checked_at=now() WHERE lead_id=k.lead_id;
    n:=n+1;
  END LOOP;
  RETURN n;
END $$;

-- ---------- 3. worker ----------

-- Run the sweep, then claim due texts. A lost lease is UNKNOWN (never resent). Re-checked now: age (VERIFY 10 minutes, alerts
-- 30, LATE), the lead (GONE), for NO_REPLY that it is still unanswered (ANSWERED), the switch (OFF), the number (NO_PHONE:
-- VERIFY needs it unverified, alerts verified), people.read + paid access (NO_ACCESS) and the school's ACTIVE texting number
-- (NO_SENDER). A VERIFY claim makes the code now and keeps only its hash. open_path is a fixed HON path with ids only; the API
-- adds the origin.
CREATE FUNCTION hon.claim_staff_alert_texts(p_limit integer,p_lease_seconds integer)
RETURNS TABLE (text_id uuid, lease_token uuid, organization_id uuid, school_id uuid, school_name text, recipient_address text,
  sender_service_id text, body text, open_path text, attempt integer, kind text)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
#variable_conflict use_column
DECLARE v_row hon.staff_alert_texts; ph hon.staff_alert_phones; l hon.crm_leads; v_skip text; v_token uuid; v_school text; v_service text;
  v_name text; v_code text; v_minutes integer;
BEGIN
  IF p_limit IS NULL OR p_lease_seconds IS NULL OR p_limit<1 OR p_limit>100 OR p_lease_seconds<15 OR p_lease_seconds>300 THEN
    RAISE EXCEPTION 'INVALID_SAAS_INPUT' USING ERRCODE='22023'; END IF;
  PERFORM hon.staff_alert_text_sweep();
  UPDATE hon.staff_alert_texts SET status='UNKNOWN', lease_token=NULL, lease_expires_at=NULL, updated_at=now()
    WHERE status='SENDING' AND lease_expires_at<=now();
  FOR v_row IN SELECT t.* FROM hon.staff_alert_texts t WHERE t.status='QUEUED' AND t.next_attempt_at<=now()
    ORDER BY t.next_attempt_at, t.id FOR UPDATE OF t SKIP LOCKED LIMIT p_limit
  LOOP
    ph:=NULL; l:=NULL; v_service:=NULL;
    SELECT * INTO ph FROM hon.staff_alert_phones x WHERE x.organization_id=v_row.organization_id AND x.school_id=v_row.school_id
      AND x.principal_id=v_row.recipient_principal_id FOR UPDATE;
    IF v_row.lead_id IS NOT NULL THEN SELECT * INTO l FROM hon.crm_leads x WHERE x.id=v_row.lead_id AND x.school_id=v_row.school_id; END IF;
    SELECT s.messaging_service_sid INTO v_service FROM hon.school_text_senders s WHERE s.school_id=v_row.school_id AND s.status='ACTIVE';
    v_skip:=CASE
      WHEN v_row.created_at<now()-CASE v_row.kind WHEN 'VERIFY' THEN interval '10 minutes' ELSE interval '30 minutes' END THEN 'LATE'
      WHEN v_row.kind<>'VERIFY' AND l.id IS NULL THEN 'GONE'
      WHEN v_row.kind='VERIFY' AND (ph.phone_e164 IS NULL OR ph.verified_at IS NOT NULL) THEN 'NO_PHONE'
      WHEN v_row.kind<>'VERIFY' AND (ph.phone_e164 IS NULL OR ph.verified_at IS NULL) THEN 'NO_PHONE'
      WHEN v_row.kind<>'VERIFY' AND NOT ph.lead_texts THEN 'OFF'
      WHEN v_row.kind<>'VERIFY' AND NOT hon.conversation_staff_has(v_row.recipient_principal_id,v_row.organization_id,v_row.school_id,'people.read') THEN 'NO_ACCESS'
      WHEN v_row.kind='VERIFY' AND NOT hon.conversation_staff_has(v_row.recipient_principal_id,v_row.organization_id,v_row.school_id,'people.read')
        AND NOT hon.conversation_staff_has(v_row.recipient_principal_id,v_row.organization_id,v_row.school_id,'conversation.read') THEN 'NO_ACCESS'
      WHEN v_row.kind='NO_REPLY' AND hon.staff_alert_lead_answered(l.id) THEN 'ANSWERED'
      WHEN v_service IS NULL THEN 'NO_SENDER' END;
    IF v_skip IS NOT NULL THEN
      UPDATE hon.staff_alert_texts SET status='SKIPPED', skip_reason=v_skip, updated_at=now() WHERE id=v_row.id; CONTINUE; END IF;
    v_token:=gen_random_uuid();
    UPDATE hon.staff_alert_texts SET status='SENDING', lease_token=v_token, lease_expires_at=now()+make_interval(secs=>p_lease_seconds),
      attempt_count=attempt_count+1, updated_at=now() WHERE id=v_row.id RETURNING * INTO v_row;
    SELECT left(regexp_replace(s.name,'[[:cntrl:]]+',' ','g'),40) INTO v_school FROM hon.schools s WHERE s.id=v_row.school_id;
    open_path:=NULL;
    IF v_row.kind='VERIFY' THEN
      v_code:=lpad(((('x'||substr(replace(gen_random_uuid()::text,'-',''),1,7))::bit(28)::integer)%1000000)::text,6,'0');
      UPDATE hon.staff_alert_phones x SET code_hash=encode(sha256(convert_to(ph.id::text||':'||v_code,'UTF8')),'hex'),
        code_expires_at=now()+interval '10 minutes',code_attempts=0,updated_at=clock_timestamp()
        WHERE x.organization_id=ph.organization_id AND x.school_id=ph.school_id AND x.principal_id=ph.principal_id;
      body:='HON: Your '||v_school||' alert code is '||v_code||'. It expires in 10 minutes.';
    ELSE
      SELECT left(nullif(btrim(regexp_replace(x.given_name,'[[:cntrl:]]+',' ','g')||' '||left(btrim(x.family_name),1)),''),60)
        INTO v_name FROM hon.people x WHERE x.id=l.primary_person_id;
      v_name:=coalesce(v_name||CASE WHEN v_name ~ ' .$' THEN '.' ELSE '' END,'Someone new');
      v_minutes:=greatest(1,round(extract(epoch FROM now()-l.created_at)/60))::integer;
      open_path:='/staff/people?person='||l.primary_person_id::text;
      body:=CASE v_row.kind WHEN 'NEW_LEAD' THEN 'HON: New lead at '||v_school||': '||v_name||' ('||hon.staff_alert_source_label(l.source_code)||'). Reply fast:'
        ELSE 'HON: Nobody has answered '||v_name||' yet ('||hon.staff_alert_source_label(l.source_code)||', '||v_minutes||' min ago) at '||v_school||'.' END;
    END IF;
    text_id:=v_row.id; lease_token:=v_token; organization_id:=v_row.organization_id; school_id:=v_row.school_id; school_name:=v_school;
    recipient_address:=ph.phone_e164; sender_service_id:=v_service; attempt:=v_row.attempt_count; kind:=v_row.kind;
    RETURN NEXT;
  END LOOP;
END $$;

-- Settle one send. Only the live lease counts; a late answer is not recorded (accepted false). Three tries at most.
CREATE FUNCTION hon.record_staff_alert_text_result(p_text_id uuid,p_lease_token uuid,p_outcome text,p_provider_message_id text)
RETURNS TABLE (status text, accepted boolean)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
#variable_conflict use_column
DECLARE v_row hon.staff_alert_texts;
BEGIN
  IF p_text_id IS NULL OR p_lease_token IS NULL OR p_outcome IS NULL OR p_outcome NOT IN ('ACCEPTED','RETRYABLE','FAILED','UNKNOWN')
     OR (p_outcome='ACCEPTED')<>(p_provider_message_id IS NOT NULL)
     OR (p_provider_message_id IS NOT NULL AND (length(p_provider_message_id) NOT BETWEEN 1 AND 200 OR p_provider_message_id ~ '[[:cntrl:]]')) THEN
    RAISE EXCEPTION 'INVALID_SAAS_INPUT' USING ERRCODE='22023'; END IF;
  SELECT * INTO v_row FROM hon.staff_alert_texts WHERE id=p_text_id FOR UPDATE;
  IF v_row.id IS NULL THEN RAISE EXCEPTION 'STAFF_ALERT_TEXT_NOT_FOUND' USING ERRCODE='P0002'; END IF;
  IF v_row.status<>'SENDING' OR v_row.lease_token IS DISTINCT FROM p_lease_token OR v_row.lease_expires_at<=now() THEN
    IF v_row.status='SENDING' AND v_row.lease_token=p_lease_token THEN
      UPDATE hon.staff_alert_texts SET status='UNKNOWN', lease_token=NULL, lease_expires_at=NULL, updated_at=now() WHERE id=v_row.id RETURNING * INTO v_row;
    END IF;
    status:=v_row.status; accepted:=false; RETURN NEXT; RETURN;
  END IF;
  UPDATE hon.staff_alert_texts SET
    status=CASE p_outcome WHEN 'ACCEPTED' THEN 'SENT' WHEN 'RETRYABLE' THEN CASE WHEN attempt_count<3 THEN 'QUEUED' ELSE 'FAILED' END
      WHEN 'FAILED' THEN 'FAILED' ELSE 'UNKNOWN' END,
    provider_message_id=CASE WHEN p_outcome='ACCEPTED' THEN p_provider_message_id END,
    next_attempt_at=CASE WHEN p_outcome='RETRYABLE' THEN now()+interval '30 seconds'*power(2,attempt_count) ELSE next_attempt_at END,
    lease_token=NULL, lease_expires_at=NULL, updated_at=now()
  WHERE id=v_row.id RETURNING * INTO v_row;
  status:=v_row.status; accepted:=true; RETURN NEXT;
END $$;

-- ---------- grants ----------

DO $$ DECLARE r text; f text; t text; BEGIN
  FOREACH t IN ARRAY ARRAY['hon.staff_alert_phones','hon.staff_alert_texts','hon.staff_alert_lead_checks'] LOOP
    EXECUTE format('REVOKE ALL ON TABLE %s FROM PUBLIC',t);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker','hon_communication_worker','hon_automation_worker') LOOP
      EXECUTE format('REVOKE ALL ON TABLE %s FROM %I',t,r); END LOOP;
  END LOOP;
  FOREACH f IN ARRAY ARRAY['hon.guard_staff_alert_phone()','hon.staff_alert_phone_view(uuid)','hon.read_my_staff_alert_phone(text)',
    'hon.staff_alert_phone_command(text,text,jsonb,text,uuid,uuid)','hon.set_my_staff_alert_phone(text,jsonb,text,uuid,uuid)',
    'hon.verify_my_staff_alert_phone(text,jsonb,text,uuid,uuid)','hon.guard_staff_alert_text()','hon.guard_staff_alert_lead_check()',
    'hon.staff_alert_on_shift(uuid,uuid,uuid)','hon.staff_alert_is_owner(uuid,uuid,uuid)','hon.staff_alert_text_ready(uuid,uuid,uuid)',
    'hon.staff_alert_lead_answered(uuid)','hon.staff_alert_text_queue(uuid,uuid,text,uuid)','hon.staff_alert_text_on_lead()',
    'hon.staff_alert_text_sweep()','hon.claim_staff_alert_texts(integer,integer)','hon.record_staff_alert_text_result(uuid,uuid,text,text)'] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC',f);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker','hon_communication_worker','hon_automation_worker') LOOP
      EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I',f,r); END LOOP;
  END LOOP;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='hon_runtime') THEN
    GRANT EXECUTE ON FUNCTION hon.read_my_staff_alert_phone(text), hon.set_my_staff_alert_phone(text,jsonb,text,uuid,uuid),
      hon.verify_my_staff_alert_phone(text,jsonb,text,uuid,uuid) TO hon_runtime;
  END IF;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='hon_communication_worker') THEN
    GRANT EXECUTE ON FUNCTION hon.claim_staff_alert_texts(integer,integer), hon.record_staff_alert_text_result(uuid,uuid,text,text) TO hon_communication_worker;
  END IF;
END $$;

COMMIT;
