BEGIN;

-- Meta Conversions API for CRM (0801, assigned by the coordinator 2026-12-15; Manus gap item 13, approved by David
-- 2026-12-15; docs/architecture/REFERRALS_ANNOUNCEMENTS_V2.md, piece 4). Tells Meta which leads from the school's Meta
-- lead ads became students, so Meta can optimize the school's ads for people who join.
--   C1  Per school: the Meta dataset id and an access token the owner enters in HON (never in chat). The API seals the
--       token (AES-256-GCM, bound to the school and dataset) before it reaches the database; the database never sees it in
--       plain text and nobody can read it back, only its last four characters. Off until staff with marketing.social.ads
--       turn it on, and nothing is sent anywhere unless the API is configured to (HON_META_CAPI_APPROVED).
--   C2  Only leads that came from a Meta lead ad (a 0250 receipt with Meta's numeric lead id) and were marked won after
--       sending was turned on, within Meta's 7-day window. One "Joined" event per lead. The event carries Meta's lead id,
--       the time and fixed source fields only: no name, email, phone or amount.
--   C3  The communication worker claims events under a lease, sends them, and records the answer. Meta drops repeats of
--       the same event id, so a lost answer is tried again (3 attempts at most). Rechecked when leased: turned off is
--       SKIPPED SWITCHED_OFF, a lead no longer won is SKIPPED WITHDRAWN, past Meta's window is SKIPPED STALE.
--   C4  The settings are a versioned command with exact-request idempotency, an audit row and an ids-only outbox event.
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname=current_user AND (rolsuper OR rolbypassrls)
    AND rolname NOT IN ('hon_runtime','anon','authenticated','service_role')) THEN
    RAISE EXCEPTION 'Meta conversions require a trusted migration owner';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname='hon_runtime' AND (rolsuper OR rolbypassrls OR rolcreaterole OR rolcreatedb OR rolinherit OR rolreplication))
    OR EXISTS (SELECT 1 FROM pg_auth_members WHERE member=(SELECT oid FROM pg_roles WHERE rolname='hon_runtime')) THEN
    RAISE EXCEPTION 'Meta conversions require a restricted runtime';
  END IF;
  IF to_regclass('hon.zernio_lead_receipts') IS NULL OR to_regprocedure('hon.require_school_social_actor(text,text)') IS NULL
    OR to_regprocedure('hon.family_message_begin(uuid,text,text)') IS NULL OR to_regprocedure('hon.parent_auto_alert_discover(timestamp with time zone)') IS NULL THEN
    RAISE EXCEPTION 'Meta conversions require 0250, 0330, 0445 and 0800';
  END IF;
END $$;

-- ---------- the school's connection ----------
CREATE TABLE hon.school_meta_capi_settings (
  school_id uuid PRIMARY KEY,
  organization_id uuid NOT NULL,
  dataset_id text CHECK (dataset_id ~ '^[0-9]{5,20}$'),
  sealed_token text CHECK (length(sealed_token) <= 4096 AND sealed_token ~ '^v1\.[A-Za-z0-9_-]{16}\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]{22}$'),
  token_key_id text CHECK (token_key_id ~ '^[a-z0-9-]{1,40}$'),
  token_hint text CHECK (token_hint ~ '^[A-Za-z0-9_-]{4}$'),
  -- Sending is on from this time; only leads won after it are sent.
  enabled_since timestamptz,
  version integer NOT NULL DEFAULT 1 CHECK (version BETWEEN 1 AND 999999999),
  updated_by_principal_id uuid NOT NULL REFERENCES hon.principals(id) ON DELETE RESTRICT,
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CHECK (num_nonnulls(sealed_token,token_key_id,token_hint) IN (0,3)),
  CHECK (enabled_since IS NULL OR (dataset_id IS NOT NULL AND sealed_token IS NOT NULL)),
  FOREIGN KEY (school_id,organization_id) REFERENCES hon.schools(id,organization_id) ON DELETE RESTRICT
);
ALTER TABLE hon.school_meta_capi_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE hon.school_meta_capi_settings FORCE ROW LEVEL SECURITY;
CREATE TRIGGER school_meta_capi_settings_no_truncate BEFORE TRUNCATE ON hon.school_meta_capi_settings
  FOR EACH STATEMENT EXECUTE FUNCTION hon.guard_membership_activation_evidence();

