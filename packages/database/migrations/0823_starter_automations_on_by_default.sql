BEGIN;

-- 0823 starter automations on by default for new schools. Owner (David), 2026-12-23: "Ok build recommendations" (DojoChamp
-- comparison item 5: the nurture and no-show starters turned on by default for new schools).
-- - Every school created from now on is queued once (hon.automation_starter_schools, PENDING). Schools that exist today are
--   never queued, so nothing changes for them.
-- - The automation worker (hon_automation_worker, 014) calls hon.start_school_starter_automations(limit). For a queued school
--   it looks for the school's owner (an OWNER role grant live at the school) who passes the same activator test the engine
--   re-proves before every run and step (hon.automation_activator_ok: active human staff, automation.workflow.activate and
--   communication.message.queue, active school and organization, active COMPLETE entitlement, not HQ). Until there is one the
--   school stays queued (the owner may join, or the trial may start, later); after 30 days unstarted it EXPIRES.
-- - Then it adds, already on, in the owner's name: "Trial no-show follow-up" (TRIAL_NO_SHOW) and "New lead nurture"
--   (LEAD_CREATED), the same definitions as the Automations page starters (apps/web automations/model.ts TEMPLATES). A
--   trigger the school already has an automation for (not archived) is skipped, and the 100-automation limit holds.
--   Versions are recorded as HON_ASSIST; one audit row per workflow (source AUTOMATION). The school can pause, edit or archive
--   them like any other automation. The engine sends nothing a normal automation could not: consent, quiet hours, the
--   school's own senders and the activator re-check all still apply.

CREATE TABLE hon.automation_starter_schools (
  school_id uuid PRIMARY KEY,
  organization_id uuid NOT NULL,
  status text NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING','STARTED','EXPIRED')),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  settled_at timestamptz,
  checked_at timestamptz, -- last time a run found no owner yet; the least recently checked go first, so none starve
  started_by_principal_id uuid REFERENCES hon.principals(id),
  started_workflows integer NOT NULL DEFAULT 0 CHECK (started_workflows BETWEEN 0 AND 2),
  FOREIGN KEY (school_id,organization_id) REFERENCES hon.schools(id,organization_id) ON DELETE CASCADE,
  CHECK ((status='PENDING')=(settled_at IS NULL)),
  CHECK ((status='STARTED')=(started_by_principal_id IS NOT NULL))
);
CREATE INDEX automation_starter_schools_pending ON hon.automation_starter_schools(checked_at NULLS FIRST,created_at) WHERE status='PENDING';
ALTER TABLE hon.automation_starter_schools ENABLE ROW LEVEL SECURITY; ALTER TABLE hon.automation_starter_schools FORCE ROW LEVEL SECURITY;
CREATE FUNCTION hon.guard_automation_starter_school() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,hon AS $$
BEGIN
  IF TG_OP='TRUNCATE' OR (TG_OP='UPDATE' AND (OLD.status<>'PENDING'
    OR (NEW.school_id,NEW.organization_id,NEW.created_at) IS DISTINCT FROM (OLD.school_id,OLD.organization_id,OLD.created_at))) THEN
    RAISE EXCEPTION 'AUTOMATION_STARTER_IMMUTABLE' USING ERRCODE='42501'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER guarded BEFORE UPDATE ON hon.automation_starter_schools FOR EACH ROW EXECUTE FUNCTION hon.guard_automation_starter_school();
CREATE TRIGGER no_truncate BEFORE TRUNCATE ON hon.automation_starter_schools FOR EACH STATEMENT EXECUTE FUNCTION hon.guard_automation_starter_school();

-- A new school is queued once.
CREATE FUNCTION hon.queue_school_starter_automations() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
BEGIN
  INSERT INTO hon.automation_starter_schools(school_id,organization_id) VALUES(NEW.id,NEW.organization_id) ON CONFLICT DO NOTHING;
  RETURN NULL;
END $$;
CREATE TRIGGER starter_automations AFTER INSERT ON hon.schools FOR EACH ROW EXECUTE FUNCTION hon.queue_school_starter_automations();

