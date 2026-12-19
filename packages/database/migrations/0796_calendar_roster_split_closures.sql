BEGIN;

-- 0796 (coordinator 2026-12-15): calendar "this and all future" moves and closure days. Owner approved item 6 of the Manus CRM
-- gap list (2026-12-15). Spec: docs/architecture/CALENDAR_ROSTER_SPLIT_AND_CLOSURES.md.
-- F  A roster class dragged or resized with "this and all future": the roster is split at the cutover date C (the earlier of
--    the class's old and new school date). The old roster ends the day before C; a new roster with the new time, length and
--    weekday starts on C and ADOPTS every class of the old roster from C on (moved to the new pattern, bookings kept), then
--    fills dates it does not have yet. hon.class_series_adoptions records each adoption (insert only); the current roster of a
--    class is its latest adoption, otherwise its occurrence. Fill, apply-future, the series JSON and the calendar cards read
--    follow the current roster. Nothing contacts families.
-- C  A block-out can be a closure (cancels_classes). Saving one cancels the school's classes on those days (SCHEDULED, not
--    started, no attendance) and their BOOKED/WAITLISTED bookings; classes with a class-pass or checked-in booking are kept
--    and reported. Roster classes created later on a closure day are cancelled at once. Removing the closure brings back its
--    classes that are still cancelled and in the future (bookings stay cancelled). Booking-type times are not offered on
--    closure days. Public calendars list the block-outs of the next 28 days.
-- The runtime gains EXECUTE on one new command only; no table privilege; no UPDATE on class sessions or bookings.
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname=current_user AND (rolsuper OR rolbypassrls)
    AND rolname NOT IN ('hon_runtime','anon','authenticated','service_role')) THEN RAISE EXCEPTION 'Trusted migration owner required'; END IF;
  IF to_regprocedure('hon.move_calendar_card(text,uuid,jsonb,text,uuid,uuid)') IS NULL OR to_regclass('hon.calendar_block_outs') IS NULL
    OR to_regprocedure('hon.class_series_fill_dates(hon.class_series,date,date)') IS NULL
    OR to_regprocedure('hon.school_booking_type_times(hon.school_booking_types,text,integer)') IS NULL
    OR to_regprocedure('hon.read_public_share_calendar(text)') IS NULL OR to_regclass('hon.class_session_roster_detachments') IS NULL THEN
    RAISE EXCEPTION '0796 requires 0239, 0251, 0286, 0567, 0583 and 0736'; END IF;
END $$;

-- ---------- tables ----------

-- F3: a class a later roster took over. Never rewritten or deleted.
CREATE TABLE hon.class_series_adoptions (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  series_id uuid NOT NULL,
  organization_id uuid NOT NULL,
  school_id uuid NOT NULL,
  local_date date NOT NULL,
  class_session_id uuid NOT NULL,
  from_series_id uuid NOT NULL,
  actor_principal_id uuid NOT NULL REFERENCES hon.principals(id) ON DELETE RESTRICT,
  adopted_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE (series_id,local_date),
  UNIQUE (series_id,class_session_id),
  CHECK (series_id<>from_series_id),
  FOREIGN KEY (series_id,organization_id,school_id) REFERENCES hon.class_series(id,organization_id,school_id) ON DELETE RESTRICT,
  FOREIGN KEY (from_series_id,organization_id,school_id) REFERENCES hon.class_series(id,organization_id,school_id) ON DELETE RESTRICT,
  FOREIGN KEY (class_session_id,organization_id,school_id) REFERENCES hon.class_sessions(id,organization_id,school_id) ON DELETE RESTRICT
);
CREATE INDEX class_series_adoptions_session_idx ON hon.class_series_adoptions(class_session_id,id);
ALTER TABLE hon.class_series_adoptions ENABLE ROW LEVEL SECURITY;
ALTER TABLE hon.class_series_adoptions FORCE ROW LEVEL SECURITY;
CREATE TRIGGER class_series_adoptions_immutable BEFORE UPDATE OR DELETE ON hon.class_series_adoptions FOR EACH ROW EXECUTE FUNCTION hon.guard_membership_activation_evidence();
CREATE TRIGGER class_series_adoptions_no_truncate BEFORE TRUNCATE ON hon.class_series_adoptions FOR EACH STATEMENT EXECUTE FUNCTION hon.guard_membership_activation_evidence();

-- C1
ALTER TABLE hon.calendar_block_outs ADD COLUMN cancels_classes boolean NOT NULL DEFAULT false;

-- C2/C3: a class a closure cancelled. Never rewritten or deleted.
CREATE TABLE hon.calendar_closure_cancellations (
  block_out_id uuid NOT NULL REFERENCES hon.calendar_block_outs(id) ON DELETE RESTRICT,
  class_session_id uuid NOT NULL,
  organization_id uuid NOT NULL,
  school_id uuid NOT NULL,
  cancelled_bookings integer NOT NULL CHECK (cancelled_bookings>=0),
  cancelled_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (block_out_id,class_session_id),
  FOREIGN KEY (class_session_id,organization_id,school_id) REFERENCES hon.class_sessions(id,organization_id,school_id) ON DELETE RESTRICT
);
CREATE INDEX calendar_closure_cancellations_session_idx ON hon.calendar_closure_cancellations(class_session_id);
ALTER TABLE hon.calendar_closure_cancellations ENABLE ROW LEVEL SECURITY;
ALTER TABLE hon.calendar_closure_cancellations FORCE ROW LEVEL SECURITY;
CREATE TRIGGER calendar_closure_cancellations_immutable BEFORE UPDATE OR DELETE ON hon.calendar_closure_cancellations FOR EACH ROW EXECUTE FUNCTION hon.guard_membership_activation_evidence();
CREATE TRIGGER calendar_closure_cancellations_no_truncate BEFORE TRUNCATE ON hon.calendar_closure_cancellations FOR EACH STATEMENT EXECUTE FUNCTION hon.guard_membership_activation_evidence();

-- ---------- helpers ----------

-- F3: the roster a class belongs to now (latest adoption, otherwise its occurrence); NULL for a one-off class.
CREATE FUNCTION hon.class_session_current_roster(p_session uuid) RETURNS uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
  SELECT coalesce((SELECT a.series_id FROM hon.class_series_adoptions a WHERE a.class_session_id=p_session ORDER BY a.id DESC LIMIT 1),
    (SELECT o.series_id FROM hon.class_series_occurrences o WHERE o.class_session_id=p_session))
$$;

-- F3: the classes a roster has now, with the roster date each serves (its own occurrences not adopted away, and its adoptions
-- it still holds).
CREATE FUNCTION hon.class_series_current_sessions(p_series uuid) RETURNS TABLE(local_date date,class_session_id uuid)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
  SELECT r.local_date,r.class_session_id FROM (
    SELECT o.local_date,o.class_session_id FROM hon.class_series_occurrences o WHERE o.series_id=p_series
    UNION ALL SELECT a.local_date,a.class_session_id FROM hon.class_series_adoptions a WHERE a.series_id=p_series) r
  WHERE hon.class_session_current_roster(r.class_session_id)=p_series
$$;

-- C3/C5: whether an ACTIVE closure of the school covers the school date.
CREATE FUNCTION hon.calendar_closure_on(org uuid,school uuid,d date) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
  SELECT EXISTS(SELECT 1 FROM hon.calendar_block_outs b WHERE b.organization_id=org AND b.school_id=school AND b.status='ACTIVE'
    AND b.cancels_classes AND d BETWEEN b.first_day AND b.last_day)
$$;