CREATE FUNCTION hon.guard_school_meta_capi_settings() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,hon AS $$
BEGIN
  IF TG_OP='DELETE' THEN RAISE EXCEPTION 'Meta connection settings are never deleted' USING ERRCODE='55000'; END IF;
  IF TG_OP='INSERT' THEN
    IF NEW.version<>1 THEN RAISE EXCEPTION 'Meta connection settings start at version 1' USING ERRCODE='55000'; END IF;
    RETURN NEW;
  END IF;
  IF NEW.school_id<>OLD.school_id OR NEW.organization_id<>OLD.organization_id OR NEW.version<>OLD.version+1 THEN
    RAISE EXCEPTION 'Meta connection settings move one version at a time' USING ERRCODE='55000';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER school_meta_capi_settings_guard BEFORE INSERT OR UPDATE OR DELETE ON hon.school_meta_capi_settings
  FOR EACH ROW EXECUTE FUNCTION hon.guard_school_meta_capi_settings();

-- ---------- the events ----------
CREATE TABLE hon.school_meta_capi_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL,
  school_id uuid NOT NULL,
  lead_id uuid NOT NULL REFERENCES hon.crm_leads(id) ON DELETE RESTRICT,
  meta_lead_id text NOT NULL CHECK (meta_lead_id ~ '^[0-9]{15,17}$'),
  event_name text NOT NULL CHECK (event_name IN ('Joined')),
  event_time timestamptz NOT NULL,
  status text NOT NULL DEFAULT 'QUEUED' CHECK (status IN ('QUEUED','SENDING','SENT','FAILED','SKIPPED')),
  attempts integer NOT NULL DEFAULT 0 CHECK (attempts BETWEEN 0 AND 3),
  lease_token uuid,
  lease_until timestamptz,
  failure_code text CHECK (failure_code ~ '^[A-Z0-9_]{1,60}$'),
  trace_id text CHECK (trace_id ~ '^[A-Za-z0-9_-]{1,80}$'),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  sent_at timestamptz,
  finished_at timestamptz,
  UNIQUE (lead_id,event_name),
  CHECK ((status='SENDING')=(lease_token IS NOT NULL AND lease_until IS NOT NULL)),
  CHECK ((status='SENT')=(sent_at IS NOT NULL)),
  FOREIGN KEY (school_id,organization_id) REFERENCES hon.schools(id,organization_id) ON DELETE RESTRICT
);
CREATE INDEX school_meta_capi_events_queue ON hon.school_meta_capi_events(created_at,id) WHERE status IN ('QUEUED','SENDING');
CREATE INDEX school_meta_capi_events_school ON hon.school_meta_capi_events(school_id,created_at DESC);
ALTER TABLE hon.school_meta_capi_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE hon.school_meta_capi_events FORCE ROW LEVEL SECURITY;
CREATE TRIGGER school_meta_capi_events_no_truncate BEFORE TRUNCATE ON hon.school_meta_capi_events
  FOR EACH STATEMENT EXECUTE FUNCTION hon.guard_membership_activation_evidence();

CREATE FUNCTION hon.guard_school_meta_capi_event() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,hon AS $$
BEGIN
  IF TG_OP='DELETE' THEN RAISE EXCEPTION 'Meta events are never deleted' USING ERRCODE='55000'; END IF;
  IF TG_OP='INSERT' THEN
    IF NEW.status<>'QUEUED' OR NEW.attempts<>0 OR NEW.sent_at IS NOT NULL OR NEW.finished_at IS NOT NULL THEN
      RAISE EXCEPTION 'A new Meta event starts queued' USING ERRCODE='55000'; END IF;
    RETURN NEW;
  END IF;
  IF (NEW.id,NEW.organization_id,NEW.school_id,NEW.lead_id,NEW.meta_lead_id,NEW.event_name,NEW.event_time,NEW.created_at)
      IS DISTINCT FROM (OLD.id,OLD.organization_id,OLD.school_id,OLD.lead_id,OLD.meta_lead_id,OLD.event_name,OLD.event_time,OLD.created_at)
    OR NEW.attempts<OLD.attempts
    OR NOT ((OLD.status='QUEUED' AND NEW.status IN ('SENDING','SKIPPED'))
      OR (OLD.status='SENDING' AND NEW.status IN ('SENT','FAILED','QUEUED'))) THEN
    RAISE EXCEPTION 'A Meta event can only move forward' USING ERRCODE='55000';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER school_meta_capi_events_guard BEFORE INSERT OR UPDATE OR DELETE ON hon.school_meta_capi_events
  FOR EACH ROW EXECUTE FUNCTION hon.guard_school_meta_capi_event();

