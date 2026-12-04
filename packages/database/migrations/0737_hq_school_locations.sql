BEGIN;

-- Multi-location organizations (0737, allocated by the coordinator 2026-12-04). Owner (David, 2026-12-04): "i need mock up
-- account for testing/demo" the multi-location reports (R2, 0332: one login, every location, side by side). Verified on main
-- 6546e75: every way a school is made (0185/0208 HQ provisioning, 0183 onboarding, 0241 sign-up) creates a NEW organization,
-- so no organization can have a second location, and 0332 can never show more than one. The 0729 demo loader also writes the
-- same numbers at every school, so loaded locations would look identical side by side.
-- Rules:
--   M1  hon.add_school_location_from_hq_human(subject, expected principal, organization, input jsonb, key, request,
--       correlation) is the only new runtime entry point. Authority is the 0208 provisioning rule (hon.hq_provisioning_actor:
--       an HQ owner, or an HQ grant carrying hq.onboarding.manage), judged before any write and again after the last one, and
--       bound to the HQ principal the screen verified (HQ_EXPECTED_PRINCIPAL_MISMATCH otherwise). Input is exactly
--       { schoolName, schoolSlug, timezone }: name 1..120 characters with no control or invisible characters, slug as in 0208
--       (lower-case words joined by single hyphens, at most 80), a real time zone. The organization must be ACTIVE, have the
--       OWNER system role and at least one ACTIVE school, and fewer than 20 ACTIVE schools (the 0332 limit). A slug the
--       organization already uses is 23505.
--   M2  The new school is ACTIVE in the same organization and shares its entitlement (entitlements are per organization, so
--       nothing about access, plan, credits or payments is written). As at provisioning (0208, kept by 0223), the HQ actor
--       gets an OWNER seat at the new school and nobody else is granted anything: school owners get the location through the
--       existing 0191/0223 owner invitation, which already accepts a person who owns another school of the same
--       organization. One audit row (hq.school.location.add) and one outbox row (school.location_added) per new location.
--       Idempotency reuses hon.hq_onboarding_requests (same actor and key): an exact replay returns the same school while
--       the actor still holds the authority; the same key with other input is 23505; the fingerprint is made here.
--   M3  hon.school_demo_data_write: the first ACTIVE school of an organization (by created_at, id) loads exactly the 0729
--       set; each later location loads fewer families, adult students and leads (20/8/15, then 16/6/12, 12/4/9, then
--       10/4/6), so locations differ side by side. Every other 0729 rule is unchanged.

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname=current_user AND (rolsuper OR rolbypassrls)
    AND rolname NOT IN ('hon_runtime','anon','authenticated','service_role')) THEN RAISE EXCEPTION 'Trusted migration owner required'; END IF;
  IF to_regprocedure('hon.hq_provisioning_actor(text)') IS NULL OR to_regprocedure('hon.school_demo_data_write(uuid,uuid,uuid,uuid,uuid,uuid)') IS NULL
    OR to_regclass('hon.hq_onboarding_requests') IS NULL THEN
    RAISE EXCEPTION '0737 requires 0208 and 0729'; END IF;
END $$;

-- ---------- M1, M2: add a location to an existing organization ----------
CREATE FUNCTION hon.add_school_location_from_hq_human(p_subject text, p_expected_principal uuid, p_org uuid, p_input jsonb,
  p_key text, p_request uuid, p_correlation uuid) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE actor uuid; req uuid; fp text; prior hon.hq_onboarding_requests%ROWTYPE; v_name text; v_slug text; v_tz text;
  v_school uuid; v_response jsonb; n integer;
