BEGIN;

-- 0797 (coordinator 2026-12-15): booking page self-service. Owner approved item 7 of the Manus CRM gap list (2026-12-15).
-- Spec: docs/architecture/BOOKING_PAGE_SELF_SERVICE.md.
-- P1 Each booking type has an optional page: what to bring, up to 8 FAQ pairs and a map address. Staff edit it with the
--    0286 save (an optional `page` key; omitted on edit keeps the saved page). The staff and public reads return it.
-- P2 A family finds its own booking with the booking code (time and status only).
-- P3 A family moves its BOOKED, not started booking to another time the type offers now (0286 time rule, closure days
--    skipped since 0796) with a spot left, at most 5 times. The type lock serializes it with bookings. Nobody is contacted.
-- Add to calendar, invite a friend and the manage link are web only. No new table; the runtime gains EXECUTE on two public
-- functions that answer INVALID for a suspended school or lapsed entitlement (0286 posture).
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname=current_user AND (rolsuper OR rolbypassrls)
    AND rolname NOT IN ('hon_runtime','anon','authenticated','service_role')) THEN RAISE EXCEPTION 'Trusted migration owner required'; END IF;
  IF to_regprocedure('hon.cancel_public_school_booking_type_booking(text,jsonb)') IS NULL
    OR to_regprocedure('hon.calendar_closure_on(uuid,uuid,date)') IS NULL THEN
    RAISE EXCEPTION '0797 requires 0286 and 0796'; END IF;
END $$;

-- ---------- columns ----------
ALTER TABLE hon.school_booking_types
  ADD COLUMN what_to_bring text NOT NULL DEFAULT '' CHECK (hon.school_booking_text_ok(what_to_bring,1000)),
  ADD COLUMN faq jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(faq)='array' AND jsonb_array_length(faq)<=8),
  ADD COLUMN map_address text NOT NULL DEFAULT '' CHECK (hon.school_event_text_ok(map_address,0,200));
ALTER TABLE hon.school_booking_type_bookings
  ADD COLUMN reschedule_count integer NOT NULL DEFAULT 0 CHECK (reschedule_count BETWEEN 0 AND 5),
  ADD COLUMN rescheduled_at timestamptz,
  ADD CONSTRAINT school_booking_type_bookings_rescheduled_check CHECK ((reschedule_count=0)=(rescheduled_at IS NULL));

-- ---------- P1 page ----------
-- The staff page input: {whatToBring, faq:[{question, answer}], mapAddress}, exact keys.
CREATE FUNCTION hon.school_booking_type_page_input(p jsonb) RETURNS jsonb
LANGUAGE plpgsql IMMUTABLE SET search_path=pg_catalog,hon AS $$
DECLARE q jsonb; faq jsonb:='[]'::jsonb;
BEGIN
  IF jsonb_typeof(p) IS DISTINCT FROM 'object' OR NOT p ?& ARRAY['whatToBring','faq','mapAddress']
    OR EXISTS(SELECT 1 FROM jsonb_object_keys(p) k WHERE k NOT IN ('whatToBring','faq','mapAddress'))
    OR jsonb_typeof(p->'whatToBring') IS DISTINCT FROM 'string' OR NOT hon.school_booking_text_ok(p->>'whatToBring',1000)
    OR jsonb_typeof(p->'mapAddress') IS DISTINCT FROM 'string' OR NOT hon.school_event_text_ok(p->>'mapAddress',0,200)
    OR jsonb_typeof(p->'faq') IS DISTINCT FROM 'array' OR jsonb_array_length(p->'faq')>8 THEN
    RAISE EXCEPTION 'VALIDATION_FAILED' USING ERRCODE='22023'; END IF;
  FOR q IN SELECT e FROM jsonb_array_elements(p->'faq') e LOOP
    IF jsonb_typeof(q) IS DISTINCT FROM 'object' OR NOT q ?& ARRAY['question','answer'] OR EXISTS(SELECT 1 FROM jsonb_object_keys(q) k WHERE k NOT IN ('question','answer'))
      OR jsonb_typeof(q->'question') IS DISTINCT FROM 'string' OR NOT hon.school_event_text_ok(q->>'question',1,200)
      OR jsonb_typeof(q->'answer') IS DISTINCT FROM 'string' OR NOT hon.school_booking_text_ok(q->>'answer',1000) OR q->>'answer'='' THEN
      RAISE EXCEPTION 'VALIDATION_FAILED' USING ERRCODE='22023'; END IF;
    faq:=faq||jsonb_build_array(jsonb_build_object('question',q->>'question','answer',q->>'answer'));
  END LOOP;
  RETURN jsonb_build_object('whatToBring',p->>'whatToBring','faq',faq,'mapAddress',p->>'mapAddress');
