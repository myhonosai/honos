BEGIN;

-- 0814 (allocated by the coordinator 2026-12-20, after 0813): Chad answers incoming texts and website chat.
-- Owner decision: David, 2026-12-20 08:30Z, "Yes, build it next" on automatic AI replies to incoming texts and web chat.
-- Spec: docs/architecture/CONVERSATION_AI_AUTO_REPLY.md (CA2b of CONVERSATION_AI.md §7.4/§7.7, with the design read
-- changes of 2026-12-20). Function names avoid conversation, web_chat and school_ai_ (other proofs count those names).
--
--   R1  A turn starts only from a new inbound SMS or WEB_CHAT message (last 10 minutes) while the HQ program switch is LIVE,
--       the school setting is enabled with that channel ASSIST or AUTOMATIC, the owner who enabled it still holds
--       conversation.ai.configure, the organization has a live Complete plan, and S4 allows spend. One turn per message.
--   R2  No turn: carrier keywords, a newer inbound message (SUPERSEDED), a conversation marked needs staff, the per
--       conversation limit (10 an hour) and the per school limit (300 a day); the two limits also mark needs staff.
--   R3  Spend: one CONVERSATION_REPLY proposal on the shared 0550 caller (WORKER, no requester). The worker planner checks
--       what plan_ai_invocation checks (work item, organization ceiling, ai_select_text_route) and audits as SYSTEM under
--       the fixed principal "Chad (AI)", which has no membership, permission or grant. 011 pins plan_ai_invocation's body.
--   R4  Facts: the school's own knowledge only (0687 reader), never CRM or person data. Answer {reply, needsStaff}.
--   R5  Send (only when every check passes, under the conversation lock): mode AUTOMATIC, the 0813 owner switch on, the
--       program still LIVE, no staff takeover, no newer inbound, needsStaff false, no hand-off word, within the channel
--       length cap, the outbound guard (no links, no other phone numbers or emails, no money or percent not in the facts),
--       fewer than 5 AI replies in a row, not a student under 18, and for SMS a linked person, the same number, an active
--       sender and SMS consent. Otherwise the reply is kept as a suggested reply (DRAFT); hand-off reasons mark needs staff.
--   R6  Takeover: STAFF while the state row says so, or once a STAFF message follows the last hand-back. STAFF stops
--       automatic sending only; suggested replies continue. Staff commands: take over, hand back, clear needs staff, dismiss.
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname=current_user AND (rolsuper OR rolbypassrls)
    AND rolname NOT IN ('hon_runtime','anon','authenticated','service_role')) THEN RAISE EXCEPTION 'Trusted migration owner required'; END IF;
  IF to_regprocedure('hon.ai_auto_send_on()') IS NULL OR to_regprocedure('hon.conversation_ai_test_facts(uuid,uuid)') IS NULL
    OR to_regprocedure('hon.reply_school_conversation(text,jsonb,text,uuid,uuid)') IS NULL OR to_regclass('hon.school_web_chat_sessions') IS NULL
    OR EXISTS (SELECT 1 FROM hon.ai_text_kinds WHERE kind='CONVERSATION_REPLY') THEN
    RAISE EXCEPTION '0814 requires 0420, 0687, 0733 and 0813 and applies once';
  END IF;
END $$;

-- The sender of Chad's replies. Never signs in; no membership, role or permission.
INSERT INTO hon.principals(id,principal_type,user_id,display_name,is_active)
  VALUES('00000000-0000-4000-8000-000000000814','AI_EMPLOYEE',NULL,'Chad (AI)',true) ON CONFLICT (id) DO NOTHING;
DO $$ BEGIN
  IF NOT EXISTS(SELECT 1 FROM hon.principals WHERE id='00000000-0000-4000-8000-000000000814' AND principal_type='AI_EMPLOYEE' AND user_id IS NULL AND is_active)
    OR EXISTS(SELECT 1 FROM hon.principal_role_grants WHERE principal_id='00000000-0000-4000-8000-000000000814') THEN
    RAISE EXCEPTION 'Chad (AI) principal is not in the expected state'; END IF;
