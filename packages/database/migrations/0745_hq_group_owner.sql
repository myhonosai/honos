BEGIN;

-- 0745 group owner (David, 2026-12-05): one HQ invitation makes an owner of every location in an organization,
-- and locations added later include that owner. No new runtime entry point; private tables only.
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname=current_user AND (rolsuper OR rolbypassrls)
    AND rolname NOT IN ('hon_runtime','anon','authenticated','service_role')) THEN RAISE EXCEPTION 'Trusted migration owner required'; END IF;
END $$;

ALTER TABLE hon.school_owner_invitations ADD COLUMN scope text NOT NULL DEFAULT 'SCHOOL' CHECK (scope IN ('SCHOOL','GROUP'));

CREATE TABLE hon.organization_group_owners (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES hon.organizations(id),
  principal_id uuid NOT NULL REFERENCES hon.principals(id),
  invitation_id uuid NOT NULL UNIQUE REFERENCES hon.school_owner_invitations(id),
  started_at timestamptz NOT NULL,
  ended_at timestamptz,
  CHECK (ended_at IS NULL OR ended_at>=started_at)
);
CREATE UNIQUE INDEX organization_group_owners_live ON hon.organization_group_owners(organization_id,principal_id) WHERE ended_at IS NULL;
CREATE TABLE hon.organization_group_owner_grants (
  group_owner_id uuid NOT NULL REFERENCES hon.organization_group_owners(id),
  organization_id uuid NOT NULL REFERENCES hon.organizations(id),
  school_id uuid NOT NULL,
  grant_id uuid NOT NULL UNIQUE REFERENCES hon.principal_role_grants(id),
  PRIMARY KEY (group_owner_id,school_id),
  FOREIGN KEY (school_id,organization_id) REFERENCES hon.schools(id,organization_id)
);
-- Membership rows only end; grant links never change.
CREATE FUNCTION hon.guard_organization_group_owner() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,hon AS $$
BEGIN
  IF TG_TABLE_NAME='organization_group_owners' AND TG_OP='UPDATE' THEN
    IF to_jsonb(OLD)->'ended_at'='null'::jsonb AND to_jsonb(NEW)->'ended_at'<>'null'::jsonb
      AND (to_jsonb(NEW)-'ended_at')=(to_jsonb(OLD)-'ended_at') THEN RETURN NEW; END IF;
  END IF;
  RAISE EXCEPTION 'ACCOUNT_EVIDENCE_IMMUTABLE' USING ERRCODE='42501';
END $$;
CREATE TRIGGER immutable BEFORE UPDATE OR DELETE ON hon.organization_group_owners FOR EACH ROW EXECUTE FUNCTION hon.guard_organization_group_owner();
CREATE TRIGGER no_truncate BEFORE TRUNCATE ON hon.organization_group_owners FOR EACH STATEMENT EXECUTE FUNCTION hon.guard_organization_group_owner();
CREATE TRIGGER immutable BEFORE UPDATE OR DELETE ON hon.organization_group_owner_grants FOR EACH ROW EXECUTE FUNCTION hon.guard_organization_group_owner();
CREATE TRIGGER no_truncate BEFORE TRUNCATE ON hon.organization_group_owner_grants FOR EACH STATEMENT EXECUTE FUNCTION hon.guard_organization_group_owner();

