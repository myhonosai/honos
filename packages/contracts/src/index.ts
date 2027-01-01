export * from './crm-adult-membership-draft.js';
export * from './hq-entitlement.js';
export * from './owner-launch.js';
export * from './human-work-items.js';
export * from './marketing-campaigns.js';
export * from './zernio-integration.js';
export * from './marketing-meta.js';
export * from './a2p-registration.js';
export * from './revenue-planning.js';
export * from './search.js';
export * from './staff-roles.js';
export * from './command-center.js';
export * from './health-score.js';
export * from './ai-invocation-plan.js';
export * from './curriculum-progress.js';
export * from './lead-import.js';
export * from './ai-provider.js';
export * from './ai-model-evaluation.js';
export * from './parent-billing-view.js';
export * from './parent-testing-status.js';
export * from './parent-planned-absence-history.js';
export * from './parent-planned-absence-request.js';
export * from './planned-absence-review.js';
export * from './parent-message-history.js';
export * from './attendance-policy.js';
export * from './class-session-roster.js';
export * from './school-membership-list.js';
export * from './class-session-pages.js';
export * from './crm-school-clock.js';
export * from './crm-lead-close.js';
export * from './crm-lead-create.js';
export * from './crm-lead-registration.js';
export * from './crm-lead-registration-recovery.js';
export * from './school-membership-plans.js';
export * from './school-membership-plan-setup.js';
export * from './crm-guardian-child-enrollment.js';
export * from './membership-activation.js';
export * from './crm-lead-memberships.js';
export * from './membership-date-revision.js';
export * from './kiosk.js';

export const HON_TIERS = ['ESSENTIAL', 'CORE', 'COMPLETE'] as const;
export type HonTier = (typeof HON_TIERS)[number];

export const HON_INTERFACE_THEME_IDS = ['big-button', 'modern', 'classic'] as const;
export type HonInterfaceTheme = (typeof HON_INTERFACE_THEME_IDS)[number];
/** 0460: each person picks one of three free browser voices per AI teammate (presentation only; 1 = the original voice). */
export const HON_VOICE_AGENT_KEYS = ['hon', 'claire', 'alex', 'jordan', 'lena', 'marcus', 'chad', 'maya', 'kai'] as const;
export type HonVoiceAgentKey = (typeof HON_VOICE_AGENT_KEYS)[number];
export const HON_AGENT_VOICE_CHOICES = [1, 2, 3] as const;
export type HonAgentVoiceChoice = (typeof HON_AGENT_VOICE_CHOICES)[number];
export type HonAgentVoiceChoices = Record<HonVoiceAgentKey, HonAgentVoiceChoice>;

export const PRINCIPAL_TYPES = [
  'HUMAN_USER',
  'AI_EMPLOYEE',
  'AUTOMATION',
  'INTEGRATION',
  'SYSTEM_SERVICE',
] as const;
export type PrincipalType = (typeof PRINCIPAL_TYPES)[number];

export const ACTION_AUTHORITY_MODES = ['AUTO', 'CONFIRM', 'RESTRICTED'] as const;
export type ActionAuthorityMode = (typeof ACTION_AUTHORITY_MODES)[number];

export type RequestSource =
  | 'HUMAN_UI'
  | 'PUBLIC_API'
  | 'AI'
  | 'AUTOMATION'
  | 'INTEGRATION'
  | 'MIGRATION'
  | 'HQ_SUPPORT';

export interface TenantScope {
  organizationId: string;
  schoolId: string;
}

export interface CommandContext extends TenantScope {
  principalId: string;
  principalType: PrincipalType;
  requestId: string;
  correlationId: string;
  idempotencyKey: string;
  source: RequestSource;
  delegatedByPrincipalId?: string;
  actionRequestId?: string;
}

export interface ApiEnvelope<T> {
  data: T;
  meta: {
    requestId: string;
    correlationId: string;
  };
}

export interface ProblemDetails {
  type: string;
  title: string;
  status: number;
  code:
    | 'TENANT_SCOPE_DENIED'
    | 'PERMISSION_DENIED'
    | 'TIER_ENTITLEMENT_REQUIRED'
    | 'POLICY_BLOCKED'
    | 'ACTION_RESTRICTED'
    | 'APPROVAL_REQUIRED'
    | 'VERSION_CONFLICT'
    | 'IDEMPOTENCY_IN_PROGRESS'
    | 'PROVIDER_DEGRADED'
    | 'PROVIDER_OUTCOME_UNKNOWN'
    | 'VALIDATION_FAILED'
    | 'PERSISTENCE_NOT_CONFIGURED';
  detail: string;
  requestId: string;
  correlationId: string;
  actionRequestId?: string;
}

export interface DomainEvent<TPayload extends Record<string, unknown> = Record<string, unknown>> {
  id: string;
  type: string;
  schemaVersion: number;
  occurredAt: string;
  tenant: TenantScope;
  aggregate: {
    type: string;
    id: string;
    version: number;
  };
  actor: {
    principalId: string;
    source: RequestSource;
    delegatedByPrincipalId?: string;
  };
  correlationId: string;
  causationId?: string;
  payload: TPayload;
}

/** IC1 (0634) automatic intake consent: the channels staff leave ticked on an add or import. */
export type IntakeConsentChannel = 'EMAIL' | 'SMS';
export const INTAKE_CONSENT_CHANNELS: readonly IntakeConsentChannel[] = ['EMAIL', 'SMS'];
/** Exactly a duplicate-free subset of EMAIL and SMS. */
export function isIntakeConsentChannels(value: unknown): value is IntakeConsentChannel[] {
  return Array.isArray(value) && value.length <= 2 && value.every((v) => v === 'EMAIL' || v === 'SMS') && new Set(value).size === value.length;
}

export interface CreateLeadInput {
  pipelineId: string;
  pipelineStageId: string;
  primaryContact: {
    givenName: string;
    familyName: string;
    email?: string;
    phoneE164?: string;
  };
  sourceId?: string;
  programInterestCode?: string;
  nextFollowUpAt?: string;
  campaignId?: string;
  campaignCode?: string;
  attribution?: Record<string, string>;
  /** IC1 (0634): consent channels staff left ticked when adding the lead; omitted means both (the default). */
  consentChannels?: IntakeConsentChannel[];
}

