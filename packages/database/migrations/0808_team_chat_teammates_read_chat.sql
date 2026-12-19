BEGIN;

-- 0808 (allocated by the coordinator 2026-12-18): teammates read the earlier team chat.
-- Owner ask (David 2026-12-17/18, team chat live test): "they not really seeing each other"; HON leads and the teammate
-- whose area a question is answers it (web routing, #877). Until now only HON read the conversation (0451): Claire, Alex,
-- Jordan, Lena, Marcus, Chad, Kai and Maya got their own facts and the question only, so a follow-up such as "and what
-- about those leads?" or a hand-off from HON reached a teammate who could not see what was said.
-- Spec: docs/architecture/HON_TEAM_CHAT.md ("Teammates read the earlier chat", 0808).
--
-- 1. prepare_hon_reply (0806 body plus this only): a teammate's chat answer (hon.hon_reply_reads_chat: HON, Claire, Alex,
--    Jordan, Lena, Marcus, Chad, Kai, and Maya's whole-list answers, i.e. hon.hon_team_answer) gets the same history HON
--    gets: the last 6 turns, each earlier question (first 400 characters) and each earlier answer HON may read under the
--    0451/0806 rules (HON's own only while visible and, when reporting-derived, while reporting.view is held; a teammate's
--    only while hon.hon_reply_source_allowed shows it to this human now). Maya's one-student answers never enter any
--    history, and a one-student Maya turn still gets no history. A teammate's first answer in a conversation has no
--    history key at all (its facts stay { school }).
-- 2. The permissions behind the answers it read are added to the teammate's own (source_permissions, own first) and
--    re-checked at the live clock before anything leaves prepare; a reporting-derived history needs reporting.view now
--    and marks the row used_reporting. So a teammate's answer is concealed later when any of them lapses (0260 rule,
--    unchanged), exactly as HON's plan is.
-- 3. hon_reply_source_permissions_ok: every team member's row may carry the team's closed set (the HON set of 0806);
--    nothing else. Claire's rows may now carry it too (they were empty by rule: she read no history).
-- Unchanged: S4 (budget lock, HQ pause, reserve/settle, UNKNOWN), budgets, readiness, suggestions, drafts, grants, HON's
-- own history, the 6-turn window and the 900/600-character caps. Text only: nobody drafts, sends or changes anything.

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = current_user AND (rolsuper OR rolbypassrls)
    AND rolname NOT IN ('hon_runtime','anon','authenticated','service_role')) THEN
    RAISE EXCEPTION 'Teammates reading the team chat require a trusted migration owner';
  END IF;
  IF to_regprocedure('hon.hon_team_answer(text,jsonb)') IS NULL OR to_regprocedure('hon.hon_reply_reads_chat(text,jsonb)') IS NOT NULL THEN
    RAISE EXCEPTION 'Teammates reading the team chat require migration 0806 and must apply once';
  END IF;
END $$;

-- 1. Who reads the earlier conversation: HON and every answer HON itself may read (0806 hon.hon_team_answer).
CREATE FUNCTION hon.hon_reply_reads_chat(p_specialist text, p_delegation jsonb) RETURNS boolean LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,hon AS $$
  SELECT p_specialist = 'hon' OR hon.hon_team_answer(p_specialist, p_delegation)
$$;

-- 3. 0806 rule widened: a team member's row inherits the permissions of the answers it read, so each may carry the team's set.
CREATE OR REPLACE FUNCTION hon.hon_reply_source_permissions_ok(p_specialist text, p_permissions text[]) RETURNS boolean LANGUAGE sql IMMUTABLE SET search_path=pg_catalog AS $$
  SELECT p_permissions <@ CASE WHEN p_specialist IN ('hon', 'claire', 'alex', 'jordan', 'lena', 'maya', 'marcus', 'chad', 'kai')
    THEN ARRAY['reporting.view', 'schedule.session.manage', 'marketing.campaign.read', 'retention.review.read',
               'billing.invoice.payment.record', 'billing.invoice.issue', 'billing.invoice.create', 'marketing.assistant.use',
               'crm.assistant.follow_up_draft', 'crm.lead.read', 'teaching.assistant.use']
    ELSE '{}'::text[] END
$$;

DO $$ DECLARE r record; f regprocedure; BEGIN
  FOREACH f IN ARRAY ARRAY['hon.hon_reply_reads_chat(text,jsonb)'::regprocedure, 'hon.hon_reply_source_permissions_ok(text,text[])'::regprocedure] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', f);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role') LOOP
      EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I', f, r.rolname);
    END LOOP;
  END LOOP;
END $$;

