BEGIN;
-- 0782 Belt stripes (coordinator-allocated 2026-12-11, first as 0784, moved ahead of live payments; merges after 0781). Owner ask (David, 2026-12-11): "also need way to put
-- stripes" on a belt in Rank setup, next to its color, and a Duplicate button for a belt (Duplicate is web only: it adds the copy
-- with RANK_ADD, moves it under the original with RANK_MOVE and copies requirements with the 0070 commands).
--   S1  hon.curriculum_ranks gains stripe_count (0 to 4, default 0) and stripe_color (#RRGGBB upper case, or NULL = the screen
--       picks a color that shows on the belt). Existing belts get no stripes.
--   S2  hon.rank_setup_program also returns stripes and stripeColor for each belt.
--   S3  hon.mutate_rank_setup RANK_ADD, RANK_UPDATE and quick-setup belts take stripes and stripeColor as an optional pair. Left
--       out, a new belt has no stripes and an updated belt keeps the stripes it has, so older clients keep working.
--   S4  hon.guard_organization_crm_rank also treats a stripe change as a belt change: refused on a LOCKED Organization CRM belt
--       chart and marked "changed here" on a STARTING_POINT one. Organization CRM belt charts do not carry stripes yet.
-- No grant, policy or privilege change; no external I/O.
DO $$ BEGIN
 IF NOT EXISTS(SELECT 1 FROM pg_roles WHERE rolname=current_user AND (rolsuper OR rolbypassrls)
  AND rolname NOT IN ('hon_runtime','anon','authenticated','service_role')) THEN RAISE EXCEPTION 'Trusted migration owner required'; END IF;
 IF to_regprocedure('hon.mutate_rank_setup(text,text,uuid,uuid,jsonb,text,uuid,uuid)') IS NULL OR to_regprocedure('hon.guard_organization_crm_rank()') IS NULL
  THEN RAISE EXCEPTION '0782 requires 0622 and 0749'; END IF;
END $$;

-- S1
ALTER TABLE hon.curriculum_ranks
 ADD COLUMN stripe_count smallint NOT NULL DEFAULT 0 CONSTRAINT curriculum_ranks_stripe_count_range CHECK (stripe_count BETWEEN 0 AND 4),
 ADD COLUMN stripe_color text CONSTRAINT curriculum_ranks_stripe_color_hex CHECK (stripe_color IS NULL OR stripe_color ~ '^#[0-9A-F]{6}$');

-- The pair check for one command body or quick-setup belt: stripes a whole number 0 to 4, stripeColor null or #RRGGBB.
CREATE FUNCTION hon.rank_setup_stripes_ok(p jsonb) RETURNS boolean LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,hon AS $$
 SELECT jsonb_typeof(p->'stripes')='number' AND coalesce((p->>'stripes') ~ '^[0-4]$',false)
  AND jsonb_typeof(p->'stripeColor') IN('null','string') AND (jsonb_typeof(p->'stripeColor')='null' OR coalesce((p->>'stripeColor') ~ '^#[0-9A-Fa-f]{6}$',false));
$$;

