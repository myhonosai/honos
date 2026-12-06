BEGIN;

-- 0752 Organization CRM phase 4a (David, 2026-12-05, standing approval to build all of Organization CRM; brand kit Locked,
-- templates Starting point by default): a group brand kit (logo, cover and accent colour of every location's pages; each location
-- keeps its own contact line), group text and email templates (Locked or Starting point, on the 0586 template store) and group
-- announcements (a one-time post published at each chosen location exactly like a 0576/0658 announcement). Same engine as 0746.
-- Spec /mnt/project-files/multi-location-demo/ORG_CRM_0752_SPEC.md.
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname=current_user AND (rolsuper OR rolbypassrls)
    AND rolname NOT IN ('hon_runtime','anon','authenticated','service_role')) THEN RAISE EXCEPTION 'Trusted migration owner required'; END IF;
  IF to_regprocedure('hon.read_organization_crm_sops(text)') IS NULL OR to_regprocedure('hon.save_school_page_branding(text,jsonb,text,uuid,uuid)') IS NULL
    OR to_regprocedure('hon.save_school_message_template(text,jsonb,text,uuid,uuid)') IS NULL
    OR to_regprocedure('hon.request_parent_push(uuid,uuid,uuid,text,uuid,uuid,uuid,uuid,uuid,uuid)') IS NULL THEN
    RAISE EXCEPTION '0752 requires 0285, 0586, 0658 and 0751'; END IF;
END $$;

-- Rows the organization writes move this counter; runtime has no table privilege, so only Organization CRM code moves it.
ALTER TABLE hon.school_page_branding ADD COLUMN organization_sync_seq bigint NOT NULL DEFAULT 0;
ALTER TABLE hon.school_message_templates ADD COLUMN organization_sync_seq bigint NOT NULL DEFAULT 0;

ALTER TABLE hon.organization_crm_items DROP CONSTRAINT organization_crm_items_kind_check;
ALTER TABLE hon.organization_crm_items ADD CONSTRAINT organization_crm_items_kind_check
  CHECK (kind IN ('PROGRAM','MEMBERSHIP_PLAN','MEMBERSHIP_AGREEMENT','RANK_CHART','SOP','BRAND_KIT','MESSAGE_TEMPLATE','ANNOUNCEMENT'));
ALTER TABLE hon.organization_crm_deliveries ADD COLUMN branding_school_id uuid, ADD COLUMN message_template_id uuid, ADD COLUMN announcement_id uuid;
ALTER TABLE hon.organization_crm_deliveries DROP CONSTRAINT organization_crm_deliveries_one_target;
ALTER TABLE hon.organization_crm_deliveries ADD CONSTRAINT organization_crm_deliveries_one_target
  CHECK (num_nonnulls(program_id, membership_plan_id, agreement_version_id, curriculum_id, sop_id, branding_school_id, message_template_id, announcement_id)=1);
ALTER TABLE hon.organization_crm_deliveries ADD CONSTRAINT organization_crm_deliveries_branding_school
  CHECK (branding_school_id IS NULL OR branding_school_id=school_id);
ALTER TABLE hon.organization_crm_deliveries ADD CONSTRAINT organization_crm_deliveries_branding_fkey
  FOREIGN KEY (branding_school_id) REFERENCES hon.school_page_branding(school_id);
ALTER TABLE hon.organization_crm_deliveries ADD CONSTRAINT organization_crm_deliveries_template_fkey
  FOREIGN KEY (message_template_id, organization_id, school_id) REFERENCES hon.school_message_templates(id, organization_id, school_id);
ALTER TABLE hon.organization_crm_deliveries ADD CONSTRAINT organization_crm_deliveries_announcement_fkey
  FOREIGN KEY (announcement_id) REFERENCES hon.school_announcements(id);
CREATE UNIQUE INDEX organization_crm_deliveries_live_branding ON hon.organization_crm_deliveries(branding_school_id)
  WHERE status='ACTIVE' AND branding_school_id IS NOT NULL;
CREATE UNIQUE INDEX organization_crm_deliveries_live_template ON hon.organization_crm_deliveries(message_template_id)
  WHERE status='ACTIVE' AND message_template_id IS NOT NULL;
CREATE UNIQUE INDEX organization_crm_deliveries_announcement ON hon.organization_crm_deliveries(announcement_id) WHERE announcement_id IS NOT NULL;