BEGIN
  IF p_expected_principal IS NULL THEN RAISE EXCEPTION 'HQ_EXPECTED_PRINCIPAL_REQUIRED' USING ERRCODE='22023'; END IF;
  actor:=hon.hq_provisioning_actor(p_subject);
  IF actor IS NULL THEN RAISE EXCEPTION 'HQ_LOCATION_FORBIDDEN' USING ERRCODE='42501'; END IF;
  IF actor<>p_expected_principal THEN RAISE EXCEPTION 'HQ_EXPECTED_PRINCIPAL_MISMATCH' USING ERRCODE='42501'; END IF;
  IF p_org IS NULL OR p_request IS NULL OR p_correlation IS NULL OR p_key IS NULL
    OR p_key !~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[1-8][0-9a-fA-F]{3}-[89abAB][0-9a-fA-F]{3}-[0-9a-fA-F]{12}$'
    OR p_input IS NULL OR jsonb_typeof(p_input)<>'object'
    OR (SELECT array_agg(k ORDER BY k) FROM jsonb_object_keys(p_input) k) IS DISTINCT FROM ARRAY['schoolName','schoolSlug','timezone']
    OR jsonb_typeof(p_input->'schoolName')<>'string' OR jsonb_typeof(p_input->'schoolSlug')<>'string' OR jsonb_typeof(p_input->'timezone')<>'string' THEN
    RAISE EXCEPTION 'HQ_LOCATION_INPUT_INVALID' USING ERRCODE='22023'; END IF;
  v_name:=btrim(p_input->>'schoolName'); v_slug:=p_input->>'schoolSlug'; v_tz:=p_input->>'timezone';
  IF length(v_name) NOT BETWEEN 1 AND 120 OR v_name ~ '[[:cntrl:]​-‏‪-‮⁠-⁯﻿]'
    OR length(v_slug) NOT BETWEEN 1 AND 80 OR v_slug !~ '^[a-z0-9]+(-[a-z0-9]+)*$'
    OR length(v_tz) NOT BETWEEN 1 AND 64 OR NOT EXISTS(SELECT 1 FROM pg_timezone_names WHERE name=v_tz) THEN
    RAISE EXCEPTION 'HQ_LOCATION_INPUT_INVALID' USING ERRCODE='22023'; END IF;
  fp:='LOCATION:'||encode(sha256(convert_to(jsonb_build_object('organizationId',p_org,'schoolName',v_name,'schoolSlug',v_slug,'timezone',v_tz)::text,'UTF8')),'hex');

  INSERT INTO hon.hq_onboarding_requests(actor_principal_id,idempotency_key,request_fingerprint,status)
    VALUES(actor,p_key,fp,'IN_PROGRESS') ON CONFLICT(actor_principal_id,idempotency_key) DO NOTHING RETURNING id INTO req;
  IF req IS NULL THEN
    SELECT * INTO prior FROM hon.hq_onboarding_requests WHERE actor_principal_id=actor AND idempotency_key=p_key FOR UPDATE;
    IF prior.request_fingerprint<>fp THEN RAISE EXCEPTION 'HQ_LOCATION_KEY_REUSED' USING ERRCODE='23505'; END IF;
    IF prior.status<>'COMPLETED' OR prior.response_body IS NULL THEN RAISE EXCEPTION 'HQ_LOCATION_IN_PROGRESS' USING ERRCODE='55P03'; END IF;
    IF hon.hq_provisioning_actor(p_subject) IS DISTINCT FROM p_expected_principal THEN RAISE EXCEPTION 'HQ_LOCATION_FORBIDDEN' USING ERRCODE='42501'; END IF;
    RETURN prior.response_body||jsonb_build_object('replayed',true);
  END IF;

  -- The organization and its schools are locked so two additions cannot both pass the 20-location limit.
  PERFORM 1 FROM hon.organizations o WHERE o.id=p_org AND o.status='ACTIVE' FOR UPDATE;
  IF NOT FOUND OR NOT EXISTS(SELECT 1 FROM hon.roles r WHERE r.organization_id=p_org AND r.code='OWNER' AND r.is_system_role) THEN
    RAISE EXCEPTION 'HQ_LOCATION_ORGANIZATION_UNAVAILABLE' USING ERRCODE='P0002'; END IF;
  SELECT count(*) INTO n FROM hon.schools s WHERE s.organization_id=p_org AND s.status='ACTIVE';
  IF n=0 THEN RAISE EXCEPTION 'HQ_LOCATION_ORGANIZATION_UNAVAILABLE' USING ERRCODE='P0002'; END IF;
  IF n>=20 THEN RAISE EXCEPTION 'HQ_LOCATION_LIMIT' USING ERRCODE='22023'; END IF;

  INSERT INTO hon.schools(organization_id,name,slug,timezone) VALUES(p_org,v_name,v_slug,v_tz) RETURNING id INTO v_school;
  INSERT INTO hon.principal_role_grants(organization_id,school_id,principal_id,role_id,granted_by_principal_id)
    SELECT p_org,v_school,actor,r.id,actor FROM hon.roles r WHERE r.organization_id=p_org AND r.code='OWNER' AND r.is_system_role;
  v_response:=jsonb_build_object('organizationId',p_org,'schoolId',v_school,'schoolName',v_name,'locationCount',n+1,
    'actorPrincipalId',actor,'replayed',false);
  INSERT INTO hon.audit_events(organization_id,school_id,actor_principal_id,source,action_code,entity_type,entity_id,prior_state,next_state,result,request_id,correlation_id,occurred_at)
    VALUES(p_org,v_school,actor,'HON_HQ','hq.school.location.add','SCHOOL',v_school,NULL,v_response,'SUCCEEDED',p_request,p_correlation,now());
  INSERT INTO hon.outbox_events(organization_id,school_id,event_type,schema_version,aggregate_type,aggregate_id,aggregate_version,correlation_id,causation_id,payload)
    VALUES(p_org,v_school,'school.location_added',1,'SCHOOL',v_school,1,p_correlation,p_request,v_response);
  UPDATE hon.hq_onboarding_requests SET status='COMPLETED',response_body=v_response,completed_at=now() WHERE id=req;

  -- Final decision point: authority that ended, or a different actor, rolls everything back.
  actor:=hon.hq_provisioning_actor(p_subject);
  IF actor IS NULL THEN RAISE EXCEPTION 'HQ_LOCATION_FORBIDDEN' USING ERRCODE='42501'; END IF;
  IF actor<>p_expected_principal THEN RAISE EXCEPTION 'HQ_EXPECTED_PRINCIPAL_MISMATCH' USING ERRCODE='42501'; END IF;
  RETURN v_response;
