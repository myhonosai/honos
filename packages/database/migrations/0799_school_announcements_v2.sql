BEGIN;

-- School announcements v2 (0799, assigned by the coordinator 2026-12-15; docs/architecture/REFERRALS_ANNOUNCEMENTS_V2.md, piece 2).
-- The owner asked for a real page to set up announcements for the parent app (David, 2026-12-15).
--   N1  Pictures: an announcement may carry up to 4 pictures from the school's media library (0628). Each must be a READY
--       picture of the same school when posting. Families get a picture only while it is still READY; one deleted later is
--       left out.
--   N2  Who sees it: everyone (ALL, the 0576 default), families with a current membership (MEMBERS), or families with a
--       current membership in up to 10 of the school's programs (PROGRAMS). A membership is current when it is ACTIVE, FROZEN
--       or CANCELLATION_PENDING and its term has not ended. The audience is checked when a family reads, and again for each
--       phone before a phone alert is sent.
--   N3  Scheduling: visibleFrom, from now up to 60 days ahead. Families see a scheduled announcement only from that time; its
--       60-day window and the phone alert's 24-hour window both start then. Staff can take it down before it goes live.
--   N4  Pinning: a live announcement can be pinned to the top of the family's list; at most 3 pinned at a time per school.
--       Pinning or unpinning moves the version on by one, with exact-version checks, audit, outbox and idempotency.
--   N5  Posts without the new keys behave exactly as 0576/0658 (same fingerprint, same receipt). The 0576 family read keeps
--       its shape and only gains the N2/N3 filters; the new fields are on new reads, so installed app builds keep working.
-- Nothing new is sent: phone alerts still need the staff tick (0658) and HON_PARENT_PUSH_APPROVED. The runtime gains EXECUTE on
-- three new entry points only, and no table privilege.
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname=current_user AND (rolsuper OR rolbypassrls)
    AND rolname NOT IN ('hon_runtime','anon','authenticated','service_role')) THEN
    RAISE EXCEPTION 'School announcements v2 require a trusted migration owner';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname='hon_runtime' AND (rolsuper OR rolbypassrls OR rolcreaterole OR rolcreatedb OR rolinherit OR rolreplication))
    OR EXISTS (SELECT 1 FROM pg_auth_members WHERE member=(SELECT oid FROM pg_roles WHERE rolname='hon_runtime')) THEN
    RAISE EXCEPTION 'School announcements v2 require a restricted runtime';
  END IF;
  IF to_regprocedure('hon.publish_school_announcement(text,jsonb,text,uuid,uuid)') IS NULL
    OR to_regprocedure('hon.claim_parent_push_deliveries(integer,integer)') IS NULL
    OR to_regprocedure('hon.request_parent_push(uuid,uuid,uuid,text,uuid,uuid,uuid,uuid,uuid,uuid)') IS NULL
    OR to_regclass('hon.school_media_assets') IS NULL OR to_regclass('hon.membership_plan_selections') IS NULL
    OR to_regprocedure('hon.organization_crm_deliver_announcement(uuid,uuid,uuid,uuid,uuid,boolean)') IS NULL THEN
    RAISE EXCEPTION 'School announcements v2 require 0175, 0576, 0601, 0628, 0658 and 0752';
  END IF;
END $$;

-- ---------- the new columns (defaults keep every earlier writer, 0752 included, unchanged) ----------
ALTER TABLE hon.school_announcements
  ADD COLUMN visible_from timestamptz,
  ADD COLUMN audience jsonb NOT NULL DEFAULT '{"kind":"ALL"}'::jsonb,
  ADD COLUMN picture_ids uuid[] NOT NULL DEFAULT '{}'::uuid[],
  ADD COLUMN pinned_at timestamptz;
ALTER TABLE hon.school_announcements
  ADD CONSTRAINT school_announcements_audience_shape CHECK (
    audience='{"kind":"ALL"}'::jsonb OR audience='{"kind":"MEMBERS"}'::jsonb
    OR (audience->>'kind'='PROGRAMS' AND jsonb_typeof(audience->'programIds')='array'
      AND jsonb_array_length(audience->'programIds') BETWEEN 1 AND 10
      AND audience-'kind'-'programIds'='{}'::jsonb)),
  ADD CONSTRAINT school_announcements_pictures_shape CHECK (cardinality(picture_ids)<=4 AND array_position(picture_ids,NULL) IS NULL),
  ADD CONSTRAINT school_announcements_visible_after_post CHECK (visible_from IS NULL OR visible_from>published_at);
CREATE INDEX school_announcements_school_visible ON hon.school_announcements(school_id,(coalesce(visible_from,published_at)) DESC,id);

-- When families can first see an announcement.
CREATE FUNCTION hon.school_announcement_visible_at(a hon.school_announcements) RETURNS timestamptz
LANGUAGE sql STABLE SET search_path=pg_catalog,hon AS $$ SELECT coalesce(a.visible_from,a.published_at) $$;