-- Brand kits and announcements are always LOCKED; an announcement is never sent to locations added later (it is news of its day).
CREATE FUNCTION hon.guard_organization_crm_marketing_mode() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,hon AS $$
BEGIN
  IF NEW.kind IN ('BRAND_KIT','ANNOUNCEMENT') AND NEW.mode<>'LOCKED' THEN RAISE EXCEPTION 'ORGANIZATION_CRM_INPUT_INVALID' USING ERRCODE='22023'; END IF;
  IF NEW.kind='ANNOUNCEMENT' AND NEW.send_to_new_locations THEN RAISE EXCEPTION 'ORGANIZATION_CRM_INPUT_INVALID' USING ERRCODE='22023'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER organization_crm_marketing_mode BEFORE INSERT OR UPDATE ON hon.organization_crm_items FOR EACH ROW
  EXECUTE FUNCTION hon.guard_organization_crm_marketing_mode();

CREATE OR REPLACE FUNCTION hon.organization_crm_kind_ok(p_kind text) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,hon AS $$
  SELECT p_kind IN ('PROGRAM','MEMBERSHIP_PLAN','MEMBERSHIP_AGREEMENT','RANK_CHART','SOP','BRAND_KIT','MESSAGE_TEMPLATE','ANNOUNCEMENT')
$$;

-- A brand kit: exactly logoUrl, coverUrl, accentColor with the 0285 rules, at least one set.
CREATE FUNCTION hon.organization_crm_brand_content(p jsonb) RETURNS jsonb
LANGUAGE plpgsql IMMUTABLE SET search_path=pg_catalog,hon AS $$
BEGIN
  IF jsonb_typeof(p) IS DISTINCT FROM 'object' OR (SELECT array_agg(k ORDER BY k) FROM jsonb_object_keys(p) k) IS DISTINCT FROM ARRAY['accentColor','coverUrl','logoUrl']
    OR NOT hon.school_branding_input_ok(p || '{"contactLine":null}'::jsonb)
    OR (jsonb_typeof(p->'logoUrl')='null' AND jsonb_typeof(p->'coverUrl')='null' AND jsonb_typeof(p->'accentColor')='null') THEN
    RAISE EXCEPTION 'ORGANIZATION_CRM_INPUT_INVALID' USING ERRCODE='22023'; END IF;
  RETURN jsonb_build_object('logoUrl',p->'logoUrl','coverUrl',p->'coverUrl','accentColor',p->'accentColor');
END $$;

-- A text or email template: exactly channel, name, emailSubject (EMAIL only), body, with the 0586 rules.
CREATE FUNCTION hon.organization_crm_template_content(p jsonb) RETURNS jsonb
LANGUAGE plpgsql IMMUTABLE SET search_path=pg_catalog,hon AS $$
BEGIN
  IF jsonb_typeof(p) IS DISTINCT FROM 'object' OR (SELECT array_agg(k ORDER BY k) FROM jsonb_object_keys(p) k) IS DISTINCT FROM ARRAY['body','channel','emailSubject','name']
    OR jsonb_typeof(p->'channel') IS DISTINCT FROM 'string' OR p->>'channel' NOT IN ('SMS','EMAIL')
    OR jsonb_typeof(p->'name') IS DISTINCT FROM 'string' OR NOT hon.school_template_line_ok(p->>'name',80) OR NOT hon.school_template_tags_ok(p->>'name')
    OR jsonb_typeof(p->'body') IS DISTINCT FROM 'string'
    OR NOT hon.school_template_body_ok(p->>'body',CASE p->>'channel' WHEN 'SMS' THEN 1000 ELSE 3500 END) OR NOT hon.school_template_tags_ok(p->>'body')
    OR (p->>'channel'='SMS' AND jsonb_typeof(p->'emailSubject') IS DISTINCT FROM 'null')
    OR (p->>'channel'='EMAIL' AND (jsonb_typeof(p->'emailSubject') IS DISTINCT FROM 'string' OR NOT hon.school_template_line_ok(p->>'emailSubject',150)
      OR NOT hon.school_template_tags_ok(p->>'emailSubject'))) THEN
    RAISE EXCEPTION 'ORGANIZATION_CRM_INPUT_INVALID' USING ERRCODE='22023'; END IF;
  RETURN jsonb_build_object('channel',p->'channel','name',p->'name','emailSubject',p->'emailSubject','body',p->'body');
END $$;

