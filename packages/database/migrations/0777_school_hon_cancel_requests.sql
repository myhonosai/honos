BEGIN;

-- 0777 (coordinator-allocated 2026-12-09): the school-side "Cancel or pause HON OS" flow (marketing plan gap 6).
-- Owner decision (David, 2026-12-09 card "Paid pause, $29 a month"): a school that tries to cancel may pause instead for
-- 1 to 3 months at $29 a month, keeping its data and founder price; AI, texting and emails stop until it resumes.
-- v1 records the owner's choice and opens a BILLING support case for HQ (0335 path). Live payments are off and access is
-- not changed here: nothing is charged, refunded, paused or ended by this migration. HQ acts and answers on the case.
-- - Only a direct human holding the system OWNER role at the session school may ask; any support.request holder can read.
-- - One open request (its support case not RESOLVED or CLOSED) per organization; exact idempotent replay through 0335.
-- - The reason is a fixed list (churn reasons HQ can count); the free note stays in the support case history.
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname=current_user AND (rolsuper OR rolbypassrls)
    AND rolname NOT IN ('hon_runtime','anon','authenticated','service_role')) THEN RAISE EXCEPTION 'Trusted migration owner required'; END IF;
  IF to_regprocedure('hon.submit_school_support_request(text,jsonb,text,uuid,uuid)') IS NULL OR to_regclass('hon.school_support_requests') IS NULL
    THEN RAISE EXCEPTION '0777 requires 0335'; END IF;
END $$;

CREATE TABLE hon.school_hon_cancel_requests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL, school_id uuid NOT NULL,
  support_request_id uuid NOT NULL UNIQUE REFERENCES hon.school_support_requests(id),
  kind text NOT NULL CHECK (kind IN ('PAUSE','CANCEL','TALK')),
  reason text NOT NULL CHECK (reason IN ('TOO_EXPENSIVE','NOT_USING','MISSING_FEATURE','SWITCHING','CLOSING','SEASONAL','OTHER')),
  pause_months integer CHECK (pause_months BETWEEN 1 AND 3),
  pause_monthly_usd numeric(8,2) CHECK (pause_monthly_usd > 0),
  requested_by_principal_id uuid NOT NULL REFERENCES hon.principals(id),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  FOREIGN KEY (school_id,organization_id) REFERENCES hon.schools(id,organization_id),
  CHECK ((kind = 'PAUSE') = (pause_months IS NOT NULL)),
  CHECK ((kind = 'PAUSE') = (pause_monthly_usd IS NOT NULL))
);
CREATE INDEX school_hon_cancel_requests_org_idx ON hon.school_hon_cancel_requests (organization_id, created_at DESC, id DESC);
ALTER TABLE hon.school_hon_cancel_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE hon.school_hon_cancel_requests FORCE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE hon.school_hon_cancel_requests FROM PUBLIC;
-- A request never changes: HQ's answer and the outcome live on the support case.
CREATE TRIGGER immutable BEFORE UPDATE OR DELETE ON hon.school_hon_cancel_requests FOR EACH ROW EXECUTE FUNCTION hon.guard_school_support();
CREATE TRIGGER no_truncate BEFORE TRUNCATE ON hon.school_hon_cancel_requests FOR EACH STATEMENT EXECUTE FUNCTION hon.guard_school_support();

-- True when this principal holds the live system OWNER role at this school.
CREATE FUNCTION hon.school_hon_cancel_owner(p_actor uuid, p_org uuid, p_school uuid) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,hon AS $$
  SELECT EXISTS(SELECT 1 FROM hon.principal_role_grants g JOIN hon.roles r ON r.id=g.role_id AND r.organization_id=g.organization_id
    WHERE g.principal_id=p_actor AND g.organization_id=p_org AND g.school_id=p_school AND g.revoked_at IS NULL
      AND g.effective_from<=clock_timestamp() AND (g.effective_until IS NULL OR g.effective_until>clock_timestamp())
      AND r.code='OWNER' AND r.is_system_role AND (r.management_school_id IS NULL OR r.management_school_id=p_school))
$$;

CREATE FUNCTION hon.school_hon_cancel_json(x hon.school_hon_cancel_requests) RETURNS jsonb
LANGUAGE sql STABLE SET search_path=pg_catalog,hon AS $$
  SELECT jsonb_build_object('cancelRequestId',x.id,'supportRequestId',x.support_request_id,'kind',x.kind,'reason',x.reason,
    'pauseMonths',x.pause_months,'pauseMonthlyUsd',x.pause_monthly_usd,'status',c.status,'createdAt',hon.saas_ts(x.created_at))
  FROM hon.school_support_requests s JOIN hon.hq_support_cases c ON c.id=s.case_id WHERE s.id=x.support_request_id
$$;