-- The two starters, exactly as the Automations page builds them (TEMPLATES.NO_SHOW and TEMPLATES.LEAD_NURTURE).
CREATE FUNCTION hon.starter_automation(p_kind text,OUT name text,OUT definition jsonb) LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,hon AS $$
  SELECT x.name,x.definition FROM (VALUES
    ('TRIAL_NO_SHOW','Trial no-show follow-up','{"schemaVersion":1,"trigger":{"kind":"TRIAL_NO_SHOW","config":{}},"entry":{"reentry":"EVERY_TIME","reentryDays":null,"conditions":[{"kind":"LEAD_IS_OPEN","negate":false}]},"exitWhen":["TRIAL_BOOKED","ENROLLED","LEAD_CLOSED"],"steps":[{"id":"wait_1","type":"WAIT","minutes":120,"localTime":null,"next":"send_1"},{"id":"send_1","type":"SEND_SMS","content":{"mode":"FIXED","text":"Hi {{first_name}}, we missed you at your trial class today at {{school_name}}. Want to pick a new time? Just reply here."},"next":"wait_2"},{"id":"wait_2","type":"WAIT","minutes":1440,"localTime":null,"next":"send_2"},{"id":"send_2","type":"SEND_EMAIL","content":{"mode":"FIXED","subject":"Let us find you a new trial time","text":"Hi {{first_name}},\n\nWe saved a spot for you and would love to see you on the mat. Reply to this email and we will find a time that works.\n\n{{school_name}}"},"next":"wait_3"},{"id":"wait_3","type":"WAIT","minutes":2880,"localTime":null,"next":"send_3"},{"id":"send_3","type":"CREATE_TASK","title":"Call {{first_name}} about a new trial time","details":"","dueInHours":24,"assignTo":"SCHOOL_OWNERS","next":null}]}'::jsonb),
    ('LEAD_CREATED','New lead nurture','{"schemaVersion":1,"trigger":{"kind":"LEAD_CREATED","config":{}},"entry":{"reentry":"ONCE_EVER","reentryDays":null,"conditions":[{"kind":"LEAD_IS_OPEN","negate":false}]},"exitWhen":["TRIAL_BOOKED","ENROLLED","LEAD_CLOSED"],"steps":[{"id":"send_1","type":"SEND_SMS","content":{"mode":"FIXED","text":"Hi {{first_name}}, thanks for your interest in {{school_name}}! When would you like to try a free class? Reply here and we will set it up."},"next":"wait_2"},{"id":"wait_2","type":"WAIT","minutes":1440,"localTime":null,"next":"send_2"},{"id":"send_2","type":"SEND_EMAIL","content":{"mode":"FIXED","subject":"Your first class at {{school_name}}","text":"Hi {{first_name}},\n\nHere is what your first class at {{school_name}} looks like: a warm welcome, a short warm-up, and a class built for beginners. Reply and we will book your free trial.\n\n{{school_name}}"},"next":"wait_3"},{"id":"wait_3","type":"WAIT","minutes":2880,"localTime":null,"next":"send_3"},{"id":"send_3","type":"SEND_SMS","content":{"mode":"FIXED","text":"Hi {{first_name}}, just checking in. Do you have any questions about classes at {{school_name}}?"},"next":"wait_4"},{"id":"wait_4","type":"WAIT","minutes":5760,"localTime":null,"next":"send_4"},{"id":"send_4","type":"SEND_EMAIL","content":{"mode":"FIXED","subject":"Still thinking about classes?","text":"Hi {{first_name}},\n\nWe would still love to meet you. Reply with a day that works and we will hold a spot in a beginner class.\n\n{{school_name}}"},"next":null}]}'::jsonb)) x(kind,name,definition)
  WHERE x.kind=p_kind
$$;

