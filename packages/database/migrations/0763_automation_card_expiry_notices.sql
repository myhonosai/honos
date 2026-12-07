BEGIN;

-- 0763 Card-expiry notices (website "soon" item; David 2026-12-06: everything marked soon on myhonos.com gets built). One more
-- date trigger for the Automation Builder (0416/0423/0574 engine): CARD_EXPIRING, config {"daysBefore": 7..60}.
-- - A payer's ACTIVE saved card (0321 hon.school_pay_methods) whose last valid day (end of its expiry month, school-local date) is
--   within daysBefore days, or passed in the last 30 days, starts one run for the billing account's responsible person, unless
--   that payer already has another ACTIVE method still good after the window (a new card or a bank account).
-- - One run per card and expiry (key cexp:<md5(method, year-month)>): a removed card, a new card or a repeat scan never sends
--   twice. Bank accounts never expire and are never subjects.
-- - Scanned by the same worker-only hon.scan_automation_schedules once per school-local day from 09:00, with every 0574 rail
--   (activator re-proved, 1000 candidates, 500 runs a day, receipts). Messages go through the usual SEND_SMS/SEND_EMAIL steps
--   (consent, quiet hours, STOP, delivery records). No card digits are exposed to templates: only the contact's fields exist.
-- - Bodies below are the 0416 (automation_trigger_ok) and 0574 bodies with CARD_EXPIRING added; nothing else changes.
-- Spec /mnt/project-files/website-soon/CARD_EXPIRY_SPEC.md.
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname=current_user AND (rolsuper OR rolbypassrls)
    AND rolname NOT IN ('hon_runtime','anon','authenticated','service_role')) THEN RAISE EXCEPTION 'Trusted migration owner required'; END IF;
  IF to_regprocedure('hon.scan_automation_schedules(integer)') IS NULL OR to_regclass('hon.school_pay_methods') IS NULL THEN
    RAISE EXCEPTION '0763 requires 0321 and 0574'; END IF;
END $$;

ALTER TABLE hon.automation_schedule_scans DROP CONSTRAINT automation_schedule_scans_trigger_kind_check;
ALTER TABLE hon.automation_schedule_scans ADD CONSTRAINT automation_schedule_scans_trigger_kind_check
  CHECK (trigger_kind IN ('ABSENT_DAYS','BIRTHDAY','MEMBERSHIP_ENDS_IN_DAYS','CARD_EXPIRING'));

CREATE OR REPLACE FUNCTION hon.automation_trigger_ok(t jsonb) RETURNS boolean
LANGUAGE plpgsql IMMUTABLE SET search_path=pg_catalog,hon AS $$
DECLARE k text; c jsonb;
BEGIN
  IF NOT hon.automation_keys(t,ARRAY['kind','config']) OR jsonb_typeof(t->'kind')<>'string' OR jsonb_typeof(t->'config')<>'object' THEN RETURN false; END IF;
  k:=t->>'kind'; c:=t->'config';
  IF k IN ('LEAD_CREATED','META_LEAD_RECEIVED','TRIAL_BOOKED','TRIAL_CANCELLED','TRIAL_ATTENDED','TRIAL_NO_SHOW','CLASS_BOOKING_CREATED',
    'EVENT_BOOKING_CREATED','EVENT_BOOKING_CANCELLED','MEMBERSHIP_ACTIVATED','MEMBERSHIP_CANCELLED','MISSED_CALL','CONVERSATION_MESSAGE_RECEIVED',
    'CONVERSATION_ESCALATED','TESTING_REGISTRATION_SUBMITTED','MEMBERSHIP_ANNIVERSARY','MANUAL') THEN RETURN c='{}'::jsonb; END IF;
  RETURN CASE k
    WHEN 'FORM_LEAD_RECEIVED' THEN hon.automation_keys(c,ARRAY['formId']) AND (c->'formId'='null'::jsonb OR hon.automation_uuid(c->'formId'))
    WHEN 'TAG_ADDED' THEN hon.automation_keys(c,ARRAY['tag']) AND hon.automation_tag_ok(c->'tag')
    WHEN 'CUSTOM_TOOL_RECORD' THEN hon.automation_keys(c,ARRAY['toolKey','change']) AND hon.automation_tool_key_ok(c->'toolKey')
      AND hon.automation_enum(c->'change',ARRAY['CREATED','UPDATED','ARCHIVED','RESTORED'])
    WHEN 'ABSENT_DAYS' THEN hon.automation_keys(c,ARRAY['days']) AND hon.automation_int(c->'days',3,365)
    WHEN 'MEMBERSHIP_ENDS_IN_DAYS' THEN hon.automation_keys(c,ARRAY['days']) AND hon.automation_int(c->'days',1,180)
    WHEN 'BIRTHDAY' THEN hon.automation_keys(c,ARRAY['daysBefore']) AND hon.automation_int(c->'daysBefore',0,30)
    WHEN 'CARD_EXPIRING' THEN hon.automation_keys(c,ARRAY['daysBefore']) AND hon.automation_int(c->'daysBefore',7,60)
    WHEN 'SCHEDULE' THEN hon.automation_keys(c,ARRAY['mode','date','weekdays','localTime','audience']) AND hon.automation_local_time(c->'localTime')
      AND CASE c->>'mode'
        WHEN 'ONCE' THEN jsonb_typeof(c->'mode')='string' AND hon.automation_date(c->'date') AND c->'weekdays'='null'::jsonb
        WHEN 'WEEKLY' THEN jsonb_typeof(c->'mode')='string' AND c->'date'='null'::jsonb AND hon.automation_list(c->'weekdays',1,7,'weekday')
        ELSE false END
      AND hon.automation_keys(c->'audience',ARRAY['groups','tags','rankIds'])
      AND hon.automation_list(c->'audience'->'groups',1,5,'enum',ARRAY['ACTIVE_STUDENTS','ALL_CONTACTS','PROSPECTS','TRIAL','FORMER_STUDENTS'])
      AND hon.automation_list(c->'audience'->'tags',0,10,'tag') AND hon.automation_list(c->'audience'->'rankIds',0,20,'uuid')
    ELSE false END;
