BEGIN;

-- 0721 Open in Canva, piece C1a (coordinator-allocated 2026-12-01; docs/architecture/CREATIVE_DESIGN_EDITOR.md "C1").
-- Owner request (David, 2026-12-01): "I do want canva api on it". A staff member connects their OWN Canva account
-- (Canva Connect API, OAuth 2.0 code grant with PKCE), sends a saved HON design to it as a new Canva design, edits on
-- canva.com, and brings the finished file back as a download. HON never pays Canva, never sees other Canva users, and
-- uses no plan-gated Canva feature (no autofill, no brand templates).
--   CV1  Every entry point needs a direct human (HUMAN_USER, HUMAN_UI, no action request or delegation) holding
--        creative.design.manage at the session school with live HON access (0617 hon.require_creative_design_actor).
--        A connection belongs to one person at one school; nobody reads or uses another person's connection.
--   CV2  A connect attempt is a single-use intent bound to the person and school holding only the SHA-256 of the random
--        OAuth state; it lives 10 minutes, is claimed once, then used once within those 10 minutes; at most 10 a person
--        an hour. The PKCE verifier is never stored (the API derives it from the state with its vault key).
--   CV3  The API seals the Canva tokens (AES-256-GCM bound to the connection and the Canva user). The database stores
--        only sealed text, never decrypts, and destroys it when the connection ends or needs reconnecting: a CONNECTED
--        connection always has a credential and any other status has none (checked at commit). Only the owner's own
--        credential read hands the sealed text to the API. Each rotation must name the generation it replaces.
--   CV4  A sent design is recorded with the Canva design id and edit link (https://www.canva.com/ only); at most 60 sends
--        a school an hour. A link is read only by the person who sent it.
--   CV5  Forced RLS with no policy and no table privilege; the runtime executes nine definer entry points only. Audit
--        rows carry ids and statuses only (never tokens, links or names).
-- Nothing here calls Canva: the API does, and only when HON_CANVA_APPROVED=true with a configured Canva app.
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname=current_user AND (rolsuper OR rolbypassrls)
    AND rolname NOT IN ('hon_runtime','anon','authenticated','service_role')) THEN RAISE EXCEPTION 'Trusted migration owner required'; END IF;
  IF to_regprocedure('hon.require_creative_design_actor(text,text)') IS NULL OR to_regclass('hon.school_creative_designs') IS NULL
    OR to_regprocedure('hon.saas_ts(timestamptz)') IS NULL THEN
    RAISE EXCEPTION '0721 requires 0617 and the saas timestamp foundation'; END IF;
END $$;

CREATE TABLE hon.canva_connect_intents (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL, school_id uuid NOT NULL,
  principal_id uuid NOT NULL REFERENCES hon.principals(id) ON DELETE RESTRICT,
  state_hash text NOT NULL UNIQUE CHECK (state_hash ~ '^[0-9a-f]{64}$'),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  expires_at timestamptz NOT NULL,
  claimed_at timestamptz,
  used_at timestamptz,
  FOREIGN KEY (school_id,organization_id) REFERENCES hon.schools(id,organization_id) ON DELETE RESTRICT,
  CHECK (expires_at = created_at + interval '10 minutes'),
  CHECK (used_at IS NULL OR claimed_at IS NOT NULL)
);
CREATE INDEX canva_connect_intents_person_idx ON hon.canva_connect_intents (principal_id,created_at DESC);

-- One row per connect; a reconnect ends the old row and starts a new one. One live row per person per school.
CREATE TABLE hon.canva_connections (
  id uuid PRIMARY KEY,
  organization_id uuid NOT NULL, school_id uuid NOT NULL,
  principal_id uuid NOT NULL REFERENCES hon.principals(id) ON DELETE RESTRICT,
  canva_user_id text NOT NULL CHECK (canva_user_id ~ '^[A-Za-z0-9_-]{1,100}$'),
  canva_team_id text CHECK (canva_team_id IS NULL OR canva_team_id ~ '^[A-Za-z0-9_-]{1,100}$'),
  display_name text CHECK (display_name IS NULL OR (length(display_name) BETWEEN 1 AND 120 AND display_name !~ '[[:cntrl:]]')),
  scopes text NOT NULL CHECK (scopes ~ '^[a-z_:]{1,60}( [a-z_:]{1,60}){0,19}$'),
  status text NOT NULL CHECK (status IN ('CONNECTED','NEEDS_RECONNECT','DISCONNECTED')),
  intent_id uuid NOT NULL UNIQUE REFERENCES hon.canva_connect_intents(id) ON DELETE RESTRICT,
  connected_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  ended_at timestamptz,
  FOREIGN KEY (school_id,organization_id) REFERENCES hon.schools(id,organization_id) ON DELETE RESTRICT,
  CHECK ((status='DISCONNECTED')=(ended_at IS NOT NULL))
);
CREATE UNIQUE INDEX canva_connections_one_live ON hon.canva_connections (school_id,principal_id) WHERE status<>'DISCONNECTED';