ALTER TABLE hon.hon_reply_invocations DROP CONSTRAINT hon_reply_invocations_source_permissions_closed;
ALTER TABLE hon.hon_reply_invocations ADD CONSTRAINT hon_reply_invocations_source_permissions_closed
  CHECK (hon.hon_reply_source_permissions_ok(specialist, source_permissions));

-- 1-2. 0806 body plus the teammates' history (see header 1 and 2).
CREATE OR REPLACE FUNCTION hon.prepare_hon_reply(p_subject text, p_turn uuid, p_plan uuid, p_ready boolean) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE budget_locked boolean := hon.ai_budget_lock(hon.current_organization_id());
  actor uuid := hon.hon_conversation_actor(p_subject); lim jsonb;
  i hon.hon_reply_invocations%ROWTYPE; p hon.ai_invocation_plans%ROWTYPE; t hon.hon_conversation_turns%ROWTYPE;
  why text; school_facts jsonb; history jsonb; facts jsonb; continuation jsonb; has_reporting boolean; derived boolean := false;
  prior hon.hon_reply_invocations%ROWTYPE; grp jsonb; notes jsonb;
  -- 0260: Alex, Jordan and Lena read their own facts through hon.read_specialist_school_facts.
  analyst boolean; spec jsonb; spec_perms text[] := '{}'; metrics jsonb;
  -- 0451: what the team (Claire, Alex, Jordan, Lena) answered earlier in this conversation, and the permissions it used.
  -- 0808: read for HON and, from now on, for every teammate's chat answer too (hon.hon_reply_reads_chat).
  team_perms text[] := '{}'; team_answers integer := 0;