export interface LeadSummary {
  id: string;
  status: 'OPEN' | 'WON' | 'LOST' | 'ARCHIVED';
  pipelineStageId: string;
  primaryPersonId: string;
  version: number;
  createdAt: string;
}

export interface LeadListItem extends LeadSummary {
  givenName: string;
  familyName: string;
  email?: string | undefined;
  phoneE164?: string | undefined;
  nextFollowUpAt?: string | undefined;
}

export const CRM_APPOINTMENT_TYPES = ['TRIAL', 'CONSULTATION'] as const;
export type CrmAppointmentType = (typeof CRM_APPOINTMENT_TYPES)[number];

export const CRM_APPOINTMENT_STATUSES = ['SCHEDULED', 'CANCELLED', 'COMPLETED', 'NO_SHOW'] as const;
export type CrmAppointmentStatus = (typeof CRM_APPOINTMENT_STATUSES)[number];

/**
 * Public trial scheduling input. Tenant, lead, type, status, actor, and source
 * are resolved at the server boundary and are intentionally not caller inputs.
 */
export interface CreateTrialAppointmentInput {
  startsAt: string;
  endsAt: string;
  location?: string | undefined;
  notes?: string | undefined;
}

export interface CrmAppointmentSummary {
  id: string;
  crmLeadId: string;
  appointmentType: CrmAppointmentType;
  status: CrmAppointmentStatus;
  startsAt: string;
  endsAt: string;
  location?: string | undefined;
  notes?: string | undefined;
  createdByPrincipalId: string;
  version: number;
  createdAt: string;
  updatedAt: string;
}

/** The only final states a human may record for an already scheduled trial. */
export const CRM_TRIAL_OUTCOME_STATUSES = ['COMPLETED', 'NO_SHOW', 'CANCELLED'] as const;
export type CrmTrialOutcomeStatus = (typeof CRM_TRIAL_OUTCOME_STATUSES)[number];

/**
 * A human staff outcome record. Appointment identity, tenant, actor, source,
 * and appointment type remain server-derived and cannot be supplied by callers.
 */
export interface RecordTrialAppointmentOutcomeInput {
  status: CrmTrialOutcomeStatus;
  outcomeNotes?: string | undefined;
  expectedVersion: number;
}

/**
 * Moves one scheduled trial to a new time (contact card, 2026-12-15). Appointment identity, tenant, actor and source
 * are server-derived; only the new times and the version the caller saw are accepted.
 */
export interface RescheduleTrialAppointmentInput {
  startsAt: string;
  endsAt: string;
  expectedVersion: number;
}

/**
 * One person's CRM appointments across every lead they are the main person of (newest first, at most 50), and the
 * lead a new trial would be booked on: their newest open lead, else their newest lead, else null (add them as a lead).
 */
export interface CrmPersonAppointments {
  bookingLeadId: string | null;
  appointments: CrmAppointmentSummary[];
  /** Trials the walk-in kiosk booked into a class (0537): they hold that class's seat, so they cannot be moved, only closed. */
  inClassAppointmentIds: string[];
}

export interface CreatePersonInput {
  givenName: string;
  familyName: string;
  email?: string | undefined;
  phoneE164?: string | undefined;
  /** IC1 (0634): consent channels staff left ticked; omitted means both (the default). */
  consentChannels?: IntakeConsentChannel[] | undefined;
}

export interface PersonSummary {
  id: string;
  givenName: string;
  familyName: string;
  email?: string | undefined;
  phoneE164?: string | undefined;
  version: number;
  createdAt: string;
}

export interface CreateFamilyInput {
  displayName: string;
}

export interface FamilySummary {
  id: string;
  displayName: string;
  status: 'ACTIVE' | 'SUSPENDED' | 'ARCHIVED';
  version: number;
  memberCount: number;
  createdAt: string;
}

export interface AddFamilyMemberInput {
  personId: string;
  memberRole: 'GUARDIAN' | 'STUDENT' | 'DEPENDENT' | 'OTHER';
  isBillingContact?: boolean | undefined;
}

export interface FamilyMemberSummary {
  id: string;
  familyId: string;
  personId: string;
  memberRole: 'GUARDIAN' | 'STUDENT' | 'DEPENDENT' | 'OTHER';
  isBillingContact: boolean;
  studentProfileId?: string | undefined;
  createdAt: string;
}

export interface CreateMembershipInput {
  billingAccountId: string;
  participantPersonId: string;
  planCode: string;
  termStartedAt?: string;
  termEndsAt?: string;
  paymentSchedule?: {
    frequency: 'WEEKLY' | 'MONTHLY' | 'ANNUAL' | 'CUSTOM';
    amountMinor: number;
    nextChargeAt?: string;
    autoRenew: boolean;
  };
}

export interface MembershipSummary {
  id: string;
  billingAccountId: string;
  participantPersonId: string;
  planCode: string;
  state: 'DRAFT' | 'ACTIVE' | 'FROZEN' | 'CANCELLATION_PENDING' | 'CANCELLED' | 'EXPIRED';
  version: number;
  paymentScheduleId?: string | undefined;
  createdAt: string;
}

/**
 * Pre-0177 single-step activation body. The API now refuses it with
 * ACTIVATION_TWO_STEP_CONFIRMATION_REQUIRED; use the preview then
 * ConfirmMembershipActivationInput (membership-activation.ts).
 * @deprecated
 */
export interface ActivateMembershipInput {
  expectedVersion: number;
}

/** One already-known membership, authorized for activation; no financial or agreement facts. */
export interface MembershipActivationContext {
  organizationId: string;
  schoolId: string;
  membershipId: string;
  state: MembershipSummary['state'];
  version: number;
}

/**
 * Pre-0177 activation response. Activation now returns MembershipActivationReceipt.
 * @deprecated
 */
