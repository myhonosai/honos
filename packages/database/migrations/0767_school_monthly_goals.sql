BEGIN;

-- 0767 Monthly goals on the school dashboard (David, 2026-12-08, from his Manus CRM "Monthly Revenue Goal" card): "It should
-- have this with appointment, renewal, upgrade goals as option to make. Organization should be able to make this and sent to
-- locations." Doc: docs/architecture/MONTHLY_GOALS_DASHBOARD.md. Builds on the G1 goal planner (0686): same school months,
-- the same collected-money definition and the same renewals-due helper.
--
-- 1. hon.school_monthly_goals: one goal per school, month and type (REVENUE in minor units with its currency, APPOINTMENTS,
--    RENEWALS, UPGRADES as counts). Private, forced RLS; only the definer code below writes it. Receipts in
--    hon.school_monthly_goal_requests (immutable).
-- 2. hon.read_school_monthly_goals(subject, input): the 0331 reports rule (reporting.view), proved before and after. The month's
--    goals with done so far, today's target, still needed, per remaining week and pace, plus money collected per currency,
--    the counts done and a suggested revenue goal. Counts and totals only.
-- 3. hon.save_school_monthly_goal(subject, input, key, request, correlation): set, change or remove one goal. Needs the
--    reports rule plus live planning.revenue.manage at the session school. Idempotent, versioned, audited. A goal the
--    organization sent LOCKED cannot be changed here; a STARTING_POINT one can, which marks the delivery changed locally.
-- 4. Organization CRM kind MONTHLY_GOALS (0746 engine): a named month of goals sent to every or chosen location.
-- Nothing is charged, sent or scheduled; no AI is called.
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname=current_user AND (rolsuper OR rolbypassrls)
    AND rolname NOT IN ('hon_runtime','anon','authenticated','service_role')) THEN RAISE EXCEPTION 'Trusted migration owner required'; END IF;
  IF to_regprocedure('hon.read_monthly_goal_plan(text,jsonb)') IS NULL OR to_regprocedure('hon.require_school_reports_actor(text)') IS NULL
    OR to_regprocedure('hon.organization_crm_deliver_lead_form(uuid,uuid,uuid,uuid,uuid,boolean)') IS NULL
    OR NOT EXISTS(SELECT 1 FROM hon.permissions WHERE code='planning.revenue.manage') THEN
    RAISE EXCEPTION '0767 requires 0072, 0331, 0686 and 0754'; END IF;
END $$;

CREATE TABLE hon.school_monthly_goals (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL,
  school_id uuid NOT NULL,
  month date NOT NULL CHECK (extract(day FROM month)=1),
  metric text NOT NULL CHECK (metric IN ('REVENUE','APPOINTMENTS','RENEWALS','UPGRADES')),
  target bigint NOT NULL CHECK (target>=1 AND (target<=100000 OR metric='REVENUE') AND target<=10000000000),
  currency text CHECK (currency ~ '^[A-Z]{3}$'),
  version integer NOT NULL DEFAULT 1 CHECK (version>=1),
  organization_item_id uuid REFERENCES hon.organization_crm_items(id),
  organization_sync_seq bigint NOT NULL DEFAULT 0,
  created_by_principal_id uuid NOT NULL REFERENCES hon.principals(id),
  updated_by_principal_id uuid NOT NULL REFERENCES hon.principals(id),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  FOREIGN KEY (school_id, organization_id) REFERENCES hon.schools(id, organization_id),
  UNIQUE (school_id, month, metric),
  CHECK ((metric='REVENUE')=(currency IS NOT NULL))
);
CREATE INDEX school_monthly_goals_item_idx ON hon.school_monthly_goals(organization_item_id) WHERE organization_item_id IS NOT NULL;
CREATE TABLE hon.school_monthly_goal_requests (
  organization_id uuid NOT NULL,
  school_id uuid NOT NULL,
  principal_id uuid NOT NULL REFERENCES hon.principals(id),
  idempotency_key uuid NOT NULL,
  fingerprint text NOT NULL,
  response jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (organization_id, school_id, principal_id, idempotency_key),
  FOREIGN KEY (school_id, organization_id) REFERENCES hon.schools(id, organization_id)
);
DO $$ DECLARE t text; BEGIN
  FOREACH t IN ARRAY ARRAY['school_monthly_goals','school_monthly_goal_requests'] LOOP
    EXECUTE format('ALTER TABLE hon.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE hon.%I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('REVOKE ALL ON TABLE hon.%I FROM PUBLIC', t);
    IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='hon_runtime') THEN EXECUTE format('REVOKE ALL ON TABLE hon.%I FROM hon_runtime', t); END IF;
  END LOOP;
END $$;

-- Receipts never change.
CREATE FUNCTION hon.guard_school_monthly_goal_requests() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,hon AS $$
BEGIN RAISE EXCEPTION 'SCHOOL_MONTHLY_GOAL_HISTORY_IMMUTABLE' USING ERRCODE='42501'; END $$;
CREATE TRIGGER immutable BEFORE UPDATE OR DELETE ON hon.school_monthly_goal_requests FOR EACH ROW EXECUTE FUNCTION hon.guard_school_monthly_goal_requests();
CREATE TRIGGER no_truncate BEFORE TRUNCATE ON hon.school_monthly_goal_requests FOR EACH STATEMENT EXECUTE FUNCTION hon.guard_school_monthly_goal_requests();