END $$;

-- Same budgets as the 0687 test chat, so the same provider runtime serves both.
INSERT INTO hon.ai_text_kinds(kind,agent_key,task_class,input_budget,output_budget,max_cost_microunits,max_result_bytes,caller,subject_type,usage_agent)
  VALUES ('CONVERSATION_REPLY','chad','DRAFT_FOLLOW_UP',12000,600,20000,4096,'WORKER','SCHOOL_CONVERSATION_MESSAGE','CONVERSATION_REPLY');

ALTER TABLE hon.school_conversation_messages DROP CONSTRAINT school_conversation_messages_author_kind_check;
ALTER TABLE hon.school_conversation_messages ADD CONSTRAINT school_conversation_messages_author_kind_check CHECK (author_kind IN ('CONTACT','STAFF','AI'));

CREATE TABLE hon.chad_reply_state (
  conversation_id uuid PRIMARY KEY,
  organization_id uuid NOT NULL, school_id uuid NOT NULL,
  mode text NOT NULL DEFAULT 'AI' CHECK (mode IN ('AI','STAFF')),
  needs_staff boolean NOT NULL DEFAULT false,
  handed_back_at timestamptz,
  version integer NOT NULL DEFAULT 1 CHECK (version>=1),
  updated_by_principal_id uuid NOT NULL REFERENCES hon.principals(id),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  FOREIGN KEY (conversation_id,organization_id,school_id) REFERENCES hon.school_conversations(id,organization_id,school_id) ON DELETE RESTRICT
);

CREATE TABLE hon.chad_reply_turns (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL, school_id uuid NOT NULL,
  conversation_id uuid NOT NULL,
  inbound_message_id uuid NOT NULL UNIQUE REFERENCES hon.school_conversation_messages(id),
  channel text NOT NULL CHECK (channel IN ('SMS','WEB_CHAT')),
  mode text NOT NULL CHECK (mode IN ('ASSIST','AUTOMATIC')),
  proposal_id uuid UNIQUE REFERENCES hon.ai_text_proposals(id),
  status text NOT NULL CHECK (status IN ('WORKING','SENT','DRAFT','SKIPPED','FAILED','DISMISSED')),
  reason text CHECK (reason IS NULL OR reason ~ '^[A-Z][A-Z_]{1,39}$'),
  reply text CHECK (reply IS NULL OR length(reply) BETWEEN 1 AND 1600),
  outbound_message_id uuid UNIQUE REFERENCES hon.school_conversation_messages(id),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(), updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  FOREIGN KEY (conversation_id,organization_id,school_id) REFERENCES hon.school_conversations(id,organization_id,school_id) ON DELETE RESTRICT,
  CHECK ((status='SENT')=(outbound_message_id IS NOT NULL)),
  CHECK (status NOT IN ('SENT','DRAFT','DISMISSED') OR reply IS NOT NULL),
  CHECK (status<>'WORKING' OR proposal_id IS NOT NULL)
);
CREATE INDEX chad_reply_turns_conversation_idx ON hon.chad_reply_turns (conversation_id, created_at DESC);
CREATE INDEX chad_reply_turns_school_idx ON hon.chad_reply_turns (organization_id, school_id, created_at DESC);
CREATE INDEX chad_reply_turns_working_idx ON hon.chad_reply_turns (updated_at) WHERE status='WORKING';

-- Both tables change only through the functions below (definer, migration owner). Turns are never deleted.
CREATE FUNCTION hon.guard_chad_reply_rows() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,hon AS $$
BEGIN
  IF TG_OP IN ('DELETE','TRUNCATE') THEN RAISE EXCEPTION 'CHAD_REPLY_HISTORY_IMMUTABLE' USING ERRCODE='55000'; END IF;
  IF NEW.organization_id<>OLD.organization_id OR NEW.school_id<>OLD.school_id OR NEW.conversation_id<>OLD.conversation_id THEN
    RAISE EXCEPTION 'CHAD_REPLY_SCOPE_IMMUTABLE' USING ERRCODE='55000'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER chad_reply_state_guard BEFORE UPDATE OR DELETE ON hon.chad_reply_state FOR EACH ROW EXECUTE FUNCTION hon.guard_chad_reply_rows();
