BEGIN;

-- Owners switch on automatic AI sending (0813, allocated by the coordinator 2026-12-20). Spec: docs/architecture/AI_AUTO_SEND.md.
-- Owner decision 2026-12-20 (David): staff approval stays the default; a school owner can switch on fully automatic AI sending
-- (no staff approval). Every message still goes through the delivery worker's consent, STOP, quiet-hour and sender checks.
--   A1 Switch: one row per school (hon.school_ai_auto_send), OFF until set. Only a direct human with ai.auto_send.configure
--      (OWNER only, not staff-assignable) at the session school, with an active plan, changes it, with the expected version and an
--      idempotency key. Every change is an append-only row plus an audit event.
--   A2 Ask: while the switch is ON, the person asking Chad (0107) or Maya (0649) may add "send automatically" before the AI is
--      called: Chad {channel, sendAt}, Maya {recipient, sendAt}. Stored append-only in hon.ai_auto_send_requests. Refused while OFF
--      or when the person cannot be reached on that channel now.
--   A3 Send: when the draft is recorded, the requester's own call (the API, in the same flow) queues it unedited with approval
--      method AUTOMATIC: Chad moves RESULT_RECORDED -> APPROVED with no Action Engine request; Maya closes the draft APPLIED. The switch is
--      read again here: OFF, no consent or address, the shared 3-per-person daily cap, or (Maya) a draft with problems sends
--      nothing, records why in an audit event and leaves the normal approval path.
-- 0647 and 0649 functions are unchanged; this migration only widens the two approval_method checks to allow AUTOMATIC.
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname=current_user AND (rolsuper OR rolbypassrls)
    AND rolname NOT IN ('hon_runtime','anon','authenticated','service_role')) THEN
    RAISE EXCEPTION 'Automatic AI sending requires a trusted migration owner';
  END IF;
  IF to_regclass('hon.ai_draft_sends') IS NULL OR to_regclass('hon.maya_check_in_sends') IS NULL
    OR to_regprocedure('hon.saas_entitlement_json(uuid)') IS NULL OR to_regclass('hon.saas_schedule_location_changes') IS NULL
    OR to_regclass('hon.school_ai_auto_send') IS NOT NULL THEN
    RAISE EXCEPTION 'Automatic AI sending requires migrations 0647, 0649 and 0812 and must apply once';
  END IF;
END $$;

INSERT INTO hon.permissions(code,description,is_sensitive,is_staff_assignable) VALUES
  ('ai.auto_send.configure','Let the school''s AI send messages without a staff approval',true,false)
ON CONFLICT (code) DO NOTHING;
DO $$ BEGIN
  IF (SELECT count(*) FROM hon.permissions WHERE code='ai.auto_send.configure' AND is_sensitive AND NOT is_staff_assignable)<>1 THEN
    RAISE EXCEPTION 'ai.auto_send.configure already exists with an unexpected definition';
  END IF;
END $$;
INSERT INTO hon.role_permissions(role_id,organization_id,permission_code)
SELECT r.id,r.organization_id,'ai.auto_send.configure' FROM hon.roles r WHERE r.is_system_role AND r.code='OWNER'
ON CONFLICT DO NOTHING;

ALTER TABLE hon.ai_draft_sends DROP CONSTRAINT ai_draft_sends_approval_method_check;
ALTER TABLE hon.ai_draft_sends ADD CONSTRAINT ai_draft_sends_approval_method_check CHECK (approval_method IN ('BUTTON','VOICE','AUTOMATIC'));
ALTER TABLE hon.maya_check_in_sends DROP CONSTRAINT maya_check_in_sends_approval_method_check;
ALTER TABLE hon.maya_check_in_sends ADD CONSTRAINT maya_check_in_sends_approval_method_check CHECK (approval_method IN ('BUTTON','VOICE','AUTOMATIC'));