-- S2
CREATE OR REPLACE FUNCTION hon.rank_setup_program(p_curriculum uuid,p_org uuid,p_school uuid) RETURNS jsonb LANGUAGE sql STABLE SET search_path=pg_catalog,hon AS $$
 SELECT jsonb_build_object('id',c.id,'name',left(regexp_replace(c.name,'[[:cntrl:]<>]','','g'),160),'version',c.version,
  'ranks',coalesce((SELECT jsonb_agg(jsonb_build_object('id',k.id,'name',left(regexp_replace(k.name,'[[:cntrl:]<>]','','g'),160),
    'color',CASE WHEN k.display_color ~ '^#[0-9A-Fa-f]{6}$' THEN k.display_color ELSE NULL END,
    'stripes',k.stripe_count,'stripeColor',k.stripe_color,'order',k.progression_order,'version',k.version,
    'classes',CASE WHEN (k.promotion_requirement#>>'{promotionReadinessV1,minAttendanceCreditMilli}') ~ '^[0-9]{1,12}$' THEN least((k.promotion_requirement#>>'{promotionReadinessV1,minAttendanceCreditMilli}')::bigint/1000,2000) ELSE 0 END,
    'days',CASE WHEN (k.promotion_requirement#>>'{promotionReadinessV1,minDaysInCurrentRank}') ~ '^[0-9]{1,5}$' THEN least((k.promotion_requirement#>>'{promotionReadinessV1,minDaysInCurrentRank}')::integer,3650) ELSE 0 END,
    'students',(SELECT count(*) FROM hon.student_curriculum_enrollments e JOIN hon.student_profiles s ON s.id=e.student_profile_id AND s.organization_id=e.organization_id AND s.school_id=e.school_id
      WHERE e.current_rank_id=k.id AND e.organization_id=p_org AND e.school_id=p_school AND e.status='ACTIVE' AND s.status='ACTIVE'),
    'requirements',coalesce((SELECT jsonb_agg(jsonb_build_object('id',r.id,'code',r.requirement_code,'kind',r.requirement_kind,
      'label',left(regexp_replace(coalesce(r.definition->>'label',r.requirement_code),'[[:cntrl:]<>]','','g'),160),
      'description',left(regexp_replace(coalesce(r.definition->>'description',''),'[[:cntrl:]<>]',' ','g'),2000),
      'required',r.is_required,'version',r.version) ORDER BY r.created_at,r.id)
     FROM (SELECT * FROM hon.curriculum_requirements WHERE curriculum_rank_id=k.id AND organization_id=p_org AND school_id=p_school ORDER BY created_at,id LIMIT 100) r),'[]'::jsonb))
   ORDER BY k.progression_order,k.id)
   FROM (SELECT * FROM hon.curriculum_ranks WHERE curriculum_id=c.id AND organization_id=p_org AND school_id=p_school ORDER BY progression_order,id LIMIT 60) k),'[]'::jsonb))
 FROM hon.curricula c WHERE c.id=p_curriculum AND c.organization_id=p_org AND c.school_id=p_school;
$$;

-- S3
CREATE OR REPLACE FUNCTION hon.mutate_rank_setup(p_subject text,p_operation text,p_curriculum uuid,p_target uuid,p_input jsonb,p_key text,p_request uuid,p_correlation uuid)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE org uuid:=hon.current_organization_id(); school uuid:=hon.current_school_id(); actor uuid; fp text; previous hon.curriculum_command_requests%ROWTYPE;
 c hon.curricula%ROWTYPE; k hon.curriculum_ranks%ROWTYPE; n hon.curriculum_ranks%ROWTYPE; allowed text[]; expected integer; color text; v_stripes integer; v_stripe_color text; keep_stripes boolean:=true; keys text[]; program uuid; result jsonb; prior jsonb; top integer; item jsonb; pos integer:=0; classes integer:=0; days integer:=0;
BEGIN
 IF p_operation IS NULL OR p_operation NOT IN('PROGRAM_CREATE','PROGRAM_SETUP','PROGRAM_RENAME','RANK_ADD','RANK_UPDATE','RANK_MOVE','RANK_REMOVE') OR jsonb_typeof(p_input) IS DISTINCT FROM 'object'
  OR (p_curriculum IS NULL)<>(p_operation IN('PROGRAM_CREATE','PROGRAM_SETUP')) OR (p_target IS NULL)<>(p_operation NOT IN('RANK_UPDATE','RANK_MOVE','RANK_REMOVE'))
  OR p_request IS NULL OR p_correlation IS NULL OR p_request::text IS DISTINCT FROM current_setting('app.hon_request_id',true)
  OR p_key IS NULL OR length(p_key) NOT BETWEEN 1 AND 200 OR btrim(p_key)<>p_key OR p_key ~ '[[:cntrl:]]' THEN RAISE EXCEPTION 'VALIDATION_FAILED' USING ERRCODE='22023'; END IF;
 allowed:=CASE p_operation WHEN 'PROGRAM_CREATE' THEN ARRAY['name'] WHEN 'PROGRAM_SETUP' THEN ARRAY['name','ranks'] WHEN 'PROGRAM_RENAME' THEN ARRAY['expectedVersion','name']
  WHEN 'RANK_ADD' THEN ARRAY['classes','color','days','name'] WHEN 'RANK_UPDATE' THEN ARRAY['classes','color','days','expectedVersion','name']
  WHEN 'RANK_REMOVE' THEN ARRAY['expectedVersion'] ELSE ARRAY['direction','expectedVersion'] END;
 -- 0782: a belt's stripes come as a pair, stripes (0 to 4) and stripeColor (#RRGGBB, or null for the automatic color), or
 -- not at all: an older client that leaves them out adds a belt with no stripes and keeps a belt's stripes on update.
 keys:=(SELECT array_agg(x ORDER BY x) FROM jsonb_object_keys(p_input) x WHERE x NOT IN('stripeColor','stripes'));
 IF keys IS DISTINCT FROM allowed OR (p_input ? 'stripes')<>(p_input ? 'stripeColor') OR (p_input ? 'stripes' AND p_operation NOT IN('RANK_ADD','RANK_UPDATE')) THEN RAISE EXCEPTION 'VALIDATION_FAILED' USING ERRCODE='22023'; END IF;
 IF p_input ? 'stripes' THEN
  IF NOT hon.rank_setup_stripes_ok(p_input) THEN RAISE EXCEPTION 'VALIDATION_FAILED' USING ERRCODE='22023'; END IF;
  v_stripes:=(p_input->>'stripes')::integer; v_stripe_color:=upper(p_input->>'stripeColor'); keep_stripes:=false;
 END IF;
 IF p_input ? 'name' AND (jsonb_typeof(p_input->'name') IS DISTINCT FROM 'string' OR NOT hon.curriculum_app_name_ok(p_input->>'name',120)) THEN RAISE EXCEPTION 'VALIDATION_FAILED' USING ERRCODE='22023'; END IF;
 IF p_input ? 'color' THEN
  IF jsonb_typeof(p_input->'color') NOT IN('null','string') OR (jsonb_typeof(p_input->'color')='string' AND p_input->>'color' !~ '^#[0-9A-Fa-f]{6}$') THEN RAISE EXCEPTION 'VALIDATION_FAILED' USING ERRCODE='22023'; END IF;
  color:=upper(p_input->>'color');
 END IF;
 IF p_input ? 'expectedVersion' THEN
  IF jsonb_typeof(p_input->'expectedVersion') IS DISTINCT FROM 'number' OR (p_input->>'expectedVersion') !~ '^[1-9][0-9]{0,8}$' THEN RAISE EXCEPTION 'VALIDATION_FAILED' USING ERRCODE='22023'; END IF;
  expected:=(p_input->>'expectedVersion')::integer;
 END IF;
 IF p_input ? 'classes' THEN
  IF jsonb_typeof(p_input->'classes') IS DISTINCT FROM 'number' OR (p_input->>'classes') !~ '^(0|[1-9][0-9]{0,3})$' OR (p_input->>'classes')::integer>2000
   OR jsonb_typeof(p_input->'days') IS DISTINCT FROM 'number' OR (p_input->>'days') !~ '^(0|[1-9][0-9]{0,3})$' OR (p_input->>'days')::integer>3650 THEN RAISE EXCEPTION 'VALIDATION_FAILED' USING ERRCODE='22023'; END IF;
  classes:=(p_input->>'classes')::integer; days:=(p_input->>'days')::integer;
 END IF;
 IF p_operation='PROGRAM_SETUP' THEN
  -- Quick setup: 1 to 60 belts in order, each a closed object, names unique within the program whatever the letter case.
  IF jsonb_typeof(p_input->'ranks') IS DISTINCT FROM 'array' OR jsonb_array_length(p_input->'ranks') NOT BETWEEN 1 AND 60 THEN RAISE EXCEPTION 'VALIDATION_FAILED' USING ERRCODE='22023'; END IF;
  FOR item IN SELECT x FROM jsonb_array_elements(p_input->'ranks') x LOOP
   IF jsonb_typeof(item) IS DISTINCT FROM 'object' OR (SELECT array_agg(x ORDER BY x) FROM jsonb_object_keys(item) x WHERE x NOT IN('stripeColor','stripes')) IS DISTINCT FROM ARRAY['classes','color','days','name']
    OR (item ? 'stripes')<>(item ? 'stripeColor') OR (item ? 'stripes' AND NOT hon.rank_setup_stripes_ok(item))
    OR jsonb_typeof(item->'name') IS DISTINCT FROM 'string' OR NOT hon.curriculum_app_name_ok(item->>'name',120)
    OR jsonb_typeof(item->'color') NOT IN('null','string') OR (jsonb_typeof(item->'color')='string' AND item->>'color' !~ '^#[0-9A-Fa-f]{6}$')
    OR jsonb_typeof(item->'classes') IS DISTINCT FROM 'number' OR (item->>'classes') !~ '^(0|[1-9][0-9]{0,3})$' OR (item->>'classes')::integer>2000
    OR jsonb_typeof(item->'days') IS DISTINCT FROM 'number' OR (item->>'days') !~ '^(0|[1-9][0-9]{0,3})$' OR (item->>'days')::integer>3650 THEN RAISE EXCEPTION 'VALIDATION_FAILED' USING ERRCODE='22023'; END IF;
  END LOOP;
  IF (SELECT count(DISTINCT lower(x->>'name')) FROM jsonb_array_elements(p_input->'ranks') x)<>jsonb_array_length(p_input->'ranks') THEN RAISE EXCEPTION 'RANK_NAME_TAKEN' USING ERRCODE='23505'; END IF;
 END IF;
 IF p_input ? 'direction' AND (jsonb_typeof(p_input->'direction') IS DISTINCT FROM 'string' OR p_input->>'direction' NOT IN('UP','DOWN')) THEN RAISE EXCEPTION 'VALIDATION_FAILED' USING ERRCODE='22023'; END IF;

 actor:=hon.lock_curriculum_resource_actor(p_subject);
 fp:=encode(sha256(convert_to(jsonb_build_object('scope','rank_setup','operation',p_operation,'curriculumId',p_curriculum,'targetId',p_target,'input',p_input)::text,'UTF8')),'hex');
 SELECT * INTO previous FROM hon.curriculum_command_requests WHERE organization_id=org AND school_id=school AND principal_id=actor AND idempotency_key=p_key;
 IF FOUND THEN
  IF previous.fingerprint<>fp THEN RAISE EXCEPTION 'IDEMPOTENCY_KEY_REUSED' USING ERRCODE='23505'; END IF;
  RETURN jsonb_build_object('record',previous.response,'replayed',true);
 END IF;

 IF p_operation IN('PROGRAM_CREATE','PROGRAM_SETUP') THEN
  -- The school row (locked by the actor lock) serializes creates, so the case-insensitive name check cannot race.
  IF (SELECT count(*) FROM hon.curricula WHERE organization_id=org AND school_id=school AND lifecycle<>'ARCHIVED')>=100 THEN RAISE EXCEPTION 'PROGRAM_LIMIT' USING ERRCODE='22023'; END IF;
  IF EXISTS(SELECT 1 FROM hon.curricula WHERE organization_id=org AND school_id=school AND lower(name)=lower(p_input->>'name')) THEN RAISE EXCEPTION 'PROGRAM_NAME_TAKEN' USING ERRCODE='23505'; END IF;
  PERFORM hon.require_curriculum_actor(p_subject,'curriculum.manage');
  INSERT INTO hon.curricula(organization_id,school_id,name,model_code,lifecycle) VALUES(org,school,p_input->>'name','LINEAR','PUBLISHED') RETURNING * INTO c;
  program:=c.id;
  IF p_operation='PROGRAM_SETUP' THEN
   FOR item IN SELECT x FROM jsonb_array_elements(p_input->'ranks') x LOOP
    pos:=pos+1;
    INSERT INTO hon.curriculum_ranks(organization_id,school_id,curriculum_id,name,display_color,progression_order,promotion_requirement,stripe_count,stripe_color)
     VALUES(org,school,c.id,item->>'name',upper(item->>'color'),pos,hon.rank_setup_rules('{}'::jsonb,(item->>'classes')::integer,(item->>'days')::integer),
      coalesce((item->>'stripes')::integer,0),upper(item->>'stripeColor'));
   END LOOP;
  END IF;
 ELSE
  -- Lock order after the actor: the program, then its belts by id.
  SELECT * INTO c FROM hon.curricula WHERE id=p_curriculum AND organization_id=org AND school_id=school AND lifecycle<>'ARCHIVED' FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'PROGRAM_NOT_FOUND' USING ERRCODE='P0002'; END IF;
  program:=c.id;
  PERFORM 1 FROM hon.curriculum_ranks WHERE curriculum_id=c.id AND organization_id=org AND school_id=school ORDER BY id FOR UPDATE;
  IF p_target IS NOT NULL THEN
   SELECT * INTO k FROM hon.curriculum_ranks WHERE id=p_target AND curriculum_id=c.id AND organization_id=org AND school_id=school;
   IF NOT FOUND THEN RAISE EXCEPTION 'RANK_NOT_FOUND' USING ERRCODE='P0002'; END IF;
   IF k.version<>expected THEN RAISE EXCEPTION 'VERSION_CONFLICT' USING ERRCODE='40001'; END IF;
  END IF;
  PERFORM hon.require_curriculum_actor(p_subject,'curriculum.manage');
  IF p_operation='PROGRAM_RENAME' THEN
   IF c.version<>expected THEN RAISE EXCEPTION 'VERSION_CONFLICT' USING ERRCODE='40001'; END IF;
   IF EXISTS(SELECT 1 FROM hon.curricula WHERE organization_id=org AND school_id=school AND id<>c.id AND lower(name)=lower(p_input->>'name')) THEN RAISE EXCEPTION 'PROGRAM_NAME_TAKEN' USING ERRCODE='23505'; END IF;
   prior:=jsonb_build_object('version',c.version);
   UPDATE hon.curricula SET name=p_input->>'name',version=version+1,updated_at=clock_timestamp() WHERE id=c.id;
  ELSIF p_operation='RANK_ADD' THEN
   IF (SELECT count(*) FROM hon.curriculum_ranks WHERE curriculum_id=c.id)>=60 THEN RAISE EXCEPTION 'RANK_LIMIT' USING ERRCODE='22023'; END IF;
   IF EXISTS(SELECT 1 FROM hon.curriculum_ranks WHERE curriculum_id=c.id AND lower(name)=lower(p_input->>'name')) THEN RAISE EXCEPTION 'RANK_NAME_TAKEN' USING ERRCODE='23505'; END IF;
   INSERT INTO hon.curriculum_ranks(organization_id,school_id,curriculum_id,name,display_color,progression_order,promotion_requirement,stripe_count,stripe_color)
    VALUES(org,school,c.id,p_input->>'name',color,coalesce((SELECT max(progression_order) FROM hon.curriculum_ranks WHERE curriculum_id=c.id),0)+1,hon.rank_setup_rules('{}'::jsonb,classes,days),
     coalesce(v_stripes,0),v_stripe_color) RETURNING * INTO k;
  ELSIF p_operation='RANK_UPDATE' THEN
   IF EXISTS(SELECT 1 FROM hon.curriculum_ranks WHERE curriculum_id=c.id AND id<>k.id AND lower(name)=lower(p_input->>'name')) THEN RAISE EXCEPTION 'RANK_NAME_TAKEN' USING ERRCODE='23505'; END IF;
   prior:=jsonb_build_object('version',k.version);
   UPDATE hon.curriculum_ranks SET name=p_input->>'name',display_color=color,promotion_requirement=hon.rank_setup_rules(promotion_requirement,classes,days),
    stripe_count=CASE WHEN keep_stripes THEN k.stripe_count ELSE v_stripes END,stripe_color=CASE WHEN keep_stripes THEN k.stripe_color ELSE v_stripe_color END,
    version=version+1,updated_at=clock_timestamp() WHERE id=k.id;
  ELSIF p_operation='RANK_REMOVE' THEN
   -- Only a belt nothing depends on can go: nothing it needs (0070 keeps requirement history for good), no student on it
   -- or promoted through it, no test. Every table that points at the belt refuses the delete, reported as RANK_IN_USE.
   prior:=jsonb_build_object('version',k.version,'order',k.progression_order,'name',k.name);
   IF EXISTS(SELECT 1 FROM hon.curriculum_requirements WHERE curriculum_rank_id=k.id) THEN RAISE EXCEPTION 'RANK_IN_USE' USING ERRCODE='55000'; END IF;
   BEGIN
    DELETE FROM hon.curriculum_ranks WHERE id=k.id;
   EXCEPTION WHEN foreign_key_violation OR restrict_violation THEN RAISE EXCEPTION 'RANK_IN_USE' USING ERRCODE='55000';
   END;
   FOR n IN SELECT * FROM hon.curriculum_ranks WHERE curriculum_id=c.id AND progression_order>k.progression_order ORDER BY progression_order LOOP
    UPDATE hon.curriculum_ranks SET progression_order=n.progression_order-1,version=version+1,updated_at=clock_timestamp() WHERE id=n.id;
   END LOOP;
  ELSE -- RANK_MOVE: swap order with the neighbouring belt; the first belt cannot move up nor the last down.
   IF p_input->>'direction'='UP' THEN
    SELECT * INTO n FROM hon.curriculum_ranks WHERE curriculum_id=c.id AND progression_order<k.progression_order ORDER BY progression_order DESC,id LIMIT 1;
   ELSE
    SELECT * INTO n FROM hon.curriculum_ranks WHERE curriculum_id=c.id AND progression_order>k.progression_order ORDER BY progression_order,id LIMIT 1;
   END IF;
   IF NOT FOUND THEN RAISE EXCEPTION 'RANK_AT_END' USING ERRCODE='55000'; END IF;
   prior:=jsonb_build_object('version',k.version,'order',k.progression_order,'neighbourId',n.id,'neighbourOrder',n.progression_order);
   SELECT max(progression_order)+1 INTO top FROM hon.curriculum_ranks WHERE curriculum_id=c.id;
   UPDATE hon.curriculum_ranks SET progression_order=top WHERE id=k.id;
   UPDATE hon.curriculum_ranks SET progression_order=k.progression_order,version=version+1,updated_at=clock_timestamp() WHERE id=n.id;
   UPDATE hon.curriculum_ranks SET progression_order=n.progression_order,version=version+1,updated_at=clock_timestamp() WHERE id=k.id;
  END IF;
 END IF;

 result:=hon.rank_setup_program(program,org,school);
 INSERT INTO hon.audit_events(organization_id,school_id,actor_principal_id,source,action_code,entity_type,entity_id,prior_state,next_state,result,request_id,correlation_id)
  VALUES(org,school,actor,'HUMAN_UI','curriculum.rank_setup.'||lower(p_operation),CASE WHEN p_operation LIKE 'RANK_%' THEN 'CURRICULUM_RANK' ELSE 'CURRICULUM' END,
   CASE WHEN p_operation LIKE 'RANK_%' THEN k.id ELSE program END,prior,
   jsonb_build_object('programId',program,'rankId',k.id,'programVersion',(result->>'version')::integer,'internalOnly',true),'SUCCEEDED',p_request,p_correlation);
 INSERT INTO hon.curriculum_command_requests(organization_id,school_id,principal_id,idempotency_key,fingerprint,response) VALUES(org,school,actor,p_key,fp,result);
 RETURN jsonb_build_object('record',result,'replayed',false);
END $$;

-- S4: the 0749 guard with the two stripe columns added to the compared belt fields.
CREATE OR REPLACE FUNCTION hon.guard_organization_crm_rank() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE v_mode text; v_delivery uuid; v_curriculum uuid;
BEGIN
  IF TG_OP='UPDATE' AND (NEW.name,NEW.display_color,NEW.stripe_count,NEW.stripe_color,NEW.progression_order,hon.organization_crm_rank_rule(NEW.promotion_requirement))
      IS NOT DISTINCT FROM (OLD.name,OLD.display_color,OLD.stripe_count,OLD.stripe_color,OLD.progression_order,hon.organization_crm_rank_rule(OLD.promotion_requirement)) THEN RETURN NEW; END IF;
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

REVOKE ALL ON FUNCTION hon.rank_setup_stripes_ok(jsonb) FROM PUBLIC;
DO $$ DECLARE r text; BEGIN
 FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN('hon_runtime','anon','authenticated','service_role','hon_outbox_worker','hon_communication_worker') LOOP
  EXECUTE format('REVOKE ALL ON FUNCTION hon.rank_setup_stripes_ok(jsonb) FROM %I',r);
 END LOOP;
END $$;
COMMIT;
