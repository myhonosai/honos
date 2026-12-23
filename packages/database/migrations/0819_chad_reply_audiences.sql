BEGIN;

-- 0819 (allocated by the coordinator 2026-12-23, after 0818): Chad tells new leads from members.
-- Owner ask: David, 2026-12-23 09:30Z, "one agent for new leads, one for internal, or a way for the current one to know new
-- lead vs current members and really understand questions". Spec: docs/architecture/CONVERSATION_AI_AUDIENCES.md.
--
--   A1  Who is texting: NEW (web chat, or an SMS conversation with no linked person), MEMBER (linked person is the participant
--       or the billing account's responsible person of an ACTIVE, FROZEN or CANCELLATION_PENDING membership of this school),
--       PAST_MEMBER (only CANCELLED or EXPIRED ones), otherwise LEAD.
--   A2  Two groups per school: leads (NEW, LEAD, PAST_MEMBER) and members (MEMBER). Each has a mode FOLLOW (the 0420 channel
--       mode, the default), ASSIST (never sends on its own) or OFF (no turn, AUDIENCE_OFF) and optional instructions (600).
--       A group can only make Chad do less than the channel mode. Record re-checks it (AUDIENCE_LIMITED keeps a draft).
--   A3  Chad's request adds contact {type, instructions} and up to 6 earlier messages of the same thread from the last
--       14 days (200 characters each). No name or other CRM data. The request stays within 10,000 bytes.
--   A4  claim_chad_replies and record_chad_reply are replaced with the steps above; every 0814 rule stays.
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname=current_user AND (rolsuper OR rolbypassrls)
    AND rolname NOT IN ('hon_runtime','anon','authenticated','service_role')) THEN RAISE EXCEPTION 'Trusted migration owner required'; END IF;
  IF to_regclass('hon.chad_reply_turns') IS NULL OR to_regclass('hon.chad_reply_audiences') IS NOT NULL THEN
    RAISE EXCEPTION '0819 requires 0814 and applies once';
  END IF;
END $$;

CREATE TABLE hon.chad_reply_audiences (
  school_id uuid PRIMARY KEY,
  organization_id uuid NOT NULL,
  leads_mode text NOT NULL DEFAULT 'FOLLOW' CHECK (leads_mode IN ('FOLLOW','ASSIST','OFF')),
  leads_instructions text CHECK (leads_instructions IS NULL OR hon.conversation_ai_text_ok(leads_instructions,600)),
  members_mode text NOT NULL DEFAULT 'FOLLOW' CHECK (members_mode IN ('FOLLOW','ASSIST','OFF')),
  members_instructions text CHECK (members_instructions IS NULL OR hon.conversation_ai_text_ok(members_instructions,600)),
  version integer NOT NULL DEFAULT 1 CHECK (version>=1),
  updated_by_principal_id uuid NOT NULL REFERENCES hon.principals(id) ON DELETE RESTRICT,
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  FOREIGN KEY (school_id,organization_id) REFERENCES hon.schools(id,organization_id) ON DELETE RESTRICT
);
CREATE FUNCTION hon.guard_chad_reply_audiences() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,hon AS $$
BEGIN
  IF TG_OP IN ('DELETE','TRUNCATE') THEN RAISE EXCEPTION 'CHAD_REPLY_HISTORY_IMMUTABLE' USING ERRCODE='55000'; END IF;
  IF NEW.organization_id<>OLD.organization_id OR NEW.school_id<>OLD.school_id THEN RAISE EXCEPTION 'CHAD_REPLY_SCOPE_IMMUTABLE' USING ERRCODE='55000'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER chad_reply_audiences_guard BEFORE UPDATE OR DELETE ON hon.chad_reply_audiences FOR EACH ROW EXECUTE FUNCTION hon.guard_chad_reply_audiences();
CREATE TRIGGER chad_reply_audiences_no_truncate BEFORE TRUNCATE ON hon.chad_reply_audiences FOR EACH STATEMENT EXECUTE FUNCTION hon.guard_chad_reply_audiences();
ALTER TABLE hon.chad_reply_audiences ENABLE ROW LEVEL SECURITY; ALTER TABLE hon.chad_reply_audiences FORCE ROW LEVEL SECURITY;