-- A1. The current switch per school, and every change to it.
CREATE TABLE hon.school_ai_auto_send (
  school_id uuid PRIMARY KEY REFERENCES hon.schools(id) ON DELETE RESTRICT,
  organization_id uuid NOT NULL REFERENCES hon.organizations(id) ON DELETE RESTRICT,
  enabled boolean NOT NULL,
  version integer NOT NULL CHECK (version BETWEEN 1 AND 1000000),
  changed_by uuid NOT NULL REFERENCES hon.principals(id) ON DELETE RESTRICT,
  changed_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE TABLE hon.school_ai_auto_send_changes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL, school_id uuid NOT NULL REFERENCES hon.schools(id) ON DELETE RESTRICT,
  version integer NOT NULL CHECK (version BETWEEN 1 AND 1000000),
  enabled boolean NOT NULL,
  changed_by uuid NOT NULL REFERENCES hon.principals(id) ON DELETE RESTRICT,
  changed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  idempotency_key text NOT NULL CHECK (length(idempotency_key) BETWEEN 1 AND 200),
  UNIQUE (school_id, version),
  UNIQUE (organization_id, school_id, changed_by, idempotency_key)
);
-- A2. "Send automatically" chosen when asking, one per draft.
CREATE TABLE hon.ai_auto_send_requests (
  source text NOT NULL CHECK (source IN ('CHAD_FOLLOW_UP','MAYA_CHECK_IN')),
  source_id uuid NOT NULL,
  organization_id uuid NOT NULL, school_id uuid NOT NULL REFERENCES hon.schools(id) ON DELETE RESTRICT,
  requested_by uuid NOT NULL REFERENCES hon.principals(id) ON DELETE RESTRICT,
  channel text CHECK (channel IN ('SMS','EMAIL')),
  recipient text CHECK (recipient IN ('STUDENT','BILLING_CONTACT')),
  send_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (source, source_id),
  CHECK ((source='CHAD_FOLLOW_UP' AND channel IS NOT NULL AND recipient IS NULL) OR (source='MAYA_CHECK_IN' AND channel IS NULL AND recipient IS NOT NULL))
);

-- The switch row changes only through its setter (UPDATE allowed); history and requests never change.
CREATE FUNCTION hon.guard_ai_auto_send_rows() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,hon AS $$
BEGIN
  IF TG_TABLE_NAME='school_ai_auto_send' AND TG_OP='UPDATE' AND NEW.school_id=OLD.school_id AND NEW.organization_id=OLD.organization_id
    AND NEW.version=OLD.version+1 THEN RETURN NEW; END IF;
  RAISE EXCEPTION 'IMMUTABLE_AI_AUTO_SEND' USING ERRCODE='42501';
END $$;
CREATE TRIGGER school_ai_auto_send_guard BEFORE UPDATE OR DELETE ON hon.school_ai_auto_send FOR EACH ROW EXECUTE FUNCTION hon.guard_ai_auto_send_rows();
CREATE TRIGGER school_ai_auto_send_no_truncate BEFORE TRUNCATE ON hon.school_ai_auto_send FOR EACH STATEMENT EXECUTE FUNCTION hon.guard_ai_auto_send_rows();
CREATE TRIGGER school_ai_auto_send_changes_guard BEFORE UPDATE OR DELETE ON hon.school_ai_auto_send_changes FOR EACH ROW EXECUTE FUNCTION hon.guard_ai_auto_send_rows();
CREATE TRIGGER school_ai_auto_send_changes_no_truncate BEFORE TRUNCATE ON hon.school_ai_auto_send_changes FOR EACH STATEMENT EXECUTE FUNCTION hon.guard_ai_auto_send_rows();
CREATE TRIGGER ai_auto_send_requests_guard BEFORE UPDATE OR DELETE ON hon.ai_auto_send_requests FOR EACH ROW EXECUTE FUNCTION hon.guard_ai_auto_send_rows();
CREATE TRIGGER ai_auto_send_requests_no_truncate BEFORE TRUNCATE ON hon.ai_auto_send_requests FOR EACH STATEMENT EXECUTE FUNCTION hon.guard_ai_auto_send_rows();

DO $$ DECLARE t text; r record; BEGIN
  FOREACH t IN ARRAY ARRAY['hon.school_ai_auto_send','hon.school_ai_auto_send_changes','hon.ai_auto_send_requests'] LOOP
    EXECUTE format('ALTER TABLE %s ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %s FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('REVOKE ALL ON TABLE %s FROM PUBLIC', t);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_communication_worker','hon_outbox_worker') LOOP
      EXECUTE format('REVOKE ALL ON TABLE %s FROM %I', t, r.rolname);
    END LOOP;
  END LOOP;
END $$;

-- Whether the session school's switch is ON now.
CREATE FUNCTION hon.ai_auto_send_on() RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
  SELECT coalesce((SELECT a.enabled FROM hon.school_ai_auto_send a WHERE a.school_id=hon.current_school_id()
    AND a.organization_id=hon.current_organization_id()),false)
$$;

