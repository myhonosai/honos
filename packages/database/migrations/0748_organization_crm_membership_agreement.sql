BEGIN;

-- 0748 Organization CRM phase 2b-1 (David, 2026-12-05, standing approval to build all of Organization CRM; waiver/agreement default
-- Locked): the group membership agreement. A live group owner writes the 0463 membership agreement (the school's waiver) once and
-- sends it to locations. At a location the group text is published as the school's next agreement version (0463 rules: earlier
-- signatures stay, families show "Needs signing (new version)"); identical text publishes nothing. LOCKED refuses a School CRM
-- publish; STARTING_POINT marks it changed locally. No signing link, message, membership or payment is touched. HON ships no text.
-- Also: item content checks move into one private dispatcher so later kinds replace only the dispatcher.
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname=current_user AND (rolsuper OR rolbypassrls)
    AND rolname NOT IN ('hon_runtime','anon','authenticated','service_role')) THEN RAISE EXCEPTION 'Trusted migration owner required'; END IF;
  IF to_regclass('hon.membership_agreement_versions') IS NULL OR to_regprocedure('hon.take_organization_membership_plan_update(text,uuid,uuid,uuid)') IS NULL THEN
    RAISE EXCEPTION '0748 requires 0463 and 0747'; END IF;
END $$;

ALTER TABLE hon.organization_crm_items DROP CONSTRAINT organization_crm_items_kind_check;
ALTER TABLE hon.organization_crm_items ADD CONSTRAINT organization_crm_items_kind_check CHECK (kind IN ('PROGRAM','MEMBERSHIP_PLAN','MEMBERSHIP_AGREEMENT'));
-- An agreement may hold three texts of up to 50000 characters each, so content versions may be larger than the 0746 cap of 8000
-- bytes (program and plan content stay far below it through their own checks).
ALTER TABLE hon.organization_crm_item_versions DROP CONSTRAINT organization_crm_item_versions_content_check;
ALTER TABLE hon.organization_crm_item_versions ADD CONSTRAINT organization_crm_item_versions_content_check
  CHECK (jsonb_typeof(content)='object' AND octet_length(content::text)<=700000);

-- An agreement delivery points at the newest agreement version the organization put (or found identical) at that location.
ALTER TABLE hon.organization_crm_deliveries ADD COLUMN agreement_version_id uuid;
ALTER TABLE hon.organization_crm_deliveries DROP CONSTRAINT organization_crm_deliveries_one_target;
ALTER TABLE hon.organization_crm_deliveries ADD CONSTRAINT organization_crm_deliveries_one_target
  CHECK (num_nonnulls(program_id, membership_plan_id, agreement_version_id)=1);
ALTER TABLE hon.organization_crm_deliveries ADD CONSTRAINT organization_crm_deliveries_agreement_version_fkey
  FOREIGN KEY (agreement_version_id, organization_id, school_id) REFERENCES hon.membership_agreement_versions(id, organization_id, school_id);
-- A location has one agreement, so at most one live agreement delivery.
CREATE UNIQUE INDEX organization_crm_deliveries_live_agreement ON hon.organization_crm_deliveries(school_id)
  WHERE status='ACTIVE' AND agreement_version_id IS NOT NULL;

-- An agreement version published by Organization CRM carries the group content version. hon_runtime has no privilege on this table
-- and no runtime entry point names the column, so a set value can only come from the SECURITY DEFINER code below.
ALTER TABLE hon.membership_agreement_versions ADD COLUMN organization_item_version integer CHECK (organization_item_version>=1);

CREATE FUNCTION hon.organization_crm_kind_ok(p_kind text) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,hon AS $$ SELECT p_kind IN ('PROGRAM','MEMBERSHIP_PLAN','MEMBERSHIP_AGREEMENT') $$;

