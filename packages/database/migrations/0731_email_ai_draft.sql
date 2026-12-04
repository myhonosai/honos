BEGIN;

-- Email AI draft (0731, email designer M2). Owner request (David, 2026-12-03): an email designer inside Email > Send that
-- "could be designed with ai first". In a new email blast the school describes the email it wants and Marcus answers with up
-- to three options, each a subject and a list of blocks (heading, text, picture, video, button, divider). It is a kind on the
-- shared AI text proposals of 0550 (docs/architecture/AI_TEXT_PROPOSALS.md), built exactly like DESIGN_DRAFT (0705). The
-- 0550 core, every S4 function, 0621 blasts and 0690 are unchanged. Spec: docs/architecture/EMAIL_DESIGNER.md.
--   ED1 Who: a direct human with marketing.blast.send (0621 hon.require_school_blast_actor), Marcus switched on for them
--      (0635 ai.agent.marcus.use) and ai.invocation.plan at the session school, and an active Complete entitlement. Only the
--      requester prepares, records or closes; anyone with marketing.blast.send reads.
--   ED2 Facts: what the person wrote (at most 600 characters), the composer language and the school's name (cut to 120
--      bytes). No contact, student, family, staff, attendance or billing data, no pictures, no links.
--   ED3 Result: {options[1..3] of {subject, blocks[1..12] of {kind, text}}}. Pictures, videos and button links are never
--      chosen by the AI: a picture or video block carries only a short note of what to show and a button only its words; the
--      person picks the picture, the video and the link. Text may use only the four 0621 merge tags. A draft changes nothing:
--      the person picks an option, edits it and saves it with the ordinary 0621 blast save command. A draft can only be
--      marked used (APPLIED) or dismissed.
--   ED4 Credits (owner decision 2026-12-03, card "How many creative credits should one AI email design use?" -> "2
--      credits, same as AI designs"): EMAIL_DRAFT is creative-billed as operation email.generate on the 0690 path. The rate
--      is the HQ owner's to publish with the existing versioned rate command (per REQUEST, one unit, provisional; WEBSITE
--      text-request kind; 2 credits). Until it is published, while the creative program is off, or for a school that is not
--      eligible for creative credits, an email draft is included AI. Nothing here calls a provider, charges a card or
--      activates a program.
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname=current_user AND (rolsuper OR rolbypassrls)
    AND rolname NOT IN ('hon_runtime','anon','authenticated','service_role')) THEN
    RAISE EXCEPTION 'Email AI draft requires a trusted migration owner';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname='hon_runtime' AND (rolsuper OR rolbypassrls OR rolcreaterole OR rolcreatedb OR rolinherit OR rolreplication))
    OR EXISTS (SELECT 1 FROM pg_auth_members WHERE member=(SELECT oid FROM pg_roles WHERE rolname='hon_runtime')) THEN
    RAISE EXCEPTION 'Email AI draft requires a restricted runtime';
  END IF;
  IF to_regprocedure('hon.ai_text_begin(text,uuid,text,uuid,integer,jsonb)') IS NULL OR to_regprocedure('hon.shopify_merch_keys_are(jsonb,text[])') IS NULL
    OR to_regprocedure('hon.require_school_blast_actor(text,text)') IS NULL OR to_regprocedure('hon.design_draft_word_ok(jsonb,integer,integer,boolean)') IS NULL
    OR to_regprocedure('hon.shopify_review_clip(text,integer)') IS NULL OR to_regclass('hon.ai_text_creative_billing') IS NULL
    OR to_regprocedure('hon.saas_creative_eligibility(uuid,timestamptz)') IS NULL
    OR NOT EXISTS(SELECT 1 FROM hon.permissions WHERE code='ai.agent.marcus.use') OR to_regprocedure('hon.begin_email_draft(text,jsonb,uuid)') IS NOT NULL
    OR EXISTS (SELECT 1 FROM hon.ai_text_creative_billing WHERE kind='EMAIL_DRAFT') THEN
    RAISE EXCEPTION 'Email AI draft requires migrations through 0550, 0621, 0635, 0690 and 0705 and must apply once';
  END IF;
END $$;

INSERT INTO hon.ai_text_kinds(kind,agent_key,task_class,input_budget,output_budget,max_cost_microunits,max_result_bytes,caller,subject_type,usage_agent)
  VALUES ('EMAIL_DRAFT','marcus','DRAFT_MARKETING',6000,6000,60000,16384,'HUMAN_UI','SCHOOL','EMAIL_DRAFT');