CREATE TRIGGER chad_reply_state_no_truncate BEFORE TRUNCATE ON hon.chad_reply_state FOR EACH STATEMENT EXECUTE FUNCTION hon.guard_chad_reply_rows();
CREATE TRIGGER chad_reply_turns_guard BEFORE UPDATE OR DELETE ON hon.chad_reply_turns FOR EACH ROW EXECUTE FUNCTION hon.guard_chad_reply_rows();
CREATE TRIGGER chad_reply_turns_no_truncate BEFORE TRUNCATE ON hon.chad_reply_turns FOR EACH STATEMENT EXECUTE FUNCTION hon.guard_chad_reply_rows();
ALTER TABLE hon.chad_reply_state ENABLE ROW LEVEL SECURITY; ALTER TABLE hon.chad_reply_state FORCE ROW LEVEL SECURITY;
ALTER TABLE hon.chad_reply_turns ENABLE ROW LEVEL SECURITY; ALTER TABLE hon.chad_reply_turns FORCE ROW LEVEL SECURITY;

-- ---------------------------------------------------------------------------------------------------------------
-- Helpers (internal)
-- ---------------------------------------------------------------------------------------------------------------
CREATE FUNCTION hon.chad_reply_actor() RETURNS uuid LANGUAGE sql IMMUTABLE SET search_path=pg_catalog AS $$ SELECT '00000000-0000-4000-8000-000000000814'::uuid $$;

-- The worker acts for one school at a time: the tenant settings of this transaction, and a fresh request id.
CREATE FUNCTION hon.chad_reply_scope(p_org uuid, p_school uuid) RETURNS uuid LANGUAGE plpgsql VOLATILE SET search_path=pg_catalog,hon AS $$
DECLARE rid uuid := gen_random_uuid();
BEGIN
  PERFORM set_config('app.hon_organization_id',p_org::text,true), set_config('app.hon_school_id',p_school::text,true),
    set_config('app.hon_request_id',rid::text,true), set_config('app.hon_principal_id','',true), set_config('app.hon_source','SYSTEM',true);
  RETURN rid;
END $$;

-- The channel mode when every standing switch allows a turn now (R1), else NULL.
CREATE FUNCTION hon.chad_reply_mode(p_org uuid, p_school uuid, p_channel text) RETURNS text LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
  SELECT CASE p_channel WHEN 'SMS' THEN s.sms_mode WHEN 'WEB_CHAT' THEN s.web_chat_mode END
  FROM hon.school_conversation_ai_settings s
  WHERE s.organization_id=p_org AND s.school_id=p_school AND s.enabled
    AND (SELECT p.status FROM hon.conversation_ai_program p WHERE p.program_id=1)='LIVE'
    AND CASE p_channel WHEN 'SMS' THEN s.sms_mode WHEN 'WEB_CHAT' THEN s.web_chat_mode END IN ('ASSIST','AUTOMATIC')
    AND hon.principal_has_school_permission(s.enabled_by_principal_id,p_org,p_school,'conversation.ai.configure')
    AND hon.hon_reply_complete_live(p_org)
$$;

-- STAFF takeover (R6).
CREATE FUNCTION hon.chad_reply_staff_active(p_conversation uuid) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
  SELECT coalesce((SELECT st.mode='STAFF' FROM hon.chad_reply_state st WHERE st.conversation_id=p_conversation),false)
    OR EXISTS(SELECT 1 FROM hon.school_conversation_messages m WHERE m.conversation_id=p_conversation AND m.author_kind='STAFF'
      AND m.occurred_at>coalesce((SELECT st.handed_back_at FROM hon.chad_reply_state st WHERE st.conversation_id=p_conversation),'-infinity'::timestamptz))
$$;

