BEGIN;

-- 0785 Organization CRM as its own layer (spec ORG_LAYER_0785_SPEC.md). Owner (David, 2026-12-10): "Organization should like
-- hq to school. Full separate layer." Organization CRM calls no longer carry a location from the browser: the API asks the
-- database for the group owner's scope in one organization, and the database answers with the oldest active location where
-- that person's own grants already allow the call (the same per-location rule as hon.resolve_authorized_scope). A second
-- read lists the organizations a person runs as a live group owner (0745), for the sign-in landing and the location picker.
-- Both run before any tenant context, like hon.resolve_authorized_scope. Nothing is written. Every Organization CRM function
-- still calls hon.require_organization_crm_actor (0774), which also refuses a group whose paid access is not in effect.
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname=current_user AND (rolsuper OR rolbypassrls)
    AND rolname NOT IN ('hon_runtime','anon','authenticated','service_role')) THEN RAISE EXCEPTION 'Trusted migration owner required'; END IF;
  IF to_regprocedure('hon.resolve_authorized_scope(text,uuid,text)') IS NULL OR to_regclass('hon.organization_group_owners') IS NULL
    THEN RAISE EXCEPTION 'Apply migrations 0059 and 0745 first'; END IF;
END $$;

-- The group owner's scope in one organization: the oldest active location (created_at, then id) where the person's own live
-- grants carry the permission. No row unless the person is a live group owner of that active organization.
CREATE FUNCTION hon.resolve_organization_crm_scope(p_external_subject text, p_organization_id uuid, p_permission_code text)
RETURNS TABLE(principal_id uuid, organization_id uuid, school_id uuid)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
  SELECT r.principal_id, r.organization_id, r.school_id
  FROM hon.organizations o
  JOIN hon.schools s ON s.organization_id=o.id AND s.status='ACTIVE'
  CROSS JOIN LATERAL hon.resolve_authorized_scope(p_external_subject, s.id, p_permission_code) r
  WHERE o.id=p_organization_id AND o.status='ACTIVE'
    AND p_external_subject IS NOT NULL AND length(p_external_subject) BETWEEN 1 AND 200
    AND EXISTS(SELECT 1 FROM hon.organization_group_owners g
      WHERE g.organization_id=o.id AND g.principal_id=r.principal_id AND g.ended_at IS NULL)
  ORDER BY s.created_at, s.id
  LIMIT 1
$$;

-- The organizations this person runs as a live group owner, each with its active locations. Empty for anyone else.
CREATE FUNCTION hon.read_my_organizations(p_external_subject text) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
  WITH me AS (
    SELECT p.id FROM hon.users u JOIN hon.principals p ON p.user_id=u.id
    WHERE p_external_subject IS NOT NULL AND length(p_external_subject) BETWEEN 1 AND 200
      AND u.external_subject=p_external_subject AND p.principal_type='HUMAN_USER' AND p.is_active
      AND (SELECT count(*) FROM hon.principals x WHERE x.user_id=u.id AND x.principal_type='HUMAN_USER' AND x.is_active)=1
      AND NOT EXISTS(SELECT 1 FROM hon.hq_operator_grants h WHERE h.principal_id=p.id))
  SELECT jsonb_build_object('organizations',coalesce((
    SELECT jsonb_agg(jsonb_build_object('organizationId',o.id,'name',o.display_name,
      'locations',coalesce((SELECT jsonb_agg(jsonb_build_object('schoolId',s.id,'name',s.name) ORDER BY s.name, s.id)
        FROM hon.schools s WHERE s.organization_id=o.id AND s.status='ACTIVE'),'[]'::jsonb)) ORDER BY o.display_name, o.id)
    FROM hon.organizations o
    WHERE o.status='ACTIVE' AND EXISTS(SELECT 1 FROM hon.organization_group_owners g JOIN me ON me.id=g.principal_id
      WHERE g.organization_id=o.id AND g.ended_at IS NULL)),'[]'::jsonb))
$$;

REVOKE ALL ON FUNCTION hon.resolve_organization_crm_scope(text,uuid,text) FROM PUBLIC;
REVOKE ALL ON FUNCTION hon.read_my_organizations(text) FROM PUBLIC;

COMMIT;
