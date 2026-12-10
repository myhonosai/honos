BEGIN;

-- 0780 (coordinator 2026-12-10): instant staff alerts by email for new leads and new messages. Doc:
-- docs/architecture/HON_STAFF_ALERTS.md. Ranked #3 of the paying-school list (GHL "internal notification" + speed to lead).
-- 1. hon.staff_alert_preferences: each staff member's own two switches per school (new leads, new messages). With no row,
--    a school OWNER is on for both and everyone else is off. read_my_staff_alerts / set_my_staff_alerts (own person only,
--    idempotent, audited, internal outbox event): turning a switch on needs people.read (leads) or conversation.read
--    (messages) at the exact school with paid access live; turning one off never does.
-- 2. hon.staff_alert_emails: one row per alert and recipient. AFTER INSERT triggers queue them:
--    * a lead from outside the school (website form PUBLIC_API, ZERNIO_META, GOOGLE_ADS, WALK_IN_KIOSK, FAMILY_APP); staff-made
--      leads, imports (attribution 'migration', even with one of those sources typed in the file), demo data and leads made
--      from a conversation are never alerted;
--    * an INBOUND text or website chat message (email conversations are not alerted). An assigned conversation alerts only
--      its assignee; otherwise everyone with the switch on. One message alert per conversation and person per 15 minutes.
--    At most 60 rows per kind per school per hour are queued, so a burst of texts never crowds out lead alerts. A queue
--    problem never blocks the lead or the message (a warning only).
-- 3. claim_staff_alert_emails / record_staff_alert_email_result: communication worker only (infra 013), like 0769. The claim
--    re-checks the switch, access, paid access, the assignee, whether the message was already read, the row's age (2 hours)
--    and the sign-in address (never stored). The API sends nothing unless HON_STAFF_ALERT_EMAIL_APPROVED=true.
-- Nothing is charged; no AI is called; no family is messaged.
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname=current_user AND (rolsuper OR rolbypassrls)
    AND rolname NOT IN ('hon_runtime','anon','authenticated','service_role')) THEN RAISE EXCEPTION 'Trusted migration owner required'; END IF;
  IF to_regprocedure('hon.conversation_staff_has(uuid,uuid,uuid,text)') IS NULL OR to_regprocedure('hon.school_briefing_address(uuid)') IS NULL
    OR to_regclass('hon.school_web_chat_sessions') IS NULL OR to_regclass('hon.google_lead_receipts') IS NULL THEN
    RAISE EXCEPTION '0780 requires 0364, 0733, 0756 and 0764'; END IF;
END $$;

-- ---------- 1. preferences ----------

CREATE TABLE hon.staff_alert_preferences (
  organization_id uuid NOT NULL, school_id uuid NOT NULL,
  principal_id uuid NOT NULL REFERENCES hon.principals(id) ON DELETE RESTRICT,
  new_leads boolean NOT NULL, new_messages boolean NOT NULL,
  version integer NOT NULL DEFAULT 1 CHECK (version>=1),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (organization_id,school_id,principal_id),
  FOREIGN KEY (school_id,organization_id) REFERENCES hon.schools(id,organization_id) ON DELETE RESTRICT
);
ALTER TABLE hon.staff_alert_preferences ENABLE ROW LEVEL SECURITY; ALTER TABLE hon.staff_alert_preferences FORCE ROW LEVEL SECURITY;

-- A preference keeps its person and school and is never removed.
CREATE FUNCTION hon.guard_staff_alert_preference() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,hon AS $$
BEGIN
  IF TG_OP IN ('DELETE','TRUNCATE') OR (NEW.organization_id,NEW.school_id,NEW.principal_id) IS DISTINCT FROM (OLD.organization_id,OLD.school_id,OLD.principal_id)
    OR NEW.version<>OLD.version+1 THEN RAISE EXCEPTION 'STAFF_ALERT_PREFERENCE_IMMUTABLE' USING ERRCODE='42501'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER guarded BEFORE UPDATE OR DELETE ON hon.staff_alert_preferences FOR EACH ROW EXECUTE FUNCTION hon.guard_staff_alert_preference();
