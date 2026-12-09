BEGIN;

-- 0769 (coordinator 2026-12-08): contact-task assignee + task email, task tools for outside AI assistants, and the
-- pre-switch-on hardening the independent review asked for on #806 (0768). Doc: docs/architecture/OUTSIDE_AI_ASSISTANTS.md
-- ("0769 spec").
-- 1. contact_tasks gains an assignee (a staff member of that school who can read people). Staff assign with the new
--    hon.assign_school_contact_task (0730 rules: people.read + people.update, paid access live, exact school, idempotent,
--    versioned, audited); the 0730 add/edit command keeps its exact input. The contact card read shows the assignee and,
--    for editors, who can be assigned.
-- 2. Assigning a task to someone other than the person assigning it queues one task email (contact_task_emails) to the
--    assignee's own sign-in address. Only the communication worker (013) claims and records it, like the 0756 briefing
--    sender; the API sends nothing unless HON_CONTACT_TASK_EMAIL_APPROVED=true.
-- 3. Assistant tools list_staff (read) and create_task / update_task / assign_task (only when the owner allowed task
--    changes), made as the connection's owner while they are still OWNER at the location; list_tasks shows the assignee.
-- 4. Hardening: unused DCR clients are removed after 24 hours; the database keeps its own allowed return-address hosts
--    (the caller can only narrow them); a refresh token rotated in the last 30 seconds answers invalid_grant without
--    disconnecting.
-- Nothing is charged; no AI is called; no family is messaged.
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname=current_user AND (rolsuper OR rolbypassrls)
    AND rolname NOT IN ('hon_runtime','anon','authenticated','service_role')) THEN RAISE EXCEPTION 'Trusted migration owner required'; END IF;
  IF to_regprocedure('hon.assistant_tool_call(text,text,text,jsonb)') IS NULL OR to_regprocedure('hon.change_school_contact_task(text,jsonb,uuid)') IS NULL
    OR to_regprocedure('hon.school_briefing_address(uuid)') IS NULL THEN
    RAISE EXCEPTION '0769 requires 0730, 0756 and 0768'; END IF;
END $$;

-- ---------- 1. assignee ----------

ALTER TABLE hon.contact_tasks
  ADD COLUMN assigned_to_principal_id uuid REFERENCES hon.principals(id) ON DELETE RESTRICT,
  ADD COLUMN assigned_by_principal_id uuid REFERENCES hon.principals(id) ON DELETE RESTRICT,
  ADD COLUMN assigned_at timestamptz,
  ADD CONSTRAINT contact_tasks_assignee_complete CHECK ((assigned_to_principal_id IS NULL)=(assigned_by_principal_id IS NULL)
    AND (assigned_to_principal_id IS NULL)=(assigned_at IS NULL));
CREATE INDEX contact_tasks_assignee ON hon.contact_tasks(organization_id,school_id,assigned_to_principal_id) WHERE status='OPEN';

-- A staff member who may hold a task at this school: an eligible staff human (0077) with a live people.read grant there.
CREATE FUNCTION hon.contact_task_assignee_ok(p_principal uuid,p_org uuid,p_school uuid) RETURNS boolean
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
  SELECT p_principal IS NOT NULL AND hon.staff_member_eligible(p_principal,p_org,p_school)
    AND EXISTS(SELECT 1 FROM hon.principal_role_grants g
      JOIN hon.role_permissions rp ON rp.role_id=g.role_id AND rp.organization_id=g.organization_id AND rp.permission_code='people.read'
      WHERE g.principal_id=p_principal AND g.organization_id=p_org AND g.school_id=p_school AND g.revoked_at IS NULL
        AND g.effective_from<=clock_timestamp() AND (g.effective_until IS NULL OR g.effective_until>clock_timestamp()))
$$;

-- Who can be assigned at this school, by name (at most 200; staff display names only).
CREATE FUNCTION hon.contact_task_assignees_json(p_org uuid,p_school uuid) RETURNS jsonb
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
  SELECT coalesce(jsonb_agg(jsonb_build_object('assigneeId',z.id,'name',z.name) ORDER BY lower(z.name),z.id),'[]'::jsonb)
  FROM (SELECT p.id, btrim(p.display_name) AS name FROM hon.principals p
    WHERE EXISTS(SELECT 1 FROM hon.principal_role_grants g WHERE g.principal_id=p.id AND g.organization_id=p_org AND g.school_id=p_school
        AND g.revoked_at IS NULL AND g.effective_from<=clock_timestamp() AND (g.effective_until IS NULL OR g.effective_until>clock_timestamp()))
      AND length(btrim(p.display_name))>0 AND hon.contact_task_assignee_ok(p.id,p_org,p_school)
    ORDER BY lower(btrim(p.display_name)),p.id LIMIT 200) z
$$;