ALTER TABLE hon.organization_crm_items DROP CONSTRAINT organization_crm_items_kind_check;
ALTER TABLE hon.organization_crm_items ADD CONSTRAINT organization_crm_items_kind_check
  CHECK (kind IN ('PROGRAM','MEMBERSHIP_PLAN','MEMBERSHIP_AGREEMENT','RANK_CHART','SOP','BRAND_KIT','MESSAGE_TEMPLATE','ANNOUNCEMENT',
    'SOCIAL_POST','CREATIVE_DESIGN','AI_TRAINING','AI_REPLY_SETTINGS','LEAD_FORM','MONTHLY_GOALS'));
ALTER TABLE hon.organization_crm_deliveries ADD COLUMN monthly_goal_school_id uuid REFERENCES hon.schools(id);
ALTER TABLE hon.organization_crm_deliveries DROP CONSTRAINT organization_crm_deliveries_one_target;
ALTER TABLE hon.organization_crm_deliveries ADD CONSTRAINT organization_crm_deliveries_one_target
  CHECK (num_nonnulls(program_id, membership_plan_id, agreement_version_id, curriculum_id, sop_id, branding_school_id, message_template_id,
    announcement_id, social_post_id, creative_design_id, ai_training_item_id, ai_settings_school_id, lead_form_id, monthly_goal_school_id)=1);
ALTER TABLE hon.organization_crm_deliveries ADD CONSTRAINT organization_crm_deliveries_monthly_goal_school
  CHECK (monthly_goal_school_id IS NULL OR monthly_goal_school_id=school_id);