export interface ActivatedMembershipSummary {
  id: string;
  billingAccountId: string;
  participantPersonId: string;
  planCode: string;
  state: 'ACTIVE';
  version: number;
  createdAt: string;
}

/** A direct human cancellation is an optimistic ACTIVE-to-CANCELLED transition. */
export interface CancelMembershipInput {
  expectedVersion: number;
  cancellationReason: string;
  /** Optional timezone-qualified effective timestamp evidenced with the cancellation. */
  effectiveAt?: string | undefined;
}

/** Direct cancellation returns only the schema-supported terminal CANCELLED state. */
export interface CancelledMembershipSummary {
  id: string;
  billingAccountId: string;
  participantPersonId: string;
  planCode: string;
  state: 'CANCELLED';
  version: number;
  cancellationReason: string;
  effectiveAt?: string | undefined;
  createdAt: string;
}

export interface CreateBillingAccountInput {
  responsiblePersonId: string;
  currency?: string;
  /** Default false: reuse a matching current canonical account where possible. */
  createAdditional?: boolean;
  /** Required only for an explicit additional account; stored as immutable audit evidence. */
  additionalReason?: string;
}

export const BILLING_ACCOUNT_CLASSIFICATIONS = ['CANONICAL', 'ADDITIONAL'] as const;
export type BillingAccountClassification = (typeof BILLING_ACCOUNT_CLASSIFICATIONS)[number];

export interface BillingAccountSummary {
  id: string;
  responsiblePersonId: string;
  currency: string;
  classification: BillingAccountClassification;
  version: number;
  createdAt: string;
}

/** Closed direct-human billing-account command syntax; authority remains server-derived. */
export function validateCreateBillingAccountInput(value: unknown): asserts value is CreateBillingAccountInput {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid billing-account input.');
  const input = value as Record<string, unknown>;
  const keys = Object.keys(input);
  const allowed = ['responsiblePersonId', 'currency', 'createAdditional', 'additionalReason'];
  if (!keys.includes('responsiblePersonId') || keys.some(key => !allowed.includes(key))) throw new Error('Invalid billing-account input.');
  if (typeof input.responsiblePersonId !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(input.responsiblePersonId)) {
    throw new Error('Invalid billing-account responsible person.');
  }
  if (input.currency !== undefined && (typeof input.currency !== 'string' || !/^[A-Z]{3}$/.test(input.currency))) {
    throw new Error('Invalid billing-account currency.');
  }
  if (input.createAdditional !== undefined && typeof input.createAdditional !== 'boolean') {
    throw new Error('Invalid billing-account additional-account flag.');
  }
  const additional = input.createAdditional === true;
  // Nest's transformed DTO may retain optional decorated fields as own
  // properties with `undefined`; JSON still did not supply a reason in that
  // case. Treat only a concrete value as a submitted reason.
  const hasAdditionalReason = input.additionalReason !== undefined;
  if (additional !== hasAdditionalReason) {
    throw new Error('An additional billing account requires exactly one documented reason.');
  }
  if (additional) {
    const reason = input.additionalReason;
    if (typeof reason !== 'string' || reason.length < 1 || reason.length > 500 || reason.trim() !== reason
      || /[\u0000-\u001f\u007f-\u009f]/u.test(reason)) {
      throw new Error('Invalid additional billing-account reason.');
    }
  }
}

/** Active ISO 4217 alphabetic codes accepted by conventional billing commands. */
export const ISO_4217_CURRENCIES = [
  'AED', 'AFN', 'ALL', 'AMD', 'ANG', 'AOA', 'ARS', 'AUD', 'AWG', 'AZN',
  'BAM', 'BBD', 'BDT', 'BGN', 'BHD', 'BIF', 'BMD', 'BND', 'BOB', 'BOV', 'BRL', 'BSD', 'BTN', 'BWP', 'BYN', 'BZD',
  'CAD', 'CDF', 'CHE', 'CHF', 'CHW', 'CLF', 'CLP', 'CNY', 'COP', 'COU', 'CRC', 'CUP', 'CVE', 'CZK',
  'DJF', 'DKK', 'DOP', 'DZD',
  'EGP', 'ERN', 'ETB', 'EUR',
  'FJD', 'FKP',
  'GBP', 'GEL', 'GHS', 'GIP', 'GMD', 'GNF', 'GTQ', 'GYD',
  'HKD', 'HNL', 'HRK', 'HTG', 'HUF',
  'IDR', 'ILS', 'INR', 'IQD', 'IRR', 'ISK',
  'JMD', 'JOD', 'JPY',
  'KES', 'KGS', 'KHR', 'KMF', 'KPW', 'KRW', 'KWD', 'KYD', 'KZT',
  'LAK', 'LBP', 'LKR', 'LRD', 'LSL', 'LYD',
  'MAD', 'MDL', 'MGA', 'MKD', 'MMK', 'MNT', 'MOP', 'MRU', 'MUR', 'MVR', 'MWK', 'MXN', 'MXV', 'MYR', 'MZN',
  'NAD', 'NGN', 'NIO', 'NOK', 'NPR', 'NZD',
  'OMR',
  'PAB', 'PEN', 'PGK', 'PHP', 'PKR', 'PLN', 'PYG',
  'QAR',
  'RON', 'RSD', 'RUB', 'RWF',
  'SAR', 'SBD', 'SCR', 'SDG', 'SEK', 'SGD', 'SHP', 'SLE', 'SOS', 'SRD', 'SSP', 'STN', 'SVC', 'SYP', 'SZL',
  'THB', 'TJS', 'TMT', 'TND', 'TOP', 'TRY', 'TTD', 'TWD', 'TZS',
  'UAH', 'UGX', 'USD', 'USN', 'UYI', 'UYU', 'UYW', 'UZS',
  'VED', 'VES', 'VND', 'VUV',
  'WST',
  'XAF', 'XAG', 'XAU', 'XBA', 'XBB', 'XBC', 'XBD', 'XCD', 'XDR', 'XOF', 'XPD', 'XPF', 'XPT', 'XSU', 'XTS', 'XUA', 'XXX',
  'YER',
  'ZAR', 'ZMW', 'ZWG', 'ZWL',
] as const;
export type Iso4217Currency = (typeof ISO_4217_CURRENCIES)[number];

