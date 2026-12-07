BEGIN;

-- 0764 Google Ads lead forms into the CRM (website "soon" item; David 2026-12-06: everything marked soon on myhonos.com gets
-- built). Spec /mnt/project-files/website-soon/GOOGLE_LEAD_FORMS_SPEC.md.
-- - A school connects Google lead forms itself (marketing.social.manage): it picks the pipeline stage new leads land in and
--   gets a webhook address /v1/google-lead-webhooks/<hook id> plus a key it pastes into its Google Ads lead form. The API makes
--   the key (32 random bytes) and shows it once; only its SHA-256 is stored here. A new key replaces the old one at once.
-- - Google posts each lead to that address with the key in the body. hon.record_google_lead (communication worker only, the
--   0250 Meta rails) checks the key by hash, then: one receipt per hook and Google lead id (redelivery = REPLAYED), at most
--   300 leads an hour per hook, school / organization / entitlement / stage checks, INVALID_CONTACT without a name plus email
--   or phone, TEST for Google's "send test data" (no lead), otherwise person + CRM lead with source GOOGLE_ADS, ad ids only
--   (form, campaign, ad group, creative, click id) as source facts, an audit row as the fixed Google lead intake principal and
--   crm.lead.created on the outbox, so new-lead automations run. No answer text beyond name, email and phone is stored.
-- - A wrong key or an unknown hook stores nothing. A turned-off hook stores nothing and is answered so Google stops retrying.
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname=current_user AND (rolsuper OR rolbypassrls)
    AND rolname NOT IN ('hon_runtime','anon','authenticated','service_role')) THEN RAISE EXCEPTION 'Trusted migration owner required'; END IF;
  IF to_regprocedure('hon.require_school_social_actor(text,text)') IS NULL OR to_regprocedure('hon.school_social_command_begin(uuid,uuid,uuid,text,text,text)') IS NULL
    OR to_regprocedure('hon.record_zernio_lead(text,text,text,text,jsonb,jsonb)') IS NULL OR to_regclass('hon.google_lead_hooks') IS NOT NULL THEN
    RAISE EXCEPTION '0764 requires 0250, 0348 and 0739 and must apply once'; END IF;
END $$;

INSERT INTO hon.principals (id, principal_type, user_id, display_name, is_active)
VALUES ('00000000-0000-4000-8000-00000000c764', 'SYSTEM_SERVICE', NULL, 'Google lead form intake', true);

ALTER TABLE hon.school_social_commands DROP CONSTRAINT school_social_commands_operation_check;
ALTER TABLE hon.school_social_commands ADD CONSTRAINT school_social_commands_operation_check
  CHECK (operation IN ('CHANGE','POST_CREATE','POST_EDIT','POST_APPROVE','POST_CANCEL','POST_RESOLVE',
    'INBOX_REPLY','INBOX_CHANGE','INBOX_RESOLVE','INBOX_COMMENT','AD_BUDGET','AD_CREATE','AD_CANCEL','AD_START','AD_RESOLVE','AD_GOOGLE_CREATE',
    'REVIEW_REPLY','REVIEW_RESOLVE','REVIEW_REQUEST_SETTINGS','REVIEW_REQUEST_SEND','REVIEW_REQUEST_SKIP','GOOGLE_LEADS_SET'));