-- Live planning.revenue.manage at the school (private boolean; callers have proved the reports rule for the same principal).
CREATE FUNCTION hon.school_goal_permission(p_actor uuid, org uuid, school uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
  SELECT EXISTS(SELECT 1 FROM hon.principal_role_grants g JOIN hon.roles r ON r.id=g.role_id AND r.organization_id=g.organization_id
    JOIN hon.role_permissions rp ON rp.role_id=r.id AND rp.organization_id=r.organization_id
    WHERE g.principal_id=p_actor AND g.organization_id=org AND g.school_id=school AND g.revoked_at IS NULL
      AND g.effective_from<=clock_timestamp() AND (g.effective_until IS NULL OR g.effective_until>clock_timestamp())
      AND (r.management_school_id IS NULL OR r.management_school_id=school)
      AND r.code !~* '^(PARENT|GUARDIAN|STUDENT|FAMILY|HQ|HON_|PLATFORM|SYSTEM)'
      AND rp.permission_code='planning.revenue.manage')
$$;

-- A plan price as a monthly value (weekly x 52/12, annual / 12, paid in full / term months), for comparing two memberships.
CREATE FUNCTION hon.school_goal_monthly_value(p_price integer, p_frequency text, p_term_months integer) RETURNS numeric
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,hon AS $$
  SELECT CASE p_frequency WHEN 'WEEKLY' THEN p_price*52/12.0 WHEN 'MONTHLY' THEN p_price::numeric WHEN 'ANNUAL' THEN p_price/12.0
    WHEN 'PAID_IN_FULL' THEN CASE WHEN p_term_months>0 THEN p_price::numeric/p_term_months END END
$$;

-- The active Organization CRM delivery (and its item's mode and content) that owns a school's goals of one month, if any.
CREATE FUNCTION hon.school_goal_owner(p_school uuid, p_item uuid) RETURNS TABLE(delivery_id uuid, mode text, content jsonb, local_changed boolean)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
  SELECT d.id, i.mode, v.content, d.local_changed FROM hon.organization_crm_deliveries d
  JOIN hon.organization_crm_items i ON i.id=d.item_id AND i.status='ACTIVE'
  JOIN hon.organization_crm_item_versions v ON v.item_id=i.id AND v.version=i.content_version
  WHERE d.item_id=p_item AND d.school_id=p_school AND d.status='ACTIVE' AND d.monthly_goal_school_id IS NOT NULL
$$;

-- An Organization CRM goal month: exactly name, month, currency, revenueMinor, appointments, renewals, upgrades; at least one
-- goal; currency with revenue only; the month from last month to 12 months ahead.
CREATE FUNCTION hon.organization_crm_monthly_goals_content(p jsonb) RETURNS jsonb
LANGUAGE plpgsql STABLE SET search_path=pg_catalog,hon AS $$
DECLARE k text; cur date:=date_trunc('month', now() AT TIME ZONE 'UTC')::date; m date;
BEGIN
  IF jsonb_typeof(p) IS DISTINCT FROM 'object' OR (SELECT array_agg(x ORDER BY x) FROM jsonb_object_keys(p) x)
      IS DISTINCT FROM ARRAY['appointments','currency','month','name','renewals','revenueMinor','upgrades']
    OR jsonb_typeof(p->'name') IS DISTINCT FROM 'string' OR length(p->>'name') NOT BETWEEN 1 AND 80 OR btrim(p->>'name')<>p->>'name'
    OR p->>'name' ~ '[\x00-\x1f\x7f]' OR p->>'name' ~ '^[=+@-]'
    OR jsonb_typeof(p->'month') IS DISTINCT FROM 'string' OR p->>'month' !~ '^20[0-9]{2}-(0[1-9]|1[0-2])$' THEN
    RAISE EXCEPTION 'ORGANIZATION_CRM_INPUT_INVALID' USING ERRCODE='22023'; END IF;
  m:=to_date(p->>'month','YYYY-MM');
  IF m < cur - interval '1 month' OR m > cur + interval '12 months' THEN RAISE EXCEPTION 'ORGANIZATION_CRM_INPUT_INVALID' USING ERRCODE='22023'; END IF;
  FOREACH k IN ARRAY ARRAY['revenueMinor','appointments','renewals','upgrades'] LOOP
    IF jsonb_typeof(p->k)<>'null' AND (jsonb_typeof(p->k)<>'number' OR (p->>k) !~ '^[1-9][0-9]{0,10}$'
        OR (p->>k)::numeric > CASE k WHEN 'revenueMinor' THEN 10000000000 ELSE 100000 END) THEN
      RAISE EXCEPTION 'ORGANIZATION_CRM_INPUT_INVALID' USING ERRCODE='22023'; END IF;
  END LOOP;
  IF (jsonb_typeof(p->'revenueMinor')='null')<>(jsonb_typeof(p->'currency')='null')
    OR (jsonb_typeof(p->'currency')<>'null' AND (jsonb_typeof(p->'currency')<>'string' OR p->>'currency' !~ '^[A-Z]{3}$'))
    OR (jsonb_typeof(p->'revenueMinor')='null' AND jsonb_typeof(p->'appointments')='null' AND jsonb_typeof(p->'renewals')='null'
      AND jsonb_typeof(p->'upgrades')='null') THEN
    RAISE EXCEPTION 'ORGANIZATION_CRM_INPUT_INVALID' USING ERRCODE='22023'; END IF;
  RETURN jsonb_build_object('name',p->'name','month',p->'month','currency',p->'currency','revenueMinor',p->'revenueMinor',
    'appointments',p->'appointments','renewals',p->'renewals','upgrades',p->'upgrades');
END $$;

-- Put a goal item's newest version at one location (private). Each goal type in the item becomes (or updates) the location's goal
-- for that month; a type the item no longer has is removed when it was the item's. LOCKED overwrites the location's own number;
-- STARTING_POINT keeps it (changed locally) and a newer version waits unless p_force. Skips: LOCATION_NOT_ACTIVE, DETACHED,
-- GOALS_BELONG_TO_ANOTHER_ITEM (another active group item owns a goal of that month and type here).
CREATE FUNCTION hon.organization_crm_deliver_monthly_goals(p_item uuid, p_school uuid, p_actor uuid, p_request uuid, p_correlation uuid,
  p_force boolean) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE i hon.organization_crm_items%ROWTYPE; d hon.organization_crm_deliveries%ROWTYPE; c jsonb; mon date; v_result text; v_found boolean;
  v_metric text; v_key text; v_target bigint; v_ccy text; g hon.school_monthly_goals%ROWTYPE; v_local boolean:=false; v_linked boolean:=false;
BEGIN
  SELECT * INTO i FROM hon.organization_crm_items WHERE id=p_item FOR UPDATE;
  SELECT content INTO c FROM hon.organization_crm_item_versions WHERE item_id=i.id AND version=i.content_version;
  mon:=to_date(c->>'month','YYYY-MM');
  IF NOT EXISTS(SELECT 1 FROM hon.schools s WHERE s.id=p_school AND s.organization_id=i.organization_id AND s.status='ACTIVE') THEN
    RETURN jsonb_build_object('schoolId',p_school,'result','SKIPPED','reason','LOCATION_NOT_ACTIVE'); END IF;
  -- Same lock as a School CRM goal save, so the two never cross.
  PERFORM pg_advisory_xact_lock(hashtextextended('school_monthly_goals:'||p_school::text,0));
  SELECT * INTO d FROM hon.organization_crm_deliveries WHERE item_id=i.id AND school_id=p_school FOR UPDATE;
  v_found:=FOUND;
  IF v_found THEN
    IF d.status<>'ACTIVE' THEN RETURN jsonb_build_object('schoolId',p_school,'result','SKIPPED','reason','DETACHED'); END IF;
    IF d.delivered_version=i.content_version AND NOT d.local_changed THEN
      RETURN jsonb_build_object('schoolId',p_school,'result','CURRENT','monthlyGoalSchoolId',p_school); END IF;
    IF i.mode='STARTING_POINT' AND d.local_changed AND NOT p_force THEN
      UPDATE hon.organization_crm_deliveries SET updated_at=now() WHERE id=d.id;
      RETURN jsonb_build_object('schoolId',p_school,'result','NEWER_VERSION_WAITING','monthlyGoalSchoolId',p_school); END IF;
  END IF;
  IF EXISTS(SELECT 1 FROM hon.school_monthly_goals x JOIN hon.organization_crm_deliveries od ON od.item_id=x.organization_item_id
        AND od.school_id=x.school_id AND od.status='ACTIVE' AND od.monthly_goal_school_id IS NOT NULL
      WHERE x.school_id=p_school AND x.month=mon AND x.organization_item_id<>i.id) THEN
    RETURN jsonb_build_object('schoolId',p_school,'result','SKIPPED','reason','GOALS_BELONG_TO_ANOTHER_ITEM'); END IF;
  FOREACH v_metric IN ARRAY ARRAY['REVENUE','APPOINTMENTS','RENEWALS','UPGRADES'] LOOP
    v_key:=CASE v_metric WHEN 'REVENUE' THEN 'revenueMinor' ELSE lower(v_metric) END;
    v_target:=(c->>v_key)::bigint; v_ccy:=CASE WHEN v_metric='REVENUE' THEN c->>'currency' END;
    SELECT * INTO g FROM hon.school_monthly_goals x WHERE x.school_id=p_school AND x.month=mon AND x.metric=v_metric FOR UPDATE;
    IF v_target IS NULL THEN
      IF FOUND AND g.organization_item_id=i.id THEN DELETE FROM hon.school_monthly_goals WHERE id=g.id; END IF;
    ELSIF NOT FOUND THEN
      INSERT INTO hon.school_monthly_goals(organization_id,school_id,month,metric,target,currency,organization_item_id,organization_sync_seq,
          created_by_principal_id,updated_by_principal_id)
        VALUES(i.organization_id,p_school,mon,v_metric,v_target,v_ccy,i.id,1,p_actor,p_actor);
    ELSIF g.organization_item_id IS DISTINCT FROM i.id AND NOT v_found AND i.mode='STARTING_POINT' THEN
      -- First delivery of a starting point keeps the location's own number and links it.
      UPDATE hon.school_monthly_goals SET organization_item_id=i.id, organization_sync_seq=g.organization_sync_seq+1 WHERE id=g.id;
      v_linked:=true;
      IF (g.target,g.currency) IS DISTINCT FROM (v_target,v_ccy) THEN v_local:=true; END IF;
    ELSE
      IF g.organization_item_id IS DISTINCT FROM i.id THEN v_linked:=true; END IF;
      UPDATE hon.school_monthly_goals SET target=v_target, currency=v_ccy, organization_item_id=i.id,
          version=g.version+CASE WHEN (g.target,g.currency) IS DISTINCT FROM (v_target,v_ccy) THEN 1 ELSE 0 END,
          updated_by_principal_id=p_actor, updated_at=clock_timestamp(), organization_sync_seq=g.organization_sync_seq+1
        WHERE id=g.id;
    END IF;
  END LOOP;
  IF v_found THEN
    UPDATE hon.organization_crm_deliveries SET delivered_version=i.content_version, local_changed=false, updated_at=now() WHERE id=d.id;
    v_result:='UPDATED';
  ELSE
    INSERT INTO hon.organization_crm_deliveries(item_id,organization_id,school_id,monthly_goal_school_id,delivered_version,local_changed)
      VALUES(i.id,i.organization_id,p_school,p_school,i.content_version,v_local);
    v_result:=CASE WHEN v_linked THEN 'LINKED' ELSE 'CREATED' END;
  END IF;
  INSERT INTO hon.audit_events(organization_id,school_id,actor_principal_id,source,action_code,entity_type,entity_id,prior_state,next_state,result,request_id,correlation_id,occurred_at)
    VALUES(i.organization_id,p_school,p_actor,'HUMAN_UI','organization.monthly_goals.deliver','SCHOOL',p_school,NULL,
      jsonb_build_object('itemId',i.id,'version',i.content_version,'month',c->>'month','result',v_result),'SUCCEEDED',p_request,p_correlation,now());
  RETURN jsonb_build_object('schoolId',p_school,'result',v_result,'monthlyGoalSchoolId',p_school);
END $$;

-- The 0754 engine functions again, with the MONTHLY_GOALS branch.
CREATE OR REPLACE FUNCTION hon.organization_crm_kind_ok(p_kind text) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,hon AS $$
  SELECT p_kind IN ('PROGRAM','MEMBERSHIP_PLAN','MEMBERSHIP_AGREEMENT','RANK_CHART','SOP','BRAND_KIT','MESSAGE_TEMPLATE','ANNOUNCEMENT',
    'SOCIAL_POST','CREATIVE_DESIGN','AI_TRAINING','AI_REPLY_SETTINGS','LEAD_FORM','MONTHLY_GOALS')
$$;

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
  ELSIF p_kind='MONTHLY_GOALS' THEN
    c:=hon.organization_crm_monthly_goals_content(p_content);
    IF EXISTS(SELECT 1 FROM hon.organization_crm_items x WHERE x.organization_id=org AND x.status='ACTIVE' AND x.kind='MONTHLY_GOALS'
        AND lower(x.name)=lower(c->>'name') AND x.id IS DISTINCT FROM p_item) THEN RAISE EXCEPTION 'ORGANIZATION_CRM_NAME_EXISTS' USING ERRCODE='23505'; END IF;
    -- A goal item keeps its month; a new month is a new item.
    IF op='UPDATE' AND c->>'month' IS DISTINCT FROM (SELECT v.content->>'month' FROM hon.organization_crm_item_versions v
        JOIN hon.organization_crm_items x ON x.id=v.item_id AND v.version=x.content_version WHERE x.id=p_item) THEN
      RAISE EXCEPTION 'ORGANIZATION_CRM_INPUT_INVALID' USING ERRCODE='22023'; END IF;
  ELSE RAISE EXCEPTION 'ORGANIZATION_CRM_INPUT_INVALID' USING ERRCODE='22023';
  END IF;
  RETURN c;
END $$;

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
  IF k='MONTHLY_GOALS' THEN RETURN hon.organization_crm_deliver_monthly_goals(p_item,p_school,p_actor,p_request,p_correlation,p_force); END IF;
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
        'leadFormId',d.lead_form_id,'monthlyGoalSchoolId',d.monthly_goal_school_id,'deliveredVersion',d.delivered_version,
        'localChanged',d.local_changed,'status',d.status,'state',CASE WHEN d.status<>'ACTIVE' THEN 'DETACHED' WHEN d.local_changed THEN 'CHANGED_LOCALLY'
          WHEN d.delivered_version<i.content_version THEN 'NEWER_VERSION_WAITING' ELSE 'CURRENT' END) ORDER BY d.school_id)
      FROM hon.organization_crm_deliveries d WHERE d.item_id=i.id),'[]'::jsonb))
  FROM hon.organization_crm_items i WHERE i.id=p_item
