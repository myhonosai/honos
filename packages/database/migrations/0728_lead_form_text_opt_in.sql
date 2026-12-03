BEGIN;

-- Lead form text opt-in to A2P 10DLC standard (TX1, 0728, assigned by the coordinator 2026-12-03).
-- Owner ask 2026-12-03 "make lead form able to make it to a2p standard for opt in". Spec:
-- docs/architecture/LEAD_FORM_TEXT_OPT_IN.md. Carriers reject an opt-in that mixes marketing and non-marketing consent
-- in one box (GoHighLevel A2P guide 2026, Twilio 30913), so the published lead form now shows two separate, unticked,
-- optional boxes: service texts and marketing texts, each naming the school, the message types, frequency, rates,
-- HELP/STOP and that consent is not a condition of purchase, with privacy policy and terms links.
--   * The wording lives here only: hon.lead_form_text_wording renders it, read_published_form returns it, the web form
--     shows it verbatim and the consent capture stores the same rendered text.
--   * A tick counts only with a mobile number and when the form sends back the current wording version.
--   * Either tick records SMS consent through the unchanged 0634 writer (never overwrite, an earlier opt-out wins).
--     The capture keeps text_marketing (true/false), the exact text of each ticked box, the policy links and, owner
--     decision 2026-12-03 04:54Z "Keep IP and browser", the submitter's IP address and browser. Nothing else about the
--     submitter is added to the lead.
--   * SMS blasts skip a contact whose text consent came from a lead form without the marketing tick. Email unchanged;
--     STOP (0248) still stops everything. Recording consent still sends nothing.
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname=current_user AND (rolsuper OR rolbypassrls)
    AND rolname NOT IN ('hon_runtime','anon','authenticated','service_role')) THEN
    RAISE EXCEPTION 'Lead form text opt-in requires a trusted migration owner';
  END IF;
  IF to_regclass('hon.communication_consent_captures') IS NULL OR to_regclass('hon.school_websites') IS NULL
    OR to_regprocedure('hon.record_intake_consent(uuid,text,text,jsonb,uuid,boolean)') IS NULL
    OR to_regprocedure('hon.submit_public_form(text,jsonb,text)') IS NULL
    OR to_regprocedure('hon.school_blast_resolve(uuid,uuid,text,jsonb)') IS NULL THEN
    RAISE EXCEPTION 'Lead form text opt-in requires 0075, 0361, 0621, 0634 and 0695';
  END IF;
END $$;

-- 1. Capture evidence: the marketing choice as a column, and room for the exact wording, links, IP and browser.
ALTER TABLE hon.communication_consent_captures ADD COLUMN text_marketing boolean;
ALTER TABLE hon.communication_consent_captures ADD CONSTRAINT communication_consent_captures_text_marketing_sms
  CHECK (text_marketing IS NULL OR (channel='SMS' AND method='LEAD_FORM'));
ALTER TABLE hon.communication_consent_captures DROP CONSTRAINT communication_consent_captures_evidence_check;
ALTER TABLE hon.communication_consent_captures ADD CONSTRAINT communication_consent_captures_evidence_check
  CHECK (jsonb_typeof(evidence)='object' AND octet_length(evidence::text) <= 4096);
CREATE INDEX communication_consent_captures_service_only_idx ON hon.communication_consent_captures(consent_id)
  WHERE text_marketing IS FALSE;

-- 2. The wording. Version TX1-2026-12-03. Change the text only together with a new version.
CREATE FUNCTION hon.lead_form_text_wording(p_kind text, p_school text) RETURNS text
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,hon AS $$
  SELECT CASE p_kind
    WHEN 'SERVICE' THEN 'I agree to receive text messages from '||p_school||' about my enquiry, trial class bookings, class reminders and account updates at the number provided. Message frequency varies. Message & data rates may apply. Reply HELP for help, STOP to opt out. Consent is not a condition of purchase.'
    WHEN 'MARKETING' THEN 'I agree to receive marketing text messages from '||p_school||' about special offers, promotions, events and new classes at the number provided. Message frequency varies. Message & data rates may apply. Reply HELP for help, STOP to opt out. Consent is not a condition of purchase.'
  END
$$;

-- Where the form's privacy policy and terms live: the school's published website, else HON's page for the form.
CREATE FUNCTION hon.lead_form_policy_base(p_org uuid, p_school uuid, p_public_id text) RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
  SELECT coalesce((SELECT '/sites/'||w.public_slug FROM hon.school_websites w
    WHERE w.organization_id=p_org AND w.school_id=p_school AND w.status='PUBLISHED'), '/forms/'||p_public_id)
$$;