-- C2: cancel one class for a closure (the caller holds the class row lock and has checked it may be cancelled), with its
-- BOOKED and WAITLISTED bookings. Returns how many bookings were cancelled.
CREATE FUNCTION hon.calendar_closure_cancel_session(b hon.calendar_block_outs,p_session uuid) RETURNS integer
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE n integer;
BEGIN
  UPDATE hon.class_bookings SET status='CANCELLED',cancelled_at=clock_timestamp(),version=version+1,updated_at=clock_timestamp()
    WHERE class_session_id=p_session AND organization_id=b.organization_id AND school_id=b.school_id AND status IN ('BOOKED','WAITLISTED');
  GET DIAGNOSTICS n=ROW_COUNT;
  UPDATE hon.class_sessions SET status='CANCELLED',cancellation_reason='Closed: '||b.label,version=version+1,updated_at=clock_timestamp()
    WHERE id=p_session AND organization_id=b.organization_id AND school_id=b.school_id;
  INSERT INTO hon.calendar_closure_cancellations(block_out_id,class_session_id,organization_id,school_id,cancelled_bookings)
    VALUES(b.id,p_session,b.organization_id,b.school_id,n) ON CONFLICT DO NOTHING;
  RETURN n;
END $$;

-- C2: why a closure keeps a class (the caller holds the class row lock): attendance taken, a class-pass booking, a checked-in
-- booking, or a scheduled walk-in kiosk trial (0537: a CRM TRIAL appointment, not a class booking). NULL when it may be cancelled.
CREATE FUNCTION hon.calendar_closure_kept_reason(p_session uuid,org uuid,school uuid) RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
  SELECT CASE WHEN EXISTS(SELECT 1 FROM hon.attendance_records a WHERE a.class_session_id=p_session) THEN 'ATTENDANCE'
    WHEN EXISTS(SELECT 1 FROM hon.class_bookings k WHERE k.class_session_id=p_session AND k.booking_kind='CLASS_PASS' AND k.status<>'CANCELLED') THEN 'CLASS_PASS'
    WHEN EXISTS(SELECT 1 FROM hon.class_bookings k WHERE k.class_session_id=p_session AND k.status='CHECKED_IN') THEN 'CHECKED_IN'
    WHEN EXISTS(SELECT 1 FROM hon.walkin_visits v JOIN hon.crm_appointments ap ON ap.id=v.trial_appointment_id
      AND ap.organization_id=v.organization_id AND ap.school_id=v.school_id
      WHERE v.trial_session_id=p_session AND v.organization_id=org AND v.school_id=school AND ap.status='SCHEDULED') THEN 'TRIAL' END
$$;

-- C2: cancel a closure's classes. Kept classes (see calendar_closure_kept_reason) are listed, not cancelled.
CREATE FUNCTION hon.calendar_closure_apply(b hon.calendar_block_outs) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE tz text; s record; classes integer:=0; bookings integer:=0; kept jsonb:='[]'::jsonb; why text;
BEGIN
  SELECT sc.timezone INTO tz FROM hon.schools sc WHERE sc.id=b.school_id AND sc.organization_id=b.organization_id;
  IF (SELECT count(*) FROM hon.class_sessions cs WHERE cs.organization_id=b.organization_id AND cs.school_id=b.school_id AND cs.status='SCHEDULED'
      AND cs.starts_at>clock_timestamp() AND cs.starts_at>=(b.first_day::timestamp AT TIME ZONE tz) AND cs.starts_at<((b.last_day+1)::timestamp AT TIME ZONE tz))>500 THEN
    RAISE EXCEPTION 'CALENDAR_SETTINGS_LIMIT' USING ERRCODE='54000'; END IF;
  FOR s IN SELECT cs.id,cs.name,cs.starts_at FROM hon.class_sessions cs WHERE cs.organization_id=b.organization_id AND cs.school_id=b.school_id
      AND cs.status='SCHEDULED' AND cs.starts_at>clock_timestamp()
      AND cs.starts_at>=(b.first_day::timestamp AT TIME ZONE tz) AND cs.starts_at<((b.last_day+1)::timestamp AT TIME ZONE tz)
    ORDER BY cs.starts_at,cs.id FOR UPDATE OF cs LOOP
    -- Checked after the row lock in their own statements (bookings and attendance lock the class and insert without updating it).
    why:=hon.calendar_closure_kept_reason(s.id,b.organization_id,b.school_id);
    IF why IS NOT NULL THEN
      kept:=kept||jsonb_build_object('sessionId',s.id,'name',s.name,'startsAt',hon.saas_ts(s.starts_at),'reason',why);
      CONTINUE;
    END IF;
    bookings:=bookings+hon.calendar_closure_cancel_session(b,s.id);
    classes:=classes+1;
  END LOOP;
  -- A class another closure already cancelled in this range is recorded here too, so it stays closed until no closure covers it.
  INSERT INTO hon.calendar_closure_cancellations(block_out_id,class_session_id,organization_id,school_id,cancelled_bookings)
    SELECT DISTINCT b.id,c.class_session_id,b.organization_id,b.school_id,0 FROM hon.calendar_closure_cancellations c
      JOIN hon.calendar_block_outs o ON o.id=c.block_out_id AND o.status='ACTIVE' AND o.id<>b.id
      JOIN hon.class_sessions cs ON cs.id=c.class_session_id AND cs.organization_id=b.organization_id AND cs.school_id=b.school_id
    WHERE cs.status='CANCELLED' AND cs.starts_at>clock_timestamp()
      AND cs.starts_at>=(b.first_day::timestamp AT TIME ZONE tz) AND cs.starts_at<((b.last_day+1)::timestamp AT TIME ZONE tz)
    ON CONFLICT DO NOTHING;
  RETURN jsonb_build_object('cancelledClasses',classes,'cancelledBookings',bookings,'kept',kept);
END $$;

-- C3: a roster class created on a closure day is cancelled at once (it has no booking yet).
CREATE FUNCTION hon.class_series_occurrence_closure() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE tz text; s hon.class_sessions%ROWTYPE; b hon.calendar_block_outs%ROWTYPE;
BEGIN
  SELECT sc.timezone INTO tz FROM hon.schools sc WHERE sc.id=NEW.school_id AND sc.organization_id=NEW.organization_id;
  SELECT * INTO s FROM hon.class_sessions cs WHERE cs.id=NEW.class_session_id AND cs.organization_id=NEW.organization_id AND cs.school_id=NEW.school_id FOR UPDATE;
  IF NOT FOUND OR s.status<>'SCHEDULED' THEN RETURN NULL; END IF;
  FOR b IN SELECT * FROM hon.calendar_block_outs x WHERE x.organization_id=NEW.organization_id AND x.school_id=NEW.school_id AND x.status='ACTIVE'
    AND x.cancels_classes AND (s.starts_at AT TIME ZONE tz)::date BETWEEN x.first_day AND x.last_day ORDER BY x.created_at,x.id LOOP
    -- The first closure cancels it; every other covering closure records it too.
    IF s.status='SCHEDULED' THEN PERFORM hon.calendar_closure_cancel_session(b,s.id); s.status:='CANCELLED';
    ELSE INSERT INTO hon.calendar_closure_cancellations(block_out_id,class_session_id,organization_id,school_id,cancelled_bookings)
      VALUES(b.id,s.id,b.organization_id,b.school_id,0) ON CONFLICT DO NOTHING; END IF;
  END LOOP;
  RETURN NULL;
END $$;
CREATE TRIGGER class_series_occurrence_closure AFTER INSERT ON hon.class_series_occurrences FOR EACH ROW EXECUTE FUNCTION hon.class_series_occurrence_closure();

