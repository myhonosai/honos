BEGIN;

-- 0754 Organization CRM phase 5a (David, 2026-12-05, standing approval to build all of Organization CRM): AI team defaults and
-- lead forms for every location. Group AI training cards (0420 FAQ, instruction and coaching cards, Locked or Starting point),
-- group AI reply rules (hand-off words, after-hours text, length limits, reply languages; never the on switch or the modes, so
-- each location still turns its own AI on) and group lead forms (a DRAFT form at each location; the location publishes it).
-- Same engine as 0746. Spec /mnt/project-files/multi-location-demo/ORG_CRM_0754_SPEC.md.
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname=current_user AND (rolsuper OR rolbypassrls)
    AND rolname NOT IN ('hon_runtime','anon','authenticated','service_role')) THEN RAISE EXCEPTION 'Trusted migration owner required'; END IF;
  IF to_regprocedure('hon.organization_crm_deliver_design(uuid,uuid,uuid,uuid,uuid,boolean)') IS NULL
    OR to_regclass('hon.school_ai_training_items') IS NULL OR to_regprocedure('hon.validate_public_form_config(jsonb)') IS NULL
    OR to_regprocedure('hon.require_conversation_ai_actor(text,boolean)') IS NULL THEN
    RAISE EXCEPTION '0754 requires 0075, 0420 and 0753'; END IF;
END $$;

-- Rows the organization writes move this counter; runtime has no table privilege, so only Organization CRM code moves it.
ALTER TABLE hon.school_ai_training_items ADD COLUMN organization_sync_seq bigint NOT NULL DEFAULT 0;
ALTER TABLE hon.school_conversation_ai_settings ADD COLUMN organization_sync_seq bigint NOT NULL DEFAULT 0;

ALTER TABLE hon.organization_crm_items DROP CONSTRAINT organization_crm_items_kind_check;
ALTER TABLE hon.organization_crm_items ADD CONSTRAINT organization_crm_items_kind_check
  CHECK (kind IN ('PROGRAM','MEMBERSHIP_PLAN','MEMBERSHIP_AGREEMENT','RANK_CHART','SOP','BRAND_KIT','MESSAGE_TEMPLATE','ANNOUNCEMENT',
    'SOCIAL_POST','CREATIVE_DESIGN','AI_TRAINING','AI_REPLY_SETTINGS','LEAD_FORM'));
ALTER TABLE hon.organization_crm_deliveries ADD COLUMN ai_training_item_id uuid, ADD COLUMN ai_settings_school_id uuid, ADD COLUMN lead_form_id uuid;
ALTER TABLE hon.organization_crm_deliveries DROP CONSTRAINT organization_crm_deliveries_one_target;
ALTER TABLE hon.organization_crm_deliveries ADD CONSTRAINT organization_crm_deliveries_one_target
  CHECK (num_nonnulls(program_id, membership_plan_id, agreement_version_id, curriculum_id, sop_id, branding_school_id, message_template_id,
    announcement_id, social_post_id, creative_design_id, ai_training_item_id, ai_settings_school_id, lead_form_id)=1);
ALTER TABLE hon.organization_crm_deliveries ADD CONSTRAINT organization_crm_deliveries_ai_settings_school
  CHECK (ai_settings_school_id IS NULL OR ai_settings_school_id=school_id);
ALTER TABLE hon.organization_crm_deliveries ADD CONSTRAINT organization_crm_deliveries_ai_training_fkey
  FOREIGN KEY (ai_training_item_id, organization_id, school_id) REFERENCES hon.school_ai_training_items(id, organization_id, school_id);
ALTER TABLE hon.organization_crm_deliveries ADD CONSTRAINT organization_crm_deliveries_ai_settings_fkey
  FOREIGN KEY (ai_settings_school_id) REFERENCES hon.school_conversation_ai_settings(school_id);
ALTER TABLE hon.organization_crm_deliveries ADD CONSTRAINT organization_crm_deliveries_lead_form_fkey
  FOREIGN KEY (lead_form_id, organization_id, school_id) REFERENCES hon.public_lead_forms(id, organization_id, school_id);
CREATE UNIQUE INDEX organization_crm_deliveries_live_ai_training ON hon.organization_crm_deliveries(ai_training_item_id)
  WHERE status='ACTIVE' AND ai_training_item_id IS NOT NULL;
CREATE UNIQUE INDEX organization_crm_deliveries_live_ai_settings ON hon.organization_crm_deliveries(ai_settings_school_id)
  WHERE status='ACTIVE' AND ai_settings_school_id IS NOT NULL;
CREATE UNIQUE INDEX organization_crm_deliveries_lead_form ON hon.organization_crm_deliveries(lead_form_id) WHERE lead_form_id IS NOT NULL;

-- 0753's rules, plus: a lead form is always STARTING_POINT (the location owns and publishes its form).
CREATE OR REPLACE FUNCTION hon.guard_organization_crm_marketing_mode() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,hon AS $$
BEGIN
  IF NEW.kind IN ('BRAND_KIT','ANNOUNCEMENT') AND NEW.mode<>'LOCKED' THEN RAISE EXCEPTION 'ORGANIZATION_CRM_INPUT_INVALID' USING ERRCODE='22023'; END IF;
  IF NEW.kind IN ('SOCIAL_POST','LEAD_FORM') AND NEW.mode<>'STARTING_POINT' THEN RAISE EXCEPTION 'ORGANIZATION_CRM_INPUT_INVALID' USING ERRCODE='22023'; END IF;
  IF NEW.kind IN ('ANNOUNCEMENT','SOCIAL_POST') AND NEW.send_to_new_locations THEN RAISE EXCEPTION 'ORGANIZATION_CRM_INPUT_INVALID' USING ERRCODE='22023'; END IF;
  RETURN NEW;