CREATE TABLE hon.canva_credentials (
  connection_id uuid PRIMARY KEY REFERENCES hon.canva_connections(id) ON DELETE RESTRICT,
  key_id text NOT NULL CHECK (key_id ~ '^[a-z0-9-]{1,40}$'),
  sealed text CHECK (sealed IS NULL OR (length(sealed)<=8100 AND sealed ~ '^v1\.[A-Za-z0-9_-]{16}\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]{22}$')),
  access_expires_at timestamptz,
  generation integer NOT NULL DEFAULT 1 CHECK (generation BETWEEN 1 AND 2000000000),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CHECK ((sealed IS NULL)=(access_expires_at IS NULL))
);

CREATE TABLE hon.canva_design_links (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL, school_id uuid NOT NULL,
  design_id uuid NOT NULL REFERENCES hon.school_creative_designs(id) ON DELETE RESTRICT,
  design_version integer NOT NULL CHECK (design_version BETWEEN 1 AND 999999999),
  connection_id uuid NOT NULL REFERENCES hon.canva_connections(id) ON DELETE RESTRICT,
  canva_design_id text NOT NULL UNIQUE CHECK (canva_design_id ~ '^[A-Za-z0-9_-]{1,64}$'),
  edit_url text NOT NULL CHECK (length(edit_url) BETWEEN 24 AND 2000 AND edit_url ~ '^https://www\.canva\.com/[\x21-\x7e]+$'),
  sent_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  last_export_at timestamptz,
  export_count integer NOT NULL DEFAULT 0 CHECK (export_count BETWEEN 0 AND 100000),
  FOREIGN KEY (school_id,organization_id) REFERENCES hon.schools(id,organization_id) ON DELETE RESTRICT
);
CREATE INDEX canva_design_links_design_idx ON hon.canva_design_links (design_id,sent_at DESC);
CREATE INDEX canva_design_links_school_idx ON hon.canva_design_links (school_id,sent_at DESC);

ALTER TABLE hon.canva_connect_intents ENABLE ROW LEVEL SECURITY; ALTER TABLE hon.canva_connect_intents FORCE ROW LEVEL SECURITY;
ALTER TABLE hon.canva_connections ENABLE ROW LEVEL SECURITY; ALTER TABLE hon.canva_connections FORCE ROW LEVEL SECURITY;
ALTER TABLE hon.canva_credentials ENABLE ROW LEVEL SECURITY; ALTER TABLE hon.canva_credentials FORCE ROW LEVEL SECURITY;
ALTER TABLE hon.canva_design_links ENABLE ROW LEVEL SECURITY; ALTER TABLE hon.canva_design_links FORCE ROW LEVEL SECURITY;
REVOKE ALL ON hon.canva_connect_intents,hon.canva_connections,hon.canva_credentials,hon.canva_design_links FROM PUBLIC;

COMMENT ON TABLE hon.canva_credentials IS
  '0721 CV3: sealed Canva token pairs (AES-256-GCM, sealed and opened only by the API). Never decrypted here; destroyed when the connection is not CONNECTED.';

