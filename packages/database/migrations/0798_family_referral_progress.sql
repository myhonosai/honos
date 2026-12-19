BEGIN;

-- Family referral progress (0798, assigned by the coordinator 2026-12-15; docs/architecture/REFERRALS_ANNOUNCEMENTS_V2.md).
-- Owner ask (David, 2026-12-15): referrals "should also have tracking on parent app for parents to see and sharable link
-- to send or invite friends. and it should show when they book a trial and sign up or not", plus a leaderboard.
--   P1  Each referral has one step, worked out when read: JOINED (lead WON), NOT_JOINED (lead LOST or ARCHIVED),
--       TRIAL_DONE (a TRIAL appointment COMPLETED), TRIAL_BOOKED (a TRIAL appointment SCHEDULED), else INTERESTED.
--       A trial marked NO_SHOW or CANCELLED is INTERESTED; staff also see trialMissed for a NO_SHOW with nothing newer.
--   P2  Staff (crm.referral.read, the 0604 authority, checked again at the end) read the step and the trial time of the
--       latest 200 referrals, the trial count, and the top 10 referring families over every referral of the school, by
--       joined, then trials, then referred. Self referrals never count (0604). Families show only their display name.
--   P3  A family (the 0604 parent scope) reads the 0604 answer plus each referral's step and a trials count. Never a
--       friend's name or trial time. The 0604 reads are unchanged, so apps and pages already in use keep working.
--   P4  Read only: no table, no write, no audit. The runtime gains EXECUTE on the two new reads only.
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname=current_user AND (rolsuper OR rolbypassrls)
    AND rolname NOT IN ('hon_runtime','anon','authenticated','service_role')) THEN
    RAISE EXCEPTION 'Family referral progress requires a trusted migration owner';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname='hon_runtime' AND (rolsuper OR rolbypassrls OR rolcreaterole OR rolcreatedb OR rolinherit OR rolreplication))
    OR EXISTS (SELECT 1 FROM pg_auth_members WHERE member=(SELECT oid FROM pg_roles WHERE rolname='hon_runtime')) THEN
    RAISE EXCEPTION 'Family referral progress requires a restricted runtime';
  END IF;
  IF to_regprocedure('hon.read_school_referrals(text)') IS NULL OR to_regprocedure('hon.read_parent_referrals(text)') IS NULL
    OR to_regprocedure('hon.require_school_referral_actor(text,text)') IS NULL OR to_regprocedure('hon.family_referral_scope(text,boolean)') IS NULL
    OR to_regclass('hon.crm_appointments') IS NULL THEN
    RAISE EXCEPTION 'Family referral progress requires 0043 and 0604';
  END IF;
END $$;

-- P1: one referral's step from its lead and that lead's trial appointments (same organization and school).
CREATE FUNCTION hon.family_referral_step(p_org uuid, p_school uuid, p_lead uuid)
RETURNS TABLE(step text, trial_at timestamptz, trial_missed boolean)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
  WITH l AS (SELECT x.status::text AS status FROM hon.crm_leads x WHERE x.id=p_lead AND x.organization_id=p_org AND x.school_id=p_school),
  t AS (SELECT min(a.starts_at) FILTER (WHERE a.status='SCHEDULED') AS booked,
      max(a.starts_at) FILTER (WHERE a.status='COMPLETED') AS done,
      max(a.starts_at) FILTER (WHERE a.status='NO_SHOW') AS missed
    FROM hon.crm_appointments a WHERE a.crm_lead_id=p_lead AND a.organization_id=p_org AND a.school_id=p_school AND a.appointment_type='TRIAL')
  SELECT CASE WHEN l.status='WON' THEN 'JOINED' WHEN l.status IN ('LOST','ARCHIVED') THEN 'NOT_JOINED'
      WHEN t.done IS NOT NULL THEN 'TRIAL_DONE' WHEN t.booked IS NOT NULL THEN 'TRIAL_BOOKED' ELSE 'INTERESTED' END,
    coalesce(t.booked,t.done,t.missed),
    t.missed IS NOT NULL AND t.booked IS NULL AND t.done IS NULL AND coalesce(l.status NOT IN ('WON','LOST','ARCHIVED'),false)
  FROM l CROSS JOIN t;
$$;