BEGIN
  SELECT * INTO i FROM hon.hon_reply_invocations WHERE turn_id = p_turn AND organization_id = hon.current_organization_id()
    AND school_id = hon.current_school_id() AND requested_by = actor FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'HON_REPLY_NOT_FOUND' USING ERRCODE = 'P0002'; END IF;
  IF i.status <> 'PENDING' THEN RETURN NULL; END IF;
  lim := hon.hon_reply_limits(i.reply_mode);
  -- Every row this prepare writes is locked before any decision (work item first, as the planner does), so no wait can
  -- fall between the authority checks below and the provider input leaving this function.
  PERFORM 1 FROM hon.work_items WHERE id = i.work_item_id FOR UPDATE;
  -- The row locks can wait behind a concurrent resend: conversation authority is held and checked again first.
  PERFORM hon.hon_conversation_hold_actor(p_subject, actor);
  -- After every wait above: the live-clock access gate (Complete at clock_timestamp(), not the transaction start).
  IF NOT hon.hon_reply_access(p_subject) THEN why := 'AI_ACCESS_REFUSED'; END IF;
  has_reporting := hon.principal_has_school_permission(actor, i.organization_id, i.school_id, 'reporting.view');
  -- A continuation of a reporting-derived answer needs that source authority now; otherwise nothing is reserved.
  IF why IS NULL AND i.continues_turn_id IS NOT NULL THEN
    SELECT * INTO prior FROM hon.hon_reply_invocations WHERE turn_id = i.continues_turn_id AND status = 'COMPLETED';
    IF NOT FOUND OR (prior.used_reporting AND NOT has_reporting) THEN why := 'SOURCE_ACCESS_REFUSED'; END IF;
  END IF;
  -- K2: Claire analyses reporting facts only; without reporting.view now nothing is reserved or sent.
  IF why IS NULL AND i.specialist = 'claire' AND NOT has_reporting THEN why := 'SOURCE_ACCESS_REFUSED'; END IF;
  -- 0260: Alex, Jordan and Lena need their own capability now (0212 binding); without it nothing is reserved or sent.
  analyst := i.specialist NOT IN ('hon', 'claire');
  IF why IS NULL AND analyst
     AND NOT hon.principal_has_school_permission(actor, i.organization_id, i.school_id, hon.ai_agent_capability_permission(i.specialist)) THEN
    why := 'SOURCE_ACCESS_REFUSED';
  END IF;
  -- C3b: a group summary needs its group still summarizable for this human now; otherwise nothing is reserved.
  IF why IS NULL AND i.summarizes_turn_id IS NOT NULL
     AND hon.hon_orchestration_summary_facts(p_subject, i.conversation_id, actor, i.summarizes_turn_id) IS NULL THEN
    why := 'GROUP_NOT_SUMMARIZABLE';
  END IF;
  IF why IS NULL THEN why := hon.ai_spend_allowed(i.organization_id, clock_timestamp(), 'AGENT_INFERENCE'); END IF;
  IF why IS NULL THEN
    IF p_plan IS NULL THEN why := 'NO_ELIGIBLE_ROUTE';
    ELSE
      SELECT * INTO p FROM hon.ai_invocation_plans WHERE id = p_plan AND organization_id = i.organization_id AND school_id = i.school_id
        AND work_item_id = i.work_item_id AND agent_key = i.specialist AND task_class = lim->>'taskClass' AND input_budget = (lim->>'inputBudget')::integer
        AND output_budget = (lim->>'outputBudget')::integer AND max_provider_cost_microunits = (lim->>'maxProviderCostMicrounits')::bigint;
      IF NOT FOUND THEN RAISE EXCEPTION 'HON_REPLY_PLAN_SWAP' USING ERRCODE = '42501'; END IF;
      IF p.provider_id <> 'OPENROUTER' THEN why := 'UNSUPPORTED_PROVIDER'; ELSIF NOT p_ready THEN why := 'CONFIGURATION_REQUIRED'; END IF;
    END IF;
  END IF;
  -- ai.budget:<org> is already held (first declaration above).
  IF why IS NULL AND hon.ai_org_committed_credits(i.organization_id, clock_timestamp()) + p.customer_credit_estimate
                     > hon.ai_org_ceiling(i.organization_id, clock_timestamp()) THEN
    why := 'CUSTOMER_BUDGET_EXCEEDED';
  END IF;
  UPDATE hon.hon_reply_invocations SET plan_id = p.id,
    status = CASE WHEN why IS NULL THEN 'SENDING' WHEN why = 'CONFIGURATION_REQUIRED' THEN 'CONFIGURATION_REQUIRED' ELSE 'BLOCKED' END,
    reason = why, reserved_credits = CASE WHEN why IS NULL THEN p.customer_credit_estimate ELSE 0 END, updated_at = clock_timestamp()
  WHERE id = i.id;
  UPDATE hon.work_items SET status = CASE WHEN why IS NULL THEN 'WORKING' ELSE 'NEEDS_ATTENTION' END, version = version + 1, updated_at = clock_timestamp()
  WHERE id = i.work_item_id;
  IF why IS NOT NULL THEN RETURN NULL; END IF;
  -- Authorized school context only (see header). The Command Center projection re-checks reporting.view itself.
  IF has_reporting AND NOT analyst THEN
    BEGIN
      school_facts := hon.read_school_command_center(p_subject, i.organization_id, i.school_id)->'metrics';
    -- A refused fresh read means no reporting authority for this whole context: no protected history either.
    EXCEPTION WHEN insufficient_privilege THEN school_facts := NULL; has_reporting := false;
    END;
    metrics := school_facts;
  ELSIF analyst THEN
    -- 0260: the specialist's own aggregate facts, read fresh; the reader re-checks every permission it uses and names
    -- them (sourcePermissions), so the answer is concealed later if any of them lapses.
    BEGIN
      spec := hon.read_specialist_school_facts(p_subject, i.specialist, i.organization_id, i.school_id,
        (SELECT x.delegation FROM hon.hon_conversation_turns x WHERE x.id = i.turn_id));
    EXCEPTION WHEN insufficient_privilege THEN spec := NULL;
    END;
    school_facts := spec->'facts';
    spec_perms := coalesce(ARRAY(SELECT jsonb_array_elements_text(spec->'sourcePermissions')), '{}');
    metrics := school_facts->'commandCenter';
  END IF;
  SELECT * INTO STRICT t FROM hon.hon_conversation_turns WHERE id = i.turn_id;
  -- 0808: HON and every teammate answering in the chat (hon.hon_reply_reads_chat: Claire, Alex, Jordan, Lena, Marcus, Chad,
  -- Kai, Maya's whole-list answers) get the same earlier conversation, under the same rules. Maya's one-student answers
  -- (K2/0284) still get their facts and the question only.
  IF hon.hon_reply_reads_chat(i.specialist, t.delegation) THEN
  -- 0451 (team chat): the last 6 turns (was 3). An earlier answer from Claire, Alex, Jordan or Lena is included (as
  -- 'answer' with 'delegatedTo' naming who gave it) only while it may be shown to this human now
  -- (hon.hon_reply_source_allowed: every permission its facts used is still held), so HON can turn a team round into one
  -- plan. Maya's answers (one named student's record) and draft specialists' work never reach HON as text.
  SELECT coalesce(jsonb_agg(z.h ORDER BY z.seq), '[]'::jsonb) INTO history FROM (
    SELECT x.seq, jsonb_strip_nulls(jsonb_build_object('question', left(x.text, 400),
        -- A reporting-derived earlier answer is reused only while this human still holds reporting.view.
        -- 0451: an earlier HON answer (a team plan) is also reused only while hon_reply_source_allowed shows it.
        'answer', CASE WHEN x.agent_key = 'hon' AND (NOT r.used_reporting OR has_reporting) AND hon.hon_reply_source_allowed(r) THEN left(r.reply_text, 600)
                       -- 0806: also Marcus, Chad, Kai and Maya's whole-list answers (hon.hon_team_answer).
                       WHEN hon.hon_team_answer(r.specialist, x.delegation) AND r.specialist = x.agent_key AND hon.hon_reply_source_allowed(r)
                       THEN left(r.reply_text, 900) END,
      -- Owner blueprint: a legacy 'claire' teaching delegate (no reply row) is Kai; a K2 Claire analysis is Claire's.
        'delegatedTo', CASE WHEN x.agent_key = 'claire' AND NOT EXISTS (SELECT 1 FROM hon.hon_reply_invocations c WHERE c.turn_id = x.id) THEN 'kai'
                            WHEN x.agent_key <> 'hon' THEN x.agent_key END)) h
    FROM hon.hon_conversation_turns x
    LEFT JOIN hon.hon_reply_invocations r ON r.turn_id = x.id AND r.status = 'COMPLETED'
    WHERE x.conversation_id = t.conversation_id AND x.seq < t.seq
    ORDER BY x.seq DESC LIMIT 6) z;
  SELECT coalesce(bool_or(r.used_reporting AND has_reporting), false),
         coalesce(array_agg(DISTINCT q.p) FILTER (WHERE q.p IS NOT NULL), '{}'),
         count(DISTINCT r.id) FILTER (WHERE r.specialist <> 'hon')
    INTO derived, team_perms, team_answers FROM (
    SELECT x.id, x.delegation FROM hon.hon_conversation_turns x WHERE x.conversation_id = t.conversation_id AND x.seq < t.seq ORDER BY x.seq DESC LIMIT 6) z
    JOIN hon.hon_reply_invocations r ON r.turn_id = z.id AND r.status = 'COMPLETED'
      AND (r.specialist = 'hon' OR hon.hon_team_answer(r.specialist, z.delegation)) AND hon.hon_reply_source_allowed(r)
      AND (r.specialist <> 'hon' OR NOT r.used_reporting OR has_reporting)
    -- Every row's permissions, HON's too: a plan built on an earlier plan inherits what that plan depended on.
    LEFT JOIN LATERAL unnest(r.source_permissions) q(p) ON true;
    -- 0808: a teammate's first answer in a conversation carries no empty history (its facts stay { school }).
    IF i.specialist <> 'hon' THEN history := nullif(history, '[]'::jsonb); END IF;
  END IF;
  -- A continuation also gets the answer's original question and the end of the part already given (data only).
  IF i.continues_turn_id IS NOT NULL THEN
    WITH RECURSIVE chain AS (
      SELECT r.turn_id, r.continues_turn_id FROM hon.hon_reply_invocations r WHERE r.turn_id = i.continues_turn_id
      UNION ALL
      SELECT r.turn_id, r.continues_turn_id FROM hon.hon_reply_invocations r JOIN chain c ON r.turn_id = c.continues_turn_id)
    SELECT jsonb_build_object('step', i.step, 'maxSteps', hon.hon_reply_max_steps(),
        'originalQuestion', (SELECT left(x.text, 2000) FROM chain c JOIN hon.hon_conversation_turns x ON x.id = c.turn_id WHERE c.continues_turn_id IS NULL),
        'previousAnswerEnd', (SELECT right(r.reply_text, 2500) FROM hon.hon_reply_invocations r WHERE r.turn_id = i.continues_turn_id AND r.status = 'COMPLETED'))
      INTO continuation;
    derived := derived OR prior.used_reporting;
  END IF;
  -- C3b: the group's recorded outcomes, read last (a source answer derived from reporting makes the context derived).
  IF i.summarizes_turn_id IS NOT NULL THEN
    grp := hon.hon_orchestration_summary_facts(p_subject, i.conversation_id, actor, i.summarizes_turn_id);
    derived := derived OR coalesce((SELECT r.used_reporting FROM hon.hon_reply_invocations r WHERE r.turn_id = i.summarizes_turn_id), false);
  END IF;
  -- Final live-clock revalidation before any context leaves prepare: access (Complete at clock_timestamp()) and, when the
  -- context carries reporting-derived material, reporting.view. A lapse here releases the reservation and sends nothing.
  why := CASE WHEN NOT hon.hon_reply_access(p_subject) THEN 'AI_ACCESS_REFUSED'
    WHEN i.summarizes_turn_id IS NOT NULL AND grp IS NULL THEN 'GROUP_NOT_SUMMARIZABLE'
    WHEN i.specialist = 'claire' AND school_facts IS NULL THEN 'SOURCE_ACCESS_REFUSED'
    WHEN analyst AND (spec IS NULL OR cardinality(spec_perms) = 0 OR EXISTS (SELECT 1 FROM unnest(spec_perms) q
      WHERE NOT hon.principal_has_school_permission(actor, i.organization_id, i.school_id, q))) THEN 'SOURCE_ACCESS_REFUSED'
    -- 0808: an analyst whose earlier conversation is reporting-derived needs reporting.view now too.
    WHEN ((NOT analyst AND school_facts IS NOT NULL) OR derived) AND NOT hon.principal_has_school_permission(actor, i.organization_id, i.school_id, 'reporting.view') THEN 'SOURCE_ACCESS_REFUSED'
    -- 0451: every permission the included team answers used, re-checked at the live clock (0808: for teammates too).
    WHEN EXISTS (SELECT 1 FROM unnest(team_perms) q
      WHERE NOT hon.principal_has_school_permission(actor, i.organization_id, i.school_id, q)) THEN 'SOURCE_ACCESS_REFUSED' END;
  IF why IS NOT NULL THEN
    UPDATE hon.hon_reply_invocations SET status = 'BLOCKED', reason = why, reserved_credits = 0, updated_at = clock_timestamp() WHERE id = i.id;
    UPDATE hon.work_items SET status = 'NEEDS_ATTENTION', version = version + 1, updated_at = clock_timestamp() WHERE id = i.work_item_id;
    RETURN NULL;
  END IF;
  -- 0255: the school's saved notes (newest first) for HON answers only; Claire keeps metrics only.
  IF i.specialist = 'hon' THEN
    SELECT nullif(coalesce(jsonb_agg(n.body ORDER BY n.created_at DESC, n.id), '[]'::jsonb), '[]'::jsonb) INTO notes
    FROM hon.hon_school_notes n WHERE n.organization_id = i.organization_id AND n.school_id = i.school_id AND n.deleted_at IS NULL;
  END IF;
  facts := jsonb_strip_nulls(jsonb_build_object('school', coalesce(school_facts, jsonb_build_object('availability', 'NOT_AUTHORIZED')), 'history', history,
    'continuation', continuation, 'group', grp, 'schoolNotes', notes));
  -- 0254: the closed fact areas this context actually carries, for "Based on": AVAILABLE metrics (in the closed key
  -- order), the earlier conversation (history or a continuation) and recorded specialist results (a group).
  UPDATE hon.hon_reply_invocations SET available_sources = ARRAY(
      SELECT k FROM unnest(hon.hon_reply_source_keys()) WITH ORDINALITY s(k, n)
      WHERE (k NOT IN ('conversation', 'specialistResults') AND metrics->k->>'availability' = 'AVAILABLE')
         OR (k = 'conversation' AND (jsonb_array_length(coalesce(history, '[]'::jsonb)) > 0 OR continuation IS NOT NULL))
         OR (k = 'specialistResults' AND (grp IS NOT NULL OR team_answers > 0))
         OR (k = 'schoolNotes' AND notes IS NOT NULL)
      ORDER BY n)
  WHERE id = i.id;
  UPDATE hon.hon_reply_invocations SET used_reporting = CASE WHEN analyst THEN 'reporting.view' = ANY (spec_perms) OR derived ELSE school_facts IS NOT NULL OR derived END,
    -- 0451: HON's answer is concealed later if any permission behind the team answers it used lapses. 0808: so is a
    -- teammate's (its own facts' permissions first, then those of the earlier answers it read).
    source_permissions = CASE WHEN analyst THEN spec_perms || ARRAY(SELECT q FROM unnest(team_perms) q WHERE q <> ALL (spec_perms) ORDER BY q)
                              ELSE team_perms END, context_digest = encode(sha256(convert_to(jsonb_build_object('question', t.text, 'facts', facts)::text, 'UTF8')), 'hex')
  WHERE id = i.id;
  RETURN jsonb_build_object('providerId', p.provider_id, 'modelId', p.model_id, 'providerRequestId', i.provider_request_id,
    'specialist', i.specialist, 'replyMode', i.reply_mode, 'step', i.step, 'question', t.text, 'facts', facts::text, 'inputBudget', p.input_budget, 'outputBudget', p.output_budget,
    'maxCostMicrounits', p.max_provider_cost_microunits);
END $$;

COMMIT;
