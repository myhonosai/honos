BEGIN;

-- 0827 (owner decision David 2027-01-01, "HON OS Done With You" $497 plan with a second 12,000 creative credits): a paying
-- school's included monthly creative credits follow the plan it bought.
-- 1. hon.saas_binding_plan_credits(binding, at): the planned monthly credits of the published offer the schedule plan was
--    bought at (binding -> generation -> acceptance -> price schedule -> offer), never below the program's 12,000. Offers
--    never change once published (0181), so the amount is the one HQ published and the school accepted. 0828 (plan change)
--    replaces this helper so a change applied at a bill counts from the window that starts after it.
-- 2. hon.saas_creative_included_credits(school, eligibility, at): the amount of this month's INCLUDED_MONTHLY lot. The
--    subscription path (no live plan uses it) keeps the program's 12,000; the schedule path (0811) uses the plan's credits.
-- 3. The 0811 bodies of saas_creative_open_window and the website, design and email AI price reads use it, so a Done With
--    You school gets 24,000 a month and sees 24,000 due before the lot is granted. Nothing carries over: each monthly lot
--    already expires at its window end (0202/0811). Trials, free-access modes, top-ups and the HQ program switch are unchanged.
-- Same signatures, owners, SECURITY DEFINER/volatility and grants for the replaced functions (CREATE OR REPLACE keeps the
-- ACLs). The two new helpers are internal: no runtime role may run them. No table changes.
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname=current_user AND (rolsuper OR rolbypassrls)
    AND rolname NOT IN ('hon_runtime','anon','authenticated','service_role')) THEN
    RAISE EXCEPTION 'HON OS plan credits require a trusted migration owner';
  END IF;
  IF to_regprocedure('hon.saas_creative_schedule_window(uuid,timestamptz)') IS NULL THEN RAISE EXCEPTION 'Apply migration 0811 first'; END IF;
END $$;

CREATE FUNCTION hon.saas_binding_plan_credits(p_binding uuid, p_at timestamptz) RETURNS integer
LANGUAGE sql STABLE SET search_path = pg_catalog, hon AS $$
  SELECT greatest((SELECT monthly_included_credits FROM hon.saas_creative_program WHERE program_id = 1), coalesce(o.planned_monthly_premium_credits, 0))
    FROM hon.saas_schedule_bindings b
    JOIN hon.saas_subscription_generations g ON g.id = b.generation_id
    JOIN hon.saas_price_acceptances a ON a.id = g.acceptance_id
    JOIN hon.saas_price_schedules s ON s.id = a.schedule_id
    JOIN hon.saas_offer_set_offers o ON o.id = s.offer_id
   WHERE b.id = p_binding
$$;

CREATE FUNCTION hon.saas_creative_included_credits(p_school uuid, e jsonb, p_at timestamptz) RETURNS integer
LANGUAGE plpgsql STABLE SET search_path = pg_catalog, hon AS $$
DECLARE v integer; sw record;
BEGIN
  SELECT monthly_included_credits INTO v FROM hon.saas_creative_program WHERE program_id = 1;
  IF e->>'subscriptionId' IS NULL THEN
    SELECT * INTO sw FROM hon.saas_creative_schedule_window(p_school, p_at);
    IF sw.binding_id IS NOT NULL THEN v := coalesce(hon.saas_binding_plan_credits(sw.binding_id, sw.window_start), v); END IF;
  END IF;
  RETURN v;
END $$;