-- Nothing is ever deleted; identities never change; an ended connection never comes back.
CREATE FUNCTION hon.guard_canva() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,hon AS $$
BEGIN
  IF TG_OP IN ('TRUNCATE','DELETE') THEN RAISE EXCEPTION 'CANVA_IMMUTABLE' USING ERRCODE='42501'; END IF;
  IF TG_OP='INSERT' THEN RETURN NEW; END IF;
  IF TG_TABLE_NAME='canva_connections' THEN
    IF (NEW.id,NEW.organization_id,NEW.school_id,NEW.principal_id,NEW.canva_user_id,NEW.intent_id,NEW.connected_at)
       IS DISTINCT FROM (OLD.id,OLD.organization_id,OLD.school_id,OLD.principal_id,OLD.canva_user_id,OLD.intent_id,OLD.connected_at)
      OR OLD.status='DISCONNECTED' THEN RAISE EXCEPTION 'CANVA_IMMUTABLE' USING ERRCODE='42501'; END IF;
  ELSIF TG_TABLE_NAME='canva_connect_intents' THEN
    IF (NEW.id,NEW.organization_id,NEW.school_id,NEW.principal_id,NEW.state_hash,NEW.created_at,NEW.expires_at)
       IS DISTINCT FROM (OLD.id,OLD.organization_id,OLD.school_id,OLD.principal_id,OLD.state_hash,OLD.created_at,OLD.expires_at)
      OR (OLD.claimed_at IS NOT NULL AND NEW.claimed_at IS DISTINCT FROM OLD.claimed_at)
      OR (OLD.used_at IS NOT NULL AND NEW.used_at IS DISTINCT FROM OLD.used_at) THEN RAISE EXCEPTION 'CANVA_IMMUTABLE' USING ERRCODE='42501'; END IF;
  ELSIF TG_TABLE_NAME='canva_credentials' THEN
    IF NEW.connection_id IS DISTINCT FROM OLD.connection_id OR NEW.generation<>OLD.generation+1 THEN RAISE EXCEPTION 'CANVA_IMMUTABLE' USING ERRCODE='42501'; END IF;
  ELSIF TG_TABLE_NAME='canva_design_links' THEN
    IF (NEW.id,NEW.organization_id,NEW.school_id,NEW.design_id,NEW.design_version,NEW.connection_id,NEW.canva_design_id,NEW.edit_url,NEW.sent_at)
       IS DISTINCT FROM (OLD.id,OLD.organization_id,OLD.school_id,OLD.design_id,OLD.design_version,OLD.connection_id,OLD.canva_design_id,OLD.edit_url,OLD.sent_at)
      OR NEW.export_count<>OLD.export_count+1 THEN RAISE EXCEPTION 'CANVA_IMMUTABLE' USING ERRCODE='42501'; END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER guard BEFORE INSERT OR UPDATE OR DELETE ON hon.canva_connect_intents FOR EACH ROW EXECUTE FUNCTION hon.guard_canva();
CREATE TRIGGER no_truncate BEFORE TRUNCATE ON hon.canva_connect_intents FOR EACH STATEMENT EXECUTE FUNCTION hon.guard_canva();
CREATE TRIGGER guard BEFORE INSERT OR UPDATE OR DELETE ON hon.canva_connections FOR EACH ROW EXECUTE FUNCTION hon.guard_canva();
CREATE TRIGGER no_truncate BEFORE TRUNCATE ON hon.canva_connections FOR EACH STATEMENT EXECUTE FUNCTION hon.guard_canva();
CREATE TRIGGER guard BEFORE INSERT OR UPDATE OR DELETE ON hon.canva_credentials FOR EACH ROW EXECUTE FUNCTION hon.guard_canva();
CREATE TRIGGER no_truncate BEFORE TRUNCATE ON hon.canva_credentials FOR EACH STATEMENT EXECUTE FUNCTION hon.guard_canva();
CREATE TRIGGER guard BEFORE INSERT OR UPDATE OR DELETE ON hon.canva_design_links FOR EACH ROW EXECUTE FUNCTION hon.guard_canva();
CREATE TRIGGER no_truncate BEFORE TRUNCATE ON hon.canva_design_links FOR EACH STATEMENT EXECUTE FUNCTION hon.guard_canva();

-- CV3 at commit: CONNECTED has a live sealed credential; any other status has none left.
CREATE FUNCTION hon.canva_check_credential() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE c hon.canva_connections%ROWTYPE; k hon.canva_credentials%ROWTYPE; target uuid;
BEGIN
  IF TG_TABLE_NAME='canva_connections' THEN target:=NEW.id; ELSE target:=NEW.connection_id; END IF;
  SELECT * INTO c FROM hon.canva_connections WHERE id=target;
  SELECT * INTO k FROM hon.canva_credentials WHERE connection_id=c.id;
  IF (c.status='CONNECTED' AND k.sealed IS NULL) OR (c.status<>'CONNECTED' AND k.sealed IS NOT NULL) THEN
    RAISE EXCEPTION 'CANVA_CREDENTIAL_STATE' USING ERRCODE='23514'; END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER canva_connection_credential_check AFTER INSERT OR UPDATE ON hon.canva_connections
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION hon.canva_check_credential();
CREATE CONSTRAINT TRIGGER canva_credential_check AFTER INSERT OR UPDATE ON hon.canva_credentials
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION hon.canva_check_credential();

-- CV1 the actor (creative.design.manage, direct human, live access), proved again after the locks.
CREATE FUNCTION hon.canva_actor(p_subject text) RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE actor uuid;
BEGIN
  actor:=hon.require_creative_design_actor(p_subject,'creative.design.manage');
  LOCK TABLE hon.users,hon.principals,hon.principal_role_grants,hon.roles,hon.role_permissions,hon.permissions,
    hon.organizations,hon.schools,hon.organization_entitlements IN SHARE MODE;
  IF hon.require_creative_design_actor(p_subject,'creative.design.manage') IS DISTINCT FROM actor THEN
    RAISE EXCEPTION 'CREATIVE_DESIGN_FORBIDDEN' USING ERRCODE='42501'; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('hon.canva:'||actor::text,0));
  RETURN actor;
END $$;