-- An announcement: exactly title, body (the 0576 rules) and phoneAlert (0658: also ask for a phone alert to the families).
CREATE FUNCTION hon.organization_crm_announcement_content(p jsonb) RETURNS jsonb
LANGUAGE plpgsql STABLE SET search_path=pg_catalog,hon AS $$
BEGIN
  IF jsonb_typeof(p) IS DISTINCT FROM 'object' OR (SELECT array_agg(k ORDER BY k) FROM jsonb_object_keys(p) k) IS DISTINCT FROM ARRAY['body','phoneAlert','title']
    OR jsonb_typeof(p->'title') IS DISTINCT FROM 'string' OR NOT hon.school_announcement_title_ok(p->>'title')
    OR jsonb_typeof(p->'body') IS DISTINCT FROM 'string' OR NOT hon.family_message_body_ok(p->>'body')
    OR jsonb_typeof(p->'phoneAlert') IS DISTINCT FROM 'boolean' THEN
    RAISE EXCEPTION 'ORGANIZATION_CRM_INPUT_INVALID' USING ERRCODE='22023'; END IF;
  RETURN jsonb_build_object('title',p->'title','body',p->'body','phoneAlert',p->'phoneAlert');
END $$;

-- Put the brand kit's newest version on one location's pages (private). The location keeps its contact line. Skips:
-- LOCATION_NOT_ACTIVE, DETACHED, BRAND_KIT_BELONGS_TO_ANOTHER_ITEM.
CREATE FUNCTION hon.organization_crm_deliver_brand_kit(p_item uuid, p_school uuid, p_actor uuid, p_request uuid, p_correlation uuid,
  p_force boolean) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE i hon.organization_crm_items%ROWTYPE; d hon.organization_crm_deliveries%ROWTYPE; c jsonb; b hon.school_page_branding%ROWTYPE;
  v_result text; v_found boolean;
BEGIN
  SELECT * INTO i FROM hon.organization_crm_items WHERE id=p_item FOR UPDATE;
  SELECT content INTO c FROM hon.organization_crm_item_versions WHERE item_id=i.id AND version=i.content_version;
  IF NOT EXISTS(SELECT 1 FROM hon.schools s WHERE s.id=p_school AND s.organization_id=i.organization_id AND s.status='ACTIVE') THEN
    RETURN jsonb_build_object('schoolId',p_school,'result','SKIPPED','reason','LOCATION_NOT_ACTIVE'); END IF;
  -- Same order as a School CRM branding save, so a save and a group write never cross.
  LOCK TABLE hon.school_page_branding IN ROW EXCLUSIVE MODE;
  PERFORM 1 FROM hon.schools s WHERE s.id=p_school AND s.organization_id=i.organization_id FOR NO KEY UPDATE;
  SELECT * INTO b FROM hon.school_page_branding x WHERE x.organization_id=i.organization_id AND x.school_id=p_school FOR UPDATE;
  v_found:=FOUND;
  SELECT * INTO d FROM hon.organization_crm_deliveries WHERE item_id=i.id AND school_id=p_school FOR UPDATE;
  IF FOUND THEN
    IF d.status<>'ACTIVE' THEN RETURN jsonb_build_object('schoolId',p_school,'result','SKIPPED','reason','DETACHED'); END IF;
    IF d.delivered_version=i.content_version THEN RETURN jsonb_build_object('schoolId',p_school,'result','CURRENT','brandingSchoolId',p_school); END IF;
    v_result:='UPDATED';
  ELSE
    IF EXISTS(SELECT 1 FROM hon.organization_crm_deliveries x WHERE x.branding_school_id=p_school AND x.status='ACTIVE') THEN
      RETURN jsonb_build_object('schoolId',p_school,'result','SKIPPED','reason','BRAND_KIT_BELONGS_TO_ANOTHER_ITEM'); END IF;
    v_result:=CASE WHEN v_found THEN 'LINKED' ELSE 'CREATED' END;
  END IF;
  IF NOT v_found THEN
    INSERT INTO hon.school_page_branding(school_id,organization_id,logo_url,cover_url,accent_color,contact_line,created_by_principal_id,
        updated_by_principal_id,organization_sync_seq)
      VALUES(p_school,i.organization_id,c->>'logoUrl',c->>'coverUrl',c->>'accentColor',NULL,p_actor,p_actor,1) RETURNING * INTO b;
  ELSIF (b.logo_url,b.cover_url,b.accent_color) IS DISTINCT FROM (c->>'logoUrl',c->>'coverUrl',c->>'accentColor') THEN
    UPDATE hon.school_page_branding SET logo_url=c->>'logoUrl', cover_url=c->>'coverUrl', accent_color=c->>'accentColor', version=b.version+1,
        updated_by_principal_id=p_actor, updated_at=clock_timestamp(), organization_sync_seq=b.organization_sync_seq+1
      WHERE school_id=b.school_id RETURNING * INTO b;
  ELSE b.version:=NULL;
  END IF;
  IF b.version IS NOT NULL THEN
    INSERT INTO hon.school_page_branding_versions(school_id,version,organization_id,branding,actor_principal_id)
      VALUES(b.school_id,b.version,i.organization_id,jsonb_build_object('logoUrl',b.logo_url,'coverUrl',b.cover_url,'accentColor',b.accent_color,
        'contactLine',b.contact_line),p_actor);
    INSERT INTO hon.outbox_events(organization_id,school_id,event_type,schema_version,aggregate_type,aggregate_id,aggregate_version,correlation_id,causation_id,payload)
      VALUES(i.organization_id,p_school,'school_branding.saved',1,'SCHOOL_PAGE_BRANDING',b.school_id,b.version,p_correlation,p_request,
        jsonb_build_object('schoolId',b.school_id,'version',b.version));
  END IF;
  IF v_result='UPDATED' THEN
    UPDATE hon.organization_crm_deliveries SET delivered_version=i.content_version, updated_at=now() WHERE id=d.id;
  ELSE
    INSERT INTO hon.organization_crm_deliveries(item_id,organization_id,school_id,branding_school_id,delivered_version)
      VALUES(i.id,i.organization_id,p_school,p_school,i.content_version);
  END IF;
  INSERT INTO hon.audit_events(organization_id,school_id,actor_principal_id,source,action_code,entity_type,entity_id,prior_state,next_state,result,request_id,correlation_id,occurred_at)
    VALUES(i.organization_id,p_school,p_actor,'HUMAN_UI','organization.brand_kit.deliver','SCHOOL_PAGE_BRANDING',p_school,NULL,
      jsonb_build_object('itemId',i.id,'version',i.content_version,'result',v_result),'SUCCEEDED',p_request,p_correlation,now());
  RETURN jsonb_build_object('schoolId',p_school,'result',v_result,'brandingSchoolId',p_school);