-- A direct human staff member at the session school with an active plan and the given permission (or any of them).
CREATE FUNCTION hon.ai_auto_send_actor(p_subject text, p_permissions text[]) RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE org uuid:=hon.current_organization_id(); school uuid:=hon.current_school_id(); actor uuid;
BEGIN
  IF p_subject IS NULL OR length(p_subject) NOT BETWEEN 1 AND 200 OR btrim(p_subject)<>p_subject
    OR p_subject IS DISTINCT FROM current_setting('app.hon_external_subject',true)
    OR current_setting('app.hon_principal_type',true) IS DISTINCT FROM 'HUMAN_USER'
    OR current_setting('app.hon_source',true) IS DISTINCT FROM 'HUMAN_UI'
    OR nullif(current_setting('app.hon_action_request_id',true),'') IS NOT NULL
    OR nullif(current_setting('app.hon_delegated_by_principal_id',true),'') IS NOT NULL
    OR org IS NULL OR school IS NULL OR p_permissions IS NULL THEN RAISE EXCEPTION 'AI_AUTO_SEND_FORBIDDEN' USING ERRCODE='42501'; END IF;
  SELECT p.id INTO actor FROM hon.users u JOIN hon.principals p ON p.user_id=u.id
    WHERE u.external_subject=p_subject AND p.id=nullif(current_setting('app.hon_principal_id',true),'')::uuid;
  IF actor IS NULL OR (hon.saas_entitlement_json(org)->>'inEffect')::boolean IS NOT TRUE
    OR NOT EXISTS(SELECT 1 FROM unnest(p_permissions) x WHERE hon.conversation_staff_has(actor,org,school,x)) THEN
    RAISE EXCEPTION 'AI_AUTO_SEND_FORBIDDEN' USING ERRCODE='42501';
  END IF;
  RETURN actor;
END $$;

CREATE FUNCTION hon.ai_auto_send_view(p_actor uuid) RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
  SELECT jsonb_build_object('enabled',coalesce(a.enabled,false),'version',coalesce(a.version,0),
    'changedAt',CASE WHEN a.changed_at IS NULL THEN NULL ELSE to_char(a.changed_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') END,
    'changedBy',(SELECT left(p.display_name,120) FROM hon.principals p WHERE p.id=a.changed_by),
    'canChange',hon.conversation_staff_has(p_actor,hon.current_organization_id(),hon.current_school_id(),'ai.auto_send.configure'))
  FROM (SELECT 1) one LEFT JOIN hon.school_ai_auto_send a ON a.school_id=hon.current_school_id() AND a.organization_id=hon.current_organization_id()
$$;

-- Entry points (granted to hon_runtime).
CREATE FUNCTION hon.read_ai_auto_send_switch(p_subject text) RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE actor uuid := hon.ai_auto_send_actor(p_subject, ARRAY['ai.auto_send.configure','crm.assistant.follow_up_draft','retention.review.read']);
BEGIN
  RETURN hon.ai_auto_send_view(actor);
END $$;

-- A1. p = {enabled: boolean, expectedVersion: integer}.
CREATE FUNCTION hon.set_ai_auto_send_switch(p_subject text, p jsonb, p_key text) RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE actor uuid := hon.ai_auto_send_actor(p_subject, ARRAY['ai.auto_send.configure']); org uuid:=hon.current_organization_id(); school uuid:=hon.current_school_id();
  cur hon.school_ai_auto_send%ROWTYPE; prior hon.school_ai_auto_send_changes%ROWTYPE; v integer;
BEGIN
  IF p_key IS NULL OR length(p_key) NOT BETWEEN 1 AND 200 OR btrim(p_key)<>p_key OR p_key ~ '[[:cntrl:]]'
    OR jsonb_typeof(p)<>'object' OR (SELECT array_agg(k ORDER BY k) FROM jsonb_object_keys(p) k) IS DISTINCT FROM ARRAY['enabled','expectedVersion']
    OR jsonb_typeof(p->'enabled')<>'boolean' OR jsonb_typeof(p->'expectedVersion')<>'number' OR (p->>'expectedVersion') !~ '^(0|[1-9][0-9]{0,6})$' THEN
    RAISE EXCEPTION 'AI_AUTO_SEND_INVALID' USING ERRCODE='22023';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('ai-auto-send:'||school::text,0));
  SELECT * INTO prior FROM hon.school_ai_auto_send_changes WHERE organization_id=org AND school_id=school AND changed_by=actor AND idempotency_key=p_key;
  IF FOUND THEN
    IF prior.enabled<>(p->>'enabled')::boolean OR prior.version<>(p->>'expectedVersion')::integer+1 THEN RAISE EXCEPTION 'IDEMPOTENCY_KEY_REUSED' USING ERRCODE='23505'; END IF;
    RETURN hon.ai_auto_send_view(actor) || jsonb_build_object('replayed',true);
  END IF;
  SELECT * INTO cur FROM hon.school_ai_auto_send WHERE school_id=school AND organization_id=org FOR UPDATE;
  IF coalesce(cur.version,0)<>(p->>'expectedVersion')::integer THEN RAISE EXCEPTION 'AI_AUTO_SEND_STALE' USING ERRCODE='40001'; END IF;
  v := coalesce(cur.version,0)+1;
  IF cur.school_id IS NULL THEN
    INSERT INTO hon.school_ai_auto_send(school_id,organization_id,enabled,version,changed_by) VALUES(school,org,(p->>'enabled')::boolean,v,actor);
  ELSE
    UPDATE hon.school_ai_auto_send SET enabled=(p->>'enabled')::boolean,version=v,changed_by=actor,changed_at=clock_timestamp() WHERE school_id=school;
  END IF;
  INSERT INTO hon.school_ai_auto_send_changes(organization_id,school_id,version,enabled,changed_by,idempotency_key)
    VALUES(org,school,v,(p->>'enabled')::boolean,actor,p_key);
  INSERT INTO hon.audit_events(organization_id,school_id,actor_principal_id,source,action_code,entity_type,entity_id,prior_state,next_state,result,request_id,correlation_id)
    VALUES(org,school,actor,'HUMAN_UI','ai.auto_send.changed','SCHOOL',school,
      jsonb_build_object('enabled',coalesce(cur.enabled,false),'version',coalesce(cur.version,0)),
      jsonb_build_object('enabled',(p->>'enabled')::boolean,'version',v),'SUCCEEDED',
      nullif(current_setting('app.hon_request_id',true),'')::uuid,nullif(current_setting('app.hon_request_id',true),'')::uuid);
  RETURN hon.ai_auto_send_view(actor) || jsonb_build_object('replayed',false);