END $$;

CREATE OR REPLACE FUNCTION hon.organization_crm_kind_ok(p_kind text) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,hon AS $$
  SELECT p_kind IN ('PROGRAM','MEMBERSHIP_PLAN','MEMBERSHIP_AGREEMENT','RANK_CHART','SOP','BRAND_KIT','MESSAGE_TEMPLATE','ANNOUNCEMENT',
    'SOCIAL_POST','CREATIVE_DESIGN','AI_TRAINING','AI_REPLY_SETTINGS','LEAD_FORM')
$$;

-- An AI training card: exactly kind (FAQ, INSTRUCTION, COACHING), title, question, body, staffNote with the 0420 rules (a question
-- for FAQ and COACHING only, a staff note for COACHING only, null otherwise; no files).
CREATE FUNCTION hon.organization_crm_ai_training_content(p jsonb) RETURNS jsonb
LANGUAGE plpgsql IMMUTABLE SET search_path=pg_catalog,hon AS $$
BEGIN
  IF jsonb_typeof(p)<>'object' OR (SELECT array_agg(k ORDER BY k) FROM jsonb_object_keys(p) k) IS DISTINCT FROM ARRAY['body','kind','question','staffNote','title']
    OR jsonb_typeof(p->'kind')<>'string' OR p->>'kind' NOT IN ('FAQ','INSTRUCTION','COACHING')
    OR jsonb_typeof(p->'title')<>'string' OR length(p->>'title') NOT BETWEEN 1 AND 120 OR btrim(p->>'title')<>p->>'title' OR p->>'title' ~ '[[:cntrl:]]'
    OR jsonb_typeof(p->'body')<>'string' OR NOT hon.conversation_ai_text_ok(p->>'body',8000)
    OR (p->>'kind' IN ('FAQ','COACHING'))<>(jsonb_typeof(p->'question')='string')
    OR (jsonb_typeof(p->'question')<>'string' AND jsonb_typeof(p->'question')<>'null')
    OR (jsonb_typeof(p->'question')='string' AND NOT hon.conversation_ai_text_ok(p->>'question',500))
    OR (jsonb_typeof(p->'staffNote')<>'string' AND jsonb_typeof(p->'staffNote')<>'null')
    OR (jsonb_typeof(p->'staffNote')='string' AND (p->>'kind'<>'COACHING' OR NOT hon.conversation_ai_text_ok(p->>'staffNote',500))) THEN
    RAISE EXCEPTION 'ORGANIZATION_CRM_INPUT_INVALID' USING ERRCODE='22023'; END IF;
  RETURN p;
END $$;

-- AI reply rules: exactly handoffWords, afterHoursText (or null), smsMaxChars, chatMaxChars, languages with the 0420 rules.
CREATE FUNCTION hon.organization_crm_ai_settings_content(p jsonb) RETURNS jsonb
LANGUAGE plpgsql IMMUTABLE SET search_path=pg_catalog,hon AS $$
BEGIN
  IF jsonb_typeof(p)<>'object' OR (SELECT array_agg(k ORDER BY k) FROM jsonb_object_keys(p) k)
      IS DISTINCT FROM ARRAY['afterHoursText','chatMaxChars','handoffWords','languages','smsMaxChars']
    OR jsonb_typeof(p->'handoffWords')<>'array' OR jsonb_typeof(p->'languages')<>'array'
    OR EXISTS(SELECT 1 FROM jsonb_array_elements(p->'handoffWords') w WHERE jsonb_typeof(w)<>'string')
    OR EXISTS(SELECT 1 FROM jsonb_array_elements(p->'languages') w WHERE jsonb_typeof(w)<>'string')
    OR NOT hon.conversation_ai_words_ok(ARRAY(SELECT jsonb_array_elements_text(p->'handoffWords')))
    OR NOT hon.conversation_ai_locales_ok(ARRAY(SELECT jsonb_array_elements_text(p->'languages')))
    OR (jsonb_typeof(p->'afterHoursText')<>'null' AND (jsonb_typeof(p->'afterHoursText')<>'string' OR NOT hon.conversation_ai_text_ok(p->>'afterHoursText',320)))
    OR jsonb_typeof(p->'smsMaxChars')<>'number' OR p->>'smsMaxChars' !~ '^[0-9]{3,4}$' OR (p->>'smsMaxChars')::integer NOT BETWEEN 160 AND 1600
    OR jsonb_typeof(p->'chatMaxChars')<>'number' OR p->>'chatMaxChars' !~ '^[0-9]{3,4}$' OR (p->>'chatMaxChars')::integer NOT BETWEEN 160 AND 1600 THEN
    RAISE EXCEPTION 'ORGANIZATION_CRM_INPUT_INVALID' USING ERRCODE='22023'; END IF;
  RETURN p;
END $$;