CREATE FUNCTION hon.chad_reply_mark_staff(p_conversation uuid) RETURNS void LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
BEGIN
  INSERT INTO hon.chad_reply_state(conversation_id,organization_id,school_id,needs_staff,updated_by_principal_id)
    SELECT c.id,c.organization_id,c.school_id,true,hon.chad_reply_actor() FROM hon.school_conversations c WHERE c.id=p_conversation
  ON CONFLICT (conversation_id) DO UPDATE SET needs_staff=true,version=hon.chad_reply_state.version+1,
    updated_by_principal_id=hon.chad_reply_actor(),updated_at=clock_timestamp() WHERE NOT hon.chad_reply_state.needs_staff;
END $$;

-- Words in a text, lower case, separated by single spaces with a space at each end.
CREATE FUNCTION hon.chad_reply_words(p text) RETURNS text LANGUAGE sql IMMUTABLE SET search_path=pg_catalog AS $$
  SELECT ' '||btrim(regexp_replace(lower(coalesce(p,'')),'[^[:alnum:]]+',' ','g'))||' '
$$;

-- Carrier keywords never get an AI answer (the delivery layer and staff handle them).
CREATE FUNCTION hon.chad_reply_keyword(p text) RETURNS boolean LANGUAGE sql IMMUTABLE SET search_path=pg_catalog AS $$
  SELECT upper(regexp_replace(coalesce(p,''),'[^[:alpha:]]','','g')) IN ('STOP','STOPALL','UNSUBSCRIBE','CANCEL','END','QUIT','HELP','INFO','START','UNSTOP','YES')
$$;

-- Outbound guard (R5): why a reply may not go out on its own, or NULL. Each money or percent figure must equal a plan
-- price or a number the school wrote in its rules or answers (whole amounts, not digits inside other numbers).
CREATE FUNCTION hon.chad_reply_guard(p_reply text, p_facts text) RETURNS text LANGUAGE plpgsql IMMUTABLE SET search_path=pg_catalog AS $$
DECLARE m text[]; f jsonb := coalesce(p_facts,'{}')::jsonb; allowed numeric[];
BEGIN
  -- shortcut: every link is held, even the school's own; allow the school's domains once they are recorded per school.
  IF p_reply ~* '(https?://|www\.|[a-z0-9-]+\.(com|net|org|io|co|us|app|info|biz)(\M|/))' THEN RETURN 'LINK'; END IF;
  IF p_reply ~ '[^[:space:]]@[^[:space:]]+\.[[:alpha:]]' THEN RETURN 'EMAIL'; END IF;
  IF p_reply ~ '[0-9][0-9 ().-]{6,}[0-9]' THEN RETURN 'PHONE'; END IF;
  allowed := ARRAY(SELECT (p->>'price')::numeric/100 FROM jsonb_array_elements(CASE WHEN jsonb_typeof(f->'plans')='array' THEN f->'plans' ELSE '[]' END) p
      WHERE jsonb_typeof(p->'price')='number'
    UNION SELECT x[1]::numeric FROM regexp_matches(replace(coalesce(f->>'rules','')||' '||coalesce(f->>'answers',''),',',''),'([0-9]+(\.[0-9]+)?)','g') x);
  FOR m IN SELECT regexp_matches(p_reply,'(\$ ?[0-9][0-9,]*(\.[0-9]+)?|[0-9]+(\.[0-9]+)? ?%)','g') LOOP
    IF NOT (regexp_replace(m[1],'[^0-9.]','','g')::numeric = ANY(allowed)) THEN RETURN 'MONEY'; END IF;
  END LOOP;
  RETURN NULL;
END $$;

CREATE FUNCTION hon.chad_reply_audit(t hon.chad_reply_turns, p_action text, p_result text) RETURNS void LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE rid uuid := coalesce(nullif(current_setting('app.hon_request_id',true),'')::uuid, gen_random_uuid());
BEGIN
  INSERT INTO hon.audit_events(organization_id,school_id,actor_principal_id,source,action_code,entity_type,entity_id,next_state,result,request_id,correlation_id)
    VALUES(t.organization_id,t.school_id,hon.chad_reply_actor(),'SYSTEM',p_action,'CHAD_REPLY_TURN',t.id,
      jsonb_build_object('conversationId',t.conversation_id,'status',t.status,'reason',t.reason,'channel',t.channel,'mode',t.mode),p_result::hon.audit_result,rid,rid);