-- The block read_published_form returns and the capture stores (minus the ticks).
CREATE FUNCTION hon.lead_form_text_consent(p_org uuid, p_school uuid, p_public_id text, p_school_name text) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
  SELECT jsonb_build_object('version','TX1-2026-12-03',
    'service',hon.lead_form_text_wording('SERVICE',p_school_name),'marketing',hon.lead_form_text_wording('MARKETING',p_school_name),
    'privacyUrl',b||'/privacy','termsUrl',b||'/terms')
  FROM (SELECT hon.lead_form_policy_base(p_org,p_school,p_public_id) b) x
$$;

-- 3. The published form names its school and carries the text consent block.
CREATE OR REPLACE FUNCTION hon.read_published_form(p_public_id text) RETURNS jsonb LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
 SELECT jsonb_build_object('publicId',f.public_id,'title',f.title,'description',f.description,'optionalFields',f.optional_fields,'schoolName',s.name,
   'textConsent',hon.lead_form_text_consent(f.organization_id,f.school_id,f.public_id,s.name))
 FROM hon.public_lead_forms f JOIN hon.organizations o ON o.id=f.organization_id JOIN hon.schools s ON s.id=f.school_id AND s.organization_id=f.organization_id
 WHERE p_public_id ~ '^[a-f0-9]{48}$' AND f.public_id=p_public_id AND f.status='PUBLISHED' AND o.status='ACTIVE' AND s.status='ACTIVE'
 AND EXISTS(SELECT 1 FROM hon.organization_entitlements e WHERE e.organization_id=f.organization_id AND e.tier IN('ESSENTIAL','CORE','COMPLETE') AND e.status='ACTIVE' AND e.effective_from<=clock_timestamp() AND (e.effective_until IS NULL OR e.effective_until>clock_timestamp()))
 AND EXISTS(SELECT 1 FROM hon.crm_pipeline_stages st WHERE st.id=f.pipeline_stage_id AND st.pipeline_id=f.pipeline_id AND st.terminal_status IS NULL)
 AND (f.campaign_id IS NULL OR EXISTS(SELECT 1 FROM hon.marketing_campaigns c WHERE c.id=f.campaign_id AND c.organization_id=f.organization_id AND c.school_id=f.school_id AND c.status='ACTIVE'))
$$;

-- 4. Submission: two optional ticks and the wording version they were shown with. A tick without a mobile, or with any
-- other version, is dropped (nothing recorded; the enquiry is still accepted). The IC1 textOptIn is still accepted from a
-- page opened before this change and is kept as before. Everything else is the 0634 body unchanged.
CREATE OR REPLACE FUNCTION hon.validate_public_form_submission(p jsonb,p_fields jsonb) RETURNS jsonb LANGUAGE plpgsql SET search_path=pg_catalog,hon AS $$
DECLARE k text; v text; cap integer; result jsonb:='{}'; current_tx boolean;
BEGIN
 IF jsonb_typeof(p) IS DISTINCT FROM 'object' OR octet_length(p::text)>8192 OR EXISTS(SELECT 1 FROM jsonb_object_keys(p) AS keys(key) WHERE key NOT IN('name','email','mobile','interest','source','website','acknowledged','ageBand','experience','preferredTime','textOptIn','textServiceOptIn','textMarketingOptIn','textConsentVersion')) THEN RAISE EXCEPTION 'FORM_INVALID' USING ERRCODE='22023'; END IF;
 IF jsonb_typeof(p->'website') IS DISTINCT FROM 'string' OR p->>'website'<>'' OR jsonb_typeof(p->'acknowledged') IS DISTINCT FROM 'boolean' THEN RAISE EXCEPTION 'FORM_INVALID' USING ERRCODE='22023'; END IF;
 IF (p ? 'textOptIn' AND jsonb_typeof(p->'textOptIn') IS DISTINCT FROM 'boolean')
   OR (p ? 'textServiceOptIn' AND jsonb_typeof(p->'textServiceOptIn') IS DISTINCT FROM 'boolean')
   OR (p ? 'textMarketingOptIn' AND jsonb_typeof(p->'textMarketingOptIn') IS DISTINCT FROM 'boolean')
   OR (p ? 'textConsentVersion' AND (jsonb_typeof(p->'textConsentVersion') IS DISTINCT FROM 'string' OR length(p->>'textConsentVersion') NOT BETWEEN 1 AND 40)) THEN RAISE EXCEPTION 'FORM_INVALID' USING ERRCODE='22023'; END IF;
 FOR k IN SELECT unnest(ARRAY['name','email','mobile','interest','source','ageBand','experience','preferredTime']) LOOP
  IF p ? k THEN
   cap:=CASE k WHEN 'name' THEN 120 WHEN 'email' THEN 254 WHEN 'mobile' THEN 16 WHEN 'interest' THEN 80 WHEN 'source' THEN 80 ELSE 30 END;
   IF jsonb_typeof(p->k) IS DISTINCT FROM 'string' OR length(p->>k)>cap OR (p->>k) ~ '[[:cntrl:]\u0080-\u009F - ​-‏‪-‮⁠-⁯﻿]' THEN RAISE EXCEPTION 'FORM_INVALID' USING ERRCODE='22023'; END IF;
   v:=regexp_replace(p->>k,'^[[:space:]   -   　]+|[[:space:]   -   　]+$','','g');
   IF k<>'mobile' AND v ~ '^[=+@-]' THEN RAISE EXCEPTION 'FORM_INVALID' USING ERRCODE='22023'; END IF;
   IF k='mobile' AND v<>'' AND v !~ '^\+[1-9][0-9]{6,14}$' THEN RAISE EXCEPTION 'FORM_INVALID' USING ERRCODE='22023'; END IF;
   IF k='email' THEN v:=lower(v); IF v<>'' AND v !~ '^[A-Za-z0-9.!#$%&''*+/=?^_`{|}~-]+@[A-Za-z0-9]([A-Za-z0-9.-]*[A-Za-z0-9])?\.[A-Za-z]{2,63}$' THEN RAISE EXCEPTION 'FORM_INVALID' USING ERRCODE='22023'; END IF; END IF;
   IF k IN('ageBand','experience','preferredTime') THEN
    IF NOT(p_fields ? k) OR (k='ageBand' AND v NOT IN('CHILD','TEEN','ADULT')) OR (k='experience' AND v NOT IN('NEW','SOME','EXPERIENCED')) OR (k='preferredTime' AND v NOT IN('MORNING','AFTERNOON','EVENING','WEEKEND')) THEN RAISE EXCEPTION 'FORM_INVALID' USING ERRCODE='22023'; END IF;
   END IF;
   result:=result||jsonb_build_object(k,v);
  END IF;
 END LOOP;
 IF coalesce(result->>'name','')='' OR (coalesce(result->>'email','')='' AND coalesce(result->>'mobile','')='') THEN RAISE EXCEPTION 'FORM_INVALID' USING ERRCODE='22023'; END IF;
 -- A text tick without a mobile number records nothing, so it is dropped rather than kept as a misleading answer.
 IF coalesce(result->>'mobile','')<>'' THEN
  IF (p->'textOptIn')='true'::jsonb THEN result:=result||jsonb_build_object('textOptIn',true); END IF;
  current_tx:=coalesce(p->>'textConsentVersion','')='TX1-2026-12-03';
  IF current_tx AND (p->'textServiceOptIn')='true'::jsonb THEN result:=result||jsonb_build_object('textService',true); END IF;
  IF current_tx AND (p->'textMarketingOptIn')='true'::jsonb THEN result:=result||jsonb_build_object('textMarketing',true); END IF;
 END IF;
 RETURN jsonb_build_object('name',result->>'name','email',coalesce(result->>'email',''),'mobile',coalesce(result->>'mobile',''),'interest',coalesce(result->>'interest',''),'source',coalesce(result->>'source',''),'acknowledged',p->'acknowledged')||(result-ARRAY['name','email','mobile','interest','source']);
