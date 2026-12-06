BEGIN;

-- 0757 Belt test page in one place (coordinator-allocated 2026-12-06; spec docs/architecture/BELT_TEST_WORKSPACE.md).
-- Owner request (David, 2026-12-06, screenshots of his Manus CRM Belt Tests): "Make test page similar to this. Current is too much."
--   W1  A test has a kind (regular promotion, black belt test, other), a fee, the name of the payment item, a location and one or
--       more dates. These live in private side tables; hon.testing_events keeps its meaning (starts_at = the first date).
--   W2  One roster per test: every active student in the test's belt system plus anyone already on it, with the current belt,
--       Testing / Won't test, paid, test date, next belt and belt size, and whether the student was promoted. Totals: eligible,
--       registered, paid and the unpaid fees still to collect.
--   W3  Testing = a hon.testing_candidates row that is not WITHDRAWN; Won't test = WITHDRAWN (or no row). Back to testing is
--       allowed only while nothing is graded or decided. Paid is a mark staff set; no money moves and no payment is read.
--   W4  Promote writes the same rows as the Promotions page: the candidate PASSED, one PROMOTED promotion decision by the person
--       and the student's belt moves to the next belt, with the same audit and outbox event, so certificates, the parent app
--       and reports see it. Promote needs testing.promotion.decide; everything else needs testing.manage.
--   W5  Two runtime entry points re-prove the signed-in human (HUMAN_UI, no delegation, one active principal, exact session
--       school) on every call. Commands are idempotent per key and audited. Nothing here sends, charges, or calls an AI.
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname=current_user AND (rolsuper OR rolbypassrls)
    AND rolname NOT IN ('hon_runtime','anon','authenticated','service_role')) THEN RAISE EXCEPTION 'Trusted migration owner required'; END IF;
  IF to_regclass('hon.testing_candidates') IS NULL OR to_regclass('hon.promotion_decisions') IS NULL
    OR to_regprocedure('hon.principal_has_school_permission(uuid,uuid,uuid,text)') IS NULL
    OR to_regprocedure('hon.creative_design_size(text)') IS NULL THEN RAISE EXCEPTION '0757 requires 0030, 0071 and 0741'; END IF;
END $$;