-- One webhook per school. The id is the public part of the address; the key is never stored, only its SHA-256.
CREATE TABLE hon.google_lead_hooks (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL,
  school_id uuid NOT NULL,
  key_sha256 text NOT NULL CHECK (key_sha256 ~ '^[0-9a-f]{64}$'),
  pipeline_id uuid NOT NULL,
  pipeline_stage_id uuid NOT NULL,
  status text NOT NULL CHECK (status IN ('ACTIVE','DISABLED')),
  version integer NOT NULL DEFAULT 1 CHECK (version>=1),
  created_by_principal_id uuid NOT NULL REFERENCES hon.principals(id) ON DELETE RESTRICT,
  updated_by_principal_id uuid NOT NULL REFERENCES hon.principals(id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  key_set_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE (organization_id,school_id),
  UNIQUE (id,organization_id,school_id),
  FOREIGN KEY (school_id,organization_id) REFERENCES hon.schools(id,organization_id) ON DELETE RESTRICT,
  FOREIGN KEY (pipeline_id,organization_id,school_id) REFERENCES hon.crm_pipelines(id,organization_id,school_id) ON DELETE RESTRICT,
  FOREIGN KEY (pipeline_stage_id,organization_id,school_id) REFERENCES hon.crm_pipeline_stages(id,organization_id,school_id) ON DELETE RESTRICT
);
ALTER TABLE hon.google_lead_hooks ENABLE ROW LEVEL SECURITY;
ALTER TABLE hon.google_lead_hooks FORCE ROW LEVEL SECURITY;

-- One row per lead Google delivered to an active hook with the right key.
CREATE TABLE hon.google_lead_receipts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL,
  school_id uuid NOT NULL,
  hook_id uuid NOT NULL,
  google_lead_id text NOT NULL CHECK (google_lead_id ~ '^[0-9A-Za-z_:.-]{1,128}$'),
  form_id text CHECK (form_id IS NULL OR form_id ~ '^[0-9A-Za-z_-]{1,64}$'),
  campaign_id text CHECK (campaign_id IS NULL OR campaign_id ~ '^[0-9A-Za-z_-]{1,64}$'),
  outcome text NOT NULL CHECK (outcome IN ('CREATED','INVALID_CONTACT','SCHOOL_INACTIVE','TEST')),
  lead_id uuid,
  received_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE (hook_id,google_lead_id),
  CHECK ((outcome='CREATED')=(lead_id IS NOT NULL)),
  FOREIGN KEY (hook_id,organization_id,school_id) REFERENCES hon.google_lead_hooks(id,organization_id,school_id) ON DELETE RESTRICT,
  FOREIGN KEY (lead_id) REFERENCES hon.crm_leads(id) ON DELETE RESTRICT
);
CREATE INDEX google_lead_receipts_hook_time_idx ON hon.google_lead_receipts (hook_id,received_at DESC);
ALTER TABLE hon.google_lead_receipts ENABLE ROW LEVEL SECURITY;
ALTER TABLE hon.google_lead_receipts FORCE ROW LEVEL SECURITY;

-- Receipts never change; hooks are never deleted and keep their school, address and creation facts.
CREATE FUNCTION hon.guard_google_leads() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
BEGIN
  IF TG_OP='TRUNCATE' OR TG_OP='DELETE' OR TG_TABLE_NAME='google_lead_receipts' THEN RAISE EXCEPTION 'GOOGLE_LEADS_IMMUTABLE' USING ERRCODE='55000'; END IF;
  IF NEW.version<>OLD.version+1 OR (NEW.id,NEW.organization_id,NEW.school_id,NEW.created_by_principal_id,NEW.created_at)
    IS DISTINCT FROM (OLD.id,OLD.organization_id,OLD.school_id,OLD.created_by_principal_id,OLD.created_at) THEN
    RAISE EXCEPTION 'GOOGLE_LEADS_IMMUTABLE' USING ERRCODE='55000'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER guarded BEFORE UPDATE OR DELETE ON hon.google_lead_hooks FOR EACH ROW EXECUTE FUNCTION hon.guard_google_leads();
CREATE TRIGGER guarded BEFORE UPDATE OR DELETE ON hon.google_lead_receipts FOR EACH ROW EXECUTE FUNCTION hon.guard_google_leads();
CREATE TRIGGER no_truncate BEFORE TRUNCATE ON hon.google_lead_hooks FOR EACH STATEMENT EXECUTE FUNCTION hon.guard_google_leads();
CREATE TRIGGER no_truncate BEFORE TRUNCATE ON hon.google_lead_receipts FOR EACH STATEMENT EXECUTE FUNCTION hon.guard_google_leads();