INSERT INTO hon.ai_text_creative_billing(kind, operation_code) VALUES ('EMAIL_DRAFT', 'email.generate');

-- One piece of email text: the 0705 word rule (trimmed, at most n characters and `lines` line breaks, no blank line, no
-- control or direction characters, no < or >, nothing that looks like a secret), and every {{...}} one of the four 0621 merge tags.
CREATE FUNCTION hon.email_draft_text_ok(v jsonb, n integer, lines integer, may_be_empty boolean) RETURNS boolean LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,hon AS $$
  SELECT hon.design_draft_word_ok(v,n,lines,may_be_empty)
    AND regexp_replace(v#>>'{}','\{\{(first_name|last_name|school_name|staff_name)\}\}','','g') !~ '(\{\{|\}\})'
$$;

-- What a draft may hold. The contracts validator (validateEmailDraft) checks the same shape again.
CREATE FUNCTION hon.email_draft_ok(r jsonb) RETURNS boolean LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,hon AS $$
  SELECT hon.shopify_merch_keys_are(r,ARRAY['options'])
    AND jsonb_typeof(r->'options')='array' AND jsonb_array_length(r->'options') BETWEEN 1 AND 3
    AND length(r::text)<=16384
    AND NOT EXISTS(SELECT 1 FROM jsonb_array_elements(r->'options') o WHERE NOT (
      hon.shopify_merch_keys_are(o,ARRAY['blocks','subject'])
      AND hon.email_draft_text_ok(o->'subject',150,0,false)
      AND jsonb_typeof(o->'blocks')='array' AND jsonb_array_length(o->'blocks') BETWEEN 1 AND 12
      AND NOT EXISTS(SELECT 1 FROM jsonb_array_elements(o->'blocks') b WHERE NOT (
        hon.shopify_merch_keys_are(b,ARRAY['kind','text']) AND jsonb_typeof(b->'kind')='string'
        AND CASE b->>'kind'
          WHEN 'HEADING' THEN hon.email_draft_text_ok(b->'text',100,0,false) AND (b->>'text') !~ '^(# |\[|---$)'
          WHEN 'TEXT' THEN hon.email_draft_text_ok(b->'text',600,8,false) AND (b->>'text') !~ E'(^|\n)(# |\\[|---(\n|$))'
          WHEN 'BUTTON' THEN hon.email_draft_text_ok(b->'text',60,0,false) AND (b->>'text') !~ '[][]'
          WHEN 'PICTURE' THEN hon.email_draft_text_ok(b->'text',80,0,true)
          WHEN 'VIDEO' THEN hon.email_draft_text_ok(b->'text',80,0,true)
          WHEN 'DIVIDER' THEN b->'text'='""'::jsonb
          ELSE false END))))
$$;
-- {brief: safe text, trimmed, up to 600 characters; language: en, ko or es (the composer languages)}.
CREATE FUNCTION hon.email_draft_brief_ok(p jsonb) RETURNS boolean LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,hon AS $$
  SELECT hon.shopify_merch_keys_are(p,ARRAY['brief','language'])
    AND jsonb_typeof(p->'brief')='string' AND (p->>'brief')=btrim(p->>'brief') AND hon.marketing_safe_text(p->>'brief',600)
    AND jsonb_typeof(p->'language')='string' AND (p->>'language') IN ('en','ko','es')
$$;

-- ED1: the requester. The blast rule first (direct human, marketing.blast.send at the session school), then Marcus.
CREATE FUNCTION hon.email_draft_ai_actor(p_subject text) RETURNS uuid LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE org uuid; school uuid; actor uuid;
BEGIN
  PERFORM hon.require_tenant_context();
  org := hon.current_organization_id(); school := hon.current_school_id();
  actor := hon.require_school_blast_actor(p_subject,'marketing.blast.send');
  IF actor IS NULL OR NOT hon.principal_has_school_permission(actor,org,school,'ai.invocation.plan')
    OR NOT coalesce(hon.principal_has_school_permission(actor,org,school,'ai.agent.marcus.use'),false)
    OR NOT EXISTS(SELECT 1 FROM hon.organization_entitlements e WHERE e.organization_id=org AND e.tier='COMPLETE' AND e.status='ACTIVE'
      AND e.effective_from<=clock_timestamp() AND (e.effective_until IS NULL OR e.effective_until>clock_timestamp())) THEN
    RAISE EXCEPTION 'EMAIL_DRAFT_AI_FORBIDDEN' USING ERRCODE='42501';
  END IF;
  RETURN actor;
END $$;

-- ED2: what Marcus sees. The school name is cut by bytes (0615 clip), never mid-character.
CREATE FUNCTION hon.email_draft_facts(p_brief jsonb) RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
  SELECT jsonb_build_object('brief',p_brief->'brief','language',p_brief->'language',
    'schoolName',coalesce((SELECT hon.shopify_review_clip(regexp_replace(s.name,'[[:cntrl:]<>]','','g'),120) FROM hon.schools s
      WHERE s.id=hon.current_school_id() AND s.organization_id=hon.current_organization_id()),''))
$$;

CREATE FUNCTION hon.email_draft_view(p_id uuid, p_actor uuid) RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
  SELECT jsonb_build_object('id',i.id,'status',CASE WHEN i.status='SENDING' AND i.updated_at<clock_timestamp()-interval '90 seconds' THEN 'UNKNOWN' ELSE i.status END,
    'reason',i.reason,'brief',i.request,'mine',i.requested_by=p_actor,
    'draft',CASE WHEN i.status IN ('RESULT_RECORDED','APPLIED') THEN i.result END,
    'problems',coalesce(i.result_problems,'[]'::jsonb),
    'createdAt',to_char(i.created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
    'updatedAt',to_char(i.updated_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'))
  FROM hon.ai_text_proposals i
  WHERE i.id=p_id AND i.kind='EMAIL_DRAFT' AND i.organization_id=hon.current_organization_id() AND i.school_id=hon.current_school_id()
$$;

-- Entry points (granted to hon_runtime).
CREATE FUNCTION hon.begin_email_draft(p_subject text, p_input jsonb, p_key uuid) RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE actor uuid := hon.email_draft_ai_actor(p_subject); pid uuid;
BEGIN
  IF p_key IS NULL OR NOT hon.email_draft_brief_ok(p_input) THEN RAISE EXCEPTION 'EMAIL_DRAFT_INVALID' USING ERRCODE='22023'; END IF;
  pid := hon.ai_text_begin('EMAIL_DRAFT',actor,actor::text||':'||p_key::text,hon.current_school_id(),NULL,p_input);
  RETURN hon.email_draft_view(pid,actor);
END $$;

CREATE FUNCTION hon.plan_email_draft(p_subject text, p_id uuid) RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE actor uuid := hon.email_draft_ai_actor(p_subject);
BEGIN
  IF NOT EXISTS(SELECT 1 FROM hon.ai_text_proposals WHERE id=p_id AND kind='EMAIL_DRAFT' AND organization_id=hon.current_organization_id()
    AND school_id=hon.current_school_id()) THEN RAISE EXCEPTION 'AI_TEXT_PROPOSAL_NOT_FOUND' USING ERRCODE='P0002'; END IF;
  RETURN hon.ai_text_planning_reference(p_id, actor);
END $$;

-- The final claim: the organization budget lock FIRST (0194 order), then authority, the core claim, the facts.
CREATE FUNCTION hon.prepare_email_draft(p_subject text, p_id uuid, p_plan uuid, p_ready boolean) RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE budget_locked boolean := hon.ai_budget_lock(hon.current_organization_id()); actor uuid := hon.email_draft_ai_actor(p_subject);
  i hon.ai_text_proposals%ROWTYPE; inv jsonb;
BEGIN
  i := hon.ai_text_row(p_id, actor);
  IF i.kind<>'EMAIL_DRAFT' THEN RAISE EXCEPTION 'AI_TEXT_PROPOSAL_NOT_FOUND' USING ERRCODE='P0002'; END IF;
  inv := hon.ai_text_prepare(p_id, actor, p_plan, p_ready, NULL);
  IF inv IS NULL THEN RETURN NULL; END IF;
  RETURN inv || jsonb_build_object('request',hon.email_draft_facts(i.request)::text);
END $$;

-- Outcome writers resolve the human requester only (0193 evidence rule): a call in flight when access lapsed still records.
CREATE FUNCTION hon.fail_email_draft(p_subject text, p_id uuid, p_outcome text, p_reason text) RETURNS void LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE actor uuid := hon.ai_evidence_actor(p_subject);
BEGIN
  IF p_subject IS DISTINCT FROM current_setting('app.hon_external_subject',true) THEN RAISE EXCEPTION 'AI_EVIDENCE_HUMAN_REQUIRED' USING ERRCODE='42501'; END IF;
  IF NOT EXISTS(SELECT 1 FROM hon.ai_text_proposals WHERE id=p_id AND kind='EMAIL_DRAFT') THEN RAISE EXCEPTION 'AI_TEXT_PROPOSAL_NOT_FOUND' USING ERRCODE='P0002'; END IF;
  PERFORM hon.ai_text_fail(p_id, actor, p_outcome, p_reason);
END $$;

-- p_result = {usage, proposal, problems}. A proposal outside the closed shape is stored empty and rejected.
CREATE FUNCTION hon.record_email_draft(p_subject text, p_id uuid, p_result jsonb) RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE actor uuid := hon.ai_evidence_actor(p_subject); proposal jsonb; problems jsonb; status text;
BEGIN
  IF p_subject IS DISTINCT FROM current_setting('app.hon_external_subject',true) THEN RAISE EXCEPTION 'AI_EVIDENCE_HUMAN_REQUIRED' USING ERRCODE='42501'; END IF;
  IF NOT EXISTS(SELECT 1 FROM hon.ai_text_proposals WHERE id=p_id AND kind='EMAIL_DRAFT') THEN RAISE EXCEPTION 'AI_TEXT_PROPOSAL_NOT_FOUND' USING ERRCODE='P0002'; END IF;
  IF NOT hon.shopify_merch_keys_are(p_result,ARRAY['problems','proposal','usage']) THEN RAISE EXCEPTION 'INVALID_AI_TEXT_RESULT' USING ERRCODE='22023'; END IF;
  proposal := p_result->'proposal'; problems := p_result->'problems';
  IF NOT coalesce(hon.email_draft_ok(proposal),false) THEN
    proposal := jsonb_build_object('options','[]'::jsonb);
    problems := CASE WHEN jsonb_typeof(problems)='array' THEN problems ELSE '[]'::jsonb END || to_jsonb('The answer was not an email.'::text);
  END IF;
  status := hon.ai_text_record(p_id, actor, p_result->'usage', proposal, problems);
  RETURN hon.email_draft_view(p_id, actor) || jsonb_build_object('recorded',status);
END $$;

-- The school's newest 5 drafts for anyone who may send blasts, or one by id.
CREATE FUNCTION hon.read_email_drafts(p_subject text, p_id uuid) RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE actor uuid := hon.require_school_blast_actor(p_subject,'marketing.blast.send'); v jsonb;
BEGIN
  IF p_id IS NOT NULL THEN
    v := hon.email_draft_view(p_id, actor);
    IF v IS NULL THEN RAISE EXCEPTION 'AI_TEXT_PROPOSAL_NOT_FOUND' USING ERRCODE='P0002'; END IF;
    RETURN v;
  END IF;
  RETURN coalesce((SELECT jsonb_agg(hon.email_draft_view(x.id, actor) ORDER BY x.created_at DESC, x.id)
    FROM (SELECT id, created_at FROM hon.ai_text_proposals WHERE kind='EMAIL_DRAFT' AND organization_id=hon.current_organization_id() AND school_id=hon.current_school_id()
      ORDER BY created_at DESC, id LIMIT 5) x),'[]'::jsonb);
END $$;

-- APPLIED once the requester used an option in an email, or DISMISSED. The requester only; they must still send blasts.
CREATE FUNCTION hon.close_email_draft(p_subject text, p_id uuid, p_status text) RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE actor uuid := hon.require_school_blast_actor(p_subject,'marketing.blast.send');
BEGIN
  IF NOT EXISTS(SELECT 1 FROM hon.ai_text_proposals WHERE id=p_id AND kind='EMAIL_DRAFT') THEN RAISE EXCEPTION 'AI_TEXT_PROPOSAL_NOT_FOUND' USING ERRCODE='P0002'; END IF;
  PERFORM hon.ai_text_close(p_id, actor, p_status);
  RETURN hon.email_draft_view(p_id, actor);
END $$;

-- ED4: what the next AI email will cost, shown before asking (no reservation). Same rules as 0706 hon.read_design_draft_price.
CREATE FUNCTION hon.read_email_draft_price(p_subject text) RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE actor uuid := hon.email_draft_ai_actor(p_subject); school uuid := hon.current_school_id(); at timestamptz := clock_timestamp();
  per integer; creative boolean; e jsonb; pending integer := 0;
BEGIN
  SELECT r.credits_per_unit INTO per FROM hon.saas_creative_rates r JOIN hon.saas_creative_rate_versions v ON v.id = r.rate_version_id
    JOIN hon.ai_text_creative_billing b ON b.operation_code = r.operation_code AND b.kind = 'EMAIL_DRAFT'
    WHERE v.status = 'PUBLISHED' AND r.media_kind = 'WEBSITE';
  e := hon.saas_creative_eligibility(school, at);
  creative := per IS NOT NULL AND hon.saas_creative_program_active() AND (e->>'eligible')::boolean;
  IF NOT creative THEN RETURN jsonb_build_object('paidWith', 'INCLUDED_AI', 'creditsPerDesign', NULL, 'availableCredits', NULL); END IF;
  IF e->>'subscriptionId' IS NOT NULL AND NOT EXISTS (SELECT 1 FROM hon.saas_creative_lots l WHERE l.school_id = school AND l.lot_kind = 'INCLUDED_MONTHLY'
      AND l.subscription_id = (e->>'subscriptionId')::uuid AND l.window_index = (e#>>'{window,index}')::integer) THEN
    SELECT monthly_included_credits INTO pending FROM hon.saas_creative_program WHERE program_id = 1;
  END IF;
  RETURN jsonb_build_object('paidWith', 'CREATIVE_CREDITS', 'creditsPerDesign', per,
    'availableCredits', coalesce(pending, 0) + (SELECT coalesce(sum(hon.saas_creative_lot_available(x, at)), 0)::integer FROM hon.saas_creative_lots x WHERE x.school_id = school));
END $$;

-- Privileges: deny first, then exactly the eight entry points for the runtime role.
-- Only an email blast is drawn as designed blocks, and only on the lines its author wrote as design lines. The delivery
-- worker reads, for the email a lease is sending, the saved body of its sent campaign email blast (the text before merge
-- tags were filled); NULL for every other school email (an automation, a one-person message), which stays plain text.
-- The adapter draws a heading, button or divider only where the saved body has one on the same line, so a filled value
-- (a stored name such as "[Pay](https://...)") or outside text can never become a styled button or heading.
CREATE FUNCTION hon.communication_email_design_template(p_delivery uuid,p_lease uuid) RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
  SELECT b.body FROM hon.communication_deliveries d
    JOIN hon.communication_messages m ON m.id=d.message_id AND m.organization_id=d.organization_id AND m.school_id=d.school_id
    JOIN hon.school_blasts b ON b.id=m.origin_id AND b.organization_id=m.organization_id AND b.school_id=m.school_id
   WHERE d.id=p_delivery AND p_lease IS NOT NULL AND d.lease_token=p_lease AND d.status='SENDING' AND d.channel='EMAIL'
     AND m.channel='EMAIL' AND m.origin_kind='CAMPAIGN' AND b.channel='EMAIL' AND b.status<>'DRAFT'
$$;
DO $$ DECLARE r text; f text:='hon.communication_email_design_template(uuid,uuid)'; BEGIN
  EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC',f);
  FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker','hon_communication_worker','hon_automation_worker') LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I',f,r);
  END LOOP;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='hon_communication_worker') THEN
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO hon_communication_worker',f);
  END IF;
END $$;

DO $$ DECLARE r text; f regprocedure; BEGIN
  FOREACH f IN ARRAY ARRAY['hon.email_draft_text_ok(jsonb,integer,integer,boolean)','hon.email_draft_ok(jsonb)','hon.email_draft_brief_ok(jsonb)',
    'hon.email_draft_ai_actor(text)','hon.email_draft_facts(jsonb)','hon.email_draft_view(uuid,uuid)',
    'hon.begin_email_draft(text,jsonb,uuid)','hon.plan_email_draft(text,uuid)','hon.prepare_email_draft(text,uuid,uuid,boolean)',
    'hon.fail_email_draft(text,uuid,text,text)','hon.record_email_draft(text,uuid,jsonb)','hon.read_email_drafts(text,uuid)',
    'hon.close_email_draft(text,uuid,text)','hon.read_email_draft_price(text)']::regprocedure[] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC',f);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker','hon_communication_worker','hon_automation_worker') LOOP
      EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I',f,r);
    END LOOP;
  END LOOP;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='hon_runtime') THEN
    GRANT EXECUTE ON FUNCTION hon.begin_email_draft(text,jsonb,uuid), hon.plan_email_draft(text,uuid),
      hon.prepare_email_draft(text,uuid,uuid,boolean), hon.fail_email_draft(text,uuid,text,text),
      hon.record_email_draft(text,uuid,jsonb), hon.read_email_drafts(text,uuid), hon.close_email_draft(text,uuid,text),
      hon.read_email_draft_price(text) TO hon_runtime;
  END IF;
END $$;

COMMIT;
