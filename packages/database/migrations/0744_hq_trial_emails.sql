BEGIN;
-- Trial emails to new schools (TE1, marketing plan 2026-12-04, docs/architecture/HQ_TRIAL_EMAILS.md).
--   TE1  Five HQ emails per trial school, counted from the trial start: DAY0 welcome, DAY2 bring your students, DAY5 your
--        first follow-up, DAY10 what HON did for you, DAY13 choose a plan. Each shows the school's own counts at send time
--        (never names), in the founding owner's language (personal > school default > English).
--   TE2  One HQ switch, off by default; only the HQ owner turns it on or off (versioned, idempotent, audited). While off
--        nothing is written. A step more than 36 hours late is recorded SKIPPED LATE and never sent.
--   TE3  The communication worker queues due steps: one QUEUED hon.hq_messages row (purpose ONBOARDING, EMAIL, subject,
--        trial_email_step) and one delivery per reachable owner, so consent, opt-out, receipts and retries are the 0281
--        path unchanged. Each (trial, school, step) is recorded once: QUEUED or SKIPPED (LATE, PAID, ENDED, INACTIVE,
--        NO_RECIPIENT). DAY10 and DAY13 skip a school whose organization already has a HON OS subscription.
--   TE4  HQ people holding ONBOARDING read the switch, previews in EN/KO/ES with sample counts and the last 100 records.
--        The runtime gains no table privilege, only EXECUTE on the read and the switch; the worker only on the queue.
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = current_user AND (rolsuper OR rolbypassrls)
    AND rolname NOT IN ('hon_runtime','anon','authenticated','service_role')) THEN
    RAISE EXCEPTION 'Trusted migration owner required'; END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'hon_runtime'
    AND (rolsuper OR rolbypassrls OR rolcreaterole OR rolcreatedb OR rolinherit OR rolreplication)) THEN
    RAISE EXCEPTION 'Restricted runtime required'; END IF;
  IF to_regprocedure('hon.send_hq_blast(text,jsonb,uuid,uuid,uuid)') IS NULL OR to_regprocedure('hon.hon_os_trial_live(uuid,timestamptz)') IS NULL
    OR to_regclass('hon.school_language_defaults') IS NULL OR to_regclass('hon.hon_conversation_turns') IS NULL THEN
    RAISE EXCEPTION '0744 requires 0171, 0199, 0246, 0281 and 0712'; END IF;
END $$;

-- ---------- tables ----------
CREATE TABLE hon.hq_trial_email_settings (
  id smallint PRIMARY KEY CHECK (id = 1),
  enabled boolean NOT NULL,
  version integer NOT NULL CHECK (version >= 1),
  updated_by uuid REFERENCES hon.principals(id),
  updated_at timestamptz NOT NULL,
  CHECK (NOT enabled OR updated_by IS NOT NULL)
);
INSERT INTO hon.hq_trial_email_settings (id, enabled, version, updated_by, updated_at) VALUES (1, false, 1, NULL, clock_timestamp());

CREATE TABLE hon.hq_trial_email_requests (
  actor_principal_id uuid NOT NULL REFERENCES hon.principals(id),
  idempotency_key uuid NOT NULL,
  fingerprint text NOT NULL CHECK (fingerprint ~ '^[a-f0-9]{64}$'),
  request_id uuid NOT NULL,
  correlation_id uuid NOT NULL,
  enabled boolean NOT NULL,
  version integer NOT NULL CHECK (version >= 1),
  response jsonb NOT NULL CHECK (jsonb_typeof(response) = 'object'),
  occurred_at timestamptz NOT NULL,
  PRIMARY KEY (actor_principal_id, idempotency_key)
);

CREATE TABLE hon.hq_trial_emails (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  enrollment_id uuid NOT NULL REFERENCES hon.hon_os_trial_enrollments(id),
  organization_id uuid NOT NULL,
  school_id uuid NOT NULL,
  step text NOT NULL CHECK (step IN ('DAY0','DAY2','DAY5','DAY10','DAY13')),
  due_at timestamptz NOT NULL,
  status text NOT NULL CHECK (status IN ('QUEUED','SKIPPED')),
  skip_reason text CHECK (skip_reason IN ('LATE','PAID','ENDED','INACTIVE','NO_RECIPIENT')),
  language text NOT NULL CHECK (language IN ('en','ko','es')),
  facts jsonb NOT NULL CHECK (jsonb_typeof(facts) = 'object'),
  message_id uuid,
  recipient_count integer NOT NULL CHECK (recipient_count BETWEEN 0 AND 100),
  created_at timestamptz NOT NULL,
  FOREIGN KEY (school_id, organization_id) REFERENCES hon.schools(id, organization_id),
  FOREIGN KEY (message_id, organization_id, school_id) REFERENCES hon.hq_messages(id, organization_id, school_id),
  UNIQUE (enrollment_id, school_id, step),
  CHECK ((status = 'QUEUED') = (message_id IS NOT NULL)),
  CHECK ((status = 'SKIPPED') = (skip_reason IS NOT NULL)),
  CHECK (status = 'SKIPPED' OR recipient_count >= 1),
  CHECK (created_at >= due_at)
);
CREATE INDEX hq_trial_emails_created_idx ON hon.hq_trial_emails (created_at DESC, id DESC);