END $$;

-- Put a template item's newest version at one location (private). LOCKED overwrites; STARTING_POINT leaves a location's own changes
-- (NEWER_VERSION_WAITING) unless p_force (Take update). A link to the location's ACTIVE template of the same channel and name keeps
-- its text under STARTING_POINT. Skips: LOCATION_NOT_ACTIVE, DETACHED, TEMPLATE_BELONGS_TO_ANOTHER_ITEM, TEMPLATE_NAME_EXISTS,
-- TEMPLATE_LIMIT (the 0586 caps: 100 active per channel, 500 in all).
CREATE FUNCTION hon.organization_crm_deliver_template(p_item uuid, p_school uuid, p_actor uuid, p_request uuid, p_correlation uuid,
  p_force boolean) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE i hon.organization_crm_items%ROWTYPE; d hon.organization_crm_deliveries%ROWTYPE; c jsonb; v_template uuid; v_result text;
BEGIN
  SELECT * INTO i FROM hon.organization_crm_items WHERE id=p_item FOR UPDATE;
  SELECT content INTO c FROM hon.organization_crm_item_versions WHERE item_id=i.id AND version=i.content_version;
  IF NOT EXISTS(SELECT 1 FROM hon.schools s WHERE s.id=p_school AND s.organization_id=i.organization_id AND s.status='ACTIVE') THEN
    RETURN jsonb_build_object('schoolId',p_school,'result','SKIPPED','reason','LOCATION_NOT_ACTIVE'); END IF;
  SELECT * INTO d FROM hon.organization_crm_deliveries WHERE item_id=i.id AND school_id=p_school FOR UPDATE;
  BEGIN
    IF FOUND THEN
      IF d.status<>'ACTIVE' THEN RETURN jsonb_build_object('schoolId',p_school,'result','SKIPPED','reason','DETACHED'); END IF;
      PERFORM 1 FROM hon.school_message_templates WHERE id=d.message_template_id FOR UPDATE;
      IF d.delivered_version=i.content_version AND NOT d.local_changed THEN
        RETURN jsonb_build_object('schoolId',p_school,'result','CURRENT','messageTemplateId',d.message_template_id); END IF;
      IF i.mode='STARTING_POINT' AND d.local_changed AND NOT p_force THEN
        RETURN jsonb_build_object('schoolId',p_school,'result','NEWER_VERSION_WAITING','messageTemplateId',d.message_template_id); END IF;
      IF EXISTS(SELECT 1 FROM hon.school_message_templates t WHERE t.organization_id=i.organization_id AND t.school_id=p_school AND t.status='ACTIVE'
          AND t.channel=c->>'channel' AND lower(t.name)=lower(c->>'name') AND t.id<>d.message_template_id) THEN
        RETURN jsonb_build_object('schoolId',p_school,'result','SKIPPED','reason','TEMPLATE_NAME_EXISTS'); END IF;
      UPDATE hon.school_message_templates SET name=c->>'name', email_subject=c->>'emailSubject', body=c->>'body', version=version+1,
          updated_by_principal_id=p_actor, updated_at=clock_timestamp(), organization_sync_seq=organization_sync_seq+1
        WHERE id=d.message_template_id AND (name,email_subject,body) IS DISTINCT FROM (c->>'name',c->>'emailSubject',c->>'body');
      UPDATE hon.organization_crm_deliveries SET delivered_version=i.content_version, local_changed=false, updated_at=now() WHERE id=d.id;
      v_template:=d.message_template_id; v_result:='UPDATED';
    ELSE
      SELECT t.id INTO v_template FROM hon.school_message_templates t WHERE t.organization_id=i.organization_id AND t.school_id=p_school
        AND t.status='ACTIVE' AND t.channel=c->>'channel' AND lower(t.name)=lower(c->>'name') FOR UPDATE;
      IF v_template IS NOT NULL THEN
        IF EXISTS(SELECT 1 FROM hon.organization_crm_deliveries x WHERE x.message_template_id=v_template AND x.status='ACTIVE') THEN
          RETURN jsonb_build_object('schoolId',p_school,'result','SKIPPED','reason','TEMPLATE_BELONGS_TO_ANOTHER_ITEM'); END IF;
        IF i.mode='LOCKED' THEN
          UPDATE hon.school_message_templates SET name=c->>'name', email_subject=c->>'emailSubject', body=c->>'body', version=version+1,
              updated_by_principal_id=p_actor, updated_at=clock_timestamp(), organization_sync_seq=organization_sync_seq+1
            WHERE id=v_template AND (name,email_subject,body) IS DISTINCT FROM (c->>'name',c->>'emailSubject',c->>'body');
        END IF;
        INSERT INTO hon.organization_crm_deliveries(item_id,organization_id,school_id,message_template_id,delivered_version,local_changed)
          VALUES(i.id,i.organization_id,p_school,v_template,i.content_version,i.mode='STARTING_POINT'
            AND (SELECT (t.name,t.email_subject,t.body) IS DISTINCT FROM (c->>'name',c->>'emailSubject',c->>'body') FROM hon.school_message_templates t WHERE t.id=v_template));
        v_result:='LINKED';
      ELSE
        IF (SELECT count(*) FROM hon.school_message_templates t WHERE t.organization_id=i.organization_id AND t.school_id=p_school
              AND t.channel=c->>'channel' AND t.status='ACTIVE')>=100
          OR (SELECT count(*) FROM hon.school_message_templates t WHERE t.organization_id=i.organization_id AND t.school_id=p_school)>=500 THEN
          RETURN jsonb_build_object('schoolId',p_school,'result','SKIPPED','reason','TEMPLATE_LIMIT'); END IF;
        INSERT INTO hon.school_message_templates(organization_id,school_id,channel,name,email_subject,body,status,created_by_principal_id,
            updated_by_principal_id,organization_sync_seq)
          VALUES(i.organization_id,p_school,c->>'channel',c->>'name',c->>'emailSubject',c->>'body','ACTIVE',p_actor,p_actor,1) RETURNING id INTO v_template;
        INSERT INTO hon.organization_crm_deliveries(item_id,organization_id,school_id,message_template_id,delivered_version)
          VALUES(i.id,i.organization_id,p_school,v_template,i.content_version);
        v_result:='CREATED';
      END IF;
    END IF;
  EXCEPTION WHEN unique_violation THEN
    RETURN jsonb_build_object('schoolId',p_school,'result','SKIPPED','reason','TEMPLATE_NAME_EXISTS');
  END;
  INSERT INTO hon.audit_events(organization_id,school_id,actor_principal_id,source,action_code,entity_type,entity_id,prior_state,next_state,result,request_id,correlation_id,occurred_at)
    VALUES(i.organization_id,p_school,p_actor,'HUMAN_UI','organization.message_template.deliver','MESSAGE_TEMPLATE',v_template,NULL,
      jsonb_build_object('itemId',i.id,'mode',i.mode,'version',i.content_version,'result',v_result),'SUCCEEDED',p_request,p_correlation,now());
  RETURN jsonb_build_object('schoolId',p_school,'result',v_result,'messageTemplateId',v_template);