-- What Chad was told about the sender (NULL for 0814 turns and skipped messages).
ALTER TABLE hon.chad_reply_turns ADD COLUMN audience text CHECK (audience IS NULL OR audience IN ('NEW','LEAD','MEMBER','PAST_MEMBER'));

-- A1
CREATE FUNCTION hon.chad_reply_audience(p_conversation uuid) RETURNS text LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
  SELECT CASE
    WHEN c.channel<>'SMS' OR c.person_id IS NULL THEN 'NEW'
    WHEN EXISTS(SELECT 1 FROM hon.memberships m JOIN hon.billing_accounts b ON b.id=m.billing_account_id
      WHERE m.organization_id=c.organization_id AND m.school_id=c.school_id AND m.state IN ('ACTIVE','FROZEN','CANCELLATION_PENDING')
        AND (m.participant_person_id=c.person_id OR b.responsible_person_id=c.person_id)) THEN 'MEMBER'
    WHEN EXISTS(SELECT 1 FROM hon.memberships m JOIN hon.billing_accounts b ON b.id=m.billing_account_id
      WHERE m.organization_id=c.organization_id AND m.school_id=c.school_id AND m.state IN ('CANCELLED','EXPIRED')
        AND (m.participant_person_id=c.person_id OR b.responsible_person_id=c.person_id)) THEN 'PAST_MEMBER'
    ELSE 'LEAD' END
  FROM hon.school_conversations c WHERE c.id=p_conversation
$$;

-- A2: the group's mode; FOLLOW when nothing is set or the sender is not known (0814 turns).
CREATE FUNCTION hon.chad_reply_audience_mode(p_org uuid, p_school uuid, p_audience text) RETURNS text LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
  SELECT coalesce((SELECT CASE WHEN p_audience='MEMBER' THEN a.members_mode ELSE a.leads_mode END
    FROM hon.chad_reply_audiences a WHERE a.school_id=p_school AND a.organization_id=p_org AND p_audience IS NOT NULL),'FOLLOW')
$$;

-- A3: what the worker sends to the model for one inbound message.
CREATE FUNCTION hon.chad_reply_request(p_org uuid, p_school uuid, p_conversation uuid, p_message uuid, p_question text, p_audience text)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE a hon.chad_reply_audiences; i hon.school_conversation_messages; recent jsonb; req jsonb; n integer; cap constant integer := 10000;
BEGIN
  SELECT * INTO a FROM hon.chad_reply_audiences x WHERE x.school_id=p_school AND x.organization_id=p_org;
  SELECT * INTO STRICT i FROM hon.school_conversation_messages x WHERE x.id=p_message AND x.conversation_id=p_conversation;
  SELECT coalesce(jsonb_agg(jsonb_build_object('from',CASE WHEN z.direction='INBOUND' THEN 'contact' ELSE 'school' END,'text',left(z.body,200))
      ORDER BY z.occurred_at,z.id),'[]'::jsonb) INTO recent
    FROM (SELECT y.* FROM hon.school_conversation_messages y WHERE y.conversation_id=p_conversation AND (y.occurred_at,y.id)<(i.occurred_at,i.id)
      AND y.occurred_at>i.occurred_at-interval '14 days' AND btrim(y.body)<>'' ORDER BY y.occurred_at DESC,y.id DESC LIMIT 6) z;
  req := jsonb_build_object('question',p_question,
    'contact',jsonb_build_object('type',coalesce(p_audience,'NEW'),'instructions',CASE WHEN p_audience='MEMBER' THEN a.members_instructions ELSE a.leads_instructions END),
    'recent',recent,'school',hon.conversation_ai_test_facts(p_org,p_school));
  IF octet_length(convert_to(req::text,'UTF8'))>cap THEN req := jsonb_set(req,'{school,documents}','[]'::jsonb); END IF;
  IF octet_length(convert_to(req::text,'UTF8'))>cap THEN req := jsonb_set(req,'{school,articles}','[]'::jsonb); END IF;
  -- Then the oldest earlier messages, then the oldest school answers (listed last).
  WHILE octet_length(convert_to(req::text,'UTF8'))>cap AND jsonb_array_length(req->'recent')>0 LOOP req := req #- '{recent,0}'; END LOOP;
  n := jsonb_array_length(req->'school'->'answers');
  WHILE octet_length(convert_to(req::text,'UTF8'))>cap AND n>0 LOOP n := n-1; req := req #- ARRAY['school','answers',n::text]; END LOOP;
  IF octet_length(convert_to(req::text,'UTF8'))>cap THEN req := jsonb_set(req,'{contact,instructions}','null'::jsonb); END IF;
  RETURN req;