CREATE TRIGGER immutable BEFORE UPDATE OR DELETE ON hon.hq_trial_email_requests FOR EACH ROW EXECUTE FUNCTION hon.guard_hq_communication_evidence();
CREATE TRIGGER immutable BEFORE UPDATE OR DELETE ON hon.hq_trial_emails FOR EACH ROW EXECUTE FUNCTION hon.guard_hq_communication_evidence();

CREATE FUNCTION hon.guard_hq_trial_email_settings() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, hon AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND NEW.id = OLD.id AND NEW.version = OLD.version + 1 AND NEW.updated_by IS NOT NULL
    AND NEW.updated_at >= OLD.updated_at THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'HQ_COMMUNICATION_RECORD_IMMUTABLE' USING ERRCODE = '42501';
END $$;
CREATE TRIGGER guarded BEFORE INSERT OR UPDATE OR DELETE ON hon.hq_trial_email_settings FOR EACH ROW EXECUTE FUNCTION hon.guard_hq_trial_email_settings();

DO $$ DECLARE t text; BEGIN
  FOREACH t IN ARRAY ARRAY['hq_trial_email_settings','hq_trial_email_requests','hq_trial_emails'] LOOP
    EXECUTE format('CREATE TRIGGER no_truncate BEFORE TRUNCATE ON hon.%I FOR EACH STATEMENT EXECUTE FUNCTION hon.guard_hq_communication_evidence()', t);
    EXECUTE format('ALTER TABLE hon.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE hon.%I FORCE ROW LEVEL SECURITY', t);
  END LOOP;
END $$;

-- ---------- hq_messages: the trial email shape ----------
ALTER TABLE hon.hq_messages ADD COLUMN trial_email_step text CHECK (trial_email_step IN ('DAY0','DAY2','DAY5','DAY10','DAY13'));
ALTER TABLE hon.hq_messages DROP CONSTRAINT hq_messages_blast_shape;
ALTER TABLE hon.hq_messages ADD CONSTRAINT hq_messages_blast_shape CHECK (
  (blast_id IS NULL AND trial_email_step IS NULL AND subject IS NULL AND purpose <> 'ANNOUNCEMENT')
  OR (blast_id IS NOT NULL AND trial_email_step IS NULL AND (channel = 'EMAIL') = (subject IS NOT NULL)
    AND purpose IN ('ANNOUNCEMENT','SUPPORT','ONBOARDING'))
  OR (blast_id IS NULL AND trial_email_step IS NOT NULL AND channel = 'EMAIL' AND subject IS NOT NULL AND purpose = 'ONBOARDING'));

-- The HQ messages projection gains trialEmailStep (null for every other message), so the HQ inbox shows trial emails.
CREATE OR REPLACE FUNCTION hon.hq_message_json(m hon.hq_messages) RETURNS jsonb
LANGUAGE sql STABLE SET search_path = pg_catalog, hon AS $$
  SELECT jsonb_build_object('messageId', m.id, 'organizationId', m.organization_id,
    'organizationDisplayName', left((SELECT o.display_name FROM hon.organizations o WHERE o.id = m.organization_id), 300),
    'schoolId', m.school_id, 'schoolDisplayName', left((SELECT s.name FROM hon.schools s WHERE s.id = m.school_id), 300),
    'purpose', m.purpose, 'channel', m.channel, 'content', m.content, 'supportCaseId', m.support_case_id, 'status', m.status,
    'recipientCount', m.recipient_count, 'createdBy', hon.hq_communication_person_json(m.created_by), 'createdAt', hon.saas_ts(m.created_at),
    'queuedAt', hon.saas_ts(m.queued_at), 'cancelledAt', hon.saas_ts(m.cancelled_at), 'updatedAt', hon.saas_ts(m.updated_at),
    'version', m.version, 'subject', m.subject, 'blastId', m.blast_id, 'trialEmailStep', m.trial_email_step,
    'deliverySummary', (SELECT jsonb_build_object(
      'pending', count(*) FILTER (WHERE d.status IN ('PENDING','SENDING')), 'accepted', count(*) FILTER (WHERE d.status = 'ACCEPTED'),
      'delivered', count(*) FILTER (WHERE d.status = 'DELIVERED'), 'suppressed', count(*) FILTER (WHERE d.status = 'SUPPRESSED'),
      'failed', count(*) FILTER (WHERE d.status IN ('FAILED','BOUNCED')), 'unknown', count(*) FILTER (WHERE d.status = 'UNKNOWN'))
      FROM hon.hq_message_deliveries d WHERE d.message_id = m.id))
$$;
REVOKE ALL ON FUNCTION hon.hq_message_json(hon.hq_messages) FROM PUBLIC;