/** Tenant, initial state, total, and discount are derived by the server. */
export interface CreateInvoiceDraftInput {
  billingAccountId: string;
  membershipId?: string | undefined;
  dueAt: string;
  currency: Iso4217Currency;
  subtotalMinor: number;
}

/** The create command can return only a non-issued DRAFT invoice. */
export interface InvoiceDraftSummary {
  id: string;
  billingAccountId: string;
  membershipId?: string | undefined;
  status: 'DRAFT';
  currency: string;
  subtotalMinor: number;
  discountMinor: 0;
  totalMinor: number;
  dueAt: string;
  version: number;
  createdAt: string;
}

/** Issuance is a human-only optimistic-concurrency transition from DRAFT. */
export interface IssueInvoiceInput {
  expectedVersion: number;
}

/** The issue command returns only the schema-supported ISSUED invoice state. */
export interface InvoiceIssuedSummary {
  id: string;
  billingAccountId: string;
  membershipId?: string | undefined;
  status: 'ISSUED';
  currency: string;
  subtotalMinor: number;
  discountMinor: number;
  totalMinor: number;
  dueAt?: string | undefined;
  version: number;
  createdAt: string;
}

export interface CreateCurriculumInput {
  name: string;
  description?: string;
  modelCode: 'LINEAR' | 'ROTATIONAL' | 'HYBRID' | 'SKILL_BASED' | 'MODULE_BASED' | 'ATTENDANCE_PLUS_APPROVAL' | 'CUSTOM';
}

export interface CurriculumSummary {
  id: string;
  name: string;
  description?: string | undefined;
  lifecycle: 'DRAFT' | 'PUBLISHED' | 'ARCHIVED';
  modelCode: CreateCurriculumInput['modelCode'];
  version: number;
  createdAt: string;
}

export interface CreateCurriculumRankInput {
  name: string;
  progressionOrder: number;
  displayColor?: string;
  exposureRequirement?: Record<string, unknown>;
  masteryRequirement?: Record<string, unknown>;
  promotionRequirement?: Record<string, unknown>;
}

export interface CurriculumRankSummary {
  id: string;
  curriculumId: string;
  name: string;
  progressionOrder: number;
  displayColor?: string | undefined;
  version: number;
  createdAt: string;
}

export const SCHEDULE_ITEM_STATUSES = ['DRAFT', 'SCHEDULED', 'CANCELLED', 'COMPLETED'] as const;
export type ScheduleItemStatus = (typeof SCHEDULE_ITEM_STATUSES)[number];

export interface CreateProgramInput {
  name: string;
  description?: string | undefined;
  minimumAgeMonths?: number | undefined;
  maximumAgeMonths?: number | undefined;
}

export interface ProgramSummary {
  id: string;
  name: string;
  description?: string | undefined;
  minimumAgeMonths?: number | undefined;
  maximumAgeMonths?: number | undefined;
  status: ScheduleItemStatus;
  version: number;
  createdAt: string;
}

export const CLASS_SESSION_BOOKING_POLICIES = [
  'WALK_IN',
  'OPTIONAL_BOOKING',
  'REQUIRED_BOOKING',
] as const;
export type ClassSessionBookingPolicy = (typeof CLASS_SESSION_BOOKING_POLICIES)[number];

export interface CreateClassSessionInput {
  programId: string;
  name: string;
  startsAt: string;
  endsAt: string;
  capacity: number;
  bookingPolicy: ClassSessionBookingPolicy;
  roomName?: string | undefined;
}

export interface ClassSessionSummary {
  id: string;
  programId: string;
  name: string;
  roomName?: string | undefined;
  startsAt: string;
  endsAt: string;
  capacity: number;
  bookingPolicy: ClassSessionBookingPolicy;
  status: ScheduleItemStatus;
  version: number;
  createdAt: string;
}

/** The only staff-selectable booking intents. Source and actor are server-derived. */
export const CLASS_BOOKING_KINDS = [
  'REGULAR',
  'TRIAL',
  'MAKEUP',
  'PRIVATE_LESSON',
  'EVENT',
] as const;
export type GenericClassBookingKind = (typeof CLASS_BOOKING_KINDS)[number];
export type ClassBookingKind = GenericClassBookingKind | 'CLASS_PASS';

export const CLASS_BOOKING_STATUSES = [
  'BOOKED',
  'WAITLISTED',
  'CANCELLED',
  'CHECKED_IN',
  'NO_SHOW',
] as const;
export type ClassBookingStatus = (typeof CLASS_BOOKING_STATUSES)[number];

export type ClassBookingSource = 'STAFF' | 'PARENT_APP' | 'AUTOMATION' | 'INTEGRATION';

export interface CreateClassBookingInput {
  studentProfileId: string;
  bookingKind: GenericClassBookingKind;
}

/**
 * Capacity metadata is a snapshot of the session decision made atomically
 * with this command. WALK_IN may have activeSeatCount above sessionCapacity.
 */
export interface ClassBookingSummary {
  id: string;
  classSessionId: string;
  studentProfileId: string;
  bookingKind: ClassBookingKind;
  status: ClassBookingStatus;
  source: ClassBookingSource;
  bookedAt: string;
  version: number;
  createdAt: string;
  updatedAt: string;
  sessionCapacity: number;
  bookingPolicy: ClassSessionBookingPolicy;
  activeSeatCount: number;
}

/** Parent/Eian planned absence requests are reviewable records, not attendance or booking mutations. */
export const PLANNED_ABSENCE_REQUEST_STATUSES = [
  'SUBMITTED',
  'APPROVED',
  'DECLINED',
  'CANCELLED',
] as const;
export type PlannedAbsenceRequestStatus = (typeof PLANNED_ABSENCE_REQUEST_STATUSES)[number];

export interface CreatePlannedAbsenceRequestInput {
  studentProfileId: string;
  startsAt: string;
  endsAt: string;
  reason?: string | undefined;
}

