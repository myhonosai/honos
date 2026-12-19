BEGIN;

-- Contact duplicates and a fuller merge (0794, allocated by the coordinator 2026-12-15). Owner (David, 2026-12-15) approved
-- Manus CRM gap item 4: "Duplicate finder on Contacts, plus merge that carries memberships, attendance, payments and messages
-- to the kept person." Read as (stated in the thread): the finder lists likely duplicates and suggests keeping the person
-- who already holds the student record, memberships and payments, so that history (attendance, billing, receipts, which are
-- immutable evidence and are never rewritten) stays where it is and the duplicate's live links move onto it with the 0523
-- merge. The merge now also carries the duplicate's messages, notes and tasks, and copies the tags and contact field values
-- the kept person does not have. A person whose own student record or memberships would have to move is still refused
-- (MERGED_HAS_STUDENT_RECORD / MERGED_HAS_MEMBERSHIPS): the screen offers to keep that person instead.
-- Spec: docs/architecture/SCHOOL_CONTACT_DUPLICATES.md.
--   D1  hon.read_school_contact_duplicates(subject, {}) (people.merge, the 0523 admin actor): groups of 2-10 current
--       (not archived) contacts of the session school sharing an email (case ignored), a mobile number, or a full name
--       (trimmed, case ignored), at most 100 groups, each with the reason, a suggested person to keep and facts per person
--       (student record, current memberships, open leads, created). A name group with the same people as an email or
--       mobile group is left out; a group whose every pair was dismissed is left out.
--   D2  hon.school_contact_duplicate_dismissals: "not a duplicate" pairs (person_low < person_high), written by
--       hon.dismiss_school_contact_duplicate(subject, {personIds:[a,b]}, key, request, correlation) (people.merge,
--       idempotent per actor and key, audit + v1 outbox). Never updated; a pair is dismissed once.
--   D3  hon.school_contact_merge_plan / hon.merge_school_contacts (0523) also move B's messages (recipient), notes and
--       tasks to A, and copy B's tags A lacks (up to A's 20-tag limit, in tag order, each with an ADDED tag event) and B's
--       contact field values for fields A has no value for. The plan's moves gain messages, notes, tasks, tags,
--       fieldValues; stays keeps consents only (messages now move). Everything else of 0523 is unchanged.
--   D4  The dismissal table is private (forced RLS, no runtime privilege); the runtime gains EXECUTE on the two new entry points.
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname=current_user AND (rolsuper OR rolbypassrls)
    AND rolname NOT IN ('hon_runtime','anon','authenticated','service_role')) THEN RAISE EXCEPTION 'Trusted migration owner required'; END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname='hon_runtime' AND (rolsuper OR rolbypassrls OR rolcreaterole OR rolcreatedb OR rolinherit OR rolreplication)) THEN
    RAISE EXCEPTION 'Contact duplicates require a restricted runtime'; END IF;
  IF to_regprocedure('hon.merge_school_contacts(text,jsonb,text,uuid,uuid)') IS NULL OR to_regclass('hon.school_contact_field_values') IS NULL
    OR to_regclass('hon.contact_tags') IS NULL OR to_regclass('hon.contact_tasks') IS NULL OR to_regclass('hon.contact_notes') IS NULL THEN
    RAISE EXCEPTION '0794 requires 0523, 0793 and the contact notes, tasks and tags'; END IF;
END $$;

