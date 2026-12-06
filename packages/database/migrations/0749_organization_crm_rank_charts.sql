BEGIN;

-- 0749 Organization CRM phase 2c (David, 2026-12-05, standing approval to build all of Organization CRM; curriculum default
-- Locked): the group belt chart. A live group owner writes a program's belt chart once (program name, belts in order with color,
-- classes and days at the belt) and sends it to locations. At a location it is a 0622 rank setup program (hon.curricula and
-- hon.curriculum_ranks). Students, their belts, requirements, tests and history stay per location: a belt keeps its row (and its
-- students) through renames and moves, because each group belt has a stable key linked to the location's belt. A belt the group
-- removes is deleted only when nothing depends on it; otherwise that location is skipped as RANK_IN_USE and nothing changes there.
-- LOCKED refuses School CRM changes to the program name and its belts (requirements stay editable); STARTING_POINT marks them
-- changed locally. Spec /mnt/project-files/multi-location-demo/ORG_CRM_0749_SPEC.md.
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname=current_user AND (rolsuper OR rolbypassrls)
    AND rolname NOT IN ('hon_runtime','anon','authenticated','service_role')) THEN RAISE EXCEPTION 'Trusted migration owner required'; END IF;
  IF to_regprocedure('hon.mutate_rank_setup(text,text,uuid,uuid,jsonb,text,uuid,uuid)') IS NULL
    OR to_regprocedure('hon.take_organization_agreement_update(text,uuid,uuid,uuid)') IS NULL THEN RAISE EXCEPTION '0749 requires 0622 and 0748'; END IF;
END $$;

ALTER TABLE hon.organization_crm_items DROP CONSTRAINT organization_crm_items_kind_check;
ALTER TABLE hon.organization_crm_items ADD CONSTRAINT organization_crm_items_kind_check
  CHECK (kind IN ('PROGRAM','MEMBERSHIP_PLAN','MEMBERSHIP_AGREEMENT','RANK_CHART'));

-- A belt chart delivery points at the location's program of belts.
ALTER TABLE hon.organization_crm_deliveries ADD COLUMN curriculum_id uuid;
ALTER TABLE hon.organization_crm_deliveries DROP CONSTRAINT organization_crm_deliveries_one_target;
ALTER TABLE hon.organization_crm_deliveries ADD CONSTRAINT organization_crm_deliveries_one_target
  CHECK (num_nonnulls(program_id, membership_plan_id, agreement_version_id, curriculum_id)=1);
ALTER TABLE hon.organization_crm_deliveries ADD CONSTRAINT organization_crm_deliveries_curriculum_fkey
  FOREIGN KEY (curriculum_id, organization_id, school_id) REFERENCES hon.curricula(id, organization_id, school_id);
CREATE UNIQUE INDEX organization_crm_deliveries_live_curriculum ON hon.organization_crm_deliveries(curriculum_id)
  WHERE status='ACTIVE' AND curriculum_id IS NOT NULL;

-- Which location belt each group belt key is. A belt deleted at the location drops its link.
CREATE TABLE hon.organization_crm_rank_links (
  delivery_id uuid NOT NULL REFERENCES hon.organization_crm_deliveries(id),
  rank_key uuid NOT NULL,
  curriculum_rank_id uuid NOT NULL UNIQUE REFERENCES hon.curriculum_ranks(id) ON DELETE CASCADE,
  PRIMARY KEY (delivery_id, rank_key)
);
-- The runtime may INSERT and UPDATE the curriculum tables directly (0033), so a column cannot mark an organization write. The
-- Organization CRM code instead writes (transaction, program) here while it changes a program, and removes the row after; the
-- guards below let such changes through. Nobody but the owner can use this table.
CREATE TABLE hon.organization_crm_sync_marks (
  xact_id xid8 NOT NULL,
  curriculum_id uuid NOT NULL,
  PRIMARY KEY (xact_id, curriculum_id)
);
DO $$ DECLARE t text; BEGIN
  FOREACH t IN ARRAY ARRAY['organization_crm_rank_links','organization_crm_sync_marks'] LOOP
    EXECUTE format('ALTER TABLE hon.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE hon.%I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('REVOKE ALL ON TABLE hon.%I FROM PUBLIC', t);
    IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='hon_runtime') THEN EXECUTE format('REVOKE ALL ON TABLE hon.%I FROM hon_runtime', t); END IF;
  END LOOP;