-- A posted announcement never changes and is never deleted. The only changes: PUBLISHED to WITHDRAWN once (0576), and, while
-- PUBLISHED, pinning or unpinning (N4). Each moves the version on by exactly one and keeps everything else.
CREATE OR REPLACE FUNCTION hon.guard_school_announcement() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,hon AS $$
BEGIN
  IF TG_OP='DELETE' THEN RAISE EXCEPTION 'School announcements are never deleted' USING ERRCODE='55000'; END IF;
  IF TG_OP='INSERT' THEN
    IF NEW.version<>1 OR NEW.status<>'PUBLISHED' THEN RAISE EXCEPTION 'A new school announcement is published at version 1' USING ERRCODE='55000'; END IF;
    IF NEW.visible_from IS NOT NULL AND NEW.visible_from>NEW.published_at+interval '60 days' THEN
      RAISE EXCEPTION 'A school announcement is scheduled at most 60 days ahead' USING ERRCODE='55000'; END IF;
    RETURN NEW;
  END IF;
  IF NEW.id<>OLD.id OR NEW.organization_id<>OLD.organization_id OR NEW.school_id<>OLD.school_id OR NEW.title<>OLD.title OR NEW.body<>OLD.body
    OR NEW.author_principal_id<>OLD.author_principal_id OR NEW.published_at<>OLD.published_at OR NEW.version<>OLD.version+1
    OR NEW.visible_from IS DISTINCT FROM OLD.visible_from OR NEW.audience<>OLD.audience OR NEW.picture_ids<>OLD.picture_ids
    OR OLD.status<>'PUBLISHED'
    OR NOT ((NEW.status='WITHDRAWN' AND NEW.pinned_at IS NOT DISTINCT FROM OLD.pinned_at)
      OR (NEW.status='PUBLISHED' AND NEW.withdrawn_at IS NULL AND (NEW.pinned_at IS NULL)<>(OLD.pinned_at IS NULL))) THEN
    RAISE EXCEPTION 'A school announcement can only be pinned, unpinned or taken down once' USING ERRCODE='55000';
  END IF;
  RETURN NEW;
END $$;