END $$;

-- Staff: the two groups' settings (conversation.read) and changing them (conversation.ai.configure).
CREATE FUNCTION hon.chad_reply_audiences_json(a hon.chad_reply_audiences) RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
  SELECT jsonb_build_object(
    'leads',jsonb_build_object('mode',coalesce(a.leads_mode,'FOLLOW'),'instructions',a.leads_instructions),
    'members',jsonb_build_object('mode',coalesce(a.members_mode,'FOLLOW'),'instructions',a.members_instructions),
    'updatedAt',hon.conversation_time(a.updated_at),'version',coalesce(a.version,0))
$$;

CREATE FUNCTION hon.read_chad_reply_audiences(subject text) RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE actor uuid := hon.require_conversation_ai_actor(subject,false); a hon.chad_reply_audiences;
BEGIN
  SELECT * INTO a FROM hon.chad_reply_audiences x WHERE x.school_id=hon.current_school_id() AND x.organization_id=hon.current_organization_id();
  RETURN hon.chad_reply_audiences_json(a);
END $$;

-- p = {expectedVersion, leads: {mode, instructions}, members: {mode, instructions}}; instructions is a string or null.
CREATE FUNCTION hon.set_chad_reply_audiences(subject text, p jsonb, p_key text, p_request uuid, p_correlation uuid) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE actor uuid := hon.require_conversation_ai_actor(subject,true); org uuid := hon.current_organization_id(); school uuid := hon.current_school_id();
  a hon.chad_reply_audiences; found_row boolean; prior jsonb; result jsonb; g text;
