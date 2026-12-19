BEGIN;

-- 0806 (allocated by the coordinator 2026-12-18): Marcus, Chad, Maya and Kai answer in the school team chat.
-- Owner ask (David 2026-12-18): "when can these guys join chat?" The team chat (0451) seats only teammates who answer a
-- plain question in text through the HON conversation; Marcus, Chad and Kai only made drafts and Maya only answered
-- about one student. Spec: docs/architecture/HON_TEAM_CHAT.md ("Marcus, Chad, Maya and Kai", 0806).
--
-- 1. Chat specialists (hon.hon_chat_specialist: marcus, chad, kai). A bare delegation { agentKey } (no other key) is a
--    question for that teammate, answered like Alex, Jordan and Lena (0260): one DETAILED single-step reply invocation,
--    task class ANALYZE, no history, never continued, summarized from, suggested or confirmed from a suggestion. Their
--    existing typed delegations (Marcus campaignId, Kai curriculumId, Chad leadId) are unchanged drafts.
-- 2. Maya: a bare { agentKey: 'maya' } is a question about the school's whole at-risk list, answered from counts only
--    (by level, factor and suggested step; never a name, membership id, contact, note or amount). Her 0284 one-student
--    answer ({ agentKey, membershipId }) is unchanged.
-- 3. Capability (0212 binding, unchanged map): Marcus marketing.assistant.use, Chad crm.assistant.follow_up_draft, Kai
--    teaching.assistant.use, Maya retention.review.read; the 0635 per-staff switch still gates every turn. Facts
--    (hon.read_specialist_school_facts) re-check what they read and name it (sourcePermissions):
--      Marcus  marketing.assistant.use + marketing.campaign.read: the 0641 marketing facts for the last 30 days.
--      Chad    crm.assistant.follow_up_draft + crm.lead.read: lead pipeline counts (open by stage and age, new, won and
--              lost, follow-ups overdue or due, no activity for 7 days, leads by source). No lead or person row.
--      Kai     teaching.assistant.use: published curricula with rank, requirement and active enrollment counts,
--              students per rank, testing events in the next 30 days; plus Jordan's operations section when the human
--              also holds schedule.session.manage (else NOT_AUTHORIZED).
--      Maya    retention.review.read (+ the tuition reader permission when tuition was checked).
--    The answer is concealed again when any of them lapses (0260 rule, hon.hon_reply_source_allowed, unchanged).
-- 4. prepare_hon_reply (0451 body plus this only): HON's team-chat history also includes the visible answers of Marcus,
--    Chad, Kai and Maya's whole-list answers, so "Make a plan together" uses them. Maya's one-student answers still never
--    reach HON. HON's row may now carry their permissions (source_permissions closed set per specialist).
-- 5. hon_turn_view (0229 body plus this only): a Marcus turn with a reply row is a reply, not a marketing draft.
-- 6. HQ usage: chat answers count under MARKETING, CHAD_FOLLOW_UP and TEACHING.
-- 7. A Kai plan may be ANALYZE (ai_invocation_plans_kai_teaching_only widened); Marcus and Chad plans had no such limit.
-- Unchanged: S4 (budget lock, HQ pause, reserve/settle, UNKNOWN), budgets, readiness, suggestions, drafts, grants.
-- Text only. Nobody drafts, sends, schedules, approves or changes anything from the chat.

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = current_user AND (rolsuper OR rolbypassrls)
    AND rolname NOT IN ('hon_runtime','anon','authenticated','service_role')) THEN
    RAISE EXCEPTION 'Team chat specialists require a trusted migration owner';
  END IF;
  IF to_regprocedure('hon.begin_hon_turn_0284(text,uuid,jsonb,uuid)') IS NULL OR to_regprocedure('hon.marcus_review_facts(jsonb)') IS NULL
     OR to_regprocedure('hon.read_specialist_school_facts(text,text,uuid,uuid,jsonb)') IS NULL
     OR to_regprocedure('hon.hon_chat_specialist(text)') IS NOT NULL THEN
    RAISE EXCEPTION 'Team chat specialists require migrations 0451, 0635 and 0641 and must apply once';
  END IF;
  IF (SELECT count(*) FROM hon.permissions WHERE code IN ('crm.lead.read', 'marketing.assistant.use', 'crm.assistant.follow_up_draft',
      'teaching.assistant.use', 'marketing.campaign.read', 'retention.review.read')) <> 6 THEN
    RAISE EXCEPTION 'Team chat specialists require their capability permissions';
  END IF;
END $$;

-- 1. The chat specialists. Like hon.hon_analysis_specialist (0260), a plug-in point; that set is unchanged, so every
-- draft path, readiness and suggestion rule that reads it behaves exactly as before.
CREATE FUNCTION hon.hon_chat_specialist(p_agent text) RETURNS boolean LANGUAGE sql IMMUTABLE SET search_path=pg_catalog AS $$
  SELECT p_agent IN ('marcus', 'chad', 'kai')
$$;

-- An answer HON may read in the team chat (0451 set plus this migration): Maya only for a whole-list question.
CREATE FUNCTION hon.hon_team_answer(p_specialist text, p_delegation jsonb) RETURNS boolean LANGUAGE sql IMMUTABLE SET search_path=pg_catalog AS $$
  SELECT p_specialist IN ('claire', 'alex', 'jordan', 'lena', 'marcus', 'chad', 'kai')
      OR (p_specialist = 'maya' AND NOT coalesce(p_delegation ? 'membershipId', false))
$$;

-- The permissions a reply row's facts may depend on, closed per specialist (0451 rule widened; HON inherits the team's).
CREATE FUNCTION hon.hon_reply_source_permissions_ok(p_specialist text, p_permissions text[]) RETURNS boolean LANGUAGE sql IMMUTABLE SET search_path=pg_catalog AS $$
  SELECT p_permissions <@ CASE p_specialist
    WHEN 'claire' THEN '{}'::text[]
    WHEN 'alex' THEN ARRAY['reporting.view', 'schedule.session.manage', 'marketing.campaign.read']
    WHEN 'jordan' THEN ARRAY['schedule.session.manage']
    WHEN 'lena' THEN ARRAY['marketing.campaign.read']
    WHEN 'maya' THEN ARRAY['retention.review.read', 'billing.invoice.payment.record', 'billing.invoice.issue', 'billing.invoice.create']
    WHEN 'marcus' THEN ARRAY['marketing.assistant.use', 'marketing.campaign.read']
    WHEN 'chad' THEN ARRAY['crm.assistant.follow_up_draft', 'crm.lead.read']
    WHEN 'kai' THEN ARRAY['teaching.assistant.use', 'schedule.session.manage']
    WHEN 'hon' THEN ARRAY['reporting.view', 'schedule.session.manage', 'marketing.campaign.read', 'retention.review.read',
                          'billing.invoice.payment.record', 'billing.invoice.issue', 'billing.invoice.create', 'marketing.assistant.use',
                          'crm.assistant.follow_up_draft', 'crm.lead.read', 'teaching.assistant.use']
    ELSE '{}'::text[] END