-- What the school sees: never the key hash.
CREATE FUNCTION hon.google_lead_hook_json(h hon.google_lead_hooks) RETURNS jsonb
LANGUAGE sql STABLE SET search_path=pg_catalog,hon AS $$
  SELECT CASE WHEN h.id IS NULL THEN NULL ELSE jsonb_build_object('hookId',h.id,'pipelineId',h.pipeline_id,'pipelineStageId',h.pipeline_stage_id,
    'status',h.status,'version',h.version,'keySetAt',hon.saas_ts(h.key_set_at),'updatedAt',hon.saas_ts(h.updated_at),
    'leads30Days',(SELECT count(*) FROM hon.google_lead_receipts r WHERE r.hook_id=h.id AND r.outcome='CREATED' AND r.received_at>clock_timestamp()-interval '30 days'),
    'skipped30Days',(SELECT count(*) FROM hon.google_lead_receipts r WHERE r.hook_id=h.id AND r.outcome IN ('INVALID_CONTACT','SCHOOL_INACTIVE') AND r.received_at>clock_timestamp()-interval '30 days'),
    'lastLeadAt',hon.saas_ts((SELECT max(r.received_at) FROM hon.google_lead_receipts r WHERE r.hook_id=h.id AND r.outcome='CREATED')),
    'lastTestAt',hon.saas_ts((SELECT max(r.received_at) FROM hon.google_lead_receipts r WHERE r.hook_id=h.id AND r.outcome='TEST'))) END
$$;

-- READ (marketing.social.read): the school's Google lead form webhook, or null when it has none.
CREATE FUNCTION hon.read_school_google_lead_hook(p_subject text) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE org uuid:=hon.current_organization_id(); school uuid:=hon.current_school_id(); h hon.google_lead_hooks%ROWTYPE; actor uuid;
BEGIN
  actor:=hon.require_school_social_actor(p_subject,'marketing.social.read');
  SELECT * INTO h FROM hon.google_lead_hooks WHERE organization_id=org AND school_id=school;
  RETURN jsonb_build_object('hook',hon.google_lead_hook_json(h));
END $$;

-- SET (marketing.social.manage). Input {expectedVersion: null|n, pipelineStageId, status: ACTIVE|DISABLED, keySha256: null|hex}.
-- The first set makes the hook and needs a key hash; a later one may carry a new key hash (the old key stops at once).
CREATE FUNCTION hon.set_school_google_lead_hook(p_subject text,p_input jsonb,p_key text,p_request uuid,p_correlation uuid) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE org uuid:=hon.current_organization_id(); school uuid:=hon.current_school_id(); actor uuid; prior jsonb; h hon.google_lead_hooks%ROWTYPE;
  st hon.crm_pipeline_stages%ROWTYPE; result jsonb; v_hash text;
