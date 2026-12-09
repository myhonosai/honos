BEGIN;

-- 0772 Organization CRM: students, families and leads across every location (spec ORG_CRM_0772_SPEC.md).
-- Owner (David, 2026-12-09): "we were supposed to have full CRM for organization". A live group owner (0745/0746) finds any
-- person or open lead at any active location of the organization from one search, without opening each School CRM.
-- One read-only entry point. Nothing is written, sent or audited (as the 0755 student search). Names, email, phone and
-- student/guardian/lead flags only: no payments, notes, birth dates or addresses. Other organizations and archived schools
-- are never searched.
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname=current_user AND (rolsuper OR rolbypassrls)
    AND rolname NOT IN ('hon_runtime','anon','authenticated','service_role')) THEN RAISE EXCEPTION 'Trusted migration owner required'; END IF;
END $$;

-- Input: exactly { text } (0..80 characters after trimming; empty lists the first people by name and the next open leads).
CREATE FUNCTION hon.read_organization_crm_people(p_subject text, p_input jsonb) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE org uuid; v_text text;
BEGIN
  PERFORM hon.require_organization_crm_actor(p_subject);
  org:=hon.current_organization_id();
  -- A group without paid access (or an access exception) in effect is refused, like its School CRM (review P2).
  IF NOT coalesce((hon.saas_entitlement_json(org)->>'inEffect')::boolean,false) THEN
    RAISE EXCEPTION 'ORGANIZATION_CRM_FORBIDDEN' USING ERRCODE='42501'; END IF;
  IF p_input IS NULL OR jsonb_typeof(p_input)<>'object' OR ARRAY(SELECT jsonb_object_keys(p_input) ORDER BY 1)<>ARRAY['text']
    OR jsonb_typeof(p_input->'text')<>'string' OR length(btrim(p_input->>'text'))>80 THEN
    RAISE EXCEPTION 'ORGANIZATION_CRM_PEOPLE_INVALID' USING ERRCODE='22023'; END IF;
  v_text:=lower(btrim(p_input->>'text'));
  RETURN jsonb_build_object(
    'people',coalesce((SELECT jsonb_agg(jsonb_build_object('personId',x.id,'schoolId',x.school_id,'schoolName',x.school_name,
        'givenName',x.given_name,'familyName',x.family_name,'email',x.email,'phoneE164',x.phone_e164,
        'student',x.student,'guardian',x.guardian,'lead',x.lead) ORDER BY x.family_name, x.given_name, x.school_name, x.id)
      FROM (SELECT p.id, p.school_id, s.name AS school_name, p.given_name, p.family_name, p.email::text AS email, p.phone_e164,
          EXISTS(SELECT 1 FROM hon.student_profiles sp WHERE sp.person_id=p.id AND sp.organization_id=org AND sp.school_id=p.school_id AND sp.status='ACTIVE') AS student,
          EXISTS(SELECT 1 FROM hon.family_members fm WHERE fm.person_id=p.id AND fm.organization_id=org AND fm.school_id=p.school_id AND fm.member_role='GUARDIAN') AS guardian,
          EXISTS(SELECT 1 FROM hon.crm_leads l WHERE l.primary_person_id=p.id AND l.organization_id=org AND l.school_id=p.school_id AND l.status='OPEN') AS lead
        FROM hon.people p JOIN hon.schools s ON s.id=p.school_id AND s.organization_id=org AND s.status='ACTIVE'
        WHERE p.organization_id=org
          AND (v_text='' OR strpos(lower(concat_ws(' ',p.given_name,p.family_name,p.email::text,p.phone_e164)),v_text)>0)
        ORDER BY p.family_name, p.given_name, s.name, p.id LIMIT 50) x),'[]'::jsonb),
    'leads',coalesce((SELECT jsonb_agg(jsonb_build_object('leadId',x.id,'schoolId',x.school_id,'schoolName',x.school_name,
        'givenName',x.given_name,'familyName',x.family_name,'email',x.email,'phoneE164',x.phone_e164,
        'nextFollowUpAt',to_char(x.next_follow_up_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
        'createdAt',to_char(x.created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'))
        ORDER BY x.next_follow_up_at NULLS LAST, x.created_at DESC, x.id)
      FROM (SELECT l.id, l.school_id, s.name AS school_name, p.given_name, p.family_name, p.email::text AS email, p.phone_e164, l.next_follow_up_at, l.created_at
        FROM hon.crm_leads l JOIN hon.schools s ON s.id=l.school_id AND s.organization_id=org AND s.status='ACTIVE'
          JOIN hon.people p ON p.id=l.primary_person_id AND p.organization_id=org AND p.school_id=l.school_id
        WHERE l.organization_id=org AND l.status='OPEN'
          AND (v_text='' OR strpos(lower(concat_ws(' ',p.given_name,p.family_name,p.email::text,p.phone_e164)),v_text)>0)
        ORDER BY l.next_follow_up_at NULLS LAST, l.created_at DESC, l.id LIMIT 50) x),'[]'::jsonb),
    'leadCounts',coalesce((SELECT jsonb_agg(jsonb_build_object('schoolId',s.id,'schoolName',s.name,
        'open',(SELECT count(*) FROM hon.crm_leads l WHERE l.organization_id=org AND l.school_id=s.id AND l.status='OPEN')) ORDER BY s.name, s.id)
      FROM hon.schools s WHERE s.organization_id=org AND s.status='ACTIVE'),'[]'::jsonb));
END $$;

REVOKE ALL ON FUNCTION hon.read_organization_crm_people(text,jsonb) FROM PUBLIC;
DO $$ BEGIN
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='hon_runtime') THEN
    GRANT EXECUTE ON FUNCTION hon.read_organization_crm_people(text,jsonb) TO hon_runtime;
  END IF;
END $$;

COMMIT;