CREATE TABLE hon.belt_test_details (
  testing_event_id uuid PRIMARY KEY,
  organization_id uuid NOT NULL,
  school_id uuid NOT NULL,
  kind text NOT NULL DEFAULT 'REGULAR' CHECK (kind IN ('REGULAR','BLACK_BELT','OTHER')),
  fee_cents integer NOT NULL DEFAULT 0 CHECK (fee_cents BETWEEN 0 AND 10000000),
  payment_item text CHECK (payment_item IS NULL OR (length(payment_item) BETWEEN 1 AND 120 AND payment_item=btrim(payment_item) AND payment_item !~ '[[:cntrl:]]')),
  location text CHECK (location IS NULL OR (length(location) BETWEEN 1 AND 120 AND location=btrim(location) AND location !~ '[[:cntrl:]]')),
  revision integer NOT NULL DEFAULT 1 CHECK (revision>=1),
  created_by_principal_id uuid NOT NULL REFERENCES hon.principals(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (testing_event_id, organization_id, school_id) REFERENCES hon.testing_events(id, organization_id, school_id)
);

CREATE TABLE hon.belt_test_dates (
  testing_event_id uuid NOT NULL,
  organization_id uuid NOT NULL,
  school_id uuid NOT NULL,
  starts_at timestamptz NOT NULL,
  PRIMARY KEY (testing_event_id, starts_at),
  FOREIGN KEY (testing_event_id, organization_id, school_id) REFERENCES hon.testing_events(id, organization_id, school_id)
);

CREATE TABLE hon.belt_test_entries (
  testing_candidate_id uuid PRIMARY KEY,
  organization_id uuid NOT NULL,
  school_id uuid NOT NULL,
  test_date timestamptz,
  paid_at timestamptz,
  paid_by_principal_id uuid REFERENCES hon.principals(id),
  belt_size text CHECK (belt_size IS NULL OR (length(belt_size) BETWEEN 1 AND 12 AND belt_size=btrim(belt_size) AND belt_size !~ '[[:cntrl:]]')),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK ((paid_at IS NULL)=(paid_by_principal_id IS NULL)),
  FOREIGN KEY (testing_candidate_id, organization_id, school_id) REFERENCES hon.testing_candidates(id, organization_id, school_id)
);

CREATE TABLE hon.belt_test_requests (
  organization_id uuid NOT NULL,
  school_id uuid NOT NULL,
  principal_id uuid NOT NULL REFERENCES hon.principals(id),
  idempotency_key uuid NOT NULL,
  fingerprint text NOT NULL,
  response jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (organization_id, school_id, principal_id, idempotency_key),
  FOREIGN KEY (school_id, organization_id) REFERENCES hon.schools(id, organization_id)
);
CREATE INDEX belt_test_details_scope ON hon.belt_test_details(organization_id, school_id);
CREATE INDEX belt_test_entries_scope ON hon.belt_test_entries(organization_id, school_id);

DO $$ DECLARE t text; BEGIN
  FOREACH t IN ARRAY ARRAY['belt_test_details','belt_test_dates','belt_test_entries','belt_test_requests'] LOOP
    EXECUTE format('ALTER TABLE hon.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE hon.%I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('REVOKE ALL ON TABLE hon.%I FROM PUBLIC', t);
    IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='hon_runtime') THEN EXECUTE format('REVOKE ALL ON TABLE hon.%I FROM hon_runtime', t); END IF;
  END LOOP;
END $$;

-- The signed-in human at the session school who holds p_permission there (HUMAN_UI only, no AI action or delegation).
CREATE FUNCTION hon.belt_test_actor(p_subject text, p_permission text) RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE org uuid:=hon.current_organization_id(); school uuid:=hon.current_school_id(); actor uuid;
BEGIN
  IF p_subject IS NULL OR length(p_subject) NOT BETWEEN 1 AND 200 OR btrim(p_subject)<>p_subject
    OR p_subject IS DISTINCT FROM current_setting('app.hon_external_subject',true)
    OR current_setting('app.hon_principal_type',true) IS DISTINCT FROM 'HUMAN_USER'
    OR current_setting('app.hon_source',true) IS DISTINCT FROM 'HUMAN_UI'
    OR nullif(current_setting('app.hon_action_request_id',true),'') IS NOT NULL
    OR nullif(current_setting('app.hon_delegated_by_principal_id',true),'') IS NOT NULL
    OR org IS NULL OR school IS NULL OR p_permission NOT IN ('testing.manage','testing.promotion.decide') THEN
    RAISE EXCEPTION 'BELT_TEST_FORBIDDEN' USING ERRCODE='42501'; END IF;
  SELECT p.id INTO actor FROM hon.users u JOIN hon.principals p ON p.user_id=u.id
  WHERE u.external_subject=p_subject AND p.id=nullif(current_setting('app.hon_principal_id',true),'')::uuid
    AND p.principal_type='HUMAN_USER' AND p.is_active;
  IF actor IS NULL OR NOT hon.principal_has_school_permission(actor,org,school,p_permission) THEN
    RAISE EXCEPTION 'BELT_TEST_FORBIDDEN' USING ERRCODE='42501'; END IF;
  RETURN actor;
END $$;

-- The belt after p_rank in the curriculum (the first belt when the student has none); null at the top belt.
CREATE FUNCTION hon.belt_test_next_rank(p_curriculum uuid, p_rank uuid) RETURNS uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
  SELECT r.id FROM hon.curriculum_ranks r WHERE r.curriculum_id=p_curriculum
    AND r.progression_order>coalesce((SELECT c.progression_order FROM hon.curriculum_ranks c WHERE c.id=p_rank AND c.curriculum_id=p_curriculum),0)
  ORDER BY r.progression_order LIMIT 1
$$;

-- One test as the picker and header show it. Tests made on the old pages have no details row yet: regular, no fee, revision 0.
CREATE FUNCTION hon.belt_test_summary(p_event uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
  SELECT jsonb_build_object('testId',t.id,'name',t.name,'status',t.status::text,'curriculumId',t.curriculum_id,'curriculumName',c.name,
    'startsAt',to_char(t.starts_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS"Z"'),
    'dates',coalesce((SELECT jsonb_agg(to_char(x.starts_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS"Z"') ORDER BY x.starts_at)
      FROM hon.belt_test_dates x WHERE x.testing_event_id=t.id),jsonb_build_array(to_char(t.starts_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS"Z"'))),
    'kind',coalesce(d.kind,'REGULAR'),'feeCents',coalesce(d.fee_cents,0),'paymentItem',d.payment_item,'location',d.location,
    'revision',coalesce(d.revision,0))
  FROM hon.testing_events t JOIN hon.curricula c ON c.id=t.curriculum_id AND c.organization_id=t.organization_id AND c.school_id=t.school_id
  LEFT JOIN hon.belt_test_details d ON d.testing_event_id=t.id
  WHERE t.id=p_event
$$;

-- The roster of one test (W2). Eligible: ACTIVE enrollment of an ACTIVE student in the test's belt system. Anyone already on the
-- test stays listed even if they have since left.
CREATE FUNCTION hon.belt_test_roster(p_event uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
  WITH t AS (SELECT e.id, e.curriculum_id, e.organization_id, e.school_id, coalesce(d.fee_cents,0) fee FROM hon.testing_events e
      LEFT JOIN hon.belt_test_details d ON d.testing_event_id=e.id WHERE e.id=p_event),
  rows AS (
    SELECT en.id enrollment_id, (en.status='ACTIVE' AND sp.status='ACTIVE') active, p.given_name, p.family_name, en.current_rank_id,
      cr.name current_rank_name, k.id candidate_id, k.version candidate_version, k.result::text result, k.target_rank_id,
      x.test_date, x.paid_at, x.belt_size, pd.status::text decision
    FROM t JOIN hon.student_curriculum_enrollments en ON en.curriculum_id=t.curriculum_id AND en.organization_id=t.organization_id AND en.school_id=t.school_id
    JOIN hon.student_profiles sp ON sp.id=en.student_profile_id AND sp.organization_id=en.organization_id AND sp.school_id=en.school_id
    JOIN hon.people p ON p.id=sp.person_id AND p.organization_id=sp.organization_id AND p.school_id=sp.school_id
    LEFT JOIN hon.curriculum_ranks cr ON cr.id=en.current_rank_id
    LEFT JOIN hon.testing_candidates k ON k.testing_event_id=t.id AND k.student_curriculum_enrollment_id=en.id
    LEFT JOIN hon.belt_test_entries x ON x.testing_candidate_id=k.id
    LEFT JOIN hon.promotion_decisions pd ON pd.testing_candidate_id=k.id
    WHERE (en.status='ACTIVE' AND sp.status='ACTIVE') OR k.id IS NOT NULL)
  SELECT jsonb_build_object(
    'ranks',coalesce((SELECT jsonb_agg(jsonb_build_object('rankId',r.id,'name',r.name,'order',r.progression_order,'color',r.display_color) ORDER BY r.progression_order)
      FROM t JOIN hon.curriculum_ranks r ON r.curriculum_id=t.curriculum_id),'[]'::jsonb),
    'students',coalesce((SELECT jsonb_agg(jsonb_build_object('enrollmentId',w.enrollment_id,'givenName',w.given_name,'familyName',w.family_name,
        'active',w.active,'currentRankId',w.current_rank_id,'currentRankName',w.current_rank_name,'candidateId',w.candidate_id,
        'candidateVersion',w.candidate_version,'result',w.result,'testing',(w.candidate_id IS NOT NULL AND w.result<>'WITHDRAWN'),
        'testDate',to_char(w.test_date AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS"Z"'),'paid',w.paid_at IS NOT NULL,'beltSize',w.belt_size,
        'nextRankId',coalesce(w.target_rank_id,hon.belt_test_next_rank((SELECT curriculum_id FROM t),w.current_rank_id)),
        'decision',w.decision)
      ORDER BY lower(w.family_name), lower(w.given_name), w.enrollment_id) FROM (SELECT * FROM rows ORDER BY lower(family_name), lower(given_name), enrollment_id LIMIT 2000) w),'[]'::jsonb),
    'summary',jsonb_build_object(
      'eligible',(SELECT count(*) FROM rows WHERE active),
      'registered',(SELECT count(*) FROM rows WHERE candidate_id IS NOT NULL AND result<>'WITHDRAWN'),
      'paid',(SELECT count(*) FROM rows WHERE candidate_id IS NOT NULL AND result<>'WITHDRAWN' AND paid_at IS NOT NULL),
      'unpaidCents',(SELECT count(*) FROM rows WHERE candidate_id IS NOT NULL AND result<>'WITHDRAWN' AND paid_at IS NULL)*(SELECT fee FROM t)))
$$;

-- The belt test page: the school's tests (newest first) and belt systems; with p_event, that test's roster too (testing.manage).
CREATE FUNCTION hon.read_belt_tests(p_subject text, p_event uuid) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE actor uuid:=hon.belt_test_actor(p_subject,'testing.manage'); org uuid:=hon.current_organization_id(); school uuid:=hon.current_school_id();
BEGIN
  IF p_event IS NOT NULL AND NOT EXISTS(SELECT 1 FROM hon.testing_events t WHERE t.id=p_event AND t.organization_id=org AND t.school_id=school) THEN
    RAISE EXCEPTION 'BELT_TEST_NOT_FOUND' USING ERRCODE='P0002'; END IF;
  RETURN jsonb_build_object(
    'canPromote',hon.principal_has_school_permission(actor,org,school,'testing.promotion.decide'),
    'curricula',coalesce((SELECT jsonb_agg(jsonb_build_object('curriculumId',c.id,'name',c.name) ORDER BY lower(c.name), c.id)
      FROM hon.curricula c WHERE c.organization_id=org AND c.school_id=school AND c.lifecycle<>'ARCHIVED'
        AND EXISTS(SELECT 1 FROM hon.curriculum_ranks r WHERE r.curriculum_id=c.id)),'[]'::jsonb),
    'tests',coalesce((SELECT jsonb_agg(hon.belt_test_summary(x.id) ORDER BY x.starts_at DESC, x.id)
      FROM (SELECT t.id, t.starts_at FROM hon.testing_events t WHERE t.organization_id=org AND t.school_id=school
        ORDER BY t.starts_at DESC, t.id LIMIT 200) x),'[]'::jsonb),
    'test',CASE WHEN p_event IS NULL THEN NULL ELSE hon.belt_test_summary(p_event) || hon.belt_test_roster(p_event) END);
END $$;

-- Checks a test's fields and returns them clean: name, kind, feeCents, paymentItem, location and 1-10 distinct dates.
CREATE FUNCTION hon.belt_test_fields(p jsonb) RETURNS jsonb
LANGUAGE plpgsql STABLE SET search_path=pg_catalog,hon AS $$
DECLARE d jsonb; dates timestamptz[]:='{}'; v text;
BEGIN
  IF jsonb_typeof(p->'name')<>'string' OR length(btrim(p->>'name')) NOT BETWEEN 1 AND 160 OR (p->>'name') ~ '[[:cntrl:]]'
    OR jsonb_typeof(p->'kind')<>'string' OR (p->>'kind') NOT IN ('REGULAR','BLACK_BELT','OTHER')
    OR jsonb_typeof(p->'feeCents')<>'number' OR (p->>'feeCents') !~ '^(0|[1-9][0-9]{0,7})$' OR (p->>'feeCents')::bigint>10000000
    OR jsonb_typeof(p->'paymentItem') NOT IN ('null','string') OR jsonb_typeof(p->'location') NOT IN ('null','string')
    OR jsonb_typeof(p->'dates')<>'array' OR jsonb_array_length(p->'dates') NOT BETWEEN 1 AND 10 THEN
    RAISE EXCEPTION 'BELT_TEST_INVALID' USING ERRCODE='22023'; END IF;
  FOREACH v IN ARRAY ARRAY[p->>'paymentItem', p->>'location'] LOOP
    IF v IS NOT NULL AND (length(btrim(v)) NOT BETWEEN 1 AND 120 OR v ~ '[[:cntrl:]]') THEN RAISE EXCEPTION 'BELT_TEST_INVALID' USING ERRCODE='22023'; END IF;
  END LOOP;
  FOR d IN SELECT * FROM jsonb_array_elements(p->'dates') LOOP
    IF jsonb_typeof(d)<>'string' OR (d#>>'{}') !~ '^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,3})?)?(Z|[+-]\d{2}:\d{2})$' THEN
      RAISE EXCEPTION 'BELT_TEST_INVALID' USING ERRCODE='22023'; END IF;
    dates:=dates || date_trunc('minute',(d#>>'{}')::timestamptz);
  END LOOP;
  IF (SELECT count(DISTINCT x) FROM unnest(dates) x)<>cardinality(dates) THEN RAISE EXCEPTION 'BELT_TEST_INVALID' USING ERRCODE='22023'; END IF;
  RETURN jsonb_build_object('name',btrim(p->>'name'),'kind',p->>'kind','feeCents',(p->>'feeCents')::integer,
    'paymentItem',nullif(btrim(coalesce(p->>'paymentItem','')),''),'location',nullif(btrim(coalesce(p->>'location','')),''),
    'dates',(SELECT jsonb_agg(to_char(x AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS"Z"') ORDER BY x) FROM unnest(dates) x));
END $$;

-- Belt test page commands (W1-W4). Idempotent per key; one audit row per change.
CREATE FUNCTION hon.manage_belt_test(p_subject text, p_input jsonb, p_key uuid, p_request uuid, p_correlation uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE org uuid:=hon.current_organization_id(); school uuid:=hon.current_school_id(); actor uuid; op text; fp text; prior jsonb;
  keys text[]; f jsonb; ev hon.testing_events%ROWTYPE; det hon.belt_test_details%ROWTYPE; en hon.student_curriculum_enrollments%ROWTYPE;
  k hon.testing_candidates%ROWTYPE; v_event uuid; v_rank uuid; v_count integer:=0; v_date timestamptz; v_dec uuid; v_payload jsonb;
  v_req uuid:=nullif(current_setting('app.hon_request_id',true),'')::uuid; response jsonb; uuid_re text:='^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$';
BEGIN
  IF p_key IS NULL OR p_request IS NULL OR p_correlation IS NULL OR p_input IS NULL OR jsonb_typeof(p_input)<>'object' THEN
    RAISE EXCEPTION 'BELT_TEST_INVALID' USING ERRCODE='22023'; END IF;
  op:=p_input->>'operation';
  actor:=hon.belt_test_actor(p_subject, CASE WHEN op='PROMOTE' THEN 'testing.promotion.decide' ELSE 'testing.manage' END);
  IF op='PROMOTE' AND NOT hon.principal_has_school_permission(actor,org,school,'testing.manage') THEN
    RAISE EXCEPTION 'BELT_TEST_FORBIDDEN' USING ERRCODE='42501'; END IF;
  -- Same authority locks as the Promotions and grading pages (0071): the grant cannot be revoked mid-command.
  PERFORM hon.lock_human_testing_authority(CASE WHEN op='PROMOTE' THEN 'testing.promotion.decide' ELSE 'testing.manage' END);
  keys:=ARRAY(SELECT jsonb_object_keys(p_input) ORDER BY 1);
  IF NOT (op='CREATE_TEST' AND keys=ARRAY['curriculumId','dates','feeCents','kind','location','name','operation','paymentItem']
      OR op='UPDATE_TEST' AND keys=ARRAY['dates','expectedRevision','feeCents','kind','location','name','operation','paymentItem','testId']
      OR op='ADD_ALL' AND keys=ARRAY['operation','testId']
      OR op='SET_TESTING' AND keys=ARRAY['enrollmentId','nextRankId','operation','testId','testing']
      OR op='SET_PAID' AND keys=ARRAY['enrollmentId','operation','paid','testId']
      OR op='SET_ENTRY' AND keys=ARRAY['beltSize','enrollmentId','nextRankId','operation','testDate','testId']
      OR op='PROMOTE' AND keys=ARRAY['enrollmentId','operation','testId']) THEN
    RAISE EXCEPTION 'BELT_TEST_INVALID' USING ERRCODE='22023'; END IF;
  IF op<>'CREATE_TEST' AND (jsonb_typeof(p_input->'testId')<>'string' OR (p_input->>'testId') !~* uuid_re) THEN
    RAISE EXCEPTION 'BELT_TEST_INVALID' USING ERRCODE='22023'; END IF;
  IF op IN ('SET_TESTING','SET_PAID','SET_ENTRY','PROMOTE') AND (jsonb_typeof(p_input->'enrollmentId')<>'string' OR (p_input->>'enrollmentId') !~* uuid_re) THEN
    RAISE EXCEPTION 'BELT_TEST_INVALID' USING ERRCODE='22023'; END IF;
  IF op IN ('SET_TESTING','SET_ENTRY') AND NOT (jsonb_typeof(p_input->'nextRankId')='null' OR jsonb_typeof(p_input->'nextRankId')='string' AND (p_input->>'nextRankId') ~* uuid_re) THEN
    RAISE EXCEPTION 'BELT_TEST_INVALID' USING ERRCODE='22023'; END IF;
  IF op='SET_TESTING' AND jsonb_typeof(p_input->'testing')<>'boolean' OR op='SET_PAID' AND jsonb_typeof(p_input->'paid')<>'boolean' THEN
    RAISE EXCEPTION 'BELT_TEST_INVALID' USING ERRCODE='22023'; END IF;
  IF op='SET_ENTRY' AND (jsonb_typeof(p_input->'beltSize') NOT IN ('null','string')
      OR jsonb_typeof(p_input->'beltSize')='string' AND (length(btrim(p_input->>'beltSize')) NOT BETWEEN 0 AND 12 OR (p_input->>'beltSize') ~ '[[:cntrl:]]')
      OR jsonb_typeof(p_input->'testDate') NOT IN ('null','string')
      OR jsonb_typeof(p_input->'testDate')='string' AND (p_input->>'testDate') !~ '^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,3})?)?(Z|[+-]\d{2}:\d{2})$') THEN
    RAISE EXCEPTION 'BELT_TEST_INVALID' USING ERRCODE='22023'; END IF;
  IF op IN ('CREATE_TEST','UPDATE_TEST') THEN f:=hon.belt_test_fields(p_input); END IF;
  IF op='UPDATE_TEST' AND (jsonb_typeof(p_input->'expectedRevision')<>'number' OR (p_input->>'expectedRevision') !~ '^(0|[1-9][0-9]{0,8})$') THEN
    RAISE EXCEPTION 'BELT_TEST_INVALID' USING ERRCODE='22023'; END IF;
  IF op='CREATE_TEST' AND (jsonb_typeof(p_input->'curriculumId')<>'string' OR (p_input->>'curriculumId') !~* uuid_re) THEN
    RAISE EXCEPTION 'BELT_TEST_INVALID' USING ERRCODE='22023'; END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended('belt_test:'||school::text,0));
  fp:=encode(sha256(convert_to(p_input::text,'UTF8')),'hex');
  SELECT r.response INTO prior FROM hon.belt_test_requests r WHERE r.organization_id=org AND r.school_id=school AND r.principal_id=actor
    AND r.idempotency_key=p_key AND r.fingerprint=fp;
  IF FOUND THEN RETURN prior || jsonb_build_object('replayed',true); END IF;
  IF EXISTS(SELECT 1 FROM hon.belt_test_requests r WHERE r.organization_id=org AND r.school_id=school AND r.principal_id=actor AND r.idempotency_key=p_key) THEN
    RAISE EXCEPTION 'BELT_TEST_KEY_REUSED' USING ERRCODE='23505'; END IF;

  IF op='CREATE_TEST' THEN
    IF NOT EXISTS(SELECT 1 FROM hon.curricula c WHERE c.id=(p_input->>'curriculumId')::uuid AND c.organization_id=org AND c.school_id=school
        AND c.lifecycle<>'ARCHIVED' AND EXISTS(SELECT 1 FROM hon.curriculum_ranks r WHERE r.curriculum_id=c.id)) THEN
      RAISE EXCEPTION 'BELT_TEST_CURRICULUM_NOT_FOUND' USING ERRCODE='P0002'; END IF;
    INSERT INTO hon.testing_events(organization_id,school_id,curriculum_id,name,starts_at,status)
      VALUES(org,school,(p_input->>'curriculumId')::uuid,f->>'name',(f->'dates'->>0)::timestamptz,'OPEN') RETURNING * INTO ev;
    INSERT INTO hon.belt_test_details(testing_event_id,organization_id,school_id,kind,fee_cents,payment_item,location,created_by_principal_id)
      VALUES(ev.id,org,school,f->>'kind',(f->>'feeCents')::integer,f->>'paymentItem',f->>'location',actor);
    INSERT INTO hon.belt_test_dates(testing_event_id,organization_id,school_id,starts_at)
      SELECT ev.id,org,school,x::timestamptz FROM jsonb_array_elements_text(f->'dates') x;
    v_payload:=jsonb_build_object('testingEventId',ev.id,'curriculumId',ev.curriculum_id,'name',ev.name,'version',ev.version);
    INSERT INTO hon.outbox_events(id,organization_id,school_id,event_type,schema_version,aggregate_type,aggregate_id,aggregate_version,correlation_id,causation_id,payload)
      VALUES(gen_random_uuid(),org,school,'testing.event.created',1,'TESTING_EVENT',ev.id,ev.version,p_correlation,p_request,v_payload);
    INSERT INTO hon.audit_events(organization_id,school_id,actor_principal_id,source,action_code,entity_type,entity_id,next_state,result,request_id,correlation_id,occurred_at)
      VALUES(org,school,actor,'HUMAN_UI','testing.event.create','TESTING_EVENT',ev.id,v_payload||jsonb_build_object('kind',f->'kind','feeCents',f->'feeCents','dates',f->'dates'),'SUCCEEDED',p_request,p_correlation,now());
    response:=jsonb_build_object('operation',op,'testId',ev.id);
  ELSE
    v_event:=(p_input->>'testId')::uuid;
    SELECT * INTO ev FROM hon.testing_events t WHERE t.id=v_event AND t.organization_id=org AND t.school_id=school FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'BELT_TEST_NOT_FOUND' USING ERRCODE='P0002'; END IF;
    SELECT * INTO det FROM hon.belt_test_details d WHERE d.testing_event_id=ev.id FOR UPDATE;
    IF op IN ('SET_TESTING','SET_PAID','SET_ENTRY','PROMOTE') THEN
      SELECT * INTO en FROM hon.student_curriculum_enrollments e WHERE e.id=(p_input->>'enrollmentId')::uuid AND e.organization_id=org
        AND e.school_id=school AND e.curriculum_id=ev.curriculum_id FOR UPDATE;
      IF NOT FOUND THEN RAISE EXCEPTION 'BELT_TEST_STUDENT_NOT_FOUND' USING ERRCODE='P0002'; END IF;
      SELECT * INTO k FROM hon.testing_candidates c WHERE c.testing_event_id=ev.id AND c.student_curriculum_enrollment_id=en.id FOR UPDATE;
      IF op IN ('SET_TESTING','SET_ENTRY') AND jsonb_typeof(p_input->'nextRankId')='string' THEN
        SELECT r.id INTO v_rank FROM hon.curriculum_ranks r WHERE r.id=(p_input->>'nextRankId')::uuid AND r.curriculum_id=ev.curriculum_id
          AND r.organization_id=org AND r.school_id=school;
        IF v_rank IS NULL THEN RAISE EXCEPTION 'BELT_TEST_RANK_NOT_FOUND' USING ERRCODE='P0002'; END IF;
      END IF;
    END IF;

    IF op='UPDATE_TEST' THEN
      IF ev.status IN ('COMPLETED','CANCELLED') THEN RAISE EXCEPTION 'BELT_TEST_CLOSED' USING ERRCODE='22023'; END IF;
      IF coalesce(det.revision,0)<>(p_input->>'expectedRevision')::integer THEN RAISE EXCEPTION 'BELT_TEST_VERSION_CONFLICT' USING ERRCODE='40001'; END IF;
      UPDATE hon.testing_events SET name=f->>'name', starts_at=(f->'dates'->>0)::timestamptz, version=version+1, updated_at=now() WHERE id=ev.id;
      IF det.testing_event_id IS NULL THEN
        INSERT INTO hon.belt_test_details(testing_event_id,organization_id,school_id,kind,fee_cents,payment_item,location,created_by_principal_id)
          VALUES(ev.id,org,school,f->>'kind',(f->>'feeCents')::integer,f->>'paymentItem',f->>'location',actor);
      ELSE
        UPDATE hon.belt_test_details SET kind=f->>'kind', fee_cents=(f->>'feeCents')::integer, payment_item=f->>'paymentItem',
          location=f->>'location', revision=revision+1, updated_at=now() WHERE testing_event_id=ev.id;
      END IF;
      DELETE FROM hon.belt_test_dates WHERE testing_event_id=ev.id;
      INSERT INTO hon.belt_test_dates(testing_event_id,organization_id,school_id,starts_at)
        SELECT ev.id,org,school,x::timestamptz FROM jsonb_array_elements_text(f->'dates') x;
      -- A student's chosen date that the test no longer has is cleared.
      UPDATE hon.belt_test_entries x SET test_date=NULL, updated_at=now() FROM hon.testing_candidates c
        WHERE c.id=x.testing_candidate_id AND c.testing_event_id=ev.id AND x.test_date IS NOT NULL
          AND NOT EXISTS(SELECT 1 FROM hon.belt_test_dates d WHERE d.testing_event_id=ev.id AND d.starts_at=x.test_date);
      INSERT INTO hon.audit_events(organization_id,school_id,actor_principal_id,source,action_code,entity_type,entity_id,prior_state,next_state,result,request_id,correlation_id,occurred_at)
        VALUES(org,school,actor,'HUMAN_UI','testing.belt_test.update','TESTING_EVENT',ev.id,jsonb_build_object('revision',coalesce(det.revision,0)),
          jsonb_build_object('kind',f->'kind','feeCents',f->'feeCents','dates',f->'dates'),'SUCCEEDED',p_request,p_correlation,now());
      INSERT INTO hon.outbox_events(id,organization_id,school_id,event_type,schema_version,aggregate_type,aggregate_id,aggregate_version,correlation_id,causation_id,payload)
        VALUES(gen_random_uuid(),org,school,'testing.event.updated',1,'TESTING_EVENT',ev.id,ev.version+1,p_correlation,p_request,
          jsonb_build_object('testingEventId',ev.id,'curriculumId',ev.curriculum_id,'name',f->>'name','version',ev.version+1));
      response:=jsonb_build_object('operation',op,'testId',ev.id);

    ELSIF op='ADD_ALL' THEN
      IF ev.status IN ('COMPLETED','CANCELLED') THEN RAISE EXCEPTION 'BELT_TEST_CLOSED' USING ERRCODE='22023'; END IF;
      WITH added AS (
        INSERT INTO hon.testing_candidates(organization_id,school_id,testing_event_id,student_curriculum_enrollment_id,target_rank_id,result)
        SELECT org,school,ev.id,e.id,hon.belt_test_next_rank(ev.curriculum_id,e.current_rank_id),'PENDING'
        FROM hon.student_curriculum_enrollments e JOIN hon.student_profiles sp ON sp.id=e.student_profile_id AND sp.organization_id=e.organization_id AND sp.school_id=e.school_id
        WHERE e.organization_id=org AND e.school_id=school AND e.curriculum_id=ev.curriculum_id AND e.status='ACTIVE' AND sp.status='ACTIVE'
          AND hon.belt_test_next_rank(ev.curriculum_id,e.current_rank_id) IS NOT NULL
          AND NOT EXISTS(SELECT 1 FROM hon.testing_candidates c WHERE c.testing_event_id=ev.id AND c.student_curriculum_enrollment_id=e.id)
        ORDER BY e.id LIMIT 1000 RETURNING id)
      SELECT count(*) INTO v_count FROM added;
      INSERT INTO hon.audit_events(organization_id,school_id,actor_principal_id,source,action_code,entity_type,entity_id,next_state,result,request_id,correlation_id,occurred_at)
        VALUES(org,school,actor,'HUMAN_UI','testing.belt_test.add_all','TESTING_EVENT',ev.id,jsonb_build_object('added',v_count),'SUCCEEDED',p_request,p_correlation,now());
      response:=jsonb_build_object('operation',op,'testId',ev.id,'added',v_count);

    ELSIF op='SET_TESTING' THEN
      IF (p_input->>'testing')::boolean THEN
        IF ev.status IN ('COMPLETED','CANCELLED') THEN RAISE EXCEPTION 'BELT_TEST_CLOSED' USING ERRCODE='22023'; END IF;
        IF k.id IS NULL THEN
          IF en.status<>'ACTIVE' OR NOT EXISTS(SELECT 1 FROM hon.student_profiles sp WHERE sp.id=en.student_profile_id AND sp.status='ACTIVE') THEN
            RAISE EXCEPTION 'BELT_TEST_STUDENT_NOT_FOUND' USING ERRCODE='P0002'; END IF;
          v_rank:=coalesce(v_rank,hon.belt_test_next_rank(ev.curriculum_id,en.current_rank_id));
          IF v_rank IS NULL THEN RAISE EXCEPTION 'BELT_TEST_NEXT_RANK_REQUIRED' USING ERRCODE='22023'; END IF;
          INSERT INTO hon.testing_candidates(organization_id,school_id,testing_event_id,student_curriculum_enrollment_id,target_rank_id,result)
            VALUES(org,school,ev.id,en.id,v_rank,'PENDING') RETURNING * INTO k;
          v_count:=1;
        ELSIF k.result='WITHDRAWN' THEN
          IF EXISTS(SELECT 1 FROM hon.promotion_decisions d WHERE d.testing_candidate_id=k.id) THEN RAISE EXCEPTION 'BELT_TEST_ALREADY_DECIDED' USING ERRCODE='22023'; END IF;
          UPDATE hon.testing_candidates SET result='PENDING', target_rank_id=coalesce(v_rank,target_rank_id), version=version+1, updated_at=now() WHERE id=k.id;
          v_count:=1;
        END IF;
      ELSIF k.id IS NOT NULL AND k.result<>'WITHDRAWN' THEN
        IF k.result<>'PENDING' OR EXISTS(SELECT 1 FROM hon.promotion_decisions d WHERE d.testing_candidate_id=k.id) THEN
          RAISE EXCEPTION 'BELT_TEST_ALREADY_GRADED' USING ERRCODE='22023'; END IF;
        UPDATE hon.testing_candidates SET result='WITHDRAWN', version=version+1, updated_at=now() WHERE id=k.id;
        v_count:=1;
      END IF;
      IF v_count>0 THEN
        INSERT INTO hon.audit_events(organization_id,school_id,actor_principal_id,source,action_code,entity_type,entity_id,next_state,result,request_id,correlation_id,occurred_at)
          VALUES(org,school,actor,'HUMAN_UI','testing.belt_test.set_testing','TESTING_CANDIDATE',k.id,
            jsonb_build_object('testing',(p_input->>'testing')::boolean,'testingEventId',ev.id),'SUCCEEDED',p_request,p_correlation,now());
      END IF;
      response:=jsonb_build_object('operation',op,'testId',ev.id,'enrollmentId',en.id,'changed',v_count>0);

    ELSIF op='SET_PAID' THEN
      IF (p_input->>'paid')::boolean THEN
        IF k.id IS NULL OR k.result='WITHDRAWN' THEN RAISE EXCEPTION 'BELT_TEST_NOT_TESTING' USING ERRCODE='22023'; END IF;
        INSERT INTO hon.belt_test_entries(testing_candidate_id,organization_id,school_id,paid_at,paid_by_principal_id) VALUES(k.id,org,school,now(),actor)
          ON CONFLICT (testing_candidate_id) DO UPDATE SET paid_at=coalesce(hon.belt_test_entries.paid_at,now()),
            paid_by_principal_id=coalesce(hon.belt_test_entries.paid_by_principal_id,actor), updated_at=now();
      ELSIF k.id IS NOT NULL THEN
        UPDATE hon.belt_test_entries SET paid_at=NULL, paid_by_principal_id=NULL, updated_at=now() WHERE testing_candidate_id=k.id AND paid_at IS NOT NULL;
      END IF;
      IF k.id IS NOT NULL THEN
        INSERT INTO hon.audit_events(organization_id,school_id,actor_principal_id,source,action_code,entity_type,entity_id,next_state,result,request_id,correlation_id,occurred_at)
          VALUES(org,school,actor,'HUMAN_UI','testing.belt_test.set_paid','TESTING_CANDIDATE',k.id,
            jsonb_build_object('paid',(p_input->>'paid')::boolean,'feeCents',coalesce(det.fee_cents,0)),'SUCCEEDED',p_request,p_correlation,now());
      END IF;
      response:=jsonb_build_object('operation',op,'testId',ev.id,'enrollmentId',en.id);

    ELSIF op='SET_ENTRY' THEN
      IF k.id IS NULL OR k.result='WITHDRAWN' THEN RAISE EXCEPTION 'BELT_TEST_NOT_TESTING' USING ERRCODE='22023'; END IF;
      IF jsonb_typeof(p_input->'testDate')='string' THEN
        v_date:=date_trunc('minute',(p_input->>'testDate')::timestamptz);
        IF NOT EXISTS(SELECT 1 FROM hon.belt_test_dates d WHERE d.testing_event_id=ev.id AND d.starts_at=v_date)
          AND NOT (v_date=ev.starts_at AND NOT EXISTS(SELECT 1 FROM hon.belt_test_dates d WHERE d.testing_event_id=ev.id)) THEN
          RAISE EXCEPTION 'BELT_TEST_DATE_NOT_FOUND' USING ERRCODE='22023'; END IF;
      END IF;
      IF v_rank IS NOT NULL AND v_rank<>k.target_rank_id THEN
        IF k.result<>'PENDING' OR EXISTS(SELECT 1 FROM hon.promotion_decisions d WHERE d.testing_candidate_id=k.id) THEN
          RAISE EXCEPTION 'BELT_TEST_ALREADY_GRADED' USING ERRCODE='22023'; END IF;
        UPDATE hon.testing_candidates SET target_rank_id=v_rank, version=version+1, updated_at=now() WHERE id=k.id;
      END IF;
      INSERT INTO hon.belt_test_entries(testing_candidate_id,organization_id,school_id,test_date,belt_size)
        VALUES(k.id,org,school,v_date,nullif(btrim(coalesce(p_input->>'beltSize','')),''))
        ON CONFLICT (testing_candidate_id) DO UPDATE SET test_date=excluded.test_date, belt_size=excluded.belt_size, updated_at=now();
      INSERT INTO hon.audit_events(organization_id,school_id,actor_principal_id,source,action_code,entity_type,entity_id,next_state,result,request_id,correlation_id,occurred_at)
        VALUES(org,school,actor,'HUMAN_UI','testing.belt_test.set_entry','TESTING_CANDIDATE',k.id,
          jsonb_build_object('targetRankId',coalesce(v_rank,k.target_rank_id),'testDate',v_date,'beltSize',nullif(btrim(coalesce(p_input->>'beltSize','')),'')),
          'SUCCEEDED',p_request,p_correlation,now());
      response:=jsonb_build_object('operation',op,'testId',ev.id,'enrollmentId',en.id);

    ELSE -- PROMOTE (W4)
      IF k.id IS NULL OR k.result NOT IN ('PENDING','PASSED') THEN RAISE EXCEPTION 'BELT_TEST_NOT_TESTING' USING ERRCODE='22023'; END IF;
      IF EXISTS(SELECT 1 FROM hon.promotion_decisions d WHERE d.testing_candidate_id=k.id) THEN RAISE EXCEPTION 'BELT_TEST_ALREADY_DECIDED' USING ERRCODE='22023'; END IF;
      IF ev.status='CANCELLED' THEN RAISE EXCEPTION 'BELT_TEST_CLOSED' USING ERRCODE='22023'; END IF;
      -- Only up: a student moved past this belt elsewhere (Progress page) is never moved back down.
      IF en.current_rank_id IS NOT DISTINCT FROM k.target_rank_id
        OR (SELECT r.progression_order FROM hon.curriculum_ranks r WHERE r.id=k.target_rank_id)
           <= coalesce((SELECT r.progression_order FROM hon.curriculum_ranks r WHERE r.id=en.current_rank_id),0) THEN
        RAISE EXCEPTION 'BELT_TEST_NEXT_RANK_REQUIRED' USING ERRCODE='22023'; END IF;
      -- The 0071 enrollment evidence trigger matches the decision's audit and outbox rows to the session request.
      IF v_req IS NULL THEN RAISE EXCEPTION 'BELT_TEST_FORBIDDEN' USING ERRCODE='42501'; END IF;
      IF k.result='PENDING' THEN
        UPDATE hon.testing_candidates SET result='PASSED', version=version+1, updated_at=now() WHERE id=k.id;
        INSERT INTO hon.audit_events(organization_id,school_id,actor_principal_id,source,action_code,entity_type,entity_id,prior_state,next_state,result,request_id,correlation_id,occurred_at)
          VALUES(org,school,actor,'HUMAN_UI','testing.candidate.grade','TESTING_CANDIDATE',k.id,jsonb_build_object('result','PENDING','version',k.version),
            jsonb_build_object('result','PASSED','version',k.version+1,'via','BELT_TEST_PAGE'),'SUCCEEDED',p_request,p_correlation,now());
      END IF;
      UPDATE hon.student_curriculum_enrollments SET current_rank_id=k.target_rank_id, version=version+1, updated_at=now() WHERE id=en.id;
      INSERT INTO hon.promotion_decisions(organization_id,school_id,testing_candidate_id,student_curriculum_enrollment_id,prior_rank_id,target_rank_id,status,
          instructor_principal_id,rationale,decided_at)
        VALUES(org,school,k.id,en.id,en.current_rank_id,k.target_rank_id,'PROMOTED',actor,'Promoted on the belt test page.',now()) RETURNING id INTO v_dec;
      v_payload:=jsonb_build_object('promotionDecisionId',v_dec,'testingCandidateId',k.id,'studentCurriculumEnrollmentId',en.id,
        'priorRankId',en.current_rank_id,'targetRankId',k.target_rank_id,'status','PROMOTED','rationale','Promoted on the belt test page.','instructorPrincipalId',actor,
        'decidedAt',now(),'candidateResult','PASSED','enrollmentVersion',en.version+1,'resultingRankId',k.target_rank_id);
      INSERT INTO hon.audit_events(organization_id,school_id,actor_principal_id,source,action_code,entity_type,entity_id,prior_state,next_state,result,request_id,correlation_id,occurred_at)
        VALUES(org,school,actor,'HUMAN_UI','testing.promotion.decide','PROMOTION_DECISION',v_dec,
          jsonb_build_object('testingCandidateId',k.id,'candidateResult',k.result,'currentRankId',en.current_rank_id,'enrollmentVersion',en.version),
          v_payload,'SUCCEEDED',v_req,p_correlation,now());
      INSERT INTO hon.outbox_events(id,organization_id,school_id,event_type,schema_version,aggregate_type,aggregate_id,aggregate_version,correlation_id,causation_id,payload)
        VALUES(gen_random_uuid(),org,school,'testing.promotion.decided',1,'PROMOTION_DECISION',v_dec,1,p_correlation,v_req,v_payload);
      response:=jsonb_build_object('operation',op,'testId',ev.id,'enrollmentId',en.id,'promotionDecisionId',v_dec);
    END IF;
  END IF;
  INSERT INTO hon.belt_test_requests(organization_id,school_id,principal_id,idempotency_key,fingerprint,response) VALUES(org,school,actor,p_key,fp,response);
  RETURN response || jsonb_build_object('replayed',false);
END $$;

REVOKE ALL ON FUNCTION hon.belt_test_actor(text,text), hon.belt_test_next_rank(uuid,uuid), hon.belt_test_summary(uuid), hon.belt_test_roster(uuid),
  hon.read_belt_tests(text,uuid), hon.belt_test_fields(jsonb), hon.manage_belt_test(text,jsonb,uuid,uuid,uuid) FROM PUBLIC;
DO $$ DECLARE r text; BEGIN
  FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role') LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION hon.belt_test_actor(text,text), hon.belt_test_next_rank(uuid,uuid), hon.belt_test_summary(uuid), hon.belt_test_roster(uuid), hon.read_belt_tests(text,uuid), hon.belt_test_fields(jsonb), hon.manage_belt_test(text,jsonb,uuid,uuid,uuid) FROM %I', r);
  END LOOP;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='hon_runtime') THEN
    GRANT EXECUTE ON FUNCTION hon.read_belt_tests(text,uuid), hon.manage_belt_test(text,jsonb,uuid,uuid,uuid) TO hon_runtime;
  END IF;
END $$;

COMMIT;
