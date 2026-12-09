BEGIN;

-- 0770 (coordinator 2026-12-08; #807 review follow-ups, before switch-on). Doc: docs/architecture/OUTSIDE_AI_ASSISTANTS.md
-- ("0770 spec"). The HON-guided chat setup in the same PR is web only.
-- 1. Queueing a task email first marks any still-QUEUED email for that task SKIPPED (REASSIGNED), so reassigning
--    A -> B -> A -> B never queues two emails to B.
-- 2. list_staff names staff members, so it is answered only on connections where the owner allowed task changes (the
--    same gate as create_task / update_task / assign_task); read-only connections get TASKS_NOT_ALLOWED.
-- Function bodies only: no table, grant or ACL change (CREATE OR REPLACE keeps each function's privileges).
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname=current_user AND (rolsuper OR rolbypassrls)
    AND rolname NOT IN ('hon_runtime','anon','authenticated','service_role')) THEN RAISE EXCEPTION 'Trusted migration owner required'; END IF;
  IF to_regprocedure('hon.contact_task_email_queue(uuid,uuid,text)') IS NULL OR to_regprocedure('hon.assistant_task_tool(text,uuid,uuid,uuid,text,uuid,text,jsonb)') IS NULL THEN
    RAISE EXCEPTION '0770 requires 0769'; END IF;
END $$;

-- ---------- 1. one queued email per task ----------

-- Queue the email for a fresh assignment, unless the assignee is the one assigning (nobody emails themselves). An email
-- still waiting for an earlier assignment of the same task is skipped first (REASSIGNED), whoever it was for.
CREATE OR REPLACE FUNCTION hon.contact_task_email_queue(p_task uuid,p_actor uuid,p_assistant_label text) RETURNS void
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
  UPDATE hon.contact_task_emails SET status='SKIPPED', skip_reason='REASSIGNED', updated_at=now() WHERE task_id=p_task AND status='QUEUED';
  INSERT INTO hon.contact_task_emails(organization_id,school_id,task_id,assignee_principal_id,assigned_by_principal_id,assistant_label,status)
  SELECT t.organization_id,t.school_id,t.id,t.assigned_to_principal_id,p_actor,p_assistant_label,'QUEUED' FROM hon.contact_tasks t
  WHERE t.id=p_task AND t.assigned_to_principal_id IS NOT NULL AND t.assigned_to_principal_id<>p_actor
$$;

-- ---------- 2. list_staff only with task changes allowed ----------

-- The 0769 tool call; list_staff, create_task, update_task and assign_task only when the owner allowed task changes;
-- list_tasks shows the assignee. Every refusal is still logged and counted.
CREATE OR REPLACE FUNCTION hon.assistant_tool_call(p_kind text, p_hash text, p_tool text, p_args jsonb) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE c hon.assistant_connections%ROWTYPE; v_id uuid; v_min timestamptz; v_day timestamptz; m integer; d integer; v_school uuid; v_name text; tz text;
  args jsonb; allowed text[]; result jsonb; n integer; v_detail text; v_write boolean:=p_tool IN ('create_task','update_task','assign_task');
  v_tasks boolean:=p_tool IN ('list_staff','create_task','update_task','assign_task');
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
  IF v_tasks AND NOT c.allow_tasks THEN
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

COMMIT;