/** The parent command response deliberately omits reviewer and other-family data. */
export interface PlannedAbsenceRequestSummary {
  id: string;
  studentProfileId: string;
  startsAt: string;
  endsAt: string;
  reason?: string | undefined;
  status: PlannedAbsenceRequestStatus;
  version: number;
  createdAt: string;
  updatedAt: string;
}

/** The only final decisions a human staff reviewer can record. */
export const PLANNED_ABSENCE_REVIEW_DECISIONS = ['APPROVED', 'DECLINED'] as const;
export type PlannedAbsenceReviewDecision = (typeof PLANNED_ABSENCE_REVIEW_DECISIONS)[number];

/**
 * This staff-only command intentionally accepts no reviewer, tenant, source,
 * booking, attendance, makeup, payment, or communication data.
 */
export interface DecidePlannedAbsenceRequestInput {
  decision: PlannedAbsenceReviewDecision;
  reviewNote: string;
  expectedVersion: number;
}

/** Staff review result; parent request responses remain separately redacted. */
export interface PlannedAbsenceReviewSummary {
  id: string;
  studentProfileId: string;
  startsAt: string;
  endsAt: string;
  reason?: string | undefined;
  status: PlannedAbsenceReviewDecision;
  reviewedByPrincipalId: string;
  reviewedAt: string;
  reviewNote: string;
  version: number;
  createdAt: string;
  updatedAt: string;
}

export const ATTENDANCE_STATUSES = [
  'PRESENT',
  'LATE',
  'EXCUSED_ABSENCE',
  'UNEXCUSED_ABSENCE',
  'MAKEUP',
] as const;
export type AttendanceStatus = (typeof ATTENDANCE_STATUSES)[number];

export interface RecordAttendanceInput {
  studentProfileId: string;
  status: AttendanceStatus;
  /** Omitted legacy input defaults to REGULAR_PARTICIPANT (MAKEUP → MAKEUP_CLASS). */
  category?: import('./attendance-policy.js').AttendanceCategory | undefined;
  note?: string | undefined;
  /** Required when changing an attendance record already present for the session/student pair. */
  expectedVersion?: number | undefined;
}

export interface AttendanceRecordSummary {
  id: string;
  classSessionId: string;
  studentProfileId: string;
  classBookingId?: string | undefined;
  status: AttendanceStatus;
  category: import('./attendance-policy.js').AttendanceCategory;
  progressionPolicyVersion: number;
  progressionEnabled: boolean;
  progressionWeightMilli: number;
  progressionCreditMilli: number;
  recordedByPrincipalId?: string | undefined;
  recordedAt: string;
  note?: string | undefined;
  version: number;
  createdAt: string;
  updatedAt: string;
}

export const TESTING_CANDIDATE_RESULTS = [
  'PENDING',
  'PASSED',
  'DEFERRED',
  'NOT_PASSED',
  'WITHDRAWN',
] as const;
export type TestingCandidateResult = (typeof TESTING_CANDIDATE_RESULTS)[number];

/** Results an instructor may record for an already registered candidate. */
export const TESTING_CANDIDATE_GRADE_RESULTS = [
  'PASSED',
  'DEFERRED',
  'NOT_PASSED',
  'WITHDRAWN',
] as const;
export type TestingCandidateGradeResult = (typeof TESTING_CANDIDATE_GRADE_RESULTS)[number];

export interface RegisterTestingCandidateInput {
  studentCurriculumEnrollmentId: string;
  targetRankId: string;
  instructorNotes?: string | undefined;
}

/**
 * A human instructor's version-checked assessment of a testing candidate.
 * This records the assessment only; promotion remains a separate workflow.
 */
export interface GradeTestingCandidateInput {
  result: TestingCandidateGradeResult;
  instructorNotes?: string | undefined;
  expectedVersion: number;
}

export interface TestingCandidateSummary {
  id: string;
  testingEventId: string;
  studentCurriculumEnrollmentId: string;
  targetRankId: string;
  result: TestingCandidateResult;
  instructorNotes?: string | undefined;
  version: number;
  createdAt: string;
}

/** Final outcomes a human instructor may record for a final testing candidate. */
export const PROMOTION_DECISION_STATUSES = [
  'PROMOTED',
  'DEFERRED',
  'NOT_PROMOTED',
] as const;
export type PromotionDecisionStatus = (typeof PROMOTION_DECISION_STATUSES)[number];

/** This human-only command intentionally has no actor, AI, or source fields. */
export interface DecidePromotionInput {
  expectedVersion: number;
  status: PromotionDecisionStatus;
  rationale: string;
}

export interface PromotionDecisionSummary {
  id: string;
  testingCandidateId: string;
  studentCurriculumEnrollmentId: string;
  priorRankId?: string | undefined;
  targetRankId: string;
  status: PromotionDecisionStatus;
  instructorPrincipalId: string;
  rationale: string;
  decidedAt: string;
  version: number;
  createdAt: string;
}

/** The access level was resolved from a live, explicit family grant. */
export type ParentFamilyAccessLevel = 'PRIMARY_GUARDIAN' | 'SECONDARY_GUARDIAN' | 'VIEWER';

/** A deliberately minimal rank representation suitable for a parent progress view. */
export interface ParentStudentJourneyRank {
  id: string;
  name: string;
  progressionOrder: number;
}

/** A selected student's own active or historical curriculum enrollment. */
export interface ParentStudentJourneyEnrollment {
  id: string;
  status: 'ACTIVE' | 'SUSPENDED' | 'ARCHIVED';
  enrolledAt: string;
  curriculum: {
    id: string;
    name: string;
  };
  currentRank?: ParentStudentJourneyRank | undefined;
  testingCandidates: ParentStudentJourneyTestingCandidate[];
  /** Current explicit human observations only; empty without a supported secure projection. */
  requirementProgress?: import('./curriculum-progress.js').ParentCurriculumRequirementProgress[];
}

/**
 * An instructor decision is intentionally redacted to recorded decision data. It never
 * exposes the instructor identity, rationale, notes, or school-wide results.
 */