-- N2: does this family reach the audience now?
CREATE FUNCTION hon.school_announcement_family_reached(org uuid, school uuid, family uuid, aud jsonb) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
  SELECT CASE WHEN aud->>'kind'='ALL' THEN true
    ELSE EXISTS(SELECT 1 FROM hon.family_members fm
      JOIN hon.memberships m ON m.participant_person_id=fm.person_id AND m.organization_id=org AND m.school_id=school
        AND m.state IN ('ACTIVE','FROZEN','CANCELLATION_PENDING') AND (m.term_ends_at IS NULL OR m.term_ends_at>clock_timestamp())
      WHERE fm.organization_id=org AND fm.school_id=school AND fm.family_id=family
        AND (aud->>'kind'='MEMBERS' OR (aud->>'kind'='PROGRAMS' AND (EXISTS(SELECT 1 FROM hon.membership_plan_selections s
          JOIN hon.membership_plan_versions v ON v.plan_id=s.plan_id AND v.version=s.plan_version
          WHERE s.membership_id=m.id AND s.organization_id=org AND s.school_id=school
            AND v.program_id IN (SELECT (x#>>'{}')::uuid FROM jsonb_array_elements(aud->'programIds') x))
        -- A membership with no plan selection (switching import 0334, early 0138/0162 records) counts by its plan code's
        -- current version.
        OR (NOT EXISTS(SELECT 1 FROM hon.membership_plan_selections s WHERE s.membership_id=m.id AND s.organization_id=org AND s.school_id=school)
          AND EXISTS(SELECT 1 FROM hon.membership_plans h JOIN hon.membership_plan_versions v ON v.plan_id=h.id AND v.version=h.current_version
            WHERE h.organization_id=org AND h.school_id=school AND h.plan_code=m.plan_code
              AND v.program_id IN (SELECT (x#>>'{}')::uuid FROM jsonb_array_elements(aud->'programIds') x)))))))
  END
$$;

-- N2 for a phone: the person's one live family grant at the school (0601) reaches the audience.
CREATE FUNCTION hon.school_announcement_principal_reached(principal uuid, org uuid, school uuid, aud jsonb) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
  SELECT aud->>'kind'='ALL' OR EXISTS(SELECT 1 FROM hon.family_access_grants g
    JOIN hon.families f ON f.id=g.family_id AND f.organization_id=g.organization_id AND f.school_id=g.school_id AND f.status='ACTIVE'
    WHERE g.principal_id=principal AND g.organization_id=org AND g.school_id=school
      AND g.effective_from<=clock_timestamp() AND (g.effective_until IS NULL OR g.effective_until>clock_timestamp())
      AND hon.school_announcement_family_reached(org,school,g.family_id,aud))
$$;

-- The pictures families may see: still READY pictures of the school, in the order staff chose.
CREATE FUNCTION hon.school_announcement_pictures_json(a hon.school_announcements, staff boolean) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
  SELECT coalesce(jsonb_agg(CASE WHEN staff THEN jsonb_build_object('mediaId',m.id,'title',m.title,
        'linkToken',CASE WHEN m.state='READY' THEN m.link_token END)
      ELSE jsonb_build_object('linkToken',m.link_token,'width',m.width,'height',m.height) END ORDER BY p.ord),'[]')
  FROM unnest(a.picture_ids) WITH ORDINALITY p(id,ord)
  JOIN hon.school_media_assets m ON m.id=p.id AND m.organization_id=a.organization_id AND m.school_id=a.school_id AND m.kind='IMAGE'
  WHERE staff OR m.state='READY'
$$;

-- Families see the time an announcement went live.
CREATE OR REPLACE FUNCTION hon.school_announcement_family_json(a hon.school_announcements) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
  SELECT jsonb_build_object('announcementId',a.id,'title',a.title,'body',a.body,'publishedAt',hon.family_message_time(hon.school_announcement_visible_at(a)));
$$;

-- The announcements a family sees now: live, visible, in the last 60 days, reaching the family.
CREATE FUNCTION hon.school_announcements_for_family(org uuid, school uuid, family uuid) RETURNS SETOF hon.school_announcements
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
  SELECT a.* FROM hon.school_announcements a WHERE a.organization_id=org AND a.school_id=school AND a.status='PUBLISHED'
    AND coalesce(a.visible_from,a.published_at)<=clock_timestamp() AND coalesce(a.visible_from,a.published_at)>clock_timestamp()-interval '60 days'
    AND hon.school_announcement_family_reached(org,school,family,a.audience)
$$;

-- 0576 family read, same shape: now with N2/N3 filters, newest first by the time it went live, at most 20.
CREATE OR REPLACE FUNCTION hon.read_parent_school_announcements(subject text) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE sc record; school_name text; items jsonb;
BEGIN
  SELECT * INTO sc FROM hon.school_announcement_parent_scope(subject);
  SELECT s.name INTO school_name FROM hon.schools s WHERE s.id=sc.school_id AND s.organization_id=sc.organization_id;
  SELECT coalesce(jsonb_agg(hon.school_announcement_family_json(x) ORDER BY coalesce(x.visible_from,x.published_at) DESC, x.id),'[]') INTO items FROM (
    SELECT * FROM hon.school_announcements_for_family(sc.organization_id,sc.school_id,sc.family_id) a
      ORDER BY coalesce(a.visible_from,a.published_at) DESC, a.id LIMIT 20) x;
  RETURN jsonb_build_object('schoolName',school_name,'announcements',items);
END $$;

-- v2 family read: pinned first (newest pin first), then newest; with pictures. At most 20.
CREATE FUNCTION hon.read_parent_school_announcements_v2(subject text) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE sc record; school_name text; items jsonb;
BEGIN
  SELECT * INTO sc FROM hon.school_announcement_parent_scope(subject);
  SELECT s.name INTO school_name FROM hon.schools s WHERE s.id=sc.school_id AND s.organization_id=sc.organization_id;
  SELECT coalesce(jsonb_agg(hon.school_announcement_family_json(x)||jsonb_build_object('pinned',x.pinned_at IS NOT NULL,
      'pictures',hon.school_announcement_pictures_json(x,false))
    ORDER BY x.pinned_at DESC NULLS LAST, coalesce(x.visible_from,x.published_at) DESC, x.id),'[]') INTO items FROM (
    SELECT * FROM hon.school_announcements_for_family(sc.organization_id,sc.school_id,sc.family_id) a
      ORDER BY a.pinned_at DESC NULLS LAST, coalesce(a.visible_from,a.published_at) DESC, a.id LIMIT 20) x;
  RETURN jsonb_build_object('schoolName',school_name,'announcements',items);
END $$;

-- One announcement as staff see it in v2: 0576 fields plus when it shows, who sees it, pictures, pin and its state.
CREATE FUNCTION hon.school_announcement_staff_v2_json(a hon.school_announcements) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
  SELECT hon.school_announcement_staff_json(a)||jsonb_build_object(
    'visibleFrom',hon.family_message_time(hon.school_announcement_visible_at(a)),
    'audience',a.audience,'pictures',hon.school_announcement_pictures_json(a,true),'pinned',a.pinned_at IS NOT NULL,
    'state',CASE WHEN a.status='WITHDRAWN' THEN 'TAKEN_DOWN' WHEN hon.school_announcement_visible_at(a)>clock_timestamp() THEN 'SCHEDULED'
      WHEN hon.school_announcement_visible_at(a)<=clock_timestamp()-interval '60 days' THEN 'EXPIRED' ELSE 'LIVE' END,
    'phoneAlert',EXISTS(SELECT 1 FROM hon.parent_push_requests r WHERE r.announcement_id=a.id));
$$;

-- v2 staff list: latest 100 by post time, plus the school's programs for the audience picker.
CREATE FUNCTION hon.read_school_announcements_v2(subject text) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE actor uuid; items jsonb; progs jsonb; org uuid:=hon.current_organization_id(); school uuid:=hon.current_school_id();
BEGIN
  actor:=hon.require_school_announcements_actor(subject);
  SELECT coalesce(jsonb_agg(hon.school_announcement_staff_v2_json(x) ORDER BY x.published_at DESC, x.id),'[]') INTO items FROM (
    SELECT * FROM hon.school_announcements a WHERE a.organization_id=org AND a.school_id=school
      ORDER BY a.published_at DESC, a.id LIMIT 100) x;
  SELECT coalesce(jsonb_agg(jsonb_build_object('programId',p.id,'name',p.name) ORDER BY p.name, p.id),'[]') INTO progs
    FROM hon.programs p WHERE p.organization_id=org AND p.school_id=school AND p.status<>'CANCELLED';
  IF hon.require_school_announcements_actor(subject) IS DISTINCT FROM actor THEN RAISE EXCEPTION 'SCHOOL_ANNOUNCEMENTS_FORBIDDEN' USING ERRCODE='42501'; END IF;
  RETURN jsonb_build_object('announcements',items,'programs',progs,'pinnedLimit',3);
END $$;

-- The checked audience (N2), normalized: program ids lower case, sorted, distinct, all the school's own. NULL when invalid.
-- Whether each program is still running is checked by publish after its replay check, so a retry of a post still replays
-- once one of its programs is cancelled.
CREATE FUNCTION hon.school_announcement_audience(org uuid, school uuid, v jsonb) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE ids uuid[];
BEGIN
  IF v IS NULL OR v='{"kind":"ALL"}'::jsonb THEN RETURN '{"kind":"ALL"}'::jsonb; END IF;
  IF v='{"kind":"MEMBERS"}'::jsonb THEN RETURN v; END IF;
  IF jsonb_typeof(v) IS DISTINCT FROM 'object' OR (SELECT array_agg(k ORDER BY k) FROM jsonb_object_keys(v) k) IS DISTINCT FROM ARRAY['kind','programIds']
    OR v->>'kind' IS DISTINCT FROM 'PROGRAMS' OR jsonb_typeof(v->'programIds') IS DISTINCT FROM 'array'
    OR jsonb_array_length(v->'programIds') NOT BETWEEN 1 AND 10
    OR EXISTS(SELECT 1 FROM jsonb_array_elements(v->'programIds') x WHERE jsonb_typeof(x) IS DISTINCT FROM 'string'
      OR x#>>'{}' !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$') THEN RETURN NULL; END IF;
  SELECT array_agg(DISTINCT (x#>>'{}')::uuid ORDER BY (x#>>'{}')::uuid) INTO ids FROM jsonb_array_elements(v->'programIds') x;
  IF cardinality(ids)<>jsonb_array_length(v->'programIds')
    OR (SELECT count(*) FROM hon.programs p WHERE p.id=ANY(ids) AND p.organization_id=org AND p.school_id=school)<>cardinality(ids) THEN
    RETURN NULL; END IF;
  RETURN jsonb_build_object('kind','PROGRAMS','programIds',to_jsonb(ids::text[]));
END $$;

-- 0576/0658 post, with the optional v2 keys. Without them the command, fingerprint and receipt are exactly 0658's.
CREATE OR REPLACE FUNCTION hon.publish_school_announcement(subject text, p jsonb, key text, request uuid, correlation uuid) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE actor uuid; prior jsonb; a hon.school_announcements; result jsonb; ids jsonb; alert boolean:=false; org uuid:=hon.current_organization_id();
  school uuid:=hon.current_school_id(); got text[]; extra text[]; vis timestamptz; aud jsonb; pics uuid[]:='{}'; pin boolean:=false; extras jsonb:='{}'::jsonb;
BEGIN
  IF jsonb_typeof(p) IS DISTINCT FROM 'object' THEN RAISE EXCEPTION 'VALIDATION_FAILED' USING ERRCODE='22023'; END IF;
  got:=(SELECT array_agg(k ORDER BY k) FROM jsonb_object_keys(p) k);
  extra:=(SELECT array_agg(k ORDER BY k) FROM unnest(got) k WHERE k NOT IN ('body','title'));
  IF NOT (got @> ARRAY['body','title']) OR EXISTS(SELECT 1 FROM unnest(extra) k WHERE k NOT IN ('phoneAlert','visibleFrom','audience','pictureIds','pinned'))
    OR (p ? 'phoneAlert' AND jsonb_typeof(p->'phoneAlert') IS DISTINCT FROM 'boolean')
    OR (p ? 'pinned' AND jsonb_typeof(p->'pinned') IS DISTINCT FROM 'boolean')
    OR (p ? 'visibleFrom' AND (jsonb_typeof(p->'visibleFrom') IS DISTINCT FROM 'string'
      OR p->>'visibleFrom' !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}(:[0-9]{2}(\.[0-9]{1,3})?)?(Z|[+-][0-9]{2}:[0-9]{2})$'))
    OR (p ? 'pictureIds' AND (jsonb_typeof(p->'pictureIds') IS DISTINCT FROM 'array' OR jsonb_array_length(p->'pictureIds')>4
      OR EXISTS(SELECT 1 FROM jsonb_array_elements(p->'pictureIds') x WHERE jsonb_typeof(x) IS DISTINCT FROM 'string'
        OR x#>>'{}' !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$')))
    OR jsonb_typeof(p->'title') IS DISTINCT FROM 'string' OR NOT hon.school_announcement_title_ok(p->>'title')
    OR jsonb_typeof(p->'body') IS DISTINCT FROM 'string' OR NOT hon.family_message_body_ok(p->>'body')
    OR NOT hon.membership_command_args_ok(subject,key,request,correlation) OR key ~ '[[:cntrl:]]' THEN
    RAISE EXCEPTION 'VALIDATION_FAILED' USING ERRCODE='22023'; END IF;
  alert:=coalesce((p->>'phoneAlert')::boolean,false);
  pin:=coalesce((p->>'pinned')::boolean,false);
  IF p ? 'visibleFrom' THEN
    BEGIN vis:=(p->>'visibleFrom')::timestamptz; EXCEPTION WHEN others THEN RAISE EXCEPTION 'VALIDATION_FAILED' USING ERRCODE='22023'; END;
  END IF;
  IF p ? 'pictureIds' THEN
    pics:=ARRAY(SELECT (x#>>'{}')::uuid FROM jsonb_array_elements(p->'pictureIds') WITH ORDINALITY e(x,o) ORDER BY o);
    IF (SELECT count(DISTINCT i) FROM unnest(pics) i)<>cardinality(pics) THEN RAISE EXCEPTION 'VALIDATION_FAILED' USING ERRCODE='22023'; END IF;
  END IF;
  actor:=hon.require_school_announcements_actor(subject);
  aud:=hon.school_announcement_audience(org,school,p->'audience');
  IF aud IS NULL THEN RAISE EXCEPTION 'VALIDATION_FAILED' USING ERRCODE='22023'; END IF;
  -- The v2 keys, when given, are part of the fingerprint; a post without them keeps 0658's.
  IF extra IS DISTINCT FROM NULL AND extra<>ARRAY['phoneAlert'] THEN
    extras:=jsonb_strip_nulls(jsonb_build_object('visibleFrom',p->>'visibleFrom','audience',aud,'pictureIds',p->'pictureIds','pinned',pin));
  END IF;
  prior:=hon.family_message_begin(actor,key,encode(sha256(convert_to('school_announcement.publish:'||(p->>'title')||E'\n'||(p->>'body')
    ||CASE WHEN alert THEN E'\nphone-alert' ELSE '' END||CASE WHEN extras<>'{}'::jsonb THEN E'\nv2:'||extras::text ELSE '' END,'UTF8')),'hex'));
  IF prior IS NOT NULL THEN
    IF hon.require_school_announcements_actor(subject) IS DISTINCT FROM actor THEN RAISE EXCEPTION 'SCHOOL_ANNOUNCEMENTS_FORBIDDEN' USING ERRCODE='42501'; END IF;
    RETURN jsonb_build_object('receipt',prior,'replayed',true);
  END IF;
  IF aud->>'kind'='PROGRAMS' AND EXISTS(SELECT 1 FROM hon.programs x WHERE x.organization_id=org AND x.school_id=school AND x.status='CANCELLED'
      AND x.id IN (SELECT (y#>>'{}')::uuid FROM jsonb_array_elements(aud->'programIds') y)) THEN
    RAISE EXCEPTION 'VALIDATION_FAILED' USING ERRCODE='22023'; END IF;
  IF vis IS NOT NULL AND (vis<=clock_timestamp() OR vis>clock_timestamp()+interval '60 days') THEN
    RAISE EXCEPTION 'SCHOOL_ANNOUNCEMENTS_SCHEDULE_INVALID' USING ERRCODE='22023'; END IF;
  IF EXISTS(SELECT 1 FROM unnest(pics) i WHERE NOT EXISTS(SELECT 1 FROM hon.school_media_assets m WHERE m.id=i AND m.organization_id=org
      AND m.school_id=school AND m.kind='IMAGE' AND m.state='READY')) THEN
    RAISE EXCEPTION 'SCHOOL_ANNOUNCEMENTS_PICTURE_NOT_READY' USING ERRCODE='22023'; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('hon.school_announcements:'||school::text,0));
  IF (SELECT count(*) FROM hon.school_announcements x WHERE x.school_id=school AND x.published_at>clock_timestamp()-interval '1 day')>=20 THEN
    RAISE EXCEPTION 'SCHOOL_ANNOUNCEMENTS_RATE_LIMITED' USING ERRCODE='53400'; END IF;
  IF pin AND (SELECT count(*) FROM hon.school_announcements x WHERE x.organization_id=org AND x.school_id=school AND x.status='PUBLISHED'
      AND x.pinned_at IS NOT NULL AND coalesce(x.visible_from,x.published_at)>clock_timestamp()-interval '60 days')>=3 THEN
    RAISE EXCEPTION 'SCHOOL_ANNOUNCEMENTS_PIN_LIMIT' USING ERRCODE='53400'; END IF;
  INSERT INTO hon.school_announcements(organization_id,school_id,title,body,author_principal_id,visible_from,audience,picture_ids,pinned_at)
    VALUES(org,school,p->>'title',p->>'body',actor,vis,aud,pics,CASE WHEN pin THEN clock_timestamp() END) RETURNING * INTO a;
  result:=jsonb_build_object('announcement',hon.school_announcement_staff_json(a));
  ids:=jsonb_build_object('announcementId',a.id,'status',a.status,'version',a.version);
  INSERT INTO hon.audit_events(organization_id,school_id,actor_principal_id,source,action_code,entity_type,entity_id,prior_state,next_state,result,request_id,correlation_id)
    VALUES(org,school,actor,'HUMAN_UI','school_announcement.publish','SCHOOL_ANNOUNCEMENT',a.id,NULL,
      ids||CASE WHEN extras<>'{}'::jsonb THEN jsonb_strip_nulls(jsonb_build_object('visibleFrom',hon.family_message_time(a.visible_from),
        'audienceKind',aud->>'kind','pictureCount',cardinality(pics),'pinned',pin)) ELSE '{}'::jsonb END,'SUCCEEDED',request,correlation);
  INSERT INTO hon.outbox_events(organization_id,school_id,event_type,schema_version,aggregate_type,aggregate_id,aggregate_version,correlation_id,causation_id,payload)
    VALUES(org,school,'school_announcement.published',1,'SCHOOL_ANNOUNCEMENT',a.id,a.version,correlation,request,ids);
  IF alert THEN PERFORM hon.request_parent_push(org,school,actor,'ANNOUNCEMENT',a.id,NULL,NULL,NULL,request,correlation); END IF;
  UPDATE hon.idempotency_records SET status='COMPLETED',response_status=201,response_body=result
    WHERE organization_id=org AND school_id=school AND principal_id=actor AND idempotency_key=key;
  -- Authority is checked again after every lock and write of the command.
  IF hon.require_school_announcements_actor(subject) IS DISTINCT FROM actor THEN RAISE EXCEPTION 'SCHOOL_ANNOUNCEMENTS_FORBIDDEN' USING ERRCODE='42501'; END IF;
  RETURN jsonb_build_object('receipt',result,'replayed',false);
END $$;

-- N4: pin or unpin a live announcement at its exact version. Pinning one already pinned (or unpinning one that is not) is
-- VERSION_CONFLICT with nothing changed. At most 3 pinned per school.
CREATE FUNCTION hon.pin_school_announcement(subject text, p jsonb, key text, request uuid, correlation uuid) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE actor uuid; prior jsonb; a hon.school_announcements; result jsonb; ids jsonb; target uuid; expected integer; pin boolean;
BEGIN
  IF jsonb_typeof(p) IS DISTINCT FROM 'object' OR (SELECT array_agg(k ORDER BY k) FROM jsonb_object_keys(p) k) IS DISTINCT FROM ARRAY['announcementId','expectedVersion','pinned']
    OR jsonb_typeof(p->'announcementId') IS DISTINCT FROM 'string' OR p->>'announcementId' !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
    OR jsonb_typeof(p->'expectedVersion') IS DISTINCT FROM 'number' OR (p->>'expectedVersion') !~ '^[1-9][0-9]{0,8}$'
    OR jsonb_typeof(p->'pinned') IS DISTINCT FROM 'boolean'
    OR NOT hon.membership_command_args_ok(subject,key,request,correlation) OR key ~ '[[:cntrl:]]' THEN
    RAISE EXCEPTION 'VALIDATION_FAILED' USING ERRCODE='22023'; END IF;
  target:=(p->>'announcementId')::uuid; expected:=(p->>'expectedVersion')::integer; pin:=(p->>'pinned')::boolean;
  actor:=hon.require_school_announcements_actor(subject);
  prior:=hon.family_message_begin(actor,key,encode(sha256(convert_to('school_announcement.pin:'||target||':'||expected||':'||pin,'UTF8')),'hex'));
  IF prior IS NOT NULL THEN
    IF hon.require_school_announcements_actor(subject) IS DISTINCT FROM actor THEN RAISE EXCEPTION 'SCHOOL_ANNOUNCEMENTS_FORBIDDEN' USING ERRCODE='42501'; END IF;
    RETURN jsonb_build_object('receipt',prior,'replayed',true);
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('hon.school_announcements:'||hon.current_school_id()::text,0));
  SELECT * INTO a FROM hon.school_announcements x WHERE x.id=target AND x.organization_id=hon.current_organization_id() AND x.school_id=hon.current_school_id() FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'SCHOOL_ANNOUNCEMENTS_NOT_FOUND' USING ERRCODE='P0002'; END IF;
  IF a.version<>expected OR a.status<>'PUBLISHED' OR (a.pinned_at IS NOT NULL)=pin THEN RAISE EXCEPTION 'VERSION_CONFLICT' USING ERRCODE='40001'; END IF;
  IF pin AND (SELECT count(*) FROM hon.school_announcements x WHERE x.organization_id=a.organization_id AND x.school_id=a.school_id AND x.status='PUBLISHED'
      AND x.pinned_at IS NOT NULL AND coalesce(x.visible_from,x.published_at)>clock_timestamp()-interval '60 days')>=3 THEN
    RAISE EXCEPTION 'SCHOOL_ANNOUNCEMENTS_PIN_LIMIT' USING ERRCODE='53400'; END IF;
  UPDATE hon.school_announcements SET pinned_at=CASE WHEN pin THEN clock_timestamp() END,version=version+1 WHERE id=a.id RETURNING * INTO a;
  result:=jsonb_build_object('announcement',hon.school_announcement_staff_v2_json(a));
  ids:=jsonb_build_object('announcementId',a.id,'status',a.status,'version',a.version,'pinned',pin);
  INSERT INTO hon.audit_events(organization_id,school_id,actor_principal_id,source,action_code,entity_type,entity_id,prior_state,next_state,result,request_id,correlation_id)
    VALUES(a.organization_id,a.school_id,actor,'HUMAN_UI',CASE WHEN pin THEN 'school_announcement.pin' ELSE 'school_announcement.unpin' END,
      'SCHOOL_ANNOUNCEMENT',a.id,jsonb_build_object('version',expected,'pinned',NOT pin),ids,'SUCCEEDED',request,correlation);
  INSERT INTO hon.outbox_events(organization_id,school_id,event_type,schema_version,aggregate_type,aggregate_id,aggregate_version,correlation_id,causation_id,payload)
    VALUES(a.organization_id,a.school_id,CASE WHEN pin THEN 'school_announcement.pinned' ELSE 'school_announcement.unpinned' END,1,'SCHOOL_ANNOUNCEMENT',
      a.id,a.version,correlation,request,ids);
  UPDATE hon.idempotency_records SET status='COMPLETED',response_status=200,response_body=result
    WHERE organization_id=a.organization_id AND school_id=a.school_id AND principal_id=actor AND idempotency_key=key;
  IF hon.require_school_announcements_actor(subject) IS DISTINCT FROM actor THEN RAISE EXCEPTION 'SCHOOL_ANNOUNCEMENTS_FORBIDDEN' USING ERRCODE='42501'; END IF;
  RETURN jsonb_build_object('receipt',result,'replayed',false);
END $$;

-- ---------- worker claim: alerts go out when the announcement goes live, to phones the audience reaches ----------
CREATE OR REPLACE FUNCTION hon.claim_parent_push_deliveries(p_limit integer, p_lease_seconds integer)
RETURNS TABLE(delivery_id uuid, lease_token uuid, expo_token text, title text, body text, push_kind text, announcement_id uuid, thread_id uuid, attempts integer)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE at timestamptz:=clock_timestamp(); a hon.school_announcements; r hon.parent_push_requests; q record; reason text; tok uuid;
BEGIN
  IF p_limit IS NULL OR p_limit NOT BETWEEN 1 AND 100 OR p_lease_seconds IS NULL OR p_lease_seconds NOT BETWEEN 30 AND 300 THEN
    RAISE EXCEPTION 'INVALID_PARENT_PUSH_INPUT' USING ERRCODE='22023'; END IF;
  UPDATE hon.parent_push_deliveries x SET status='UNKNOWN',failure_code='LEASE_EXPIRED',lease_token=NULL,lease_until=NULL,finished_at=at
    WHERE x.status='SENDING' AND x.lease_until<=at;
  -- Announcements staff asked to push: published, live for under 24 hours, fanned out once to the live phones the audience reaches.
  FOR a IN SELECT s.* FROM hon.school_announcements s JOIN hon.parent_push_requests pr ON pr.announcement_id=s.id AND pr.fanned_out_at IS NULL
      WHERE s.status='PUBLISHED' AND coalesce(s.visible_from,s.published_at)<=at AND coalesce(s.visible_from,s.published_at)>at-interval '24 hours'
      AND NOT EXISTS(SELECT 1 FROM hon.parent_push_fanouts f WHERE f.announcement_id=s.id)
      ORDER BY coalesce(s.visible_from,s.published_at), s.id LIMIT 20 FOR UPDATE OF s, pr SKIP LOCKED LOOP
    UPDATE hon.parent_push_requests pr SET fanned_out_at=at WHERE pr.announcement_id=a.id;
    INSERT INTO hon.parent_push_fanouts(announcement_id,organization_id,school_id) VALUES(a.id,a.organization_id,a.school_id)
      ON CONFLICT DO NOTHING;
    IF FOUND THEN
      INSERT INTO hon.parent_push_deliveries(organization_id,school_id,announcement_id,device_id)
        SELECT a.organization_id,a.school_id,a.id,d.id FROM hon.parent_push_devices d
        WHERE d.organization_id=a.organization_id AND d.school_id=a.school_id AND d.revoked_at IS NULL
          AND hon.parent_push_principal_live_at(d.principal_id,a.organization_id,a.school_id)
          AND hon.school_announcement_principal_reached(d.principal_id,a.organization_id,a.school_id,a.audience);
    END IF;
  END LOOP;
  -- Family message replies staff asked to push: under 24 hours, fanned out once to that family's live phones only.
  FOR r IN SELECT x.* FROM hon.parent_push_requests x WHERE x.kind='FAMILY_MESSAGE' AND x.fanned_out_at IS NULL AND x.requested_at>at-interval '24 hours'
      ORDER BY x.requested_at, x.id LIMIT 50 FOR UPDATE SKIP LOCKED LOOP
    UPDATE hon.parent_push_requests pr SET fanned_out_at=at WHERE pr.id=r.id;
    INSERT INTO hon.parent_push_deliveries(organization_id,school_id,message_id,device_id)
      SELECT r.organization_id,r.school_id,r.message_id,d.id FROM hon.parent_push_devices d
      WHERE d.organization_id=r.organization_id AND d.school_id=r.school_id AND d.revoked_at IS NULL
        AND hon.parent_push_principal_in_family(d.principal_id,r.organization_id,r.school_id,r.family_id)
      ON CONFLICT DO NOTHING;
  END LOOP;
  FOR q IN SELECT x.id, x.announcement_id ann, x.message_id msg, x.attempts tries, d.expo_token tokn, d.principal_id pid, d.revoked_at drev,
        s.status astatus, coalesce(s.visible_from,s.published_at) apub, s.title atitle, s.audience aaud, m.created_at mat, m.family_id mfam, m.thread_id mthr,
        x.organization_id org, x.school_id sch, sc.name sname
      FROM hon.parent_push_deliveries x JOIN hon.parent_push_devices d ON d.id=x.device_id
      LEFT JOIN hon.school_announcements s ON s.id=x.announcement_id
      LEFT JOIN hon.family_messages m ON m.id=x.message_id
      JOIN hon.schools sc ON sc.id=x.school_id AND sc.organization_id=x.organization_id
      WHERE x.status='QUEUED' ORDER BY x.created_at, x.id LIMIT p_limit FOR UPDATE OF x SKIP LOCKED LOOP
    reason:=CASE WHEN q.ann IS NOT NULL AND q.astatus IS DISTINCT FROM 'PUBLISHED' THEN 'WITHDRAWN'
      WHEN (q.ann IS NOT NULL AND q.apub<=at-interval '24 hours') OR (q.msg IS NOT NULL AND (q.mat IS NULL OR q.mat<=at-interval '24 hours')) THEN 'STALE'
      WHEN q.drev IS NOT NULL THEN 'DEVICE_REVOKED'
      WHEN NOT hon.parent_push_principal_live_at(q.pid,q.org,q.sch) THEN 'NOT_LIVE'
      WHEN q.msg IS NOT NULL AND NOT hon.parent_push_principal_in_family(q.pid,q.org,q.sch,q.mfam) THEN 'NOT_LIVE'
      WHEN q.ann IS NOT NULL AND NOT hon.school_announcement_principal_reached(q.pid,q.org,q.sch,q.aaud) THEN 'NOT_LIVE' END;
    IF reason IS NOT NULL THEN
      UPDATE hon.parent_push_deliveries SET status='SKIPPED',failure_code=reason,finished_at=at WHERE id=q.id;
    ELSE
      tok:=gen_random_uuid();
      UPDATE hon.parent_push_deliveries SET status='SENDING',lease_token=tok,lease_until=at+make_interval(secs=>p_lease_seconds),
        attempts=q.tries+1 WHERE id=q.id;
      delivery_id:=q.id; lease_token:=tok; expo_token:=q.tokn; title:=left(q.sname,100); attempts:=q.tries+1;
      IF q.ann IS NOT NULL THEN
        body:=q.atitle; push_kind:='school_announcement'; announcement_id:=q.ann; thread_id:=NULL;
      ELSE
        body:='You have a new message from the school.'; push_kind:='school_message'; announcement_id:=NULL; thread_id:=q.mthr;
      END IF;
      RETURN NEXT;
    END IF;
  END LOOP;
END $$;

COMMENT ON FUNCTION hon.read_parent_school_announcements(text) IS
'0576/0799 parent read: the school''s live, visible announcements from the last 60 days that reach this family, newest first, at most 20. No DML.';
COMMENT ON FUNCTION hon.read_parent_school_announcements_v2(text) IS
'0799 parent read: as 0576 with pinned first and pictures (link tokens of READY pictures). No DML.';
COMMENT ON FUNCTION hon.read_school_announcements_v2(text) IS
'0799 staff read (family_messages.manage): latest 100 announcements with schedule, audience, pictures, pin and state, plus the school''s programs.';
COMMENT ON FUNCTION hon.pin_school_announcement(text,jsonb,text,uuid,uuid) IS
'0799 staff command (family_messages.manage): pin or unpin a live announcement at its exact version; at most 3 pinned.';
COMMENT ON FUNCTION hon.claim_parent_push_deliveries(integer,integer) IS
'0601/0658/0799 worker: expire lost send leases as UNKNOWN, fan out once (when live, to phones the audience reaches) the items staff asked to push, re-check and lease queued deliveries.';

DO $$ DECLARE r text; f text;
  entry text[]:=ARRAY['hon.read_parent_school_announcements_v2(text)','hon.read_school_announcements_v2(text)',
    'hon.pin_school_announcement(text,jsonb,text,uuid,uuid)'];
  fns text[]:=ARRAY['hon.school_announcement_visible_at(hon.school_announcements)',
    'hon.school_announcement_family_reached(uuid,uuid,uuid,jsonb)','hon.school_announcement_principal_reached(uuid,uuid,uuid,jsonb)',
    'hon.school_announcement_pictures_json(hon.school_announcements,boolean)','hon.school_announcements_for_family(uuid,uuid,uuid)',
    'hon.school_announcement_staff_v2_json(hon.school_announcements)','hon.school_announcement_audience(uuid,uuid,jsonb)']||entry; BEGIN
  FOREACH f IN ARRAY fns LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC',f);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker','hon_communication_worker') LOOP
      EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I',f,r); END LOOP;
  END LOOP;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='hon_runtime') THEN
    FOREACH f IN ARRAY entry LOOP EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO hon_runtime',f); END LOOP;
    IF EXISTS(SELECT 1 FROM unnest(fns) f2 WHERE f2<>ALL(entry) AND has_function_privilege('hon_runtime',f2,'EXECUTE'))
      OR has_table_privilege('hon_runtime','hon.school_announcements','SELECT')
      OR NOT has_function_privilege('hon_runtime','hon.read_parent_school_announcements(text)','EXECUTE')
      OR NOT has_function_privilege('hon_runtime','hon.publish_school_announcement(text,jsonb,text,uuid,uuid)','EXECUTE') THEN
      RAISE EXCEPTION 'School announcements v2: runtime access is not as expected';
    END IF;
  END IF;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='hon_communication_worker')
    AND NOT has_function_privilege('hon_communication_worker','hon.claim_parent_push_deliveries(integer,integer)','EXECUTE') THEN
    RAISE EXCEPTION 'School announcements v2: the push worker lost its claim';
  END IF;
END $$;

COMMIT;