END $$;

-- Called only from definer functions (reads with their privileges).
CREATE FUNCTION hon.school_booking_type_page_json(x hon.school_booking_types) RETURNS jsonb
LANGUAGE sql STABLE SET search_path=pg_catalog,hon AS $$
  SELECT jsonb_build_object('whatToBring',x.what_to_bring,'faq',x.faq,'mapAddress',x.map_address)
$$;

-- ---------- P3 booking guard: a time change only as a counted reschedule ----------
CREATE OR REPLACE FUNCTION hon.guard_school_booking_type_booking() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
BEGIN
  IF TG_OP='DELETE' THEN RAISE EXCEPTION 'SCHOOL_BOOKING_TYPE_BOOKING_IMMUTABLE' USING ERRCODE='55000'; END IF;
  IF TG_OP='INSERT' THEN
    IF NEW.version<>1 OR NEW.status<>'BOOKED' OR NEW.reschedule_count<>0 OR NEW.rescheduled_at IS NOT NULL THEN RAISE EXCEPTION 'SCHOOL_BOOKING_TYPE_BOOKING_IMMUTABLE' USING ERRCODE='55000'; END IF;
    RETURN NEW;
  END IF;
  IF (NEW.id,NEW.type_id,NEW.organization_id,NEW.school_id,NEW.family_name,NEW.email,NEW.mobile,
      NEW.questions,NEW.answers,NEW.waiver_hash,NEW.waiver_accepted_at,NEW.key_hash,NEW.payload_hash,NEW.code_hash,NEW.created_at)
      IS DISTINCT FROM (OLD.id,OLD.type_id,OLD.organization_id,OLD.school_id,OLD.family_name,OLD.email,OLD.mobile,
      OLD.questions,OLD.answers,OLD.waiver_hash,OLD.waiver_accepted_at,OLD.key_hash,OLD.payload_hash,OLD.code_hash,OLD.created_at)
    OR NEW.version<>OLD.version+1 THEN
    RAISE EXCEPTION 'SCHOOL_BOOKING_TYPE_BOOKING_IMMUTABLE' USING ERRCODE='55000'; END IF;
  IF (NEW.starts_at,NEW.ends_at,NEW.local_date,NEW.local_start,NEW.reschedule_count,NEW.rescheduled_at)
      IS NOT DISTINCT FROM (OLD.starts_at,OLD.ends_at,OLD.local_date,OLD.local_start,OLD.reschedule_count,OLD.rescheduled_at) THEN
    -- 0286 status changes; the time never changes with them.
    IF NOT ((OLD.status,NEW.status) IN (('BOOKED','ARRIVED'),('BOOKED','CANCELLED'),('ARRIVED','BOOKED'))) THEN
      RAISE EXCEPTION 'SCHOOL_BOOKING_TYPE_BOOKING_IMMUTABLE' USING ERRCODE='55000'; END IF;
  -- 0797 P3: a reschedule moves a BOOKED booking to another time, counted.
  ELSIF NOT (OLD.status='BOOKED' AND NEW.status='BOOKED' AND NEW.reschedule_count=OLD.reschedule_count+1 AND NEW.rescheduled_at IS NOT NULL
      AND NEW.starts_at IS DISTINCT FROM OLD.starts_at AND NEW.ends_at>NEW.starts_at) THEN
    RAISE EXCEPTION 'SCHOOL_BOOKING_TYPE_BOOKING_IMMUTABLE' USING ERRCODE='55000'; END IF;
  RETURN NEW;
END $$;

-- ---------- P1 staff input, save and reads ----------
CREATE OR REPLACE FUNCTION hon.school_booking_type_input(p jsonb) RETURNS jsonb
LANGUAGE plpgsql STABLE SET search_path=pg_catalog,hon AS $$
DECLARE k text; w jsonb; q jsonb; dur integer; hours jsonb; qs jsonb:='[]'::jsonb; page jsonb;
  keys text[]:=ARRAY['expectedVersion','name','description','template','durationMinutes','spotsPerTime','weeklyHours','horizonDays',
    'noticeHours','audience','questions','waiver','thankYou'];