END $$;

-- ---------- M3: demo data differs by location ----------
CREATE OR REPLACE FUNCTION hon.school_demo_data_write(p_org uuid,p_school uuid,p_actor uuid,p_set uuid,p_request uuid,p_correlation uuid) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE tz text; today date; now_at timestamptz:=clock_timestamp();
  surnames text[]:=ARRAY['Rivera','Chen','Patel','Johnson','Kim','Nguyen','Garcia','Okafor','Silva','Murphy','Cohen','Haddad','Novak','Tanaka','Brooks',
    'Moreau','Singh','Lopez','Walsh','Park'];
  guardians text[]:=ARRAY['Maria','Daniel','Priya','Marcus','Grace','Linh','Carlos','Ada','Rafael','Erin','Noah','Layla','Petra','Kenji','Tasha',
    'Claire','Arjun','Sofia','Liam','Joon'];
  kids text[]:=ARRAY['Mateo','Lily','Aarav','Zoe','Ethan','Mia','Leo','Ava','Kai','Nora','Lucas','Emma','Omar','Isla','Ben','Chloe','Ravi','Hana',
    'Max','Ruby','Theo','Aria','Sam','Elena','Finn','Maya','Jonah','Iris','Owen','Luna'];
  adults text[]:=ARRAY['Jordan Lee','Sam Ortiz','Alex Morgan','Taylor Reed','Chris Bennett','Jamie Fox','Morgan Hale','Riley Quinn'];
  leads text[]:=ARRAY['Hannah Price','Victor Alvarez','Dana Whitfield','Kofi Mensah','Yuki Sato','Bianca Russo','Tom Gallagher','Nadia Karim',
    'Ellis Grant','Rosa Delgado','Ian Fletcher','Mei Wong','Paul Becker','Amara Obi','Lena Fischer'];
  prog_names text[]:=ARRAY['Little Dragons','Kids Karate','Teens and Adults'];
  prog_desc text[]:=ARRAY['Ages 4 to 6: focus, balance and fun','Ages 7 to 12: belts, discipline and confidence','Ages 13 and up: fitness and self-defense'];
  prog_min integer[]:=ARRAY[48,84,156]; prog_max integer[]:=ARRAY[83,155,NULL];
  prog_price integer[]:=ARRAY[12900,14900,16900]; prog_code text[]:=ARRAY['DEMO_LITTLE_DRAGONS','DEMO_KIDS_KARATE','DEMO_TEENS_ADULTS'];
  prog_rule text[]:=ARRAY['FREQ=WEEKLY;BYDAY=MO,WE','FREQ=WEEKLY;BYDAY=MO,WE,FR','FREQ=WEEKLY;BYDAY=TU,TH,SA'];
  belt_names text[]:=ARRAY['White','Yellow','Orange','Green','Blue','Purple','Brown','Black'];
  belt_colors text[]:=ARRAY['#F4F4F4','#F2C94C','#F2994A','#27AE60','#2F80ED','#9B51E0','#8B5A2B','#111111'];
  progs uuid[]:='{}'; templates uuid[]:='{}'; plans uuid[]:='{}'; belts uuid[]:='{}'; pid uuid; tid uuid; sid uuid; d date; i integer; j integer; k integer; p integer;
  fam uuid; guardian uuid; person uuid; profile uuid; acct uuid; m uuid; decision uuid; inv uuid; pay uuid; lead uuid; curriculum uuid; curriculum_name text;
  phone integer:=100; birth date; age_months integer; started date; due date; last_due date; bill_day integer; amount integer; facts jsonb; receipt jsonb;
  students jsonb:='[]'; s jsonb; rid uuid; pipeline uuid; stages uuid[]; created_days integer; appt_day date;
  c_families integer:=0; c_students integer:=0; c_adults integer:=0; c_guardians integer:=0; c_leads integer:=0; c_sessions integer:=0;
  c_memberships integer:=0; c_invoices integer:=0; c_payments integer:=0; c_attendance integer:=0; c_overdue integer:=0;
  -- 0737 M3: the school's place among its organization's active schools (0 = the first), and the sizes that follow from it.
  loc integer; n_families integer; n_adults integer; n_leads integer;