-- Live membership.agreement.manage at the session school (School CRM side of the agreement the organization sent).
CREATE FUNCTION hon.organization_crm_agreement_manager(p_subject text) RETURNS uuid
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE actor uuid:=hon.organization_crm_human(p_subject);
BEGIN
  IF NOT EXISTS(SELECT 1 FROM hon.principal_role_grants g JOIN hon.roles r ON r.id=g.role_id AND r.organization_id=g.organization_id
      JOIN hon.role_permissions rp ON rp.role_id=r.id AND rp.organization_id=r.organization_id
      WHERE g.principal_id=actor AND g.organization_id=hon.current_organization_id() AND g.school_id=hon.current_school_id()
        AND g.revoked_at IS NULL AND g.effective_from<=clock_timestamp() AND (g.effective_until IS NULL OR g.effective_until>clock_timestamp())
        AND (r.management_school_id IS NULL OR r.management_school_id=g.school_id) AND rp.permission_code='membership.agreement.manage') THEN
    RAISE EXCEPTION 'ORGANIZATION_CRM_FORBIDDEN' USING ERRCODE='42501'; END IF;
  RETURN actor;
END $$;

-- A MEMBERSHIP_AGREEMENT item's content: {texts:{en:{title,body}, ko?:{..}, es?:{..}}} with the 0463 limits (title 1..200 trimmed,
-- no angle brackets or control characters; body 1..50000 without control characters other than tab and newlines).
CREATE FUNCTION hon.organization_crm_agreement_content(p jsonb) RETURNS jsonb
LANGUAGE plpgsql IMMUTABLE SET search_path=pg_catalog,hon AS $$
DECLARE t jsonb; out jsonb:='{}'::jsonb; l text;
BEGIN
  IF p IS NULL OR jsonb_typeof(p)<>'object' OR ARRAY(SELECT jsonb_object_keys(p))<>ARRAY['texts'] OR jsonb_typeof(p->'texts')<>'object'
    OR NOT (p->'texts') ? 'en' OR EXISTS(SELECT 1 FROM jsonb_object_keys(p->'texts') k WHERE k NOT IN ('en','ko','es')) THEN
    RAISE EXCEPTION 'ORGANIZATION_CRM_INPUT_INVALID' USING ERRCODE='22023'; END IF;
  FOR l IN SELECT k FROM jsonb_object_keys(p->'texts') k ORDER BY k LOOP
    t:=p->'texts'->l;
    IF jsonb_typeof(t)<>'object' OR ARRAY(SELECT jsonb_object_keys(t) ORDER BY 1)<>ARRAY['body','title']
      OR jsonb_typeof(t->'title')<>'string' OR length(t->>'title') NOT BETWEEN 1 AND 200 OR btrim(t->>'title')<>t->>'title' OR t->>'title' ~ '[<>[:cntrl:]]'
      OR jsonb_typeof(t->'body')<>'string' OR length(t->>'body') NOT BETWEEN 1 AND 50000 OR t->>'body' ~ '[\x01-\x08\x0b\x0c\x0e-\x1f\x7f]' THEN
      RAISE EXCEPTION 'ORGANIZATION_CRM_INPUT_INVALID' USING ERRCODE='22023'; END IF;
    out:=out||jsonb_build_object(l,jsonb_build_object('title',t->>'title','body',t->>'body'));
  END LOOP;
  RETURN jsonb_build_object('texts',out);
END $$;

-- Checked content for any kind (private), with the per-kind organization rules.
CREATE FUNCTION hon.organization_crm_checked_content(p_kind text, p_content jsonb, org uuid, p_item uuid, op text) RETURNS jsonb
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
  ELSE RAISE EXCEPTION 'ORGANIZATION_CRM_INPUT_INVALID' USING ERRCODE='22023';
  END IF;
  RETURN c;
END $$;

CREATE FUNCTION hon.organization_crm_content_name(p_kind text, c jsonb) RETURNS text
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,hon AS $$
  SELECT CASE p_kind WHEN 'PROGRAM' THEN c->>'name' WHEN 'MEMBERSHIP_PLAN' THEN c->>'displayName' ELSE c#>>'{texts,en,title}' END