-- D2
CREATE TABLE hon.school_contact_duplicate_dismissals (
  organization_id uuid NOT NULL,
  school_id uuid NOT NULL,
  person_low uuid NOT NULL,
  person_high uuid NOT NULL,
  dismissed_by_principal_id uuid NOT NULL REFERENCES hon.principals(id) ON DELETE RESTRICT,
  dismissed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (person_low, person_high),
  CHECK (person_low < person_high),
  FOREIGN KEY (person_low, organization_id, school_id) REFERENCES hon.people(id, organization_id, school_id) ON DELETE RESTRICT,
  FOREIGN KEY (person_high, organization_id, school_id) REFERENCES hon.people(id, organization_id, school_id) ON DELETE RESTRICT
);
CREATE INDEX school_contact_duplicate_dismissals_school ON hon.school_contact_duplicate_dismissals (organization_id, school_id);
ALTER TABLE hon.school_contact_duplicate_dismissals ENABLE ROW LEVEL SECURITY;
ALTER TABLE hon.school_contact_duplicate_dismissals FORCE ROW LEVEL SECURITY;
CREATE FUNCTION hon.guard_school_contact_duplicate_dismissal() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog, hon AS $$
BEGIN RAISE EXCEPTION 'School contact duplicate dismissals are never changed or removed' USING ERRCODE='55000'; END $$;
CREATE TRIGGER guarded BEFORE UPDATE OR DELETE ON hon.school_contact_duplicate_dismissals FOR EACH ROW EXECUTE FUNCTION hon.guard_school_contact_duplicate_dismissal();
CREATE TRIGGER no_truncate BEFORE TRUNCATE ON hon.school_contact_duplicate_dismissals FOR EACH STATEMENT EXECUTE FUNCTION hon.guard_school_contact_duplicate_dismissal();