CREATE TRIGGER no_truncate BEFORE TRUNCATE ON hon.staff_alert_preferences FOR EACH STATEMENT EXECUTE FUNCTION hon.guard_staff_alert_preference();

-- The permission each kind needs.
CREATE FUNCTION hon.staff_alert_permission(p_kind text) RETURNS text
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog AS $$
  SELECT CASE p_kind WHEN 'NEW_LEAD' THEN 'people.read' WHEN 'NEW_MESSAGE' THEN 'conversation.read' END
$$;

-- Whether this person wants this kind of alert at this school: their own switch, or (no row yet) on for a school OWNER.
CREATE FUNCTION hon.staff_alert_wants(p_principal uuid,p_org uuid,p_school uuid,p_kind text) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
  SELECT coalesce(
    (SELECT CASE p_kind WHEN 'NEW_LEAD' THEN x.new_leads WHEN 'NEW_MESSAGE' THEN x.new_messages END FROM hon.staff_alert_preferences x
      WHERE x.organization_id=p_org AND x.school_id=p_school AND x.principal_id=p_principal),
    EXISTS(SELECT 1 FROM hon.principal_role_grants g JOIN hon.roles r ON r.id=g.role_id AND r.organization_id=g.organization_id
      WHERE g.principal_id=p_principal AND g.organization_id=p_org AND g.school_id=p_school AND g.revoked_at IS NULL
        AND g.effective_from<=clock_timestamp() AND (g.effective_until IS NULL OR g.effective_until>clock_timestamp())
        AND r.code='OWNER' AND r.is_system_role))
$$;

-- The signed-in direct human at the session school who can read people or conversations there (0364 staff rules).
CREATE FUNCTION hon.require_staff_alert_actor(p_subject text) RETURNS uuid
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
  IF NOT (hon.conversation_staff_has(actor,org,school,'people.read') OR hon.conversation_staff_has(actor,org,school,'conversation.read')) THEN
    RAISE EXCEPTION 'STAFF_ALERT_FORBIDDEN' USING ERRCODE='42501'; END IF;
  RETURN actor;
END $$;