END $$;

CREATE OR REPLACE FUNCTION hon.automation_unavailable(d jsonb) RETURNS text
LANGUAGE plpgsql IMMUTABLE SET search_path=pg_catalog,hon AS $$
DECLARE s jsonb; c jsonb; t text; m text;
BEGIN
  IF NOT (d->'trigger'->>'kind' = ANY (ARRAY['LEAD_CREATED','FORM_LEAD_RECEIVED','META_LEAD_RECEIVED','TRIAL_BOOKED','TRIAL_CANCELLED','TRIAL_ATTENDED',
      'TRIAL_NO_SHOW','CLASS_BOOKING_CREATED','MEMBERSHIP_ACTIVATED','MEMBERSHIP_CANCELLED','TESTING_REGISTRATION_SUBMITTED','TAG_ADDED',
      'ABSENT_DAYS','BIRTHDAY','MEMBERSHIP_ENDS_IN_DAYS','CARD_EXPIRING'])) THEN
    RETURN 'trigger '||(d->'trigger'->>'kind'); END IF;
  IF d->'exitWhen' ? 'REPLIED' THEN RETURN 'exit REPLIED'; END IF;
  FOR c IN SELECT x FROM jsonb_array_elements(d->'entry'->'conditions') x UNION ALL
    SELECT y->'condition' FROM jsonb_array_elements(d->'steps') y WHERE y->>'type'='IF' LOOP
    IF c->>'kind' IN ('REPLIED','IN_PROGRAM','CUSTOM_FIELD_EQUALS') THEN RETURN 'condition '||(c->>'kind'); END IF;
  END LOOP;
  FOR s IN SELECT x FROM jsonb_array_elements(d->'steps') x LOOP
    IF s->>'type' IN ('ASSIGN_LEAD','REQUEST_APPROVAL') THEN RETURN 'step '||(s->>'type'); END IF;
    IF s->>'type'='WAIT_FOR' AND s->>'event'='REPLIED' THEN RETURN 'wait for REPLIED'; END IF;
    IF s->>'type' IN ('CREATE_TASK','NOTIFY_STAFF') AND coalesce(s->>'assignTo',s->>'to')='LEAD_ASSIGNEE' THEN RETURN 'staff target LEAD_ASSIGNEE'; END IF;
    FOREACH t IN ARRAY ARRAY[s->'content'->>'text',s->'content'->>'subject',s->'content'->>'fallbackText',s->'content'->>'fallbackSubject',s->>'title',s->>'details',s->>'text'] LOOP
      IF t IS NOT NULL THEN
        m:=substring(t from '\{\{(program_name|trial_time|booking_link|staff_name)\}\}');
        IF m IS NOT NULL THEN RETURN 'merge field '||m; END IF;
      END IF;
    END LOOP;
  END LOOP;
  RETURN NULL;
END $$;