END $$;

-- Planning for the worker (R3): the checks of plan_ai_invocation without a human principal. Returns the plan id or NULL.
CREATE FUNCTION hon.chad_reply_plan(p_proposal uuid) RETURNS uuid LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE org uuid := hon.current_organization_id(); school uuid := hon.current_school_id(); rid uuid := nullif(current_setting('app.hon_request_id',true),'')::uuid;
  i hon.ai_text_proposals%ROWTYPE; k hon.ai_text_kinds%ROWTYPE; w hon.work_items%ROWTYPE; choice record; units integer; credits integer; used numeric;
  hash text; plan uuid; payload jsonb;
BEGIN
  SELECT * INTO STRICT i FROM hon.ai_text_proposals WHERE id=p_proposal AND organization_id=org AND school_id=school AND kind='CONVERSATION_REPLY' FOR UPDATE;
  IF i.plan_id IS NOT NULL THEN RETURN i.plan_id; END IF;
  SELECT * INTO STRICT k FROM hon.ai_text_kinds WHERE kind=i.kind;
  SELECT * INTO STRICT w FROM hon.work_items WHERE id=i.work_item_id AND organization_id=org AND school_id=school FOR UPDATE;
  IF w.status<>'READY' OR w.work_type<>'AI_'||k.task_class THEN RETURN NULL; END IF;
  units := k.input_budget+k.output_budget; credits := (units+999)/1000;
  SELECT COALESCE(sum(customer_credits),0) INTO used FROM hon.ai_usage_ledger
    WHERE organization_id=org AND spend_class='AGENT_INFERENCE' AND occurred_at>=(date_trunc('month',now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC')
      AND occurred_at<((date_trunc('month',now() AT TIME ZONE 'UTC')+interval '1 month') AT TIME ZONE 'UTC');
  IF used+credits>hon.ai_org_ceiling(org,now()) THEN RETURN NULL; END IF;
  SELECT * INTO choice FROM hon.ai_select_text_route(org,school,w.id,k.agent_key,k.task_class,units,k.max_cost_microunits::bigint);
  IF choice.denial IS NOT NULL THEN RETURN NULL; END IF;
  hash := encode(sha256(convert_to(jsonb_build_object('command','chad.reply.plan','organizationId',org,'schoolId',school,'workItemId',w.id,'proposalId',i.id)::text,'UTF8')),'hex');
  INSERT INTO hon.ai_invocation_plans(organization_id,school_id,work_item_id,work_item_version,work_item_state,agent_key,modality,task_class,risk_class,
      input_budget,output_budget,max_provider_cost_microunits,estimated_provider_cost_microunits,customer_credit_estimate,provider_id,model_id,catalog_id,
      catalog_version,routing_policy_id,routing_policy_version,provider_version,request_hash,task_profile_id,task_profile_version,route_selection)
    VALUES(org,school,w.id,w.version,w.status,k.agent_key,'TEXT',k.task_class,'MODERATE',k.input_budget,k.output_budget,k.max_cost_microunits,
      choice.estimated_cost::bigint,credits,choice.provider_id,choice.model_id,choice.catalog_id,choice.catalog_version,choice.policy_id,choice.policy_version,
      choice.provider_version,hash,choice.profile_id,choice.profile_version,choice.route_selection) RETURNING id INTO plan;
  payload := jsonb_build_object('planId',plan,'workItemId',w.id,'workItemVersion',w.version,'status','PLANNED','requestHash',hash,
    'estimatedProviderCostMicrounits',choice.estimated_cost,'customerCreditEstimate',credits,'execution','NOT_PERFORMED','authority','UNCHANGED');
  INSERT INTO hon.audit_events(organization_id,school_id,actor_principal_id,source,action_code,entity_type,entity_id,prior_state,next_state,result,request_id,correlation_id)
    VALUES(org,school,hon.chad_reply_actor(),'SYSTEM','ai.invocation.plan','AI_INVOCATION_PLAN',plan,NULL,payload,'SUCCEEDED',rid,rid);
  INSERT INTO hon.outbox_events(organization_id,school_id,event_type,schema_version,aggregate_type,aggregate_id,aggregate_version,correlation_id,causation_id,payload)
    VALUES(org,school,'ai.invocation.planned',1,'AI_INVOCATION_PLAN',plan,1,rid,rid,payload);
  RETURN plan;
END $$;

CREATE FUNCTION hon.chad_reply_skip(p_org uuid, p_school uuid, p_conversation uuid, p_message uuid, p_channel text, p_mode text, p_reason text)
RETURNS void LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE t hon.chad_reply_turns%ROWTYPE;
BEGIN
  INSERT INTO hon.chad_reply_turns(organization_id,school_id,conversation_id,inbound_message_id,channel,mode,status,reason)
    VALUES(p_org,p_school,p_conversation,p_message,p_channel,coalesce(p_mode,'ASSIST'),'SKIPPED',p_reason) ON CONFLICT (inbound_message_id) DO NOTHING RETURNING * INTO t;
  IF t.id IS NOT NULL THEN PERFORM hon.chad_reply_audit(t,'chad.reply.skipped','FAILED'); END IF;
END $$;

-- ---------------------------------------------------------------------------------------------------------------
-- Worker entry points (hon_communication_worker only)
-- ---------------------------------------------------------------------------------------------------------------
-- Ends stale WORKING turns as UNKNOWN (never resent), then starts up to p_limit new turns and returns their provider
-- invocations: [{turnId, providerId, modelId, providerRequestId, inputBudget, outputBudget, maxCostMicrounits, request}].
CREATE FUNCTION hon.claim_chad_replies(p_limit integer) RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE r record; t hon.chad_reply_turns%ROWTYPE; v_mode text; pid uuid; plan uuid; inv jsonb; v_out jsonb := '[]'::jsonb; n integer := 0; why text;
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
    IF why IS NOT NULL THEN
      PERFORM hon.chad_reply_skip(r.organization_id,r.school_id,r.conversation_id,r.message_id,r.channel,v_mode,why);
      IF why IN ('CONVERSATION_LIMIT','SCHOOL_LIMIT') THEN PERFORM hon.chad_reply_mark_staff(r.conversation_id); END IF;
      CONTINUE;
    END IF;
    pid := hon.ai_text_begin('CONVERSATION_REPLY',NULL,'chad-reply:'||r.message_id::text,r.message_id,NULL,jsonb_build_object('question',left(r.body,500)));
    INSERT INTO hon.chad_reply_turns(organization_id,school_id,conversation_id,inbound_message_id,channel,mode,proposal_id,status)
      VALUES(r.organization_id,r.school_id,r.conversation_id,r.message_id,r.channel,v_mode,pid,'WORKING') RETURNING * INTO t;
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
      jsonb_build_object('question',left(r.body,500),'school',hon.conversation_ai_test_facts(r.organization_id,r.school_id))::text));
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