CREATE FUNCTION hon.canva_audit(p_actor uuid,p_action text,p_entity uuid,p_state jsonb,p_request uuid) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
BEGIN
  IF p_action NOT IN ('canva.connected','canva.reconnect_needed','canva.disconnected','canva.design_sent','canva.design_exported') OR p_request IS NULL THEN
    RAISE EXCEPTION 'CANVA_INVALID' USING ERRCODE='22023'; END IF;
  INSERT INTO hon.audit_events(organization_id,school_id,actor_principal_id,source,action_code,entity_type,entity_id,next_state,result,request_id,correlation_id)
    VALUES(hon.current_organization_id(),hon.current_school_id(),p_actor,'HUMAN_UI',p_action,
      CASE WHEN p_action LIKE 'canva.design%' THEN 'CANVA_DESIGN_LINK' ELSE 'CANVA_CONNECTION' END,p_entity,p_state,'SUCCEEDED',p_request,p_request);
END $$;

CREATE FUNCTION hon.canva_live(p_actor uuid) RETURNS hon.canva_connections
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
  SELECT * FROM hon.canva_connections c WHERE c.school_id=hon.current_school_id() AND c.organization_id=hon.current_organization_id()
    AND c.principal_id=p_actor AND c.status<>'DISCONNECTED'
$$;