BEGIN
  -- 0797 P1: an optional page (what to bring, FAQ, map address).
  IF jsonb_typeof(p) IS DISTINCT FROM 'object' OR octet_length(p::text)>32768 OR NOT p ?& keys
    OR EXISTS(SELECT 1 FROM jsonb_object_keys(p) x WHERE x<>ALL(keys) AND x<>'page')
    OR jsonb_typeof(p->'expectedVersion') IS DISTINCT FROM 'number' OR (p->>'expectedVersion') !~ '^(0|[1-9][0-9]{0,8})$'
    OR jsonb_typeof(p->'durationMinutes') IS DISTINCT FROM 'number' OR (p->>'durationMinutes') !~ '^[1-9][0-9]{1,2}$' OR (p->>'durationMinutes')::integer NOT BETWEEN 10 AND 240
    OR jsonb_typeof(p->'spotsPerTime') IS DISTINCT FROM 'number' OR (p->>'spotsPerTime') !~ '^[1-9][0-9]?$' OR (p->>'spotsPerTime')::integer NOT BETWEEN 1 AND 50
    OR jsonb_typeof(p->'horizonDays') IS DISTINCT FROM 'number' OR (p->>'horizonDays') !~ '^[1-9][0-9]?$' OR (p->>'horizonDays')::integer NOT BETWEEN 1 AND 90
    OR jsonb_typeof(p->'noticeHours') IS DISTINCT FROM 'number' OR (p->>'noticeHours') !~ '^(0|[1-9][0-9]{0,2})$' OR (p->>'noticeHours')::integer NOT BETWEEN 0 AND 168
    OR jsonb_typeof(p->'template') IS DISTINCT FROM 'string' OR (p->>'template') NOT IN ('TEST_RESERVATION','SECOND_TRIAL','PARENT_MEETING','OTHER')
    OR jsonb_typeof(p->'audience') IS DISTINCT FROM 'string' OR (p->>'audience') NOT IN ('OPEN','FAMILIES_ONLY')
    OR jsonb_typeof(p->'name') IS DISTINCT FROM 'string' OR NOT hon.school_event_text_ok(p->>'name',1,80)
    OR jsonb_typeof(p->'weeklyHours') IS DISTINCT FROM 'array' OR jsonb_array_length(p->'weeklyHours') NOT BETWEEN 1 AND 14
    OR jsonb_typeof(p->'questions') IS DISTINCT FROM 'array' OR jsonb_array_length(p->'questions')>5 THEN
    RAISE EXCEPTION 'VALIDATION_FAILED' USING ERRCODE='22023'; END IF;
  FOREACH k IN ARRAY ARRAY['description','waiver','thankYou'] LOOP
    IF jsonb_typeof(p->k) IS DISTINCT FROM 'string' OR NOT hon.school_booking_text_ok(p->>k,CASE k WHEN 'waiver' THEN 4000 ELSE 500 END) THEN
      RAISE EXCEPTION 'VALIDATION_FAILED' USING ERRCODE='22023'; END IF;
  END LOOP;
  dur:=(p->>'durationMinutes')::integer;
  FOR w IN SELECT e FROM jsonb_array_elements(p->'weeklyHours') e LOOP
    IF jsonb_typeof(w) IS DISTINCT FROM 'object' OR NOT w ?& ARRAY['day','start','end'] OR EXISTS(SELECT 1 FROM jsonb_object_keys(w) x WHERE x NOT IN ('day','start','end'))
      OR jsonb_typeof(w->'day') IS DISTINCT FROM 'number' OR (w->>'day') !~ '^[1-7]$'
      OR jsonb_typeof(w->'start') IS DISTINCT FROM 'string' OR (w->>'start') !~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'
      OR jsonb_typeof(w->'end') IS DISTINCT FROM 'string' OR (w->>'end') !~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'
      OR (w->>'end')::time-(w->>'start')::time<make_interval(mins=>dur) THEN
      RAISE EXCEPTION 'VALIDATION_FAILED' USING ERRCODE='22023'; END IF;
  END LOOP;
  IF EXISTS(SELECT 1 FROM jsonb_array_elements(p->'weeklyHours') WITH ORDINALITY a(e,i) JOIN jsonb_array_elements(p->'weeklyHours') WITH ORDINALITY b(e,j)
      ON a.i<b.j AND a.e->>'day'=b.e->>'day' AND (a.e->>'start')::time<(b.e->>'end')::time AND (b.e->>'start')::time<(a.e->>'end')::time) THEN
    RAISE EXCEPTION 'VALIDATION_FAILED' USING ERRCODE='22023'; END IF;
  SELECT jsonb_agg(jsonb_build_object('day',(e->>'day')::integer,'start',e->>'start','end',e->>'end') ORDER BY (e->>'day')::integer,e->>'start')
    INTO hours FROM jsonb_array_elements(p->'weeklyHours') e;
  FOR q IN SELECT e FROM jsonb_array_elements(p->'questions') e LOOP
    IF jsonb_typeof(q) IS DISTINCT FROM 'object' OR NOT q ?& ARRAY['label','kind','required'] OR EXISTS(SELECT 1 FROM jsonb_object_keys(q) x WHERE x NOT IN ('label','kind','required'))
      OR jsonb_typeof(q->'label') IS DISTINCT FROM 'string' OR NOT hon.school_event_text_ok(q->>'label',1,120)
      OR jsonb_typeof(q->'kind') IS DISTINCT FROM 'string' OR (q->>'kind') NOT IN ('TEXT','YES_NO')
      OR jsonb_typeof(q->'required') IS DISTINCT FROM 'boolean' THEN
      RAISE EXCEPTION 'VALIDATION_FAILED' USING ERRCODE='22023'; END IF;
    qs:=qs||jsonb_build_array(jsonb_build_object('label',q->>'label','kind',q->>'kind','required',(q->>'required')::boolean));
  END LOOP;
  IF p ? 'page' THEN page:=hon.school_booking_type_page_input(p->'page'); END IF;
  RETURN jsonb_build_object('page',page,'expectedVersion',(p->>'expectedVersion')::integer,'name',p->>'name','description',p->>'description','template',p->>'template',
    'durationMinutes',dur,'spotsPerTime',(p->>'spotsPerTime')::integer,'weeklyHours',hours,'horizonDays',(p->>'horizonDays')::integer,
    'noticeHours',(p->>'noticeHours')::integer,'audience',p->>'audience','questions',qs,'waiver',p->>'waiver','thankYou',p->>'thankYou');