BEGIN
  IF NOT hon.membership_command_args_ok(subject,p_key,p_request,p_correlation) OR p_key ~ '[[:cntrl:]]'
    OR NOT p ? 'expectedVersion' OR NOT hon.conversation_input_ok(p-'expectedVersion',ARRAY['leads','members'],ARRAY[]::text[])
    OR jsonb_typeof(p->'expectedVersion')<>'number' OR NOT (p->>'expectedVersion' ~ '^(0|[1-9][0-9]{0,8})$') THEN
    RAISE EXCEPTION 'VALIDATION_FAILED' USING ERRCODE='22023';
  END IF;
  FOREACH g IN ARRAY ARRAY['leads','members'] LOOP
    IF jsonb_typeof(p->g)<>'object' OR (SELECT array_agg(k ORDER BY k) FROM jsonb_object_keys(p->g) k) IS DISTINCT FROM ARRAY['instructions','mode']
      OR jsonb_typeof(p->g->'mode')<>'string' OR p->g->>'mode' NOT IN ('FOLLOW','ASSIST','OFF')
      OR jsonb_typeof(p->g->'instructions') NOT IN ('string','null')
      OR (jsonb_typeof(p->g->'instructions')='string' AND NOT hon.conversation_ai_text_ok(p->g->>'instructions',600)) THEN
      RAISE EXCEPTION 'VALIDATION_FAILED' USING ERRCODE='22023';
    END IF;
  END LOOP;
  result := hon.conversation_command_begin(actor,p_key,encode(sha256(convert_to('conversation.ai.audiences:'||p::text,'UTF8')),'hex'));
  IF result IS NOT NULL THEN PERFORM hon.require_conversation_ai_actor(subject,true); RETURN jsonb_build_object('receipt',result,'replayed',true); END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('chad-reply-audiences:'||school::text,0));
  SELECT * INTO a FROM hon.chad_reply_audiences x WHERE x.school_id=school AND x.organization_id=org FOR UPDATE;
  found_row := FOUND;
  IF (CASE WHEN found_row THEN a.version ELSE 0 END)<>(p->>'expectedVersion')::integer THEN RAISE EXCEPTION 'CONVERSATION_VERSION_CONFLICT' USING ERRCODE='40001'; END IF;
  prior := CASE WHEN found_row THEN jsonb_build_object('leads',a.leads_mode,'members',a.members_mode,'version',a.version) END;
  INSERT INTO hon.chad_reply_audiences(school_id,organization_id,leads_mode,leads_instructions,members_mode,members_instructions,updated_by_principal_id)
    VALUES(school,org,p->'leads'->>'mode',p->'leads'->>'instructions',p->'members'->>'mode',p->'members'->>'instructions',actor)
  ON CONFLICT (school_id) DO UPDATE SET leads_mode=EXCLUDED.leads_mode,leads_instructions=EXCLUDED.leads_instructions,
    members_mode=EXCLUDED.members_mode,members_instructions=EXCLUDED.members_instructions,version=hon.chad_reply_audiences.version+1,
    updated_by_principal_id=actor,updated_at=clock_timestamp()
  RETURNING * INTO a;
  result := jsonb_build_object('audiences',hon.chad_reply_audiences_json(a));
  PERFORM hon.conversation_ai_finish(actor,p_key,'CHAD_REPLY_AUDIENCES',school,a.version,'conversation.ai.audiences.update',prior,
    jsonb_build_object('leads',a.leads_mode,'members',a.members_mode,'version',a.version),'conversation.ai.audiences.updated',result,p_request,p_correlation);
  PERFORM hon.require_conversation_ai_actor(subject,true);
  RETURN jsonb_build_object('receipt',result,'replayed',false);
END $$;