$$;

-- School CRM: the month's goals with progress. Input {} or {month:"YYYY-MM"} (12 months back to 12 ahead, default this school
-- month). Counts and money totals only: no names, people, memberships, invoices or payments leave the function.
CREATE FUNCTION hon.read_school_monthly_goals(p_subject text, p_input jsonb) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE org uuid:=hon.current_organization_id(); school uuid:=hon.current_school_id(); actor uuid; s hon.schools%ROWTYPE; tz text;
  as_of timestamptz:=statement_timestamp(); today date; cur date; mon date; m_from timestamptz; m_to timestamptz; m_end timestamptz;
  started boolean; ended boolean; days_in integer; day_no integer; days_left integer; weeks_left integer;
  revenue jsonb:='[]'::jsonb; a_appts bigint:=0; a_renewals bigint:=0; a_upgrades bigint:=0; periods jsonb; suggested jsonb; goals jsonb; result jsonb;
BEGIN
  actor:=hon.require_school_reports_actor(p_subject);
  IF p_input IS NULL OR jsonb_typeof(p_input)<>'object' OR EXISTS(SELECT 1 FROM jsonb_object_keys(p_input) k WHERE k<>'month')
    OR (p_input ? 'month' AND (jsonb_typeof(p_input->'month')<>'string' OR p_input->>'month' !~ '^20[0-9]{2}-(0[1-9]|1[0-2])$')) THEN
    RAISE EXCEPTION 'VALIDATION_FAILED' USING ERRCODE='22023'; END IF;
  SELECT * INTO s FROM hon.schools x WHERE x.id=school AND x.organization_id=org;
  SELECT n.name INTO tz FROM pg_timezone_names n WHERE n.name=s.timezone;
  IF tz IS NULL THEN RAISE EXCEPTION 'SCHOOL_TIMEZONE_INVALID' USING ERRCODE='22023'; END IF;
  today:=(as_of AT TIME ZONE tz)::date;
  cur:=date_trunc('month', today)::date;
  mon:=coalesce(to_date(p_input->>'month','YYYY-MM'), cur);
  IF mon < cur - interval '12 months' OR mon > cur + interval '12 months' THEN RAISE EXCEPTION 'VALIDATION_FAILED' USING ERRCODE='22023'; END IF;
  m_from:=mon::timestamp AT TIME ZONE tz; m_to:=(mon + interval '1 month')::timestamp AT TIME ZONE tz; m_end:=least(m_to, as_of);
  started:=mon <= today; ended:=(mon + interval '1 month')::date <= today;
  days_in:=(mon + interval '1 month')::date - mon;
  -- Today counts as a day of the month (the Manus rule): today's target = goal x day of month / days in month.
  day_no:=CASE WHEN ended THEN days_in WHEN NOT started THEN 0 ELSE today - mon + 1 END;
  days_left:=days_in - day_no + CASE WHEN started AND NOT ended THEN 1 ELSE 0 END;
  weeks_left:=ceil(days_left/7.0)::integer;

  IF started THEN
    SELECT coalesce(jsonb_agg(jsonb_build_object('currency',z.ccy,'collectedMinor',z.amount) ORDER BY z.ccy), '[]'::jsonb) INTO revenue FROM (
      SELECT y.ccy, sum(y.amount) AS amount FROM (
        SELECT r.currency::text AS ccy, r.amount_minor::numeric AS amount FROM hon.invoice_payment_records r
          WHERE r.organization_id=org AND r.school_id=school AND r.voided_at IS NULL
            AND r.received_on >= mon AND r.received_on < (mon + interval '1 month')::date AND r.received_on <= today
        UNION ALL
        SELECT p.currency::text, p.amount_minor FROM hon.payment_attempts p
          WHERE p.organization_id=org AND p.school_id=school AND p.state='SUCCEEDED'
            AND coalesce(p.reconciled_at, p.initiated_at) >= m_from AND coalesce(p.reconciled_at, p.initiated_at) < m_end
        UNION ALL
        SELECT f.currency::text, -f.amount_minor FROM hon.membership_refund_records f
          WHERE f.organization_id=org AND f.school_id=school
            AND f.refunded_on >= mon AND f.refunded_on < (mon + interval '1 month')::date AND f.refunded_on <= today) y
      GROUP BY y.ccy) z;
    SELECT count(*) INTO a_appts FROM hon.crm_appointments a
      WHERE a.organization_id=org AND a.school_id=school AND a.created_at >= m_from AND a.created_at < m_end AND a.status<>'CANCELLED';
    SELECT count(*) INTO a_renewals FROM hon.school_renewals_due(org, school, m_from - interval '3 months', m_to + interval '24 months', as_of) d
      WHERE d.outcome='RENEWED' AND d.renewed_at >= m_from AND d.renewed_at < m_end;
    SELECT count(*) INTO a_upgrades FROM hon.memberships n
      JOIN hon.membership_plan_selections ns ON ns.membership_id=n.id AND ns.organization_id=org AND ns.school_id=school
      JOIN hon.membership_plan_versions nv ON nv.plan_id=ns.plan_id AND nv.version=ns.plan_version AND nv.organization_id=org AND nv.school_id=school
      WHERE n.organization_id=org AND n.school_id=school AND n.state<>'DRAFT' AND n.term_started_at >= m_from AND n.term_started_at < m_end
        AND EXISTS(SELECT 1 FROM hon.memberships o
          JOIN hon.membership_plan_selections os ON os.membership_id=o.id AND os.organization_id=org AND os.school_id=school
          JOIN hon.membership_plan_versions ov ON ov.plan_id=os.plan_id AND ov.version=os.plan_version AND ov.organization_id=org AND ov.school_id=school
          WHERE o.organization_id=org AND o.school_id=school AND o.id<>n.id AND o.state<>'DRAFT'
            AND o.participant_person_id=n.participant_person_id AND o.term_started_at IS NOT NULL AND o.term_started_at < n.term_started_at
            AND (o.term_ends_at IS NULL OR o.term_ends_at >= n.term_started_at - interval '60 days')
            AND ov.currency=nv.currency
            AND hon.school_goal_monthly_value(ov.price_minor, ov.billing_frequency, ov.term_months)
              < hon.school_goal_monthly_value(nv.price_minor, nv.billing_frequency, nv.term_months));
  END IF;

  -- Suggested revenue goal per currency: average collected over the last 3 complete months (the 0686 rule).
  periods:=hon.school_report_periods(org, school, tz, 4, as_of);
  SELECT coalesce(jsonb_agg(jsonb_build_object('currency', c.currency, 'monthlyMinor', c.avg_minor) ORDER BY c.currency), '[]'::jsonb)
    INTO suggested FROM (
      SELECT r->>'currency' AS currency,
        round(sum((r->>'recordedPaymentsMinor')::numeric + (r->>'onlinePaymentsMinor')::numeric - (r->>'refundsMinor')::numeric)/300)*100 AS avg_minor
      FROM jsonb_array_elements(periods) p CROSS JOIN LATERAL jsonb_array_elements(p->'revenue') r
      WHERE NOT (p->>'partial')::boolean GROUP BY 1) c WHERE c.avg_minor > 0;

  SELECT coalesce(jsonb_agg(x.goal ORDER BY x.ord), '[]'::jsonb) INTO goals FROM (
    SELECT array_position(ARRAY['REVENUE','APPOINTMENTS','RENEWALS','UPGRADES'], g.metric) AS ord,
      jsonb_build_object('metric',g.metric,'target',g.target,'currency',g.currency,'version',g.version,
        'source',CASE WHEN o.delivery_id IS NULL THEN 'SCHOOL' ELSE 'ORGANIZATION' END,'mode',o.mode,
        'organizationTarget',CASE WHEN o.delivery_id IS NOT NULL THEN
          (o.content->>CASE g.metric WHEN 'REVENUE' THEN 'revenueMinor' ELSE lower(g.metric) END)::bigint END,
        'done',w.done,'expectedByNow',w.expected,'difference',w.done-w.expected,'remaining',greatest(g.target-w.done,0),
        'perWeek',CASE WHEN weeks_left>0 THEN CASE WHEN g.metric='REVENUE' THEN round(greatest(g.target-w.done,0)::numeric/weeks_left)
          ELSE ceil(greatest(g.target-w.done,0)::numeric/weeks_left) END END,
        'status',CASE WHEN w.done >= g.target THEN 'MET' WHEN ended THEN 'MISSED' WHEN NOT started THEN 'NOT_STARTED'
          WHEN w.done >= w.expected THEN 'ON_PACE' ELSE 'BEHIND' END) AS goal
    FROM hon.school_monthly_goals g
    LEFT JOIN LATERAL (SELECT * FROM hon.school_goal_owner(school, g.organization_item_id)) o ON g.organization_item_id IS NOT NULL
    CROSS JOIN LATERAL (SELECT CASE g.metric
        WHEN 'REVENUE' THEN coalesce((SELECT (e->>'collectedMinor')::numeric FROM jsonb_array_elements(revenue) e WHERE e->>'currency'=g.currency), 0)
        WHEN 'APPOINTMENTS' THEN a_appts WHEN 'RENEWALS' THEN a_renewals ELSE a_upgrades END AS done,
      CASE WHEN g.metric='REVENUE' THEN round(g.target::numeric*day_no/days_in) ELSE floor(g.target::numeric*day_no/days_in) END AS expected) w
    WHERE g.organization_id=org AND g.school_id=school AND g.month=mon) x;

  result:=jsonb_build_object('schemaVersion','SCHOOL_MONTHLY_GOALS_V1','schoolId',school,'timezone',tz,
    'month',to_char(mon,'YYYY-MM'),'currentMonth',to_char(cur,'YYYY-MM'),'generatedAt',hon.saas_ts(as_of),
    'daysInMonth',days_in,'dayOfMonth',day_no,'daysLeft',days_left,'weeksLeft',weeks_left,
    'canEdit',hon.school_goal_permission(actor, org, school),
    'organizationName',(SELECT o.display_name FROM hon.organizations o WHERE o.id=org),
    'done',jsonb_build_object('revenue',revenue,'appointments',a_appts,'renewals',a_renewals,'upgrades',a_upgrades),
    'suggestedRevenue',suggested,'goals',goals);
  -- Authority is proved again after the read; a lapse during the read returns nothing.
  IF hon.require_school_reports_actor(p_subject) IS DISTINCT FROM actor THEN
    RAISE EXCEPTION 'SCHOOL_REPORTS_FORBIDDEN' USING ERRCODE='42501'; END IF;
  RETURN result;
