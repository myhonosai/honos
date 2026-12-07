BEGIN;

-- 0753 Organization CRM phase 4b (David, 2026-12-05, standing approval to build all of Organization CRM; posts, ads and creatives
-- Starting point; group social posts: "the group picks per post: publish now everywhere, or a draft each location approves"):
-- group social posts on each location's own connected Facebook Pages and Google Business Profiles (0348/0455), with an optional
-- suggested boost each location may take on its own Boost form (HON never creates, turns on or pays for a location's ad; 0445),
-- and group designs copied into each location's design library (0617), Locked or Starting point. Same engine as 0746.
-- Spec /mnt/project-files/multi-location-demo/ORG_CRM_0753_SPEC.md.
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname=current_user AND (rolsuper OR rolbypassrls)
    AND rolname NOT IN ('hon_runtime','anon','authenticated','service_role')) THEN RAISE EXCEPTION 'Trusted migration owner required'; END IF;
  IF to_regprocedure('hon.read_school_organization_marketing(text)') IS NULL OR to_regclass('hon.school_social_post_targets') IS NULL
    OR to_regprocedure('hon.require_creative_design_actor(text,text)') IS NULL OR to_regprocedure('hon.creative_design_document_ok(jsonb,text)') IS NULL THEN
    RAISE EXCEPTION '0753 requires 0348, 0455, 0617 and 0752'; END IF;
END $$;

-- Rows the organization writes move this counter; runtime has no table privilege, so only Organization CRM code moves it.
ALTER TABLE hon.school_creative_designs ADD COLUMN organization_sync_seq bigint NOT NULL DEFAULT 0;

ALTER TABLE hon.organization_crm_items DROP CONSTRAINT organization_crm_items_kind_check;
ALTER TABLE hon.organization_crm_items ADD CONSTRAINT organization_crm_items_kind_check
  CHECK (kind IN ('PROGRAM','MEMBERSHIP_PLAN','MEMBERSHIP_AGREEMENT','RANK_CHART','SOP','BRAND_KIT','MESSAGE_TEMPLATE','ANNOUNCEMENT',
    'SOCIAL_POST','CREATIVE_DESIGN'));
ALTER TABLE hon.organization_crm_deliveries ADD COLUMN social_post_id uuid, ADD COLUMN creative_design_id uuid;
ALTER TABLE hon.organization_crm_deliveries DROP CONSTRAINT organization_crm_deliveries_one_target;
ALTER TABLE hon.organization_crm_deliveries ADD CONSTRAINT organization_crm_deliveries_one_target
  CHECK (num_nonnulls(program_id, membership_plan_id, agreement_version_id, curriculum_id, sop_id, branding_school_id, message_template_id,
    announcement_id, social_post_id, creative_design_id)=1);
ALTER TABLE hon.organization_crm_deliveries ADD CONSTRAINT organization_crm_deliveries_social_post_fkey
  FOREIGN KEY (social_post_id, organization_id, school_id) REFERENCES hon.school_social_posts(id, organization_id, school_id);
ALTER TABLE hon.organization_crm_deliveries ADD CONSTRAINT organization_crm_deliveries_design_fkey
  FOREIGN KEY (creative_design_id) REFERENCES hon.school_creative_designs(id);
CREATE UNIQUE INDEX organization_crm_deliveries_social_post ON hon.organization_crm_deliveries(social_post_id) WHERE social_post_id IS NOT NULL;
CREATE UNIQUE INDEX organization_crm_deliveries_live_design ON hon.organization_crm_deliveries(creative_design_id)
  WHERE status='ACTIVE' AND creative_design_id IS NOT NULL;

-- 0752's rules, plus: a social post is always STARTING_POINT (the location owns its post) and is never sent to locations added later.
CREATE OR REPLACE FUNCTION hon.guard_organization_crm_marketing_mode() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,hon AS $$
BEGIN
  IF NEW.kind IN ('BRAND_KIT','ANNOUNCEMENT') AND NEW.mode<>'LOCKED' THEN RAISE EXCEPTION 'ORGANIZATION_CRM_INPUT_INVALID' USING ERRCODE='22023'; END IF;
  IF NEW.kind='SOCIAL_POST' AND NEW.mode<>'STARTING_POINT' THEN RAISE EXCEPTION 'ORGANIZATION_CRM_INPUT_INVALID' USING ERRCODE='22023'; END IF;
  IF NEW.kind IN ('ANNOUNCEMENT','SOCIAL_POST') AND NEW.send_to_new_locations THEN RAISE EXCEPTION 'ORGANIZATION_CRM_INPUT_INVALID' USING ERRCODE='22023'; END IF;
  RETURN NEW;
END $$;

CREATE OR REPLACE FUNCTION hon.organization_crm_kind_ok(p_kind text) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,hon AS $$
  SELECT p_kind IN ('PROGRAM','MEMBERSHIP_PLAN','MEMBERSHIP_AGREEMENT','RANK_CHART','SOP','BRAND_KIT','MESSAGE_TEMPLATE','ANNOUNCEMENT',
    'SOCIAL_POST','CREATIVE_DESIGN')