END $$;

-- Publish a group announcement at one location (private), as a 0576/0658 announcement by the group owner, with a phone alert when
-- the item asks for one. Published once per location; never changed afterwards (location staff can take it down as usual). Skips:
-- LOCATION_NOT_ACTIVE, DETACHED, ANNOUNCEMENT_LIMIT (the location's 20 a day).
CREATE FUNCTION hon.organization_crm_deliver_announcement(p_item uuid, p_school uuid, p_actor uuid, p_request uuid, p_correlation uuid,
  p_force boolean) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE i hon.organization_crm_items%ROWTYPE; d hon.organization_crm_deliveries%ROWTYPE; c jsonb; a hon.school_announcements%ROWTYPE; ids jsonb;
BEGIN
  SELECT * INTO i FROM hon.organization_crm_items WHERE id=p_item FOR UPDATE;
  SELECT content INTO c FROM hon.organization_crm_item_versions WHERE item_id=i.id AND version=i.content_version;
  IF NOT EXISTS(SELECT 1 FROM hon.schools s WHERE s.id=p_school AND s.organization_id=i.organization_id AND s.status='ACTIVE') THEN
    RETURN jsonb_build_object('schoolId',p_school,'result','SKIPPED','reason','LOCATION_NOT_ACTIVE'); END IF;
  SELECT * INTO d FROM hon.organization_crm_deliveries WHERE item_id=i.id AND school_id=p_school FOR UPDATE;
  IF FOUND THEN
    IF d.status<>'ACTIVE' THEN RETURN jsonb_build_object('schoolId',p_school,'result','SKIPPED','reason','DETACHED'); END IF;
    RETURN jsonb_build_object('schoolId',p_school,'result','CURRENT','announcementId',d.announcement_id);
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('hon.school_announcements:'||p_school::text,0));
  IF (SELECT count(*) FROM hon.school_announcements x WHERE x.school_id=p_school AND x.published_at>clock_timestamp()-interval '1 day')>=20 THEN
    RETURN jsonb_build_object('schoolId',p_school,'result','SKIPPED','reason','ANNOUNCEMENT_LIMIT'); END IF;
  INSERT INTO hon.school_announcements(organization_id,school_id,title,body,author_principal_id)
    VALUES(i.organization_id,p_school,c->>'title',c->>'body',p_actor) RETURNING * INTO a;
  ids:=jsonb_build_object('announcementId',a.id,'status',a.status,'version',a.version);
  INSERT INTO hon.audit_events(organization_id,school_id,actor_principal_id,source,action_code,entity_type,entity_id,prior_state,next_state,result,request_id,correlation_id,occurred_at)
    VALUES(i.organization_id,p_school,p_actor,'HUMAN_UI','organization.announcement.deliver','SCHOOL_ANNOUNCEMENT',a.id,NULL,
      ids||jsonb_build_object('itemId',i.id),'SUCCEEDED',p_request,p_correlation,now());
  INSERT INTO hon.outbox_events(organization_id,school_id,event_type,schema_version,aggregate_type,aggregate_id,aggregate_version,correlation_id,causation_id,payload)
    VALUES(i.organization_id,p_school,'school_announcement.published',1,'SCHOOL_ANNOUNCEMENT',a.id,a.version,p_correlation,p_request,ids);
  IF (c->>'phoneAlert')::boolean THEN
    PERFORM hon.request_parent_push(i.organization_id,p_school,p_actor,'ANNOUNCEMENT',a.id,NULL,NULL,NULL,p_request,p_correlation); END IF;
  INSERT INTO hon.organization_crm_deliveries(item_id,organization_id,school_id,announcement_id,delivered_version)
    VALUES(i.id,i.organization_id,p_school,a.id,i.content_version);
  RETURN jsonb_build_object('schoolId',p_school,'result','CREATED','announcementId',a.id);