$$;

-- The location's current agreement texts as language:digest pairs, for comparing with group content.
CREATE FUNCTION hon.organization_crm_agreement_digests(p_version uuid) RETURNS text[]
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
  SELECT coalesce(array_agg(t.language||':'||t.digest ORDER BY t.language),ARRAY[]::text[]) FROM hon.membership_agreement_texts t WHERE t.version_id=p_version
$$;
CREATE FUNCTION hon.organization_crm_content_digests(c jsonb) RETURNS text[]
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,hon AS $$
  SELECT coalesce(array_agg(k||':'||encode(sha256(convert_to((c->'texts'->k->>'title')||E'\n\n'||(c->'texts'->k->>'body'),'UTF8')),'hex') ORDER BY k),ARRAY[]::text[])
  FROM jsonb_object_keys(c->'texts') k
$$;

-- Publish content c as the location's next agreement version (private), with its texts in this same transaction (the 0463 texts
-- guard admits a text only in its version's transaction), and set the location's drafts to the same text. Returns the version id,
-- or NULL at the 0463 limit of 999999 versions. Caller holds the 'membership-agreement:<school>' lock.
-- Never call this inside an EXCEPTION block: a subtransaction would give the version another xid than its texts and the 0463
-- texts guard would refuse them. Drafts of languages the group did not send stay as they are (0463 drafts cannot be deleted); the
-- School CRM page shows a LOCKED agreement read-only, so they are never published over it.
CREATE FUNCTION hon.organization_crm_publish_agreement(p_school uuid, c jsonb, p_actor uuid, p_item_version integer, p_request uuid, p_correlation uuid)
RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE org uuid; cur hon.membership_agreement_versions%ROWTYPE; nxt hon.membership_agreement_versions%ROWTYPE; l text; t jsonb;
BEGIN
  SELECT organization_id INTO org FROM hon.schools WHERE id=p_school;
  SELECT * INTO cur FROM hon.membership_agreement_versions WHERE id=hon.membership_agreement_current(org,p_school);
  IF coalesce(cur.number,0)>=999999 THEN RETURN NULL; END IF;
  INSERT INTO hon.membership_agreement_versions(organization_id,school_id,number,published_by_principal_id,organization_item_version)
    VALUES(org,p_school,coalesce(cur.number,0)+1,p_actor,p_item_version) RETURNING * INTO nxt;
  FOR l IN SELECT k FROM jsonb_object_keys(c->'texts') k ORDER BY k LOOP
    t:=c->'texts'->l;
    INSERT INTO hon.membership_agreement_texts(version_id,organization_id,school_id,language,title,body,digest)
      VALUES(nxt.id,org,p_school,l,t->>'title',t->>'body',encode(sha256(convert_to((t->>'title')||E'\n\n'||(t->>'body'),'UTF8')),'hex'));
    INSERT INTO hon.membership_agreement_drafts(organization_id,school_id,language,title,body,updated_by_principal_id)
      VALUES(org,p_school,l,t->>'title',t->>'body',p_actor)
      ON CONFLICT (school_id,language) DO UPDATE SET title=EXCLUDED.title, body=EXCLUDED.body, version=hon.membership_agreement_drafts.version+1,
        updated_by_principal_id=p_actor, updated_at=clock_timestamp()
        WHERE (hon.membership_agreement_drafts.title,hon.membership_agreement_drafts.body) IS DISTINCT FROM (EXCLUDED.title,EXCLUDED.body);
  END LOOP;
  INSERT INTO hon.outbox_events(organization_id,school_id,event_type,schema_version,aggregate_type,aggregate_id,aggregate_version,correlation_id,causation_id,payload)
    VALUES(org,p_school,'membership_agreement.publish',1,'MEMBERSHIP_AGREEMENT_VERSION',nxt.id,nxt.number,p_correlation,p_request,
      jsonb_build_object('versionId',nxt.id,'number',nxt.number,'version',nxt.number,'organizationItemVersion',p_item_version,'internalOnly',true));
  RETURN nxt.id;
