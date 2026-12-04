BEGIN;

-- Personal checkout links (MT3, 0738, assigned by the coordinator 2026-12-03; docs/architecture/SCHOOL_MERGE_TAGS.md).
-- Owner ask (David, 2026-12-03): a checkout page link in texts and emails "that is connected to the contact". Owner
-- decision (06:10Z, "Fill in, partly hidden"): the page greets the person as "Ana R. (a***@gmail.com)" with "Not you?";
-- the full email never reaches the browser; the order lands on their contact.
--   K1  A personal link is the page's share link (0620) with ?c=<token>. In a message it is written by the browser as
--       <site>/checkout/<48-hex publicId>?c={{contact}} (the site is the browser's own; the database never knows it).
--       {{contact}} is accepted only right after /checkout/<publicId>?c=, at most 3 per text, in blasts, templates and
--       automations. The plain /checkout/<publicId> link keeps working for everyone.
--   K2  Token: 24 random bytes, base64url (32 characters), stored only as SHA-256, bound to one page and one contact of the
--       same school, valid 60 days, never shown twice (a new token per message). Forced RLS, no runtime table grant.
--   K3  Blasts and automations: the 0732 BEFORE INSERT fill mints one token per {{contact}} for the message's recipient.
--       A page that is not live, of another school, or a recipient who is archived or has no email gets the plain link.
--   K4  One-person sends: hon.create_school_checkout_contact_link (people.read via 0521 + communication.message.create,
--       direct human, same school, not archived, with an email; 300 per person per hour) returns the token once.
--   K5  Public: hon.read_public_school_checkout_contact(pid, token) gives {greeting "Ana R.", emailHint "a***@gmail.com"}
--       for a live token of a live page whose contact is current; anything else is NULL, with no other difference.
--   K6  Orders: hon.open_public_checkout_order_contact(pid, p, key, can_pay, token) takes the buyer name and email from the
--       contact (the form sends no buyer) and places the order through the unchanged 0627 function; the order is then tied
--       to the contact in hon.public_checkout_order_contacts (insert-only). Prices, places, limits and payment rules are 0627's.
--   K7  Staff: the 0627 orders read also gives personId (null for orders placed without a personal link).
-- No message is sent by any of this; consent, STOP, quiet hours and the 0243 worker are unchanged. TEST mode only (0627).
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname=current_user AND (rolsuper OR rolbypassrls)
    AND rolname NOT IN ('hon_runtime','anon','authenticated','service_role')) THEN
    RAISE EXCEPTION 'Personal checkout links require a trusted migration owner';
  END IF;
  IF to_regclass('hon.school_checkout_links') IS NULL OR to_regclass('hon.public_checkout_orders') IS NULL
    OR to_regprocedure('hon.public_school_checkout(text)') IS NULL
    OR to_regprocedure('hon.open_public_checkout_order(text,jsonb,text,boolean)') IS NULL
    OR to_regprocedure('hon.read_school_public_checkout_orders(text)') IS NULL
    OR to_regprocedure('hon.require_school_contacts_actor(text)') IS NULL
    OR to_regprocedure('hon.principal_has_school_permission(uuid,uuid,uuid,text)') IS NULL
    OR to_regprocedure('hon.school_merge_fill(text,uuid,uuid,uuid)') IS NULL
    OR to_regprocedure('public.gen_random_bytes(integer)') IS NULL THEN
    RAISE EXCEPTION 'Personal checkout links require 0026, 0521, 0620, 0626, 0627 and 0732';
  END IF;
END $$;