-- C3 for a roster split (classes move by UPDATE, so the occurrence trigger does not run): after a class moves, a SCHEDULED
-- class now on a closure day is cancelled like a closure would (unless a kept reason holds) and recorded by every covering
-- closure; a class a still-active closure cancelled that now sits on an open day is scheduled again (its bookings stay
-- cancelled, as when the closure is removed). The caller holds the class row lock.
CREATE FUNCTION hon.calendar_closure_recheck(p_session uuid,tz text) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE s hon.class_sessions%ROWTYPE; b hon.calendar_block_outs%ROWTYPE; d date; covered boolean:=false;
BEGIN
  SELECT * INTO s FROM hon.class_sessions cs WHERE cs.id=p_session;
  IF NOT FOUND OR s.starts_at<=clock_timestamp() THEN RETURN; END IF;
  d:=(s.starts_at AT TIME ZONE tz)::date;
  FOR b IN SELECT * FROM hon.calendar_block_outs x WHERE x.organization_id=s.organization_id AND x.school_id=s.school_id AND x.status='ACTIVE'
    AND x.cancels_classes AND d BETWEEN x.first_day AND x.last_day ORDER BY x.created_at,x.id LOOP
    covered:=true;
    IF s.status='SCHEDULED' THEN
      IF hon.calendar_closure_kept_reason(s.id,s.organization_id,s.school_id) IS NOT NULL THEN RETURN; END IF;
      PERFORM hon.calendar_closure_cancel_session(b,s.id); s.status:='CANCELLED';
    ELSIF EXISTS(SELECT 1 FROM hon.calendar_closure_cancellations c JOIN hon.calendar_block_outs o ON o.id=c.block_out_id AND o.status='ACTIVE'
        WHERE c.class_session_id=s.id) THEN
      INSERT INTO hon.calendar_closure_cancellations(block_out_id,class_session_id,organization_id,school_id,cancelled_bookings)
        VALUES(b.id,s.id,b.organization_id,b.school_id,0) ON CONFLICT DO NOTHING;
    END IF;
  END LOOP;
  IF NOT covered AND s.status='CANCELLED' AND EXISTS(SELECT 1 FROM hon.calendar_closure_cancellations c
      JOIN hon.calendar_block_outs o ON o.id=c.block_out_id AND o.status='ACTIVE' AND o.cancels_classes WHERE c.class_session_id=s.id) THEN
    UPDATE hon.class_sessions SET status='SCHEDULED',cancellation_reason=NULL,version=version+1,updated_at=clock_timestamp() WHERE id=s.id;
  END IF;
END $$;

-- ---------- F: roster reads and writes follow the current roster ----------

-- 0251 fill loop; a date the roster adopted is never filled again.
CREATE OR REPLACE FUNCTION hon.class_series_fill_dates(x hon.class_series,from_day date,through date) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE tz text; d date; starts timestamptz; new_session uuid; created integer:=0; skipped jsonb:='[]'::jsonb;
BEGIN
  SELECT s.timezone INTO tz FROM hon.schools s WHERE s.id=x.school_id AND s.organization_id=x.organization_id;
  d:=greatest(x.starts_on,hon.membership_school_today(),from_day);
  WHILE d<=least(through,coalesce(x.ends_on,through)) LOOP
    IF extract(isodow FROM d)::smallint=ANY(x.weekdays) AND NOT EXISTS(SELECT 1 FROM hon.class_series_occurrences o WHERE o.series_id=x.id AND o.local_date=d)
      AND NOT EXISTS(SELECT 1 FROM hon.class_series_adoptions a WHERE a.series_id=x.id AND a.local_date=d) THEN
      starts:=(d+x.local_start_time) AT TIME ZONE tz;
      IF (starts AT TIME ZONE tz)::time<>x.local_start_time OR (starts AT TIME ZONE tz)::date<>d THEN
        skipped:=skipped||to_jsonb(to_char(d,'YYYY-MM-DD'));
      ELSIF starts>clock_timestamp() THEN
        INSERT INTO hon.class_sessions(organization_id,school_id,program_id,name,room_name,starts_at,ends_at,capacity,booking_policy,status)
          VALUES(x.organization_id,x.school_id,x.program_id,x.name,x.room_name,starts,starts+make_interval(mins=>x.duration_minutes),x.capacity,x.booking_policy,'SCHEDULED')
          RETURNING id INTO new_session;
        INSERT INTO hon.class_series_occurrences(series_id,organization_id,school_id,local_date,class_session_id) VALUES(x.id,x.organization_id,x.school_id,d,new_session);
        created:=created+1;
      END IF;
    END IF;
    d:=d+1;
  END LOOP;
  RETURN jsonb_build_object('created',created,'skippedDates',skipped);
END $$;

-- 0239 fill command; a date the roster adopted is never filled again.
CREATE OR REPLACE FUNCTION hon.fill_class_series(subject text,selected uuid,p jsonb,key text,request uuid,correlation uuid) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE org uuid:=hon.current_organization_id(); school uuid:=hon.current_school_id(); actor uuid; fp text; replay jsonb; x hon.class_series%ROWTYPE;
  through date; today date; d date; tz text; starts timestamptz; new_session uuid; created integer:=0; skipped jsonb:='[]'::jsonb; prior jsonb; result jsonb;
BEGIN
  IF selected IS NULL OR jsonb_typeof(p) IS DISTINCT FROM 'object' OR NOT p ?& ARRAY['expectedVersion','throughDate']
    OR EXISTS(SELECT 1 FROM jsonb_object_keys(p) k WHERE k NOT IN ('expectedVersion','throughDate'))
    OR jsonb_typeof(p->'expectedVersion') IS DISTINCT FROM 'number' OR (p->'expectedVersion')::text !~ '^[1-9][0-9]{0,8}$'
    OR NOT hon.membership_command_args_ok(subject,key,request,correlation) THEN
    RAISE EXCEPTION 'VALIDATION_FAILED' USING ERRCODE='22023'; END IF;
  through:=hon.membership_pause_date(p->'throughDate');
  fp:=encode(sha256(convert_to(jsonb_build_object('operation','schedule.series.fill','seriesId',selected,'input',p)::text,'UTF8')),'hex');
  replay:=hon.class_series_command_begin(subject,key,fp);
  actor:=hon.require_class_series_actor(subject);
  IF replay IS NOT NULL THEN RETURN jsonb_build_object('receipt',replay,'replayed',true); END IF;
  SELECT * INTO x FROM hon.class_series s WHERE s.id=selected AND s.organization_id=org AND s.school_id=school FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'CLASS_SERIES_NOT_FOUND' USING ERRCODE='P0002'; END IF;
  IF x.version<>(p->>'expectedVersion')::integer THEN RAISE EXCEPTION 'VERSION_CONFLICT' USING ERRCODE='40001'; END IF;
  IF x.status<>'ACTIVE' THEN RAISE EXCEPTION 'CLASS_SERIES_ENDED' USING ERRCODE='40001'; END IF;
  today:=hon.membership_school_today();
  IF through<today OR through>today+84 THEN RAISE EXCEPTION 'CLASS_SERIES_FILL_TOO_FAR' USING ERRCODE='22023'; END IF;
  SELECT s.timezone INTO tz FROM hon.schools s WHERE s.id=school AND s.organization_id=org;
  prior:=hon.class_series_json(x);
  d:=greatest(x.starts_on,today);
  WHILE d<=least(through,coalesce(x.ends_on,through)) LOOP
    IF extract(isodow FROM d)::smallint=ANY(x.weekdays) AND NOT EXISTS(SELECT 1 FROM hon.class_series_occurrences o WHERE o.series_id=x.id AND o.local_date=d)
      AND NOT EXISTS(SELECT 1 FROM hon.class_series_adoptions a WHERE a.series_id=x.id AND a.local_date=d) THEN
      starts:=(d+x.local_start_time) AT TIME ZONE tz;
      IF (starts AT TIME ZONE tz)::time<>x.local_start_time OR (starts AT TIME ZONE tz)::date<>d THEN
        skipped:=skipped||to_jsonb(to_char(d,'YYYY-MM-DD'));
      ELSIF starts>clock_timestamp() THEN
        INSERT INTO hon.class_sessions(organization_id,school_id,program_id,name,room_name,starts_at,ends_at,capacity,booking_policy,status)
          VALUES(org,school,x.program_id,x.name,x.room_name,starts,starts+make_interval(mins=>x.duration_minutes),x.capacity,x.booking_policy,'SCHEDULED')
          RETURNING id INTO new_session;
        INSERT INTO hon.class_series_occurrences(series_id,organization_id,school_id,local_date,class_session_id) VALUES(x.id,org,school,d,new_session);
        created:=created+1;
      END IF;
    END IF;
    d:=d+1;
  END LOOP;
  UPDATE hon.class_series SET generated_through=greatest(coalesce(generated_through,through),through),version=version+1,updated_at=clock_timestamp()
    WHERE id=x.id RETURNING * INTO x;
  result:=jsonb_build_object('series',hon.class_series_json(x),
    'sessions',jsonb_build_object('created',created,'updated',0,'cancelled',0,'keptBooked',0,'skippedDates',skipped));
  PERFORM hon.class_series_command_finish(subject,key,actor,result,'schedule.series.fill',x.id,prior,result,'schedule.series.filled',x.version,request,correlation);
  RETURN jsonb_build_object('receipt',result,'replayed',false);