END $$;

-- Put a MEMBERSHIP_AGREEMENT item's newest content at one location (private). Results as programs; reasons LOCATION_NOT_ACTIVE,
-- DETACHED, VERSION_LIMIT. Identical text at the location publishes nothing.
CREATE FUNCTION hon.organization_crm_deliver_agreement(p_item uuid, p_school uuid, p_actor uuid, p_request uuid, p_correlation uuid,
  p_force boolean) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE i hon.organization_crm_items%ROWTYPE; d hon.organization_crm_deliveries%ROWTYPE; c jsonb; cur uuid; v uuid; v_result text; same boolean;
BEGIN
  SELECT * INTO i FROM hon.organization_crm_items WHERE id=p_item FOR UPDATE;
  SELECT content INTO c FROM hon.organization_crm_item_versions WHERE item_id=i.id AND version=i.content_version;
  IF NOT EXISTS(SELECT 1 FROM hon.schools s WHERE s.id=p_school AND s.organization_id=i.organization_id AND s.status='ACTIVE') THEN
    RETURN jsonb_build_object('schoolId',p_school,'result','SKIPPED','reason','LOCATION_NOT_ACTIVE'); END IF;
  -- The 0463 publish lock, taken before reading the delivery, so a School CRM publish committed meanwhile is seen as a local change.
  PERFORM pg_advisory_xact_lock(hashtextextended('membership-agreement:'||p_school::text,0));
  cur:=hon.membership_agreement_current(i.organization_id,p_school);
  same:=cur IS NOT NULL AND hon.organization_crm_agreement_digests(cur)=hon.organization_crm_content_digests(c);
  SELECT * INTO d FROM hon.organization_crm_deliveries WHERE item_id=i.id AND school_id=p_school;
  IF FOUND THEN
    IF d.status<>'ACTIVE' THEN RETURN jsonb_build_object('schoolId',p_school,'result','SKIPPED','reason','DETACHED'); END IF;
    IF d.delivered_version=i.content_version AND NOT d.local_changed THEN
      RETURN jsonb_build_object('schoolId',p_school,'result','CURRENT','agreementVersionId',d.agreement_version_id); END IF;
    IF i.mode='STARTING_POINT' AND d.local_changed AND NOT p_force THEN
      RETURN jsonb_build_object('schoolId',p_school,'result','NEWER_VERSION_WAITING','agreementVersionId',d.agreement_version_id); END IF;
    v:=CASE WHEN same THEN cur ELSE hon.organization_crm_publish_agreement(p_school,c,p_actor,i.content_version,p_request,p_correlation) END;
    IF v IS NULL THEN RETURN jsonb_build_object('schoolId',p_school,'result','SKIPPED','reason','VERSION_LIMIT'); END IF;
    UPDATE hon.organization_crm_deliveries SET agreement_version_id=v, delivered_version=i.content_version, local_changed=false, updated_at=now() WHERE id=d.id;
    v_result:='UPDATED';
  ELSE
    IF EXISTS(SELECT 1 FROM hon.organization_crm_deliveries x WHERE x.school_id=p_school AND x.status='ACTIVE' AND x.agreement_version_id IS NOT NULL) THEN
      RETURN jsonb_build_object('schoolId',p_school,'result','SKIPPED','reason','AGREEMENT_BELONGS_TO_ANOTHER_ITEM'); END IF;
    IF cur IS NOT NULL AND (same OR i.mode='STARTING_POINT') THEN
      -- The location keeps its own agreement as the starting point (marked changed locally when its text differs).
      v:=cur; v_result:='LINKED';
    ELSE
      v:=hon.organization_crm_publish_agreement(p_school,c,p_actor,i.content_version,p_request,p_correlation);
      IF v IS NULL THEN RETURN jsonb_build_object('schoolId',p_school,'result','SKIPPED','reason','VERSION_LIMIT'); END IF;
      v_result:=CASE WHEN cur IS NULL THEN 'CREATED' ELSE 'LINKED' END;
    END IF;
    INSERT INTO hon.organization_crm_deliveries(item_id,organization_id,school_id,agreement_version_id,delivered_version,local_changed)
      VALUES(i.id,i.organization_id,p_school,v,i.content_version,coalesce(v=cur AND NOT same,false));
  END IF;
  INSERT INTO hon.audit_events(organization_id,school_id,actor_principal_id,source,action_code,entity_type,entity_id,prior_state,next_state,result,request_id,correlation_id,occurred_at)
    VALUES(i.organization_id,p_school,p_actor,'HUMAN_UI','organization.membership_agreement.deliver','MEMBERSHIP_AGREEMENT_VERSION',v,NULL,
      jsonb_build_object('itemId',i.id,'mode',i.mode,'version',i.content_version,'result',v_result,'published',v IS DISTINCT FROM cur),'SUCCEEDED',p_request,p_correlation,now());
  RETURN jsonb_build_object('schoolId',p_school,'result',v_result,'agreementVersionId',v);