$$;

DO $$ DECLARE r record; f regprocedure; BEGIN
  FOREACH f IN ARRAY ARRAY['hon.hon_chat_specialist(text)'::regprocedure, 'hon.hon_team_answer(text,jsonb)'::regprocedure,
                            'hon.hon_reply_source_permissions_ok(text,text[])'::regprocedure] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', f);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role') LOOP
      EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I', f, r.rolname);
    END LOOP;
  END LOOP;
END $$;

ALTER TABLE hon.hon_reply_invocations DROP CONSTRAINT hon_reply_invocations_specialist_check;
ALTER TABLE hon.hon_reply_invocations ADD CONSTRAINT hon_reply_invocations_specialist_check
  CHECK (specialist IN ('hon', 'claire', 'alex', 'jordan', 'lena', 'maya', 'marcus', 'chad', 'kai'));
ALTER TABLE hon.hon_reply_invocations DROP CONSTRAINT hon_reply_invocations_source_permissions_closed;
ALTER TABLE hon.hon_reply_invocations ADD CONSTRAINT hon_reply_invocations_source_permissions_closed
  CHECK (hon.hon_reply_source_permissions_ok(specialist, source_permissions)
         AND (specialist IN ('hon', 'alex', 'jordan', 'lena', 'maya', 'marcus', 'chad', 'kai') OR cardinality(source_permissions) = 0));

-- 1. A Kai plan is teaching drafts (0211) or, from now on, a team-chat answer (ANALYZE). Marcus and Chad have no
-- agent/task-class constraint; their ANALYZE plans route by the legacy policy order like Alex, Jordan and Lena (0287
-- names no category for them).
ALTER TABLE hon.ai_invocation_plans DROP CONSTRAINT ai_invocation_plans_kai_teaching_only;
ALTER TABLE hon.ai_invocation_plans ADD CONSTRAINT ai_invocation_plans_kai_teaching_only
  CHECK (agent_key <> 'kai' OR task_class IN ('DRAFT_TEACHING', 'ANALYZE'));

-- 6. HQ usage (0328 body plus the three chat specialists).
CREATE OR REPLACE FUNCTION hon.ai_usage_reply_agent(p_specialist text) RETURNS text LANGUAGE sql IMMUTABLE SET search_path=pg_catalog AS $$
  SELECT CASE p_specialist
    WHEN 'claire' THEN 'BUSINESS_PERFORMANCE' WHEN 'alex' THEN 'GENERAL_MANAGEMENT' WHEN 'jordan' THEN 'OPERATIONS'
    WHEN 'lena' THEN 'CREATIVE_COMMERCE' WHEN 'maya' THEN 'RETENTION'
    WHEN 'marcus' THEN 'MARKETING' WHEN 'chad' THEN 'CHAD_FOLLOW_UP' WHEN 'kai' THEN 'TEACHING' ELSE 'HON_REPLY' END $$;

-- 3. 0284 body plus Maya's whole-list summary and the Marcus, Chad and Kai facts (see header 2-3). Grants are kept.
CREATE OR REPLACE FUNCTION hon.read_specialist_school_facts(p_subject text, p_agent text, p_org uuid, p_school uuid, p_target jsonb) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE actor uuid := hon.hon_conversation_actor(p_subject); at timestamptz := clock_timestamp(); perms text[] := '{}'; f jsonb;
  ops boolean; commerce boolean; m uuid; page jsonb; row_ jsonb; after_ text; tuition text;
  rows_ jsonb := '[]'::jsonb; first_ jsonb;