-- P2 staff read: steps of the latest 200 referrals, the trial count and the leaderboard.
CREATE FUNCTION hon.read_school_referral_progress(subject text) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE actor uuid; org uuid:=hon.current_organization_id(); school uuid:=hon.current_school_id(); items jsonb; board jsonb; v_trials integer;
BEGIN
  actor:=hon.require_school_referral_actor(subject,'crm.referral.read');
  SELECT coalesce(jsonb_agg(jsonb_build_object('referralId',r.id,'step',s.step,'trialAt',s.trial_at,'trialMissed',s.trial_missed)
      ORDER BY r.created_at DESC,r.id),'[]'::jsonb) INTO items
    FROM (SELECT * FROM hon.family_referrals k WHERE k.organization_id=org AND k.school_id=school ORDER BY k.created_at DESC,k.id LIMIT 200) r
    CROSS JOIN LATERAL hon.family_referral_step(org,school,r.lead_id) s;
  WITH steps AS (SELECT r.family_id,s.step FROM hon.family_referrals r CROSS JOIN LATERAL hon.family_referral_step(org,school,r.lead_id) s
      WHERE r.organization_id=org AND r.school_id=school AND NOT r.self_referral),
    fam AS (SELECT family_id,count(*)::integer referred,count(*) FILTER (WHERE step IN ('TRIAL_BOOKED','TRIAL_DONE','JOINED'))::integer trials,
      count(*) FILTER (WHERE step='JOINED')::integer joined FROM steps GROUP BY family_id),
    named AS (SELECT fam.*,hon.family_referral_display(f.display_name,200) family_name FROM fam
      LEFT JOIN hon.families f ON f.id=fam.family_id AND f.organization_id=org AND f.school_id=school)
  SELECT coalesce(jsonb_agg(jsonb_build_object('rank',n.rank,'familyName',n.family_name,'referred',n.referred,'trials',n.trials,'joined',n.joined)
      ORDER BY n.rank),'[]'::jsonb),
    (SELECT count(*)::integer FROM steps WHERE step IN ('TRIAL_BOOKED','TRIAL_DONE','JOINED'))
    INTO board,v_trials
    FROM (SELECT named.*,row_number() OVER (ORDER BY joined DESC,trials DESC,referred DESC,lower(family_name),family_id)::integer rank FROM named
      ORDER BY rank LIMIT 10) n;
  IF hon.require_school_referral_actor(subject,'crm.referral.read') IS DISTINCT FROM actor THEN RAISE EXCEPTION 'SCHOOL_REFERRAL_FORBIDDEN' USING ERRCODE='42501'; END IF;
  RETURN jsonb_build_object('trials',coalesce(v_trials,0),'referrals',items,'leaderboard',board);
END $$;

-- P3 family read: the 0604 answer with each referral's step and a trials count (no friend name, no trial time).
CREATE FUNCTION hon.read_parent_referral_progress(subject text) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE base jsonb; sc record; items jsonb; v_trials integer;
BEGIN
  base:=hon.read_parent_referrals(subject);
  SELECT * INTO sc FROM hon.family_referral_scope(subject,false);
  SELECT coalesce(jsonb_agg(jsonb_build_object('referredAt',x.created_at,
      'status',CASE x.status WHEN 'WON' THEN 'JOINED' WHEN 'OPEN' THEN 'INTERESTED' ELSE 'NOT_JOINED' END,'step',x.step,'reward',x.reward_status)
      ORDER BY x.created_at DESC,x.id),'[]'::jsonb) INTO items
    FROM (SELECT r.id,r.created_at,r.reward_status,l.status::text status,s.step FROM hon.family_referrals r JOIN hon.crm_leads l ON l.id=r.lead_id
      CROSS JOIN LATERAL hon.family_referral_step(sc.organization_id,sc.school_id,r.lead_id) s
      WHERE r.organization_id=sc.organization_id AND r.school_id=sc.school_id AND r.family_id=sc.family_id AND NOT r.self_referral
      ORDER BY r.created_at DESC,r.id LIMIT 100) x;
  SELECT count(*) FILTER (WHERE s.step IN ('TRIAL_BOOKED','TRIAL_DONE','JOINED'))::integer INTO v_trials
    FROM hon.family_referrals r CROSS JOIN LATERAL hon.family_referral_step(sc.organization_id,sc.school_id,r.lead_id) s
    WHERE r.organization_id=sc.organization_id AND r.school_id=sc.school_id AND r.family_id=sc.family_id AND NOT r.self_referral;
  RETURN jsonb_set(jsonb_set(base,'{referrals}',items),'{counts}',(base->'counts')||jsonb_build_object('trials',coalesce(v_trials,0)));
END $$;

COMMENT ON FUNCTION hon.read_school_referral_progress(text) IS
'0798 staff read (crm.referral.read): referral steps (trial booked, trial done, joined), trial count and the top 10 referring families. No DML.';
COMMENT ON FUNCTION hon.read_parent_referral_progress(text) IS
'0798 family read: the 0604 referral answer plus each referral''s step and a trials count; never a friend''s name or trial time. No DML.';

DO $$ DECLARE r text; f text;
  entry text[]:=ARRAY['hon.read_school_referral_progress(text)','hon.read_parent_referral_progress(text)'];
  fns text[]:=ARRAY['hon.family_referral_step(uuid,uuid,uuid)']||entry; BEGIN
  FOREACH f IN ARRAY fns LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC',f);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker') LOOP
      EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I',f,r); END LOOP;
  END LOOP;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='hon_runtime') THEN
    FOREACH f IN ARRAY entry LOOP EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO hon_runtime',f); END LOOP;
    IF has_function_privilege('hon_runtime','hon.family_referral_step(uuid,uuid,uuid)','EXECUTE') THEN
      RAISE EXCEPTION 'The referral step helper must stay private'; END IF;
  END IF;
END $$;

COMMIT;