END $$;

-- Checked content for any kind (private): 0751 plus the brand kit (one per organization), templates (one active a channel and
-- name, whatever the letter case; the channel never changes) and announcements (never changed once written).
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
  ELSE RAISE EXCEPTION 'ORGANIZATION_CRM_INPUT_INVALID' USING ERRCODE='22023';
  END IF;
  RETURN c;
END $$;

CREATE OR REPLACE FUNCTION hon.organization_crm_content_name(p_kind text, c jsonb) RETURNS text
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,hon AS $$
  SELECT CASE p_kind WHEN 'MEMBERSHIP_PLAN' THEN c->>'displayName' WHEN 'MEMBERSHIP_AGREEMENT' THEN c#>>'{texts,en,title}'
    WHEN 'SOP' THEN c->>'title' WHEN 'ANNOUNCEMENT' THEN c->>'title' WHEN 'BRAND_KIT' THEN 'Brand kit' ELSE c->>'name' END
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
  RETURN hon.organization_crm_deliver_program(p_item,p_school,p_actor,p_request,p_correlation,p_force);
END $$;

-- One item as Organization CRM shows it (private); deliveries name what they point at at the location.
CREATE OR REPLACE FUNCTION hon.organization_crm_item_json(p_item uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
  SELECT jsonb_build_object('itemId',i.id,'kind',i.kind,'mode',i.mode,'status',i.status,'name',i.name,
    'contentVersion',i.content_version,'revision',i.revision,'sendToNewLocations',i.send_to_new_locations,
    'content',(SELECT v.content FROM hon.organization_crm_item_versions v WHERE v.item_id=i.id AND v.version=i.content_version),
    'deliveries',coalesce((SELECT jsonb_agg(jsonb_build_object('schoolId',d.school_id,'programId',d.program_id,'membershipPlanId',d.membership_plan_id,
        'agreementVersionId',d.agreement_version_id,'curriculumId',d.curriculum_id,'sopId',d.sop_id,'brandingSchoolId',d.branding_school_id,
        'messageTemplateId',d.message_template_id,'announcementId',d.announcement_id,'deliveredVersion',d.delivered_version,
        'localChanged',d.local_changed,'status',d.status,'state',CASE WHEN d.status<>'ACTIVE' THEN 'DETACHED' WHEN d.local_changed THEN 'CHANGED_LOCALLY'
          WHEN d.delivered_version<i.content_version THEN 'NEWER_VERSION_WAITING' ELSE 'CURRENT' END) ORDER BY d.school_id)
      FROM hon.organization_crm_deliveries d WHERE d.item_id=i.id),'[]'::jsonb))
  FROM hon.organization_crm_items i WHERE i.id=p_item
$$;

-- Page branding the organization sends: while it sends it, a location may change only its contact line.
CREATE FUNCTION hon.guard_organization_crm_branding() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
BEGIN
  IF NEW.organization_sync_seq IS DISTINCT FROM OLD.organization_sync_seq THEN RETURN NEW; END IF;
  IF (NEW.logo_url,NEW.cover_url,NEW.accent_color) IS NOT DISTINCT FROM (OLD.logo_url,OLD.cover_url,OLD.accent_color) THEN RETURN NEW; END IF;
  IF EXISTS(SELECT 1 FROM hon.organization_crm_deliveries d WHERE d.branding_school_id=OLD.school_id AND d.status='ACTIVE') THEN
    RAISE EXCEPTION 'ORGANIZATION_LOCKED' USING ERRCODE='42501'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER organization_crm_branding BEFORE UPDATE ON hon.school_page_branding FOR EACH ROW EXECUTE FUNCTION hon.guard_organization_crm_branding();

-- Templates the organization sends: LOCKED ones change (or archive) only through Organization CRM; a location's own change to a
-- STARTING_POINT one marks it changed locally.
CREATE FUNCTION hon.guard_organization_crm_template() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE v_mode text; v_delivery uuid;
BEGIN
  IF NEW.organization_sync_seq IS DISTINCT FROM OLD.organization_sync_seq THEN RETURN NEW; END IF;
  SELECT i.mode, d.id INTO v_mode, v_delivery FROM hon.organization_crm_deliveries d JOIN hon.organization_crm_items i ON i.id=d.item_id
    WHERE d.message_template_id=OLD.id AND d.status='ACTIVE';
  IF v_delivery IS NULL THEN RETURN NEW; END IF;
  IF (NEW.name,NEW.email_subject,NEW.body,NEW.status) IS NOT DISTINCT FROM (OLD.name,OLD.email_subject,OLD.body,OLD.status) THEN RETURN NEW; END IF;
  IF v_mode='LOCKED' THEN RAISE EXCEPTION 'ORGANIZATION_LOCKED' USING ERRCODE='42501'; END IF;
  UPDATE hon.organization_crm_deliveries SET local_changed=true, updated_at=now() WHERE id=v_delivery AND NOT local_changed;
  RETURN NEW;
END $$;
CREATE TRIGGER organization_crm_template BEFORE UPDATE ON hon.school_message_templates FOR EACH ROW EXECUTE FUNCTION hon.guard_organization_crm_template();

-- School CRM: what the organization sends to this location (brand kit, templates, announcements), for badges and Take update.
CREATE FUNCTION hon.read_school_organization_marketing(p_subject text) RETURNS jsonb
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
      WHERE d.organization_id=org AND d.school_id=school AND d.announcement_id IS NOT NULL),'[]'::jsonb));