-- ---------------------------------------------------------------------------------------------------------------
-- A4: claim and record with the audience step (bodies otherwise as 0814).
-- ---------------------------------------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION hon.claim_chad_replies(p_limit integer) RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE r record; t hon.chad_reply_turns%ROWTYPE; v_mode text; pid uuid; plan uuid; inv jsonb; v_out jsonb := '[]'::jsonb; n integer := 0; why text; aud text; amode text;
BEGIN
  IF p_limit IS NULL OR p_limit NOT BETWEEN 1 AND 50 THEN RAISE EXCEPTION 'CHAD_REPLY_INVALID' USING ERRCODE='22023'; END IF;
  FOR r IN SELECT x.* FROM hon.chad_reply_turns x WHERE x.status='WORKING' AND x.updated_at<clock_timestamp()-interval '2 minutes' ORDER BY x.updated_at LIMIT 50 FOR UPDATE SKIP LOCKED LOOP
    PERFORM hon.chad_reply_scope(r.organization_id,r.school_id);
    PERFORM hon.ai_text_planning_reference(r.proposal_id,NULL);
    IF (SELECT status FROM hon.ai_text_proposals WHERE id=r.proposal_id) IN ('UNKNOWN','FAILED','BLOCKED','CONFIGURATION_REQUIRED','PENDING') THEN
      UPDATE hon.chad_reply_turns SET status='FAILED',reason='PROVIDER_UNKNOWN',updated_at=clock_timestamp() WHERE id=r.id RETURNING * INTO t;
      PERFORM hon.chad_reply_audit(t,'chad.reply.failed','FAILED');
    END IF;
  END LOOP;
  FOR r IN SELECT m.id AS message_id, m.body, m.occurred_at, c.id AS conversation_id, c.organization_id, c.school_id, c.channel
    FROM hon.school_conversation_messages m JOIN hon.school_conversations c ON c.id=m.conversation_id
    WHERE m.direction='INBOUND' AND c.channel IN ('SMS','WEB_CHAT') AND m.occurred_at>clock_timestamp()-interval '10 minutes'
      AND NOT EXISTS(SELECT 1 FROM hon.chad_reply_turns x WHERE x.inbound_message_id=m.id)
      AND hon.chad_reply_mode(c.organization_id,c.school_id,c.channel) IS NOT NULL
    ORDER BY m.occurred_at, m.id LIMIT 200 LOOP
    EXIT WHEN n>=p_limit;
    -- One message's unexpected error skips that message only; it never rolls back the claim for other schools.
    BEGIN
    PERFORM hon.chad_reply_scope(r.organization_id,r.school_id);
    -- The conversation lock serializes this with staff replies and with record.
    PERFORM 1 FROM hon.school_conversations WHERE id=r.conversation_id FOR UPDATE;
    CONTINUE WHEN EXISTS(SELECT 1 FROM hon.chad_reply_turns x WHERE x.inbound_message_id=r.message_id);
    v_mode := hon.chad_reply_mode(r.organization_id,r.school_id,r.channel);
    why := CASE
      WHEN v_mode IS NULL THEN 'OFF'
      WHEN hon.chad_reply_keyword(r.body) THEN 'KEYWORD'
      WHEN EXISTS(SELECT 1 FROM hon.school_conversation_messages y WHERE y.conversation_id=r.conversation_id AND y.direction='INBOUND'
        AND (y.occurred_at,y.id)>(r.occurred_at,r.message_id)) THEN 'SUPERSEDED'
      WHEN coalesce((SELECT st.needs_staff FROM hon.chad_reply_state st WHERE st.conversation_id=r.conversation_id),false) THEN 'NEEDS_STAFF'
      WHEN (SELECT count(*) FROM hon.chad_reply_turns x WHERE x.conversation_id=r.conversation_id AND x.proposal_id IS NOT NULL
        AND x.created_at>clock_timestamp()-interval '1 hour')>=10 THEN 'CONVERSATION_LIMIT'
      WHEN (SELECT count(*) FROM hon.chad_reply_turns x WHERE x.organization_id=r.organization_id AND x.school_id=r.school_id AND x.proposal_id IS NOT NULL
        AND x.created_at>clock_timestamp()-interval '1 day')>=300 THEN 'SCHOOL_LIMIT'
      WHEN hon.ai_spend_allowed(r.organization_id,r.school_id,clock_timestamp(),'AGENT_INFERENCE') IS NOT NULL THEN 'AI_SPEND_STOPPED'
    END;
    -- 0819: who is texting decides the group setting, which can only make Chad do less than the channel mode.
    IF why IS NULL THEN
      aud := hon.chad_reply_audience(r.conversation_id);
      amode := hon.chad_reply_audience_mode(r.organization_id,r.school_id,aud);
      IF amode='OFF' THEN why := 'AUDIENCE_OFF'; ELSIF amode='ASSIST' THEN v_mode := 'ASSIST'; END IF;
    END IF;
    IF why IS NOT NULL THEN
      PERFORM hon.chad_reply_skip(r.organization_id,r.school_id,r.conversation_id,r.message_id,r.channel,v_mode,why);
      IF why IN ('CONVERSATION_LIMIT','SCHOOL_LIMIT') THEN PERFORM hon.chad_reply_mark_staff(r.conversation_id); END IF;
      CONTINUE;
    END IF;
    pid := hon.ai_text_begin('CONVERSATION_REPLY',NULL,'chad-reply:'||r.message_id::text,r.message_id,NULL,jsonb_build_object('question',left(r.body,500)));
    INSERT INTO hon.chad_reply_turns(organization_id,school_id,conversation_id,inbound_message_id,channel,mode,proposal_id,status,audience)
      VALUES(r.organization_id,r.school_id,r.conversation_id,r.message_id,r.channel,v_mode,pid,'WORKING',aud) RETURNING * INTO t;
    plan := hon.chad_reply_plan(pid);
    inv := hon.ai_text_prepare(pid,NULL,plan,true,NULL);
    IF inv IS NULL THEN
      UPDATE hon.chad_reply_turns SET status='FAILED',reason=coalesce((SELECT reason FROM hon.ai_text_proposals WHERE id=pid),'NO_ELIGIBLE_ROUTE'),
        updated_at=clock_timestamp() WHERE id=t.id RETURNING * INTO t;
      PERFORM hon.chad_reply_audit(t,'chad.reply.failed','FAILED');
      CONTINUE;
    END IF;
    PERFORM hon.chad_reply_audit(t,'chad.reply.started','SUCCEEDED');
    v_out := v_out || jsonb_build_array(inv || jsonb_build_object('turnId',t.id,'request',
      hon.chad_reply_request(r.organization_id,r.school_id,r.conversation_id,r.message_id,left(r.body,500),aud)::text));
    n := n+1;
    EXCEPTION WHEN OTHERS THEN
      BEGIN
        PERFORM hon.chad_reply_scope(r.organization_id,r.school_id);
        PERFORM hon.chad_reply_skip(r.organization_id,r.school_id,r.conversation_id,r.message_id,r.channel,NULL,'CLAIM_ERROR');
      EXCEPTION WHEN OTHERS THEN NULL; -- left unclaimed; tried again on the next tick while it is under 10 minutes old
      END;
    END;
  END LOOP;
  RETURN v_out;
