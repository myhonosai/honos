BEGIN;

-- 0788 Family card-update link (coordinator-allocated 2026-12-15; owner David 2026-12-15 23:33Z approved the Manus CRM gap
-- list, item 1, spec /mnt/project-files/manus-gap/CARD_LINK_SPEC.md). Builds on 0321 saved payment methods and the 0499
-- link pattern: staff send a payer a one-time link by text, email or both (or copy it), and the payer saves a card on the
-- school's own processor page without signing in. Nothing is charged.
--
-- * WHO SENDS: a direct human with school_pay.method.manage at the exact school (0321 actor rules: paid access, no family
--   or HQ access). Sending by text or email also needs communication.message.queue; Copy link (no channel) does not.
-- * WHO RECEIVES: the payer, i.e. the billing account's responsible person. Each channel is queued in
--   hon.communication_messages (origin PAY_CARD_LINK) only with an OPTED_IN consent and an address; otherwise it is
--   reported as skipped. Delivery stays with the existing workers and their gates, so this migration sends nothing itself.
-- * THE LINK: the browser makes a 43-character random token; only its SHA-256 is stored. It works for 14 days and saves
--   one card. A new link for the payer replaces the open one. At most 20 links per payer per day. The token is in the
--   queued message text only, never in a receipt, audit row or outbox payload.
-- * SAVING: the public start records a method setup on the school's default connection in the current payment program
--   mode (0784), card only, with the code-owned link principal as actor, exactly like the 0321 staff start. At most 5
--   starts per link. The public finish takes the processor observation the API retrieved with the platform key, records
--   the card ACTIVE, makes it the payer's default (autopay follows the default) and closes the link USED.
-- * PUBLIC READ: school name, payer given name, expiry, and the current default method's brand/last4/expiry only.
--   A suspended organization (hon.saas_entitlement_json inEffect false) reads and saves nothing.
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname=current_user AND (rolsuper OR rolbypassrls)
    AND rolname NOT IN ('hon_runtime','anon','authenticated','service_role')) THEN RAISE EXCEPTION 'Trusted migration owner required'; END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname='hon_runtime' AND (rolsuper OR rolbypassrls OR rolcreaterole OR rolcreatedb OR rolinherit OR rolreplication)) THEN
    RAISE EXCEPTION '0788 requires a restricted runtime'; END IF;
  IF to_regprocedure('hon.require_school_pay_method_actor(text,text)') IS NULL OR to_regprocedure('hon.school_pay_program_mode()') IS NULL
    OR to_regprocedure('hon.school_pay_method_observation_ok(jsonb)') IS NULL OR to_regprocedure('hon.saas_entitlement_json(uuid)') IS NULL
    OR NOT EXISTS(SELECT 1 FROM pg_constraint WHERE conrelid='hon.communication_messages'::regclass AND conname='communication_messages_origin_kind_check') THEN
    RAISE EXCEPTION '0788 requires 0321, 0739 and 0784'; END IF;
END $$;

-- The code-owned principal that saves a card through a link (no user, never a login).
INSERT INTO hon.principals(id,principal_type,user_id,display_name,is_active)
  VALUES('00000000-0000-4000-8000-000000000788','SYSTEM_SERVICE',NULL,'HON card update link',true) ON CONFLICT (id) DO NOTHING;
DO $$ BEGIN
  IF NOT EXISTS(SELECT 1 FROM hon.principals WHERE id='00000000-0000-4000-8000-000000000788' AND principal_type='SYSTEM_SERVICE' AND user_id IS NULL AND is_active) THEN
    RAISE EXCEPTION 'The card link principal is not in the expected state'; END IF;
END $$;

ALTER TABLE hon.communication_messages DROP CONSTRAINT communication_messages_origin_kind_check;
ALTER TABLE hon.communication_messages ADD CONSTRAINT communication_messages_origin_kind_check
  CHECK (origin_kind IN ('STAFF','CONVERSATION_AI','CAMPAIGN','AUTOMATION','MEMBERSHIP_AGREEMENT','AI_APPROVED_DRAFT','REVIEW_REQUEST','PAY_CARD_LINK'));

-- Card link sends join the 0321 method history.
ALTER TABLE hon.school_pay_method_events DROP CONSTRAINT school_pay_method_events_entity_type_check;
ALTER TABLE hon.school_pay_method_events ADD CONSTRAINT school_pay_method_events_entity_type_check CHECK (entity_type IN ('SETUP','METHOD','CARD_LINK'));
ALTER TABLE hon.school_pay_method_events DROP CONSTRAINT school_pay_method_events_kind_check;
ALTER TABLE hon.school_pay_method_events ADD CONSTRAINT school_pay_method_events_kind_check
  CHECK (kind IN ('SETUP_STARTED','SETUP_SUPERSEDED','SETUP_COMPLETED','METHOD_SAVED','DEFAULT_SET','DEFAULT_CLEARED','METHOD_REMOVED','CARD_LINK_SENT'));