END $$;

CREATE OR REPLACE FUNCTION hon.school_booking_type_json(x hon.school_booking_types) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
  SELECT jsonb_build_object('typeId',x.id,'publicId',x.public_id,'name',x.name,'description',x.description,'template',x.template,
    'durationMinutes',x.duration_minutes,'spotsPerTime',x.spots_per_time,'weeklyHours',x.weekly_hours,'horizonDays',x.horizon_days,
    'noticeHours',x.notice_hours,'audience',x.audience,'questions',x.questions,'waiver',x.waiver,'thankYou',x.thank_you,
    'page',hon.school_booking_type_page_json(x),'status',x.status,'version',x.version,
    'upcomingCount',(SELECT count(*) FROM hon.school_booking_type_bookings b WHERE b.type_id=x.id AND b.status<>'CANCELLED' AND b.starts_at>=clock_timestamp())::integer,
    'createdAt',hon.school_booking_type_utc(x.created_at))
$$;

CREATE OR REPLACE FUNCTION hon.save_school_booking_type(subject text,selected uuid,p jsonb,key text,request uuid,correlation uuid) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE org uuid:=hon.current_organization_id(); school uuid:=hon.current_school_id(); actor uuid; fp text; replay jsonb; v jsonb;
  x hon.school_booking_types%ROWTYPE; prior jsonb; result jsonb; most integer;
