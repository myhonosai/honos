BEGIN;

-- Marcus runs ads within an owner's monthly cap (0829, allocated by the coordinator 2027-01-01). Owner decision 2027-01-01
-- (David, card "How should 'AI runs your ads' become true?" -> "Build AI ads with a budget cap"): Marcus launches ads within
-- a monthly cap the owner sets; off until each owner switches it on. Spec: docs/architecture/AI_RUNS_ADS.md.
--   AA1 Switch: one row per school (hon.school_ai_ads), OFF until set. Only a direct human with marketing.ads.ai.configure
--       (OWNER only, not staff-assignable) at the session school, with an active plan, changes it, with the expected version
--       and an idempotency key. The AI cap is in the school's ad currency and never above the school's ad cap (0445). Every
--       change is an append-only row plus an audit event.
--   AA2 Ask: a direct human with marketing.social.ads, Marcus (0635 capability and switch), ai.invocation.plan and an active Complete
--       plan asks Marcus with a goal (at most 600 characters) and a channel: a Meta boost of one published post, or Google
--       Search on one connected account with the landing page the person gives. It is a kind (AD_PLAN) on the shared AI text
--       proposals of 0550. Marcus sees the goal, the language, the channel, the school's name, the currency and the caps. No
--       contact, student, family, staff, attendance or billing data. His answer is {budgetCents, days, reason, google}.
--   AA3 Launch: the requester's own call turns the recorded plan into an ordinary 0445/0453 DRAFT (created by the requester)
--       starting today in school time, and records it in hon.school_ai_ad_launches. The launch is automatic only while the
--       switch is ON, the plan fits the AI cap and the school cap in every month it touches, and fewer than 3 automatic launches
--       happened at the school today. Otherwise it stays a normal DRAFT for a person. An automatic launch goes on with the
--       existing CREATE, then ACTIVATE through hon.start_ai_ad_activation, which takes the school's ad budget lock and checks
--       the switch and the AI cap again before handing over to the 0453 start function (the only spending step).
--   AA4 Stop: lowering the AI cap pauses Marcus's running ads newest first until what may spend fits; switching off with
--       pauseRunning pauses all of them. The setter returns the ads to pause; the API pauses each with the existing PAUSE.
-- The AI cap counts Marcus's automatic ads that may spend without a person (CREATING, ACTIVATING, ACTIVE, PAUSING, UNKNOWN).
-- Every 0445/0453 function and table is unchanged. Nothing here calls a provider or spends money.
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname=current_user AND (rolsuper OR rolbypassrls)
    AND rolname NOT IN ('hon_runtime','anon','authenticated','service_role')) THEN
    RAISE EXCEPTION 'AI ads require a trusted migration owner';
  END IF;
  IF to_regprocedure('hon.create_school_social_google_ad(text,jsonb,text,uuid,uuid)') IS NULL
    OR to_regprocedure('hon.ai_text_begin(text,uuid,text,uuid,integer,jsonb)') IS NULL
    OR to_regprocedure('hon.ai_auto_send_actor(text,text[])') IS NULL
    OR to_regprocedure('hon.principal_has_ai_agent(uuid,uuid,uuid,text)') IS NULL
    OR to_regclass('hon.school_ai_ads') IS NOT NULL THEN
    RAISE EXCEPTION 'AI ads require migrations 0445, 0453, 0550, 0635 and 0813 and must apply once';
  END IF;
END $$;

INSERT INTO hon.permissions(code,description,is_sensitive,is_staff_assignable) VALUES
  ('marketing.ads.ai.configure','Let Marcus launch the school''s ads within a monthly cap',true,false)
ON CONFLICT (code) DO NOTHING;
DO $$ BEGIN
  IF (SELECT count(*) FROM hon.permissions WHERE code='marketing.ads.ai.configure' AND is_sensitive AND NOT is_staff_assignable)<>1 THEN
    RAISE EXCEPTION 'marketing.ads.ai.configure already exists with an unexpected definition';
  END IF;
END $$;
INSERT INTO hon.role_permissions(role_id,organization_id,permission_code)
SELECT r.id,r.organization_id,'marketing.ads.ai.configure' FROM hon.roles r WHERE r.is_system_role AND r.code='OWNER'
ON CONFLICT DO NOTHING;

INSERT INTO hon.ai_text_kinds(kind,agent_key,task_class,input_budget,output_budget,max_cost_microunits,max_result_bytes,caller,subject_type,usage_agent)
  VALUES ('AD_PLAN','marcus','DRAFT_MARKETING',6000,3000,40000,8192,'HUMAN_UI','SCHOOL','AD_PLAN');

-- AA1. The current switch per school, and every change to it.
CREATE TABLE hon.school_ai_ads (
  school_id uuid PRIMARY KEY REFERENCES hon.schools(id) ON DELETE RESTRICT,
  organization_id uuid NOT NULL REFERENCES hon.organizations(id) ON DELETE RESTRICT,
  enabled boolean NOT NULL,
  monthly_cap_cents integer NOT NULL CHECK (monthly_cap_cents BETWEEN 0 AND 1000000),
  currency text NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  version integer NOT NULL CHECK (version BETWEEN 1 AND 1000000),
  changed_by uuid NOT NULL REFERENCES hon.principals(id) ON DELETE RESTRICT,
  changed_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE TABLE hon.school_ai_ads_changes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL, school_id uuid NOT NULL REFERENCES hon.schools(id) ON DELETE RESTRICT,
  version integer NOT NULL CHECK (version BETWEEN 1 AND 1000000),
  enabled boolean NOT NULL,
  monthly_cap_cents integer NOT NULL CHECK (monthly_cap_cents BETWEEN 0 AND 1000000),
  currency text NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  pause_running boolean NOT NULL,
  changed_by uuid NOT NULL REFERENCES hon.principals(id) ON DELETE RESTRICT,
  changed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  idempotency_key text NOT NULL CHECK (length(idempotency_key) BETWEEN 1 AND 200),
  UNIQUE (school_id, version),
  UNIQUE (organization_id, school_id, changed_by, idempotency_key)
);
-- AA3. Which ads came from a Marcus plan, and whether they went on automatically (one ad per plan).
CREATE TABLE hon.school_ai_ad_launches (
  proposal_id uuid PRIMARY KEY REFERENCES hon.ai_text_proposals(id) ON DELETE RESTRICT,
  ad_id uuid NOT NULL UNIQUE REFERENCES hon.school_social_ads(id) ON DELETE RESTRICT,
  organization_id uuid NOT NULL, school_id uuid NOT NULL REFERENCES hon.schools(id) ON DELETE RESTRICT,
  launched_by uuid NOT NULL REFERENCES hon.principals(id) ON DELETE RESTRICT,
  auto boolean NOT NULL,
  held_reason text CHECK (held_reason IN ('SWITCH_OFF','CURRENCY_CHANGED','DAILY_LIMIT','OVER_AI_CAP','OVER_SCHOOL_CAP')),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CHECK (auto = (held_reason IS NULL))
);
CREATE INDEX school_ai_ad_launches_school_idx ON hon.school_ai_ad_launches (organization_id,school_id,created_at DESC);