-- A lead form: exactly title, description, optionalFields with the 0075 rules.
CREATE FUNCTION hon.organization_crm_lead_form_content(p jsonb) RETURNS jsonb
LANGUAGE plpgsql SET search_path=pg_catalog,hon AS $$
BEGIN
  IF jsonb_typeof(p)<>'object' OR (SELECT array_agg(k ORDER BY k) FROM jsonb_object_keys(p) k) IS DISTINCT FROM ARRAY['description','optionalFields','title'] THEN
    RAISE EXCEPTION 'ORGANIZATION_CRM_INPUT_INVALID' USING ERRCODE='22023'; END IF;
  BEGIN
    PERFORM hon.validate_public_form_config(p||jsonb_build_object('expectedVersion',0,'pipelineId','00000000-0000-0000-0000-000000000000',
      'pipelineStageId','00000000-0000-0000-0000-000000000000','campaignId',NULL));
  EXCEPTION WHEN invalid_parameter_value THEN RAISE EXCEPTION 'ORGANIZATION_CRM_INPUT_INVALID' USING ERRCODE='22023';
  END;
  RETURN p;
END $$;

-- Put an AI training card's newest version at one location (private). LOCKED overwrites; STARTING_POINT leaves a location's own
-- changes (NEWER_VERSION_WAITING) unless p_force (Take update). Skips: LOCATION_NOT_ACTIVE, DETACHED, AI_ITEM_DELETED (a Starting
-- point card the location deleted stays deleted), AI_LIBRARY_FULL (the 0420 cap: 200 cards).
CREATE FUNCTION hon.organization_crm_deliver_ai_training(p_item uuid, p_school uuid, p_actor uuid, p_request uuid, p_correlation uuid,
  p_force boolean) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE i hon.organization_crm_items%ROWTYPE; d hon.organization_crm_deliveries%ROWTYPE; c jsonb; t hon.school_ai_training_items%ROWTYPE;
  v_result text;
BEGIN
  SELECT * INTO i FROM hon.organization_crm_items WHERE id=p_item FOR UPDATE;
  SELECT content INTO c FROM hon.organization_crm_item_versions WHERE item_id=i.id AND version=i.content_version;
  IF NOT EXISTS(SELECT 1 FROM hon.schools s WHERE s.id=p_school AND s.organization_id=i.organization_id AND s.status='ACTIVE') THEN
    RETURN jsonb_build_object('schoolId',p_school,'result','SKIPPED','reason','LOCATION_NOT_ACTIVE'); END IF;
  SELECT * INTO d FROM hon.organization_crm_deliveries WHERE item_id=i.id AND school_id=p_school FOR UPDATE;
  IF FOUND THEN
    IF d.status<>'ACTIVE' THEN RETURN jsonb_build_object('schoolId',p_school,'result','SKIPPED','reason','DETACHED'); END IF;
    SELECT * INTO t FROM hon.school_ai_training_items WHERE id=d.ai_training_item_id FOR UPDATE;
    IF d.delivered_version=i.content_version AND NOT d.local_changed THEN
      RETURN jsonb_build_object('schoolId',p_school,'result','CURRENT','aiTrainingItemId',t.id); END IF;
    IF t.status='DELETED' THEN RETURN jsonb_build_object('schoolId',p_school,'result','SKIPPED','reason','AI_ITEM_DELETED'); END IF;
    IF i.mode='STARTING_POINT' AND d.local_changed AND NOT p_force THEN
      RETURN jsonb_build_object('schoolId',p_school,'result','NEWER_VERSION_WAITING','aiTrainingItemId',t.id); END IF;
    UPDATE hon.school_ai_training_items SET title=c->>'title', question=c->>'question', body=c->>'body', staff_note=c->>'staffNote',
        version=version+1, updated_by_principal_id=p_actor, updated_at=clock_timestamp(), organization_sync_seq=organization_sync_seq+1
      WHERE id=t.id AND (title,question,body,staff_note) IS DISTINCT FROM (c->>'title',c->>'question',c->>'body',c->>'staffNote') RETURNING * INTO t;
    IF t.id IS NULL THEN SELECT * INTO t FROM hon.school_ai_training_items WHERE id=d.ai_training_item_id; END IF;
    UPDATE hon.organization_crm_deliveries SET delivered_version=i.content_version, local_changed=false, updated_at=now() WHERE id=d.id;
    v_result:='UPDATED';
  ELSE
    IF (SELECT count(*) FROM hon.school_ai_training_items x WHERE x.organization_id=i.organization_id AND x.school_id=p_school AND x.status<>'DELETED')>=200 THEN
      RETURN jsonb_build_object('schoolId',p_school,'result','SKIPPED','reason','AI_LIBRARY_FULL'); END IF;
    INSERT INTO hon.school_ai_training_items(organization_id,school_id,kind,title,question,body,staff_note,created_by_principal_id,updated_by_principal_id,
        organization_sync_seq)
      VALUES(i.organization_id,p_school,c->>'kind',c->>'title',c->>'question',c->>'body',c->>'staffNote',p_actor,p_actor,1) RETURNING * INTO t;
    INSERT INTO hon.organization_crm_deliveries(item_id,organization_id,school_id,ai_training_item_id,delivered_version)
      VALUES(i.id,i.organization_id,p_school,t.id,i.content_version);
    v_result:='CREATED';
  END IF;
  INSERT INTO hon.outbox_events(organization_id,school_id,event_type,schema_version,aggregate_type,aggregate_id,aggregate_version,correlation_id,causation_id,payload)
    VALUES(i.organization_id,p_school,'conversation.ai.item.saved',1,'SCHOOL_AI_TRAINING_ITEM',t.id,t.version,p_correlation,p_request,
      jsonb_build_object('id',t.id,'version',t.version));
  INSERT INTO hon.audit_events(organization_id,school_id,actor_principal_id,source,action_code,entity_type,entity_id,prior_state,next_state,result,request_id,correlation_id,occurred_at)
    VALUES(i.organization_id,p_school,p_actor,'HUMAN_UI','organization.ai_training.deliver','SCHOOL_AI_TRAINING_ITEM',t.id,NULL,
      jsonb_build_object('itemId',i.id,'mode',i.mode,'version',i.content_version,'result',v_result),'SUCCEEDED',p_request,p_correlation,now());
  RETURN jsonb_build_object('schoolId',p_school,'result',v_result,'aiTrainingItemId',t.id);