BEGIN
  IF p_org IS DISTINCT FROM hon.current_organization_id() OR p_school IS DISTINCT FROM hon.current_school_id()
     OR NOT (hon.hon_analysis_specialist(p_agent) OR hon.hon_chat_specialist(p_agent)) OR p_agent = 'claire'
     OR NOT hon.principal_has_school_permission(actor, p_org, p_school, hon.ai_agent_capability_permission(p_agent)) THEN
    RAISE EXCEPTION 'HON_SPECIALIST_CAPABILITY_REQUIRED' USING ERRCODE = '42501';
  END IF;
  ops := hon.principal_has_school_permission(actor, p_org, p_school, 'schedule.session.manage');
  commerce := hon.principal_has_school_permission(actor, p_org, p_school, 'marketing.campaign.read');
  IF p_agent = 'maya' AND NOT coalesce(p_target ? 'membershipId', false) THEN
    -- 0806: the whole at-risk list as counts only, read through the 0259 reader itself (every page). No name,
    -- membership id, contact, family, note or amount leaves this function.
    LOOP
      page := hon.read_maya_at_risk_students(p_subject, CASE WHEN after_ IS NULL THEN '{}'::jsonb ELSE jsonb_build_object('after', after_) END);
      first_ := coalesce(first_, page);
      rows_ := rows_ || (page->'items');
      EXIT WHEN page->>'nextAfter' IS NULL;
      after_ := page->>'nextAfter';
    END LOOP;
    f := jsonb_build_object('asOf', first_->'asOf', 'localToday', first_->'localToday', 'tuitionChecked', first_->'tuitionChecked',
      'atRisk', jsonb_build_object('total', jsonb_array_length(rows_), 'byLevel', first_->'counts',
        'byMembershipState', (SELECT coalesce(jsonb_object_agg(s, n), '{}'::jsonb) FROM (SELECT x->>'membershipState' s, count(*) n FROM jsonb_array_elements(rows_) x GROUP BY 1) z),
        'byFactor', (SELECT coalesce(jsonb_object_agg(c, n), '{}'::jsonb) FROM (SELECT y->>'code' c, count(*) n FROM jsonb_array_elements(rows_) x, jsonb_array_elements(x->'factors') y GROUP BY 1) z),
        'bySuggestedNextStep', (SELECT coalesce(jsonb_object_agg(s, n), '{}'::jsonb) FROM (SELECT x->>'suggestedNextStep' s, count(*) n FROM jsonb_array_elements(rows_) x GROUP BY 1) z)));
    perms := ARRAY['retention.review.read'];
    IF (first_->>'tuitionChecked')::boolean THEN
      tuition := hon.require_tuition_reader(p_subject); perms := perms || ARRAY[tuition];
    END IF;
  ELSIF p_agent = 'maya' THEN
    -- 0284: one student's 0259 risk row, read through the 0259 reader itself (which re-proves the direct human,
    -- retention.review.read at this exact school, the COMPLETE entitlement and tuition visibility). No name, contact,
    -- family, note or amount leaves this function: only the factor codes, numbers, state, score, level and step.
    IF jsonb_typeof(p_target) IS DISTINCT FROM 'object' OR jsonb_typeof(p_target->'membershipId') IS DISTINCT FROM 'string'
       OR (p_target->>'membershipId') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$' THEN
      RAISE EXCEPTION 'HON_SPECIALIST_CAPABILITY_REQUIRED' USING ERRCODE = '42501';
    END IF;
    m := lower(p_target->>'membershipId')::uuid;
    IF NOT EXISTS (SELECT 1 FROM hon.memberships x WHERE x.id = m AND x.organization_id = p_org AND x.school_id = p_school) THEN
      RAISE EXCEPTION 'HON_SPECIALIST_CAPABILITY_REQUIRED' USING ERRCODE = '42501';
    END IF;
    -- Every page is read until the student is found or the list ends, so a student anywhere on a long list is exact.
    LOOP
      page := hon.read_maya_at_risk_students(p_subject, CASE WHEN after_ IS NULL THEN '{}'::jsonb ELSE jsonb_build_object('after', after_) END);
      SELECT x INTO row_ FROM jsonb_array_elements(page->'items') x WHERE (x->>'membershipId')::uuid = m;
      EXIT WHEN row_ IS NOT NULL OR page->>'nextAfter' IS NULL;
      after_ := page->>'nextAfter';
    END LOOP;
    f := jsonb_build_object('asOf', page->'asOf', 'localToday', page->'localToday', 'tuitionChecked', page->'tuitionChecked',
      'student', CASE WHEN row_ IS NULL THEN jsonb_build_object('onAtRiskList', false)
        ELSE jsonb_build_object('onAtRiskList', true, 'membershipState', row_->'membershipState', 'score', row_->'score',
          'level', row_->'level', 'suggestedNextStep', row_->'suggestedNextStep', 'factors', row_->'factors') END);
    perms := ARRAY['retention.review.read'];
    IF (page->>'tuitionChecked')::boolean THEN
      tuition := hon.require_tuition_reader(p_subject); perms := perms || ARRAY[tuition];
    END IF;
  ELSIF p_agent = 'marcus' THEN
    -- 0806: the 0641 marketing facts (aggregate counts; campaign and form names are staff-written untrusted text).
    IF NOT hon.principal_has_school_permission(actor, p_org, p_school, 'marketing.campaign.read') THEN
      RAISE EXCEPTION 'HON_SPECIALIST_CAPABILITY_REQUIRED' USING ERRCODE = '42501';
    END IF;
    f := hon.marcus_review_facts(jsonb_build_object('period', 'LAST_30_DAYS', 'question', '')) - 'brief';
    perms := ARRAY['marketing.assistant.use', 'marketing.campaign.read'];
  ELSIF p_agent = 'chad' THEN
    -- 0806: the lead pipeline as counts only. Stage names are staff-written untrusted text. No lead or person row.
    IF NOT hon.principal_has_school_permission(actor, p_org, p_school, 'crm.lead.read') THEN
      RAISE EXCEPTION 'HON_SPECIALIST_CAPABILITY_REQUIRED' USING ERRCODE = '42501';
    END IF;
    WITH l AS (
      SELECT x.status::text status, x.created_at, x.next_follow_up_at, x.won_at, x.lost_at, x.pipeline_stage_id,
        coalesce(nullif(left(x.source_code, 40), ''), 'UNKNOWN') source,
        coalesce((SELECT max(a.occurred_at) FROM hon.crm_activities a WHERE a.lead_id = x.id AND a.organization_id = x.organization_id
                    AND a.school_id = x.school_id), x.created_at) last_touch
      FROM hon.crm_leads x WHERE x.organization_id = p_org AND x.school_id = p_school)
    SELECT jsonb_build_object('localToday', to_char(hon.membership_school_today(), 'YYYY-MM-DD'),
      'openLeads', count(*) FILTER (WHERE status = 'OPEN'),
      'newLast7Days', count(*) FILTER (WHERE created_at >= at - interval '7 days'),
      'newLast30Days', count(*) FILTER (WHERE created_at >= at - interval '30 days'),
      'wonLast30Days', count(*) FILTER (WHERE won_at >= at - interval '30 days'),
      'lostLast30Days', count(*) FILTER (WHERE lost_at >= at - interval '30 days'),
      'openByAge', jsonb_build_object('under7Days', count(*) FILTER (WHERE status = 'OPEN' AND created_at >= at - interval '7 days'),
        'days7To30', count(*) FILTER (WHERE status = 'OPEN' AND created_at < at - interval '7 days' AND created_at >= at - interval '30 days'),
        'over30Days', count(*) FILTER (WHERE status = 'OPEN' AND created_at < at - interval '30 days')),
      'openNoActivity7Days', count(*) FILTER (WHERE status = 'OPEN' AND last_touch < at - interval '7 days'),
      'followUpsOverdue', count(*) FILTER (WHERE status = 'OPEN' AND next_follow_up_at < at),
      'followUpsDueNext7Days', count(*) FILTER (WHERE status = 'OPEN' AND next_follow_up_at >= at AND next_follow_up_at < at + interval '7 days'),
      'openWithoutFollowUp', count(*) FILTER (WHERE status = 'OPEN' AND next_follow_up_at IS NULL),
      'openByStage', coalesce((SELECT jsonb_agg(jsonb_build_object('stage', left(s.name, 60), 'open', s.n) ORDER BY s.position, s.id) FROM (
          SELECT st.id, st.name, st.position, count(*) n FROM l JOIN hon.crm_pipeline_stages st ON st.id = l.pipeline_stage_id
            AND st.organization_id = p_org AND st.school_id = p_school WHERE l.status = 'OPEN' GROUP BY st.id, st.name, st.position
          ORDER BY count(*) DESC, st.id LIMIT 12) s), '[]'::jsonb),
      'newBySourceLast30Days', coalesce((SELECT jsonb_agg(jsonb_build_object('source', s.source, 'leads', s.n, 'won', s.won) ORDER BY s.n DESC, s.source) FROM (
          SELECT source, count(*) n, count(*) FILTER (WHERE status = 'WON') won FROM l WHERE created_at >= at - interval '30 days'
          GROUP BY source ORDER BY count(*) DESC, source LIMIT 8) s), '[]'::jsonb))
      INTO f FROM l;
    perms := ARRAY['crm.assistant.follow_up_draft', 'crm.lead.read'];
  ELSIF p_agent = 'kai' THEN
    -- 0806: the school's published curricula and testing as counts (curriculum and rank names are staff-written untrusted
    -- text), plus Jordan's operations section when this human also holds schedule.session.manage. No student row.
    f := jsonb_build_object('localToday', to_char(hon.membership_school_today(), 'YYYY-MM-DD'),
      'curricula', coalesce((SELECT jsonb_agg(jsonb_build_object('name', left(c.name, 80), 'model', c.model_code,
          'ranks', (SELECT count(*) FROM hon.curriculum_ranks r WHERE r.curriculum_id = c.id AND r.organization_id = p_org AND r.school_id = p_school),
          'requiredRequirements', (SELECT count(*) FROM hon.curriculum_requirements q JOIN hon.curriculum_ranks r ON r.id = q.curriculum_rank_id
              WHERE r.curriculum_id = c.id AND q.organization_id = p_org AND q.school_id = p_school AND q.is_required),
          'activeStudents', (SELECT count(*) FROM hon.student_curriculum_enrollments e WHERE e.curriculum_id = c.id AND e.organization_id = p_org
              AND e.school_id = p_school AND e.status = 'ACTIVE'),
          'studentsByRank', coalesce((SELECT jsonb_agg(jsonb_build_object('rank', left(r.name, 60), 'students', r.n) ORDER BY r.progression_order) FROM (
              SELECT r.name, r.progression_order, count(e.id) n FROM hon.curriculum_ranks r
              LEFT JOIN hon.student_curriculum_enrollments e ON e.current_rank_id = r.id AND e.organization_id = p_org AND e.school_id = p_school AND e.status = 'ACTIVE'
              WHERE r.curriculum_id = c.id AND r.organization_id = p_org AND r.school_id = p_school
              GROUP BY r.id, r.name, r.progression_order ORDER BY r.progression_order LIMIT 20) r), '[]'::jsonb),
          'testingEventsNext30Days', (SELECT count(*) FROM hon.testing_events t WHERE t.curriculum_id = c.id AND t.organization_id = p_org AND t.school_id = p_school
              AND t.status IN ('DRAFT', 'OPEN', 'CLOSED') AND t.starts_at >= at AND t.starts_at < at + interval '30 days'),
          'testingCandidatesNext30Days', (SELECT count(*) FROM hon.testing_candidates k JOIN hon.testing_events t ON t.id = k.testing_event_id
              WHERE t.curriculum_id = c.id AND t.organization_id = p_org AND t.school_id = p_school AND k.organization_id = p_org AND k.school_id = p_school
              AND t.status IN ('DRAFT', 'OPEN', 'CLOSED') AND t.starts_at >= at AND t.starts_at < at + interval '30 days' AND k.result <> 'WITHDRAWN'))
          ORDER BY c.name, c.id)
        FROM (SELECT * FROM hon.curricula WHERE organization_id = p_org AND school_id = p_school AND lifecycle = 'PUBLISHED' ORDER BY name, id LIMIT 10) c), '[]'::jsonb),
      'operations', CASE WHEN ops THEN hon.hon_school_operations_facts(p_org, p_school, at) ELSE jsonb_build_object('availability', 'NOT_AUTHORIZED') END);
    perms := ARRAY['teaching.assistant.use'] || CASE WHEN ops THEN ARRAY['schedule.session.manage'] ELSE '{}'::text[] END;
  ELSIF p_agent = 'jordan' THEN
    f := hon.hon_school_operations_facts(p_org, p_school, at); perms := ARRAY['schedule.session.manage'];
  ELSIF p_agent = 'lena' THEN
    f := hon.hon_school_creative_commerce_facts(p_org, p_school, at); perms := ARRAY['marketing.campaign.read'];
  ELSE
    -- Alex: the Command Center projection re-checks reporting.view itself (a refusal raises insufficient_privilege).
    f := jsonb_build_object('commandCenter', hon.read_school_command_center(p_subject, p_org, p_school)->'metrics',
      'operations', CASE WHEN ops THEN hon.hon_school_operations_facts(p_org, p_school, at) ELSE jsonb_build_object('availability', 'NOT_AUTHORIZED') END,
      'creativeCommerce', CASE WHEN commerce THEN hon.hon_school_creative_commerce_facts(p_org, p_school, at) ELSE jsonb_build_object('availability', 'NOT_AUTHORIZED') END);
    perms := ARRAY['reporting.view'] || CASE WHEN ops THEN ARRAY['schedule.session.manage'] ELSE '{}'::text[] END
                                     || CASE WHEN commerce THEN ARRAY['marketing.campaign.read'] ELSE '{}'::text[] END;
  END IF;
  RETURN jsonb_build_object('facts', f, 'sourcePermissions', to_jsonb(perms));