END $$;

-- The optional send time: null (as soon as allowed) or an exact ms UTC time from 5 minutes ago to 30 days ahead.
CREATE FUNCTION hon.ai_auto_send_time(p jsonb) RETURNS timestamptz LANGUAGE plpgsql VOLATILE SET search_path=pg_catalog,hon AS $$
DECLARE at timestamptz;
BEGIN
  IF jsonb_typeof(p->'sendAt')='null' THEN RETURN NULL; END IF;
  IF jsonb_typeof(p->'sendAt')<>'string' OR (p->>'sendAt') !~ '^20[0-9]{2}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}\.[0-9]{3}Z$' THEN
    RAISE EXCEPTION 'AI_AUTO_SEND_INVALID' USING ERRCODE='22023';
  END IF;
  at := (p->>'sendAt')::timestamptz;
  IF to_char(at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')<>(p->>'sendAt') OR at>clock_timestamp()+interval '30 days' OR at<clock_timestamp()-interval '5 minutes' THEN
    RAISE EXCEPTION 'AI_AUTO_SEND_INVALID' USING ERRCODE='22023';
  END IF;
  RETURN at;
END $$;

-- A record of a skipped automatic send (nothing queued; the draft stays on the approval path).
CREATE FUNCTION hon.ai_auto_send_skipped(p_actor uuid, p_source text, p_id uuid, p_reason text) RETURNS text LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
BEGIN
  INSERT INTO hon.audit_events(organization_id,school_id,actor_principal_id,source,action_code,entity_type,entity_id,next_state,result,request_id,correlation_id)
    VALUES(hon.current_organization_id(),hon.current_school_id(),p_actor,'HUMAN_UI','ai.auto_send.skipped',p_source,p_id,
      jsonb_build_object('reason',p_reason),'FAILED',nullif(current_setting('app.hon_request_id',true),'')::uuid,nullif(current_setting('app.hon_request_id',true),'')::uuid);
  RETURN p_reason;
END $$;

-- A2 Chad. p = {channel: SMS|EMAIL, sendAt}. The requester's own draft, before the AI answer is recorded.
CREATE FUNCTION hon.request_chad_auto_send(p_subject text, p_invocation uuid, p jsonb) RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE actor uuid := hon.require_chad_follow_up_actor(p_subject); i hon.chad_follow_up_invocations%ROWTYPE; q hon.ai_auto_send_requests%ROWTYPE;
  at timestamptz; person uuid; reach text;
BEGIN
  IF jsonb_typeof(p)<>'object' OR (SELECT array_agg(k ORDER BY k) FROM jsonb_object_keys(p) k) IS DISTINCT FROM ARRAY['channel','sendAt']
    OR jsonb_typeof(p->'channel')<>'string' OR (p->>'channel') NOT IN ('SMS','EMAIL') THEN RAISE EXCEPTION 'AI_AUTO_SEND_INVALID' USING ERRCODE='22023'; END IF;
  at := hon.ai_auto_send_time(p);
  SELECT * INTO i FROM hon.chad_follow_up_invocations WHERE id=p_invocation AND organization_id=hon.current_organization_id() AND school_id=hon.current_school_id() FOR UPDATE;
  IF NOT FOUND OR i.requested_by<>actor THEN RAISE EXCEPTION 'CHAD_FOLLOW_UP_NOT_FOUND' USING ERRCODE='P0002'; END IF;
  SELECT * INTO q FROM hon.ai_auto_send_requests WHERE source='CHAD_FOLLOW_UP' AND source_id=i.id;
  IF FOUND THEN
    IF q.channel<>(p->>'channel') OR q.send_at IS DISTINCT FROM at THEN RAISE EXCEPTION 'IDEMPOTENCY_KEY_REUSED' USING ERRCODE='23505'; END IF;
    RETURN jsonb_build_object('channel',q.channel,'sendAt',p->'sendAt','replayed',true);
  END IF;
  IF i.status NOT IN ('PENDING','CONFIGURATION_REQUIRED','BLOCKED') THEN RAISE EXCEPTION 'AI_AUTO_SEND_TOO_LATE' USING ERRCODE='40001'; END IF;
  IF NOT hon.ai_auto_send_on() THEN RAISE EXCEPTION 'AI_AUTO_SEND_OFF' USING ERRCODE='42501'; END IF;
  SELECT l.primary_person_id INTO person FROM hon.crm_leads l WHERE l.id=i.lead_id AND l.organization_id=i.organization_id AND l.school_id=i.school_id;
  reach := hon.ai_draft_reachable(person, p->>'channel');
  IF reach<>'OK' THEN RAISE EXCEPTION 'AI_AUTO_SEND_%', reach USING ERRCODE='22023'; END IF;
  INSERT INTO hon.ai_auto_send_requests(source,source_id,organization_id,school_id,requested_by,channel,send_at)
    VALUES('CHAD_FOLLOW_UP',i.id,i.organization_id,i.school_id,actor,p->>'channel',at);
  RETURN jsonb_build_object('channel',p->>'channel','sendAt',p->'sendAt','replayed',false);
END $$;

-- A3 Chad. Called by the requester's flow right after the draft is recorded (status RESULT_RECORDED, no Action Engine request yet).
-- Returns SENT, NOT_REQUESTED (no auto request), NOT_READY (held or proposed) or the reason nothing was sent; all but SENT use the approval path.
CREATE FUNCTION hon.auto_send_chad_follow_up(p_subject text, p_invocation uuid) RETURNS text LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE actor uuid := hon.require_chad_follow_up_actor(p_subject); i hon.chad_follow_up_invocations%ROWTYPE; q hon.ai_auto_send_requests%ROWTYPE;
  d hon.chad_follow_up_drafts%ROWTYPE; person uuid; reach text; at timestamptz; msg uuid;
BEGIN
  SELECT * INTO i FROM hon.chad_follow_up_invocations WHERE id=p_invocation AND organization_id=hon.current_organization_id() AND school_id=hon.current_school_id() FOR UPDATE;
  IF NOT FOUND OR i.requested_by<>actor THEN RAISE EXCEPTION 'CHAD_FOLLOW_UP_NOT_FOUND' USING ERRCODE='P0002'; END IF;
  SELECT * INTO q FROM hon.ai_auto_send_requests WHERE source='CHAD_FOLLOW_UP' AND source_id=i.id;
  IF NOT FOUND THEN RETURN 'NOT_REQUESTED'; END IF;
  -- Already sent automatically (a retry after SENT): nothing more to do.
  IF EXISTS(SELECT 1 FROM hon.ai_draft_sends s WHERE s.source='CHAD_FOLLOW_UP' AND s.source_id=i.id) THEN RETURN 'SENT'; END IF;
  SELECT * INTO d FROM hon.chad_follow_up_drafts WHERE invocation_id=i.id AND organization_id=i.organization_id AND school_id=i.school_id;
  -- A held result (access lapsed) or one already proposed goes the normal way; nothing is audited.
  IF i.status<>'RESULT_RECORDED' OR i.action_request_id IS NOT NULL OR d.invocation_id IS NULL THEN RETURN 'NOT_READY'; END IF;
  SELECT l.primary_person_id INTO person FROM hon.crm_leads l WHERE l.id=i.lead_id AND l.organization_id=i.organization_id AND l.school_id=i.school_id;
  -- The chosen channel and time become send plan v1 first, so a draft that falls back to approval still goes out once approved.
  -- A retry after a fallback whose proposal failed finds its plan already written.
  IF NOT EXISTS(SELECT 1 FROM hon.ai_draft_send_plans p WHERE p.source='CHAD_FOLLOW_UP' AND p.source_id=i.id) THEN
    INSERT INTO hon.ai_draft_send_plans(source,source_id,version,organization_id,school_id,recipient_person_id,channel,send_at,set_by,idempotency_key)
      VALUES('CHAD_FOLLOW_UP',i.id,1,i.organization_id,i.school_id,person,q.channel,q.send_at,actor,'auto-send:'||i.id::text);
  END IF;
  IF NOT hon.ai_auto_send_on() THEN RETURN hon.ai_auto_send_skipped(actor,'CHAD_FOLLOW_UP',i.id,'OFF'); END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('ai-draft-send-cap:'||person::text,0));
  reach := hon.ai_draft_reachable(person, q.channel);
  IF reach='OK' AND (SELECT count(*) FROM hon.communication_messages m WHERE m.organization_id=i.organization_id AND m.school_id=i.school_id
      AND m.recipient_person_id=person AND m.origin_kind='AI_APPROVED_DRAFT' AND m.created_at>clock_timestamp()-interval '1 day')>=3 THEN reach := 'DAILY_CAP'; END IF;
  IF reach<>'OK' THEN RETURN hon.ai_auto_send_skipped(actor,'CHAD_FOLLOW_UP',i.id,reach); END IF;
  at := greatest(coalesce(q.send_at, clock_timestamp()), clock_timestamp());
  UPDATE hon.chad_follow_up_invocations SET status='APPROVED',updated_at=clock_timestamp() WHERE id=i.id;
  UPDATE hon.work_items SET status='COMPLETED',version=version+1,result=jsonb_build_object('invocationId',i.id,'leadId',i.lead_id,'contentProposalOnly',true,'delivery','NOT_CREATED_OR_SENT') WHERE id=i.work_item_id;
  PERFORM hon.chad_follow_up_event(i.id,'chad.follow_up_draft.approved');
  INSERT INTO hon.communication_messages(organization_id,school_id,recipient_person_id,channel,content,lifecycle,scheduled_at,created_by_principal_id,queued_by_principal_id,
      origin_kind,origin_id,email_subject)
    VALUES(i.organization_id,i.school_id,person,q.channel::hon.communication_message_channel,left(d.content,4000),'QUEUED',at,actor,actor,
      'AI_APPROVED_DRAFT',i.id,CASE WHEN q.channel='EMAIL' THEN left(btrim(d.subject),150) END)
    RETURNING id INTO msg;
  INSERT INTO hon.ai_draft_sends(source,source_id,organization_id,school_id,plan_version,outcome,message_id,channel,scheduled_at,approved_by,approval_method,voice_turn_id)
    VALUES('CHAD_FOLLOW_UP',i.id,i.organization_id,i.school_id,1,'QUEUED',msg,q.channel,at,actor,'AUTOMATIC',NULL);
  INSERT INTO hon.audit_events(organization_id,school_id,actor_principal_id,source,action_code,entity_type,entity_id,next_state,result,request_id,correlation_id)
    VALUES(i.organization_id,i.school_id,actor,'HUMAN_UI','chad.follow_up_draft.send_queued','CHAD_FOLLOW_UP',i.id,
      jsonb_build_object('outcome','QUEUED','messageId',msg,'channel',q.channel,'approvalMethod','AUTOMATIC'),'SUCCEEDED',
      nullif(current_setting('app.hon_request_id',true),'')::uuid,nullif(current_setting('app.hon_request_id',true),'')::uuid);
  RETURN 'SENT';