END $$;

CREATE OR REPLACE FUNCTION hon.organization_crm_kind_ok(p_kind text) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,hon AS $$ SELECT p_kind IN ('PROGRAM','MEMBERSHIP_PLAN','MEMBERSHIP_AGREEMENT','RANK_CHART') $$;

-- Live curriculum.manage at the session school (School CRM side of a belt chart the organization sent).
CREATE FUNCTION hon.organization_crm_curriculum_manager(p_subject text) RETURNS uuid
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE actor uuid:=hon.organization_crm_human(p_subject);
BEGIN
  IF NOT EXISTS(SELECT 1 FROM hon.principal_role_grants g JOIN hon.roles r ON r.id=g.role_id AND r.organization_id=g.organization_id
      JOIN hon.role_permissions rp ON rp.role_id=r.id AND rp.organization_id=r.organization_id
      WHERE g.principal_id=actor AND g.organization_id=hon.current_organization_id() AND g.school_id=hon.current_school_id()
        AND g.revoked_at IS NULL AND g.effective_from<=clock_timestamp() AND (g.effective_until IS NULL OR g.effective_until>clock_timestamp())
        AND (r.management_school_id IS NULL OR r.management_school_id=g.school_id) AND rp.permission_code='curriculum.manage') THEN
    RAISE EXCEPTION 'ORGANIZATION_CRM_FORBIDDEN' USING ERRCODE='42501'; END IF;
  RETURN actor;
END $$;

-- A RANK_CHART item's content: {name, ranks:[{key, name, color, classes, days}]} with the 0622 rank setup limits (names 1..120
-- plain characters, 1..60 belts, names unique whatever the letter case, color null or #RRGGBB, classes 0..2000, days 0..3650);
-- each belt key is a uuid, unique in the chart. Colors are stored upper case and keys lower case.
CREATE FUNCTION hon.organization_crm_rank_chart_content(p jsonb) RETURNS jsonb
LANGUAGE plpgsql IMMUTABLE SET search_path=pg_catalog,hon AS $$
DECLARE r jsonb; out jsonb:='[]'::jsonb;
BEGIN
  IF p IS NULL OR jsonb_typeof(p)<>'object' OR ARRAY(SELECT jsonb_object_keys(p) ORDER BY 1)<>ARRAY['name','ranks']
    OR jsonb_typeof(p->'name')<>'string' OR NOT hon.curriculum_app_name_ok(p->>'name',120)
    OR jsonb_typeof(p->'ranks')<>'array' OR jsonb_array_length(p->'ranks') NOT BETWEEN 1 AND 60 THEN
    RAISE EXCEPTION 'ORGANIZATION_CRM_INPUT_INVALID' USING ERRCODE='22023'; END IF;
  FOR r IN SELECT x FROM jsonb_array_elements(p->'ranks') x LOOP
    IF jsonb_typeof(r)<>'object' OR ARRAY(SELECT jsonb_object_keys(r) ORDER BY 1)<>ARRAY['classes','color','days','key','name']
      OR jsonb_typeof(r->'key')<>'string' OR (r->>'key') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
      OR jsonb_typeof(r->'name')<>'string' OR NOT hon.curriculum_app_name_ok(r->>'name',120)
      OR jsonb_typeof(r->'color') NOT IN ('null','string') OR (jsonb_typeof(r->'color')='string' AND (r->>'color') !~ '^#[0-9A-Fa-f]{6}$')
      OR jsonb_typeof(r->'classes')<>'number' OR (r->>'classes') !~ '^(0|[1-9][0-9]{0,3})$' OR (r->>'classes')::integer>2000
      OR jsonb_typeof(r->'days')<>'number' OR (r->>'days') !~ '^(0|[1-9][0-9]{0,3})$' OR (r->>'days')::integer>3650 THEN
      RAISE EXCEPTION 'ORGANIZATION_CRM_INPUT_INVALID' USING ERRCODE='22023'; END IF;
    out:=out||jsonb_build_array(jsonb_build_object('key',lower(r->>'key'),'name',r->>'name','color',upper(r->>'color'),
      'classes',(r->>'classes')::integer,'days',(r->>'days')::integer));
  END LOOP;
  IF (SELECT count(DISTINCT lower(x->>'name')) FROM jsonb_array_elements(out) x)<>jsonb_array_length(out)
    OR (SELECT count(DISTINCT x->>'key') FROM jsonb_array_elements(out) x)<>jsonb_array_length(out) THEN
    RAISE EXCEPTION 'ORGANIZATION_CRM_INPUT_INVALID' USING ERRCODE='22023'; END IF;
  RETURN jsonb_build_object('name',p->>'name','ranks',out);