CREATE FUNCTION hon.start_school_starter_automations(p_limit integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE q hon.automation_starter_schools%ROWTYPE; v_owner uuid; k text; n integer; at timestamptz; req uuid; v_name text; d jsonb;
  w hon.automation_workflows%ROWTYPE; checked integer:=0; started integer:=0; added integer:=0; expired integer:=0;
BEGIN
  IF p_limit IS NULL OR p_limit<1 OR p_limit>500 THEN RAISE EXCEPTION 'VALIDATION_FAILED' USING ERRCODE='22023'; END IF;
  FOR q IN SELECT * FROM hon.automation_starter_schools x WHERE x.status='PENDING' ORDER BY x.checked_at NULLS FIRST,x.created_at,x.school_id LIMIT p_limit FOR UPDATE SKIP LOCKED LOOP
    checked:=checked+1; at:=clock_timestamp();
    IF q.created_at<at-interval '30 days' THEN
      UPDATE hon.automation_starter_schools SET status='EXPIRED',settled_at=at WHERE school_id=q.school_id;
      expired:=expired+1; CONTINUE;
    END IF;
    SELECT g.principal_id INTO v_owner FROM hon.principal_role_grants g JOIN hon.roles r ON r.id=g.role_id AND r.organization_id=g.organization_id
      WHERE g.organization_id=q.organization_id AND g.school_id=q.school_id AND r.code='OWNER' AND r.is_system_role AND g.revoked_at IS NULL
        AND g.effective_from<=at AND (g.effective_until IS NULL OR g.effective_until>at)
        AND hon.automation_activator_ok(g.principal_id,q.organization_id,q.school_id)
      ORDER BY g.effective_from,g.principal_id LIMIT 1;
    IF v_owner IS NULL THEN
      UPDATE hon.automation_starter_schools SET checked_at=at WHERE school_id=q.school_id; CONTINUE;
    END IF;
    PERFORM pg_advisory_xact_lock(hashtextextended('automation-workflows:'||q.school_id::text,0));
    n:=0; req:=gen_random_uuid();
    FOREACH k IN ARRAY ARRAY['TRIAL_NO_SHOW','LEAD_CREATED'] LOOP
      -- A school that already has its own automation for this trigger keeps it; no starter is added beside it.
      CONTINUE WHEN EXISTS(SELECT 1 FROM hon.automation_workflows x WHERE x.organization_id=q.organization_id AND x.school_id=q.school_id
        AND x.trigger_kind=k AND x.status<>'ARCHIVED');
      CONTINUE WHEN (SELECT count(*) FROM hon.automation_workflows x WHERE x.organization_id=q.organization_id AND x.school_id=q.school_id AND x.status<>'ARCHIVED')>=100;
      SELECT s.name,s.definition INTO v_name,d FROM hon.starter_automation(k) s;
      IF hon.validate_automation_definition(d) IS DISTINCT FROM k OR hon.automation_unavailable(d) IS NOT NULL THEN
        RAISE EXCEPTION 'AUTOMATION_STARTER_INVALID' USING ERRCODE='XX000'; END IF;
      INSERT INTO hon.automation_workflows(organization_id,school_id,name,status,trigger_kind,latest_version,active_version,activated_by_principal_id,
          activated_at,created_by_principal_id,created_at,updated_at)
        VALUES(q.organization_id,q.school_id,v_name,'ACTIVE',k,1,1,v_owner,at,v_owner,at,at) RETURNING * INTO w;
      INSERT INTO hon.automation_workflow_versions(workflow_id,organization_id,school_id,version,name,definition,source,author_principal_id,request_id,recorded_at)
        VALUES(w.id,q.organization_id,q.school_id,1,v_name,d,'HON_ASSIST',v_owner,req,at);
      INSERT INTO hon.audit_events(organization_id,school_id,actor_principal_id,source,action_code,entity_type,entity_id,next_state,result,request_id,correlation_id)
        VALUES(q.organization_id,q.school_id,v_owner,'AUTOMATION','automation.workflow.started_by_default','AUTOMATION_WORKFLOW',w.id,
          jsonb_build_object('version',1,'triggerKind',k,'status','ACTIVE'),'SUCCEEDED',req,req);
      n:=n+1;
    END LOOP;
    UPDATE hon.automation_starter_schools SET status='STARTED',settled_at=at,started_by_principal_id=v_owner,started_workflows=n WHERE school_id=q.school_id;
    started:=started+1; added:=added+n;
  END LOOP;
  RETURN jsonb_build_object('checked',checked,'started',started,'workflows',added,'expired',expired);
END $$;
COMMENT ON FUNCTION hon.start_school_starter_automations(integer) IS
'Automation worker only (0823): turns on the no-show and new-lead starters, in the owner''s name, at schools created since 0823 once an owner passes the activator test; expires after 30 days.';

DO $$ DECLARE r text; f text; BEGIN
  REVOKE ALL ON TABLE hon.automation_starter_schools FROM PUBLIC;
  FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker','hon_communication_worker','hon_automation_worker') LOOP
    EXECUTE format('REVOKE ALL ON TABLE hon.automation_starter_schools FROM %I',r); END LOOP;
  FOREACH f IN ARRAY ARRAY['hon.guard_automation_starter_school()','hon.queue_school_starter_automations()','hon.starter_automation(text)',
    'hon.start_school_starter_automations(integer)'] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC',f);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker','hon_communication_worker','hon_automation_worker') LOOP
      EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I',f,r); END LOOP;
  END LOOP;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='hon_automation_worker') THEN
    GRANT EXECUTE ON FUNCTION hon.start_school_starter_automations(integer) TO hon_automation_worker;
  END IF;
END $$;

COMMIT;
