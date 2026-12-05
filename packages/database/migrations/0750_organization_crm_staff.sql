BEGIN;

-- 0750 Organization CRM phase 3a: group staff and regional managers (spec ORG_CRM_0750_SPEC.md).
-- A live group owner (0745/0746) sees every staff grant across the organization's locations, assigns a person already on
-- staff in the organization to another location with a role that location offers (0204 grantable rule), ends a staff grant,
-- and keeps regions: named sets of locations with regional managers. A regional manager holds the organization's system
-- role REGIONAL_MANAGER (the closed staff-assignable permission list, nothing owner-only) at every location of the region,
-- granted and ended only by this code. No new School CRM path can hand out that role (0204 refuses system roles).
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname=current_user AND (rolsuper OR rolbypassrls)
    AND rolname NOT IN ('hon_runtime','anon','authenticated','service_role')) THEN RAISE EXCEPTION 'Trusted migration owner required'; END IF;
END $$;

CREATE TABLE hon.organization_regions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES hon.organizations(id),
  name text NOT NULL CHECK (length(name) BETWEEN 1 AND 120 AND btrim(name)=name),
  version integer NOT NULL DEFAULT 1 CHECK (version>=1),
  status text NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE','ENDED')),
  created_by_principal_id uuid NOT NULL REFERENCES hon.principals(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  ended_at timestamptz,
  UNIQUE (id, organization_id),
  CHECK ((status='ENDED')=(ended_at IS NOT NULL))
);
CREATE UNIQUE INDEX organization_regions_live_name ON hon.organization_regions(organization_id, lower(name)) WHERE status='ACTIVE';
CREATE TABLE hon.organization_region_locations (
  region_id uuid NOT NULL,
  organization_id uuid NOT NULL,
  school_id uuid NOT NULL,
  added_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (region_id, school_id),
  FOREIGN KEY (region_id, organization_id) REFERENCES hon.organization_regions(id, organization_id),
  FOREIGN KEY (school_id, organization_id) REFERENCES hon.schools(id, organization_id)
);
CREATE TABLE hon.organization_regional_managers (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  region_id uuid NOT NULL,
  organization_id uuid NOT NULL,
  principal_id uuid NOT NULL REFERENCES hon.principals(id),
  started_by_principal_id uuid NOT NULL REFERENCES hon.principals(id),
  started_at timestamptz NOT NULL DEFAULT now(),
  ended_by_principal_id uuid REFERENCES hon.principals(id),
  ended_at timestamptz,
  FOREIGN KEY (region_id, organization_id) REFERENCES hon.organization_regions(id, organization_id),
  CHECK ((ended_at IS NULL)=(ended_by_principal_id IS NULL))
);
CREATE UNIQUE INDEX organization_regional_managers_live ON hon.organization_regional_managers(region_id, principal_id) WHERE ended_at IS NULL;
CREATE TABLE hon.organization_regional_manager_grants (
  manager_id uuid NOT NULL REFERENCES hon.organization_regional_managers(id),
  organization_id uuid NOT NULL,
  school_id uuid NOT NULL,
  grant_id uuid NOT NULL UNIQUE REFERENCES hon.principal_role_grants(id),
  PRIMARY KEY (manager_id, grant_id),
  FOREIGN KEY (school_id, organization_id) REFERENCES hon.schools(id, organization_id)
);
CREATE TABLE hon.organization_crm_staff_requests (
  organization_id uuid NOT NULL REFERENCES hon.organizations(id),
  principal_id uuid NOT NULL REFERENCES hon.principals(id),
  idempotency_key uuid NOT NULL,
  fingerprint text NOT NULL,
  response jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (organization_id, principal_id, idempotency_key)
);

DO $$ DECLARE t text; BEGIN
  FOREACH t IN ARRAY ARRAY['organization_regions','organization_region_locations','organization_regional_managers',
      'organization_regional_manager_grants','organization_crm_staff_requests'] LOOP
    EXECUTE format('ALTER TABLE hon.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE hon.%I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('REVOKE ALL ON TABLE hon.%I FROM PUBLIC', t);
    IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='hon_runtime') THEN EXECUTE format('REVOKE ALL ON TABLE hon.%I FROM hon_runtime', t); END IF;
  END LOOP;