END $$;

-- Put the AI reply rules' newest version at one location (private): hand-off words, after-hours text, length limits and reply
-- languages only. A location with no settings yet gets them with AI off; the on switch and the modes are never touched. LOCKED
-- overwrites; STARTING_POINT leaves a location's own changes unless p_force. Skips: LOCATION_NOT_ACTIVE, DETACHED,
-- AI_SETTINGS_BELONG_TO_ANOTHER_ITEM.
CREATE FUNCTION hon.organization_crm_deliver_ai_settings(p_item uuid, p_school uuid, p_actor uuid, p_request uuid, p_correlation uuid,
  p_force boolean) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE i hon.organization_crm_items%ROWTYPE; d hon.organization_crm_deliveries%ROWTYPE; c jsonb; s hon.school_conversation_ai_settings%ROWTYPE;
  v_result text; v_found boolean; v_words text[]; v_langs text[]; v_changed boolean:=false;
BEGIN
  SELECT * INTO i FROM hon.organization_crm_items WHERE id=p_item FOR UPDATE;
  SELECT content INTO c FROM hon.organization_crm_item_versions WHERE item_id=i.id AND version=i.content_version;
  IF NOT EXISTS(SELECT 1 FROM hon.schools s2 WHERE s2.id=p_school AND s2.organization_id=i.organization_id AND s2.status='ACTIVE') THEN
    RETURN jsonb_build_object('schoolId',p_school,'result','SKIPPED','reason','LOCATION_NOT_ACTIVE'); END IF;
  v_words:=ARRAY(SELECT jsonb_array_elements_text(c->'handoffWords')); v_langs:=ARRAY(SELECT jsonb_array_elements_text(c->'languages'));
  -- Same lock as a School CRM settings save, so a save and a group write never cross.
  PERFORM pg_advisory_xact_lock(hashtextextended('conversation-ai-settings:'||p_school::text,0));
  SELECT * INTO s FROM hon.school_conversation_ai_settings x WHERE x.school_id=p_school AND x.organization_id=i.organization_id FOR UPDATE;
  v_found:=FOUND;
  SELECT * INTO d FROM hon.organization_crm_deliveries WHERE item_id=i.id AND school_id=p_school FOR UPDATE;
  IF FOUND THEN
    IF d.status<>'ACTIVE' THEN RETURN jsonb_build_object('schoolId',p_school,'result','SKIPPED','reason','DETACHED'); END IF;
    IF d.delivered_version=i.content_version AND NOT d.local_changed THEN
      RETURN jsonb_build_object('schoolId',p_school,'result','CURRENT','aiSettingsSchoolId',p_school); END IF;
    IF i.mode='STARTING_POINT' AND d.local_changed AND NOT p_force THEN
      RETURN jsonb_build_object('schoolId',p_school,'result','NEWER_VERSION_WAITING','aiSettingsSchoolId',p_school); END IF;
    v_result:='UPDATED';
  ELSE
    IF EXISTS(SELECT 1 FROM hon.organization_crm_deliveries x WHERE x.ai_settings_school_id=p_school AND x.status='ACTIVE') THEN
      RETURN jsonb_build_object('schoolId',p_school,'result','SKIPPED','reason','AI_SETTINGS_BELONG_TO_ANOTHER_ITEM'); END IF;
    v_result:=CASE WHEN v_found THEN 'LINKED' ELSE 'CREATED' END;
  END IF;
  IF NOT v_found THEN
    INSERT INTO hon.school_conversation_ai_settings(school_id,organization_id,handoff_words,after_hours_text,sms_max_chars,chat_max_chars,languages,
        updated_by_principal_id,organization_sync_seq)
      VALUES(p_school,i.organization_id,v_words,c->>'afterHoursText',(c->>'smsMaxChars')::integer,(c->>'chatMaxChars')::integer,v_langs,p_actor,1)
      RETURNING * INTO s;
    v_changed:=true;
  ELSIF v_result='LINKED' AND i.mode='STARTING_POINT' THEN
    NULL; -- A location's own rules stay; they are marked changed locally below when they differ.
  ELSIF (s.handoff_words,s.after_hours_text,s.sms_max_chars,s.chat_max_chars,s.languages)
      IS DISTINCT FROM (v_words,c->>'afterHoursText',(c->>'smsMaxChars')::integer,(c->>'chatMaxChars')::integer,v_langs) THEN
    UPDATE hon.school_conversation_ai_settings SET handoff_words=v_words, after_hours_text=c->>'afterHoursText', sms_max_chars=(c->>'smsMaxChars')::integer,
        chat_max_chars=(c->>'chatMaxChars')::integer, languages=v_langs, version=version+1, updated_by_principal_id=p_actor,
        updated_at=clock_timestamp(), organization_sync_seq=organization_sync_seq+1
      WHERE school_id=p_school RETURNING * INTO s;
    v_changed:=true;
  END IF;
  IF v_result='UPDATED' THEN
    UPDATE hon.organization_crm_deliveries SET delivered_version=i.content_version, local_changed=false, updated_at=now() WHERE id=d.id;
  ELSE
    INSERT INTO hon.organization_crm_deliveries(item_id,organization_id,school_id,ai_settings_school_id,delivered_version,local_changed)
      VALUES(i.id,i.organization_id,p_school,p_school,i.content_version,
        (s.handoff_words,s.after_hours_text,s.sms_max_chars,s.chat_max_chars,s.languages)
          IS DISTINCT FROM (v_words,c->>'afterHoursText',(c->>'smsMaxChars')::integer,(c->>'chatMaxChars')::integer,v_langs));
  END IF;
  IF v_changed THEN
    INSERT INTO hon.outbox_events(organization_id,school_id,event_type,schema_version,aggregate_type,aggregate_id,aggregate_version,correlation_id,causation_id,payload)
      VALUES(i.organization_id,p_school,'conversation.ai.settings.updated',1,'SCHOOL_CONVERSATION_AI_SETTINGS',p_school,s.version,p_correlation,p_request,
        jsonb_build_object('id',p_school,'version',s.version));
  END IF;
  INSERT INTO hon.audit_events(organization_id,school_id,actor_principal_id,source,action_code,entity_type,entity_id,prior_state,next_state,result,request_id,correlation_id,occurred_at)
    VALUES(i.organization_id,p_school,p_actor,'HUMAN_UI','organization.ai_settings.deliver','SCHOOL_CONVERSATION_AI_SETTINGS',p_school,NULL,
      jsonb_build_object('itemId',i.id,'mode',i.mode,'version',i.content_version,'result',v_result,'enabled',s.enabled),'SUCCEEDED',p_request,p_correlation,now());
  RETURN jsonb_build_object('schoolId',p_school,'result',v_result,'aiSettingsSchoolId',p_school);
