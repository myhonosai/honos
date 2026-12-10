BEGIN;

-- 0779 Lobby TV links for slide decks (slide show S2; coordinator-allocated 2026-12-10; spec /mnt/project-files/slide-show/SPEC.md,
-- docs/architecture/CREATIVE_DESIGN_EDITOR.md). Owner decision (David, marketing plan): slide shows, decks first (0778), then
-- a lobby TV mode.
--   T1  A person with creative.design.manage at the session school turns on "Show on a TV" for an ACTIVE SLIDES_16_9 school
--       design. HON makes one unguessable 43-character token (32 random bytes) and a seconds-per-slide of 5 to 60. One live
--       link per deck: NEW replaces it (the old token stops at once), OFF revokes it, SECONDS changes the timing only.
--       creative.design.read holders see the live link. Exact idempotent commands; ids-only audit and inert outbox.
--   T2  The public TV read (no session) is named by the token alone. It answers only while the link is live, the deck is
--       ACTIVE and SLIDES_16_9, the school and organization are ACTIVE and the organization's paid access is in effect, and
--       then only the school's name, the deck's name and version, the seconds and the document. A photo is served only
--       when it is placed in that deck.
--   T3  Links are never deleted; a revoked link never comes back; only the seconds of a live link and its single revoke
--       change. Forced RLS, no policy, no table privilege.
-- Nothing here sends, publishes, charges, spends credits or calls an AI or any other outside service.
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname=current_user AND (rolsuper OR rolbypassrls)
    AND rolname NOT IN ('hon_runtime','anon','authenticated','service_role')) THEN RAISE EXCEPTION 'Trusted migration owner required'; END IF;
  IF to_regprocedure('hon.require_creative_design_actor(text,text)') IS NULL OR to_regclass('hon.school_creative_designs') IS NULL
    OR to_regprocedure('hon.school_media_new_token()') IS NULL OR to_regprocedure('hon.saas_entitlement_json(uuid)') IS NULL
    OR (hon.creative_design_size('SLIDES_16_9')).sides IS DISTINCT FROM 20 THEN RAISE EXCEPTION '0779 requires 0617, 0628 and 0778'; END IF;
END $$;