END $$;

-- 0567 apply-future over the roster's current classes (its own and the ones it adopted).
CREATE OR REPLACE FUNCTION hon.class_series_apply_future(x hon.class_series,reason text) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE tz text; o record; starts timestamptz; updated integer:=0; cancelled integer:=0; kept integer:=0;
BEGIN
  SELECT s.timezone INTO tz FROM hon.schools s WHERE s.id=x.school_id AND s.organization_id=x.organization_id;
  FOR o IN SELECT r.local_date,cs.id session_id
    FROM hon.class_series_current_sessions(x.id) r JOIN hon.class_sessions cs ON cs.id=r.class_session_id
    WHERE cs.status='SCHEDULED' AND cs.starts_at>clock_timestamp()
      AND NOT EXISTS(SELECT 1 FROM hon.class_session_roster_detachments d WHERE d.class_session_id=cs.id)
    ORDER BY r.local_date FOR UPDATE OF cs LOOP
    -- Checked in its own statement after the row lock: bookings (0118) and attendance (0115) lock the session and insert
    -- without updating it, so a result computed in the locking query could still miss one that committed while we waited.
    IF EXISTS(SELECT 1 FROM hon.class_bookings b WHERE b.class_session_id=o.session_id AND b.status<>'CANCELLED')
      OR EXISTS(SELECT 1 FROM hon.attendance_records a WHERE a.class_session_id=o.session_id) THEN kept:=kept+1; CONTINUE; END IF;
    -- A move (M1) that committed while we waited for the lock detaches the class too.
    IF EXISTS(SELECT 1 FROM hon.class_session_roster_detachments d WHERE d.class_session_id=o.session_id) THEN CONTINUE; END IF;
    starts:=(o.local_date+x.local_start_time) AT TIME ZONE tz;
    IF (x.ends_on IS NOT NULL AND o.local_date>x.ends_on) OR NOT (extract(isodow FROM o.local_date)::smallint=ANY(x.weekdays))
      OR (starts AT TIME ZONE tz)::time<>x.local_start_time OR starts<=clock_timestamp() THEN
      UPDATE hon.class_sessions SET status='CANCELLED',cancellation_reason=reason,version=version+1,updated_at=clock_timestamp() WHERE id=o.session_id;
      cancelled:=cancelled+1;
    ELSE
      UPDATE hon.class_sessions SET name=x.name,room_name=x.room_name,capacity=x.capacity,booking_policy=x.booking_policy,
          starts_at=starts,ends_at=starts+make_interval(mins=>x.duration_minutes),version=version+1,updated_at=clock_timestamp()
        WHERE id=o.session_id AND (name,room_name,capacity,booking_policy,starts_at,ends_at) IS DISTINCT FROM
          (x.name,x.room_name,x.capacity,x.booking_policy,starts,starts+make_interval(mins=>x.duration_minutes));
      IF FOUND THEN updated:=updated+1; END IF;
    END IF;
  END LOOP;
  RETURN jsonb_build_object('updated',updated,'cancelled',cancelled,'keptBooked',kept);
END $$;