END $$;

-- Create a group lead form at one location as a DRAFT (private), on the location's oldest lead pipeline with an open, shown stage
-- and that pipeline's first such stage. Sent once; the location edits, publishes or disables it as usual. Skips: LOCATION_NOT_ACTIVE,
-- DETACHED, NO_PIPELINE, FORM_LIMIT (the 0075 cap: 100 forms).
CREATE FUNCTION hon.organization_crm_deliver_lead_form(p_item uuid, p_school uuid, p_actor uuid, p_request uuid, p_correlation uuid,
  p_force boolean) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE i hon.organization_crm_items%ROWTYPE; d hon.organization_crm_deliveries%ROWTYPE; c jsonb; f hon.public_lead_forms%ROWTYPE;
  v_pipeline uuid; v_stage uuid; v_summary jsonb; v_prev text[];
BEGIN
  SELECT * INTO i FROM hon.organization_crm_items WHERE id=p_item FOR UPDATE;
  SELECT content INTO c FROM hon.organization_crm_item_versions WHERE item_id=i.id AND version=i.content_version;
  IF NOT EXISTS(SELECT 1 FROM hon.schools s WHERE s.id=p_school AND s.organization_id=i.organization_id AND s.status='ACTIVE') THEN
    RETURN jsonb_build_object('schoolId',p_school,'result','SKIPPED','reason','LOCATION_NOT_ACTIVE'); END IF;
  SELECT * INTO d FROM hon.organization_crm_deliveries WHERE item_id=i.id AND school_id=p_school FOR UPDATE;
  IF FOUND THEN
    IF d.status<>'ACTIVE' THEN RETURN jsonb_build_object('schoolId',p_school,'result','SKIPPED','reason','DETACHED'); END IF;
    RETURN jsonb_build_object('schoolId',p_school,'result','CURRENT','leadFormId',d.lead_form_id);
  END IF;
  SELECT p.id INTO v_pipeline FROM hon.crm_pipelines p WHERE p.organization_id=i.organization_id AND p.school_id=p_school
    AND EXISTS(SELECT 1 FROM hon.crm_pipeline_stages t WHERE t.pipeline_id=p.id AND t.terminal_status IS NULL AND t.hidden_at IS NULL)
    ORDER BY p.created_at,p.id LIMIT 1;
  SELECT st.id INTO v_stage FROM hon.crm_pipeline_stages st WHERE st.pipeline_id=v_pipeline AND st.organization_id=i.organization_id
    AND st.school_id=p_school AND st.terminal_status IS NULL AND st.hidden_at IS NULL ORDER BY st.position LIMIT 1 FOR SHARE;
  IF v_stage IS NULL THEN RETURN jsonb_build_object('schoolId',p_school,'result','SKIPPED','reason','NO_PIPELINE'); END IF;
  IF (SELECT count(*) FROM hon.public_lead_forms x WHERE x.organization_id=i.organization_id AND x.school_id=p_school)>=100 THEN
    RETURN jsonb_build_object('schoolId',p_school,'result','SKIPPED','reason','FORM_LIMIT'); END IF;
  INSERT INTO hon.public_lead_forms(organization_id,school_id,title,description,optional_fields,pipeline_id,pipeline_stage_id,campaign_id)
    VALUES(i.organization_id,p_school,c->>'title',c->>'description',c->'optionalFields',v_pipeline,v_stage,NULL) RETURNING * INTO f;
  -- The 0075 staff summary and the 0076 coherence trigger read the session's school, principal and request. A group write (or a
  -- location added later) is made at another school, so the form's school, the group owner and this request are set for this one
  -- version insert and put back right after.
  v_prev:=ARRAY[current_setting('app.hon_organization_id',true),current_setting('app.hon_school_id',true),
    current_setting('app.hon_principal_id',true),current_setting('app.hon_request_id',true)];
  PERFORM set_config('app.hon_organization_id',i.organization_id::text,true), set_config('app.hon_school_id',p_school::text,true),
    set_config('app.hon_principal_id',p_actor::text,true), set_config('app.hon_request_id',p_request::text,true);
  v_summary:=hon.public_form_staff_summary(f.id);
  INSERT INTO hon.public_lead_form_versions(form_id,organization_id,school_id,version,actor_principal_id,request_id,snapshot)
    VALUES(f.id,i.organization_id,p_school,f.version,p_actor,p_request,v_summary-'acceptedCount');
  PERFORM set_config('app.hon_organization_id',coalesce(v_prev[1],''),true), set_config('app.hon_school_id',coalesce(v_prev[2],''),true),
    set_config('app.hon_principal_id',coalesce(v_prev[3],''),true), set_config('app.hon_request_id',coalesce(v_prev[4],''),true);
  INSERT INTO hon.organization_crm_deliveries(item_id,organization_id,school_id,lead_form_id,delivered_version)
    VALUES(i.id,i.organization_id,p_school,f.id,i.content_version);
  INSERT INTO hon.outbox_events(organization_id,school_id,event_type,schema_version,aggregate_type,aggregate_id,aggregate_version,correlation_id,causation_id,payload)
    VALUES(i.organization_id,p_school,'marketing.form.human_changed',1,'PUBLIC_LEAD_FORM',f.id,f.version,p_correlation,p_request,
      jsonb_build_object('id',f.id,'version',f.version,'internalOnly',true));
  INSERT INTO hon.audit_events(organization_id,school_id,actor_principal_id,source,action_code,entity_type,entity_id,prior_state,next_state,result,request_id,correlation_id,occurred_at)
    VALUES(i.organization_id,p_school,p_actor,'HUMAN_UI','organization.lead_form.deliver','PUBLIC_LEAD_FORM',f.id,NULL,
      jsonb_build_object('itemId',i.id,'version',i.content_version,'status',f.status,'result','CREATED'),'SUCCEEDED',p_request,p_correlation,now());
  RETURN jsonb_build_object('schoolId',p_school,'result','CREATED','leadFormId',f.id);
