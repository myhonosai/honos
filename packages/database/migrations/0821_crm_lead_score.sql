BEGIN;

-- 0821 lead score. A rule-based 0-100 score for every OPEN lead on the board, worked out when the board is read: no AI, no
-- provider, nothing stored or sent. hon.crm_lead_score is internal (no grants); hon.read_crm_pipeline_board (0682 body,
-- unchanged otherwise) adds one card field, score, {score, reasons:[{code,points}]} for OPEN leads and null otherwise.
-- No table, permission or command is added; the board's ACL is restated unchanged.
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname=current_user AND (rolsuper OR rolbypassrls)
    AND rolname NOT IN ('hon_runtime','anon','authenticated','service_role')) THEN
    RAISE EXCEPTION 'Lead score requires a trusted migration owner';
  END IF;
  IF to_regprocedure('hon.read_crm_pipeline_board(text,uuid,text)') IS NULL THEN RAISE EXCEPTION 'Apply migration 0682 first'; END IF;
END $$;

-- Points (then held between 0 and 100):
--   source: front desk, family app or referral +20; website form/chat, text or missed call +12; lead ad +8; import 0; other +5
--   phone +10, email +5; replied by text or chat after the lead came in +20
--   upcoming trial +20; attended a trial +30; missed the last trial with nothing booked since -15
--   added in the last 2 days +15, last 7 days +8, over 30 days ago -10; opted out of texts -15
CREATE FUNCTION hon.crm_lead_score(p_lead uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
  WITH l AS (
    SELECT l.id,l.organization_id org,l.school_id school,l.created_at,CASE WHEN l.attribution ? 'migration' THEN 'IMPORT' ELSE l.source_code END src,p.id person,p.phone_e164,p.email
    FROM hon.crm_leads l JOIN hon.people p ON p.id=l.primary_person_id AND p.organization_id=l.organization_id AND p.school_id=l.school_id
    WHERE l.id=p_lead
  ), f AS (
    SELECT l.*,
      EXISTS(SELECT 1 FROM hon.school_conversations c WHERE c.person_id=l.person AND c.organization_id=l.org AND c.school_id=l.school
        AND c.last_inbound_at>=l.created_at) replied,
      EXISTS(SELECT 1 FROM hon.crm_appointments a WHERE a.crm_lead_id=l.id AND a.organization_id=l.org AND a.school_id=l.school
        AND a.status='SCHEDULED' AND a.starts_at>=clock_timestamp()) booked,
      EXISTS(SELECT 1 FROM hon.crm_appointments a WHERE a.crm_lead_id=l.id AND a.organization_id=l.org AND a.school_id=l.school
        AND a.status='COMPLETED') attended,
      (SELECT a.status FROM hon.crm_appointments a WHERE a.crm_lead_id=l.id AND a.organization_id=l.org AND a.school_id=l.school
        AND a.status<>'CANCELLED' AND a.starts_at<clock_timestamp() ORDER BY a.starts_at DESC,a.id DESC LIMIT 1)='NO_SHOW' missed,
      EXISTS(SELECT 1 FROM hon.communication_consents k WHERE k.person_id=l.person AND k.organization_id=l.org AND k.school_id=l.school
        AND k.channel='SMS' AND k.status='OPTED_OUT') opted_out,
      clock_timestamp()-l.created_at age
    FROM l
  ), r AS (
    SELECT x.code,x.points FROM f, LATERAL (VALUES
      (CASE WHEN f.src IN ('WALK_IN_KIOSK','FAMILY_APP') OR f.src ILIKE '%REFERRAL%' THEN 'SOURCE_STRONG'
            WHEN f.src IN ('PUBLIC_API','WEB_CHAT','CONVERSATION','CONVERSATION_SMS','MISSED_CALL') THEN 'SOURCE_DIRECT'
            WHEN f.src IN ('GOOGLE_ADS','ZERNIO_META') THEN 'SOURCE_AD'
            WHEN f.src='IMPORT' THEN NULL ELSE 'SOURCE_OTHER' END,
       CASE WHEN f.src IN ('WALK_IN_KIOSK','FAMILY_APP') OR f.src ILIKE '%REFERRAL%' THEN 20
            WHEN f.src IN ('PUBLIC_API','WEB_CHAT','CONVERSATION','CONVERSATION_SMS','MISSED_CALL') THEN 12
            WHEN f.src IN ('GOOGLE_ADS','ZERNIO_META') THEN 8 ELSE 5 END),
      (CASE WHEN f.phone_e164 IS NOT NULL THEN 'HAS_PHONE' END,10),
      (CASE WHEN f.email IS NOT NULL THEN 'HAS_EMAIL' END,5),
      (CASE WHEN f.replied THEN 'REPLIED' END,20),
      (CASE WHEN f.booked THEN 'TRIAL_BOOKED' END,20),
      (CASE WHEN f.attended THEN 'TRIAL_ATTENDED' END,30),
      (CASE WHEN f.missed AND NOT f.booked THEN 'TRIAL_MISSED' END,-15),
      (CASE WHEN f.age<=interval '2 days' THEN 'NEW' WHEN f.age<=interval '7 days' THEN 'THIS_WEEK' WHEN f.age>interval '30 days' THEN 'OLD' END,
       CASE WHEN f.age<=interval '2 days' THEN 15 WHEN f.age<=interval '7 days' THEN 8 ELSE -10 END),
      (CASE WHEN f.opted_out THEN 'TEXT_OPTED_OUT' END,-15)
    ) x(code,points) WHERE x.code IS NOT NULL
  )
  SELECT CASE WHEN EXISTS(SELECT 1 FROM l) THEN jsonb_build_object(
    'score',greatest(0,least(100,coalesce((SELECT sum(points) FROM r),0)))::integer,
    'reasons',coalesce((SELECT jsonb_agg(jsonb_build_object('code',code,'points',points) ORDER BY points DESC,code) FROM r),'[]'::jsonb)) END
$$;
COMMENT ON FUNCTION hon.crm_lead_score(uuid) IS '0821: rule-based 0-100 lead score with its reasons. Internal to the board read; no grants.';

DO $$ DECLARE r text; f text:='hon.crm_lead_score(uuid)';
BEGIN
  EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC',f);
  FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker','hon_communication_worker','hon_automation_worker') LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I',f,r); END LOOP;