END $$;

-- A2 Maya. p = {recipient: STUDENT|BILLING_CONTACT, sendAt}. The requester's own draft, before the AI answer is recorded.
CREATE FUNCTION hon.request_maya_auto_send(p_subject text, p_id uuid, p jsonb) RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE actor uuid := hon.maya_check_in_actor(p_subject); i hon.ai_text_proposals%ROWTYPE; q hon.ai_auto_send_requests%ROWTYPE; t hon.maya_check_in_targets%ROWTYPE;
  at timestamptz; person uuid; reach text;
BEGIN
  IF jsonb_typeof(p)<>'object' OR (SELECT array_agg(k ORDER BY k) FROM jsonb_object_keys(p) k) IS DISTINCT FROM ARRAY['recipient','sendAt']
    OR jsonb_typeof(p->'recipient')<>'string' OR (p->>'recipient') NOT IN ('STUDENT','BILLING_CONTACT') THEN RAISE EXCEPTION 'AI_AUTO_SEND_INVALID' USING ERRCODE='22023'; END IF;
  at := hon.ai_auto_send_time(p);
  i := hon.ai_text_row(p_id, actor);
  IF i.kind<>'MAYA_CHECK_IN_DRAFT' THEN RAISE EXCEPTION 'AI_TEXT_PROPOSAL_NOT_FOUND' USING ERRCODE='P0002'; END IF;
  SELECT * INTO q FROM hon.ai_auto_send_requests WHERE source='MAYA_CHECK_IN' AND source_id=i.id;
  IF FOUND THEN
    IF q.recipient<>(p->>'recipient') OR q.send_at IS DISTINCT FROM at THEN RAISE EXCEPTION 'IDEMPOTENCY_KEY_REUSED' USING ERRCODE='23505'; END IF;
    RETURN jsonb_build_object('recipient',q.recipient,'sendAt',p->'sendAt','replayed',true);
  END IF;
  IF i.status NOT IN ('PENDING','CONFIGURATION_REQUIRED','BLOCKED') THEN RAISE EXCEPTION 'AI_AUTO_SEND_TOO_LATE' USING ERRCODE='40001'; END IF;
  IF NOT hon.ai_auto_send_on() THEN RAISE EXCEPTION 'AI_AUTO_SEND_OFF' USING ERRCODE='42501'; END IF;
  SELECT * INTO STRICT t FROM hon.maya_check_in_targets WHERE proposal_id=i.id;
  person := hon.maya_check_in_recipient(t.membership_id, p->>'recipient');
  IF person IS NULL THEN RAISE EXCEPTION 'AI_AUTO_SEND_INVALID' USING ERRCODE='22023'; END IF;
  reach := hon.ai_draft_reachable(person, i.request->>'channel');
  IF reach<>'OK' THEN RAISE EXCEPTION 'AI_AUTO_SEND_%', reach USING ERRCODE='22023'; END IF;
  INSERT INTO hon.ai_auto_send_requests(source,source_id,organization_id,school_id,requested_by,recipient,send_at)
    VALUES('MAYA_CHECK_IN',i.id,i.organization_id,i.school_id,actor,p->>'recipient',at);
  RETURN jsonb_build_object('recipient',p->>'recipient','sendAt',p->'sendAt','replayed',false);