-- ---------- facts and words ----------
-- Counts only, from the school's real records at send time. "since" counts start at the trial start.
CREATE FUNCTION hon.hq_trial_email_facts(p_org uuid, p_school uuid, p_since timestamptz, p_at timestamptz) RETURNS jsonb
LANGUAGE sql STABLE SET search_path = pg_catalog, hon AS $$
  SELECT jsonb_build_object(
    'programs', (SELECT count(*) FROM hon.programs WHERE organization_id = p_org AND school_id = p_school AND status = 'SCHEDULED'),
    -- Repeating classes; a school with none yet counts its upcoming one-off sessions instead.
    'classes', coalesce(nullif((SELECT count(*) FROM hon.class_series WHERE organization_id = p_org AND school_id = p_school AND status = 'ACTIVE'), 0),
      (SELECT count(*) FROM hon.class_sessions WHERE organization_id = p_org AND school_id = p_school AND status = 'SCHEDULED' AND ends_at > p_at)),
    'plans', (SELECT count(*) FROM hon.membership_plans m JOIN hon.membership_plan_versions v ON v.plan_id = m.id AND v.version = m.current_version
      WHERE m.organization_id = p_org AND m.school_id = p_school AND v.availability = 'AVAILABLE'),
    'students', (SELECT count(*) FROM hon.student_profiles WHERE organization_id = p_org AND school_id = p_school AND status = 'ACTIVE'),
    'leads', (SELECT count(*) FROM hon.crm_leads WHERE organization_id = p_org AND school_id = p_school AND status <> 'ARCHIVED'),
    'trialClasses', (SELECT count(*) FROM hon.crm_appointments WHERE organization_id = p_org AND school_id = p_school
      AND status IN ('SCHEDULED','COMPLETED')),
    'newLeads', (SELECT count(*) FROM hon.crm_leads WHERE organization_id = p_org AND school_id = p_school AND created_at >= p_since),
    'checkIns', (SELECT count(*) FROM hon.attendance_records WHERE organization_id = p_org AND school_id = p_school
      AND status IN ('PRESENT','LATE','MAKEUP') AND recorded_at >= p_since),
    'messagesSent', (SELECT count(*) FROM hon.communication_deliveries WHERE organization_id = p_org AND school_id = p_school
      AND status IN ('ACCEPTED','DELIVERED') AND created_at >= p_since),
    'questions', (SELECT count(*) FROM hon.hon_conversation_turns WHERE organization_id = p_org AND school_id = p_school
      AND created_at >= p_since))
$$;

-- One email: {subject, body}. p_facts holds the counts above; p_end is the trial end as a date in the school's zone.
CREATE FUNCTION hon.hq_trial_email_render(p_step text, p_lang text, p_school text, p_facts jsonb, p_end date) RETURNS jsonb
LANGUAGE plpgsql IMMUTABLE SET search_path = pg_catalog AS $$
DECLARE n jsonb := p_facts; s text; b text; lines text[] := ARRAY[]::text[]; nxt text; d text;
  programs bigint := (n->>'programs')::bigint; classes bigint := (n->>'classes')::bigint; plans bigint := (n->>'plans')::bigint;
  students bigint := (n->>'students')::bigint; leads bigint := (n->>'leads')::bigint; trials bigint := (n->>'trialClasses')::bigint;
  newleads bigint := (n->>'newLeads')::bigint; checkins bigint := (n->>'checkIns')::bigint; sent bigint := (n->>'messagesSent')::bigint;
  questions bigint := (n->>'questions')::bigint;