BEGIN
  IF p_input IS NULL OR jsonb_typeof(p_input)<>'object'
    OR (SELECT array_agg(k ORDER BY k) FROM jsonb_object_keys(p_input) k) IS DISTINCT FROM ARRAY['expectedVersion','keySha256','pipelineStageId','status']
    OR NOT (p_input->'expectedVersion'='null'::jsonb OR (jsonb_typeof(p_input->'expectedVersion')='number' AND (p_input->>'expectedVersion') ~ '^[1-9][0-9]{0,8}$'))
    OR NOT (p_input->'keySha256'='null'::jsonb OR (jsonb_typeof(p_input->'keySha256')='string' AND (p_input->>'keySha256') ~ '^[0-9a-f]{64}$'))
    OR jsonb_typeof(p_input->'pipelineStageId') IS DISTINCT FROM 'string' OR (p_input->>'pipelineStageId') !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
    OR jsonb_typeof(p_input->'status') IS DISTINCT FROM 'string' OR (p_input->>'status') NOT IN ('ACTIVE','DISABLED') THEN
    RAISE EXCEPTION 'GOOGLE_LEADS_INVALID' USING ERRCODE='22023'; END IF;
  PERFORM hon.school_social_check_call(p_request,p_correlation);
  actor:=hon.require_school_social_actor(p_subject,'marketing.social.manage');
  -- The key hash is not part of the fingerprint: a retried request carries a fresh key from the API, and its replay answers
  -- without any key (the person makes a new one if the first answer was lost).
  prior:=hon.school_social_command_begin(org,school,actor,p_key,'GOOGLE_LEADS_SET',
    encode(sha256(convert_to('marketing.google_leads.set:'||((p_input-'keySha256')||jsonb_build_object('newKey',p_input->'keySha256'<>'null'::jsonb))::text,'UTF8')),'hex'));
  IF prior IS NOT NULL THEN RETURN jsonb_build_object('record',prior,'replayed',true); END IF;
  v_hash:=nullif(p_input->>'keySha256','');
  SELECT * INTO st FROM hon.crm_pipeline_stages x WHERE x.id=(p_input->>'pipelineStageId')::uuid AND x.organization_id=org AND x.school_id=school
    AND x.terminal_status IS NULL FOR SHARE;
  IF st.id IS NULL THEN RAISE EXCEPTION 'GOOGLE_LEADS_STAGE_NOT_FOUND' USING ERRCODE='P0002'; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('hon.google_lead_hook:'||school::text,0));
  SELECT * INTO h FROM hon.google_lead_hooks WHERE organization_id=org AND school_id=school FOR UPDATE;
  IF h.id IS NULL THEN
    IF p_input->'expectedVersion'<>'null'::jsonb THEN RAISE EXCEPTION 'GOOGLE_LEADS_VERSION_CONFLICT' USING ERRCODE='40001'; END IF;
    IF v_hash IS NULL THEN RAISE EXCEPTION 'GOOGLE_LEADS_INVALID' USING ERRCODE='22023'; END IF;
    INSERT INTO hon.google_lead_hooks(organization_id,school_id,key_sha256,pipeline_id,pipeline_stage_id,status,created_by_principal_id,updated_by_principal_id)
      VALUES(org,school,v_hash,st.pipeline_id,st.id,p_input->>'status',actor,actor) RETURNING * INTO h;
  ELSE
    IF p_input->'expectedVersion'='null'::jsonb OR h.version<>(p_input->>'expectedVersion')::integer THEN
      RAISE EXCEPTION 'GOOGLE_LEADS_VERSION_CONFLICT' USING ERRCODE='40001'; END IF;
    UPDATE hon.google_lead_hooks SET key_sha256=coalesce(v_hash,key_sha256),pipeline_id=st.pipeline_id,pipeline_stage_id=st.id,status=p_input->>'status',
      version=version+1,updated_by_principal_id=actor,updated_at=clock_timestamp(),key_set_at=CASE WHEN v_hash IS NULL THEN key_set_at ELSE clock_timestamp() END
      WHERE id=h.id RETURNING * INTO h;
  END IF;
  PERFORM hon.school_social_evidence(org,school,actor,'marketing.google_leads.set','GOOGLE_LEAD_HOOK',h.id,h.version,
    jsonb_build_object('status',h.status,'pipelineStageId',h.pipeline_stage_id,'newKey',v_hash IS NOT NULL),p_request,p_correlation);
  result:=jsonb_build_object('hook',hon.google_lead_hook_json(h));
  PERFORM hon.school_social_command_finish(org,school,actor,p_key,result);
  IF hon.require_school_social_actor(p_subject,'marketing.social.manage') IS DISTINCT FROM actor THEN RAISE EXCEPTION 'SOCIAL_FORBIDDEN' USING ERRCODE='42501'; END IF;
  RETURN jsonb_build_object('record',result,'replayed',false);
END $$;

-- INTAKE (communication worker only). p_lead is what the API read from Google's body:
-- {leadId, formId, campaignId, adgroupId, creativeId, gclid, isTest, fullName, firstName, lastName, email, phone}; ids are
-- strings or null. Outcomes: NOT_FOUND (unknown hook or wrong key: nothing stored), DISABLED (nothing stored), REPLAYED,
-- RATE_LIMITED (more than 300 an hour: nothing stored, Google retries), SCHOOL_INACTIVE, INVALID_CONTACT, TEST, CREATED.
CREATE FUNCTION hon.record_google_lead(p_hook uuid,p_key_sha256 text,p_lead jsonb) RETURNS TABLE(outcome text,lead_id uuid)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
#variable_conflict use_column
DECLARE h hon.google_lead_hooks%ROWTYPE; r hon.google_lead_receipts%ROWTYPE; v_ok boolean; v_given text; v_family text; v_full text; v_email text;
  v_phone text; v_person uuid; v_lead uuid:=gen_random_uuid(); v_req uuid:=gen_random_uuid(); v_facts jsonb; v_ids jsonb; k text; l hon.crm_leads%ROWTYPE;