-- K2
CREATE TABLE hon.school_checkout_contact_links (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL,
  school_id uuid NOT NULL,
  checkout_id uuid NOT NULL,
  person_id uuid NOT NULL,
  token_hash text NOT NULL UNIQUE CHECK (token_hash ~ '^[0-9a-f]{64}$'),
  source text NOT NULL CHECK (source IN ('MESSAGE','CAMPAIGN','AUTOMATION')),
  created_by_principal_id uuid NOT NULL REFERENCES hon.principals(id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  expires_at timestamptz NOT NULL,
  CHECK (expires_at=created_at+interval '60 days'),
  FOREIGN KEY (checkout_id,school_id) REFERENCES hon.school_checkouts(id,school_id) ON DELETE RESTRICT,
  FOREIGN KEY (person_id,organization_id,school_id) REFERENCES hon.people(id,organization_id,school_id) ON DELETE RESTRICT,
  FOREIGN KEY (school_id,organization_id) REFERENCES hon.schools(id,organization_id) ON DELETE RESTRICT
);
CREATE INDEX school_checkout_contact_links_maker ON hon.school_checkout_contact_links(created_by_principal_id,created_at DESC);
CREATE INDEX school_checkout_contact_links_person ON hon.school_checkout_contact_links(person_id,created_at DESC);

-- K6: which contact an order came from. One row per order, written once, never changed.
CREATE TABLE hon.public_checkout_order_contacts (
  order_id uuid PRIMARY KEY REFERENCES hon.public_checkout_orders(id) ON DELETE RESTRICT,
  link_id uuid NOT NULL REFERENCES hon.school_checkout_contact_links(id) ON DELETE RESTRICT,
  person_id uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX public_checkout_order_contacts_person ON hon.public_checkout_order_contacts(person_id,created_at DESC);

ALTER TABLE hon.school_checkout_contact_links ENABLE ROW LEVEL SECURITY;
ALTER TABLE hon.school_checkout_contact_links FORCE ROW LEVEL SECURITY;
ALTER TABLE hon.public_checkout_order_contacts ENABLE ROW LEVEL SECURITY;
ALTER TABLE hon.public_checkout_order_contacts FORCE ROW LEVEL SECURITY;

CREATE FUNCTION hon.guard_school_checkout_contact_rows() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,hon AS $$
BEGIN
  RAISE EXCEPTION 'Personal checkout link rows are written once and never changed' USING ERRCODE='55000';
END $$;
CREATE TRIGGER school_checkout_contact_links_guard BEFORE UPDATE OR DELETE ON hon.school_checkout_contact_links
  FOR EACH ROW EXECUTE FUNCTION hon.guard_school_checkout_contact_rows();
CREATE TRIGGER school_checkout_contact_links_no_truncate BEFORE TRUNCATE ON hon.school_checkout_contact_links
  FOR EACH STATEMENT EXECUTE FUNCTION hon.guard_school_checkout_contact_rows();
CREATE TRIGGER public_checkout_order_contacts_guard BEFORE UPDATE OR DELETE ON hon.public_checkout_order_contacts
  FOR EACH ROW EXECUTE FUNCTION hon.guard_school_checkout_contact_rows();
CREATE TRIGGER public_checkout_order_contacts_no_truncate BEFORE TRUNCATE ON hon.public_checkout_order_contacts
  FOR EACH STATEMENT EXECUTE FUNCTION hon.guard_school_checkout_contact_rows();

CREATE FUNCTION hon.school_checkout_contact_hash(token text) RETURNS text
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog AS $$
  SELECT encode(sha256(convert_to('hon-checkout-contact:'||token,'UTF8')),'hex')
$$;

-- A contact may get a personal link: a current (not archived) person of the school with an email the 0627 order accepts.
CREATE FUNCTION hon.school_checkout_contact_ok(org uuid,school uuid,person uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
  SELECT person IS NOT NULL AND EXISTS(SELECT 1 FROM hon.people p WHERE p.id=person AND p.organization_id=org AND p.school_id=school
      AND p.email IS NOT NULL AND length(p.email::text)<=254
      AND lower(p.email::text) ~ '^[a-z0-9.!#$%&''*+/=?^_`{|}~-]+@[a-z0-9]([a-z0-9.-]*[a-z0-9])?\.[a-z]{2,63}$')
    AND NOT EXISTS(SELECT 1 FROM hon.school_contact_archives ar WHERE ar.person_id=person AND ar.organization_id=org AND ar.school_id=school AND ar.restored_at IS NULL)
$$;

-- K2: a new token for (page, contact). The caller has decided the page and contact belong together.
CREATE FUNCTION hon.school_checkout_contact_mint(org uuid,school uuid,checkout uuid,person uuid,src text,maker uuid) RETURNS text
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE token text; made timestamptz:=clock_timestamp();
BEGIN
  token:=rtrim(translate(encode(public.gen_random_bytes(24),'base64'),'+/','-_'),'=');
  INSERT INTO hon.school_checkout_contact_links(organization_id,school_id,checkout_id,person_id,token_hash,source,created_by_principal_id,created_at,expires_at)
    VALUES(org,school,checkout,person,hon.school_checkout_contact_hash(token),src,maker,made,made+interval '60 days');
  RETURN token;
END $$;

-- K3: each <...>/checkout/<publicId>?c={{contact}} in a text gets its own token for this recipient, or becomes the plain link.
CREATE FUNCTION hon.school_checkout_contact_fill(p_text text,org uuid,school uuid,person uuid,src text,maker uuid) RETURNS text
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE m text[]; c hon.school_checkouts%ROWTYPE; out text:=''; rest text:=p_text; at integer; pat constant text:='/checkout/([a-f0-9]{48})\?c=\{\{contact\}\}';
  n integer:=0;
BEGIN
  IF p_text IS NULL OR position('{{contact}}' IN p_text)=0 THEN RETURN p_text; END IF;
  LOOP
    m:=regexp_match(rest,pat);
    EXIT WHEN m IS NULL OR n>=3;
    n:=n+1;
    at:=position('/checkout/'||m[1]||'?c={{contact}}' IN rest);
    c:=hon.public_school_checkout(m[1]);
    out:=out||left(rest,at-1)||'/checkout/'||m[1];
    IF c.id IS NOT NULL AND c.organization_id=org AND c.school_id=school AND hon.school_checkout_contact_ok(org,school,person) THEN
      out:=out||'?c='||hon.school_checkout_contact_mint(org,school,c.id,person,src,maker);
    END IF;
    rest:=substr(rest,at+length('/checkout/'||m[1]||'?c={{contact}}'));
  END LOOP;
  RETURN out||rest;
END $$;

-- K3 in the 0732 fill: contact tags, then personal links, then the table's limits.
CREATE OR REPLACE FUNCTION hon.communication_messages_fill_contact_tags() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE filled text;
BEGIN
  IF NEW.origin_kind IN ('CAMPAIGN','AUTOMATION') THEN
    filled:=hon.school_checkout_contact_fill(hon.school_merge_fill(NEW.content,NEW.organization_id,NEW.school_id,NEW.recipient_person_id),
      NEW.organization_id,NEW.school_id,NEW.recipient_person_id,NEW.origin_kind,NEW.created_by_principal_id);
    -- Never cut silently (a cut could break a link): too long refuses the send, as 0621 and 0732 do.
    IF char_length(filled)>4000 THEN RAISE EXCEPTION 'BLAST_TEXT_TOO_LONG' USING ERRCODE='22023'; END IF;
    -- A message that was only empty tags keeps the words of its tags rather than going out blank.
    NEW.content:=CASE WHEN btrim(filled,E' \t\n\r')='' THEN btrim(regexp_replace(NEW.content,'[{}]','','g')) ELSE filled END;
    IF NEW.email_subject IS NOT NULL THEN
      filled:=replace(hon.school_merge_fill(NEW.email_subject,NEW.organization_id,NEW.school_id,NEW.recipient_person_id),'?c={{contact}}','');
      IF char_length(filled)>150 THEN RAISE EXCEPTION 'BLAST_TEXT_TOO_LONG' USING ERRCODE='22023'; END IF;
      NEW.email_subject:=filled;
    END IF;
  END IF;
  RETURN NEW;
END $$;

-- K1: the closed tag lists, with {{contact}} only in a personal checkout link (at most 3).
CREATE FUNCTION hon.school_checkout_contact_strip(v text) RETURNS text
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog AS $$
  SELECT CASE WHEN (SELECT count(*) FROM regexp_matches(coalesce(v,''),'/checkout/[a-f0-9]{48}\?c=\{\{contact\}\}','g'))>3 THEN '{{' ELSE
    regexp_replace(coalesce(v,''),'(/checkout/[a-f0-9]{48})\?c=\{\{contact\}\}','\1','g') END
$$;
CREATE OR REPLACE FUNCTION hon.school_blast_text_ok(v jsonb,p_min integer,p_max integer) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog AS $$
  SELECT coalesce(jsonb_typeof(v)='string' AND (v#>>'{}') !~ '^[ \t\n\r]' AND (v#>>'{}') !~ '[ \t\n\r]$'
    AND length(v#>>'{}') BETWEEN p_min AND p_max AND (v#>>'{}') !~ '[\x01-\x08\x0B\x0C\x0E-\x1F\x7F]'
    AND regexp_replace(hon.school_checkout_contact_strip(v#>>'{}'),'\{\{(first_name|last_name|school_name|staff_name|child_name|belt|next_class|plan_name)\}\}','','g') !~ '(\{\{|\}\})',false)
$$;
CREATE OR REPLACE FUNCTION hon.school_template_tags_ok(v text) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog AS $$
  SELECT hon.school_checkout_contact_strip(v) !~ '^\{\{$' AND NOT EXISTS (SELECT 1 FROM regexp_matches(hon.school_checkout_contact_strip(v),'\{\{([^{}]*)\}\}','g') m
    WHERE btrim(m[1],E' \t\n') NOT IN ('first_name','last_name','school_name','staff_name','child_name','belt','next_class','plan_name'))
$$;
CREATE OR REPLACE FUNCTION hon.automation_text(p jsonb,p_min integer,p_max integer,p_merge boolean) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,hon AS $$
  SELECT p IS NOT NULL AND jsonb_typeof(p)='string' AND (p#>>'{}')=btrim(p#>>'{}')
    AND length(p#>>'{}') BETWEEN p_min AND p_max AND (p#>>'{}') !~ '[\x01-\x08\x0B\x0C\x0E-\x1F\x7F]'
    AND (CASE WHEN p_merge THEN regexp_replace(hon.school_checkout_contact_strip(p#>>'{}'),'\{\{(first_name|school_name|program_name|trial_time|booking_link|staff_name|child_name|belt|next_class|plan_name)\}\}','','g')
         ELSE p#>>'{}' END) !~ '(\{\{|\}\})'
$$;

-- K4: one token for a one-person send, shown once.
CREATE FUNCTION hon.create_school_checkout_contact_link(p_subject text,p_input jsonb) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE org uuid:=hon.current_organization_id(); school uuid:=hon.current_school_id(); actor uuid; pid uuid; c hon.school_checkouts%ROWTYPE;
  token text; uuid_re constant text:='^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$';
BEGIN
  actor:=hon.require_school_contacts_actor(p_subject);
  IF NOT hon.principal_has_school_permission(actor,org,school,'communication.message.create') THEN
    RAISE EXCEPTION 'SCHOOL_CONTACTS_FORBIDDEN' USING ERRCODE='42501'; END IF;
  IF p_input IS NULL OR jsonb_typeof(p_input)<>'object'
    OR (SELECT array_agg(k ORDER BY k) FROM jsonb_object_keys(p_input) k) IS DISTINCT FROM ARRAY['personId','publicId']
    OR jsonb_typeof(p_input->'personId') IS DISTINCT FROM 'string' OR lower(p_input->>'personId') !~ uuid_re
    OR jsonb_typeof(p_input->'publicId') IS DISTINCT FROM 'string' OR p_input->>'publicId' !~ '^[a-f0-9]{48}$' THEN
    RAISE EXCEPTION 'VALIDATION_FAILED' USING ERRCODE='22023'; END IF;
  pid:=(p_input->>'personId')::uuid;
  IF NOT EXISTS(SELECT 1 FROM hon.people WHERE id=pid AND organization_id=org AND school_id=school)
    OR EXISTS(SELECT 1 FROM hon.school_contact_archives ar WHERE ar.person_id=pid AND ar.organization_id=org AND ar.school_id=school AND ar.restored_at IS NULL) THEN
    RAISE EXCEPTION 'SCHOOL_CONTACT_NOT_FOUND' USING ERRCODE='P0002'; END IF;
  c:=hon.public_school_checkout(p_input->>'publicId');
  IF c.id IS NULL OR c.organization_id<>org OR c.school_id<>school THEN RAISE EXCEPTION 'CHECKOUT_NOT_LIVE' USING ERRCODE='P0002'; END IF;
  IF NOT hon.school_checkout_contact_ok(org,school,pid) THEN RAISE EXCEPTION 'CONTACT_NO_EMAIL' USING ERRCODE='22023'; END IF;
  IF (SELECT count(*) FROM hon.school_checkout_contact_links l WHERE l.created_by_principal_id=actor AND l.created_at>clock_timestamp()-interval '1 hour')>=300 THEN
    RAISE EXCEPTION 'RATE_LIMITED' USING ERRCODE='54000'; END IF;
  token:=hon.school_checkout_contact_mint(org,school,c.id,pid,'MESSAGE',actor);
  INSERT INTO hon.audit_events(organization_id,school_id,actor_principal_id,source,action_code,entity_type,entity_id,prior_state,next_state,result,request_id,correlation_id)
    SELECT org,school,actor,'HUMAN_UI','school_checkout.contact_link_create','SCHOOL_CHECKOUT_CONTACT_LINK',l.id,NULL,
      jsonb_build_object('checkoutId',c.id,'personId',pid),'SUCCEEDED',l.id,l.id
    FROM hon.school_checkout_contact_links l WHERE l.token_hash=hon.school_checkout_contact_hash(token);
  RETURN jsonb_build_object('token',token,'expiresAt',(SELECT hon.school_pay_instant(l.expires_at) FROM hon.school_checkout_contact_links l WHERE l.token_hash=hon.school_checkout_contact_hash(token)));
END $$;

-- K5: the live link a token names, with its contact, or nothing.
CREATE FUNCTION hon.school_checkout_contact_live(pid text,token text) RETURNS hon.school_checkout_contact_links
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE c hon.school_checkouts%ROWTYPE; l hon.school_checkout_contact_links%ROWTYPE;
BEGIN
  IF pid IS NULL OR pid !~ '^[a-f0-9]{48}$' OR token IS NULL OR token !~ '^[A-Za-z0-9_-]{32}$' THEN RETURN NULL; END IF;
  c:=hon.public_school_checkout(pid);
  IF c.id IS NULL THEN RETURN NULL; END IF;
  SELECT * INTO l FROM hon.school_checkout_contact_links x WHERE x.token_hash=hon.school_checkout_contact_hash(token)
    AND x.checkout_id=c.id AND x.school_id=c.school_id AND x.organization_id=c.organization_id AND x.expires_at>clock_timestamp();
  IF NOT FOUND OR NOT hon.school_checkout_contact_ok(l.organization_id,l.school_id,l.person_id) THEN RETURN NULL; END IF;
  RETURN l;
END $$;

CREATE FUNCTION hon.read_public_school_checkout_contact(pid text,token text) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE l hon.school_checkout_contact_links%ROWTYPE; p hon.people%ROWTYPE; e text;
BEGIN
  l:=hon.school_checkout_contact_live(pid,token);
  IF l.id IS NULL THEN RETURN NULL; END IF;
  SELECT * INTO p FROM hon.people x WHERE x.id=l.person_id AND x.organization_id=l.organization_id AND x.school_id=l.school_id;
  e:=lower(p.email::text);
  RETURN jsonb_build_object('greeting',coalesce(nullif(left(btrim(regexp_replace(concat_ws(' ',nullif(btrim(p.given_name),''),
      CASE WHEN nullif(btrim(p.family_name),'') IS NULL THEN NULL ELSE upper(left(btrim(p.family_name),1))||'.' END),'[\x01-\x1f\x7f{}<>]','','g')),40),''),'Contact'),
    'emailHint',left(e,1)||'***'||substr(e,position('@' IN e)));
END $$;

-- K6
CREATE FUNCTION hon.open_public_checkout_order_contact(pid text,p jsonb,key text,can_pay boolean,token text) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE l hon.school_checkout_contact_links%ROWTYPE; who hon.people%ROWTYPE; r jsonb; nm text;
BEGIN
  IF jsonb_typeof(p) IS DISTINCT FROM 'object' OR p ? 'buyer' THEN RETURN jsonb_build_object('result','INVALID'); END IF;
  l:=hon.school_checkout_contact_live(pid,token);
  IF l.id IS NULL THEN RETURN jsonb_build_object('result','CONTACT_LINK'); END IF;
  SELECT * INTO who FROM hon.people x WHERE x.id=l.person_id AND x.organization_id=l.organization_id AND x.school_id=l.school_id;
  nm:=left(btrim(regexp_replace(concat_ws(' ',who.given_name,who.family_name),'[\x01-\x1f\x7f]',' ','g')),120);
  IF NOT hon.school_event_text_ok(nm,1,120) THEN nm:='Contact'; END IF;
  r:=hon.open_public_checkout_order(pid,p||jsonb_build_object('buyer',jsonb_build_object('name',nm,'email',lower(who.email::text),'mobile','')),key,can_pay);
  IF r->>'result' IN ('OPEN','PAID') THEN
    INSERT INTO hon.public_checkout_order_contacts(order_id,link_id,person_id) VALUES((r->>'orderId')::uuid,l.id,l.person_id)
      ON CONFLICT (order_id) DO NOTHING;
    IF NOT EXISTS(SELECT 1 FROM hon.public_checkout_order_contacts x WHERE x.order_id=(r->>'orderId')::uuid AND x.person_id=l.person_id) THEN
      RETURN jsonb_build_object('result','INVALID'); END IF;
  END IF;
  RETURN r;
END $$;

-- K7: the 0627 staff read, now with the contact an order came from.
CREATE OR REPLACE FUNCTION hon.read_school_public_checkout_orders(subject text) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE actor uuid; org uuid:=hon.current_organization_id(); school uuid:=hon.current_school_id(); items jsonb;
BEGIN
  actor:=hon.require_school_checkout_actor(subject);
  SELECT coalesce(jsonb_agg(jsonb_build_object('orderId',o.id,'checkoutId',o.checkout_id,'title',o.title,'optionKey',o.option_key,
      'buyer',jsonb_build_object('name',o.buyer_name,'email',o.email,'mobile',o.mobile),
      'participants',o.participants,'addOnKeys',o.add_on_keys,'waiverAccepted',o.waiver_sha256 IS NOT NULL,'amountMinor',o.amount_minor,'currency',o.currency,
      'status',CASE WHEN o.status='OPEN' AND NOT hon.family_checkout_payment_live(o.id) THEN 'UNPAID' ELSE o.status END,
      'createdAt',hon.school_pay_instant(o.created_at),'settledAt',CASE WHEN o.settled_at IS NULL THEN NULL ELSE hon.school_pay_instant(o.settled_at) END,
      'personId',(SELECT x.person_id FROM hon.public_checkout_order_contacts x WHERE x.order_id=o.id))
    ORDER BY o.created_at DESC,o.id),'[]'::jsonb) INTO items
  FROM (SELECT * FROM hon.public_checkout_orders k WHERE k.organization_id=org AND k.school_id=school ORDER BY k.created_at DESC,k.id LIMIT 200) o;
  IF hon.require_school_checkout_actor(subject) IS DISTINCT FROM actor THEN RAISE EXCEPTION 'SCHOOL_CHECKOUT_FORBIDDEN' USING ERRCODE='42501'; END IF;
  RETURN jsonb_build_object('orders',items);
END $$;

COMMENT ON TABLE hon.school_checkout_contact_links IS '0738 personal checkout link tokens (SHA-256 only, 60 days, one page and one contact). Private.';
COMMENT ON TABLE hon.public_checkout_order_contacts IS '0738 the contact a share link order came from. Private, insert-only.';

DO $$ DECLARE r text; f text;
  entry text[]:=ARRAY['hon.create_school_checkout_contact_link(text,jsonb)','hon.read_public_school_checkout_contact(text,text)',
    'hon.open_public_checkout_order_contact(text,jsonb,text,boolean,text)','hon.read_school_public_checkout_orders(text)'];
  fns text[]:=ARRAY['hon.guard_school_checkout_contact_rows()','hon.school_checkout_contact_hash(text)','hon.school_checkout_contact_ok(uuid,uuid,uuid)',
    'hon.school_checkout_contact_mint(uuid,uuid,uuid,uuid,text,uuid)','hon.school_checkout_contact_fill(text,uuid,uuid,uuid,text,uuid)',
    'hon.communication_messages_fill_contact_tags()','hon.school_checkout_contact_live(text,text)','hon.school_checkout_contact_strip(text)']||entry; BEGIN
  FOREACH f IN ARRAY fns LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC',f);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker','hon_communication_worker','hon_automation_worker') LOOP
      EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I',f,r); END LOOP;
  END LOOP;
  FOREACH f IN ARRAY ARRAY['hon.school_checkout_contact_links','hon.public_checkout_order_contacts'] LOOP
    EXECUTE format('REVOKE ALL ON TABLE %s FROM PUBLIC',f);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker','hon_communication_worker','hon_automation_worker') LOOP
      EXECUTE format('REVOKE ALL ON TABLE %s FROM %I',f,r); END LOOP;
  END LOOP;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='hon_runtime') THEN
    FOREACH f IN ARRAY entry LOOP EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO hon_runtime',f); END LOOP;
  END IF;
END $$;

COMMIT;