END $$;

-- 5. The submitter's IP address and browser, for the text consent proof only. The API passes what its trusted proxies
-- recorded (or nulls); it is held in a transaction-local setting that only the deferred consent trigger reads, and it is
-- never written to the lead, the receipt, audit or outbox.
CREATE FUNCTION hon.submit_public_form_with_client(p_public_id text,p_input jsonb,p_key text,p_client jsonb) RETURNS text
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE ip text; ua text;
BEGIN
 IF jsonb_typeof(p_client) IS DISTINCT FROM 'object' OR (SELECT array_agg(k ORDER BY k) FROM jsonb_object_keys(p_client) k) IS DISTINCT FROM ARRAY['ip','userAgent']
   OR jsonb_typeof(p_client->'ip') NOT IN ('string','null') OR jsonb_typeof(p_client->'userAgent') NOT IN ('string','null') THEN RETURN 'INVALID'; END IF;
 ip:=p_client->>'ip'; ua:=p_client->>'userAgent';
 IF ip IS NOT NULL THEN BEGIN ip:=host(ip::inet); EXCEPTION WHEN others THEN ip:=NULL; END; END IF;
 IF ua IS NOT NULL THEN ua:=left(regexp_replace(ua,'[[:cntrl:]\u0080-\u009F - ​-‏‪-‮⁠-⁯﻿]','','g'),400); IF ua='' THEN ua:=NULL; END IF; END IF;
 PERFORM set_config('app.hon_form_client',jsonb_build_object('ip',ip,'userAgent',ua)::text,true);
 RETURN hon.submit_public_form(p_public_id,p_input,p_key);
END $$;