-- The switch row changes only through its setter (UPDATE with the next version); history and launches never change.
CREATE FUNCTION hon.guard_ai_ad_rows() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,hon AS $$
BEGIN
  IF TG_TABLE_NAME='school_ai_ads' AND TG_OP='UPDATE' AND NEW.school_id=OLD.school_id AND NEW.organization_id=OLD.organization_id
    AND NEW.version=OLD.version+1 THEN RETURN NEW; END IF;
  RAISE EXCEPTION 'IMMUTABLE_AI_ADS' USING ERRCODE='42501';
END $$;
CREATE TRIGGER school_ai_ads_guard BEFORE UPDATE OR DELETE ON hon.school_ai_ads FOR EACH ROW EXECUTE FUNCTION hon.guard_ai_ad_rows();
CREATE TRIGGER school_ai_ads_no_truncate BEFORE TRUNCATE ON hon.school_ai_ads FOR EACH STATEMENT EXECUTE FUNCTION hon.guard_ai_ad_rows();
CREATE TRIGGER school_ai_ads_changes_guard BEFORE UPDATE OR DELETE ON hon.school_ai_ads_changes FOR EACH ROW EXECUTE FUNCTION hon.guard_ai_ad_rows();
CREATE TRIGGER school_ai_ads_changes_no_truncate BEFORE TRUNCATE ON hon.school_ai_ads_changes FOR EACH STATEMENT EXECUTE FUNCTION hon.guard_ai_ad_rows();
CREATE TRIGGER school_ai_ad_launches_guard BEFORE UPDATE OR DELETE ON hon.school_ai_ad_launches FOR EACH ROW EXECUTE FUNCTION hon.guard_ai_ad_rows();
CREATE TRIGGER school_ai_ad_launches_no_truncate BEFORE TRUNCATE ON hon.school_ai_ad_launches FOR EACH STATEMENT EXECUTE FUNCTION hon.guard_ai_ad_rows();

DO $$ DECLARE t text; r record; BEGIN
  FOREACH t IN ARRAY ARRAY['hon.school_ai_ads','hon.school_ai_ads_changes','hon.school_ai_ad_launches'] LOOP
    EXECUTE format('ALTER TABLE %s ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %s FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('REVOKE ALL ON TABLE %s FROM PUBLIC', t);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_communication_worker','hon_outbox_worker','hon_automation_worker') LOOP
      EXECUTE format('REVOKE ALL ON TABLE %s FROM %I', t, r.rolname);
    END LOOP;
  END LOOP;
END $$;

-- What Marcus's automatic ads may still spend without a person, in each month their range touches.
CREATE FUNCTION hon.ai_ad_committed(p_org uuid,p_school uuid,p_month date) RETURNS bigint LANGUAGE sql STABLE SET search_path=pg_catalog,hon AS $$
  SELECT coalesce(sum(d.budget_cents),0)::bigint FROM hon.school_social_ads d JOIN hon.school_ai_ad_launches l ON l.ad_id=d.id AND l.auto
  WHERE d.organization_id=p_org AND d.school_id=p_school AND d.status IN ('CREATING','ACTIVATING','ACTIVE','PAUSING','UNKNOWN')
    AND d.starts_on<(date_trunc('month',p_month)+interval '1 month')::date AND d.ends_on>=date_trunc('month',p_month)::date;
$$;

-- Whether a DRAFT or PAUSED ad fits a cap in every calendar month it touches: the AI cap (p_ai) or the school cap (0445 count).
CREATE FUNCTION hon.ai_ad_fits(d hon.school_social_ads,p_cap integer,p_ai boolean) RETURNS boolean LANGUAGE plpgsql STABLE SET search_path=pg_catalog,hon AS $$
DECLARE m date:=date_trunc('month',d.starts_on)::date; extra integer:=CASE WHEN p_ai OR d.status='DRAFT' THEN d.budget_cents ELSE 0 END;
BEGIN
  IF p_cap IS NULL THEN RETURN false; END IF;
  WHILE m<=d.ends_on LOOP
    IF (CASE WHEN p_ai THEN hon.ai_ad_committed(d.organization_id,d.school_id,m) ELSE hon.school_social_ad_committed(d.organization_id,d.school_id,m) END)+extra>p_cap THEN
      RETURN false; END IF;
    m:=(m+interval '1 month')::date;
  END LOOP;
  RETURN true;
END $$;