END $$;

-- A3 Maya. Called by the requester's flow right after the answer is recorded. Same outcomes as Chad's. The unedited AI text is
-- queued exactly as an approval would queue it (0649 C4), with method AUTOMATIC.
CREATE FUNCTION hon.auto_send_maya_draft(p_subject text, p_id uuid) RETURNS text LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE actor uuid := hon.maya_check_in_reader(p_subject); i hon.ai_text_proposals%ROWTYPE; q hon.ai_auto_send_requests%ROWTYPE; t hon.maya_check_in_targets%ROWTYPE;
  ch text; person uuid; given text; reach text; at timestamptz; msg uuid;
BEGIN
  i := hon.ai_text_row(p_id, actor);
  IF i.kind<>'MAYA_CHECK_IN_DRAFT' THEN RAISE EXCEPTION 'AI_TEXT_PROPOSAL_NOT_FOUND' USING ERRCODE='P0002'; END IF;
  SELECT * INTO q FROM hon.ai_auto_send_requests WHERE source='MAYA_CHECK_IN' AND source_id=i.id;
  IF NOT FOUND THEN RETURN 'NOT_REQUESTED'; END IF;
  IF EXISTS(SELECT 1 FROM hon.maya_check_in_sends s WHERE s.proposal_id=i.id) THEN RETURN 'SENT'; END IF;
  IF i.status<>'RESULT_RECORDED' OR coalesce(i.result_problems,'[]'::jsonb)<>'[]'::jsonb THEN RETURN hon.ai_auto_send_skipped(actor,'MAYA_CHECK_IN_DRAFT',i.id,'NEEDS_REVIEW'); END IF;
  IF NOT hon.ai_auto_send_on() THEN RETURN hon.ai_auto_send_skipped(actor,'MAYA_CHECK_IN_DRAFT',i.id,'OFF'); END IF;
  ch := i.request->>'channel';
  SELECT * INTO STRICT t FROM hon.maya_check_in_targets WHERE proposal_id=i.id;
  person := hon.maya_check_in_recipient(t.membership_id, q.recipient);
  IF person IS NULL THEN RETURN hon.ai_auto_send_skipped(actor,'MAYA_CHECK_IN_DRAFT',i.id,'NO_ADDRESS'); END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('ai-draft-send-cap:'||person::text,0));
  reach := hon.ai_draft_reachable(person, ch);
  IF reach='OK' AND (SELECT count(*) FROM hon.communication_messages m WHERE m.organization_id=i.organization_id AND m.school_id=i.school_id
      AND m.recipient_person_id=person AND m.origin_kind='AI_APPROVED_DRAFT' AND m.created_at>clock_timestamp()-interval '1 day')>=3 THEN reach := 'DAILY_CAP'; END IF;
  IF reach<>'OK' THEN RETURN hon.ai_auto_send_skipped(actor,'MAYA_CHECK_IN_DRAFT',i.id,reach); END IF;
  at := greatest(coalesce(q.send_at, clock_timestamp()), clock_timestamp());
  SELECT nullif(btrim(pp.given_name),'') INTO given FROM hon.people pp WHERE pp.id=person;
  INSERT INTO hon.communication_messages(organization_id,school_id,recipient_person_id,channel,content,lifecycle,scheduled_at,created_by_principal_id,queued_by_principal_id,
      origin_kind,origin_id,email_subject)
    VALUES(i.organization_id,i.school_id,person,ch::hon.communication_message_channel,left(replace(i.result->>'message','[First name]',coalesce(left(given,60),'there')),4000),
      'QUEUED',at,actor,actor,'AI_APPROVED_DRAFT',i.id,CASE WHEN ch='EMAIL' THEN replace(i.result->>'subject','[First name]',coalesce(left(given,60),'there')) END)
    RETURNING id INTO msg;
  INSERT INTO hon.maya_check_in_sends(proposal_id,organization_id,school_id,recipient,recipient_person_id,message_id,channel,scheduled_at,edited,approved_by,
      approval_method,voice_turn_id,idempotency_key,request_hash)
    VALUES(i.id,i.organization_id,i.school_id,q.recipient,person,msg,ch,at,false,actor,'AUTOMATIC',NULL,'auto-send:'||i.id::text,
      encode(sha256(convert_to('auto-send:'||i.id::text,'UTF8')),'hex'));
  INSERT INTO hon.audit_events(organization_id,school_id,actor_principal_id,source,action_code,entity_type,entity_id,next_state,result,request_id,correlation_id)
    VALUES(i.organization_id,i.school_id,actor,'HUMAN_UI','maya.check_in_draft.send_queued','MAYA_CHECK_IN_DRAFT',i.id,
      jsonb_build_object('messageId',msg,'channel',ch,'recipient',q.recipient,'approvalMethod','AUTOMATIC',
        'scheduledAt',to_char(at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')),'SUCCEEDED',
      nullif(current_setting('app.hon_request_id',true),'')::uuid,nullif(current_setting('app.hon_request_id',true),'')::uuid);
  PERFORM hon.ai_text_close(i.id, actor, 'APPLIED');
  RETURN 'SENT';
END $$;

DO $$ DECLARE f text; r record; BEGIN
  FOREACH f IN ARRAY ARRAY['hon.guard_ai_auto_send_rows()','hon.ai_auto_send_on()','hon.ai_auto_send_actor(text,text[])','hon.ai_auto_send_view(uuid)',
    'hon.ai_auto_send_time(jsonb)','hon.ai_auto_send_skipped(uuid,text,uuid,text)',
    'hon.read_ai_auto_send_switch(text)','hon.set_ai_auto_send_switch(text,jsonb,text)','hon.request_chad_auto_send(text,uuid,jsonb)',
    'hon.auto_send_chad_follow_up(text,uuid)','hon.request_maya_auto_send(text,uuid,jsonb)','hon.auto_send_maya_draft(text,uuid)'] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', f);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_communication_worker','hon_outbox_worker') LOOP
      EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I', f, r.rolname);
    END LOOP;
  END LOOP;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='hon_runtime') THEN
    GRANT EXECUTE ON FUNCTION hon.read_ai_auto_send_switch(text), hon.set_ai_auto_send_switch(text,jsonb,text), hon.request_chad_auto_send(text,uuid,jsonb),
      hon.auto_send_chad_follow_up(text,uuid), hon.request_maya_auto_send(text,uuid,jsonb), hon.auto_send_maya_draft(text,uuid) TO hon_runtime;
  END IF;
END $$;

COMMIT;