-- 6. The 0634 writer, with the marketing choice copied from the evidence into the capture column. Otherwise unchanged.
CREATE OR REPLACE FUNCTION hon.record_intake_consent(p_person uuid, p_channel text, p_method text, p_evidence jsonb, p_actor uuid, p_adopt boolean DEFAULT false)
RETURNS text LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE pe hon.people; cur hon.communication_consents; prior hon.communication_consents; nxt hon.communication_consents;
  v_status text:='OPTED_IN'; v_method text:=p_method; v_source text; v_evidence jsonb:=coalesce(p_evidence,'{}'::jsonb)
    -- The wording version only where HON showed the wording to the person (website form, kiosk).
    ||CASE WHEN p_method IN ('LEAD_FORM','WALK_IN_KIOSK') AND NOT coalesce(p_evidence,'{}'::jsonb) ? 'wording' THEN jsonb_build_object('wording','IC1-2026-11-19') ELSE '{}'::jsonb END;
  v_marketing boolean:=CASE WHEN p_channel='SMS' AND p_method='LEAD_FORM' AND jsonb_typeof(p_evidence->'textMarketing')='boolean'
    THEN (p_evidence->>'textMarketing')::boolean END;
  v_req uuid:=gen_random_uuid();
BEGIN
  IF p_channel NOT IN ('EMAIL','SMS') OR p_method NOT IN ('LEAD_FORM','WALK_IN_KIOSK','FACEBOOK_LEAD_FORM','INBOUND_TEXT','STAFF_ADD','LEAD_IMPORT','STUDENT_IMPORT') THEN
    RAISE EXCEPTION 'HON intake consent input is invalid.' USING ERRCODE='22023'; END IF;
  SELECT * INTO pe FROM hon.people WHERE id=p_person;
  IF NOT FOUND THEN RETURN 'NO_PERSON'; END IF;
  IF (p_channel='EMAIL' AND coalesce(pe.email::text,'')='') OR (p_channel='SMS' AND coalesce(pe.phone_e164,'')='') THEN RETURN 'NO_ADDRESS'; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended(p_person::text||':'||p_channel,0));
  SELECT * INTO cur FROM hon.communication_consents WHERE person_id=p_person AND channel=p_channel::hon.communication_consent_channel FOR UPDATE;
  IF FOUND THEN
    IF p_adopt AND cur.status='OPTED_IN' AND cur.created_at=now()
       AND NOT EXISTS(SELECT 1 FROM hon.communication_consent_captures c WHERE c.consent_id=cur.id) THEN
      INSERT INTO hon.communication_consent_captures(organization_id,school_id,consent_id,channel,status,consent_version,method,evidence,actor_principal_id,text_marketing)
        VALUES(cur.organization_id,cur.school_id,cur.id,cur.channel,cur.status,cur.version,p_method,v_evidence,p_actor,v_marketing);
      RETURN 'ADOPTED';
    END IF;
    RETURN 'ALREADY_RECORDED';
  END IF;
  SELECT k.* INTO prior FROM hon.communication_consents k JOIN hon.people q ON q.id=k.person_id
  WHERE k.organization_id=pe.organization_id AND k.school_id=pe.school_id AND k.channel=p_channel::hon.communication_consent_channel
    AND k.status='OPTED_OUT' AND k.person_id<>p_person
    AND CASE p_channel WHEN 'EMAIL' THEN q.email=pe.email ELSE q.phone_e164=pe.phone_e164 END
  ORDER BY k.updated_at DESC, k.id LIMIT 1;
  IF prior.id IS NOT NULL THEN
    v_status:='OPTED_OUT'; v_method:='PRIOR_OPT_OUT'; v_source:='RECIPIENT'; v_marketing:=NULL;
    v_evidence:=jsonb_build_object('priorConsentId',prior.id,'intakeMethod',p_method)
      ||CASE WHEN p_method IN ('LEAD_FORM','WALK_IN_KIOSK') THEN jsonb_build_object('wording',coalesce(v_evidence->>'wording','IC1-2026-11-19')) ELSE '{}'::jsonb END;
  ELSE
    v_source:=CASE WHEN p_method IN ('LEAD_FORM','WALK_IN_KIOSK','FACEBOOK_LEAD_FORM','INBOUND_TEXT') THEN 'RECIPIENT'
      WHEN p_method IN ('LEAD_IMPORT','STUDENT_IMPORT') THEN 'IMPORT' ELSE 'STAFF' END;
  END IF;
  INSERT INTO hon.communication_consents(organization_id,school_id,person_id,channel,status,source,captured_at,updated_by_principal_id)
    VALUES(pe.organization_id,pe.school_id,p_person,p_channel::hon.communication_consent_channel,v_status::hon.communication_consent_status,
      v_source::hon.communication_consent_source,clock_timestamp(),p_actor) RETURNING * INTO nxt;
  INSERT INTO hon.communication_consent_captures(organization_id,school_id,consent_id,channel,status,consent_version,method,evidence,actor_principal_id,text_marketing)
    VALUES(nxt.organization_id,nxt.school_id,nxt.id,nxt.channel,nxt.status,nxt.version,v_method,v_evidence,p_actor,v_marketing);
  -- Identifiers only: never a contact value in audit or outbox.
  INSERT INTO hon.audit_events(organization_id,school_id,actor_principal_id,source,action_code,entity_type,entity_id,prior_state,next_state,result,request_id,correlation_id,occurred_at)
    VALUES(nxt.organization_id,nxt.school_id,p_actor,CASE WHEN v_source='RECIPIENT' AND p_method<>'INBOUND_TEXT' THEN 'INTEGRATION' ELSE 'HUMAN_UI' END,
      'communication.consent.intake_recorded','COMMUNICATION_CONSENT',nxt.id,NULL,
      jsonb_build_object('personId',p_person,'channel',p_channel,'status',v_status,'source',v_source,'method',v_method,'version',nxt.version),
      'SUCCEEDED',v_req,v_req,now());
  INSERT INTO hon.outbox_events(id,organization_id,school_id,event_type,schema_version,aggregate_type,aggregate_id,aggregate_version,correlation_id,causation_id,payload)
    VALUES(gen_random_uuid(),nxt.organization_id,nxt.school_id,'communication.consent.recorded',1,'COMMUNICATION_CONSENT',nxt.id,nxt.version,v_req,v_req,
      jsonb_build_object('personId',p_person,'channel',p_channel,'status',v_status,'source',v_source));
  RETURN v_status;