export interface ParentStudentJourneyPromotionDecision {
  id: string;
  status: PromotionDecisionStatus | 'PENDING_INSTRUCTOR_DECISION';
  decidedAt?: string | undefined;
}

/** A candidate for this student's own enrollment, not a testing-event roster. */
export interface ParentStudentJourneyTestingCandidate {
  id: string;
  result: TestingCandidateResult;
  createdAt: string;
  testingEvent: {
    id: string;
    name: string;
    startsAt: string;
    status: 'DRAFT' | 'OPEN' | 'CLOSED' | 'COMPLETED' | 'CANCELLED';
  };
  targetRank: ParentStudentJourneyRank;
  promotionDecision?: ParentStudentJourneyPromotionDecision | undefined;
}

/**
 * Parent/Eian read model. It deliberately omits contact details, birth dates,
 * billing, staff, instructor notes, and every record outside the selected family.
 */
export interface ParentStudentJourneyStudent {
  familyMemberId: string;
  person: {
    id: string;
    givenName: string;
    familyName: string;
  };
  studentProfile?: {
    id: string;
    status: 'ACTIVE' | 'SUSPENDED' | 'ARCHIVED';
  } | undefined;
  curriculumEnrollments: ParentStudentJourneyEnrollment[];
}

export interface ParentStudentJourney {
  familyId: string;
  accessLevel: ParentFamilyAccessLevel;
  students: ParentStudentJourneyStudent[];
}

export type {
  ParentFamilySchedule,
  ParentFamilyScheduleBooking,
} from './parent-family-schedule.js';

export type {
  ParentFamilyKnowledge,
  ParentFamilyKnowledgeArticle,
} from './parent-family-knowledge.js';

export * from './knowledge-articles.js';
export * from './work-items.js';
export * from './ai-usage.js';
export * from './operations-report.js';
export * from './operations-summary.js';
export * from './ai-team.js';

/** Communication channels whose consent may be evidenced for a person. */
export const COMMUNICATION_CONSENT_CHANNELS = ['SMS', 'EMAIL', 'PUSH'] as const;
export type CommunicationConsentChannel = (typeof COMMUNICATION_CONSENT_CHANNELS)[number];

export const COMMUNICATION_CONSENT_STATUSES = ['OPTED_IN', 'OPTED_OUT'] as const;
export type CommunicationConsentStatus = (typeof COMMUNICATION_CONSENT_STATUSES)[number];

/** Provenance is evidence metadata, distinct from CommandContext.source. */
/** RECIPIENT (0243): the person opted out themselves (email unsubscribe, spam report, STOP reply). */
export const COMMUNICATION_CONSENT_SOURCES = ['STAFF', 'PARENT', 'IMPORT', 'RECIPIENT'] as const;
export type CommunicationConsentSource = (typeof COMMUNICATION_CONSENT_SOURCES)[number];

/**
 * Staff may record only STAFF evidence through this endpoint. Tenant, person,
 * channel, actor, and command source are established by the route/server.
 */
export interface RecordCommunicationConsentInput {
  status: CommunicationConsentStatus;
  source: 'STAFF';
  capturedAt: string;
  /** Required only when replacing an existing person/channel consent record. */
  expectedVersion?: number | undefined;
}

/** Narrow representation: no contact address, tenant metadata, or staff identity. */
/** IC1 (0634): how an automatically recorded consent was captured. PRIOR_OPT_OUT: an opt-out on another record won. */
export const INTAKE_CONSENT_METHODS = ['LEAD_FORM', 'WALK_IN_KIOSK', 'FACEBOOK_LEAD_FORM', 'INBOUND_TEXT', 'STAFF_ADD', 'LEAD_IMPORT', 'STUDENT_IMPORT', 'PRIOR_OPT_OUT'] as const;
export type IntakeConsentMethod = (typeof INTAKE_CONSENT_METHODS)[number];

export interface CommunicationConsentSummary {
  channel: CommunicationConsentChannel;
  status: CommunicationConsentStatus;
  source: CommunicationConsentSource;
  capturedAt: string;
  version: number;
  updatedAt: string;
  /** Set only while the current version is the automatically captured one (a later staff record, STOP or unsubscribe clears it). */
  captureMethod: IntakeConsentMethod | null;
}

/** Provider-neutral channels for a consent-gated outbound message queue. */
export const COMMUNICATION_MESSAGE_CHANNELS = ['SMS', 'EMAIL', 'PUSH'] as const;
export type CommunicationMessageChannel = (typeof COMMUNICATION_MESSAGE_CHANNELS)[number];

/** Delivery is deliberately outside this queue foundation. */
export const COMMUNICATION_MESSAGE_LIFECYCLES = ['DRAFT', 'QUEUED', 'CANCELLED'] as const;
export type CommunicationMessageLifecycle = (typeof COMMUNICATION_MESSAGE_LIFECYCLES)[number];

/** Tenant, actor, initial lifecycle, and all provider data are server-established. */
export interface CreateCommunicationMessageInput {
  recipientPersonId: string;
  channel: CommunicationMessageChannel;
  content: string;
  scheduledAt?: string | undefined;
  /** EMAIL only (TE1): the subject the email is sent with; without it the adapter uses the school's standard subject. */
  emailSubject?: string | undefined;
}
/** The longest staff email subject (0423 column check). */
export const COMMUNICATION_EMAIL_SUBJECT_MAX = 150;

/** Queueing is a separate human confirmation against the current consent record. */
export interface QueueCommunicationMessageInput {
  expectedVersion: number;
}
/**
 * Send later (Manus gap 8, owner 2026-12-15): a one-person message queued with a future scheduledAt waits until then.
 * While it waits (no delivery started) staff may move it to another time or cancel it. Times are at least a minute
 * ahead and at most 60 days ahead.
 */
export const COMMUNICATION_SCHEDULE_LIMITS = { minLeadSeconds: 60, maxDays: 60 } as const;
export interface RescheduleCommunicationMessageInput { expectedVersion: number; scheduledAt: string }
export interface CancelCommunicationMessageInput { expectedVersion: number }