BEGIN
  IF p_lang NOT IN ('en','ko','es') OR p_step NOT IN ('DAY0','DAY2','DAY5','DAY10','DAY13') OR p_school IS NULL THEN
    RAISE EXCEPTION 'INVALID_SAAS_INPUT' USING ERRCODE = '22023'; END IF;
  d := CASE p_lang WHEN 'ko' THEN to_char(p_end, 'YYYY"년" FMMM"월" FMDD"일"') WHEN 'es' THEN to_char(p_end, 'FMDD/MM/YYYY')
    ELSE to_char(p_end, 'FMMonth FMDD, YYYY') END;

  IF p_step = 'DAY0' THEN
    nxt := CASE WHEN programs = 0 THEN 'PROGRAM' WHEN classes = 0 THEN 'CLASS' WHEN plans = 0 THEN 'PLAN' ELSE 'STUDENTS' END;
    IF p_lang = 'ko' THEN
      s := 'HON OS에 오신 것을 환영합니다, ' || p_school;
      b := '안녕하세요,' || E'\n\n' || p_school || '의 14일 무료 체험이 시작되었습니다. 체험이 끝나도 자동으로 결제되지 않습니다.' || E'\n\n'
        || '지금까지 설정된 내용:' || E'\n' || '- 프로그램: ' || programs || '개' || E'\n' || '- 시간표의 수업: ' || classes || '개' || E'\n'
        || '- 회원 플랜: ' || plans || '개' || E'\n\n' || '다음 단계: ' || CASE nxt
          WHEN 'PROGRAM' THEN '첫 프로그램을 만드세요 (설정 > 프로그램).'
          WHEN 'CLASS' THEN '시간표에 첫 수업을 추가하세요 (캘린더).'
          WHEN 'PLAN' THEN '첫 회원 플랜을 만드세요 (회원 플랜).'
          ELSE '학생과 가족을 HON으로 옮기세요 (학생 > 가져오기).' END;
    ELSIF p_lang = 'es' THEN
      s := 'Bienvenido a HON OS, ' || p_school;
      b := 'Hola,' || E'\n\n' || 'La prueba gratuita de 14 días de ' || p_school || ' ha comenzado. Al terminar no se cobra nada automáticamente.' || E'\n\n'
        || 'Lo que ya está listo:' || E'\n' || '- Programas: ' || programs || E'\n' || '- Clases en el horario: ' || classes || E'\n'
        || '- Planes de membresía: ' || plans || E'\n\n' || 'Siguiente paso: ' || CASE nxt
          WHEN 'PROGRAM' THEN 'cree su primer programa (Configuración > Programas).'
          WHEN 'CLASS' THEN 'agregue su primera clase al horario (Calendario).'
          WHEN 'PLAN' THEN 'cree su primer plan de membresía (Planes de membresía).'
          ELSE 'traiga a sus estudiantes y familias a HON (Estudiantes > Importar).' END;
    ELSE
      s := 'Welcome to HON OS, ' || p_school;
      b := 'Hi,' || E'\n\n' || p_school || '''s 14-day free trial has started. Nothing is charged automatically when it ends.' || E'\n\n'
        || 'Set up so far:' || E'\n' || '- Programs: ' || programs || E'\n' || '- Classes on the schedule: ' || classes || E'\n'
        || '- Membership plans: ' || plans || E'\n\n' || 'Next step: ' || CASE nxt
          WHEN 'PROGRAM' THEN 'create your first program (Settings > Programs).'
          WHEN 'CLASS' THEN 'add your first class to the schedule (Calendar).'
          WHEN 'PLAN' THEN 'create your first membership plan (Membership plans).'
          ELSE 'bring your students and families into HON (Students > Import).' END;
    END IF;

  ELSIF p_step = 'DAY2' THEN
    IF p_lang = 'ko' THEN
      s := '학생들을 HON으로 옮기세요';
      b := '안녕하세요,' || E'\n\n' || CASE WHEN students = 0
        THEN p_school || '에는 아직 HON에 학생이 없습니다. 학생 > 가져오기에서 CSV 파일(기존 프로그램이나 스프레드시트에서 내보낸 파일)을 올리면 HON이 열을 맞춰 줍니다. 원하시면 이 이메일에 답장해 주세요. 통화로 함께 옮겨 드립니다.'
        ELSE p_school || '의 학생 ' || students || '명이 HON에 있습니다. 다음 단계: 첫 상담 문의(리드)를 추가하거나 웹사이트 문의 양식을 켜세요.' END;
    ELSIF p_lang = 'es' THEN
      s := 'Traiga a sus estudiantes a HON';
      b := 'Hola,' || E'\n\n' || CASE WHEN students = 0
        THEN p_school || ' todavía no tiene estudiantes en HON. En Estudiantes > Importar puede subir un archivo CSV (exportado de su sistema anterior o de una hoja de cálculo) y HON ordena las columnas. Si lo prefiere, responda a este correo y lo hacemos juntos en una llamada.'
        ELSE p_school || ' ya tiene ' || students || ' estudiantes en HON. Siguiente paso: agregue su primer prospecto o active el formulario de su sitio web.' END;
    ELSE
      s := 'Bring your students over';
      b := 'Hi,' || E'\n\n' || CASE WHEN students = 0
        THEN p_school || ' has no students in HON yet. In Students > Import you can upload a CSV file (exported from your old system or a spreadsheet) and HON lines up the columns. If you prefer, reply to this email and we will move them with you on a call.'
        ELSE p_school || ' has ' || students || ' students in HON. Next step: add your first lead or turn on your website form.' END;
    END IF;

  ELSIF p_step = 'DAY5' THEN
    IF p_lang = 'ko' THEN
      s := '첫 후속 연락';
      b := '안녕하세요,' || E'\n\n' || p_school || '의 현재 상황:' || E'\n' || '- 리드: ' || leads || '명' || E'\n'
        || '- 예약된 체험 수업: ' || trials || '개' || E'\n' || '- 체험 시작 후 보낸 메시지: ' || sent || '개' || E'\n\n'
        || CASE WHEN leads = 0 THEN '리드 > 리드 추가에서 첫 문의를 입력하거나 웹사이트 문의 양식을 켜세요. 문의가 들어오면 Chad가 후속 메시지 초안을 만들고, 승인하시면 보냅니다.'
          ELSE '리드 화면에서 아직 연락하지 않은 문의를 확인하세요. Chad가 후속 메시지 초안을 만들고, 승인하시면 보냅니다.' END;
    ELSIF p_lang = 'es' THEN
      s := 'Su primer seguimiento';
      b := 'Hola,' || E'\n\n' || 'Así va ' || p_school || ':' || E'\n' || '- Prospectos: ' || leads || E'\n'
        || '- Clases de prueba reservadas: ' || trials || E'\n' || '- Mensajes enviados desde el inicio de la prueba: ' || sent || E'\n\n'
        || CASE WHEN leads = 0 THEN 'Agregue su primer prospecto en Prospectos > Agregar, o active el formulario de su sitio web. Cuando llegue uno, Chad prepara el mensaje de seguimiento y usted lo aprueba antes de enviarlo.'
          ELSE 'Revise en Prospectos a quién aún no ha contactado. Chad prepara el mensaje de seguimiento y usted lo aprueba antes de enviarlo.' END;
    ELSE
      s := 'Your first follow-up';
      b := 'Hi,' || E'\n\n' || 'Here is where ' || p_school || ' stands:' || E'\n' || '- Leads: ' || leads || E'\n'
        || '- Trial classes booked: ' || trials || E'\n' || '- Messages sent since your trial started: ' || sent || E'\n\n'
        || CASE WHEN leads = 0 THEN 'Add your first lead in Leads > Add lead, or turn on your website form. When one comes in, Chad drafts the follow-up and you approve it before it goes out.'
          ELSE 'Check Leads for anyone you have not contacted yet. Chad drafts the follow-up and you approve it before it goes out.' END;
    END IF;

  ELSIF p_step = 'DAY10' THEN
    IF p_lang = 'ko' THEN
      s := '이번 체험 기간 HON이 한 일';
      IF checkins > 0 THEN lines := lines || ('- 출석 체크: ' || checkins || '회'); END IF;
      IF sent > 0 THEN lines := lines || ('- 보낸 메시지: ' || sent || '개'); END IF;
      IF questions > 0 THEN lines := lines || ('- HON과 AI 팀에게 한 질문: ' || questions || '개'); END IF;
      IF newleads > 0 THEN lines := lines || ('- 새 리드: ' || newleads || '명'); END IF;
      b := '안녕하세요,' || E'\n\n' || CASE WHEN cardinality(lines) = 0
        THEN p_school || '은(는) 체험을 시작한 뒤 아직 HON에 기록된 활동이 없습니다. 바쁘셨다면 이 이메일에 답장해 주세요. 남은 기간 동안 무엇부터 하면 좋을지 함께 정해 드립니다.'
        ELSE p_school || '의 체험 시작 이후 기록:' || E'\n' || array_to_string(lines, E'\n') || E'\n\n' || '체험은 ' || d || '에 끝납니다.' END;
    ELSIF p_lang = 'es' THEN
      s := 'Lo que HON hizo por usted';
      IF checkins > 0 THEN lines := lines || ('- Asistencias registradas: ' || checkins); END IF;
      IF sent > 0 THEN lines := lines || ('- Mensajes enviados: ' || sent); END IF;
      IF questions > 0 THEN lines := lines || ('- Preguntas a HON y al equipo de IA: ' || questions); END IF;
      IF newleads > 0 THEN lines := lines || ('- Nuevos prospectos: ' || newleads); END IF;
      b := 'Hola,' || E'\n\n' || CASE WHEN cardinality(lines) = 0
        THEN p_school || ' todavía no tiene actividad registrada en HON desde que empezó la prueba. Si ha estado ocupado, responda a este correo y le ayudamos a decidir qué hacer primero en los días que quedan.'
        ELSE 'Desde que ' || p_school || ' empezó la prueba:' || E'\n' || array_to_string(lines, E'\n') || E'\n\n' || 'Su prueba termina el ' || d || '.' END;
    ELSE
      s := 'What HON did for you';
      IF checkins > 0 THEN lines := lines || ('- Check-ins recorded: ' || checkins); END IF;
      IF sent > 0 THEN lines := lines || ('- Messages sent: ' || sent); END IF;
      IF questions > 0 THEN lines := lines || ('- Questions asked to HON and the AI team: ' || questions); END IF;
      IF newleads > 0 THEN lines := lines || ('- New leads: ' || newleads); END IF;
      b := 'Hi,' || E'\n\n' || CASE WHEN cardinality(lines) = 0
        THEN p_school || ' has no activity recorded in HON since the trial started. If you have been busy, reply to this email and we will help you pick what to do first in the days that are left.'
        ELSE 'Since ' || p_school || ' started the trial:' || E'\n' || array_to_string(lines, E'\n') || E'\n\n' || 'Your trial ends ' || d || '.' END;
    END IF;

  ELSE -- DAY13
    IF p_lang = 'ko' THEN
      s := '체험이 ' || d || '에 끝납니다. 플랜을 선택하세요';
      b := '안녕하세요,' || E'\n\n' || p_school || '의 무료 체험이 ' || d || '에 끝납니다. 자동으로 결제되지 않으므로, 계속 사용하시려면 HON OS의 설정 > 플랜에서 월간 또는 연간 플랜을 선택해 주세요.' || E'\n\n'
        || '- 학생 ' || students || '명, 리드 ' || leads || '명, 프로그램 ' || programs || '개가 HON에 있습니다. 플랜을 선택하면 그대로 유지됩니다.' || E'\n'
        || '- 첫 HON 플랜 결제는 30일 동안 이유를 묻지 않고 전액 환불됩니다.' || E'\n\n' || '궁금한 점이 있으면 이 이메일에 답장해 주세요.';
    ELSIF p_lang = 'es' THEN
      s := 'Su prueba termina el ' || d || ': elija un plan';
      b := 'Hola,' || E'\n\n' || 'La prueba gratuita de ' || p_school || ' termina el ' || d || '. No se cobra nada automáticamente: para seguir usando HON OS, elija el plan mensual o anual en Configuración > Plan.' || E'\n\n'
        || '- ' || students || ' estudiantes, ' || leads || ' prospectos y ' || programs || ' programas están en HON. Al elegir un plan todo se queda como está.' || E'\n'
        || '- Su primer pago de un plan HON tiene 30 días de reembolso total, sin preguntas.' || E'\n\n' || 'Si tiene preguntas, responda a este correo.';
    ELSE
      s := 'Your trial ends ' || d || ': choose a plan';
      b := 'Hi,' || E'\n\n' || p_school || '''s free trial ends ' || d || '. Nothing is charged automatically: to keep using HON OS, choose monthly or yearly in Settings > Plan.' || E'\n\n'
        || '- ' || students || ' students, ' || leads || ' leads and ' || programs || ' programs are in HON. Choosing a plan keeps everything as it is.' || E'\n'
        || '- Your first HON plan payment has a 30-day, no-questions-asked full refund.' || E'\n\n' || 'Questions? Just reply to this email.';
    END IF;
  END IF;
  RETURN jsonb_build_object('subject', left(s, 300), 'body', b);