CREATE FUNCTION hon.fail_chad_reply(p_turn uuid, p_outcome text, p_reason text) RETURNS void LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE t hon.chad_reply_turns%ROWTYPE;
BEGIN
  SELECT * INTO t FROM hon.chad_reply_turns WHERE id=p_turn FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'CHAD_REPLY_NOT_FOUND' USING ERRCODE='P0002'; END IF;
  IF t.status<>'WORKING' THEN RETURN; END IF;
  PERFORM hon.chad_reply_scope(t.organization_id,t.school_id);
  PERFORM hon.ai_text_fail(t.proposal_id,NULL,p_outcome,p_reason);
  UPDATE hon.chad_reply_turns SET status='FAILED',reason=p_reason,updated_at=clock_timestamp() WHERE id=t.id RETURNING * INTO t;
  PERFORM hon.chad_reply_audit(t,'chad.reply.failed','FAILED');
END $$;

-- p_result = {usage, answer}. Records the paid answer first (S4), then decides SENT, DRAFT or SKIPPED under the conversation lock.
CREATE FUNCTION hon.record_chad_reply(p_turn uuid, p_result jsonb) RETURNS text LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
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

-- ---------------------------------------------------------------------------------------------------------------
-- Staff entry points (hon_runtime): what Chad did on a conversation, and the takeover commands.
-- ---------------------------------------------------------------------------------------------------------------
CREATE FUNCTION hon.chad_reply_view(p_conversation uuid) RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
  SELECT jsonb_build_object('conversationId',p_conversation,
    'mode',CASE WHEN hon.chad_reply_staff_active(p_conversation) THEN 'STAFF' ELSE 'AI' END,
    'needsStaff',coalesce((SELECT st.needs_staff FROM hon.chad_reply_state st WHERE st.conversation_id=p_conversation),false),
    'version',coalesce((SELECT st.version FROM hon.chad_reply_state st WHERE st.conversation_id=p_conversation),0),
    -- The newest suggested reply, while no message has followed the text it answers.
    'draft',(SELECT jsonb_build_object('turnId',t.id,'reply',t.reply,'reason',t.reason,'at',hon.conversation_time(t.updated_at))
      FROM hon.chad_reply_turns t JOIN hon.school_conversation_messages i ON i.id=t.inbound_message_id
      WHERE t.conversation_id=p_conversation AND t.status='DRAFT'
        AND NOT EXISTS(SELECT 1 FROM hon.school_conversation_messages y WHERE y.conversation_id=p_conversation AND (y.occurred_at,y.id)>(i.occurred_at,i.id))
      ORDER BY t.created_at DESC LIMIT 1))
