BEGIN;

-- Contact custom fields (0793, allocated by the coordinator 2026-12-15). Owner (David, 2026-12-15) approved the Manus CRM gap
-- list item 14: "Custom fields on contacts, shown on the card, usable in filters and as merge tags." This is the first part:
-- the school's own fields and each contact's values. Merge tags and list filters build on it.
-- Spec: docs/architecture/SCHOOL_CONTACT_CUSTOM_FIELDS.md.
-- Rules:
--   F1  hon.school_contact_fields: up to 30 active fields per school. key ^[a-z][a-z0-9_]{0,29}$ (unique per school, never
--       changes, so later merge tags stay stable), label 1-60 characters on one line (unique per school among active fields,
--       case ignored), kind TEXT, NUMBER, DATE, CHOICE or YES_NO, choices 1-30 distinct one-line labels of 1-40 characters
--       for CHOICE only, position 1-30. A field is retired (archived), never deleted; its values stay.
--   F2  hon.school_contact_field_values: one value per contact and field, 1-200 characters, checked against the kind
--       (NUMBER: a decimal, DATE: YYYY-MM-DD, CHOICE: one of the choices, YES_NO: YES or NO, TEXT: one line).
--   F3  Reads (people.read, the 0521 contacts actor): hon.read_school_contact_fields(subject) and
--       hon.read_school_contact_field_values(subject, {personId}) (active fields only, with the person's version).
--   F4  Writes need live people.update too, are idempotent per actor and key (0523 rules), and write audit + v1 outbox:
--       hon.save_school_contact_field (create, or change label/choices/position/archive at the shown version; a choice still
--       used by a value cannot be removed) and hon.set_school_contact_field_values (set or clear up to 30 values of one
--       contact at the contact's shown version; the contact's version goes up).
--   F5  Both tables private (forced RLS, no runtime privilege); the runtime gains EXECUTE on the four entry points only.
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname=current_user AND (rolsuper OR rolbypassrls)
    AND rolname NOT IN ('hon_runtime','anon','authenticated','service_role')) THEN RAISE EXCEPTION 'Trusted migration owner required'; END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname='hon_runtime' AND (rolsuper OR rolbypassrls OR rolcreaterole OR rolcreatedb OR rolinherit OR rolreplication)) THEN
    RAISE EXCEPTION 'Contact custom fields require a restricted runtime'; END IF;
  IF to_regprocedure('hon.require_school_contacts_actor(text)') IS NULL OR to_regprocedure('hon.school_contact_admin_begin(uuid,text,text)') IS NULL
    OR to_regprocedure('hon.membership_command_args_ok(text,text,uuid,uuid)') IS NULL THEN
    RAISE EXCEPTION '0793 requires 0521 and 0523'; END IF;
END $$;

-- F1
CREATE TABLE hon.school_contact_fields (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL,
  school_id uuid NOT NULL,
  field_key text NOT NULL CHECK (field_key ~ '^[a-z][a-z0-9_]{0,29}$'),
  label text NOT NULL CHECK (char_length(label) BETWEEN 1 AND 60 AND label=btrim(label) AND label !~ '[\x00-\x1F\x7F{}]'),
  kind text NOT NULL CHECK (kind IN ('TEXT','NUMBER','DATE','CHOICE','YES_NO')),
  choices jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(choices)='array' AND jsonb_array_length(choices)<=30),
  position integer NOT NULL CHECK (position BETWEEN 1 AND 30),
  archived_at timestamptz,
  version integer NOT NULL DEFAULT 1 CHECK (version>=1),
  created_by_principal_id uuid NOT NULL REFERENCES hon.principals(id),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE (id, organization_id, school_id),
  UNIQUE (organization_id, school_id, field_key),
  CHECK ((kind='CHOICE')=(jsonb_array_length(choices)>0)),
  FOREIGN KEY (school_id, organization_id) REFERENCES hon.schools(id, organization_id) ON DELETE RESTRICT
);
CREATE UNIQUE INDEX school_contact_fields_label_idx ON hon.school_contact_fields (organization_id, school_id, lower(label)) WHERE archived_at IS NULL;