-- ---------- C2: finding events; C3: why one must not be sent now ----------
CREATE FUNCTION hon.school_meta_capi_discover(at timestamptz) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
BEGIN
  INSERT INTO hon.school_meta_capi_events(organization_id,school_id,lead_id,meta_lead_id,event_name,event_time)
    SELECT l.organization_id,l.school_id,l.id,z.leadgen_id,'Joined',l.won_at
    FROM hon.school_meta_capi_settings s
    JOIN hon.crm_leads l ON l.school_id=s.school_id AND l.organization_id=s.organization_id AND l.status='WON'
      AND l.won_at>s.enabled_since AND l.won_at>at-interval '7 days' AND l.won_at<=at
    JOIN hon.zernio_lead_receipts z ON z.lead_id=l.id AND z.organization_id=l.organization_id AND z.school_id=l.school_id
      AND z.outcome='CREATED' AND z.leadgen_id ~ '^[0-9]{15,17}$'
    WHERE s.enabled_since IS NOT NULL
      AND NOT EXISTS(SELECT 1 FROM hon.school_meta_capi_events e WHERE e.lead_id=l.id AND e.event_name='Joined')
    ORDER BY l.won_at LIMIT 500
    ON CONFLICT DO NOTHING;
END $$;

CREATE FUNCTION hon.school_meta_capi_skip(e hon.school_meta_capi_events, at timestamptz) RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
  SELECT CASE
    WHEN NOT EXISTS(SELECT 1 FROM hon.school_meta_capi_settings s WHERE s.school_id=e.school_id AND s.organization_id=e.organization_id
      AND s.enabled_since IS NOT NULL) THEN 'SWITCHED_OFF'
    WHEN NOT EXISTS(SELECT 1 FROM hon.crm_leads l WHERE l.id=e.lead_id AND l.status='WON') THEN 'WITHDRAWN'
    WHEN e.event_time<=at-interval '7 days' THEN 'STALE'
  END
$$;

-- ---------- C3: the worker ----------
CREATE FUNCTION hon.claim_school_meta_capi_events(p_limit integer, p_lease_seconds integer)
RETURNS TABLE(event_id uuid, lease_token uuid, school_id uuid, dataset_id text, sealed_token text, token_key_id text, meta_lead_id text,
  event_name text, event_time timestamptz, attempts integer)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE at timestamptz:=clock_timestamp(); q record; reason text; tok uuid;
