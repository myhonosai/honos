BEGIN;

-- 0774 Organization CRM: a group without paid access in effect is refused everywhere (independent review of 0772, 2026-12-09).
-- The shared group-owner check (0746) proved a live group owner but never the organization's paid access, so the owner of a
-- suspended group could still read and change every Organization CRM area while each School CRM was locked. This replaces
-- hon.require_organization_crm_actor with the same body plus one rule: the organization's entitlement must be in effect
-- (hon.saas_entitlement_json inEffect, which an HQ access exception also sets). Every group-owner entry point (0746-0755,
-- 0772, 0773) calls it, so all of them are refused with ORGANIZATION_CRM_FORBIDDEN (42501). Nothing else changes; no data is
-- read or written here.
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname=current_user AND (rolsuper OR rolbypassrls)
    AND rolname NOT IN ('hon_runtime','anon','authenticated','service_role')) THEN RAISE EXCEPTION 'Trusted migration owner required'; END IF;
  IF to_regprocedure('hon.require_organization_crm_actor(text)') IS NULL OR to_regprocedure('hon.saas_entitlement_json(uuid)') IS NULL
    THEN RAISE EXCEPTION 'Apply migrations 0746 and 0170 first'; END IF;
END $$;

-- Organization CRM: the human above who is also a live group owner (0745) of the session organization, whose paid access is in effect.
CREATE OR REPLACE FUNCTION hon.require_organization_crm_actor(p_subject text) RETURNS uuid
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE actor uuid:=hon.organization_crm_human(p_subject);
BEGIN
  IF NOT EXISTS(SELECT 1 FROM hon.organization_group_owners g WHERE g.organization_id=hon.current_organization_id()
      AND g.principal_id=actor AND g.ended_at IS NULL) THEN
    RAISE EXCEPTION 'ORGANIZATION_CRM_FORBIDDEN' USING ERRCODE='42501'; END IF;
  IF NOT coalesce((hon.saas_entitlement_json(hon.current_organization_id())->>'inEffect')::boolean,false) THEN
    RAISE EXCEPTION 'ORGANIZATION_CRM_FORBIDDEN' USING ERRCODE='42501'; END IF;
  RETURN actor;
END $$;

REVOKE ALL ON FUNCTION hon.require_organization_crm_actor(text) FROM PUBLIC;

COMMIT;