END $$;

CREATE OR REPLACE FUNCTION hon.record_chad_reply(p_turn uuid, p_result jsonb) RETURNS text LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE t hon.chad_reply_turns%ROWTYPE; c hon.school_conversations; inbound hon.school_conversation_messages; s hon.school_conversation_ai_settings;
  answer jsonb; problems jsonb := '[]'::jsonb; recorded text; v_reply text; why text; handoff boolean := false; facts text; cap integer;
  pe hon.people; cm uuid; m hon.school_conversation_messages; ws hon.school_web_chat_sessions;
BEGIN
  SELECT * INTO t FROM hon.chad_reply_turns WHERE id=p_turn FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'CHAD_REPLY_NOT_FOUND' USING ERRCODE='P0002'; END IF;
  IF t.status<>'WORKING' THEN RETURN t.status; END IF;
  IF p_result IS NULL OR jsonb_typeof(p_result)<>'object'
    OR coalesce((SELECT array_agg(x ORDER BY x) FROM jsonb_object_keys(p_result) x), ARRAY[]::text[]) <> ARRAY['answer','usage'] THEN
    RAISE EXCEPTION 'INVALID_AI_TEXT_RESULT' USING ERRCODE='22023';
  END IF;
  PERFORM hon.chad_reply_scope(t.organization_id,t.school_id);
  answer := p_result->'answer';
  IF NOT hon.conversation_ai_test_answer_ok(answer) THEN
    answer := jsonb_build_object('reply','','needsStaff',true); problems := to_jsonb(ARRAY['The answer was not a reply.'::text]);
  ELSE
    answer := jsonb_build_object('reply',btrim(answer->>'reply'),'needsStaff',answer->'needsStaff');
  END IF;
  recorded := hon.ai_text_record(t.proposal_id,NULL,p_result->'usage',answer,problems);
  IF recorded<>'RESULT_RECORDED' THEN
    UPDATE hon.chad_reply_turns SET status='FAILED',reason=CASE recorded WHEN 'FAILED' THEN 'RESULT_BUDGET_EXCEEDED' ELSE 'RESULT_INVALID' END,
      updated_at=clock_timestamp() WHERE id=t.id RETURNING * INTO t;
    PERFORM hon.chad_reply_audit(t,'chad.reply.failed','FAILED');
    RETURN t.status;
  END IF;
  v_reply := answer->>'reply';
  -- Everything below is decided under the conversation lock, in this transaction (R5).
  SELECT * INTO STRICT c FROM hon.school_conversations WHERE id=t.conversation_id FOR UPDATE;
  PERFORM 1 FROM hon.chad_reply_state WHERE conversation_id=c.id FOR UPDATE;
  SELECT * INTO STRICT inbound FROM hon.school_conversation_messages WHERE id=t.inbound_message_id;
  SELECT * INTO s FROM hon.school_conversation_ai_settings x WHERE x.organization_id=t.organization_id AND x.school_id=t.school_id;
  IF EXISTS(SELECT 1 FROM hon.school_conversation_messages y WHERE y.conversation_id=c.id AND y.direction='INBOUND'
      AND (y.occurred_at,y.id)>(inbound.occurred_at,inbound.id)) THEN
    UPDATE hon.chad_reply_turns SET status='SKIPPED',reason='SUPERSEDED',reply=nullif(v_reply,''),updated_at=clock_timestamp() WHERE id=t.id RETURNING * INTO t;
    PERFORM hon.chad_reply_audit(t,'chad.reply.skipped','FAILED');
    RETURN t.status;
  END IF;
  facts := hon.conversation_ai_test_facts(t.organization_id,t.school_id)::text;
  cap := CASE t.channel WHEN 'SMS' THEN coalesce(s.sms_max_chars,500) ELSE least(coalesce(s.chat_max_chars,900),1000) END;
  why := CASE
    WHEN hon.chad_reply_mode(t.organization_id,t.school_id,t.channel) IS DISTINCT FROM 'AUTOMATIC' THEN 'NOT_AUTOMATIC'
    WHEN hon.chad_reply_audience_mode(t.organization_id,t.school_id,t.audience)<>'FOLLOW' THEN 'AUDIENCE_LIMITED'
    WHEN NOT hon.ai_auto_send_on() THEN 'AUTO_SEND_OFF'
    WHEN (answer->>'needsStaff')::boolean THEN 'NEEDS_STAFF'
    WHEN EXISTS(SELECT 1 FROM unnest(coalesce(s.handoff_words,ARRAY[]::text[])) w WHERE hon.chad_reply_words(inbound.body) LIKE '%'||hon.chad_reply_words(w)||'%') THEN 'HANDOFF_WORD'
    WHEN hon.chad_reply_staff_active(c.id) THEN 'STAFF_TAKEOVER'
    WHEN length(v_reply)>cap THEN 'TOO_LONG'
    WHEN hon.chad_reply_guard(v_reply,facts) IS NOT NULL THEN 'GUARD_'||hon.chad_reply_guard(v_reply,facts)
    WHEN (SELECT count(*) FROM hon.school_conversation_messages y WHERE y.conversation_id=c.id AND y.author_kind='AI'
      -- Counted from the last staff message or the last hand-back, whichever is later, so a hand-back restarts Chad.
      AND y.occurred_at>coalesce(greatest((SELECT max(z.occurred_at) FROM hon.school_conversation_messages z WHERE z.conversation_id=c.id AND z.author_kind='STAFF'),
        (SELECT st.handed_back_at FROM hon.chad_reply_state st WHERE st.conversation_id=c.id)),'-infinity'::timestamptz))>=5 THEN 'STREAK'
  END;
  IF why IS NULL AND t.channel='SMS' THEN
    IF c.person_id IS NULL THEN why := 'NOT_LINKED';
    ELSE
      SELECT * INTO pe FROM hon.people x WHERE x.id=c.person_id FOR SHARE;
      IF pe.phone_e164 IS DISTINCT FROM c.contact_address THEN why := 'ADDRESS_MISMATCH';
      ELSIF EXISTS(SELECT 1 FROM hon.student_profiles sp WHERE sp.person_id=pe.id AND sp.birth_date>current_date-interval '18 years') THEN why := 'MINOR';
      ELSIF NOT EXISTS(SELECT 1 FROM hon.school_text_senders x WHERE x.school_id=c.school_id AND x.status='ACTIVE') THEN why := 'NO_SENDER';
      ELSIF (SELECT k.status::text FROM hon.communication_consents k WHERE k.person_id=pe.id AND k.channel='SMS' FOR SHARE) IS DISTINCT FROM 'OPTED_IN' THEN why := 'NO_CONSENT';
      END IF;
    END IF;
  ELSIF why IS NULL THEN
    SELECT * INTO ws FROM hon.school_web_chat_sessions x WHERE x.conversation_id=c.id;
    IF ws.id IS NULL OR NOT hon.school_web_chat_live(ws.website_id) THEN why := 'CHAT_OFF'; END IF;
  END IF;
  IF why IS NOT NULL THEN
    handoff := why IN ('NEEDS_STAFF','HANDOFF_WORD','STREAK') OR why LIKE 'GUARD_%';
    IF handoff THEN PERFORM hon.chad_reply_mark_staff(c.id); END IF;
    UPDATE hon.chad_reply_turns SET status=CASE WHEN v_reply='' THEN 'SKIPPED' ELSE 'DRAFT' END,reason=why,reply=nullif(v_reply,''),updated_at=clock_timestamp()
      WHERE id=t.id RETURNING * INTO t;
    PERFORM hon.chad_reply_audit(t,'chad.reply.drafted','SUCCEEDED');
    RETURN t.status;
  END IF;
  IF t.channel='SMS' THEN
    INSERT INTO hon.communication_messages(organization_id,school_id,recipient_person_id,channel,content,lifecycle,created_by_principal_id,queued_by_principal_id,origin_kind,origin_id)
      VALUES(c.organization_id,c.school_id,pe.id,'SMS',v_reply,'QUEUED',hon.chad_reply_actor(),hon.chad_reply_actor(),'CONVERSATION_AI',t.id) RETURNING id INTO cm;
  END IF;
  INSERT INTO hon.school_conversation_messages(conversation_id,organization_id,school_id,direction,author_kind,body,communication_message_id,author_principal_id,occurred_at)
    VALUES(c.id,c.organization_id,c.school_id,'OUTBOUND','AI',v_reply,cm,hon.chad_reply_actor(),clock_timestamp()) RETURNING * INTO m;
  UPDATE hon.school_conversations x SET last_message_at=greatest(x.last_message_at,m.occurred_at),version=x.version+1,updated_at=clock_timestamp() WHERE x.id=c.id;
  UPDATE hon.chad_reply_turns SET status='SENT',reply=v_reply,outbound_message_id=m.id,updated_at=clock_timestamp() WHERE id=t.id RETURNING * INTO t;
  PERFORM hon.ai_text_close(t.proposal_id,NULL,'APPLIED');
  PERFORM hon.chad_reply_audit(t,'chad.reply.sent','SUCCEEDED');
  INSERT INTO hon.outbox_events(organization_id,school_id,event_type,schema_version,aggregate_type,aggregate_id,aggregate_version,correlation_id,causation_id,payload)
    VALUES(c.organization_id,c.school_id,'conversation.reply.queued',1,'SCHOOL_CONVERSATION',c.id,c.version+1,
      nullif(current_setting('app.hon_request_id',true),'')::uuid,nullif(current_setting('app.hon_request_id',true),'')::uuid,
      jsonb_build_object('conversationId',c.id,'messageId',m.id,'communicationMessageId',cm,'channel',t.channel,'author','AI'));
  RETURN t.status;