BEGIN
  IF p_limit IS NULL OR p_limit NOT BETWEEN 1 AND 100 OR p_lease_seconds IS NULL OR p_lease_seconds NOT BETWEEN 30 AND 300 THEN
    RAISE EXCEPTION 'INVALID_META_CAPI_INPUT' USING ERRCODE='22023'; END IF;
  -- A lease that ran out: Meta drops a repeat of the same event id, so it is tried again (or FAILED after 3 attempts).
  UPDATE hon.school_meta_capi_events x SET status=CASE WHEN x.attempts>=3 THEN 'FAILED' ELSE 'QUEUED' END,
      failure_code=CASE WHEN x.attempts>=3 THEN 'LEASE_EXPIRED' ELSE x.failure_code END,
      lease_token=NULL,lease_until=NULL,finished_at=CASE WHEN x.attempts>=3 THEN at END
    WHERE x.status='SENDING' AND x.lease_until<=at;
  PERFORM hon.school_meta_capi_discover(at);
  FOR q IN SELECT x.*, s.dataset_id sdataset, s.sealed_token ssealed, s.token_key_id skey
      FROM hon.school_meta_capi_events x
      LEFT JOIN hon.school_meta_capi_settings s ON s.school_id=x.school_id AND s.organization_id=x.organization_id
      WHERE x.status='QUEUED' ORDER BY x.created_at, x.id LIMIT p_limit FOR UPDATE OF x SKIP LOCKED LOOP
    reason:=hon.school_meta_capi_skip((SELECT e FROM hon.school_meta_capi_events e WHERE e.id=q.id),at);
    IF reason IS NULL AND (q.sdataset IS NULL OR q.ssealed IS NULL) THEN reason:='SWITCHED_OFF'; END IF;
    IF reason IS NOT NULL THEN
      UPDATE hon.school_meta_capi_events SET status='SKIPPED',failure_code=reason,finished_at=at WHERE id=q.id;
    ELSE
      tok:=gen_random_uuid();
      UPDATE hon.school_meta_capi_events SET status='SENDING',lease_token=tok,lease_until=at+make_interval(secs=>p_lease_seconds),
        attempts=q.attempts+1 WHERE id=q.id;
      event_id:=q.id; lease_token:=tok; school_id:=q.school_id; dataset_id:=q.sdataset; sealed_token:=q.ssealed; token_key_id:=q.skey;
      meta_lead_id:=q.meta_lead_id; event_name:=q.event_name; event_time:=q.event_time; attempts:=q.attempts+1;
      RETURN NEXT;
    END IF;
  END LOOP;
END $$;

