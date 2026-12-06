BEGIN;

-- 0751 Organization CRM phase 3b (David, 2026-12-05, standing approval to build all of Organization CRM; staff SOPs default Locked):
-- staff SOPs. A location keeps its own SOP library (School CRM, sop.manage): titled, grouped by category, versioned, archived.
-- Every eligible staff member at the location reads the current version and acknowledges it (once per version, so an edit asks
-- everyone again); managers see who has not. A live group owner writes a SOP once (Organization CRM item kind SOP, always LOCKED)
-- and sends it to locations, where it is one of the location's SOPs that School CRM cannot change while the group sends it. The
-- group sees, per location, who has not acknowledged the current version. The HON Staff app reads and acknowledges through the same
-- functions. 0062 staff documents are untouched. Spec /mnt/project-files/multi-location-demo/ORG_CRM_0751_SPEC.md.
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname=current_user AND (rolsuper OR rolbypassrls)
    AND rolname NOT IN ('hon_runtime','anon','authenticated','service_role')) THEN RAISE EXCEPTION 'Trusted migration owner required'; END IF;
  IF to_regprocedure('hon.take_organization_rank_chart_update(text,uuid,uuid,uuid)') IS NULL
    OR to_regprocedure('hon.manage_organization_crm_staff(text,jsonb,uuid,uuid,uuid)') IS NULL THEN RAISE EXCEPTION '0751 requires 0749 and 0750'; END IF;
END $$;

INSERT INTO hon.permissions(code,description,is_sensitive,is_staff_assignable) VALUES
  ('sop.manage','Write, version and archive staff SOPs at a location and see who has acknowledged them',false,true);
-- Owners, and roles that could already publish staff documents.
INSERT INTO hon.role_permissions(role_id,organization_id,permission_code)
SELECT r.id,r.organization_id,'sop.manage' FROM hon.roles r WHERE r.is_system_role AND r.code='OWNER' ON CONFLICT DO NOTHING;
INSERT INTO hon.role_permissions(role_id,organization_id,permission_code)
SELECT DISTINCT rp.role_id,rp.organization_id,'sop.manage' FROM hon.role_permissions rp WHERE rp.permission_code='document.publish' ON CONFLICT DO NOTHING;