-- D1: one person as the finder shows them (private).
CREATE FUNCTION hon.school_contact_duplicate_person(org uuid, school uuid, pid uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog, hon AS $$
  SELECT jsonb_build_object('personId', p.id, 'version', p.version, 'givenName', p.given_name, 'familyName', p.family_name,
    'email', p.email::text, 'phoneE164', p.phone_e164, 'createdAt', to_char(p.created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
    'student', EXISTS(SELECT 1 FROM hon.student_profiles s WHERE s.organization_id=org AND s.school_id=school AND s.person_id=p.id),
    'memberships', (SELECT count(*) FROM hon.memberships m WHERE m.organization_id=org AND m.school_id=school AND m.participant_person_id=p.id
      AND m.state IN ('DRAFT','ACTIVE','FROZEN','CANCELLATION_PENDING'))::integer,
    'openLeads', (SELECT count(*) FROM hon.crm_leads l WHERE l.organization_id=org AND l.school_id=school AND l.primary_person_id=p.id AND l.status='OPEN')::integer)
  FROM hon.people p WHERE p.id=pid AND p.organization_id=org AND p.school_id=school
$$;

-- D1
CREATE FUNCTION hon.read_school_contact_duplicates(p_subject text, p_input jsonb) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog, hon AS $$
DECLARE org uuid:=hon.current_organization_id(); school uuid:=hon.current_school_id(); actor uuid; groups jsonb;
BEGIN
  IF jsonb_typeof(p_input) IS DISTINCT FROM 'object' OR p_input<>'{}'::jsonb THEN RAISE EXCEPTION 'VALIDATION_FAILED' USING ERRCODE='22023'; END IF;
  actor:=hon.require_school_contact_admin(p_subject,'people.merge');
  WITH live AS (
    SELECT p.id, p.created_at, lower(p.email::text) AS email_key, p.phone_e164 AS phone_key,
      nullif(lower(regexp_replace(btrim(p.given_name),'\s+',' ','g'))||' '||lower(regexp_replace(btrim(p.family_name),'\s+',' ','g')),' ') AS name_key
    FROM hon.people p
    WHERE p.organization_id=org AND p.school_id=school
      AND NOT EXISTS(SELECT 1 FROM hon.school_contact_archives a WHERE a.person_id=p.id AND a.restored_at IS NULL)
      AND NOT hon.demo_data_is_demo('people',p.id)  -- sample-data people are never offered as duplicates
  ), keyed AS (
    SELECT 'EMAIL' AS reason, 1 AS rank, email_key AS k, id, created_at FROM live WHERE email_key IS NOT NULL
    UNION ALL SELECT 'PHONE', 2, phone_key, id, created_at FROM live WHERE phone_key IS NOT NULL
    UNION ALL SELECT 'NAME', 3, name_key, id, created_at FROM live WHERE name_key IS NOT NULL AND length(name_key)>=3
  ), grouped AS (
    SELECT reason, rank, k, (array_agg(id ORDER BY created_at, id))[1:10] AS ids, max(created_at) AS newest
    FROM keyed GROUP BY reason, rank, k HAVING count(*) BETWEEN 2 AND 50
  ), sets AS (
    SELECT g.*, (SELECT array_agg(x ORDER BY x) FROM unnest(g.ids) x) AS id_set FROM grouped g
  ), kept AS (
    SELECT s.* FROM sets s
    WHERE NOT EXISTS(SELECT 1 FROM sets o WHERE o.rank<s.rank AND o.id_set=s.id_set)
      AND EXISTS(SELECT 1 FROM unnest(s.ids) a, unnest(s.ids) b WHERE a<b
        AND NOT EXISTS(SELECT 1 FROM hon.school_contact_duplicate_dismissals d WHERE d.organization_id=org AND d.school_id=school AND d.person_low=a AND d.person_high=b))
    ORDER BY s.rank, s.newest DESC, s.k LIMIT 100
  ), shown AS (
    SELECT k.reason, k.rank, k.newest, k.k,
      (SELECT jsonb_agg(hon.school_contact_duplicate_person(org,school,x) ORDER BY o) FROM unnest(k.ids) WITH ORDINALITY u(x,o)) AS people
    FROM kept k
  )
  SELECT coalesce(jsonb_agg(jsonb_build_object('reason',s.reason,'people',s.people,
      -- Keep the person who holds the student record, then current memberships, then open leads, then the oldest.
      'suggestedKeepPersonId',(SELECT e->'personId' FROM jsonb_array_elements(s.people) WITH ORDINALITY q(e,o)
        ORDER BY (e->>'student')::boolean DESC, (e->>'memberships')::integer DESC, (e->>'openLeads')::integer DESC, o LIMIT 1))
    ORDER BY s.rank, s.newest DESC, s.k),'[]'::jsonb) INTO groups FROM shown s;
  IF hon.require_school_contact_admin(p_subject,'people.merge') IS DISTINCT FROM actor THEN RAISE EXCEPTION 'SCHOOL_CONTACT_ADMIN_FORBIDDEN' USING ERRCODE='42501'; END IF;
  RETURN jsonb_build_object('groups',groups);
END $$;

-- D2
CREATE FUNCTION hon.dismiss_school_contact_duplicate(p_subject text, p_input jsonb, key text, request uuid, correlation uuid) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog, hon AS $$
DECLARE org uuid:=hon.current_organization_id(); school uuid:=hon.current_school_id(); actor uuid; prior jsonb; a uuid; b uuid; lo uuid; hi uuid;
  result jsonb; added boolean; uuid_re constant text:='^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$';
BEGIN
  IF jsonb_typeof(p_input) IS DISTINCT FROM 'object' OR (SELECT array_agg(x ORDER BY x) FROM jsonb_object_keys(p_input) x) IS DISTINCT FROM ARRAY['personIds']
    OR jsonb_typeof(p_input->'personIds') IS DISTINCT FROM 'array' OR jsonb_array_length(p_input->'personIds')<>2
    OR jsonb_typeof(p_input->'personIds'->0) IS DISTINCT FROM 'string' OR p_input->'personIds'->>0 !~ uuid_re
    OR jsonb_typeof(p_input->'personIds'->1) IS DISTINCT FROM 'string' OR p_input->'personIds'->>1 !~ uuid_re
    OR p_input->'personIds'->>0 = p_input->'personIds'->>1
    OR NOT hon.membership_command_args_ok(p_subject,key,request,correlation) OR key ~ '[[:cntrl:]]' THEN
    RAISE EXCEPTION 'VALIDATION_FAILED' USING ERRCODE='22023'; END IF;
  a:=(p_input->'personIds'->>0)::uuid; b:=(p_input->'personIds'->>1)::uuid;
  lo:=least(a,b); hi:=greatest(a,b);
  actor:=hon.require_school_contact_admin(p_subject,'people.merge');
  prior:=hon.school_contact_admin_begin(actor,key,encode(sha256(convert_to('school_contact.duplicate.dismiss:'||lo||':'||hi,'UTF8')),'hex'));
  IF prior IS NOT NULL THEN
    IF hon.require_school_contact_admin(p_subject,'people.merge') IS DISTINCT FROM actor THEN RAISE EXCEPTION 'SCHOOL_CONTACT_ADMIN_FORBIDDEN' USING ERRCODE='42501'; END IF;
    RETURN jsonb_build_object('receipt',prior,'replayed',true);
  END IF;
  IF (SELECT count(*) FROM hon.people x WHERE x.id IN (lo,hi) AND x.organization_id=org AND x.school_id=school)<>2 THEN
    RAISE EXCEPTION 'SCHOOL_CONTACT_NOT_FOUND' USING ERRCODE='P0002'; END IF;
  INSERT INTO hon.school_contact_duplicate_dismissals(organization_id,school_id,person_low,person_high,dismissed_by_principal_id)
    VALUES(org,school,lo,hi,actor) ON CONFLICT (person_low,person_high) DO NOTHING RETURNING true INTO added;
  result:=jsonb_build_object('personIds',jsonb_build_array(lo,hi),'dismissed',true);
  -- An already dismissed pair answers the same, with no second audit or event.
  IF coalesce(added,false) THEN
  INSERT INTO hon.audit_events(organization_id,school_id,actor_principal_id,source,action_code,entity_type,entity_id,prior_state,next_state,result,request_id,correlation_id)
    VALUES(org,school,actor,'HUMAN_UI','people.duplicate.dismiss','PERSON',lo,NULL,result,'SUCCEEDED',request,correlation);
  INSERT INTO hon.outbox_events(organization_id,school_id,event_type,schema_version,aggregate_type,aggregate_id,aggregate_version,correlation_id,causation_id,payload)
    VALUES(org,school,'people.duplicate_dismissed',1,'PERSON',lo,1,correlation,request,result);
  END IF;
  UPDATE hon.idempotency_records SET status='COMPLETED',response_status=200,response_body=result
    WHERE organization_id=org AND school_id=school AND principal_id=actor AND idempotency_key=key;
  IF hon.require_school_contact_admin(p_subject,'people.merge') IS DISTINCT FROM actor THEN RAISE EXCEPTION 'SCHOOL_CONTACT_ADMIN_FORBIDDEN' USING ERRCODE='42501'; END IF;
  RETURN jsonb_build_object('receipt',result,'replayed',false);
END $$;

-- D3: the 0523 plan and merge, extended (same signatures, owners and grants).
CREATE OR REPLACE FUNCTION hon.school_contact_merge_plan(org uuid, school uuid, keep uuid, mrg uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
  SELECT jsonb_build_object(
    'blockers', to_jsonb(array_remove(ARRAY[
      CASE WHEN keep=mrg THEN 'SAME_PERSON' END,
      -- Sample-data people (0459) never take part in a merge: their rows are removed with the sample data, and 0459 only
      -- refuses INSERTs that point at them, so moving real messages, leads, notes or tasks onto one would send or lose them.
      CASE WHEN hon.demo_data_is_demo('people',keep) OR hon.demo_data_is_demo('people',mrg) THEN 'DEMO_CONTACT' END,
      CASE WHEN EXISTS(SELECT 1 FROM hon.school_contact_archives a WHERE a.person_id IN (keep,mrg) AND a.organization_id=org AND a.school_id=school AND a.restored_at IS NULL)
        THEN 'CONTACT_ARCHIVED' END,
      CASE WHEN EXISTS(SELECT 1 FROM hon.student_profiles s WHERE s.organization_id=org AND s.school_id=school AND s.person_id=mrg) THEN 'MERGED_HAS_STUDENT_RECORD' END,
      CASE WHEN EXISTS(SELECT 1 FROM hon.memberships x WHERE x.organization_id=org AND x.school_id=school AND x.participant_person_id=mrg) THEN 'MERGED_HAS_MEMBERSHIPS' END,
      CASE WHEN EXISTS(SELECT 1 FROM hon.crm_lead_registration_conversions c WHERE c.organization_id=org AND c.school_id=school AND c.original_contact_person_id=mrg)
        OR EXISTS(SELECT 1 FROM hon.guardian_child_registration_receipts g WHERE g.organization_id=org AND g.school_id=school AND mrg IN (g.guardian_person_id,g.child_person_id))
        OR EXISTS(SELECT 1 FROM hon.crm_guardian_child_enrolled_children e WHERE e.organization_id=org AND e.school_id=school AND mrg IN (e.guardian_person_id,e.child_person_id))
        OR EXISTS(SELECT 1 FROM hon.crm_guardian_child_payer_designations d WHERE d.organization_id=org AND d.school_id=school AND d.guardian_person_id=mrg)
        OR EXISTS(SELECT 1 FROM hon.student_import_rows s WHERE s.organization_id=org AND s.school_id=school AND mrg IN (s.guardian_person_id,s.student_person_id))
        OR EXISTS(SELECT 1 FROM hon.billing_import_rows b WHERE b.organization_id=org AND b.school_id=school AND b.payer_person_id=mrg)
        THEN 'MERGED_HAS_REGISTRATION_HISTORY' END,
      CASE WHEN EXISTS(SELECT 1 FROM hon.family_members m JOIN hon.family_members k ON k.family_id=m.family_id AND k.person_id=keep
        WHERE m.organization_id=org AND m.school_id=school AND m.person_id=mrg) THEN 'BOTH_IN_SAME_FAMILY' END,
      CASE WHEN EXISTS(SELECT 1 FROM hon.billing_accounts b WHERE b.organization_id=org AND b.school_id=school AND b.responsible_person_id=mrg AND b.account_classification='CANONICAL')
        AND EXISTS(SELECT 1 FROM hon.billing_accounts b WHERE b.organization_id=org AND b.school_id=school AND b.responsible_person_id=keep AND b.account_classification='CANONICAL')
        THEN 'BOTH_HAVE_BILLING_ACCOUNTS' END,
      -- Both answered differently on one channel (say B replied STOP, A opted in): staff settle it on A first, so a merge never
      -- drops an opt-out behind the archived record while the conversation moves to A.
      CASE WHEN EXISTS(SELECT 1 FROM hon.communication_consents c JOIN hon.communication_consents k ON k.organization_id=c.organization_id
          AND k.school_id=c.school_id AND k.person_id=keep AND k.channel=c.channel AND k.status<>c.status
        WHERE c.organization_id=org AND c.school_id=school AND c.person_id=mrg) THEN 'CONSENT_CONFLICT' END], NULL)),
    'moves', jsonb_build_object(
      'leads', (SELECT count(*) FROM hon.crm_leads l WHERE l.organization_id=org AND l.school_id=school AND l.primary_person_id=mrg),
      'familyLinks', (SELECT count(*) FROM hon.family_members m WHERE m.organization_id=org AND m.school_id=school AND m.person_id=mrg),
      'billingAccounts', (SELECT count(*) FROM hon.billing_accounts b WHERE b.organization_id=org AND b.school_id=school AND b.responsible_person_id=mrg),
      'consents', (SELECT count(*) FROM hon.communication_consents c WHERE c.organization_id=org AND c.school_id=school AND c.person_id=mrg
        AND NOT EXISTS(SELECT 1 FROM hon.communication_consents k WHERE k.person_id=keep AND k.channel=c.channel)),
      'conversations', (SELECT count(*) FROM hon.school_conversations v WHERE v.organization_id=org AND v.school_id=school AND v.person_id=mrg),
      -- 0794 D3: messages, notes and tasks move; tags and contact field values A lacks are copied.
      'messages', (SELECT count(*) FROM hon.communication_messages m WHERE m.organization_id=org AND m.school_id=school AND m.recipient_person_id=mrg),
      'notes', (SELECT count(*) FROM hon.contact_notes n WHERE n.organization_id=org AND n.school_id=school AND n.person_id=mrg),
      'tasks', (SELECT count(*) FROM hon.contact_tasks t WHERE t.organization_id=org AND t.school_id=school AND t.person_id=mrg),
      'tags', least((SELECT count(*) FROM hon.contact_tags t WHERE t.organization_id=org AND t.school_id=school AND t.person_id=mrg
          AND NOT EXISTS(SELECT 1 FROM hon.contact_tags x WHERE x.organization_id=org AND x.school_id=school AND x.person_id=keep AND x.tag_key=t.tag_key)),
        greatest(0,20-(SELECT count(*) FROM hon.contact_tags x WHERE x.organization_id=org AND x.school_id=school AND x.person_id=keep))),
      'fieldValues', (SELECT count(*) FROM hon.school_contact_field_values v WHERE v.organization_id=org AND v.school_id=school AND v.person_id=mrg
        AND NOT EXISTS(SELECT 1 FROM hon.school_contact_field_values x WHERE x.person_id=keep AND x.field_id=v.field_id))),
    'stays', jsonb_build_object(
      'consents', (SELECT count(*) FROM hon.communication_consents c WHERE c.organization_id=org AND c.school_id=school AND c.person_id=mrg
        AND EXISTS(SELECT 1 FROM hon.communication_consents k WHERE k.person_id=keep AND k.channel=c.channel))))
$$;

CREATE OR REPLACE FUNCTION hon.merge_school_contacts(p_subject text, p_input jsonb, key text, request uuid, correlation uuid) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE org uuid:=hon.current_organization_id(); school uuid:=hon.current_school_id(); actor uuid; prior jsonb; keep uuid; mrg uuid;
  kv integer; mv integer; k hon.people; m hon.people; plan jsonb; a hon.school_contact_archives; result jsonb; ids jsonb; now_at timestamptz:=clock_timestamp();
  uuid_re constant text:='^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$';
BEGIN
  IF jsonb_typeof(p_input) IS DISTINCT FROM 'object'
    OR (SELECT array_agg(x ORDER BY x) FROM jsonb_object_keys(p_input) x) IS DISTINCT FROM ARRAY['keepPersonId','keepVersion','mergePersonId','mergeVersion','planHash']
    OR jsonb_typeof(p_input->'keepPersonId') IS DISTINCT FROM 'string' OR p_input->>'keepPersonId' !~ uuid_re
    OR jsonb_typeof(p_input->'mergePersonId') IS DISTINCT FROM 'string' OR p_input->>'mergePersonId' !~ uuid_re
    OR jsonb_typeof(p_input->'keepVersion') IS DISTINCT FROM 'number' OR p_input->>'keepVersion' !~ '^[1-9][0-9]{0,8}$'
    OR jsonb_typeof(p_input->'mergeVersion') IS DISTINCT FROM 'number' OR p_input->>'mergeVersion' !~ '^[1-9][0-9]{0,8}$'
    OR jsonb_typeof(p_input->'planHash') IS DISTINCT FROM 'string' OR p_input->>'planHash' !~ '^[0-9a-f]{64}$'
    OR NOT hon.membership_command_args_ok(p_subject,key,request,correlation) OR key ~ '[[:cntrl:]]' THEN
    RAISE EXCEPTION 'VALIDATION_FAILED' USING ERRCODE='22023'; END IF;
  keep:=(p_input->>'keepPersonId')::uuid; mrg:=(p_input->>'mergePersonId')::uuid;
  kv:=(p_input->>'keepVersion')::integer; mv:=(p_input->>'mergeVersion')::integer;
  actor:=hon.require_school_contact_admin(p_subject,'people.merge');
  prior:=hon.school_contact_admin_begin(actor,key,encode(sha256(convert_to('school_contact.merge:'||keep||':'||kv||':'||mrg||':'||mv||':'||(p_input->>'planHash'),'UTF8')),'hex'));
  IF prior IS NOT NULL THEN
    IF hon.require_school_contact_admin(p_subject,'people.merge') IS DISTINCT FROM actor THEN RAISE EXCEPTION 'SCHOOL_CONTACT_ADMIN_FORBIDDEN' USING ERRCODE='42501'; END IF;
    RETURN jsonb_build_object('receipt',prior,'replayed',true);
  END IF;
  -- Consent rows of both people are locked first, so an opt-out written mid-merge cannot slip past CONSENT_CONFLICT, and a STOP that
  -- holds one person's consent row and then adds the other's (KEY SHARE on people) finishes before the people locks below instead of deadlocking.
  PERFORM 1 FROM hon.communication_consents c WHERE c.organization_id=org AND c.school_id=school AND c.person_id IN (keep,mrg) ORDER BY c.id FOR UPDATE;
  -- Both people locked in id order, then a per-school lock so two merges never interleave their moves.
  PERFORM 1 FROM hon.people x WHERE x.id IN (keep,mrg) AND x.organization_id=org AND x.school_id=school ORDER BY x.id FOR UPDATE;
  PERFORM pg_advisory_xact_lock(hashtextextended('hon.school_contact_merge:'||school::text,0));
  SELECT * INTO k FROM hon.people x WHERE x.id=keep AND x.organization_id=org AND x.school_id=school;
  SELECT * INTO m FROM hon.people x WHERE x.id=mrg AND x.organization_id=org AND x.school_id=school;
  IF k.id IS NULL OR m.id IS NULL THEN RAISE EXCEPTION 'SCHOOL_CONTACT_NOT_FOUND' USING ERRCODE='P0002'; END IF;
  IF k.version<>kv OR m.version<>mv THEN RAISE EXCEPTION 'SCHOOL_CONTACT_VERSION_CONFLICT' USING ERRCODE='40001'; END IF;
  plan:=hon.school_contact_merge_plan(org,school,keep,mrg);
  IF jsonb_array_length(plan->'blockers')>0 THEN RAISE EXCEPTION 'SCHOOL_CONTACT_BLOCKED' USING ERRCODE='55000', HINT=(plan->'blockers')::text; END IF;
  IF encode(sha256(convert_to(plan::text,'UTF8')),'hex')<>p_input->>'planHash' THEN RAISE EXCEPTION 'SCHOOL_CONTACT_PREVIEW_STALE' USING ERRCODE='40001'; END IF;

  UPDATE hon.crm_leads SET primary_person_id=keep,version=version+1,updated_at=now_at WHERE organization_id=org AND school_id=school AND primary_person_id=mrg;
  UPDATE hon.family_members SET person_id=keep WHERE organization_id=org AND school_id=school AND person_id=mrg;
  UPDATE hon.billing_accounts SET responsible_person_id=keep,version=version+1 WHERE organization_id=org AND school_id=school AND responsible_person_id=mrg;
  UPDATE hon.communication_consents c SET person_id=keep,version=c.version+1,updated_at=now_at,updated_by_principal_id=actor
    WHERE c.organization_id=org AND c.school_id=school AND c.person_id=mrg
      AND NOT EXISTS(SELECT 1 FROM hon.communication_consents x WHERE x.person_id=keep AND x.channel=c.channel);
  UPDATE hon.school_conversations SET person_id=keep,version=version+1,updated_at=now_at WHERE organization_id=org AND school_id=school AND person_id=mrg;
  -- 0794 D3: messages, notes and tasks move to A; tags (up to A's 20) and contact field values A lacks are copied, B keeps its own.
  UPDATE hon.communication_messages SET recipient_person_id=keep,version=version+1,updated_at=now_at WHERE organization_id=org AND school_id=school AND recipient_person_id=mrg;
  UPDATE hon.contact_notes SET person_id=keep,version=version+1,updated_at=now_at WHERE organization_id=org AND school_id=school AND person_id=mrg;
  UPDATE hon.contact_tasks SET person_id=keep,version=version+1,updated_at=now_at WHERE organization_id=org AND school_id=school AND person_id=mrg;
  WITH added AS (
    INSERT INTO hon.contact_tags(organization_id,school_id,person_id,tag,tag_key,added_by_principal_id,added_source)
    SELECT org,school,keep,t.tag,t.tag_key,actor,'HUMAN_UI' FROM hon.contact_tags t
    WHERE t.organization_id=org AND t.school_id=school AND t.person_id=mrg
      AND NOT EXISTS(SELECT 1 FROM hon.contact_tags x WHERE x.organization_id=org AND x.school_id=school AND x.person_id=keep AND x.tag_key=t.tag_key)
    ORDER BY t.tag_key LIMIT (plan->'moves'->>'tags')::integer
    RETURNING tag,tag_key)
  INSERT INTO hon.contact_tag_events(organization_id,school_id,person_id,kind,tag,tag_key,actor_principal_id,source,request_id)
    SELECT org,school,keep,'ADDED',ad.tag,ad.tag_key,actor,'HUMAN_UI',request FROM added ad;
  INSERT INTO hon.school_contact_field_values(organization_id,school_id,person_id,field_id,value,updated_by_principal_id)
    SELECT org,school,keep,v.field_id,v.value,actor FROM hon.school_contact_field_values v
    WHERE v.organization_id=org AND v.school_id=school AND v.person_id=mrg
      AND NOT EXISTS(SELECT 1 FROM hon.school_contact_field_values x WHERE x.person_id=keep AND x.field_id=v.field_id);
  INSERT INTO hon.school_contact_archives(organization_id,school_id,person_id,kind,merged_into_person_id,archived_by_principal_id)
    VALUES(org,school,mrg,'MERGED',keep,actor) RETURNING * INTO a;
  UPDATE hon.people SET version=version+1,updated_at=now_at WHERE id=keep RETURNING * INTO k;
  UPDATE hon.people SET version=version+1,updated_at=now_at WHERE id=mrg RETURNING * INTO m;

  result:=jsonb_build_object('keepPersonId',keep,'keepVersion',k.version,'mergedPersonId',mrg,'mergedVersion',m.version,'moved',plan->'moves');
  ids:=jsonb_build_object('keepPersonId',keep,'mergedPersonId',mrg,'archiveId',a.id,'moved',plan->'moves');
  INSERT INTO hon.audit_events(organization_id,school_id,actor_principal_id,source,action_code,entity_type,entity_id,prior_state,next_state,result,request_id,correlation_id)
    VALUES(org,school,actor,'HUMAN_UI','people.merge','PERSON',mrg,jsonb_build_object('keepVersion',kv,'mergeVersion',mv),ids,'SUCCEEDED',request,correlation);
  INSERT INTO hon.outbox_events(organization_id,school_id,event_type,schema_version,aggregate_type,aggregate_id,aggregate_version,correlation_id,causation_id,payload)
    VALUES(org,school,'people.merged',1,'PERSON',mrg,m.version,correlation,request,ids);
  UPDATE hon.idempotency_records SET status='COMPLETED',response_status=200,response_body=result
    WHERE organization_id=org AND school_id=school AND principal_id=actor AND idempotency_key=key;
  IF hon.require_school_contact_admin(p_subject,'people.merge') IS DISTINCT FROM actor THEN RAISE EXCEPTION 'SCHOOL_CONTACT_ADMIN_FORBIDDEN' USING ERRCODE='42501'; END IF;
  RETURN jsonb_build_object('receipt',result,'replayed',false);
END $$;

-- D4
DO $$ DECLARE r text; f text; BEGIN
  REVOKE ALL ON TABLE hon.school_contact_duplicate_dismissals FROM PUBLIC;
  FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker','hon_communication_worker','hon_automation_worker') LOOP
    EXECUTE format('REVOKE ALL ON TABLE hon.school_contact_duplicate_dismissals FROM %I',r); END LOOP;
  FOREACH f IN ARRAY ARRAY['hon.guard_school_contact_duplicate_dismissal()','hon.school_contact_duplicate_person(uuid,uuid,uuid)',
    'hon.read_school_contact_duplicates(text,jsonb)','hon.dismiss_school_contact_duplicate(text,jsonb,text,uuid,uuid)',
    'hon.school_contact_merge_plan(uuid,uuid,uuid,uuid)'] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC',f);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker','hon_communication_worker','hon_automation_worker') LOOP
      EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I',f,r); END LOOP;
  END LOOP;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='hon_runtime') THEN
    GRANT EXECUTE ON FUNCTION hon.read_school_contact_duplicates(text,jsonb), hon.dismiss_school_contact_duplicate(text,jsonb,text,uuid,uuid) TO hon_runtime;
  END IF;
END $$;
COMMIT;