BEGIN
  IF p_hook IS NULL OR p_key_sha256 IS NULL OR p_key_sha256 !~ '^[0-9a-f]{64}$' OR jsonb_typeof(p_lead) IS DISTINCT FROM 'object' OR octet_length(p_lead::text)>8192
    OR (SELECT array_agg(x ORDER BY x) FROM jsonb_object_keys(p_lead) x) IS DISTINCT FROM
      ARRAY['adgroupId','campaignId','creativeId','email','firstName','formId','fullName','gclid','isTest','lastName','leadId','phone']
    OR jsonb_typeof(p_lead->'leadId') IS DISTINCT FROM 'string' OR (p_lead->>'leadId') !~ '^[0-9A-Za-z_:.-]{1,128}$'
    OR jsonb_typeof(p_lead->'isTest') IS DISTINCT FROM 'boolean' THEN
    RAISE EXCEPTION 'GOOGLE_LEADS_INVALID' USING ERRCODE='22023'; END IF;
  FOREACH k IN ARRAY ARRAY['formId','campaignId','adgroupId','creativeId'] LOOP
    IF NOT (p_lead->k='null'::jsonb OR (jsonb_typeof(p_lead->k)='string' AND (p_lead->>k) ~ '^[0-9A-Za-z_-]{1,64}$')) THEN
      RAISE EXCEPTION 'GOOGLE_LEADS_INVALID' USING ERRCODE='22023'; END IF;
  END LOOP;
  IF NOT (p_lead->'gclid'='null'::jsonb OR (jsonb_typeof(p_lead->'gclid')='string' AND (p_lead->>'gclid') ~ '^[0-9A-Za-z_-]{1,200}$')) THEN
    RAISE EXCEPTION 'GOOGLE_LEADS_INVALID' USING ERRCODE='22023'; END IF;
  FOREACH k IN ARRAY ARRAY['fullName','firstName','lastName','email','phone'] LOOP
    IF NOT (p_lead->k='null'::jsonb OR (jsonb_typeof(p_lead->k)='string' AND length(p_lead->>k)<=320)) THEN
      RAISE EXCEPTION 'GOOGLE_LEADS_INVALID' USING ERRCODE='22023'; END IF;
  END LOOP;
  SELECT * INTO h FROM hon.google_lead_hooks x WHERE x.id=p_hook;
  -- The hashes are compared whole; a wrong key and an unknown hook look the same to the caller.
  IF h.id IS NULL OR h.key_sha256<>p_key_sha256 THEN outcome:='NOT_FOUND'; lead_id:=NULL; RETURN NEXT; RETURN; END IF;
  IF h.status<>'ACTIVE' THEN outcome:='DISABLED'; lead_id:=NULL; RETURN NEXT; RETURN; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('hon.google_lead:'||h.id::text||':'||(p_lead->>'leadId'),0));
  SELECT * INTO r FROM hon.google_lead_receipts x WHERE x.hook_id=h.id AND x.google_lead_id=p_lead->>'leadId';
  IF r.id IS NOT NULL THEN outcome:='REPLAYED'; lead_id:=r.lead_id; RETURN NEXT; RETURN; END IF;
  -- Same lock order as the other intake paths: organization -> school -> hook.
  PERFORM 1 FROM hon.organizations o WHERE o.id=h.organization_id AND o.status='ACTIVE' FOR SHARE;
  v_ok:=FOUND;
  IF v_ok THEN
    PERFORM 1 FROM hon.schools s WHERE s.id=h.school_id AND s.organization_id=h.organization_id AND s.status='ACTIVE' FOR SHARE;
    v_ok:=FOUND;
  END IF;
  SELECT * INTO h FROM hon.google_lead_hooks x WHERE x.id=h.id FOR SHARE;
  IF h.status<>'ACTIVE' OR h.key_sha256<>p_key_sha256 THEN outcome:='DISABLED'; lead_id:=NULL; RETURN NEXT; RETURN; END IF;
  IF v_ok THEN
    PERFORM 1 FROM hon.organization_entitlements e WHERE e.organization_id=h.organization_id AND e.tier IN ('ESSENTIAL','CORE','COMPLETE')
      AND e.status='ACTIVE' AND e.effective_from<=clock_timestamp() AND (e.effective_until IS NULL OR e.effective_until>clock_timestamp()) FOR SHARE;
    v_ok:=FOUND;
  END IF;
  IF v_ok THEN
    PERFORM 1 FROM hon.crm_pipeline_stages st WHERE st.id=h.pipeline_stage_id AND st.pipeline_id=h.pipeline_id
      AND st.organization_id=h.organization_id AND st.school_id=h.school_id AND st.terminal_status IS NULL FOR SHARE;
    v_ok:=FOUND;
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('hon.google_lead_rate:'||h.id::text,0));
  IF (SELECT count(*) FROM hon.google_lead_receipts x WHERE x.hook_id=h.id AND x.received_at>clock_timestamp()-interval '1 hour')>=300 THEN
    outcome:='RATE_LIMITED'; lead_id:=NULL; RETURN NEXT; RETURN; END IF;
  IF (p_lead->'isTest')::boolean OR NOT v_ok THEN
    outcome:=CASE WHEN (p_lead->'isTest')::boolean THEN 'TEST' ELSE 'SCHOOL_INACTIVE' END;
    INSERT INTO hon.google_lead_receipts(organization_id,school_id,hook_id,google_lead_id,form_id,campaign_id,outcome)
      VALUES(h.organization_id,h.school_id,h.id,p_lead->>'leadId',p_lead->>'formId',p_lead->>'campaignId',outcome);
    lead_id:=NULL; RETURN NEXT; RETURN;
  END IF;

  -- Name, email and phone only; trimmed, control characters removed and bounded like the CRM form.
  v_full:=left(btrim(regexp_replace(coalesce(p_lead->>'fullName',''),'[[:cntrl:]]',' ','g')),120);
  v_given:=left(btrim(regexp_replace(coalesce(p_lead->>'firstName',''),'[[:cntrl:]]',' ','g')),80);
  v_family:=left(btrim(regexp_replace(coalesce(p_lead->>'lastName',''),'[[:cntrl:]]',' ','g')),80);
  IF v_given='' AND v_full<>'' THEN
    v_given:=left(split_part(regexp_replace(v_full,'\s+',' ','g'),' ',1),80);
    v_family:=left(btrim(substr(regexp_replace(v_full,'\s+',' ','g'),length(split_part(regexp_replace(v_full,'\s+',' ','g'),' ',1))+1)),80);
  END IF;
  v_email:=lower(btrim(coalesce(p_lead->>'email','')));
  IF v_email !~ '^[^@\s]{1,64}@[^@\s]{1,190}\.[^@\s]{2,63}$' THEN v_email:=NULL; END IF;
  v_phone:=regexp_replace(coalesce(p_lead->>'phone',''),'[\s().-]','','g');
  IF v_phone ~ '^[2-9][0-9]{9}$' THEN v_phone:='+1'||v_phone; END IF;
  IF v_phone !~ '^\+[1-9][0-9]{7,14}$' THEN v_phone:=NULL; END IF;
  IF v_given='' OR (v_email IS NULL AND v_phone IS NULL) THEN
    INSERT INTO hon.google_lead_receipts(organization_id,school_id,hook_id,google_lead_id,form_id,campaign_id,outcome)
      VALUES(h.organization_id,h.school_id,h.id,p_lead->>'leadId',p_lead->>'formId',p_lead->>'campaignId','INVALID_CONTACT');
    outcome:='INVALID_CONTACT'; lead_id:=NULL; RETURN NEXT; RETURN;
  END IF;

  -- The intake principal must still be the active, grant-free system service (the 0075 public-form rule).
  PERFORM 1 FROM hon.principals x WHERE x.id='00000000-0000-4000-8000-00000000c764' AND x.principal_type='SYSTEM_SERVICE'
    AND x.user_id IS NULL AND x.is_active FOR SHARE;
  IF NOT FOUND OR EXISTS(SELECT 1 FROM hon.principal_role_grants g WHERE g.principal_id='00000000-0000-4000-8000-00000000c764')
    OR EXISTS(SELECT 1 FROM hon.hq_operator_grants g WHERE g.principal_id='00000000-0000-4000-8000-00000000c764')
    OR EXISTS(SELECT 1 FROM hon.family_access_grants g WHERE g.principal_id='00000000-0000-4000-8000-00000000c764') THEN
    RAISE EXCEPTION 'HON Google lead intake principal is unavailable.' USING ERRCODE='55000'; END IF;
  PERFORM set_config('app.hon_organization_id',h.organization_id::text,true),set_config('app.hon_school_id',h.school_id::text,true),
    set_config('app.hon_principal_id','00000000-0000-4000-8000-00000000c764',true),set_config('app.hon_principal_type','SYSTEM_SERVICE',true),
    set_config('app.hon_source','INTEGRATION',true),set_config('app.hon_request_id',v_req::text,true),
    set_config('app.hon_action_request_id','',true),set_config('app.hon_delegated_by_principal_id','',true);
  v_facts:=jsonb_build_object('source','GOOGLE_ADS','google',jsonb_strip_nulls(jsonb_build_object('hookId',h.id,'leadId',p_lead->>'leadId',
    'formId',p_lead->>'formId','campaignId',p_lead->>'campaignId','adgroupId',p_lead->>'adgroupId','creativeId',p_lead->>'creativeId','gclid',p_lead->>'gclid')));
  INSERT INTO hon.people(organization_id,school_id,given_name,family_name,email,phone_e164)
    VALUES(h.organization_id,h.school_id,v_given,v_family,v_email::public.citext,v_phone) RETURNING id INTO v_person;
  INSERT INTO hon.crm_leads(id,organization_id,school_id,primary_person_id,pipeline_id,pipeline_stage_id,source_code,attribution)
    VALUES(v_lead,h.organization_id,h.school_id,v_person,h.pipeline_id,h.pipeline_stage_id,'GOOGLE_ADS',v_facts) RETURNING * INTO l;
  INSERT INTO hon.google_lead_receipts(organization_id,school_id,hook_id,google_lead_id,form_id,campaign_id,outcome,lead_id)
    VALUES(h.organization_id,h.school_id,h.id,p_lead->>'leadId',p_lead->>'formId',p_lead->>'campaignId','CREATED',v_lead);
  v_ids:=jsonb_build_object('leadId',l.id,'primaryPersonId',v_person,'pipelineId',l.pipeline_id,'pipelineStageId',l.pipeline_stage_id,
    'sourceCode','GOOGLE_ADS','programInterestCode',NULL);
  INSERT INTO hon.audit_events(organization_id,school_id,actor_principal_id,source,action_code,entity_type,entity_id,prior_state,next_state,result,request_id,correlation_id,occurred_at)
    VALUES(h.organization_id,h.school_id,'00000000-0000-4000-8000-00000000c764','INTEGRATION','crm.lead.create','CRM_LEAD',l.id,NULL,
      v_ids||jsonb_build_object('hookId',h.id,'version',l.version),'SUCCEEDED',v_req,v_req,clock_timestamp());
  INSERT INTO hon.outbox_events(organization_id,school_id,event_type,schema_version,aggregate_type,aggregate_id,aggregate_version,correlation_id,causation_id,payload)
    VALUES(h.organization_id,h.school_id,'crm.lead.created',1,'CRM_LEAD',l.id,l.version,v_req,v_req,v_ids);
  outcome:='CREATED'; lead_id:=v_lead; RETURN NEXT;