CREATE OR REPLACE FUNCTION hon.automation_date_candidates(w hon.automation_workflows,d jsonb,p_today date,p_zone text)
RETURNS TABLE(person_id uuid,trigger_key text)
LANGUAGE plpgsql STABLE SET search_path=pg_catalog,hon AS $$
DECLARE n integer;
BEGIN
  CASE d->'trigger'->>'kind'
    WHEN 'ABSENT_DAYS' THEN
      n:=(d->'trigger'->'config'->>'days')::integer;
      RETURN QUERY
      SELECT x.p,x.k FROM (SELECT m.participant_person_id p,'abs:'||coalesce(la.id,m.id)::text k FROM (
          SELECT DISTINCT ON (x.participant_person_id) x.* FROM hon.memberships x
          WHERE x.organization_id=w.organization_id AND x.school_id=w.school_id AND x.state='ACTIVE'
          ORDER BY x.participant_person_id,x.term_started_at NULLS LAST,x.id) m
        JOIN hon.student_profiles sp ON sp.person_id=m.participant_person_id AND sp.organization_id=m.organization_id AND sp.school_id=m.school_id
          AND sp.status='ACTIVE'
        LEFT JOIN LATERAL (SELECT a.id,a.recorded_at FROM hon.attendance_records a WHERE a.organization_id=sp.organization_id AND a.school_id=sp.school_id
          AND a.student_profile_id=sp.id AND a.status IN ('PRESENT','LATE','MAKEUP') ORDER BY a.recorded_at DESC,a.id DESC LIMIT 1) la ON true
      WHERE coalesce(la.recorded_at,m.term_started_at,m.created_at)<=clock_timestamp()-make_interval(days=>n)) x
      WHERE hon.automation_date_subject_open(w.id,x.p,x.k) ORDER BY x.p LIMIT 1000;
    WHEN 'BIRTHDAY' THEN
      n:=(d->'trigger'->'config'->>'daysBefore')::integer;
      RETURN QUERY
      SELECT x.p,x.k FROM (SELECT sp.person_id p,'bday:'||md5(sp.person_id::text||':'||extract(year FROM b.next_on)::integer::text)::uuid::text k
      FROM hon.student_profiles sp CROSS JOIN LATERAL (SELECT hon.automation_next_birthday(sp.birth_date,p_today) next_on) b
      WHERE sp.organization_id=w.organization_id AND sp.school_id=w.school_id AND sp.status='ACTIVE' AND sp.birth_date IS NOT NULL
        AND b.next_on<=p_today+n) x
      WHERE hon.automation_date_subject_open(w.id,x.p,x.k) ORDER BY x.p LIMIT 1000;
    WHEN 'MEMBERSHIP_ENDS_IN_DAYS' THEN
      n:=(d->'trigger'->'config'->>'days')::integer;
      RETURN QUERY
      SELECT x.p,x.k FROM (SELECT m.participant_person_id p,'mend:'||md5(m.id::text||':'||extract(epoch FROM m.term_ends_at)::text)::uuid::text k,
          m.term_ends_at e,m.id i
      FROM hon.memberships m
      WHERE m.organization_id=w.organization_id AND m.school_id=w.school_id AND m.state='ACTIVE'
        AND m.term_ends_at>clock_timestamp() AND (m.term_ends_at AT TIME ZONE p_zone)::date<=p_today+n) x
      WHERE hon.automation_date_subject_open(w.id,x.p,x.k) ORDER BY x.p,x.e,x.i LIMIT 1000;
    WHEN 'CARD_EXPIRING' THEN
      -- A payer's ACTIVE saved card whose last valid day (end of its expiry month) is within the window, or passed in the last
      -- 30 days, while the payer has no other ACTIVE method still good after the window. The contact is the billing account's
      -- responsible person; one run per card and expiry.
      n:=(d->'trigger'->'config'->>'daysBefore')::integer;
      RETURN QUERY
      SELECT x.p,x.k FROM (SELECT ba.responsible_person_id p,'cexp:'||md5(pm.id::text||':'||pm.exp_year::text||'-'||pm.exp_month::text)::uuid::text k,
          e.last_day l,pm.id i
      FROM hon.school_pay_methods pm
        JOIN hon.billing_accounts ba ON ba.id=pm.billing_account_id AND ba.organization_id=pm.organization_id AND ba.school_id=pm.school_id
        CROSS JOIN LATERAL (SELECT (make_date(pm.exp_year,pm.exp_month,1)+interval '1 month'-interval '1 day')::date last_day) e
      WHERE pm.organization_id=w.organization_id AND pm.school_id=w.school_id AND pm.status='ACTIVE' AND pm.kind='CARD'
        AND e.last_day<=p_today+n AND e.last_day>=p_today-30
        AND NOT EXISTS(SELECT 1 FROM hon.school_pay_methods o WHERE o.billing_account_id=pm.billing_account_id AND o.organization_id=pm.organization_id
          AND o.school_id=pm.school_id AND o.status='ACTIVE' AND o.id<>pm.id
          AND (o.kind<>'CARD' OR (make_date(o.exp_year,o.exp_month,1)+interval '1 month'-interval '1 day')::date>p_today+n))) x
      WHERE hon.automation_date_subject_open(w.id,x.p,x.k) ORDER BY x.p,x.l,x.i LIMIT 1000;
    ELSE RAISE EXCEPTION 'AUTOMATION_TRIGGER_UNAVAILABLE' USING ERRCODE='22023';
  END CASE;