-- 0251 series JSON; the future count follows the current roster.
CREATE OR REPLACE FUNCTION hon.class_series_json(x hon.class_series) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
  SELECT jsonb_build_object('seriesId',x.id,'programId',x.program_id,'name',x.name,'roomName',x.room_name,'capacity',x.capacity,
    'bookingPolicy',x.booking_policy,'weekdays',to_jsonb(ARRAY(SELECT d FROM unnest(x.weekdays) d ORDER BY d)),
    'localStartTime',to_char(x.local_start_time,'HH24:MI'),'durationMinutes',x.duration_minutes,
    'startsOn',to_char(x.starts_on,'YYYY-MM-DD'),'endsOn',CASE WHEN x.ends_on IS NULL THEN NULL ELSE to_char(x.ends_on,'YYYY-MM-DD') END,
    'generatedThrough',CASE WHEN x.generated_through IS NULL THEN NULL ELSE to_char(x.generated_through,'YYYY-MM-DD') END,
    'status',x.status,'endReason',x.end_reason,'version',x.version,'ongoing',x.ongoing,
    'futureSessions',(SELECT count(*) FROM hon.class_series_current_sessions(x.id) r JOIN hon.class_sessions s ON s.id=r.class_session_id
      WHERE s.status='SCHEDULED' AND s.starts_at>clock_timestamp())::integer,
    'createdAt',to_char(x.created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'))
$$;

-- 0736 cards read; seriesId is the current roster, and rosterFuture says whether "this and all future" is offered (F1).
CREATE OR REPLACE FUNCTION hon.read_school_calendar_cards(subject text, p jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE actor uuid; org uuid; school uuid; from_day date; to_day date; tz text; from_at timestamptz; to_at timestamptz; can_manage boolean:=false;
  total integer; cards jsonb; result jsonb;
BEGIN
  actor:=hon.require_current_school_class_sessions_read_actor(subject);
  org:=hon.current_organization_id(); school:=hon.current_school_id();
  IF jsonb_typeof(p) IS DISTINCT FROM 'object' OR NOT p ?& ARRAY['from','to'] OR EXISTS(SELECT 1 FROM jsonb_object_keys(p) k WHERE k NOT IN ('from','to')) THEN
    RAISE EXCEPTION 'VALIDATION_FAILED' USING ERRCODE='22023'; END IF;
  from_day:=hon.membership_pause_date(p->'from'); to_day:=hon.membership_pause_date(p->'to');
  IF to_day<from_day OR to_day-from_day>42 THEN RAISE EXCEPTION 'VALIDATION_FAILED' USING ERRCODE='22023'; END IF;
  BEGIN PERFORM hon.require_class_series_actor(subject); can_manage:=true;
  EXCEPTION WHEN insufficient_privilege THEN can_manage:=false; END;
  SELECT sc.timezone INTO tz FROM hon.schools sc WHERE sc.id=school AND sc.organization_id=org;
  from_at:=from_day::timestamp AT TIME ZONE tz; to_at:=(to_day+1)::timestamp AT TIME ZONE tz;
  SELECT count(*) INTO total FROM hon.class_sessions cs WHERE cs.organization_id=org AND cs.school_id=school AND cs.starts_at>=from_at AND cs.starts_at<to_at;
  SELECT coalesce(jsonb_agg(item ORDER BY starts_at,id),'[]'::jsonb) INTO cards FROM (
    SELECT cs.starts_at,cs.id,jsonb_build_object('sessionId',cs.id,'version',cs.version,'kind',cs.session_kind,'programId',cs.program_id,
      'programName',left(g.name,120),'seriesId',rs.id,
      'instructor',(SELECT jsonb_build_object('principalId',i.principal_id,'displayName',hon.staff_shift_display_name(i.principal_id))
        FROM hon.class_session_instructors i WHERE i.class_session_id=cs.id AND i.organization_id=org AND i.school_id=school
        ORDER BY (i.assignment_role='LEAD') DESC,i.created_at,i.id LIMIT 1),
      'booked',(SELECT count(*) FROM hon.class_bookings b WHERE b.class_session_id=cs.id AND b.status IN ('BOOKED','CHECKED_IN'))::integer,
      'attended',at.attended,
      'rosterFuture',rs.status IS NOT DISTINCT FROM 'ACTIVE' AND rs.version IS NOT NULL AND cs.status='SCHEDULED' AND cs.starts_at>clock_timestamp()
        AND NOT at.attended AND NOT EXISTS(SELECT 1 FROM hon.class_session_roster_detachments d WHERE d.class_session_id=cs.id),
      'rosterVersion',rs.version) item
    FROM hon.class_sessions cs JOIN hon.programs g ON g.id=cs.program_id AND g.organization_id=cs.organization_id AND g.school_id=cs.school_id
      LEFT JOIN hon.class_series rs ON rs.id=hon.class_session_current_roster(cs.id) AND rs.organization_id=org AND rs.school_id=school
      CROSS JOIN LATERAL (SELECT EXISTS(SELECT 1 FROM hon.attendance_records a WHERE a.class_session_id=cs.id) attended) at
    WHERE cs.organization_id=org AND cs.school_id=school AND cs.starts_at>=from_at AND cs.starts_at<to_at
    ORDER BY cs.starts_at,cs.id LIMIT 1000) t;
  result:=jsonb_build_object('timezone',tz,'localToday',to_char(hon.membership_school_today(),'YYYY-MM-DD'),
    'from',to_char(from_day,'YYYY-MM-DD'),'to',to_char(to_day,'YYYY-MM-DD'),'truncated',total>1000,'canManage',can_manage,'cards',cards,
    'programs',CASE WHEN NOT can_manage THEN '[]'::jsonb ELSE coalesce((SELECT jsonb_agg(jsonb_build_object('programId',g.id,'name',left(g.name,120)) ORDER BY g.display_order,g.name,g.id)
      FROM (SELECT * FROM hon.programs z WHERE z.organization_id=org AND z.school_id=school AND z.status<>'CANCELLED' ORDER BY z.display_order,z.name,z.id LIMIT 200) g),'[]'::jsonb) END,
    'instructors',CASE WHEN NOT can_manage THEN '[]'::jsonb ELSE coalesce((SELECT jsonb_agg(jsonb_build_object('principalId',n.id,'displayName',n.name) ORDER BY n.name,n.id)
      FROM (SELECT p2.id,hon.staff_shift_display_name(p2.id) AS name FROM hon.principals p2
        WHERE p2.principal_type='HUMAN_USER' AND p2.is_active AND hon.calendar_instructor_ok(p2.id,org,school) ORDER BY 2,1 LIMIT 200) n),'[]'::jsonb) END);
  IF hon.require_current_school_class_sessions_read_actor(subject) IS DISTINCT FROM actor THEN
    RAISE EXCEPTION 'CLASS_SESSIONS_READ_FORBIDDEN' USING ERRCODE='42501'; END IF;
  RETURN result;
END $$;

-- F2/F4: move a roster class and every later class of its roster to a new time, length and weekday (roster split).
CREATE FUNCTION hon.move_calendar_roster_from(subject text,selected uuid,p jsonb,key text,request uuid,correlation uuid) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE org uuid:=hon.current_organization_id(); school uuid:=hon.current_school_id(); actor uuid; fp text; replay jsonb;
  new_start timestamptz; new_end timestamptz; s hon.class_sessions%ROWTYPE; a hon.class_series%ROWTYPE; b hon.class_series%ROWTYPE;
  roster uuid; tz text; old_date date; new_date date; new_time time; minutes integer; shift integer; old_wd smallint; new_wd smallint;
  days smallint[]; cutover date; o record; nd date; ns timestamptz; moved integer:=0; booked_moved integer:=0; kept integer:=0;
  skipped jsonb:='[]'::jsonb; fill jsonb; through date; last_adopted date; dragged_moved boolean:=false; result jsonb; prior jsonb;
  instant text:='^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}(:[0-9]{2}(\.[0-9]{1,3})?)?Z$';
BEGIN
  IF selected IS NULL OR jsonb_typeof(p) IS DISTINCT FROM 'object' OR NOT p ?& ARRAY['expectedVersion','expectedRosterVersion','startsAt','endsAt']
    OR EXISTS(SELECT 1 FROM jsonb_object_keys(p) k WHERE k NOT IN ('expectedVersion','expectedRosterVersion','startsAt','endsAt'))
    OR jsonb_typeof(p->'expectedVersion') IS DISTINCT FROM 'number' OR (p->'expectedVersion')::text !~ '^[1-9][0-9]{0,8}$'
    OR jsonb_typeof(p->'expectedRosterVersion') IS DISTINCT FROM 'number' OR (p->'expectedRosterVersion')::text !~ '^[1-9][0-9]{0,8}$'
    OR jsonb_typeof(p->'startsAt') IS DISTINCT FROM 'string' OR p->>'startsAt' !~ instant
    OR jsonb_typeof(p->'endsAt') IS DISTINCT FROM 'string' OR p->>'endsAt' !~ instant
    OR NOT hon.membership_command_args_ok(subject,key,request,correlation) THEN
    RAISE EXCEPTION 'VALIDATION_FAILED' USING ERRCODE='22023'; END IF;
  BEGIN new_start:=(p->>'startsAt')::timestamptz; new_end:=(p->>'endsAt')::timestamptz;
  EXCEPTION WHEN others THEN RAISE EXCEPTION 'VALIDATION_FAILED' USING ERRCODE='22023'; END;
  IF new_end-new_start<interval '5 minutes' OR new_end-new_start>interval '600 minutes' OR date_trunc('minute',new_start)<>new_start
    OR date_trunc('minute',new_end)<>new_end THEN RAISE EXCEPTION 'VALIDATION_FAILED' USING ERRCODE='22023'; END IF;
  minutes:=(extract(epoch FROM new_end-new_start)/60)::integer;
  fp:=encode(sha256(convert_to(jsonb_build_object('operation','schedule.calendar.move_future','sessionId',selected,'input',p)::text,'UTF8')),'hex');
  replay:=hon.class_series_command_begin(subject,key,fp);
  actor:=hon.require_class_series_actor(subject);
  IF replay IS NOT NULL THEN RETURN jsonb_build_object('receipt',replay,'replayed',true); END IF;
  -- Lock order roster -> classes (the 0239 revise order).
  IF NOT EXISTS(SELECT 1 FROM hon.class_sessions cs WHERE cs.id=selected AND cs.organization_id=org AND cs.school_id=school) THEN
    RAISE EXCEPTION 'CALENDAR_CARD_NOT_FOUND' USING ERRCODE='P0002'; END IF;
  roster:=hon.class_session_current_roster(selected);
  IF roster IS NULL THEN RAISE EXCEPTION 'CALENDAR_ROSTER_NOT_AVAILABLE' USING ERRCODE='40001'; END IF;
  SELECT * INTO a FROM hon.class_series x WHERE x.id=roster AND x.organization_id=org AND x.school_id=school FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'CALENDAR_ROSTER_NOT_AVAILABLE' USING ERRCODE='40001'; END IF;
  SELECT * INTO s FROM hon.class_sessions cs WHERE cs.id=selected AND cs.organization_id=org AND cs.school_id=school FOR UPDATE;
  IF s.version<>(p->>'expectedVersion')::integer OR a.version<>(p->>'expectedRosterVersion')::integer THEN
    RAISE EXCEPTION 'VERSION_CONFLICT' USING ERRCODE='40001'; END IF;
  IF s.status<>'SCHEDULED' OR s.starts_at<=clock_timestamp()
    OR EXISTS(SELECT 1 FROM hon.attendance_records x WHERE x.class_session_id=s.id) THEN
    RAISE EXCEPTION 'CALENDAR_CARD_LOCKED' USING ERRCODE='40001'; END IF;
  IF a.status<>'ACTIVE' OR hon.class_session_current_roster(s.id) IS DISTINCT FROM a.id
    OR EXISTS(SELECT 1 FROM hon.class_session_roster_detachments d WHERE d.class_session_id=s.id) THEN
    RAISE EXCEPTION 'CALENDAR_ROSTER_NOT_AVAILABLE' USING ERRCODE='40001'; END IF;
  IF new_start<=clock_timestamp() OR new_start>clock_timestamp()+interval '400 days' THEN RAISE EXCEPTION 'CALENDAR_CARD_NOT_IN_FUTURE' USING ERRCODE='22023'; END IF;
  SELECT sc.timezone INTO tz FROM hon.schools sc WHERE sc.id=school AND sc.organization_id=org;
  SELECT r.local_date INTO old_date FROM hon.class_series_current_sessions(a.id) r WHERE r.class_session_id=s.id;
  new_date:=(new_start AT TIME ZONE tz)::date; new_time:=(new_start AT TIME ZONE tz)::time;
  shift:=new_date-old_date;
  IF abs(shift)>6 THEN RAISE EXCEPTION 'VALIDATION_FAILED' USING ERRCODE='22023'; END IF;
  old_wd:=extract(isodow FROM old_date)::smallint; new_wd:=extract(isodow FROM new_date)::smallint;
  IF shift<>0 AND new_wd=ANY(a.weekdays) THEN RAISE EXCEPTION 'CALENDAR_ROSTER_DAY_TAKEN' USING ERRCODE='23505'; END IF;
  days:=ARRAY(SELECT CASE WHEN w=old_wd THEN new_wd ELSE w END FROM unnest(a.weekdays) w ORDER BY 1);
  cutover:=least(old_date,new_date);
  prior:=jsonb_build_object('seriesId',a.id,'version',a.version,'classSessionId',s.id,'startsAt',hon.saas_ts(s.starts_at),'endsAt',hon.saas_ts(s.ends_at));

  INSERT INTO hon.class_series(organization_id,school_id,program_id,name,room_name,capacity,booking_policy,weekdays,local_start_time,duration_minutes,
      starts_on,ends_on,actor_principal_id,ongoing,session_kind,lead_instructor_principal_id)
    VALUES(org,school,a.program_id,a.name,a.room_name,a.capacity,a.booking_policy,days,new_time,minutes,cutover,
      CASE WHEN a.ends_on IS NULL THEN NULL ELSE greatest(a.ends_on+greatest(shift,0),cutover) END,actor,a.ongoing,a.session_kind,a.lead_instructor_principal_id)
    RETURNING * INTO b;

  -- Every later class moves to the new roster: cancelled ones move too (kept cancelled, so a removed closure restores them at
  -- the new time); a class moved on its own or with attendance is adopted where it is. The new roster never fills an adopted day.
  FOR o IN SELECT r.local_date,cs.id session_id,cs.starts_at,cs.status::text status FROM hon.class_series_current_sessions(a.id) r JOIN hon.class_sessions cs ON cs.id=r.class_session_id
    WHERE r.local_date>=cutover AND cs.status IN ('SCHEDULED','CANCELLED') AND cs.starts_at>clock_timestamp()
    ORDER BY r.local_date FOR UPDATE OF cs LOOP
    nd:=CASE WHEN extract(isodow FROM o.local_date)::smallint=old_wd THEN o.local_date+shift ELSE o.local_date END;
    IF EXISTS(SELECT 1 FROM hon.attendance_records x WHERE x.class_session_id=o.session_id)
      OR EXISTS(SELECT 1 FROM hon.class_session_roster_detachments d WHERE d.class_session_id=o.session_id) THEN
      INSERT INTO hon.class_series_adoptions(series_id,organization_id,school_id,local_date,class_session_id,from_series_id,actor_principal_id)
        VALUES(b.id,org,school,nd,o.session_id,a.id,actor);
      last_adopted:=greatest(last_adopted,nd);
      IF o.status='SCHEDULED' THEN kept:=kept+1; END IF;
      CONTINUE;
    END IF;
    ns:=(nd+new_time) AT TIME ZONE tz;
    IF (ns AT TIME ZONE tz)::time<>new_time OR (ns AT TIME ZONE tz)::date<>nd OR ns<=clock_timestamp() THEN
      skipped:=skipped||to_jsonb(to_char(o.local_date,'YYYY-MM-DD')); CONTINUE; END IF;
    UPDATE hon.class_sessions SET starts_at=ns,ends_at=ns+make_interval(mins=>minutes),version=version+1,updated_at=clock_timestamp()
      WHERE id=o.session_id AND (starts_at,ends_at) IS DISTINCT FROM (ns,ns+make_interval(mins=>minutes));
    INSERT INTO hon.class_series_adoptions(series_id,organization_id,school_id,local_date,class_session_id,from_series_id,actor_principal_id)
      VALUES(b.id,org,school,nd,o.session_id,a.id,actor);
    last_adopted:=greatest(last_adopted,nd);
    PERFORM hon.calendar_closure_recheck(o.session_id,tz);
    IF o.status<>'SCHEDULED' THEN CONTINUE; END IF;
    moved:=moved+1;
    IF EXISTS(SELECT 1 FROM hon.class_bookings k WHERE k.class_session_id=o.session_id AND k.status<>'CANCELLED') THEN booked_moved:=booked_moved+1; END IF;
    IF o.session_id=s.id THEN dragged_moved:=true; END IF;
  END LOOP;
  IF NOT dragged_moved THEN RAISE EXCEPTION 'CALENDAR_CARD_NOT_IN_FUTURE' USING ERRCODE='22023'; END IF;

  UPDATE hon.class_series SET status='ENDED',ends_on=greatest(cutover-1,a.starts_on),
      end_reason='Continued as a new roster from '||to_char(cutover,'YYYY-MM-DD'),version=version+1,updated_at=clock_timestamp()
    WHERE id=a.id RETURNING * INTO a;
  through:=greatest(coalesce(a.generated_through+greatest(shift,0),new_date),new_date,last_adopted);
  fill:=hon.class_series_fill_dates(b,cutover,through);
  UPDATE hon.class_series SET generated_through=through,version=version+1,updated_at=clock_timestamp() WHERE id=b.id RETURNING * INTO b;
  SELECT * INTO s FROM hon.class_sessions cs WHERE cs.id=selected;
  result:=jsonb_build_object('sessionId',s.id,'version',s.version,'startsAt',hon.saas_ts(s.starts_at),'endsAt',hon.saas_ts(s.ends_at),
    'oldSeriesId',a.id,'newSeriesId',b.id,'newSeriesVersion',b.version,'cutoverDate',to_char(cutover,'YYYY-MM-DD'),
    'moved',moved,'bookedMoved',booked_moved,'kept',kept,'created',(fill->>'created')::integer,
    'skippedDates',skipped||coalesce(fill->'skippedDates','[]'::jsonb));
  PERFORM hon.calendar_card_command_finish(subject,key,actor,result,'schedule.calendar.move_future','CLASS_SERIES',b.id,prior,
    jsonb_build_object('oldSeriesId',a.id,'newSeriesId',b.id,'cutoverDate',to_char(cutover,'YYYY-MM-DD'),'moved',moved,'bookedMoved',booked_moved,
      'kept',kept,'created',(fill->>'created')::integer,'classSessionId',s.id,'version',b.version),
    'class_series.split',b.version,request,correlation);
  RETURN jsonb_build_object('receipt',result,'replayed',false);
END $$;

-- ---------- C: closures ----------

-- Called only from definer functions, so it reads with their privileges (0583 posture: not a definer itself).
CREATE OR REPLACE FUNCTION hon.calendar_block_out_json(b hon.calendar_block_outs) RETURNS jsonb
LANGUAGE sql STABLE SET search_path=pg_catalog,hon AS $$
  SELECT jsonb_build_object('blockOutId',b.id,'label',b.label,'firstDate',to_char(b.first_day,'YYYY-MM-DD'),
    'lastDate',to_char(b.last_day,'YYYY-MM-DD'),'version',b.version,'cancelsClasses',b.cancels_classes,
    'cancelledClasses',(SELECT count(*) FROM hon.calendar_closure_cancellations c JOIN hon.class_sessions s ON s.id=c.class_session_id
      WHERE c.block_out_id=b.id AND s.status='CANCELLED')::integer)
$$;

-- 0583 S2 add, plus C1/C2: an optional cancelClasses makes the block-out a closure.
CREATE OR REPLACE FUNCTION hon.save_calendar_block_out(subject text,p jsonb,key text,request uuid,correlation uuid) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE org uuid:=hon.current_organization_id(); school uuid:=hon.current_school_id(); actor uuid; replay jsonb; first_day date; last_day date;
  b hon.calendar_block_outs%ROWTYPE; result jsonb; closure jsonb:=NULL; cancels boolean;
BEGIN
  IF jsonb_typeof(p) IS DISTINCT FROM 'object' OR NOT p ?& ARRAY['label','firstDate','lastDate']
    OR EXISTS(SELECT 1 FROM jsonb_object_keys(p) k WHERE k NOT IN ('label','firstDate','lastDate','cancelClasses'))
    OR (p ? 'cancelClasses' AND jsonb_typeof(p->'cancelClasses') IS DISTINCT FROM 'boolean')
    OR jsonb_typeof(p->'label') IS DISTINCT FROM 'string' OR NOT hon.school_event_text_ok(p->>'label',1,80) THEN
    RAISE EXCEPTION 'VALIDATION_FAILED' USING ERRCODE='22023'; END IF;
  first_day:=hon.membership_pause_date(p->'firstDate'); last_day:=hon.membership_pause_date(p->'lastDate');
  IF last_day<first_day OR last_day-first_day>62 THEN RAISE EXCEPTION 'VALIDATION_FAILED' USING ERRCODE='22023'; END IF;
  cancels:=coalesce((p->>'cancelClasses')::boolean,false);
  replay:=hon.class_series_command_begin(subject,key,hon.calendar_settings_fp('schedule.calendar.block_out.add',NULL,p));
  actor:=hon.require_class_series_actor(subject);
  IF replay IS NOT NULL THEN RETURN jsonb_build_object('receipt',replay,'replayed',true); END IF;
  IF last_day<hon.membership_school_today() THEN RAISE EXCEPTION 'VALIDATION_FAILED' USING ERRCODE='22023'; END IF;
  PERFORM 1 FROM hon.schools sc WHERE sc.id=school AND sc.organization_id=org FOR UPDATE;
  IF (SELECT count(*) FROM hon.calendar_block_outs x WHERE x.organization_id=org AND x.school_id=school AND x.status='ACTIVE'
      AND x.last_day>=hon.membership_school_today())>=100 THEN
    RAISE EXCEPTION 'CALENDAR_SETTINGS_LIMIT' USING ERRCODE='54000'; END IF;
  INSERT INTO hon.calendar_block_outs(organization_id,school_id,label,first_day,last_day,created_by_principal_id,updated_by_principal_id,cancels_classes)
    VALUES(org,school,p->>'label',first_day,last_day,actor,actor,cancels) RETURNING * INTO b;
  IF cancels THEN closure:=hon.calendar_closure_apply(b); END IF;
  result:=hon.calendar_block_out_json(b)||jsonb_build_object('closure',closure);
  PERFORM hon.calendar_card_command_finish(subject,key,actor,result,'schedule.calendar.block_out.add','CALENDAR_BLOCK_OUT',b.id,NULL,
    hon.calendar_block_out_json(b)||jsonb_build_object('closure',CASE WHEN closure IS NULL THEN NULL ELSE closure-'kept'
      ||jsonb_build_object('kept',jsonb_array_length(closure->'kept')) END),
    'schedule.calendar.block_out.added',b.version,request,correlation);
  RETURN jsonb_build_object('receipt',result,'replayed',false);
END $$;

-- 0583 S2 remove, plus C4: a closure's cancelled classes that are still in the future come back (bookings stay cancelled),
-- unless another closure covers the day or the class's roster has ended.
CREATE OR REPLACE FUNCTION hon.remove_calendar_block_out(subject text,target uuid,p jsonb,key text,request uuid,correlation uuid) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE org uuid:=hon.current_organization_id(); school uuid:=hon.current_school_id(); actor uuid; replay jsonb; expected integer;
  b hon.calendar_block_outs%ROWTYPE; prior jsonb; result jsonb; tz text; r record; restored integer:=0; roster uuid;
BEGIN
  IF target IS NULL OR jsonb_typeof(p) IS DISTINCT FROM 'object' OR NOT p ? 'expectedVersion'
    OR EXISTS(SELECT 1 FROM jsonb_object_keys(p) k WHERE k<>'expectedVersion') THEN
    RAISE EXCEPTION 'VALIDATION_FAILED' USING ERRCODE='22023'; END IF;
  expected:=hon.calendar_expected_version(p);
  replay:=hon.class_series_command_begin(subject,key,hon.calendar_settings_fp('schedule.calendar.block_out.remove',target,p));
  actor:=hon.require_class_series_actor(subject);
  IF replay IS NOT NULL THEN RETURN jsonb_build_object('receipt',replay,'replayed',true); END IF;
  SELECT * INTO b FROM hon.calendar_block_outs x WHERE x.id=target AND x.organization_id=org AND x.school_id=school AND x.status='ACTIVE' FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'CALENDAR_SETTINGS_NOT_FOUND' USING ERRCODE='P0002'; END IF;
  IF b.version<>expected THEN RAISE EXCEPTION 'VERSION_CONFLICT' USING ERRCODE='40001'; END IF;
  prior:=hon.calendar_block_out_json(b);
  UPDATE hon.calendar_block_outs SET status='REMOVED',version=version+1,updated_by_principal_id=actor,updated_at=clock_timestamp()
    WHERE id=b.id RETURNING * INTO b;
  IF b.cancels_classes THEN
    SELECT sc.timezone INTO tz FROM hon.schools sc WHERE sc.id=school AND sc.organization_id=org;
    FOR r IN SELECT cs.id,cs.starts_at FROM hon.calendar_closure_cancellations c JOIN hon.class_sessions cs ON cs.id=c.class_session_id
        WHERE c.block_out_id=b.id AND cs.organization_id=org AND cs.school_id=school
        ORDER BY cs.starts_at,cs.id FOR UPDATE OF cs LOOP
      IF NOT EXISTS(SELECT 1 FROM hon.class_sessions x WHERE x.id=r.id AND x.status='CANCELLED' AND x.starts_at>clock_timestamp())
        OR hon.calendar_closure_on(org,school,(r.starts_at AT TIME ZONE tz)::date) THEN CONTINUE; END IF;
      roster:=hon.class_session_current_roster(r.id);
      IF roster IS NOT NULL AND NOT EXISTS(SELECT 1 FROM hon.class_series x WHERE x.id=roster AND x.status='ACTIVE') THEN CONTINUE; END IF;
      UPDATE hon.class_sessions SET status='SCHEDULED',cancellation_reason=NULL,version=version+1,updated_at=clock_timestamp() WHERE id=r.id;
      restored:=restored+1;
    END LOOP;
  END IF;
  result:=hon.calendar_block_out_json(b)||jsonb_build_object('status','REMOVED','restoredClasses',restored);
  PERFORM hon.calendar_card_command_finish(subject,key,actor,result,'schedule.calendar.block_out.remove','CALENDAR_BLOCK_OUT',b.id,prior,result,
    'schedule.calendar.block_out.removed',b.version,request,correlation);
  RETURN jsonb_build_object('receipt',result,'replayed',false);
END $$;

-- 0286 T3 times, skipping closure days (C5).
CREATE OR REPLACE FUNCTION hon.school_booking_type_times(x hon.school_booking_types,tz text,max_count integer)
RETURNS TABLE(starts_at timestamptz,local_date date,local_start time)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE today date:=(clock_timestamp() AT TIME ZONE tz)::date; d date; w jsonb; a integer; z integer; m integer; t time; s timestamptz; n integer:=0;
  earliest timestamptz:=clock_timestamp()+make_interval(hours=>x.notice_hours);
BEGIN
  d:=today;
  WHILE d<=today+x.horizon_days AND n<max_count LOOP
    IF NOT hon.calendar_closure_on(x.organization_id,x.school_id,d) THEN
      FOR w IN SELECT e FROM jsonb_array_elements(x.weekly_hours) e WHERE (e->>'day')::integer=extract(isodow FROM d)::integer LOOP
        a:=extract(epoch FROM (w->>'start')::time)::integer/60; z:=extract(epoch FROM (w->>'end')::time)::integer/60; m:=a;
        WHILE m+x.duration_minutes<=z AND n<max_count LOOP
          t:=TIME '00:00'+make_interval(mins=>m);
          s:=(d+t) AT TIME ZONE tz;
          IF (s AT TIME ZONE tz)::time=t AND (s AT TIME ZONE tz)::date=d AND s>=earliest THEN
            starts_at:=s; local_date:=d; local_start:=t; n:=n+1; RETURN NEXT;
          END IF;
          m:=m+x.duration_minutes;
        END LOOP;
      END LOOP;
    END IF;
    d:=d+1;
  END LOOP;
END $$;

-- 0286 T3/T4 time check; a closure day is never bookable (C5).
CREATE OR REPLACE FUNCTION hon.school_booking_type_time_ok(x hon.school_booking_types,tz text,s timestamptz) RETURNS boolean
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE ld date:=(s AT TIME ZONE tz)::date; lt time:=(s AT TIME ZONE tz)::time; mins integer;
BEGIN
  IF s IS NULL OR date_trunc('minute',s)<>s OR s<clock_timestamp()+make_interval(hours=>x.notice_hours)
    OR ld>(clock_timestamp() AT TIME ZONE tz)::date+x.horizon_days OR (ld+lt) AT TIME ZONE tz<>s
    OR hon.calendar_closure_on(x.organization_id,x.school_id,ld) THEN RETURN false; END IF;
  mins:=extract(epoch FROM lt)::integer/60;
  RETURN EXISTS(SELECT 1 FROM jsonb_array_elements(x.weekly_hours) e WHERE (e->>'day')::integer=extract(isodow FROM ld)::integer
    AND mins>=extract(epoch FROM (e->>'start')::time)::integer/60
    AND mins+x.duration_minutes<=extract(epoch FROM (e->>'end')::time)::integer/60
    AND (mins-extract(epoch FROM (e->>'start')::time)::integer/60)%x.duration_minutes=0);
END $$;

-- 0583 S5 public read, plus C6: the school's block-outs of the next 28 days (label and dates only).
CREATE OR REPLACE FUNCTION hon.read_public_share_calendar(pid text) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE c hon.share_calendars%ROWTYPE; tz text; branding jsonb; s hon.calendar_share_settings%ROWTYPE; today date;
BEGIN
  c:=hon.public_share_calendar(pid);
  IF c.id IS NULL THEN RETURN NULL; END IF;
  SELECT sc.timezone INTO tz FROM hon.schools sc WHERE sc.id=c.school_id AND sc.organization_id=c.organization_id;
  branding:=hon.read_public_school_branding(c.school_id);
  IF branding IS NULL THEN RETURN NULL; END IF;
  today:=(clock_timestamp() AT TIME ZONE tz)::date;
  SELECT * INTO s FROM hon.calendar_share_settings x WHERE x.school_id=c.school_id AND x.organization_id=c.organization_id;
  RETURN jsonb_build_object('publicId',c.public_id,'kind',c.kind,'name',c.name,'description',c.description,'timezone',tz,
    'school',jsonb_build_object('name',branding->>'schoolName','address',coalesce(s.address,''),'phone',coalesce(s.phone,''),
      'logoUrl',branding->'logoUrl','accentColor',branding->'accentColor','contactLine',branding->'contactLine'),
    'ageMin',c.age_min,'ageMax',c.age_max,
    'calendars',CASE WHEN c.kind='GROUP' THEN coalesce((SELECT jsonb_agg(jsonb_build_object('publicId',y.public_id,'name',y.name,
        'description',y.description,'ageMin',y.age_min,'ageMax',y.age_max,
        'upcomingCount',(SELECT count(*) FROM hon.share_calendar_times(y.organization_id,y.school_id,y.program_id,tz,200) t)::integer) ORDER BY m.ordinality)
      FROM jsonb_array_elements_text(c.member_ids) WITH ORDINALITY m JOIN hon.share_calendars y ON y.id=m.value::uuid
      WHERE y.organization_id=c.organization_id AND y.school_id=c.school_id AND y.status='ACTIVE' AND y.enabled AND y.kind='PROGRAM'
        AND NOT hon.demo_data_is_demo('programs',y.program_id)
        AND EXISTS(SELECT 1 FROM hon.programs g WHERE g.id=y.program_id AND g.status<>'CANCELLED')),'[]'::jsonb) ELSE '[]'::jsonb END,
    'times',CASE WHEN c.kind='PROGRAM' THEN coalesce((SELECT jsonb_agg(jsonb_build_object('name',t.name,
        'startsAt',to_char(t.starts_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
        'endsAt',to_char(t.ends_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
        'localDate',to_char(t.starts_at AT TIME ZONE tz,'YYYY-MM-DD'),'localStart',to_char(t.starts_at AT TIME ZONE tz,'HH24:MI'),
        'localEnd',to_char(t.ends_at AT TIME ZONE tz,'HH24:MI'),'room',coalesce(t.room_name,''),
        'spotsLeft',greatest(t.capacity-hon.walkin_session_taken(t.id),0)) ORDER BY t.starts_at,t.id)
      FROM hon.share_calendar_times(c.organization_id,c.school_id,c.program_id,tz,200) t),'[]'::jsonb) ELSE '[]'::jsonb END,
    'closures',coalesce((SELECT jsonb_agg(jsonb_build_object('label',b.label,'firstDate',to_char(b.first_day,'YYYY-MM-DD'),
        'lastDate',to_char(b.last_day,'YYYY-MM-DD')) ORDER BY b.first_day,b.id)
      FROM (SELECT * FROM hon.calendar_block_outs x WHERE x.organization_id=c.organization_id AND x.school_id=c.school_id AND x.status='ACTIVE'
        AND x.first_day<=today+28 AND x.last_day>=today ORDER BY x.first_day,x.id LIMIT 20) b),'[]'::jsonb));
END $$;

COMMENT ON TABLE hon.class_series_adoptions IS '0796 F3 classes a later roster took over when a roster was split. Insert only; private.';
COMMENT ON TABLE hon.calendar_closure_cancellations IS '0796 C2/C3 classes a closure cancelled. Insert only; private.';
COMMENT ON FUNCTION hon.move_calendar_roster_from(text,uuid,jsonb,text,uuid,uuid) IS
'0796 F: move a roster class and every later class of its roster (roster split; classes adopted, bookings kept). Direct human command.';

-- ---------- grants ----------

DO $$ DECLARE r text; t text; f text; BEGIN
  FOREACH t IN ARRAY ARRAY['hon.class_series_adoptions','hon.calendar_closure_cancellations'] LOOP
    EXECUTE format('REVOKE ALL ON TABLE %s FROM PUBLIC',t);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker','hon_communication_worker','hon_automation_worker') LOOP
      EXECUTE format('REVOKE ALL ON TABLE %s FROM %I',t,r); END LOOP;
  END LOOP;
  EXECUTE 'REVOKE ALL (cancels_classes) ON hon.calendar_block_outs FROM PUBLIC';
  FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker','hon_communication_worker','hon_automation_worker') LOOP
    EXECUTE format('REVOKE ALL (cancels_classes) ON hon.calendar_block_outs FROM %I',r); END LOOP;
  FOREACH f IN ARRAY ARRAY['hon.class_session_current_roster(uuid)','hon.class_series_current_sessions(uuid)','hon.calendar_closure_on(uuid,uuid,date)',
    'hon.calendar_closure_cancel_session(hon.calendar_block_outs,uuid)','hon.calendar_closure_apply(hon.calendar_block_outs)',
    'hon.class_series_occurrence_closure()','hon.calendar_closure_kept_reason(uuid,uuid,uuid)','hon.calendar_closure_recheck(uuid,text)',
    'hon.move_calendar_roster_from(text,uuid,jsonb,text,uuid,uuid)'] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC',f);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker','hon_communication_worker','hon_automation_worker') LOOP
      EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I',f,r); END LOOP;
  END LOOP;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='hon_runtime') THEN
    GRANT EXECUTE ON FUNCTION hon.move_calendar_roster_from(text,uuid,jsonb,text,uuid,uuid) TO hon_runtime;
  END IF;
END $$;

COMMIT;
