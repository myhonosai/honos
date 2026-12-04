BEGIN;

-- 0730 (coordinator 2026-12-03; first reserved as 0731): notes and follow-up tasks on any contact, shown on the contact card.
-- Owner (David, 2026-12-03, GoHighLevel audit answers): a fuller contact page; staff keep notes and tasks on a person, not only
-- on a lead (0079 follow-ups stay with leads). Notes: many per person, body 1-2000, author and time, pin to the top, removed
-- notes are kept as removed (never erased). Tasks: title, optional due time, priority, Open -> Done or Cancelled, Reopen, edit.
-- Authority is the 0217 people actor: people.read to read, people.read + people.update to write, paid access live, exact school.
-- Nothing is sent, charged or scheduled; no AI, automation, consent, billing or entitlement effect. Audit keeps values;
-- the outbox carries ids, versions and the action only.
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname=current_user AND (rolsuper OR rolbypassrls)
    AND rolname NOT IN ('hon_runtime','anon','authenticated','service_role')) THEN RAISE EXCEPTION 'Trusted migration owner required'; END IF;
END $$;

CREATE TABLE hon.contact_notes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL,
  school_id uuid NOT NULL,
  person_id uuid NOT NULL,
  body text NOT NULL CHECK (length(body) BETWEEN 1 AND 2000 AND body=btrim(body) AND body !~ '[\u0001-\u0008\u000b\u000c\u000e-\u001f\u007f]'),
  pinned boolean NOT NULL DEFAULT false,
  author_principal_id uuid NOT NULL REFERENCES hon.principals(id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  removed_at timestamptz,
  removed_by_principal_id uuid REFERENCES hon.principals(id) ON DELETE RESTRICT,
  version integer NOT NULL CHECK (version>=1),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CHECK ((removed_at IS NULL)=(removed_by_principal_id IS NULL)),
  CHECK (removed_at IS NULL OR NOT pinned),
  FOREIGN KEY (person_id,organization_id,school_id) REFERENCES hon.people(id,organization_id,school_id) ON DELETE RESTRICT
);
CREATE INDEX contact_notes_person ON hon.contact_notes(organization_id,school_id,person_id,created_at DESC);
CREATE TABLE hon.contact_tasks (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL,
  school_id uuid NOT NULL,
  person_id uuid NOT NULL,
  title text NOT NULL CHECK (length(title) BETWEEN 1 AND 120 AND title=btrim(title) AND title !~ '[[:cntrl:]]'),
  due_at timestamptz CHECK (due_at IS NULL OR (due_at>=timestamptz '2000-01-01T00:00:00Z' AND due_at<timestamptz '2100-01-01T00:00:00Z')),
  priority text NOT NULL CHECK (priority IN ('LOW','NORMAL','HIGH')),
  status text NOT NULL CHECK (status IN ('OPEN','DONE','CANCELLED')),
  created_by_principal_id uuid NOT NULL REFERENCES hon.principals(id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  closed_at timestamptz,
  closed_by_principal_id uuid REFERENCES hon.principals(id) ON DELETE RESTRICT,
  version integer NOT NULL CHECK (version>=1),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CHECK ((status='OPEN')=(closed_at IS NULL)), CHECK ((closed_at IS NULL)=(closed_by_principal_id IS NULL)),
  FOREIGN KEY (person_id,organization_id,school_id) REFERENCES hon.people(id,organization_id,school_id) ON DELETE RESTRICT
);
CREATE INDEX contact_tasks_person ON hon.contact_tasks(organization_id,school_id,person_id,status,due_at);
ALTER TABLE hon.contact_notes ENABLE ROW LEVEL SECURITY; ALTER TABLE hon.contact_notes FORCE ROW LEVEL SECURITY;
ALTER TABLE hon.contact_tasks ENABLE ROW LEVEL SECURITY; ALTER TABLE hon.contact_tasks FORCE ROW LEVEL SECURITY;
-- No policies: the definer functions below are the only data boundary. Rows are never deleted.
-- The one exception is 0459 sample data removal (D4): notes and tasks on a sample contact go with that contact, only inside the
-- removal transaction. Truncate and every real row stay refused.
CREATE FUNCTION hon.guard_contact_work_rows() RETURNS trigger LANGUAGE plpgsql VOLATILE SET search_path=pg_catalog,hon AS $$
BEGIN
  IF TG_OP='DELETE' AND hon.demo_data_removal_allows(TG_TABLE_NAME,to_jsonb(OLD)) THEN RETURN OLD; END IF; -- 0459 demo data removal
  RAISE EXCEPTION 'CONTACT_WORK_ROWS_ARE_KEPT' USING ERRCODE='42501';
END $$;
CREATE TRIGGER contact_notes_no_delete BEFORE DELETE ON hon.contact_notes FOR EACH ROW EXECUTE FUNCTION hon.guard_contact_work_rows();
CREATE TRIGGER contact_notes_no_truncate BEFORE TRUNCATE ON hon.contact_notes FOR EACH STATEMENT EXECUTE FUNCTION hon.guard_contact_work_rows();
CREATE TRIGGER contact_tasks_no_delete BEFORE DELETE ON hon.contact_tasks FOR EACH ROW EXECUTE FUNCTION hon.guard_contact_work_rows();
CREATE TRIGGER contact_tasks_no_truncate BEFORE TRUNCATE ON hon.contact_tasks FOR EACH STATEMENT EXECUTE FUNCTION hon.guard_contact_work_rows();

-- Read shape for one person of the school: notes still shown (pinned first, newest first, at most 100) and tasks (open first by due
-- time, then the latest closed; at most 100). Names are staff display names only.
CREATE FUNCTION hon.contact_work_json(p_org uuid,p_school uuid,p_person uuid,p_actor uuid,p_can_edit boolean) RETURNS jsonb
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
        'closedAt',CASE WHEN t.closed_at IS NULL THEN NULL ELSE to_char(t.closed_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') END)
        ORDER BY t.status='OPEN' DESC,t.due_at NULLS LAST,t.closed_at DESC NULLS LAST,t.created_at DESC,t.id)
      FROM (SELECT * FROM hon.contact_tasks x WHERE x.organization_id=p_org AND x.school_id=p_school AND x.person_id=p_person
        ORDER BY x.status='OPEN' DESC,x.due_at NULLS LAST,x.closed_at DESC NULLS LAST,x.created_at DESC,x.id LIMIT 100) t
      JOIN hon.principals c ON c.id=t.created_by_principal_id),'[]'::jsonb))