CREATE FUNCTION hon.staff_alert_view(p_actor uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
  SELECT jsonb_build_object(
    'newLeads',hon.staff_alert_wants(p_actor,hon.current_organization_id(),hon.current_school_id(),'NEW_LEAD'),
    'newMessages',hon.staff_alert_wants(p_actor,hon.current_organization_id(),hon.current_school_id(),'NEW_MESSAGE'),
    'canLeads',hon.conversation_staff_has(p_actor,hon.current_organization_id(),hon.current_school_id(),'people.read'),
    'canMessages',hon.conversation_staff_has(p_actor,hon.current_organization_id(),hon.current_school_id(),'conversation.read'),
    'version',coalesce((SELECT x.version FROM hon.staff_alert_preferences x WHERE x.organization_id=hon.current_organization_id()
      AND x.school_id=hon.current_school_id() AND x.principal_id=p_actor),0))
$$;

CREATE FUNCTION hon.read_my_staff_alerts(p_subject text) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
BEGIN RETURN hon.staff_alert_view(hon.require_staff_alert_actor(p_subject)); END $$;
COMMENT ON FUNCTION hon.read_my_staff_alerts(text) IS
'The signed-in staff member''s own new-lead and new-message email alert switches at the session school (a school OWNER is on until they turn it off), and which they may turn on.';

-- Own switches. Input exactly {newLeads, newMessages} booleans; per-person idempotency key (0001 records); audit with values;
-- outbox event marked internalOnly. Turning a switch on needs that kind's permission; off never does.
CREATE FUNCTION hon.set_my_staff_alerts(p_subject text,p_input jsonb,p_key text,p_request uuid,p_correlation uuid) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE org uuid:=hon.current_organization_id(); school uuid:=hon.current_school_id(); actor uuid; fp text; reserved boolean;
  prior hon.idempotency_records%ROWTYPE; before jsonb; saved hon.staff_alert_preferences%ROWTYPE; result jsonb;
BEGIN
  IF p_input IS NULL OR jsonb_typeof(p_input)<>'object'
    OR (SELECT array_agg(k ORDER BY k) FROM jsonb_object_keys(p_input) k) IS DISTINCT FROM ARRAY['newLeads','newMessages']
    OR jsonb_typeof(p_input->'newLeads')<>'boolean' OR jsonb_typeof(p_input->'newMessages')<>'boolean'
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
  IF ((p_input->>'newLeads')::boolean AND NOT hon.conversation_staff_has(actor,org,school,'people.read'))
    OR ((p_input->>'newMessages')::boolean AND NOT hon.conversation_staff_has(actor,org,school,'conversation.read')) THEN
    RAISE EXCEPTION 'STAFF_ALERT_FORBIDDEN' USING ERRCODE='42501'; END IF;
  before:=hon.staff_alert_view(actor);
  INSERT INTO hon.staff_alert_preferences(organization_id,school_id,principal_id,new_leads,new_messages)
    VALUES(org,school,actor,(p_input->>'newLeads')::boolean,(p_input->>'newMessages')::boolean)
    ON CONFLICT(organization_id,school_id,principal_id) DO UPDATE SET new_leads=EXCLUDED.new_leads,new_messages=EXCLUDED.new_messages,
      version=hon.staff_alert_preferences.version+1,updated_at=clock_timestamp()
    RETURNING * INTO saved;
  INSERT INTO hon.audit_events(organization_id,school_id,actor_principal_id,source,action_code,entity_type,entity_id,prior_state,next_state,result,request_id,correlation_id)
    VALUES(org,school,actor,'HUMAN_UI','staff.alerts.set','STAFF_ALERT_PREFERENCE',actor,
      jsonb_build_object('newLeads',before->'newLeads','newMessages',before->'newMessages'),
      jsonb_build_object('newLeads',saved.new_leads,'newMessages',saved.new_messages,'version',saved.version),'SUCCEEDED',p_request,p_correlation);
  INSERT INTO hon.outbox_events(organization_id,school_id,event_type,schema_version,aggregate_type,aggregate_id,aggregate_version,correlation_id,causation_id,payload)
    VALUES(org,school,'staff.alerts.set',1,'STAFF_ALERT_PREFERENCE',actor,saved.version,p_correlation,p_request,
      jsonb_build_object('newLeads',saved.new_leads,'newMessages',saved.new_messages,'internalOnly',true));
  result:=jsonb_build_object('record',hon.staff_alert_view(actor));
  UPDATE hon.idempotency_records SET status='COMPLETED',response_status=200,response_body=result
    WHERE organization_id=org AND school_id=school AND principal_id=actor AND idempotency_key=p_key;
  IF hon.require_staff_alert_actor(p_subject) IS DISTINCT FROM actor THEN RAISE EXCEPTION 'STAFF_ALERT_FORBIDDEN' USING ERRCODE='42501'; END IF;
  RETURN result||jsonb_build_object('replayed',false);
END $$;
COMMENT ON FUNCTION hon.set_my_staff_alerts(text,jsonb,text,uuid,uuid) IS
'Only a direct human staff member at the exact school while paid access is live: set their own new-lead (needs people.read to turn on) and new-message (needs conversation.read to turn on) email alert switches. Idempotent, audited.';

-- ---------- 2. alert queue ----------

CREATE TABLE hon.staff_alert_emails (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL, school_id uuid NOT NULL,
  recipient_principal_id uuid NOT NULL REFERENCES hon.principals(id) ON DELETE RESTRICT,
  kind text NOT NULL CHECK (kind IN ('NEW_LEAD','NEW_MESSAGE')),
  -- Plain ids, no foreign keys: an alert never stops a lead or a message from being removed (0459 demo data); the claim
  -- skips an alert whose record is gone (GONE).
  lead_id uuid, conversation_id uuid, message_id uuid,
  status text NOT NULL CHECK (status IN ('QUEUED','SENDING','SENT','FAILED','UNKNOWN','SKIPPED')),
  skip_reason text CHECK (skip_reason IN ('OFF','NO_ACCESS','NO_EMAIL','LATE','GONE','REASSIGNED','ALREADY_SEEN')),
  attempt_count integer NOT NULL DEFAULT 0 CHECK (attempt_count>=0 AND attempt_count<=3),
  next_attempt_at timestamptz NOT NULL DEFAULT now(),
  lease_token uuid, lease_expires_at timestamptz,
  provider_message_id text CHECK (provider_message_id IS NULL OR (length(provider_message_id)>=1 AND length(provider_message_id)<=200)),
  created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (school_id,organization_id) REFERENCES hon.schools(id,organization_id),
  CHECK ((kind='NEW_LEAD' AND lead_id IS NOT NULL AND conversation_id IS NULL AND message_id IS NULL)
    OR (kind='NEW_MESSAGE' AND lead_id IS NULL AND conversation_id IS NOT NULL AND message_id IS NOT NULL)),
  CHECK ((status='SKIPPED')=(skip_reason IS NOT NULL)),
  CHECK ((status='SENDING')=(lease_token IS NOT NULL AND lease_expires_at IS NOT NULL)),
  CHECK ((status='SENT')=(provider_message_id IS NOT NULL))
);
CREATE INDEX staff_alert_emails_due ON hon.staff_alert_emails(next_attempt_at,id) WHERE status='QUEUED';
CREATE INDEX staff_alert_emails_school_time ON hon.staff_alert_emails(school_id,created_at);
CREATE INDEX staff_alert_emails_conversation ON hon.staff_alert_emails(conversation_id,recipient_principal_id,created_at) WHERE conversation_id IS NOT NULL;
ALTER TABLE hon.staff_alert_emails ENABLE ROW LEVEL SECURITY; ALTER TABLE hon.staff_alert_emails FORCE ROW LEVEL SECURITY;
-- No policies and no runtime or worker table privilege: the definer functions are the only way in. Identity never changes,
-- settled rows never change, nothing is removed.
CREATE FUNCTION hon.guard_staff_alert_email() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,hon AS $$
BEGIN
  IF TG_OP IN ('DELETE','TRUNCATE') THEN RAISE EXCEPTION 'STAFF_ALERT_EMAIL_IMMUTABLE' USING ERRCODE='42501'; END IF;
  IF (NEW.id,NEW.organization_id,NEW.school_id,NEW.recipient_principal_id,NEW.kind,NEW.lead_id,NEW.conversation_id,NEW.message_id,NEW.created_at)
       IS DISTINCT FROM (OLD.id,OLD.organization_id,OLD.school_id,OLD.recipient_principal_id,OLD.kind,OLD.lead_id,OLD.conversation_id,OLD.message_id,OLD.created_at)
     OR OLD.status IN ('SENT','FAILED','UNKNOWN','SKIPPED')
     OR NOT ((OLD.status='QUEUED' AND NEW.status IN ('SENDING','SKIPPED')) OR (OLD.status='SENDING' AND NEW.status IN ('QUEUED','SENT','FAILED','UNKNOWN')))
     OR NEW.attempt_count<OLD.attempt_count THEN
    RAISE EXCEPTION 'STAFF_ALERT_EMAIL_IMMUTABLE' USING ERRCODE='42501'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER guarded BEFORE UPDATE OR DELETE ON hon.staff_alert_emails FOR EACH ROW EXECUTE FUNCTION hon.guard_staff_alert_email();
CREATE TRIGGER no_truncate BEFORE TRUNCATE ON hon.staff_alert_emails FOR EACH STATEMENT EXECUTE FUNCTION hon.guard_staff_alert_email();

-- Queue one alert per recipient. NEW_MESSAGE on an assigned conversation goes to the assignee only; otherwise to every staff
-- member of the school (at most 50) who can see that kind and has it on. One message alert per conversation and person per
-- 15 minutes; at most 60 rows of this kind per school per hour. Returns how many rows it wrote.
CREATE FUNCTION hon.staff_alert_queue(p_org uuid,p_school uuid,p_kind text,p_lead uuid,p_conversation uuid,p_message uuid,p_assignee uuid) RETURNS integer
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE room integer; written integer;
BEGIN
  room:=60-(SELECT count(*) FROM hon.staff_alert_emails e WHERE e.school_id=p_school AND e.kind=p_kind AND e.created_at>now()-interval '1 hour')::integer;
  IF room<=0 THEN RETURN 0; END IF;
  INSERT INTO hon.staff_alert_emails(organization_id,school_id,recipient_principal_id,kind,lead_id,conversation_id,message_id,status)
  SELECT p_org,p_school,c.pid,p_kind,p_lead,p_conversation,p_message,'QUEUED'
  FROM (SELECT DISTINCT g.principal_id AS pid FROM hon.principal_role_grants g
        WHERE g.organization_id=p_org AND g.school_id=p_school AND g.revoked_at IS NULL
          AND g.effective_from<=clock_timestamp() AND (g.effective_until IS NULL OR g.effective_until>clock_timestamp())
          AND (p_assignee IS NULL OR g.principal_id=p_assignee)
        ORDER BY g.principal_id LIMIT 50) c
  WHERE hon.staff_alert_wants(c.pid,p_org,p_school,p_kind) AND hon.conversation_staff_has(c.pid,p_org,p_school,hon.staff_alert_permission(p_kind))
    AND (p_conversation IS NULL OR NOT EXISTS(SELECT 1 FROM hon.staff_alert_emails e WHERE e.conversation_id=p_conversation
      AND e.recipient_principal_id=c.pid AND e.created_at>now()-interval '15 minutes'))
  LIMIT room;
  GET DIAGNOSTICS written=ROW_COUNT;
  RETURN written;
END $$;

-- AFTER INSERT on crm_leads, only for the outside sources and never for an imported row (WHEN clause on the trigger).
CREATE FUNCTION hon.staff_alert_on_lead() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
BEGIN
  BEGIN
    PERFORM hon.staff_alert_queue(NEW.organization_id,NEW.school_id,'NEW_LEAD',NEW.id,NULL,NULL,NULL);
  EXCEPTION WHEN OTHERS THEN RAISE WARNING 'staff alert not queued for a lead (%)',SQLSTATE;
  END;
  RETURN NULL;
END $$;
CREATE TRIGGER staff_alert AFTER INSERT ON hon.crm_leads FOR EACH ROW
  WHEN (NEW.source_code IN ('PUBLIC_API','ZERNIO_META','GOOGLE_ADS','WALK_IN_KIOSK','FAMILY_APP') AND NOT (NEW.attribution ? 'migration'))
  EXECUTE FUNCTION hon.staff_alert_on_lead();

-- AFTER INSERT on school_conversation_messages, INBOUND only; texts and website chats, not email.
CREATE FUNCTION hon.staff_alert_on_message() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE c hon.school_conversations;
BEGIN
  BEGIN
    SELECT * INTO c FROM hon.school_conversations x WHERE x.id=NEW.conversation_id;
    IF FOUND AND c.channel IN ('SMS','WEB_CHAT') THEN
      PERFORM hon.staff_alert_queue(NEW.organization_id,NEW.school_id,'NEW_MESSAGE',NULL,NEW.conversation_id,NEW.id,c.assigned_principal_id);
    END IF;
  EXCEPTION WHEN OTHERS THEN RAISE WARNING 'staff alert not queued for a message (%)',SQLSTATE;
  END;
  RETURN NULL;
END $$;
CREATE TRIGGER staff_alert AFTER INSERT ON hon.school_conversation_messages FOR EACH ROW
  WHEN (NEW.direction='INBOUND') EXECUTE FUNCTION hon.staff_alert_on_message();

-- Where a lead came from, in plain words.
CREATE FUNCTION hon.staff_alert_source_label(p_source text) RETURNS text
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog AS $$
  SELECT CASE p_source WHEN 'PUBLIC_API' THEN 'Website form' WHEN 'ZERNIO_META' THEN 'Facebook or Instagram lead ad'
    WHEN 'GOOGLE_ADS' THEN 'Google lead form' WHEN 'WALK_IN_KIOSK' THEN 'Front desk sign-in' WHEN 'FAMILY_APP' THEN 'Family app'
    ELSE 'Outside source' END
$$;

-- ---------- 3. worker ----------

-- Claim due alerts. A lost lease is UNKNOWN (never resent). Re-checked now: age (2 hours, LATE), the record (GONE), the
-- switch (OFF), staff access + paid access (NO_ACCESS), for a message the assignee (REASSIGNED) and whether staff already read
-- it (ALREADY_SEEN), and one plain sign-in address (NO_EMAIL). Subject and text are built here; the API adds the HTML card
-- from the same fields. open_path is a fixed HON path with ids only.
CREATE FUNCTION hon.claim_staff_alert_emails(p_limit integer,p_lease_seconds integer)
RETURNS TABLE (email_id uuid, lease_token uuid, organization_id uuid, school_id uuid, school_name text, recipient_address text, subject text,
  body text, attempt integer, kind text, contact_name text, source_label text, preview text, open_path text)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
#variable_conflict use_column
DECLARE v_row hon.staff_alert_emails; l hon.crm_leads; c hon.school_conversations; m hon.school_conversation_messages;
  v_address text; v_token uuid; v_school text; v_name text; v_label text; v_preview text; v_skip text;
BEGIN
  IF p_limit IS NULL OR p_lease_seconds IS NULL OR p_limit<1 OR p_limit>100 OR p_lease_seconds<15 OR p_lease_seconds>300 THEN
    RAISE EXCEPTION 'INVALID_SAAS_INPUT' USING ERRCODE='22023'; END IF;
  UPDATE hon.staff_alert_emails SET status='UNKNOWN', lease_token=NULL, lease_expires_at=NULL, updated_at=now()
    WHERE status='SENDING' AND lease_expires_at<=now();
  FOR v_row IN SELECT e.* FROM hon.staff_alert_emails e WHERE e.status='QUEUED' AND e.next_attempt_at<=now()
    ORDER BY e.next_attempt_at, e.id FOR UPDATE OF e SKIP LOCKED LIMIT p_limit
  LOOP
    l:=NULL; c:=NULL; m:=NULL; v_skip:=NULL; v_name:=NULL; v_label:=NULL; v_preview:=NULL;
    IF v_row.kind='NEW_LEAD' THEN
      SELECT * INTO l FROM hon.crm_leads x WHERE x.id=v_row.lead_id AND x.school_id=v_row.school_id;
    ELSE
      SELECT * INTO c FROM hon.school_conversations x WHERE x.id=v_row.conversation_id AND x.school_id=v_row.school_id;
      SELECT * INTO m FROM hon.school_conversation_messages x WHERE x.id=v_row.message_id AND x.conversation_id=v_row.conversation_id;
    END IF;
    v_skip:=CASE
      WHEN v_row.created_at<now()-interval '2 hours' THEN 'LATE'
      WHEN (v_row.kind='NEW_LEAD' AND l.id IS NULL) OR (v_row.kind='NEW_MESSAGE' AND (c.id IS NULL OR m.id IS NULL)) THEN 'GONE'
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
    SELECT s.name INTO v_school FROM hon.schools s WHERE s.id=v_row.school_id;
    IF v_row.kind='NEW_LEAD' THEN
      SELECT nullif(btrim(x.given_name||' '||x.family_name),'') INTO v_name FROM hon.people x WHERE x.id=l.primary_person_id;
      v_label:=hon.staff_alert_source_label(l.source_code);
    ELSE
      SELECT nullif(btrim(x.given_name||' '||x.family_name),'') INTO v_name FROM hon.people x WHERE x.id=c.person_id;
      IF v_name IS NULL AND c.channel='WEB_CHAT' THEN
        SELECT w.visitor_name INTO v_name FROM hon.school_web_chat_sessions w WHERE w.conversation_id=c.id; END IF;
      v_name:=coalesce(v_name,c.contact_address);
      v_label:=CASE c.channel WHEN 'WEB_CHAT' THEN 'Website chat' ELSE 'Text message' END;
      v_preview:=btrim(regexp_replace(left(m.body,160),'[[:cntrl:]]+',' ','g'));
      IF char_length(m.body)>160 THEN v_preview:=v_preview||'...'; END IF;
      IF v_preview='' THEN v_preview:=CASE WHEN m.media_count>0 THEN '(picture)' ELSE NULL END; END IF;
    END IF;
    v_name:=left(coalesce(v_name,'Someone new'),120);
    email_id:=v_row.id; lease_token:=v_token; organization_id:=v_row.organization_id; school_id:=v_row.school_id; school_name:=v_school;
    recipient_address:=v_address; attempt:=v_row.attempt_count; kind:=v_row.kind; contact_name:=v_name; source_label:=v_label; preview:=v_preview;
    open_path:=CASE v_row.kind WHEN 'NEW_LEAD' THEN '/staff/people?person='||l.primary_person_id::text
      ELSE '/staff/texts?conversation='||c.id::text END;
    subject:=left(CASE WHEN v_row.kind='NEW_LEAD' THEN 'New lead: '||v_name
      WHEN c.channel='WEB_CHAT' THEN 'New website chat from '||v_name ELSE 'New text from '||v_name END,200);
    body:=CASE WHEN v_row.kind='NEW_LEAD' THEN 'A new lead just came in at '||v_school||'.'||E'\n\n'||'Name: '||v_name||E'\n'||'From: '||v_label
      ELSE 'A new message just came in at '||v_school||'.'||E'\n\n'||'From: '||v_name||E'\n'||'Channel: '||v_label
        ||CASE WHEN v_preview IS NULL THEN '' ELSE E'\n'||'Message: '||v_preview END END
      ||E'\n\n'||'Open HON to reply quickly. You get this email because your new '
      ||CASE v_row.kind WHEN 'NEW_LEAD' THEN 'lead' ELSE 'message' END||' alerts are on; you can turn them off in HON.';
    RETURN NEXT;
  END LOOP;
END $$;

-- Settle one send. Only the live lease counts; a late answer is not recorded (accepted false). Three tries at most.
CREATE FUNCTION hon.record_staff_alert_email_result(p_email_id uuid,p_lease_token uuid,p_outcome text,p_provider_message_id text)
RETURNS TABLE (status text, accepted boolean)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
#variable_conflict use_column
DECLARE v_row hon.staff_alert_emails;
BEGIN
  IF p_email_id IS NULL OR p_lease_token IS NULL OR p_outcome IS NULL OR p_outcome NOT IN ('ACCEPTED','RETRYABLE','FAILED','UNKNOWN')
     OR (p_outcome='ACCEPTED')<>(p_provider_message_id IS NOT NULL)
     OR (p_provider_message_id IS NOT NULL AND (length(p_provider_message_id) NOT BETWEEN 1 AND 200 OR p_provider_message_id ~ '[[:cntrl:]]')) THEN
    RAISE EXCEPTION 'INVALID_SAAS_INPUT' USING ERRCODE='22023'; END IF;
  SELECT * INTO v_row FROM hon.staff_alert_emails WHERE id=p_email_id FOR UPDATE;
  IF v_row.id IS NULL THEN RAISE EXCEPTION 'STAFF_ALERT_EMAIL_NOT_FOUND' USING ERRCODE='P0002'; END IF;
  IF v_row.status<>'SENDING' OR v_row.lease_token IS DISTINCT FROM p_lease_token OR v_row.lease_expires_at<=now() THEN
    IF v_row.status='SENDING' AND v_row.lease_token=p_lease_token THEN
      UPDATE hon.staff_alert_emails SET status='UNKNOWN', lease_token=NULL, lease_expires_at=NULL, updated_at=now() WHERE id=v_row.id RETURNING * INTO v_row;
    END IF;
    status:=v_row.status; accepted:=false; RETURN NEXT; RETURN;
  END IF;
  UPDATE hon.staff_alert_emails SET
    status=CASE p_outcome WHEN 'ACCEPTED' THEN 'SENT' WHEN 'RETRYABLE' THEN CASE WHEN attempt_count<3 THEN 'QUEUED' ELSE 'FAILED' END
      WHEN 'FAILED' THEN 'FAILED' ELSE 'UNKNOWN' END,
    provider_message_id=CASE WHEN p_outcome='ACCEPTED' THEN p_provider_message_id END,
    next_attempt_at=CASE WHEN p_outcome='RETRYABLE' THEN now()+interval '1 minute'*power(2,attempt_count) ELSE next_attempt_at END,
    lease_token=NULL, lease_expires_at=NULL, updated_at=now()
  WHERE id=v_row.id RETURNING * INTO v_row;
  status:=v_row.status; accepted:=true; RETURN NEXT;
END $$;

-- ---------- grants ----------

DO $$ DECLARE r text; f text; t text; BEGIN
  FOREACH t IN ARRAY ARRAY['hon.staff_alert_preferences','hon.staff_alert_emails'] LOOP
    EXECUTE format('REVOKE ALL ON TABLE %s FROM PUBLIC',t);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker','hon_communication_worker','hon_automation_worker') LOOP
      EXECUTE format('REVOKE ALL ON TABLE %s FROM %I',t,r); END LOOP;
  END LOOP;
  FOREACH f IN ARRAY ARRAY['hon.guard_staff_alert_preference()','hon.staff_alert_permission(text)','hon.staff_alert_wants(uuid,uuid,uuid,text)',
    'hon.require_staff_alert_actor(text)','hon.staff_alert_view(uuid)','hon.read_my_staff_alerts(text)','hon.set_my_staff_alerts(text,jsonb,text,uuid,uuid)',
    'hon.guard_staff_alert_email()','hon.staff_alert_queue(uuid,uuid,text,uuid,uuid,uuid,uuid)','hon.staff_alert_on_lead()','hon.staff_alert_on_message()',
    'hon.staff_alert_source_label(text)','hon.claim_staff_alert_emails(integer,integer)','hon.record_staff_alert_email_result(uuid,uuid,text,text)'] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC',f);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker','hon_communication_worker','hon_automation_worker') LOOP
      EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I',f,r); END LOOP;
  END LOOP;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='hon_runtime') THEN
    GRANT EXECUTE ON FUNCTION hon.read_my_staff_alerts(text), hon.set_my_staff_alerts(text,jsonb,text,uuid,uuid) TO hon_runtime;
  END IF;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='hon_communication_worker') THEN
    GRANT EXECUTE ON FUNCTION hon.claim_staff_alert_emails(integer,integer), hon.record_staff_alert_email_result(uuid,uuid,text,text) TO hon_communication_worker;
  END IF;
END $$;

COMMIT;