-- F2
CREATE TABLE hon.school_contact_field_values (
  organization_id uuid NOT NULL,
  school_id uuid NOT NULL,
  person_id uuid NOT NULL,
  field_id uuid NOT NULL,
  value text NOT NULL CHECK (char_length(value) BETWEEN 1 AND 200 AND value=btrim(value) AND value !~ '[\x00-\x1F\x7F{}]'),
  updated_by_principal_id uuid NOT NULL REFERENCES hon.principals(id),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (person_id, field_id),
  FOREIGN KEY (person_id, organization_id, school_id) REFERENCES hon.people(id, organization_id, school_id) ON DELETE RESTRICT,
  FOREIGN KEY (field_id, organization_id, school_id) REFERENCES hon.school_contact_fields(id, organization_id, school_id) ON DELETE RESTRICT
);
CREATE INDEX school_contact_field_values_field_idx ON hon.school_contact_field_values (organization_id, school_id, field_id, value);
ALTER TABLE hon.school_contact_fields ENABLE ROW LEVEL SECURITY;
ALTER TABLE hon.school_contact_fields FORCE ROW LEVEL SECURITY;
ALTER TABLE hon.school_contact_field_values ENABLE ROW LEVEL SECURITY;
ALTER TABLE hon.school_contact_field_values FORCE ROW LEVEL SECURITY;

