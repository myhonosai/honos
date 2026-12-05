BEGIN;

-- 0747 Organization CRM phase 2a (David, 2026-12-05, standing approval to build all of Organization CRM): group membership plans.
-- A live group owner keeps membership plans (membership type and payment options, the 0175/0642 fields) in the 0746 library and
-- sends them to locations as LOCKED or STARTING_POINT. At a location each one is an ordinary 0175 plan; a group change publishes
-- a NEW plan version there, so every existing membership keeps the exact version it was sold on. A plan names a group PROGRAM
-- item; a location that never got that program is skipped. No membership, agreement, checkout, invoice or payment is touched.
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname=current_user AND (rolsuper OR rolbypassrls)
    AND rolname NOT IN ('hon_runtime','anon','authenticated','service_role')) THEN RAISE EXCEPTION 'Trusted migration owner required'; END IF;
END $$;

ALTER TABLE hon.organization_crm_items DROP CONSTRAINT organization_crm_items_kind_check;
ALTER TABLE hon.organization_crm_items ADD CONSTRAINT organization_crm_items_kind_check CHECK (kind IN ('PROGRAM','MEMBERSHIP_PLAN'));

ALTER TABLE hon.organization_crm_deliveries ALTER COLUMN program_id DROP NOT NULL;
ALTER TABLE hon.organization_crm_deliveries ADD COLUMN membership_plan_id uuid;
ALTER TABLE hon.organization_crm_deliveries ADD CONSTRAINT organization_crm_deliveries_one_target CHECK (num_nonnulls(program_id, membership_plan_id)=1);
ALTER TABLE hon.organization_crm_deliveries ADD CONSTRAINT organization_crm_deliveries_membership_plan_fkey
  FOREIGN KEY (membership_plan_id, organization_id, school_id) REFERENCES hon.membership_plans(id, organization_id, school_id);
CREATE UNIQUE INDEX organization_crm_deliveries_live_membership_plan ON hon.organization_crm_deliveries(membership_plan_id)
  WHERE status='ACTIVE' AND membership_plan_id IS NOT NULL;

-- A plan version published by Organization CRM carries the group content version it came from. hon_runtime has no privilege on
-- this table and no runtime entry point names the column, so a set value can only come from the SECURITY DEFINER code below.
ALTER TABLE hon.membership_plan_versions ADD COLUMN organization_item_version integer CHECK (organization_item_version>=1);

-- Live billing.membership_plan.manage at the session school (School CRM side of a plan the organization sent).
CREATE FUNCTION hon.organization_crm_plan_manager(p_subject text) RETURNS uuid
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE actor uuid:=hon.organization_crm_human(p_subject);
BEGIN
  IF NOT EXISTS(SELECT 1 FROM hon.principal_role_grants g JOIN hon.roles r ON r.id=g.role_id AND r.organization_id=g.organization_id
      JOIN hon.role_permissions rp ON rp.role_id=r.id AND rp.organization_id=r.organization_id
      WHERE g.principal_id=actor AND g.organization_id=hon.current_organization_id() AND g.school_id=hon.current_school_id()
        AND g.revoked_at IS NULL AND g.effective_from<=clock_timestamp() AND (g.effective_until IS NULL OR g.effective_until>clock_timestamp())
        AND (r.management_school_id IS NULL OR r.management_school_id=g.school_id) AND rp.permission_code='billing.membership_plan.manage') THEN
    RAISE EXCEPTION 'ORGANIZATION_CRM_FORBIDDEN' USING ERRCODE='42501'; END IF;
  RETURN actor;
END $$;