CREATE FUNCTION hon.canva_text_ok(v jsonb,pattern text) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,hon AS $$
  SELECT jsonb_typeof(v)='string' AND (v#>>'{}') ~ pattern
$$;

-- The caller's connection (never tokens) and, for p.designId, the caller's own links for that design (newest first, 5).
-- p: {designId: uuid|null}.
CREATE FUNCTION hon.read_canva(p_subject text,p jsonb) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE actor uuid; c hon.canva_connections; design uuid; links jsonb:='[]'::jsonb;
BEGIN
  IF jsonb_typeof(p) IS DISTINCT FROM 'object' OR (SELECT array_agg(k ORDER BY k) FROM jsonb_object_keys(p) k) IS DISTINCT FROM ARRAY['designId']
    OR NOT (p->'designId'='null'::jsonb OR hon.canva_text_ok(p->'designId','^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$')) THEN
    RAISE EXCEPTION 'CANVA_INVALID' USING ERRCODE='22023'; END IF;
  actor:=hon.require_creative_design_actor(p_subject,'creative.design.manage');
  c:=hon.canva_live(actor);
  design:=nullif(p->>'designId','')::uuid;
  IF design IS NOT NULL THEN
    SELECT coalesce(jsonb_agg(jsonb_build_object('linkId',l.id,'canvaDesignId',l.canva_design_id,'editUrl',l.edit_url,'designVersion',l.design_version,
        'sentAt',hon.saas_ts(l.sent_at),'lastExportAt',hon.saas_ts(l.last_export_at)) ORDER BY l.sent_at DESC),'[]'::jsonb) INTO links
    FROM (SELECT l.* FROM hon.canva_design_links l JOIN hon.canva_connections k ON k.id=l.connection_id
      WHERE l.design_id=design AND l.school_id=hon.current_school_id() AND k.principal_id=actor AND k.id=c.id ORDER BY l.sent_at DESC LIMIT 5) l;
  END IF;
  RETURN jsonb_build_object('connection',CASE WHEN c.id IS NULL THEN NULL ELSE jsonb_build_object('connectionId',c.id,'status',c.status,
    'displayName',c.display_name,'connectedAt',hon.saas_ts(c.connected_at)) END,'links',links);
END $$;

-- CV2 a new connect attempt. p_state_hash: SHA-256 (hex) of the random state the API put in the Canva link.
CREATE FUNCTION hon.start_canva_connect(p_subject text,p_state_hash text) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE actor uuid; i hon.canva_connect_intents%ROWTYPE; now_at timestamptz:=clock_timestamp();
BEGIN
  IF p_state_hash IS NULL OR p_state_hash !~ '^[0-9a-f]{64}$' THEN RAISE EXCEPTION 'CANVA_INVALID' USING ERRCODE='22023'; END IF;
  actor:=hon.canva_actor(p_subject);
  IF (SELECT count(*) FROM hon.canva_connect_intents x WHERE x.principal_id=actor AND x.created_at>now_at-interval '1 hour')>=10 THEN
    RAISE EXCEPTION 'CANVA_RATE_LIMITED' USING ERRCODE='54000'; END IF;
  INSERT INTO hon.canva_connect_intents(organization_id,school_id,principal_id,state_hash,created_at,expires_at)
    VALUES(hon.current_organization_id(),hon.current_school_id(),actor,p_state_hash,now_at,now_at+interval '10 minutes') RETURNING * INTO i;
  RETURN jsonb_build_object('intentId',i.id,'expiresAt',hon.saas_ts(i.expires_at));
END $$;

-- CV2 the callback: the attempt for this state, made by this person at this school, unexpired and never claimed.
CREATE FUNCTION hon.claim_canva_connect(p_subject text,p_state_hash text) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE actor uuid; i hon.canva_connect_intents%ROWTYPE;
BEGIN
  IF p_state_hash IS NULL OR p_state_hash !~ '^[0-9a-f]{64}$' THEN RAISE EXCEPTION 'CANVA_INVALID' USING ERRCODE='22023'; END IF;
  actor:=hon.canva_actor(p_subject);
  SELECT * INTO i FROM hon.canva_connect_intents x WHERE x.state_hash=p_state_hash FOR UPDATE;
  IF NOT FOUND OR i.principal_id<>actor OR i.school_id<>hon.current_school_id() OR i.organization_id<>hon.current_organization_id()
    OR i.claimed_at IS NOT NULL OR i.expires_at<=clock_timestamp() THEN
    RAISE EXCEPTION 'CANVA_CONNECT_EXPIRED' USING ERRCODE='P0002'; END IF;
  UPDATE hon.canva_connect_intents SET claimed_at=clock_timestamp() WHERE id=i.id;
  RETURN jsonb_build_object('intentId',i.id);
END $$;

-- CV2/CV3 the exchanged tokens, sealed by the API to p.connectionId and p.canvaUserId. Ends the person's earlier live
-- connection at this school (its credential destroyed). p (all keys): {intentId, connectionId, canvaUserId, canvaTeamId|null,
-- displayName|null, scopes, keyId, sealed, accessExpiresAt}.
CREATE FUNCTION hon.record_canva_connection(p_subject text,p jsonb,p_request uuid) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE actor uuid; i hon.canva_connect_intents%ROWTYPE; old hon.canva_connections; c hon.canva_connections%ROWTYPE; expires timestamptz;
  uuid_re constant text:='^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$';
BEGIN
  IF jsonb_typeof(p) IS DISTINCT FROM 'object' OR (SELECT array_agg(k ORDER BY k) FROM jsonb_object_keys(p) k)
      IS DISTINCT FROM ARRAY['accessExpiresAt','canvaTeamId','canvaUserId','connectionId','displayName','intentId','keyId','scopes','sealed']
    OR NOT hon.canva_text_ok(p->'intentId',uuid_re) OR NOT hon.canva_text_ok(p->'connectionId',uuid_re)
    OR NOT hon.canva_text_ok(p->'canvaUserId','^[A-Za-z0-9_-]{1,100}$')
    OR NOT (p->'canvaTeamId'='null'::jsonb OR hon.canva_text_ok(p->'canvaTeamId','^[A-Za-z0-9_-]{1,100}$'))
    OR NOT (p->'displayName'='null'::jsonb OR (jsonb_typeof(p->'displayName')='string' AND length(p->>'displayName') BETWEEN 1 AND 120 AND p->>'displayName' !~ '[[:cntrl:]]'))
    OR NOT hon.canva_text_ok(p->'scopes','^[a-z_:]{1,60}( [a-z_:]{1,60}){0,19}$')
    OR NOT hon.canva_text_ok(p->'keyId','^[a-z0-9-]{1,40}$')
    OR NOT hon.canva_text_ok(p->'sealed','^v1\.[A-Za-z0-9_-]{16}\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]{22}$') OR length(p->>'sealed')>8100
    OR NOT hon.canva_text_ok(p->'accessExpiresAt','^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$') OR p_request IS NULL THEN
    RAISE EXCEPTION 'CANVA_INVALID' USING ERRCODE='22023'; END IF;
  expires:=(p->>'accessExpiresAt')::timestamptz;
  IF expires<=clock_timestamp() OR expires>clock_timestamp()+interval '2 days' THEN RAISE EXCEPTION 'CANVA_INVALID' USING ERRCODE='22023'; END IF;
  actor:=hon.canva_actor(p_subject);
  SELECT * INTO i FROM hon.canva_connect_intents x WHERE x.id=(p->>'intentId')::uuid FOR UPDATE;
  IF NOT FOUND OR i.principal_id<>actor OR i.school_id<>hon.current_school_id() OR i.organization_id<>hon.current_organization_id()
    OR i.claimed_at IS NULL OR i.used_at IS NOT NULL OR i.expires_at<=clock_timestamp() THEN
    RAISE EXCEPTION 'CANVA_CONNECT_EXPIRED' USING ERRCODE='P0002'; END IF;
  UPDATE hon.canva_connect_intents SET used_at=clock_timestamp() WHERE id=i.id;
  old:=hon.canva_live(actor);
  IF old.id IS NOT NULL THEN
    UPDATE hon.canva_credentials SET sealed=NULL,access_expires_at=NULL,generation=generation+1,updated_at=clock_timestamp() WHERE connection_id=old.id;
    UPDATE hon.canva_connections SET status='DISCONNECTED',ended_at=clock_timestamp(),updated_at=clock_timestamp() WHERE id=old.id;
    PERFORM hon.canva_audit(actor,'canva.disconnected',old.id,jsonb_build_object('reason','RECONNECTED'),p_request);
  END IF;
  INSERT INTO hon.canva_connections(id,organization_id,school_id,principal_id,canva_user_id,canva_team_id,display_name,scopes,status,intent_id)
    VALUES((p->>'connectionId')::uuid,hon.current_organization_id(),hon.current_school_id(),actor,p->>'canvaUserId',p->>'canvaTeamId',
      p->>'displayName',p->>'scopes','CONNECTED',i.id) RETURNING * INTO c;
  INSERT INTO hon.canva_credentials(connection_id,key_id,sealed,access_expires_at) VALUES(c.id,p->>'keyId',p->>'sealed',expires);
  PERFORM hon.canva_audit(actor,'canva.connected',c.id,jsonb_build_object('status','CONNECTED'),p_request);
  RETURN jsonb_build_object('connectionId',c.id,'status',c.status,'displayName',c.display_name,'connectedAt',hon.saas_ts(c.connected_at));
END $$;

-- CV3 the caller's own live credential for the API to open, or null when there is none (never another person's).
CREATE FUNCTION hon.read_canva_credential(p_subject text) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE actor uuid; c hon.canva_connections; k hon.canva_credentials%ROWTYPE;
BEGIN
  actor:=hon.canva_actor(p_subject);
  c:=hon.canva_live(actor);
  IF c.id IS NULL OR c.status<>'CONNECTED' THEN RETURN NULL; END IF;
  SELECT * INTO k FROM hon.canva_credentials WHERE connection_id=c.id;
  RETURN jsonb_build_object('connectionId',c.id,'canvaUserId',c.canva_user_id,'keyId',k.key_id,'sealed',k.sealed,
    'accessExpiresAt',hon.saas_ts(k.access_expires_at),'generation',k.generation);