END $$;

-- The language of a trial school's emails: the founding owner's own choice, else the school default, else English.
CREATE FUNCTION hon.hq_trial_email_language(p_enrolled_by uuid, p_school uuid) RETURNS text
LANGUAGE sql STABLE SET search_path = pg_catalog, hon AS $$
  SELECT coalesce(
    (SELECT l.language FROM hon.principals p JOIN hon.user_language_preferences l ON l.user_id = p.user_id WHERE p.id = p_enrolled_by),
    (SELECT d.language FROM hon.school_language_defaults d WHERE d.school_id = p_school), 'en')
$$;

-- ---------- worker: queue due steps ----------
CREATE FUNCTION hon.queue_due_hq_trial_emails(p_limit integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, hon AS $$
DECLARE cfg hon.hq_trial_email_settings%ROWTYPE; at timestamptz := clock_timestamp(); r record; v_reason text; v_lang text;
  v_facts jsonb; v_mail jsonb; m hon.hq_messages%ROWTYPE; d hon.hq_message_deliveries%ROWTYPE; own record; n_reach integer;
  n_queued integer := 0; n_skipped integer := 0; v_school text;
BEGIN
  IF p_limit IS NULL OR p_limit < 1 OR p_limit > 200 THEN RAISE EXCEPTION 'Trial email limit must be between 1 and 200.' USING ERRCODE = '22023'; END IF;
  IF NOT pg_try_advisory_xact_lock(hashtextextended('hq-trial-emails', 0)) THEN
    RETURN jsonb_build_object('queued', 0, 'skipped', 0, 'busy', true); END IF;
  SELECT * INTO cfg FROM hon.hq_trial_email_settings WHERE id = 1;
  IF NOT cfg.enabled THEN RETURN jsonb_build_object('queued', 0, 'skipped', 0, 'enabled', false); END IF;
  FOR r IN
    SELECT t.id AS enrollment_id, t.organization_id, t.starts_at, t.ends_at, t.enrolled_by_principal_id, s.id AS school_id, s.name AS school_name,
      s.timezone, s.status AS school_status, org.status AS org_status, x.step,
      t.starts_at + make_interval(days => x.offset_days) AS due_at
    FROM hon.hon_os_trial_enrollments t
    JOIN hon.organizations org ON org.id = t.organization_id
    JOIN hon.schools s ON s.organization_id = t.organization_id
    CROSS JOIN (VALUES ('DAY0',0),('DAY2',2),('DAY5',5),('DAY10',10),('DAY13',13)) x(step, offset_days)
    WHERE t.starts_at > at - interval '15 days' AND t.starts_at + make_interval(days => x.offset_days) <= at
      AND s.status <> 'ARCHIVED'
      AND NOT EXISTS (SELECT 1 FROM hon.hq_trial_emails e WHERE e.enrollment_id = t.id AND e.school_id = s.id AND e.step = x.step)
    ORDER BY t.starts_at + make_interval(days => x.offset_days), t.id, s.id
    LIMIT p_limit
  LOOP
    v_lang := hon.hq_trial_email_language(r.enrolled_by_principal_id, r.school_id);
    v_reason := CASE
      WHEN at > r.due_at + interval '36 hours' THEN 'LATE'
      WHEN r.school_status <> 'ACTIVE' OR r.org_status <> 'ACTIVE' THEN 'INACTIVE'
      WHEN r.step IN ('DAY10','DAY13') AND EXISTS (SELECT 1 FROM hon.saas_subscriptions u WHERE u.organization_id = r.organization_id
        AND u.status IN ('PENDING_ACTIVATION','IN_SERVICE')) THEN 'PAID'
      WHEN NOT hon.hon_os_trial_live(r.organization_id, at) THEN 'ENDED' END;
    v_facts := CASE WHEN v_reason IS NULL THEN hon.hq_trial_email_facts(r.organization_id, r.school_id, r.starts_at, at) ELSE '{}'::jsonb END;
    SELECT count(*) INTO n_reach FROM hon.hq_message_owner_recipients(r.school_id) x JOIN hon.users u ON u.id = x.user_id
      WHERE nullif(btrim(u.email::text), '') IS NOT NULL
        AND NOT EXISTS (SELECT 1 FROM hon.hq_contact_preferences c WHERE c.user_id = x.user_id AND c.channel = 'EMAIL' AND c.status = 'OPTED_OUT');
    IF v_reason IS NULL AND n_reach = 0 THEN v_reason := 'NO_RECIPIENT'; END IF;
    IF v_reason IS NOT NULL THEN
      INSERT INTO hon.hq_trial_emails (enrollment_id, organization_id, school_id, step, due_at, status, skip_reason, language, facts, recipient_count, created_at)
      VALUES (r.enrollment_id, r.organization_id, r.school_id, r.step, r.due_at, 'SKIPPED', v_reason, v_lang, v_facts, 0, at);
      n_skipped := n_skipped + 1;
      CONTINUE;
    END IF;
    v_school := left(btrim(r.school_name), 120);
    v_mail := hon.hq_trial_email_render(r.step, v_lang, v_school, v_facts, (r.ends_at AT TIME ZONE r.timezone)::date);
    INSERT INTO hon.hq_messages (organization_id, school_id, purpose, channel, content, subject, trial_email_step, status, recipient_count,
      created_by, created_at, queued_by, queued_at, updated_at)
    VALUES (r.organization_id, r.school_id, 'ONBOARDING', 'EMAIL', v_mail->>'body', v_mail->>'subject', r.step, 'QUEUED', least(n_reach, 100),
      cfg.updated_by, at, cfg.updated_by, at, at) RETURNING * INTO m;
    FOR own IN SELECT x.principal_id FROM hon.hq_message_owner_recipients(r.school_id) x JOIN hon.users u ON u.id = x.user_id
      WHERE nullif(btrim(u.email::text), '') IS NOT NULL
        AND NOT EXISTS (SELECT 1 FROM hon.hq_contact_preferences c WHERE c.user_id = x.user_id AND c.channel = 'EMAIL' AND c.status = 'OPTED_OUT')
      ORDER BY x.principal_id LIMIT 100 LOOP
      INSERT INTO hon.hq_message_deliveries (organization_id, school_id, message_id, recipient_principal_id, channel, next_attempt_at)
      VALUES (m.organization_id, m.school_id, m.id, own.principal_id, 'EMAIL', now()) RETURNING * INTO d;
      PERFORM hon.hq_message_delivery_evidence(d, NULL, 'hq.communication.delivery.created');
    END LOOP;
    INSERT INTO hon.hq_trial_emails (enrollment_id, organization_id, school_id, step, due_at, status, language, facts, message_id, recipient_count, created_at)
    VALUES (r.enrollment_id, r.organization_id, r.school_id, r.step, r.due_at, 'QUEUED', v_lang, v_facts, m.id, least(n_reach, 100), at);
    n_queued := n_queued + 1;
  END LOOP;
  RETURN jsonb_build_object('queued', n_queued, 'skipped', n_skipped, 'enabled', true);
END $$;

-- ---------- HQ read and switch ----------
CREATE FUNCTION hon.hq_trial_email_settings_json(c hon.hq_trial_email_settings) RETURNS jsonb
LANGUAGE sql STABLE SET search_path = pg_catalog, hon AS $$
  SELECT jsonb_build_object('enabled', c.enabled, 'version', c.version, 'updatedAt', hon.saas_ts(c.updated_at),
    'updatedBy', (SELECT left(coalesce(nullif(btrim(u.display_name), ''), 'HQ'), 80) FROM hon.principals p JOIN hon.users u ON u.id = p.user_id
      WHERE p.id = c.updated_by))
$$;

CREATE FUNCTION hon.read_hq_trial_emails(p_subject text) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, hon AS $$
DECLARE actor uuid; c hon.hq_trial_email_settings%ROWTYPE; v_previews jsonb := '[]'::jsonb; v_recent jsonb; l text; st text;
  sample jsonb := jsonb_build_object('programs', 3, 'classes', 12, 'plans', 2, 'students', 84, 'leads', 9, 'trialClasses', 4,
    'newLeads', 6, 'checkIns', 210, 'messagesSent', 37, 'questions', 5);
BEGIN
  actor := hon.require_hq_communication_actor(p_subject, 'ONBOARDING');
  SELECT * INTO c FROM hon.hq_trial_email_settings WHERE id = 1;
  FOREACH l IN ARRAY ARRAY['en','ko','es'] LOOP
    FOREACH st IN ARRAY ARRAY['DAY0','DAY2','DAY5','DAY10','DAY13'] LOOP
      v_previews := v_previews || jsonb_build_array(jsonb_build_object('step', st, 'language', l)
        || hon.hq_trial_email_render(st, l, 'Sample Martial Arts', sample, (clock_timestamp() + interval '1 day')::date));
    END LOOP;
  END LOOP;
  SELECT coalesce(jsonb_agg(jsonb_build_object('schoolId', e.school_id, 'schoolName', s.name, 'step', e.step, 'status', e.status,
      'skipReason', e.skip_reason, 'language', e.language, 'recipientCount', e.recipient_count, 'dueAt', hon.saas_ts(e.due_at),
      'createdAt', hon.saas_ts(e.created_at)) ORDER BY e.created_at DESC, e.id DESC), '[]'::jsonb) INTO v_recent
  FROM (SELECT * FROM hon.hq_trial_emails ORDER BY created_at DESC, id DESC LIMIT 100) e JOIN hon.schools s ON s.id = e.school_id;
  PERFORM hon.require_hq_communication_actor(p_subject, 'ONBOARDING');
  RETURN jsonb_build_object('settings', hon.hq_trial_email_settings_json(c), 'canChange', hon.hq_communication_is_owner(actor),
    'previews', v_previews, 'recent', v_recent);
END $$;

-- SET: {enabled, expectedVersion}. HQ owner only.
CREATE FUNCTION hon.set_hq_trial_emails(p_subject text, p_input jsonb, p_key uuid, p_request uuid, p_correlation uuid) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, hon AS $$
DECLARE actor uuid; prior hon.hq_trial_email_requests%ROWTYPE; c hon.hq_trial_email_settings%ROWTYPE; fp text; result jsonb;
  at timestamptz := clock_timestamp();
BEGIN
  actor := hon.require_hq_communication_actor(p_subject, 'OWNER');
  IF p_key IS NULL OR p_request IS NULL OR p_correlation IS NULL OR p_input IS NULL OR jsonb_typeof(p_input) <> 'object' THEN
    RAISE EXCEPTION 'INVALID_SAAS_INPUT' USING ERRCODE = '22023'; END IF;
  PERFORM hon.hq_communication_keys(p_input, ARRAY['enabled','expectedVersion']);
  IF jsonb_typeof(p_input->'enabled') IS DISTINCT FROM 'boolean' OR jsonb_typeof(p_input->'expectedVersion') IS DISTINCT FROM 'number'
    OR (p_input->>'expectedVersion') !~ '^[1-9][0-9]{0,8}$' THEN
    RAISE EXCEPTION 'INVALID_SAAS_INPUT' USING ERRCODE = '22023'; END IF;
  fp := hon.saas_fingerprint(ARRAY['hq.trial-emails.set', p_input::text]);
  IF NOT pg_try_advisory_xact_lock(hashtextextended('hq-trial-emails-set:' || actor::text || ':' || p_key::text, 0)) THEN
    RAISE EXCEPTION 'SAAS_REQUEST_IN_PROGRESS' USING ERRCODE = '55P03'; END IF;
  SELECT * INTO prior FROM hon.hq_trial_email_requests WHERE actor_principal_id = actor AND idempotency_key = p_key;
  IF FOUND THEN
    IF prior.fingerprint <> fp THEN RAISE EXCEPTION 'SAAS_KEY_REUSED' USING ERRCODE = '23505'; END IF;
    RETURN prior.response || jsonb_build_object('replayed', true);
  END IF;
  SELECT * INTO c FROM hon.hq_trial_email_settings WHERE id = 1 FOR UPDATE;
  IF c.version <> (p_input->>'expectedVersion')::integer THEN RAISE EXCEPTION 'SAAS_VERSION_CONFLICT' USING ERRCODE = '40001'; END IF;
  UPDATE hon.hq_trial_email_settings SET enabled = (p_input->>'enabled')::boolean, version = version + 1, updated_by = actor, updated_at = at
  WHERE id = 1 RETURNING * INTO c;
  result := jsonb_build_object('settings', hon.hq_trial_email_settings_json(c));
  INSERT INTO hon.hq_trial_email_requests (actor_principal_id, idempotency_key, fingerprint, request_id, correlation_id, enabled, version, response, occurred_at)
  VALUES (actor, p_key, fp, p_request, p_correlation, c.enabled, c.version, result, at);
  PERFORM hon.require_hq_communication_actor(p_subject, 'OWNER');
  RETURN result || jsonb_build_object('replayed', false);
END $$;

-- ---------- privileges ----------
DO $$ DECLARE r text; t text; f text; BEGIN
  FOREACH t IN ARRAY ARRAY['hq_trial_email_settings','hq_trial_email_requests','hq_trial_emails'] LOOP
    EXECUTE format('REVOKE ALL ON TABLE hon.%I FROM PUBLIC', t);
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_communication_worker','hon_outbox_worker','hon_automation_worker') LOOP
      EXECUTE format('REVOKE ALL ON TABLE hon.%I FROM %I', t, r);
    END LOOP;
  END LOOP;
  FOREACH f IN ARRAY ARRAY['guard_hq_trial_email_settings()','hq_trial_email_facts(uuid,uuid,timestamptz,timestamptz)',
    'hq_trial_email_render(text,text,text,jsonb,date)','hq_trial_email_language(uuid,uuid)','queue_due_hq_trial_emails(integer)',
    'hq_trial_email_settings_json(hon.hq_trial_email_settings)','read_hq_trial_emails(text)','set_hq_trial_emails(text,jsonb,uuid,uuid,uuid)'] LOOP
    EXECUTE 'REVOKE ALL ON FUNCTION hon.'||f||' FROM PUBLIC';
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('hon_runtime','anon','authenticated','service_role','hon_communication_worker','hon_outbox_worker','hon_automation_worker') LOOP
      EXECUTE 'REVOKE ALL ON FUNCTION hon.'||f||' FROM '||quote_ident(r);
    END LOOP;
  END LOOP;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'hon_runtime') THEN
    GRANT EXECUTE ON FUNCTION hon.read_hq_trial_emails(text), hon.set_hq_trial_emails(text,jsonb,uuid,uuid,uuid) TO hon_runtime;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'hon_communication_worker') THEN
    GRANT EXECUTE ON FUNCTION hon.queue_due_hq_trial_emails(integer) TO hon_communication_worker;
  END IF;
END $$;

-- ---------- self-check ----------
DO $$ BEGIN
  IF (SELECT enabled FROM hon.hq_trial_email_settings WHERE id = 1) IS DISTINCT FROM false
    OR (hon.hq_trial_email_render('DAY0','en','X',jsonb_build_object('programs',0,'classes',0,'plans',0,'students',0,'leads',0,
      'trialClasses',0,'newLeads',0,'checkIns',0,'messagesSent',0,'questions',0),'2027-01-15'::date))->>'subject' <> 'Welcome to HON OS, X'
    OR (EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'hon_runtime')
      AND (has_function_privilege('hon_runtime','hon.queue_due_hq_trial_emails(integer)','EXECUTE')
        OR has_table_privilege('hon_runtime','hon.hq_trial_emails','SELECT'))) THEN
    RAISE EXCEPTION '0744 trial email self-check failed'; END IF;
END $$;

COMMIT;