BEGIN
  SELECT x.timezone INTO tz FROM hon.schools x WHERE x.id=p_school AND x.organization_id=p_org;
  IF tz IS NULL OR NOT EXISTS(SELECT 1 FROM pg_timezone_names WHERE name=tz) THEN RAISE EXCEPTION 'SCHOOL_TIMEZONE_INVALID' USING ERRCODE='22023'; END IF;
  today:=(now_at AT TIME ZONE tz)::date;
  SELECT count(*) INTO loc FROM hon.schools x JOIN hon.schools me ON me.id=p_school AND me.organization_id=p_org
    WHERE x.organization_id=p_org AND x.status='ACTIVE' AND x.id<>p_school AND (x.created_at,x.id)<(me.created_at,me.id);
  n_families:=greatest(10,20-4*loc); n_adults:=greatest(4,8-2*loc); n_leads:=greatest(6,15-3*loc);

  -- Programs, weekly classes and their sessions (4 weeks back, 6 weeks ahead), and a monthly plan for each program.
  FOR p IN 1..3 LOOP
    INSERT INTO hon.programs(organization_id,school_id,name,description,minimum_age_months,maximum_age_months,status)
      VALUES(p_org,p_school,prog_names[p],prog_desc[p],prog_min[p],prog_max[p],'SCHEDULED') RETURNING id INTO pid;
    PERFORM hon.demo_data_register(p_set,p_org,p_school,'programs',pid); progs:=progs||pid;
    INSERT INTO hon.class_templates(organization_id,school_id,program_id,name,room_name,capacity,booking_policy,recurrence_rule,status)
      VALUES(p_org,p_school,pid,prog_names[p],CASE WHEN p=3 THEN 'Studio B' ELSE 'Main mat' END,20,'WALK_IN',prog_rule[p],'SCHEDULED') RETURNING id INTO tid;
    PERFORM hon.demo_data_register(p_set,p_org,p_school,'class_templates',tid); templates:=templates||tid;
    INSERT INTO hon.membership_plans(organization_id,school_id,plan_code,current_version,created_by_principal_id,created_at,updated_at)
      VALUES(p_org,p_school,prog_code[p],1,p_actor,now_at,now_at) RETURNING id INTO rid;
    PERFORM hon.demo_data_register(p_set,p_org,p_school,'membership_plans',rid); plans:=plans||rid;
    INSERT INTO hon.membership_plan_versions(plan_id,version,organization_id,school_id,display_name,description,program_id,availability,currency,price_minor,
        billing_frequency,term_kind,term_months,actor_principal_id,created_at)
      VALUES(rid,1,p_org,p_school,prog_names[p]||' Monthly','Monthly tuition for '||prog_names[p]||'. Demo plan.',pid,'AVAILABLE','USD',prog_price[p],
        'MONTHLY','OPEN_ENDED',NULL,p_actor,now_at);
    INSERT INTO hon.school_demo_data_rows(table_name,row_id,key_column,set_id,organization_id,school_id,origin)
      VALUES('membership_plan_versions',rid,'plan_id',p_set,p_org,p_school,'LOADED');
  END LOOP;
  FOR d IN SELECT g::date FROM generate_series(today-28,today+42,interval '1 day') g LOOP
    FOR p IN 1..3 LOOP
      IF (p=1 AND extract(isodow FROM d) IN (1,3)) OR (p=2 AND extract(isodow FROM d) IN (1,3,5)) OR (p=3 AND extract(isodow FROM d) IN (2,4,6)) THEN
        INSERT INTO hon.class_sessions(organization_id,school_id,class_template_id,program_id,name,room_name,starts_at,ends_at,capacity,booking_policy,status)
          VALUES(p_org,p_school,templates[p],progs[p],prog_names[p],CASE WHEN p=3 THEN 'Studio B' ELSE 'Main mat' END,
            (d+CASE WHEN p=1 THEN time '16:00' WHEN p=2 THEN time '17:00' WHEN extract(isodow FROM d)=6 THEN time '10:00' ELSE time '19:00' END) AT TIME ZONE tz,
            (d+CASE WHEN p=1 THEN time '16:45' WHEN p=2 THEN time '18:00' WHEN extract(isodow FROM d)=6 THEN time '11:00' ELSE time '20:00' END) AT TIME ZONE tz,
            20,'WALK_IN',CASE WHEN d<today THEN 'COMPLETED' ELSE 'SCHEDULED' END::hon.schedule_item_status) RETURNING id INTO sid;
        PERFORM hon.demo_data_register(p_set,p_org,p_school,'class_sessions',sid); c_sessions:=c_sessions+1;
      END IF;
    END LOOP;
  END LOOP;

  -- One published belt curriculum (its name made unique when the school already has one called that).
  curriculum_name:='Karate belts';
  i:=1;
  WHILE EXISTS(SELECT 1 FROM hon.curricula x WHERE x.organization_id=p_org AND x.school_id=p_school AND x.name=curriculum_name) LOOP
    i:=i+1; curriculum_name:='Karate belts (demo '||i||')';
    IF i>20 THEN RAISE EXCEPTION 'DEMO_DATA_CURRICULUM_NAME' USING ERRCODE='22023'; END IF;
  END LOOP;
  INSERT INTO hon.curricula(organization_id,school_id,name,description,lifecycle,model_code)
    VALUES(p_org,p_school,curriculum_name,'Demo belt ranks, white to black.','PUBLISHED','LINEAR') RETURNING id INTO curriculum;
  PERFORM hon.demo_data_register(p_set,p_org,p_school,'curricula',curriculum);
  FOR j IN 1..8 LOOP
    INSERT INTO hon.curriculum_ranks(organization_id,school_id,curriculum_id,name,display_color,progression_order)
      VALUES(p_org,p_school,curriculum,belt_names[j]||' belt',belt_colors[j],j) RETURNING id INTO rid;
    PERFORM hon.demo_data_register(p_set,p_org,p_school,'curriculum_ranks',rid); belts:=belts||rid;
  END LOOP;

  -- Families: a guardian with one or two children.
  k:=0;
  FOR i IN 1..n_families LOOP
    INSERT INTO hon.families(organization_id,school_id,display_name) VALUES(p_org,p_school,surnames[i]||' family') RETURNING id INTO fam;
    PERFORM hon.demo_data_register(p_set,p_org,p_school,'families',fam); c_families:=c_families+1;
    INSERT INTO hon.people(organization_id,school_id,given_name,family_name,email,phone_e164)
      VALUES(p_org,p_school,guardians[i],surnames[i],lower(guardians[i]||'.'||surnames[i])||'@example.com','+1201555'||lpad(phone::text,4,'0'))
      RETURNING id INTO guardian;
    phone:=phone+1;
    PERFORM hon.demo_data_register(p_set,p_org,p_school,'people',guardian); c_guardians:=c_guardians+1;
    INSERT INTO hon.family_members(organization_id,school_id,family_id,person_id,member_role,is_billing_contact)
        VALUES(p_org,p_school,fam,guardian,'GUARDIAN',true) RETURNING id INTO rid;
    PERFORM hon.demo_data_register(p_set,p_org,p_school,'family_members',rid);
    INSERT INTO hon.billing_accounts(organization_id,school_id,responsible_person_id,currency,account_classification)
      VALUES(p_org,p_school,guardian,'USD','CANONICAL') RETURNING id INTO acct;
    PERFORM hon.demo_data_register(p_set,p_org,p_school,'billing_accounts',acct);
    FOR j IN 1..CASE WHEN i%2=0 THEN 2 ELSE 1 END LOOP
      k:=k+1;
      age_months:=48+((k*29)%120);  -- 4 to 13 years
      birth:=today-(age_months*30+(k*11)%28);
      INSERT INTO hon.people(organization_id,school_id,given_name,family_name) VALUES(p_org,p_school,kids[k],surnames[i]) RETURNING id INTO person;
      PERFORM hon.demo_data_register(p_set,p_org,p_school,'people',person);
      INSERT INTO hon.family_members(organization_id,school_id,family_id,person_id,member_role,is_billing_contact)
          VALUES(p_org,p_school,fam,person,'STUDENT',false) RETURNING id INTO rid;
      PERFORM hon.demo_data_register(p_set,p_org,p_school,'family_members',rid);
      INSERT INTO hon.student_profiles(organization_id,school_id,person_id,primary_family_id,birth_date) VALUES(p_org,p_school,person,fam,birth) RETURNING id INTO profile;
      PERFORM hon.demo_data_register(p_set,p_org,p_school,'student_profiles',profile); c_students:=c_students+1;
      students:=students||jsonb_build_object('person',person,'profile',profile,'account',acct,'birth',birth,
        'program',CASE WHEN extract(year FROM age(today,birth))<7 THEN 1 WHEN extract(year FROM age(today,birth))<13 THEN 2 ELSE 3 END);
    END LOOP;
  END LOOP;
  -- Adult students, each in their own family and paying for themselves.
  FOR i IN 1..n_adults LOOP
    INSERT INTO hon.families(organization_id,school_id,display_name) VALUES(p_org,p_school,split_part(adults[i],' ',2)||' family') RETURNING id INTO fam;
    PERFORM hon.demo_data_register(p_set,p_org,p_school,'families',fam); c_families:=c_families+1;
    INSERT INTO hon.people(organization_id,school_id,given_name,family_name,email,phone_e164)
      VALUES(p_org,p_school,split_part(adults[i],' ',1),split_part(adults[i],' ',2),lower(replace(adults[i],' ','.'))||'@example.com','+1201555'||lpad(phone::text,4,'0'))
      RETURNING id INTO person;
    phone:=phone+1;
    PERFORM hon.demo_data_register(p_set,p_org,p_school,'people',person);
    INSERT INTO hon.family_members(organization_id,school_id,family_id,person_id,member_role,is_billing_contact)
        VALUES(p_org,p_school,fam,person,'STUDENT',true) RETURNING id INTO rid;
    PERFORM hon.demo_data_register(p_set,p_org,p_school,'family_members',rid);
    birth:=today-((24+(i*3)%22)*365+(i*41)%300);
    INSERT INTO hon.student_profiles(organization_id,school_id,person_id,primary_family_id,birth_date) VALUES(p_org,p_school,person,fam,birth) RETURNING id INTO profile;
    PERFORM hon.demo_data_register(p_set,p_org,p_school,'student_profiles',profile); c_students:=c_students+1; c_adults:=c_adults+1;
    INSERT INTO hon.billing_accounts(organization_id,school_id,responsible_person_id,currency,account_classification)
      VALUES(p_org,p_school,person,'USD','CANONICAL') RETURNING id INTO acct;
    PERFORM hon.demo_data_register(p_set,p_org,p_school,'billing_accounts',acct);
    students:=students||jsonb_build_object('person',person,'profile',profile,'account',acct,'birth',birth,'program',3);
  END LOOP;

  -- A membership per student on its program's plan, activated the way 0334 records a legacy membership, a belt that follows
  -- the time at the school, and monthly invoices on the member's own billing day.
  i:=0;
  FOR s IN SELECT x FROM jsonb_array_elements(students) x LOOP
    i:=i+1; p:=(s->>'program')::integer; amount:=prog_price[p];
    started:=today-(45+(i*37)%320);
    INSERT INTO hon.memberships(organization_id,school_id,billing_account_id,participant_person_id,plan_code,state,term_started_at,term_ends_at,created_at)
      VALUES(p_org,p_school,(s->>'account')::uuid,(s->>'person')::uuid,prog_code[p],'DRAFT',hon.membership_local_day_start(started,tz),NULL,
        hon.membership_local_day_start(started,tz)) RETURNING id INTO m;
    PERFORM hon.demo_data_register(p_set,p_org,p_school,'memberships',m); c_memberships:=c_memberships+1;
    INSERT INTO hon.membership_plan_selections(membership_id,organization_id,school_id,plan_id,plan_version,actor_principal_id,created_at)
      VALUES(m,p_org,p_school,plans[p],1,p_actor,now_at);
    INSERT INTO hon.school_demo_data_rows(table_name,row_id,key_column,set_id,organization_id,school_id,origin)
      VALUES('membership_plan_selections',m,'membership_id',p_set,p_org,p_school,'LOADED');
    decision:=gen_random_uuid();
    facts:=jsonb_build_object('source','GENERIC_LEGACY','origin','DEMO_DATA','demoSetId',p_set,'membershipId',m,'billingAccountId',s->>'account',
      'participantPersonId',s->>'person','planCode',prog_code[p],
      'requirementsNotEvaluated','["AGREEMENT","PAYMENT","RECURRING_PAYMENT_AUTHORIZATION","FINANCIAL_RESPONSIBILITY","SCHOOL_ACTIVATION_POLICY"]'::jsonb);
    receipt:=jsonb_build_object('membershipId',m,'state','ACTIVE','version',2,'previousVersion',1,'decisionId',decision,
      'decisionBasis','STAFF_ACTIVATION_PRE_POLICY','membershipSource','GENERIC_LEGACY','origin','DEMO_DATA',
      'authorizingPermission','school.demo_data.manage','overridePermission',NULL,
      'effectivePeriod',jsonb_build_object('periodVersion',1,'startDate',to_char(started,'YYYY-MM-DD'),'endDate',NULL,'endDateInclusive',true,
        'schoolTimezone',tz,'dateSource','SUGGESTED','termStartedAt',hon.saas_ts(hon.membership_local_day_start(started,tz)),'termEndsAt',NULL),
      'acknowledgedWarnings','[]'::jsonb,'overridesUsed','[]'::jsonb,'followUps','[]'::jsonb,'adultVerification',NULL,
      'reasonCode','LEGACY_MEMBERSHIP','requirementsNotEvaluated',facts->'requirementsNotEvaluated','recordedAt',hon.saas_ts(now_at));
    INSERT INTO hon.membership_activation_decisions(id,organization_id,school_id,membership_id,prior_membership_version,next_membership_version,decision_basis,
        membership_source,actor_principal_id,authorizing_permission,override_permission,reason_code,reason_text,acknowledged_warnings,overrides,adult_verification,
        preview_digest,evaluated_facts,requirements_not_evaluated,idempotency_key,request_fingerprint,request_id,correlation_id,receipt,created_at)
      VALUES(decision,p_org,p_school,m,1,2,'STAFF_ACTIVATION_PRE_POLICY','GENERIC_LEGACY',p_actor,'billing.membership.activate',NULL,
        'LEGACY_MEMBERSHIP','Demo membership loaded to try HON.','[]'::jsonb,'[]'::jsonb,NULL,
        encode(sha256(convert_to(facts::text,'UTF8')),'hex'),facts,facts->'requirementsNotEvaluated',
        'demo-data:'||p_set::text||':'||i::text,encode(sha256(convert_to(facts::text,'UTF8')),'hex'),p_request,p_correlation,receipt,now_at);
    PERFORM hon.demo_data_register(p_set,p_org,p_school,'membership_activation_decisions',decision);
    INSERT INTO hon.membership_effective_periods(organization_id,school_id,membership_id,period_version,change_kind,start_date,end_date,school_timezone,
          term_started_at,term_ends_at,date_source,suggested_start_date,suggested_end_date,suggestion_basis,adjustment_reason,actor_principal_id,
          authorizing_permission,decision_id,created_at)
        VALUES(p_org,p_school,m,1,'INITIAL',started,NULL,tz,hon.membership_local_day_start(started,tz),NULL,'SUGGESTED',started,NULL,
          jsonb_build_object('startBasis','IMPORTED','endBasis','OPEN_ENDED'),NULL,p_actor,'billing.membership.activate',decision,now_at) RETURNING id INTO rid;
    PERFORM hon.demo_data_register(p_set,p_org,p_school,'membership_effective_periods',rid);
    UPDATE hon.memberships SET state='ACTIVE',version=version+1 WHERE id=m AND organization_id=p_org AND school_id=p_school AND state='DRAFT' AND version=1;
    IF NOT FOUND THEN RAISE EXCEPTION 'VERSION_CONFLICT' USING ERRCODE='40001'; END IF;

    -- Belt: one rank for about every two months at the school, never past brown.
    INSERT INTO hon.student_curriculum_enrollments(organization_id,school_id,student_profile_id,curriculum_id,current_rank_id,program_id,enrolled_at,status)
      VALUES(p_org,p_school,(s->>'profile')::uuid,curriculum,belts[least(7,1+(today-started)/60)],progs[p],hon.membership_local_day_start(started,tz),'ACTIVE')
      RETURNING id INTO rid;
    PERFORM hon.demo_data_register(p_set,p_org,p_school,'student_curriculum_enrollments',rid);

    -- Billing day 1..28. The last three billing days that have passed (on or after the start), the next one once it is 7 days away.
    bill_day:=1+(i*7)%28;
    last_due:=make_date(extract(year FROM today)::integer,extract(month FROM today)::integer,bill_day);
    IF last_due>today THEN last_due:=(last_due-interval '1 month')::date; END IF;
    FOR j IN -2..1 LOOP
      due:=(last_due+make_interval(months=>j))::date;
      CONTINUE WHEN due<started OR (j=1 AND due-7>today);
      INSERT INTO hon.invoices(organization_id,school_id,billing_account_id,membership_id,status,currency,subtotal_minor,discount_minor,total_minor,due_at,created_at)
        VALUES(p_org,p_school,(s->>'account')::uuid,m,'ISSUED','USD',amount,0,amount,hon.membership_local_day_start(due+1,tz)-interval '1 second',
          least(now_at,hon.membership_local_day_start(due-7,tz))) RETURNING id INTO inv;
      PERFORM hon.demo_data_register(p_set,p_org,p_school,'invoices',inv); c_invoices:=c_invoices+1;
      -- Paid on or before the day, except the latest one of three members (overdue once its day has passed).
      IF j<0 OR (j=0 AND i NOT IN (5,17,29)) THEN
        INSERT INTO hon.invoice_payment_records(organization_id,school_id,invoice_id,amount_minor,currency,received_on,method,note,actor_principal_id)
          VALUES(p_org,p_school,inv,amount,'USD',greatest(due-(i%3),started),CASE WHEN i%2=0 THEN 'CASH' ELSE 'CARD_TERMINAL' END,'Demo payment',p_actor) RETURNING id INTO pay;
        PERFORM hon.demo_data_register(p_set,p_org,p_school,'invoice_payment_records',pay); c_payments:=c_payments+1;
        UPDATE hon.invoices SET status='PAID',version=version+1 WHERE id=inv;
      ELSIF j=0 AND due<today THEN c_overdue:=c_overdue+1;
      END IF;
    END LOOP;
    INSERT INTO hon.membership_payment_schedules(organization_id,school_id,membership_id,frequency,amount_minor,currency,next_charge_at,auto_renew,status)
        VALUES(p_org,p_school,m,'MONTHLY',amount,'USD',hon.membership_local_day_start((last_due+interval '1 month')::date,tz),true,'ACTIVE') RETURNING id INTO rid;
    PERFORM hon.demo_data_register(p_set,p_org,p_school,'membership_payment_schedules',rid);
  END LOOP;

  -- Attendance for past classes, in its own helper (it never reads billing or plan state).
  c_attendance:=hon.school_demo_data_attendance(p_org,p_school,p_actor,p_set,tz,students,progs,prog_min,prog_max);

  -- Leads in the school's first pipeline (its open, visible stages), or a demo pipeline when it has none.
  SELECT x.id INTO pipeline FROM hon.crm_pipelines x WHERE x.organization_id=p_org AND x.school_id=p_school
    AND EXISTS(SELECT 1 FROM hon.crm_pipeline_stages t WHERE t.pipeline_id=x.id AND t.terminal_status IS NULL AND t.hidden_at IS NULL)
    ORDER BY x.created_at,x.id LIMIT 1;
  IF pipeline IS NULL THEN
    INSERT INTO hon.crm_pipelines(organization_id,school_id,name) VALUES(p_org,p_school,'Demo leads') RETURNING id INTO pipeline;
    PERFORM hon.demo_data_register(p_set,p_org,p_school,'crm_pipelines',pipeline);
    FOR j IN 1..4 LOOP
      INSERT INTO hon.crm_pipeline_stages(organization_id,school_id,pipeline_id,name,position,color)
          VALUES(p_org,p_school,pipeline,(ARRAY['New','Contacted','Trial booked','Trial done'])[j],j,(ARRAY['BLUE','SKY','VIOLET','GREEN'])[j]) RETURNING id INTO rid;
      PERFORM hon.demo_data_register(p_set,p_org,p_school,'crm_pipeline_stages',rid);
    END LOOP;
  END IF;
  SELECT array_agg(t.id ORDER BY t.position) INTO stages FROM hon.crm_pipeline_stages t
    WHERE t.pipeline_id=pipeline AND t.organization_id=p_org AND t.school_id=p_school AND t.terminal_status IS NULL AND t.hidden_at IS NULL;
  FOR i IN 1..n_leads LOOP
    INSERT INTO hon.people(organization_id,school_id,given_name,family_name,email,phone_e164)
      VALUES(p_org,p_school,split_part(leads[i],' ',1),split_part(leads[i],' ',2),lower(replace(leads[i],' ','.'))||'@example.com','+1201555'||lpad(phone::text,4,'0'))
      RETURNING id INTO person;
    phone:=phone+1;
    PERFORM hon.demo_data_register(p_set,p_org,p_school,'people',person);
    created_days:=(i*3)%21;
    INSERT INTO hon.crm_leads(organization_id,school_id,primary_person_id,pipeline_id,pipeline_stage_id,status,source_code,program_interest_code,attribution,
        next_follow_up_at,created_at,updated_at)
      VALUES(p_org,p_school,person,pipeline,stages[1+(i-1)%cardinality(stages)],'OPEN',(ARRAY['WEBSITE','WALK_IN','REFERRAL','FACEBOOK','GOOGLE'])[1+i%5],
        prog_code[1+i%3],'{}'::jsonb,CASE WHEN i%3=0 THEN NULL ELSE now_at+make_interval(days=>i%6) END,now_at-make_interval(days=>created_days),now_at)
      RETURNING id INTO lead;
    PERFORM hon.demo_data_register(p_set,p_org,p_school,'crm_leads',lead); c_leads:=c_leads+1;
    -- Trial classes: a third have one booked in the coming week, a quarter came to one since they got in touch.
    appt_day:=CASE WHEN i%3=0 THEN today+1+i%5 WHEN i%4=1 AND created_days>=2 THEN today-greatest(1,created_days/2) END;
    IF appt_day IS NOT NULL THEN
      INSERT INTO hon.crm_appointments(organization_id,school_id,crm_lead_id,appointment_type,status,starts_at,ends_at,location,created_by_principal_id,created_at,updated_at)
        VALUES(p_org,p_school,lead,'TRIAL',CASE WHEN appt_day<today THEN 'COMPLETED' ELSE 'SCHEDULED' END::hon.crm_appointment_status,
          (appt_day+time '17:00') AT TIME ZONE tz,(appt_day+time '17:45') AT TIME ZONE tz,'Main mat',p_actor,
          least(now_at,now_at-make_interval(days=>created_days)+interval '1 hour'),now_at) RETURNING id INTO rid;
      PERFORM hon.demo_data_register(p_set,p_org,p_school,'crm_appointments',rid);
    END IF;
  END LOOP;
  IF phone>199 THEN RAISE EXCEPTION 'DEMO_DATA_PHONE_RANGE' USING ERRCODE='22023'; END IF;

  RETURN jsonb_build_object('families',c_families,'guardians',c_guardians,'students',c_students,'adultStudents',c_adults,'leads',c_leads,
    'programs',3,'classes',3,'classSessions',c_sessions,'memberships',c_memberships,'invoices',c_invoices,'payments',c_payments,
    'overdueInvoices',c_overdue,'attendance',c_attendance);
END $$;

DO $$ DECLARE r text; f text; BEGIN
  FOREACH f IN ARRAY ARRAY['hon.add_school_location_from_hq_human(text,uuid,uuid,jsonb,text,uuid,uuid)','hon.school_demo_data_write(uuid,uuid,uuid,uuid,uuid,uuid)'] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC',f);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker','hon_communication_worker','hon_automation_worker') LOOP
      EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I',f,r); END LOOP;
  END LOOP;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='hon_runtime') THEN
    GRANT EXECUTE ON FUNCTION hon.add_school_location_from_hq_human(text,uuid,uuid,jsonb,text,uuid,uuid) TO hon_runtime;
  END IF;
END $$;

COMMIT;