-- A label or choice: trimmed, one line, no braces.
CREATE FUNCTION hon.school_contact_field_line_ok(v jsonb, p_max integer) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog AS $$
  SELECT coalesce(jsonb_typeof(v)='string' AND char_length(v#>>'{}') BETWEEN 1 AND p_max AND (v#>>'{}')=btrim(v#>>'{}')
    AND (v#>>'{}') !~ '[\x00-\x1F\x7F{}]',false)
$$;

-- F2: a value that fits the field. A DATE must be a real day (2026-02-30 is refused, not an error).
CREATE FUNCTION hon.school_contact_field_value_ok(f hon.school_contact_fields, v text) RETURNS boolean
LANGUAGE plpgsql STABLE SET search_path=pg_catalog,hon AS $$
BEGIN
  IF v IS NULL OR NOT hon.school_contact_field_line_ok(to_jsonb(v),200) THEN RETURN false; END IF;
  CASE f.kind
    WHEN 'NUMBER' THEN RETURN v ~ '^-?[0-9]{1,12}(\.[0-9]{1,4})?$';
    WHEN 'DATE' THEN
      IF v !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' THEN RETURN false; END IF;
      BEGIN
        RETURN to_char(make_date(substr(v,1,4)::integer,substr(v,6,2)::integer,substr(v,9,2)::integer),'YYYY-MM-DD')=v;
      EXCEPTION WHEN datetime_field_overflow OR invalid_datetime_format OR numeric_value_out_of_range THEN RETURN false;
      END;
    WHEN 'CHOICE' THEN RETURN f.choices ? v;
    WHEN 'YES_NO' THEN RETURN v IN ('YES','NO');
    ELSE RETURN true;
  END CASE;
END $$;

-- F4: people.update on top of the 0521 contacts actor (people.read).
CREATE FUNCTION hon.require_school_contact_fields_writer(subject text) RETURNS uuid
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE org uuid:=hon.current_organization_id(); school uuid:=hon.current_school_id(); actor uuid;
BEGIN
  actor:=hon.require_school_contacts_actor(subject);
  IF NOT EXISTS(SELECT 1 FROM hon.principal_role_grants g JOIN hon.roles r ON r.id=g.role_id AND r.organization_id=g.organization_id
      JOIN hon.role_permissions rp ON rp.role_id=r.id AND rp.organization_id=r.organization_id JOIN hon.permissions x ON x.code=rp.permission_code
      WHERE g.principal_id=actor AND g.organization_id=org AND g.school_id=school AND g.revoked_at IS NULL
        AND g.effective_from<=clock_timestamp() AND (g.effective_until IS NULL OR g.effective_until>clock_timestamp())
        AND (r.management_school_id IS NULL OR r.management_school_id=school)
        AND r.code !~* '^(PARENT|GUARDIAN|STUDENT|FAMILY|HQ|HON_|PLATFORM|SYSTEM)'
        AND x.code='people.update' AND x.is_staff_assignable) THEN
    RAISE EXCEPTION 'SCHOOL_CONTACTS_FORBIDDEN' USING ERRCODE='42501'; END IF;
  RETURN actor;
END $$;

CREATE FUNCTION hon.school_contact_field_json(f hon.school_contact_fields) RETURNS jsonb
LANGUAGE sql STABLE SET search_path=pg_catalog,hon AS $$
  SELECT jsonb_build_object('fieldId',f.id,'key',f.field_key,'label',f.label,'kind',f.kind,'choices',f.choices,'position',f.position,
    'archived',f.archived_at IS NOT NULL,'version',f.version)
$$;

-- F3
CREATE FUNCTION hon.read_school_contact_fields(p_subject text) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE org uuid:=hon.current_organization_id(); school uuid:=hon.current_school_id(); actor uuid; items jsonb;
BEGIN
  actor:=hon.require_school_contacts_actor(p_subject);
  SELECT coalesce(jsonb_agg(hon.school_contact_field_json(f) ORDER BY f.archived_at IS NOT NULL, f.position, f.created_at, f.id),'[]'::jsonb) INTO items
  FROM (SELECT * FROM hon.school_contact_fields x WHERE x.organization_id=org AND x.school_id=school ORDER BY x.archived_at IS NOT NULL, x.position LIMIT 100) f;
  IF hon.require_school_contacts_actor(p_subject) IS DISTINCT FROM actor THEN RAISE EXCEPTION 'SCHOOL_CONTACTS_FORBIDDEN' USING ERRCODE='42501'; END IF;
  RETURN jsonb_build_object('fields',items,'canEdit',hon.school_contact_fields_can_write(p_subject));
END $$;

-- Whether the caller may also write (for the screens; the writes check again).
CREATE FUNCTION hon.school_contact_fields_can_write(p_subject text) RETURNS boolean
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
BEGIN
  PERFORM hon.require_school_contact_fields_writer(p_subject);
  RETURN true;
EXCEPTION WHEN insufficient_privilege THEN RETURN false;
END $$;

CREATE FUNCTION hon.read_school_contact_field_values(p_subject text, p_input jsonb) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE org uuid:=hon.current_organization_id(); school uuid:=hon.current_school_id(); actor uuid; pid uuid; p hon.people; items jsonb;
BEGIN
  IF jsonb_typeof(p_input) IS DISTINCT FROM 'object' OR (SELECT array_agg(k ORDER BY k) FROM jsonb_object_keys(p_input) k) IS DISTINCT FROM ARRAY['personId']
    OR jsonb_typeof(p_input->'personId') IS DISTINCT FROM 'string' OR p_input->>'personId' !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
    RAISE EXCEPTION 'VALIDATION_FAILED' USING ERRCODE='22023'; END IF;
  actor:=hon.require_school_contacts_actor(p_subject);
  pid:=(p_input->>'personId')::uuid;
  SELECT * INTO p FROM hon.people x WHERE x.id=pid AND x.organization_id=org AND x.school_id=school;
  IF NOT FOUND THEN RAISE EXCEPTION 'SCHOOL_CONTACT_NOT_FOUND' USING ERRCODE='P0002'; END IF;
  SELECT coalesce(jsonb_agg(jsonb_build_object('fieldId',f.id,'key',f.field_key,'value',v.value) ORDER BY f.position, f.created_at, f.id),'[]'::jsonb) INTO items
  FROM hon.school_contact_fields f JOIN hon.school_contact_field_values v ON v.field_id=f.id AND v.person_id=pid
  WHERE f.organization_id=org AND f.school_id=school AND f.archived_at IS NULL;
  IF hon.require_school_contacts_actor(p_subject) IS DISTINCT FROM actor THEN RAISE EXCEPTION 'SCHOOL_CONTACTS_FORBIDDEN' USING ERRCODE='42501'; END IF;
  RETURN jsonb_build_object('personId',pid,'version',p.version,'values',items);
END $$;

-- F4: create or change one field.
CREATE FUNCTION hon.save_school_contact_field(p_subject text, p_input jsonb, key text, request uuid, correlation uuid) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE org uuid:=hon.current_organization_id(); school uuid:=hon.current_school_id(); actor uuid; prior jsonb; f hon.school_contact_fields;
  before jsonb; fid uuid; ver integer; creating boolean; choices jsonb; result jsonb; active integer;
BEGIN
  IF jsonb_typeof(p_input) IS DISTINCT FROM 'object'
    OR (SELECT array_agg(k ORDER BY k) FROM jsonb_object_keys(p_input) k) IS DISTINCT FROM ARRAY['archived','choices','expectedVersion','fieldId','key','kind','label','position']
    OR NOT hon.membership_command_args_ok(p_subject,key,request,correlation) OR key ~ '[[:cntrl:]]'
    OR NOT (p_input->'fieldId'='null'::jsonb OR (jsonb_typeof(p_input->'fieldId')='string' AND p_input->>'fieldId' ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'))
    OR jsonb_typeof(p_input->'expectedVersion') IS DISTINCT FROM 'number' OR p_input->>'expectedVersion' !~ '^(0|[1-9][0-9]{0,8})$'
    OR ((p_input->'fieldId'='null'::jsonb)<>(p_input->>'expectedVersion'='0'))
    OR jsonb_typeof(p_input->'key') IS DISTINCT FROM 'string' OR p_input->>'key' !~ '^[a-z][a-z0-9_]{0,29}$'
    OR NOT hon.school_contact_field_line_ok(p_input->'label',60)
    OR jsonb_typeof(p_input->'kind') IS DISTINCT FROM 'string' OR p_input->>'kind' NOT IN ('TEXT','NUMBER','DATE','CHOICE','YES_NO')
    OR jsonb_typeof(p_input->'choices') IS DISTINCT FROM 'array' OR jsonb_array_length(p_input->'choices')>30
    OR ((p_input->>'kind')='CHOICE')<>(jsonb_array_length(p_input->'choices')>0)
    OR EXISTS(SELECT 1 FROM jsonb_array_elements(p_input->'choices') c WHERE NOT hon.school_contact_field_line_ok(c,40))
    OR (SELECT count(DISTINCT lower(c#>>'{}')) FROM jsonb_array_elements(p_input->'choices') c)<>jsonb_array_length(p_input->'choices')
    OR jsonb_typeof(p_input->'position') IS DISTINCT FROM 'number' OR p_input->>'position' !~ '^([1-9]|[12][0-9]|30)$'
    OR jsonb_typeof(p_input->'archived') IS DISTINCT FROM 'boolean' THEN
    RAISE EXCEPTION 'VALIDATION_FAILED' USING ERRCODE='22023'; END IF;
  creating:=p_input->'fieldId'='null'::jsonb; ver:=(p_input->>'expectedVersion')::integer; choices:=p_input->'choices';
  actor:=hon.require_school_contact_fields_writer(p_subject);
  prior:=hon.school_contact_admin_begin(actor,key,encode(sha256(convert_to('school_contact.field.save:'||p_input::text,'UTF8')),'hex'));
  IF prior IS NOT NULL THEN
    IF hon.require_school_contact_fields_writer(p_subject) IS DISTINCT FROM actor THEN RAISE EXCEPTION 'SCHOOL_CONTACTS_FORBIDDEN' USING ERRCODE='42501'; END IF;
    RETURN jsonb_build_object('receipt',prior,'replayed',true);
  END IF;
  -- One writer at a time per school, so the 30-field limit and label uniqueness hold.
  PERFORM pg_advisory_xact_lock(hashtextextended('school_contact_fields:'||school::text,0));
  IF creating THEN
    IF (p_input->>'archived')::boolean THEN RAISE EXCEPTION 'VALIDATION_FAILED' USING ERRCODE='22023'; END IF;
    IF EXISTS(SELECT 1 FROM hon.school_contact_fields x WHERE x.organization_id=org AND x.school_id=school AND x.field_key=p_input->>'key') THEN
      RAISE EXCEPTION 'CONTACT_FIELD_KEY_TAKEN' USING ERRCODE='23505'; END IF;
    INSERT INTO hon.school_contact_fields(organization_id,school_id,field_key,label,kind,choices,position,created_by_principal_id)
      VALUES(org,school,p_input->>'key',p_input->>'label',p_input->>'kind',choices,(p_input->>'position')::integer,actor) RETURNING * INTO f;
    before:=NULL;
  ELSE
    fid:=(p_input->>'fieldId')::uuid;
    SELECT * INTO f FROM hon.school_contact_fields x WHERE x.id=fid AND x.organization_id=org AND x.school_id=school FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'CONTACT_FIELD_NOT_FOUND' USING ERRCODE='P0002'; END IF;
    IF f.version<>ver THEN RAISE EXCEPTION 'CONTACT_FIELD_VERSION_CONFLICT' USING ERRCODE='40001'; END IF;
    -- The key and kind never change (merge tags and saved values depend on them).
    IF f.field_key<>p_input->>'key' OR f.kind<>p_input->>'kind' THEN RAISE EXCEPTION 'VALIDATION_FAILED' USING ERRCODE='22023'; END IF;
    IF EXISTS(SELECT 1 FROM hon.school_contact_field_values v WHERE v.field_id=f.id AND NOT (choices ? v.value) AND f.kind='CHOICE') THEN
      RAISE EXCEPTION 'CONTACT_FIELD_CHOICE_IN_USE' USING ERRCODE='55000'; END IF;
    before:=hon.school_contact_field_json(f);
    UPDATE hon.school_contact_fields SET label=p_input->>'label',choices=p_input->'choices',position=(p_input->>'position')::integer,
      archived_at=CASE WHEN (p_input->>'archived')::boolean THEN coalesce(archived_at,clock_timestamp()) ELSE NULL END,
      version=version+1,updated_at=clock_timestamp() WHERE id=f.id RETURNING * INTO f;
  END IF;
  SELECT count(*) INTO active FROM hon.school_contact_fields x WHERE x.organization_id=org AND x.school_id=school AND x.archived_at IS NULL;
  IF active>30 THEN RAISE EXCEPTION 'CONTACT_FIELDS_FULL' USING ERRCODE='55000'; END IF;
  result:=hon.school_contact_field_json(f);
  INSERT INTO hon.audit_events(organization_id,school_id,actor_principal_id,source,action_code,entity_type,entity_id,prior_state,next_state,result,request_id,correlation_id)
    VALUES(org,school,actor,'HUMAN_UI','people.contact_field.save','CONTACT_FIELD',f.id,before,result,'SUCCEEDED',request,correlation);
  INSERT INTO hon.outbox_events(organization_id,school_id,event_type,schema_version,aggregate_type,aggregate_id,aggregate_version,correlation_id,causation_id,payload)
    VALUES(org,school,'people.contact_field.saved',1,'CONTACT_FIELD',f.id,f.version,correlation,request,jsonb_build_object('fieldId',f.id,'version',f.version,'archived',f.archived_at IS NOT NULL));
  UPDATE hon.idempotency_records SET status='COMPLETED',response_status=200,response_body=result
    WHERE organization_id=org AND school_id=school AND principal_id=actor AND idempotency_key=key;
  IF hon.require_school_contact_fields_writer(p_subject) IS DISTINCT FROM actor THEN RAISE EXCEPTION 'SCHOOL_CONTACTS_FORBIDDEN' USING ERRCODE='42501'; END IF;
  RETURN jsonb_build_object('receipt',result,'replayed',false);
END $$;

-- F4: set or clear values of one contact. values: an object of field key -> text, or null to clear.
CREATE FUNCTION hon.set_school_contact_field_values(p_subject text, p_input jsonb, key text, request uuid, correlation uuid) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE org uuid:=hon.current_organization_id(); school uuid:=hon.current_school_id(); actor uuid; prior jsonb; pid uuid; ver integer;
  p hon.people; f hon.school_contact_fields; e record; result jsonb; changed jsonb:='[]'::jsonb;
BEGIN
  IF jsonb_typeof(p_input) IS DISTINCT FROM 'object' OR (SELECT array_agg(k ORDER BY k) FROM jsonb_object_keys(p_input) k) IS DISTINCT FROM ARRAY['personId','values','version']
    OR jsonb_typeof(p_input->'personId') IS DISTINCT FROM 'string' OR p_input->>'personId' !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
    OR jsonb_typeof(p_input->'version') IS DISTINCT FROM 'number' OR p_input->>'version' !~ '^[1-9][0-9]{0,8}$'
    OR jsonb_typeof(p_input->'values') IS DISTINCT FROM 'object' OR (SELECT count(*) FROM jsonb_object_keys(p_input->'values')) NOT BETWEEN 1 AND 30
    OR EXISTS(SELECT 1 FROM jsonb_each(p_input->'values') x WHERE x.key !~ '^[a-z][a-z0-9_]{0,29}$' OR jsonb_typeof(x.value) NOT IN ('string','null'))
    OR NOT hon.membership_command_args_ok(p_subject,key,request,correlation) OR key ~ '[[:cntrl:]]' THEN
    RAISE EXCEPTION 'VALIDATION_FAILED' USING ERRCODE='22023'; END IF;
  pid:=(p_input->>'personId')::uuid; ver:=(p_input->>'version')::integer;
  actor:=hon.require_school_contact_fields_writer(p_subject);
  prior:=hon.school_contact_admin_begin(actor,key,encode(sha256(convert_to('school_contact.field.values:'||p_input::text,'UTF8')),'hex'));
  IF prior IS NOT NULL THEN
    IF hon.require_school_contact_fields_writer(p_subject) IS DISTINCT FROM actor THEN RAISE EXCEPTION 'SCHOOL_CONTACTS_FORBIDDEN' USING ERRCODE='42501'; END IF;
    RETURN jsonb_build_object('receipt',prior,'replayed',true);
  END IF;
  SELECT * INTO p FROM hon.people x WHERE x.id=pid AND x.organization_id=org AND x.school_id=school FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'SCHOOL_CONTACT_NOT_FOUND' USING ERRCODE='P0002'; END IF;
  IF p.version<>ver THEN RAISE EXCEPTION 'SCHOOL_CONTACT_VERSION_CONFLICT' USING ERRCODE='40001'; END IF;
  FOR e IN SELECT x.key, x.value FROM jsonb_each(p_input->'values') x ORDER BY x.key LOOP
    SELECT * INTO f FROM hon.school_contact_fields x WHERE x.organization_id=org AND x.school_id=school AND x.field_key=e.key AND x.archived_at IS NULL;
    IF NOT FOUND THEN RAISE EXCEPTION 'CONTACT_FIELD_NOT_FOUND' USING ERRCODE='P0002'; END IF;
    IF e.value='null'::jsonb THEN
      DELETE FROM hon.school_contact_field_values v WHERE v.person_id=pid AND v.field_id=f.id;
    ELSE
      IF NOT hon.school_contact_field_value_ok(f, e.value#>>'{}') THEN RAISE EXCEPTION 'CONTACT_FIELD_VALUE_INVALID' USING ERRCODE='22023', HINT=f.field_key; END IF;
      INSERT INTO hon.school_contact_field_values(organization_id,school_id,person_id,field_id,value,updated_by_principal_id)
        VALUES(org,school,pid,f.id,e.value#>>'{}',actor)
        ON CONFLICT (person_id,field_id) DO UPDATE SET value=excluded.value,updated_by_principal_id=excluded.updated_by_principal_id,updated_at=clock_timestamp();
    END IF;
    changed:=changed||to_jsonb(f.field_key);
  END LOOP;
  UPDATE hon.people SET version=version+1,updated_at=clock_timestamp() WHERE id=pid RETURNING * INTO p;
  result:=jsonb_build_object('personId',pid,'version',p.version,'changed',changed);
  INSERT INTO hon.audit_events(organization_id,school_id,actor_principal_id,source,action_code,entity_type,entity_id,prior_state,next_state,result,request_id,correlation_id)
    VALUES(org,school,actor,'HUMAN_UI','people.contact_field.values','PERSON',pid,jsonb_build_object('version',ver),result,'SUCCEEDED',request,correlation);
  INSERT INTO hon.outbox_events(organization_id,school_id,event_type,schema_version,aggregate_type,aggregate_id,aggregate_version,correlation_id,causation_id,payload)
    VALUES(org,school,'people.contact_field.values_changed',1,'PERSON',pid,p.version,correlation,request,result);
  UPDATE hon.idempotency_records SET status='COMPLETED',response_status=200,response_body=result
    WHERE organization_id=org AND school_id=school AND principal_id=actor AND idempotency_key=key;
  IF hon.require_school_contact_fields_writer(p_subject) IS DISTINCT FROM actor THEN RAISE EXCEPTION 'SCHOOL_CONTACTS_FORBIDDEN' USING ERRCODE='42501'; END IF;
  RETURN jsonb_build_object('receipt',result,'replayed',false);
END $$;

-- F5
DO $$ DECLARE r text; f text; t text; BEGIN
  FOREACH t IN ARRAY ARRAY['school_contact_fields','school_contact_field_values'] LOOP
    EXECUTE format('REVOKE ALL ON TABLE hon.%I FROM PUBLIC',t);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker','hon_communication_worker','hon_automation_worker') LOOP
      EXECUTE format('REVOKE ALL ON TABLE hon.%I FROM %I',t,r); END LOOP;
  END LOOP;
  FOREACH f IN ARRAY ARRAY['hon.school_contact_field_line_ok(jsonb,integer)','hon.school_contact_field_value_ok(hon.school_contact_fields,text)',
    'hon.require_school_contact_fields_writer(text)','hon.school_contact_field_json(hon.school_contact_fields)','hon.school_contact_fields_can_write(text)',
    'hon.read_school_contact_fields(text)','hon.read_school_contact_field_values(text,jsonb)',
    'hon.save_school_contact_field(text,jsonb,text,uuid,uuid)','hon.set_school_contact_field_values(text,jsonb,text,uuid,uuid)'] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC',f);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker','hon_communication_worker','hon_automation_worker') LOOP
      EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I',f,r); END LOOP;
  END LOOP;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='hon_runtime') THEN
    GRANT EXECUTE ON FUNCTION hon.read_school_contact_fields(text), hon.read_school_contact_field_values(text,jsonb),
      hon.save_school_contact_field(text,jsonb,text,uuid,uuid), hon.set_school_contact_field_values(text,jsonb,text,uuid,uuid) TO hon_runtime;
  END IF;
END $$;
COMMIT;