END $$;

-- Deliver any item kind (private).
CREATE OR REPLACE FUNCTION hon.organization_crm_deliver(p_item uuid, p_school uuid, p_actor uuid, p_request uuid, p_correlation uuid, p_force boolean) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE k text:=(SELECT kind FROM hon.organization_crm_items WHERE id=p_item);
BEGIN
  IF k='MEMBERSHIP_PLAN' THEN RETURN hon.organization_crm_deliver_membership_plan(p_item,p_school,p_actor,p_request,p_correlation,p_force); END IF;
  IF k='MEMBERSHIP_AGREEMENT' THEN RETURN hon.organization_crm_deliver_agreement(p_item,p_school,p_actor,p_request,p_correlation,p_force); END IF;
  RETURN hon.organization_crm_deliver_program(p_item,p_school,p_actor,p_request,p_correlation,p_force);
END $$;

-- One item as Organization CRM shows it (private); deliveries name their program, membership plan or agreement version.
CREATE OR REPLACE FUNCTION hon.organization_crm_item_json(p_item uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
  SELECT jsonb_build_object('itemId',i.id,'kind',i.kind,'mode',i.mode,'status',i.status,'name',i.name,
    'contentVersion',i.content_version,'revision',i.revision,'sendToNewLocations',i.send_to_new_locations,
    'content',(SELECT v.content FROM hon.organization_crm_item_versions v WHERE v.item_id=i.id AND v.version=i.content_version),
    'deliveries',coalesce((SELECT jsonb_agg(jsonb_build_object('schoolId',d.school_id,'programId',d.program_id,'membershipPlanId',d.membership_plan_id,
        'agreementVersionId',d.agreement_version_id,'deliveredVersion',d.delivered_version,'localChanged',d.local_changed,'status',d.status,
        'state',CASE WHEN d.status<>'ACTIVE' THEN 'DETACHED' WHEN d.local_changed THEN 'CHANGED_LOCALLY'
          WHEN d.delivered_version<i.content_version THEN 'NEWER_VERSION_WAITING' ELSE 'CURRENT' END) ORDER BY d.school_id)
      FROM hon.organization_crm_deliveries d WHERE d.item_id=i.id),'[]'::jsonb))
  FROM hon.organization_crm_items i WHERE i.id=p_item
$$;

-- Organization CRM commands (0746 shape). Content checks are in organization_crm_checked_content.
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
    IF jsonb_typeof(p_input->'kind')<>'string' OR NOT hon.organization_crm_kind_ok(v_kind)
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
  IF op IN ('CREATE','UPDATE') THEN c:=hon.organization_crm_checked_content(v_kind,p_input->'content',org,i.id,op); END IF;
  IF op='CREATE' THEN
    INSERT INTO hon.organization_crm_items(organization_id,kind,mode,send_to_new_locations,name,created_by_principal_id)
      VALUES(org,v_kind,p_input->>'mode',(p_input->>'sendToNewLocations')::boolean,hon.organization_crm_content_name(v_kind,c),actor) RETURNING * INTO i;
    INSERT INTO hon.organization_crm_item_versions(item_id,organization_id,version,content,created_by_principal_id) VALUES(i.id,org,1,c,actor);
  ELSIF op='UPDATE' THEN
    IF c=(SELECT v.content FROM hon.organization_crm_item_versions v WHERE v.item_id=i.id AND v.version=i.content_version) THEN
      RAISE EXCEPTION 'ORGANIZATION_CRM_NO_CHANGE' USING ERRCODE='22023'; END IF;
    INSERT INTO hon.organization_crm_item_versions(item_id,organization_id,version,content,created_by_principal_id) VALUES(i.id,org,i.content_version+1,c,actor);
    UPDATE hon.organization_crm_items SET content_version=content_version+1, revision=revision+1, name=hon.organization_crm_content_name(v_kind,c), updated_at=now()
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

-- School CRM: the agreement at the session school, when it came from the organization.
CREATE FUNCTION hon.read_school_organization_agreement(p_subject text) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
BEGIN
  PERFORM hon.organization_crm_human(p_subject);
  RETURN jsonb_build_object('agreement',(SELECT jsonb_build_object('itemId',i.id,'mode',i.mode,'agreementVersionId',d.agreement_version_id,
      'deliveredVersion',d.delivered_version,'latestVersion',i.content_version,'localChanged',d.local_changed,
      'newerVersion',i.mode='STARTING_POINT' AND (d.delivered_version<i.content_version))
    FROM hon.organization_crm_deliveries d JOIN hon.organization_crm_items i ON i.id=d.item_id
    WHERE d.organization_id=hon.current_organization_id() AND d.school_id=hon.current_school_id() AND d.status='ACTIVE'
      AND d.agreement_version_id IS NOT NULL));
END $$;

-- School CRM: publish the organization's newest STARTING_POINT agreement here (a new agreement version; signatures of earlier
-- versions stay, as with any 0463 publish).
CREATE FUNCTION hon.take_organization_agreement_update(p_subject text, p_item uuid, p_request uuid, p_correlation uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE actor uuid; d hon.organization_crm_deliveries%ROWTYPE; i hon.organization_crm_items%ROWTYPE; r jsonb;
BEGIN
  IF p_item IS NULL OR p_request IS NULL OR p_correlation IS NULL THEN RAISE EXCEPTION 'ORGANIZATION_CRM_INPUT_INVALID' USING ERRCODE='22023'; END IF;
  actor:=hon.organization_crm_agreement_manager(p_subject);
  SELECT * INTO d FROM hon.organization_crm_deliveries x WHERE x.item_id=p_item AND x.status='ACTIVE' AND x.agreement_version_id IS NOT NULL
    AND x.organization_id=hon.current_organization_id() AND x.school_id=hon.current_school_id();
  IF NOT FOUND THEN RAISE EXCEPTION 'ORGANIZATION_CRM_ITEM_NOT_FOUND' USING ERRCODE='P0002'; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('organization_crm:'||d.organization_id::text,0));
  SELECT * INTO i FROM hon.organization_crm_items WHERE id=d.item_id;
  IF i.mode<>'STARTING_POINT' OR i.status<>'ACTIVE' THEN RAISE EXCEPTION 'ORGANIZATION_CRM_ITEM_NOT_FOUND' USING ERRCODE='P0002'; END IF;
  r:=hon.organization_crm_deliver_agreement(i.id,d.school_id,actor,p_request,p_correlation,true);
  IF r->>'result'='SKIPPED' THEN RAISE EXCEPTION 'ORGANIZATION_CRM_AGREEMENT_UNAVAILABLE' USING ERRCODE='22023'; END IF;
  RETURN r;