END $$;

-- A live, clean human staff member of the organization: one active human principal, no HQ or family access, and a live
-- staff grant (any role but family/HQ/platform codes) at an active location of this organization.
CREATE FUNCTION hon.organization_staff_member(p_principal uuid, p_org uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
  SELECT EXISTS(SELECT 1 FROM hon.principals p WHERE p.id=p_principal AND p.principal_type='HUMAN_USER' AND p.is_active
      AND (SELECT count(*) FROM hon.principals x WHERE x.user_id=p.user_id AND x.is_active)=1)
    AND NOT EXISTS(SELECT 1 FROM hon.hq_operator_grants h WHERE h.principal_id=p_principal)
    AND NOT EXISTS(SELECT 1 FROM hon.family_access_grants f WHERE f.principal_id=p_principal AND (f.effective_until IS NULL OR f.effective_until>clock_timestamp()))
    AND NOT EXISTS(SELECT 1 FROM hon.principal_role_grants g WHERE g.principal_id=p_principal AND g.organization_id<>p_org
      AND g.revoked_at IS NULL AND (g.effective_until IS NULL OR g.effective_until>clock_timestamp()))
    AND EXISTS(SELECT 1 FROM hon.principal_role_grants g JOIN hon.roles r ON r.id=g.role_id AND r.organization_id=g.organization_id
        JOIN hon.schools s ON s.id=g.school_id AND s.organization_id=g.organization_id AND s.status='ACTIVE'
      WHERE g.principal_id=p_principal AND g.organization_id=p_org AND g.revoked_at IS NULL AND g.effective_from<=clock_timestamp()
        AND (g.effective_until IS NULL OR g.effective_until>clock_timestamp()) AND r.code !~* '^(PARENT|GUARDIAN|STUDENT|FAMILY|HQ|HON_|PLATFORM|SYSTEM)')
$$;

-- The organization's REGIONAL_MANAGER system role, made on first use with the closed staff-assignable permission list.
-- The list is copied once: permissions made staff assignable later do not reach an existing REGIONAL_MANAGER role. It includes
-- the staff role grant/revoke and custom role permissions, which suits a manager who runs the region's locations without owner rights.
CREATE FUNCTION hon.organization_regional_manager_role(p_org uuid) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE v_role uuid;
BEGIN
  SELECT id INTO v_role FROM hon.roles WHERE organization_id=p_org AND code='REGIONAL_MANAGER';
  IF v_role IS NULL THEN
    INSERT INTO hon.roles(organization_id,code,name,is_system_role) VALUES(p_org,'REGIONAL_MANAGER','Regional manager',true) RETURNING id INTO v_role;
    INSERT INTO hon.role_permissions(role_id,organization_id,permission_code)
      SELECT v_role,p_org,d.code FROM hon.permissions d WHERE d.is_staff_assignable AND d.code !~ '^(hq|platform|system)\.' ORDER BY d.code;
  END IF;
  RETURN v_role;
END $$;

CREATE FUNCTION hon.organization_regional_grant(p_manager uuid, p_school uuid, p_actor uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE m hon.organization_regional_managers%ROWTYPE; v_grant uuid;
BEGIN
  SELECT * INTO m FROM hon.organization_regional_managers WHERE id=p_manager;
  -- A region gaining a location re-checks the manager: someone no longer an active organization staff member gets no new grant.
  IF NOT hon.organization_staff_member(m.principal_id,m.organization_id) THEN RETURN; END IF;
  IF EXISTS(SELECT 1 FROM hon.organization_regional_manager_grants x JOIN hon.principal_role_grants g ON g.id=x.grant_id
      WHERE x.manager_id=m.id AND x.school_id=p_school AND g.revoked_at IS NULL AND (g.effective_until IS NULL OR g.effective_until>clock_timestamp())) THEN RETURN; END IF;
  INSERT INTO hon.principal_role_grants(organization_id,school_id,principal_id,role_id,granted_by_principal_id)
    VALUES(m.organization_id,p_school,m.principal_id,hon.organization_regional_manager_role(m.organization_id),p_actor) RETURNING id INTO v_grant;
  INSERT INTO hon.organization_regional_manager_grants(manager_id,organization_id,school_id,grant_id) VALUES(m.id,m.organization_id,p_school,v_grant);
END $$;

-- End a regional manager record's live grants (at one location, or everywhere when p_school is null).
CREATE FUNCTION hon.organization_regional_end_grants(p_manager uuid, p_school uuid, p_actor uuid) RETURNS void
LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
  UPDATE hon.principal_role_grants g SET effective_until=clock_timestamp(), revoked_at=clock_timestamp(), revoked_by_principal_id=p_actor, version=g.version+1
    FROM hon.organization_regional_manager_grants x
    WHERE x.manager_id=p_manager AND (p_school IS NULL OR x.school_id=p_school) AND g.id=x.grant_id AND g.revoked_at IS NULL
      AND (g.effective_until IS NULL OR g.effective_until>clock_timestamp());
$$;

CREATE FUNCTION hon.organization_crm_staff_json(p_org uuid, p_actor uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
  SELECT jsonb_build_object(
    'locations',coalesce((SELECT jsonb_agg(jsonb_build_object('schoolId',s.id,'name',s.name) ORDER BY s.name,s.id)
      FROM hon.schools s WHERE s.organization_id=p_org AND s.status='ACTIVE'),'[]'::jsonb),
    'people',coalesce((SELECT jsonb_agg(jsonb_build_object('principalId',p.id,'name',p.display_name,'email',u.email::text,'grants',
        (SELECT jsonb_agg(jsonb_build_object('grantId',g.id,'schoolId',g.school_id,'roleId',r.id,'roleName',r.name,'owner',r.code='OWNER',
            'regional',EXISTS(SELECT 1 FROM hon.organization_regional_manager_grants x WHERE x.grant_id=g.id)) ORDER BY g.school_id,r.name,g.id)
          FROM hon.principal_role_grants g JOIN hon.roles r ON r.id=g.role_id AND r.organization_id=g.organization_id
            JOIN hon.schools s ON s.id=g.school_id AND s.status='ACTIVE'
          WHERE g.principal_id=p.id AND g.organization_id=p_org AND g.revoked_at IS NULL AND g.effective_from<=clock_timestamp()
            AND (g.effective_until IS NULL OR g.effective_until>clock_timestamp()) AND r.code !~* '^(PARENT|GUARDIAN|STUDENT|FAMILY|HQ|HON_|PLATFORM|SYSTEM)'))
        ORDER BY lower(p.display_name),p.id)
      FROM hon.principals p JOIN hon.users u ON u.id=p.user_id WHERE hon.organization_staff_member(p.id,p_org)),'[]'::jsonb),
    'roles',coalesce((SELECT jsonb_agg(jsonb_build_object('schoolId',s.id,'roleId',r.id,'roleName',r.name) ORDER BY s.id,r.name,r.id)
      FROM hon.schools s JOIN hon.roles r ON r.organization_id=s.organization_id
      WHERE s.organization_id=p_org AND s.status='ACTIVE' AND hon.school_staff_role_grantable(p_actor,p_org,s.id,r.id)),'[]'::jsonb),
    'regions',coalesce((SELECT jsonb_agg(jsonb_build_object('regionId',g.id,'name',g.name,'version',g.version,
        'schoolIds',coalesce((SELECT jsonb_agg(l.school_id ORDER BY l.school_id) FROM hon.organization_region_locations l WHERE l.region_id=g.id),'[]'::jsonb),
        'managers',coalesce((SELECT jsonb_agg(jsonb_build_object('managerId',m.id,'principalId',m.principal_id) ORDER BY m.started_at,m.id)
          FROM hon.organization_regional_managers m WHERE m.region_id=g.id AND m.ended_at IS NULL),'[]'::jsonb)) ORDER BY lower(g.name),g.id)
      FROM hon.organization_regions g WHERE g.organization_id=p_org AND g.status='ACTIVE'),'[]'::jsonb))
$$;

CREATE FUNCTION hon.read_organization_crm_staff(p_subject text) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE actor uuid:=hon.require_organization_crm_actor(p_subject);
BEGIN
  RETURN hon.organization_crm_staff_json(hon.current_organization_id(),actor);
END $$;

CREATE FUNCTION hon.organization_crm_staff_uuid(p jsonb, k text) RETURNS uuid
LANGUAGE plpgsql IMMUTABLE SET search_path=pg_catalog,hon AS $$
BEGIN
  IF jsonb_typeof(p->k)<>'string' OR (p->>k) !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
    RAISE EXCEPTION 'ORGANIZATION_CRM_STAFF_INVALID' USING ERRCODE='22023'; END IF;
  RETURN lower(p->>k)::uuid;
END $$;

CREATE FUNCTION hon.manage_organization_crm_staff(p_subject text, p_input jsonb, p_key uuid, p_request uuid, p_correlation uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE org uuid:=hon.current_organization_id(); school uuid:=hon.current_school_id(); actor uuid; op text; fp text; prior jsonb; keys text[];
  v_principal uuid; v_school uuid; v_role uuid; v_grant hon.principal_role_grants%ROWTYPE; g hon.organization_regions%ROWTYPE;
  m hon.organization_regional_managers%ROWTYPE; v_name text; v_schools uuid[]; s uuid; entity uuid; response jsonb;
BEGIN
  IF p_key IS NULL OR p_request IS NULL OR p_correlation IS NULL OR p_input IS NULL OR jsonb_typeof(p_input)<>'object' THEN
    RAISE EXCEPTION 'ORGANIZATION_CRM_STAFF_INVALID' USING ERRCODE='22023'; END IF;
  actor:=hon.require_organization_crm_actor(p_subject);
  PERFORM pg_advisory_xact_lock(hashtextextended('organization_crm:'||org::text,0));
  -- The IAM lock envelope (as 0191/0745): an owner END, a 0059 role command or a grant change in flight holds these until it commits,
  -- so this command either sees its result (the actor check below) or is refused at once (55P03) and retried; it never grants on an
  -- authority that ended under it.
  LOCK TABLE hon.users, hon.principals, hon.principal_role_grants, hon.hq_operator_grants, hon.family_access_grants, hon.roles,
    hon.role_permissions, hon.organization_group_owners IN SHARE ROW EXCLUSIVE MODE NOWAIT;
  actor:=hon.require_organization_crm_actor(p_subject);
  fp:=encode(sha256(convert_to(p_input::text,'UTF8')),'hex');
  SELECT r.response INTO prior FROM hon.organization_crm_staff_requests r WHERE r.organization_id=org AND r.principal_id=actor AND r.idempotency_key=p_key AND r.fingerprint=fp;
  IF FOUND THEN RETURN prior || jsonb_build_object('replayed',true); END IF;
  IF EXISTS(SELECT 1 FROM hon.organization_crm_staff_requests r WHERE r.organization_id=org AND r.principal_id=actor AND r.idempotency_key=p_key) THEN
    RAISE EXCEPTION 'ORGANIZATION_CRM_KEY_REUSED' USING ERRCODE='23505'; END IF;
  op:=p_input->>'operation';
  keys:=ARRAY(SELECT jsonb_object_keys(p_input) ORDER BY 1);
  IF NOT (op='ASSIGN' AND keys=ARRAY['operation','principalId','roleId','schoolId']
      OR op='END_GRANT' AND keys=ARRAY['grantId','operation']
      OR op='REGION_CREATE' AND keys=ARRAY['name','operation','schoolIds']
      OR op='REGION_UPDATE' AND keys=ARRAY['expectedVersion','name','operation','regionId','schoolIds']
      OR op='REGION_END' AND keys=ARRAY['expectedVersion','operation','regionId']
      OR op='MANAGER_ADD' AND keys=ARRAY['operation','principalId','regionId']
      OR op='MANAGER_END' AND keys=ARRAY['managerId','operation']) THEN
    RAISE EXCEPTION 'ORGANIZATION_CRM_STAFF_INVALID' USING ERRCODE='22023'; END IF;
  IF p_input ? 'expectedVersion' AND (jsonb_typeof(p_input->'expectedVersion')<>'number' OR (p_input->>'expectedVersion') !~ '^[1-9][0-9]{0,8}$') THEN
    RAISE EXCEPTION 'ORGANIZATION_CRM_STAFF_INVALID' USING ERRCODE='22023'; END IF;
  IF p_input ? 'name' THEN
    v_name:=CASE WHEN jsonb_typeof(p_input->'name')='string' THEN p_input->>'name' END;
    IF v_name IS NULL OR NOT hon.curriculum_app_name_ok(v_name,120) THEN RAISE EXCEPTION 'ORGANIZATION_CRM_STAFF_INVALID' USING ERRCODE='22023'; END IF;
  END IF;
  IF p_input ? 'schoolIds' THEN
    IF jsonb_typeof(p_input->'schoolIds')<>'array' OR jsonb_array_length(p_input->'schoolIds') NOT BETWEEN 1 AND 200
      OR EXISTS(SELECT 1 FROM jsonb_array_elements(p_input->'schoolIds') e WHERE jsonb_typeof(e)<>'string'
        OR (e#>>'{}') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$') THEN
      RAISE EXCEPTION 'ORGANIZATION_CRM_STAFF_INVALID' USING ERRCODE='22023'; END IF;
    v_schools:=ARRAY(SELECT DISTINCT lower(e#>>'{}')::uuid FROM jsonb_array_elements(p_input->'schoolIds') e ORDER BY 1);
    IF EXISTS(SELECT 1 FROM unnest(v_schools) t WHERE NOT EXISTS(SELECT 1 FROM hon.schools x WHERE x.id=t AND x.organization_id=org AND x.status='ACTIVE')) THEN
      RAISE EXCEPTION 'ORGANIZATION_CRM_STAFF_INVALID' USING ERRCODE='22023'; END IF;
  END IF;

  IF op='ASSIGN' THEN
    v_principal:=hon.organization_crm_staff_uuid(p_input,'principalId'); v_school:=hon.organization_crm_staff_uuid(p_input,'schoolId');
    v_role:=hon.organization_crm_staff_uuid(p_input,'roleId');
    IF v_principal=actor OR NOT hon.organization_staff_member(v_principal,org)
      OR NOT EXISTS(SELECT 1 FROM hon.schools x WHERE x.id=v_school AND x.organization_id=org AND x.status='ACTIVE')
      OR NOT hon.school_staff_role_grantable(actor,org,v_school,v_role) THEN RAISE EXCEPTION 'ORGANIZATION_CRM_STAFF_INVALID' USING ERRCODE='22023'; END IF;
    PERFORM 1 FROM hon.principals WHERE id=v_principal FOR UPDATE;
    IF EXISTS(SELECT 1 FROM hon.principal_role_grants x WHERE x.principal_id=v_principal AND x.school_id=v_school AND x.role_id=v_role
        AND x.revoked_at IS NULL AND (x.effective_until IS NULL OR x.effective_until>clock_timestamp())) THEN
      RAISE EXCEPTION 'ORGANIZATION_CRM_STAFF_EXISTS' USING ERRCODE='23505'; END IF;
    INSERT INTO hon.principal_role_grants(organization_id,school_id,principal_id,role_id,granted_by_principal_id)
      VALUES(org,v_school,v_principal,v_role,actor) RETURNING id INTO entity;
  ELSIF op='END_GRANT' THEN
    SELECT * INTO v_grant FROM hon.principal_role_grants x WHERE x.id=hon.organization_crm_staff_uuid(p_input,'grantId') AND x.organization_id=org FOR UPDATE;
    IF NOT FOUND OR v_grant.revoked_at IS NOT NULL OR (v_grant.effective_until IS NOT NULL AND v_grant.effective_until<=clock_timestamp()) THEN
      RAISE EXCEPTION 'ORGANIZATION_CRM_STAFF_GONE' USING ERRCODE='P0002'; END IF;
    IF v_grant.principal_id=actor OR EXISTS(SELECT 1 FROM hon.roles r WHERE r.id=v_grant.role_id AND (r.code='OWNER' OR r.is_system_role))
      OR EXISTS(SELECT 1 FROM hon.organization_regional_manager_grants x WHERE x.grant_id=v_grant.id) THEN
      RAISE EXCEPTION 'ORGANIZATION_CRM_STAFF_INVALID' USING ERRCODE='22023'; END IF;
    UPDATE hon.principal_role_grants SET effective_until=clock_timestamp(), revoked_at=clock_timestamp(), revoked_by_principal_id=actor, version=version+1
      WHERE id=v_grant.id;
    entity:=v_grant.id;
  ELSIF op='REGION_CREATE' THEN
    IF EXISTS(SELECT 1 FROM hon.organization_regions x WHERE x.organization_id=org AND x.status='ACTIVE' AND lower(x.name)=lower(v_name)) THEN
      RAISE EXCEPTION 'ORGANIZATION_CRM_STAFF_EXISTS' USING ERRCODE='23505'; END IF;
    INSERT INTO hon.organization_regions(organization_id,name,created_by_principal_id) VALUES(org,v_name,actor) RETURNING * INTO g;
    INSERT INTO hon.organization_region_locations(region_id,organization_id,school_id) SELECT g.id,org,t FROM unnest(v_schools) t;
    entity:=g.id;
  ELSIF op IN ('REGION_UPDATE','REGION_END') THEN
    SELECT * INTO g FROM hon.organization_regions x WHERE x.id=hon.organization_crm_staff_uuid(p_input,'regionId') AND x.organization_id=org FOR UPDATE;
    IF NOT FOUND OR g.status<>'ACTIVE' THEN RAISE EXCEPTION 'ORGANIZATION_CRM_STAFF_GONE' USING ERRCODE='P0002'; END IF;
    IF g.version<>(p_input->>'expectedVersion')::integer THEN RAISE EXCEPTION 'ORGANIZATION_CRM_VERSION_CONFLICT' USING ERRCODE='40001'; END IF;
    entity:=g.id;
    IF op='REGION_UPDATE' THEN
      IF EXISTS(SELECT 1 FROM hon.organization_regions x WHERE x.organization_id=org AND x.status='ACTIVE' AND lower(x.name)=lower(v_name) AND x.id<>g.id) THEN
        RAISE EXCEPTION 'ORGANIZATION_CRM_STAFF_EXISTS' USING ERRCODE='23505'; END IF;
      IF v_name=g.name AND v_schools=ARRAY(SELECT l.school_id FROM hon.organization_region_locations l WHERE l.region_id=g.id ORDER BY 1) THEN
        RAISE EXCEPTION 'ORGANIZATION_CRM_NO_CHANGE' USING ERRCODE='22023'; END IF;
      -- Locations leaving the region end its managers' grants there; locations joining it grant them.
      FOR s IN SELECT l.school_id FROM hon.organization_region_locations l WHERE l.region_id=g.id AND l.school_id<>ALL(v_schools) ORDER BY 1 LOOP
        FOR m IN SELECT * FROM hon.organization_regional_managers x WHERE x.region_id=g.id AND x.ended_at IS NULL ORDER BY x.id LOOP
          PERFORM hon.organization_regional_end_grants(m.id,s,actor);
        END LOOP;
        DELETE FROM hon.organization_region_locations WHERE region_id=g.id AND school_id=s;
      END LOOP;
      FOREACH s IN ARRAY v_schools LOOP
        IF NOT EXISTS(SELECT 1 FROM hon.organization_region_locations l WHERE l.region_id=g.id AND l.school_id=s) THEN
          INSERT INTO hon.organization_region_locations(region_id,organization_id,school_id) VALUES(g.id,org,s);
          FOR m IN SELECT * FROM hon.organization_regional_managers x WHERE x.region_id=g.id AND x.ended_at IS NULL ORDER BY x.id LOOP
            PERFORM hon.organization_regional_grant(m.id,s,actor);
          END LOOP;
        END IF;
      END LOOP;
      UPDATE hon.organization_regions SET name=v_name, version=version+1, updated_at=now() WHERE id=g.id;
    ELSE
      FOR m IN SELECT * FROM hon.organization_regional_managers x WHERE x.region_id=g.id AND x.ended_at IS NULL ORDER BY x.id LOOP
        PERFORM hon.organization_regional_end_grants(m.id,NULL,actor);
        UPDATE hon.organization_regional_managers SET ended_at=clock_timestamp(), ended_by_principal_id=actor WHERE id=m.id;
      END LOOP;
      UPDATE hon.organization_regions SET status='ENDED', ended_at=now(), version=version+1, updated_at=now() WHERE id=g.id;
    END IF;
  ELSIF op='MANAGER_ADD' THEN
    v_principal:=hon.organization_crm_staff_uuid(p_input,'principalId');
    SELECT * INTO g FROM hon.organization_regions x WHERE x.id=hon.organization_crm_staff_uuid(p_input,'regionId') AND x.organization_id=org FOR UPDATE;
    IF NOT FOUND OR g.status<>'ACTIVE' THEN RAISE EXCEPTION 'ORGANIZATION_CRM_STAFF_GONE' USING ERRCODE='P0002'; END IF;
    IF v_principal=actor OR NOT hon.organization_staff_member(v_principal,org) THEN RAISE EXCEPTION 'ORGANIZATION_CRM_STAFF_INVALID' USING ERRCODE='22023'; END IF;
    PERFORM 1 FROM hon.principals WHERE id=v_principal FOR UPDATE;
    IF EXISTS(SELECT 1 FROM hon.organization_regional_managers x WHERE x.region_id=g.id AND x.principal_id=v_principal AND x.ended_at IS NULL) THEN
      RAISE EXCEPTION 'ORGANIZATION_CRM_STAFF_EXISTS' USING ERRCODE='23505'; END IF;
    INSERT INTO hon.organization_regional_managers(region_id,organization_id,principal_id,started_by_principal_id) VALUES(g.id,org,v_principal,actor) RETURNING * INTO m;
    FOR s IN SELECT l.school_id FROM hon.organization_region_locations l WHERE l.region_id=g.id ORDER BY 1 LOOP
      PERFORM hon.organization_regional_grant(m.id,s,actor);
    END LOOP;
    entity:=m.id;
  ELSE
    SELECT * INTO m FROM hon.organization_regional_managers x WHERE x.id=hon.organization_crm_staff_uuid(p_input,'managerId') AND x.organization_id=org FOR UPDATE;
    IF NOT FOUND OR m.ended_at IS NOT NULL THEN RAISE EXCEPTION 'ORGANIZATION_CRM_STAFF_GONE' USING ERRCODE='P0002'; END IF;
    PERFORM hon.organization_regional_end_grants(m.id,NULL,actor);
    UPDATE hon.organization_regional_managers SET ended_at=clock_timestamp(), ended_by_principal_id=actor WHERE id=m.id;
    entity:=m.id;
  END IF;

  response:=jsonb_build_object('operation',op,'entityId',entity,'staff',hon.organization_crm_staff_json(org,actor));
  INSERT INTO hon.audit_events(organization_id,school_id,actor_principal_id,source,action_code,entity_type,entity_id,prior_state,next_state,result,request_id,correlation_id,occurred_at)
    VALUES(org,school,actor,'HUMAN_UI','organization.staff.'||lower(op),'ORGANIZATION_CRM_STAFF',entity,NULL,p_input-'operation','SUCCEEDED',p_request,p_correlation,now());
  INSERT INTO hon.organization_crm_staff_requests(organization_id,principal_id,idempotency_key,fingerprint,response) VALUES(org,actor,p_key,fp,response);
  RETURN response || jsonb_build_object('replayed',false);
END $$;

REVOKE ALL ON FUNCTION hon.organization_staff_member(uuid,uuid), hon.organization_regional_manager_role(uuid),
  hon.organization_regional_grant(uuid,uuid,uuid), hon.organization_regional_end_grants(uuid,uuid,uuid), hon.organization_crm_staff_json(uuid,uuid),
  hon.read_organization_crm_staff(text), hon.organization_crm_staff_uuid(jsonb,text),
  hon.manage_organization_crm_staff(text,jsonb,uuid,uuid,uuid) FROM PUBLIC;
DO $$ BEGIN
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='hon_runtime') THEN
    GRANT EXECUTE ON FUNCTION hon.read_organization_crm_staff(text), hon.manage_organization_crm_staff(text,jsonb,uuid,uuid,uuid) TO hon_runtime;
  END IF;
END $$;

COMMIT;