-- {accountId, channel, finalUrl, goal, language, targetId}: a Meta boost names a post (targetId) and nothing else; Google
-- names a connected account and an https landing page (the 0453 rule).
CREATE FUNCTION hon.ai_ad_request_ok(p jsonb) RETURNS boolean LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,hon AS $$
  SELECT hon.shopify_merch_keys_are(p,ARRAY['accountId','channel','finalUrl','goal','language','targetId'])
    AND jsonb_typeof(p->'goal')='string' AND (p->>'goal')=btrim(p->>'goal') AND hon.marketing_safe_text(p->>'goal',600)
    AND jsonb_typeof(p->'language')='string' AND (p->>'language') IN ('en','ko','es')
    AND CASE p->>'channel'
      WHEN 'META_BOOST' THEN jsonb_typeof(p->'targetId')='string' AND (p->>'targetId') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
        AND p->'accountId'='null'::jsonb AND p->'finalUrl'='null'::jsonb
      WHEN 'GOOGLE_SEARCH' THEN jsonb_typeof(p->'accountId')='string' AND (p->>'accountId') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
        AND p->'targetId'='null'::jsonb AND jsonb_typeof(p->'finalUrl')='string' AND length(p->>'finalUrl')<=2000
        AND (p->>'finalUrl') ~ '^https://[A-Za-z0-9]([A-Za-z0-9-]*[A-Za-z0-9])?(\.[A-Za-z0-9]([A-Za-z0-9-]*[A-Za-z0-9])?)+(/[!-~]*)?$'
      ELSE false END
$$;