-- The 0730 read shape plus each task's assignee and, for editors, who can be assigned.
CREATE OR REPLACE FUNCTION hon.contact_work_json(p_org uuid,p_school uuid,p_person uuid,p_actor uuid,p_can_edit boolean) RETURNS jsonb
LANGUAGE sql STABLE SET search_path=pg_catalog,hon AS $$
  SELECT jsonb_build_object('personId',p_person,'canEdit',p_can_edit,
    'notes',coalesce((SELECT jsonb_agg(jsonb_build_object('noteId',n.id,'version',n.version,'body',n.body,'pinned',n.pinned,
        'authorName',btrim(a.display_name),'mine',n.author_principal_id=p_actor,
        'createdAt',to_char(n.created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')) ORDER BY n.pinned DESC,n.created_at DESC,n.id)
      FROM (SELECT * FROM hon.contact_notes x WHERE x.organization_id=p_org AND x.school_id=p_school AND x.person_id=p_person AND x.removed_at IS NULL
        ORDER BY x.pinned DESC,x.created_at DESC,x.id LIMIT 100) n JOIN hon.principals a ON a.id=n.author_principal_id),'[]'::jsonb),
    'tasks',coalesce((SELECT jsonb_agg(jsonb_build_object('taskId',t.id,'version',t.version,'title',t.title,'priority',t.priority,'status',t.status,
        'dueAt',CASE WHEN t.due_at IS NULL THEN NULL ELSE to_char(t.due_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') END,
        'createdByName',btrim(c.display_name),'createdAt',to_char(t.created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
        'closedAt',CASE WHEN t.closed_at IS NULL THEN NULL ELSE to_char(t.closed_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') END,
        'assigneeId',t.assigned_to_principal_id,'assigneeName',CASE WHEN t.assigned_to_principal_id IS NULL THEN NULL ELSE btrim(w.display_name) END)
        ORDER BY t.status='OPEN' DESC,t.due_at NULLS LAST,t.closed_at DESC NULLS LAST,t.created_at DESC,t.id)
      FROM (SELECT * FROM hon.contact_tasks x WHERE x.organization_id=p_org AND x.school_id=p_school AND x.person_id=p_person
        ORDER BY x.status='OPEN' DESC,x.due_at NULLS LAST,x.closed_at DESC NULLS LAST,x.created_at DESC,x.id LIMIT 100) t
      JOIN hon.principals c ON c.id=t.created_by_principal_id LEFT JOIN hon.principals w ON w.id=t.assigned_to_principal_id),'[]'::jsonb),
    'assignees',CASE WHEN p_can_edit THEN hon.contact_task_assignees_json(p_org,p_school) ELSE '[]'::jsonb END)
$$;

-- ---------- 2. task email queue ----------

CREATE TABLE hon.contact_task_emails (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL,
  school_id uuid NOT NULL,
  task_id uuid NOT NULL REFERENCES hon.contact_tasks(id) ON DELETE CASCADE,
  assignee_principal_id uuid NOT NULL REFERENCES hon.principals(id) ON DELETE RESTRICT,
  assigned_by_principal_id uuid NOT NULL REFERENCES hon.principals(id) ON DELETE RESTRICT,
  assistant_label text CHECK (assistant_label IS NULL OR (length(assistant_label)>=1 AND length(assistant_label)<=100 AND assistant_label !~ '[[:cntrl:]<>]')),
  status text NOT NULL CHECK (status IN ('QUEUED','SENDING','SENT','FAILED','UNKNOWN','SKIPPED')),
  skip_reason text CHECK (skip_reason IN ('NOT_OPEN','REASSIGNED','NO_ACCESS','NO_EMAIL','LATE')),
  attempt_count integer NOT NULL DEFAULT 0 CHECK (attempt_count>=0 AND attempt_count<=3),
  next_attempt_at timestamptz NOT NULL DEFAULT now(),
  lease_token uuid, lease_expires_at timestamptz,
  provider_message_id text CHECK (provider_message_id IS NULL OR (length(provider_message_id)>=1 AND length(provider_message_id)<=200)),
  created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (school_id, organization_id) REFERENCES hon.schools(id, organization_id),
  CHECK ((status='SKIPPED')=(skip_reason IS NOT NULL)),
  CHECK ((status='SENDING')=(lease_token IS NOT NULL AND lease_expires_at IS NOT NULL)),
  CHECK ((status='SENT')=(provider_message_id IS NOT NULL))
);
CREATE INDEX contact_task_emails_due ON hon.contact_task_emails(next_attempt_at,id) WHERE status='QUEUED';
CREATE INDEX contact_task_emails_task ON hon.contact_task_emails(task_id);
ALTER TABLE hon.contact_task_emails ENABLE ROW LEVEL SECURITY; ALTER TABLE hon.contact_task_emails FORCE ROW LEVEL SECURITY;
-- No policies and no runtime or worker table privilege: the definer functions below are the only way in. A row goes only
-- with its task (0459 sample data removal); otherwise identity never changes and settled rows never change.
CREATE FUNCTION hon.guard_contact_task_email() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,hon AS $$
BEGIN
  IF TG_OP='TRUNCATE' THEN RAISE EXCEPTION 'CONTACT_TASK_EMAIL_IMMUTABLE' USING ERRCODE='42501'; END IF;
  IF (NEW.id,NEW.organization_id,NEW.school_id,NEW.task_id,NEW.assignee_principal_id,NEW.assigned_by_principal_id,NEW.assistant_label,NEW.created_at)
       IS DISTINCT FROM (OLD.id,OLD.organization_id,OLD.school_id,OLD.task_id,OLD.assignee_principal_id,OLD.assigned_by_principal_id,OLD.assistant_label,OLD.created_at)
     OR OLD.status IN ('SENT','FAILED','UNKNOWN','SKIPPED')
     OR NOT ((OLD.status='QUEUED' AND NEW.status IN ('SENDING','SKIPPED')) OR (OLD.status='SENDING' AND NEW.status IN ('QUEUED','SENT','FAILED','UNKNOWN')))
     OR NEW.attempt_count<OLD.attempt_count THEN
    RAISE EXCEPTION 'CONTACT_TASK_EMAIL_IMMUTABLE' USING ERRCODE='42501'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER guarded BEFORE UPDATE ON hon.contact_task_emails FOR EACH ROW EXECUTE FUNCTION hon.guard_contact_task_email();
CREATE TRIGGER no_truncate BEFORE TRUNCATE ON hon.contact_task_emails FOR EACH STATEMENT EXECUTE FUNCTION hon.guard_contact_task_email();

-- Queue the email for a fresh assignment, unless the assignee is the one assigning (nobody emails themselves).
CREATE FUNCTION hon.contact_task_email_queue(p_task uuid,p_actor uuid,p_assistant_label text) RETURNS void
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
  INSERT INTO hon.contact_task_emails(organization_id,school_id,task_id,assignee_principal_id,assigned_by_principal_id,assistant_label,status)
  SELECT t.organization_id,t.school_id,t.id,t.assigned_to_principal_id,p_actor,p_assistant_label,'QUEUED' FROM hon.contact_tasks t
  WHERE t.id=p_task AND t.assigned_to_principal_id IS NOT NULL AND t.assigned_to_principal_id<>p_actor
$$;

-- The one place an assignee changes (staff command and assistant tool): locks, checks and writes; the caller audits.
-- Raises PERSON_UNCHANGED (not OPEN, or the same assignee), CONTACT_TASK_ASSIGNEE_INVALID, CONTACT_TASK_UNAVAILABLE,
-- PERSON_VERSION_CONFLICT.
CREATE FUNCTION hon.contact_task_set_assignee(p_org uuid,p_school uuid,p_person uuid,p_task uuid,p_version integer,p_assignee uuid,p_actor uuid,
  p_assistant_label text,OUT before jsonb,OUT cur hon.contact_tasks) RETURNS record
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
BEGIN
  SELECT * INTO cur FROM hon.contact_tasks WHERE id=p_task AND organization_id=p_org AND school_id=p_school
    AND (p_person IS NULL OR person_id=p_person) FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'CONTACT_TASK_UNAVAILABLE' USING ERRCODE='P0002'; END IF;
  IF cur.version<>p_version THEN RAISE EXCEPTION 'PERSON_VERSION_CONFLICT' USING ERRCODE='40001'; END IF;
  IF cur.status<>'OPEN' OR cur.assigned_to_principal_id IS NOT DISTINCT FROM p_assignee THEN RAISE EXCEPTION 'PERSON_UNCHANGED' USING ERRCODE='22023'; END IF;
  IF p_assignee IS NOT NULL AND NOT hon.contact_task_assignee_ok(p_assignee,p_org,p_school) THEN
    RAISE EXCEPTION 'CONTACT_TASK_ASSIGNEE_INVALID' USING ERRCODE='22023'; END IF;
  before:=jsonb_build_object('assigneeId',cur.assigned_to_principal_id,'version',cur.version);
  UPDATE hon.contact_tasks SET assigned_to_principal_id=p_assignee,
    assigned_by_principal_id=CASE WHEN p_assignee IS NULL THEN NULL ELSE p_actor END,
    assigned_at=CASE WHEN p_assignee IS NULL THEN NULL ELSE clock_timestamp() END,
    version=version+1, updated_at=clock_timestamp() WHERE id=cur.id RETURNING * INTO cur;
  PERFORM hon.contact_task_email_queue(cur.id,p_actor,p_assistant_label);
END $$;

-- Staff: exactly schoolId, personId, taskId, expectedVersion, assigneeId (uuid or null to clear). 0730 order and rules.
CREATE FUNCTION hon.assign_school_contact_task(p_subject text,p_input jsonb,p_key uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE b record; s record; v_school uuid; v_person uuid; v_task uuid; v_version integer; v_assignee uuid; fp text; result jsonb;
  v_request uuid:=gen_random_uuid(); v_key text:='people.task.assign:'||p_key::text;
  uuid_re constant text:='^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$';
BEGIN
  IF p_subject IS NULL OR p_key IS NULL OR p_input IS NULL OR jsonb_typeof(p_input)<>'object'
    OR (SELECT array_agg(k ORDER BY k) FROM jsonb_object_keys(p_input) k) IS DISTINCT FROM ARRAY['assigneeId','expectedVersion','personId','schoolId','taskId']
    OR jsonb_typeof(p_input->'schoolId') IS DISTINCT FROM 'string' OR p_input->>'schoolId' !~ uuid_re
    OR jsonb_typeof(p_input->'personId') IS DISTINCT FROM 'string' OR p_input->>'personId' !~ uuid_re
    OR jsonb_typeof(p_input->'taskId') IS DISTINCT FROM 'string' OR p_input->>'taskId' !~ uuid_re
    OR jsonb_typeof(p_input->'expectedVersion') IS DISTINCT FROM 'number' OR p_input->>'expectedVersion' !~ '^[1-9][0-9]{0,8}$'
    OR jsonb_typeof(p_input->'assigneeId') NOT IN ('string','null') OR (jsonb_typeof(p_input->'assigneeId')='string' AND p_input->>'assigneeId' !~ uuid_re) THEN
    RAISE EXCEPTION 'PERSON_INPUT_INVALID' USING ERRCODE='22023'; END IF;
  v_school:=(p_input->>'schoolId')::uuid; v_person:=(p_input->>'personId')::uuid; v_task:=(p_input->>'taskId')::uuid;
  v_version:=(p_input->>'expectedVersion')::integer; v_assignee:=(p_input->>'assigneeId')::uuid;
  fp:=encode(sha256(convert_to('CONTACT_TASK_ASSIGN:'||jsonb_build_object('schoolId',v_school,'personId',v_person,'taskId',v_task,
    'expectedVersion',v_version,'assigneeId',v_assignee)::text,'UTF8')),'hex');
  b:=hon.contact_work_begin(p_subject,v_school,v_person,v_key,fp);
  IF b.replay IS NOT NULL THEN
    IF hon.school_person_actor(p_subject,v_school,true) IS NULL THEN RAISE EXCEPTION 'PERSON_FORBIDDEN' USING ERRCODE='42501'; END IF;
    RETURN b.replay;
  END IF;
  s:=hon.contact_task_set_assignee(b.v_org,v_school,v_person,v_task,v_version,v_assignee,b.actor,NULL);
  INSERT INTO hon.audit_events(organization_id,school_id,actor_principal_id,source,action_code,entity_type,entity_id,prior_state,next_state,result,request_id,correlation_id,occurred_at)
    VALUES(b.v_org,v_school,b.actor,'HUMAN_UI','people.task.assign','CONTACT_TASK',v_task,s.before,
      jsonb_build_object('action','ASSIGN','assigneeId',(s.cur).assigned_to_principal_id,'version',(s.cur).version),'SUCCEEDED',v_request,v_request,clock_timestamp());
  INSERT INTO hon.outbox_events(id,organization_id,school_id,event_type,schema_version,aggregate_type,aggregate_id,aggregate_version,correlation_id,causation_id,payload)
    VALUES(gen_random_uuid(),b.v_org,v_school,'people.contact_task.changed',1,'CONTACT_TASK',v_task,(s.cur).version,v_request,v_request,
      jsonb_build_object('personId',v_person,'taskId',v_task,'version',(s.cur).version,'action','ASSIGN','status',(s.cur).status));
  result:=jsonb_build_object('taskId',v_task,'work',hon.contact_work_json(b.v_org,v_school,v_person,b.actor,true));
  UPDATE hon.idempotency_records SET status='COMPLETED',response_status=200,response_body=result
    WHERE organization_id=b.v_org AND school_id=v_school AND principal_id=b.actor AND idempotency_key=v_key;
  IF hon.school_person_actor(p_subject,v_school,true) IS DISTINCT FROM b.actor THEN RAISE EXCEPTION 'PERSON_FORBIDDEN' USING ERRCODE='42501'; END IF;
  RETURN result;
END $$;
COMMENT ON FUNCTION hon.assign_school_contact_task(text,jsonb,uuid) IS
'Only a direct human with people.read + people.update at the exact school while paid access is live: assign an open follow-up task to a staff member of that school who can read people, or clear it. A new assignee other than the actor gets one task email (sent only by the communication worker when the owner switch is on).';

-- Worker: claim due emails. A lost lease is UNKNOWN (never resent). Rows older than 24 hours, tasks no longer open or now held by
-- someone else, assignees who lost access, and addresses that are not one plain address are SKIPPED. Subject and text are built
-- here from the task as it is now; the API adds the HTML card from the same fields.
CREATE FUNCTION hon.claim_contact_task_emails(p_limit integer,p_lease_seconds integer)
RETURNS TABLE (email_id uuid, lease_token uuid, organization_id uuid, school_id uuid, school_name text, recipient_address text, subject text,
  body text, attempt integer, task_title text, contact_name text, person_id uuid, due_local text, priority text, assigned_by_name text, assistant_label text)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
#variable_conflict use_column
DECLARE v_row hon.contact_task_emails; t hon.contact_tasks; v_address text; v_token uuid; v_school text; v_tz text; v_contact text; v_by text; v_due text;
BEGIN
  IF p_limit IS NULL OR p_lease_seconds IS NULL OR p_limit<1 OR p_limit>100 OR p_lease_seconds<15 OR p_lease_seconds>300 THEN
    RAISE EXCEPTION 'INVALID_SAAS_INPUT' USING ERRCODE='22023'; END IF;
  UPDATE hon.contact_task_emails SET status='UNKNOWN', lease_token=NULL, lease_expires_at=NULL, updated_at=now()
    WHERE status='SENDING' AND lease_expires_at<=now();
  FOR v_row IN SELECT e.* FROM hon.contact_task_emails e WHERE e.status='QUEUED' AND e.next_attempt_at<=now()
    ORDER BY e.next_attempt_at, e.id FOR UPDATE OF e SKIP LOCKED LIMIT p_limit
  LOOP
    SELECT * INTO t FROM hon.contact_tasks WHERE id=v_row.task_id;
    IF v_row.created_at<now()-interval '24 hours' THEN
      UPDATE hon.contact_task_emails SET status='SKIPPED', skip_reason='LATE', updated_at=now() WHERE id=v_row.id; CONTINUE; END IF;
    IF t.status<>'OPEN' THEN
      UPDATE hon.contact_task_emails SET status='SKIPPED', skip_reason='NOT_OPEN', updated_at=now() WHERE id=v_row.id; CONTINUE; END IF;
    IF t.assigned_to_principal_id IS DISTINCT FROM v_row.assignee_principal_id THEN
      UPDATE hon.contact_task_emails SET status='SKIPPED', skip_reason='REASSIGNED', updated_at=now() WHERE id=v_row.id; CONTINUE; END IF;
    IF NOT hon.contact_task_assignee_ok(v_row.assignee_principal_id,v_row.organization_id,v_row.school_id)
      OR NOT EXISTS(SELECT 1 FROM hon.organization_entitlements e WHERE e.organization_id=v_row.organization_id AND e.status='ACTIVE'
        AND e.effective_from<=clock_timestamp() AND (e.effective_until IS NULL OR e.effective_until>clock_timestamp())) THEN
      UPDATE hon.contact_task_emails SET status='SKIPPED', skip_reason='NO_ACCESS', updated_at=now() WHERE id=v_row.id; CONTINUE; END IF;
    v_address:=hon.school_briefing_address(v_row.assignee_principal_id);
    IF v_address IS NULL THEN
      UPDATE hon.contact_task_emails SET status='SKIPPED', skip_reason='NO_EMAIL', updated_at=now() WHERE id=v_row.id; CONTINUE; END IF;
    v_token:=gen_random_uuid();
    UPDATE hon.contact_task_emails SET status='SENDING', lease_token=v_token, lease_expires_at=now()+make_interval(secs=>p_lease_seconds),
      attempt_count=attempt_count+1, updated_at=now() WHERE id=v_row.id RETURNING * INTO v_row;
    SELECT s.name, coalesce((SELECT n.name FROM pg_timezone_names n WHERE n.name=s.timezone),'UTC') INTO v_school, v_tz FROM hon.schools s WHERE s.id=v_row.school_id;
    SELECT btrim(x.given_name||' '||x.family_name) INTO v_contact FROM hon.people x WHERE x.id=t.person_id;
    SELECT btrim(p.display_name) INTO v_by FROM hon.principals p WHERE p.id=v_row.assigned_by_principal_id;
    v_due:=CASE WHEN t.due_at IS NULL THEN NULL ELSE to_char(t.due_at AT TIME ZONE v_tz,'Dy FMDD Mon YYYY, FMHH12:MI AM') END;
    email_id:=v_row.id; lease_token:=v_token; organization_id:=v_row.organization_id; school_id:=v_row.school_id; school_name:=v_school;
    recipient_address:=v_address; attempt:=v_row.attempt_count; task_title:=t.title; contact_name:=v_contact; person_id:=t.person_id;
    due_local:=v_due; priority:=t.priority; assigned_by_name:=v_by; assistant_label:=v_row.assistant_label;
    subject:=left('New task: '||t.title,200);
    body:='You have a new task at '||v_school||'.'||E'\n\n'||'Task: '||t.title||E'\n'||'Contact: '||coalesce(v_contact,'')||E'\n'
      ||'Due: '||coalesce(v_due,'No due time')||E'\n'||'Priority: '||initcap(t.priority)||E'\n'
      ||'Assigned by: '||coalesce(v_by,'A staff member')||CASE WHEN v_row.assistant_label IS NULL THEN '' ELSE ' (using '||v_row.assistant_label||')' END
      ||E'\n\n'||'Open the contact in HON to see the task.';
    RETURN NEXT;
  END LOOP;
END $$;

-- Worker: settle one send. Only the live lease counts; a late answer is not recorded (accepted false). Three tries at most.
CREATE FUNCTION hon.record_contact_task_email_result(p_email_id uuid,p_lease_token uuid,p_outcome text,p_provider_message_id text)
RETURNS TABLE (status text, accepted boolean)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
#variable_conflict use_column
DECLARE v_row hon.contact_task_emails;
BEGIN
  IF p_email_id IS NULL OR p_lease_token IS NULL OR p_outcome IS NULL OR p_outcome NOT IN ('ACCEPTED','RETRYABLE','FAILED','UNKNOWN')
     OR (p_outcome='ACCEPTED')<>(p_provider_message_id IS NOT NULL)
     OR (p_provider_message_id IS NOT NULL AND (length(p_provider_message_id) NOT BETWEEN 1 AND 200 OR p_provider_message_id ~ '[[:cntrl:]]')) THEN
    RAISE EXCEPTION 'INVALID_SAAS_INPUT' USING ERRCODE='22023'; END IF;
  SELECT * INTO v_row FROM hon.contact_task_emails WHERE id=p_email_id FOR UPDATE;
  IF v_row.id IS NULL THEN RAISE EXCEPTION 'CONTACT_TASK_EMAIL_NOT_FOUND' USING ERRCODE='P0002'; END IF;
  IF v_row.status<>'SENDING' OR v_row.lease_token IS DISTINCT FROM p_lease_token OR v_row.lease_expires_at<=now() THEN
    IF v_row.status='SENDING' AND v_row.lease_token=p_lease_token THEN
      UPDATE hon.contact_task_emails SET status='UNKNOWN', lease_token=NULL, lease_expires_at=NULL, updated_at=now() WHERE id=v_row.id RETURNING * INTO v_row;
    END IF;
    status:=v_row.status; accepted:=false; RETURN NEXT; RETURN;
  END IF;
  UPDATE hon.contact_task_emails SET
    status=CASE p_outcome WHEN 'ACCEPTED' THEN 'SENT' WHEN 'RETRYABLE' THEN CASE WHEN attempt_count<3 THEN 'QUEUED' ELSE 'FAILED' END
      WHEN 'FAILED' THEN 'FAILED' ELSE 'UNKNOWN' END,
    provider_message_id=CASE WHEN p_outcome='ACCEPTED' THEN p_provider_message_id END,
    next_attempt_at=CASE WHEN p_outcome='RETRYABLE' THEN now()+interval '2 minutes'*power(2,attempt_count) ELSE next_attempt_at END,
    lease_token=NULL, lease_expires_at=NULL, updated_at=now()
  WHERE id=v_row.id RETURNING * INTO v_row;
  status:=v_row.status; accepted:=true; RETURN NEXT;
END $$;

-- ---------- 3. assistant task tools ----------

-- list_tasks (with assignee), list_staff and the three task changes at one location, as the connection's owner. Arguments
-- other than location were checked for their keys by the caller; values are checked here. Changes are audited with source
-- INTEGRATION and the connection id; they never send anything to a family, delete anything or touch notes, memberships,
-- money or messages. The only email is the staff task email of a new assignee.
CREATE FUNCTION hon.assistant_task_tool(p_tool text, p_connection uuid, org uuid, school uuid, tz text, p_owner uuid, p_label text, p jsonb) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE pg integer[]; v_status text; out jsonb; total bigint; t hon.contact_tasks; v_person uuid; v_title text; v_due timestamptz; v_priority text;
  v_assignee uuid; v_version integer; v_task uuid; v_req uuid; v_key text; prior hon.idempotency_records%ROWTYPE; before jsonb; s record; v_action text;
  v_request uuid:=gen_random_uuid();
  uuid_re constant text:='^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$';
  utc_re constant text:='^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}\.[0-9]{3}Z$';
BEGIN
  IF p_tool='list_staff' THEN
    RETURN jsonb_build_object('staff',(SELECT coalesce(jsonb_agg(jsonb_build_object('staffId',e->'assigneeId','name',e->'name')),'[]'::jsonb)
      FROM jsonb_array_elements(hon.contact_task_assignees_json(org,school)) e));
  ELSIF p_tool='list_tasks' THEN
    pg:=hon.assistant_page(p-'status');
    v_status:=coalesce(p->>'status','OPEN');
    IF p ? 'status' AND jsonb_typeof(p->'status')<>'null' AND (p->>'status' IS NULL OR p->>'status' NOT IN ('OPEN','DONE','CANCELLED')) THEN
      RAISE EXCEPTION 'ASSISTANT_ARGUMENTS_INVALID' USING ERRCODE='22023'; END IF;
    SELECT count(*) INTO total FROM hon.contact_tasks k WHERE k.organization_id=org AND k.school_id=school AND k.status=v_status;
    SELECT coalesce(jsonb_agg(r.j ORDER BY r.o),'[]'::jsonb) INTO out FROM (
      SELECT row_number() OVER (ORDER BY k.due_at NULLS LAST, k.created_at DESC, k.id) o,
        jsonb_build_object('taskId',k.id,'title',k.title,'personId',x.id,'contact',x.given_name||' '||x.family_name,'dueAt',hon.assistant_local(k.due_at,tz),
          'priority',k.priority,'status',k.status,'version',k.version,'createdAt',hon.assistant_local(k.created_at,tz),
          'assigneeId',k.assigned_to_principal_id,'assignee',CASE WHEN k.assigned_to_principal_id IS NULL THEN NULL ELSE btrim(w.display_name) END) j
      FROM hon.contact_tasks k JOIN hon.people x ON x.id=k.person_id LEFT JOIN hon.principals w ON w.id=k.assigned_to_principal_id
      WHERE k.organization_id=org AND k.school_id=school AND k.status=v_status) r
    WHERE r.o>pg[1] AND r.o<=pg[1]+pg[2];
    RETURN jsonb_build_object('tasks',out,'status',v_status,'total',total,'nextCursor',CASE WHEN pg[1]+pg[2]<total THEN (pg[1]+pg[2])::text END);
  ELSIF p_tool NOT IN ('create_task','update_task','assign_task') THEN
    RAISE EXCEPTION 'ASSISTANT_TOOL_UNKNOWN' USING ERRCODE='22023';
  END IF;

  -- Shared value checks for the changes.
  IF p ? 'title' AND jsonb_typeof(p->'title')<>'null' THEN
    IF jsonb_typeof(p->'title')<>'string' THEN RAISE EXCEPTION 'ASSISTANT_ARGUMENTS_INVALID' USING ERRCODE='22023'; END IF;
    v_title:=btrim(p->>'title');
    IF length(v_title) NOT BETWEEN 1 AND 120 OR v_title ~ '[[:cntrl:]<>]' THEN RAISE EXCEPTION 'ASSISTANT_ARGUMENTS_INVALID' USING ERRCODE='22023'; END IF;
  END IF;
  IF p ? 'priority' AND jsonb_typeof(p->'priority')<>'null' AND (jsonb_typeof(p->'priority')<>'string' OR p->>'priority' NOT IN ('LOW','NORMAL','HIGH')) THEN
    RAISE EXCEPTION 'ASSISTANT_ARGUMENTS_INVALID' USING ERRCODE='22023'; END IF;
  v_priority:=p->>'priority';
  IF p ? 'dueAt' AND jsonb_typeof(p->'dueAt')<>'null' THEN
    IF jsonb_typeof(p->'dueAt')<>'string' OR p->>'dueAt' !~ utc_re THEN RAISE EXCEPTION 'ASSISTANT_ARGUMENTS_INVALID' USING ERRCODE='22023'; END IF;
    BEGIN v_due:=(p->>'dueAt')::timestamptz; EXCEPTION WHEN others THEN RAISE EXCEPTION 'ASSISTANT_ARGUMENTS_INVALID' USING ERRCODE='22023'; END;
    IF v_due<timestamptz '2000-01-01T00:00:00Z' OR v_due>=timestamptz '2100-01-01T00:00:00Z'
      OR to_char(v_due AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')<>p->>'dueAt' THEN RAISE EXCEPTION 'ASSISTANT_ARGUMENTS_INVALID' USING ERRCODE='22023'; END IF;
  END IF;
  IF p ? 'assigneeId' AND jsonb_typeof(p->'assigneeId')<>'null' AND (jsonb_typeof(p->'assigneeId')<>'string' OR p->>'assigneeId' !~ uuid_re) THEN
    RAISE EXCEPTION 'ASSISTANT_ARGUMENTS_INVALID' USING ERRCODE='22023'; END IF;
  v_assignee:=(p->>'assigneeId')::uuid;
  IF p_tool<>'create_task' THEN
    IF jsonb_typeof(p->'taskId') IS DISTINCT FROM 'string' OR p->>'taskId' !~ uuid_re
      OR jsonb_typeof(p->'expectedVersion') IS DISTINCT FROM 'number' OR p->>'expectedVersion' !~ '^[1-9][0-9]{0,8}$' THEN
      RAISE EXCEPTION 'ASSISTANT_ARGUMENTS_INVALID' USING ERRCODE='22023'; END IF;
    v_task:=(p->>'taskId')::uuid; v_version:=(p->>'expectedVersion')::integer;
  END IF;
  -- The owner must still hold people.read + people.update at the location (owners do; this keeps the 0730 authority).
  IF NOT EXISTS(SELECT 1 FROM unnest(ARRAY['people.read','people.update']) need WHERE EXISTS(SELECT 1 FROM hon.principal_role_grants g
      JOIN hon.role_permissions rp ON rp.role_id=g.role_id AND rp.organization_id=g.organization_id AND rp.permission_code=need
      WHERE g.principal_id=p_owner AND g.organization_id=org AND g.school_id=school AND g.revoked_at IS NULL
        AND g.effective_from<=clock_timestamp() AND (g.effective_until IS NULL OR g.effective_until>clock_timestamp()))
    HAVING count(*)=2) THEN
    RAISE EXCEPTION 'ASSISTANT_NOT_ALLOWED' USING ERRCODE='42501'; END IF;

  IF p_tool='create_task' THEN
    IF jsonb_typeof(p->'personId') IS DISTINCT FROM 'string' OR p->>'personId' !~ uuid_re OR v_title IS NULL
      OR (p ? 'requestId' AND jsonb_typeof(p->'requestId')<>'null' AND (jsonb_typeof(p->'requestId')<>'string' OR p->>'requestId' !~ uuid_re)) THEN
      RAISE EXCEPTION 'ASSISTANT_ARGUMENTS_INVALID' USING ERRCODE='22023'; END IF;
    v_person:=(p->>'personId')::uuid; v_req:=(p->>'requestId')::uuid;
    IF v_req IS NOT NULL THEN
      v_key:='assistant.task:'||p_connection::text||':'||v_req::text;
      INSERT INTO hon.idempotency_records(organization_id,school_id,principal_id,idempotency_key,request_fingerprint,status,expires_at)
        VALUES(org,school,p_owner,v_key,encode(sha256(convert_to((p-'requestId')::text,'UTF8')),'hex'),'IN_PROGRESS',now()+interval '24 hours')
        ON CONFLICT (organization_id,school_id,principal_id,idempotency_key) DO NOTHING;
      IF NOT FOUND THEN
        SELECT * INTO prior FROM hon.idempotency_records WHERE organization_id=org AND school_id=school AND principal_id=p_owner AND idempotency_key=v_key;
        IF prior.request_fingerprint<>encode(sha256(convert_to((p-'requestId')::text,'UTF8')),'hex') OR prior.status<>'COMPLETED' OR prior.response_body IS NULL THEN
          RAISE EXCEPTION 'ASSISTANT_REQUEST_REUSED' USING ERRCODE='22023'; END IF;
        RETURN prior.response_body || jsonb_build_object('replayed',true);
      END IF;
    END IF;
    PERFORM 1 FROM hon.people WHERE id=v_person AND organization_id=org AND school_id=school FOR SHARE;
    IF NOT FOUND THEN RAISE EXCEPTION 'ASSISTANT_NOT_FOUND' USING ERRCODE='P0002'; END IF;
    IF v_assignee IS NOT NULL AND NOT hon.contact_task_assignee_ok(v_assignee,org,school) THEN
      RAISE EXCEPTION 'CONTACT_TASK_ASSIGNEE_INVALID' USING ERRCODE='22023'; END IF;
    INSERT INTO hon.contact_tasks(organization_id,school_id,person_id,title,due_at,priority,status,created_by_principal_id,version,
        assigned_to_principal_id,assigned_by_principal_id,assigned_at)
      VALUES(org,school,v_person,v_title,v_due,coalesce(v_priority,'NORMAL'),'OPEN',p_owner,1,v_assignee,
        CASE WHEN v_assignee IS NULL THEN NULL ELSE p_owner END,CASE WHEN v_assignee IS NULL THEN NULL ELSE clock_timestamp() END) RETURNING * INTO t;
    PERFORM hon.contact_task_email_queue(t.id,p_owner,p_label);
    before:=NULL; v_action:='ADD';
  ELSIF p_tool='assign_task' THEN
    IF NOT p ? 'assigneeId' THEN RAISE EXCEPTION 'ASSISTANT_ARGUMENTS_INVALID' USING ERRCODE='22023'; END IF;
    s:=hon.contact_task_set_assignee(org,school,NULL,v_task,v_version,v_assignee,p_owner,p_label);
    t:=s.cur; before:=s.before; v_action:='ASSIGN';
  ELSE
    IF p ? 'status' AND jsonb_typeof(p->'status')<>'null' AND (jsonb_typeof(p->'status')<>'string' OR p->>'status' NOT IN ('OPEN','DONE','CANCELLED')) THEN
      RAISE EXCEPTION 'ASSISTANT_ARGUMENTS_INVALID' USING ERRCODE='22023'; END IF;
    SELECT * INTO t FROM hon.contact_tasks WHERE id=v_task AND organization_id=org AND school_id=school FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'ASSISTANT_NOT_FOUND' USING ERRCODE='P0002'; END IF;
    IF t.version<>v_version THEN RAISE EXCEPTION 'ASSISTANT_VERSION_CONFLICT' USING ERRCODE='40001'; END IF;
    v_status:=coalesce(p->>'status',t.status);
    -- Text changes only on an open task that stays open or closes now; a closed task can only be reopened.
    IF (t.status<>'OPEN' AND (v_status<>'OPEN' OR v_title IS NOT NULL OR p ? 'dueAt' OR v_priority IS NOT NULL))
      OR (v_status=t.status AND coalesce(v_title,t.title)=t.title AND (NOT p ? 'dueAt' OR t.due_at IS NOT DISTINCT FROM v_due)
        AND coalesce(v_priority,t.priority)=t.priority) THEN
      RAISE EXCEPTION 'PERSON_UNCHANGED' USING ERRCODE='22023'; END IF;
    before:=jsonb_build_object('title',t.title,'dueAt',t.due_at,'priority',t.priority,'status',t.status,'version',t.version);
    UPDATE hon.contact_tasks SET title=coalesce(v_title,title), due_at=CASE WHEN p ? 'dueAt' THEN v_due ELSE due_at END,
      priority=coalesce(v_priority,priority), status=v_status,
      closed_at=CASE WHEN v_status=t.status THEN closed_at WHEN v_status='OPEN' THEN NULL ELSE clock_timestamp() END,
      closed_by_principal_id=CASE WHEN v_status=t.status THEN closed_by_principal_id WHEN v_status='OPEN' THEN NULL ELSE p_owner END,
      version=version+1, updated_at=clock_timestamp() WHERE id=t.id RETURNING * INTO t;
    v_action:=CASE WHEN v_status=before->>'status' THEN 'EDIT' WHEN v_status='DONE' THEN 'DONE' WHEN v_status='CANCELLED' THEN 'CANCEL' ELSE 'REOPEN' END;
  END IF;
  INSERT INTO hon.audit_events(organization_id,school_id,actor_principal_id,source,action_code,entity_type,entity_id,prior_state,next_state,result,request_id,correlation_id,occurred_at)
    VALUES(org,school,p_owner,'INTEGRATION','people.task.'||lower(v_action),'CONTACT_TASK',t.id,before,
      jsonb_build_object('action',v_action,'title',t.title,'dueAt',t.due_at,'priority',t.priority,'status',t.status,'assigneeId',t.assigned_to_principal_id,
        'version',t.version,'assistantConnectionId',p_connection),'SUCCEEDED',v_request,v_request,clock_timestamp());
  INSERT INTO hon.outbox_events(id,organization_id,school_id,event_type,schema_version,aggregate_type,aggregate_id,aggregate_version,correlation_id,causation_id,payload)
    VALUES(gen_random_uuid(),org,school,'people.contact_task.changed',1,'CONTACT_TASK',t.id,t.version,v_request,v_request,
      jsonb_build_object('personId',t.person_id,'taskId',t.id,'version',t.version,'action',v_action,'status',t.status));
  out:=jsonb_build_object('task',jsonb_build_object('taskId',t.id,'title',t.title,'personId',t.person_id,'dueAt',hon.assistant_local(t.due_at,tz),
    'priority',t.priority,'status',t.status,'version',t.version,'assigneeId',t.assigned_to_principal_id,
    'assignee',(SELECT btrim(w.display_name) FROM hon.principals w WHERE w.id=t.assigned_to_principal_id)));
  IF v_key IS NOT NULL THEN
    UPDATE hon.idempotency_records SET status='COMPLETED',response_status=200,response_body=out
      WHERE organization_id=org AND school_id=school AND principal_id=p_owner AND idempotency_key=v_key;
  END IF;
  RETURN out;
END $$;

-- The 0768 tool call with the task tools: list_staff always; create_task, update_task and assign_task only when the owner allowed
-- task changes; list_tasks now shows the assignee. Every refusal is still logged and counted.
CREATE OR REPLACE FUNCTION hon.assistant_tool_call(p_kind text, p_hash text, p_tool text, p_args jsonb) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE c hon.assistant_connections%ROWTYPE; v_id uuid; v_min timestamptz; v_day timestamptz; m integer; d integer; v_school uuid; v_name text; tz text;
  args jsonb; allowed text[]; result jsonb; n integer; v_detail text; v_write boolean:=p_tool IN ('create_task','update_task','assign_task');
BEGIN
  v_id:=hon.assistant_connection_for(p_kind,p_hash);
  IF v_id IS NULL THEN RETURN jsonb_build_object('ok',false,'error','UNAUTHORIZED','message','This connection is not active. Connect it again in HON.'); END IF;
  SELECT * INTO c FROM hon.assistant_connections WHERE id=v_id FOR UPDATE;
  IF c.status<>'ACTIVE' THEN RETURN jsonb_build_object('ok',false,'error','UNAUTHORIZED','message','This connection is not active. Connect it again in HON.'); END IF;
  v_min:=date_trunc('minute',clock_timestamp()); v_day:=date_trunc('day',clock_timestamp() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC';
  SELECT coalesce(max(w.calls) FILTER (WHERE w.window_kind='MINUTE' AND w.window_start=v_min),0), coalesce(max(w.calls) FILTER (WHERE w.window_kind='DAY' AND w.window_start=v_day),0)
    INTO m, d FROM hon.assistant_call_windows w WHERE w.connection_id=c.id;
  IF m>=60 OR d>=2000 THEN
    PERFORM hon.assistant_log(c.id,c.organization_id,NULL,p_tool,'LIMITED',CASE WHEN d>=2000 THEN 'DAY_LIMIT' ELSE 'MINUTE_LIMIT' END);
    RETURN jsonb_build_object('ok',false,'error','RATE_LIMITED','message',CASE WHEN d>=2000 THEN 'This connection used its 2,000 calls for today.' ELSE 'Limit: 60 calls a minute.' END,
      'retryAfterSeconds',CASE WHEN d>=2000 THEN ceil(extract(epoch FROM v_day+interval '1 day'-clock_timestamp()))::integer ELSE ceil(extract(epoch FROM v_min+interval '1 minute'-clock_timestamp()))::integer END);
  END IF;
  INSERT INTO hon.assistant_call_windows(connection_id,window_kind,window_start,calls) VALUES(c.id,'MINUTE',v_min,1),(c.id,'DAY',v_day,1)
    ON CONFLICT (connection_id,window_kind,window_start) DO UPDATE SET calls=hon.assistant_call_windows.calls+1;
  DELETE FROM hon.assistant_call_windows WHERE connection_id=c.id AND window_start<clock_timestamp()-interval '2 days';
  DELETE FROM hon.assistant_activity WHERE connection_id=c.id AND at<clock_timestamp()-interval '90 days';
  UPDATE hon.assistant_connections SET last_used_at=clock_timestamp() WHERE id=c.id;
  allowed:=CASE p_tool
    WHEN 'list_locations' THEN ARRAY[]::text[]
    WHEN 'school_overview' THEN ARRAY['location']
    WHEN 'search_contacts' THEN ARRAY['location','query','kind','cursor','limit']
    WHEN 'list_memberships' THEN ARRAY['location','state','cursor','limit']
    WHEN 'list_membership_plans' THEN ARRAY['location']
    WHEN 'list_classes' THEN ARRAY['location','from','to','cursor','limit']
    WHEN 'list_attendance' THEN ARRAY['location','from','to','cursor','limit']
    WHEN 'members_not_seen' THEN ARRAY['location','days','cursor','limit']
    WHEN 'list_invoices' THEN ARRAY['location','status','cursor','limit']
    WHEN 'list_tasks' THEN ARRAY['location','status','cursor','limit']
    WHEN 'list_staff' THEN ARRAY['location']
    WHEN 'create_task' THEN ARRAY['location','personId','title','dueAt','priority','assigneeId','requestId']
    WHEN 'update_task' THEN ARRAY['location','taskId','expectedVersion','title','dueAt','priority','status']
    WHEN 'assign_task' THEN ARRAY['location','taskId','expectedVersion','assigneeId'] END;
  IF allowed IS NULL THEN
    PERFORM hon.assistant_log(c.id,c.organization_id,NULL,p_tool,'REFUSED','TOOL_UNKNOWN');
    RETURN jsonb_build_object('ok',false,'error','TOOL_UNKNOWN','message','HON has no tool with that name.'); END IF;
  IF v_write AND NOT c.allow_tasks THEN
    PERFORM hon.assistant_log(c.id,c.organization_id,NULL,p_tool,'REFUSED','TASKS_NOT_ALLOWED');
    RETURN jsonb_build_object('ok',false,'error','TASKS_NOT_ALLOWED','message','This connection is read-only. The school owner can allow task changes in HON.'); END IF;
  args:=coalesce(p_args,'{}'::jsonb);
  IF jsonb_typeof(args)<>'object' OR length(args::text)>4096 OR EXISTS(SELECT 1 FROM jsonb_object_keys(args) k WHERE k<>ALL(allowed)) THEN
    PERFORM hon.assistant_log(c.id,c.organization_id,NULL,p_tool,'REFUSED','ARGUMENTS_INVALID');
    RETURN jsonb_build_object('ok',false,'error','ARGUMENTS_INVALID','message','Allowed arguments: '||array_to_string(allowed,', ')); END IF;
  IF p_tool='list_locations' THEN
    result:=jsonb_build_object('locations',coalesce((SELECT jsonb_agg(jsonb_build_object('location',l.school_id,'name',l.name,'timezone',l.timezone))
      FROM hon.assistant_live_locations(c.id) l),'[]'::jsonb),'canChangeTasks',c.allow_tasks);
    PERFORM hon.assistant_log(c.id,c.organization_id,NULL,p_tool,'ALLOWED',NULL);
    RETURN jsonb_build_object('ok',true,'result',result);
  END IF;
  IF args ? 'location' AND jsonb_typeof(args->'location')<>'null' THEN
    IF jsonb_typeof(args->'location')<>'string' OR args->>'location' !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
      PERFORM hon.assistant_log(c.id,c.organization_id,NULL,p_tool,'REFUSED','LOCATION_NOT_ALLOWED');
      RETURN jsonb_build_object('ok',false,'error','LOCATION_NOT_ALLOWED','message','Use a location from list_locations.'); END IF;
    SELECT l.school_id, l.name, l.timezone INTO v_school, v_name, tz FROM hon.assistant_live_locations(c.id) l WHERE l.school_id=(args->>'location')::uuid;
    IF v_school IS NULL THEN
      PERFORM hon.assistant_log(c.id,c.organization_id,NULL,p_tool,'REFUSED','LOCATION_NOT_ALLOWED');
      RETURN jsonb_build_object('ok',false,'error','LOCATION_NOT_ALLOWED','message','Use a location from list_locations.'); END IF;
  ELSE
    SELECT count(*) INTO n FROM hon.assistant_live_locations(c.id);
    IF n<>1 THEN
      PERFORM hon.assistant_log(c.id,c.organization_id,NULL,p_tool,'REFUSED',CASE WHEN n=0 THEN 'NO_LOCATION' ELSE 'LOCATION_REQUIRED' END);
      RETURN jsonb_build_object('ok',false,'error',CASE WHEN n=0 THEN 'NO_LOCATION' ELSE 'LOCATION_REQUIRED' END,
        'message',CASE WHEN n=0 THEN 'This connection has no location it can read now.' ELSE 'Several locations: pass location (from list_locations).' END); END IF;
    SELECT l.school_id, l.name, l.timezone INTO v_school, v_name, tz FROM hon.assistant_live_locations(c.id) l;
  END IF;
  SELECT n2.name INTO tz FROM pg_timezone_names n2 WHERE n2.name=tz;
  IF tz IS NULL THEN tz:='UTC'; END IF;
  -- A failed change is rolled back with this block; the call is still counted and logged.
  BEGIN
    IF p_tool IN ('list_tasks','list_staff','create_task','update_task','assign_task') THEN
      result:=hon.assistant_task_tool(p_tool,c.id,c.organization_id,v_school,tz,c.owner_principal_id,c.label,args-'location');
    ELSE
      result:=hon.assistant_tool_read(p_tool,c.organization_id,v_school,tz,args-'location');
    END IF;
  EXCEPTION WHEN invalid_parameter_value THEN
    v_detail:=CASE SQLERRM WHEN 'CONTACT_TASK_ASSIGNEE_INVALID' THEN 'ASSIGNEE_INVALID' WHEN 'PERSON_UNCHANGED' THEN 'UNCHANGED'
      WHEN 'ASSISTANT_REQUEST_REUSED' THEN 'REQUEST_REUSED' ELSE 'ARGUMENTS_INVALID' END;
  WHEN no_data_found THEN v_detail:='NOT_FOUND';
  WHEN serialization_failure THEN v_detail:='VERSION_CONFLICT';
  WHEN insufficient_privilege THEN v_detail:='NOT_ALLOWED';
  -- Any other failure is still counted and logged (the call windows above are kept), never retried for free.
  WHEN OTHERS THEN
    v_detail:=CASE WHEN v_write THEN 'WRITE_FAILED' ELSE 'READ_FAILED' END;
  END;
  IF v_detail IS NOT NULL THEN
    PERFORM hon.assistant_log(c.id,c.organization_id,v_school,p_tool,'REFUSED',v_detail);
    RETURN jsonb_build_object('ok',false,'error',v_detail,'message',CASE v_detail
      WHEN 'READ_FAILED' THEN 'HON could not read this just now. Try again later.'
      WHEN 'WRITE_FAILED' THEN 'HON could not save this just now. Nothing was changed. Try again later.'
      WHEN 'ASSIGNEE_INVALID' THEN 'Use a staffId from list_staff.'
      WHEN 'UNCHANGED' THEN 'Nothing to change: the task is closed or already like that.'
      WHEN 'REQUEST_REUSED' THEN 'That requestId was used for a different task. Use a new requestId.'
      WHEN 'NOT_FOUND' THEN 'No such contact or task at this location.'
      WHEN 'VERSION_CONFLICT' THEN 'The task changed since you read it. Read it again with list_tasks and use its version.'
      WHEN 'NOT_ALLOWED' THEN 'The connecting owner can no longer change contacts here.'
      ELSE 'Check the arguments: dates are YYYY-MM-DD and at most 31 days apart; dueAt is a UTC time like 2026-12-31T17:00:00.000Z; titles are 1-120 characters; limit is 1-50.' END); END IF;
  PERFORM hon.assistant_log(c.id,c.organization_id,v_school,p_tool,'ALLOWED',NULL);
  RETURN jsonb_build_object('ok',true,'location',jsonb_build_object('location',v_school,'name',v_name,'timezone',tz),'result',result);
END $$;

-- ---------- 4. hardening ----------

-- The return-address hosts HON accepts, kept here (changed only by a migration). The API may pass a narrower list.
CREATE FUNCTION hon.assistant_allowed_hosts() RETURNS text[]
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,hon AS $$ SELECT ARRAY['claude.ai','claude.com','chatgpt.com','chat.openai.com'] $$;

-- 0768 registration with the caller's host list intersected with the database's own, and unused DCR clients (no connection)
-- removed after 24 hours.
CREATE OR REPLACE FUNCTION hon.register_assistant_oauth_client(p_input jsonb, p_allowed_hosts text[]) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE v_kind text:=p_input->>'kind'; v_id text; uris text[]; o hon.assistant_oauth_clients%ROWTYPE; hosts text[];
BEGIN
  SELECT array_agg(lower(h)) INTO hosts FROM unnest(p_allowed_hosts) h WHERE h ~ '^[a-z0-9.-]{3,200}$';
  IF hosts IS NULL OR cardinality(hosts)<>cardinality(p_allowed_hosts) OR cardinality(hosts)>30 THEN
    RETURN jsonb_build_object('ok',false,'error','invalid_client_metadata'); END IF;
  SELECT array_agg(h) INTO hosts FROM unnest(hosts) h WHERE h=ANY(hon.assistant_allowed_hosts());
  IF hosts IS NULL
    OR jsonb_typeof(p_input)<>'object' OR (SELECT array_agg(k ORDER BY k) FROM jsonb_object_keys(p_input) k) IS DISTINCT FROM
      ARRAY['clientId','clientName','clientUri','kind','redirectUris']
    OR v_kind IS NULL OR v_kind NOT IN ('DCR','CIMD')
    OR jsonb_typeof(p_input->'clientName')<>'string' OR length(btrim(p_input->>'clientName')) NOT BETWEEN 1 AND 100 OR p_input->>'clientName' ~ '[[:cntrl:]<>]'
    OR (jsonb_typeof(p_input->'clientUri')<>'null' AND (jsonb_typeof(p_input->'clientUri')<>'string' OR length(p_input->>'clientUri')>500
      OR p_input->>'clientUri' !~ '^https://[a-z0-9.-]+(:[0-9]{1,5})?(/[^[:space:][:cntrl:]<>"]*)?$'))
    OR jsonb_typeof(p_input->'redirectUris')<>'array' OR jsonb_array_length(p_input->'redirectUris') NOT BETWEEN 1 AND 10
    OR EXISTS(SELECT 1 FROM jsonb_array_elements(p_input->'redirectUris') e WHERE jsonb_typeof(e)<>'string' OR NOT hon.assistant_redirect_ok(e#>>'{}',hosts))
    OR (v_kind='DCR' AND jsonb_typeof(p_input->'clientId')<>'null')
    OR (v_kind='CIMD' AND (jsonb_typeof(p_input->'clientId')<>'string' OR length(p_input->>'clientId')>500
      OR p_input->>'clientId' !~ '^https://[a-z0-9.-]+(:[0-9]{1,5})?/[^[:space:][:cntrl:]#<>"]*$'
      OR lower(substring(p_input->>'clientId' FROM '^https://([a-z0-9.-]+)'))<>ALL(hosts))) THEN
    RETURN jsonb_build_object('ok',false,'error','invalid_client_metadata'); END IF;
  SELECT array_agg(DISTINCT e#>>'{}') INTO uris FROM jsonb_array_elements(p_input->'redirectUris') e;
  IF v_kind='DCR' THEN
    PERFORM pg_advisory_xact_lock(hashtextextended('assistant_oauth_clients',0));
    DELETE FROM hon.assistant_oauth_clients x WHERE x.registration_kind='DCR' AND x.created_at<clock_timestamp()-interval '24 hours'
      AND NOT EXISTS(SELECT 1 FROM hon.assistant_connections c WHERE c.oauth_client_id=x.id)
      AND NOT EXISTS(SELECT 1 FROM hon.assistant_oauth_codes k WHERE k.client_row_id=x.id);
    IF (SELECT count(*) FROM hon.assistant_oauth_clients x WHERE x.registration_kind='DCR' AND x.created_at>clock_timestamp()-interval '1 hour')>=500 THEN
      RETURN jsonb_build_object('ok',false,'error','temporarily_unavailable'); END IF;
    v_id:='hon_'||encode(public.gen_random_bytes(18),'hex');
    INSERT INTO hon.assistant_oauth_clients(client_id,registration_kind,client_name,client_uri,redirect_uris)
      VALUES(v_id,'DCR',btrim(p_input->>'clientName'),p_input->>'clientUri',uris) RETURNING * INTO o;
  ELSE
    INSERT INTO hon.assistant_oauth_clients(client_id,registration_kind,client_name,client_uri,redirect_uris)
      VALUES(p_input->>'clientId','CIMD',btrim(p_input->>'clientName'),p_input->>'clientUri',uris)
      ON CONFLICT (client_id) DO UPDATE SET client_name=EXCLUDED.client_name, client_uri=EXCLUDED.client_uri, redirect_uris=EXCLUDED.redirect_uris,
        updated_at=clock_timestamp() WHERE hon.assistant_oauth_clients.registration_kind='CIMD'
      RETURNING * INTO o;
    IF o.id IS NULL THEN RETURN jsonb_build_object('ok',false,'error','invalid_client_metadata'); END IF;
  END IF;
  RETURN jsonb_build_object('ok',true,'clientId',o.client_id,'clientName',o.client_name,'redirectUris',to_jsonb(o.redirect_uris),
    'issuedAt',extract(epoch FROM o.created_at)::bigint);
END $$;

-- 0768 refresh with a 30-second retry grace: a refresh token rotated less than 30 seconds ago is refused without disconnecting
-- (the client most likely lost the answer); an older reuse still disconnects.
CREATE OR REPLACE FUNCTION hon.refresh_assistant_oauth_token(p_input jsonb) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE t hon.assistant_oauth_tokens%ROWTYPE; c hon.assistant_connections%ROWTYPE;
BEGIN
  IF jsonb_typeof(p_input)<>'object' OR (SELECT array_agg(x ORDER BY x) FROM jsonb_object_keys(p_input) x) IS DISTINCT FROM
      ARRAY['accessHash','clientId','newRefreshHash','refreshHash']
    OR EXISTS(SELECT 1 FROM unnest(ARRAY['accessHash','newRefreshHash','refreshHash']) h WHERE jsonb_typeof(p_input->h)<>'string' OR p_input->>h !~ '^[0-9a-f]{64}$')
    OR p_input->>'accessHash'=p_input->>'newRefreshHash' OR jsonb_typeof(p_input->'clientId')<>'string' THEN
    RETURN jsonb_build_object('ok',false,'error','invalid_request'); END IF;
  SELECT * INTO t FROM hon.assistant_oauth_tokens WHERE token_hash=p_input->>'refreshHash' AND kind='REFRESH';
  IF NOT FOUND THEN RETURN jsonb_build_object('ok',false,'error','invalid_grant'); END IF;
  SELECT * INTO c FROM hon.assistant_connections WHERE id=t.connection_id FOR UPDATE;
  SELECT * INTO t FROM hon.assistant_oauth_tokens WHERE token_hash=t.token_hash FOR UPDATE;
  IF (SELECT o.client_id FROM hon.assistant_oauth_clients o WHERE o.id=c.oauth_client_id) IS DISTINCT FROM p_input->>'clientId' THEN
    RETURN jsonb_build_object('ok',false,'error','invalid_grant'); END IF;
  IF t.revoked_at IS NOT NULL THEN
    IF t.revoked_at<clock_timestamp()-interval '30 seconds' THEN PERFORM hon.assistant_disconnect(c.id,'REFRESH_REUSED',NULL); END IF;
    RETURN jsonb_build_object('ok',false,'error','invalid_grant'); END IF;
  IF c.status<>'ACTIVE' OR t.expires_at<=clock_timestamp() THEN RETURN jsonb_build_object('ok',false,'error','invalid_grant'); END IF;
  UPDATE hon.assistant_oauth_tokens SET revoked_at=clock_timestamp() WHERE connection_id=c.id AND revoked_at IS NULL;
  INSERT INTO hon.assistant_oauth_tokens(token_hash,connection_id,kind,expires_at) VALUES
    (p_input->>'accessHash',c.id,'ACCESS',clock_timestamp()+interval '1 hour'),
    (p_input->>'newRefreshHash',c.id,'REFRESH',clock_timestamp()+interval '30 days');
  DELETE FROM hon.assistant_oauth_tokens WHERE connection_id=c.id AND revoked_at<clock_timestamp()-interval '31 days';
  RETURN jsonb_build_object('ok',true,'connectionId',c.id,'expiresIn',3600,'scope',CASE WHEN c.allow_tasks THEN 'school.read tasks.write' ELSE 'school.read' END);
END $$;

-- ---------- grants ----------

DO $$ DECLARE r text; f text; BEGIN
  REVOKE ALL ON TABLE hon.contact_task_emails FROM PUBLIC;
  FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker','hon_communication_worker','hon_automation_worker') LOOP
    EXECUTE format('REVOKE ALL ON TABLE hon.contact_task_emails FROM %I',r); END LOOP;
  FOREACH f IN ARRAY ARRAY['hon.contact_task_assignee_ok(uuid,uuid,uuid)','hon.contact_task_assignees_json(uuid,uuid)',
    'hon.contact_work_json(uuid,uuid,uuid,uuid,boolean)','hon.guard_contact_task_email()','hon.contact_task_email_queue(uuid,uuid,text)',
    'hon.contact_task_set_assignee(uuid,uuid,uuid,uuid,integer,uuid,uuid,text)','hon.assign_school_contact_task(text,jsonb,uuid)',
    'hon.claim_contact_task_emails(integer,integer)','hon.record_contact_task_email_result(uuid,uuid,text,text)',
    'hon.assistant_task_tool(text,uuid,uuid,uuid,text,uuid,text,jsonb)','hon.assistant_tool_call(text,text,text,jsonb)',
    'hon.assistant_allowed_hosts()','hon.register_assistant_oauth_client(jsonb,text[])','hon.refresh_assistant_oauth_token(jsonb)'] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC',f);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker','hon_communication_worker','hon_automation_worker') LOOP
      EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I',f,r); END LOOP;
  END LOOP;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='hon_runtime') THEN
    GRANT EXECUTE ON FUNCTION hon.assign_school_contact_task(text,jsonb,uuid), hon.assistant_tool_call(text,text,text,jsonb),
      hon.register_assistant_oauth_client(jsonb,text[]), hon.refresh_assistant_oauth_token(jsonb) TO hon_runtime;
  END IF;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='hon_communication_worker') THEN
    GRANT EXECUTE ON FUNCTION hon.claim_contact_task_emails(integer,integer), hon.record_contact_task_email_result(uuid,uuid,text,text) TO hon_communication_worker;
  END IF;
END $$;

COMMIT;