END $$;

-- CV3 after a refresh: the new sealed pair replacing exactly p.generation; sealed null marks NEEDS_RECONNECT (Canva refused
-- the refresh). p (all keys): {connectionId, generation, keyId, sealed|null, accessExpiresAt|null}.
CREATE FUNCTION hon.rotate_canva_credential(p_subject text,p jsonb,p_request uuid) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE actor uuid; c hon.canva_connections; k hon.canva_credentials%ROWTYPE; expires timestamptz; lost boolean;
BEGIN
  IF jsonb_typeof(p) IS DISTINCT FROM 'object' OR (SELECT array_agg(x ORDER BY x) FROM jsonb_object_keys(p) x)
      IS DISTINCT FROM ARRAY['accessExpiresAt','connectionId','generation','keyId','sealed']
    OR NOT hon.canva_text_ok(p->'connectionId','^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$')
    OR jsonb_typeof(p->'generation') IS DISTINCT FROM 'number' OR (p->>'generation') !~ '^[1-9][0-9]{0,9}$'
    OR NOT hon.canva_text_ok(p->'keyId','^[a-z0-9-]{1,40}$') OR p_request IS NULL THEN
    RAISE EXCEPTION 'CANVA_INVALID' USING ERRCODE='22023'; END IF;
  lost:=p->'sealed'='null'::jsonb;
  IF lost THEN
    IF p->'accessExpiresAt'<>'null'::jsonb THEN RAISE EXCEPTION 'CANVA_INVALID' USING ERRCODE='22023'; END IF;
  ELSE
    IF NOT hon.canva_text_ok(p->'sealed','^v1\.[A-Za-z0-9_-]{16}\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]{22}$') OR length(p->>'sealed')>8100
      OR NOT hon.canva_text_ok(p->'accessExpiresAt','^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$') THEN
      RAISE EXCEPTION 'CANVA_INVALID' USING ERRCODE='22023'; END IF;
    expires:=(p->>'accessExpiresAt')::timestamptz;
    IF expires<=clock_timestamp() OR expires>clock_timestamp()+interval '2 days' THEN RAISE EXCEPTION 'CANVA_INVALID' USING ERRCODE='22023'; END IF;
  END IF;
  actor:=hon.canva_actor(p_subject);
  c:=hon.canva_live(actor);
  IF c.id IS DISTINCT FROM (p->>'connectionId')::uuid OR c.status<>'CONNECTED' THEN RAISE EXCEPTION 'CANVA_NOT_CONNECTED' USING ERRCODE='P0002'; END IF;
  SELECT * INTO k FROM hon.canva_credentials WHERE connection_id=c.id FOR UPDATE;
  IF k.generation<>(p->>'generation')::integer THEN RAISE EXCEPTION 'CANVA_CREDENTIAL_MOVED' USING ERRCODE='40001'; END IF;
  IF lost THEN
    UPDATE hon.canva_credentials SET sealed=NULL,access_expires_at=NULL,generation=generation+1,updated_at=clock_timestamp() WHERE connection_id=c.id;
    UPDATE hon.canva_connections SET status='NEEDS_RECONNECT',updated_at=clock_timestamp() WHERE id=c.id;
    PERFORM hon.canva_audit(actor,'canva.reconnect_needed',c.id,jsonb_build_object('status','NEEDS_RECONNECT'),p_request);
    RETURN jsonb_build_object('status','NEEDS_RECONNECT');
  END IF;
  UPDATE hon.canva_credentials SET key_id=p->>'keyId',sealed=p->>'sealed',access_expires_at=expires,generation=generation+1,updated_at=clock_timestamp()
    WHERE connection_id=c.id RETURNING * INTO k;
  UPDATE hon.canva_connections SET updated_at=clock_timestamp() WHERE id=c.id;
  RETURN jsonb_build_object('status','CONNECTED','generation',k.generation);