$$;

-- A social post: exactly text (the 0348 rules), linkUrl (the 0348 https rule, or null), publish NOW | LOCATION_APPROVES and
-- suggestedBoost (null, or exactly budgetCents 100..1,000,000 and days 1..31).
CREATE FUNCTION hon.organization_crm_social_post_content(p jsonb) RETURNS jsonb
LANGUAGE plpgsql IMMUTABLE SET search_path=pg_catalog,hon AS $$
BEGIN
  IF jsonb_typeof(p) IS DISTINCT FROM 'object'
    OR (SELECT array_agg(k ORDER BY k) FROM jsonb_object_keys(p) k) IS DISTINCT FROM ARRAY['linkUrl','publish','suggestedBoost','text']
    OR jsonb_typeof(p->'text') IS DISTINCT FROM 'string' OR length(p->>'text') NOT BETWEEN 1 AND 2200 OR btrim(p->>'text')=''
    OR (p->>'text') ~ E'[\\x01-\\x08\\x0b\\x0c\\x0e-\\x1f\\x7f]'
    OR jsonb_typeof(p->'linkUrl') NOT IN ('string','null')
    OR (jsonb_typeof(p->'linkUrl')='string' AND (length(p->>'linkUrl')>2000
      OR (p->>'linkUrl') !~ '^https://[A-Za-z0-9]([A-Za-z0-9-]*[A-Za-z0-9])?(\.[A-Za-z0-9]([A-Za-z0-9-]*[A-Za-z0-9])?)+(/[!-~]*)?$'))
    OR jsonb_typeof(p->'publish') IS DISTINCT FROM 'string' OR p->>'publish' NOT IN ('NOW','LOCATION_APPROVES')
    OR jsonb_typeof(p->'suggestedBoost') NOT IN ('object','null')
    OR (jsonb_typeof(p->'suggestedBoost')='object' AND (
      (SELECT array_agg(k ORDER BY k) FROM jsonb_object_keys(p->'suggestedBoost') k) IS DISTINCT FROM ARRAY['budgetCents','days']
      OR jsonb_typeof(p#>'{suggestedBoost,budgetCents}') IS DISTINCT FROM 'number' OR (p#>>'{suggestedBoost,budgetCents}') !~ '^[1-9][0-9]{2,6}$'
      OR (p#>>'{suggestedBoost,budgetCents}')::integer NOT BETWEEN 100 AND 1000000
      OR jsonb_typeof(p#>'{suggestedBoost,days}') IS DISTINCT FROM 'number' OR (p#>>'{suggestedBoost,days}') !~ '^[1-9][0-9]?$'
      OR (p#>>'{suggestedBoost,days}')::integer NOT BETWEEN 1 AND 31)) THEN
    RAISE EXCEPTION 'ORGANIZATION_CRM_INPUT_INVALID' USING ERRCODE='22023'; END IF;
  RETURN jsonb_build_object('text',p->'text','linkUrl',p->'linkUrl','publish',p->'publish','suggestedBoost',p->'suggestedBoost');
END $$;

-- A design snapshot: the source design (an ACTIVE design at one of the organization's locations) as it is now, with the photos it
-- places. Input: exactly sourceSchoolId, sourceDesignId.
CREATE FUNCTION hon.organization_crm_design_content(p jsonb, org uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE d hon.school_creative_designs%ROWTYPE; c jsonb;
BEGIN
  IF jsonb_typeof(p) IS DISTINCT FROM 'object'
    OR (SELECT array_agg(k ORDER BY k) FROM jsonb_object_keys(p) k) IS DISTINCT FROM ARRAY['sourceDesignId','sourceSchoolId']
    OR jsonb_typeof(p->'sourceSchoolId') IS DISTINCT FROM 'string' OR (p->>'sourceSchoolId') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
    OR jsonb_typeof(p->'sourceDesignId') IS DISTINCT FROM 'string' OR (p->>'sourceDesignId') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
    RAISE EXCEPTION 'ORGANIZATION_CRM_INPUT_INVALID' USING ERRCODE='22023'; END IF;
  SELECT x.* INTO d FROM hon.school_creative_designs x JOIN hon.schools s ON s.id=x.school_id AND s.organization_id=x.organization_id
    WHERE x.id=(p->>'sourceDesignId')::uuid AND x.school_id=(p->>'sourceSchoolId')::uuid AND x.organization_id=org AND x.status='ACTIVE';
  IF NOT FOUND THEN RAISE EXCEPTION 'ORGANIZATION_CRM_INPUT_INVALID' USING ERRCODE='22023'; END IF;
  c:=jsonb_build_object('sourceSchoolId',d.school_id,'sourceDesignId',d.id,'name',d.name,'sizeCode',d.size_code,'document',d.document,
    'photoIds',coalesce((SELECT jsonb_agg(DISTINCT e->>'imageId') FROM jsonb_array_elements(d.document->'pages') pg, jsonb_array_elements(pg->'elements') e
      WHERE e->>'kind'='image'),'[]'::jsonb));
  IF octet_length(c::text)>650000 THEN RAISE EXCEPTION 'ORGANIZATION_CRM_INPUT_INVALID' USING ERRCODE='22023'; END IF;
  RETURN c;
END $$;

-- The document with each placed photo id replaced by the location's copy (p_map: {sourcePhotoId: locationPhotoId}); order kept.
CREATE FUNCTION hon.organization_crm_design_remap(p_doc jsonb, p_map jsonb) RETURNS jsonb
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,hon AS $$
  SELECT jsonb_set(p_doc,'{pages}',coalesce((SELECT jsonb_agg(
      jsonb_set(pg,'{elements}',coalesce((SELECT jsonb_agg(CASE WHEN e->>'kind'='image' AND p_map ? (e->>'imageId')
          THEN jsonb_set(e,'{imageId}',p_map->(e->>'imageId')) ELSE e END ORDER BY en) FROM jsonb_array_elements(pg->'elements') WITH ORDINALITY x(e,en)),'[]'::jsonb))
      ORDER BY pn) FROM jsonb_array_elements(p_doc->'pages') WITH ORDINALITY y(pg,pn)),'[]'::jsonb))
$$;

-- Publish or draft a group post at one location (private), on the location's own CONNECTED, publish-enabled Facebook Pages and
-- Google Business Profiles (oldest first, at most 4; a Google Business Profile only for text up to 1,500 characters). NOW: approved
-- by the group owner for now, exactly like 0348 approve (the publish worker sends it only where HON_ZERNIO_PUBLISH_APPROVED is on).
-- LOCATION_APPROVES: a draft the location edits, approves or cancels as usual. Sent once; never changed afterwards. Skips:
-- LOCATION_NOT_ACTIVE, DETACHED, NO_SOCIAL_ACCOUNT.
CREATE FUNCTION hon.organization_crm_deliver_social_post(p_item uuid, p_school uuid, p_actor uuid, p_request uuid, p_correlation uuid,
  p_force boolean) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE i hon.organization_crm_items%ROWTYPE; d hon.organization_crm_deliveries%ROWTYPE; c jsonb; ids uuid[]; p hon.school_social_posts%ROWTYPE;
  at timestamptz:=clock_timestamp(); v_now boolean;
BEGIN
  SELECT * INTO i FROM hon.organization_crm_items WHERE id=p_item FOR UPDATE;
  SELECT content INTO c FROM hon.organization_crm_item_versions WHERE item_id=i.id AND version=i.content_version;
  IF NOT EXISTS(SELECT 1 FROM hon.schools s WHERE s.id=p_school AND s.organization_id=i.organization_id AND s.status='ACTIVE') THEN
    RETURN jsonb_build_object('schoolId',p_school,'result','SKIPPED','reason','LOCATION_NOT_ACTIVE'); END IF;
  SELECT * INTO d FROM hon.organization_crm_deliveries WHERE item_id=i.id AND school_id=p_school FOR UPDATE;
  IF FOUND THEN
    IF d.status<>'ACTIVE' THEN RETURN jsonb_build_object('schoolId',p_school,'result','SKIPPED','reason','DETACHED'); END IF;
    RETURN jsonb_build_object('schoolId',p_school,'result','CURRENT','socialPostId',d.social_post_id);
  END IF;
  v_now:=c->>'publish'='NOW';
  ids:=ARRAY(SELECT a.id FROM hon.school_social_accounts a WHERE a.organization_id=i.organization_id AND a.school_id=p_school
      AND a.status='CONNECTED' AND a.publish_enabled AND (a.platform='FACEBOOK' OR (a.platform='GOOGLE_BUSINESS' AND length(c->>'text')<=1500))
    ORDER BY a.connected_at, a.id LIMIT 4 FOR SHARE);
  IF cardinality(ids)=0 THEN RETURN jsonb_build_object('schoolId',p_school,'result','SKIPPED','reason','NO_SOCIAL_ACCOUNT'); END IF;
  INSERT INTO hon.school_social_posts(organization_id,school_id,body,link_url,account_ids,status,publish_at,drafted_by_principal_id,
      approved_by_principal_id,approved_at)
    VALUES(i.organization_id,p_school,c->>'text',c->>'linkUrl',ids,CASE WHEN v_now THEN 'APPROVED' ELSE 'DRAFT' END,
      CASE WHEN v_now THEN at END,p_actor,CASE WHEN v_now THEN p_actor END,CASE WHEN v_now THEN at END) RETURNING * INTO p;
  IF v_now THEN
    INSERT INTO hon.school_social_post_targets(post_id,organization_id,school_id,account_id,status,due_at)
      SELECT p.id,p.organization_id,p.school_id,x,'PENDING',at FROM unnest(ids) x;
  END IF;
  PERFORM hon.school_social_evidence(i.organization_id,p_school,p_actor,
    CASE WHEN v_now THEN 'marketing.social.post.approved' ELSE 'marketing.social.post.drafted' END,'SCHOOL_SOCIAL_POST',p.id,p.version,
    jsonb_build_object('accounts',cardinality(ids),'hasLink',p.link_url IS NOT NULL,'organizationItemId',i.id),p_request,p_correlation);
  INSERT INTO hon.organization_crm_deliveries(item_id,organization_id,school_id,social_post_id,delivered_version)
    VALUES(i.id,i.organization_id,p_school,p.id,i.content_version);
  RETURN jsonb_build_object('schoolId',p_school,'result','CREATED','socialPostId',p.id);
END $$;

-- Copy a design item's newest version into one location's design library (private): its placed photos become photos of that
-- location (an identical photo already there is reused) and the document points at them. LOCKED overwrites; STARTING_POINT leaves a
-- location's own changes (NEWER_VERSION_WAITING) unless p_force (Take update). Skips: LOCATION_NOT_ACTIVE, DETACHED, DESIGN_NAME_EXISTS,
-- DESIGN_LIMIT (the 0617 caps: 200 active, 1,000 in all), PHOTO_LIMIT (300 photos, 150,000,000 bytes), DESIGN_ARCHIVED (a
-- Starting point design the location archived stays archived until it restores it).
CREATE FUNCTION hon.organization_crm_deliver_design(p_item uuid, p_school uuid, p_actor uuid, p_request uuid, p_correlation uuid,
  p_force boolean) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE i hon.organization_crm_items%ROWTYPE; d hon.organization_crm_deliveries%ROWTYPE; c jsonb; x hon.school_creative_designs%ROWTYPE;
  src hon.school_creative_design_photos%ROWTYPE; v_map jsonb:='{}'::jsonb; v_photo uuid; v_doc jsonb; v_result text; v_found boolean;
  v_new_photos integer; v_new_bytes bigint;
BEGIN
  SELECT * INTO i FROM hon.organization_crm_items WHERE id=p_item FOR UPDATE;
  SELECT content INTO c FROM hon.organization_crm_item_versions WHERE item_id=i.id AND version=i.content_version;
  IF NOT EXISTS(SELECT 1 FROM hon.schools s WHERE s.id=p_school AND s.organization_id=i.organization_id AND s.status='ACTIVE') THEN
    RETURN jsonb_build_object('schoolId',p_school,'result','SKIPPED','reason','LOCATION_NOT_ACTIVE'); END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('hon.school_creative_designs:'||p_school::text,0));
  SELECT * INTO d FROM hon.organization_crm_deliveries WHERE item_id=i.id AND school_id=p_school FOR UPDATE;
  v_found:=FOUND;
  IF v_found THEN
    IF d.status<>'ACTIVE' THEN RETURN jsonb_build_object('schoolId',p_school,'result','SKIPPED','reason','DETACHED'); END IF;
    SELECT * INTO x FROM hon.school_creative_designs WHERE id=d.creative_design_id FOR UPDATE;
    IF d.delivered_version=i.content_version AND NOT d.local_changed THEN
      RETURN jsonb_build_object('schoolId',p_school,'result','CURRENT','creativeDesignId',x.id); END IF;
    IF i.mode='STARTING_POINT' AND d.local_changed AND NOT p_force THEN
      RETURN jsonb_build_object('schoolId',p_school,'result','NEWER_VERSION_WAITING','creativeDesignId',x.id); END IF;
    IF x.status<>'ACTIVE' THEN RETURN jsonb_build_object('schoolId',p_school,'result','SKIPPED','reason','DESIGN_ARCHIVED'); END IF;
  END IF;
  IF EXISTS(SELECT 1 FROM hon.school_creative_designs y WHERE y.organization_id=i.organization_id AND y.school_id=p_school AND y.status='ACTIVE'
      AND lower(y.name)=lower(c->>'name') AND y.id IS DISTINCT FROM x.id) THEN
    RETURN jsonb_build_object('schoolId',p_school,'result','SKIPPED','reason','DESIGN_NAME_EXISTS'); END IF;
  IF NOT v_found AND ((SELECT count(*) FROM hon.school_creative_designs y WHERE y.organization_id=i.organization_id AND y.school_id=p_school AND y.status='ACTIVE')>=200
      OR (SELECT count(*) FROM hon.school_creative_designs y WHERE y.organization_id=i.organization_id AND y.school_id=p_school)>=1000) THEN
    RETURN jsonb_build_object('schoolId',p_school,'result','SKIPPED','reason','DESIGN_LIMIT'); END IF;
  -- Photos: reuse an identical photo of the location, else room for the new ones under the 0617 caps.
  SELECT count(*), coalesce(sum(octet_length(f.content)),0) INTO v_new_photos, v_new_bytes FROM hon.school_creative_design_photos f
    WHERE f.id IN (SELECT (e#>>'{}')::uuid FROM jsonb_array_elements(c->'photoIds') e) AND f.organization_id=i.organization_id
      AND NOT EXISTS(SELECT 1 FROM hon.school_creative_design_photos g WHERE g.organization_id=i.organization_id AND g.school_id=p_school
        AND g.checksum=f.checksum AND g.media_type=f.media_type);
  IF v_new_photos>0 AND ((SELECT count(*) FROM hon.school_creative_design_photos g WHERE g.organization_id=i.organization_id AND g.school_id=p_school)+v_new_photos>300
      OR (SELECT coalesce(sum(octet_length(g.content)),0) FROM hon.school_creative_design_photos g WHERE g.organization_id=i.organization_id
        AND g.school_id=p_school)+v_new_bytes>150000000) THEN
    RETURN jsonb_build_object('schoolId',p_school,'result','SKIPPED','reason','PHOTO_LIMIT'); END IF;
  FOR src IN SELECT f.* FROM hon.school_creative_design_photos f WHERE f.id IN (SELECT (e#>>'{}')::uuid FROM jsonb_array_elements(c->'photoIds') e)
      AND f.organization_id=i.organization_id ORDER BY f.id LOOP
    SELECT g.id INTO v_photo FROM hon.school_creative_design_photos g WHERE g.organization_id=i.organization_id AND g.school_id=p_school
      AND g.checksum=src.checksum AND g.media_type=src.media_type ORDER BY g.created_at, g.id LIMIT 1;
    IF v_photo IS NULL THEN
      INSERT INTO hon.school_creative_design_photos(organization_id,school_id,media_type,content,checksum,created_by_principal_id)
        VALUES(i.organization_id,p_school,src.media_type,src.content,src.checksum,p_actor) RETURNING id INTO v_photo;
    END IF;
    v_map:=v_map||jsonb_build_object(src.id::text,v_photo::text);
  END LOOP;
  v_doc:=hon.organization_crm_design_remap(c->'document',v_map);
  IF v_found THEN
    UPDATE hon.school_creative_designs SET name=c->>'name', document=v_doc, version=x.version+1, updated_by_principal_id=p_actor,
        updated_at=clock_timestamp(), organization_sync_seq=x.organization_sync_seq+1
      WHERE id=x.id RETURNING * INTO x;
    UPDATE hon.organization_crm_deliveries SET delivered_version=i.content_version, local_changed=false, updated_at=now() WHERE id=d.id;
    v_result:='UPDATED';
  ELSE
    INSERT INTO hon.school_creative_designs(organization_id,school_id,name,size_code,document,status,created_by_principal_id,updated_by_principal_id,
        organization_sync_seq)
      VALUES(i.organization_id,p_school,c->>'name',c->>'sizeCode',v_doc,'ACTIVE',p_actor,p_actor,1) RETURNING * INTO x;
    INSERT INTO hon.organization_crm_deliveries(item_id,organization_id,school_id,creative_design_id,delivered_version)
      VALUES(i.id,i.organization_id,p_school,x.id,i.content_version);
    v_result:='CREATED';
  END IF;
  INSERT INTO hon.audit_events(organization_id,school_id,actor_principal_id,source,action_code,entity_type,entity_id,prior_state,next_state,result,request_id,correlation_id,occurred_at)
    VALUES(i.organization_id,p_school,p_actor,'HUMAN_UI','organization.creative_design.deliver','CREATIVE_DESIGN',x.id,NULL,
      jsonb_build_object('itemId',i.id,'mode',i.mode,'version',i.content_version,'result',v_result),'SUCCEEDED',p_request,p_correlation,now());
  INSERT INTO hon.outbox_events(organization_id,school_id,event_type,schema_version,aggregate_type,aggregate_id,aggregate_version,correlation_id,causation_id,payload)
    VALUES(i.organization_id,p_school,'creative_design.saved',1,'CREATIVE_DESIGN',x.id,x.version,p_correlation,p_request,
      jsonb_build_object('designId',x.id,'sizeCode',x.size_code,'status',x.status,'version',x.version));
  RETURN jsonb_build_object('schoolId',p_school,'result',v_result,'creativeDesignId',x.id);
END $$;

-- Checked content for any kind (private): 0752 plus social posts (never changed once written) and designs (a fresh snapshot of an
-- ACTIVE design at one of the organization's locations; one live design item per name, whatever the letter case; the size never
-- changes).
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
  ELSIF p_kind='BRAND_KIT' THEN
    c:=hon.organization_crm_brand_content(p_content);
    -- One brand kit per organization, since each location has one look.
    IF EXISTS(SELECT 1 FROM hon.organization_crm_items x WHERE x.organization_id=org AND x.status='ACTIVE' AND x.kind='BRAND_KIT'
        AND x.id IS DISTINCT FROM p_item) THEN RAISE EXCEPTION 'ORGANIZATION_CRM_NAME_EXISTS' USING ERRCODE='23505'; END IF;
  ELSIF p_kind='MESSAGE_TEMPLATE' THEN
    c:=hon.organization_crm_template_content(p_content);
    IF EXISTS(SELECT 1 FROM hon.organization_crm_items x JOIN hon.organization_crm_item_versions v ON v.item_id=x.id AND v.version=x.content_version
        WHERE x.organization_id=org AND x.status='ACTIVE' AND x.kind='MESSAGE_TEMPLATE' AND v.content->>'channel'=c->>'channel'
        AND lower(v.content->>'name')=lower(c->>'name') AND x.id IS DISTINCT FROM p_item) THEN
      RAISE EXCEPTION 'ORGANIZATION_CRM_NAME_EXISTS' USING ERRCODE='23505'; END IF;
    IF op='UPDATE' AND c->>'channel' IS DISTINCT FROM (SELECT v.content->>'channel' FROM hon.organization_crm_item_versions v
        JOIN hon.organization_crm_items x ON x.id=v.item_id AND v.version=x.content_version WHERE x.id=p_item) THEN
      RAISE EXCEPTION 'ORGANIZATION_CRM_INPUT_INVALID' USING ERRCODE='22023'; END IF;
  ELSIF p_kind='ANNOUNCEMENT' THEN
    IF op='UPDATE' THEN RAISE EXCEPTION 'ORGANIZATION_CRM_INPUT_INVALID' USING ERRCODE='22023'; END IF;
    c:=hon.organization_crm_announcement_content(p_content);
  ELSIF p_kind='SOCIAL_POST' THEN
    IF op='UPDATE' THEN RAISE EXCEPTION 'ORGANIZATION_CRM_INPUT_INVALID' USING ERRCODE='22023'; END IF;
    c:=hon.organization_crm_social_post_content(p_content);
  ELSIF p_kind='CREATIVE_DESIGN' THEN
    c:=hon.organization_crm_design_content(p_content,org);
    IF EXISTS(SELECT 1 FROM hon.organization_crm_items x WHERE x.organization_id=org AND x.status='ACTIVE' AND x.kind='CREATIVE_DESIGN'
        AND lower(x.name)=lower(c->>'name') AND x.id IS DISTINCT FROM p_item) THEN RAISE EXCEPTION 'ORGANIZATION_CRM_NAME_EXISTS' USING ERRCODE='23505'; END IF;
    IF op='UPDATE' AND c->>'sizeCode' IS DISTINCT FROM (SELECT v.content->>'sizeCode' FROM hon.organization_crm_item_versions v
        JOIN hon.organization_crm_items x ON x.id=v.item_id AND v.version=x.content_version WHERE x.id=p_item) THEN
      RAISE EXCEPTION 'ORGANIZATION_CRM_INPUT_INVALID' USING ERRCODE='22023'; END IF;
  ELSE RAISE EXCEPTION 'ORGANIZATION_CRM_INPUT_INVALID' USING ERRCODE='22023';
  END IF;
  RETURN c;
END $$;

CREATE OR REPLACE FUNCTION hon.organization_crm_content_name(p_kind text, c jsonb) RETURNS text
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,hon AS $$
  SELECT CASE p_kind WHEN 'MEMBERSHIP_PLAN' THEN c->>'displayName' WHEN 'MEMBERSHIP_AGREEMENT' THEN c#>>'{texts,en,title}'
    WHEN 'SOP' THEN c->>'title' WHEN 'ANNOUNCEMENT' THEN c->>'title' WHEN 'BRAND_KIT' THEN 'Brand kit'
    WHEN 'SOCIAL_POST' THEN left(btrim(regexp_replace(c->>'text','\s+',' ','g')),80) ELSE c->>'name' END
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
  IF k='BRAND_KIT' THEN RETURN hon.organization_crm_deliver_brand_kit(p_item,p_school,p_actor,p_request,p_correlation,p_force); END IF;
  IF k='MESSAGE_TEMPLATE' THEN RETURN hon.organization_crm_deliver_template(p_item,p_school,p_actor,p_request,p_correlation,p_force); END IF;
  IF k='ANNOUNCEMENT' THEN RETURN hon.organization_crm_deliver_announcement(p_item,p_school,p_actor,p_request,p_correlation,p_force); END IF;
  IF k='SOCIAL_POST' THEN RETURN hon.organization_crm_deliver_social_post(p_item,p_school,p_actor,p_request,p_correlation,p_force); END IF;
  IF k='CREATIVE_DESIGN' THEN RETURN hon.organization_crm_deliver_design(p_item,p_school,p_actor,p_request,p_correlation,p_force); END IF;
  RETURN hon.organization_crm_deliver_program(p_item,p_school,p_actor,p_request,p_correlation,p_force);
END $$;

-- One item as Organization CRM shows it (private); deliveries name what they point at at the location. A design item shows its
-- snapshot without the document and photos (School CRM's design editor shows the design itself).
CREATE OR REPLACE FUNCTION hon.organization_crm_item_json(p_item uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
  SELECT jsonb_build_object('itemId',i.id,'kind',i.kind,'mode',i.mode,'status',i.status,'name',i.name,
    'contentVersion',i.content_version,'revision',i.revision,'sendToNewLocations',i.send_to_new_locations,
    'content',(SELECT CASE WHEN i.kind='CREATIVE_DESIGN' THEN jsonb_build_object('sourceSchoolId',v.content->'sourceSchoolId',
          'sourceDesignId',v.content->'sourceDesignId','name',v.content->'name','sizeCode',v.content->'sizeCode',
          'photoCount',jsonb_array_length(v.content->'photoIds')) ELSE v.content END
      FROM hon.organization_crm_item_versions v WHERE v.item_id=i.id AND v.version=i.content_version),
    'deliveries',coalesce((SELECT jsonb_agg(jsonb_build_object('schoolId',d.school_id,'programId',d.program_id,'membershipPlanId',d.membership_plan_id,
        'agreementVersionId',d.agreement_version_id,'curriculumId',d.curriculum_id,'sopId',d.sop_id,'brandingSchoolId',d.branding_school_id,
        'messageTemplateId',d.message_template_id,'announcementId',d.announcement_id,'socialPostId',d.social_post_id,
        'creativeDesignId',d.creative_design_id,'deliveredVersion',d.delivered_version,
        'localChanged',d.local_changed,'status',d.status,'state',CASE WHEN d.status<>'ACTIVE' THEN 'DETACHED' WHEN d.local_changed THEN 'CHANGED_LOCALLY'
          WHEN d.delivered_version<i.content_version THEN 'NEWER_VERSION_WAITING' ELSE 'CURRENT' END) ORDER BY d.school_id)
      FROM hon.organization_crm_deliveries d WHERE d.item_id=i.id),'[]'::jsonb))
  FROM hon.organization_crm_items i WHERE i.id=p_item
$$;

-- Designs the organization sends: LOCKED ones change (or archive) only through Organization CRM; a location's own change to a
-- STARTING_POINT one marks it changed locally.
CREATE FUNCTION hon.guard_organization_crm_design() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE v_mode text; v_delivery uuid;
BEGIN
  IF NEW.organization_sync_seq IS DISTINCT FROM OLD.organization_sync_seq THEN RETURN NEW; END IF;
  SELECT i.mode, d.id INTO v_mode, v_delivery FROM hon.organization_crm_deliveries d JOIN hon.organization_crm_items i ON i.id=d.item_id
    WHERE d.creative_design_id=OLD.id AND d.status='ACTIVE';
  IF v_delivery IS NULL THEN RETURN NEW; END IF;
  IF (NEW.name,NEW.document,NEW.status) IS NOT DISTINCT FROM (OLD.name,OLD.document,OLD.status) THEN RETURN NEW; END IF;
  IF v_mode='LOCKED' THEN RAISE EXCEPTION 'ORGANIZATION_LOCKED' USING ERRCODE='42501'; END IF;
  UPDATE hon.organization_crm_deliveries SET local_changed=true, updated_at=now() WHERE id=v_delivery AND NOT local_changed;
  RETURN NEW;
END $$;
CREATE TRIGGER organization_crm_design BEFORE UPDATE ON hon.school_creative_designs FOR EACH ROW EXECUTE FUNCTION hon.guard_organization_crm_design();

-- School CRM: what the organization sends to this location (0752 plus social posts with any suggested boost, and designs).
CREATE OR REPLACE FUNCTION hon.read_school_organization_marketing(p_subject text) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE org uuid; school uuid;
BEGIN
  PERFORM hon.organization_crm_human(p_subject);
  org:=hon.current_organization_id(); school:=hon.current_school_id();
  RETURN jsonb_build_object(
    'branding',(SELECT jsonb_build_object('itemId',i.id,'mode',i.mode) FROM hon.organization_crm_deliveries d JOIN hon.organization_crm_items i ON i.id=d.item_id
      WHERE d.organization_id=org AND d.school_id=school AND d.branding_school_id IS NOT NULL AND d.status='ACTIVE'),
    'templates',coalesce((SELECT jsonb_agg(jsonb_build_object('templateId',d.message_template_id,'itemId',i.id,'mode',i.mode,
        'deliveredVersion',d.delivered_version,'latestVersion',i.content_version,'localChanged',d.local_changed,
        'newerVersion',i.mode='STARTING_POINT' AND d.delivered_version<i.content_version) ORDER BY d.message_template_id)
      FROM hon.organization_crm_deliveries d JOIN hon.organization_crm_items i ON i.id=d.item_id
      WHERE d.organization_id=org AND d.school_id=school AND d.message_template_id IS NOT NULL AND d.status='ACTIVE'),'[]'::jsonb),
    'announcements',coalesce((SELECT jsonb_agg(jsonb_build_object('announcementId',d.announcement_id,'itemId',i.id) ORDER BY d.announcement_id)
      FROM hon.organization_crm_deliveries d JOIN hon.organization_crm_items i ON i.id=d.item_id
      WHERE d.organization_id=org AND d.school_id=school AND d.announcement_id IS NOT NULL),'[]'::jsonb),
    'posts',coalesce((SELECT jsonb_agg(jsonb_build_object('postId',d.social_post_id,'itemId',i.id,'publish',v.content->'publish',
        'suggestedBoost',v.content->'suggestedBoost') ORDER BY d.social_post_id)
      FROM hon.organization_crm_deliveries d JOIN hon.organization_crm_items i ON i.id=d.item_id
        JOIN hon.organization_crm_item_versions v ON v.item_id=i.id AND v.version=d.delivered_version
      WHERE d.organization_id=org AND d.school_id=school AND d.social_post_id IS NOT NULL),'[]'::jsonb),
    'designs',coalesce((SELECT jsonb_agg(jsonb_build_object('designId',d.creative_design_id,'itemId',i.id,'mode',i.mode,
        'deliveredVersion',d.delivered_version,'latestVersion',i.content_version,'localChanged',d.local_changed,
        'newerVersion',i.mode='STARTING_POINT' AND d.delivered_version<i.content_version) ORDER BY d.creative_design_id)
      FROM hon.organization_crm_deliveries d JOIN hon.organization_crm_items i ON i.id=d.item_id
      WHERE d.organization_id=org AND d.school_id=school AND d.creative_design_id IS NOT NULL AND d.status='ACTIVE'),'[]'::jsonb));
END $$;

-- School CRM: take the organization's newest version of a STARTING_POINT design (replaces this location's changes).
CREATE FUNCTION hon.take_organization_design_update(p_subject text, p_design uuid, p_request uuid, p_correlation uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE actor uuid; d hon.organization_crm_deliveries%ROWTYPE; i hon.organization_crm_items%ROWTYPE; r jsonb;
BEGIN
  IF p_design IS NULL OR p_request IS NULL OR p_correlation IS NULL THEN RAISE EXCEPTION 'ORGANIZATION_CRM_INPUT_INVALID' USING ERRCODE='22023'; END IF;
  PERFORM hon.organization_crm_human(p_subject);
  actor:=hon.require_creative_design_actor(p_subject,'creative.design.manage');
  SELECT * INTO d FROM hon.organization_crm_deliveries x WHERE x.creative_design_id=p_design AND x.status='ACTIVE'
    AND x.organization_id=hon.current_organization_id() AND x.school_id=hon.current_school_id();
  IF NOT FOUND THEN RAISE EXCEPTION 'ORGANIZATION_CRM_ITEM_NOT_FOUND' USING ERRCODE='P0002'; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('organization_crm:'||d.organization_id::text,0));
  SELECT * INTO i FROM hon.organization_crm_items WHERE id=d.item_id;
  IF i.mode<>'STARTING_POINT' OR i.status<>'ACTIVE' THEN RAISE EXCEPTION 'ORGANIZATION_CRM_ITEM_NOT_FOUND' USING ERRCODE='P0002'; END IF;
  r:=hon.organization_crm_deliver_design(i.id,d.school_id,actor,p_request,p_correlation,true);
  IF r->>'result'='SKIPPED' THEN RAISE EXCEPTION 'ORGANIZATION_CRM_DESIGN_UNAVAILABLE' USING ERRCODE='22023'; END IF;
  IF hon.require_creative_design_actor(p_subject,'creative.design.manage') IS DISTINCT FROM actor THEN
    RAISE EXCEPTION 'CREATIVE_DESIGN_FORBIDDEN' USING ERRCODE='42501'; END IF;
  RETURN r;
END $$;

REVOKE ALL ON FUNCTION hon.guard_organization_crm_marketing_mode(), hon.organization_crm_kind_ok(text), hon.organization_crm_social_post_content(jsonb),
  hon.organization_crm_design_content(jsonb,uuid), hon.organization_crm_design_remap(jsonb,jsonb),
  hon.organization_crm_deliver_social_post(uuid,uuid,uuid,uuid,uuid,boolean), hon.organization_crm_deliver_design(uuid,uuid,uuid,uuid,uuid,boolean),
  hon.organization_crm_checked_content(text,jsonb,uuid,uuid,text), hon.organization_crm_content_name(text,jsonb),
  hon.organization_crm_deliver(uuid,uuid,uuid,uuid,uuid,boolean), hon.organization_crm_item_json(uuid), hon.guard_organization_crm_design(),
  hon.read_school_organization_marketing(text), hon.take_organization_design_update(text,uuid,uuid,uuid) FROM PUBLIC;
DO $$ BEGIN
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='hon_runtime') THEN
    GRANT EXECUTE ON FUNCTION hon.read_school_organization_marketing(text), hon.take_organization_design_update(text,uuid,uuid,uuid) TO hon_runtime;
  END IF;
END $$;

COMMIT;