-- {canRequest, open, requests[≤10]} for the session organization. Readable by any support.request holder (no entitlement
-- needed, like 0335): a school whose access lapsed can still see and ask. Only the school OWNER sees the requests: staff
-- who hold support.request never learn that the owner asked to cancel or pause.
CREATE FUNCTION hon.read_school_hon_cancel(p_subject text) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE org uuid:=hon.current_organization_id(); school uuid:=hon.current_school_id(); actor uuid; list jsonb; open_one jsonb;
  owner boolean;
BEGIN
  actor:=hon.require_support_request_actor(p_subject);
  owner:=hon.school_hon_cancel_owner(actor,org,school);
  IF NOT owner THEN
    RETURN jsonb_build_object('canRequest',false,'open',NULL,'requests','[]'::jsonb,'pauseMonthlyUsd',29,'asOf',hon.saas_ts(clock_timestamp()));
  END IF;
  SELECT coalesce(jsonb_agg(j ORDER BY at DESC, id DESC),'[]'::jsonb) INTO list FROM (
    SELECT hon.school_hon_cancel_json(x) j, x.created_at at, x.id FROM hon.school_hon_cancel_requests x
    WHERE x.organization_id=org ORDER BY x.created_at DESC, x.id DESC LIMIT 10) q;
  SELECT j INTO open_one FROM jsonb_array_elements(list) j WHERE j->>'status' NOT IN ('RESOLVED','CLOSED') LIMIT 1;
  RETURN jsonb_build_object('canRequest',true,'open',open_one,'requests',list,
    'pauseMonthlyUsd',29,'asOf',hon.saas_ts(clock_timestamp()));
END $$;

-- REQUEST {kind, reason, note|null, pauseMonths|null}. Opens a BILLING support case worded for HQ, records the choice.
CREATE FUNCTION hon.request_school_hon_cancel(p_subject text, p_input jsonb, p_key text, p_request uuid, p_correlation uuid) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE org uuid:=hon.current_organization_id(); school uuid:=hon.current_school_id(); actor uuid; v_kind text; v_reason text; v_note text;
  v_months integer; v_title text; v_message text; inner_key text; support jsonb; x hon.school_hon_cancel_requests%ROWTYPE; replay boolean;