-- 0811 body; only the schedule-plan lot's amount now comes from hon.saas_creative_included_credits.
CREATE OR REPLACE FUNCTION hon.saas_creative_open_window(p_school uuid, p_actor uuid, p_at timestamptz) RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, hon AS $$
DECLARE e jsonb; v_lot uuid; v_credits integer; v_org uuid; sw record;
BEGIN
  PERFORM hon.saas_creative_expire_lots(p_school, p_actor, p_at);
  e := hon.saas_creative_eligibility(p_school, p_at);
  IF NOT (e->>'eligible')::boolean THEN RETURN NULL; END IF;
  SELECT organization_id INTO v_org FROM hon.saas_creative_wallets WHERE school_id = p_school;
  v_credits := hon.saas_creative_included_credits(p_school, e, p_at);
  IF e->>'subscriptionId' IS NULL THEN
    -- 0811: a schedule plan's window (a trial or free-mode window alone opens no included lot).
    SELECT * INTO sw FROM hon.saas_creative_schedule_window(p_school, p_at);
    IF sw.binding_id IS NULL THEN RETURN NULL; END IF;
    SELECT id INTO v_lot FROM hon.saas_creative_lots WHERE lot_kind = 'INCLUDED_MONTHLY' AND school_id = p_school
      AND binding_id = sw.binding_id AND window_index = sw.window_index;
    IF v_lot IS NOT NULL THEN RETURN v_lot; END IF;
    INSERT INTO hon.saas_creative_lots(school_id, organization_id, lot_kind, credits, binding_id, window_index, window_start, window_end, expires_at,
        granted_by_principal_id, granted_at)
      VALUES (p_school, v_org, 'INCLUDED_MONTHLY', v_credits, sw.binding_id, sw.window_index, sw.window_start, sw.window_end, sw.window_end, p_actor, p_at)
      RETURNING id INTO v_lot;
  ELSE
    SELECT id INTO v_lot FROM hon.saas_creative_lots WHERE lot_kind = 'INCLUDED_MONTHLY' AND school_id = p_school
      AND subscription_id = (e->>'subscriptionId')::uuid AND window_index = (e#>>'{window,index}')::integer;
    IF v_lot IS NOT NULL THEN RETURN v_lot; END IF;
    INSERT INTO hon.saas_creative_lots(school_id, organization_id, lot_kind, credits, subscription_id, window_index, window_start, window_end, expires_at,
        granted_by_principal_id, granted_at)
      VALUES (p_school, v_org, 'INCLUDED_MONTHLY', v_credits, (e->>'subscriptionId')::uuid, (e#>>'{window,index}')::integer,
        (e#>>'{window,startsAt}')::timestamptz, (e#>>'{window,endsAt}')::timestamptz, (e#>>'{window,endsAt}')::timestamptz, p_actor, p_at)
      RETURNING id INTO v_lot;
  END IF;
  INSERT INTO hon.saas_creative_ledger(school_id, organization_id, lot_id, entry_kind, credits, actor_principal_id, occurred_at)
    VALUES (p_school, v_org, v_lot, 'GRANT', v_credits, p_actor, p_at);
  PERFORM hon.saas_creative_touch_wallet(p_school, p_at);
  RETURN v_lot;
END $$;

CREATE OR REPLACE FUNCTION hon.read_school_website_ai_price(p_subject text) RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE actor uuid := hon.school_website_ai_actor(p_subject); school uuid := hon.current_school_id(); at timestamptz := clock_timestamp();
  per integer; creative boolean; e jsonb; pending integer := 0;
BEGIN
  SELECT r.credits_per_unit INTO per FROM hon.saas_creative_rates r JOIN hon.saas_creative_rate_versions v ON v.id = r.rate_version_id
    JOIN hon.ai_text_creative_billing b ON b.operation_code = r.operation_code AND b.kind = 'WEBSITE_EDIT'
    WHERE v.status = 'PUBLISHED' AND r.media_kind = 'WEBSITE';
  e := hon.saas_creative_eligibility(school, at);
  creative := per IS NOT NULL AND hon.saas_creative_program_active() AND (e->>'eligible')::boolean;
  IF NOT creative THEN RETURN jsonb_build_object('paidWith', 'INCLUDED_AI', 'creditsPerEdit', NULL, 'availableCredits', NULL); END IF;
  -- This month's included credits count before their lot is granted (the first reserve of the window grants it). A
  -- free-trial window (0683) has no subscription and no included monthly lot: only its TRIAL lot counts.
  IF hon.saas_creative_window_unopened(school, e, at) THEN
    pending := hon.saas_creative_included_credits(school, e, at);
  END IF;
  RETURN jsonb_build_object('paidWith', 'CREATIVE_CREDITS', 'creditsPerEdit', per,
    'availableCredits', coalesce(pending, 0) + (SELECT coalesce(sum(hon.saas_creative_lot_available(x, at)), 0)::bigint FROM hon.saas_creative_lots x WHERE x.school_id = school));
END $$;

CREATE OR REPLACE FUNCTION hon.read_design_draft_price(p_subject text) RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE actor uuid := hon.design_draft_ai_actor(p_subject); school uuid := hon.current_school_id(); at timestamptz := clock_timestamp();
  per integer; creative boolean; e jsonb; pending integer := 0;
BEGIN
  SELECT r.credits_per_unit INTO per FROM hon.saas_creative_rates r JOIN hon.saas_creative_rate_versions v ON v.id = r.rate_version_id
    JOIN hon.ai_text_creative_billing b ON b.operation_code = r.operation_code AND b.kind = 'DESIGN_DRAFT'
    WHERE v.status = 'PUBLISHED' AND r.media_kind = 'WEBSITE';
  e := hon.saas_creative_eligibility(school, at);
  creative := per IS NOT NULL AND hon.saas_creative_program_active() AND (e->>'eligible')::boolean;
  IF NOT creative THEN RETURN jsonb_build_object('paidWith', 'INCLUDED_AI', 'creditsPerDesign', NULL, 'availableCredits', NULL); END IF;
  -- This month's included credits count before their lot is granted (the first reserve of the window grants it). A
  -- free-trial window (0683) has no subscription and no included monthly lot: only its TRIAL lot counts.
  IF hon.saas_creative_window_unopened(school, e, at) THEN
    pending := hon.saas_creative_included_credits(school, e, at);
  END IF;
  RETURN jsonb_build_object('paidWith', 'CREATIVE_CREDITS', 'creditsPerDesign', per,
    'availableCredits', coalesce(pending, 0) + (SELECT coalesce(sum(hon.saas_creative_lot_available(x, at)), 0)::bigint FROM hon.saas_creative_lots x WHERE x.school_id = school));
END $$;

CREATE OR REPLACE FUNCTION hon.read_email_draft_price(p_subject text) RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE actor uuid := hon.email_draft_ai_actor(p_subject); school uuid := hon.current_school_id(); at timestamptz := clock_timestamp();
  per integer; creative boolean; e jsonb; pending integer := 0;
BEGIN
  SELECT r.credits_per_unit INTO per FROM hon.saas_creative_rates r JOIN hon.saas_creative_rate_versions v ON v.id = r.rate_version_id
    JOIN hon.ai_text_creative_billing b ON b.operation_code = r.operation_code AND b.kind = 'EMAIL_DRAFT'
    WHERE v.status = 'PUBLISHED' AND r.media_kind = 'WEBSITE';
  e := hon.saas_creative_eligibility(school, at);
  creative := per IS NOT NULL AND hon.saas_creative_program_active() AND (e->>'eligible')::boolean;
  IF NOT creative THEN RETURN jsonb_build_object('paidWith', 'INCLUDED_AI', 'creditsPerDesign', NULL, 'availableCredits', NULL); END IF;
  IF hon.saas_creative_window_unopened(school, e, at) THEN
    pending := hon.saas_creative_included_credits(school, e, at);
  END IF;
  RETURN jsonb_build_object('paidWith', 'CREATIVE_CREDITS', 'creditsPerDesign', per,
    'availableCredits', coalesce(pending, 0) + (SELECT coalesce(sum(hon.saas_creative_lot_available(x, at)), 0)::integer FROM hon.saas_creative_lots x WHERE x.school_id = school));
END $$;

-- ---------- ACLs ----------
DO $$ DECLARE r text; f text; BEGIN
  FOREACH f IN ARRAY ARRAY['hon.saas_binding_plan_credits(uuid,timestamptz)','hon.saas_creative_included_credits(uuid,jsonb,timestamptz)'] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC',f);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker','hon_communication_worker') LOOP
      EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I',f,r); END LOOP;
  END LOOP;
END $$;

COMMIT;
