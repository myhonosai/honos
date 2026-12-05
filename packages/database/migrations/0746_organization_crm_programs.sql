BEGIN;

-- 0746 Organization CRM foundation (David, 2026-12-05): three levels, School CRM (one location), Organization CRM (a group over
-- its locations) and HON HQ. A live group owner (0745) keeps a group library and sends items to the organization's locations as
-- LOCKED (the location uses it as is) or STARTING_POINT (the location gets a copy it may change). The first item kind is PROGRAM;
-- later migrations add kinds on the same tables. Locations added later get every item marked "send to new locations".
-- Runtime gets EXECUTE on four SECURITY DEFINER entry points only; the new tables are private with forced RLS.
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname=current_user AND (rolsuper OR rolbypassrls)
    AND rolname NOT IN ('hon_runtime','anon','authenticated','service_role')) THEN RAISE EXCEPTION 'Trusted migration owner required'; END IF;
END $$;

-- A program changed by Organization CRM code carries a new sync number. hon_runtime has no UPDATE privilege on this column,
-- so a change of it can only come from the SECURITY DEFINER code below.
ALTER TABLE hon.programs ADD COLUMN organization_sync_seq bigint NOT NULL DEFAULT 0;

CREATE TABLE hon.organization_crm_items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES hon.organizations(id),
  kind text NOT NULL CHECK (kind IN ('PROGRAM')),
  mode text NOT NULL CHECK (mode IN ('LOCKED','STARTING_POINT')),
  send_to_new_locations boolean NOT NULL,
  status text NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE','STOPPED')),
  name text NOT NULL,
  content_version integer NOT NULL DEFAULT 1 CHECK (content_version>=1),
  revision integer NOT NULL DEFAULT 1 CHECK (revision>=1),
  created_by_principal_id uuid NOT NULL REFERENCES hon.principals(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  stopped_at timestamptz,
  UNIQUE (id, organization_id),
  CHECK ((status='STOPPED')=(stopped_at IS NOT NULL))
);
CREATE TABLE hon.organization_crm_item_versions (
  item_id uuid NOT NULL,
  organization_id uuid NOT NULL,
  version integer NOT NULL CHECK (version>=1),
  content jsonb NOT NULL CHECK (jsonb_typeof(content)='object' AND octet_length(content::text)<=8000),
  created_by_principal_id uuid NOT NULL REFERENCES hon.principals(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (item_id, version),
  FOREIGN KEY (item_id, organization_id) REFERENCES hon.organization_crm_items(id, organization_id)
);
CREATE TABLE hon.organization_crm_deliveries (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  item_id uuid NOT NULL,
  organization_id uuid NOT NULL,
  school_id uuid NOT NULL,
  program_id uuid NOT NULL,
  delivered_version integer NOT NULL CHECK (delivered_version>=1),
  local_changed boolean NOT NULL DEFAULT false,
  status text NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE','DETACHED')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (item_id, school_id),
  FOREIGN KEY (item_id, organization_id) REFERENCES hon.organization_crm_items(id, organization_id),
  FOREIGN KEY (school_id, organization_id) REFERENCES hon.schools(id, organization_id),
  FOREIGN KEY (program_id, organization_id, school_id) REFERENCES hon.programs(id, organization_id, school_id)
);
CREATE UNIQUE INDEX organization_crm_deliveries_live_program ON hon.organization_crm_deliveries(program_id) WHERE status='ACTIVE';
CREATE TABLE hon.organization_crm_requests (
  organization_id uuid NOT NULL REFERENCES hon.organizations(id),
  principal_id uuid NOT NULL REFERENCES hon.principals(id),
  idempotency_key uuid NOT NULL,
  fingerprint text NOT NULL,
  response jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (organization_id, principal_id, idempotency_key)
);

DO $$ DECLARE t text; BEGIN
  FOREACH t IN ARRAY ARRAY['organization_crm_items','organization_crm_item_versions','organization_crm_deliveries','organization_crm_requests'] LOOP
    EXECUTE format('ALTER TABLE hon.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE hon.%I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('REVOKE ALL ON TABLE hon.%I FROM PUBLIC', t);
    IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='hon_runtime') THEN EXECUTE format('REVOKE ALL ON TABLE hon.%I FROM hon_runtime', t); END IF;
  END LOOP;
END $$;

-- Content versions and request receipts never change.
CREATE FUNCTION hon.guard_organization_crm_history() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,hon AS $$
BEGIN RAISE EXCEPTION 'ORGANIZATION_CRM_HISTORY_IMMUTABLE' USING ERRCODE='42501'; END $$;
CREATE TRIGGER immutable BEFORE UPDATE OR DELETE ON hon.organization_crm_item_versions FOR EACH ROW EXECUTE FUNCTION hon.guard_organization_crm_history();
CREATE TRIGGER no_truncate BEFORE TRUNCATE ON hon.organization_crm_item_versions FOR EACH STATEMENT EXECUTE FUNCTION hon.guard_organization_crm_history();
CREATE TRIGGER immutable BEFORE UPDATE OR DELETE ON hon.organization_crm_requests FOR EACH ROW EXECUTE FUNCTION hon.guard_organization_crm_history();
CREATE TRIGGER no_truncate BEFORE TRUNCATE ON hon.organization_crm_requests FOR EACH STATEMENT EXECUTE FUNCTION hon.guard_organization_crm_history();

-- The signed-in human of this request (same session checks as the 0331 reports): an active, single-principal human user, not
-- HQ and not family, an eligible staff member at the session school. Returns the principal.
CREATE FUNCTION hon.organization_crm_human(p_subject text) RETURNS uuid
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE org uuid:=hon.current_organization_id(); school uuid:=hon.current_school_id(); actor uuid;
BEGIN
  IF p_subject IS NULL OR length(p_subject) NOT BETWEEN 1 AND 200 OR btrim(p_subject)<>p_subject
    OR p_subject IS DISTINCT FROM current_setting('app.hon_external_subject',true)
    OR current_setting('app.hon_principal_type',true) IS DISTINCT FROM 'HUMAN_USER'
    OR current_setting('app.hon_source',true) IS DISTINCT FROM 'HUMAN_UI'
    OR nullif(current_setting('app.hon_action_request_id',true),'') IS NOT NULL
    OR nullif(current_setting('app.hon_delegated_by_principal_id',true),'') IS NOT NULL
    OR org IS NULL OR school IS NULL THEN RAISE EXCEPTION 'ORGANIZATION_CRM_FORBIDDEN' USING ERRCODE='42501'; END IF;
  SELECT p.id INTO actor FROM hon.users u JOIN hon.principals p ON p.user_id=u.id
  WHERE u.external_subject=p_subject AND p.id=nullif(current_setting('app.hon_principal_id',true),'')::uuid
    AND p.principal_type='HUMAN_USER' AND p.is_active
    AND (SELECT count(*) FROM hon.principals x WHERE x.user_id=u.id AND x.is_active)=1
    AND EXISTS(SELECT 1 FROM hon.organizations o WHERE o.id=org AND o.status='ACTIVE')
    AND EXISTS(SELECT 1 FROM hon.schools s WHERE s.id=school AND s.organization_id=org AND s.status='ACTIVE')
    AND NOT EXISTS(SELECT 1 FROM hon.hq_operator_grants h WHERE h.principal_id=p.id)
    AND NOT EXISTS(SELECT 1 FROM hon.family_access_grants f WHERE f.principal_id=p.id AND f.effective_from<=clock_timestamp() AND (f.effective_until IS NULL OR f.effective_until>clock_timestamp()))
    AND NOT EXISTS(SELECT 1 FROM hon.principal_role_grants g JOIN hon.roles r ON r.id=g.role_id AND r.organization_id=g.organization_id
      WHERE g.principal_id=p.id AND g.revoked_at IS NULL AND g.effective_from<=clock_timestamp() AND (g.effective_until IS NULL OR g.effective_until>clock_timestamp())
        AND r.code ~* '^(PARENT|GUARDIAN|STUDENT|FAMILY|HQ|HON_|PLATFORM|SYSTEM)')
    AND hon.staff_member_eligible(p.id,org,school);
  IF actor IS NULL THEN RAISE EXCEPTION 'ORGANIZATION_CRM_FORBIDDEN' USING ERRCODE='42501'; END IF;
  RETURN actor;
END $$;

-- Organization CRM: the human above who is also a live group owner (0745) of the session organization.
CREATE FUNCTION hon.require_organization_crm_actor(p_subject text) RETURNS uuid
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE actor uuid:=hon.organization_crm_human(p_subject);
BEGIN
  IF NOT EXISTS(SELECT 1 FROM hon.organization_group_owners g WHERE g.organization_id=hon.current_organization_id()
      AND g.principal_id=actor AND g.ended_at IS NULL) THEN
    RAISE EXCEPTION 'ORGANIZATION_CRM_FORBIDDEN' USING ERRCODE='42501'; END IF;
  RETURN actor;
END $$;

-- Live program.manage at the session school (School CRM side of a program the organization sent).
CREATE FUNCTION hon.organization_crm_program_manager(p_subject text) RETURNS uuid
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE actor uuid:=hon.organization_crm_human(p_subject);
BEGIN
  IF NOT EXISTS(SELECT 1 FROM hon.principal_role_grants g JOIN hon.roles r ON r.id=g.role_id AND r.organization_id=g.organization_id
      JOIN hon.role_permissions rp ON rp.role_id=r.id AND rp.organization_id=r.organization_id
      WHERE g.principal_id=actor AND g.organization_id=hon.current_organization_id() AND g.school_id=hon.current_school_id()
        AND g.revoked_at IS NULL AND g.effective_from<=clock_timestamp() AND (g.effective_until IS NULL OR g.effective_until>clock_timestamp())
        AND (r.management_school_id IS NULL OR r.management_school_id=g.school_id) AND rp.permission_code='program.manage') THEN
    RAISE EXCEPTION 'ORGANIZATION_CRM_FORBIDDEN' USING ERRCODE='42501'; END IF;
  RETURN actor;
END $$;

-- A PROGRAM item's content: exactly name, description, minimumAgeMonths, maximumAgeMonths, with the school program limits.
CREATE FUNCTION hon.organization_crm_program_content(p jsonb) RETURNS jsonb
LANGUAGE plpgsql IMMUTABLE SET search_path=pg_catalog,hon AS $$
DECLARE v_name text; v_desc text; v_min integer; v_max integer;
BEGIN
  IF p IS NULL OR jsonb_typeof(p)<>'object'
    OR (SELECT count(*) FROM jsonb_object_keys(p) k WHERE k IN ('name','description','minimumAgeMonths','maximumAgeMonths'))<>4
    OR EXISTS(SELECT 1 FROM jsonb_object_keys(p) k WHERE k NOT IN ('name','description','minimumAgeMonths','maximumAgeMonths'))
    OR jsonb_typeof(p->'name')<>'string'
    OR jsonb_typeof(p->'description') NOT IN ('string','null')
    OR jsonb_typeof(p->'minimumAgeMonths') NOT IN ('number','null') OR jsonb_typeof(p->'maximumAgeMonths') NOT IN ('number','null') THEN
    RAISE EXCEPTION 'ORGANIZATION_CRM_INPUT_INVALID' USING ERRCODE='22023'; END IF;
  v_name:=btrim(p->>'name'); v_desc:=nullif(btrim(coalesce(p->>'description','')),'');
  IF v_name='' OR length(v_name)>140 OR v_name ~ '[\r\n]' OR v_name ~ '[\x01-\x08\x0b\x0c\x0e-\x1f\x7f]'
    OR length(coalesce(v_desc,''))>2000 OR coalesce(v_desc,'') ~ '[\x01-\x08\x0b\x0c\x0e-\x1f\x7f]' THEN
    RAISE EXCEPTION 'ORGANIZATION_CRM_INPUT_INVALID' USING ERRCODE='22023'; END IF;
  IF jsonb_typeof(p->'minimumAgeMonths')='number' THEN
    IF (p->>'minimumAgeMonths') !~ '^[0-9]{1,4}$' THEN RAISE EXCEPTION 'ORGANIZATION_CRM_INPUT_INVALID' USING ERRCODE='22023'; END IF;
    v_min:=(p->>'minimumAgeMonths')::integer; END IF;
  IF jsonb_typeof(p->'maximumAgeMonths')='number' THEN
    IF (p->>'maximumAgeMonths') !~ '^[0-9]{1,4}$' THEN RAISE EXCEPTION 'ORGANIZATION_CRM_INPUT_INVALID' USING ERRCODE='22023'; END IF;
    v_max:=(p->>'maximumAgeMonths')::integer; END IF;
  IF v_min>1188 OR v_max>1188 OR (v_min IS NOT NULL AND v_max IS NOT NULL AND v_max<v_min) THEN
    RAISE EXCEPTION 'ORGANIZATION_CRM_INPUT_INVALID' USING ERRCODE='22023'; END IF;
  RETURN jsonb_build_object('name',v_name,'description',v_desc,'minimumAgeMonths',v_min,'maximumAgeMonths',v_max);
END $$;

-- Put an item's newest content at one location (private). Reuses the live delivery, else links a program of the same name
-- (LOCKED overwrites it; STARTING_POINT keeps it and marks it changed locally), else creates the program. A location whose
-- program name is taken by another program, or whose same-name program already belongs to another item, is skipped.
CREATE FUNCTION hon.organization_crm_deliver_program(p_item uuid, p_school uuid, p_actor uuid, p_request uuid, p_correlation uuid,
  p_force boolean) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE i hon.organization_crm_items%ROWTYPE; d hon.organization_crm_deliveries%ROWTYPE; c jsonb; v_program uuid; v_result text;
BEGIN
  SELECT * INTO i FROM hon.organization_crm_items WHERE id=p_item FOR UPDATE;
  SELECT content INTO c FROM hon.organization_crm_item_versions WHERE item_id=i.id AND version=i.content_version;
  IF NOT EXISTS(SELECT 1 FROM hon.schools s WHERE s.id=p_school AND s.organization_id=i.organization_id AND s.status='ACTIVE') THEN
    RETURN jsonb_build_object('schoolId',p_school,'result','SKIPPED','reason','LOCATION_NOT_ACTIVE'); END IF;
  SELECT * INTO d FROM hon.organization_crm_deliveries WHERE item_id=i.id AND school_id=p_school;
  BEGIN
    IF FOUND THEN
      IF d.status<>'ACTIVE' THEN RETURN jsonb_build_object('schoolId',p_school,'result','SKIPPED','reason','DETACHED'); END IF;
      IF d.delivered_version=i.content_version AND NOT d.local_changed THEN
        RETURN jsonb_build_object('schoolId',p_school,'result','CURRENT','programId',d.program_id); END IF;
      IF i.mode='STARTING_POINT' AND d.local_changed AND NOT p_force THEN
        RETURN jsonb_build_object('schoolId',p_school,'result','NEWER_VERSION_WAITING','programId',d.program_id); END IF;
      UPDATE hon.programs SET name=c->>'name', description=c->>'description', minimum_age_months=(c->>'minimumAgeMonths')::integer,
          maximum_age_months=(c->>'maximumAgeMonths')::integer, version=version+1, updated_at=now(), organization_sync_seq=organization_sync_seq+1
        WHERE id=d.program_id AND organization_id=i.organization_id AND school_id=p_school;
      UPDATE hon.organization_crm_deliveries SET delivered_version=i.content_version, local_changed=false, updated_at=now() WHERE id=d.id;
      v_program:=d.program_id; v_result:='UPDATED';
    ELSE
      SELECT p.id INTO v_program FROM hon.programs p WHERE p.organization_id=i.organization_id AND p.school_id=p_school AND p.name=c->>'name';
      IF v_program IS NOT NULL THEN
        IF EXISTS(SELECT 1 FROM hon.organization_crm_deliveries x WHERE x.program_id=v_program AND x.status='ACTIVE') THEN
          RETURN jsonb_build_object('schoolId',p_school,'result','SKIPPED','reason','PROGRAM_BELONGS_TO_ANOTHER_ITEM'); END IF;
        IF i.mode='LOCKED' THEN
          UPDATE hon.programs SET description=c->>'description', minimum_age_months=(c->>'minimumAgeMonths')::integer,
              maximum_age_months=(c->>'maximumAgeMonths')::integer, version=version+1, updated_at=now(), organization_sync_seq=organization_sync_seq+1
            WHERE id=v_program;
        END IF;
        INSERT INTO hon.organization_crm_deliveries(item_id,organization_id,school_id,program_id,delivered_version,local_changed)
          VALUES(i.id,i.organization_id,p_school,v_program,i.content_version,i.mode='STARTING_POINT');
        v_result:='LINKED';
      ELSE
        INSERT INTO hon.programs(organization_id,school_id,name,description,minimum_age_months,maximum_age_months,organization_sync_seq)
          VALUES(i.organization_id,p_school,c->>'name',c->>'description',(c->>'minimumAgeMonths')::integer,(c->>'maximumAgeMonths')::integer,1)
          RETURNING id INTO v_program;
        INSERT INTO hon.organization_crm_deliveries(item_id,organization_id,school_id,program_id,delivered_version)
          VALUES(i.id,i.organization_id,p_school,v_program,i.content_version);
        v_result:='CREATED';
      END IF;
    END IF;
  EXCEPTION WHEN unique_violation THEN
    RETURN jsonb_build_object('schoolId',p_school,'result','SKIPPED','reason','PROGRAM_NAME_EXISTS');
  END;
  INSERT INTO hon.audit_events(organization_id,school_id,actor_principal_id,source,action_code,entity_type,entity_id,prior_state,next_state,result,request_id,correlation_id,occurred_at)
    VALUES(i.organization_id,p_school,p_actor,'HUMAN_UI','organization.program.deliver','PROGRAM',v_program,NULL,
      jsonb_build_object('itemId',i.id,'mode',i.mode,'version',i.content_version,'result',v_result),'SUCCEEDED',p_request,p_correlation,now());
  RETURN jsonb_build_object('schoolId',p_school,'result',v_result,'programId',v_program);
END $$;

-- One item as Organization CRM shows it (private).
CREATE FUNCTION hon.organization_crm_item_json(p_item uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
  SELECT jsonb_build_object('itemId',i.id,'kind',i.kind,'mode',i.mode,'status',i.status,'name',i.name,
    'contentVersion',i.content_version,'revision',i.revision,'sendToNewLocations',i.send_to_new_locations,
    'content',(SELECT v.content FROM hon.organization_crm_item_versions v WHERE v.item_id=i.id AND v.version=i.content_version),
    'deliveries',coalesce((SELECT jsonb_agg(jsonb_build_object('schoolId',d.school_id,'programId',d.program_id,
        'deliveredVersion',d.delivered_version,'localChanged',d.local_changed,'status',d.status,
        'state',CASE WHEN d.status<>'ACTIVE' THEN 'DETACHED' WHEN d.local_changed THEN 'CHANGED_LOCALLY'
          WHEN d.delivered_version<i.content_version THEN 'NEWER_VERSION_WAITING' ELSE 'CURRENT' END) ORDER BY d.school_id)
      FROM hon.organization_crm_deliveries d WHERE d.item_id=i.id),'[]'::jsonb))
  FROM hon.organization_crm_items i WHERE i.id=p_item
$$;

-- Organization CRM home: the organization, its active locations and the library.
CREATE FUNCTION hon.read_organization_crm(p_subject text) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE org uuid:=hon.current_organization_id();
BEGIN
  PERFORM hon.require_organization_crm_actor(p_subject);
  RETURN jsonb_build_object('organizationId',org,
    'organizationName',(SELECT o.display_name FROM hon.organizations o WHERE o.id=org),
    'locations',coalesce((SELECT jsonb_agg(jsonb_build_object('schoolId',s.id,'name',s.name,'timezone',s.timezone) ORDER BY lower(s.name),s.id)
      FROM hon.schools s WHERE s.organization_id=org AND s.status='ACTIVE'),'[]'::jsonb),
    'items',coalesce((SELECT jsonb_agg(hon.organization_crm_item_json(i.id) ORDER BY (i.status='STOPPED'), lower(i.name), i.id)
      FROM hon.organization_crm_items i WHERE i.organization_id=org),'[]'::jsonb));
END $$;

-- Organization CRM commands. Input:
--   {operation:"CREATE", kind:"PROGRAM", mode, sendToNewLocations, content, schoolIds: "ALL" | [uuid...]}
--   {operation:"UPDATE", itemId, expectedRevision, content}
--   {operation:"SEND", itemId, expectedRevision, schoolIds}
--   {operation:"STOP", itemId, expectedRevision}
-- Idempotent per (organization, principal, key); a key reused with other input is refused.
CREATE FUNCTION hon.manage_organization_crm_item(p_subject text, p_input jsonb, p_key uuid, p_request uuid, p_correlation uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE org uuid:=hon.current_organization_id(); school uuid:=hon.current_school_id(); actor uuid; op text; fp text; prior jsonb;
  i hon.organization_crm_items%ROWTYPE; c jsonb; targets uuid[]; s uuid; results jsonb:='[]'::jsonb; response jsonb; keys text[];
BEGIN
  IF p_key IS NULL OR p_request IS NULL OR p_correlation IS NULL OR p_input IS NULL OR jsonb_typeof(p_input)<>'object' THEN
    RAISE EXCEPTION 'ORGANIZATION_CRM_INPUT_INVALID' USING ERRCODE='22023'; END IF;
  actor:=hon.require_organization_crm_actor(p_subject);
  PERFORM pg_advisory_xact_lock(hashtextextended('organization_crm:'||org::text,0));
  actor:=hon.require_organization_crm_actor(p_subject);
  fp:=encode(sha256(convert_to(p_input::text,'UTF8')),'hex');
  SELECT r.response INTO prior FROM hon.organization_crm_requests r WHERE r.organization_id=org AND r.principal_id=actor AND r.idempotency_key=p_key
    AND r.fingerprint=fp;
  IF FOUND THEN RETURN prior || jsonb_build_object('replayed',true); END IF;
  IF EXISTS(SELECT 1 FROM hon.organization_crm_requests r WHERE r.organization_id=org AND r.principal_id=actor AND r.idempotency_key=p_key) THEN
    RAISE EXCEPTION 'ORGANIZATION_CRM_KEY_REUSED' USING ERRCODE='23505'; END IF;
  op:=p_input->>'operation';
  keys:=ARRAY(SELECT jsonb_object_keys(p_input) ORDER BY 1);
  IF NOT (op='CREATE' AND keys=ARRAY['content','kind','mode','operation','schoolIds','sendToNewLocations']
      OR op='UPDATE' AND keys=ARRAY['content','expectedRevision','itemId','operation']
      OR op='SEND' AND keys=ARRAY['expectedRevision','itemId','operation','schoolIds']
      OR op='STOP' AND keys=ARRAY['expectedRevision','itemId','operation']) THEN
    RAISE EXCEPTION 'ORGANIZATION_CRM_INPUT_INVALID' USING ERRCODE='22023'; END IF;
  IF p_input ? 'schoolIds' THEN
    IF p_input->'schoolIds'='"ALL"'::jsonb THEN
      targets:=ARRAY(SELECT x.id FROM hon.schools x WHERE x.organization_id=org AND x.status='ACTIVE' ORDER BY x.id);
    ELSIF jsonb_typeof(p_input->'schoolIds')='array' AND jsonb_array_length(p_input->'schoolIds')<=200
      AND NOT EXISTS(SELECT 1 FROM jsonb_array_elements(p_input->'schoolIds') e
        WHERE jsonb_typeof(e)<>'string' OR (e#>>'{}') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$') THEN
      targets:=ARRAY(SELECT DISTINCT lower(e#>>'{}')::uuid FROM jsonb_array_elements(p_input->'schoolIds') e ORDER BY 1);
      IF EXISTS(SELECT 1 FROM unnest(targets) t WHERE NOT EXISTS(SELECT 1 FROM hon.schools x WHERE x.id=t AND x.organization_id=org AND x.status='ACTIVE')) THEN
        RAISE EXCEPTION 'ORGANIZATION_CRM_LOCATION_NOT_FOUND' USING ERRCODE='22023'; END IF;
    ELSE RAISE EXCEPTION 'ORGANIZATION_CRM_INPUT_INVALID' USING ERRCODE='22023'; END IF;
  END IF;
  IF op='CREATE' THEN
    IF p_input->>'kind' IS DISTINCT FROM 'PROGRAM' OR p_input->>'mode' NOT IN ('LOCKED','STARTING_POINT') OR jsonb_typeof(p_input->'mode')<>'string'
      OR jsonb_typeof(p_input->'sendToNewLocations')<>'boolean' THEN RAISE EXCEPTION 'ORGANIZATION_CRM_INPUT_INVALID' USING ERRCODE='22023'; END IF;
    c:=hon.organization_crm_program_content(p_input->'content');
    IF EXISTS(SELECT 1 FROM hon.organization_crm_items x WHERE x.organization_id=org AND x.status='ACTIVE' AND x.kind='PROGRAM' AND x.name=c->>'name') THEN
      RAISE EXCEPTION 'ORGANIZATION_CRM_NAME_EXISTS' USING ERRCODE='23505'; END IF;
    INSERT INTO hon.organization_crm_items(organization_id,kind,mode,send_to_new_locations,name,created_by_principal_id)
      VALUES(org,'PROGRAM',p_input->>'mode',(p_input->>'sendToNewLocations')::boolean,c->>'name',actor) RETURNING * INTO i;
    INSERT INTO hon.organization_crm_item_versions(item_id,organization_id,version,content,created_by_principal_id) VALUES(i.id,org,1,c,actor);
  ELSE
    IF jsonb_typeof(p_input->'itemId')<>'string' OR (p_input->>'itemId') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
      OR jsonb_typeof(p_input->'expectedRevision')<>'number' OR (p_input->>'expectedRevision') !~ '^[1-9][0-9]{0,8}$' THEN
      RAISE EXCEPTION 'ORGANIZATION_CRM_INPUT_INVALID' USING ERRCODE='22023'; END IF;
    SELECT * INTO i FROM hon.organization_crm_items x WHERE x.id=(p_input->>'itemId')::uuid AND x.organization_id=org FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'ORGANIZATION_CRM_ITEM_NOT_FOUND' USING ERRCODE='P0002'; END IF;
    IF i.revision<>(p_input->>'expectedRevision')::integer THEN RAISE EXCEPTION 'ORGANIZATION_CRM_VERSION_CONFLICT' USING ERRCODE='40001'; END IF;
    IF i.status<>'ACTIVE' THEN RAISE EXCEPTION 'ORGANIZATION_CRM_ITEM_STOPPED' USING ERRCODE='22023'; END IF;
    IF op='UPDATE' THEN
      c:=hon.organization_crm_program_content(p_input->'content');
      IF c=(SELECT v.content FROM hon.organization_crm_item_versions v WHERE v.item_id=i.id AND v.version=i.content_version) THEN
        RAISE EXCEPTION 'ORGANIZATION_CRM_NO_CHANGE' USING ERRCODE='22023'; END IF;
      IF EXISTS(SELECT 1 FROM hon.organization_crm_items x WHERE x.organization_id=org AND x.status='ACTIVE' AND x.kind='PROGRAM' AND x.name=c->>'name' AND x.id<>i.id) THEN
        RAISE EXCEPTION 'ORGANIZATION_CRM_NAME_EXISTS' USING ERRCODE='23505'; END IF;
      INSERT INTO hon.organization_crm_item_versions(item_id,organization_id,version,content,created_by_principal_id) VALUES(i.id,org,i.content_version+1,c,actor);
      UPDATE hon.organization_crm_items SET content_version=content_version+1, revision=revision+1, name=c->>'name', updated_at=now()
        WHERE id=i.id RETURNING * INTO i;
      targets:=ARRAY(SELECT d.school_id FROM hon.organization_crm_deliveries d WHERE d.item_id=i.id AND d.status='ACTIVE' ORDER BY d.school_id);
    ELSIF op='SEND' THEN
      UPDATE hon.organization_crm_items SET revision=revision+1, updated_at=now() WHERE id=i.id RETURNING * INTO i;
    ELSE
      UPDATE hon.organization_crm_items SET status='STOPPED', stopped_at=now(), revision=revision+1, updated_at=now() WHERE id=i.id RETURNING * INTO i;
      UPDATE hon.organization_crm_deliveries SET status='DETACHED', updated_at=now() WHERE item_id=i.id AND status='ACTIVE';
      targets:=ARRAY[]::uuid[];
    END IF;
  END IF;
  FOREACH s IN ARRAY coalesce(targets,ARRAY[]::uuid[]) LOOP
    results:=results||jsonb_build_array(hon.organization_crm_deliver_program(i.id,s,actor,p_request,p_correlation,false));
  END LOOP;
  response:=jsonb_build_object('operation',op,'item',hon.organization_crm_item_json(i.id),'locations',results);
  INSERT INTO hon.audit_events(organization_id,school_id,actor_principal_id,source,action_code,entity_type,entity_id,prior_state,next_state,result,request_id,correlation_id,occurred_at)
    VALUES(org,school,actor,'HUMAN_UI','organization.item.'||lower(op),'ORGANIZATION_CRM_ITEM',i.id,NULL,
      jsonb_build_object('mode',i.mode,'contentVersion',i.content_version,'revision',i.revision,'status',i.status,'locations',results),
      'SUCCEEDED',p_request,p_correlation,now());
  INSERT INTO hon.organization_crm_requests(organization_id,principal_id,idempotency_key,fingerprint,response) VALUES(org,actor,p_key,fp,response);
  RETURN response || jsonb_build_object('replayed',false);
END $$;

-- School CRM: the programs at the session school that came from the organization.
CREATE FUNCTION hon.read_school_organization_programs(p_subject text) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
BEGIN
  PERFORM hon.organization_crm_human(p_subject);
  RETURN jsonb_build_object('programs',coalesce((SELECT jsonb_agg(jsonb_build_object('programId',d.program_id,'itemId',i.id,'mode',i.mode,
      'deliveredVersion',d.delivered_version,'latestVersion',i.content_version,'localChanged',d.local_changed,
      'newerVersion',i.mode='STARTING_POINT' AND (d.delivered_version<i.content_version)) ORDER BY d.program_id)
    FROM hon.organization_crm_deliveries d JOIN hon.organization_crm_items i ON i.id=d.item_id
    WHERE d.organization_id=hon.current_organization_id() AND d.school_id=hon.current_school_id() AND d.status='ACTIVE'),'[]'::jsonb));
END $$;

-- School CRM: take the organization's newest version of a STARTING_POINT program (replaces this location's changes).
CREATE FUNCTION hon.take_organization_program_update(p_subject text, p_program uuid, p_request uuid, p_correlation uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE actor uuid; d hon.organization_crm_deliveries%ROWTYPE; i hon.organization_crm_items%ROWTYPE; r jsonb;
BEGIN
  IF p_program IS NULL OR p_request IS NULL OR p_correlation IS NULL THEN RAISE EXCEPTION 'ORGANIZATION_CRM_INPUT_INVALID' USING ERRCODE='22023'; END IF;
  actor:=hon.organization_crm_program_manager(p_subject);
  SELECT * INTO d FROM hon.organization_crm_deliveries x WHERE x.program_id=p_program AND x.status='ACTIVE'
    AND x.organization_id=hon.current_organization_id() AND x.school_id=hon.current_school_id();
  IF NOT FOUND THEN RAISE EXCEPTION 'ORGANIZATION_CRM_ITEM_NOT_FOUND' USING ERRCODE='P0002'; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('organization_crm:'||d.organization_id::text,0));
  SELECT * INTO i FROM hon.organization_crm_items WHERE id=d.item_id;
  IF i.mode<>'STARTING_POINT' OR i.status<>'ACTIVE' THEN RAISE EXCEPTION 'ORGANIZATION_CRM_ITEM_NOT_FOUND' USING ERRCODE='P0002'; END IF;
  r:=hon.organization_crm_deliver_program(i.id,d.school_id,actor,p_request,p_correlation,true);
  IF r->>'result'='SKIPPED' THEN RAISE EXCEPTION 'ORGANIZATION_CRM_PROGRAM_NAME_EXISTS' USING ERRCODE='23505'; END IF;
  RETURN r;
END $$;

-- Program rows the organization sent: LOCKED ones change only through Organization CRM (their order in the list may change);
-- a location's own change to a STARTING_POINT one marks it changed locally.
CREATE FUNCTION hon.guard_organization_crm_program() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE v_mode text; v_delivery uuid;
BEGIN
  IF NEW.organization_sync_seq IS DISTINCT FROM OLD.organization_sync_seq THEN RETURN NEW; END IF;
  SELECT i.mode, d.id INTO v_mode, v_delivery FROM hon.organization_crm_deliveries d JOIN hon.organization_crm_items i ON i.id=d.item_id
    WHERE d.program_id=OLD.id AND d.status='ACTIVE';
  IF v_delivery IS NULL THEN RETURN NEW; END IF;
  IF (NEW.name,NEW.description,NEW.minimum_age_months,NEW.maximum_age_months,NEW.status,NEW.archived_from_status)
    IS NOT DISTINCT FROM (OLD.name,OLD.description,OLD.minimum_age_months,OLD.maximum_age_months,OLD.status,OLD.archived_from_status) THEN
    RETURN NEW; END IF;
  IF v_mode='LOCKED' THEN RAISE EXCEPTION 'ORGANIZATION_LOCKED' USING ERRCODE='42501'; END IF;
  UPDATE hon.organization_crm_deliveries SET local_changed=true, updated_at=now() WHERE id=v_delivery AND NOT local_changed;
  RETURN NEW;
END $$;
CREATE TRIGGER organization_crm_program BEFORE UPDATE ON hon.programs FOR EACH ROW EXECUTE FUNCTION hon.guard_organization_crm_program();

-- A new location of the organization gets every active item marked "send to new locations".
CREATE FUNCTION hon.organization_crm_new_location() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE i record; req uuid:=gen_random_uuid();
BEGIN
  IF NEW.status<>'ACTIVE' THEN RETURN NULL; END IF;
  FOR i IN SELECT x.id, x.created_by_principal_id FROM hon.organization_crm_items x
      WHERE x.organization_id=NEW.organization_id AND x.status='ACTIVE' AND x.send_to_new_locations ORDER BY x.created_at, x.id LOOP
    PERFORM hon.organization_crm_deliver_program(i.id,NEW.id,i.created_by_principal_id,req,req,false);
  END LOOP;
  RETURN NULL;
END $$;
CREATE TRIGGER organization_crm_new_location AFTER INSERT ON hon.schools FOR EACH ROW EXECUTE FUNCTION hon.organization_crm_new_location();

REVOKE ALL ON FUNCTION hon.guard_organization_crm_history(), hon.organization_crm_human(text), hon.require_organization_crm_actor(text),
  hon.organization_crm_program_manager(text), hon.organization_crm_program_content(jsonb),
  hon.organization_crm_deliver_program(uuid,uuid,uuid,uuid,uuid,boolean), hon.organization_crm_item_json(uuid),
  hon.read_organization_crm(text), hon.manage_organization_crm_item(text,jsonb,uuid,uuid,uuid),
  hon.read_school_organization_programs(text), hon.take_organization_program_update(text,uuid,uuid,uuid),
  hon.guard_organization_crm_program(), hon.organization_crm_new_location() FROM PUBLIC;
DO $$ BEGIN
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='hon_runtime') THEN
    GRANT EXECUTE ON FUNCTION hon.read_organization_crm(text), hon.manage_organization_crm_item(text,jsonb,uuid,uuid,uuid),
      hon.read_school_organization_programs(text), hon.take_organization_program_update(text,uuid,uuid,uuid) TO hon_runtime;
  END IF;
END $$;

COMMIT;
