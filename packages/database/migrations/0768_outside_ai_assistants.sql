BEGIN;

-- 0768 Connect your own AI assistant (David, 2026-12-08, from a competitor write-up: "A studio can connect Claude, ChatGPT or
-- Grok to read its own data ... Claude and ChatGPT sign in with the studio address and a consent page ... a school with
-- several locations signs in once and ticks the studios it wants; a secret address still works for Grok. Connections are
-- read-only unless you allow changes, are capped at 60 calls a minute and 2,000 a day, and a Recent activity panel shows
-- what each assistant has done."). Doc: docs/architecture/OUTSIDE_AI_ASSISTANTS.md.
--
-- 1. Owner commands (HUMAN_UI, session school): hon.read_assistant_connections, hon.create_assistant_secret_link,
--    hon.manage_assistant_connection, hon.read_assistant_consent, hon.approve_assistant_consent. Only a live OWNER (system
--    role) of every location named may connect or change; any live owner of one of its locations may disconnect.
-- 2. OAuth (no session; the API computes every hash): hon.register_assistant_oauth_client (dynamic registration or a client
--    metadata document from an allowed host), hon.exchange_assistant_oauth_code (PKCE S256, 5 minutes, single use; a reused
--    code disconnects), hon.refresh_assistant_oauth_token (rotating; a reused refresh token disconnects).
-- 3. Calls (no session): hon.read_assistant_session and hon.assistant_tool_call. Every call proves the credential, the
--    connection, the connecting owner's live OWNER grant at the location, the location and organization ACTIVE, and the
--    limits (60 a minute, 2,000 a day per connection); it is logged (tool, location, outcome; never the answer).
-- Read-only tools: list_locations, school_overview, search_contacts, list_memberships, list_membership_plans, list_classes,
-- list_attendance, members_not_seen, list_invoices, list_tasks. No medical notes, birth dates, documents, face data, card or
-- bank details, note or message text. Nothing is charged or sent; no AI is called. Task changes come in 0769.
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname=current_user AND (rolsuper OR rolbypassrls)
    AND rolname NOT IN ('hon_runtime','anon','authenticated','service_role')) THEN RAISE EXCEPTION 'Trusted migration owner required'; END IF;
  IF to_regprocedure('hon.organization_crm_human(text)') IS NULL OR to_regprocedure('hon.staff_member_eligible(uuid,uuid,uuid)') IS NULL
    OR to_regprocedure('hon.school_dashboard_kpis(uuid,uuid,text,timestamptz,timestamptz)') IS NULL
    OR to_regprocedure('hon.school_contact_facts(uuid,uuid,timestamptz)') IS NULL OR to_regclass('hon.contact_tasks') IS NULL
    OR to_regclass('hon.school_contact_archives') IS NULL OR to_regclass('hon.school_demo_data_rows') IS NULL
    OR to_regprocedure('public.gen_random_bytes(integer)') IS NULL THEN
    RAISE EXCEPTION '0768 requires 0520, 0521, 0523, 0626, 0730, 0746 and the demo data rows'; END IF;
END $$;