END $$;

-- Agreement versions the organization did not publish: refused where a LOCKED agreement was delivered; for a STARTING_POINT one
-- they mark it changed locally.
CREATE FUNCTION hon.guard_organization_crm_agreement() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE v_mode text; v_delivery uuid;
BEGIN
  IF NEW.organization_item_version IS NOT NULL THEN RETURN NEW; END IF;
  SELECT i.mode, d.id INTO v_mode, v_delivery FROM hon.organization_crm_deliveries d JOIN hon.organization_crm_items i ON i.id=d.item_id
    WHERE d.school_id=NEW.school_id AND d.status='ACTIVE' AND d.agreement_version_id IS NOT NULL;
  IF v_delivery IS NULL THEN RETURN NEW; END IF;
  IF v_mode='LOCKED' THEN RAISE EXCEPTION 'ORGANIZATION_LOCKED' USING ERRCODE='42501'; END IF;
  UPDATE hon.organization_crm_deliveries SET local_changed=true, updated_at=now() WHERE id=v_delivery AND NOT local_changed;
  RETURN NEW;
END $$;
CREATE TRIGGER organization_crm_agreement BEFORE INSERT ON hon.membership_agreement_versions FOR EACH ROW
  EXECUTE FUNCTION hon.guard_organization_crm_agreement();