END $$;

CREATE OR REPLACE FUNCTION hon.scan_automation_schedules(p_limit integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE c record; w hon.automation_workflows%ROWTYPE; d jsonb; k record; started integer; scanned integer:=0; total integer:=0; failed integer:=0; paused integer:=0;
BEGIN
  IF p_limit IS NULL OR p_limit NOT BETWEEN 1 AND 500 THEN RAISE EXCEPTION 'AUTOMATION_INVALID' USING ERRCODE='22023'; END IF;
  FOR c IN SELECT aw.id,s.timezone zone,(clock_timestamp() AT TIME ZONE s.timezone)::date today FROM hon.automation_workflows aw
      JOIN hon.automation_workflow_versions v ON v.workflow_id=aw.id AND v.version=aw.active_version
      JOIN hon.schools s ON s.id=aw.school_id AND s.organization_id=aw.organization_id
    WHERE aw.status='ACTIVE' AND v.definition->'trigger'->>'kind' IN ('ABSENT_DAYS','BIRTHDAY','MEMBERSHIP_ENDS_IN_DAYS','CARD_EXPIRING')
      AND s.timezone IN (SELECT name FROM pg_timezone_names)
      AND (clock_timestamp() AT TIME ZONE s.timezone)::time>=time '09:00'
      AND NOT EXISTS(SELECT 1 FROM hon.automation_schedule_scans r WHERE r.workflow_id=aw.id AND r.local_date=(clock_timestamp() AT TIME ZONE s.timezone)::date)
    ORDER BY aw.activated_at,aw.id LIMIT p_limit LOOP
    -- Staff commands lock the workflow first; a workflow someone is changing is left for the next scan.
    SELECT * INTO w FROM hon.automation_workflows x WHERE x.id=c.id FOR UPDATE SKIP LOCKED;
    CONTINUE WHEN w.id IS NULL OR w.status<>'ACTIVE';
    CONTINUE WHEN EXISTS(SELECT 1 FROM hon.automation_schedule_scans r WHERE r.workflow_id=w.id AND r.local_date=c.today);
    -- No run starts for a workflow whose activator no longer may run it; it is paused instead.
    IF NOT hon.automation_activator_ok(w.activated_by_principal_id,w.organization_id,w.school_id) THEN
      PERFORM hon.automation_engine_pause(w.id,'AUTHORITY_LOST'); paused:=paused+1; CONTINUE; END IF;
    SELECT v.definition INTO d FROM hon.automation_workflow_versions v WHERE v.workflow_id=w.id AND v.version=w.active_version;
    scanned:=scanned+1; started:=0;
    -- Each workflow in its own subtransaction: a scan that fails is receipted by name and keeps none of its runs.
    BEGIN
      FOR k IN SELECT * FROM hon.automation_date_candidates(w,d,c.today,c.zone) LOOP
        IF hon.automation_start_run(w,k.person_id,k.trigger_key,NULL,NULL,0,clock_timestamp()) IS NOT NULL THEN started:=started+1; END IF;
      END LOOP;
      INSERT INTO hon.automation_schedule_scans(workflow_id,local_date,organization_id,school_id,trigger_kind,runs_started)
        VALUES(w.id,c.today,w.organization_id,w.school_id,d->'trigger'->>'kind',started);
      total:=total+started;
    EXCEPTION WHEN serialization_failure OR deadlock_detected OR lock_not_available OR query_canceled THEN RAISE;
      WHEN OTHERS THEN
        INSERT INTO hon.automation_schedule_scans(workflow_id,local_date,organization_id,school_id,trigger_kind,runs_started,failure_code)
          VALUES(w.id,c.today,w.organization_id,w.school_id,d->'trigger'->>'kind',0,'SCAN_ERROR');
        failed:=failed+1;
    END;
    w:=NULL;
  END LOOP;
  RETURN jsonb_build_object('scanned',scanned,'runsStarted',total,'failed',failed,'paused',paused);
END $$;

COMMIT;