END $$;

-- 7. The deferred intake trigger: the website form branch now records the two-box choice with its proof. The other
-- branches are the 0634 body unchanged.
CREATE OR REPLACE FUNCTION hon.intake_consent_after_lead() RETURNS trigger
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE l hon.crm_leads; v hon.walkin_visits; c hon.school_conversations; ev jsonb; text_opt_in boolean;
  ans jsonb; svc boolean; mkt boolean; f hon.public_lead_forms; sname text; block jsonb; client jsonb; tx jsonb;
BEGIN
  SELECT * INTO l FROM hon.crm_leads WHERE id=NEW.id;
  IF NOT FOUND OR hon.demo_data_is_demo('crm_leads',l.id) THEN RETURN NULL; END IF;
  IF l.source_code='PUBLIC_API' THEN
    -- Only the public form submit writes a receipt for this lead in this transaction.
    IF EXISTS(SELECT 1 FROM hon.public_lead_form_receipts r WHERE r.lead_id=l.id AND r.organization_id=l.organization_id
        AND r.school_id=l.school_id AND r.transaction_id=txid_current()) THEN
      ev:=jsonb_build_object('leadId',l.id,'formId',l.attribution->'publicForm'->'id','formVersion',l.attribution->'publicForm'->'version');
      ans:=coalesce(l.attribution->'optionalAnswers','{}'::jsonb);
      svc:=coalesce(ans->'textService','false'::jsonb)='true'::jsonb; mkt:=coalesce(ans->'textMarketing','false'::jsonb)='true'::jsonb;
      text_opt_in:=coalesce(ans->'textOptIn','false'::jsonb)='true'::jsonb;
      PERFORM hon.record_intake_consent(l.primary_person_id,'EMAIL','LEAD_FORM',ev,'00000000-0000-4000-8000-000000000075');
      IF svc OR mkt THEN
        SELECT * INTO f FROM hon.public_lead_forms x WHERE x.id=(l.attribution->'publicForm'->>'id')::uuid AND x.organization_id=l.organization_id AND x.school_id=l.school_id;
        SELECT s.name INTO sname FROM hon.schools s WHERE s.id=l.school_id AND s.organization_id=l.organization_id;
        block:=hon.lead_form_text_consent(l.organization_id,l.school_id,f.public_id,sname);
        client:=CASE WHEN nullif(current_setting('app.hon_form_client',true),'') IS NOT NULL THEN current_setting('app.hon_form_client',true)::jsonb END;
        tx:=jsonb_build_object('wording',block->>'version','textService',svc,'textMarketing',mkt,
            'shown',jsonb_strip_nulls(jsonb_build_object('service',CASE WHEN svc THEN block->>'service' END,'marketing',CASE WHEN mkt THEN block->>'marketing' END)),
            'privacyUrl',block->>'privacyUrl','termsUrl',block->>'termsUrl')
          ||CASE WHEN client IS NOT NULL THEN jsonb_strip_nulls(jsonb_build_object('ip',client->>'ip','userAgent',client->>'userAgent')) ELSE '{}'::jsonb END;
        PERFORM hon.record_intake_consent(l.primary_person_id,'SMS','LEAD_FORM',ev||tx,'00000000-0000-4000-8000-000000000075');
      ELSIF text_opt_in THEN
        PERFORM hon.record_intake_consent(l.primary_person_id,'SMS','LEAD_FORM',ev||jsonb_build_object('textOptIn',true),'00000000-0000-4000-8000-000000000075');
      END IF;
    END IF;
  ELSIF l.source_code='ZERNIO_META' THEN
    IF EXISTS(SELECT 1 FROM hon.zernio_lead_receipts r WHERE r.lead_id=l.id AND r.outcome='CREATED') THEN
      ev:=jsonb_build_object('leadId',l.id,'formMappingId',l.attribution->'zernio'->'formMappingId','formMappingVersion',l.attribution->'zernio'->'formMappingVersion');
      PERFORM hon.record_intake_consent(l.primary_person_id,'EMAIL','FACEBOOK_LEAD_FORM',ev,'00000000-0000-4000-8000-00000000c050');
    END IF;
  ELSIF l.source_code='WALK_IN_KIOSK' THEN
    SELECT * INTO v FROM hon.walkin_visits x WHERE x.lead_id=l.id AND x.organization_id=l.organization_id AND x.school_id=l.school_id;
    IF v.id IS NOT NULL THEN
      ev:=jsonb_build_object('leadId',l.id,'visitId',v.id,'textOptIn',v.marketing_opt_in);
      PERFORM hon.record_intake_consent(l.primary_person_id,'EMAIL','WALK_IN_KIOSK',ev,'00000000-0000-4000-8000-000000000414',true);
      IF v.marketing_opt_in THEN
        PERFORM hon.record_intake_consent(l.primary_person_id,'SMS','WALK_IN_KIOSK',ev,'00000000-0000-4000-8000-000000000414',true);
      END IF;
    END IF;
  ELSIF l.source_code='CONVERSATION_SMS' THEN
    -- The person texted the school first: an inbound message on the conversation linked to this lead and person.
    SELECT * INTO c FROM hon.school_conversations x WHERE x.lead_id=l.id AND x.person_id=l.primary_person_id AND x.channel='SMS'
      AND x.organization_id=l.organization_id AND x.school_id=l.school_id;
    IF c.id IS NOT NULL AND EXISTS(SELECT 1 FROM hon.school_conversation_messages m WHERE m.conversation_id=c.id AND m.direction='INBOUND')
       AND EXISTS(SELECT 1 FROM hon.people p WHERE p.id=l.primary_person_id AND p.phone_e164=c.contact_address) THEN
      -- The consent comes from the person's own inbound text. The actor is attribution only, never authority (0634).
      PERFORM hon.record_intake_consent(l.primary_person_id,'SMS','INBOUND_TEXT',jsonb_build_object('leadId',l.id,'conversationId',c.id),
        nullif(current_setting('app.hon_principal_id',true),'')::uuid);
    END IF;
  END IF;
  RETURN NULL;