CREATE TABLE hon.school_design_tv_links (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL,
  school_id uuid NOT NULL,
  design_id uuid NOT NULL REFERENCES hon.school_creative_designs(id) ON DELETE RESTRICT,
  token text NOT NULL UNIQUE CHECK (token ~ '^[A-Za-z0-9_-]{43}$'),
  seconds_per_slide integer NOT NULL CHECK (seconds_per_slide >= 5 AND seconds_per_slide <= 60),
  created_by_principal_id uuid NOT NULL REFERENCES hon.principals(id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  revoked_by_principal_id uuid REFERENCES hon.principals(id) ON DELETE RESTRICT,
  revoked_at timestamptz,
  FOREIGN KEY (school_id,organization_id) REFERENCES hon.schools(id,organization_id) ON DELETE RESTRICT,
  CHECK ((revoked_at IS NULL) = (revoked_by_principal_id IS NULL))
);
CREATE UNIQUE INDEX school_design_tv_links_live ON hon.school_design_tv_links(design_id) WHERE revoked_at IS NULL;
CREATE INDEX school_design_tv_links_scope_idx ON hon.school_design_tv_links(organization_id,school_id,design_id);
ALTER TABLE hon.school_design_tv_links ENABLE ROW LEVEL SECURITY;
ALTER TABLE hon.school_design_tv_links FORCE ROW LEVEL SECURITY;

-- T3 never deleted or truncated; scope, deck, token, creator and creation time never change; a revoked link is frozen.
CREATE FUNCTION hon.guard_school_design_tv_link() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,hon AS $$
BEGIN
  IF TG_OP IN ('DELETE','TRUNCATE') THEN RAISE EXCEPTION 'DESIGN_TV_LINK_IMMUTABLE' USING ERRCODE='55000'; END IF;
  IF OLD.revoked_at IS NOT NULL OR NEW.id<>OLD.id OR NEW.organization_id<>OLD.organization_id OR NEW.school_id<>OLD.school_id
    OR NEW.design_id<>OLD.design_id OR NEW.token<>OLD.token OR NEW.created_by_principal_id<>OLD.created_by_principal_id
    OR NEW.created_at<>OLD.created_at THEN
    RAISE EXCEPTION 'DESIGN_TV_LINK_IMMUTABLE' USING ERRCODE='55000'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER immutable BEFORE UPDATE OR DELETE ON hon.school_design_tv_links FOR EACH ROW EXECUTE FUNCTION hon.guard_school_design_tv_link();
CREATE TRIGGER no_truncate BEFORE TRUNCATE ON hon.school_design_tv_links FOR EACH STATEMENT EXECUTE FUNCTION hon.guard_school_design_tv_link();

CREATE FUNCTION hon.school_design_tv_link_json(x hon.school_design_tv_links) RETURNS jsonb
LANGUAGE sql STABLE SET search_path=pg_catalog,hon AS $$
  SELECT jsonb_build_object('linkId',x.id,'token',x.token,'secondsPerSlide',x.seconds_per_slide,'createdAt',hon.saas_ts(x.created_at))
$$;

-- {designId, link|null}: the live link of one of the session school's designs.
CREATE FUNCTION hon.read_school_design_tv_link(subject text,p_design uuid) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE org uuid:=hon.current_organization_id(); school uuid:=hon.current_school_id(); x hon.school_design_tv_links%ROWTYPE;
BEGIN
  PERFORM hon.require_creative_design_actor(subject,'creative.design.read');
  IF p_design IS NULL OR NOT EXISTS(SELECT 1 FROM hon.school_creative_designs d WHERE d.id=p_design AND d.organization_id=org AND d.school_id=school) THEN
    RAISE EXCEPTION 'CREATIVE_DESIGN_NOT_FOUND' USING ERRCODE='P0002'; END IF;
  SELECT * INTO x FROM hon.school_design_tv_links l WHERE l.design_id=p_design AND l.organization_id=org AND l.school_id=school AND l.revoked_at IS NULL;
  RETURN jsonb_build_object('designId',p_design,'link',CASE WHEN x.id IS NULL THEN NULL ELSE hon.school_design_tv_link_json(x) END);
END $$;

-- p (all keys): {designId, action NEW|SECONDS|OFF, secondsPerSlide 5-60 (NEW, SECONDS) or null (OFF)}. Returns {designId, link|null}.
CREATE FUNCTION hon.set_school_design_tv_link(subject text,p jsonb,key text,request uuid,correlation uuid) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE org uuid:=hon.current_organization_id(); school uuid:=hon.current_school_id(); actor uuid; fp text; reserved boolean;
  prior hon.idempotency_records%ROWTYPE; d hon.school_creative_designs%ROWTYPE; live hon.school_design_tv_links%ROWTYPE;
  made hon.school_design_tv_links%ROWTYPE; v_action text; v_seconds integer; result jsonb;
BEGIN
  IF jsonb_typeof(p) IS DISTINCT FROM 'object'
    OR (SELECT array_agg(k ORDER BY k) FROM jsonb_object_keys(p) k) IS DISTINCT FROM ARRAY['action','designId','secondsPerSlide']
    OR jsonb_typeof(p->'designId') IS DISTINCT FROM 'string' OR p->>'designId' !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
    OR jsonb_typeof(p->'action') IS DISTINCT FROM 'string' OR p->>'action' NOT IN ('NEW','SECONDS','OFF')
    OR (p->>'action'='OFF' AND jsonb_typeof(p->'secondsPerSlide') IS DISTINCT FROM 'null')
    OR (p->>'action'<>'OFF' AND (jsonb_typeof(p->'secondsPerSlide') IS DISTINCT FROM 'number'
      OR (p->'secondsPerSlide')::text !~ '^[1-9][0-9]?$' OR (p->>'secondsPerSlide')::integer NOT BETWEEN 5 AND 60))
    OR NOT hon.membership_command_args_ok(subject,key,request,correlation) THEN
    RAISE EXCEPTION 'VALIDATION_FAILED' USING ERRCODE='22023'; END IF;
  v_action:=p->>'action'; v_seconds:=CASE WHEN v_action<>'OFF' THEN (p->>'secondsPerSlide')::integer END;
  fp:=encode(sha256(convert_to(jsonb_build_object('operation','creative_design.tv','input',p)::text,'UTF8')),'hex');
  actor:=hon.require_creative_design_actor(subject,'creative.design.manage');
  INSERT INTO hon.idempotency_records(organization_id,school_id,principal_id,idempotency_key,request_fingerprint,status,expires_at)
    VALUES(org,school,actor,key,fp,'IN_PROGRESS',clock_timestamp()+interval '24 hours')
    ON CONFLICT(organization_id,school_id,principal_id,idempotency_key) DO NOTHING RETURNING true INTO reserved;
  IF NOT coalesce(reserved,false) THEN
    SELECT * INTO prior FROM hon.idempotency_records WHERE organization_id=org AND school_id=school AND principal_id=actor AND idempotency_key=key FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'IDEMPOTENCY_IN_PROGRESS' USING ERRCODE='40001'; END IF;
    IF prior.request_fingerprint<>fp THEN RAISE EXCEPTION 'IDEMPOTENCY_KEY_REUSED' USING ERRCODE='23505'; END IF;
    IF prior.status<>'COMPLETED' OR jsonb_typeof(prior.response_body) IS DISTINCT FROM 'object' THEN RAISE EXCEPTION 'IDEMPOTENCY_IN_PROGRESS' USING ERRCODE='40001'; END IF;
    RETURN jsonb_build_object('result',prior.response_body,'replayed',true);
  END IF;
  -- The deck's row lock orders this against saves, archives and other TV commands for the same deck.
  SELECT * INTO d FROM hon.school_creative_designs x WHERE x.id=(p->>'designId')::uuid AND x.organization_id=org AND x.school_id=school FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'CREATIVE_DESIGN_NOT_FOUND' USING ERRCODE='P0002'; END IF;
  SELECT * INTO live FROM hon.school_design_tv_links l WHERE l.design_id=d.id AND l.revoked_at IS NULL FOR UPDATE;
  IF v_action<>'OFF' AND (d.status<>'ACTIVE' OR d.size_code<>'SLIDES_16_9') THEN RAISE EXCEPTION 'DESIGN_TV_NOT_A_DECK' USING ERRCODE='55000'; END IF;
  IF v_action IN ('SECONDS','OFF') AND live.id IS NULL THEN RAISE EXCEPTION 'DESIGN_TV_LINK_NOT_FOUND' USING ERRCODE='P0002'; END IF;
  IF v_action IN ('NEW','OFF') AND live.id IS NOT NULL THEN
    UPDATE hon.school_design_tv_links SET revoked_at=clock_timestamp(),revoked_by_principal_id=actor WHERE id=live.id;
  END IF;
  IF v_action='NEW' THEN
    INSERT INTO hon.school_design_tv_links(organization_id,school_id,design_id,token,seconds_per_slide,created_by_principal_id)
      VALUES(org,school,d.id,hon.school_media_new_token(),v_seconds,actor) RETURNING * INTO made;
  ELSIF v_action='SECONDS' THEN
    UPDATE hon.school_design_tv_links SET seconds_per_slide=v_seconds WHERE id=live.id RETURNING * INTO made;
  END IF;
  result:=jsonb_build_object('designId',d.id,'link',CASE WHEN made.id IS NULL THEN NULL ELSE hon.school_design_tv_link_json(made) END);
  INSERT INTO hon.audit_events(organization_id,school_id,actor_principal_id,source,action_code,entity_type,entity_id,prior_state,next_state,result,request_id,correlation_id)
    VALUES(org,school,actor,'HUMAN_UI','creative_design.tv_'||lower(v_action),'CREATIVE_DESIGN',d.id,
      jsonb_build_object('linkId',live.id),jsonb_build_object('designId',d.id,'linkId',made.id,'secondsPerSlide',made.seconds_per_slide),'SUCCEEDED',request,correlation);
  INSERT INTO hon.outbox_events(organization_id,school_id,event_type,schema_version,aggregate_type,aggregate_id,aggregate_version,correlation_id,causation_id,payload)
    VALUES(org,school,'creative_design.tv_link_changed',1,'CREATIVE_DESIGN',d.id,d.version,correlation,request,
      jsonb_build_object('designId',d.id,'linkId',made.id,'action',v_action));
  UPDATE hon.idempotency_records SET status='COMPLETED',response_status=200,response_body=result
    WHERE organization_id=org AND school_id=school AND principal_id=actor AND idempotency_key=key;
  IF hon.require_creative_design_actor(subject,'creative.design.manage') IS DISTINCT FROM actor THEN
    RAISE EXCEPTION 'CREATIVE_DESIGN_FORBIDDEN' USING ERRCODE='42501'; END IF;
  RETURN jsonb_build_object('result',result,'replayed',false);
END $$;

-- T2 the live link behind a token, only while everything it shows may still be shown (null otherwise).
CREATE FUNCTION hon.design_tv_live_link(p_token text) RETURNS hon.school_design_tv_links
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
  SELECT l.* FROM hon.school_design_tv_links l
  JOIN hon.school_creative_designs d ON d.id=l.design_id AND d.organization_id=l.organization_id AND d.school_id=l.school_id
    AND d.status='ACTIVE' AND d.size_code='SLIDES_16_9'
  JOIN hon.schools s ON s.id=l.school_id AND s.organization_id=l.organization_id AND s.status='ACTIVE'
  JOIN hon.organizations o ON o.id=l.organization_id AND o.status='ACTIVE'
  WHERE p_token ~ '^[A-Za-z0-9_-]{43}$' AND l.token=p_token AND l.revoked_at IS NULL
    AND coalesce((hon.saas_entitlement_json(l.organization_id)->>'inEffect')::boolean,false)
$$;

-- The public TV read (/tv/<token>): {schoolName, name, version, secondsPerSlide, document}, or null.
CREATE FUNCTION hon.resolve_design_tv(p_token text) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
  SELECT jsonb_build_object('schoolName',s.name,'name',d.name,'version',d.version,'secondsPerSlide',l.seconds_per_slide,'document',d.document)
  FROM hon.design_tv_live_link(p_token) l
  JOIN hon.school_creative_designs d ON d.id=l.design_id
  JOIN hon.schools s ON s.id=l.school_id
  WHERE l.id IS NOT NULL
$$;

-- One photo placed in the deck behind a live token: {mediaType, data (base64)}, or null.
CREATE FUNCTION hon.resolve_design_tv_photo(p_token text,p_photo uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
  SELECT jsonb_build_object('mediaType',f.media_type,'data',translate(encode(f.content,'base64'),E'\n',''))
  FROM hon.design_tv_live_link(p_token) l
  JOIN hon.school_creative_designs d ON d.id=l.design_id
  JOIN hon.school_creative_design_photos f ON f.id=p_photo AND f.organization_id=l.organization_id AND f.school_id=l.school_id
  WHERE l.id IS NOT NULL AND EXISTS(SELECT 1 FROM jsonb_array_elements(d.document->'pages') pg, jsonb_array_elements(pg->'elements') e
    WHERE e->>'kind'='image' AND e->>'imageId'=p_photo::text)
$$;

DO $$ DECLARE f regprocedure; r text; BEGIN
  REVOKE ALL ON TABLE hon.school_design_tv_links FROM PUBLIC;
  FOREACH f IN ARRAY ARRAY['hon.guard_school_design_tv_link()','hon.school_design_tv_link_json(hon.school_design_tv_links)',
      'hon.read_school_design_tv_link(text,uuid)','hon.set_school_design_tv_link(text,jsonb,text,uuid,uuid)','hon.design_tv_live_link(text)',
      'hon.resolve_design_tv(text)','hon.resolve_design_tv_photo(text,uuid)']::regprocedure[] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC',f);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role') LOOP
      EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I',f,r); END LOOP;
  END LOOP;
  FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role') LOOP
    EXECUTE format('REVOKE ALL ON TABLE hon.school_design_tv_links FROM %I',r); END LOOP;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='hon_runtime') THEN
    GRANT EXECUTE ON FUNCTION hon.read_school_design_tv_link(text,uuid), hon.set_school_design_tv_link(text,jsonb,text,uuid,uuid),
      hon.resolve_design_tv(text), hon.resolve_design_tv_photo(text,uuid) TO hon_runtime;
  END IF;
END $$;

COMMIT;