END $$;
-- Privileges: deny first; two staff entry points. The replaced worker functions keep their 0814 grants.
DO $$ DECLARE r text; f regprocedure; BEGIN
  REVOKE ALL ON TABLE hon.chad_reply_audiences FROM PUBLIC;
  FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_communication_worker','hon_outbox_worker') LOOP
    EXECUTE format('REVOKE ALL ON TABLE hon.chad_reply_audiences FROM %I',r);
  END LOOP;
  FOREACH f IN ARRAY ARRAY['hon.guard_chad_reply_audiences()','hon.chad_reply_audience(uuid)','hon.chad_reply_audience_mode(uuid,uuid,text)',
    'hon.chad_reply_request(uuid,uuid,uuid,uuid,text,text)','hon.chad_reply_audiences_json(hon.chad_reply_audiences)',
    'hon.read_chad_reply_audiences(text)','hon.set_chad_reply_audiences(text,jsonb,text,uuid,uuid)']::regprocedure[] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC',f);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_communication_worker','hon_outbox_worker') LOOP
      EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I',f,r);
    END LOOP;
  END LOOP;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='hon_runtime') THEN
    GRANT EXECUTE ON FUNCTION hon.read_chad_reply_audiences(text), hon.set_chad_reply_audiences(text,jsonb,text,uuid,uuid) TO hon_runtime;
  END IF;
END $$;

COMMIT;