END $$;

-- 8. SMS blasts reach only contacts who may get marketing texts: a text agreement captured from a lead form without the
-- marketing tick counts as no consent for a blast. Everything else is the 0695 body unchanged.
CREATE OR REPLACE FUNCTION hon.school_blast_resolve(org uuid,school uuid,chan text,aud jsonb) RETURNS TABLE(person_id uuid,outcome text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
  WITH g AS (SELECT array_agg(x#>>'{}') AS groups FROM jsonb_array_elements(aud->'groups') x),
  t AS (SELECT coalesce(array_agg(lower(x#>>'{}')),'{}') AS tags FROM jsonb_array_elements(aud->'tags') x),
  current_contact AS (
    SELECT p.id FROM hon.people p
    WHERE p.organization_id=org AND p.school_id=school AND NOT hon.demo_data_is_demo('people',p.id)
      AND NOT EXISTS(SELECT 1 FROM hon.school_contact_archives ar WHERE ar.person_id=p.id AND ar.organization_id=org AND ar.school_id=school AND ar.restored_at IS NULL)
  ),
  grouped AS (
    SELECT c.id FROM current_contact c, g, t
    WHERE ('ALL_CONTACTS'=ANY(g.groups)
        OR ('ACTIVE_STUDENTS'=ANY(g.groups) AND EXISTS(SELECT 1 FROM hon.memberships m WHERE m.organization_id=org AND m.school_id=school
          AND m.participant_person_id=c.id AND m.state='ACTIVE'))
        OR ('FORMER_STUDENTS'=ANY(g.groups) AND EXISTS(SELECT 1 FROM hon.memberships m WHERE m.organization_id=org AND m.school_id=school
          AND m.participant_person_id=c.id AND m.state IN ('CANCELLED','EXPIRED'))
          AND NOT EXISTS(SELECT 1 FROM hon.memberships m WHERE m.organization_id=org AND m.school_id=school
          AND m.participant_person_id=c.id AND m.state IN ('ACTIVE','FROZEN','CANCELLATION_PENDING')))
        OR ('PROSPECTS'=ANY(g.groups) AND EXISTS(SELECT 1 FROM hon.crm_leads l WHERE l.organization_id=org AND l.school_id=school
          AND l.primary_person_id=c.id AND l.status='OPEN'))
        OR ('TRIAL'=ANY(g.groups) AND EXISTS(SELECT 1 FROM hon.crm_leads l JOIN hon.crm_appointments a ON a.crm_lead_id=l.id
          AND a.organization_id=l.organization_id AND a.school_id=l.school_id
          WHERE l.organization_id=org AND l.school_id=school AND l.primary_person_id=c.id AND l.status='OPEN'
            AND a.appointment_type='TRIAL' AND a.status IN ('SCHEDULED','COMPLETED'))))
      AND (cardinality(t.tags)=0 OR EXISTS(SELECT 1 FROM hon.contact_tags ct WHERE ct.organization_id=org AND ct.school_id=school
        AND ct.person_id=c.id AND ct.tag_key=ANY(t.tags)))
  ),
  -- The Contacts list filters (0623), with the school's own zone (UTC when it is not a known zone).
  fl AS (
    SELECT aud->'filters' AS f, statement_timestamp() AS as_of,
      coalesce((SELECT z.name FROM hon.schools s JOIN pg_timezone_names z ON z.name=s.timezone WHERE s.id=school AND s.organization_id=org),'UTC') AS tz
  ),
  facts AS MATERIALIZED (
    SELECT x.person_id,x.membership_id,x.plan_id,x.program_id,x.ends_at,
      CASE m.state WHEN 'ACTIVE' THEN 'ACTIVE' WHEN 'FROZEN' THEN 'PAUSED' WHEN 'CANCELLATION_PENDING' THEN 'CANCELLING' END AS m_state,
      CASE WHEN sp.birth_date IS NOT NULL AND sp.birth_date<=(fl.as_of AT TIME ZONE fl.tz)::date
        THEN extract(year FROM age((fl.as_of AT TIME ZONE fl.tz)::date,sp.birth_date))::integer END AS age,
      sp.id AS profile_id
    FROM fl, hon.school_contact_facts(org,school,fl.as_of) x
    LEFT JOIN hon.memberships m ON m.id=x.membership_id AND m.organization_id=org AND m.school_id=school
    LEFT JOIN hon.student_profiles sp ON sp.person_id=x.person_id AND sp.organization_id=org AND sp.school_id=school
    WHERE fl.f IS NOT NULL
  ),
  filtered AS (
    SELECT gr.id FROM grouped gr, fl WHERE fl.f IS NULL
    UNION ALL
    SELECT gr.id FROM grouped gr JOIN facts h ON h.person_id=gr.id, fl
    WHERE fl.f IS NOT NULL
      AND (NOT fl.f ? 'programId' OR h.program_id=(fl.f->>'programId')::uuid)
      AND (NOT fl.f ? 'planId' OR h.plan_id=(fl.f->>'planId')::uuid)
      AND (NOT fl.f ? 'endsWithinDays' OR (h.membership_id IS NOT NULL AND h.ends_at IS NOT NULL
        AND h.ends_at<=fl.as_of+make_interval(days=>(fl.f->>'endsWithinDays')::integer)))
      AND (NOT fl.f ? 'endsFrom' OR (h.ends_at IS NOT NULL AND (h.ends_at AT TIME ZONE fl.tz)::date>=(fl.f->>'endsFrom')::date))
      AND (NOT fl.f ? 'endsTo' OR (h.ends_at IS NOT NULL AND (h.ends_at AT TIME ZONE fl.tz)::date<=(fl.f->>'endsTo')::date))
      AND (NOT fl.f ? 'membership' OR (fl.f->>'membership'='HAS' AND h.membership_id IS NOT NULL)
        OR (fl.f->>'membership'='NONE' AND h.membership_id IS NULL) OR h.m_state=fl.f->>'membership')
      AND (NOT fl.f ? 'ageMin' OR h.age>=(fl.f->>'ageMin')::integer)
      AND (NOT fl.f ? 'ageMax' OR h.age<=(fl.f->>'ageMax')::integer)
      AND (NOT fl.f ? 'noBelt' OR NOT EXISTS(SELECT 1 FROM hon.student_curriculum_enrollments e
        JOIN hon.curriculum_ranks r ON r.id=e.current_rank_id AND r.organization_id=org AND r.school_id=school
        WHERE e.student_profile_id=h.profile_id AND e.organization_id=org AND e.school_id=school AND e.status='ACTIVE'))
      AND (NOT fl.f ? 'rankId' OR EXISTS(SELECT 1 FROM hon.student_curriculum_enrollments e
        WHERE e.student_profile_id=h.profile_id AND e.organization_id=org AND e.school_id=school AND e.status='ACTIVE'
          AND e.current_rank_id=(fl.f->>'rankId')::uuid))
  ),
  -- Hand-picked contacts, reached in addition; only current contacts of this school.
  picked AS (
    SELECT c.id FROM current_contact c
    WHERE c.id IN (SELECT (x#>>'{}')::uuid FROM jsonb_array_elements(CASE WHEN jsonb_typeof(aud->'people')='array' THEN aud->'people' ELSE '[]'::jsonb END) x)
  ),
  matched AS (
    SELECT p.* FROM hon.people p WHERE p.organization_id=org AND p.school_id=school
      AND p.id IN (SELECT id FROM filtered UNION SELECT id FROM picked)
  ),
  -- A child (a STUDENT or DEPENDENT family member with a guardian, unless a birth date shows 18 or over) is always reached
  -- through guardians, and also at their own address when they have one (consent is still checked per person; owner
  -- decision 2026-11-18). Anyone else without an address is reached through guardians if any.
  kids AS (
    SELECT m.id,
      EXISTS(SELECT 1 FROM hon.family_members s JOIN hon.family_members gm ON gm.family_id=s.family_id AND gm.organization_id=org AND gm.school_id=school
          AND gm.member_role='GUARDIAN' AND gm.person_id<>m.id
        WHERE s.person_id=m.id AND s.organization_id=org AND s.school_id=school AND s.member_role IN ('STUDENT','DEPENDENT'))
      AND NOT EXISTS(SELECT 1 FROM hon.student_profiles sp WHERE sp.person_id=m.id AND sp.organization_id=org AND sp.school_id=school
        AND sp.birth_date IS NOT NULL AND sp.birth_date<=current_date-interval '18 years') AS minor
    FROM matched m
  ),
  reach AS (
    SELECT m.id AS matched_id,m.id AS person_id FROM matched m JOIN kids k ON k.id=m.id
    WHERE hon.school_blast_address(m.phone_e164,m.email::text,chan) IS NOT NULL
    UNION
    SELECT m.id,gp.id FROM matched m JOIN kids k ON k.id=m.id
      JOIN hon.family_members s ON s.person_id=m.id AND s.organization_id=org AND s.school_id=school AND s.member_role IN ('STUDENT','DEPENDENT')
      JOIN hon.family_members gm ON gm.family_id=s.family_id AND gm.organization_id=org AND gm.school_id=school AND gm.member_role='GUARDIAN' AND gm.person_id<>m.id
      JOIN hon.people gp ON gp.id=gm.person_id AND gp.organization_id=org AND gp.school_id=school
    WHERE (k.minor OR hon.school_blast_address(m.phone_e164,m.email::text,chan) IS NULL)
      AND hon.school_blast_address(gp.phone_e164,gp.email::text,chan) IS NOT NULL AND NOT hon.demo_data_is_demo('people',gp.id)
      AND NOT EXISTS(SELECT 1 FROM hon.school_contact_archives ar WHERE ar.person_id=gp.id AND ar.organization_id=org AND ar.school_id=school AND ar.restored_at IS NULL)
  ),
  recipients AS (
    SELECT DISTINCT r.person_id,hon.school_blast_address(p.phone_e164,p.email::text,chan) AS address,
      EXISTS(SELECT 1 FROM hon.communication_consents k WHERE k.organization_id=org AND k.school_id=school AND k.person_id=r.person_id
        AND k.channel::text=chan AND k.status='OPTED_IN'
        -- TX1 (0728): a lead form text agreement without the marketing tick is service texts only.
        AND NOT (chan='SMS' AND EXISTS(SELECT 1 FROM hon.communication_consent_captures cc WHERE cc.consent_id=k.id AND cc.text_marketing IS FALSE))) AS consent
    FROM reach r JOIN hon.people p ON p.id=r.person_id AND p.organization_id=org AND p.school_id=school
  ),
  ranked AS (SELECT r.*,row_number() OVER (PARTITION BY r.address ORDER BY r.consent DESC,r.person_id) AS n FROM recipients r)
  SELECT r.person_id,CASE WHEN r.n>1 THEN 'DUPLICATE_ADDRESS' WHEN NOT r.consent THEN 'NO_CONSENT' ELSE 'QUEUED' END FROM ranked r
  UNION ALL
  SELECT m.id,'NO_ADDRESS' FROM matched m WHERE NOT EXISTS(SELECT 1 FROM reach r WHERE r.matched_id=m.id)
$$;

-- ACL: one new runtime entry point (submit with client facts); every new helper stays migration-owner only.
DO $$ DECLARE r text; f text;
BEGIN
  FOREACH f IN ARRAY ARRAY['hon.lead_form_text_wording(text,text)','hon.lead_form_policy_base(uuid,uuid,text)',
      'hon.lead_form_text_consent(uuid,uuid,text,text)','hon.submit_public_form_with_client(text,jsonb,text,jsonb)',
      'hon.record_intake_consent(uuid,text,text,jsonb,uuid,boolean)','hon.intake_consent_after_lead()',
      'hon.school_blast_resolve(uuid,uuid,text,jsonb)','hon.validate_public_form_submission(jsonb,jsonb)'] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC',f);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker','hon_communication_worker','hon_automation_worker') LOOP
      EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I',f,r); END LOOP;
  END LOOP;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='hon_runtime') THEN
    GRANT EXECUTE ON FUNCTION hon.submit_public_form_with_client(text,jsonb,text,jsonb) TO hon_runtime;
  END IF;
END $$;

COMMIT;