END $$;

-- School CRM: take the organization's newest version of a STARTING_POINT template (replaces this location's changes; an archived
-- template stays archived).
CREATE FUNCTION hon.take_organization_template_update(p_subject text, p_template uuid, p_request uuid, p_correlation uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE actor uuid; d hon.organization_crm_deliveries%ROWTYPE; i hon.organization_crm_items%ROWTYPE; r jsonb;
BEGIN
  IF p_template IS NULL OR p_request IS NULL OR p_correlation IS NULL THEN RAISE EXCEPTION 'ORGANIZATION_CRM_INPUT_INVALID' USING ERRCODE='22023'; END IF;
  PERFORM hon.organization_crm_human(p_subject);
  actor:=hon.require_school_template_actor(p_subject,'communication.template.manage');
  SELECT * INTO d FROM hon.organization_crm_deliveries x WHERE x.message_template_id=p_template AND x.status='ACTIVE'
    AND x.organization_id=hon.current_organization_id() AND x.school_id=hon.current_school_id();
  IF NOT FOUND THEN RAISE EXCEPTION 'ORGANIZATION_CRM_ITEM_NOT_FOUND' USING ERRCODE='P0002'; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('organization_crm:'||d.organization_id::text,0));
  SELECT * INTO i FROM hon.organization_crm_items WHERE id=d.item_id;
  IF i.mode<>'STARTING_POINT' OR i.status<>'ACTIVE' THEN RAISE EXCEPTION 'ORGANIZATION_CRM_ITEM_NOT_FOUND' USING ERRCODE='P0002'; END IF;
  r:=hon.organization_crm_deliver_template(i.id,d.school_id,actor,p_request,p_correlation,true);
  IF r->>'result'='SKIPPED' THEN RAISE EXCEPTION 'ORGANIZATION_CRM_TEMPLATE_NAME_EXISTS' USING ERRCODE='23505'; END IF;
  IF hon.require_school_template_actor(p_subject,'communication.template.manage') IS DISTINCT FROM actor THEN
    RAISE EXCEPTION 'MESSAGE_TEMPLATE_FORBIDDEN' USING ERRCODE='42501'; END IF;
  RETURN r;