END $$;

-- The classes and days a belt's 0116 rule holds, as the 0622 rank setup page shows them.
CREATE FUNCTION hon.organization_crm_rank_rule(p jsonb) RETURNS integer[]
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,hon AS $$
  SELECT ARRAY[CASE WHEN (p#>>'{promotionReadinessV1,minAttendanceCreditMilli}') ~ '^[0-9]{1,12}$'
      THEN least((p#>>'{promotionReadinessV1,minAttendanceCreditMilli}')::bigint/1000,2000)::integer ELSE 0 END,
    CASE WHEN (p#>>'{promotionReadinessV1,minDaysInCurrentRank}') ~ '^[0-9]{1,5}$'
      THEN least((p#>>'{promotionReadinessV1,minDaysInCurrentRank}')::integer,3650) ELSE 0 END]
$$;

-- A location program's chart and a group chart in one comparable shape (no keys).
CREATE FUNCTION hon.organization_crm_curriculum_chart(p_curriculum uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
  SELECT jsonb_build_object('name',c.name,'ranks',coalesce((SELECT jsonb_agg(jsonb_build_object('name',k.name,'color',k.display_color,
      'classes',(hon.organization_crm_rank_rule(k.promotion_requirement))[1],'days',(hon.organization_crm_rank_rule(k.promotion_requirement))[2])
      ORDER BY k.progression_order,k.id) FROM hon.curriculum_ranks k WHERE k.curriculum_id=c.id),'[]'::jsonb))
  FROM hon.curricula c WHERE c.id=p_curriculum
$$;
CREATE FUNCTION hon.organization_crm_chart_shape(c jsonb) RETURNS jsonb
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,hon AS $$
  SELECT jsonb_build_object('name',c->>'name','ranks',coalesce((SELECT jsonb_agg(x - 'key' ORDER BY n) FROM jsonb_array_elements(c->'ranks') WITH ORDINALITY e(x,n)),'[]'::jsonb))
$$;

-- Make a location program match a group chart (private). Group belts follow their link; a belt without one takes the location's
-- belt of the same name (whatever the letter case). With p_apply false only the links are made (a STARTING_POINT location keeps its
-- belts). With p_apply true belts not in the chart are deleted (RANK_IN_USE, SQLSTATE 55000 or a foreign key error, when anything
-- depends on one), the others take the chart's name, color, order and classes/days (requirement lists on a belt's rule are kept)
-- and new belts are added. The caller runs this inside one EXCEPTION block, so a refusal leaves the location as it was.
CREATE FUNCTION hon.organization_crm_sync_rank_chart(p_delivery uuid, p_curriculum uuid, c jsonb, p_apply boolean) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE cu hon.curricula%ROWTYPE; k hon.curriculum_ranks%ROWTYPE; r jsonb; n integer:=jsonb_array_length(c->'ranks'); ids uuid[];
  pos integer; rid uuid; rules jsonb; orig jsonb;
BEGIN
  SELECT * INTO cu FROM hon.curricula WHERE id=p_curriculum FOR UPDATE;
  PERFORM 1 FROM hon.curriculum_ranks WHERE curriculum_id=p_curriculum ORDER BY id FOR UPDATE;
  INSERT INTO hon.organization_crm_sync_marks(xact_id,curriculum_id) VALUES(pg_current_xact_id(),p_curriculum) ON CONFLICT DO NOTHING;
  ids:=array_fill(NULL::uuid,ARRAY[n]);
  FOR pos IN 1..n LOOP
    rid:=NULL;
    SELECT l.curriculum_rank_id INTO rid FROM hon.organization_crm_rank_links l JOIN hon.curriculum_ranks q ON q.id=l.curriculum_rank_id AND q.curriculum_id=p_curriculum
      WHERE l.delivery_id=p_delivery AND l.rank_key=(c->'ranks'->(pos-1)->>'key')::uuid;
    ids[pos]:=rid;
  END LOOP;
  FOR pos IN 1..n LOOP
    IF ids[pos] IS NULL THEN
      rid:=NULL;
      SELECT q.id INTO rid FROM hon.curriculum_ranks q WHERE q.curriculum_id=p_curriculum AND lower(q.name)=lower(c->'ranks'->(pos-1)->>'name')
        AND q.id<>ALL(array_remove(ids,NULL)) ORDER BY q.progression_order,q.id LIMIT 1;
      ids[pos]:=rid;
    END IF;
  END LOOP;
  IF p_apply THEN
    FOR k IN SELECT * FROM hon.curriculum_ranks WHERE curriculum_id=p_curriculum AND id<>ALL(array_remove(ids,NULL)) ORDER BY progression_order DESC, id LOOP
      IF EXISTS(SELECT 1 FROM hon.curriculum_requirements q WHERE q.curriculum_rank_id=k.id) THEN RAISE EXCEPTION 'RANK_IN_USE' USING ERRCODE='55000'; END IF;
      DELETE FROM hon.curriculum_ranks WHERE id=k.id;
    END LOOP;
    -- Out of the way first, so no two belts share an order or a name while they move or swap names (UNIQUE (curriculum_id, name)
    -- is not deferrable). The originals are kept for the version comparison.
    SELECT coalesce(jsonb_object_agg(q.id::text,jsonb_build_array(q.name,q.progression_order)),'{}'::jsonb) INTO orig
      FROM hon.curriculum_ranks q WHERE q.curriculum_id=p_curriculum;
    UPDATE hon.curriculum_ranks SET progression_order=progression_order+100000, name='~'||id::text WHERE curriculum_id=p_curriculum;
    FOR pos IN 1..n LOOP
      r:=c->'ranks'->(pos-1);
      IF ids[pos] IS NULL THEN
        INSERT INTO hon.curriculum_ranks(organization_id,school_id,curriculum_id,name,display_color,progression_order,promotion_requirement)
          VALUES(cu.organization_id,cu.school_id,p_curriculum,r->>'name',r->>'color',pos,hon.rank_setup_rules('{}'::jsonb,(r->>'classes')::integer,(r->>'days')::integer))
          RETURNING id INTO rid;
        ids[pos]:=rid;
      ELSE
        SELECT * INTO k FROM hon.curriculum_ranks WHERE id=ids[pos];
        rules:=hon.rank_setup_rules(k.promotion_requirement,(r->>'classes')::integer,(r->>'days')::integer);
        UPDATE hon.curriculum_ranks SET name=r->>'name', display_color=r->>'color', progression_order=pos, promotion_requirement=rules,
            version=version+CASE WHEN (orig->k.id::text->>0,k.display_color,(orig->k.id::text->>1)::integer,k.promotion_requirement)
              IS NOT DISTINCT FROM (r->>'name',r->>'color',pos,rules) THEN 0 ELSE 1 END, updated_at=clock_timestamp()
          WHERE id=k.id;
      END IF;
    END LOOP;
    IF cu.name IS DISTINCT FROM c->>'name' THEN
      UPDATE hon.curricula SET name=c->>'name', version=version+1, updated_at=clock_timestamp() WHERE id=cu.id;
    END IF;
  END IF;
  DELETE FROM hon.organization_crm_rank_links WHERE delivery_id=p_delivery;
  INSERT INTO hon.organization_crm_rank_links(delivery_id,rank_key,curriculum_rank_id)
    SELECT p_delivery,(c->'ranks'->(p-1)->>'key')::uuid,ids[p] FROM generate_subscripts(ids,1) p WHERE ids[p] IS NOT NULL;
  DELETE FROM hon.organization_crm_sync_marks WHERE xact_id=pg_current_xact_id() AND curriculum_id=p_curriculum;
END $$;

-- Put a RANK_CHART item's newest content at one location (private). Reuses the live delivery, else links a program of the same name
-- (whatever the letter case; LOCKED makes it match the chart, STARTING_POINT keeps it and marks it changed locally unless it already
-- matches), else creates a LINEAR published program. Skip reasons as programs, plus RANK_IN_USE and PROGRAM_LIMIT (0622: 100).
CREATE FUNCTION hon.organization_crm_deliver_rank_chart(p_item uuid, p_school uuid, p_actor uuid, p_request uuid, p_correlation uuid,
  p_force boolean) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE i hon.organization_crm_items%ROWTYPE; d hon.organization_crm_deliveries%ROWTYPE; c jsonb; v_cur uuid; v_result text;
BEGIN
  SELECT * INTO i FROM hon.organization_crm_items WHERE id=p_item FOR UPDATE;
  SELECT content INTO c FROM hon.organization_crm_item_versions WHERE item_id=i.id AND version=i.content_version;
  IF NOT EXISTS(SELECT 1 FROM hon.schools s WHERE s.id=p_school AND s.organization_id=i.organization_id AND s.status='ACTIVE') THEN
    RETURN jsonb_build_object('schoolId',p_school,'result','SKIPPED','reason','LOCATION_NOT_ACTIVE'); END IF;
  -- Lock the program and its belts before reading the delivery (as 0747 does for plans): a school edit in flight holds a belt or the
  -- delivery row, so local_changed is read after it commits and a Starting point edit is never overwritten unseen.
  PERFORM 1 FROM hon.curricula g JOIN hon.organization_crm_deliveries x ON x.curriculum_id=g.id WHERE x.item_id=i.id AND x.school_id=p_school FOR UPDATE OF g;
  PERFORM 1 FROM hon.curriculum_ranks q JOIN hon.organization_crm_deliveries x ON x.curriculum_id=q.curriculum_id
    WHERE x.item_id=i.id AND x.school_id=p_school ORDER BY q.id FOR UPDATE OF q;
  SELECT * INTO d FROM hon.organization_crm_deliveries WHERE item_id=i.id AND school_id=p_school FOR UPDATE;
  IF FOUND THEN
    IF d.status<>'ACTIVE' THEN RETURN jsonb_build_object('schoolId',p_school,'result','SKIPPED','reason','DETACHED'); END IF;
    IF d.delivered_version=i.content_version AND NOT d.local_changed THEN
      RETURN jsonb_build_object('schoolId',p_school,'result','CURRENT','curriculumId',d.curriculum_id); END IF;
    IF i.mode='STARTING_POINT' AND d.local_changed AND NOT p_force THEN
      RETURN jsonb_build_object('schoolId',p_school,'result','NEWER_VERSION_WAITING','curriculumId',d.curriculum_id); END IF;
  END IF;
  BEGIN
    IF d.id IS NOT NULL THEN
      PERFORM hon.organization_crm_sync_rank_chart(d.id,d.curriculum_id,c,true);
      UPDATE hon.organization_crm_deliveries SET delivered_version=i.content_version, local_changed=false, updated_at=now() WHERE id=d.id;
      v_cur:=d.curriculum_id; v_result:='UPDATED';
    ELSE
      SELECT x.id INTO v_cur FROM hon.curricula x WHERE x.organization_id=i.organization_id AND x.school_id=p_school AND x.lifecycle<>'ARCHIVED'
        AND lower(x.name)=lower(c->>'name') ORDER BY x.created_at, x.id LIMIT 1;
      IF v_cur IS NOT NULL THEN
        IF EXISTS(SELECT 1 FROM hon.organization_crm_deliveries x WHERE x.curriculum_id=v_cur AND x.status='ACTIVE') THEN
          RETURN jsonb_build_object('schoolId',p_school,'result','SKIPPED','reason','PROGRAM_BELONGS_TO_ANOTHER_ITEM'); END IF;
        INSERT INTO hon.organization_crm_deliveries(item_id,organization_id,school_id,curriculum_id,delivered_version,local_changed)
          VALUES(i.id,i.organization_id,p_school,v_cur,i.content_version,
            i.mode='STARTING_POINT' AND hon.organization_crm_curriculum_chart(v_cur)<>hon.organization_crm_chart_shape(c)) RETURNING * INTO d;
        PERFORM hon.organization_crm_sync_rank_chart(d.id,v_cur,c,i.mode='LOCKED');
        v_result:='LINKED';
      ELSE
        IF (SELECT count(*) FROM hon.curricula x WHERE x.organization_id=i.organization_id AND x.school_id=p_school AND x.lifecycle<>'ARCHIVED')>=100 THEN
          RETURN jsonb_build_object('schoolId',p_school,'result','SKIPPED','reason','PROGRAM_LIMIT'); END IF;
        INSERT INTO hon.curricula(organization_id,school_id,name,model_code,lifecycle) VALUES(i.organization_id,p_school,c->>'name','LINEAR','PUBLISHED')
          RETURNING id INTO v_cur;
        INSERT INTO hon.organization_crm_deliveries(item_id,organization_id,school_id,curriculum_id,delivered_version)
          VALUES(i.id,i.organization_id,p_school,v_cur,i.content_version) RETURNING * INTO d;
        PERFORM hon.organization_crm_sync_rank_chart(d.id,v_cur,c,true);
        v_result:='CREATED';
      END IF;
    END IF;
  EXCEPTION
    WHEN foreign_key_violation OR restrict_violation OR object_not_in_prerequisite_state THEN
      RETURN jsonb_build_object('schoolId',p_school,'result','SKIPPED','reason','RANK_IN_USE');
    WHEN unique_violation THEN
      -- Belt names are parked before sync, so the only unique clash left is the program name (curricula per school) on create
      -- or rename; that is the reason given. A chart's own belt names are unique by its content check.
      RETURN jsonb_build_object('schoolId',p_school,'result','SKIPPED','reason','PROGRAM_NAME_EXISTS');
  END;
  INSERT INTO hon.audit_events(organization_id,school_id,actor_principal_id,source,action_code,entity_type,entity_id,prior_state,next_state,result,request_id,correlation_id,occurred_at)
    VALUES(i.organization_id,p_school,p_actor,'HUMAN_UI','organization.rank_chart.deliver','CURRICULUM',v_cur,NULL,
      jsonb_build_object('itemId',i.id,'mode',i.mode,'version',i.content_version,'result',v_result),'SUCCEEDED',p_request,p_correlation,now());
  RETURN jsonb_build_object('schoolId',p_school,'result',v_result,'curriculumId',v_cur);
END $$;

-- Checked content for any kind (private), with the per-kind organization rules (0748 plus RANK_CHART: one active chart a name).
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
  ELSE RAISE EXCEPTION 'ORGANIZATION_CRM_INPUT_INVALID' USING ERRCODE='22023';
  END IF;
  RETURN c;
END $$;

CREATE OR REPLACE FUNCTION hon.organization_crm_content_name(p_kind text, c jsonb) RETURNS text
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,hon AS $$
  SELECT CASE p_kind WHEN 'MEMBERSHIP_PLAN' THEN c->>'displayName' WHEN 'MEMBERSHIP_AGREEMENT' THEN c#>>'{texts,en,title}' ELSE c->>'name' END
$$;

-- Deliver any item kind (private).
CREATE OR REPLACE FUNCTION hon.organization_crm_deliver(p_item uuid, p_school uuid, p_actor uuid, p_request uuid, p_correlation uuid, p_force boolean) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE k text:=(SELECT kind FROM hon.organization_crm_items WHERE id=p_item);
BEGIN
  IF k='MEMBERSHIP_PLAN' THEN RETURN hon.organization_crm_deliver_membership_plan(p_item,p_school,p_actor,p_request,p_correlation,p_force); END IF;
  IF k='MEMBERSHIP_AGREEMENT' THEN RETURN hon.organization_crm_deliver_agreement(p_item,p_school,p_actor,p_request,p_correlation,p_force); END IF;
  IF k='RANK_CHART' THEN RETURN hon.organization_crm_deliver_rank_chart(p_item,p_school,p_actor,p_request,p_correlation,p_force); END IF;
  RETURN hon.organization_crm_deliver_program(p_item,p_school,p_actor,p_request,p_correlation,p_force);
END $$;

-- One item as Organization CRM shows it (private); deliveries name their program, membership plan, agreement version or curriculum.
CREATE OR REPLACE FUNCTION hon.organization_crm_item_json(p_item uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
  SELECT jsonb_build_object('itemId',i.id,'kind',i.kind,'mode',i.mode,'status',i.status,'name',i.name,
    'contentVersion',i.content_version,'revision',i.revision,'sendToNewLocations',i.send_to_new_locations,
    'content',(SELECT v.content FROM hon.organization_crm_item_versions v WHERE v.item_id=i.id AND v.version=i.content_version),
    'deliveries',coalesce((SELECT jsonb_agg(jsonb_build_object('schoolId',d.school_id,'programId',d.program_id,'membershipPlanId',d.membership_plan_id,
        'agreementVersionId',d.agreement_version_id,'curriculumId',d.curriculum_id,'deliveredVersion',d.delivered_version,'localChanged',d.local_changed,
        'status',d.status,'state',CASE WHEN d.status<>'ACTIVE' THEN 'DETACHED' WHEN d.local_changed THEN 'CHANGED_LOCALLY'
          WHEN d.delivered_version<i.content_version THEN 'NEWER_VERSION_WAITING' ELSE 'CURRENT' END) ORDER BY d.school_id)
      FROM hon.organization_crm_deliveries d WHERE d.item_id=i.id),'[]'::jsonb))
  FROM hon.organization_crm_items i WHERE i.id=p_item
$$;

-- School CRM: the belt charts (rank setup programs) at the session school that came from the organization.
CREATE FUNCTION hon.read_school_organization_rank_charts(p_subject text) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
BEGIN
  PERFORM hon.organization_crm_human(p_subject);
  RETURN jsonb_build_object('rankCharts',coalesce((SELECT jsonb_agg(jsonb_build_object('curriculumId',d.curriculum_id,'itemId',i.id,'mode',i.mode,
      'deliveredVersion',d.delivered_version,'latestVersion',i.content_version,'localChanged',d.local_changed,
      'newerVersion',i.mode='STARTING_POINT' AND (d.delivered_version<i.content_version)) ORDER BY d.curriculum_id)
    FROM hon.organization_crm_deliveries d JOIN hon.organization_crm_items i ON i.id=d.item_id
    WHERE d.organization_id=hon.current_organization_id() AND d.school_id=hon.current_school_id() AND d.status='ACTIVE'
      AND d.curriculum_id IS NOT NULL),'[]'::jsonb));
END $$;

-- School CRM: take the organization's newest version of a STARTING_POINT belt chart (replaces this location's belt changes; belts
-- with students stay unless the chart drops them, which is refused as ORGANIZATION_CRM_RANK_IN_USE).
CREATE FUNCTION hon.take_organization_rank_chart_update(p_subject text, p_curriculum uuid, p_request uuid, p_correlation uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE actor uuid; d hon.organization_crm_deliveries%ROWTYPE; i hon.organization_crm_items%ROWTYPE; r jsonb;
BEGIN
  IF p_curriculum IS NULL OR p_request IS NULL OR p_correlation IS NULL THEN RAISE EXCEPTION 'ORGANIZATION_CRM_INPUT_INVALID' USING ERRCODE='22023'; END IF;
  actor:=hon.organization_crm_curriculum_manager(p_subject);
  SELECT * INTO d FROM hon.organization_crm_deliveries x WHERE x.curriculum_id=p_curriculum AND x.status='ACTIVE'
    AND x.organization_id=hon.current_organization_id() AND x.school_id=hon.current_school_id();
  IF NOT FOUND THEN RAISE EXCEPTION 'ORGANIZATION_CRM_ITEM_NOT_FOUND' USING ERRCODE='P0002'; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('organization_crm:'||d.organization_id::text,0));
  SELECT * INTO i FROM hon.organization_crm_items WHERE id=d.item_id;
  IF i.mode<>'STARTING_POINT' OR i.status<>'ACTIVE' THEN RAISE EXCEPTION 'ORGANIZATION_CRM_ITEM_NOT_FOUND' USING ERRCODE='P0002'; END IF;
  r:=hon.organization_crm_deliver_rank_chart(i.id,d.school_id,actor,p_request,p_correlation,true);
  IF r->>'reason'='RANK_IN_USE' THEN RAISE EXCEPTION 'ORGANIZATION_CRM_RANK_IN_USE' USING ERRCODE='55000'; END IF;
  IF r->>'result'='SKIPPED' THEN RAISE EXCEPTION 'ORGANIZATION_CRM_RANK_CHART_UNAVAILABLE' USING ERRCODE='22023'; END IF;
  RETURN r;
END $$;

-- School CRM changes to a program the organization sent (its name, state or model): refused for LOCKED, marked changed locally
-- for STARTING_POINT. Organization CRM's own changes carry a sync mark.
CREATE FUNCTION hon.guard_organization_crm_curriculum() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE v_mode text; v_delivery uuid;
BEGIN
  IF (NEW.name,NEW.lifecycle,NEW.model_code) IS NOT DISTINCT FROM (OLD.name,OLD.lifecycle,OLD.model_code) THEN RETURN NEW; END IF;
  SELECT i.mode, d.id INTO v_mode, v_delivery FROM hon.organization_crm_deliveries d JOIN hon.organization_crm_items i ON i.id=d.item_id
    WHERE d.curriculum_id=OLD.id AND d.status='ACTIVE';
  IF v_delivery IS NULL OR EXISTS(SELECT 1 FROM hon.organization_crm_sync_marks m WHERE m.xact_id=pg_current_xact_id() AND m.curriculum_id=OLD.id) THEN
    RETURN NEW; END IF;
  IF v_mode='LOCKED' THEN RAISE EXCEPTION 'ORGANIZATION_LOCKED' USING ERRCODE='42501'; END IF;
  UPDATE hon.organization_crm_deliveries SET local_changed=true, updated_at=now() WHERE id=v_delivery AND NOT local_changed;
  RETURN NEW;
END $$;
CREATE TRIGGER organization_crm_curriculum BEFORE UPDATE ON hon.curricula FOR EACH ROW EXECUTE FUNCTION hon.guard_organization_crm_curriculum();

-- School CRM changes to the belts of such a program (adding, removing, or changing a belt's name, color, order, classes or days;
-- requirements and their lists stay the location's): refused for LOCKED, marked changed locally for STARTING_POINT.
CREATE FUNCTION hon.guard_organization_crm_rank() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE v_mode text; v_delivery uuid; v_curriculum uuid;
BEGIN
  IF TG_OP='UPDATE' AND (NEW.name,NEW.display_color,NEW.progression_order,hon.organization_crm_rank_rule(NEW.promotion_requirement))
      IS NOT DISTINCT FROM (OLD.name,OLD.display_color,OLD.progression_order,hon.organization_crm_rank_rule(OLD.promotion_requirement)) THEN RETURN NEW; END IF;
  v_curriculum:=CASE WHEN TG_OP='INSERT' THEN NEW.curriculum_id ELSE OLD.curriculum_id END;
  SELECT i.mode, d.id INTO v_mode, v_delivery FROM hon.organization_crm_deliveries d JOIN hon.organization_crm_items i ON i.id=d.item_id
    WHERE d.curriculum_id=v_curriculum AND d.status='ACTIVE';
  IF v_delivery IS NOT NULL AND NOT EXISTS(SELECT 1 FROM hon.organization_crm_sync_marks m WHERE m.xact_id=pg_current_xact_id() AND m.curriculum_id=v_curriculum) THEN
    IF v_mode='LOCKED' THEN RAISE EXCEPTION 'ORGANIZATION_LOCKED' USING ERRCODE='42501'; END IF;
    UPDATE hon.organization_crm_deliveries SET local_changed=true, updated_at=now() WHERE id=v_delivery AND NOT local_changed;
  END IF;
  IF TG_OP='DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER organization_crm_rank BEFORE INSERT OR UPDATE OR DELETE ON hon.curriculum_ranks FOR EACH ROW EXECUTE FUNCTION hon.guard_organization_crm_rank();

REVOKE ALL ON FUNCTION hon.organization_crm_kind_ok(text), hon.organization_crm_curriculum_manager(text), hon.organization_crm_rank_chart_content(jsonb),
  hon.organization_crm_rank_rule(jsonb), hon.organization_crm_curriculum_chart(uuid), hon.organization_crm_chart_shape(jsonb),
  hon.organization_crm_sync_rank_chart(uuid,uuid,jsonb,boolean), hon.organization_crm_deliver_rank_chart(uuid,uuid,uuid,uuid,uuid,boolean),
  hon.organization_crm_checked_content(text,jsonb,uuid,uuid,text), hon.organization_crm_content_name(text,jsonb),
  hon.organization_crm_deliver(uuid,uuid,uuid,uuid,uuid,boolean), hon.organization_crm_item_json(uuid),
  hon.read_school_organization_rank_charts(text), hon.take_organization_rank_chart_update(text,uuid,uuid,uuid),
  hon.guard_organization_crm_curriculum(), hon.guard_organization_crm_rank() FROM PUBLIC;
DO $$ BEGIN
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='hon_runtime') THEN
    GRANT EXECUTE ON FUNCTION hon.read_school_organization_rank_charts(text), hon.take_organization_rank_chart_update(text,uuid,uuid,uuid) TO hon_runtime;
  END IF;
END $$;

COMMIT;