-- One row per link. OPEN until a card is saved (USED) or a newer link replaces it (REPLACED); an OPEN link past expires_at
-- reads as EXPIRED.
CREATE TABLE hon.school_pay_card_links (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL, school_id uuid NOT NULL,
  billing_account_id uuid NOT NULL, recipient_person_id uuid NOT NULL,
  token_hash text NOT NULL UNIQUE CHECK (token_hash ~ '^[a-f0-9]{64}$'),
  state text NOT NULL DEFAULT 'OPEN' CHECK (state IN ('OPEN','USED','REPLACED')),
  setup_starts integer NOT NULL DEFAULT 0 CHECK (setup_starts BETWEEN 0 AND 5),
  first_opened_at timestamptz,
  method_id uuid REFERENCES hon.school_pay_methods(id) ON DELETE RESTRICT,
  created_by_principal_id uuid NOT NULL REFERENCES hon.principals(id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  expires_at timestamptz NOT NULL,
  closed_at timestamptz,
  version integer NOT NULL DEFAULT 1 CHECK (version>=1),
  CHECK (expires_at=created_at+interval '14 days'),
  CHECK ((state='OPEN')=(closed_at IS NULL)),
  CHECK ((state='USED')=(method_id IS NOT NULL)),
  FOREIGN KEY (billing_account_id,organization_id,school_id) REFERENCES hon.billing_accounts(id,organization_id,school_id) ON DELETE RESTRICT,
  FOREIGN KEY (recipient_person_id) REFERENCES hon.people(id) ON DELETE RESTRICT
);
CREATE UNIQUE INDEX school_pay_card_links_one_open_idx ON hon.school_pay_card_links(billing_account_id) WHERE state='OPEN';
CREATE INDEX school_pay_card_links_payer_idx ON hon.school_pay_card_links(billing_account_id,created_at DESC);
ALTER TABLE hon.school_pay_card_links ENABLE ROW LEVEL SECURITY;
ALTER TABLE hon.school_pay_card_links FORCE ROW LEVEL SECURITY;

-- No delete; who, what and when never change; a closed link never changes again; each update bumps the version.
CREATE FUNCTION hon.guard_school_pay_card_link() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
BEGIN
  IF TG_OP='DELETE' THEN RAISE EXCEPTION 'SCHOOL_PAY_CARD_LINK_IMMUTABLE' USING ERRCODE='55000'; END IF;
  IF TG_OP='INSERT' THEN
    IF NEW.state<>'OPEN' OR NEW.version<>1 OR NEW.setup_starts<>0 OR NEW.first_opened_at IS NOT NULL OR NEW.method_id IS NOT NULL THEN
      RAISE EXCEPTION 'SCHOOL_PAY_CARD_LINK_IMMUTABLE' USING ERRCODE='55000'; END IF;
    RETURN NEW;
  END IF;
  IF OLD.state<>'OPEN' OR NEW.version<>OLD.version+1 OR NEW.setup_starts<OLD.setup_starts
    OR (OLD.first_opened_at IS NOT NULL AND NEW.first_opened_at IS DISTINCT FROM OLD.first_opened_at)
    OR (NEW.id,NEW.organization_id,NEW.school_id,NEW.billing_account_id,NEW.recipient_person_id,NEW.token_hash,NEW.created_by_principal_id,NEW.created_at,NEW.expires_at)
      IS DISTINCT FROM (OLD.id,OLD.organization_id,OLD.school_id,OLD.billing_account_id,OLD.recipient_person_id,OLD.token_hash,OLD.created_by_principal_id,OLD.created_at,OLD.expires_at) THEN
    RAISE EXCEPTION 'SCHOOL_PAY_CARD_LINK_IMMUTABLE' USING ERRCODE='55000'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER school_pay_card_link_guard BEFORE INSERT OR UPDATE OR DELETE ON hon.school_pay_card_links
  FOR EACH ROW EXECUTE FUNCTION hon.guard_school_pay_card_link();
CREATE TRIGGER school_pay_card_links_no_truncate BEFORE TRUNCATE ON hon.school_pay_card_links
  FOR EACH STATEMENT EXECUTE FUNCTION hon.guard_membership_activation_evidence();

CREATE FUNCTION hon.school_pay_card_link_json(l hon.school_pay_card_links) RETURNS jsonb
LANGUAGE sql STABLE SET search_path=pg_catalog,hon AS $$
  SELECT jsonb_build_object('linkId',l.id,'billingAccountId',l.billing_account_id,'recipientPersonId',l.recipient_person_id,
    'state',CASE WHEN l.state='OPEN' AND l.expires_at<=clock_timestamp() THEN 'EXPIRED' ELSE l.state END,
    'opened',l.first_opened_at IS NOT NULL,'createdAt',hon.school_pay_instant(l.created_at),'expiresAt',hon.school_pay_instant(l.expires_at),
    'closedAt',hon.school_pay_instant(l.closed_at),'version',l.version)
$$;

-- The default connection a link saves on: the school's default, active, card-capable connection in the program's mode.
CREATE FUNCTION hon.school_pay_card_link_connection(p_org uuid,p_school uuid) RETURNS uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
  SELECT c.id FROM hon.school_pay_connections c WHERE c.organization_id=p_org AND c.school_id=p_school AND c.is_default
    AND c.state='CONNECTED_ACTIVE' AND c.mode=hon.school_pay_program_mode() AND c.provider_account_ref IS NOT NULL
    AND (c.capabilities->>'storedCard')::boolean
$$;

-- An open, unexpired link of an organization in effect, located by token, or NULL. Locks it when asked.
CREATE FUNCTION hon.school_pay_card_link_open(p_token text,p_lock boolean) RETURNS hon.school_pay_card_links
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE l hon.school_pay_card_links;
BEGIN
  IF p_token IS NULL OR p_token !~ '^[A-Za-z0-9_-]{43}$' THEN RETURN NULL; END IF;
  IF p_lock THEN
    SELECT * INTO l FROM hon.school_pay_card_links x WHERE x.token_hash=encode(sha256(convert_to(p_token,'UTF8')),'hex') FOR UPDATE;
  ELSE
    SELECT * INTO l FROM hon.school_pay_card_links x WHERE x.token_hash=encode(sha256(convert_to(p_token,'UTF8')),'hex');
  END IF;
  IF NOT FOUND THEN RETURN NULL; END IF;
  IF coalesce((hon.saas_entitlement_json(l.organization_id)->>'inEffect')::boolean,false) IS NOT TRUE
    OR NOT EXISTS(SELECT 1 FROM hon.schools s JOIN hon.organizations o ON o.id=s.organization_id
      WHERE s.id=l.school_id AND s.organization_id=l.organization_id AND s.status='ACTIVE' AND o.status='ACTIVE') THEN RETURN NULL; END IF;
  RETURN l;
END $$;

-- One history row with its audit row and inert outbox event, for the public path (no tenant session).
CREATE FUNCTION hon.school_pay_card_link_record(l hon.school_pay_card_links,entity_type text,entity_id uuid,entity_version integer,kind text,action text,
  prior_state jsonb,next_state jsonb,request uuid) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE svc constant uuid:='00000000-0000-4000-8000-000000000788';
BEGIN
  INSERT INTO hon.school_pay_method_events(organization_id,school_id,billing_account_id,entity_type,entity_id,entity_version,kind,snapshot,actor_principal_id)
    VALUES(l.organization_id,l.school_id,l.billing_account_id,entity_type,entity_id,entity_version,kind,next_state,svc);
  INSERT INTO hon.audit_events(organization_id,school_id,actor_principal_id,source,action_code,entity_type,entity_id,prior_state,next_state,result,request_id,correlation_id)
    VALUES(l.organization_id,l.school_id,svc,'PUBLIC_API',action,'SCHOOL_PAY_'||entity_type,entity_id,prior_state,
      next_state||jsonb_build_object('cardLinkId',l.id),'SUCCEEDED',request,request);
  INSERT INTO hon.outbox_events(organization_id,school_id,event_type,schema_version,aggregate_type,aggregate_id,aggregate_version,correlation_id,causation_id,payload)
    VALUES(l.organization_id,l.school_id,'school_pay.method.'||lower(kind),1,'SCHOOL_PAY_'||entity_type,entity_id,entity_version,request,request,next_state);
END $$;

-- ---------- staff entry points ----------
-- The payer's latest links (at most 5), newest first, for the staff screen.
CREATE FUNCTION hon.read_school_pay_card_links(p_subject text,p_payer uuid) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE org uuid:=hon.current_organization_id(); school uuid:=hon.current_school_id();
BEGIN
  PERFORM hon.require_school_pay_method_reader(p_subject);
  IF p_payer IS NULL OR NOT EXISTS(SELECT 1 FROM hon.billing_accounts b WHERE b.id=p_payer AND b.organization_id=org AND b.school_id=school) THEN
    RAISE EXCEPTION 'SCHOOL_PAY_PAYER_NOT_FOUND' USING ERRCODE='P0002'; END IF;
  RETURN jsonb_build_object('billingAccountId',p_payer,'available',hon.school_pay_card_link_connection(org,school) IS NOT NULL,
    'links',coalesce((SELECT jsonb_agg(hon.school_pay_card_link_json(x) ORDER BY x.created_at DESC,x.id)
      FROM (SELECT * FROM hon.school_pay_card_links l WHERE l.billing_account_id=p_payer AND l.organization_id=org AND l.school_id=school
        ORDER BY l.created_at DESC,l.id LIMIT 5) x),'[]'::jsonb));
END $$;

-- Make a link for one payer and queue it on the chosen channels. Input: exactly {token, channels, confirmation}.
CREATE FUNCTION hon.send_school_pay_card_link(p_subject text,p_payer uuid,p_input jsonb,p_origin text,p_key text,p_request uuid,p_correlation uuid) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE org uuid:=hon.current_organization_id(); school uuid:=hon.current_school_id(); actor uuid; fp text; replay jsonb; rcp hon.people%ROWTYPE;
  l hon.school_pay_card_links; sname text; url text; ch text; msg uuid; outcome text; deliveries jsonb:='[]'::jsonb; instant timestamptz:=clock_timestamp();
  replaced uuid; result jsonb;
BEGIN
  IF NOT hon.school_pay_args_ok(p_subject,p_payer,p_input,p_key,p_request,p_correlation,ARRAY['channels','confirmation','token'],ARRAY['channels','confirmation','token'])
    OR jsonb_typeof(p_input->'token') IS DISTINCT FROM 'string' OR p_input->>'token' !~ '^[A-Za-z0-9_-]{43}$'
    OR p_input->'confirmation' IS DISTINCT FROM '"I_CONFIRM_SEND_CARD_LINK"'::jsonb
    OR jsonb_typeof(p_input->'channels') IS DISTINCT FROM 'array' OR jsonb_array_length(p_input->'channels')>2
    OR EXISTS(SELECT 1 FROM jsonb_array_elements(p_input->'channels') x WHERE x NOT IN ('"EMAIL"'::jsonb,'"SMS"'::jsonb))
    OR (SELECT count(DISTINCT x) FROM jsonb_array_elements(p_input->'channels') x)<>jsonb_array_length(p_input->'channels')
    OR p_origin IS NULL OR p_origin !~ '^https?://[A-Za-z0-9.-]{1,200}(:[0-9]{1,5})?$' THEN
    RAISE EXCEPTION 'VALIDATION_FAILED' USING ERRCODE='22023'; END IF;
  -- The token never reaches the stored fingerprint.
  fp:=encode(sha256(convert_to(jsonb_build_object('operation','school_pay.card_link.send','billingAccountId',p_payer,'channels',p_input->'channels',
    'tokenHash',encode(sha256(convert_to(p_input->>'token','UTF8')),'hex'))::text,'UTF8')),'hex');
  replay:=hon.school_pay_method_begin(p_subject,p_key,fp);
  actor:=hon.require_school_pay_method_actor(p_subject,'school_pay.method.manage');
  IF replay IS NOT NULL THEN RETURN jsonb_build_object('receipt',replay,'replayed',true); END IF;
  IF jsonb_array_length(p_input->'channels')>0 AND NOT EXISTS(SELECT 1 FROM hon.principal_role_grants g JOIN hon.roles r ON r.id=g.role_id AND r.organization_id=g.organization_id
      JOIN hon.role_permissions rp ON rp.role_id=r.id AND rp.organization_id=r.organization_id
      WHERE g.principal_id=actor AND g.organization_id=org AND g.school_id=school AND rp.permission_code='communication.message.queue'
        AND g.revoked_at IS NULL AND g.effective_from<=clock_timestamp() AND (g.effective_until IS NULL OR g.effective_until>clock_timestamp())
        AND (r.management_school_id IS NULL OR r.management_school_id=school)) THEN
    RAISE EXCEPTION 'SCHOOL_PAY_METHOD_FORBIDDEN' USING ERRCODE='42501'; END IF;
  PERFORM hon.school_pay_lock_payer(p_payer);
  IF hon.school_pay_card_link_connection(org,school) IS NULL THEN RAISE EXCEPTION 'SCHOOL_PAY_METHODS_UNAVAILABLE' USING ERRCODE='22023'; END IF;
  IF (SELECT count(*) FROM hon.school_pay_card_links x WHERE x.billing_account_id=p_payer AND x.created_at>instant-interval '1 day')>=20 THEN
    RAISE EXCEPTION 'SCHOOL_PAY_CARD_LINK_RATE_LIMITED' USING ERRCODE='22023'; END IF;
  SELECT p.* INTO rcp FROM hon.people p JOIN hon.billing_accounts b ON b.responsible_person_id=p.id
    WHERE b.id=p_payer AND b.organization_id=org AND b.school_id=school AND p.organization_id=org AND p.school_id=school;
  IF NOT FOUND THEN RAISE EXCEPTION 'SCHOOL_PAY_PAYER_NOT_FOUND' USING ERRCODE='P0002'; END IF;
  UPDATE hon.school_pay_card_links SET state='REPLACED',closed_at=instant,version=version+1
    WHERE billing_account_id=p_payer AND organization_id=org AND school_id=school AND state='OPEN' RETURNING id INTO replaced;
  INSERT INTO hon.school_pay_card_links(organization_id,school_id,billing_account_id,recipient_person_id,token_hash,created_by_principal_id,created_at,expires_at)
    VALUES(org,school,p_payer,rcp.id,encode(sha256(convert_to(p_input->>'token','UTF8')),'hex'),actor,instant,instant+interval '14 days')
    RETURNING * INTO l;
  SELECT left(s.name,100) INTO sname FROM hon.schools s WHERE s.id=school AND s.organization_id=org;
  url:=p_origin||'/card/'||(p_input->>'token');
  FOR ch IN SELECT x FROM jsonb_array_elements_text(p_input->'channels') x ORDER BY 1 LOOP
    msg:=NULL;
    outcome:=CASE
      WHEN NOT EXISTS(SELECT 1 FROM hon.communication_consents k WHERE k.organization_id=org AND k.school_id=school AND k.person_id=rcp.id
        AND k.channel::text=ch AND k.status='OPTED_IN') THEN 'NO_CONSENT'
      WHEN (ch='SMS' AND rcp.phone_e164 IS NULL) OR (ch='EMAIL' AND rcp.email IS NULL) THEN 'NO_ADDRESS' ELSE 'QUEUED' END;
    IF outcome='QUEUED' THEN
      INSERT INTO hon.communication_messages(organization_id,school_id,recipient_person_id,channel,content,lifecycle,created_by_principal_id,queued_by_principal_id,
          origin_kind,origin_id,email_subject)
        VALUES(org,school,rcp.id,ch::hon.communication_message_channel,
          CASE ch WHEN 'EMAIL' THEN 'Hello '||rcp.given_name||E',\n\n'||sname||E' asks you to add or update the card the school keeps on file for your payments.'
              ||E' Nothing is charged now. Open this secure link to add it on your phone or computer:\n\n'||url
              ||E'\n\nYour card details go straight to the school''s payment processor. The link works for 14 days and can be used once.'
            ELSE sname||': please add or update the card on file for your payments (nothing is charged now). '||url||' (works for 14 days)' END,
          'QUEUED',actor,actor,'PAY_CARD_LINK',l.id,CASE ch WHEN 'EMAIL' THEN left('Update your card on file with '||sname,150) END)
        RETURNING id INTO msg;
    END IF;
    deliveries:=deliveries||jsonb_build_array(jsonb_build_object('channel',ch,'outcome',outcome,'messageId',msg));
  END LOOP;
  PERFORM hon.school_pay_method_record(actor,p_payer,'CARD_LINK',l.id,l.version,'CARD_LINK_SENT','school_pay.card_link.send',NULL,
    hon.school_pay_card_link_json(l)||jsonb_build_object('replacedLinkId',replaced,'deliveries',deliveries),p_request,p_correlation);
  result:=jsonb_build_object('link',hon.school_pay_card_link_json(l),'replacedLinkId',replaced,'deliveries',deliveries);
  RETURN hon.school_pay_method_complete(p_subject,p_key,actor,result);
END $$;

-- ---------- public entry points (no account; the token is the only key) ----------
-- What a link shows; NULL for an unknown token or a suspended school. A link that is not open shows only its state and the
-- school name. The first read marks the link as opened.
CREATE FUNCTION hon.read_school_pay_card_link(p_token text) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE l hon.school_pay_card_links; sname text; m hon.school_pay_methods%ROWTYPE;
BEGIN
  l:=hon.school_pay_card_link_open(p_token,true);
  IF l.id IS NULL THEN RETURN NULL; END IF;
  SELECT s.name INTO sname FROM hon.schools s WHERE s.id=l.school_id AND s.organization_id=l.organization_id;
  IF l.state<>'OPEN' OR l.expires_at<=clock_timestamp() THEN
    RETURN jsonb_build_object('state',hon.school_pay_card_link_json(l)->>'state','schoolName',sname); END IF;
  SELECT * INTO m FROM hon.school_pay_methods x WHERE x.billing_account_id=l.billing_account_id AND x.is_default AND x.status='ACTIVE';
  RETURN jsonb_build_object('state','OPEN','schoolName',sname,
    'payerGivenName',(SELECT p.given_name FROM hon.people p WHERE p.id=l.recipient_person_id),
    'expiresAt',hon.school_pay_instant(l.expires_at),
    'available',hon.school_pay_card_link_connection(l.organization_id,l.school_id) IS NOT NULL,
    'currentMethod',CASE WHEN m.id IS NULL THEN NULL ELSE jsonb_build_object('kind',m.kind,'brand',m.brand,'last4',m.last4,
      'expMonth',m.exp_month,'expYear',m.exp_year) END);
END $$;

-- For the API only (never returned to a browser): where to open the processor's card page for an open link.
CREATE FUNCTION hon.read_school_pay_card_link_target(p_token text) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE l hon.school_pay_card_links; c hon.school_pay_connections%ROWTYPE;
BEGIN
  l:=hon.school_pay_card_link_open(p_token,false);
  IF l.id IS NULL OR l.state<>'OPEN' OR l.expires_at<=clock_timestamp() THEN RETURN NULL; END IF;
  -- Out of starts: answered before the API calls the processor, so no orphan processor sessions are made.
  IF l.setup_starts>=5 THEN RETURN jsonb_build_object('available',false,'limit',true); END IF;
  SELECT * INTO c FROM hon.school_pay_connections x WHERE x.id=hon.school_pay_card_link_connection(l.organization_id,l.school_id);
  IF NOT FOUND THEN RETURN jsonb_build_object('available',false); END IF;
  RETURN jsonb_build_object('available',true,'billingAccountId',l.billing_account_id,'connectionId',c.id,'providerCode',c.provider_code,
    'mode',c.mode,'accountRef',c.provider_account_ref,
    'customerRef',(SELECT k.provider_customer_ref FROM hon.school_pay_customers k WHERE k.connection_id=c.id AND k.billing_account_id=l.billing_account_id));
END $$;

-- Record the processor card page the API opened. Input: exactly {connectionId, consentTextVersion, customerRef, setupId,
-- setupRef, setupStateHash}. Returns {outcome: STARTED | GONE | LIMIT | CHANGED | INVALID, setupId?}.
CREATE FUNCTION hon.start_school_pay_card_link_setup(p_token text,p jsonb,p_request uuid) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE svc constant uuid:='00000000-0000-4000-8000-000000000788'; l hon.school_pay_card_links; c hon.school_pay_connections%ROWTYPE;
  k hon.school_pay_customers%ROWTYPE; s hon.school_pay_method_setups%ROWTYPE; old hon.school_pay_method_setups%ROWTYPE; prior jsonb; conn uuid;
BEGIN
  IF p_request IS NULL OR jsonb_typeof(p) IS DISTINCT FROM 'object'
    OR (SELECT array_agg(x ORDER BY x) FROM jsonb_object_keys(p) x) IS DISTINCT FROM ARRAY['connectionId','consentTextVersion','customerRef','setupId','setupRef','setupStateHash']
    OR jsonb_typeof(p->'connectionId') IS DISTINCT FROM 'string' OR p->>'connectionId' !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
    OR jsonb_typeof(p->'setupId') IS DISTINCT FROM 'string' OR p->>'setupId' !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
    OR jsonb_typeof(p->'consentTextVersion') IS DISTINCT FROM 'string' OR p->>'consentTextVersion' !~ '^[a-z0-9][a-z0-9._-]{0,39}$'
    OR jsonb_typeof(p->'customerRef') IS DISTINCT FROM 'string' OR p->>'customerRef' !~ '^[A-Za-z0-9_:-]{3,100}$'
    OR jsonb_typeof(p->'setupRef') IS DISTINCT FROM 'string' OR p->>'setupRef' !~ '^[A-Za-z0-9_:-]{3,100}$'
    OR jsonb_typeof(p->'setupStateHash') IS DISTINCT FROM 'string' OR p->>'setupStateHash' !~ '^[0-9a-f]{64}$' THEN
    RETURN jsonb_build_object('outcome','INVALID'); END IF;
  l:=hon.school_pay_card_link_open(p_token,true);
  IF l.id IS NULL OR l.state<>'OPEN' OR l.expires_at<=clock_timestamp() THEN RETURN jsonb_build_object('outcome','GONE'); END IF;
  IF l.setup_starts>=5 THEN RETURN jsonb_build_object('outcome','LIMIT'); END IF;
  PERFORM 1 FROM hon.principals WHERE id=svc AND principal_type='SYSTEM_SERVICE' AND user_id IS NULL AND is_active FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'SCHOOL_PAY_METHOD_FORBIDDEN' USING ERRCODE='42501'; END IF;
  PERFORM 1 FROM hon.billing_accounts b WHERE b.id=l.billing_account_id FOR NO KEY UPDATE;
  conn:=hon.school_pay_card_link_connection(l.organization_id,l.school_id);
  IF conn IS NULL OR conn<>(p->>'connectionId')::uuid THEN RETURN jsonb_build_object('outcome','CHANGED'); END IF;
  SELECT * INTO c FROM hon.school_pay_connections x WHERE x.id=conn FOR SHARE;
  SELECT * INTO k FROM hon.school_pay_customers x WHERE x.connection_id=conn AND x.billing_account_id=l.billing_account_id;
  IF FOUND AND k.provider_customer_ref<>p->>'customerRef' THEN RETURN jsonb_build_object('outcome','CHANGED'); END IF;
  IF NOT FOUND THEN
    IF EXISTS(SELECT 1 FROM hon.school_pay_customers x WHERE x.connection_id=conn AND x.provider_customer_ref=p->>'customerRef') THEN
      RETURN jsonb_build_object('outcome','CHANGED'); END IF;
    INSERT INTO hon.school_pay_customers(organization_id,school_id,connection_id,billing_account_id,provider_customer_ref,created_by_principal_id)
      VALUES(l.organization_id,l.school_id,conn,l.billing_account_id,p->>'customerRef',svc) RETURNING * INTO k;
  END IF;
  IF EXISTS(SELECT 1 FROM hon.school_pay_method_setups x WHERE x.id=(p->>'setupId')::uuid)
    OR EXISTS(SELECT 1 FROM hon.school_pay_method_setups x WHERE x.connection_id=conn AND x.provider_setup_ref=p->>'setupRef') THEN
    RETURN jsonb_build_object('outcome','INVALID'); END IF;
  FOR old IN SELECT * FROM hon.school_pay_method_setups x WHERE x.connection_id=conn AND x.billing_account_id=l.billing_account_id AND x.state='PENDING' FOR UPDATE LOOP
    prior:=hon.school_pay_setup_json(old);
    UPDATE hon.school_pay_method_setups SET version=version+1,state='SUPERSEDED',setup_state_hash=NULL,ended_at=clock_timestamp(),ended_by_principal_id=svc
      WHERE id=old.id RETURNING * INTO old;
    PERFORM hon.school_pay_card_link_record(l,'SETUP',old.id,old.version,'SETUP_SUPERSEDED','school_pay.method.setup_superseded',prior,hon.school_pay_setup_json(old),p_request);
  END LOOP;
  INSERT INTO hon.school_pay_method_setups(id,organization_id,school_id,connection_id,billing_account_id,customer_id,setup_state_hash,provider_setup_ref,
      method_kinds,consent_text_version,expires_at,created_by_principal_id,created_at)
    VALUES((p->>'setupId')::uuid,l.organization_id,l.school_id,conn,l.billing_account_id,k.id,p->>'setupStateHash',p->>'setupRef',ARRAY['CARD'],
      p->>'consentTextVersion',clock_timestamp()+interval '1 hour',svc,clock_timestamp()) RETURNING * INTO s;
  -- "Opened" means the payer pressed to add a card (a start), not that a mail scanner or link preview fetched the page.
  UPDATE hon.school_pay_card_links SET setup_starts=setup_starts+1,first_opened_at=coalesce(first_opened_at,clock_timestamp()),version=version+1
    WHERE id=l.id RETURNING * INTO l;
  PERFORM hon.school_pay_card_link_record(l,'SETUP',s.id,s.version,'SETUP_STARTED','school_pay.method.setup',NULL,hon.school_pay_setup_json(s),p_request);
  RETURN jsonb_build_object('outcome','STARTED','setupId',s.id);
END $$;

-- For the API only: the processor references of one setup of an open link, to retrieve the saved card.
CREATE FUNCTION hon.read_school_pay_card_link_setup(p_token text,p_setup uuid) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE l hon.school_pay_card_links; s hon.school_pay_method_setups%ROWTYPE; c hon.school_pay_connections%ROWTYPE;
BEGIN
  l:=hon.school_pay_card_link_open(p_token,false);
  IF l.id IS NULL OR p_setup IS NULL THEN RETURN NULL; END IF;
  IF l.state='USED' THEN RETURN jsonb_build_object('state','USED'); END IF;
  IF l.state<>'OPEN' OR l.expires_at<=clock_timestamp() THEN RETURN NULL; END IF;
  SELECT * INTO s FROM hon.school_pay_method_setups x WHERE x.id=p_setup AND x.billing_account_id=l.billing_account_id
    AND x.organization_id=l.organization_id AND x.school_id=l.school_id AND x.created_by_principal_id='00000000-0000-4000-8000-000000000788';
  IF NOT FOUND THEN RETURN NULL; END IF;
  SELECT * INTO c FROM hon.school_pay_connections x WHERE x.id=s.connection_id;
  RETURN jsonb_build_object('state',s.state,'setupId',s.id,'version',s.version,'setupRef',s.provider_setup_ref,'providerCode',c.provider_code,
    'mode',c.mode,'accountRef',c.provider_account_ref,
    'customerRef',(SELECT k.provider_customer_ref FROM hon.school_pay_customers k WHERE k.id=s.customer_id));
END $$;

-- Save the card the API retrieved from the processor. Input: exactly {observation, setupState}. Returns SAVED,
-- ALREADY_SAVED (this link already saved a card, e.g. a retry), GONE (unknown, expired or replaced), EXPIRED (the card
-- page took over an hour: start again), CHANGED (the school's payment connection changed) or INVALID.
CREATE FUNCTION hon.finish_school_pay_card_link_setup(p_token text,p_setup uuid,p jsonb,p_request uuid) RETURNS text
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,hon AS $$
DECLARE svc constant uuid:='00000000-0000-4000-8000-000000000788'; l hon.school_pay_card_links; s hon.school_pay_method_setups%ROWTYPE;
  c hon.school_pay_connections%ROWTYPE; m hon.school_pay_methods%ROWTYPE; d hon.school_pay_methods%ROWTYPE; o jsonb; prior jsonb;
BEGIN
  IF p_request IS NULL OR p_setup IS NULL THEN RETURN 'GONE'; END IF;
  l:=hon.school_pay_card_link_open(p_token,true);
  IF l.id IS NULL OR l.state='REPLACED' OR (l.state='OPEN' AND l.expires_at<=clock_timestamp()) THEN RETURN 'GONE'; END IF;
  IF l.state='USED' THEN RETURN 'ALREADY_SAVED'; END IF;
  IF jsonb_typeof(p) IS DISTINCT FROM 'object' OR (SELECT array_agg(x ORDER BY x) FROM jsonb_object_keys(p) x) IS DISTINCT FROM ARRAY['observation','setupState']
    OR jsonb_typeof(p->'setupState') IS DISTINCT FROM 'string' OR p->>'setupState' !~ '^[A-Za-z0-9_-]{32,128}$'
    OR NOT hon.school_pay_method_observation_ok(p->'observation') OR p->'observation'->>'kind'<>'CARD' THEN RETURN 'INVALID'; END IF;
  o:=p->'observation';
  PERFORM 1 FROM hon.principals WHERE id=svc AND principal_type='SYSTEM_SERVICE' AND user_id IS NULL AND is_active FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'SCHOOL_PAY_METHOD_FORBIDDEN' USING ERRCODE='42501'; END IF;
  PERFORM 1 FROM hon.billing_accounts b WHERE b.id=l.billing_account_id FOR NO KEY UPDATE;
  SELECT * INTO s FROM hon.school_pay_method_setups x WHERE x.id=p_setup AND x.billing_account_id=l.billing_account_id AND x.created_by_principal_id=svc FOR UPDATE;
  IF NOT FOUND OR s.state<>'PENDING' THEN RETURN 'GONE'; END IF;
  IF encode(sha256(convert_to(p->>'setupState','UTF8')),'hex')<>s.setup_state_hash THEN RETURN 'INVALID'; END IF;
  IF s.expires_at<=clock_timestamp() THEN RETURN 'EXPIRED'; END IF;
  IF (SELECT k.provider_customer_ref FROM hon.school_pay_customers k WHERE k.id=s.customer_id)<>o->>'customerRef' THEN RETURN 'INVALID'; END IF;
  SELECT * INTO c FROM hon.school_pay_connections x WHERE x.id=s.connection_id FOR SHARE;
  IF c.state<>'CONNECTED_ACTIVE' OR NOT (c.capabilities->>'storedCard')::boolean OR c.mode<>hon.school_pay_program_mode() THEN RETURN 'CHANGED'; END IF;
  IF EXISTS(SELECT 1 FROM hon.school_pay_methods x WHERE x.connection_id=s.connection_id AND x.provider_method_ref=o->>'methodRef') THEN RETURN 'INVALID'; END IF;
  -- The new card becomes the payer's default: clear the earlier default first (one default per payer).
  FOR d IN SELECT * FROM hon.school_pay_methods x WHERE x.billing_account_id=l.billing_account_id AND x.is_default FOR UPDATE LOOP
    prior:=hon.school_pay_method_json(d);
    UPDATE hon.school_pay_methods SET is_default=false,version=version+1 WHERE id=d.id RETURNING * INTO d;
    PERFORM hon.school_pay_card_link_record(l,'METHOD',d.id,d.version,'DEFAULT_CLEARED','school_pay.method.default_cleared',prior,hon.school_pay_method_json(d),p_request);
  END LOOP;
  INSERT INTO hon.school_pay_methods(organization_id,school_id,connection_id,billing_account_id,customer_id,setup_id,provider_method_ref,kind,brand,last4,
      exp_month,exp_year,is_default,consent_text_version,created_by_principal_id)
    VALUES(s.organization_id,s.school_id,s.connection_id,s.billing_account_id,s.customer_id,s.id,o->>'methodRef','CARD',o->>'brand',o->>'last4',
      (o->>'expMonth')::integer,(o->>'expYear')::integer,true,s.consent_text_version,svc) RETURNING * INTO m;
  prior:=hon.school_pay_setup_json(s);
  UPDATE hon.school_pay_method_setups SET version=version+1,state='COMPLETED',setup_state_hash=NULL,method_id=m.id,ended_at=clock_timestamp(),ended_by_principal_id=svc
    WHERE id=s.id RETURNING * INTO s;
  UPDATE hon.school_pay_card_links SET state='USED',method_id=m.id,closed_at=clock_timestamp(),version=version+1 WHERE id=l.id RETURNING * INTO l;
  PERFORM hon.school_pay_card_link_record(l,'SETUP',s.id,s.version,'SETUP_COMPLETED','school_pay.method.setup_completed',prior,hon.school_pay_setup_json(s),p_request);
  PERFORM hon.school_pay_card_link_record(l,'METHOD',m.id,m.version,'METHOD_SAVED','school_pay.method.save',NULL,hon.school_pay_method_json(m),p_request);
  RETURN 'SAVED';
END $$;

-- ---------- ACLs: private table and helpers; six runtime entry points ----------
DO $$ DECLARE r text; f text;
  entry text[]:=ARRAY['hon.read_school_pay_card_links(text,uuid)','hon.send_school_pay_card_link(text,uuid,jsonb,text,text,uuid,uuid)',
    'hon.read_school_pay_card_link(text)','hon.read_school_pay_card_link_target(text)','hon.start_school_pay_card_link_setup(text,jsonb,uuid)',
    'hon.read_school_pay_card_link_setup(text,uuid)','hon.finish_school_pay_card_link_setup(text,uuid,jsonb,uuid)'];
  fns text[]:=ARRAY['hon.guard_school_pay_card_link()','hon.school_pay_card_link_json(hon.school_pay_card_links)','hon.school_pay_card_link_connection(uuid,uuid)',
    'hon.school_pay_card_link_open(text,boolean)',
    'hon.school_pay_card_link_record(hon.school_pay_card_links,text,uuid,integer,text,text,jsonb,jsonb,uuid)'];
BEGIN
  REVOKE ALL ON TABLE hon.school_pay_card_links FROM PUBLIC;
  FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker','hon_communication_worker') LOOP
    EXECUTE format('REVOKE ALL ON TABLE hon.school_pay_card_links FROM %I',r); END LOOP;
  FOREACH f IN ARRAY fns||entry LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC',f);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_outbox_worker','hon_communication_worker') LOOP
      EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I',f,r); END LOOP;
  END LOOP;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='hon_runtime') THEN
    FOREACH f IN ARRAY entry LOOP EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO hon_runtime',f); END LOOP;
  END IF;
END $$;

COMMIT;