END $$;

-- 1-2. The 0635 wrapper keeps the switch check; this is the 0284 body behind it plus the chat specialists and Maya's
-- whole-list question. It keeps no runtime or public grant.
CREATE OR REPLACE FUNCTION hon.begin_hon_turn_0284(p_subject text, p_conversation uuid, p_input jsonb, p_key uuid) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE actor uuid := hon.hon_conversation_actor(p_subject); c hon.hon_conversations%ROWTYPE; t hon.hon_conversation_turns%ROWTYPE;
  fingerprint text; d jsonb; agent text; target jsonb; v jsonb; handoff boolean; wid uuid;
  mode text; prior hon.hon_reply_invocations%ROWTYPE; step integer := 1;
  src hon.hon_reply_invocations%ROWTYPE; orch uuid;
BEGIN
  IF p_key IS NULL OR p_input IS NULL OR jsonb_typeof(p_input) <> 'object' OR NOT p_input ?& ARRAY['text', 'delegation']
     OR EXISTS (SELECT 1 FROM jsonb_object_keys(p_input) k WHERE k NOT IN ('text', 'delegation', 'replyMode', 'continueTurnId', 'fromSuggestionTurnId', 'summarizeTurnId'))
     -- C2 reply mode and continuation belong to a question for HON only.
     OR ((p_input ? 'replyMode' OR p_input ? 'continueTurnId' OR p_input ? 'summarizeTurnId') AND jsonb_typeof(p_input->'delegation') IS DISTINCT FROM 'null')
     -- C3b: a group summary is a fresh question, never a continuation.
     OR (p_input ? 'summarizeTurnId' AND (p_input ? 'continueTurnId' OR jsonb_typeof(p_input->'summarizeTurnId') <> 'string'
         OR (p_input->>'summarizeTurnId') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'))
     -- C3a: confirming a suggestion belongs to a delegation turn only.
     OR (p_input ? 'fromSuggestionTurnId' AND (jsonb_typeof(p_input->'delegation') IS DISTINCT FROM 'object' OR jsonb_typeof(p_input->'fromSuggestionTurnId') <> 'string'
         OR (p_input->>'fromSuggestionTurnId') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'))
     OR (p_input ? 'replyMode' AND (jsonb_typeof(p_input->'replyMode') <> 'string' OR p_input->>'replyMode' NOT IN ('STANDARD', 'DETAILED')))
     OR (p_input ? 'continueTurnId' AND (jsonb_typeof(p_input->'continueTurnId') <> 'string'
         OR (p_input->>'continueTurnId') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'))
     OR jsonb_typeof(p_input->'text') IS DISTINCT FROM 'string' OR NOT hon.marketing_safe_text(p_input->>'text', 2000)
     OR jsonb_typeof(p_input->'delegation') NOT IN ('object', 'null') THEN
    RAISE EXCEPTION 'INVALID_HON_TURN' USING ERRCODE = '22023';
  END IF;
  d := p_input->'delegation'; agent := d->>'agentKey';
  -- Each specialist's own typed target only; the specialist re-validates and re-authorizes it.
  IF jsonb_typeof(d) = 'null' THEN
    -- C2: a question for HON. The question is the turn's own text; HON answers it, nothing is handed to a specialist.
    agent := 'hon';
    target := jsonb_build_object('question', btrim(p_input->>'text'));
    IF length(target->>'question') = 0 THEN RAISE EXCEPTION 'INVALID_HON_TURN' USING ERRCODE = '22023'; END IF;
  ELSIF agent = 'marcus' AND NOT EXISTS (SELECT 1 FROM jsonb_object_keys(d) k WHERE k NOT IN ('agentKey', 'campaignId')) AND jsonb_typeof(d->'campaignId') = 'string'
     AND (d->>'campaignId') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$' THEN
    target := jsonb_build_object('campaignId', lower(d->>'campaignId'), 'request', hon.hon_canonical_request_text(p_input->>'text'));
    IF NOT hon.marketing_safe_text(target->>'request', 2000) OR length(target->>'request') = 0 THEN RAISE EXCEPTION 'INVALID_HON_TURN' USING ERRCODE = '22023'; END IF;
  ELSIF agent = 'kai' AND NOT EXISTS (SELECT 1 FROM jsonb_object_keys(d) k WHERE k NOT IN ('agentKey', 'curriculumId')) AND jsonb_typeof(d->'curriculumId') = 'string'
     AND (d->>'curriculumId') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$' AND length(btrim(p_input->>'text')) <= 1200 THEN
    -- K2: teaching is Kai's only. The legacy 'claire' teaching alias (K1, one release) is retired and refused below.
    target := jsonb_build_object('curriculumId', lower(d->>'curriculumId'), 'brief', p_input->>'text');
  ELSIF agent = 'maya' AND NOT EXISTS (SELECT 1 FROM jsonb_object_keys(d) k WHERE k NOT IN ('agentKey', 'membershipId')) AND jsonb_typeof(d->'membershipId') = 'string'
     AND (d->>'membershipId') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$' THEN
    -- 0284: Maya explains one at-risk student and suggests a check-in message. The target is that membership at this
    -- exact school (another school's or organization's membership is refused here and re-checked when facts are read).
    IF NOT EXISTS (SELECT 1 FROM hon.memberships m WHERE m.id = lower(d->>'membershipId')::uuid
                   AND m.organization_id = hon.current_organization_id() AND m.school_id = hon.current_school_id()) THEN
      RAISE EXCEPTION 'INVALID_HON_TURN' USING ERRCODE = '22023';
    END IF;
    target := jsonb_build_object('question', btrim(p_input->>'text'), 'membershipId', lower(d->>'membershipId'));
    IF length(target->>'question') = 0 THEN RAISE EXCEPTION 'INVALID_HON_TURN' USING ERRCODE = '22023'; END IF;
  ELSIF (hon.hon_analysis_specialist(agent) OR hon.hon_chat_specialist(agent)) AND NOT EXISTS (SELECT 1 FROM jsonb_object_keys(d) k WHERE k <> 'agentKey') THEN
    -- 0806: also Maya (whole at-risk list) and the chat specialists Marcus, Chad and Kai (a bare { agentKey }).
    -- K2: Claire, Business Performance; 0260: Alex (general management), Jordan (operations), Lena (creative & commerce).
    -- A read-only analysis of the school's own aggregate facts for that specialist; the question is the turn's own text.
    -- Nothing is drafted, sent, approved or changed.
    target := jsonb_build_object('question', btrim(p_input->>'text'));
    IF length(target->>'question') = 0 THEN RAISE EXCEPTION 'INVALID_HON_TURN' USING ERRCODE = '22023'; END IF;
  ELSIF agent = 'chad' AND NOT EXISTS (SELECT 1 FROM jsonb_object_keys(d) k WHERE k NOT IN ('agentKey', 'leadId', 'expectedLeadVersion', 'purpose'))
     AND jsonb_typeof(d->'leadId') = 'string' AND (d->>'leadId') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
     AND jsonb_typeof(d->'expectedLeadVersion') = 'number' AND (d->>'expectedLeadVersion') ~ '^[1-9][0-9]{0,8}$'
     AND d->>'purpose' IN ('INTRODUCTION', 'CHECK_IN', 'TRIAL_REMINDER', 'REENGAGEMENT') THEN
    -- Chad drafts from the lead record; the human text is kept as the conversation note only and is not sent.
    target := jsonb_build_object('leadId', lower(d->>'leadId'), 'expectedLeadVersion', (d->>'expectedLeadVersion')::integer, 'purpose', d->>'purpose');
  ELSE
    RAISE EXCEPTION 'HON_DELEGATION_REQUIRED' USING ERRCODE = '22023';
  END IF;
  fingerprint := encode(sha256(convert_to(p_input::text, 'UTF8')), 'hex');
  SELECT * INTO c FROM hon.hon_conversations WHERE id = p_conversation AND organization_id = hon.current_organization_id() AND school_id = hon.current_school_id() AND owner_principal_id = actor FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'HON_CONVERSATION_NOT_FOUND' USING ERRCODE = 'P0002'; END IF;
  -- The conversation row lock can wait behind another turn: authority is held and checked again before any turn row.
  PERFORM hon.hon_conversation_hold_actor(p_subject, actor);
  SELECT * INTO t FROM hon.hon_conversation_turns WHERE conversation_id = c.id AND idempotency_key = p_key;
  IF FOUND THEN
    IF t.request_hash <> fingerprint THEN RAISE EXCEPTION 'HON_TURN_REPLAY_SWAP' USING ERRCODE = '23505'; END IF;
  ELSE
    IF c.turn_count >= 200 THEN RAISE EXCEPTION 'HON_CONVERSATION_FULL' USING ERRCODE = '23514'; END IF;
    INSERT INTO hon.hon_conversation_turns (organization_id, school_id, conversation_id, requested_by, seq, text, agent_key, delegation, delegation_fingerprint,
        idempotency_key, request_hash)
    VALUES (c.organization_id, c.school_id, c.id, actor, c.turn_count + 1, btrim(p_input->>'text'), agent, target,
        encode(sha256(convert_to(target::text, 'UTF8')), 'hex'), p_key, fingerprint) RETURNING * INTO t;
    handoff := true;
    UPDATE hon.hon_conversations SET turn_count = turn_count + 1, updated_at = clock_timestamp() WHERE id = c.id;
    IF agent = 'hon' THEN
      -- The reply is created with the turn, under the same AI planning access gate and S4 start guard (HQ pause,
      -- exception, access state): a refused question records no turn at all.
      PERFORM hon.require_ai_invocation_plan_access();
      mode := coalesce(p_input->>'replyMode', 'STANDARD');
      IF p_input ? 'continueTurnId' THEN
        -- Continue a cut-off answer: this human's own COMPLETED, truncated HON reply in this conversation, below the
        -- step limit and not yet continued (the conversation row lock above serializes concurrent continuations).
        -- The continuation keeps the answer's mode; it is its own planned, reserved and settled call.
        SELECT * INTO prior FROM hon.hon_reply_invocations WHERE turn_id = lower(p_input->>'continueTurnId')::uuid AND conversation_id = c.id
          AND organization_id = c.organization_id AND school_id = c.school_id AND requested_by = actor FOR UPDATE;
        IF NOT FOUND OR prior.status <> 'COMPLETED' OR NOT prior.truncated OR prior.step >= hon.hon_reply_max_steps()
           OR NOT hon.hon_reply_source_allowed(prior) OR prior.specialist <> 'hon'
           OR EXISTS (SELECT 1 FROM hon.hon_reply_invocations n WHERE n.continues_turn_id = prior.turn_id)
           OR (p_input ? 'replyMode' AND p_input->>'replyMode' <> prior.reply_mode) THEN
          RAISE EXCEPTION 'HON_REPLY_NOT_CONTINUABLE' USING ERRCODE = '22023';
        END IF;
        mode := prior.reply_mode; step := prior.step + 1;
      END IF;
      -- C3b: refuse early (before any reply row references the group); the same check runs again after every write.
      IF p_input ? 'summarizeTurnId'
         AND hon.hon_orchestration_summary_facts(p_subject, c.id, actor, lower(p_input->>'summarizeTurnId')::uuid) IS NULL THEN
        RAISE EXCEPTION 'HON_GROUP_NOT_SUMMARIZABLE' USING ERRCODE = '22023';
      END IF;
      INSERT INTO hon.work_items (organization_id, school_id, work_type, status, subject_type, subject_id, payload, correlation_id)
      VALUES (c.organization_id, c.school_id, 'AI_' || (hon.hon_reply_limits(mode)->>'taskClass'), 'READY', 'HON_CONVERSATION_TURN', t.id, '{}',
        nullif(current_setting('app.hon_request_id', true), '')::uuid)
      RETURNING id INTO wid;
      INSERT INTO hon.hon_reply_invocations (organization_id, school_id, conversation_id, turn_id, requested_by, work_item_id, reply_mode, step, continues_turn_id,
          summarizes_turn_id)
      VALUES (c.organization_id, c.school_id, c.id, t.id, actor, wid, mode, step, prior.turn_id, lower(p_input->>'summarizeTurnId')::uuid);
      -- C3b: a summary of a confirmed group. Checked after every write above (the turn, count, work item and reply rows
      -- can wait on locks): the group of this human's own answer in this conversation, that answer still visible to
      -- them, and every member finished (COMPLETED, FAILED or PARTIAL; never PENDING, NEEDS_REVIEW or UNKNOWN).
      -- A refusal rolls everything back: no turn is recorded.
      IF p_input ? 'summarizeTurnId'
         AND hon.hon_orchestration_summary_facts(p_subject, c.id, actor, lower(p_input->>'summarizeTurnId')::uuid) IS NULL THEN
        RAISE EXCEPTION 'HON_GROUP_NOT_SUMMARIZABLE' USING ERRCODE = '22023';
      END IF;
    ELSIF hon.hon_analysis_specialist(agent) OR (hon.hon_chat_specialist(agent) AND target ? 'question') THEN
      -- 0806: a chat specialist's question is never confirmed from a suggestion (their suggestions stay drafts).
      IF hon.hon_chat_specialist(agent) AND p_input ? 'fromSuggestionTurnId' THEN
        RAISE EXCEPTION 'HON_SUGGESTION_NOT_CONFIRMABLE' USING ERRCODE = '22023';
      END IF;
      -- The specialist's capability (0212 binding: Claire and Alex reporting.view, Jordan schedule.session.manage, Lena
      -- marketing.campaign.read), under the same AI planning gate and S4 start guard as HON. Checked before the reply row
      -- and again after it (the work item and reply inserts can wait on locks); a refusal rolls everything back, so no
      -- turn is recorded.
      PERFORM hon.require_ai_invocation_plan_access();
      IF NOT hon.principal_has_school_permission(actor, c.organization_id, c.school_id, hon.ai_agent_capability_permission(agent)) THEN
        RAISE EXCEPTION '%', CASE WHEN agent = 'claire' THEN 'CLAIRE_REPORTING_REQUIRED' ELSE 'HON_SPECIALIST_CAPABILITY_REQUIRED' END USING ERRCODE = '42501';
      END IF;
      -- K2c: a specialist question confirmed from HON's suggestion joins that answer's group under the same C3a rules:
      -- this human's own whole COMPLETED HON answer in this conversation, visible now, still suggesting this agent for
      -- them (capability-filtered, 0214; of the specialists only Claire is in the closed set), and the agent not already
      -- confirmed from it. Re-validated after every write below.
      IF p_input ? 'fromSuggestionTurnId' THEN
        SELECT * INTO src FROM hon.hon_reply_invocations WHERE turn_id = lower(p_input->>'fromSuggestionTurnId')::uuid AND conversation_id = c.id
          AND organization_id = c.organization_id AND school_id = c.school_id AND requested_by = actor;
        IF NOT FOUND OR src.status <> 'COMPLETED' OR src.truncated OR src.specialist <> 'hon' OR NOT hon.hon_reply_visible(p_subject, src.turn_id)
           OR NOT agent = ANY (hon.hon_reply_allowed_suggestions(actor, c.organization_id, c.school_id, src.suggested_agents))
           OR EXISTS (SELECT 1 FROM hon.hon_orchestrations o JOIN hon.hon_orchestration_members m ON m.orchestration_id = o.id
                      WHERE o.source_turn_id = src.turn_id AND m.agent_key = agent) THEN
          RAISE EXCEPTION 'HON_SUGGESTION_NOT_CONFIRMABLE' USING ERRCODE = '22023';
        END IF;
        INSERT INTO hon.hon_orchestrations (organization_id, school_id, conversation_id, requested_by, source_turn_id)
        VALUES (c.organization_id, c.school_id, c.id, actor, src.turn_id) ON CONFLICT (source_turn_id) DO NOTHING;
        SELECT id INTO STRICT orch FROM hon.hon_orchestrations WHERE source_turn_id = src.turn_id;
        INSERT INTO hon.hon_orchestration_members (orchestration_id, organization_id, school_id, agent_key, turn_id)
        VALUES (orch, c.organization_id, c.school_id, agent, t.id);
      END IF;
      INSERT INTO hon.work_items (organization_id, school_id, work_type, status, subject_type, subject_id, payload, correlation_id)
      VALUES (c.organization_id, c.school_id, 'AI_' || (hon.hon_reply_limits('DETAILED')->>'taskClass'), 'READY', 'HON_CONVERSATION_TURN', t.id, '{}',
        nullif(current_setting('app.hon_request_id', true), '')::uuid)
      RETURNING id INTO wid;
      INSERT INTO hon.hon_reply_invocations (organization_id, school_id, conversation_id, turn_id, requested_by, work_item_id, reply_mode, step, specialist)
      VALUES (c.organization_id, c.school_id, c.id, t.id, actor, wid, 'DETAILED', 1, agent);
      PERFORM hon.hon_conversation_hold_actor(p_subject, actor);
      PERFORM hon.require_ai_invocation_plan_access();
      IF NOT hon.principal_has_school_permission(actor, c.organization_id, c.school_id, hon.ai_agent_capability_permission(agent)) THEN
        RAISE EXCEPTION '%', CASE WHEN agent = 'claire' THEN 'CLAIRE_REPORTING_REQUIRED' ELSE 'HON_SPECIALIST_CAPABILITY_REQUIRED' END USING ERRCODE = '42501';
      END IF;
      -- K2c: the confirmed source, from a fresh read after every write (group, member, work item and reply rows).
      IF p_input ? 'fromSuggestionTurnId'
         AND (NOT EXISTS (SELECT 1 FROM hon.hon_reply_invocations r WHERE r.turn_id = src.turn_id AND r.conversation_id = c.id
                            AND r.organization_id = c.organization_id AND r.school_id = c.school_id AND r.requested_by = actor
                            AND r.status = 'COMPLETED' AND NOT r.truncated AND r.specialist = 'hon'
                            AND agent = ANY (hon.hon_reply_allowed_suggestions(actor, c.organization_id, c.school_id, r.suggested_agents)))
              OR NOT hon.hon_reply_visible(p_subject, src.turn_id)) THEN
        RAISE EXCEPTION 'HON_SUGGESTION_NOT_CONFIRMABLE' USING ERRCODE = '22023';
      END IF;
    ELSIF p_input ? 'fromSuggestionTurnId' THEN
      -- C3a: confirm a suggested specialist. The source is this human's own whole, COMPLETED HON answer in this
      -- conversation, visible to them now, whose current suggestions (capability-filtered, 0214) name this agent, and
      -- the agent was not already confirmed from it. The conversation row lock above serializes confirmations.
      SELECT * INTO src FROM hon.hon_reply_invocations WHERE turn_id = lower(p_input->>'fromSuggestionTurnId')::uuid AND conversation_id = c.id
        AND organization_id = c.organization_id AND school_id = c.school_id AND requested_by = actor;
      IF NOT FOUND OR src.status <> 'COMPLETED' OR src.truncated OR NOT hon.hon_reply_visible(p_subject, src.turn_id)
         OR NOT agent = ANY (hon.hon_reply_allowed_suggestions(actor, c.organization_id, c.school_id, src.suggested_agents))
         OR EXISTS (SELECT 1 FROM hon.hon_orchestrations o JOIN hon.hon_orchestration_members m ON m.orchestration_id = o.id
                    WHERE o.source_turn_id = src.turn_id AND m.agent_key = agent) THEN
        RAISE EXCEPTION 'HON_SUGGESTION_NOT_CONFIRMABLE' USING ERRCODE = '22023';
      END IF;
      INSERT INTO hon.hon_orchestrations (organization_id, school_id, conversation_id, requested_by, source_turn_id)
      VALUES (c.organization_id, c.school_id, c.id, actor, src.turn_id) ON CONFLICT (source_turn_id) DO NOTHING;
      SELECT id INTO STRICT orch FROM hon.hon_orchestrations WHERE source_turn_id = src.turn_id;
      INSERT INTO hon.hon_orchestration_members (orchestration_id, organization_id, school_id, agent_key, turn_id)
      VALUES (orch, c.organization_id, c.school_id, agent, t.id);
      -- The group and member writes above can wait on locks, and access, a grant or the answer's visibility can
      -- lapse meanwhile. Re-validate the exact source from a fresh read before handing off: still this human's own
      -- whole COMPLETED answer at this school, visible now (which re-checks the actor), and still suggesting an agent
      -- they may use. A refusal here rolls back the turn, the count, the group and the member together. The
      -- duplicate check is not repeated: the member row this call just wrote would match it.
      IF NOT EXISTS (SELECT 1 FROM hon.hon_reply_invocations r WHERE r.turn_id = src.turn_id AND r.conversation_id = c.id
                       AND r.organization_id = c.organization_id AND r.school_id = c.school_id AND r.requested_by = actor
                       AND r.status = 'COMPLETED' AND NOT r.truncated
                       AND agent = ANY (hon.hon_reply_allowed_suggestions(actor, c.organization_id, c.school_id, r.suggested_agents)))
         OR NOT hon.hon_reply_visible(p_subject, src.turn_id) THEN
        RAISE EXCEPTION 'HON_SUGGESTION_NOT_CONFIRMABLE' USING ERRCODE = '22023';
      END IF;
    END IF;
  END IF;
  v := hon.hon_turn_view(t);
  -- HON's own answer, or an analysis specialist's (K2, 0260): both are reply invocations. A legacy 'claire' teaching turn has none.
  IF t.agent_key = 'hon' OR EXISTS (SELECT 1 FROM hon.hon_reply_invocations r WHERE r.turn_id = t.id) THEN
    -- Only a reply that never left PENDING is handed to the reply service again; its prepare admits one caller.
    handoff := EXISTS (SELECT 1 FROM hon.hon_reply_invocations r WHERE r.turn_id = t.id AND r.status = 'PENDING');
    RETURN jsonb_build_object('turnId', t.id, 'agentKey', t.agent_key, 'delegation', NULL, 'handOff', handoff);
  END IF;
  IF handoff IS NULL THEN
    handoff := t.failure_reason IS NULL AND v->>'invocationId' IS NULL
      AND (t.handoff_claimed_at IS NULL OR t.handoff_claimed_at <= clock_timestamp() - interval '5 minutes');
  END IF;
  IF handoff THEN UPDATE hon.hon_conversation_turns SET handoff_claimed_at = clock_timestamp() WHERE id = t.id; END IF;
  RETURN jsonb_build_object('turnId', t.id, 'agentKey', hon.hon_presented_agent(t.agent_key), 'delegation', t.delegation, 'handOff', handoff);
END $$;

-- 4. 0451 body plus the 0806 team answers (see header 4).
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
  -- K2/0260: an analysis specialist gets its facts and the question only (no conversation history).
  IF i.specialist = 'hon' THEN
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
    WHEN NOT analyst AND (school_facts IS NOT NULL OR derived) AND NOT hon.principal_has_school_permission(actor, i.organization_id, i.school_id, 'reporting.view') THEN 'SOURCE_ACCESS_REFUSED'
    -- 0451: every permission the included team answers used, re-checked at the live clock.
    WHEN NOT analyst AND EXISTS (SELECT 1 FROM unnest(team_perms) q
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
  UPDATE hon.hon_reply_invocations SET used_reporting = CASE WHEN analyst THEN 'reporting.view' = ANY (spec_perms) ELSE school_facts IS NOT NULL OR derived END,
    -- 0451: HON's answer is concealed later if any permission behind the team answers it used lapses.
    source_permissions = CASE WHEN analyst THEN spec_perms ELSE team_perms END, context_digest = encode(sha256(convert_to(jsonb_build_object('question', t.text, 'facts', facts)::text, 'UTF8')), 'hex')
  WHERE id = i.id;
  RETURN jsonb_build_object('providerId', p.provider_id, 'modelId', p.model_id, 'providerRequestId', i.provider_request_id,
    'specialist', i.specialist, 'replyMode', i.reply_mode, 'step', i.step, 'question', t.text, 'facts', facts::text, 'inputBudget', p.input_budget, 'outputBudget', p.output_budget,
    'maxCostMicrounits', p.max_provider_cost_microunits);
END $$;

-- 5. 0229 body plus this only (see header 5). Chad and Kai answers already take the reply branch first.
CREATE OR REPLACE FUNCTION hon.hon_turn_view(t hon.hon_conversation_turns) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE inv_id uuid; inv_status text; inv_reason text; work uuid; action uuid; updated timestamptz; status text; reason text; reply boolean := false;
BEGIN
  -- 0806: a Marcus chat answer is a reply row; only a Marcus turn without one is a marketing draft.
  IF t.agent_key = 'marcus' AND NOT EXISTS (SELECT 1 FROM hon.hon_reply_invocations r WHERE r.turn_id = t.id) THEN
    SELECT id, i.status, i.reason, work_item_id, action_request_id, updated_at INTO inv_id, inv_status, inv_reason, work, action, updated
    FROM hon.marketing_ai_invocations i WHERE organization_id = t.organization_id AND school_id = t.school_id AND requested_by = t.requested_by AND idempotency_key = t.id
      AND i.request_hash = t.delegation_fingerprint;
  ELSIF t.agent_key = 'hon' OR EXISTS (SELECT 1 FROM hon.hon_reply_invocations r WHERE r.turn_id = t.id) THEN
    -- HON's answer, or Claire's analysis (K2): the reply invocation is the turn's state.
    SELECT id, i.status, i.reason, work_item_id, NULL::uuid, updated_at INTO inv_id, inv_status, inv_reason, work, action, updated
    FROM hon.hon_reply_invocations i WHERE organization_id = t.organization_id AND school_id = t.school_id AND requested_by = t.requested_by AND turn_id = t.id;
    reply := true;
  ELSIF t.agent_key IN ('kai', 'claire') THEN
    SELECT id, i.status, i.reason, work_item_id, action_request_id, updated_at INTO inv_id, inv_status, inv_reason, work, action, updated
    FROM hon.teaching_ai_invocations i WHERE organization_id = t.organization_id AND school_id = t.school_id AND requested_by = t.requested_by AND idempotency_key = t.id
      AND i.request_hash = t.delegation_fingerprint;
  ELSE
    SELECT id, i.status, i.reason, work_item_id, action_request_id, updated_at INTO inv_id, inv_status, inv_reason, work, action, updated
    FROM hon.chad_follow_up_invocations i WHERE organization_id = t.organization_id AND school_id = t.school_id AND requested_by = t.requested_by AND idempotency_key = t.id
      AND i.request_hash = t.delegation_fingerprint;
  END IF;
  IF reply THEN
    -- C2: the reply is created with the turn. A pending reply that has not started within five minutes is UNKNOWN
    -- (resending with the same Idempotency-Key resumes it); a SENDING reply past the stale limit is UNKNOWN.
    status := CASE
      WHEN inv_id IS NULL THEN 'UNKNOWN'
      WHEN inv_status = 'PENDING' AND updated <= clock_timestamp() - interval '5 minutes' THEN 'UNKNOWN'
      WHEN inv_status = 'SENDING' AND updated <= clock_timestamp() - hon.ai_sending_stale_after() THEN 'UNKNOWN'
      WHEN inv_status IN ('PENDING', 'SENDING', 'RESULT_HELD') THEN 'PROCESSING'
      WHEN inv_status = 'COMPLETED' THEN 'COMPLETED'
      WHEN inv_status IN ('CONFIGURATION_REQUIRED', 'BLOCKED', 'FAILED') THEN 'FAILED'
      ELSE 'UNKNOWN' END;
    reason := CASE WHEN inv_status = 'RESULT_HELD' THEN 'RESULT_HELD' WHEN inv_status = 'CONFIGURATION_REQUIRED' THEN 'CONFIGURATION_REQUIRED'
                   WHEN inv_status = 'PENDING' AND status = 'UNKNOWN' THEN 'HANDOFF_NOT_CONFIRMED'
                   WHEN status IN ('FAILED', 'UNKNOWN') THEN coalesce(inv_reason, inv_status, 'HANDOFF_NOT_CONFIRMED') END;
  ELSIF inv_id IS NULL THEN
    -- Not yet handed over (or the hand-over never started): a recorded refusal is FAILED; a hand-over that did not
    -- finish within five minutes is UNKNOWN (resending with the same Idempotency-Key resumes it); otherwise PROCESSING.
    status := CASE WHEN t.failure_reason IS NOT NULL THEN 'FAILED' WHEN coalesce(t.handoff_claimed_at, t.created_at) <= clock_timestamp() - interval '5 minutes' THEN 'UNKNOWN' ELSE 'PROCESSING' END;
    reason := coalesce(t.failure_reason, CASE WHEN status = 'UNKNOWN' THEN 'HANDOFF_NOT_CONFIRMED' END);
  ELSE
    -- Specialist state is authoritative. Anything not listed is UNKNOWN, never success.
    status := CASE
      WHEN inv_status = 'SENDING' AND updated <= clock_timestamp() - hon.ai_sending_stale_after() THEN 'UNKNOWN'
      WHEN inv_status IN ('PENDING', 'SENDING', 'RESULT_RECORDED', 'RESULT_HELD') THEN 'DELEGATING'
      WHEN inv_status = 'AWAITING_APPROVAL' THEN 'AWAITING_APPROVAL'
      WHEN inv_status IN ('SAVED', 'APPROVED') THEN 'COMPLETED'
      WHEN inv_status IN ('CONFIGURATION_REQUIRED', 'BLOCKED', 'FAILED', 'REJECTED') THEN 'FAILED'
      ELSE 'UNKNOWN' END;
    reason := CASE WHEN inv_status = 'RESULT_HELD' THEN 'RESULT_HELD' WHEN inv_status = 'REJECTED' THEN 'PROPOSAL_REJECTED'
                   WHEN inv_status = 'CONFIGURATION_REQUIRED' THEN 'CONFIGURATION_REQUIRED'
                   WHEN status IN ('FAILED', 'UNKNOWN') THEN coalesce(inv_reason, inv_status) END;
  END IF;
  RETURN jsonb_build_object('turnId', t.id, 'conversationId', t.conversation_id, 'agentKey', CASE WHEN reply THEN t.agent_key ELSE hon.hon_presented_agent(t.agent_key) END, 'status', status, 'reason', reason,
    'invocationId', inv_id, 'workItemId', work, 'actionRequestId', action);
END $$;

COMMIT;