-- The answer for one leased event: SENT (with Meta's trace id), FAILED (a definite refusal, with a closed code), or
-- RETRYABLE (no answer, too many requests or a Meta server error: queued again, FAILED after 3 attempts).
CREATE FUNCTION hon.record_school_meta_capi_send(p_event uuid, p_lease uuid, p_outcome jsonb) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE e hon.school_meta_capi_events; at timestamptz:=clock_timestamp(); kind text:=p_outcome->>'outcome'; code text:=p_outcome->>'failureCode';
BEGIN
  IF p_event IS NULL OR p_lease IS NULL OR jsonb_typeof(p_outcome) IS DISTINCT FROM 'object'
    OR NOT ((kind='SENT' AND (SELECT array_agg(k ORDER BY k) FROM jsonb_object_keys(p_outcome) k)=ARRAY['outcome','traceId']
        AND p_outcome->>'traceId' ~ '^[A-Za-z0-9_-]{1,80}$')
      OR (kind IN ('FAILED','RETRYABLE') AND (SELECT array_agg(k ORDER BY k) FROM jsonb_object_keys(p_outcome) k)=ARRAY['failureCode','outcome']
        AND code ~ '^[A-Z0-9_]{1,60}$')) THEN
    RAISE EXCEPTION 'INVALID_META_CAPI_INPUT' USING ERRCODE='22023'; END IF;
  SELECT * INTO e FROM hon.school_meta_capi_events x WHERE x.id=p_event AND x.status='SENDING' AND x.lease_token=p_lease AND x.lease_until>at FOR UPDATE;
  IF NOT FOUND THEN RETURN jsonb_build_object('recorded',false); END IF;
  IF kind='SENT' THEN
    UPDATE hon.school_meta_capi_events SET status='SENT',sent_at=at,finished_at=at,trace_id=p_outcome->>'traceId',failure_code=NULL,lease_token=NULL,lease_until=NULL WHERE id=e.id;
  ELSIF kind='FAILED' OR e.attempts>=3 THEN
    UPDATE hon.school_meta_capi_events SET status='FAILED',failure_code=code,finished_at=at,lease_token=NULL,lease_until=NULL WHERE id=e.id;
  ELSE
    UPDATE hon.school_meta_capi_events SET status='QUEUED',failure_code=code,lease_token=NULL,lease_until=NULL WHERE id=e.id;
  END IF;
  RETURN jsonb_build_object('recorded',true);
END $$;

-- ---------- C1/C4: staff (marketing.social.ads) ----------
CREATE FUNCTION hon.require_school_meta_capi_actor(subject text) RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
BEGIN
  BEGIN
    RETURN hon.require_school_social_actor(subject,'marketing.social.ads');
  EXCEPTION WHEN insufficient_privilege THEN
    RAISE EXCEPTION 'META_CAPI_FORBIDDEN' USING ERRCODE='42501';
  END;
END $$;

CREATE FUNCTION hon.school_meta_capi_json(org uuid, school uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
  SELECT jsonb_build_object(
    'enabled',coalesce(s.enabled_since IS NOT NULL,false),'datasetId',s.dataset_id,'tokenSaved',coalesce(s.sealed_token IS NOT NULL,false),
    'tokenHint',s.token_hint,'enabledSince',hon.family_message_time(s.enabled_since),'version',coalesce(s.version,0),'updatedAt',hon.family_message_time(s.updated_at),
    'last7Days',(SELECT jsonb_build_object('sent',count(*) FILTER (WHERE e.status='SENT'),'failed',count(*) FILTER (WHERE e.status='FAILED'),
        'skipped',count(*) FILTER (WHERE e.status='SKIPPED'))
      FROM hon.school_meta_capi_events e WHERE e.organization_id=org AND e.school_id=school AND e.created_at>clock_timestamp()-interval '7 days'),
    'waiting',(SELECT count(*) FROM hon.school_meta_capi_events e WHERE e.organization_id=org AND e.school_id=school AND e.status IN ('QUEUED','SENDING')),
    'lastFailure',(SELECT jsonb_build_object('code',e.failure_code,'at',hon.family_message_time(e.finished_at)) FROM hon.school_meta_capi_events e
      WHERE e.organization_id=org AND e.school_id=school AND e.status='FAILED' ORDER BY e.finished_at DESC, e.id LIMIT 1))
  FROM (SELECT 1) one LEFT JOIN hon.school_meta_capi_settings s ON s.school_id=school AND s.organization_id=org
$$;

CREATE FUNCTION hon.read_school_meta_capi(subject text) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE actor uuid; result jsonb;
BEGIN
  actor:=hon.require_school_meta_capi_actor(subject);
  result:=hon.school_meta_capi_json(hon.current_organization_id(),hon.current_school_id());
  IF hon.require_school_meta_capi_actor(subject) IS DISTINCT FROM actor THEN RAISE EXCEPTION 'META_CAPI_FORBIDDEN' USING ERRCODE='42501'; END IF;
  RETURN result;
END $$;

-- C4: datasetId (or null), enabled, expectedVersion (0 when never saved), and optionally token: a new sealed token
-- ({sealed, keyId, hint, digest}; digest is the sha256 of the plain token, for the request fingerprint only, never stored)
-- or null to remove the saved one. Turning on needs a dataset id and a token; it records now; turning off clears it.
CREATE FUNCTION hon.set_school_meta_capi(subject text, p jsonb, key text, request uuid, correlation uuid) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE actor uuid; prior jsonb; s hon.school_meta_capi_settings; found_row boolean; expected integer; result jsonb; ids jsonb; before jsonb;
  org uuid:=hon.current_organization_id(); school uuid:=hon.current_school_id(); at timestamptz:=clock_timestamp(); tok jsonb; token_part text;
  v_dataset text; v_sealed text; v_key text; v_hint text; v_on boolean;
BEGIN
  IF jsonb_typeof(p) IS DISTINCT FROM 'object'
    OR NOT ((SELECT array_agg(k ORDER BY k) FROM jsonb_object_keys(p) k) IN (ARRAY['datasetId','enabled','expectedVersion'],ARRAY['datasetId','enabled','expectedVersion','token']))
    OR jsonb_typeof(p->'expectedVersion') IS DISTINCT FROM 'number' OR (p->>'expectedVersion') !~ '^(0|[1-9][0-9]{0,8})$'
    OR jsonb_typeof(p->'enabled') IS DISTINCT FROM 'boolean'
    OR NOT (jsonb_typeof(p->'datasetId')='null' OR (jsonb_typeof(p->'datasetId')='string' AND p->>'datasetId' ~ '^[0-9]{5,20}$'))
    OR (p ? 'token' AND NOT (jsonb_typeof(p->'token')='null' OR (jsonb_typeof(p->'token')='object'
      AND (SELECT array_agg(k ORDER BY k) FROM jsonb_object_keys(p->'token') k)=ARRAY['digest','hint','keyId','sealed']
      AND jsonb_typeof(p->'token'->'sealed')='string' AND length(p->'token'->>'sealed')<=4096
      AND p->'token'->>'sealed' ~ '^v1\.[A-Za-z0-9_-]{16}\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]{22}$'
      AND jsonb_typeof(p->'token'->'keyId')='string' AND p->'token'->>'keyId' ~ '^[a-z0-9-]{1,40}$'
      AND jsonb_typeof(p->'token'->'hint')='string' AND p->'token'->>'hint' ~ '^[A-Za-z0-9_-]{4}$'
      AND jsonb_typeof(p->'token'->'digest')='string' AND p->'token'->>'digest' ~ '^[0-9a-f]{64}$')))
    OR NOT hon.membership_command_args_ok(subject,key,request,correlation) OR key ~ '[[:cntrl:]]' THEN
    RAISE EXCEPTION 'VALIDATION_FAILED' USING ERRCODE='22023'; END IF;
  expected:=(p->>'expectedVersion')::integer; v_on:=(p->>'enabled')::boolean; v_dataset:=p->>'datasetId'; tok:=p->'token';
  token_part:=CASE WHEN NOT p ? 'token' THEN 'keep' WHEN jsonb_typeof(tok)='null' THEN 'remove' ELSE 'new:'||(tok->>'digest') END;
  actor:=hon.require_school_meta_capi_actor(subject);
  prior:=hon.family_message_begin(actor,key,encode(sha256(convert_to('school_meta_capi.set:'||expected||':'||v_on||':'||coalesce(v_dataset,'-')||':'||token_part,'UTF8')),'hex'));
  IF prior IS NOT NULL THEN
    IF hon.require_school_meta_capi_actor(subject) IS DISTINCT FROM actor THEN RAISE EXCEPTION 'META_CAPI_FORBIDDEN' USING ERRCODE='42501'; END IF;
    RETURN jsonb_build_object('receipt',prior,'replayed',true);
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('hon.school_meta_capi_settings:'||school::text,0));
  SELECT * INTO s FROM hon.school_meta_capi_settings x WHERE x.school_id=school AND x.organization_id=org FOR UPDATE;
  found_row:=FOUND;
  IF coalesce(s.version,0)<>expected THEN RAISE EXCEPTION 'VERSION_CONFLICT' USING ERRCODE='40001'; END IF;
  before:=jsonb_build_object('enabled',s.enabled_since IS NOT NULL,'datasetSet',s.dataset_id IS NOT NULL,'tokenSaved',s.sealed_token IS NOT NULL,'version',coalesce(s.version,0));
  IF token_part='keep' THEN v_sealed:=s.sealed_token; v_key:=s.token_key_id; v_hint:=s.token_hint;
  ELSIF token_part='remove' THEN v_sealed:=NULL; v_key:=NULL; v_hint:=NULL;
  ELSE v_sealed:=tok->>'sealed'; v_key:=tok->>'keyId'; v_hint:=tok->>'hint'; END IF;
  -- A token is sealed to its dataset: a changed dataset id needs the token entered again.
  IF v_sealed IS NOT NULL AND token_part='keep' AND v_dataset IS DISTINCT FROM s.dataset_id THEN
    RAISE EXCEPTION 'META_CAPI_TOKEN_REQUIRED' USING ERRCODE='22023'; END IF;
  IF v_on AND (v_dataset IS NULL OR v_sealed IS NULL) THEN RAISE EXCEPTION 'META_CAPI_TOKEN_REQUIRED' USING ERRCODE='22023'; END IF;
  IF found_row THEN
    UPDATE hon.school_meta_capi_settings x SET dataset_id=v_dataset, sealed_token=v_sealed, token_key_id=v_key, token_hint=v_hint,
      enabled_since=CASE WHEN v_on THEN coalesce(x.enabled_since,at) END, version=x.version+1, updated_by_principal_id=actor, updated_at=at
      WHERE x.school_id=school RETURNING * INTO s;
  ELSE
    INSERT INTO hon.school_meta_capi_settings(school_id,organization_id,dataset_id,sealed_token,token_key_id,token_hint,enabled_since,updated_by_principal_id,updated_at)
      VALUES(school,org,v_dataset,v_sealed,v_key,v_hint,CASE WHEN v_on THEN at END,actor,at) RETURNING * INTO s;
  END IF;
  result:=hon.school_meta_capi_json(org,school);
  ids:=jsonb_build_object('enabled',s.enabled_since IS NOT NULL,'datasetSet',s.dataset_id IS NOT NULL,'tokenSaved',s.sealed_token IS NOT NULL,'version',s.version);
  INSERT INTO hon.audit_events(organization_id,school_id,actor_principal_id,source,action_code,entity_type,entity_id,prior_state,next_state,result,request_id,correlation_id)
    VALUES(org,school,actor,'HUMAN_UI','school_meta_capi.set','SCHOOL_META_CAPI_SETTINGS',school,before,ids||jsonb_build_object('tokenChange',split_part(token_part,':',1)),'SUCCEEDED',request,correlation);
  INSERT INTO hon.outbox_events(organization_id,school_id,event_type,schema_version,aggregate_type,aggregate_id,aggregate_version,correlation_id,causation_id,payload)
    VALUES(org,school,'school_meta_capi.updated',1,'SCHOOL_META_CAPI_SETTINGS',school,s.version,correlation,request,ids);
  UPDATE hon.idempotency_records SET status='COMPLETED',response_status=200,response_body=result
    WHERE organization_id=org AND school_id=school AND principal_id=actor AND idempotency_key=key;
  IF hon.require_school_meta_capi_actor(subject) IS DISTINCT FROM actor THEN RAISE EXCEPTION 'META_CAPI_FORBIDDEN' USING ERRCODE='42501'; END IF;
  RETURN jsonb_build_object('receipt',result,'replayed',false);
END $$;

COMMENT ON TABLE hon.school_meta_capi_settings IS '0801: per-school Meta Conversions API connection; the token is sealed by the API and never readable in plain text.';
COMMENT ON TABLE hon.school_meta_capi_events IS '0801: one Joined event per lead from a Meta lead ad, sent by the communication worker only when approved.';

DO $$ DECLARE r text; f text; t text;
  entry text[]:=ARRAY['hon.read_school_meta_capi(text)','hon.set_school_meta_capi(text,jsonb,text,uuid,uuid)'];
  worker_fns text[]:=ARRAY['hon.claim_school_meta_capi_events(integer,integer)','hon.record_school_meta_capi_send(uuid,uuid,jsonb)'];
  fns text[]:=ARRAY['hon.guard_school_meta_capi_settings()','hon.guard_school_meta_capi_event()','hon.school_meta_capi_discover(timestamp with time zone)',
    'hon.school_meta_capi_skip(hon.school_meta_capi_events,timestamp with time zone)','hon.require_school_meta_capi_actor(text)',
    'hon.school_meta_capi_json(uuid,uuid)']||worker_fns||entry; BEGIN
  FOREACH f IN ARRAY fns LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC',f);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker','hon_communication_worker') LOOP
      EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I',f,r); END LOOP;
  END LOOP;
  FOREACH t IN ARRAY ARRAY['hon.school_meta_capi_settings','hon.school_meta_capi_events'] LOOP
    EXECUTE format('REVOKE ALL ON TABLE %s FROM PUBLIC',t);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker','hon_communication_worker') LOOP
      EXECUTE format('REVOKE ALL ON TABLE %s FROM %I',t,r); END LOOP;
  END LOOP;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='hon_communication_worker') THEN
    FOREACH f IN ARRAY worker_fns LOOP EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO hon_communication_worker',f); END LOOP;
  END IF;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='hon_runtime') THEN
    FOREACH f IN ARRAY entry LOOP EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO hon_runtime',f); END LOOP;
    IF EXISTS(SELECT 1 FROM unnest(fns) f2 WHERE f2<>ALL(entry) AND has_function_privilege('hon_runtime',f2,'EXECUTE'))
      OR has_table_privilege('hon_runtime','hon.school_meta_capi_settings','SELECT') OR has_table_privilege('hon_runtime','hon.school_meta_capi_events','SELECT') THEN
      RAISE EXCEPTION 'Meta conversions: runtime access is not as expected';
    END IF;
  END IF;
END $$;

COMMIT;