/** Narrow queue representation: it has no contact address or provider/delivery data. */
export interface CommunicationMessageSummary {
  id: string;
  recipientPersonId: string;
  channel: CommunicationMessageChannel;
  content: string;
  lifecycle: CommunicationMessageLifecycle;
  scheduledAt?: string | undefined;
  createdByPrincipalId: string;
  queuedByPrincipalId?: string | undefined;
  emailSubject?: string | undefined;
  version: number;
  createdAt: string;
  updatedAt: string;
}

/** 0243 delivery of a QUEUED message. NOT_STARTED: queued, no delivery record yet. */
export const COMMUNICATION_DELIVERY_STATUSES = ['NOT_STARTED', 'PENDING', 'SENDING', 'ACCEPTED', 'DELIVERED', 'BOUNCED', 'FAILED', 'SUPPRESSED', 'UNKNOWN'] as const;
export type CommunicationDeliveryStatus = (typeof COMMUNICATION_DELIVERY_STATUSES)[number];
export const COMMUNICATION_DELIVERY_HOLD_REASONS = ['SCHEDULED', 'QUIET_HOURS', 'SCHOOL_INACTIVE', 'RETRY_WAIT', 'SENDER_NOT_READY'] as const;
export type CommunicationDeliveryHoldReason = (typeof COMMUNICATION_DELIVERY_HOLD_REASONS)[number];
export const COMMUNICATION_DELIVERY_FAILURE_CODES = [
  'CONSENT_MISSING', 'ADDRESS_MISSING', 'LEASE_EXPIRED', 'PROVIDER_UNKNOWN', 'PROVIDER_REJECTED', 'INVALID_ADDRESS',
  'RETRIES_EXHAUSTED', 'BOUNCED', 'DROPPED', 'UNDELIVERED', 'PROVIDER_FAILED',
] as const;
export type CommunicationDeliveryFailureCode = (typeof COMMUNICATION_DELIVERY_FAILURE_CODES)[number];
export const COMMUNICATION_DELIVERY_EVENT_TYPES = ['SENT', 'DELIVERED', 'DEFERRED', 'BOUNCED', 'DROPPED', 'UNDELIVERED', 'FAILED', 'UNSUBSCRIBED', 'SPAM_REPORT'] as const;
export type CommunicationDeliveryEventType = (typeof COMMUNICATION_DELIVERY_EVENT_TYPES)[number];
export type CommunicationSentAs = 'EMAIL' | 'SMS' | 'MMS';

/** School delivery read: no address, provider IDs or cost. */
export interface CommunicationDeliveryView {
  messageId: string;
  channel: CommunicationMessageChannel;
  status: CommunicationDeliveryStatus;
  holdReason?: CommunicationDeliveryHoldReason | undefined;
  nextAttemptAt?: string | undefined;
  attempts: number;
  sentAs?: CommunicationSentAs | undefined;
  segments?: number | undefined;
  failureCode?: CommunicationDeliveryFailureCode | undefined;
  acceptedAt?: string | undefined;
  finalAt?: string | undefined;
  updatedAt?: string | undefined;
  receipts: Array<{ type: CommunicationDeliveryEventType; occurredAt: string }>;
}

export interface RegisteredAction {
  code: string;
  requiredPermission: string;
  minimumTier: HonTier;
  platformAuthorityFloor: ActionAuthorityMode;
  riskClass: 'LOW' | 'MODERATE' | 'FINANCIAL' | 'PUBLICATION' | 'SENSITIVE';
}

export type AiUsageModality = 'TEXT' | 'VOICE_INPUT' | 'VOICE_OUTPUT' | 'IMAGE' | 'VIDEO' | 'EMBEDDING' | 'TOOL_EXECUTION';

export interface AiUsageRecord extends TenantScope {
  id: string;
  initiatorPrincipalId?: string;
  agentPrincipalId?: string;
  workItemId?: string;
  actionRequestId?: string;
  providerCode: string;
  modelCode: string;
  modality: AiUsageModality;
  inputUnits: number;
  outputUnits: number;
  providerCostMicrounits: number;
  customerCredits: number;
  correlationId: string;
  occurredAt: string;
}
export * from './documents.js';

export * from './public-lead-forms.js';

export * from './staff-availability.js';

export * from './instructor-qualifications.js';

export * from './automation-rules.js';

export * from './crm-follow-ups.js';

export * from './billing-renewals.js';

export * from './community.js';

export * from './action-approvals.js';

export * from './voice.js';
export * from './marketplace.js';
export * from './achievements.js';
export * from './testing-registration.js';
export * from './hq-overview.js';

export * from './parent-journey-view.js';

export * from './marketing-assistant.js';

export * from './teaching-assistant.js';

export * from './teaching-studio.js';

export * from './retention-review-signals.js';
export * from './retention-attention-alerts.js';

export * from './chad-follow-up-assistant.js';

export * from './promotion-readiness.js';

export * from './classpass.js';

export * from './parent-classpass-view.js';

export * from './ai-draft-work.js';

export * from './hq-school-directory.js';
export * from './hq-school-lifecycle.js';
export * from './hq-school-visit.js';
export * from './curriculum-resource-library.js';
export * from './class-sessions-read.js';
export * from './champions-club.js';
export * from './champions-club-rewards.js';
export * from './champions-club-leaderboard.js';
export * from './champions-club-contests.js';
export * from './champions-club-overview.js';
export * from './saas-billing.js';
export * from './saas-invoicing.js';
export * from './saas-credits.js';
export * from './saas-creative-wallet.js';
export * from './creative-studio.js';
export * from './creative-studio-avatars.js';
export * from './creative-provider-jobs.js';
export * from './creative-media.js';
export * from './creative-prompt-policy.js';
export * from './saas-refunds-rewards.js';
export * from './saas-payments.js';
export * from './saas-school-billing.js';
export * from './saas-paid-access.js';
export * from './saas-access-overview.js';
export * from './saas-exception-policy.js';
export * from './saas-offers.js';
export * from './saas-introductory-pricing.js';
export * from './language-preferences.js';

export * from './saas-trials.js';