CREATE OR REPLACE FUNCTION hon.manage_school_owner_invitation(p_subject text,p_operation text,p_input jsonb,p_key uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE actor uuid; i hon.school_owner_invitations%ROWTYPE; prior hon.school_account_requests%ROWTYPE;
  fp text; at timestamptz; v_org uuid; v_school uuid; v_ttl integer; result jsonb; v_scope text; g record;
BEGIN
  IF p_key IS NULL OR p_input IS NULL OR jsonb_typeof(p_input)<>'object' OR p_operation IS NULL OR p_operation NOT IN ('INVITE','REVOKE') THEN
    RAISE EXCEPTION 'ACCOUNT_INPUT_INVALID' USING ERRCODE='22023'; END IF;
  PERFORM hon.require_saas_hq_actor(p_subject,true);
  PERFORM hon.lock_school_account_authority();
  actor:=hon.require_saas_hq_actor(p_subject,true);
  fp:=encode(sha256(convert_to(p_operation||':'||p_input::text,'UTF8')),'hex');
  SELECT * INTO prior FROM hon.school_account_requests WHERE subject=p_subject AND idempotency_key=p_key;
  IF FOUND THEN
    IF prior.fingerprint<>fp THEN RAISE EXCEPTION 'ACCOUNT_KEY_REUSED' USING ERRCODE='23505'; END IF;
    PERFORM hon.require_saas_hq_actor(p_subject,true);
    RETURN prior.response;
  END IF;
  at:=clock_timestamp();
  IF p_operation='INVITE' THEN
    -- 0745: an optional scope GROUP makes an owner of every location; without it the input is exactly as before.
    v_scope:=CASE WHEN p_input ? 'scope' THEN p_input->>'scope' ELSE 'SCHOOL' END;
    IF (SELECT array_agg(k ORDER BY k) FROM jsonb_object_keys(p_input) k) IS DISTINCT FROM
        (CASE WHEN p_input ? 'scope' THEN ARRAY['email','schoolId','scope','tokenHash','ttlHours'] ELSE ARRAY['email','schoolId','tokenHash','ttlHours'] END)
      OR (p_input ? 'scope' AND (jsonb_typeof(p_input->'scope') IS DISTINCT FROM 'string' OR v_scope<>'GROUP'))
      OR jsonb_typeof(p_input->'email') IS DISTINCT FROM 'string' OR p_input->>'email'<>lower(btrim(p_input->>'email'))
      OR length(p_input->>'email') NOT BETWEEN 3 AND 254 OR p_input->>'email' !~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$'
      OR jsonb_typeof(p_input->'tokenHash') IS DISTINCT FROM 'string' OR p_input->>'tokenHash' !~ '^[0-9a-f]{64}$'
      OR jsonb_typeof(p_input->'ttlHours') IS DISTINCT FROM 'number' OR p_input->>'ttlHours' !~ '^[0-9]{1,3}$'
      OR jsonb_typeof(p_input->'schoolId') IS DISTINCT FROM 'string' THEN
      RAISE EXCEPTION 'ACCOUNT_INPUT_INVALID' USING ERRCODE='22023'; END IF;
    v_school:=(p_input->>'schoolId')::uuid; v_ttl:=(p_input->>'ttlHours')::integer;
    IF v_ttl NOT BETWEEN 1 AND 168 THEN RAISE EXCEPTION 'ACCOUNT_INPUT_INVALID' USING ERRCODE='22023'; END IF;
    SELECT s.organization_id INTO v_org FROM hon.schools s JOIN hon.organizations o ON o.id=s.organization_id
      WHERE s.id=v_school AND s.status='ACTIVE' AND o.status='ACTIVE';
    IF v_org IS NULL OR NOT EXISTS(SELECT 1 FROM hon.roles WHERE organization_id=v_org AND code='OWNER' AND is_system_role) THEN
      RAISE EXCEPTION 'ACCOUNT_UNAVAILABLE' USING ERRCODE='P0002'; END IF;
    IF EXISTS(SELECT 1 FROM hon.school_owner_invitations WHERE school_id=v_school AND email=p_input->>'email' AND status='PENDING' AND expires_at>at)
      OR (v_scope='GROUP' AND EXISTS(SELECT 1 FROM hon.school_owner_invitations WHERE organization_id=v_org AND email=p_input->>'email'
        AND scope='GROUP' AND status='PENDING' AND expires_at>at)) THEN
      RAISE EXCEPTION 'ACCOUNT_INVITATION_EXISTS' USING ERRCODE='23505'; END IF;
    INSERT INTO hon.school_owner_invitations(organization_id,school_id,email,token_hash,created_by,created_at,expires_at,status,scope)
      VALUES(v_org,v_school,p_input->>'email',p_input->>'tokenHash',actor,at,at+make_interval(hours=>v_ttl),'PENDING',v_scope) RETURNING * INTO i;
    -- H-5: existing owners are told before the invitation can be accepted.
    IF EXISTS(SELECT 1 FROM hon.school_owner_grant_rows(v_school,at) w WHERE w.o_live AND NOT w.o_hq) THEN
      INSERT INTO hon.school_ownership_notices(organization_id,school_id,kind,invitation_id,invited_email,occurred_at)
        VALUES(v_org,v_school,'OWNER_INVITED',i.id,i.email,at);
    END IF;
    -- 0745 (H-5): a group invitation also tells the owners already at every other active location.
    IF v_scope='GROUP' THEN
      INSERT INTO hon.school_ownership_notices(organization_id,school_id,kind,invitation_id,invited_email,occurred_at)
        SELECT v_org,x.id,'OWNER_INVITED',i.id,i.email,at FROM hon.schools x
        WHERE x.organization_id=v_org AND x.status='ACTIVE' AND x.id<>v_school
          AND EXISTS(SELECT 1 FROM hon.school_owner_grant_rows(x.id,at) w WHERE w.o_live AND NOT w.o_hq);
    END IF;
  ELSE
    IF (SELECT array_agg(k ORDER BY k) FROM jsonb_object_keys(p_input) k) IS DISTINCT FROM ARRAY['invitationId']
      OR jsonb_typeof(p_input->'invitationId') IS DISTINCT FROM 'string' THEN RAISE EXCEPTION 'ACCOUNT_INPUT_INVALID' USING ERRCODE='22023'; END IF;
    SELECT * INTO i FROM hon.school_owner_invitations WHERE id=(p_input->>'invitationId')::uuid FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'ACCOUNT_UNAVAILABLE' USING ERRCODE='P0002'; END IF;
    IF i.status<>'REVOKED' THEN
      IF i.owner_grant_id IS NOT NULL THEN
        UPDATE hon.principal_role_grants SET effective_until=at WHERE id=i.owner_grant_id AND (effective_until IS NULL OR effective_until>at);
      END IF;
      -- 0745: revoking a group invitation ends the membership and every grant it made, at every location.
      FOR g IN SELECT m.id FROM hon.organization_group_owners m WHERE m.invitation_id=i.id AND m.ended_at IS NULL FOR UPDATE LOOP
        UPDATE hon.principal_role_grants r SET effective_until=at FROM hon.organization_group_owner_grants x
          WHERE x.group_owner_id=g.id AND r.id=x.grant_id AND (r.effective_until IS NULL OR r.effective_until>at);
        UPDATE hon.organization_group_owners SET ended_at=at WHERE id=g.id;
      END LOOP;
      UPDATE hon.school_owner_invitations SET status='REVOKED',revoked_at=at WHERE id=i.id RETURNING * INTO i;
    END IF;
  END IF;
  result:=hon.school_account_record(p_subject,p_key,fp,i.id,p_operation,hon.school_invitation_json(i));
  PERFORM hon.require_saas_hq_actor(p_subject,true);
  RETURN result;
END $$;

CREATE OR REPLACE FUNCTION hon.accept_school_owner_invitation(p_subject text,p_verified_email text,p_input jsonb,p_key uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE i hon.school_owner_invitations%ROWTYPE; prior hon.school_account_requests%ROWTYPE; fp text; at timestamptz;
  v_user uuid; actor uuid; v_role uuid; v_grant uuid; issuer_subject text; result jsonb;
  had_owner boolean; v_member uuid; v_loc record; s_grant uuid;
BEGIN
  IF p_key IS NULL OR p_subject IS NULL OR length(p_subject)>2048 OR p_subject NOT LIKE 'oidc:%'
    OR p_verified_email IS NULL OR p_verified_email<>lower(btrim(p_verified_email))
    OR p_input IS NULL OR jsonb_typeof(p_input)<>'object'
    OR (SELECT array_agg(k ORDER BY k) FROM jsonb_object_keys(p_input) k) IS DISTINCT FROM ARRAY['confirmation','invitationId','tokenHash']
    OR p_input->>'confirmation' IS DISTINCT FROM 'ACCEPT_SCHOOL_OWNER_INVITATION'
    OR jsonb_typeof(p_input->'invitationId') IS DISTINCT FROM 'string'
    OR jsonb_typeof(p_input->'tokenHash') IS DISTINCT FROM 'string' OR p_input->>'tokenHash' !~ '^[0-9a-f]{64}$' THEN
    RAISE EXCEPTION 'ACCOUNT_INPUT_INVALID' USING ERRCODE='22023'; END IF;
  PERFORM hon.check_school_owner_acceptance(p_subject,p_verified_email,p_input,p_key);
  PERFORM hon.lock_school_account_authority();
  SELECT * INTO i FROM hon.school_owner_invitations WHERE id=(p_input->>'invitationId')::uuid FOR UPDATE;
  PERFORM hon.check_school_owner_acceptance(p_subject,p_verified_email,p_input,p_key);
  IF i.id IS NULL OR i.token_hash IS DISTINCT FROM p_input->>'tokenHash' OR i.email IS DISTINCT FROM p_verified_email OR i.status='REVOKED'
    OR NOT EXISTS(SELECT 1 FROM hon.schools s JOIN hon.organizations o ON o.id=s.organization_id WHERE s.id=i.school_id AND s.organization_id=i.organization_id AND s.status='ACTIVE' AND o.status='ACTIVE') THEN
    RAISE EXCEPTION 'ACCOUNT_INVITATION_UNAVAILABLE' USING ERRCODE='42501'; END IF;
  fp:=encode(sha256(convert_to('ACCEPT:'||p_input::text,'UTF8')),'hex');
  SELECT * INTO prior FROM hon.school_account_requests WHERE subject=p_subject AND idempotency_key=p_key;
  IF FOUND THEN
    IF prior.fingerprint<>fp THEN RAISE EXCEPTION 'ACCOUNT_KEY_REUSED' USING ERRCODE='23505'; END IF;
    IF i.accepted_subject IS DISTINCT FROM p_subject OR NOT EXISTS(SELECT 1 FROM hon.principal_role_grants g JOIN hon.principals p ON p.id=g.principal_id
      WHERE g.id=i.owner_grant_id AND p.is_active AND g.effective_from<=clock_timestamp() AND (g.effective_until IS NULL OR g.effective_until>clock_timestamp())) THEN
      RAISE EXCEPTION 'ACCOUNT_INVITATION_UNAVAILABLE' USING ERRCODE='42501'; END IF;
    RETURN prior.response;
  END IF;
  IF i.status<>'PENDING' OR i.expires_at<=clock_timestamp() THEN RAISE EXCEPTION 'ACCOUNT_INVITATION_UNAVAILABLE' USING ERRCODE='42501'; END IF;
  SELECT u.external_subject INTO issuer_subject FROM hon.principals p JOIN hon.users u ON u.id=p.user_id WHERE p.id=i.created_by;
  PERFORM hon.require_saas_hq_actor(issuer_subject,true);
  SELECT id INTO v_user FROM hon.users WHERE external_subject=p_subject;
  IF v_user IS NULL THEN
    IF EXISTS(SELECT 1 FROM hon.users WHERE lower(email::text)=p_verified_email) THEN RAISE EXCEPTION 'ACCOUNT_REVIEW_REQUIRED' USING ERRCODE='23514'; END IF;
    INSERT INTO hon.users(external_subject,email,display_name) VALUES(p_subject,p_verified_email,'School owner') RETURNING id INTO v_user;
    INSERT INTO hon.principals(principal_type,user_id,display_name) VALUES('HUMAN_USER',v_user,'School owner') RETURNING id INTO actor;
  ELSE
    SELECT id INTO actor FROM hon.principals WHERE user_id=v_user AND is_active AND principal_type='HUMAN_USER';
    IF actor IS NULL OR (SELECT count(*) FROM hon.principals WHERE user_id=v_user AND is_active)<>1
      OR NOT EXISTS(SELECT 1 FROM hon.users WHERE id=v_user AND lower(email::text)=p_verified_email) THEN
      RAISE EXCEPTION 'ACCOUNT_REVIEW_REQUIRED' USING ERRCODE='23514'; END IF;
  END IF;
  IF EXISTS(SELECT 1 FROM hon.hq_operator_grants WHERE principal_id=actor) -- 0223: any HQ row, timed or not (staff_member_eligible rule)
    OR EXISTS(SELECT 1 FROM hon.family_access_grants WHERE principal_id=actor AND effective_from<=clock_timestamp() AND (effective_until IS NULL OR effective_until>clock_timestamp()))
    OR EXISTS(SELECT 1 FROM hon.principal_role_grants WHERE principal_id=actor AND effective_from<=clock_timestamp() AND (effective_until IS NULL OR effective_until>clock_timestamp())
      AND (organization_id<>i.organization_id OR school_id=i.school_id)) THEN
    RAISE EXCEPTION 'ACCOUNT_REVIEW_REQUIRED' USING ERRCODE='23514'; END IF;
  SELECT id INTO v_role FROM hon.roles WHERE organization_id=i.organization_id AND code='OWNER' AND is_system_role;
  IF v_role IS NULL THEN RAISE EXCEPTION 'ACCOUNT_INVITATION_UNAVAILABLE' USING ERRCODE='42501'; END IF;
  at:=clock_timestamp();
  IF i.expires_at<=at THEN RAISE EXCEPTION 'ACCOUNT_INVITATION_UNAVAILABLE' USING ERRCODE='42501'; END IF;
  had_owner:=EXISTS(SELECT 1 FROM hon.school_owner_grant_rows(i.school_id,at) w WHERE w.o_live AND NOT w.o_hq);
  INSERT INTO hon.principal_role_grants(organization_id,school_id,principal_id,role_id,granted_by_principal_id,effective_from)
    VALUES(i.organization_id,i.school_id,actor,v_role,i.created_by,at) RETURNING id INTO v_grant;
  UPDATE hon.school_owner_invitations SET status='ACCEPTED',accepted_subject=p_subject,owner_grant_id=v_grant,accepted_at=at WHERE id=i.id RETURNING * INTO i;
  -- H-5: the owners already there are told an owner was added.
  IF had_owner THEN
    INSERT INTO hon.school_ownership_notices(organization_id,school_id,kind,invitation_id,invited_email,owner_grant_id,occurred_at)
      VALUES(i.organization_id,i.school_id,'OWNER_ADDED',i.id,i.email,v_grant,at);
  END IF;
  -- H-4: the first owner (or the first after the primary owner's grant ended) becomes primary.
  IF hon.school_live_primary_grant(i.school_id,at) IS NULL THEN
    PERFORM hon.school_set_primary_owner(i.organization_id,i.school_id,v_grant,'FIRST_OWNER',actor,at);
  END IF;
  -- 0745: a group invitation also makes the owner of every other active location in the organization
  -- (skipping one they already own), and keeps a membership so locations added later include them.
  IF i.scope='GROUP' THEN
    INSERT INTO hon.organization_group_owners(organization_id,principal_id,invitation_id,started_at)
      VALUES(i.organization_id,actor,i.id,at) RETURNING id INTO v_member;
    INSERT INTO hon.organization_group_owner_grants(group_owner_id,organization_id,school_id,grant_id) VALUES(v_member,i.organization_id,i.school_id,v_grant);
    FOR v_loc IN SELECT x.id FROM hon.schools x WHERE x.organization_id=i.organization_id AND x.status='ACTIVE' AND x.id<>i.school_id
        AND NOT EXISTS(SELECT 1 FROM hon.principal_role_grants g WHERE g.principal_id=actor AND g.school_id=x.id
          AND g.effective_from<=at AND (g.effective_until IS NULL OR g.effective_until>at)) ORDER BY x.created_at,x.id LOOP
      had_owner:=EXISTS(SELECT 1 FROM hon.school_owner_grant_rows(v_loc.id,at) w WHERE w.o_live AND NOT w.o_hq);
      INSERT INTO hon.principal_role_grants(organization_id,school_id,principal_id,role_id,granted_by_principal_id,effective_from)
        VALUES(i.organization_id,v_loc.id,actor,v_role,i.created_by,at) RETURNING id INTO s_grant;
      INSERT INTO hon.organization_group_owner_grants(group_owner_id,organization_id,school_id,grant_id) VALUES(v_member,i.organization_id,v_loc.id,s_grant);
      IF had_owner THEN
        INSERT INTO hon.school_ownership_notices(organization_id,school_id,kind,invitation_id,invited_email,owner_grant_id,occurred_at)
          VALUES(i.organization_id,v_loc.id,'OWNER_ADDED',i.id,i.email,s_grant,at);
      END IF;
      IF hon.school_live_primary_grant(v_loc.id,at) IS NULL THEN
        PERFORM hon.school_set_primary_owner(i.organization_id,v_loc.id,s_grant,'FIRST_OWNER',actor,at);
      END IF;
    END LOOP;
  END IF;
  result:=hon.school_account_record(p_subject,p_key,fp,i.id,'ACCEPT',hon.school_account_result(i));
  IF i.expires_at<=clock_timestamp() THEN RAISE EXCEPTION 'ACCOUNT_INVITATION_UNAVAILABLE' USING ERRCODE='42501'; END IF;
  PERFORM hon.require_saas_hq_actor(issuer_subject,true);
  RETURN result;
END $$;

CREATE OR REPLACE FUNCTION hon.add_school_location_from_hq_human(p_subject text, p_expected_principal uuid, p_org uuid, p_input jsonb,
  p_key text, p_request uuid, p_correlation uuid) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE actor uuid; req uuid; fp text; prior hon.hq_onboarding_requests%ROWTYPE; v_name text; v_slug text; v_tz text;
  v_school uuid; v_response jsonb; n integer; m record; v_role uuid; g_id uuid; at timestamptz;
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
  -- 0745: every live group owner of the organization owns the new location too (first one becomes primary).
  SELECT r.id INTO v_role FROM hon.roles r WHERE r.organization_id=p_org AND r.code='OWNER' AND r.is_system_role;
  at:=clock_timestamp();
  FOR m IN SELECT go.id,go.principal_id FROM hon.organization_group_owners go JOIN hon.principals p ON p.id=go.principal_id
      WHERE go.organization_id=p_org AND go.ended_at IS NULL AND p.is_active ORDER BY go.started_at,go.id FOR UPDATE OF go LOOP
    INSERT INTO hon.principal_role_grants(organization_id,school_id,principal_id,role_id,granted_by_principal_id,effective_from)
      VALUES(p_org,v_school,m.principal_id,v_role,actor,at) RETURNING id INTO g_id;
    INSERT INTO hon.organization_group_owner_grants(group_owner_id,organization_id,school_id,grant_id) VALUES(m.id,p_org,v_school,g_id);
    IF hon.school_live_primary_grant(v_school,at) IS NULL THEN
      PERFORM hon.school_set_primary_owner(p_org,v_school,g_id,'FIRST_OWNER',m.principal_id,at);
    END IF;
  END LOOP;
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

-- Deny-first: the new tables and guard reach no API role; the three replaced entry points keep their grants.
DO $$ DECLARE t text; r text; c text; BEGIN
  FOREACH t IN ARRAY ARRAY['organization_group_owners','organization_group_owner_grants'] LOOP
    EXECUTE format('ALTER TABLE hon.%I ENABLE ROW LEVEL SECURITY',t); EXECUTE format('ALTER TABLE hon.%I FORCE ROW LEVEL SECURITY',t);
    EXECUTE format('REVOKE ALL ON hon.%I FROM PUBLIC',t);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role') LOOP EXECUTE format('REVOKE ALL ON hon.%I FROM %I',t,r); END LOOP;
    FOR c IN SELECT attname FROM pg_attribute WHERE attrelid=('hon.'||t)::regclass AND attnum>0 AND NOT attisdropped LOOP
      EXECUTE format('REVOKE ALL (%I) ON hon.%I FROM PUBLIC',c,t);
      FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role') LOOP EXECUTE format('REVOKE ALL (%I) ON hon.%I FROM %I',c,t,r); END LOOP;
    END LOOP;
  END LOOP;
  REVOKE ALL ON FUNCTION hon.guard_organization_group_owner() FROM PUBLIC;
  FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role') LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION hon.guard_organization_group_owner() FROM %I',r); END LOOP;
END $$;

COMMIT;