$$;

CREATE FUNCTION hon.read_school_contact_work(p_subject text,p_school uuid,p_person uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE actor uuid; v_org uuid;
BEGIN
  IF p_subject IS NULL OR p_school IS NULL OR p_person IS NULL THEN RAISE EXCEPTION 'PERSON_INPUT_INVALID' USING ERRCODE='22023'; END IF;
  actor:=hon.school_person_actor(p_subject,p_school,false);
  IF actor IS NULL THEN RAISE EXCEPTION 'PERSON_FORBIDDEN' USING ERRCODE='42501'; END IF;
  SELECT organization_id INTO v_org FROM hon.schools WHERE id=p_school;
  -- Exact school only: a person of another school or organization reads as missing.
  PERFORM 1 FROM hon.people WHERE id=p_person AND organization_id=v_org AND school_id=p_school;
  IF NOT FOUND THEN RAISE EXCEPTION 'PERSON_UNAVAILABLE' USING ERRCODE='P0002'; END IF;
  RETURN hon.contact_work_json(v_org,p_school,p_person,actor,hon.school_person_actor(p_subject,p_school,true) IS NOT NULL);
END $$;

-- The shared start of both commands: closed shape already checked by the caller; authority, people lock (0217 table order),
-- idempotency reservation (replay only while authority is current) and the exact-school person under FOR SHARE.
-- Returns the actor and organization, or the completed response to replay.
CREATE FUNCTION hon.contact_work_begin(p_subject text,p_school uuid,p_person uuid,p_key text,p_fp text,
  OUT actor uuid,OUT v_org uuid,OUT replay jsonb) RETURNS record
LANGUAGE plpgsql SET search_path=pg_catalog,hon AS $$
DECLARE prior hon.idempotency_records%ROWTYPE;
BEGIN
  actor:=hon.school_person_actor(p_subject,p_school,true);
  IF actor IS NULL THEN RAISE EXCEPTION 'PERSON_FORBIDDEN' USING ERRCODE='42501'; END IF;
  LOCK TABLE hon.people IN ROW EXCLUSIVE MODE;
  SELECT organization_id INTO v_org FROM hon.schools WHERE id=p_school;
  INSERT INTO hon.idempotency_records(organization_id,school_id,principal_id,idempotency_key,request_fingerprint,status,expires_at)
    VALUES(v_org,p_school,actor,p_key,p_fp,'IN_PROGRESS',now()+interval '24 hours')
    ON CONFLICT (organization_id,school_id,principal_id,idempotency_key) DO NOTHING;
  IF NOT FOUND THEN
    SELECT * INTO prior FROM hon.idempotency_records WHERE organization_id=v_org AND school_id=p_school AND principal_id=actor AND idempotency_key=p_key FOR UPDATE;
    IF prior.request_fingerprint<>p_fp THEN RAISE EXCEPTION 'PERSON_IDEMPOTENCY_CONFLICT' USING ERRCODE='23505'; END IF;
    IF prior.status<>'COMPLETED' OR prior.response_body IS NULL THEN RAISE EXCEPTION 'PERSON_BUSY' USING ERRCODE='55P03'; END IF;
    replay:=prior.response_body; RETURN;
  END IF;
  PERFORM 1 FROM hon.people WHERE id=p_person AND organization_id=v_org AND school_id=p_school FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'PERSON_UNAVAILABLE' USING ERRCODE='P0002'; END IF;
END $$;

-- Input: exactly schoolId, personId, action (ADD|PIN|UNPIN|REMOVE), noteId (null for ADD), expectedVersion (null for ADD), body
-- (ADD only; trimmed 1-2000). Order: shape -> authority/lock/idempotency/person -> note row FOR UPDATE -> version -> write ->
-- audit -> outbox -> completion -> authority decided again after the last write.
CREATE FUNCTION hon.change_school_contact_note(p_subject text,p_input jsonb,p_key uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE b record; v_school uuid; v_person uuid; v_action text; v_note uuid; v_version integer; v_body text; fp text; cur hon.contact_notes%ROWTYPE;
  before jsonb; after jsonb; result jsonb; v_request uuid:=gen_random_uuid(); v_key text:='people.note:'||p_key::text;
  uuid_re constant text:='^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$';
BEGIN
  IF p_subject IS NULL OR p_key IS NULL OR p_input IS NULL OR jsonb_typeof(p_input)<>'object'
    OR (SELECT array_agg(k ORDER BY k) FROM jsonb_object_keys(p_input) k) IS DISTINCT FROM ARRAY['action','body','expectedVersion','noteId','personId','schoolId']
    OR jsonb_typeof(p_input->'schoolId') IS DISTINCT FROM 'string' OR p_input->>'schoolId' !~ uuid_re
    OR jsonb_typeof(p_input->'personId') IS DISTINCT FROM 'string' OR p_input->>'personId' !~ uuid_re
    OR jsonb_typeof(p_input->'action') IS DISTINCT FROM 'string' OR p_input->>'action' NOT IN ('ADD','PIN','UNPIN','REMOVE') THEN
    RAISE EXCEPTION 'PERSON_INPUT_INVALID' USING ERRCODE='22023'; END IF;
  v_action:=p_input->>'action';
  IF v_action='ADD' THEN
    IF jsonb_typeof(p_input->'noteId')<>'null' OR jsonb_typeof(p_input->'expectedVersion')<>'null' OR jsonb_typeof(p_input->'body') IS DISTINCT FROM 'string' THEN
      RAISE EXCEPTION 'PERSON_INPUT_INVALID' USING ERRCODE='22023'; END IF;
    v_body:=btrim(p_input->>'body');
    IF length(v_body) NOT BETWEEN 1 AND 2000 OR v_body ~ '[\u0001-\u0008\u000b\u000c\u000e-\u001f\u007f]' THEN RAISE EXCEPTION 'PERSON_INPUT_INVALID' USING ERRCODE='22023'; END IF;
  ELSE
    IF jsonb_typeof(p_input->'noteId') IS DISTINCT FROM 'string' OR p_input->>'noteId' !~ uuid_re OR jsonb_typeof(p_input->'body')<>'null'
      OR jsonb_typeof(p_input->'expectedVersion') IS DISTINCT FROM 'number' OR p_input->>'expectedVersion' !~ '^[1-9][0-9]{0,8}$' THEN
      RAISE EXCEPTION 'PERSON_INPUT_INVALID' USING ERRCODE='22023'; END IF;
    v_note:=(p_input->>'noteId')::uuid; v_version:=(p_input->>'expectedVersion')::integer;
  END IF;
  v_school:=(p_input->>'schoolId')::uuid; v_person:=(p_input->>'personId')::uuid;
  fp:=encode(sha256(convert_to('CONTACT_NOTE:'||jsonb_build_object('schoolId',v_school,'personId',v_person,'action',v_action,'noteId',v_note,
    'expectedVersion',v_version,'body',v_body)::text,'UTF8')),'hex');
  b:=hon.contact_work_begin(p_subject,v_school,v_person,v_key,fp);
  IF b.replay IS NOT NULL THEN
    IF hon.school_person_actor(p_subject,v_school,true) IS NULL THEN RAISE EXCEPTION 'PERSON_FORBIDDEN' USING ERRCODE='42501'; END IF;
    RETURN b.replay;
  END IF;

  IF v_action='ADD' THEN
    INSERT INTO hon.contact_notes(organization_id,school_id,person_id,body,author_principal_id,version)
      VALUES(b.v_org,v_school,v_person,v_body,b.actor,1) RETURNING * INTO cur;
    before:=NULL;
  ELSE
    SELECT * INTO cur FROM hon.contact_notes WHERE id=v_note AND organization_id=b.v_org AND school_id=v_school AND person_id=v_person AND removed_at IS NULL FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'CONTACT_NOTE_UNAVAILABLE' USING ERRCODE='P0002'; END IF;
    IF cur.version<>v_version THEN RAISE EXCEPTION 'PERSON_VERSION_CONFLICT' USING ERRCODE='40001'; END IF;
    IF (v_action='PIN' AND cur.pinned) OR (v_action='UNPIN' AND NOT cur.pinned) THEN RAISE EXCEPTION 'PERSON_UNCHANGED' USING ERRCODE='22023'; END IF;
    before:=jsonb_build_object('pinned',cur.pinned,'removed',false,'version',cur.version);
    UPDATE hon.contact_notes SET pinned=CASE v_action WHEN 'PIN' THEN true ELSE false END,
      removed_at=CASE WHEN v_action='REMOVE' THEN clock_timestamp() END, removed_by_principal_id=CASE WHEN v_action='REMOVE' THEN b.actor END,
      version=version+1, updated_at=clock_timestamp() WHERE id=v_note RETURNING * INTO cur;
  END IF;
  after:=jsonb_build_object('action',v_action,'pinned',cur.pinned,'removed',cur.removed_at IS NOT NULL,'version',cur.version)
    ||CASE WHEN v_action='ADD' THEN jsonb_build_object('body',cur.body) ELSE '{}'::jsonb END;
  INSERT INTO hon.audit_events(organization_id,school_id,actor_principal_id,source,action_code,entity_type,entity_id,prior_state,next_state,result,request_id,correlation_id,occurred_at)
    VALUES(b.v_org,v_school,b.actor,'HUMAN_UI','people.note.'||lower(v_action),'CONTACT_NOTE',cur.id,before,after,'SUCCEEDED',v_request,v_request,clock_timestamp());
  INSERT INTO hon.outbox_events(id,organization_id,school_id,event_type,schema_version,aggregate_type,aggregate_id,aggregate_version,correlation_id,causation_id,payload)
    VALUES(gen_random_uuid(),b.v_org,v_school,'people.contact_note.changed',1,'CONTACT_NOTE',cur.id,cur.version,v_request,v_request,
      jsonb_build_object('personId',v_person,'noteId',cur.id,'version',cur.version,'action',v_action));
  result:=jsonb_build_object('noteId',cur.id,'work',hon.contact_work_json(b.v_org,v_school,v_person,b.actor,true));
  UPDATE hon.idempotency_records SET status='COMPLETED',response_status=200,response_body=result
    WHERE organization_id=b.v_org AND school_id=v_school AND principal_id=b.actor AND idempotency_key=v_key;
  IF hon.school_person_actor(p_subject,v_school,true) IS DISTINCT FROM b.actor THEN RAISE EXCEPTION 'PERSON_FORBIDDEN' USING ERRCODE='42501'; END IF;
  RETURN result;
END $$;

-- Input: exactly schoolId, personId, action (ADD|EDIT|DONE|REOPEN|CANCEL), taskId and expectedVersion (null for ADD), title,
-- dueAt (UTC instant or null) and priority (ADD and EDIT only; null otherwise).
CREATE FUNCTION hon.change_school_contact_task(p_subject text,p_input jsonb,p_key uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE b record; v_school uuid; v_person uuid; v_action text; v_task uuid; v_version integer; v_title text; v_due timestamptz; v_priority text;
  fp text; cur hon.contact_tasks%ROWTYPE; before jsonb; after jsonb; result jsonb; v_request uuid:=gen_random_uuid(); v_key text:='people.task:'||p_key::text;
  uuid_re constant text:='^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$';
  utc_re constant text:='^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}\.[0-9]{3}Z$';
BEGIN
  IF p_subject IS NULL OR p_key IS NULL OR p_input IS NULL OR jsonb_typeof(p_input)<>'object'
    OR (SELECT array_agg(k ORDER BY k) FROM jsonb_object_keys(p_input) k) IS DISTINCT FROM ARRAY['action','dueAt','expectedVersion','personId','priority','schoolId','taskId','title']
    OR jsonb_typeof(p_input->'schoolId') IS DISTINCT FROM 'string' OR p_input->>'schoolId' !~ uuid_re
    OR jsonb_typeof(p_input->'personId') IS DISTINCT FROM 'string' OR p_input->>'personId' !~ uuid_re
    OR jsonb_typeof(p_input->'action') IS DISTINCT FROM 'string' OR p_input->>'action' NOT IN ('ADD','EDIT','DONE','REOPEN','CANCEL') THEN
    RAISE EXCEPTION 'PERSON_INPUT_INVALID' USING ERRCODE='22023'; END IF;
  v_action:=p_input->>'action';
  IF v_action='ADD' THEN
    IF jsonb_typeof(p_input->'taskId')<>'null' OR jsonb_typeof(p_input->'expectedVersion')<>'null' THEN RAISE EXCEPTION 'PERSON_INPUT_INVALID' USING ERRCODE='22023'; END IF;
  ELSE
    IF jsonb_typeof(p_input->'taskId') IS DISTINCT FROM 'string' OR p_input->>'taskId' !~ uuid_re
      OR jsonb_typeof(p_input->'expectedVersion') IS DISTINCT FROM 'number' OR p_input->>'expectedVersion' !~ '^[1-9][0-9]{0,8}$' THEN
      RAISE EXCEPTION 'PERSON_INPUT_INVALID' USING ERRCODE='22023'; END IF;
    v_task:=(p_input->>'taskId')::uuid; v_version:=(p_input->>'expectedVersion')::integer;
  END IF;
  IF v_action IN ('ADD','EDIT') THEN
    IF jsonb_typeof(p_input->'title') IS DISTINCT FROM 'string' OR jsonb_typeof(p_input->'priority') IS DISTINCT FROM 'string'
      OR p_input->>'priority' NOT IN ('LOW','NORMAL','HIGH') OR jsonb_typeof(p_input->'dueAt') NOT IN ('string','null')
      OR (jsonb_typeof(p_input->'dueAt')='string' AND p_input->>'dueAt' !~ utc_re) THEN RAISE EXCEPTION 'PERSON_INPUT_INVALID' USING ERRCODE='22023'; END IF;
    v_title:=btrim(p_input->>'title'); v_priority:=p_input->>'priority';
    IF length(v_title) NOT BETWEEN 1 AND 120 OR v_title ~ '[[:cntrl:]]' THEN RAISE EXCEPTION 'PERSON_INPUT_INVALID' USING ERRCODE='22023'; END IF;
    IF jsonb_typeof(p_input->'dueAt')='string' THEN
      BEGIN v_due:=(p_input->>'dueAt')::timestamptz; EXCEPTION WHEN others THEN RAISE EXCEPTION 'PERSON_INPUT_INVALID' USING ERRCODE='22023'; END;
      IF v_due<timestamptz '2000-01-01T00:00:00Z' OR v_due>=timestamptz '2100-01-01T00:00:00Z'
        OR to_char(v_due AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')<>p_input->>'dueAt' THEN RAISE EXCEPTION 'PERSON_INPUT_INVALID' USING ERRCODE='22023'; END IF;
    END IF;
  ELSIF jsonb_typeof(p_input->'title')<>'null' OR jsonb_typeof(p_input->'dueAt')<>'null' OR jsonb_typeof(p_input->'priority')<>'null' THEN
    RAISE EXCEPTION 'PERSON_INPUT_INVALID' USING ERRCODE='22023';
  END IF;
  v_school:=(p_input->>'schoolId')::uuid; v_person:=(p_input->>'personId')::uuid;
  fp:=encode(sha256(convert_to('CONTACT_TASK:'||jsonb_build_object('schoolId',v_school,'personId',v_person,'action',v_action,'taskId',v_task,
    'expectedVersion',v_version,'title',v_title,'dueAt',p_input->'dueAt','priority',v_priority)::text,'UTF8')),'hex');
  b:=hon.contact_work_begin(p_subject,v_school,v_person,v_key,fp);
  IF b.replay IS NOT NULL THEN
    IF hon.school_person_actor(p_subject,v_school,true) IS NULL THEN RAISE EXCEPTION 'PERSON_FORBIDDEN' USING ERRCODE='42501'; END IF;
    RETURN b.replay;
  END IF;

  IF v_action='ADD' THEN
    INSERT INTO hon.contact_tasks(organization_id,school_id,person_id,title,due_at,priority,status,created_by_principal_id,version)
      VALUES(b.v_org,v_school,v_person,v_title,v_due,v_priority,'OPEN',b.actor,1) RETURNING * INTO cur;
    before:=NULL;
  ELSE
    SELECT * INTO cur FROM hon.contact_tasks WHERE id=v_task AND organization_id=b.v_org AND school_id=v_school AND person_id=v_person FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'CONTACT_TASK_UNAVAILABLE' USING ERRCODE='P0002'; END IF;
    IF cur.version<>v_version THEN RAISE EXCEPTION 'PERSON_VERSION_CONFLICT' USING ERRCODE='40001'; END IF;
    IF (v_action IN ('EDIT','DONE','CANCEL') AND cur.status<>'OPEN') OR (v_action='REOPEN' AND cur.status='OPEN')
      OR (v_action='EDIT' AND cur.title=v_title AND cur.due_at IS NOT DISTINCT FROM v_due AND cur.priority=v_priority) THEN
      RAISE EXCEPTION 'PERSON_UNCHANGED' USING ERRCODE='22023'; END IF;
    before:=jsonb_build_object('title',cur.title,'dueAt',cur.due_at,'priority',cur.priority,'status',cur.status,'version',cur.version);
    UPDATE hon.contact_tasks SET
      title=CASE WHEN v_action='EDIT' THEN v_title ELSE title END, due_at=CASE WHEN v_action='EDIT' THEN v_due ELSE due_at END,
      priority=CASE WHEN v_action='EDIT' THEN v_priority ELSE priority END,
      status=CASE v_action WHEN 'DONE' THEN 'DONE' WHEN 'CANCEL' THEN 'CANCELLED' WHEN 'REOPEN' THEN 'OPEN' ELSE status END,
      closed_at=CASE WHEN v_action IN ('DONE','CANCEL') THEN clock_timestamp() WHEN v_action='REOPEN' THEN NULL ELSE closed_at END,
      closed_by_principal_id=CASE WHEN v_action IN ('DONE','CANCEL') THEN b.actor WHEN v_action='REOPEN' THEN NULL ELSE closed_by_principal_id END,
      version=version+1, updated_at=clock_timestamp() WHERE id=v_task RETURNING * INTO cur;
  END IF;
  after:=jsonb_build_object('action',v_action,'title',cur.title,'dueAt',cur.due_at,'priority',cur.priority,'status',cur.status,'version',cur.version);
  INSERT INTO hon.audit_events(organization_id,school_id,actor_principal_id,source,action_code,entity_type,entity_id,prior_state,next_state,result,request_id,correlation_id,occurred_at)
    VALUES(b.v_org,v_school,b.actor,'HUMAN_UI','people.task.'||lower(v_action),'CONTACT_TASK',cur.id,before,after,'SUCCEEDED',v_request,v_request,clock_timestamp());
  INSERT INTO hon.outbox_events(id,organization_id,school_id,event_type,schema_version,aggregate_type,aggregate_id,aggregate_version,correlation_id,causation_id,payload)
    VALUES(gen_random_uuid(),b.v_org,v_school,'people.contact_task.changed',1,'CONTACT_TASK',cur.id,cur.version,v_request,v_request,
      jsonb_build_object('personId',v_person,'taskId',cur.id,'version',cur.version,'action',v_action,'status',cur.status));
  result:=jsonb_build_object('taskId',cur.id,'work',hon.contact_work_json(b.v_org,v_school,v_person,b.actor,true));
  UPDATE hon.idempotency_records SET status='COMPLETED',response_status=200,response_body=result
    WHERE organization_id=b.v_org AND school_id=v_school AND principal_id=b.actor AND idempotency_key=v_key;
  IF hon.school_person_actor(p_subject,v_school,true) IS DISTINCT FROM b.actor THEN RAISE EXCEPTION 'PERSON_FORBIDDEN' USING ERRCODE='42501'; END IF;
  RETURN result;
END $$;

COMMENT ON FUNCTION hon.change_school_contact_note(text,jsonb,uuid) IS
'Only a direct human with people.read + people.update at the exact school while paid access is live: add, pin, unpin or remove (kept, never erased) a note on one person. Nothing is sent.';
COMMENT ON FUNCTION hon.change_school_contact_task(text,jsonb,uuid) IS
'Only a direct human with people.read + people.update at the exact school while paid access is live: add, edit, finish, cancel or reopen a follow-up task on one person. Nothing is sent or scheduled.';

-- Deny first, then exactly the three entry points for the runtime role; the tables have no runtime privilege.
DO $$ DECLARE r text; f text; t text;
  entry text[]:=ARRAY['hon.read_school_contact_work(text,uuid,uuid)','hon.change_school_contact_note(text,jsonb,uuid)','hon.change_school_contact_task(text,jsonb,uuid)'];
  fns text[]:=ARRAY['hon.guard_contact_work_rows()','hon.contact_work_json(uuid,uuid,uuid,uuid,boolean)','hon.contact_work_begin(text,uuid,uuid,text,text)']||entry; BEGIN
  FOREACH f IN ARRAY fns LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC',f);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker','hon_communication_worker','hon_automation_worker') LOOP
      EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I',f,r); END LOOP;
  END LOOP;
  FOREACH t IN ARRAY ARRAY['hon.contact_notes','hon.contact_tasks'] LOOP
    EXECUTE format('REVOKE ALL ON TABLE %s FROM PUBLIC',t);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker','hon_communication_worker','hon_automation_worker') LOOP
      EXECUTE format('REVOKE ALL ON TABLE %s FROM %I',t,r); END LOOP;
  END LOOP;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='hon_runtime') THEN
    FOREACH f IN ARRAY entry LOOP EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO hon_runtime',f); END LOOP;
  END IF;
END $$;

COMMIT;