-- Marcus's answer for the asked channel: {budgetCents 100..1000000, days 1..14, reason (up to 300 characters), google}.
-- Google text follows the 0453 rules and at least 1.00 a day; a Meta boost has no Google text.
CREATE FUNCTION hon.ai_ad_plan_ok(r jsonb,p_channel text) RETURNS boolean LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,hon AS $$
  SELECT hon.shopify_merch_keys_are(r,ARRAY['budgetCents','days','google','reason']) AND length(r::text)<=8192
    AND jsonb_typeof(r->'budgetCents')='number' AND (r->>'budgetCents') ~ '^[1-9][0-9]{2,6}$' AND (r->>'budgetCents')::integer<=1000000
    AND jsonb_typeof(r->'days')='number' AND (r->>'days') ~ '^([1-9]|1[0-4])$'
    AND jsonb_typeof(r->'reason')='string' AND (r->>'reason')=btrim(r->>'reason') AND hon.marketing_safe_text(r->>'reason',300) AND (r->>'reason') !~ '[<>]'
    AND CASE p_channel
      WHEN 'META_BOOST' THEN r->'google'='null'::jsonb
      WHEN 'GOOGLE_SEARCH' THEN hon.shopify_merch_keys_are(r->'google',ARRAY['descriptions','headlines','keywords'])
        AND hon.school_social_google_texts_ok(r#>'{google,headlines}',3,15,30,false)
        AND hon.school_social_google_texts_ok(r#>'{google,descriptions}',2,4,90,false)
        AND hon.school_social_google_texts_ok(r#>'{google,keywords}',1,20,80,true)
        AND (r->>'budgetCents')::integer>=100*(r->>'days')::integer
      ELSE false END
$$;

-- AA2: the requester. The ads rule first (direct human, marketing.social.ads at the session school), then Marcus.
CREATE FUNCTION hon.ai_ad_actor(p_subject text) RETURNS uuid LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE org uuid; school uuid; actor uuid;
BEGIN
  PERFORM hon.require_tenant_context();
  org := hon.current_organization_id(); school := hon.current_school_id();
  actor := hon.require_school_social_actor(p_subject,'marketing.social.ads');
  IF actor IS NULL OR NOT hon.principal_has_school_permission(actor,org,school,'ai.invocation.plan')
    OR NOT coalesce(hon.principal_has_ai_agent(actor,org,school,'marcus'),false)
    OR NOT EXISTS(SELECT 1 FROM hon.organization_entitlements e WHERE e.organization_id=org AND e.tier='COMPLETE' AND e.status='ACTIVE'
      AND e.effective_from<=clock_timestamp() AND (e.effective_until IS NULL OR e.effective_until>clock_timestamp())) THEN
    RAISE EXCEPTION 'AI_AD_FORBIDDEN' USING ERRCODE='42501';
  END IF;
  RETURN actor;
END $$;

-- AA2: what Marcus sees. No post text, contacts or people: the goal, the channel, the landing page (Google), the school's
-- name (cut to 120 bytes), the currency, the school cap, the AI cap and what the AI cap still allows this month.
CREATE FUNCTION hon.ai_ad_facts(p jsonb) RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
  SELECT jsonb_build_object('goal',p->'goal','language',p->'language','channel',p->'channel','landingPage',p->'finalUrl',
    'schoolName',coalesce((SELECT hon.shopify_review_clip(regexp_replace(s.name,'[[:cntrl:]<>]','','g'),120) FROM hon.schools s
      WHERE s.id=hon.current_school_id() AND s.organization_id=hon.current_organization_id()),''),
    'currency',b.currency,'schoolMonthlyCapCents',b.monthly_cap_cents,'aiMonthlyCapCents',a.monthly_cap_cents,
    'aiLeftThisMonthCents',greatest(coalesce(a.monthly_cap_cents,0)-hon.ai_ad_committed(hon.current_organization_id(),hon.current_school_id(),
      hon.school_social_today(hon.current_school_id())),0),'maxDays',14)
  FROM (SELECT 1) one
  LEFT JOIN hon.school_social_ad_budgets b ON b.organization_id=hon.current_organization_id() AND b.school_id=hon.current_school_id()
  LEFT JOIN hon.school_ai_ads a ON a.organization_id=hon.current_organization_id() AND a.school_id=hon.current_school_id() AND a.enabled
$$;

CREATE FUNCTION hon.ai_ad_switch_view(p_actor uuid) RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
  SELECT jsonb_build_object('enabled',coalesce(a.enabled,false),'monthlyCapCents',coalesce(a.monthly_cap_cents,0),'currency',coalesce(a.currency,b.currency),
    'version',coalesce(a.version,0),'schoolMonthlyCapCents',b.monthly_cap_cents,
    'committedThisMonthCents',hon.ai_ad_committed(hon.current_organization_id(),hon.current_school_id(),hon.school_social_today(hon.current_school_id())),
    'changedAt',CASE WHEN a.changed_at IS NULL THEN NULL ELSE to_char(a.changed_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') END,
    'changedBy',(SELECT left(p.display_name,120) FROM hon.principals p WHERE p.id=a.changed_by),
    'canChange',hon.conversation_staff_has(p_actor,hon.current_organization_id(),hon.current_school_id(),'marketing.ads.ai.configure'))
  FROM (SELECT 1) one
  LEFT JOIN hon.school_ai_ads a ON a.school_id=hon.current_school_id() AND a.organization_id=hon.current_organization_id()
  LEFT JOIN hon.school_social_ad_budgets b ON b.school_id=hon.current_school_id() AND b.organization_id=hon.current_organization_id()
$$;

CREATE FUNCTION hon.ai_ad_plan_view(p_id uuid,p_actor uuid) RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
  SELECT jsonb_build_object('id',i.id,'status',CASE WHEN i.status='SENDING' AND i.updated_at<clock_timestamp()-interval '90 seconds' THEN 'UNKNOWN' ELSE i.status END,
    'reason',i.reason,'ask',i.request,'mine',i.requested_by=p_actor,
    'plan',CASE WHEN i.status IN ('RESULT_RECORDED','APPLIED') THEN i.result END,
    'problems',coalesce(i.result_problems,'[]'::jsonb),
    'launch',(SELECT jsonb_build_object('adId',l.ad_id,'auto',l.auto,'heldReason',l.held_reason) FROM hon.school_ai_ad_launches l WHERE l.proposal_id=i.id),
    'createdAt',to_char(i.created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
    'updatedAt',to_char(i.updated_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'))
  FROM hon.ai_text_proposals i
  WHERE i.id=p_id AND i.kind='AD_PLAN' AND i.organization_id=hon.current_organization_id() AND i.school_id=hon.current_school_id()
$$;

-- Entry points (granted to hon_runtime).
-- AA1: anyone with ads access reads the switch.
CREATE FUNCTION hon.read_ai_ads_switch(p_subject text) RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE actor uuid := hon.require_school_social_actor(p_subject,'marketing.social.ads');
BEGIN
  RETURN hon.ai_ad_switch_view(actor);
END $$;

-- AA4: Marcus's automatic ads to pause for a switch state, worked out from the ads as they are now (so a retry with the same key
-- finishes what a failed pause left). Off with pauseRunning: every one that can still spend. On: newest first in each month from
-- this one on, until what may spend in that month fits the cap. An ad still being turned on (live lease) cannot be paused yet:
-- AI_ADS_BUSY, try again once it settles.
CREATE FUNCTION hon.ai_ad_to_pause(p_org uuid,p_school uuid,p_on boolean,p_cap integer,p_pause boolean) RETURNS jsonb LANGUAGE plpgsql VOLATILE SET search_path=pg_catalog,hon AS $$
DECLARE at timestamptz:=clock_timestamp(); today date:=hon.school_social_today(p_school); m date; last_day date; over bigint;
  picked uuid[]:='{}'; out jsonb:='[]'::jsonb; x record;
BEGIN
  IF NOT p_on AND NOT p_pause THEN RETURN out; END IF;
  FOR x IN SELECT d.id,d.version,d.budget_cents,d.starts_on,d.ends_on,d.status,
        d.provider_ad_id IS NOT NULL AND (d.status IN ('ACTIVE','UNKNOWN') OR (d.status IN ('ACTIVATING','PAUSING') AND d.lease_expires_at<=at)) pausable,
        d.status='ACTIVATING' AND d.lease_expires_at>at turning_on
      FROM hon.school_social_ads d JOIN hon.school_ai_ad_launches l ON l.ad_id=d.id AND l.auto
      WHERE d.organization_id=p_org AND d.school_id=p_school AND d.status IN ('ACTIVATING','ACTIVE','UNKNOWN','PAUSING') AND d.ends_on>=today
      ORDER BY d.created_at DESC,d.id DESC LOOP
    IF NOT p_on THEN
      IF x.turning_on THEN RAISE EXCEPTION 'AI_ADS_BUSY' USING ERRCODE='55P03'; END IF;
      IF x.pausable THEN out:=out||jsonb_build_array(jsonb_build_object('adId',x.id,'version',x.version)); END IF;
    END IF;
    last_day:=greatest(last_day,x.ends_on);
  END LOOP;
  IF NOT p_on THEN RETURN out; END IF;
  m:=date_trunc('month',today)::date;
  WHILE last_day IS NOT NULL AND m<=last_day LOOP
    over:=hon.ai_ad_committed(p_org,p_school,m)-p_cap-coalesce((SELECT sum(d.budget_cents) FROM hon.school_social_ads d WHERE d.id=ANY(picked)
      AND d.starts_on<(m+interval '1 month')::date AND d.ends_on>=m),0);
    FOR x IN SELECT d.id,d.version,d.budget_cents,d.provider_ad_id IS NOT NULL AND (d.status IN ('ACTIVE','UNKNOWN') OR (d.status IN ('ACTIVATING','PAUSING') AND d.lease_expires_at<=at)) pausable,
          d.status='ACTIVATING' AND d.lease_expires_at>at turning_on
        FROM hon.school_social_ads d JOIN hon.school_ai_ad_launches l ON l.ad_id=d.id AND l.auto
        WHERE d.organization_id=p_org AND d.school_id=p_school AND d.status IN ('ACTIVATING','ACTIVE','UNKNOWN','PAUSING') AND d.ends_on>=today
          AND NOT d.id=ANY(picked) AND d.starts_on<(m+interval '1 month')::date AND d.ends_on>=m ORDER BY d.created_at DESC,d.id DESC LOOP
      EXIT WHEN over<=0;
      IF x.turning_on THEN RAISE EXCEPTION 'AI_ADS_BUSY' USING ERRCODE='55P03'; END IF;
      IF x.pausable THEN picked:=picked||x.id; out:=out||jsonb_build_array(jsonb_build_object('adId',x.id,'version',x.version)); over:=over-x.budget_cents; END IF;
    END LOOP;
    m:=(m+interval '1 month')::date;
  END LOOP;
  RETURN out;
END $$;

-- AA1/AA4. p = {enabled, monthlyCapCents, expectedVersion, pauseRunning}. Returns the switch and toPause (hon.ai_ad_to_pause),
-- on an exact replay too, so the same key finishes pauses that failed.
CREATE FUNCTION hon.set_ai_ads_switch(p_subject text, p jsonb, p_key text) RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE actor uuid := hon.ai_auto_send_actor(p_subject, ARRAY['marketing.ads.ai.configure']); org uuid:=hon.current_organization_id(); school uuid:=hon.current_school_id();
  cur hon.school_ai_ads%ROWTYPE; prior hon.school_ai_ads_changes%ROWTYPE; b hon.school_social_ad_budgets%ROWTYPE; v integer; cap integer; on_ boolean;
  pause_ boolean; to_pause jsonb;
BEGIN
  IF p_key IS NULL OR length(p_key) NOT BETWEEN 1 AND 200 OR btrim(p_key)<>p_key OR p_key ~ '[[:cntrl:]]'
    OR jsonb_typeof(p)<>'object' OR (SELECT array_agg(k ORDER BY k) FROM jsonb_object_keys(p) k) IS DISTINCT FROM ARRAY['enabled','expectedVersion','monthlyCapCents','pauseRunning']
    OR jsonb_typeof(p->'enabled')<>'boolean' OR jsonb_typeof(p->'pauseRunning')<>'boolean'
    OR jsonb_typeof(p->'expectedVersion')<>'number' OR (p->>'expectedVersion') !~ '^(0|[1-9][0-9]{0,6})$'
    OR jsonb_typeof(p->'monthlyCapCents')<>'number' OR (p->>'monthlyCapCents') !~ '^(0|[1-9][0-9]{0,6})$' OR (p->>'monthlyCapCents')::integer>1000000 THEN
    RAISE EXCEPTION 'AI_ADS_INVALID' USING ERRCODE='22023';
  END IF;
  on_ := (p->>'enabled')::boolean; cap := (p->>'monthlyCapCents')::integer; pause_ := (p->>'pauseRunning')::boolean;
  -- The school's ad budget lock first (0445 order: every cap decision for this school is taken under it).
  PERFORM pg_advisory_xact_lock(hashtextextended('social-ad-budget:'||school::text,0));
  SELECT * INTO prior FROM hon.school_ai_ads_changes WHERE organization_id=org AND school_id=school AND changed_by=actor AND idempotency_key=p_key;
  IF FOUND THEN
    IF prior.enabled<>on_ OR prior.monthly_cap_cents<>cap OR prior.pause_running<>pause_ OR prior.version<>(p->>'expectedVersion')::integer+1 THEN
      RAISE EXCEPTION 'IDEMPOTENCY_KEY_REUSED' USING ERRCODE='23505'; END IF;
    -- The same change again: what it still has to pause now, unless the switch has changed since.
    SELECT * INTO cur FROM hon.school_ai_ads WHERE school_id=school AND organization_id=org;
    RETURN jsonb_build_object('switch',hon.ai_ad_switch_view(actor),'replayed',true,
      'toPause',CASE WHEN cur.version=prior.version THEN hon.ai_ad_to_pause(org,school,on_,cap,pause_) ELSE '[]'::jsonb END);
  END IF;
  SELECT * INTO cur FROM hon.school_ai_ads WHERE school_id=school AND organization_id=org FOR UPDATE;
  IF coalesce(cur.version,0)<>(p->>'expectedVersion')::integer THEN RAISE EXCEPTION 'AI_ADS_STALE' USING ERRCODE='40001'; END IF;
  SELECT * INTO b FROM hon.school_social_ad_budgets WHERE organization_id=org AND school_id=school;
  IF b.school_id IS NULL THEN RAISE EXCEPTION 'AI_ADS_NO_SCHOOL_CAP' USING ERRCODE='23514'; END IF;
  IF cap>b.monthly_cap_cents OR (on_ AND cap=0) THEN RAISE EXCEPTION 'AI_ADS_OVER_SCHOOL_CAP' USING ERRCODE='23514'; END IF;
  v := coalesce(cur.version,0)+1;
  IF cur.school_id IS NULL THEN
    INSERT INTO hon.school_ai_ads(school_id,organization_id,enabled,monthly_cap_cents,currency,version,changed_by) VALUES(school,org,on_,cap,b.currency,v,actor);
  ELSE
    UPDATE hon.school_ai_ads SET enabled=on_,monthly_cap_cents=cap,currency=b.currency,version=v,changed_by=actor,changed_at=clock_timestamp() WHERE school_id=school;
  END IF;
  INSERT INTO hon.school_ai_ads_changes(organization_id,school_id,version,enabled,monthly_cap_cents,currency,pause_running,changed_by,idempotency_key)
    VALUES(org,school,v,on_,cap,b.currency,pause_,actor,p_key);
  to_pause := hon.ai_ad_to_pause(org,school,on_,cap,pause_);
  INSERT INTO hon.audit_events(organization_id,school_id,actor_principal_id,source,action_code,entity_type,entity_id,prior_state,next_state,result,request_id,correlation_id)
    VALUES(org,school,actor,'HUMAN_UI','marketing.ads.ai.changed','SCHOOL',school,
      jsonb_build_object('enabled',coalesce(cur.enabled,false),'monthlyCapCents',coalesce(cur.monthly_cap_cents,0),'version',coalesce(cur.version,0)),
      jsonb_build_object('enabled',on_,'monthlyCapCents',cap,'currency',b.currency,'version',v,'adsToPause',jsonb_array_length(to_pause)),'SUCCEEDED',
      nullif(current_setting('app.hon_request_id',true),'')::uuid,nullif(current_setting('app.hon_request_id',true),'')::uuid);
  RETURN jsonb_build_object('switch',hon.ai_ad_switch_view(actor),'toPause',to_pause,'replayed',false);
END $$;

-- AA2. Ask Marcus: the 0550 begin, plan, prepare, fail, record, read and close, exactly as 0731.
CREATE FUNCTION hon.begin_ai_ad_plan(p_subject text, p_input jsonb, p_key uuid) RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE actor uuid := hon.ai_ad_actor(p_subject); pid uuid;
BEGIN
  IF p_key IS NULL OR NOT hon.ai_ad_request_ok(p_input) THEN RAISE EXCEPTION 'AI_AD_INVALID' USING ERRCODE='22023'; END IF;
  pid := hon.ai_text_begin('AD_PLAN',actor,actor::text||':'||p_key::text,hon.current_school_id(),NULL,p_input);
  RETURN hon.ai_ad_plan_view(pid,actor);
END $$;

CREATE FUNCTION hon.plan_ai_ad_plan(p_subject text, p_id uuid) RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE actor uuid := hon.ai_ad_actor(p_subject);
BEGIN
  IF NOT EXISTS(SELECT 1 FROM hon.ai_text_proposals WHERE id=p_id AND kind='AD_PLAN' AND organization_id=hon.current_organization_id()
    AND school_id=hon.current_school_id()) THEN RAISE EXCEPTION 'AI_TEXT_PROPOSAL_NOT_FOUND' USING ERRCODE='P0002'; END IF;
  RETURN hon.ai_text_planning_reference(p_id, actor);
END $$;

-- The final claim: the organization budget lock FIRST (0194 order), then authority, the core claim, the facts.
CREATE FUNCTION hon.prepare_ai_ad_plan(p_subject text, p_id uuid, p_plan uuid, p_ready boolean) RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE budget_locked boolean := hon.ai_budget_lock(hon.current_organization_id()); actor uuid := hon.ai_ad_actor(p_subject);
  i hon.ai_text_proposals%ROWTYPE; inv jsonb;
BEGIN
  i := hon.ai_text_row(p_id, actor);
  IF i.kind<>'AD_PLAN' THEN RAISE EXCEPTION 'AI_TEXT_PROPOSAL_NOT_FOUND' USING ERRCODE='P0002'; END IF;
  inv := hon.ai_text_prepare(p_id, actor, p_plan, p_ready, NULL);
  IF inv IS NULL THEN RETURN NULL; END IF;
  RETURN inv || jsonb_build_object('request',hon.ai_ad_facts(i.request)::text);
END $$;

CREATE FUNCTION hon.fail_ai_ad_plan(p_subject text, p_id uuid, p_outcome text, p_reason text) RETURNS void LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE actor uuid := hon.ai_evidence_actor(p_subject);
BEGIN
  IF p_subject IS DISTINCT FROM current_setting('app.hon_external_subject',true) THEN RAISE EXCEPTION 'AI_EVIDENCE_HUMAN_REQUIRED' USING ERRCODE='42501'; END IF;
  IF NOT EXISTS(SELECT 1 FROM hon.ai_text_proposals WHERE id=p_id AND kind='AD_PLAN') THEN RAISE EXCEPTION 'AI_TEXT_PROPOSAL_NOT_FOUND' USING ERRCODE='P0002'; END IF;
  PERFORM hon.ai_text_fail(p_id, actor, p_outcome, p_reason);
END $$;

-- p_result = {usage, proposal, problems}. A plan outside the closed shape for the asked channel is stored empty and rejected.
CREATE FUNCTION hon.record_ai_ad_plan(p_subject text, p_id uuid, p_result jsonb) RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE actor uuid := hon.ai_evidence_actor(p_subject); proposal jsonb; problems jsonb; status text; ch text;
BEGIN
  IF p_subject IS DISTINCT FROM current_setting('app.hon_external_subject',true) THEN RAISE EXCEPTION 'AI_EVIDENCE_HUMAN_REQUIRED' USING ERRCODE='42501'; END IF;
  SELECT request->>'channel' INTO ch FROM hon.ai_text_proposals WHERE id=p_id AND kind='AD_PLAN';
  IF NOT FOUND THEN RAISE EXCEPTION 'AI_TEXT_PROPOSAL_NOT_FOUND' USING ERRCODE='P0002'; END IF;
  IF NOT hon.shopify_merch_keys_are(p_result,ARRAY['problems','proposal','usage']) THEN RAISE EXCEPTION 'INVALID_AI_TEXT_RESULT' USING ERRCODE='22023'; END IF;
  proposal := p_result->'proposal'; problems := p_result->'problems';
  IF NOT coalesce(hon.ai_ad_plan_ok(proposal,ch),false) THEN
    proposal := '{}'::jsonb;
    problems := CASE WHEN jsonb_typeof(problems)='array' THEN problems ELSE '[]'::jsonb END || to_jsonb('The answer was not an ad plan.'::text);
  END IF;
  status := hon.ai_text_record(p_id, actor, p_result->'usage', proposal, problems);
  RETURN hon.ai_ad_plan_view(p_id, actor) || jsonb_build_object('recorded',status);
END $$;

-- The school's newest 10 plans for anyone with ads access, or one by id.
CREATE FUNCTION hon.read_ai_ad_plans(p_subject text, p_id uuid) RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE actor uuid := hon.require_school_social_actor(p_subject,'marketing.social.ads'); v jsonb;
BEGIN
  IF p_id IS NOT NULL THEN
    v := hon.ai_ad_plan_view(p_id, actor);
    IF v IS NULL THEN RAISE EXCEPTION 'AI_TEXT_PROPOSAL_NOT_FOUND' USING ERRCODE='P0002'; END IF;
    RETURN v;
  END IF;
  RETURN coalesce((SELECT jsonb_agg(hon.ai_ad_plan_view(x.id, actor) ORDER BY x.created_at DESC, x.id)
    FROM (SELECT id, created_at FROM hon.ai_text_proposals WHERE kind='AD_PLAN' AND organization_id=hon.current_organization_id() AND school_id=hon.current_school_id()
      ORDER BY created_at DESC, id LIMIT 10) x),'[]'::jsonb);
END $$;

-- DISMISSED by the requester, for a plan that was never launched (a launched plan is APPLIED).
CREATE FUNCTION hon.dismiss_ai_ad_plan(p_subject text, p_id uuid) RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE actor uuid := hon.require_school_social_actor(p_subject,'marketing.social.ads');
BEGIN
  IF NOT EXISTS(SELECT 1 FROM hon.ai_text_proposals WHERE id=p_id AND kind='AD_PLAN') THEN RAISE EXCEPTION 'AI_TEXT_PROPOSAL_NOT_FOUND' USING ERRCODE='P0002'; END IF;
  PERFORM hon.ai_text_close(p_id, actor, 'DISMISSED');
  RETURN hon.ai_ad_plan_view(p_id, actor);
END $$;

-- AA3. The requester turns a recorded plan into a DRAFT (the 0445/0453 draft functions, keyed p_key:draft) and records
-- whether it goes on automatically. Once per plan: a second call returns the recorded launch. The API then runs CREATE
-- (and, once created, hon.start_ai_ad_activation) only for an automatic launch.
CREATE FUNCTION hon.launch_ai_ad_plan(p_subject text, p_id uuid, p_key text, p_request uuid, p_correlation uuid) RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE org uuid:=hon.current_organization_id(); school uuid:=hon.current_school_id(); actor uuid; i hon.ai_text_proposals%ROWTYPE;
  s hon.school_ai_ads%ROWTYPE; b hon.school_social_ad_budgets%ROWTYPE; d hon.school_social_ads%ROWTYPE; today date; input jsonb; draft jsonb; why text;
BEGIN
  IF p_id IS NULL OR p_key IS NULL OR length(p_key) NOT BETWEEN 1 AND 180 OR btrim(p_key)<>p_key OR p_key ~ '[[:cntrl:]]' THEN
    RAISE EXCEPTION 'AI_AD_INVALID' USING ERRCODE='22023'; END IF;
  actor := hon.ai_ad_actor(p_subject);
  PERFORM pg_advisory_xact_lock(hashtextextended('social-ad-budget:'||school::text,0));
  i := hon.ai_text_row(p_id, actor);
  IF i.kind<>'AD_PLAN' THEN RAISE EXCEPTION 'AI_TEXT_PROPOSAL_NOT_FOUND' USING ERRCODE='P0002'; END IF;
  IF EXISTS(SELECT 1 FROM hon.school_ai_ad_launches WHERE proposal_id=p_id) THEN
    RETURN jsonb_build_object('plan',hon.ai_ad_plan_view(p_id,actor),'ad',(SELECT hon.school_social_ad_json(x) FROM hon.school_social_ads x
      JOIN hon.school_ai_ad_launches l ON l.ad_id=x.id WHERE l.proposal_id=p_id),'replayed',true);
  END IF;
  IF i.status<>'RESULT_RECORDED' THEN RAISE EXCEPTION 'AI_TEXT_PROPOSAL_NOT_OPEN' USING ERRCODE='40001'; END IF;
  today := hon.school_social_today(school);
  input := jsonb_build_object('budgetCents',i.result->'budgetCents','startsOn',to_char(today,'YYYY-MM-DD'),
    'endsOn',to_char(today+(i.result->>'days')::integer-1,'YYYY-MM-DD'));
  IF i.request->>'channel'='META_BOOST' THEN
    draft := hon.create_school_social_ad(p_subject,input||jsonb_build_object('targetId',i.request->'targetId'),p_key||':draft',p_request,p_correlation);
  ELSE
    draft := hon.create_school_social_google_ad(p_subject,input||jsonb_build_object('accountId',i.request->'accountId','finalUrl',i.request->'finalUrl',
      'headlines',i.result#>'{google,headlines}','descriptions',i.result#>'{google,descriptions}','keywords',i.result#>'{google,keywords}'),p_key||':draft',p_request,p_correlation);
  END IF;
  SELECT * INTO d FROM hon.school_social_ads WHERE id=(draft#>>'{record,adId}')::uuid AND organization_id=org AND school_id=school;
  IF d.id IS NULL OR d.status<>'DRAFT' OR d.created_by_principal_id<>actor OR EXISTS(SELECT 1 FROM hon.school_ai_ad_launches WHERE ad_id=d.id) THEN
    RAISE EXCEPTION 'AI_AD_KEY_REUSED' USING ERRCODE='23505'; END IF;
  SELECT * INTO s FROM hon.school_ai_ads WHERE school_id=school AND organization_id=org;
  SELECT * INTO b FROM hon.school_social_ad_budgets WHERE school_id=school AND organization_id=org;
  why := CASE WHEN NOT coalesce(s.enabled,false) THEN 'SWITCH_OFF'
    WHEN b.currency IS DISTINCT FROM s.currency OR d.currency IS DISTINCT FROM s.currency THEN 'CURRENCY_CHANGED'
    WHEN (SELECT count(*) FROM hon.school_ai_ad_launches x JOIN hon.schools sc ON sc.id=x.school_id WHERE x.school_id=school AND x.organization_id=org AND x.auto
      AND (x.created_at AT TIME ZONE sc.timezone)::date=today)>=3 THEN 'DAILY_LIMIT'
    WHEN NOT hon.ai_ad_fits(d,s.monthly_cap_cents,true) THEN 'OVER_AI_CAP'
    WHEN NOT hon.ai_ad_fits(d,b.monthly_cap_cents,false) THEN 'OVER_SCHOOL_CAP' END;
  INSERT INTO hon.school_ai_ad_launches(proposal_id,ad_id,organization_id,school_id,launched_by,auto,held_reason)
    VALUES(p_id,d.id,org,school,actor,why IS NULL,why);
  PERFORM hon.ai_text_close(p_id, actor, 'APPLIED');
  PERFORM hon.school_social_evidence(org,school,actor,'marketing.social.ads.ai_launched','SCHOOL_SOCIAL_AD',d.id,d.version,
    jsonb_build_object('planId',p_id,'auto',why IS NULL,'heldReason',why,'budgetCents',d.budget_cents,'days',d.ends_on-d.starts_on+1),p_request,p_correlation);
  RETURN jsonb_build_object('plan',hon.ai_ad_plan_view(p_id,actor),'ad',hon.school_social_ad_json(d),'replayed',false);
END $$;

-- AA3. ACTIVATE one of Marcus's automatic ads, by the person whose ask launched it: under the school's ad budget lock, the
-- switch must be ON, the currency unchanged and the ad must fit the AI cap; then the 0453 start function re-checks the
-- school cap and state and hands the API its single send. Held: {held, record} and nothing is sent.
CREATE FUNCTION hon.start_ai_ad_activation(p_subject text, p_ad uuid, p_key text, p_request uuid, p_correlation uuid) RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE org uuid:=hon.current_organization_id(); school uuid:=hon.current_school_id(); actor uuid; d hon.school_social_ads%ROWTYPE;
  l hon.school_ai_ad_launches%ROWTYPE; s hon.school_ai_ads%ROWTYPE;
BEGIN
  IF p_ad IS NULL THEN RAISE EXCEPTION 'AI_AD_INVALID' USING ERRCODE='22023'; END IF;
  actor := hon.ai_ad_actor(p_subject);
  PERFORM pg_advisory_xact_lock(hashtextextended('social-ad-budget:'||school::text,0));
  SELECT * INTO l FROM hon.school_ai_ad_launches WHERE ad_id=p_ad AND organization_id=org AND school_id=school;
  IF l.ad_id IS NULL OR NOT l.auto OR l.launched_by<>actor THEN RAISE EXCEPTION 'SOCIAL_AD_NOT_FOUND' USING ERRCODE='P0002'; END IF;
  SELECT * INTO d FROM hon.school_social_ads WHERE id=p_ad;
  SELECT * INTO s FROM hon.school_ai_ads WHERE school_id=school AND organization_id=org;
  -- A replayed key returns its recorded answer from the 0453 function before any hold.
  IF NOT EXISTS(SELECT 1 FROM hon.school_social_commands c WHERE c.organization_id=org AND c.school_id=school AND c.principal_id=actor AND c.idempotency_key=p_key)
    AND (NOT coalesce(s.enabled,false) OR s.currency IS DISTINCT FROM d.currency OR d.status<>'PAUSED' OR NOT hon.ai_ad_fits(d,s.monthly_cap_cents,true)) THEN
    RETURN jsonb_build_object('held',true,'record',hon.school_social_ad_json(d));
  END IF;
  RETURN hon.start_school_social_ad_operation(p_subject,p_ad,jsonb_build_object('expectedVersion',d.version,'operation','ACTIVATE'),p_key,p_request,p_correlation);
END $$;

-- Privileges: deny first, then exactly the eleven entry points for the runtime role.
DO $$ DECLARE r text; f regprocedure; BEGIN
  FOREACH f IN ARRAY ARRAY['hon.guard_ai_ad_rows()','hon.ai_ad_committed(uuid,uuid,date)','hon.ai_ad_fits(hon.school_social_ads,integer,boolean)',
    'hon.ai_ad_request_ok(jsonb)','hon.ai_ad_plan_ok(jsonb,text)','hon.ai_ad_actor(text)','hon.ai_ad_facts(jsonb)','hon.ai_ad_switch_view(uuid)',
    'hon.ai_ad_plan_view(uuid,uuid)','hon.ai_ad_to_pause(uuid,uuid,boolean,integer,boolean)','hon.read_ai_ads_switch(text)','hon.set_ai_ads_switch(text,jsonb,text)',
    'hon.begin_ai_ad_plan(text,jsonb,uuid)','hon.plan_ai_ad_plan(text,uuid)','hon.prepare_ai_ad_plan(text,uuid,uuid,boolean)',
    'hon.fail_ai_ad_plan(text,uuid,text,text)','hon.record_ai_ad_plan(text,uuid,jsonb)','hon.read_ai_ad_plans(text,uuid)',
    'hon.dismiss_ai_ad_plan(text,uuid)','hon.launch_ai_ad_plan(text,uuid,text,uuid,uuid)','hon.start_ai_ad_activation(text,uuid,text,uuid,uuid)']::regprocedure[] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC',f);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker','hon_communication_worker','hon_automation_worker') LOOP
      EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I',f,r);
    END LOOP;
  END LOOP;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='hon_runtime') THEN
    GRANT EXECUTE ON FUNCTION hon.read_ai_ads_switch(text), hon.set_ai_ads_switch(text,jsonb,text),
      hon.begin_ai_ad_plan(text,jsonb,uuid), hon.plan_ai_ad_plan(text,uuid), hon.prepare_ai_ad_plan(text,uuid,uuid,boolean),
      hon.fail_ai_ad_plan(text,uuid,text,text), hon.record_ai_ad_plan(text,uuid,jsonb), hon.read_ai_ad_plans(text,uuid),
      hon.dismiss_ai_ad_plan(text,uuid), hon.launch_ai_ad_plan(text,uuid,text,uuid,uuid), hon.start_ai_ad_activation(text,uuid,text,uuid,uuid) TO hon_runtime;
  END IF;
END $$;

COMMIT;