CREATE TABLE hon.school_sops (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL,
  school_id uuid NOT NULL,
  title text NOT NULL CHECK (length(btrim(title)) BETWEEN 1 AND 200 AND title=btrim(title) AND title !~ '[[:cntrl:]]'),
  category text NOT NULL CHECK (length(btrim(category)) BETWEEN 1 AND 60 AND category=btrim(category) AND category !~ '[[:cntrl:]]'),
  status text NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE','ARCHIVED')),
  current_version integer NOT NULL CHECK (current_version>=1),
  revision integer NOT NULL DEFAULT 1 CHECK (revision>=1),
  created_by_principal_id uuid NOT NULL REFERENCES hon.principals(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (school_id, organization_id) REFERENCES hon.schools(id, organization_id),
  UNIQUE (id, organization_id, school_id)
);
CREATE UNIQUE INDEX school_sops_live_title ON hon.school_sops(school_id, lower(title)) WHERE status='ACTIVE';
CREATE INDEX school_sops_scope ON hon.school_sops(organization_id, school_id, status);

CREATE TABLE hon.school_sop_versions (
  sop_id uuid NOT NULL,
  organization_id uuid NOT NULL,
  school_id uuid NOT NULL,
  version integer NOT NULL CHECK (version>=1),
  title text NOT NULL,
  category text NOT NULL,
  body text NOT NULL CHECK (length(btrim(body)) BETWEEN 1 AND 100000 AND body !~ '[\x01-\x08\x0B\x0C\x0E-\x1F\x7F]'),
  content_hash text NOT NULL CHECK (content_hash=encode(sha256(convert_to(title||E'\n'||category||E'\n'||body,'UTF8')),'hex')),
  organization_item_version integer CHECK (organization_item_version>=1),
  created_by_principal_id uuid NOT NULL REFERENCES hon.principals(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (sop_id, version),
  FOREIGN KEY (sop_id, organization_id, school_id) REFERENCES hon.school_sops(id, organization_id, school_id)
);

CREATE TABLE hon.school_sop_acknowledgements (
  sop_id uuid NOT NULL,
  version integer NOT NULL,
  organization_id uuid NOT NULL,
  school_id uuid NOT NULL,
  principal_id uuid NOT NULL REFERENCES hon.principals(id),
  acknowledged_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (sop_id, version, principal_id),
  FOREIGN KEY (sop_id, version) REFERENCES hon.school_sop_versions(sop_id, version),
  FOREIGN KEY (sop_id, organization_id, school_id) REFERENCES hon.school_sops(id, organization_id, school_id)
);

CREATE TABLE hon.school_sop_requests (
  organization_id uuid NOT NULL,
  school_id uuid NOT NULL,
  principal_id uuid NOT NULL REFERENCES hon.principals(id),
  idempotency_key uuid NOT NULL,
  fingerprint text NOT NULL,
  response jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (organization_id, school_id, principal_id, idempotency_key),
  FOREIGN KEY (school_id, organization_id) REFERENCES hon.schools(id, organization_id)
);

DO $$ DECLARE t text; BEGIN
  FOREACH t IN ARRAY ARRAY['school_sops','school_sop_versions','school_sop_acknowledgements','school_sop_requests'] LOOP
    EXECUTE format('ALTER TABLE hon.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE hon.%I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('REVOKE ALL ON TABLE hon.%I FROM PUBLIC', t);
    IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='hon_runtime') THEN EXECUTE format('REVOKE ALL ON TABLE hon.%I FROM hon_runtime', t); END IF;
  END LOOP;
END $$;
CREATE TRIGGER immutable BEFORE UPDATE OR DELETE ON hon.school_sop_versions FOR EACH ROW EXECUTE FUNCTION hon.guard_organization_crm_history();
CREATE TRIGGER no_truncate BEFORE TRUNCATE ON hon.school_sop_versions FOR EACH STATEMENT EXECUTE FUNCTION hon.guard_organization_crm_history();
CREATE TRIGGER immutable BEFORE UPDATE OR DELETE ON hon.school_sop_acknowledgements FOR EACH ROW EXECUTE FUNCTION hon.guard_organization_crm_history();
CREATE TRIGGER no_truncate BEFORE TRUNCATE ON hon.school_sop_acknowledgements FOR EACH STATEMENT EXECUTE FUNCTION hon.guard_organization_crm_history();
CREATE TRIGGER immutable BEFORE UPDATE OR DELETE ON hon.school_sop_requests FOR EACH ROW EXECUTE FUNCTION hon.guard_organization_crm_history();
CREATE TRIGGER no_truncate BEFORE TRUNCATE ON hon.school_sop_requests FOR EACH STATEMENT EXECUTE FUNCTION hon.guard_organization_crm_history();

-- Organization CRM: kind SOP, always LOCKED; a SOP delivery points at the location's SOP.
ALTER TABLE hon.organization_crm_items DROP CONSTRAINT organization_crm_items_kind_check;
ALTER TABLE hon.organization_crm_items ADD CONSTRAINT organization_crm_items_kind_check
  CHECK (kind IN ('PROGRAM','MEMBERSHIP_PLAN','MEMBERSHIP_AGREEMENT','RANK_CHART','SOP'));
ALTER TABLE hon.organization_crm_deliveries ADD COLUMN sop_id uuid;
ALTER TABLE hon.organization_crm_deliveries DROP CONSTRAINT organization_crm_deliveries_one_target;
ALTER TABLE hon.organization_crm_deliveries ADD CONSTRAINT organization_crm_deliveries_one_target
  CHECK (num_nonnulls(program_id, membership_plan_id, agreement_version_id, curriculum_id, sop_id)=1);
ALTER TABLE hon.organization_crm_deliveries ADD CONSTRAINT organization_crm_deliveries_sop_fkey
  FOREIGN KEY (sop_id, organization_id, school_id) REFERENCES hon.school_sops(id, organization_id, school_id);
CREATE UNIQUE INDEX organization_crm_deliveries_live_sop ON hon.organization_crm_deliveries(sop_id)
  WHERE status='ACTIVE' AND sop_id IS NOT NULL;

CREATE FUNCTION hon.guard_organization_crm_sop_mode() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,hon AS $$
BEGIN
  IF NEW.kind='SOP' AND NEW.mode<>'LOCKED' THEN RAISE EXCEPTION 'ORGANIZATION_CRM_INPUT_INVALID' USING ERRCODE='22023'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER organization_crm_sop_mode BEFORE INSERT OR UPDATE ON hon.organization_crm_items FOR EACH ROW
  EXECUTE FUNCTION hon.guard_organization_crm_sop_mode();

CREATE OR REPLACE FUNCTION hon.organization_crm_kind_ok(p_kind text) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,hon AS $$ SELECT p_kind IN ('PROGRAM','MEMBERSHIP_PLAN','MEMBERSHIP_AGREEMENT','RANK_CHART','SOP') $$;

-- A SOP's content: exactly title (1..200), category (1..60), body (1..100000), each without control characters (the body may hold
-- tabs and line breaks). Title and category are trimmed. p_code is the error raised.
CREATE FUNCTION hon.school_sop_content(p jsonb, p_code text) RETURNS jsonb
LANGUAGE plpgsql IMMUTABLE SET search_path=pg_catalog,hon AS $$
BEGIN
  IF p IS NULL OR jsonb_typeof(p)<>'object' OR ARRAY(SELECT jsonb_object_keys(p) ORDER BY 1)<>ARRAY['body','category','title']
    OR jsonb_typeof(p->'title')<>'string' OR length(btrim(p->>'title')) NOT BETWEEN 1 AND 200 OR (p->>'title') ~ '[[:cntrl:]]'
    OR jsonb_typeof(p->'category')<>'string' OR length(btrim(p->>'category')) NOT BETWEEN 1 AND 60 OR (p->>'category') ~ '[[:cntrl:]]'
    OR jsonb_typeof(p->'body')<>'string' OR length(btrim(p->>'body')) NOT BETWEEN 1 AND 100000
    OR (p->>'body') ~ '[\x01-\x08\x0B\x0C\x0E-\x1F\x7F]' THEN
    RAISE EXCEPTION '%', p_code USING ERRCODE='22023'; END IF;
  RETURN jsonb_build_object('title',btrim(p->>'title'),'category',btrim(p->>'category'),'body',p->>'body');
END $$;

-- Write a SOP's next version (private): a new SOP when p_sop is null. The caller holds the school's SOP lock and has checked the
-- title and the limit. Returns the SOP.
CREATE FUNCTION hon.school_sop_write(p_sop uuid, p_org uuid, p_school uuid, c jsonb, p_actor uuid, p_item_version integer) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE v_id uuid:=p_sop; v_version integer;
BEGIN
  IF v_id IS NULL THEN
    INSERT INTO hon.school_sops(organization_id,school_id,title,category,current_version,created_by_principal_id)
      VALUES(p_org,p_school,c->>'title',c->>'category',1,p_actor) RETURNING id INTO v_id;
    v_version:=1;
  ELSE
    UPDATE hon.school_sops SET title=c->>'title', category=c->>'category', status='ACTIVE', current_version=current_version+1,
      revision=revision+1, updated_at=now() WHERE id=v_id AND organization_id=p_org AND school_id=p_school RETURNING current_version INTO v_version;
  END IF;
  INSERT INTO hon.school_sop_versions(sop_id,organization_id,school_id,version,title,category,body,content_hash,organization_item_version,created_by_principal_id)
    VALUES(v_id,p_org,p_school,v_version,c->>'title',c->>'category',c->>'body',
      encode(sha256(convert_to((c->>'title')||E'\n'||(c->>'category')||E'\n'||(c->>'body'),'UTF8')),'hex'),p_item_version,p_actor);
  RETURN v_id;
END $$;

-- A SOP's current content in the item content shape.
CREATE FUNCTION hon.school_sop_current(p_sop uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
  SELECT jsonb_build_object('title',v.title,'category',v.category,'body',v.body) FROM hon.school_sops s
  JOIN hon.school_sop_versions v ON v.sop_id=s.id AND v.version=s.current_version WHERE s.id=p_sop
$$;

-- The location's staff who are asked to acknowledge SOPs: eligible staff members (live grant, staff role, not HQ, not family).
CREATE FUNCTION hon.school_sop_staff(p_org uuid, p_school uuid) RETURNS TABLE(principal_id uuid, name text)
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
  SELECT p.id, p.display_name FROM hon.principals p
  WHERE p.id IN (SELECT g.principal_id FROM hon.principal_role_grants g WHERE g.organization_id=p_org AND g.school_id=p_school
      AND g.revoked_at IS NULL AND g.effective_from<=clock_timestamp() AND (g.effective_until IS NULL OR g.effective_until>clock_timestamp()))
    AND hon.staff_member_eligible(p.id,p_org,p_school)
    AND NOT EXISTS(SELECT 1 FROM hon.family_access_grants f WHERE f.principal_id=p.id AND f.effective_from<=clock_timestamp()
      AND (f.effective_until IS NULL OR f.effective_until>clock_timestamp()))
$$;

-- Live sop.manage at the session school.
CREATE FUNCTION hon.school_sop_can_manage(p_actor uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
  SELECT EXISTS(SELECT 1 FROM hon.principal_role_grants g JOIN hon.roles r ON r.id=g.role_id AND r.organization_id=g.organization_id
    JOIN hon.role_permissions rp ON rp.role_id=r.id AND rp.organization_id=r.organization_id
    WHERE g.principal_id=p_actor AND g.organization_id=hon.current_organization_id() AND g.school_id=hon.current_school_id()
      AND g.revoked_at IS NULL AND g.effective_from<=clock_timestamp() AND (g.effective_until IS NULL OR g.effective_until>clock_timestamp())
      AND (r.management_school_id IS NULL OR r.management_school_id=g.school_id) AND rp.permission_code='sop.manage')
$$;

-- One SOP as School CRM shows it (private). p_staff: the staff list with each one's acknowledgement of the current version; null
-- leaves out the staff and the counts. p_body includes the current text.
CREATE FUNCTION hon.school_sop_json(p_sop uuid, p_viewer uuid, p_staff uuid[], p_body boolean) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
  SELECT jsonb_build_object('sopId',s.id,'title',s.title,'category',s.category,'status',s.status,'version',s.current_version,
      'revision',s.revision,'updatedAt',s.updated_at,
      'acknowledgedAt',(SELECT a.acknowledged_at FROM hon.school_sop_acknowledgements a WHERE a.sop_id=s.id AND a.version=s.current_version
        AND a.principal_id=p_viewer),
      'organization',(SELECT jsonb_build_object('itemId',i.id,'mode',i.mode) FROM hon.organization_crm_deliveries d
        JOIN hon.organization_crm_items i ON i.id=d.item_id WHERE d.sop_id=s.id AND d.status='ACTIVE'))
    || CASE WHEN p_body THEN jsonb_build_object('body',v.body) ELSE '{}'::jsonb END
    || CASE WHEN p_staff IS NULL THEN '{}'::jsonb ELSE jsonb_build_object('staffCount',cardinality(p_staff),
      'acknowledgedCount',(SELECT count(*) FROM hon.school_sop_acknowledgements a WHERE a.sop_id=s.id AND a.version=s.current_version
        AND a.principal_id=ANY(p_staff))) END
  FROM hon.school_sops s JOIN hon.school_sop_versions v ON v.sop_id=s.id AND v.version=s.current_version WHERE s.id=p_sop
$$;

-- School CRM and the HON Staff app: the SOPs at the session school. Without p_sop, the list (no text); with p_sop, that SOP with its
-- text and, for managers, each staff member's acknowledgement of the current version. Staff see ACTIVE SOPs; managers also archived.
CREATE FUNCTION hon.read_school_sops(p_subject text, p_sop uuid) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE actor uuid:=hon.organization_crm_human(p_subject); org uuid:=hon.current_organization_id(); school uuid:=hon.current_school_id();
  manager boolean; staff uuid[]; s hon.school_sops%ROWTYPE;
BEGIN
  manager:=hon.school_sop_can_manage(actor);
  IF manager THEN staff:=ARRAY(SELECT x.principal_id FROM hon.school_sop_staff(org,school) x ORDER BY x.principal_id); END IF;
  IF p_sop IS NULL THEN
    RETURN jsonb_build_object('canManage',manager,'sops',coalesce((SELECT jsonb_agg(hon.school_sop_json(x.id,actor,staff,false)
        ORDER BY x.status, lower(x.category), lower(x.title), x.id)
      FROM hon.school_sops x WHERE x.organization_id=org AND x.school_id=school AND (manager OR x.status='ACTIVE')),'[]'::jsonb));
  END IF;
  SELECT * INTO s FROM hon.school_sops x WHERE x.id=p_sop AND x.organization_id=org AND x.school_id=school AND (manager OR x.status='ACTIVE');
  IF NOT FOUND THEN RAISE EXCEPTION 'SOP_NOT_FOUND' USING ERRCODE='P0002'; END IF;
  RETURN jsonb_build_object('canManage',manager,'sop',hon.school_sop_json(s.id,actor,staff,true)
    || CASE WHEN manager THEN jsonb_build_object('staff',coalesce((SELECT jsonb_agg(jsonb_build_object('principalId',x.principal_id,'name',x.name,
        'acknowledgedAt',(SELECT a.acknowledged_at FROM hon.school_sop_acknowledgements a WHERE a.sop_id=s.id AND a.version=s.current_version
          AND a.principal_id=x.principal_id)) ORDER BY lower(x.name), x.principal_id)
      FROM hon.school_sop_staff(org,school) x),'[]'::jsonb)) ELSE '{}'::jsonb END);
END $$;

-- School CRM: write, edit (a new version everyone acknowledges again), archive and restore SOPs (sop.manage). A SOP the organization
-- sends is refused (ORGANIZATION_LOCKED). Idempotent per key.
CREATE FUNCTION hon.manage_school_sop(p_subject text, p_input jsonb, p_key uuid, p_request uuid, p_correlation uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE org uuid:=hon.current_organization_id(); school uuid:=hon.current_school_id(); actor uuid; op text; fp text; prior jsonb;
  keys text[]; c jsonb; s hon.school_sops%ROWTYPE; v_id uuid; v_status text; response jsonb;
BEGIN
  IF p_key IS NULL OR p_request IS NULL OR p_correlation IS NULL OR p_input IS NULL OR jsonb_typeof(p_input)<>'object' THEN
    RAISE EXCEPTION 'SOP_INVALID' USING ERRCODE='22023'; END IF;
  actor:=hon.organization_crm_human(p_subject);
  IF NOT hon.school_sop_can_manage(actor) THEN RAISE EXCEPTION 'ORGANIZATION_CRM_FORBIDDEN' USING ERRCODE='42501'; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('school_sop:'||school::text,0));
  fp:=encode(sha256(convert_to(p_input::text,'UTF8')),'hex');
  SELECT r.response INTO prior FROM hon.school_sop_requests r WHERE r.organization_id=org AND r.school_id=school AND r.principal_id=actor
    AND r.idempotency_key=p_key AND r.fingerprint=fp;
  IF FOUND THEN RETURN prior || jsonb_build_object('replayed',true); END IF;
  IF EXISTS(SELECT 1 FROM hon.school_sop_requests r WHERE r.organization_id=org AND r.school_id=school AND r.principal_id=actor AND r.idempotency_key=p_key) THEN
    RAISE EXCEPTION 'SOP_KEY_REUSED' USING ERRCODE='23505'; END IF;
  op:=p_input->>'operation';
  keys:=ARRAY(SELECT jsonb_object_keys(p_input) ORDER BY 1);
  IF NOT (op='CREATE' AND keys=ARRAY['body','category','operation','title']
      OR op='UPDATE' AND keys=ARRAY['body','category','expectedRevision','operation','sopId','title']
      OR op IN ('ARCHIVE','RESTORE') AND keys=ARRAY['expectedRevision','operation','sopId']) THEN
    RAISE EXCEPTION 'SOP_INVALID' USING ERRCODE='22023'; END IF;
  IF op IN ('CREATE','UPDATE') THEN c:=hon.school_sop_content(p_input - 'operation' - 'sopId' - 'expectedRevision','SOP_INVALID'); END IF;
  IF op<>'CREATE' THEN
    IF jsonb_typeof(p_input->'sopId')<>'string' OR (p_input->>'sopId') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
      OR jsonb_typeof(p_input->'expectedRevision')<>'number' OR (p_input->>'expectedRevision') !~ '^[1-9][0-9]{0,8}$' THEN
      RAISE EXCEPTION 'SOP_INVALID' USING ERRCODE='22023'; END IF;
    SELECT * INTO s FROM hon.school_sops x WHERE x.id=(p_input->>'sopId')::uuid AND x.organization_id=org AND x.school_id=school FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'SOP_NOT_FOUND' USING ERRCODE='P0002'; END IF;
    IF s.revision<>(p_input->>'expectedRevision')::integer THEN RAISE EXCEPTION 'SOP_VERSION_CONFLICT' USING ERRCODE='40001'; END IF;
    IF EXISTS(SELECT 1 FROM hon.organization_crm_deliveries d WHERE d.sop_id=s.id AND d.status='ACTIVE') THEN
      RAISE EXCEPTION 'ORGANIZATION_LOCKED' USING ERRCODE='42501'; END IF;
  END IF;
  IF op IN ('CREATE','RESTORE') AND (SELECT count(*) FROM hon.school_sops x WHERE x.organization_id=org AND x.school_id=school AND x.status='ACTIVE')>=500 THEN
    RAISE EXCEPTION 'SOP_LIMIT' USING ERRCODE='22023'; END IF;
  IF op IN ('CREATE','UPDATE','RESTORE') AND EXISTS(SELECT 1 FROM hon.school_sops x WHERE x.organization_id=org AND x.school_id=school
      AND x.status='ACTIVE' AND lower(x.title)=lower(coalesce(c->>'title',s.title)) AND x.id IS DISTINCT FROM s.id) THEN
    RAISE EXCEPTION 'SOP_TITLE_EXISTS' USING ERRCODE='23505'; END IF;
  IF op='CREATE' THEN
    v_id:=hon.school_sop_write(NULL,org,school,c,actor,NULL);
  ELSIF op='UPDATE' THEN
    IF s.status<>'ACTIVE' THEN RAISE EXCEPTION 'SOP_NOT_FOUND' USING ERRCODE='P0002'; END IF;
    IF c=hon.school_sop_current(s.id) THEN RAISE EXCEPTION 'SOP_NO_CHANGE' USING ERRCODE='22023'; END IF;
    v_id:=hon.school_sop_write(s.id,org,school,c,actor,NULL);
  ELSE
    v_status:=(CASE op WHEN 'ARCHIVE' THEN 'ARCHIVED' ELSE 'ACTIVE' END);
    IF s.status=v_status THEN RAISE EXCEPTION 'SOP_NO_CHANGE' USING ERRCODE='22023'; END IF;
    UPDATE hon.school_sops SET status=v_status, revision=revision+1, updated_at=now() WHERE id=s.id;
    v_id:=s.id;
  END IF;
  response:=jsonb_build_object('operation',op,'sop',hon.school_sop_json(v_id,actor,NULL,false));
  INSERT INTO hon.audit_events(organization_id,school_id,actor_principal_id,source,action_code,entity_type,entity_id,prior_state,next_state,result,request_id,correlation_id,occurred_at)
    VALUES(org,school,actor,'HUMAN_UI','school.sop.'||lower(op),'SCHOOL_SOP',v_id,NULL,
      jsonb_build_object('version',response#>'{sop,version}','revision',response#>'{sop,revision}','status',response#>'{sop,status}'),
      'SUCCEEDED',p_request,p_correlation,now());
  INSERT INTO hon.school_sop_requests(organization_id,school_id,principal_id,idempotency_key,fingerprint,response) VALUES(org,school,actor,p_key,fp,response);
  RETURN response || jsonb_build_object('replayed',false);
END $$;

-- School CRM and the HON Staff app: the signed-in staff member has read the current version of an ACTIVE SOP. Acknowledging again
-- returns the first acknowledgement; an older version is refused (SOP_NOT_CURRENT), so nobody acknowledges text they were not shown.
CREATE FUNCTION hon.acknowledge_school_sop(p_subject text, p_sop uuid, p_version integer, p_request uuid, p_correlation uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE actor uuid; org uuid:=hon.current_organization_id(); school uuid:=hon.current_school_id(); s hon.school_sops%ROWTYPE; at timestamptz;
BEGIN
  IF p_sop IS NULL OR p_version IS NULL OR p_version<1 OR p_request IS NULL OR p_correlation IS NULL THEN
    RAISE EXCEPTION 'SOP_INVALID' USING ERRCODE='22023'; END IF;
  actor:=hon.organization_crm_human(p_subject);
  -- Only the location's own eligible staff (a live grant here; not HQ visitors or family) acknowledge, the same people the counts use.
  IF NOT EXISTS(SELECT 1 FROM hon.school_sop_staff(org,school) x WHERE x.principal_id=actor) THEN
    RAISE EXCEPTION 'SOP_FORBIDDEN' USING ERRCODE='42501'; END IF;
  SELECT * INTO s FROM hon.school_sops x WHERE x.id=p_sop AND x.organization_id=org AND x.school_id=school AND x.status='ACTIVE' FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'SOP_NOT_FOUND' USING ERRCODE='P0002'; END IF;
  IF s.current_version<>p_version THEN RAISE EXCEPTION 'SOP_NOT_CURRENT' USING ERRCODE='40001'; END IF;
  INSERT INTO hon.school_sop_acknowledgements(sop_id,version,organization_id,school_id,principal_id) VALUES(s.id,p_version,org,school,actor)
    ON CONFLICT DO NOTHING RETURNING acknowledged_at INTO at;
  IF at IS NOT NULL THEN
    INSERT INTO hon.audit_events(organization_id,school_id,actor_principal_id,source,action_code,entity_type,entity_id,prior_state,next_state,result,request_id,correlation_id,occurred_at)
      VALUES(org,school,actor,'HUMAN_UI','school.sop.acknowledge','SCHOOL_SOP',s.id,NULL,jsonb_build_object('version',p_version),'SUCCEEDED',p_request,p_correlation,now());
    RETURN jsonb_build_object('sopId',s.id,'version',p_version,'acknowledgedAt',at,'replayed',false);
  END IF;
  SELECT a.acknowledged_at INTO at FROM hon.school_sop_acknowledgements a WHERE a.sop_id=s.id AND a.version=p_version AND a.principal_id=actor;
  RETURN jsonb_build_object('sopId',s.id,'version',p_version,'acknowledgedAt',at,'replayed',true);
END $$;

-- Put a SOP item's newest content at one location (private). Reuses the live delivery (a new version there), else links the
-- location's ACTIVE SOP of the same title (whatever the letter case; a new version only when its text differs), else creates one.
-- Skip reasons: LOCATION_NOT_ACTIVE, DETACHED, SOP_BELONGS_TO_ANOTHER_ITEM, SOP_LIMIT (500 active at a location).
CREATE FUNCTION hon.organization_crm_deliver_sop(p_item uuid, p_school uuid, p_actor uuid, p_request uuid, p_correlation uuid,
  p_force boolean) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE i hon.organization_crm_items%ROWTYPE; d hon.organization_crm_deliveries%ROWTYPE; c jsonb; v_sop uuid; v_result text;
BEGIN
  SELECT * INTO i FROM hon.organization_crm_items WHERE id=p_item FOR UPDATE;
  SELECT content INTO c FROM hon.organization_crm_item_versions WHERE item_id=i.id AND version=i.content_version;
  IF NOT EXISTS(SELECT 1 FROM hon.schools s WHERE s.id=p_school AND s.organization_id=i.organization_id AND s.status='ACTIVE') THEN
    RETURN jsonb_build_object('schoolId',p_school,'result','SKIPPED','reason','LOCATION_NOT_ACTIVE'); END IF;
  -- Same lock as School CRM SOP commands, so titles, the limit and versions are read after any school write commits.
  PERFORM pg_advisory_xact_lock(hashtextextended('school_sop:'||p_school::text,0));
  SELECT * INTO d FROM hon.organization_crm_deliveries WHERE item_id=i.id AND school_id=p_school FOR UPDATE;
  IF FOUND THEN
    IF d.status<>'ACTIVE' THEN RETURN jsonb_build_object('schoolId',p_school,'result','SKIPPED','reason','DETACHED'); END IF;
    IF d.delivered_version=i.content_version THEN RETURN jsonb_build_object('schoolId',p_school,'result','CURRENT','sopId',d.sop_id); END IF;
    PERFORM 1 FROM hon.school_sops WHERE id=d.sop_id FOR UPDATE;
    -- A group rename onto another ACTIVE SOP's title at this location skips here (the version waits) instead of failing everywhere.
    IF EXISTS(SELECT 1 FROM hon.school_sops x WHERE x.organization_id=i.organization_id AND x.school_id=p_school AND x.status='ACTIVE'
      AND lower(x.title)=lower(c->>'title') AND x.id<>d.sop_id) THEN
      RETURN jsonb_build_object('schoolId',p_school,'result','SKIPPED','reason','SOP_TITLE_EXISTS'); END IF;
    IF hon.school_sop_current(d.sop_id)<>c THEN PERFORM hon.school_sop_write(d.sop_id,i.organization_id,p_school,c,p_actor,i.content_version); END IF;
    UPDATE hon.organization_crm_deliveries SET delivered_version=i.content_version, updated_at=now() WHERE id=d.id;
    v_sop:=d.sop_id; v_result:='UPDATED';
  ELSE
    SELECT x.id INTO v_sop FROM hon.school_sops x WHERE x.organization_id=i.organization_id AND x.school_id=p_school AND x.status='ACTIVE'
      AND lower(x.title)=lower(c->>'title') FOR UPDATE;
    IF v_sop IS NOT NULL THEN
      IF EXISTS(SELECT 1 FROM hon.organization_crm_deliveries x WHERE x.sop_id=v_sop AND x.status='ACTIVE') THEN
        RETURN jsonb_build_object('schoolId',p_school,'result','SKIPPED','reason','SOP_BELONGS_TO_ANOTHER_ITEM'); END IF;
      IF hon.school_sop_current(v_sop)<>c THEN PERFORM hon.school_sop_write(v_sop,i.organization_id,p_school,c,p_actor,i.content_version); END IF;
      v_result:='LINKED';
    ELSE
      IF (SELECT count(*) FROM hon.school_sops x WHERE x.organization_id=i.organization_id AND x.school_id=p_school AND x.status='ACTIVE')>=500 THEN
        RETURN jsonb_build_object('schoolId',p_school,'result','SKIPPED','reason','SOP_LIMIT'); END IF;
      v_sop:=hon.school_sop_write(NULL,i.organization_id,p_school,c,p_actor,i.content_version);
      v_result:='CREATED';
    END IF;
    INSERT INTO hon.organization_crm_deliveries(item_id,organization_id,school_id,sop_id,delivered_version)
      VALUES(i.id,i.organization_id,p_school,v_sop,i.content_version);
  END IF;
  INSERT INTO hon.audit_events(organization_id,school_id,actor_principal_id,source,action_code,entity_type,entity_id,prior_state,next_state,result,request_id,correlation_id,occurred_at)
    VALUES(i.organization_id,p_school,p_actor,'HUMAN_UI','organization.sop.deliver','SCHOOL_SOP',v_sop,NULL,
      jsonb_build_object('itemId',i.id,'mode',i.mode,'version',i.content_version,'result',v_result),'SUCCEEDED',p_request,p_correlation,now());
  RETURN jsonb_build_object('schoolId',p_school,'result',v_result,'sopId',v_sop);
END $$;

-- Checked content for any kind (private): 0749 plus SOP (one active group SOP a title, whatever the letter case).
CREATE OR REPLACE FUNCTION hon.organization_crm_checked_content(p_kind text, p_content jsonb, org uuid, p_item uuid, op text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE c jsonb;
BEGIN
  IF p_kind='PROGRAM' THEN
    c:=hon.organization_crm_program_content(p_content);
    IF EXISTS(SELECT 1 FROM hon.organization_crm_items x WHERE x.organization_id=org AND x.status='ACTIVE' AND x.kind='PROGRAM' AND x.name=c->>'name'
        AND x.id IS DISTINCT FROM p_item) THEN RAISE EXCEPTION 'ORGANIZATION_CRM_NAME_EXISTS' USING ERRCODE='23505'; END IF;
  ELSIF p_kind='MEMBERSHIP_PLAN' THEN
    c:=hon.organization_crm_plan_content(p_content);
    IF jsonb_typeof(c->'programItemId')='string' AND NOT EXISTS(SELECT 1 FROM hon.organization_crm_items x
        WHERE x.id=(c->>'programItemId')::uuid AND x.organization_id=org AND x.kind='PROGRAM') THEN
      RAISE EXCEPTION 'ORGANIZATION_CRM_INPUT_INVALID' USING ERRCODE='22023'; END IF;
    IF EXISTS(SELECT 1 FROM hon.organization_crm_items x JOIN hon.organization_crm_item_versions v ON v.item_id=x.id AND v.version=x.content_version
        WHERE x.organization_id=org AND x.status='ACTIVE' AND x.kind='MEMBERSHIP_PLAN' AND v.content->>'planCode'=c->>'planCode'
        AND x.id IS DISTINCT FROM p_item) THEN RAISE EXCEPTION 'ORGANIZATION_CRM_NAME_EXISTS' USING ERRCODE='23505'; END IF;
    IF op='UPDATE' AND c->>'planCode' IS DISTINCT FROM (SELECT v.content->>'planCode' FROM hon.organization_crm_item_versions v
        JOIN hon.organization_crm_items x ON x.id=v.item_id AND v.version=x.content_version WHERE x.id=p_item) THEN
      RAISE EXCEPTION 'ORGANIZATION_CRM_INPUT_INVALID' USING ERRCODE='22023'; END IF;
  ELSIF p_kind='MEMBERSHIP_AGREEMENT' THEN
    c:=hon.organization_crm_agreement_content(p_content);
    -- One agreement per organization, since each location has one.
    IF EXISTS(SELECT 1 FROM hon.organization_crm_items x WHERE x.organization_id=org AND x.status='ACTIVE' AND x.kind='MEMBERSHIP_AGREEMENT'
        AND x.id IS DISTINCT FROM p_item) THEN RAISE EXCEPTION 'ORGANIZATION_CRM_NAME_EXISTS' USING ERRCODE='23505'; END IF;
  ELSIF p_kind='RANK_CHART' THEN
    c:=hon.organization_crm_rank_chart_content(p_content);
    IF EXISTS(SELECT 1 FROM hon.organization_crm_items x WHERE x.organization_id=org AND x.status='ACTIVE' AND x.kind='RANK_CHART'
        AND lower(x.name)=lower(c->>'name') AND x.id IS DISTINCT FROM p_item) THEN RAISE EXCEPTION 'ORGANIZATION_CRM_NAME_EXISTS' USING ERRCODE='23505'; END IF;
  ELSIF p_kind='SOP' THEN
    c:=hon.school_sop_content(p_content,'ORGANIZATION_CRM_INPUT_INVALID');
    IF EXISTS(SELECT 1 FROM hon.organization_crm_items x WHERE x.organization_id=org AND x.status='ACTIVE' AND x.kind='SOP'
        AND lower(x.name)=lower(c->>'title') AND x.id IS DISTINCT FROM p_item) THEN RAISE EXCEPTION 'ORGANIZATION_CRM_NAME_EXISTS' USING ERRCODE='23505'; END IF;
  ELSE RAISE EXCEPTION 'ORGANIZATION_CRM_INPUT_INVALID' USING ERRCODE='22023';
  END IF;
  RETURN c;
END $$;

CREATE OR REPLACE FUNCTION hon.organization_crm_content_name(p_kind text, c jsonb) RETURNS text
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,hon AS $$
  SELECT CASE p_kind WHEN 'MEMBERSHIP_PLAN' THEN c->>'displayName' WHEN 'MEMBERSHIP_AGREEMENT' THEN c#>>'{texts,en,title}'
    WHEN 'SOP' THEN c->>'title' ELSE c->>'name' END
$$;

-- Deliver any item kind (private).
CREATE OR REPLACE FUNCTION hon.organization_crm_deliver(p_item uuid, p_school uuid, p_actor uuid, p_request uuid, p_correlation uuid, p_force boolean) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE k text:=(SELECT kind FROM hon.organization_crm_items WHERE id=p_item);
BEGIN
  IF k='MEMBERSHIP_PLAN' THEN RETURN hon.organization_crm_deliver_membership_plan(p_item,p_school,p_actor,p_request,p_correlation,p_force); END IF;
  IF k='MEMBERSHIP_AGREEMENT' THEN RETURN hon.organization_crm_deliver_agreement(p_item,p_school,p_actor,p_request,p_correlation,p_force); END IF;
  IF k='RANK_CHART' THEN RETURN hon.organization_crm_deliver_rank_chart(p_item,p_school,p_actor,p_request,p_correlation,p_force); END IF;
  IF k='SOP' THEN RETURN hon.organization_crm_deliver_sop(p_item,p_school,p_actor,p_request,p_correlation,p_force); END IF;
  RETURN hon.organization_crm_deliver_program(p_item,p_school,p_actor,p_request,p_correlation,p_force);
END $$;

-- One item as Organization CRM shows it (private); deliveries name their program, plan, agreement version, curriculum or SOP.
CREATE OR REPLACE FUNCTION hon.organization_crm_item_json(p_item uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
  SELECT jsonb_build_object('itemId',i.id,'kind',i.kind,'mode',i.mode,'status',i.status,'name',i.name,
    'contentVersion',i.content_version,'revision',i.revision,'sendToNewLocations',i.send_to_new_locations,
    'content',(SELECT v.content FROM hon.organization_crm_item_versions v WHERE v.item_id=i.id AND v.version=i.content_version),
    'deliveries',coalesce((SELECT jsonb_agg(jsonb_build_object('schoolId',d.school_id,'programId',d.program_id,'membershipPlanId',d.membership_plan_id,
        'agreementVersionId',d.agreement_version_id,'curriculumId',d.curriculum_id,'sopId',d.sop_id,'deliveredVersion',d.delivered_version,
        'localChanged',d.local_changed,'status',d.status,'state',CASE WHEN d.status<>'ACTIVE' THEN 'DETACHED' WHEN d.local_changed THEN 'CHANGED_LOCALLY'
          WHEN d.delivered_version<i.content_version THEN 'NEWER_VERSION_WAITING' ELSE 'CURRENT' END) ORDER BY d.school_id)
      FROM hon.organization_crm_deliveries d WHERE d.item_id=i.id),'[]'::jsonb))
  FROM hon.organization_crm_items i WHERE i.id=p_item
$$;

-- Organization CRM (live group owners): for each active group SOP, each location it reaches with the SOP's current version, the
-- staff count, how many acknowledged that version and who has not.
CREATE FUNCTION hon.read_organization_crm_sops(p_subject text) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE org uuid:=hon.current_organization_id();
BEGIN
  PERFORM hon.require_organization_crm_actor(p_subject);
  RETURN jsonb_build_object('sops',coalesce((SELECT jsonb_agg(jsonb_build_object('itemId',i.id,'name',i.name,'contentVersion',i.content_version,
      'locations',coalesce((SELECT jsonb_agg(l.j ORDER BY l.school_name, l.school_id) FROM (
        SELECT s.id school_id, s.name school_name, jsonb_build_object('schoolId',s.id,'schoolName',s.name,'sopId',x.id,'version',x.current_version,
          'deliveredVersion',d.delivered_version,'staffCount',(SELECT count(*) FROM hon.school_sop_staff(org,s.id)),
          'acknowledgedCount',(SELECT count(*) FROM hon.school_sop_staff(org,s.id) t JOIN hon.school_sop_acknowledgements a
            ON a.sop_id=x.id AND a.version=x.current_version AND a.principal_id=t.principal_id),
          'notAcknowledged',coalesce((SELECT jsonb_agg(jsonb_build_object('principalId',t.principal_id,'name',t.name) ORDER BY lower(t.name), t.principal_id)
            FROM hon.school_sop_staff(org,s.id) t WHERE NOT EXISTS(SELECT 1 FROM hon.school_sop_acknowledgements a
              WHERE a.sop_id=x.id AND a.version=x.current_version AND a.principal_id=t.principal_id)),'[]'::jsonb)) j
        FROM hon.organization_crm_deliveries d JOIN hon.schools s ON s.id=d.school_id AND s.organization_id=org AND s.status='ACTIVE'
        JOIN hon.school_sops x ON x.id=d.sop_id WHERE d.item_id=i.id AND d.status='ACTIVE') l),'[]'::jsonb)) ORDER BY lower(i.name), i.id)
    FROM hon.organization_crm_items i WHERE i.organization_id=org AND i.kind='SOP' AND i.status='ACTIVE'),'[]'::jsonb));
END $$;

REVOKE ALL ON FUNCTION hon.guard_organization_crm_sop_mode(), hon.organization_crm_kind_ok(text), hon.school_sop_content(jsonb,text),
  hon.school_sop_write(uuid,uuid,uuid,jsonb,uuid,integer), hon.school_sop_current(uuid), hon.school_sop_staff(uuid,uuid),
  hon.school_sop_can_manage(uuid), hon.school_sop_json(uuid,uuid,uuid[],boolean), hon.read_school_sops(text,uuid),
  hon.manage_school_sop(text,jsonb,uuid,uuid,uuid), hon.acknowledge_school_sop(text,uuid,integer,uuid,uuid),
  hon.organization_crm_deliver_sop(uuid,uuid,uuid,uuid,uuid,boolean), hon.organization_crm_checked_content(text,jsonb,uuid,uuid,text),
  hon.organization_crm_content_name(text,jsonb), hon.organization_crm_deliver(uuid,uuid,uuid,uuid,uuid,boolean),
  hon.organization_crm_item_json(uuid), hon.read_organization_crm_sops(text) FROM PUBLIC;
DO $$ BEGIN
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='hon_runtime') THEN
    GRANT EXECUTE ON FUNCTION hon.read_school_sops(text,uuid), hon.manage_school_sop(text,jsonb,uuid,uuid,uuid),
      hon.acknowledge_school_sop(text,uuid,integer,uuid,uuid), hon.read_organization_crm_sops(text) TO hon_runtime;
  END IF;
END $$;

COMMIT;