-- A new location gets every active item marked "send to new locations": programs, then plans (they name their program), then the rest.
-- Deliveries run without EXCEPTION blocks around them (see organization_crm_publish_agreement).
CREATE OR REPLACE FUNCTION hon.organization_crm_new_location() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE i record; req uuid:=gen_random_uuid();
BEGIN
  IF NEW.status<>'ACTIVE' THEN RETURN NULL; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('organization_crm:'||NEW.organization_id::text,0));
  FOR i IN SELECT x.id, x.created_by_principal_id FROM hon.organization_crm_items x
      WHERE x.organization_id=NEW.organization_id AND x.status='ACTIVE' AND x.send_to_new_locations
      ORDER BY CASE x.kind WHEN 'PROGRAM' THEN 0 WHEN 'MEMBERSHIP_PLAN' THEN 1 ELSE 2 END, x.created_at, x.id LOOP
    PERFORM hon.organization_crm_deliver(i.id,NEW.id,i.created_by_principal_id,req,req,false);
  END LOOP;
  RETURN NULL;
END $$;

REVOKE ALL ON FUNCTION hon.organization_crm_kind_ok(text), hon.organization_crm_agreement_manager(text), hon.organization_crm_agreement_content(jsonb),
  hon.organization_crm_checked_content(text,jsonb,uuid,uuid,text), hon.organization_crm_content_name(text,jsonb),
  hon.organization_crm_agreement_digests(uuid), hon.organization_crm_content_digests(jsonb),
  hon.organization_crm_publish_agreement(uuid,jsonb,uuid,integer,uuid,uuid),
  hon.organization_crm_deliver_agreement(uuid,uuid,uuid,uuid,uuid,boolean), hon.organization_crm_deliver(uuid,uuid,uuid,uuid,uuid,boolean),
  hon.organization_crm_item_json(uuid), hon.manage_organization_crm_item(text,jsonb,uuid,uuid,uuid),
  hon.read_school_organization_agreement(text), hon.take_organization_agreement_update(text,uuid,uuid,uuid),
  hon.guard_organization_crm_agreement(), hon.organization_crm_new_location() FROM PUBLIC;
DO $$ BEGIN
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='hon_runtime') THEN
    GRANT EXECUTE ON FUNCTION hon.manage_organization_crm_item(text,jsonb,uuid,uuid,uuid), hon.read_school_organization_agreement(text),
      hon.take_organization_agreement_update(text,uuid,uuid,uuid) TO hon_runtime;
  END IF;
END $$;

COMMIT;