END $$;

DO $$ DECLARE f regprocedure; r record; BEGIN
  FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_communication_worker','hon_automation_worker') LOOP
    EXECUTE format('REVOKE ALL ON TABLE hon.google_lead_hooks, hon.google_lead_receipts FROM %I',r.rolname);
  END LOOP;
  REVOKE ALL ON TABLE hon.google_lead_hooks, hon.google_lead_receipts FROM PUBLIC;
  FOR f IN SELECT p.oid::regprocedure FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='hon' AND p.proname IN (
    'guard_google_leads','google_lead_hook_json','read_school_google_lead_hook','set_school_google_lead_hook','record_google_lead') LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC',f);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_communication_worker','hon_automation_worker') LOOP
      EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I',f,r.rolname);
    END LOOP;
  END LOOP;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='hon_runtime') THEN
    GRANT EXECUTE ON FUNCTION hon.read_school_google_lead_hook(text) TO hon_runtime;
    GRANT EXECUTE ON FUNCTION hon.set_school_google_lead_hook(text,jsonb,text,uuid,uuid) TO hon_runtime;
  END IF;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='hon_communication_worker') THEN
    GRANT EXECUTE ON FUNCTION hon.record_google_lead(uuid,text,jsonb) TO hon_communication_worker;
  END IF;
END $$;

COMMIT;