CREATE TABLE hon.assistant_oauth_clients (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  client_id text NOT NULL UNIQUE CHECK (length(client_id) BETWEEN 8 AND 500),
  registration_kind text NOT NULL CHECK (registration_kind IN ('DCR','CIMD')),
  client_name text NOT NULL CHECK (length(client_name) BETWEEN 1 AND 100 AND client_name !~ '[[:cntrl:]<>]'),
  client_uri text CHECK (client_uri IS NULL OR (length(client_uri)<=500 AND client_uri ~ '^https://')),
  redirect_uris text[] NOT NULL CHECK (cardinality(redirect_uris) BETWEEN 1 AND 10),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX assistant_oauth_clients_created_idx ON hon.assistant_oauth_clients(created_at);

CREATE TABLE hon.assistant_connections (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES hon.organizations(id),
  owner_principal_id uuid NOT NULL REFERENCES hon.principals(id),
  method text NOT NULL CHECK (method IN ('OAUTH','SECRET_LINK')),
  oauth_client_id uuid REFERENCES hon.assistant_oauth_clients(id),
  label text NOT NULL CHECK (length(label) BETWEEN 1 AND 100 AND label !~ '[[:cntrl:]<>]'),
  allow_tasks boolean NOT NULL DEFAULT false,
  status text NOT NULL CHECK (status IN ('PENDING','ACTIVE','DISCONNECTED')),
  disconnect_reason text CHECK (disconnect_reason IN ('OWNER','CODE_REUSED','REFRESH_REUSED','REPLACED')),
  disconnected_by_principal_id uuid REFERENCES hon.principals(id),
  version integer NOT NULL DEFAULT 1 CHECK (version>=1),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  activated_at timestamptz,
  disconnected_at timestamptz,
  last_used_at timestamptz,
  CHECK ((method='OAUTH')=(oauth_client_id IS NOT NULL)),
  CHECK ((status='DISCONNECTED')=(disconnected_at IS NOT NULL) AND (status='DISCONNECTED')=(disconnect_reason IS NOT NULL)),
  CHECK (status<>'PENDING' OR method='OAUTH'),
  UNIQUE (id, organization_id)
);
CREATE INDEX assistant_connections_org_idx ON hon.assistant_connections(organization_id, status);

CREATE TABLE hon.assistant_connection_schools (
  connection_id uuid NOT NULL,
  organization_id uuid NOT NULL,
  school_id uuid NOT NULL,
  PRIMARY KEY (connection_id, school_id),
  FOREIGN KEY (connection_id, organization_id) REFERENCES hon.assistant_connections(id, organization_id),
  FOREIGN KEY (school_id, organization_id) REFERENCES hon.schools(id, organization_id)
);
CREATE INDEX assistant_connection_schools_school_idx ON hon.assistant_connection_schools(school_id);

-- Secret addresses and OAuth codes and tokens: only SHA-256 hashes (the API hashes; the database never sees a secret).
CREATE TABLE hon.assistant_secret_links (
  connection_id uuid PRIMARY KEY REFERENCES hon.assistant_connections(id),
  token_hash text NOT NULL UNIQUE CHECK (token_hash ~ '^[0-9a-f]{64}$'),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE TABLE hon.assistant_oauth_codes (
  code_hash text PRIMARY KEY CHECK (code_hash ~ '^[0-9a-f]{64}$'),
  connection_id uuid NOT NULL REFERENCES hon.assistant_connections(id),
  client_row_id uuid NOT NULL REFERENCES hon.assistant_oauth_clients(id),
  redirect_uri text NOT NULL,
  code_challenge text NOT NULL CHECK (code_challenge ~ '^[A-Za-z0-9_-]{43}$'),
  expires_at timestamptz NOT NULL,
  used_at timestamptz
);
CREATE TABLE hon.assistant_oauth_tokens (
  token_hash text PRIMARY KEY CHECK (token_hash ~ '^[0-9a-f]{64}$'),
  connection_id uuid NOT NULL REFERENCES hon.assistant_connections(id),
  kind text NOT NULL CHECK (kind IN ('ACCESS','REFRESH')),
  expires_at timestamptz NOT NULL,
  revoked_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX assistant_oauth_tokens_connection_idx ON hon.assistant_oauth_tokens(connection_id, kind) WHERE revoked_at IS NULL;

CREATE TABLE hon.assistant_call_windows (
  connection_id uuid NOT NULL REFERENCES hon.assistant_connections(id),
  window_kind text NOT NULL CHECK (window_kind IN ('MINUTE','DAY')),
  window_start timestamptz NOT NULL,
  calls integer NOT NULL CHECK (calls>=0),
  PRIMARY KEY (connection_id, window_kind, window_start)
);
CREATE TABLE hon.assistant_activity (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  connection_id uuid NOT NULL REFERENCES hon.assistant_connections(id),
  organization_id uuid NOT NULL,
  school_id uuid REFERENCES hon.schools(id),
  tool text NOT NULL CHECK (tool ~ '^[a-z_]{1,40}$'),
  outcome text NOT NULL CHECK (outcome IN ('ALLOWED','REFUSED','LIMITED')),
  detail text CHECK (detail IS NULL OR detail ~ '^[A-Z_]{1,40}$'),
  at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX assistant_activity_connection_idx ON hon.assistant_activity(connection_id, at DESC);

CREATE TABLE hon.assistant_connection_requests (
  organization_id uuid NOT NULL,
  school_id uuid NOT NULL,
  principal_id uuid NOT NULL REFERENCES hon.principals(id),
  idempotency_key uuid NOT NULL,
  fingerprint text NOT NULL,
  response jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (organization_id, school_id, principal_id, idempotency_key),
  FOREIGN KEY (school_id, organization_id) REFERENCES hon.schools(id, organization_id)
);

DO $$ DECLARE t text; BEGIN
  FOREACH t IN ARRAY ARRAY['assistant_oauth_clients','assistant_connections','assistant_connection_schools','assistant_secret_links',
    'assistant_oauth_codes','assistant_oauth_tokens','assistant_call_windows','assistant_activity','assistant_connection_requests'] LOOP
    EXECUTE format('ALTER TABLE hon.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE hon.%I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('REVOKE ALL ON TABLE hon.%I FROM PUBLIC', t);
    IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='hon_runtime') THEN EXECUTE format('REVOKE ALL ON TABLE hon.%I FROM hon_runtime', t); END IF;
  END LOOP;
END $$;

-- Receipts never change.
CREATE FUNCTION hon.guard_assistant_connection_requests() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,hon AS $$
BEGIN RAISE EXCEPTION 'ASSISTANT_CONNECTION_HISTORY_IMMUTABLE' USING ERRCODE='42501'; END $$;
CREATE TRIGGER immutable BEFORE UPDATE OR DELETE ON hon.assistant_connection_requests FOR EACH ROW EXECUTE FUNCTION hon.guard_assistant_connection_requests();
CREATE TRIGGER no_truncate BEFORE TRUNCATE ON hon.assistant_connection_requests FOR EACH STATEMENT EXECUTE FUNCTION hon.guard_assistant_connection_requests();

-- A live OWNER (system role) grant of an eligible staff human at one ACTIVE location of an ACTIVE organization.
CREATE FUNCTION hon.assistant_owner_at(p_actor uuid, p_org uuid, p_school uuid) RETURNS boolean
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
  SELECT p_actor IS NOT NULL AND hon.staff_member_eligible(p_actor,p_org,p_school)
    AND EXISTS(SELECT 1 FROM hon.principal_role_grants g JOIN hon.roles r ON r.id=g.role_id AND r.organization_id=g.organization_id
      WHERE g.principal_id=p_actor AND g.organization_id=p_org AND g.school_id=p_school AND g.revoked_at IS NULL
        AND g.effective_from<=clock_timestamp() AND (g.effective_until IS NULL OR g.effective_until>clock_timestamp())
        AND r.code='OWNER' AND r.is_system_role AND (r.management_school_id IS NULL OR r.management_school_id=p_school))
    AND NOT EXISTS(SELECT 1 FROM hon.family_access_grants f WHERE f.principal_id=p_actor AND f.effective_from<=clock_timestamp()
      AND (f.effective_until IS NULL OR f.effective_until>clock_timestamp()))
$$;

-- The session human (0746 rule) who is a live owner at the session school.
CREATE FUNCTION hon.assistant_owner_human(p_subject text) RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE actor uuid:=hon.organization_crm_human(p_subject);
BEGIN
  IF NOT hon.assistant_owner_at(actor, hon.current_organization_id(), hon.current_school_id()) THEN
    RAISE EXCEPTION 'ASSISTANT_OWNER_REQUIRED' USING ERRCODE='42501'; END IF;
  RETURN actor;
END $$;

-- The locations of the session organization where the actor is a live owner, oldest first.
CREATE FUNCTION hon.assistant_owner_locations(p_actor uuid, p_org uuid) RETURNS TABLE(school_id uuid, name text, timezone text)
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
  SELECT s.id, s.name, s.timezone FROM hon.schools s WHERE s.organization_id=p_org AND s.status='ACTIVE' AND hon.assistant_owner_at(p_actor,p_org,s.id)
  ORDER BY s.created_at, s.id
$$;

-- A list of 1-50 distinct location ids, each a live-owner location of the actor in the organization.
CREATE FUNCTION hon.assistant_checked_schools(p_actor uuid, p_org uuid, p jsonb) RETURNS uuid[]
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE ids uuid[]; x uuid;
BEGIN
  IF jsonb_typeof(p)<>'array' OR jsonb_array_length(p) NOT BETWEEN 1 AND 50
    OR EXISTS(SELECT 1 FROM jsonb_array_elements(p) e WHERE jsonb_typeof(e)<>'string'
      OR e#>>'{}' !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$') THEN
    RAISE EXCEPTION 'ASSISTANT_INPUT_INVALID' USING ERRCODE='22023'; END IF;
  SELECT array_agg(DISTINCT (e#>>'{}')::uuid) INTO ids FROM jsonb_array_elements(p) e;
  IF cardinality(ids)<>jsonb_array_length(p) THEN RAISE EXCEPTION 'ASSISTANT_INPUT_INVALID' USING ERRCODE='22023'; END IF;
  FOREACH x IN ARRAY ids LOOP
    IF NOT hon.assistant_owner_at(p_actor,p_org,x) THEN RAISE EXCEPTION 'ASSISTANT_OWNER_REQUIRED' USING ERRCODE='42501'; END IF;
  END LOOP;
  RETURN ids;
END $$;

-- A connection as the owner page shows it.
CREATE FUNCTION hon.assistant_connection_json(p_id uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
  SELECT jsonb_build_object('connectionId',c.id,'label',c.label,'method',c.method,'status',c.status,'allowTasks',c.allow_tasks,'version',c.version,
    'clientHost',(SELECT substring(o.client_uri FROM '^https://([^/:?#]+)') FROM hon.assistant_oauth_clients o WHERE o.id=c.oauth_client_id),
    'createdAt',to_char(c.created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS"Z"'),
    'lastUsedAt',CASE WHEN c.last_used_at IS NULL THEN NULL ELSE to_char(c.last_used_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS"Z"') END,
    'disconnectedAt',CASE WHEN c.disconnected_at IS NULL THEN NULL ELSE to_char(c.disconnected_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS"Z"') END,
    'disconnectReason',c.disconnect_reason,
    'callsToday',coalesce((SELECT w.calls FROM hon.assistant_call_windows w WHERE w.connection_id=c.id AND w.window_kind='DAY'
      AND w.window_start=date_trunc('day',clock_timestamp() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC'),0),
    'locations',coalesce((SELECT jsonb_agg(jsonb_build_object('schoolId',s.id,'name',s.name) ORDER BY s.created_at,s.id)
      FROM hon.assistant_connection_schools x JOIN hon.schools s ON s.id=x.school_id WHERE x.connection_id=c.id),'[]'::jsonb),
    'recentActivity',coalesce((SELECT jsonb_agg(jsonb_build_object('at',to_char(a.at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS"Z"'),'tool',a.tool,
        'schoolId',a.school_id,'outcome',a.outcome,'detail',a.detail) ORDER BY a.at DESC,a.id DESC)
      FROM (SELECT * FROM hon.assistant_activity y WHERE y.connection_id=c.id ORDER BY y.at DESC,y.id DESC LIMIT 50) a),'[]'::jsonb))
  FROM hon.assistant_connections c WHERE c.id=p_id
$$;

CREATE FUNCTION hon.assistant_disconnect(p_id uuid, p_reason text, p_actor uuid) RETURNS void
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
  UPDATE hon.assistant_oauth_tokens SET revoked_at=clock_timestamp() WHERE connection_id=p_id AND revoked_at IS NULL;
  UPDATE hon.assistant_connections SET status='DISCONNECTED', disconnect_reason=p_reason, disconnected_by_principal_id=p_actor,
    disconnected_at=clock_timestamp(), version=version+1 WHERE id=p_id AND status<>'DISCONNECTED';
$$;

-- ---------- owner reads and commands (HUMAN_UI) ----------

-- The connections of this organization that hold at least one location where the session human is a live owner (pending sign-ins
-- older than 10 minutes are left out), and the human's owner locations.
CREATE FUNCTION hon.read_assistant_connections(p_subject text) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE org uuid:=hon.current_organization_id(); actor uuid; locs jsonb; owned uuid[];
BEGIN
  actor:=hon.assistant_owner_human(p_subject);
  SELECT coalesce(jsonb_agg(jsonb_build_object('schoolId',l.school_id,'name',l.name)),'[]'::jsonb), coalesce(array_agg(l.school_id),'{}')
    INTO locs, owned FROM hon.assistant_owner_locations(actor,org) l;
  RETURN jsonb_build_object('ownerLocations',locs,'limits',jsonb_build_object('perMinute',60,'perDay',2000),
    'connections',coalesce((SELECT jsonb_agg(hon.assistant_connection_json(c.id) ORDER BY c.status='DISCONNECTED',c.created_at DESC,c.id)
      FROM (SELECT * FROM hon.assistant_connections c WHERE c.organization_id=org
        AND (c.status<>'PENDING' OR c.created_at>clock_timestamp()-interval '10 minutes')
        AND (c.status<>'DISCONNECTED' OR c.disconnected_at>clock_timestamp()-interval '30 days')
        AND EXISTS(SELECT 1 FROM hon.assistant_connection_schools x WHERE x.connection_id=c.id AND x.school_id=ANY(owned))
        ORDER BY c.status='DISCONNECTED',c.created_at DESC LIMIT 100) c),'[]'::jsonb));
END $$;

-- Shared receipt handling: returns the stored response for an exact replay, refuses a reused key, else NULL.
CREATE FUNCTION hon.assistant_request_replay(p_org uuid, p_school uuid, p_actor uuid, p_key uuid, p_fp text) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE r hon.assistant_connection_requests%ROWTYPE;
BEGIN
  SELECT * INTO r FROM hon.assistant_connection_requests x WHERE x.organization_id=p_org AND x.school_id=p_school AND x.principal_id=p_actor
    AND x.idempotency_key=p_key;
  IF NOT FOUND THEN RETURN NULL; END IF;
  IF r.fingerprint<>p_fp THEN RAISE EXCEPTION 'ASSISTANT_KEY_REUSED' USING ERRCODE='23505'; END IF;
  RETURN r.response || jsonb_build_object('replayed',true);
END $$;

-- Make a secret-address connection (for Grok and other assistants). The API made the secret and passes its hash; a replay
-- returns the connection but never a secret (secretShown false): the page offers a new address.
CREATE FUNCTION hon.create_assistant_secret_link(p_subject text, p_input jsonb, p_token_hash text, p_key uuid, p_request uuid, p_correlation uuid) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE org uuid:=hon.current_organization_id(); school uuid:=hon.current_school_id(); actor uuid; fp text; prior jsonb; ids uuid[]; c uuid; response jsonb;
BEGIN
  IF p_key IS NULL OR p_request IS NULL OR p_correlation IS NULL OR p_token_hash IS NULL OR p_token_hash !~ '^[0-9a-f]{64}$'
    OR jsonb_typeof(p_input)<>'object' OR (SELECT array_agg(k ORDER BY k) FROM jsonb_object_keys(p_input) k) IS DISTINCT FROM ARRAY['allowTasks','label','schoolIds']
    OR jsonb_typeof(p_input->'label')<>'string' OR length(p_input->>'label') NOT BETWEEN 1 AND 100 OR btrim(p_input->>'label')<>p_input->>'label'
    OR p_input->>'label' ~ '[[:cntrl:]<>]' OR jsonb_typeof(p_input->'allowTasks')<>'boolean' THEN
    RAISE EXCEPTION 'ASSISTANT_INPUT_INVALID' USING ERRCODE='22023'; END IF;
  actor:=hon.assistant_owner_human(p_subject);
  ids:=hon.assistant_checked_schools(actor,org,p_input->'schoolIds');
  PERFORM pg_advisory_xact_lock(hashtextextended('assistant_connections:'||org::text,0));
  fp:=encode(sha256(convert_to(p_input::text,'UTF8')),'hex');
  prior:=hon.assistant_request_replay(org,school,actor,p_key,fp);
  IF prior IS NOT NULL THEN RETURN prior || jsonb_build_object('secretShown',false); END IF;
  -- Same count as approve: active connections and sign-ins started in the last 10 minutes (an abandoned sign-in never blocks).
  IF (SELECT count(*) FROM hon.assistant_connections x WHERE x.organization_id=org
      AND (x.status='ACTIVE' OR (x.status='PENDING' AND x.created_at>clock_timestamp()-interval '10 minutes')))>=50 THEN
    RAISE EXCEPTION 'ASSISTANT_CONNECTION_LIMIT' USING ERRCODE='54000'; END IF;
  INSERT INTO hon.assistant_connections(organization_id,owner_principal_id,method,label,allow_tasks,status,activated_at)
    VALUES(org,actor,'SECRET_LINK',p_input->>'label',(p_input->>'allowTasks')::boolean,'ACTIVE',clock_timestamp()) RETURNING id INTO c;
  INSERT INTO hon.assistant_connection_schools(connection_id,organization_id,school_id) SELECT c,org,x FROM unnest(ids) x;
  INSERT INTO hon.assistant_secret_links(connection_id,token_hash) VALUES(c,p_token_hash);
  response:=jsonb_build_object('connectionId',c);
  INSERT INTO hon.audit_events(organization_id,school_id,actor_principal_id,source,action_code,entity_type,entity_id,prior_state,next_state,result,request_id,correlation_id,occurred_at)
    VALUES(org,school,actor,'HUMAN_UI','assistant.connection.secret_link','ASSISTANT_CONNECTION',c,NULL,
      jsonb_build_object('label',p_input->>'label','allowTasks',(p_input->>'allowTasks')::boolean,'schoolIds',to_jsonb(ids)),'SUCCEEDED',p_request,p_correlation,now());
  INSERT INTO hon.assistant_connection_requests(organization_id,school_id,principal_id,idempotency_key,fingerprint,response) VALUES(org,school,actor,p_key,fp,response);
  RETURN response || jsonb_build_object('replayed',false,'secretShown',true);
END $$;

-- DISCONNECT (any live owner of one of its locations), ALLOW_TASKS / READ_ONLY and SET_LOCATIONS (secret address only; a live owner
-- of every old and new location). expectedVersion guards each change.
CREATE FUNCTION hon.manage_assistant_connection(p_subject text, p_input jsonb, p_key uuid, p_request uuid, p_correlation uuid) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE org uuid:=hon.current_organization_id(); school uuid:=hon.current_school_id(); actor uuid; fp text; prior jsonb; c hon.assistant_connections%ROWTYPE;
  v_action text; ids uuid[]; old uuid[]; x uuid; response jsonb; v_prior jsonb;
BEGIN
  v_action:=p_input->>'action';
  IF p_key IS NULL OR p_request IS NULL OR p_correlation IS NULL OR jsonb_typeof(p_input)<>'object'
    OR jsonb_typeof(p_input->'connectionId')<>'string' OR p_input->>'connectionId' !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
    OR jsonb_typeof(p_input->'expectedVersion')<>'number' OR p_input->>'expectedVersion' !~ '^[1-9][0-9]{0,8}$'
    OR v_action IS NULL OR v_action NOT IN ('DISCONNECT','ALLOW_TASKS','READ_ONLY','SET_LOCATIONS')
    OR (SELECT array_agg(k ORDER BY k) FROM jsonb_object_keys(p_input) k) IS DISTINCT FROM
      (CASE WHEN v_action='SET_LOCATIONS' THEN ARRAY['action','connectionId','expectedVersion','schoolIds'] ELSE ARRAY['action','connectionId','expectedVersion'] END) THEN
    RAISE EXCEPTION 'ASSISTANT_INPUT_INVALID' USING ERRCODE='22023'; END IF;
  actor:=hon.assistant_owner_human(p_subject);
  PERFORM pg_advisory_xact_lock(hashtextextended('assistant_connections:'||org::text,0));
  fp:=encode(sha256(convert_to(p_input::text,'UTF8')),'hex');
  prior:=hon.assistant_request_replay(org,school,actor,p_key,fp);
  IF prior IS NOT NULL THEN RETURN prior; END IF;
  SELECT * INTO c FROM hon.assistant_connections WHERE id=(p_input->>'connectionId')::uuid AND organization_id=org FOR UPDATE;
  -- A sign-in still waiting for its code can only be disconnected (which also makes its code useless).
  IF NOT FOUND OR (c.status='PENDING' AND v_action<>'DISCONNECT') THEN RAISE EXCEPTION 'ASSISTANT_CONNECTION_NOT_FOUND' USING ERRCODE='P0002'; END IF;
  SELECT array_agg(s.school_id) INTO old FROM hon.assistant_connection_schools s WHERE s.connection_id=c.id;
  IF v_action='DISCONNECT' THEN
    IF NOT EXISTS(SELECT 1 FROM unnest(old) o WHERE hon.assistant_owner_at(actor,org,o)) THEN RAISE EXCEPTION 'ASSISTANT_OWNER_REQUIRED' USING ERRCODE='42501'; END IF;
  ELSE
    FOREACH x IN ARRAY old LOOP
      IF NOT hon.assistant_owner_at(actor,org,x) THEN RAISE EXCEPTION 'ASSISTANT_OWNER_REQUIRED' USING ERRCODE='42501'; END IF;
    END LOOP;
  END IF;
  IF c.status='DISCONNECTED' THEN RAISE EXCEPTION 'ASSISTANT_CONNECTION_DISCONNECTED' USING ERRCODE='55000'; END IF;
  IF c.version<>(p_input->>'expectedVersion')::integer THEN RAISE EXCEPTION 'ASSISTANT_VERSION_CONFLICT' USING ERRCODE='40001'; END IF;
  v_prior:=jsonb_build_object('status',c.status,'allowTasks',c.allow_tasks,'schoolIds',to_jsonb(old));
  IF v_action='DISCONNECT' THEN
    PERFORM hon.assistant_disconnect(c.id,'OWNER',actor);
  ELSIF v_action IN ('ALLOW_TASKS','READ_ONLY') THEN
    IF c.allow_tasks=(v_action='ALLOW_TASKS') THEN RAISE EXCEPTION 'ASSISTANT_NO_CHANGE' USING ERRCODE='22023'; END IF;
    UPDATE hon.assistant_connections SET allow_tasks=(v_action='ALLOW_TASKS'), version=version+1 WHERE id=c.id;
  ELSE
    IF c.method<>'SECRET_LINK' THEN RAISE EXCEPTION 'ASSISTANT_SIGN_IN_AGAIN' USING ERRCODE='55000'; END IF;
    ids:=hon.assistant_checked_schools(actor,org,p_input->'schoolIds');
    IF (SELECT array_agg(i ORDER BY i) FROM unnest(ids) i) IS NOT DISTINCT FROM (SELECT array_agg(o ORDER BY o) FROM unnest(old) o) THEN
      RAISE EXCEPTION 'ASSISTANT_NO_CHANGE' USING ERRCODE='22023'; END IF;
    DELETE FROM hon.assistant_connection_schools WHERE connection_id=c.id AND school_id<>ALL(ids);
    INSERT INTO hon.assistant_connection_schools(connection_id,organization_id,school_id) SELECT c.id,org,i FROM unnest(ids) i ON CONFLICT DO NOTHING;
    UPDATE hon.assistant_connections SET version=version+1 WHERE id=c.id;
  END IF;
  response:=jsonb_build_object('action',v_action,'connection',hon.assistant_connection_json(c.id)-'recentActivity');
  INSERT INTO hon.audit_events(organization_id,school_id,actor_principal_id,source,action_code,entity_type,entity_id,prior_state,next_state,result,request_id,correlation_id,occurred_at)
    VALUES(org,school,actor,'HUMAN_UI','assistant.connection.'||lower(v_action),'ASSISTANT_CONNECTION',c.id,v_prior,
      response->'connection','SUCCEEDED',p_request,p_correlation,now());
  INSERT INTO hon.assistant_connection_requests(organization_id,school_id,principal_id,idempotency_key,fingerprint,response) VALUES(org,school,actor,p_key,fp,response);
  RETURN response || jsonb_build_object('replayed',false);
END $$;

-- A registered client and one of its return addresses, or NULL.
CREATE FUNCTION hon.assistant_client_for(p_client_id text, p_redirect text) RETURNS hon.assistant_oauth_clients
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
  SELECT o.* FROM hon.assistant_oauth_clients o WHERE o.client_id=p_client_id AND p_redirect=ANY(o.redirect_uris)
$$;

-- The consent page: who is asking and the locations the signed-in owner can share.
CREATE FUNCTION hon.read_assistant_consent(p_subject text, p_input jsonb) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE org uuid:=hon.current_organization_id(); school uuid:=hon.current_school_id(); actor uuid; o hon.assistant_oauth_clients%ROWTYPE;
BEGIN
  IF jsonb_typeof(p_input)<>'object' OR (SELECT array_agg(k ORDER BY k) FROM jsonb_object_keys(p_input) k) IS DISTINCT FROM ARRAY['clientId','redirectUri']
    OR jsonb_typeof(p_input->'clientId')<>'string' OR jsonb_typeof(p_input->'redirectUri')<>'string' THEN
    RAISE EXCEPTION 'ASSISTANT_INPUT_INVALID' USING ERRCODE='22023'; END IF;
  actor:=hon.assistant_owner_human(p_subject);
  o:=hon.assistant_client_for(p_input->>'clientId',p_input->>'redirectUri');
  IF o.id IS NULL THEN RAISE EXCEPTION 'ASSISTANT_CLIENT_UNKNOWN' USING ERRCODE='P0002'; END IF;
  RETURN jsonb_build_object('client',jsonb_build_object('name',o.client_name,'uri',o.client_uri,'registration',o.registration_kind,
      'redirectHost',substring(p_input->>'redirectUri' FROM '^https?://([^/:?#]+)')),
    'sessionSchoolId',school,
    'locations',coalesce((SELECT jsonb_agg(jsonb_build_object('schoolId',l.school_id,'name',l.name)) FROM hon.assistant_owner_locations(actor,org) l),'[]'::jsonb));
END $$;

-- Allow: a PENDING sign-in connection and a 5-minute single-use code (the API made the code and passes its hash). The
-- connection becomes ACTIVE when the assistant trades the code. A replay answers replayed (the API asks the owner to start again).
CREATE FUNCTION hon.approve_assistant_consent(p_subject text, p_input jsonb, p_code_hash text, p_key uuid, p_request uuid, p_correlation uuid) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE org uuid:=hon.current_organization_id(); school uuid:=hon.current_school_id(); actor uuid; fp text; prior jsonb; ids uuid[]; c uuid;
  o hon.assistant_oauth_clients%ROWTYPE; response jsonb;
BEGIN
  IF p_key IS NULL OR p_request IS NULL OR p_correlation IS NULL OR p_code_hash IS NULL OR p_code_hash !~ '^[0-9a-f]{64}$'
    OR jsonb_typeof(p_input)<>'object' OR (SELECT array_agg(k ORDER BY k) FROM jsonb_object_keys(p_input) k) IS DISTINCT FROM
      ARRAY['allowTasks','clientId','codeChallenge','redirectUri','schoolIds']
    OR jsonb_typeof(p_input->'clientId')<>'string' OR jsonb_typeof(p_input->'redirectUri')<>'string'
    OR jsonb_typeof(p_input->'codeChallenge')<>'string' OR p_input->>'codeChallenge' !~ '^[A-Za-z0-9_-]{43}$'
    OR jsonb_typeof(p_input->'allowTasks')<>'boolean' THEN
    RAISE EXCEPTION 'ASSISTANT_INPUT_INVALID' USING ERRCODE='22023'; END IF;
  actor:=hon.assistant_owner_human(p_subject);
  ids:=hon.assistant_checked_schools(actor,org,p_input->'schoolIds');
  o:=hon.assistant_client_for(p_input->>'clientId',p_input->>'redirectUri');
  IF o.id IS NULL THEN RAISE EXCEPTION 'ASSISTANT_CLIENT_UNKNOWN' USING ERRCODE='P0002'; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('assistant_connections:'||org::text,0));
  fp:=encode(sha256(convert_to(p_input::text,'UTF8')),'hex');
  prior:=hon.assistant_request_replay(org,school,actor,p_key,fp);
  IF prior IS NOT NULL THEN RETURN prior; END IF;
  IF (SELECT count(*) FROM hon.assistant_connections x WHERE x.organization_id=org
      AND (x.status='ACTIVE' OR (x.status='PENDING' AND x.created_at>clock_timestamp()-interval '10 minutes')))>=50 THEN
    RAISE EXCEPTION 'ASSISTANT_CONNECTION_LIMIT' USING ERRCODE='54000'; END IF;
  INSERT INTO hon.assistant_connections(organization_id,owner_principal_id,method,oauth_client_id,label,allow_tasks,status)
    VALUES(org,actor,'OAUTH',o.id,o.client_name,(p_input->>'allowTasks')::boolean,'PENDING') RETURNING id INTO c;
  INSERT INTO hon.assistant_connection_schools(connection_id,organization_id,school_id) SELECT c,org,x FROM unnest(ids) x;
  INSERT INTO hon.assistant_oauth_codes(code_hash,connection_id,client_row_id,redirect_uri,code_challenge,expires_at)
    VALUES(p_code_hash,c,o.id,p_input->>'redirectUri',p_input->>'codeChallenge',clock_timestamp()+interval '5 minutes');
  response:=jsonb_build_object('connectionId',c);
  INSERT INTO hon.audit_events(organization_id,school_id,actor_principal_id,source,action_code,entity_type,entity_id,prior_state,next_state,result,request_id,correlation_id,occurred_at)
    VALUES(org,school,actor,'HUMAN_UI','assistant.connection.consent','ASSISTANT_CONNECTION',c,NULL,
      jsonb_build_object('client',o.client_name,'allowTasks',(p_input->>'allowTasks')::boolean,'schoolIds',to_jsonb(ids)),'SUCCEEDED',p_request,p_correlation,now());
  INSERT INTO hon.assistant_connection_requests(organization_id,school_id,principal_id,idempotency_key,fingerprint,response) VALUES(org,school,actor,p_key,fp,response);
  RETURN response || jsonb_build_object('replayed',false);
END $$;

-- ---------- OAuth (no session) ----------

-- A return address: https on an allowed host (exact), or http on localhost / 127.0.0.1 for desktop apps; no fragment.
CREATE FUNCTION hon.assistant_redirect_ok(p_uri text, p_hosts text[]) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,hon AS $$
  SELECT p_uri IS NOT NULL AND length(p_uri) BETWEEN 10 AND 500 AND p_uri !~ '[[:space:][:cntrl:]#\\]'
    AND ((p_uri ~ '^https://[a-z0-9.-]+(:[0-9]{1,5})?(/|$)' AND lower(substring(p_uri FROM '^https://([a-z0-9.-]+)'))=ANY(p_hosts))
      OR p_uri ~ '^http://(localhost|127\.0\.0\.1)(:[0-9]{1,5})?(/|$)')
$$;

-- Register (DCR: a new client id; CIMD: the metadata document's https address is the client id, its host must be allowed, and a
-- newer document replaces the stored name and return addresses). At most 500 new DCR clients an hour across HON.
CREATE FUNCTION hon.register_assistant_oauth_client(p_input jsonb, p_allowed_hosts text[]) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE v_kind text:=p_input->>'kind'; v_id text; uris text[]; o hon.assistant_oauth_clients%ROWTYPE; hosts text[];
BEGIN
  SELECT array_agg(lower(h)) INTO hosts FROM unnest(p_allowed_hosts) h WHERE h ~ '^[a-z0-9.-]{3,200}$';
  IF hosts IS NULL OR cardinality(hosts)<>cardinality(p_allowed_hosts) OR cardinality(hosts)>30
    OR jsonb_typeof(p_input)<>'object' OR (SELECT array_agg(k ORDER BY k) FROM jsonb_object_keys(p_input) k) IS DISTINCT FROM
      ARRAY['clientId','clientName','clientUri','kind','redirectUris']
    OR v_kind IS NULL OR v_kind NOT IN ('DCR','CIMD')
    OR jsonb_typeof(p_input->'clientName')<>'string' OR length(btrim(p_input->>'clientName')) NOT BETWEEN 1 AND 100 OR p_input->>'clientName' ~ '[[:cntrl:]<>]'
    OR (jsonb_typeof(p_input->'clientUri')<>'null' AND (jsonb_typeof(p_input->'clientUri')<>'string' OR length(p_input->>'clientUri')>500
      OR p_input->>'clientUri' !~ '^https://[a-z0-9.-]+(:[0-9]{1,5})?(/[^[:space:][:cntrl:]<>"]*)?$'))
    OR jsonb_typeof(p_input->'redirectUris')<>'array' OR jsonb_array_length(p_input->'redirectUris') NOT BETWEEN 1 AND 10
    OR EXISTS(SELECT 1 FROM jsonb_array_elements(p_input->'redirectUris') e WHERE jsonb_typeof(e)<>'string' OR NOT hon.assistant_redirect_ok(e#>>'{}',hosts))
    OR (v_kind='DCR' AND jsonb_typeof(p_input->'clientId')<>'null')
    OR (v_kind='CIMD' AND (jsonb_typeof(p_input->'clientId')<>'string' OR length(p_input->>'clientId')>500
      OR p_input->>'clientId' !~ '^https://[a-z0-9.-]+(:[0-9]{1,5})?/[^[:space:][:cntrl:]#<>"]*$'
      OR lower(substring(p_input->>'clientId' FROM '^https://([a-z0-9.-]+)'))<>ALL(hosts))) THEN
    RETURN jsonb_build_object('ok',false,'error','invalid_client_metadata'); END IF;
  SELECT array_agg(DISTINCT e#>>'{}') INTO uris FROM jsonb_array_elements(p_input->'redirectUris') e;
  IF v_kind='DCR' THEN
    PERFORM pg_advisory_xact_lock(hashtextextended('assistant_oauth_clients',0));
    IF (SELECT count(*) FROM hon.assistant_oauth_clients x WHERE x.registration_kind='DCR' AND x.created_at>clock_timestamp()-interval '1 hour')>=500 THEN
      RETURN jsonb_build_object('ok',false,'error','temporarily_unavailable'); END IF;
    v_id:='hon_'||encode(public.gen_random_bytes(18),'hex');
    INSERT INTO hon.assistant_oauth_clients(client_id,registration_kind,client_name,client_uri,redirect_uris)
      VALUES(v_id,'DCR',btrim(p_input->>'clientName'),p_input->>'clientUri',uris) RETURNING * INTO o;
  ELSE
    INSERT INTO hon.assistant_oauth_clients(client_id,registration_kind,client_name,client_uri,redirect_uris)
      VALUES(p_input->>'clientId','CIMD',btrim(p_input->>'clientName'),p_input->>'clientUri',uris)
      ON CONFLICT (client_id) DO UPDATE SET client_name=EXCLUDED.client_name, client_uri=EXCLUDED.client_uri, redirect_uris=EXCLUDED.redirect_uris,
        updated_at=clock_timestamp() WHERE hon.assistant_oauth_clients.registration_kind='CIMD'
      RETURNING * INTO o;
    IF o.id IS NULL THEN RETURN jsonb_build_object('ok',false,'error','invalid_client_metadata'); END IF;
  END IF;
  RETURN jsonb_build_object('ok',true,'clientId',o.client_id,'clientName',o.client_name,'redirectUris',to_jsonb(o.redirect_uris),
    'issuedAt',extract(epoch FROM o.created_at)::bigint);
END $$;

-- Trade a code for tokens. The API passes S256(verifier) as p_input.verifierChallenge. A second use of a code disconnects.
CREATE FUNCTION hon.exchange_assistant_oauth_code(p_input jsonb) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE k hon.assistant_oauth_codes%ROWTYPE; c hon.assistant_connections%ROWTYPE; o hon.assistant_oauth_clients%ROWTYPE;
BEGIN
  IF jsonb_typeof(p_input)<>'object' OR (SELECT array_agg(x ORDER BY x) FROM jsonb_object_keys(p_input) x) IS DISTINCT FROM
      ARRAY['accessHash','clientId','codeHash','redirectUri','refreshHash','verifierChallenge']
    OR EXISTS(SELECT 1 FROM unnest(ARRAY['accessHash','codeHash','refreshHash']) h WHERE jsonb_typeof(p_input->h)<>'string' OR p_input->>h !~ '^[0-9a-f]{64}$')
    OR p_input->>'accessHash'=p_input->>'refreshHash'
    OR jsonb_typeof(p_input->'clientId')<>'string' OR jsonb_typeof(p_input->'redirectUri')<>'string'
    OR jsonb_typeof(p_input->'verifierChallenge')<>'string' OR p_input->>'verifierChallenge' !~ '^[A-Za-z0-9_-]{43}$' THEN
    RETURN jsonb_build_object('ok',false,'error','invalid_request'); END IF;
  SELECT * INTO k FROM hon.assistant_oauth_codes WHERE code_hash=p_input->>'codeHash' FOR UPDATE;
  IF NOT FOUND THEN RETURN jsonb_build_object('ok',false,'error','invalid_grant'); END IF;
  SELECT * INTO c FROM hon.assistant_connections WHERE id=k.connection_id FOR UPDATE;
  IF k.used_at IS NOT NULL THEN
    PERFORM hon.assistant_disconnect(c.id,'CODE_REUSED',NULL);
    RETURN jsonb_build_object('ok',false,'error','invalid_grant');
  END IF;
  SELECT * INTO o FROM hon.assistant_oauth_clients WHERE id=k.client_row_id;
  UPDATE hon.assistant_oauth_codes SET used_at=clock_timestamp() WHERE code_hash=k.code_hash;
  IF o.client_id<>p_input->>'clientId' OR k.redirect_uri<>p_input->>'redirectUri' OR k.code_challenge<>p_input->>'verifierChallenge'
    OR k.expires_at<=clock_timestamp() OR c.status<>'PENDING' THEN
    RETURN jsonb_build_object('ok',false,'error','invalid_grant'); END IF;
  UPDATE hon.assistant_connections SET status='ACTIVE', activated_at=clock_timestamp(), version=version+1 WHERE id=c.id;
  INSERT INTO hon.assistant_oauth_tokens(token_hash,connection_id,kind,expires_at) VALUES
    (p_input->>'accessHash',c.id,'ACCESS',clock_timestamp()+interval '1 hour'),
    (p_input->>'refreshHash',c.id,'REFRESH',clock_timestamp()+interval '30 days');
  RETURN jsonb_build_object('ok',true,'connectionId',c.id,'expiresIn',3600,'scope',CASE WHEN c.allow_tasks THEN 'school.read tasks.write' ELSE 'school.read' END);
END $$;

-- Rotate: a live refresh token of an ACTIVE connection of the same client gives a new pair; the old pair is revoked. A revoked
-- refresh token used again disconnects (it was stolen or replayed).
CREATE FUNCTION hon.refresh_assistant_oauth_token(p_input jsonb) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE t hon.assistant_oauth_tokens%ROWTYPE; c hon.assistant_connections%ROWTYPE;
BEGIN
  IF jsonb_typeof(p_input)<>'object' OR (SELECT array_agg(x ORDER BY x) FROM jsonb_object_keys(p_input) x) IS DISTINCT FROM
      ARRAY['accessHash','clientId','newRefreshHash','refreshHash']
    OR EXISTS(SELECT 1 FROM unnest(ARRAY['accessHash','newRefreshHash','refreshHash']) h WHERE jsonb_typeof(p_input->h)<>'string' OR p_input->>h !~ '^[0-9a-f]{64}$')
    OR p_input->>'accessHash'=p_input->>'newRefreshHash' OR jsonb_typeof(p_input->'clientId')<>'string' THEN
    RETURN jsonb_build_object('ok',false,'error','invalid_request'); END IF;
  SELECT * INTO t FROM hon.assistant_oauth_tokens WHERE token_hash=p_input->>'refreshHash' AND kind='REFRESH';
  IF NOT FOUND THEN RETURN jsonb_build_object('ok',false,'error','invalid_grant'); END IF;
  SELECT * INTO c FROM hon.assistant_connections WHERE id=t.connection_id FOR UPDATE;
  SELECT * INTO t FROM hon.assistant_oauth_tokens WHERE token_hash=t.token_hash FOR UPDATE;
  IF (SELECT o.client_id FROM hon.assistant_oauth_clients o WHERE o.id=c.oauth_client_id) IS DISTINCT FROM p_input->>'clientId' THEN
    RETURN jsonb_build_object('ok',false,'error','invalid_grant'); END IF;
  IF t.revoked_at IS NOT NULL THEN
    PERFORM hon.assistant_disconnect(c.id,'REFRESH_REUSED',NULL);
    RETURN jsonb_build_object('ok',false,'error','invalid_grant'); END IF;
  IF c.status<>'ACTIVE' OR t.expires_at<=clock_timestamp() THEN RETURN jsonb_build_object('ok',false,'error','invalid_grant'); END IF;
  UPDATE hon.assistant_oauth_tokens SET revoked_at=clock_timestamp() WHERE connection_id=c.id AND revoked_at IS NULL;
  INSERT INTO hon.assistant_oauth_tokens(token_hash,connection_id,kind,expires_at) VALUES
    (p_input->>'accessHash',c.id,'ACCESS',clock_timestamp()+interval '1 hour'),
    (p_input->>'newRefreshHash',c.id,'REFRESH',clock_timestamp()+interval '30 days');
  DELETE FROM hon.assistant_oauth_tokens WHERE connection_id=c.id AND revoked_at<clock_timestamp()-interval '31 days';
  RETURN jsonb_build_object('ok',true,'connectionId',c.id,'expiresIn',3600,'scope',CASE WHEN c.allow_tasks THEN 'school.read tasks.write' ELSE 'school.read' END);
END $$;

-- ---------- calls (no session) ----------

-- The ACTIVE connection a credential names, or NULL. BEARER: a live access token; SECRET_LINK: a secret address.
CREATE FUNCTION hon.assistant_connection_for(p_kind text, p_hash text) RETURNS uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
  SELECT c.id FROM hon.assistant_connections c JOIN hon.organizations g ON g.id=c.organization_id AND g.status='ACTIVE'
  WHERE c.status='ACTIVE' AND p_hash ~ '^[0-9a-f]{64}$' AND (
    (p_kind='BEARER' AND c.method='OAUTH' AND EXISTS(SELECT 1 FROM hon.assistant_oauth_tokens t WHERE t.token_hash=p_hash AND t.connection_id=c.id
      AND t.kind='ACCESS' AND t.revoked_at IS NULL AND t.expires_at>clock_timestamp()))
    OR (p_kind='SECRET_LINK' AND c.method='SECRET_LINK' AND EXISTS(SELECT 1 FROM hon.assistant_secret_links s WHERE s.token_hash=p_hash AND s.connection_id=c.id)))
$$;

-- The locations a connection may read right now: in the connection, ACTIVE, and the connecting owner still a live owner there.
CREATE FUNCTION hon.assistant_live_locations(p_connection uuid) RETURNS TABLE(school_id uuid, name text, timezone text)
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
  SELECT s.id, s.name, s.timezone FROM hon.assistant_connections c JOIN hon.assistant_connection_schools x ON x.connection_id=c.id
  JOIN hon.schools s ON s.id=x.school_id AND s.organization_id=c.organization_id AND s.status='ACTIVE'
  WHERE c.id=p_connection AND hon.assistant_owner_at(c.owner_principal_id,c.organization_id,s.id)
    -- A suspended organization, or one outside its entitlement window, has no location an assistant can read.
    AND coalesce((hon.saas_entitlement_json(c.organization_id)->>'inEffect')::boolean,false)
  ORDER BY s.created_at, s.id
$$;

-- What an assistant sees at initialize and tools/list (not counted, not logged).
CREATE FUNCTION hon.read_assistant_session(p_kind text, p_hash text) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE c hon.assistant_connections%ROWTYPE;
BEGIN
  SELECT * INTO c FROM hon.assistant_connections WHERE id=hon.assistant_connection_for(p_kind,p_hash);
  IF NOT FOUND THEN RETURN jsonb_build_object('ok',false,'error','UNAUTHORIZED'); END IF;
  RETURN jsonb_build_object('ok',true,'label',c.label,'allowTasks',c.allow_tasks,
    'locations',coalesce((SELECT jsonb_agg(jsonb_build_object('location',l.school_id,'name',l.name,'timezone',l.timezone)) FROM hon.assistant_live_locations(c.id) l),'[]'::jsonb));
END $$;

-- Tool helpers: paging and dates.
CREATE FUNCTION hon.assistant_page(p jsonb) RETURNS integer[]
LANGUAGE plpgsql IMMUTABLE SET search_path=pg_catalog,hon AS $$
DECLARE o integer:=0; l integer:=25;
BEGIN
  IF p ? 'cursor' AND jsonb_typeof(p->'cursor')<>'null' THEN
    IF jsonb_typeof(p->'cursor')<>'string' OR p->>'cursor' !~ '^[0-9]{1,5}$' THEN RAISE EXCEPTION 'ASSISTANT_ARGUMENTS_INVALID' USING ERRCODE='22023'; END IF;
    o:=(p->>'cursor')::integer; END IF;
  IF p ? 'limit' AND jsonb_typeof(p->'limit')<>'null' THEN
    IF jsonb_typeof(p->'limit')<>'number' OR p->>'limit' !~ '^[1-9][0-9]?$' OR (p->>'limit')::integer>50 THEN RAISE EXCEPTION 'ASSISTANT_ARGUMENTS_INVALID' USING ERRCODE='22023'; END IF;
    l:=(p->>'limit')::integer; END IF;
  RETURN ARRAY[o,l];
END $$;
CREATE FUNCTION hon.assistant_date(p jsonb, k text, dflt date) RETURNS date
LANGUAGE plpgsql IMMUTABLE SET search_path=pg_catalog,hon AS $$
BEGIN
  IF NOT p ? k OR jsonb_typeof(p->k)='null' THEN RETURN dflt; END IF;
  IF jsonb_typeof(p->k)<>'string' OR p->>k !~ '^20[0-9]{2}-(0[1-9]|1[0-2])-(0[1-9]|[12][0-9]|3[01])$' THEN RAISE EXCEPTION 'ASSISTANT_ARGUMENTS_INVALID' USING ERRCODE='22023'; END IF;
  RETURN to_date(p->>k,'YYYY-MM-DD');
EXCEPTION WHEN datetime_field_overflow OR invalid_datetime_format THEN RAISE EXCEPTION 'ASSISTANT_ARGUMENTS_INVALID' USING ERRCODE='22023';
END $$;
CREATE FUNCTION hon.assistant_local(p_at timestamptz, p_tz text) RETURNS text
LANGUAGE sql STABLE SET search_path=pg_catalog,hon AS $$
  SELECT CASE WHEN p_at IS NULL THEN NULL ELSE to_char(p_at AT TIME ZONE p_tz,'YYYY-MM-DD"T"HH24:MI') END
$$;

-- One tool's answer at one location. Arguments were checked for their keys by the caller; values are checked here.
CREATE FUNCTION hon.assistant_tool_read(p_tool text, org uuid, school uuid, tz text, p jsonb) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE pg integer[]; today date:=(clock_timestamp() AT TIME ZONE tz)::date; f date; t date; q text; n integer; v_status text; out jsonb; total bigint;
  month_start timestamptz:=date_trunc('month',clock_timestamp() AT TIME ZONE tz) AT TIME ZONE tz;
BEGIN
  IF p_tool NOT IN ('school_overview','list_membership_plans') THEN pg:=hon.assistant_page(p); END IF;
  IF p_tool='school_overview' THEN
    RETURN hon.school_dashboard_kpis(org,school,tz,month_start,clock_timestamp()) || jsonb_build_object(
      'period',jsonb_build_object('from',to_char(month_start AT TIME ZONE tz,'YYYY-MM-DD'),'to',to_char(today,'YYYY-MM-DD')),
      'openLeads',(SELECT count(*) FROM hon.crm_leads l WHERE l.organization_id=org AND l.school_id=school AND l.status='OPEN'),
      'newLeadsThisMonth',(SELECT count(*) FROM hon.crm_leads l WHERE l.organization_id=org AND l.school_id=school AND l.created_at>=month_start),
      'classesNext7Days',(SELECT count(*) FROM hon.class_sessions s WHERE s.organization_id=org AND s.school_id=school AND s.status IN ('SCHEDULED','COMPLETED')
        AND s.starts_at>=(today::timestamp AT TIME ZONE tz) AND s.starts_at<((today+7)::timestamp AT TIME ZONE tz)),
      'attendanceLast30Days',(SELECT count(*) FROM hon.attendance_records a JOIN hon.class_sessions s ON s.id=a.class_session_id AND s.organization_id=org AND s.school_id=school
        WHERE a.organization_id=org AND a.school_id=school AND a.status IN ('PRESENT','LATE','MAKEUP') AND s.starts_at>=clock_timestamp()-interval '30 days' AND s.starts_at<=clock_timestamp()),
      'openTasks',(SELECT count(*) FROM hon.contact_tasks k WHERE k.organization_id=org AND k.school_id=school AND k.status='OPEN'),
      'membersNotSeen14Days',(SELECT count(*) FROM hon.assistant_not_seen(org,school,14)),
      'moneyNote','income is money collected in the period, in minor units (cents) per currency');
  ELSIF p_tool='search_contacts' THEN
    IF p ? 'query' AND jsonb_typeof(p->'query')<>'null' AND (jsonb_typeof(p->'query')<>'string' OR length(p->>'query') NOT BETWEEN 1 AND 100) THEN
      RAISE EXCEPTION 'ASSISTANT_ARGUMENTS_INVALID' USING ERRCODE='22023'; END IF;
    IF p ? 'kind' AND jsonb_typeof(p->'kind')<>'null' AND (p->>'kind' IS NULL OR p->>'kind' NOT IN ('STUDENT','TRIAL','PROSPECT','INACTIVE','OTHER')) THEN
      RAISE EXCEPTION 'ASSISTANT_ARGUMENTS_INVALID' USING ERRCODE='22023'; END IF;
    q:='%'||replace(replace(replace(lower(btrim(coalesce(p->>'query',''))),'\','\\'),'%','\%'),'_','\_')||'%';
    WITH rows AS (
      SELECT x.id, x.given_name, x.family_name, x.email, x.phone_e164, c.segment, c.plan_name, c.program_name, c.ends_at,
        EXISTS(SELECT 1 FROM hon.school_demo_data_rows d WHERE d.table_name='people' AND d.row_id=x.id) AS sample
      FROM hon.school_contact_facts(org,school,clock_timestamp()) c JOIN hon.people x ON x.id=c.person_id AND x.organization_id=org AND x.school_id=school
      WHERE NOT EXISTS(SELECT 1 FROM hon.school_contact_archives a WHERE a.person_id=x.id AND a.organization_id=org AND a.school_id=school AND a.restored_at IS NULL)
        AND (p->>'kind' IS NULL OR c.segment=p->>'kind')
        AND (q='%%' OR lower(x.given_name||' '||x.family_name) LIKE q OR lower(coalesce(x.email::text,'')) LIKE q
          OR (regexp_replace(coalesce(p->>'query',''),'[^0-9]','','g')<>'' AND regexp_replace(coalesce(x.phone_e164,''),'[^0-9]','','g')
            LIKE '%'||regexp_replace(p->>'query','[^0-9]','','g')||'%')))
    SELECT coalesce(jsonb_agg(r.j ORDER BY r.o),'[]'::jsonb) INTO out FROM (
      SELECT row_number() OVER (ORDER BY lower(z.family_name),lower(z.given_name),z.id) o,
        jsonb_build_object('personId',z.id,'name',z.given_name||' '||z.family_name,'kind',z.segment,'email',z.email,'phone',z.phone_e164,
          'membershipPlan',z.plan_name,'program',z.program_name,'membershipEndsAt',hon.assistant_local(z.ends_at,tz),'sample',z.sample) j
      FROM rows z) r WHERE r.o>pg[1] AND r.o<=pg[1]+pg[2];
    total:=(SELECT count(*) FROM hon.school_contact_facts(org,school,clock_timestamp()) c JOIN hon.people x ON x.id=c.person_id AND x.organization_id=org AND x.school_id=school
      WHERE NOT EXISTS(SELECT 1 FROM hon.school_contact_archives a WHERE a.person_id=x.id AND a.organization_id=org AND a.school_id=school AND a.restored_at IS NULL)
        AND (p->>'kind' IS NULL OR c.segment=p->>'kind')
        AND (q='%%' OR lower(x.given_name||' '||x.family_name) LIKE q OR lower(coalesce(x.email::text,'')) LIKE q
          OR (regexp_replace(coalesce(p->>'query',''),'[^0-9]','','g')<>'' AND regexp_replace(coalesce(x.phone_e164,''),'[^0-9]','','g')
            LIKE '%'||regexp_replace(p->>'query','[^0-9]','','g')||'%')));
    RETURN jsonb_build_object('contacts',out,'total',total,'nextCursor',CASE WHEN pg[1]+pg[2]<total THEN (pg[1]+pg[2])::text END);
  ELSIF p_tool='list_memberships' THEN
    IF p ? 'state' AND jsonb_typeof(p->'state')<>'null' AND (p->>'state' IS NULL OR p->>'state' NOT IN ('ACTIVE','FROZEN','CANCELLATION_PENDING','CANCELLED','EXPIRED')) THEN
      RAISE EXCEPTION 'ASSISTANT_ARGUMENTS_INVALID' USING ERRCODE='22023'; END IF;
    SELECT count(*) INTO total FROM hon.memberships m WHERE m.organization_id=org AND m.school_id=school AND m.state<>'DRAFT' AND (p->>'state' IS NULL OR m.state::text=p->>'state');
    SELECT coalesce(jsonb_agg(r.j ORDER BY r.o),'[]'::jsonb) INTO out FROM (
      SELECT row_number() OVER (ORDER BY m.term_started_at DESC NULLS LAST, m.created_at DESC, m.id) o,
        jsonb_build_object('membershipId',m.id,'personId',x.id,'student',x.given_name||' '||x.family_name,'plan',coalesce(v.display_name,m.plan_code),
          'program',g.name,'state',m.state,'termStartsAt',hon.assistant_local(m.term_started_at,tz),'termEndsAt',hon.assistant_local(m.term_ends_at,tz)) j
      FROM hon.memberships m JOIN hon.people x ON x.id=m.participant_person_id
      LEFT JOIN hon.membership_plan_selections s ON s.membership_id=m.id AND s.organization_id=org AND s.school_id=school
      LEFT JOIN hon.membership_plan_versions v ON v.plan_id=s.plan_id AND v.version=s.plan_version AND v.organization_id=org AND v.school_id=school
      LEFT JOIN hon.programs g ON g.id=v.program_id AND g.organization_id=org AND g.school_id=school
      WHERE m.organization_id=org AND m.school_id=school AND m.state<>'DRAFT' AND (p->>'state' IS NULL OR m.state::text=p->>'state')) r
    WHERE r.o>pg[1] AND r.o<=pg[1]+pg[2];
    RETURN jsonb_build_object('memberships',out,'total',total,'nextCursor',CASE WHEN pg[1]+pg[2]<total THEN (pg[1]+pg[2])::text END);
  ELSIF p_tool='list_membership_plans' THEN
    RETURN jsonb_build_object('plans',coalesce((SELECT jsonb_agg(jsonb_build_object('planId',mp.id,'code',mp.plan_code,'name',v.display_name,'description',v.description,
        'program',g.name,'availability',v.availability,'priceMinor',v.price_minor,'currency',v.currency,'billingFrequency',v.billing_frequency,
        'termKind',v.term_kind,'termMonths',v.term_months) ORDER BY v.availability, lower(v.display_name), mp.id)
      FROM hon.membership_plans mp JOIN hon.membership_plan_versions v ON v.plan_id=mp.id AND v.version=mp.current_version AND v.organization_id=org AND v.school_id=school
      LEFT JOIN hon.programs g ON g.id=v.program_id AND g.organization_id=org AND g.school_id=school
      WHERE mp.organization_id=org AND mp.school_id=school),'[]'::jsonb),'moneyNote','priceMinor is in minor units (cents)');
  ELSIF p_tool IN ('list_classes','list_attendance') THEN
    f:=hon.assistant_date(p,'from',CASE WHEN p_tool='list_classes' THEN today ELSE today-6 END);
    t:=hon.assistant_date(p,'to',CASE WHEN p_tool='list_classes' THEN today+6 ELSE today END);
    IF t<f OR t-f>30 THEN RAISE EXCEPTION 'ASSISTANT_ARGUMENTS_INVALID' USING ERRCODE='22023'; END IF;
    IF p_tool='list_classes' THEN
      SELECT count(*) INTO total FROM hon.class_sessions s WHERE s.organization_id=org AND s.school_id=school AND s.status<>'DRAFT'
        AND s.starts_at>=(f::timestamp AT TIME ZONE tz) AND s.starts_at<((t+1)::timestamp AT TIME ZONE tz);
      SELECT coalesce(jsonb_agg(r.j ORDER BY r.o),'[]'::jsonb) INTO out FROM (
        SELECT row_number() OVER (ORDER BY s.starts_at, s.id) o,
          jsonb_build_object('classId',s.id,'name',s.name,'program',g.name,'startsAt',hon.assistant_local(s.starts_at,tz),'endsAt',hon.assistant_local(s.ends_at,tz),
            'room',s.room_name,'capacity',s.capacity,'status',s.status,
            'booked',(SELECT count(*) FROM hon.class_bookings b WHERE b.class_session_id=s.id AND b.organization_id=org AND b.school_id=school AND b.status IN ('BOOKED','CHECKED_IN')),
            'attended',(SELECT count(*) FROM hon.attendance_records a WHERE a.class_session_id=s.id AND a.organization_id=org AND a.school_id=school AND a.status IN ('PRESENT','LATE','MAKEUP'))) j
        FROM hon.class_sessions s JOIN hon.programs g ON g.id=s.program_id AND g.organization_id=org AND g.school_id=school
        WHERE s.organization_id=org AND s.school_id=school AND s.status<>'DRAFT'
          AND s.starts_at>=(f::timestamp AT TIME ZONE tz) AND s.starts_at<((t+1)::timestamp AT TIME ZONE tz)) r
      WHERE r.o>pg[1] AND r.o<=pg[1]+pg[2];
      RETURN jsonb_build_object('classes',out,'from',f,'to',t,'timezone',tz,'total',total,'nextCursor',CASE WHEN pg[1]+pg[2]<total THEN (pg[1]+pg[2])::text END);
    END IF;
    SELECT count(*) INTO total FROM hon.attendance_records a JOIN hon.class_sessions s ON s.id=a.class_session_id AND s.organization_id=org AND s.school_id=school
      WHERE a.organization_id=org AND a.school_id=school AND s.starts_at>=(f::timestamp AT TIME ZONE tz) AND s.starts_at<((t+1)::timestamp AT TIME ZONE tz);
    SELECT coalesce(jsonb_agg(r.j ORDER BY r.o),'[]'::jsonb) INTO out FROM (
      SELECT row_number() OVER (ORDER BY s.starts_at DESC, s.id, lower(x.family_name), x.id) o,
        jsonb_build_object('classId',s.id,'class',s.name,'classStartsAt',hon.assistant_local(s.starts_at,tz),'personId',x.id,
          'student',x.given_name||' '||x.family_name,'status',a.status) j
      FROM hon.attendance_records a JOIN hon.class_sessions s ON s.id=a.class_session_id AND s.organization_id=org AND s.school_id=school
      JOIN hon.student_profiles sp ON sp.id=a.student_profile_id AND sp.organization_id=org AND sp.school_id=school
      JOIN hon.people x ON x.id=sp.person_id
      WHERE a.organization_id=org AND a.school_id=school AND s.starts_at>=(f::timestamp AT TIME ZONE tz) AND s.starts_at<((t+1)::timestamp AT TIME ZONE tz)) r
    WHERE r.o>pg[1] AND r.o<=pg[1]+pg[2];
    RETURN jsonb_build_object('attendance',out,'from',f,'to',t,'timezone',tz,'total',total,'nextCursor',CASE WHEN pg[1]+pg[2]<total THEN (pg[1]+pg[2])::text END);
  ELSIF p_tool='members_not_seen' THEN
    n:=14;
    IF p ? 'days' AND jsonb_typeof(p->'days')<>'null' THEN
      IF jsonb_typeof(p->'days')<>'number' OR p->>'days' !~ '^[0-9]{1,3}$' OR (p->>'days')::integer NOT BETWEEN 7 AND 120 THEN
        RAISE EXCEPTION 'ASSISTANT_ARGUMENTS_INVALID' USING ERRCODE='22023'; END IF;
      n:=(p->>'days')::integer; END IF;
    SELECT count(*) INTO total FROM hon.assistant_not_seen(org,school,n);
    SELECT coalesce(jsonb_agg(r.j ORDER BY r.o),'[]'::jsonb) INTO out FROM (
      SELECT row_number() OVER (ORDER BY z.last_seen NULLS FIRST, lower(x.family_name), x.id) o,
        jsonb_build_object('personId',x.id,'student',x.given_name||' '||x.family_name,'lastSeen',hon.assistant_local(z.last_seen,tz),
          'daysSinceLastSeen',CASE WHEN z.last_seen IS NULL THEN NULL ELSE today-(z.last_seen AT TIME ZONE tz)::date END,'membershipPlan',z.plan_name,'phone',x.phone_e164,'email',x.email) j
      FROM hon.assistant_not_seen(org,school,n) z JOIN hon.people x ON x.id=z.person_id) r
    WHERE r.o>pg[1] AND r.o<=pg[1]+pg[2];
    RETURN jsonb_build_object('members',out,'days',n,'total',total,'nextCursor',CASE WHEN pg[1]+pg[2]<total THEN (pg[1]+pg[2])::text END);
  ELSIF p_tool='list_invoices' THEN
    IF p ? 'status' AND jsonb_typeof(p->'status')<>'null' AND (p->>'status' IS NULL OR p->>'status' NOT IN ('OPEN','PAID','VOID','UNCOLLECTIBLE')) THEN
      RAISE EXCEPTION 'ASSISTANT_ARGUMENTS_INVALID' USING ERRCODE='22023'; END IF;
    SELECT count(*) INTO total FROM hon.invoices i WHERE i.organization_id=org AND i.school_id=school AND i.status<>'DRAFT' AND (p->>'status' IS NULL OR i.status::text=p->>'status');
    SELECT coalesce(jsonb_agg(r.j ORDER BY r.o),'[]'::jsonb) INTO out FROM (
      SELECT row_number() OVER (ORDER BY i.created_at DESC, i.id) o,
        jsonb_build_object('invoiceId',i.id,'payerPersonId',x.id,'payer',x.given_name||' '||x.family_name,
          'student',(SELECT y.given_name||' '||y.family_name FROM hon.memberships m JOIN hon.people y ON y.id=m.participant_person_id WHERE m.id=i.membership_id),
          'status',i.status,'totalMinor',i.total_minor,'currency',i.currency,'dueAt',hon.assistant_local(i.due_at,tz),'createdAt',hon.assistant_local(i.created_at,tz)) j
      FROM hon.invoices i JOIN hon.billing_accounts b ON b.id=i.billing_account_id AND b.organization_id=org AND b.school_id=school
      JOIN hon.people x ON x.id=b.responsible_person_id
      WHERE i.organization_id=org AND i.school_id=school AND i.status<>'DRAFT' AND (p->>'status' IS NULL OR i.status::text=p->>'status')) r
    WHERE r.o>pg[1] AND r.o<=pg[1]+pg[2];
    RETURN jsonb_build_object('invoices',out,'total',total,'moneyNote','totalMinor is in minor units (cents)','nextCursor',CASE WHEN pg[1]+pg[2]<total THEN (pg[1]+pg[2])::text END);
  ELSIF p_tool='list_tasks' THEN
    v_status:=coalesce(p->>'status','OPEN');
    IF p ? 'status' AND jsonb_typeof(p->'status')<>'null' AND (p->>'status' IS NULL OR p->>'status' NOT IN ('OPEN','DONE','CANCELLED')) THEN
      RAISE EXCEPTION 'ASSISTANT_ARGUMENTS_INVALID' USING ERRCODE='22023'; END IF;
    SELECT count(*) INTO total FROM hon.contact_tasks k WHERE k.organization_id=org AND k.school_id=school AND k.status=v_status;
    SELECT coalesce(jsonb_agg(r.j ORDER BY r.o),'[]'::jsonb) INTO out FROM (
      SELECT row_number() OVER (ORDER BY k.due_at NULLS LAST, k.created_at DESC, k.id) o,
        jsonb_build_object('taskId',k.id,'title',k.title,'personId',x.id,'contact',x.given_name||' '||x.family_name,'dueAt',hon.assistant_local(k.due_at,tz),
          'priority',k.priority,'status',k.status,'version',k.version,'createdAt',hon.assistant_local(k.created_at,tz)) j
      FROM hon.contact_tasks k JOIN hon.people x ON x.id=k.person_id
      WHERE k.organization_id=org AND k.school_id=school AND k.status=v_status) r
    WHERE r.o>pg[1] AND r.o<=pg[1]+pg[2];
    RETURN jsonb_build_object('tasks',out,'status',v_status,'total',total,'nextCursor',CASE WHEN pg[1]+pg[2]<total THEN (pg[1]+pg[2])::text END);
  END IF;
  RAISE EXCEPTION 'ASSISTANT_TOOL_UNKNOWN' USING ERRCODE='22023';
END $$;

-- Current members (contacts segment STUDENT) with no PRESENT, LATE or MAKEUP attendance in the last p_days days.
CREATE FUNCTION hon.assistant_not_seen(org uuid, school uuid, p_days integer) RETURNS TABLE(person_id uuid, last_seen timestamptz, plan_name text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
  SELECT c.person_id, l.at, c.plan_name FROM hon.school_contact_facts(org,school,clock_timestamp()) c
  LEFT JOIN LATERAL (SELECT max(s.starts_at) AS at FROM hon.student_profiles sp
    JOIN hon.attendance_records a ON a.student_profile_id=sp.id AND a.organization_id=org AND a.school_id=school AND a.status IN ('PRESENT','LATE','MAKEUP')
    JOIN hon.class_sessions s ON s.id=a.class_session_id AND s.organization_id=org AND s.school_id=school AND s.starts_at<=clock_timestamp()
    WHERE sp.person_id=c.person_id AND sp.organization_id=org AND sp.school_id=school) l ON true
  WHERE c.segment='STUDENT' AND (l.at IS NULL OR l.at<clock_timestamp()-make_interval(days=>p_days))
    AND NOT EXISTS(SELECT 1 FROM hon.school_contact_archives a WHERE a.person_id=c.person_id AND a.organization_id=org AND a.school_id=school AND a.restored_at IS NULL)
$$;

CREATE FUNCTION hon.assistant_log(p_connection uuid, p_org uuid, p_school uuid, p_tool text, p_outcome text, p_detail text) RETURNS void
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
  INSERT INTO hon.assistant_activity(connection_id,organization_id,school_id,tool,outcome,detail)
    VALUES(p_connection,p_org,p_school,CASE WHEN p_tool ~ '^[a-z_]{1,40}$' THEN p_tool ELSE 'unknown' END,p_outcome,p_detail);
$$;

-- One tool call. Answers {ok:true,result,location} or {ok:false,error,message,retryAfterSeconds?}; a refusal is committed with its
-- log row and count (it never raises after the credential is proved).
CREATE FUNCTION hon.assistant_tool_call(p_kind text, p_hash text, p_tool text, p_args jsonb) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE c hon.assistant_connections%ROWTYPE; v_id uuid; v_min timestamptz; v_day timestamptz; m integer; d integer; v_school uuid; v_name text; tz text;
  args jsonb; allowed text[]; result jsonb; n integer; v_detail text;
BEGIN
  v_id:=hon.assistant_connection_for(p_kind,p_hash);
  IF v_id IS NULL THEN RETURN jsonb_build_object('ok',false,'error','UNAUTHORIZED','message','This connection is not active. Connect it again in HON.'); END IF;
  SELECT * INTO c FROM hon.assistant_connections WHERE id=v_id FOR UPDATE;
  IF c.status<>'ACTIVE' THEN RETURN jsonb_build_object('ok',false,'error','UNAUTHORIZED','message','This connection is not active. Connect it again in HON.'); END IF;
  v_min:=date_trunc('minute',clock_timestamp()); v_day:=date_trunc('day',clock_timestamp() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC';
  SELECT coalesce(max(w.calls) FILTER (WHERE w.window_kind='MINUTE' AND w.window_start=v_min),0), coalesce(max(w.calls) FILTER (WHERE w.window_kind='DAY' AND w.window_start=v_day),0)
    INTO m, d FROM hon.assistant_call_windows w WHERE w.connection_id=c.id;
  IF m>=60 OR d>=2000 THEN
    PERFORM hon.assistant_log(c.id,c.organization_id,NULL,p_tool,'LIMITED',CASE WHEN d>=2000 THEN 'DAY_LIMIT' ELSE 'MINUTE_LIMIT' END);
    RETURN jsonb_build_object('ok',false,'error','RATE_LIMITED','message',CASE WHEN d>=2000 THEN 'This connection used its 2,000 calls for today.' ELSE 'Limit: 60 calls a minute.' END,
      'retryAfterSeconds',CASE WHEN d>=2000 THEN ceil(extract(epoch FROM v_day+interval '1 day'-clock_timestamp()))::integer ELSE ceil(extract(epoch FROM v_min+interval '1 minute'-clock_timestamp()))::integer END);
  END IF;
  INSERT INTO hon.assistant_call_windows(connection_id,window_kind,window_start,calls) VALUES(c.id,'MINUTE',v_min,1),(c.id,'DAY',v_day,1)
    ON CONFLICT (connection_id,window_kind,window_start) DO UPDATE SET calls=hon.assistant_call_windows.calls+1;
  DELETE FROM hon.assistant_call_windows WHERE connection_id=c.id AND window_start<clock_timestamp()-interval '2 days';
  DELETE FROM hon.assistant_activity WHERE connection_id=c.id AND at<clock_timestamp()-interval '90 days';
  UPDATE hon.assistant_connections SET last_used_at=clock_timestamp() WHERE id=c.id;
  allowed:=CASE p_tool
    WHEN 'list_locations' THEN ARRAY[]::text[]
    WHEN 'school_overview' THEN ARRAY['location']
    WHEN 'search_contacts' THEN ARRAY['location','query','kind','cursor','limit']
    WHEN 'list_memberships' THEN ARRAY['location','state','cursor','limit']
    WHEN 'list_membership_plans' THEN ARRAY['location']
    WHEN 'list_classes' THEN ARRAY['location','from','to','cursor','limit']
    WHEN 'list_attendance' THEN ARRAY['location','from','to','cursor','limit']
    WHEN 'members_not_seen' THEN ARRAY['location','days','cursor','limit']
    WHEN 'list_invoices' THEN ARRAY['location','status','cursor','limit']
    WHEN 'list_tasks' THEN ARRAY['location','status','cursor','limit'] END;
  IF allowed IS NULL THEN
    PERFORM hon.assistant_log(c.id,c.organization_id,NULL,p_tool,'REFUSED','TOOL_UNKNOWN');
    RETURN jsonb_build_object('ok',false,'error','TOOL_UNKNOWN','message','HON has no tool with that name.'); END IF;
  args:=coalesce(p_args,'{}'::jsonb);
  IF jsonb_typeof(args)<>'object' OR length(args::text)>4096 OR EXISTS(SELECT 1 FROM jsonb_object_keys(args) k WHERE k<>ALL(allowed)) THEN
    PERFORM hon.assistant_log(c.id,c.organization_id,NULL,p_tool,'REFUSED','ARGUMENTS_INVALID');
    RETURN jsonb_build_object('ok',false,'error','ARGUMENTS_INVALID','message','Allowed arguments: '||array_to_string(allowed,', ')); END IF;
  IF p_tool='list_locations' THEN
    result:=jsonb_build_object('locations',coalesce((SELECT jsonb_agg(jsonb_build_object('location',l.school_id,'name',l.name,'timezone',l.timezone))
      FROM hon.assistant_live_locations(c.id) l),'[]'::jsonb),'canChangeTasks',c.allow_tasks);
    PERFORM hon.assistant_log(c.id,c.organization_id,NULL,p_tool,'ALLOWED',NULL);
    RETURN jsonb_build_object('ok',true,'result',result);
  END IF;
  IF args ? 'location' AND jsonb_typeof(args->'location')<>'null' THEN
    IF jsonb_typeof(args->'location')<>'string' OR args->>'location' !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
      PERFORM hon.assistant_log(c.id,c.organization_id,NULL,p_tool,'REFUSED','LOCATION_NOT_ALLOWED');
      RETURN jsonb_build_object('ok',false,'error','LOCATION_NOT_ALLOWED','message','Use a location from list_locations.'); END IF;
    SELECT l.school_id, l.name, l.timezone INTO v_school, v_name, tz FROM hon.assistant_live_locations(c.id) l WHERE l.school_id=(args->>'location')::uuid;
    IF v_school IS NULL THEN
      PERFORM hon.assistant_log(c.id,c.organization_id,NULL,p_tool,'REFUSED','LOCATION_NOT_ALLOWED');
      RETURN jsonb_build_object('ok',false,'error','LOCATION_NOT_ALLOWED','message','Use a location from list_locations.'); END IF;
  ELSE
    SELECT count(*) INTO n FROM hon.assistant_live_locations(c.id);
    IF n<>1 THEN
      PERFORM hon.assistant_log(c.id,c.organization_id,NULL,p_tool,'REFUSED',CASE WHEN n=0 THEN 'NO_LOCATION' ELSE 'LOCATION_REQUIRED' END);
      RETURN jsonb_build_object('ok',false,'error',CASE WHEN n=0 THEN 'NO_LOCATION' ELSE 'LOCATION_REQUIRED' END,
        'message',CASE WHEN n=0 THEN 'This connection has no location it can read now.' ELSE 'Several locations: pass location (from list_locations).' END); END IF;
    SELECT l.school_id, l.name, l.timezone INTO v_school, v_name, tz FROM hon.assistant_live_locations(c.id) l;
  END IF;
  SELECT n2.name INTO tz FROM pg_timezone_names n2 WHERE n2.name=tz;
  IF tz IS NULL THEN tz:='UTC'; END IF;
  BEGIN
    result:=hon.assistant_tool_read(p_tool,c.organization_id,v_school,tz,args-'location');
  EXCEPTION WHEN invalid_parameter_value THEN
    v_detail:='ARGUMENTS_INVALID';
  -- Any other failure of the read is still counted and logged (the call windows above are kept), never retried for free.
  WHEN OTHERS THEN
    v_detail:='READ_FAILED';
  END;
  IF v_detail IS NOT NULL THEN
    PERFORM hon.assistant_log(c.id,c.organization_id,v_school,p_tool,'REFUSED',v_detail);
    RETURN jsonb_build_object('ok',false,'error',v_detail,'message',CASE WHEN v_detail='READ_FAILED' THEN 'HON could not read this just now. Try again later.'
      ELSE 'Check the arguments: dates are YYYY-MM-DD and at most 31 days apart; limit is 1-50.' END); END IF;
  PERFORM hon.assistant_log(c.id,c.organization_id,v_school,p_tool,'ALLOWED',NULL);
  RETURN jsonb_build_object('ok',true,'location',jsonb_build_object('location',v_school,'name',v_name,'timezone',tz),'result',result);
END $$;

DO $$ DECLARE f text; BEGIN
  FOREACH f IN ARRAY ARRAY['hon.guard_assistant_connection_requests()','hon.assistant_owner_at(uuid,uuid,uuid)','hon.assistant_owner_human(text)',
    'hon.assistant_owner_locations(uuid,uuid)','hon.assistant_checked_schools(uuid,uuid,jsonb)','hon.assistant_connection_json(uuid)',
    'hon.assistant_disconnect(uuid,text,uuid)','hon.read_assistant_connections(text)','hon.assistant_request_replay(uuid,uuid,uuid,uuid,text)',
    'hon.create_assistant_secret_link(text,jsonb,text,uuid,uuid,uuid)','hon.manage_assistant_connection(text,jsonb,uuid,uuid,uuid)',
    'hon.assistant_client_for(text,text)','hon.read_assistant_consent(text,jsonb)','hon.approve_assistant_consent(text,jsonb,text,uuid,uuid,uuid)',
    'hon.assistant_redirect_ok(text,text[])','hon.register_assistant_oauth_client(jsonb,text[])','hon.exchange_assistant_oauth_code(jsonb)',
    'hon.refresh_assistant_oauth_token(jsonb)','hon.assistant_connection_for(text,text)','hon.assistant_live_locations(uuid)',
    'hon.read_assistant_session(text,text)','hon.assistant_page(jsonb)','hon.assistant_date(jsonb,text,date)','hon.assistant_local(timestamptz,text)',
    'hon.assistant_tool_read(text,uuid,uuid,text,jsonb)','hon.assistant_not_seen(uuid,uuid,integer)','hon.assistant_log(uuid,uuid,uuid,text,text,text)',
    'hon.assistant_tool_call(text,text,text,jsonb)'] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC',f);
    IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='hon_runtime') THEN EXECUTE format('REVOKE ALL ON FUNCTION %s FROM hon_runtime',f); END IF;
  END LOOP;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='hon_runtime') THEN
    GRANT EXECUTE ON FUNCTION hon.read_assistant_connections(text), hon.create_assistant_secret_link(text,jsonb,text,uuid,uuid,uuid),
      hon.manage_assistant_connection(text,jsonb,uuid,uuid,uuid), hon.read_assistant_consent(text,jsonb),
      hon.approve_assistant_consent(text,jsonb,text,uuid,uuid,uuid), hon.register_assistant_oauth_client(jsonb,text[]),
      hon.exchange_assistant_oauth_code(jsonb), hon.refresh_assistant_oauth_token(jsonb), hon.read_assistant_session(text,text),
      hon.assistant_tool_call(text,text,text,jsonb) TO hon_runtime;
  END IF;
END $$;

COMMIT;