END $$;

-- The caller ends their own connection; the credential is destroyed. A missing connection is already disconnected.
CREATE FUNCTION hon.disconnect_canva(p_subject text,p_request uuid) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE actor uuid; c hon.canva_connections;
BEGIN
  IF p_request IS NULL THEN RAISE EXCEPTION 'CANVA_INVALID' USING ERRCODE='22023'; END IF;
  actor:=hon.canva_actor(p_subject);
  c:=hon.canva_live(actor);
  IF c.id IS NULL THEN RETURN jsonb_build_object('status','DISCONNECTED'); END IF;
  UPDATE hon.canva_credentials SET sealed=NULL,access_expires_at=NULL,generation=generation+1,updated_at=clock_timestamp()
    WHERE connection_id=c.id AND sealed IS NOT NULL;
  UPDATE hon.canva_connections SET status='DISCONNECTED',ended_at=clock_timestamp(),updated_at=clock_timestamp() WHERE id=c.id;
  PERFORM hon.canva_audit(actor,'canva.disconnected',c.id,jsonb_build_object('reason','PERSON'),p_request);
  RETURN jsonb_build_object('status','DISCONNECTED');
END $$;

-- CV4 a design the caller sent to their own Canva. The design is an active design of this school at exactly that version.
-- p (all keys): {connectionId, designId, designVersion, canvaDesignId, editUrl}. Sending the same Canva design again replays.
CREATE FUNCTION hon.record_canva_send(p_subject text,p jsonb,p_request uuid) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE actor uuid; c hon.canva_connections; d hon.school_creative_designs%ROWTYPE; l hon.canva_design_links%ROWTYPE;
  uuid_re constant text:='^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$';