-- A MEMBERSHIP_PLAN item's content, checked with the 0175 terms and 0642 setup rules. Returns the stored canonical form:
-- {planCode, displayName, description, programItemId, availability, currency, classesPerWeek, features, paymentOptions[+optionNo]}.
CREATE FUNCTION hon.organization_crm_plan_content(p jsonb) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE setup jsonb; terms jsonb; program_item uuid;
BEGIN
  IF p IS NULL OR jsonb_typeof(p)<>'object' OR NOT p ?& ARRAY['planCode','displayName','availability','currency','paymentOptions']
    OR EXISTS(SELECT 1 FROM jsonb_object_keys(p) k WHERE k NOT IN ('planCode','displayName','description','programItemId','availability','currency',
      'classesPerWeek','features','paymentOptions'))
    OR jsonb_typeof(p->'planCode')<>'string' OR p->>'planCode' !~ '^[A-Z0-9][A-Z0-9_-]{0,39}$'
    OR (p ? 'programItemId' AND jsonb_typeof(p->'programItemId')<>'null' AND (jsonb_typeof(p->'programItemId')<>'string'
      OR p->>'programItemId' !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$')) THEN
    RAISE EXCEPTION 'ORGANIZATION_CRM_INPUT_INVALID' USING ERRCODE='22023'; END IF;
  IF jsonb_typeof(p->'programItemId')='string' THEN program_item:=lower(p->>'programItemId')::uuid; END IF;
  BEGIN
    setup:=hon.membership_plan_validated_setup(jsonb_strip_nulls(jsonb_build_object('classesPerWeek',p->'classesPerWeek','features',p->'features',
      'paymentOptions',p->'paymentOptions')));
    terms:=hon.membership_plan_validated_terms(hon.membership_plan_setup_terms(p-'programItemId',setup));
  EXCEPTION WHEN invalid_parameter_value THEN RAISE EXCEPTION 'ORGANIZATION_CRM_INPUT_INVALID' USING ERRCODE='22023';
  END;
  RETURN jsonb_build_object('planCode',p->>'planCode','displayName',terms->>'displayName','description',terms->'description',
    'programItemId',program_item,'availability',terms->>'availability','currency',terms->>'currency',
    'classesPerWeek',setup->'classesPerWeek','features',setup->'features','paymentOptions',setup->'paymentOptions');
END $$;

-- Publish content c as the next version of plan p_plan at p_school (private). Option 1 is the version's price, frequency and
-- term (0642 PO2). Returns the new version, or NULL at the 1000-version limit.
CREATE FUNCTION hon.organization_crm_publish_plan_version(p_plan uuid, p_school uuid, c jsonb, p_program uuid, p_actor uuid, p_item_version integer,
  p_request uuid, p_correlation uuid) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE plan hon.membership_plans%ROWTYPE; v integer; o jsonb; first jsonb:=c#>'{paymentOptions,0}'; months integer;
BEGIN
  SELECT * INTO plan FROM hon.membership_plans WHERE id=p_plan AND school_id=p_school FOR UPDATE;
  SELECT coalesce(max(x.version),0)+1 INTO v FROM hon.membership_plan_versions x WHERE x.plan_id=plan.id;
  IF v>1000 THEN RETURN NULL; END IF;
  months:=(first->>'termMonths')::integer;
  INSERT INTO hon.membership_plan_versions(plan_id,version,organization_id,school_id,display_name,description,program_id,availability,currency,price_minor,
      billing_frequency,term_kind,term_months,actor_principal_id,organization_item_version)
    VALUES(plan.id,v,plan.organization_id,p_school,c->>'displayName',c->>'description',p_program,c->>'availability',c->>'currency',
      (first->>'priceMinor')::integer,first->>'billingFrequency',CASE WHEN months IS NULL THEN 'OPEN_ENDED' ELSE 'FIXED_MONTHS' END,months,p_actor,p_item_version);
  INSERT INTO hon.membership_plan_version_setups(plan_id,version,organization_id,school_id,classes_per_week,features,actor_principal_id)
    VALUES(plan.id,v,plan.organization_id,p_school,(c->>'classesPerWeek')::integer,c->'features',p_actor);
  FOR o IN SELECT value FROM jsonb_array_elements(c->'paymentOptions') LOOP
    INSERT INTO hon.membership_plan_payment_options(plan_id,version,option_no,organization_id,school_id,label,price_minor,billing_frequency,payments,
        term_months,down_payment_minor,checkout_enabled)
      VALUES(plan.id,v,(o->>'optionNo')::integer,plan.organization_id,p_school,o->>'label',(o->>'priceMinor')::integer,o->>'billingFrequency',
        (o->>'payments')::integer,(o->>'termMonths')::integer,(o->>'downPaymentMinor')::integer,(o->>'checkoutEnabled')::boolean);
  END LOOP;
  IF v>1 THEN UPDATE hon.membership_plans SET current_version=v, updated_at=clock_timestamp() WHERE id=plan.id; END IF;
  INSERT INTO hon.outbox_events(organization_id,school_id,event_type,schema_version,aggregate_type,aggregate_id,aggregate_version,correlation_id,causation_id,payload)
    VALUES(plan.organization_id,p_school,'billing.membership_plan.published',1,'MEMBERSHIP_PLAN',plan.id,v,p_correlation,p_request,
      jsonb_build_object('planId',plan.id,'planCode',plan.plan_code,'version',v,'displayName',c->>'displayName','description',c->'description',
        'programId',p_program,'availability',c->>'availability','currency',c->>'currency','priceMinor',(first->>'priceMinor')::integer,
        'billingFrequency',first->>'billingFrequency','termKind',CASE WHEN months IS NULL THEN 'OPEN_ENDED' ELSE 'FIXED_MONTHS' END,'termMonths',months,
        'organizationItemVersion',p_item_version,'executionAllowed',false,'humanOnly',true));
  RETURN v;
END $$;

-- Put a MEMBERSHIP_PLAN item's newest content at one location (private); same results and reasons as programs, plus
-- PROGRAM_NOT_AT_LOCATION, PLAN_BELONGS_TO_ANOTHER_ITEM, PLAN_LIMIT and VERSION_LIMIT.
CREATE FUNCTION hon.organization_crm_deliver_membership_plan(p_item uuid, p_school uuid, p_actor uuid, p_request uuid, p_correlation uuid,
  p_force boolean) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE i hon.organization_crm_items%ROWTYPE; d hon.organization_crm_deliveries%ROWTYPE; c jsonb; v_program uuid; v_plan uuid; v_result text;
  v_version integer;
BEGIN
  SELECT * INTO i FROM hon.organization_crm_items WHERE id=p_item FOR UPDATE;
  SELECT content INTO c FROM hon.organization_crm_item_versions WHERE item_id=i.id AND version=i.content_version;
  IF NOT EXISTS(SELECT 1 FROM hon.schools s WHERE s.id=p_school AND s.organization_id=i.organization_id AND s.status='ACTIVE') THEN
    RETURN jsonb_build_object('schoolId',p_school,'result','SKIPPED','reason','LOCATION_NOT_ACTIVE'); END IF;
  IF jsonb_typeof(c->'programItemId')='string' THEN
    SELECT x.program_id INTO v_program FROM hon.organization_crm_deliveries x JOIN hon.programs g ON g.id=x.program_id
      WHERE x.item_id=(c->>'programItemId')::uuid AND x.school_id=p_school AND g.status NOT IN ('CANCELLED','COMPLETED');
    IF v_program IS NULL THEN RETURN jsonb_build_object('schoolId',p_school,'result','SKIPPED','reason','PROGRAM_NOT_AT_LOCATION'); END IF;
  END IF;
  -- Lock the location's plan before reading the delivery, so a School CRM version committed meanwhile is seen as a local change.
  PERFORM 1 FROM hon.membership_plans h JOIN hon.organization_crm_deliveries x ON x.membership_plan_id=h.id WHERE x.item_id=i.id AND x.school_id=p_school FOR UPDATE OF h;
  SELECT * INTO d FROM hon.organization_crm_deliveries WHERE item_id=i.id AND school_id=p_school;
  IF FOUND THEN
    IF d.status<>'ACTIVE' THEN RETURN jsonb_build_object('schoolId',p_school,'result','SKIPPED','reason','DETACHED'); END IF;
    IF d.delivered_version=i.content_version AND NOT d.local_changed THEN
      RETURN jsonb_build_object('schoolId',p_school,'result','CURRENT','membershipPlanId',d.membership_plan_id); END IF;
    IF i.mode='STARTING_POINT' AND d.local_changed AND NOT p_force THEN
      RETURN jsonb_build_object('schoolId',p_school,'result','NEWER_VERSION_WAITING','membershipPlanId',d.membership_plan_id); END IF;
    v_version:=hon.organization_crm_publish_plan_version(d.membership_plan_id,p_school,c,v_program,p_actor,i.content_version,p_request,p_correlation);
    IF v_version IS NULL THEN RETURN jsonb_build_object('schoolId',p_school,'result','SKIPPED','reason','VERSION_LIMIT'); END IF;
    UPDATE hon.organization_crm_deliveries SET delivered_version=i.content_version, local_changed=false, updated_at=now() WHERE id=d.id;
    v_plan:=d.membership_plan_id; v_result:='UPDATED';
  ELSE
    SELECT x.id INTO v_plan FROM hon.membership_plans x WHERE x.organization_id=i.organization_id AND x.school_id=p_school AND x.plan_code=c->>'planCode';
    IF v_plan IS NOT NULL THEN
      IF EXISTS(SELECT 1 FROM hon.organization_crm_deliveries x WHERE x.membership_plan_id=v_plan AND x.status='ACTIVE') THEN
        RETURN jsonb_build_object('schoolId',p_school,'result','SKIPPED','reason','PLAN_BELONGS_TO_ANOTHER_ITEM'); END IF;
      IF i.mode='LOCKED' THEN
        v_version:=hon.organization_crm_publish_plan_version(v_plan,p_school,c,v_program,p_actor,i.content_version,p_request,p_correlation);
        IF v_version IS NULL THEN RETURN jsonb_build_object('schoolId',p_school,'result','SKIPPED','reason','VERSION_LIMIT'); END IF;
      END IF;
      INSERT INTO hon.organization_crm_deliveries(item_id,organization_id,school_id,membership_plan_id,delivered_version,local_changed)
        VALUES(i.id,i.organization_id,p_school,v_plan,i.content_version,i.mode='STARTING_POINT');
      v_result:='LINKED';
    ELSE
      IF (SELECT count(*) FROM hon.membership_plans x WHERE x.organization_id=i.organization_id AND x.school_id=p_school)>=200 THEN
        RETURN jsonb_build_object('schoolId',p_school,'result','SKIPPED','reason','PLAN_LIMIT'); END IF;
      INSERT INTO hon.membership_plans(organization_id,school_id,plan_code,current_version,created_by_principal_id)
        VALUES(i.organization_id,p_school,c->>'planCode',1,p_actor) RETURNING id INTO v_plan;
      PERFORM hon.organization_crm_publish_plan_version(v_plan,p_school,c,v_program,p_actor,i.content_version,p_request,p_correlation);
      INSERT INTO hon.organization_crm_deliveries(item_id,organization_id,school_id,membership_plan_id,delivered_version)
        VALUES(i.id,i.organization_id,p_school,v_plan,i.content_version);
      v_result:='CREATED';
    END IF;
  END IF;
  INSERT INTO hon.audit_events(organization_id,school_id,actor_principal_id,source,action_code,entity_type,entity_id,prior_state,next_state,result,request_id,correlation_id,occurred_at)
    VALUES(i.organization_id,p_school,p_actor,'HUMAN_UI','organization.membership_plan.deliver','MEMBERSHIP_PLAN',v_plan,NULL,
      jsonb_build_object('itemId',i.id,'mode',i.mode,'version',i.content_version,'result',v_result),'SUCCEEDED',p_request,p_correlation,now());
  RETURN jsonb_build_object('schoolId',p_school,'result',v_result,'membershipPlanId',v_plan);
END $$;

-- 0746 review follow-ups: lock the location's program before reading its delivery (a School CRM edit made during a group update is
-- kept as a local change), link a same-name program regardless of letter case (LOCKED also sets the group's spelling).
CREATE OR REPLACE FUNCTION hon.organization_crm_deliver_program(p_item uuid, p_school uuid, p_actor uuid, p_request uuid, p_correlation uuid,
  p_force boolean) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE i hon.organization_crm_items%ROWTYPE; d hon.organization_crm_deliveries%ROWTYPE; c jsonb; v_program uuid; v_result text;
BEGIN
  SELECT * INTO i FROM hon.organization_crm_items WHERE id=p_item FOR UPDATE;
  SELECT content INTO c FROM hon.organization_crm_item_versions WHERE item_id=i.id AND version=i.content_version;
  IF NOT EXISTS(SELECT 1 FROM hon.schools s WHERE s.id=p_school AND s.organization_id=i.organization_id AND s.status='ACTIVE') THEN
    RETURN jsonb_build_object('schoolId',p_school,'result','SKIPPED','reason','LOCATION_NOT_ACTIVE'); END IF;
  -- Lock the location's program before reading the delivery, so a School CRM edit committed meanwhile is seen as a local change.
  PERFORM 1 FROM hon.programs g JOIN hon.organization_crm_deliveries x ON x.program_id=g.id WHERE x.item_id=i.id AND x.school_id=p_school FOR UPDATE OF g;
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
      SELECT p.id INTO v_program FROM hon.programs p WHERE p.organization_id=i.organization_id AND p.school_id=p_school AND lower(p.name)=lower(c->>'name')
        ORDER BY (p.name=c->>'name') DESC, p.created_at, p.id LIMIT 1 FOR UPDATE;
      IF v_program IS NOT NULL THEN
        IF EXISTS(SELECT 1 FROM hon.organization_crm_deliveries x WHERE x.program_id=v_program AND x.status='ACTIVE') THEN
          RETURN jsonb_build_object('schoolId',p_school,'result','SKIPPED','reason','PROGRAM_BELONGS_TO_ANOTHER_ITEM'); END IF;
        IF i.mode='LOCKED' THEN
          UPDATE hon.programs SET name=c->>'name', description=c->>'description', minimum_age_months=(c->>'minimumAgeMonths')::integer,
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

-- Deliver any item kind (private).
CREATE FUNCTION hon.organization_crm_deliver(p_item uuid, p_school uuid, p_actor uuid, p_request uuid, p_correlation uuid, p_force boolean) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
BEGIN
  IF (SELECT kind FROM hon.organization_crm_items WHERE id=p_item)='MEMBERSHIP_PLAN' THEN
    RETURN hon.organization_crm_deliver_membership_plan(p_item,p_school,p_actor,p_request,p_correlation,p_force); END IF;
  RETURN hon.organization_crm_deliver_program(p_item,p_school,p_actor,p_request,p_correlation,p_force);
END $$;

-- One item as Organization CRM shows it (private); deliveries name their program or membership plan.
CREATE OR REPLACE FUNCTION hon.organization_crm_item_json(p_item uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
  SELECT jsonb_build_object('itemId',i.id,'kind',i.kind,'mode',i.mode,'status',i.status,'name',i.name,
    'contentVersion',i.content_version,'revision',i.revision,'sendToNewLocations',i.send_to_new_locations,
    'content',(SELECT v.content FROM hon.organization_crm_item_versions v WHERE v.item_id=i.id AND v.version=i.content_version),
    'deliveries',coalesce((SELECT jsonb_agg(jsonb_build_object('schoolId',d.school_id,'programId',d.program_id,'membershipPlanId',d.membership_plan_id,
        'deliveredVersion',d.delivered_version,'localChanged',d.local_changed,'status',d.status,
        'state',CASE WHEN d.status<>'ACTIVE' THEN 'DETACHED' WHEN d.local_changed THEN 'CHANGED_LOCALLY'
          WHEN d.delivered_version<i.content_version THEN 'NEWER_VERSION_WAITING' ELSE 'CURRENT' END) ORDER BY d.school_id)
      FROM hon.organization_crm_deliveries d WHERE d.item_id=i.id),'[]'::jsonb))
  FROM hon.organization_crm_items i WHERE i.id=p_item
$$;

-- Organization CRM commands (0746 shape; CREATE kind is PROGRAM or MEMBERSHIP_PLAN). A MEMBERSHIP_PLAN's programItemId must be a
-- PROGRAM item of this organization; plan codes are unique among the organization's active plan items.
CREATE OR REPLACE FUNCTION hon.manage_organization_crm_item(p_subject text, p_input jsonb, p_key uuid, p_request uuid, p_correlation uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE org uuid:=hon.current_organization_id(); school uuid:=hon.current_school_id(); actor uuid; op text; fp text; prior jsonb; v_kind text;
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
    v_kind:=p_input->>'kind';
    IF jsonb_typeof(p_input->'kind')<>'string' OR v_kind NOT IN ('PROGRAM','MEMBERSHIP_PLAN')
      OR jsonb_typeof(p_input->'mode')<>'string' OR p_input->>'mode' NOT IN ('LOCKED','STARTING_POINT')
      OR jsonb_typeof(p_input->'sendToNewLocations')<>'boolean' THEN RAISE EXCEPTION 'ORGANIZATION_CRM_INPUT_INVALID' USING ERRCODE='22023'; END IF;
  ELSE
    IF jsonb_typeof(p_input->'itemId')<>'string' OR (p_input->>'itemId') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
      OR jsonb_typeof(p_input->'expectedRevision')<>'number' OR (p_input->>'expectedRevision') !~ '^[1-9][0-9]{0,8}$' THEN
      RAISE EXCEPTION 'ORGANIZATION_CRM_INPUT_INVALID' USING ERRCODE='22023'; END IF;
    SELECT * INTO i FROM hon.organization_crm_items x WHERE x.id=(p_input->>'itemId')::uuid AND x.organization_id=org FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'ORGANIZATION_CRM_ITEM_NOT_FOUND' USING ERRCODE='P0002'; END IF;
    IF i.revision<>(p_input->>'expectedRevision')::integer THEN RAISE EXCEPTION 'ORGANIZATION_CRM_VERSION_CONFLICT' USING ERRCODE='40001'; END IF;
    IF i.status<>'ACTIVE' THEN RAISE EXCEPTION 'ORGANIZATION_CRM_ITEM_STOPPED' USING ERRCODE='22023'; END IF;
    v_kind:=i.kind;
  END IF;
  IF op IN ('CREATE','UPDATE') THEN
    IF v_kind='PROGRAM' THEN
      c:=hon.organization_crm_program_content(p_input->'content');
      IF EXISTS(SELECT 1 FROM hon.organization_crm_items x WHERE x.organization_id=org AND x.status='ACTIVE' AND x.kind='PROGRAM' AND x.name=c->>'name'
          AND x.id IS DISTINCT FROM i.id) THEN RAISE EXCEPTION 'ORGANIZATION_CRM_NAME_EXISTS' USING ERRCODE='23505'; END IF;
    ELSE
      c:=hon.organization_crm_plan_content(p_input->'content');
      IF jsonb_typeof(c->'programItemId')='string' AND NOT EXISTS(SELECT 1 FROM hon.organization_crm_items x
          WHERE x.id=(c->>'programItemId')::uuid AND x.organization_id=org AND x.kind='PROGRAM') THEN
        RAISE EXCEPTION 'ORGANIZATION_CRM_INPUT_INVALID' USING ERRCODE='22023'; END IF;
      IF EXISTS(SELECT 1 FROM hon.organization_crm_items x JOIN hon.organization_crm_item_versions v ON v.item_id=x.id AND v.version=x.content_version
          WHERE x.organization_id=org AND x.status='ACTIVE' AND x.kind='MEMBERSHIP_PLAN' AND v.content->>'planCode'=c->>'planCode'
          AND x.id IS DISTINCT FROM i.id) THEN RAISE EXCEPTION 'ORGANIZATION_CRM_NAME_EXISTS' USING ERRCODE='23505'; END IF;
      IF op='UPDATE' AND c->>'planCode' IS DISTINCT FROM (SELECT v.content->>'planCode' FROM hon.organization_crm_item_versions v
          WHERE v.item_id=i.id AND v.version=i.content_version) THEN RAISE EXCEPTION 'ORGANIZATION_CRM_INPUT_INVALID' USING ERRCODE='22023'; END IF;
    END IF;
  END IF;
  IF op='CREATE' THEN
    INSERT INTO hon.organization_crm_items(organization_id,kind,mode,send_to_new_locations,name,created_by_principal_id)
      VALUES(org,v_kind,p_input->>'mode',(p_input->>'sendToNewLocations')::boolean,coalesce(c->>'name',c->>'displayName'),actor) RETURNING * INTO i;
    INSERT INTO hon.organization_crm_item_versions(item_id,organization_id,version,content,created_by_principal_id) VALUES(i.id,org,1,c,actor);
  ELSIF op='UPDATE' THEN
    IF c=(SELECT v.content FROM hon.organization_crm_item_versions v WHERE v.item_id=i.id AND v.version=i.content_version) THEN
      RAISE EXCEPTION 'ORGANIZATION_CRM_NO_CHANGE' USING ERRCODE='22023'; END IF;
    INSERT INTO hon.organization_crm_item_versions(item_id,organization_id,version,content,created_by_principal_id) VALUES(i.id,org,i.content_version+1,c,actor);
    UPDATE hon.organization_crm_items SET content_version=content_version+1, revision=revision+1, name=coalesce(c->>'name',c->>'displayName'), updated_at=now()
      WHERE id=i.id RETURNING * INTO i;
    targets:=ARRAY(SELECT d.school_id FROM hon.organization_crm_deliveries d WHERE d.item_id=i.id AND d.status='ACTIVE' ORDER BY d.school_id);
  ELSIF op='SEND' THEN
    UPDATE hon.organization_crm_items SET revision=revision+1, updated_at=now() WHERE id=i.id RETURNING * INTO i;
  ELSE
    UPDATE hon.organization_crm_items SET status='STOPPED', stopped_at=now(), revision=revision+1, updated_at=now() WHERE id=i.id RETURNING * INTO i;
    UPDATE hon.organization_crm_deliveries SET status='DETACHED', updated_at=now() WHERE item_id=i.id AND status='ACTIVE';
    targets:=ARRAY[]::uuid[];
  END IF;
  FOREACH s IN ARRAY coalesce(targets,ARRAY[]::uuid[]) LOOP
    results:=results||jsonb_build_array(hon.organization_crm_deliver(i.id,s,actor,p_request,p_correlation,false));
  END LOOP;
  response:=jsonb_build_object('operation',op,'item',hon.organization_crm_item_json(i.id),'locations',results);
  INSERT INTO hon.audit_events(organization_id,school_id,actor_principal_id,source,action_code,entity_type,entity_id,prior_state,next_state,result,request_id,correlation_id,occurred_at)
    VALUES(org,school,actor,'HUMAN_UI','organization.item.'||lower(op),'ORGANIZATION_CRM_ITEM',i.id,NULL,
      jsonb_build_object('kind',i.kind,'mode',i.mode,'contentVersion',i.content_version,'revision',i.revision,'status',i.status,'locations',results),
      'SUCCEEDED',p_request,p_correlation,now());
  INSERT INTO hon.organization_crm_requests(organization_id,principal_id,idempotency_key,fingerprint,response) VALUES(org,actor,p_key,fp,response);
  RETURN response || jsonb_build_object('replayed',false);
END $$;

-- School CRM: programs from the organization (plan deliveries left out).
CREATE OR REPLACE FUNCTION hon.read_school_organization_programs(p_subject text) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
BEGIN
  PERFORM hon.organization_crm_human(p_subject);
  RETURN jsonb_build_object('programs',coalesce((SELECT jsonb_agg(jsonb_build_object('programId',d.program_id,'itemId',i.id,'mode',i.mode,
      'deliveredVersion',d.delivered_version,'latestVersion',i.content_version,'localChanged',d.local_changed,
      'newerVersion',i.mode='STARTING_POINT' AND (d.delivered_version<i.content_version)) ORDER BY d.program_id)
    FROM hon.organization_crm_deliveries d JOIN hon.organization_crm_items i ON i.id=d.item_id
    WHERE d.organization_id=hon.current_organization_id() AND d.school_id=hon.current_school_id() AND d.status='ACTIVE'
      AND d.program_id IS NOT NULL),'[]'::jsonb));
END $$;

-- School CRM: membership plans at the session school that came from the organization.
CREATE FUNCTION hon.read_school_organization_membership_plans(p_subject text) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
BEGIN
  PERFORM hon.organization_crm_human(p_subject);
  RETURN jsonb_build_object('plans',coalesce((SELECT jsonb_agg(jsonb_build_object('planId',d.membership_plan_id,'itemId',i.id,'mode',i.mode,
      'deliveredVersion',d.delivered_version,'latestVersion',i.content_version,'localChanged',d.local_changed,
      'newerVersion',i.mode='STARTING_POINT' AND (d.delivered_version<i.content_version)) ORDER BY d.membership_plan_id)
    FROM hon.organization_crm_deliveries d JOIN hon.organization_crm_items i ON i.id=d.item_id
    WHERE d.organization_id=hon.current_organization_id() AND d.school_id=hon.current_school_id() AND d.status='ACTIVE'
      AND d.membership_plan_id IS NOT NULL),'[]'::jsonb));
END $$;

-- School CRM: publish the organization's newest version of a STARTING_POINT plan here (replaces this location's changes as a new
-- plan version; existing memberships keep theirs).
CREATE FUNCTION hon.take_organization_membership_plan_update(p_subject text, p_plan uuid, p_request uuid, p_correlation uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE actor uuid; d hon.organization_crm_deliveries%ROWTYPE; i hon.organization_crm_items%ROWTYPE; r jsonb;
BEGIN
  IF p_plan IS NULL OR p_request IS NULL OR p_correlation IS NULL THEN RAISE EXCEPTION 'ORGANIZATION_CRM_INPUT_INVALID' USING ERRCODE='22023'; END IF;
  actor:=hon.organization_crm_plan_manager(p_subject);
  SELECT * INTO d FROM hon.organization_crm_deliveries x WHERE x.membership_plan_id=p_plan AND x.status='ACTIVE'
    AND x.organization_id=hon.current_organization_id() AND x.school_id=hon.current_school_id();
  IF NOT FOUND THEN RAISE EXCEPTION 'ORGANIZATION_CRM_ITEM_NOT_FOUND' USING ERRCODE='P0002'; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('organization_crm:'||d.organization_id::text,0));
  SELECT * INTO i FROM hon.organization_crm_items WHERE id=d.item_id;
  IF i.mode<>'STARTING_POINT' OR i.status<>'ACTIVE' THEN RAISE EXCEPTION 'ORGANIZATION_CRM_ITEM_NOT_FOUND' USING ERRCODE='P0002'; END IF;
  r:=hon.organization_crm_deliver_membership_plan(i.id,d.school_id,actor,p_request,p_correlation,true);
  IF r->>'result'='SKIPPED' THEN RAISE EXCEPTION 'ORGANIZATION_CRM_PLAN_UNAVAILABLE' USING ERRCODE='22023'; END IF;
  RETURN r;
END $$;

-- Plan versions the organization did not publish: refused for a LOCKED plan; for a STARTING_POINT plan they mark it changed locally.
CREATE FUNCTION hon.guard_organization_crm_membership_plan() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE v_mode text; v_delivery uuid;
BEGIN
  IF NEW.organization_item_version IS NOT NULL THEN RETURN NEW; END IF;
  SELECT i.mode, d.id INTO v_mode, v_delivery FROM hon.organization_crm_deliveries d JOIN hon.organization_crm_items i ON i.id=d.item_id
    WHERE d.membership_plan_id=NEW.plan_id AND d.status='ACTIVE';
  IF v_delivery IS NULL THEN RETURN NEW; END IF;
  IF v_mode='LOCKED' THEN RAISE EXCEPTION 'ORGANIZATION_LOCKED' USING ERRCODE='42501'; END IF;
  UPDATE hon.organization_crm_deliveries SET local_changed=true, updated_at=now() WHERE id=v_delivery AND NOT local_changed;
  RETURN NEW;
END $$;
CREATE TRIGGER organization_crm_membership_plan BEFORE INSERT ON hon.membership_plan_versions FOR EACH ROW
  EXECUTE FUNCTION hon.guard_organization_crm_membership_plan();

-- A new location gets every active item marked "send to new locations"; programs first, since plans name their program.
CREATE OR REPLACE FUNCTION hon.organization_crm_new_location() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE i record; req uuid:=gen_random_uuid();
BEGIN
  IF NEW.status<>'ACTIVE' THEN RETURN NULL; END IF;
  -- Same lock as Organization CRM commands, so an item created at the same moment is either seen here or sent to this location.
  PERFORM pg_advisory_xact_lock(hashtextextended('organization_crm:'||NEW.organization_id::text,0));
  FOR i IN SELECT x.id, x.created_by_principal_id FROM hon.organization_crm_items x
      WHERE x.organization_id=NEW.organization_id AND x.status='ACTIVE' AND x.send_to_new_locations
      ORDER BY (x.kind<>'PROGRAM'), x.created_at, x.id LOOP
    PERFORM hon.organization_crm_deliver(i.id,NEW.id,i.created_by_principal_id,req,req,false);
  END LOOP;
  RETURN NULL;
END $$;

REVOKE ALL ON FUNCTION hon.organization_crm_plan_manager(text), hon.organization_crm_plan_content(jsonb),
  hon.organization_crm_publish_plan_version(uuid,uuid,jsonb,uuid,uuid,integer,uuid,uuid),
  hon.organization_crm_deliver_membership_plan(uuid,uuid,uuid,uuid,uuid,boolean), hon.organization_crm_deliver(uuid,uuid,uuid,uuid,uuid,boolean),
  hon.organization_crm_item_json(uuid), hon.manage_organization_crm_item(text,jsonb,uuid,uuid,uuid),
  hon.organization_crm_deliver_program(uuid,uuid,uuid,uuid,uuid,boolean),
  hon.read_school_organization_programs(text), hon.read_school_organization_membership_plans(text),
  hon.take_organization_membership_plan_update(text,uuid,uuid,uuid), hon.guard_organization_crm_membership_plan(),
  hon.organization_crm_new_location() FROM PUBLIC;
DO $$ BEGIN
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='hon_runtime') THEN
    GRANT EXECUTE ON FUNCTION hon.manage_organization_crm_item(text,jsonb,uuid,uuid,uuid), hon.read_school_organization_programs(text),
      hon.read_school_organization_membership_plans(text), hon.take_organization_membership_plan_update(text,uuid,uuid,uuid) TO hon_runtime;
  END IF;
END $$;

COMMIT;