END $$;

-- Checked content for any kind (private): 0753 plus AI training cards (one live card per title, whatever the letter case; the card
-- kind never changes), AI reply rules (one per organization) and lead forms (never changed once written).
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
  ELSIF p_kind='AI_TRAINING' THEN
    c:=hon.organization_crm_ai_training_content(p_content);
    IF EXISTS(SELECT 1 FROM hon.organization_crm_items x WHERE x.organization_id=org AND x.status='ACTIVE' AND x.kind='AI_TRAINING'
        AND lower(x.name)=lower(c->>'title') AND x.id IS DISTINCT FROM p_item) THEN RAISE EXCEPTION 'ORGANIZATION_CRM_NAME_EXISTS' USING ERRCODE='23505'; END IF;
    IF op='UPDATE' AND c->>'kind' IS DISTINCT FROM (SELECT v.content->>'kind' FROM hon.organization_crm_item_versions v
        JOIN hon.organization_crm_items x ON x.id=v.item_id AND v.version=x.content_version WHERE x.id=p_item) THEN
      RAISE EXCEPTION 'ORGANIZATION_CRM_INPUT_INVALID' USING ERRCODE='22023'; END IF;
  ELSIF p_kind='AI_REPLY_SETTINGS' THEN
    c:=hon.organization_crm_ai_settings_content(p_content);
    -- One set of reply rules per organization, since each location has one.
    IF EXISTS(SELECT 1 FROM hon.organization_crm_items x WHERE x.organization_id=org AND x.status='ACTIVE' AND x.kind='AI_REPLY_SETTINGS'
        AND x.id IS DISTINCT FROM p_item) THEN RAISE EXCEPTION 'ORGANIZATION_CRM_NAME_EXISTS' USING ERRCODE='23505'; END IF;
  ELSIF p_kind='LEAD_FORM' THEN
    IF op='UPDATE' THEN RAISE EXCEPTION 'ORGANIZATION_CRM_INPUT_INVALID' USING ERRCODE='22023'; END IF;
    c:=hon.organization_crm_lead_form_content(p_content);
  ELSE RAISE EXCEPTION 'ORGANIZATION_CRM_INPUT_INVALID' USING ERRCODE='22023';
  END IF;
  RETURN c;
END $$;