$$;

CREATE FUNCTION hon.read_chad_replies(p_subject text, p_conversation uuid) RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE actor uuid := hon.require_conversation_actor(p_subject,false);
BEGIN
  IF NOT EXISTS(SELECT 1 FROM hon.school_conversations c WHERE c.id=p_conversation AND c.organization_id=hon.current_organization_id() AND c.school_id=hon.current_school_id()) THEN
    RAISE EXCEPTION 'CONVERSATION_NOT_FOUND' USING ERRCODE='P0002'; END IF;
  RETURN hon.chad_reply_view(p_conversation);
END $$;

-- p = {conversationId, action: TAKE_OVER | HAND_BACK | DISMISS_DRAFT, turnId?}. HAND_BACK also clears needs staff.
CREATE FUNCTION hon.set_chad_reply_state(p_subject text, p jsonb, p_key text, p_request uuid, p_correlation uuid) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE actor uuid; prior jsonb; c hon.school_conversations; before jsonb; t hon.chad_reply_turns%ROWTYPE; result jsonb;
BEGIN
  IF NOT hon.conversation_input_ok(p,ARRAY['action','conversationId'],ARRAY['turnId']) OR jsonb_typeof(p->'action') IS DISTINCT FROM 'string'
    OR p->>'action' NOT IN ('TAKE_OVER','HAND_BACK','DISMISS_DRAFT') OR (p->>'action'='DISMISS_DRAFT')<>(p ? 'turnId')
    OR NOT hon.membership_command_args_ok(p_subject,p_key,p_request,p_correlation) OR p_key ~ '[[:cntrl:]]' THEN
    RAISE EXCEPTION 'VALIDATION_FAILED' USING ERRCODE='22023'; END IF;
  actor := hon.require_conversation_actor(p_subject,true);
  prior := hon.conversation_command_begin(actor,p_key,encode(sha256(convert_to('chad.reply.state:'||p::text,'UTF8')),'hex'));
  IF prior IS NOT NULL THEN RETURN jsonb_build_object('receipt',prior,'replayed',true); END IF;
  c := hon.conversation_lock((p->>'conversationId')::uuid,NULL);
  before := hon.chad_reply_view(c.id);
  IF p->>'action'='DISMISS_DRAFT' THEN
    SELECT * INTO t FROM hon.chad_reply_turns x WHERE x.id=(p->>'turnId')::uuid AND x.conversation_id=c.id FOR UPDATE;
    IF NOT FOUND OR t.status<>'DRAFT' THEN RAISE EXCEPTION 'CHAD_REPLY_NOT_FOUND' USING ERRCODE='P0002'; END IF;
    PERFORM hon.ai_text_close(t.proposal_id,NULL,'DISMISSED');
    UPDATE hon.chad_reply_turns SET status='DISMISSED',updated_at=clock_timestamp() WHERE id=t.id;
  ELSE
    INSERT INTO hon.chad_reply_state(conversation_id,organization_id,school_id,mode,needs_staff,handed_back_at,updated_by_principal_id)
      VALUES(c.id,c.organization_id,c.school_id,CASE WHEN p->>'action'='TAKE_OVER' THEN 'STAFF' ELSE 'AI' END,false,
        CASE WHEN p->>'action'='HAND_BACK' THEN clock_timestamp() END,actor)
    ON CONFLICT (conversation_id) DO UPDATE SET mode=EXCLUDED.mode,
      needs_staff=CASE WHEN p->>'action'='HAND_BACK' THEN false ELSE hon.chad_reply_state.needs_staff END,
      handed_back_at=coalesce(EXCLUDED.handed_back_at,hon.chad_reply_state.handed_back_at),
      version=hon.chad_reply_state.version+1,updated_by_principal_id=actor,updated_at=clock_timestamp();
  END IF;
  result := hon.chad_reply_view(c.id);
  PERFORM hon.conversation_command_finish(actor,p_key,c,'chad.reply.'||lower(p->>'action'),before,
    jsonb_build_object('action',p->>'action'),'chad.reply.state_changed',result,p_request,p_correlation);
  IF hon.require_conversation_actor(p_subject,true) IS DISTINCT FROM actor THEN RAISE EXCEPTION 'CONVERSATION_FORBIDDEN' USING ERRCODE='42501'; END IF;
  RETURN jsonb_build_object('receipt',result,'replayed',false);