export * from './saas-price-acceptance.js';
export * from './saas-founder-allocation.js';
export * from './saas-subscription-generation.js';

export * from './school-owner-invitations.js';
export * from './school-ownership.js';
export * from './ai-spend-pause.js';
export * from './ai-school-cost-limit.js';
export * from './ai-exception-allowance.js';
export * from './creative-free-schools.js';
export * from './ai-unknown-resolution.js';
export * from './ai-school-usage.js';
export * from './ai-team-readiness.js';
export * from './hon-conversation.js';
export * from './staff-alerts.js';
export * from './school-staff-invitations.js';
export * from './hon-os-signup.js';
export * from './hon-os-trial.js';
export * from './hon-os-admission.js';
export * from './school-family-access-invitations.js';
export * from './school-person-records.js';
export * from './membership-pauses.js';
export * from './saas-schedule-billing.js';
export * from './saas-paid-review.js';
export * from './hq-support.js';
export * from './hq-business-numbers.js';
export * from './hq-communications.js';
export * from './hq-blasts.js';
export * from './hq-trial-emails.js';
export * from './hq-marketing.js';
export * from './hq-ad-connections.js';
export * from './hq-plan-promotions.js';
export * from './hq-school-plans.js';
export * from './hq-prospects.js';
export * from './hon-demo-requests.js';
export * from './hq-creative.js';
export * from './hq-creative-avatars.js';
export * from './hq-creative-twins.js';
export * from './student-imports.js';
export * from './history-imports.js';
export * from './paper-imports.js';
export * from './person-photos.js';
export * from './attendance-cards.js';
export * from './class-series.js';
export * from './calendar-cards.js';
export * from './calendar-settings.js';
export * from './program-management.js';
export * from './organization-crm.js';
export * from './school-sops.js';
export * from './belt-tests.js';
export * from './school-events.js';
export * from './tuition-payments.js';
export * from './simple-invoices.js';
export * from './school-payments.js';
export * from './school-checkout.js';
export * from './school-pay-methods.js';
export * from './school-pay-card-links.js';
export * from './maya-at-risk.js';
export * from './find-money.js';
export * from './text-pieces.js';
export * from './hq-hon.js';
export * from './school-branding.js';
export * from './school-location.js';
export * from './school-demo-data.js';
export * from './crm-pipeline-board.js';
export * from './school-booking-types.js';
export * from './parent-class-booking.js';
export * from './parent-family-picker.js';
export * from './parent-school-bookings.js';
export * from './family-messages.js';
export * from './school-conversations.js';
export * from './school-website-chat.js';
export * from './school-calls.js';
export * from './hq-calls.js';
export * from './conversation-ai.js';
export * from './conversation-ai-test.js';
export * from './contact-message-history.js';
export * from './school-message-history.js';
export * from './school-message-templates.js';
export * from './school-pay-autopay.js';
export * from './hq-school-health.js';
export * from './school-reports.js';
export * from './campaign-revenue-report.js';
export * from './lead-funnel-report.js';
export * from './monthly-goal-plan.js';
export * from './school-monthly-goals.js';
export * from './school-onboarding.js';
export * from './school-support.js';
export * from './hon-cancel.js';
export * from './automation-workflows.js';
export * from './billing-imports.js';
export * from './custom-tools.js';
export * from './school-social.js';
export * from './school-social-posts.js';
export * from './school-number-orders.js';
export * from './school-number-transfers.js';
export * from './school-a2p-registrations.js';
export * from './school-social-inbox.js';
export * from './school-reviews.js';
export * from './school-review-requests.js';
export * from './school-website.js';
export * from './school-website-templates.js';
export * from './school-site-policies.js';
export * from './pos.js';
export * from './pos-tuition.js';
export * from './school-website-ai.js';
export * from './school-contacts.js';
export * from './school-contact-card.js';
export * from './school-contact-admin.js';
export * from './school-pay-charges.js';
export * from './school-pay-provider-events.js';
export * from './school-pay-retry.js';
export * from './school-pay-review.js';
export * from './school-pay-runner.js';
export * from './school-pay-once.js';
export * from './shopify.js';
export * from './shopify-merch-ai.js';
export * from './shopify-commerce-review.js';
export * from './alex-delegation.js';
export * from './jordan-follow-through.js';
export * from './marcus-marketing-review.js';
export * from './claire-kpi-report.js';
export * from './maya-renewal-prep.js';
export * from './maya-check-in-draft.js';
export * from './ai-auto-send.js';
export * from './ai-ads.js';
export * from './chad-lead-plan.js';
export * from './walk-in-kiosk.js';
export * from './face-checkin.js';
export * from './membership-agreement.js';
export * from './school-social-ads.js';
export * from './staff-shifts.js';
export * from './staff-time-clock.js';
export * from './school-blasts.js';
export * from './email-design.js';
export * from './email-draft.js';
export * from './school-media.js';
export * from './eian.js';
export * from './eian-speech.js';
export * from './agent-speech.js';
export * from './agent-live.js';
export * from './parent-invoice-pay.js';
export * from './parent-app-curriculum.js';
export * from './rank-setup.js';
export * from './rank-chart-draft.js';
export * from './design-draft.js';
export * from './canva.js';
export * from './school-announcements.js';
export * from './parent-push.js';
export * from './parent-auto-alerts.js';
export * from './meta-conversions.js';
export * from './parent-pro-shop.js';
export * from './family-referrals.js';
export * from './family-checkout.js';
export * from './public-checkout.js';
export * from './parent-attendance-streaks.js';
export * from './journey-recommendations.js';
export * from './person-membership-start.js';
export * from './creative-designs.js';
export * from './design-tv.js';
export * from './staff-school-choice.js';
export * from './person-profile-details.js';
export * from './contact-work.js';
export * from './kai-journal.js';
export * from './hq-ca-sales-tax.js';
export * from './school-merge-tags.js';
export * from './school-contact-fields.js';
export * from './school-contact-duplicates.js';
export * from './google-lead-forms.js';
export * from './outside-assistants.js';
export * from './school-family-change.js';