CREATE OR REPLACE FUNCTION hon.organization_crm_content_name(p_kind text, c jsonb) RETURNS text
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,hon AS $$
  SELECT CASE p_kind WHEN 'MEMBERSHIP_PLAN' THEN c->>'displayName' WHEN 'MEMBERSHIP_AGREEMENT' THEN c#>>'{texts,en,title}'
    WHEN 'SOP' THEN c->>'title' WHEN 'ANNOUNCEMENT' THEN c->>'title' WHEN 'BRAND_KIT' THEN 'Brand kit'
    WHEN 'SOCIAL_POST' THEN left(btrim(regexp_replace(c->>'text','\s+',' ','g')),80)
    WHEN 'AI_TRAINING' THEN c->>'title' WHEN 'AI_REPLY_SETTINGS' THEN 'AI reply rules' WHEN 'LEAD_FORM' THEN c->>'title' ELSE c->>'name' END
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
  IF k='AI_TRAINING' THEN RETURN hon.organization_crm_deliver_ai_training(p_item,p_school,p_actor,p_request,p_correlation,p_force); END IF;
  IF k='AI_REPLY_SETTINGS' THEN RETURN hon.organization_crm_deliver_ai_settings(p_item,p_school,p_actor,p_request,p_correlation,p_force); END IF;
  IF k='LEAD_FORM' THEN RETURN hon.organization_crm_deliver_lead_form(p_item,p_school,p_actor,p_request,p_correlation,p_force); END IF;
  RETURN hon.organization_crm_deliver_program(p_item,p_school,p_actor,p_request,p_correlation,p_force);
END $$;

-- One item as Organization CRM shows it (private); deliveries name what they point at at the location.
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
        'creativeDesignId',d.creative_design_id,'aiTrainingItemId',d.ai_training_item_id,'aiSettingsSchoolId',d.ai_settings_school_id,
        'leadFormId',d.lead_form_id,'deliveredVersion',d.delivered_version,
        'localChanged',d.local_changed,'status',d.status,'state',CASE WHEN d.status<>'ACTIVE' THEN 'DETACHED' WHEN d.local_changed THEN 'CHANGED_LOCALLY'
          WHEN d.delivered_version<i.content_version THEN 'NEWER_VERSION_WAITING' ELSE 'CURRENT' END) ORDER BY d.school_id)
      FROM hon.organization_crm_deliveries d WHERE d.item_id=i.id),'[]'::jsonb))
  FROM hon.organization_crm_items i WHERE i.id=p_item
$$;

-- AI training cards the organization sends: LOCKED ones change, pause or go away only through Organization CRM; a location's own
-- change to a STARTING_POINT one marks it changed locally.
CREATE FUNCTION hon.guard_organization_crm_ai_training() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE v_mode text; v_delivery uuid;
BEGIN
  IF NEW.organization_sync_seq IS DISTINCT FROM OLD.organization_sync_seq THEN RETURN NEW; END IF;
  SELECT i.mode, d.id INTO v_mode, v_delivery FROM hon.organization_crm_deliveries d JOIN hon.organization_crm_items i ON i.id=d.item_id
    WHERE d.ai_training_item_id=OLD.id AND d.status='ACTIVE';
  IF v_delivery IS NULL THEN RETURN NEW; END IF;
  IF (NEW.title,NEW.question,NEW.body,NEW.staff_note,NEW.summary,NEW.file_id,NEW.status)
    IS NOT DISTINCT FROM (OLD.title,OLD.question,OLD.body,OLD.staff_note,OLD.summary,OLD.file_id,OLD.status) THEN RETURN NEW; END IF;
  IF v_mode='LOCKED' THEN RAISE EXCEPTION 'ORGANIZATION_LOCKED' USING ERRCODE='42501'; END IF;
  UPDATE hon.organization_crm_deliveries SET local_changed=true, updated_at=now() WHERE id=v_delivery AND NOT local_changed;
  RETURN NEW;
END $$;
CREATE TRIGGER organization_crm_ai_training BEFORE UPDATE ON hon.school_ai_training_items FOR EACH ROW EXECUTE FUNCTION hon.guard_organization_crm_ai_training();

-- AI reply rules the organization sends: under LOCKED a location may still switch its AI on or off and pick its modes, but not
-- change the rules; under STARTING_POINT its change marks them changed locally.
CREATE FUNCTION hon.guard_organization_crm_ai_settings() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE v_mode text; v_delivery uuid;
BEGIN
  IF NEW.organization_sync_seq IS DISTINCT FROM OLD.organization_sync_seq THEN RETURN NEW; END IF;
  IF (NEW.handoff_words,NEW.after_hours_text,NEW.sms_max_chars,NEW.chat_max_chars,NEW.languages)
    IS NOT DISTINCT FROM (OLD.handoff_words,OLD.after_hours_text,OLD.sms_max_chars,OLD.chat_max_chars,OLD.languages) THEN RETURN NEW; END IF;
  SELECT i.mode, d.id INTO v_mode, v_delivery FROM hon.organization_crm_deliveries d JOIN hon.organization_crm_items i ON i.id=d.item_id
    WHERE d.ai_settings_school_id=OLD.school_id AND d.status='ACTIVE';
  IF v_delivery IS NULL THEN RETURN NEW; END IF;
  IF v_mode='LOCKED' THEN RAISE EXCEPTION 'ORGANIZATION_LOCKED' USING ERRCODE='42501'; END IF;
  UPDATE hon.organization_crm_deliveries SET local_changed=true, updated_at=now() WHERE id=v_delivery AND NOT local_changed;
  RETURN NEW;
END $$;
CREATE TRIGGER organization_crm_ai_settings BEFORE UPDATE ON hon.school_conversation_ai_settings FOR EACH ROW EXECUTE FUNCTION hon.guard_organization_crm_ai_settings();