BEGIN
  IF NOT hon.membership_command_args_ok(subject,key,request,correlation) THEN RAISE EXCEPTION 'VALIDATION_FAILED' USING ERRCODE='22023'; END IF;
  v:=hon.school_booking_type_input(p);
  IF (selected IS NULL)<>((v->>'expectedVersion')::integer=0) THEN RAISE EXCEPTION 'VALIDATION_FAILED' USING ERRCODE='22023'; END IF;
  fp:=encode(sha256(convert_to(jsonb_build_object('operation','schedule.booking_type.save','typeId',selected,'input',v)::text,'UTF8')),'hex');
  replay:=hon.class_series_command_begin(subject,key,fp);
  actor:=hon.require_class_series_actor(subject);
  IF replay IS NOT NULL THEN RETURN jsonb_build_object('receipt',replay,'replayed',true); END IF;
  IF selected IS NULL THEN
    PERFORM pg_advisory_xact_lock(hashtextextended('hon.school_booking_types:'||school::text,0));
    IF (SELECT count(*) FROM hon.school_booking_types t WHERE t.organization_id=org AND t.school_id=school AND t.status<>'ARCHIVED')>=20 THEN
      RAISE EXCEPTION 'SCHOOL_BOOKING_TYPE_LIMIT' USING ERRCODE='40001'; END IF;
    INSERT INTO hon.school_booking_types(organization_id,school_id,name,description,template,duration_minutes,spots_per_time,weekly_hours,horizon_days,
        notice_hours,audience,questions,waiver,thank_you,actor_principal_id,what_to_bring,faq,map_address)
      VALUES(org,school,v->>'name',v->>'description',v->>'template',(v->>'durationMinutes')::integer,(v->>'spotsPerTime')::integer,v->'weeklyHours',
        (v->>'horizonDays')::integer,(v->>'noticeHours')::integer,v->>'audience',v->'questions',v->>'waiver',v->>'thankYou',actor,
        coalesce(v#>>'{page,whatToBring}',''),coalesce(v#>'{page,faq}','[]'::jsonb),coalesce(v#>>'{page,mapAddress}','')) RETURNING * INTO x;
    prior:=NULL;
  ELSE
    SELECT * INTO x FROM hon.school_booking_types t WHERE t.id=selected AND t.organization_id=org AND t.school_id=school FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'SCHOOL_BOOKING_TYPE_NOT_FOUND' USING ERRCODE='P0002'; END IF;
    IF x.version<>(v->>'expectedVersion')::integer THEN RAISE EXCEPTION 'VERSION_CONFLICT' USING ERRCODE='40001'; END IF;
    IF x.status='ARCHIVED' THEN RAISE EXCEPTION 'SCHOOL_BOOKING_TYPE_ARCHIVED' USING ERRCODE='40001'; END IF;
    SELECT coalesce(max(n),0) INTO most FROM (SELECT count(*)::integer n FROM hon.school_booking_type_bookings b
      WHERE b.type_id=x.id AND b.status<>'CANCELLED' AND b.starts_at>=clock_timestamp() GROUP BY b.starts_at) c;
    IF (v->>'spotsPerTime')::integer<most THEN RAISE EXCEPTION 'SCHOOL_BOOKING_TYPE_SPOTS_BELOW_BOOKED' USING ERRCODE='40001'; END IF;
    prior:=jsonb_build_object('typeId',x.id,'status',x.status,'version',x.version);
    UPDATE hon.school_booking_types SET name=v->>'name',description=v->>'description',template=v->>'template',duration_minutes=(v->>'durationMinutes')::integer,
      spots_per_time=(v->>'spotsPerTime')::integer,weekly_hours=v->'weeklyHours',horizon_days=(v->>'horizonDays')::integer,notice_hours=(v->>'noticeHours')::integer,
      audience=v->>'audience',questions=v->'questions',waiver=v->>'waiver',thank_you=v->>'thankYou',
      what_to_bring=coalesce(v#>>'{page,whatToBring}',what_to_bring),faq=coalesce(v#>'{page,faq}',faq),map_address=coalesce(v#>>'{page,mapAddress}',map_address),
      version=version+1,updated_at=clock_timestamp()
      WHERE id=x.id RETURNING * INTO x;
  END IF;
  result:=jsonb_build_object('bookingType',hon.school_booking_type_json(x));
  PERFORM hon.school_booking_type_command_finish(subject,key,actor,result,'schedule.booking_type.save','SCHOOL_BOOKING_TYPE',x.id,prior,
    jsonb_build_object('typeId',x.id,'status',x.status,'version',x.version),'schedule.booking_type.saved',x.version,request,correlation);
  RETURN jsonb_build_object('receipt',result,'replayed',false);
END $$;

CREATE OR REPLACE FUNCTION hon.read_public_school_booking_type(pid text) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE x hon.school_booking_types%ROWTYPE; tz text; branding jsonb;
BEGIN
  x:=hon.public_school_booking_type(pid);
  IF x.id IS NULL THEN RETURN NULL; END IF;
  SELECT s.timezone INTO tz FROM hon.schools s WHERE s.id=x.school_id AND s.organization_id=x.organization_id;
  branding:=hon.read_public_school_branding(x.school_id);
  IF branding IS NULL THEN RETURN NULL; END IF;
  RETURN jsonb_build_object('publicId',x.public_id,'schoolName',branding->>'schoolName',
    'branding',jsonb_build_object('logoUrl',branding->'logoUrl','coverUrl',branding->'coverUrl','accentColor',branding->'accentColor','contactLine',branding->'contactLine'),
    'name',x.name,'description',x.description,'template',x.template,'durationMinutes',x.duration_minutes,'audience',x.audience,
    'questions',x.questions,'waiver',x.waiver,'timezone',tz,'page',hon.school_booking_type_page_json(x),
    'status',CASE x.status WHEN 'ACTIVE' THEN 'OPEN' WHEN 'PAUSED' THEN 'PAUSED' ELSE 'CLOSED' END,
    'times',CASE WHEN x.status='ACTIVE' AND x.audience='OPEN' THEN coalesce((SELECT jsonb_agg(jsonb_build_object('startsAt',hon.school_booking_type_utc(t.starts_at),
      'localDate',to_char(t.local_date,'YYYY-MM-DD'),'localStart',to_char(t.local_start,'HH24:MI'),
      'localEnd',to_char(t.local_start+make_interval(mins=>x.duration_minutes),'HH24:MI'),
      'spotsLeft',greatest(x.spots_per_time-hon.school_booking_type_taken(x.id,t.starts_at),0)) ORDER BY t.starts_at)
      FROM hon.school_booking_type_times(x,tz,400) t),'[]'::jsonb) ELSE '[]'::jsonb END);
END $$;

-- ---------- P2/P3 family self-service ----------
-- The booking a code names, under the type's code counter (shared with 0286 cancel). NULL when not found or throttled
-- (`why` says which).
CREATE FUNCTION hon.public_school_booking_type_code_booking(x hon.school_booking_types,p jsonb,keys text[],OUT b hon.school_booking_type_bookings,OUT why text)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE code text;
BEGIN
  IF jsonb_typeof(p) IS DISTINCT FROM 'object' OR NOT p ?& keys OR EXISTS(SELECT 1 FROM jsonb_object_keys(p) k WHERE k<>ALL(keys))
    OR jsonb_typeof(p->'code') IS DISTINCT FROM 'string' THEN why:='INVALID'; RETURN; END IF;
  code:=upper(replace(p->>'code','-',''));
  IF code !~ '^[A-F0-9]{12}$' THEN why:='INVALID'; RETURN; END IF;
  DELETE FROM hon.school_booking_type_rates WHERE type_id=x.id AND window_start<=clock_timestamp()-interval '1 hour';
  IF NOT hon.take_school_booking_type_rate(x.id,'CANCEL_ATTEMPTS',300) THEN why:='RATE_LIMITED'; RETURN; END IF;
  SELECT * INTO b FROM hon.school_booking_type_bookings y WHERE y.type_id=x.id AND y.code_hash=encode(sha256(convert_to(x.hash_secret||':code-check:'||code,'UTF8')),'hex') FOR UPDATE;
  IF NOT FOUND THEN why:='INVALID'; END IF;
END $$;

-- P2: {code} -> {result FOUND, startsAt, endsAt, localDate, localStart, durationMinutes, status, rescheduleLeft} or INVALID / RATE_LIMITED.
CREATE FUNCTION hon.read_public_school_booking_type_booking(pid text,p jsonb) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE x hon.school_booking_types%ROWTYPE; hit record;
BEGIN
  IF pid IS NULL OR pid !~ '^[a-f0-9]{48}$' THEN RETURN jsonb_build_object('result','INVALID'); END IF;
  x:=hon.public_school_booking_type(pid);
  IF x.id IS NULL THEN RETURN jsonb_build_object('result','INVALID'); END IF;
  PERFORM 1 FROM hon.organizations WHERE id=x.organization_id AND status='ACTIVE' FOR SHARE; IF NOT FOUND THEN RETURN jsonb_build_object('result','INVALID'); END IF;
  PERFORM 1 FROM hon.schools WHERE id=x.school_id AND organization_id=x.organization_id AND status='ACTIVE' FOR SHARE; IF NOT FOUND THEN RETURN jsonb_build_object('result','INVALID'); END IF;
  SELECT * INTO x FROM hon.school_booking_types WHERE id=x.id FOR SHARE;
  hit:=hon.public_school_booking_type_code_booking(x,p,ARRAY['code']);
  IF hit.why IS NOT NULL THEN RETURN jsonb_build_object('result',hit.why); END IF;
  RETURN jsonb_build_object('result','FOUND','startsAt',hon.school_booking_type_utc((hit.b).starts_at),'endsAt',hon.school_booking_type_utc((hit.b).ends_at),
    'localDate',to_char((hit.b).local_date,'YYYY-MM-DD'),'localStart',to_char((hit.b).local_start,'HH24:MI'),
    'durationMinutes',(extract(epoch FROM (hit.b).ends_at-(hit.b).starts_at)/60)::integer,'status',(hit.b).status,
    'rescheduleLeft',5-(hit.b).reschedule_count);
END $$;

-- P3: {code, startsAt} -> {result RESCHEDULED, startsAt, localDate, localStart} or INVALID, STARTED, CLOSED, TIME_NOT_OFFERED,
-- FULL, LIMIT, RATE_LIMITED. The time it already has answers RESCHEDULED and changes nothing.
CREATE FUNCTION hon.reschedule_public_school_booking_type_booking(pid text,p jsonb) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE x hon.school_booking_types%ROWTYPE; hit record; b hon.school_booking_type_bookings%ROWTYPE; tz text; s timestamptz;
  request uuid:=gen_random_uuid(); prior jsonb;
BEGIN
  IF pid IS NULL OR pid !~ '^[a-f0-9]{48}$' OR jsonb_typeof(p) IS DISTINCT FROM 'object' OR jsonb_typeof(p->'startsAt') IS DISTINCT FROM 'string'
    OR (p->>'startsAt') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:00\.000Z$' THEN RETURN jsonb_build_object('result','INVALID'); END IF;
  BEGIN s:=(p->>'startsAt')::timestamptz; EXCEPTION WHEN others THEN RETURN jsonb_build_object('result','INVALID'); END;
  x:=hon.public_school_booking_type(pid);
  IF x.id IS NULL THEN RETURN jsonb_build_object('result','INVALID'); END IF;
  -- The 0286 booking lock order: organization -> school -> type (FOR UPDATE, so spot counts hold) -> booking.
  PERFORM 1 FROM hon.organizations WHERE id=x.organization_id AND status='ACTIVE' FOR SHARE; IF NOT FOUND THEN RETURN jsonb_build_object('result','INVALID'); END IF;
  SELECT timezone INTO tz FROM hon.schools WHERE id=x.school_id AND organization_id=x.organization_id AND status='ACTIVE' FOR SHARE;
  IF NOT FOUND THEN RETURN jsonb_build_object('result','INVALID'); END IF;
  SELECT * INTO x FROM hon.school_booking_types WHERE id=x.id FOR UPDATE;
  hit:=hon.public_school_booking_type_code_booking(x,p,ARRAY['code','startsAt']);
  IF hit.why IS NOT NULL THEN RETURN jsonb_build_object('result',hit.why); END IF;
  b:=hit.b;
  IF b.status<>'BOOKED' THEN RETURN jsonb_build_object('result','INVALID'); END IF;
  IF b.starts_at<=clock_timestamp() THEN RETURN jsonb_build_object('result','STARTED'); END IF;
  IF b.starts_at=s THEN RETURN jsonb_build_object('result','RESCHEDULED','startsAt',hon.school_booking_type_utc(b.starts_at),
    'localDate',to_char(b.local_date,'YYYY-MM-DD'),'localStart',to_char(b.local_start,'HH24:MI')); END IF;
  IF x.status<>'ACTIVE' OR x.audience<>'OPEN' THEN RETURN jsonb_build_object('result','CLOSED'); END IF;
  IF b.reschedule_count>=5 THEN RETURN jsonb_build_object('result','LIMIT'); END IF;
  IF NOT hon.school_booking_type_time_ok(x,tz,s) THEN RETURN jsonb_build_object('result','TIME_NOT_OFFERED'); END IF;
  IF hon.school_booking_type_taken(x.id,s)>=x.spots_per_time THEN RETURN jsonb_build_object('result','FULL'); END IF;
  prior:=jsonb_build_object('bookingId',b.id,'typeId',x.id,'startsAt',hon.school_booking_type_utc(b.starts_at),'version',b.version);
  UPDATE hon.school_booking_type_bookings SET starts_at=s,ends_at=s+make_interval(mins=>x.duration_minutes),local_date=(s AT TIME ZONE tz)::date,
      local_start=(s AT TIME ZONE tz)::time,reschedule_count=reschedule_count+1,rescheduled_at=clock_timestamp(),version=version+1,updated_at=clock_timestamp()
    WHERE id=b.id RETURNING * INTO b;
  INSERT INTO hon.audit_events(organization_id,school_id,actor_principal_id,source,action_code,entity_type,entity_id,prior_state,next_state,result,request_id,correlation_id)
    VALUES(x.organization_id,x.school_id,'00000000-0000-4000-8000-000000000286','PUBLIC_API','schedule.booking_type.booking.reschedule','SCHOOL_BOOKING_TYPE_BOOKING',b.id,
      prior,jsonb_build_object('bookingId',b.id,'typeId',x.id,'startsAt',hon.school_booking_type_utc(b.starts_at),'version',b.version),'SUCCEEDED',request,request);
  INSERT INTO hon.outbox_events(organization_id,school_id,event_type,schema_version,aggregate_type,aggregate_id,aggregate_version,correlation_id,causation_id,payload)
    VALUES(x.organization_id,x.school_id,'schedule.booking_type.booking_rescheduled',1,'SCHOOL_BOOKING_TYPE_BOOKING',b.id,b.version,request,request,
      jsonb_build_object('bookingId',b.id,'typeId',x.id,'internalOnly',true));
  RETURN jsonb_build_object('result','RESCHEDULED','startsAt',hon.school_booking_type_utc(b.starts_at),'localDate',to_char(b.local_date,'YYYY-MM-DD'),
    'localStart',to_char(b.local_start,'HH24:MI'));
END $$;

COMMENT ON FUNCTION hon.reschedule_public_school_booking_type_booking(text,jsonb) IS
'0797 P3: family moves its own BOOKED booking (by code) to another offered time with a spot, at most 5 times. No message, charge, lead or AI.';

-- ---------- grants ----------
DO $$ DECLARE r text; f text; BEGIN
  EXECUTE 'REVOKE ALL (what_to_bring,faq,map_address) ON hon.school_booking_types FROM PUBLIC';
  EXECUTE 'REVOKE ALL (reschedule_count,rescheduled_at) ON hon.school_booking_type_bookings FROM PUBLIC';
  FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker','hon_communication_worker','hon_automation_worker') LOOP
    EXECUTE format('REVOKE ALL (what_to_bring,faq,map_address) ON hon.school_booking_types FROM %I',r);
    EXECUTE format('REVOKE ALL (reschedule_count,rescheduled_at) ON hon.school_booking_type_bookings FROM %I',r);
  END LOOP;
  FOREACH f IN ARRAY ARRAY['hon.school_booking_type_page_input(jsonb)','hon.school_booking_type_page_json(hon.school_booking_types)',
    'hon.public_school_booking_type_code_booking(hon.school_booking_types,jsonb,text[])','hon.read_public_school_booking_type_booking(text,jsonb)',
    'hon.reschedule_public_school_booking_type_booking(text,jsonb)'] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC',f);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker','hon_communication_worker','hon_automation_worker') LOOP
      EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I',f,r); END LOOP;
  END LOOP;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='hon_runtime') THEN
    GRANT EXECUTE ON FUNCTION hon.read_public_school_booking_type_booking(text,jsonb),hon.reschedule_public_school_booking_type_booking(text,jsonb) TO hon_runtime;
  END IF;
END $$;

COMMIT;