END $$;

-- School CRM: set, change or remove one goal. Input {month, metric, target (null removes), currency (REVENUE only, else null),
-- expectedVersion (null for a new goal)}. The month runs from last month to 12 months ahead (school time zone).
CREATE FUNCTION hon.save_school_monthly_goal(p_subject text, p_input jsonb, p_key uuid, p_request uuid, p_correlation uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE org uuid:=hon.current_organization_id(); school uuid:=hon.current_school_id(); actor uuid; tz text; cur date; mon date; fp text; prior jsonb;
  v_metric text; v_target bigint; v_ccy text; g hon.school_monthly_goals%ROWTYPE; o record; v_found boolean; v_action text; response jsonb; v_prior jsonb;
BEGIN
  IF p_key IS NULL OR p_request IS NULL OR p_correlation IS NULL OR p_input IS NULL OR jsonb_typeof(p_input)<>'object'
    OR (SELECT array_agg(k ORDER BY k) FROM jsonb_object_keys(p_input) k) IS DISTINCT FROM ARRAY['currency','expectedVersion','metric','month','target']
    OR jsonb_typeof(p_input->'month')<>'string' OR p_input->>'month' !~ '^20[0-9]{2}-(0[1-9]|1[0-2])$'
    OR jsonb_typeof(p_input->'metric')<>'string' OR p_input->>'metric' NOT IN ('REVENUE','APPOINTMENTS','RENEWALS','UPGRADES')
    OR (jsonb_typeof(p_input->'target')<>'null' AND (jsonb_typeof(p_input->'target')<>'number' OR p_input->>'target' !~ '^[1-9][0-9]{0,10}$'
      OR (p_input->>'target')::numeric > CASE WHEN p_input->>'metric'='REVENUE' THEN 10000000000 ELSE 100000 END))
    OR (jsonb_typeof(p_input->'currency')<>'null' AND (jsonb_typeof(p_input->'currency')<>'string' OR p_input->>'currency' !~ '^[A-Z]{3}$'))
    OR ((p_input->>'metric'='REVENUE' AND jsonb_typeof(p_input->'target')<>'null')<>(jsonb_typeof(p_input->'currency')<>'null'))
    OR (jsonb_typeof(p_input->'expectedVersion')<>'null' AND (jsonb_typeof(p_input->'expectedVersion')<>'number'
      OR p_input->>'expectedVersion' !~ '^[1-9][0-9]{0,8}$')) THEN
    RAISE EXCEPTION 'SCHOOL_MONTHLY_GOAL_INVALID' USING ERRCODE='22023'; END IF;
  actor:=hon.require_school_reports_actor(p_subject);
  IF NOT hon.school_goal_permission(actor, org, school) THEN RAISE EXCEPTION 'SCHOOL_MONTHLY_GOAL_FORBIDDEN' USING ERRCODE='42501'; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('school_monthly_goals:'||school::text,0));
  actor:=hon.require_school_reports_actor(p_subject);
  IF NOT hon.school_goal_permission(actor, org, school) THEN RAISE EXCEPTION 'SCHOOL_MONTHLY_GOAL_FORBIDDEN' USING ERRCODE='42501'; END IF;
  fp:=encode(sha256(convert_to(p_input::text,'UTF8')),'hex');
  SELECT r.response INTO prior FROM hon.school_monthly_goal_requests r WHERE r.organization_id=org AND r.school_id=school AND r.principal_id=actor
    AND r.idempotency_key=p_key AND r.fingerprint=fp;
  IF FOUND THEN RETURN prior || jsonb_build_object('replayed',true); END IF;
  IF EXISTS(SELECT 1 FROM hon.school_monthly_goal_requests r WHERE r.organization_id=org AND r.school_id=school AND r.principal_id=actor
      AND r.idempotency_key=p_key) THEN RAISE EXCEPTION 'SCHOOL_MONTHLY_GOAL_KEY_REUSED' USING ERRCODE='23505'; END IF;
  SELECT n.name INTO tz FROM hon.schools x JOIN pg_timezone_names n ON n.name=x.timezone WHERE x.id=school AND x.organization_id=org;
  IF tz IS NULL THEN RAISE EXCEPTION 'SCHOOL_TIMEZONE_INVALID' USING ERRCODE='22023'; END IF;
  cur:=date_trunc('month', statement_timestamp() AT TIME ZONE tz)::date;
  mon:=to_date(p_input->>'month','YYYY-MM');
  IF mon < cur - interval '1 month' OR mon > cur + interval '12 months' THEN RAISE EXCEPTION 'SCHOOL_MONTHLY_GOAL_INVALID' USING ERRCODE='22023'; END IF;
  v_metric:=p_input->>'metric'; v_target:=(p_input->>'target')::bigint; v_ccy:=p_input->>'currency';
  SELECT * INTO g FROM hon.school_monthly_goals x WHERE x.organization_id=org AND x.school_id=school AND x.month=mon AND x.metric=v_metric FOR UPDATE;
  v_found:=FOUND;
  v_prior:=CASE WHEN v_found THEN jsonb_build_object('target',g.target,'currency',g.currency,'version',g.version) END;
  IF (v_found AND (p_input->>'expectedVersion') IS DISTINCT FROM g.version::text) OR (NOT v_found AND jsonb_typeof(p_input->'expectedVersion')<>'null') THEN
    RAISE EXCEPTION 'SCHOOL_MONTHLY_GOAL_VERSION_CONFLICT' USING ERRCODE='40001'; END IF;
  IF NOT v_found AND v_target IS NULL THEN RAISE EXCEPTION 'SCHOOL_MONTHLY_GOAL_NO_CHANGE' USING ERRCODE='22023'; END IF;
  IF v_found AND (g.target,g.currency) IS NOT DISTINCT FROM (v_target,v_ccy) THEN RAISE EXCEPTION 'SCHOOL_MONTHLY_GOAL_NO_CHANGE' USING ERRCODE='22023'; END IF;
  IF v_found AND g.organization_item_id IS NOT NULL THEN
    SELECT * INTO o FROM hon.school_goal_owner(school, g.organization_item_id);
    IF o.delivery_id IS NOT NULL THEN
      IF o.mode='LOCKED' THEN RAISE EXCEPTION 'ORGANIZATION_LOCKED' USING ERRCODE='42501'; END IF;
      UPDATE hon.organization_crm_deliveries SET local_changed=true, updated_at=now() WHERE id=o.delivery_id AND NOT local_changed;
    END IF;
  END IF;
  IF v_target IS NULL THEN
    DELETE FROM hon.school_monthly_goals WHERE id=g.id; v_action:='REMOVED';
  ELSIF v_found THEN
    UPDATE hon.school_monthly_goals SET target=v_target, currency=v_ccy, version=g.version+1, updated_by_principal_id=actor, updated_at=clock_timestamp()
      WHERE id=g.id RETURNING * INTO g;
    v_action:='UPDATED';
  ELSE
    INSERT INTO hon.school_monthly_goals(organization_id,school_id,month,metric,target,currency,created_by_principal_id,updated_by_principal_id)
      VALUES(org,school,mon,v_metric,v_target,v_ccy,actor,actor) RETURNING * INTO g;
    v_action:='CREATED';
  END IF;
  response:=jsonb_build_object('action',v_action,'month',to_char(mon,'YYYY-MM'),'metric',v_metric,
    'goal',CASE WHEN v_action='REMOVED' THEN NULL ELSE jsonb_build_object('target',g.target,'currency',g.currency,'version',g.version) END);
  INSERT INTO hon.audit_events(organization_id,school_id,actor_principal_id,source,action_code,entity_type,entity_id,prior_state,next_state,result,request_id,correlation_id,occurred_at)
    VALUES(org,school,actor,'HUMAN_UI','school.monthly_goal.save','SCHOOL_MONTHLY_GOAL',g.id,
      v_prior,response,'SUCCEEDED',p_request,p_correlation,now());
  INSERT INTO hon.school_monthly_goal_requests(organization_id,school_id,principal_id,idempotency_key,fingerprint,response)
    VALUES(org,school,actor,p_key,fp,response);
  RETURN response || jsonb_build_object('replayed',false);
END $$;

REVOKE ALL ON FUNCTION hon.guard_school_monthly_goal_requests(), hon.school_goal_permission(uuid,uuid,uuid), hon.school_goal_monthly_value(integer,text,integer),
  hon.school_goal_owner(uuid,uuid), hon.organization_crm_monthly_goals_content(jsonb),
  hon.organization_crm_deliver_monthly_goals(uuid,uuid,uuid,uuid,uuid,boolean), hon.organization_crm_kind_ok(text),
  hon.organization_crm_checked_content(text,jsonb,uuid,uuid,text), hon.organization_crm_deliver(uuid,uuid,uuid,uuid,uuid,boolean),
  hon.organization_crm_item_json(uuid), hon.read_school_monthly_goals(text,jsonb), hon.save_school_monthly_goal(text,jsonb,uuid,uuid,uuid) FROM PUBLIC;
DO $$ BEGIN
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='hon_runtime') THEN
    GRANT EXECUTE ON FUNCTION hon.read_school_monthly_goals(text,jsonb), hon.save_school_monthly_goal(text,jsonb,uuid,uuid,uuid) TO hon_runtime;
  END IF;
END $$;

COMMIT;