END $$;

REVOKE ALL ON FUNCTION hon.guard_organization_crm_marketing_mode(), hon.organization_crm_kind_ok(text), hon.organization_crm_brand_content(jsonb),
  hon.organization_crm_template_content(jsonb), hon.organization_crm_announcement_content(jsonb),
  hon.organization_crm_deliver_brand_kit(uuid,uuid,uuid,uuid,uuid,boolean), hon.organization_crm_deliver_template(uuid,uuid,uuid,uuid,uuid,boolean),
  hon.organization_crm_deliver_announcement(uuid,uuid,uuid,uuid,uuid,boolean), hon.organization_crm_checked_content(text,jsonb,uuid,uuid,text),
  hon.organization_crm_content_name(text,jsonb), hon.organization_crm_deliver(uuid,uuid,uuid,uuid,uuid,boolean), hon.organization_crm_item_json(uuid),
  hon.guard_organization_crm_branding(), hon.guard_organization_crm_template(), hon.read_school_organization_marketing(text),
  hon.take_organization_template_update(text,uuid,uuid,uuid) FROM PUBLIC;
DO $$ BEGIN
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='hon_runtime') THEN
    GRANT EXECUTE ON FUNCTION hon.read_school_organization_marketing(text), hon.take_organization_template_update(text,uuid,uuid,uuid) TO hon_runtime;
  END IF;
END $$;

COMMIT;