BEGIN
  IF jsonb_typeof(p) IS DISTINCT FROM 'object' OR (SELECT array_agg(x ORDER BY x) FROM jsonb_object_keys(p) x)
      IS DISTINCT FROM ARRAY['canvaDesignId','connectionId','designId','designVersion','editUrl']
    OR NOT hon.canva_text_ok(p->'connectionId',uuid_re) OR NOT hon.canva_text_ok(p->'designId',uuid_re)
    OR jsonb_typeof(p->'designVersion') IS DISTINCT FROM 'number' OR (p->>'designVersion') !~ '^[1-9][0-9]{0,8}$'
    OR NOT hon.canva_text_ok(p->'canvaDesignId','^[A-Za-z0-9_-]{1,64}$')
    OR NOT hon.canva_text_ok(p->'editUrl','^https://www\.canva\.com/[\x21-\x7e]+$') OR length(p->>'editUrl') NOT BETWEEN 24 AND 2000
    OR p_request IS NULL THEN
    RAISE EXCEPTION 'CANVA_INVALID' USING ERRCODE='22023'; END IF;
  actor:=hon.canva_actor(p_subject);
  c:=hon.canva_live(actor);
  IF c.id IS DISTINCT FROM (p->>'connectionId')::uuid OR c.status<>'CONNECTED' THEN RAISE EXCEPTION 'CANVA_NOT_CONNECTED' USING ERRCODE='P0002'; END IF;
  SELECT * INTO l FROM hon.canva_design_links x WHERE x.canva_design_id=p->>'canvaDesignId';
  IF FOUND THEN
    IF l.connection_id<>c.id OR l.design_id<>(p->>'designId')::uuid OR l.edit_url<>p->>'editUrl' THEN RAISE EXCEPTION 'CANVA_INVALID' USING ERRCODE='22023'; END IF;
    RETURN jsonb_build_object('linkId',l.id,'canvaDesignId',l.canva_design_id,'editUrl',l.edit_url,'designVersion',l.design_version,'sentAt',hon.saas_ts(l.sent_at),'lastExportAt',hon.saas_ts(l.last_export_at));
  END IF;
  SELECT * INTO d FROM hon.school_creative_designs x WHERE x.id=(p->>'designId')::uuid
    AND x.organization_id=hon.current_organization_id() AND x.school_id=hon.current_school_id() FOR SHARE;
  IF NOT FOUND OR d.status<>'ACTIVE' THEN RAISE EXCEPTION 'CREATIVE_DESIGN_NOT_FOUND' USING ERRCODE='P0002'; END IF;
  IF d.version<>(p->>'designVersion')::integer THEN RAISE EXCEPTION 'CREATIVE_DESIGN_VERSION_CONFLICT' USING ERRCODE='40001'; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('hon.canva_sends:'||d.school_id::text,0));
  IF (SELECT count(*) FROM hon.canva_design_links x WHERE x.school_id=d.school_id AND x.sent_at>clock_timestamp()-interval '1 hour')>=60 THEN
    RAISE EXCEPTION 'CANVA_RATE_LIMITED' USING ERRCODE='54000'; END IF;
  INSERT INTO hon.canva_design_links(organization_id,school_id,design_id,design_version,connection_id,canva_design_id,edit_url)
    VALUES(d.organization_id,d.school_id,d.id,d.version,c.id,p->>'canvaDesignId',p->>'editUrl') RETURNING * INTO l;
  PERFORM hon.canva_audit(actor,'canva.design_sent',l.id,jsonb_build_object('designId',d.id,'designVersion',d.version,'connectionId',c.id),p_request);
  RETURN jsonb_build_object('linkId',l.id,'canvaDesignId',l.canva_design_id,'editUrl',l.edit_url,'designVersion',l.design_version,'sentAt',hon.saas_ts(l.sent_at),'lastExportAt',NULL);
END $$;

-- CV4 the caller's own link, before the API exports it from their Canva: counts the export and returns the Canva design id.
CREATE FUNCTION hon.begin_canva_export(p_subject text,p_link uuid,p_request uuid) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE actor uuid; c hon.canva_connections; l hon.canva_design_links%ROWTYPE;
BEGIN
  IF p_link IS NULL OR p_request IS NULL THEN RAISE EXCEPTION 'CANVA_INVALID' USING ERRCODE='22023'; END IF;
  actor:=hon.canva_actor(p_subject);
  c:=hon.canva_live(actor);
  IF c.id IS NULL OR c.status<>'CONNECTED' THEN RAISE EXCEPTION 'CANVA_NOT_CONNECTED' USING ERRCODE='P0002'; END IF;
  SELECT * INTO l FROM hon.canva_design_links x WHERE x.id=p_link AND x.connection_id=c.id AND x.school_id=hon.current_school_id() FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'CANVA_LINK_NOT_FOUND' USING ERRCODE='P0002'; END IF;
  UPDATE hon.canva_design_links SET last_export_at=clock_timestamp(),export_count=export_count+1 WHERE id=l.id RETURNING * INTO l;
  PERFORM hon.canva_audit(actor,'canva.design_exported',l.id,jsonb_build_object('exportCount',l.export_count),p_request);
  RETURN jsonb_build_object('linkId',l.id,'canvaDesignId',l.canva_design_id);
END $$;

REVOKE ALL ON FUNCTION hon.guard_canva(),hon.canva_check_credential(),hon.canva_actor(text),hon.canva_audit(uuid,text,uuid,jsonb,uuid),
  hon.canva_live(uuid),hon.canva_text_ok(jsonb,text),hon.read_canva(text,jsonb),hon.start_canva_connect(text,text),hon.claim_canva_connect(text,text),
  hon.record_canva_connection(text,jsonb,uuid),hon.read_canva_credential(text),hon.rotate_canva_credential(text,jsonb,uuid),
  hon.disconnect_canva(text,uuid),hon.record_canva_send(text,jsonb,uuid),hon.begin_canva_export(text,uuid,uuid) FROM PUBLIC;
DO $$ BEGIN
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='hon_runtime') THEN
    GRANT EXECUTE ON FUNCTION hon.read_canva(text,jsonb),hon.start_canva_connect(text,text),hon.claim_canva_connect(text,text),
      hon.record_canva_connection(text,jsonb,uuid),hon.read_canva_credential(text),hon.rotate_canva_credential(text,jsonb,uuid),
      hon.disconnect_canva(text,uuid),hon.record_canva_send(text,jsonb,uuid),hon.begin_canva_export(text,uuid,uuid) TO hon_runtime;
  END IF;
END $$;

COMMIT;