BEGIN
  IF p_input IS NULL OR jsonb_typeof(p_input)<>'object' OR (SELECT array_agg(k ORDER BY k) FROM jsonb_object_keys(p_input) k)
      IS DISTINCT FROM ARRAY['kind','note','pauseMonths','reason']
    OR jsonb_typeof(p_input->'kind') IS DISTINCT FROM 'string' OR (p_input->>'kind') NOT IN ('PAUSE','CANCEL','TALK')
    OR jsonb_typeof(p_input->'reason') IS DISTINCT FROM 'string'
    OR (p_input->>'reason') NOT IN ('TOO_EXPENSIVE','NOT_USING','MISSING_FEATURE','SWITCHING','CLOSING','SEASONAL','OTHER')
    OR jsonb_typeof(p_input->'note') NOT IN ('string','null')
    OR ((p_input->>'kind')='PAUSE') <> (jsonb_typeof(p_input->'pauseMonths')='number')
    OR (jsonb_typeof(p_input->'pauseMonths') NOT IN ('number','null'))
    OR (jsonb_typeof(p_input->'pauseMonths')='number' AND (p_input->>'pauseMonths') NOT IN ('1','2','3'))
    OR p_key IS NULL OR length(p_key) NOT BETWEEN 1 AND 180 THEN
    RAISE EXCEPTION 'SUPPORT_INVALID' USING ERRCODE='22023'; END IF;
  v_kind:=p_input->>'kind'; v_reason:=p_input->>'reason'; v_months:=(p_input->>'pauseMonths')::integer;
  v_note:=CASE WHEN jsonb_typeof(p_input->'note')='string' THEN hon.support_request_text(p_input->'note',1,500) END;
  actor:=hon.require_support_request_actor(p_subject);
  IF NOT hon.school_hon_cancel_owner(actor,org,school) THEN RAISE EXCEPTION 'SUPPORT_FORBIDDEN' USING ERRCODE='42501'; END IF;
  v_title:=CASE v_kind WHEN 'PAUSE' THEN format('Pause HON OS for %s month%s ($29/month)', v_months, CASE WHEN v_months=1 THEN '' ELSE 's' END)
    WHEN 'CANCEL' THEN 'Cancel HON OS at the end of the paid period' ELSE 'Thinking about cancelling: please talk to us first' END;
  v_message:=concat_ws(E'\n',
    'Request from the Cancel or pause screen (owner).',
    'Reason: '||CASE v_reason WHEN 'TOO_EXPENSIVE' THEN 'Too expensive' WHEN 'NOT_USING' THEN 'Not using it enough' WHEN 'MISSING_FEATURE' THEN 'Missing a feature'
      WHEN 'SWITCHING' THEN 'Switching to another software' WHEN 'CLOSING' THEN 'Closing or selling the school' WHEN 'SEASONAL' THEN 'Seasonal slow-down' ELSE 'Something else' END,
    CASE v_kind WHEN 'PAUSE' THEN format('Asked: pause for %s month(s) at $29/month. Keep data and founder price; AI, texting and emails off until resume.', v_months)
      WHEN 'CANCEL' THEN 'Asked: cancel at the end of the paid period (founder price is not kept).' ELSE 'Asked: a call or message from HON before deciding. Nothing changes yet.' END,
    CASE WHEN v_note IS NOT NULL THEN 'Their note: '||v_note END);
  -- The 0335 command is keyed on its own namespace: replay of this request replays that support request exactly, and a
  -- reused key with other content is refused there (IDEMPOTENCY_KEY_REUSED).
  inner_key:='hon-cancel:'||p_key;
  replay:=EXISTS(SELECT 1 FROM hon.school_support_commands WHERE organization_id=org AND school_id=school AND principal_id=actor AND idempotency_key=inner_key);
  IF NOT replay THEN
    -- One open request per organization, decided under the organization's lock.
    PERFORM pg_advisory_xact_lock(hashtextextended('school-hon-cancel:'||org::text,0));
    -- A retry of a request that committed while this one waited for the lock is a replay, not a second open request.
    replay:=EXISTS(SELECT 1 FROM hon.school_support_commands WHERE organization_id=org AND school_id=school AND principal_id=actor AND idempotency_key=inner_key);
    IF NOT replay AND EXISTS(SELECT 1 FROM hon.school_hon_cancel_requests q JOIN hon.school_support_requests s ON s.id=q.support_request_id
        JOIN hon.hq_support_cases c ON c.id=s.case_id WHERE q.organization_id=org AND c.status NOT IN ('RESOLVED','CLOSED')) THEN
      RAISE EXCEPTION 'HON_CANCEL_ALREADY_OPEN' USING ERRCODE='23514'; END IF;
  END IF;
  support:=hon.submit_school_support_request(p_subject,jsonb_build_object('topic','BILLING','subject',v_title,'message',v_message,'pageHint','/staff/account-status'),
    inner_key,p_request,p_correlation);
  IF (support->>'replayed')::boolean THEN
    SELECT * INTO x FROM hon.school_hon_cancel_requests WHERE support_request_id=(support#>>'{record,requestId}')::uuid;
    IF x.id IS NULL THEN RAISE EXCEPTION 'SUPPORT_BUSY' USING ERRCODE='55P03'; END IF;
    RETURN jsonb_build_object('record',hon.school_hon_cancel_json(x),'replayed',true);
  END IF;
  INSERT INTO hon.school_hon_cancel_requests(organization_id,school_id,support_request_id,kind,reason,pause_months,pause_monthly_usd,requested_by_principal_id)
    VALUES(org,school,(support#>>'{record,requestId}')::uuid,v_kind,v_reason,v_months,CASE WHEN v_kind='PAUSE' THEN 29 END,actor) RETURNING * INTO x;
  INSERT INTO hon.audit_events(organization_id,school_id,actor_principal_id,source,action_code,entity_type,entity_id,next_state,result,request_id,correlation_id)
    VALUES(org,school,actor,'HUMAN_UI','hon.cancel.requested','SCHOOL_HON_CANCEL_REQUEST',x.id,
      jsonb_build_object('kind',v_kind,'reason',v_reason,'pauseMonths',v_months,'internalOnly',true),'SUCCEEDED',p_request,p_correlation);
  RETURN jsonb_build_object('record',hon.school_hon_cancel_json(x),'replayed',false);
END $$;

DO $$ DECLARE f text; r text; BEGIN
  FOREACH f IN ARRAY ARRAY['school_hon_cancel_owner(uuid,uuid,uuid)','school_hon_cancel_json(hon.school_hon_cancel_requests)',
      'read_school_hon_cancel(text)','request_school_hon_cancel(text,jsonb,text,uuid,uuid)'] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION hon.%s FROM PUBLIC', f);
    FOREACH r IN ARRAY ARRAY['anon','authenticated','service_role','hon_runtime'] LOOP
      IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname=r) THEN EXECUTE format('REVOKE ALL ON FUNCTION hon.%s FROM %I', f, r); END IF;
    END LOOP;
  END LOOP;
  FOREACH r IN ARRAY ARRAY['anon','authenticated','service_role','hon_runtime'] LOOP
    IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname=r) THEN EXECUTE format('REVOKE ALL ON TABLE hon.school_hon_cancel_requests FROM %I', r); END IF;
  END LOOP;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='hon_runtime') THEN
    GRANT EXECUTE ON FUNCTION hon.read_school_hon_cancel(text), hon.request_school_hon_cancel(text,jsonb,text,uuid,uuid) TO hon_runtime;
  END IF;
END $$;

COMMIT;