END $$;

CREATE OR REPLACE FUNCTION hon.read_crm_pipeline_board(subject text, selected_pipeline uuid, selected_status text) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE org uuid:=hon.current_organization_id(); school uuid:=hon.current_school_id(); chosen hon.crm_pipelines%ROWTYPE;
  pipelines jsonb; leads jsonb; totals jsonb; shown integer; statuses hon.lead_status[];
BEGIN
  IF selected_status IS NULL OR selected_status NOT IN ('OPEN','WON','LOST','CLOSED') THEN RAISE EXCEPTION 'VALIDATION_FAILED' USING ERRCODE='22023'; END IF;
  PERFORM hon.require_crm_board_actor(subject,'crm.lead.read');
  statuses:=CASE selected_status WHEN 'CLOSED' THEN ARRAY['WON','LOST']::hon.lead_status[] ELSE ARRAY[selected_status]::hon.lead_status[] END;
  IF selected_pipeline IS NULL THEN
    SELECT * INTO chosen FROM hon.crm_pipelines p WHERE p.organization_id=org AND p.school_id=school ORDER BY p.created_at,p.id LIMIT 1;
  ELSE
    SELECT * INTO chosen FROM hon.crm_pipelines p WHERE p.id=selected_pipeline AND p.organization_id=org AND p.school_id=school;
    IF NOT FOUND THEN RAISE EXCEPTION 'CRM_PIPELINE_UNAVAILABLE' USING ERRCODE='P0002'; END IF;
  END IF;
  SELECT coalesce(jsonb_agg(jsonb_build_object('id',x.id,'name',x.name,'version',x.version) ORDER BY x.created_at,x.id),'[]'::jsonb) INTO pipelines
  FROM (SELECT * FROM hon.crm_pipelines p WHERE p.organization_id=org AND p.school_id=school ORDER BY p.created_at,p.id LIMIT 50) x;
  IF chosen.id IS NULL THEN
    RETURN jsonb_build_object('pipelines',pipelines,'pipeline',NULL,'stages','[]'::jsonb,
      'totals',jsonb_build_object('open',0,'won',0,'lost',0),'status',selected_status,'leads','[]'::jsonb,'truncated',false,'limit',500);
  END IF;
  SELECT jsonb_build_object('open',count(*) FILTER (WHERE l.status='OPEN'),'won',count(*) FILTER (WHERE l.status='WON'),'lost',count(*) FILTER (WHERE l.status='LOST'))
    INTO totals FROM hon.crm_leads l WHERE l.organization_id=org AND l.school_id=school AND l.pipeline_id=chosen.id;
  SELECT coalesce(jsonb_agg(card ORDER BY ord),'[]'::jsonb), count(*) INTO leads, shown FROM (
    SELECT row_number() OVER (ORDER BY l.created_at DESC,l.id) ord, jsonb_build_object(
      'id',l.id,'version',l.version,'status',l.status,'stageId',l.pipeline_stage_id,'personId',l.primary_person_id,
      'givenName',p.given_name,'familyName',p.family_name,'email',p.email::text,'phoneE164',p.phone_e164,
      'programInterestCode',l.program_interest_code,'sourceCode',l.source_code,
      'createdAt',hon.crm_board_ts(l.created_at),'closedAt',hon.crm_board_ts(coalesce(l.won_at,l.lost_at)),
      'nextTrialAt',hon.crm_board_ts((SELECT min(a.starts_at) FROM hon.crm_appointments a WHERE a.crm_lead_id=l.id AND a.organization_id=org AND a.school_id=school
        AND a.status='SCHEDULED' AND a.starts_at>=clock_timestamp())),
      'lastTrialAt',hon.crm_board_ts((SELECT max(a.starts_at) FROM hon.crm_appointments a WHERE a.crm_lead_id=l.id AND a.organization_id=org AND a.school_id=school
        AND a.status<>'CANCELLED' AND a.starts_at<clock_timestamp())),
      'textOptedOut',EXISTS(SELECT 1 FROM hon.communication_consents k WHERE k.person_id=p.id AND k.organization_id=org AND k.school_id=school
        AND k.channel='SMS' AND k.status='OPTED_OUT'),
      'score',CASE WHEN l.status='OPEN' THEN hon.crm_lead_score(l.id) END) card
    FROM hon.crm_leads l JOIN hon.people p ON p.id=l.primary_person_id AND p.organization_id=l.organization_id AND p.school_id=l.school_id
    WHERE l.organization_id=org AND l.school_id=school AND l.pipeline_id=chosen.id AND l.status=ANY(statuses)
    ORDER BY l.created_at DESC,l.id LIMIT 501) q WHERE ord<=500;
  RETURN jsonb_build_object('pipelines',pipelines,'pipeline',jsonb_build_object('id',chosen.id,'name',chosen.name,'version',chosen.version),
    'stages',hon.crm_board_stages_json(chosen.id),'totals',totals,'status',selected_status,'leads',leads,
    'truncated',(SELECT count(*) FROM hon.crm_leads l WHERE l.organization_id=org AND l.school_id=school AND l.pipeline_id=chosen.id AND l.status=ANY(statuses))>500,
    'limit',500);
END $$;

DO $$ DECLARE r text; f text:='hon.read_crm_pipeline_board(text,uuid,text)';
BEGIN
  EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC',f);
  FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker') LOOP EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I',f,r); END LOOP;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='hon_runtime') THEN EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO hon_runtime',f); END IF;
END $$;
COMMIT;