END $$;

-- ---------------------------------------------------------------------------------------------------------------
-- Privileges: deny first; three worker entry points, two staff entry points.
-- ---------------------------------------------------------------------------------------------------------------
DO $$ DECLARE r text; f regprocedure; BEGIN
  FOREACH f IN ARRAY ARRAY['hon.guard_chad_reply_rows()','hon.chad_reply_actor()','hon.chad_reply_scope(uuid,uuid)','hon.chad_reply_mode(uuid,uuid,text)',
    'hon.chad_reply_staff_active(uuid)','hon.chad_reply_mark_staff(uuid)','hon.chad_reply_words(text)','hon.chad_reply_keyword(text)',
    'hon.chad_reply_guard(text,text)','hon.chad_reply_audit(hon.chad_reply_turns,text,text)','hon.chad_reply_plan(uuid)',
    'hon.chad_reply_skip(uuid,uuid,uuid,uuid,text,text,text)','hon.claim_chad_replies(integer)','hon.fail_chad_reply(uuid,text,text)',
    'hon.record_chad_reply(uuid,jsonb)','hon.chad_reply_view(uuid)','hon.read_chad_replies(text,uuid)',
    'hon.set_chad_reply_state(text,jsonb,text,uuid,uuid)']::regprocedure[] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC',f);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_communication_worker','hon_outbox_worker') LOOP
      EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I',f,r);
    END LOOP;
  END LOOP;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='hon_communication_worker') THEN
    GRANT EXECUTE ON FUNCTION hon.claim_chad_replies(integer), hon.fail_chad_reply(uuid,text,text), hon.record_chad_reply(uuid,jsonb) TO hon_communication_worker;
  END IF;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='hon_runtime') THEN
    GRANT EXECUTE ON FUNCTION hon.read_chad_replies(text,uuid), hon.set_chad_reply_state(text,jsonb,text,uuid,uuid) TO hon_runtime;
  END IF;
END $$;

COMMIT;