-- School CRM: what the organization sends to this location's AI team and lead forms, for badges and Take update.
CREATE FUNCTION hon.read_school_organization_ai(p_subject text) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE org uuid; school uuid;
BEGIN
  PERFORM hon.organization_crm_human(p_subject);
  org:=hon.current_organization_id(); school:=hon.current_school_id();
  RETURN jsonb_build_object(
    'settings',(SELECT jsonb_build_object('itemId',i.id,'mode',i.mode,'localChanged',d.local_changed,
        'newerVersion',i.mode='STARTING_POINT' AND d.delivered_version<i.content_version)
      FROM hon.organization_crm_deliveries d JOIN hon.organization_crm_items i ON i.id=d.item_id
      WHERE d.organization_id=org AND d.school_id=school AND d.ai_settings_school_id IS NOT NULL AND d.status='ACTIVE'),
    'trainingItems',coalesce((SELECT jsonb_agg(jsonb_build_object('trainingItemId',d.ai_training_item_id,'itemId',i.id,'mode',i.mode,
        'deliveredVersion',d.delivered_version,'latestVersion',i.content_version,'localChanged',d.local_changed,
        'newerVersion',i.mode='STARTING_POINT' AND d.delivered_version<i.content_version) ORDER BY d.ai_training_item_id)
      FROM hon.organization_crm_deliveries d JOIN hon.organization_crm_items i ON i.id=d.item_id
      WHERE d.organization_id=org AND d.school_id=school AND d.ai_training_item_id IS NOT NULL AND d.status='ACTIVE'),'[]'::jsonb),
    'leadForms',coalesce((SELECT jsonb_agg(jsonb_build_object('formId',d.lead_form_id,'itemId',i.id) ORDER BY d.lead_form_id)
      FROM hon.organization_crm_deliveries d JOIN hon.organization_crm_items i ON i.id=d.item_id
      WHERE d.organization_id=org AND d.school_id=school AND d.lead_form_id IS NOT NULL),'[]'::jsonb));
END $$;

-- School CRM: take the organization's newest version of a STARTING_POINT AI training card or AI reply rules (replaces this
-- location's changes to them; the AI on switch and modes stay the location's).
CREATE FUNCTION hon.take_organization_ai_update(p_subject text, p_item uuid, p_request uuid, p_correlation uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE actor uuid; d hon.organization_crm_deliveries%ROWTYPE; i hon.organization_crm_items%ROWTYPE; r jsonb;
BEGIN
  IF p_item IS NULL OR p_request IS NULL OR p_correlation IS NULL THEN RAISE EXCEPTION 'ORGANIZATION_CRM_INPUT_INVALID' USING ERRCODE='22023'; END IF;
  PERFORM hon.organization_crm_human(p_subject);
  actor:=hon.require_conversation_ai_actor(p_subject,true);
  SELECT * INTO d FROM hon.organization_crm_deliveries x WHERE x.item_id=p_item AND x.status='ACTIVE'
    AND x.organization_id=hon.current_organization_id() AND x.school_id=hon.current_school_id()
    AND (x.ai_training_item_id IS NOT NULL OR x.ai_settings_school_id IS NOT NULL);
  IF NOT FOUND THEN RAISE EXCEPTION 'ORGANIZATION_CRM_ITEM_NOT_FOUND' USING ERRCODE='P0002'; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('organization_crm:'||d.organization_id::text,0));
  SELECT * INTO i FROM hon.organization_crm_items WHERE id=d.item_id;
  IF i.mode<>'STARTING_POINT' OR i.status<>'ACTIVE' THEN RAISE EXCEPTION 'ORGANIZATION_CRM_ITEM_NOT_FOUND' USING ERRCODE='P0002'; END IF;
  r:=hon.organization_crm_deliver(i.id,d.school_id,actor,p_request,p_correlation,true);
  IF r->>'result'='SKIPPED' THEN RAISE EXCEPTION 'ORGANIZATION_CRM_AI_UNAVAILABLE' USING ERRCODE='55000'; END IF;
  IF hon.require_conversation_ai_actor(p_subject,true) IS DISTINCT FROM actor THEN RAISE EXCEPTION 'CONVERSATION_AI_FORBIDDEN' USING ERRCODE='42501'; END IF;
  RETURN r;
END $$;

REVOKE ALL ON FUNCTION hon.guard_organization_crm_marketing_mode(), hon.organization_crm_kind_ok(text), hon.organization_crm_ai_training_content(jsonb),
  hon.organization_crm_ai_settings_content(jsonb), hon.organization_crm_lead_form_content(jsonb),
  hon.organization_crm_deliver_ai_training(uuid,uuid,uuid,uuid,uuid,boolean), hon.organization_crm_deliver_ai_settings(uuid,uuid,uuid,uuid,uuid,boolean),
  hon.organization_crm_deliver_lead_form(uuid,uuid,uuid,uuid,uuid,boolean), hon.organization_crm_checked_content(text,jsonb,uuid,uuid,text),
  hon.organization_crm_content_name(text,jsonb), hon.organization_crm_deliver(uuid,uuid,uuid,uuid,uuid,boolean), hon.organization_crm_item_json(uuid),
  hon.guard_organization_crm_ai_training(), hon.guard_organization_crm_ai_settings(), hon.read_school_organization_ai(text),
  hon.take_organization_ai_update(text,uuid,uuid,uuid) FROM PUBLIC;
DO $$ BEGIN
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='hon_runtime') THEN
    GRANT EXECUTE ON FUNCTION hon.read_school_organization_ai(text), hon.take_organization_ai_update(text,uuid,uuid,uuid) TO hon_runtime;
  END IF;
END $$;

COMMIT;
