import { Injectable, OnModuleDestroy, ServiceUnavailableException } from '@nestjs/common';
import { Pool, type PoolClient, type PoolConfig, type QueryResult } from 'pg';
import { runtimePoolOptions } from './runtime-pool-options.js';
import { emitTelemetry, summarizeError } from '../observability/telemetry.js';
import { withTenantTransaction, type TenantTransactionContext } from '@hon/database';
import type { HonTier, AiControlPlaneSnapshot, AiControlPlaneKind, AiProviderConnectionWrite, AiCatalogEntryWrite, AiRoutingPolicyWrite, AiTaskProfileWrite, AiTaskProfileRegistry, AiRoutingRegistry, HqPlatformOverview, HqSchoolDirectory, OrganizationOperationsSummary, SchoolCommandCenterProjection, SchoolHealthScoreProjection, RetentionReviewSignals, RetentionReviewSignalsContext } from '@hon/contracts';
import type { HqEntitlementTransitionInput, HqEntitlementTransitionReceipt } from '@hon/contracts';
import type { HqSchoolLifecycleInput, HqSchoolLifecycleReceipt, HqSchoolArchiveDates } from '@hon/contracts';
import type { HqSchoolVisitEnterReceipt, HqSchoolVisitLeaveReceipt, HqSchoolVisits } from '@hon/contracts';
import type { StaffSearchKind, StaffSearchResponse } from '@hon/contracts';
import { SCHOOL_PAY_RUNNER_PRINCIPAL_ID, SCHOOL_PAY_RUNNER_SOURCE } from '@hon/contracts';
export interface ResolvedStaffReportingScope {
  organizationId: string;
  schoolId: string;
}

export interface StaffReportingSchoolChoice extends ResolvedStaffReportingScope {
  organizationName: string;
  schoolName: string;
}

export interface ResolvedPrincipalScope {
  principalId: string;
  organizationId: string;
  schoolId: string;
}

interface TestingCertificateRuntimeContext extends TenantTransactionContext {
  externalSubject: string;
  source: 'HUMAN_UI';
  idempotencyKey: string;
  correlationId: string;
}

export interface ResolvedHqOperatorScope {
  principalId: string;
  hqRole: 'HON_HQ_OWNER' | 'HON_HQ_OPERATOR' | 'HON_HQ_SUPPORT';
}

export interface ResolvedParentFamilyScope extends ResolvedPrincipalScope {
  familyId: string;
  accessLevel: 'PRIMARY_GUARDIAN' | 'SECONDARY_GUARDIAN' | 'VIEWER';
}

export interface HqSchoolProvisioningCommand {
  externalSubject: string;
  /** The HQ principal the human screen verified; the database refuses before any write unless it is the actor. */
  expectedPrincipalId: string;
  legalName: string;
  displayName: string;
  schoolName: string;
  schoolSlug: string;
  timezone: string;
  initialTier: HonTier;
  idempotencyKey: string;
  requestFingerprint: string;
  requestId: string;
  correlationId: string;
}

export interface HqSchoolProvisioningResult {
  organizationId: string;
  schoolId: string;
  ownerRoleId: string;
  replayed: boolean;
  actorPrincipalId: string;
  entitlementStatus: string;
}

/** BEGIN for a read that must see one consistent snapshot and cannot write. */
const READ_SNAPSHOT = 'BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY';
// Session limits for one short transaction. The two spellings of each are the same settings; both are kept as they were sent.
const SHORT_WRITE_LIMITS = "SET LOCAL statement_timeout='5s'; SET LOCAL lock_timeout='3s'; SET LOCAL log_parameter_max_length_on_error=0";
const LONG_WRITE_LIMITS = "SET LOCAL statement_timeout='10s'; SET LOCAL lock_timeout='3s'; SET LOCAL log_parameter_max_length_on_error=0";
const SPACED_SHORT_LIMITS = "SET LOCAL statement_timeout = '5s'; SET LOCAL lock_timeout = '3s'; SET LOCAL log_parameter_max_length_on_error = 0";
const SPACED_LONG_LIMITS = "SET LOCAL statement_timeout = '10s'; SET LOCAL lock_timeout = '3s'; SET LOCAL log_parameter_max_length_on_error = 0";

/** The `data` of the one row a fixed call answers, or `unavailable` when it answers none. */
function firstData<T>(result: QueryResult<{ data: T }>, unavailable: string): T {
  if (!result.rows[0]) throw new Error(unavailable);
  return result.rows[0].data;
}
/** Same, for the allow-listed calls that must answer exactly one row. */
function onlyData<T>(result: QueryResult<{ data: T }>, unavailable: string): T {
  if (result.rows.length !== 1) throw new Error(unavailable);
  return result.rows[0]!.data;
}

const CHAMPIONS_CLUB_CALLS = {
  issueReferralCode: { sql: 'SELECT hon.issue_champions_referral_code($1,$2::uuid,$3::uuid,$4::uuid,$5::uuid) AS data', arity: 5, readOnly: false },
  readSchoolView: { sql: 'SELECT hon.read_champions_school_view($1,$2::uuid) AS data', arity: 2, readOnly: true },
  readProgram: { sql: 'SELECT hon.read_champions_program_from_hq($1) AS data', arity: 1, readOnly: true },
  createPolicyDraft: { sql: 'SELECT hon.create_champions_policy_draft($1,$2::jsonb,$3::uuid,$4::uuid,$5::uuid) AS data', arity: 5, readOnly: false },
  publishPolicy: { sql: 'SELECT hon.publish_champions_policy($1,$2::uuid,$3::uuid,$4::uuid,$5::uuid) AS data', arity: 5, readOnly: false },
  captureAttribution: { sql: 'SELECT hon.capture_champions_attribution($1,$2::jsonb,$3::uuid,$4::uuid,$5::uuid) AS data', arity: 5, readOnly: false },
  decideAttribution: { sql: 'SELECT hon.decide_champions_attribution($1,$2::uuid,$3::jsonb,$4::uuid,$5::uuid,$6::uuid) AS data', arity: 6, readOnly: false },
  readAttributions: { sql: 'SELECT hon.read_champions_attributions_from_hq($1,$2) AS data', arity: 2, readOnly: true },
  readRewardProgram: { sql: 'SELECT hon.read_champions_reward_program_from_hq($1) AS data', arity: 1, readOnly: true },
  createRewardPolicyDraft: { sql: 'SELECT hon.create_champions_reward_policy_draft($1,$2::jsonb,$3::uuid,$4::uuid,$5::uuid) AS data', arity: 5, readOnly: false },
  publishRewardPolicy: { sql: 'SELECT hon.publish_champions_reward_policy($1,$2::uuid,$3::uuid,$4::uuid,$5::uuid) AS data', arity: 5, readOnly: false },
  reconcileRewards: { sql: 'SELECT hon.reconcile_champions_rewards($1,$2::uuid,$3::uuid,$4::uuid,$5::uuid) AS data', arity: 5, readOnly: false },
  decideReward: { sql: 'SELECT hon.decide_champions_reward($1,$2::uuid,$3::jsonb,$4::uuid,$5::uuid,$6::uuid) AS data', arity: 6, readOnly: false },
  readRewardLedger: { sql: 'SELECT hon.read_champions_reward_ledger_from_hq($1,$2) AS data', arity: 2, readOnly: true },
  readSchoolRewards: { sql: 'SELECT hon.read_champions_school_rewards($1,$2::uuid) AS data', arity: 2, readOnly: true },
  readHqLeaderboard: { sql: 'SELECT hon.read_champions_leaderboard_from_hq($1,$2,$3) AS data', arity: 3, readOnly: true },
  readHqSchoolStatistics: { sql: 'SELECT hon.read_champions_school_statistics_from_hq($1,$2::uuid) AS data', arity: 2, readOnly: true },
  setLeaderboardHold: { sql: 'SELECT hon.set_champions_leaderboard_hold($1,$2::jsonb,$3::uuid,$4::uuid,$5::uuid) AS data', arity: 5, readOnly: false },
  readSchoolLeaderboard: { sql: 'SELECT hon.read_champions_leaderboard_for_school($1,$2::uuid,$3,$4) AS data', arity: 4, readOnly: true },
  readSchoolStatistics: { sql: 'SELECT hon.read_champions_school_statistics($1,$2::uuid) AS data', arity: 2, readOnly: true },
  setLeaderboardPreference: { sql: 'SELECT hon.set_champions_leaderboard_preference($1,$2::uuid,$3::jsonb,$4::uuid,$5::uuid,$6::uuid) AS data', arity: 6, readOnly: false },
  commandContest: { sql: 'SELECT hon.command_champions_contest($1,$2::uuid,$3::jsonb,$4::uuid,$5::uuid,$6::uuid) AS data', arity: 6, readOnly: false },
  readContests: { sql: 'SELECT hon.read_champions_contests_from_hq($1,$2) AS data', arity: 2, readOnly: true },
  readContest: { sql: 'SELECT hon.read_champions_contest_from_hq($1,$2::uuid) AS data', arity: 2, readOnly: true },
  readSchoolContests: { sql: 'SELECT hon.read_champions_contests_for_school($1,$2::uuid) AS data', arity: 2, readOnly: true },
  readOverview: { sql: 'SELECT hon.read_champions_overview_from_hq($1) AS data', arity: 1, readOnly: true },
} as const;
export type ChampionsClubOperation = keyof typeof CHAMPIONS_CLUB_CALLS;

// HON subscription catalog (B1): HON billing schools. Separate from school-to-family billing.
const SAAS_BILLING_CALLS = {
  recordSubscriptionGeneration: { sql: 'SELECT hon.record_saas_subscription_generation($1,$2::uuid,$3::jsonb,$4::uuid,$5::uuid,$6::uuid) AS data', arity: 6, readOnly: false },
  readSubscriptionGeneration: { sql: 'SELECT hon.read_saas_subscription_generation($1,$2::uuid,$3::uuid) AS data', arity: 3, readOnly: true },
  readSubscriptionGenerationHq: { sql: 'SELECT hon.read_saas_subscription_generation_from_hq($1,$2::uuid) AS data', arity: 2, readOnly: true },
  startScheduleBinding: { sql: 'SELECT hon.start_saas_schedule_binding($1,$2::uuid,$3::jsonb,$4::uuid,$5::uuid,$6::uuid) AS data', arity: 6, readOnly: false },
  recordScheduleBindingObservation: { sql: 'SELECT hon.record_saas_schedule_binding_observation($1::uuid,$2::jsonb,$3::uuid,$4::uuid) AS data', arity: 4, readOnly: false },
  recordScheduleBindingReconciliation: { sql: 'SELECT hon.record_saas_schedule_binding_reconciliation($1::uuid,$2::jsonb) AS data', arity: 2, readOnly: false },
  recordScheduleBindingExpiry: { sql: 'SELECT hon.record_saas_schedule_binding_expiry($1::uuid,$2::jsonb) AS data', arity: 2, readOnly: false },
  recordSchedulePastDueSuspension: { sql: 'SELECT hon.record_saas_schedule_past_due_suspension($1::uuid) AS data', arity: 1, readOnly: false },
  listSchedulePastDueBindings: { sql: 'SELECT hon.list_saas_schedule_past_due_bindings($1::integer) AS data', arity: 1, readOnly: true },
  applyScheduleWelcomeCredit: { sql: 'SELECT hon.apply_saas_schedule_welcome_credit($1::text,$2::uuid,$3::jsonb,$4::uuid,$5::uuid,$6::uuid) AS data', arity: 6, readOnly: false },
  retryScheduleAccess: { sql: 'SELECT hon.retry_saas_schedule_access($1::text,$2::uuid,$3::jsonb,$4::uuid,$5::uuid,$6::uuid) AS data', arity: 6, readOnly: false },
  readPaidReviews: { sql: 'SELECT hon.read_saas_paid_reviews($1::text,$2::text) AS data', arity: 2, readOnly: true },
  readFounderPoolHq: { sql: 'SELECT hon.read_saas_founder_pool_from_hq($1::text) AS data', arity: 1, readOnly: true },
  readFounderAvailabilitySchool: { sql: 'SELECT hon.read_saas_founder_availability_for_school($1::text,$2::uuid) AS data', arity: 2, readOnly: true },
  resolvePaidReview: { sql: 'SELECT hon.resolve_saas_paid_review($1::text,$2::jsonb,$3::uuid,$4::uuid,$5::uuid) AS data', arity: 5, readOnly: false },
  verifyPaidReviewRefund: { sql: 'SELECT hon.verify_saas_paid_review_refund($1::text,$2::uuid,$3::jsonb,$4::uuid,$5::uuid,$6::uuid) AS data', arity: 6, readOnly: false },
  cancelScheduleBinding: { sql: 'SELECT hon.cancel_saas_schedule_binding($1::text,$2::uuid,$3::uuid,$4::jsonb,$5::uuid,$6::uuid,$7::uuid) AS data', arity: 7, readOnly: false },
  readScheduleBinding: { sql: 'SELECT hon.read_saas_schedule_binding($1,$2::uuid,$3::uuid) AS data', arity: 3, readOnly: true },
  // 0783: the HQ owner's live payment program for HON OS plans (starts OFF) and the school's checkout mode.
  readLivePaymentProgram: { sql: 'SELECT hon.read_saas_live_payment_program($1) AS data', arity: 1, readOnly: true },
  setLivePaymentProgram: { sql: 'SELECT hon.set_saas_live_payment_program($1,$2::jsonb,$3::uuid,$4::uuid,$5::uuid) AS data', arity: 5, readOnly: false },
  readSchoolCheckoutMode: { sql: 'SELECT hon.read_saas_school_checkout_mode($1,$2::uuid) AS data', arity: 2, readOnly: true },
  readSchoolLocationPricing: { sql: 'SELECT hon.read_saas_school_location_pricing($1,$2::uuid) AS data', arity: 2, readOnly: true },
  requestLocationChange: { sql: 'SELECT hon.request_saas_location_change($1,$2::uuid,$3::jsonb,$4::uuid,$5::uuid,$6::uuid) AS data', arity: 6, readOnly: false },
  completeLocationChange: { sql: 'SELECT hon.complete_saas_location_change($1,$2::uuid,$3::uuid,$4::jsonb,$5::uuid,$6::uuid) AS data', arity: 6, readOnly: false },
  readLocationChanges: { sql: 'SELECT hon.read_saas_location_changes($1,$2::uuid) AS data', arity: 2, readOnly: true },
  resumeLocationChange: { sql: 'SELECT hon.resume_saas_location_change($1,$2::uuid,$3::uuid) AS data', arity: 3, readOnly: true },
  locationChangeInvoiceKnown: { sql: 'SELECT jsonb_build_object(\'known\', hon.saas_location_change_invoice_known($1::uuid,$2)) AS data', arity: 2, readOnly: true },
  readLifetimeSwitchQuote: { sql: 'SELECT hon.read_saas_hon_os_lifetime_switch_quote($1,$2::uuid) AS data', arity: 2, readOnly: true },
  startLifetimeSwitch: { sql: 'SELECT hon.start_saas_schedule_lifetime_switch($1,$2::uuid,$3::jsonb,$4::uuid,$5::uuid,$6::uuid) AS data', arity: 6, readOnly: false },
  readHqLifetimeSwitches: { sql: 'SELECT hon.read_saas_hq_lifetime_switches($1,$2::integer) AS data', arity: 2, readOnly: true },
  readScheduleBindingHq: { sql: 'SELECT hon.read_saas_schedule_binding_from_hq($1,$2::uuid) AS data', arity: 2, readOnly: true },
  readScheduleBindingForProvider: { sql: 'SELECT hon.read_saas_schedule_binding_for_provider($1::uuid) AS data', arity: 1, readOnly: true },
  ingestScheduleEvidence: { sql: 'SELECT hon.ingest_saas_schedule_evidence($1::jsonb,$2) AS data', arity: 2, readOnly: false },
  recordPriceSchedule: { sql: 'SELECT hon.record_saas_price_schedule($1,$2::jsonb,$3::uuid,$4::uuid,$5::uuid) AS data', arity: 5, readOnly: false },
  readPriceSchedule: { sql: 'SELECT hon.read_saas_price_schedule($1,$2::uuid) AS data', arity: 2, readOnly: true },
  previewPriceAcceptance: { sql: 'SELECT hon.preview_saas_price_acceptance($1,$2::uuid,$3::uuid) AS data', arity: 3, readOnly: true },
  acceptPriceSchedule: { sql: 'SELECT hon.accept_saas_price_schedule($1,$2::uuid,$3::jsonb,$4::uuid,$5::uuid,$6::uuid) AS data', arity: 6, readOnly: false },
  readPriceAcceptance: { sql: 'SELECT hon.read_saas_price_acceptance($1,$2::uuid,$3::uuid) AS data', arity: 3, readOnly: true },
  readCatalog: { sql: 'SELECT hon.read_saas_catalog_from_hq($1) AS data', arity: 1, readOnly: true },
  createCatalogDraft: { sql: 'SELECT hon.create_saas_catalog_draft($1,$2::jsonb,$3::uuid,$4::uuid,$5::uuid) AS data', arity: 5, readOnly: false },
  publishCatalog: { sql: 'SELECT hon.publish_saas_catalog($1,$2::uuid,$3::uuid,$4::uuid,$5::uuid) AS data', arity: 5, readOnly: false },
  readFounderReservations: { sql: 'SELECT hon.read_saas_founder_reservations_from_hq($1,$2) AS data', arity: 2, readOnly: true },
  reserveFounder: { sql: 'SELECT hon.reserve_saas_founder_offer($1,$2::jsonb,$3::uuid,$4::uuid,$5::uuid) AS data', arity: 5, readOnly: false },
  releaseFounder: { sql: 'SELECT hon.release_saas_founder_reservation($1,$2::uuid,$3::jsonb,$4::uuid,$5::uuid,$6::uuid) AS data', arity: 6, readOnly: false },
  readSubscriptions: { sql: 'SELECT hon.read_saas_subscriptions_from_hq($1,$2) AS data', arity: 2, readOnly: true },
  readOrganizationSubscription: { sql: 'SELECT hon.read_saas_organization_subscription_from_hq($1,$2::uuid) AS data', arity: 2, readOnly: true },
  recordSubscription: { sql: 'SELECT hon.record_saas_subscription($1,$2::jsonb,$3::uuid,$4::uuid,$5::uuid) AS data', arity: 5, readOnly: false },
  commandSubscription: { sql: 'SELECT hon.command_saas_subscription($1,$2::uuid,$3::jsonb,$4::uuid,$5::uuid,$6::uuid) AS data', arity: 6, readOnly: false },
  // B2: HON invoices and payment evidence (recordkeeping; nothing is collected or sent).
  readInvoices: { sql: 'SELECT hon.read_saas_invoices_from_hq($1,$2) AS data', arity: 2, readOnly: true },
  readInvoice: { sql: 'SELECT hon.read_saas_invoice_from_hq($1,$2::uuid) AS data', arity: 2, readOnly: true },
  readPaymentStanding: { sql: 'SELECT hon.read_saas_payment_standing_from_hq($1,$2::uuid) AS data', arity: 2, readOnly: true },
  createInvoiceDraft: { sql: 'SELECT hon.create_saas_invoice_draft($1,$2::jsonb,$3::uuid,$4::uuid,$5::uuid) AS data', arity: 5, readOnly: false },
  commandInvoice: { sql: 'SELECT hon.command_saas_invoice($1,$2::uuid,$3::jsonb,$4::uuid,$5::uuid,$6::uuid) AS data', arity: 6, readOnly: false },
  recordPaymentEvidence: { sql: 'SELECT hon.record_saas_payment_evidence($1,$2::uuid,$3::jsonb,$4::uuid,$5::uuid,$6::uuid) AS data', arity: 6, readOnly: false },
  // B3: premium AI credit accounting (no purchase, top-up, overage or provider call).
  readCreditProgram: { sql: 'SELECT hon.read_saas_credit_program_from_hq($1) AS data', arity: 1, readOnly: true },
  readOrganizationCredits: { sql: 'SELECT hon.read_saas_organization_credits_from_hq($1,$2::uuid) AS data', arity: 2, readOnly: true },
  setCreditProgram: { sql: 'SELECT hon.set_saas_credit_program($1,$2::jsonb,$3::uuid,$4::uuid,$5::uuid) AS data', arity: 5, readOnly: false },
  recordCostEvidence: { sql: 'SELECT hon.record_saas_provider_cost_evidence($1,$2::jsonb,$3::uuid,$4::uuid,$5::uuid) AS data', arity: 5, readOnly: false },
  createPricingDraft: { sql: 'SELECT hon.create_saas_pricing_draft($1,$2::jsonb,$3::uuid,$4::uuid,$5::uuid) AS data', arity: 5, readOnly: false },
  publishPricing: { sql: 'SELECT hon.publish_saas_pricing($1,$2::uuid,$3::uuid,$4::uuid,$5::uuid) AS data', arity: 5, readOnly: false },
  commandAllowance: { sql: 'SELECT hon.command_saas_credit_allowance($1,$2::jsonb,$3::uuid,$4::uuid,$5::uuid) AS data', arity: 5, readOnly: false },
  resolveCreditReservation: { sql: 'SELECT hon.resolve_saas_credit_reservation($1,$2::uuid,$3::jsonb,$4::uuid,$5::uuid,$6::uuid) AS data', arity: 6, readOnly: false },
  readSchoolCredits: { sql: 'SELECT hon.read_saas_school_credits($1,$2::uuid) AS data', arity: 2, readOnly: true },
  estimatePremiumOperation: { sql: 'SELECT hon.estimate_saas_premium_operation($1,$2::uuid,$3,$4::integer) AS data', arity: 4, readOnly: true },
  reservePremiumCredits: { sql: 'SELECT hon.reserve_saas_premium_credits($1,$2::uuid,$3::jsonb,$4::uuid,$5::uuid,$6::uuid) AS data', arity: 6, readOnly: false },
  settlePremiumCredits: { sql: 'SELECT hon.settle_saas_premium_credits($1,$2::uuid,$3::jsonb,$4::uuid,$5::uuid,$6::uuid) AS data', arity: 6, readOnly: false },
  // CW1: HON OS creative credit wallet (no provider call, no card charge; purchases are recorded intents only).
  setCreativeProgram: { sql: 'SELECT hon.set_saas_creative_program($1,$2::jsonb,$3::uuid,$4::uuid,$5::uuid) AS data', arity: 5, readOnly: false },
  publishCreativeRates: { sql: 'SELECT hon.publish_saas_creative_rates($1,$2::jsonb,$3::uuid,$4::uuid,$5::uuid) AS data', arity: 5, readOnly: false },
  grantCreativeCredits: { sql: 'SELECT hon.grant_saas_creative_credits_from_hq($1,$2::uuid,$3::jsonb,$4::uuid,$5::uuid,$6::uuid) AS data', arity: 6, readOnly: false },
  debitCreativeLot: { sql: 'SELECT hon.debit_saas_creative_lot_from_hq($1,$2::uuid,$3::jsonb,$4::uuid,$5::uuid,$6::uuid) AS data', arity: 6, readOnly: false },
  resolveCreativeReservation: { sql: 'SELECT hon.resolve_saas_creative_reservation_from_hq($1,$2::uuid,$3::jsonb,$4::uuid,$5::uuid,$6::uuid) AS data', arity: 6, readOnly: false },
  recordCreativeCost: { sql: 'SELECT hon.record_saas_creative_cost_from_hq($1,$2::uuid,$3::jsonb,$4::uuid,$5::uuid,$6::uuid) AS data', arity: 6, readOnly: false },
  readCreativeWalletFromHq: { sql: 'SELECT hon.read_saas_creative_wallet_from_hq($1,$2::uuid) AS data', arity: 2, readOnly: true },
  readCreativeWalletsFromHq: { sql: 'SELECT hon.read_saas_creative_wallets_from_hq($1) AS data', arity: 1, readOnly: true },
  readSchoolCreativeWallet: { sql: 'SELECT hon.read_saas_creative_wallet($1,$2::uuid) AS data', arity: 2, readOnly: true },
  openCreativeWindow: { sql: 'SELECT hon.open_saas_creative_window($1,$2::uuid,$3::uuid,$4::uuid,$5::uuid) AS data', arity: 5, readOnly: false },
  reserveCreativeCredits: { sql: 'SELECT hon.reserve_saas_creative_credits($1,$2::uuid,$3::jsonb,$4::uuid,$5::uuid,$6::uuid) AS data', arity: 6, readOnly: false },
  settleCreativeCredits: { sql: 'SELECT hon.settle_saas_creative_credits($1,$2::uuid,$3::jsonb,$4::uuid,$5::uuid,$6::uuid) AS data', arity: 6, readOnly: false },
  createCreativeTopupPurchase: { sql: 'SELECT hon.create_saas_creative_topup_purchase($1,$2::uuid,$3::jsonb,$4::uuid,$5::uuid,$6::uuid) AS data', arity: 6, readOnly: false },
  // CS1 (0216, proposed): Creative Studio generations on the school's creative wallet (no provider is called by the database).
  createCreativeGeneration: { sql: 'SELECT hon.create_creative_generation($1,$2::uuid,$3::jsonb,$4::jsonb,$5::uuid,$6::uuid,$7::uuid) AS data', arity: 7, readOnly: false },
  recordCreativeGenerationResult: { sql: 'SELECT hon.record_creative_generation_result($1,$2::uuid,$3::jsonb) AS data', arity: 3, readOnly: false },
  readCreativeGenerations: { sql: 'SELECT hon.read_creative_generations($1,$2::uuid) AS data', arity: 2, readOnly: true },
  readCreativeGeneration: { sql: 'SELECT hon.read_creative_generation($1,$2::uuid,$3::uuid) AS data', arity: 3, readOnly: true },
  // A1 (0276): Creative Studio avatars, each made by one CS1 generation (recorded with recordCreativeGenerationResult).
  createCreativeAvatar: { sql: 'SELECT hon.create_creative_avatar($1,$2::uuid,$3::jsonb,$4::jsonb,$5::uuid,$6::uuid,$7::uuid) AS data', arity: 7, readOnly: false },
  readCreativeAvatars: { sql: 'SELECT hon.read_creative_avatars($1,$2::uuid) AS data', arity: 2, readOnly: true },
  readCreativeAvatar: { sql: 'SELECT hon.read_creative_avatar($1,$2::uuid,$3::uuid) AS data', arity: 3, readOnly: true },
  // A2 (0277): avatar videos, each one CS1 generation of avatar.video for a READY avatar.
  createCreativeAvatarVideo: { sql: 'SELECT hon.create_creative_avatar_video($1,$2::uuid,$3::jsonb,$4::jsonb,$5::uuid,$6::uuid,$7::uuid) AS data', arity: 7, readOnly: false },
  readCreativeAvatarVideos: { sql: 'SELECT hon.read_creative_avatar_videos($1,$2::uuid) AS data', arity: 2, readOnly: true },
  readCreativeAvatarVideo: { sql: 'SELECT hon.read_creative_avatar_video($1,$2::uuid,$3::uuid) AS data', arity: 3, readOnly: true },
  // C1 (0354): asynchronous provider jobs (permit before sending, then the provider's job id) and the HQ daily limits.
  beginCreativeProviderSubmission: { sql: 'SELECT hon.begin_creative_provider_submission($1,$2::uuid) AS data', arity: 2, readOnly: false },
  recordCreativeProviderSubmission: { sql: 'SELECT hon.record_creative_provider_submission($1,$2::uuid,$3) AS data', arity: 3, readOnly: false },
  commandCreativeProviderDailyLimit: { sql: 'SELECT hon.command_creative_provider_daily_limit($1,$2::jsonb,$3::uuid) AS data', arity: 3, readOnly: false },
  commandCreativeSchoolDailyCaps: { sql: 'SELECT hon.command_creative_school_daily_caps($1,$2::jsonb,$3::uuid) AS data', arity: 3, readOnly: false },
  readCreativeLimitsFromHq: { sql: 'SELECT hon.read_creative_limits_from_hq($1) AS data', arity: 1, readOnly: true },
  uploadCreativeAvatarPhoto: { sql: 'SELECT hon.upload_creative_avatar_photo($1,$2::uuid,$3::jsonb,$4,$5::uuid) AS data', arity: 5, readOnly: false },
  readCreativeAvatarPhotos: { sql: 'SELECT hon.read_creative_avatar_photos($1,$2::uuid) AS data', arity: 2, readOnly: true },
  readCreativeAvatarPhotoImage: { sql: 'SELECT hon.read_creative_avatar_photo_image($1,$2::uuid,$3::uuid) AS data', arity: 3, readOnly: true },
  deleteCreativeAvatarPhoto: { sql: 'SELECT hon.delete_creative_avatar_photo($1,$2::uuid,$3::uuid) AS data', arity: 3, readOnly: false },
  createCreativePhotoAvatar: { sql: 'SELECT hon.create_creative_photo_avatar($1,$2::uuid,$3::jsonb,$4::jsonb,$5::uuid,$6::uuid,$7::uuid) AS data', arity: 7, readOnly: false },
  authorizeCreativeAssetRead: { sql: 'SELECT hon.authorize_creative_asset_read($1,$2::uuid,$3::uuid) AS data', arity: 3, readOnly: true },
  deleteCreativeAsset: { sql: 'SELECT hon.delete_creative_asset($1,$2::uuid,$3::uuid) AS data', arity: 3, readOnly: false },
  reviewCreativeAsset: { sql: 'SELECT hon.review_creative_asset($1,$2::uuid,$3::uuid,$4) AS data', arity: 4, readOnly: false },
  listCreativeReviewQueue: { sql: 'SELECT hon.list_creative_review_queue($1,$2::uuid,$3::integer) AS data', arity: 3, readOnly: true },
  confirmCreativeAssetRemoved: { sql: 'SELECT hon.confirm_creative_asset_removed($1,$2::uuid,$3::uuid) AS data', arity: 3, readOnly: false },
  // B4: refund guarantee records and Champions reward application (no refund execution, payout or prize).
  readRefundEligibility: { sql: 'SELECT hon.read_saas_refund_eligibility_from_hq($1,$2::uuid,$3::timestamptz) AS data', arity: 3, readOnly: true },
  readRefundRequests: { sql: 'SELECT hon.read_saas_refund_requests_from_hq($1,$2) AS data', arity: 2, readOnly: true },
  readRefundReserve: { sql: 'SELECT hon.read_saas_refund_reserve_from_hq($1) AS data', arity: 1, readOnly: true },
  createRefundRequest: { sql: 'SELECT hon.create_saas_refund_request($1,$2::jsonb,$3::uuid,$4::uuid,$5::uuid) AS data', arity: 5, readOnly: false },
  decideRefundRequest: { sql: 'SELECT hon.decide_saas_refund_request($1,$2::uuid,$3::jsonb,$4::uuid,$5::uuid,$6::uuid) AS data', arity: 6, readOnly: false },
  readRewardPreview: { sql: 'SELECT hon.read_saas_reward_preview_from_hq($1,$2::uuid) AS data', arity: 2, readOnly: true },
  readReferralAlerts: { sql: 'SELECT hon.read_saas_referral_alerts_from_hq($1,$2) AS data', arity: 2, readOnly: true },
  setRewardFulfillment: { sql: 'SELECT hon.set_saas_reward_fulfillment($1,$2::jsonb,$3::uuid,$4::uuid,$5::uuid) AS data', arity: 5, readOnly: false },
  applyChampionsReward: { sql: 'SELECT hon.apply_saas_referral_reward($1,$2::uuid,$3::jsonb,$4::uuid,$5::uuid,$6::uuid) AS data', arity: 6, readOnly: false },
  readCreditApplicationPreview: { sql: 'SELECT hon.read_saas_credit_application_preview($1,$2::uuid) AS data', arity: 2, readOnly: true },
  applyAccountCredit: { sql: 'SELECT hon.apply_saas_account_credit($1,$2::uuid,$3::jsonb,$4::uuid,$5::uuid,$6::uuid) AS data', arity: 6, readOnly: false },
  resolveReferralAlert: { sql: 'SELECT hon.resolve_saas_referral_alert($1,$2::uuid,$3::jsonb,$4::uuid,$5::uuid,$6::uuid) AS data', arity: 6, readOnly: false },
  // B5: hosted checkout and provider-verified payments, test mode only (no charge, refund or card data).
  readPayments: { sql: 'SELECT hon.read_saas_payments_from_hq($1) AS data', arity: 1, readOnly: true },
  readSchoolPlanOptions: { sql: 'SELECT hon.read_saas_school_plan_options($1,$2::uuid) AS data', arity: 2, readOnly: true },
  setPaymentProgram: { sql: 'SELECT hon.set_saas_payment_program($1,$2::jsonb,$3::uuid,$4::uuid,$5::uuid) AS data', arity: 5, readOnly: false },
  createSchoolCheckout: { sql: 'SELECT hon.create_saas_checkout_from_school($1,$2::uuid,$3::jsonb,$4::uuid,$5::uuid,$6::uuid) AS data', arity: 6, readOnly: false },
  createHqCheckout: { sql: 'SELECT hon.create_saas_checkout_from_hq($1,$2::jsonb,$3::uuid,$4::uuid,$5::uuid) AS data', arity: 5, readOnly: false },
  attachCheckoutSession: { sql: 'SELECT hon.attach_saas_checkout_session($1,$2::uuid,$3::jsonb,$4::uuid,$5::uuid,$6::uuid) AS data', arity: 6, readOnly: false },
  cancelCheckout: { sql: 'SELECT hon.cancel_saas_checkout($1,$2::uuid,$3::jsonb,$4::uuid,$5::uuid,$6::uuid) AS data', arity: 6, readOnly: false },
  sweepCheckouts: { sql: 'SELECT hon.sweep_saas_checkouts($1,$2::uuid,$3::uuid,$4::uuid) AS data', arity: 4, readOnly: false },
  // Called only after the API has verified the provider signature; there is no human subject.
  ingestProviderEvent: { sql: 'SELECT hon.ingest_saas_provider_event($1::jsonb,$2) AS data', arity: 2, readOnly: false },
  readSchoolBillingAccount: { sql: 'SELECT hon.read_saas_school_billing_account($1,$2::uuid) AS data', arity: 2, readOnly: true },
  readSchoolInvoices: { sql: 'SELECT hon.read_saas_school_invoices($1,$2::uuid,$3,$4,$5::timestamptz,$6::uuid,$7::integer) AS data', arity: 7, readOnly: true },
  readSchoolInvoice: { sql: 'SELECT hon.read_saas_school_invoice($1,$2::uuid,$3::uuid) AS data', arity: 3, readOnly: true },
  readSchoolAccessStanding: { sql: 'SELECT hon.read_saas_school_access_standing($1,$2::uuid) AS data', arity: 2, readOnly: true },
  readAccessReadiness: { sql: 'SELECT hon.read_saas_access_readiness_from_hq($1,$2::uuid) AS data', arity: 2, readOnly: true },
  readOrganizationAccess: { sql: 'SELECT hon.read_saas_organization_access_from_hq($1,$2::uuid) AS data', arity: 2, readOnly: true },
  awaitFirstPayment: { sql: 'SELECT hon.place_saas_organization_awaiting_payment($1,$2::uuid,$3::jsonb,$4::uuid,$5::uuid,$6::uuid) AS data', arity: 6, readOnly: false },
  retryFirstPaymentActivation: { sql: 'SELECT hon.retry_saas_first_payment_activation($1,$2::uuid,$3::jsonb,$4::uuid,$5::uuid,$6::uuid) AS data', arity: 6, readOnly: false },
  // D9 HQ-owner access exceptions (0185): time-limited free access for testing, demos and approved pilots; never credits.
  readAiUnknownInvocations: { sql: 'SELECT hon.read_ai_unknown_invocations_from_hq($1) AS data', arity: 1, readOnly: true },
  readAiSchoolUsage: { sql: 'SELECT hon.read_ai_school_usage_from_hq($1,$2::timestamptz,$3::timestamptz) AS data', arity: 3, readOnly: true },
  resolveAiUnknownInvocation: { sql: 'SELECT hon.resolve_ai_unknown_invocation($1,$2,$3::uuid,$4::jsonb,$5::uuid,$6::uuid,$7::uuid) AS data', arity: 7, readOnly: false },
  recordAiLateProviderExpense: { sql: 'SELECT hon.record_ai_late_provider_expense($1,$2,$3::uuid,$4::jsonb,$5::uuid,$6::uuid,$7::uuid) AS data', arity: 7, readOnly: false },
  readAiSpendPauses: { sql: 'SELECT hon.read_ai_spend_pauses_from_hq($1) AS data', arity: 1, readOnly: true },
  commandAiSpendPause: { sql: 'SELECT hon.command_ai_spend_pause($1,$2::jsonb,$3::uuid) AS data', arity: 3, readOnly: false },
  // R2 (0288): per-school internal AI cost ceiling and single-school pause (HQ only).
  readAiSchoolCostLimits: { sql: 'SELECT hon.read_ai_school_cost_limits_from_hq($1) AS data', arity: 1, readOnly: true },
  commandAiSchoolCostLimit: { sql: 'SELECT hon.command_ai_school_cost_limit($1,$2::jsonb,$3::uuid) AS data', arity: 3, readOnly: false },
  readAiExceptionAllowances: { sql: 'SELECT hon.read_ai_exception_school_allowances_from_hq($1) AS data', arity: 1, readOnly: true },
  commandAiExceptionAllowance: { sql: 'SELECT hon.command_ai_exception_school_allowance($1,$2::jsonb,$3::uuid) AS data', arity: 3, readOnly: false },
  // 0726: Creative Studio on free-access schools (HQ owner mode OFF / HQ_CREDITS / HON_OWN).
  readCreativeFreeSchools: { sql: 'SELECT hon.read_saas_creative_free_schools_from_hq($1) AS data', arity: 1, readOnly: true },
  commandCreativeFreeSchool: { sql: 'SELECT hon.command_saas_creative_free_school($1,$2::jsonb,$3::uuid) AS data', arity: 3, readOnly: false },
  // CA2a (0420): the Conversation AI program switch (HQ readers read; a human HQ owner changes it).
  readConversationAiProgram: { sql: 'SELECT hon.read_conversation_ai_program_from_hq($1) AS data', arity: 1, readOnly: true },
  commandConversationAiProgram: { sql: 'SELECT hon.command_conversation_ai_program($1,$2::jsonb,$3::uuid) AS data', arity: 3, readOnly: false },
  readAiSchoolCostAlerts: { sql: 'SELECT hon.read_ai_school_cost_alerts_from_hq($1) AS data', arity: 1, readOnly: true },
  commandAiSchoolCostAlertAck: { sql: 'SELECT hon.command_ai_school_cost_alert_acknowledgement($1,$2::jsonb,$3::uuid) AS data', arity: 3, readOnly: false },
  readAccessExceptions: { sql: 'SELECT hon.read_saas_access_exceptions_from_hq($1,$2::uuid) AS data', arity: 2, readOnly: true },
  grantAccessException: { sql: 'SELECT hon.grant_saas_access_exception($1,$2::uuid,$3::jsonb,$4::uuid,$5::uuid,$6::uuid) AS data', arity: 6, readOnly: false },
  revokeAccessException: { sql: 'SELECT hon.revoke_saas_access_exception($1,$2::uuid,$3::jsonb,$4::uuid,$5::uuid,$6::uuid) AS data', arity: 6, readOnly: false },
  closeExpiredAccessExceptions: { sql: 'SELECT hon.close_expired_saas_access_exceptions($1,$2::uuid,$3::uuid,$4::uuid) AS data', arity: 4, readOnly: false },
  readTrialGovernance: { sql: 'SELECT hon.read_saas_trial_governance($1) AS data', arity: 1, readOnly: true },
  readTrialCampaign: { sql: 'SELECT hon.read_saas_trial_campaign($1,$2::uuid) AS data', arity: 2, readOnly: true },
  previewTrialPublication: { sql: 'SELECT hon.preview_saas_trial_publication($1,$2::uuid) AS data', arity: 2, readOnly: true },
  proposeTrialPolicy: { sql: 'SELECT hon.propose_saas_trial_policy($1,$2::jsonb,$3::uuid,$4::uuid,$5::uuid) AS data', arity: 5, readOnly: false },
  decideTrialPolicy: { sql: 'SELECT hon.decide_saas_trial_policy($1,$2::jsonb,$3::uuid,$4::uuid,$5::uuid) AS data', arity: 5, readOnly: false },
  draftTrialCampaign: { sql: 'SELECT hon.draft_saas_trial_campaign($1,$2::jsonb,$3::uuid,$4::uuid,$5::uuid) AS data', arity: 5, readOnly: false },
  publishTrialCampaign: { sql: 'SELECT hon.publish_saas_trial_campaign($1,$2::uuid,$3::jsonb,$4::uuid,$5::uuid,$6::uuid) AS data', arity: 6, readOnly: false },
  withdrawTrialCampaign: { sql: 'SELECT hon.withdraw_saas_trial_campaign($1,$2::uuid,$3::jsonb,$4::uuid,$5::uuid,$6::uuid) AS data', arity: 6, readOnly: false },
  readExceptionPolicy: { sql: 'SELECT hon.read_saas_exception_policy($1) AS data', arity: 1, readOnly: true },
  // B-HQ-1 (0219): read-only HQ overview of every organization's access standing; writes nothing.
  readAccessOverview: { sql: 'SELECT hon.read_saas_access_overview_from_hq($1,$2,$3::timestamptz,$4::uuid,$5::integer) AS data', arity: 5, readOnly: true },
  // C-HQ-3 (0225): read-only HQ detail of one school; names, statuses and counts only.
  // 0248: the HQ owner sets or disables a school's Twilio sending number; nothing is bought or sent.
  // T2 (0352): HQ reads every school's number orders; a human HQ owner approves or rejects one. Nothing is bought here.
  readHqSchoolNumberOrders: { sql: 'SELECT hon.read_hq_school_number_orders($1,$2) AS data', arity: 2, readOnly: true },
  // T2c (0358): the HQ owner records what the school's Twilio subaccount shows for an unsettled order. Calls no provider.
  settleSchoolNumberOrder: { sql: 'SELECT hon.settle_school_number_order_from_hq($1,$2::uuid,$3,$4,$5::integer) AS data', arity: 5, readOnly: false },
  decideSchoolNumberOrder: { sql: 'SELECT hon.decide_school_number_order_from_hq($1,$2::uuid,$3,$4,$5::integer) AS data', arity: 5, readOnly: false },
  readHqSchoolNumberTransfers: { sql: 'SELECT hon.read_hq_school_number_transfers($1,$2) AS data', arity: 2, readOnly: true },
  decideSchoolNumberTransfer: { sql: 'SELECT hon.decide_school_number_transfer_from_hq($1,$2::uuid,$3,$4,$5::integer) AS data', arity: 5, readOnly: false },
  updateSchoolNumberTransfer: { sql: 'SELECT hon.update_school_number_transfer_from_hq($1,$2::uuid,$3,$4,$5::integer) AS data', arity: 5, readOnly: false },
  // T3a (0553): HQ reads every school's A2P registrations; a human HQ owner approves or rejects one submission. Calls no provider.
  readHqSchoolA2pRegistrations: { sql: 'SELECT hon.read_hq_school_a2p_registrations($1,$2) AS data', arity: 2, readOnly: true },
  decideSchoolA2pRegistration: { sql: 'SELECT hon.decide_school_a2p_registration_from_hq($1,$2::uuid,$3,$4,$5::integer) AS data', arity: 5, readOnly: false },
  setSchoolTextSender: { sql: 'SELECT hon.set_school_text_sender_from_hq($1,$2::uuid,$3,$4,$5,$6::boolean,$7::integer) AS data', arity: 7, readOnly: false },
  // 0249: the HQ owner sets the school's forwarding phone and the missed-call text-back switch.
  setSchoolMissedCallSettings: { sql: 'SELECT hon.set_school_missed_call_settings_from_hq($1,$2::uuid,$3,$4::boolean,$5::integer) AS data', arity: 5, readOnly: false },
  // 0250: the HQ owner maps one Facebook account + Lead Gen form to one school pipeline stage for Zernio lead intake.
  setZernioLeadForm: { sql: 'SELECT hon.set_zernio_lead_form_from_hq($1,$2::uuid,$3,$4,$5::uuid,$6::uuid,$7::jsonb,$8,$9::integer) AS data', arity: 9, readOnly: false },
  readHqSchoolDetail: { sql: 'SELECT hon.read_hq_school_detail_from_hq($1,$2::uuid) AS data', arity: 2, readOnly: true },
  // B-HQ-2b (0327): read-only HQ school health counts and the schools-needing-attention list.
  readHqSchoolHealth: { sql: 'SELECT hon.read_hq_school_health($1,$2::uuid) AS data', arity: 2, readOnly: true },
  readHqSchoolsNeedingAttention: { sql: 'SELECT hon.read_hq_schools_needing_attention($1,$2::integer) AS data', arity: 2, readOnly: true },
  // B-HQ-3 (0326): read-only HQ business numbers (list-price MRR, paying schools, sign-ups and trials per UTC month).
  readHqBusinessNumbers: { sql: 'SELECT hon.read_hq_business_numbers($1,$2::integer) AS data', arity: 2, readOnly: true },
  // 0725: HQ California sales tax report (read only) and the HQ-owner rate add.
  readHqCaSalesTax: { sql: 'SELECT hon.read_hq_ca_sales_tax($1,$2,$3::integer) AS data', arity: 3, readOnly: true },
  addHqCaTaxRate: { sql: 'SELECT hon.add_hq_ca_tax_rate($1,$2::jsonb,$3::uuid) AS data', arity: 3, readOnly: false },
  // B-HQ-2 (0232): HQ support records. Reads are read-only; the three commands write only support rows.
  readSupportCases: { sql: 'SELECT hon.read_hq_support_cases($1,$2,$3::uuid,$4::timestamptz,$5::uuid,$6::integer) AS data', arity: 6, readOnly: true },
  readSupportCase: { sql: 'SELECT hon.read_hq_support_case($1,$2::uuid) AS data', arity: 2, readOnly: true },
  readSupportSchools: { sql: 'SELECT hon.read_hq_support_schools($1) AS data', arity: 1, readOnly: true },
  openSupportCase: { sql: 'SELECT hon.open_hq_support_case($1,$2::jsonb,$3::uuid) AS data', arity: 3, readOnly: false },
  readHqCommunications: { sql: 'SELECT hon.read_hq_communications($1,$2::uuid,$3::timestamptz,$4::uuid,$5::integer) AS data', arity: 5, readOnly: true },
  readHqMessage: { sql: 'SELECT hon.read_hq_message($1,$2::uuid) AS data', arity: 2, readOnly: true },
  readHqReplies: { sql: 'SELECT hon.read_hq_replies($1,$2::uuid,$3::integer) AS data', arity: 3, readOnly: true },
  setHqCommunicationSender: { sql: 'SELECT hon.set_hq_communication_sender($1,$2::jsonb,$3::uuid) AS data', arity: 3, readOnly: false },
  retireHqCommunicationSender: { sql: 'SELECT hon.retire_hq_communication_sender($1,$2::uuid,$3::uuid) AS data', arity: 3, readOnly: false },
  readHqNumberOrders: { sql: 'SELECT hon.read_hq_number_orders($1) AS data', arity: 1, readOnly: true },
  startHqNumberOrder: { sql: 'SELECT hon.start_hq_number_order($1,$2::jsonb,$3::uuid) AS data', arity: 3, readOnly: false },
  claimHqNumberOrder: { sql: 'SELECT hon.claim_hq_number_order($1,$2::uuid) AS data', arity: 2, readOnly: false },
  finishHqNumberOrder: { sql: 'SELECT hon.finish_hq_number_order($1,$2::uuid,$3::jsonb) AS data', arity: 3, readOnly: false },
  createHqMessage: { sql: 'SELECT hon.create_hq_message($1,$2::jsonb,$3::uuid) AS data', arity: 3, readOnly: false },
  // HB1 (0712): HQ text and email blasts to school owners. HQ owner only; the reads are read-only.
  readHqBlasts: { sql: 'SELECT hon.read_hq_blasts($1) AS data', arity: 1, readOnly: true },
  readHqBlast: { sql: 'SELECT hon.read_hq_blast($1,$2::uuid) AS data', arity: 2, readOnly: true },
  readHqBlastAudience: { sql: 'SELECT hon.read_hq_blast_audience($1,$2::uuid) AS data', arity: 2, readOnly: true },
  readHqBlastOptions: { sql: 'SELECT hon.read_hq_blast_options($1,$2) AS data', arity: 2, readOnly: true },
  saveHqBlast: { sql: 'SELECT hon.save_hq_blast($1,$2::jsonb,$3::uuid,$4::uuid,$5::uuid) AS data', arity: 5, readOnly: false },
  sendHqBlast: { sql: 'SELECT hon.send_hq_blast($1,$2::jsonb,$3::uuid,$4::uuid,$5::uuid) AS data', arity: 5, readOnly: false },
  cancelHqBlast: { sql: 'SELECT hon.cancel_hq_blast($1,$2::jsonb,$3::uuid,$4::uuid,$5::uuid) AS data', arity: 5, readOnly: false },
  saveHqBlastTemplate: { sql: 'SELECT hon.save_hq_blast_template($1,$2::jsonb,$3::uuid,$4::uuid,$5::uuid) AS data', arity: 5, readOnly: false },
  readHqBlastTemplates: { sql: 'SELECT hon.read_hq_blast_templates($1) AS data', arity: 1, readOnly: true },
  readHqTrialEmails: { sql: 'SELECT hon.read_hq_trial_emails($1) AS data', arity: 1, readOnly: true },
  setHqTrialEmails: { sql: 'SELECT hon.set_hq_trial_emails($1,$2::jsonb,$3::uuid,$4::uuid,$5::uuid) AS data', arity: 5, readOnly: false },
  queueHqMessage: { sql: 'SELECT hon.queue_hq_message($1,$2::uuid,$3::jsonb,$4::uuid) AS data', arity: 4, readOnly: false },
  cancelHqMessage: { sql: 'SELECT hon.cancel_hq_message($1,$2::uuid,$3::jsonb,$4::uuid) AS data', arity: 4, readOnly: false },
  readMyHqContact: { sql: 'SELECT hon.read_my_hq_contact($1) AS data', arity: 1, readOnly: true },
  startMyHqPhone: { sql: 'SELECT hon.start_my_hq_phone($1,$2::jsonb,$3::uuid) AS data', arity: 3, readOnly: false },
  setMyHqTexting: { sql: 'SELECT hon.set_my_hq_texting($1,$2::jsonb,$3::uuid) AS data', arity: 3, readOnly: false },
  removeMyHqPhone: { sql: 'SELECT hon.remove_my_hq_phone($1,$2::jsonb,$3::uuid) AS data', arity: 3, readOnly: false },
  readHqProspects: { sql: 'SELECT hon.read_hq_prospects($1,$2,$3::uuid,$4::timestamptz,$5::uuid,$6::integer) AS data', arity: 6, readOnly: true },
  readHqProspect: { sql: 'SELECT hon.read_hq_prospect($1,$2::uuid) AS data', arity: 2, readOnly: true },
  readHqProspectDemoRequests: { sql: 'SELECT hon.read_hq_prospect_demo_requests($1,$2::uuid) AS data', arity: 2, readOnly: true },
  createHqProspect: { sql: 'SELECT hon.create_hq_prospect($1,$2::jsonb,$3::uuid) AS data', arity: 3, readOnly: false },
  updateHqProspect: { sql: 'SELECT hon.update_hq_prospect($1,$2::uuid,$3::jsonb,$4::uuid) AS data', arity: 4, readOnly: false },
  recordHqProspectConsent: { sql: 'SELECT hon.record_hq_prospect_consent($1,$2::uuid,$3::jsonb,$4::uuid) AS data', arity: 4, readOnly: false },
  readHqProspectBoard: { sql: 'SELECT hon.read_hq_prospect_board($1) AS data', arity: 1, readOnly: true },
  moveHqProspectStage: { sql: 'SELECT hon.move_hq_prospect_stage($1,$2::uuid,$3::jsonb,$4::uuid) AS data', arity: 4, readOnly: false },
  saveHqProspectStages: { sql: 'SELECT hon.save_hq_prospect_stages($1,$2::jsonb,$3::uuid) AS data', arity: 3, readOnly: false },
  addSupportNote: { sql: 'SELECT hon.add_hq_support_note($1,$2::uuid,$3::jsonb,$4::uuid) AS data', arity: 4, readOnly: false },
  changeSupportCase: { sql: 'SELECT hon.change_hq_support_case($1,$2::uuid,$3::jsonb,$4::uuid) AS data', arity: 4, readOnly: false },
  // 0713: HQ replies the school sees, and the HQ alert summary (read-only).
  replySupportCase: { sql: 'SELECT hon.reply_to_hq_support_case($1,$2::uuid,$3::jsonb,$4::uuid) AS data', arity: 4, readOnly: false },
  readSupportAlerts: { sql: 'SELECT hon.read_hq_support_alerts($1) AS data', arity: 1, readOnly: true },
  // M1 (0252): HQ marketing campaigns. Reads are read-only; the three commands write only HQ campaign rows.
  readMarketingCampaigns: { sql: 'SELECT hon.read_hq_marketing_campaigns($1,$2,$3::timestamptz,$4::uuid,$5::integer) AS data', arity: 5, readOnly: true },
  readMarketingCampaign: { sql: 'SELECT hon.read_hq_marketing_campaign($1,$2::uuid) AS data', arity: 2, readOnly: true },
  createMarketingCampaign: { sql: 'SELECT hon.create_hq_marketing_campaign($1,$2::jsonb,$3::uuid) AS data', arity: 3, readOnly: false },
  updateMarketingCampaign: { sql: 'SELECT hon.update_hq_marketing_campaign($1,$2::uuid,$3::jsonb,$4::uuid) AS data', arity: 4, readOnly: false },
  setMarketingCampaignStatus: { sql: 'SELECT hon.set_hq_marketing_campaign_status($1,$2::uuid,$3::jsonb,$4::uuid) AS data', arity: 4, readOnly: false },
  // 0677: HQ ad account connections (HQ owner connects HON's own Google Ads / Meta through Zernio). Records only.
  readHqAdAccounts: { sql: 'SELECT hon.read_hq_ad_accounts($1) AS data', arity: 1, readOnly: true },
  startHqAdConnect: { sql: 'SELECT hon.start_hq_ad_connect($1,$2::jsonb,$3) AS data', arity: 3, readOnly: false },
  recordHqAdProfile: { sql: 'SELECT hon.record_hq_ad_profile($1,$2::uuid,$3) AS data', arity: 3, readOnly: false },
  claimHqAdConnect: { sql: 'SELECT hon.claim_hq_ad_connect($1,$2) AS data', arity: 2, readOnly: false },
  recordHqAdAccounts: { sql: 'SELECT hon.record_hq_ad_accounts($1,$2::uuid,$3::jsonb) AS data', arity: 3, readOnly: false },
  disconnectHqAdAccount: { sql: 'SELECT hon.disconnect_hq_ad_account($1,$2::uuid,$3::jsonb,$4::uuid) AS data', arity: 4, readOnly: false },
  // 0308: HQ plan promotions. HQ reads are read-only; HQ commands write only promotion rows; the school event writes one
  // seen/opened/dismissed row. Nothing here changes prices, offers, checkouts, plans, billing or messages.
  readPlanPromotions: { sql: 'SELECT hon.read_hq_plan_promotions($1,$2,$3::timestamptz,$4::uuid,$5::integer) AS data', arity: 5, readOnly: true },
  readPlanPromotion: { sql: 'SELECT hon.read_hq_plan_promotion($1,$2::uuid) AS data', arity: 2, readOnly: true },
  createPlanPromotion: { sql: 'SELECT hon.create_hq_plan_promotion($1,$2::jsonb,$3::uuid) AS data', arity: 3, readOnly: false },
  updatePlanPromotion: { sql: 'SELECT hon.update_hq_plan_promotion($1,$2::uuid,$3::jsonb,$4::uuid) AS data', arity: 4, readOnly: false },
  setPlanPromotionStatus: { sql: 'SELECT hon.set_hq_plan_promotion_status($1,$2::uuid,$3::jsonb,$4::uuid) AS data', arity: 4, readOnly: false },
  readSchoolPlanPromotions: { sql: 'SELECT hon.read_school_plan_promotions($1,$2::uuid) AS data', arity: 2, readOnly: true },
  recordSchoolPlanPromotionEvent: { sql: 'SELECT hon.record_school_plan_promotion_event($1,$2::uuid,$3::uuid,$4::jsonb) AS data', arity: 4, readOnly: false },
  readHqSchoolPlan: { sql: 'SELECT hon.read_hq_school_plan($1,$2::uuid) AS data', arity: 2, readOnly: true },
  assignHqSchoolPlan: { sql: 'SELECT hon.assign_hq_school_plan($1,$2::uuid,$3::jsonb,$4::uuid) AS data', arity: 4, readOnly: false },
  removeHqSchoolPlan: { sql: 'SELECT hon.remove_hq_school_plan($1,$2::uuid,$3::jsonb,$4::uuid) AS data', arity: 4, readOnly: false },
  readHqCreativeStudio: { sql: 'SELECT hon.read_hq_creative_studio($1) AS data', arity: 1, readOnly: true },
  readHqCreativeGeneration: { sql: 'SELECT hon.read_hq_creative_generation($1,$2::uuid) AS data', arity: 2, readOnly: true },
  setHqCreativeBudget: { sql: 'SELECT hon.set_hq_creative_budget($1,$2::jsonb,$3::uuid) AS data', arity: 3, readOnly: false },
  createHqCreativeGeneration: { sql: 'SELECT hon.create_hq_creative_generation($1,$2::jsonb,$3::jsonb,$4::uuid) AS data', arity: 4, readOnly: false },
  recordHqCreativeGenerationResult: { sql: 'SELECT hon.record_hq_creative_generation_result($1,$2::uuid,$3::jsonb) AS data', arity: 3, readOnly: false },
  resolveHqCreativeGeneration: { sql: 'SELECT hon.resolve_hq_creative_generation($1,$2::uuid,$3::jsonb,$4::uuid) AS data', arity: 4, readOnly: false },
  // 0718: HQ provider jobs (permit under the shared platform daily limit, then the provider's job id), stored files, approval.
  beginHqCreativeProviderSubmission: { sql: 'SELECT hon.begin_hq_creative_provider_submission($1,$2::uuid) AS data', arity: 2, readOnly: false },
  recordHqCreativeProviderSubmission: { sql: 'SELECT hon.record_hq_creative_provider_submission($1,$2::uuid,$3) AS data', arity: 3, readOnly: false },
  authorizeHqCreativeAssetRead: { sql: 'SELECT hon.authorize_hq_creative_asset_read($1,$2::uuid) AS data', arity: 2, readOnly: false },
  deleteHqCreativeAsset: { sql: 'SELECT hon.delete_hq_creative_asset($1,$2::uuid) AS data', arity: 2, readOnly: false },
  confirmHqCreativeAssetRemoved: { sql: 'SELECT hon.confirm_hq_creative_asset_removed($1,$2::uuid) AS data', arity: 2, readOnly: false },
  reviewHqCreativeAsset: { sql: 'SELECT hon.review_hq_creative_asset($1,$2::uuid,$3) AS data', arity: 3, readOnly: false },
  // 0723 HQ avatars.
  readHqCreativeAvatars: { sql: 'SELECT hon.read_hq_creative_avatars($1) AS data', arity: 1, readOnly: true },
  readHqCreativeAvatar: { sql: 'SELECT hon.read_hq_creative_avatar($1,$2::uuid) AS data', arity: 2, readOnly: true },
  createHqCreativeAvatar: { sql: 'SELECT hon.create_hq_creative_avatar($1,$2::jsonb,$3::jsonb,$4::uuid) AS data', arity: 4, readOnly: false },
  createHqCreativeAvatarVideo: { sql: 'SELECT hon.create_hq_creative_avatar_video($1,$2::jsonb,$3::jsonb,$4::uuid) AS data', arity: 4, readOnly: false },
  readHqCreativeTwins: { sql: 'SELECT hon.read_hq_creative_twins($1) AS data', arity: 1, readOnly: true },
  readHqCreativeTwinMedia: { sql: 'SELECT hon.read_hq_creative_twin_media($1,$2::uuid,$3) AS data', arity: 3, readOnly: true },
  saveHqCreativeTwin: { sql: 'SELECT hon.save_hq_creative_twin($1,$2::jsonb,$3,$4,$5::uuid) AS data', arity: 5, readOnly: false },
  deleteHqCreativeTwin: { sql: 'SELECT hon.delete_hq_creative_twin($1,$2::uuid) AS data', arity: 2, readOnly: false },
  // 0678 HQ Creative designs.
  readHqCreativeDesigns: { sql: 'SELECT hon.read_hq_creative_designs($1,$2::jsonb) AS data', arity: 2, readOnly: true },
  readHqCreativeDesign: { sql: 'SELECT hon.read_hq_creative_design($1,$2::jsonb) AS data', arity: 2, readOnly: true },
  readHqCreativeDesignPhoto: { sql: 'SELECT hon.read_hq_creative_design_photo($1,$2::jsonb) AS data', arity: 2, readOnly: true },
  saveHqCreativeDesign: { sql: 'SELECT hon.save_hq_creative_design($1,$2::jsonb,$3::uuid) AS data', arity: 3, readOnly: false },
  setHqCreativeDesignStatus: { sql: 'SELECT hon.set_hq_creative_design_status($1,$2::jsonb,$3::uuid) AS data', arity: 3, readOnly: false },
  addHqCreativeDesignPhoto: { sql: 'SELECT hon.add_hq_creative_design_photo($1,$2::jsonb,$3::uuid) AS data', arity: 3, readOnly: false },
  readHqHonConversation: { sql: 'SELECT hon.read_hq_hon_conversation($1) AS data', arity: 1, readOnly: true },
  readHqHonAgentPerformance: { sql: 'SELECT hon.read_hq_hon_agent_performance($1,$2) AS data', arity: 2, readOnly: true },
  setHqHonBudget: { sql: 'SELECT hon.set_hq_hon_budget($1,$2::jsonb,$3::uuid) AS data', arity: 3, readOnly: false },
  askHqHon: { sql: 'SELECT hon.ask_hq_hon($1,$2::jsonb,$3::uuid) AS data', arity: 3, readOnly: false },
  recordHqHonResult: { sql: 'SELECT hon.record_hq_hon_result($1,$2::uuid,$3::jsonb) AS data', arity: 3, readOnly: false },
  resolveHqHonTurn: { sql: 'SELECT hon.resolve_hq_hon_turn($1,$2::uuid,$3::jsonb,$4::uuid) AS data', arity: 4, readOnly: false },
  decideExceptionPolicy: { sql: 'SELECT hon.decide_saas_exception_policy($1,$2::jsonb,$3::uuid,$4::uuid,$5::uuid) AS data', arity: 5, readOnly: false },
  // HON OS commercial offers (0181): HQ Pricing & Offers and the school purchaser discovery read; no checkout connection.
  readOfferManagement: { sql: 'SELECT hon.read_saas_offer_management_from_hq($1) AS data', arity: 1, readOnly: true },
  readOfferSet: { sql: 'SELECT hon.read_saas_offer_set_from_hq($1,$2::uuid) AS data', arity: 2, readOnly: true },
  createOfferSetDraft: { sql: 'SELECT hon.create_saas_offer_set_draft($1,$2::jsonb,$3::uuid,$4::uuid,$5::uuid) AS data', arity: 5, readOnly: false },
  reviseOfferSetDraft: { sql: 'SELECT hon.revise_saas_offer_set_draft($1,$2::uuid,$3::jsonb,$4::uuid,$5::uuid,$6::uuid) AS data', arity: 6, readOnly: false },
  discardOfferSetDraft: { sql: 'SELECT hon.discard_saas_offer_set_draft($1,$2::uuid,$3::jsonb,$4::uuid,$5::uuid,$6::uuid) AS data', arity: 6, readOnly: false },
  publishOfferSet: { sql: 'SELECT hon.publish_saas_offer_set($1,$2::uuid,$3::jsonb,$4::uuid,$5::uuid,$6::uuid) AS data', arity: 6, readOnly: false },
  stopOfferSales: { sql: 'SELECT hon.stop_saas_offer_sales($1,$2::uuid,$3::jsonb,$4::uuid,$5::uuid,$6::uuid) AS data', arity: 6, readOnly: false },
  readSchoolHonOsOffers: { sql: 'SELECT hon.read_saas_hon_os_offers_for_school($1,$2::uuid) AS data', arity: 2, readOnly: true },
  readSchoolPlanFeatures: { sql: 'SELECT hon.read_school_plan_features($1,$2::uuid) AS data', arity: 2, readOnly: true },
  readSchoolPriceSchedules: { sql: 'SELECT hon.read_saas_school_price_schedules($1,$2::uuid) AS data', arity: 2, readOnly: true },
  createSchoolHonOsCheckout: { sql: 'SELECT hon.create_saas_hon_os_checkout_from_school($1,$2::uuid,$3::jsonb,$4::uuid,$5::uuid,$6::uuid) AS data', arity: 6, readOnly: false },
} as const;
export type SaasBillingOperation = keyof typeof SAAS_BILLING_CALLS;
// Interface language persistence (0171): fixed subject-bound functions; the subject is the verified identity.
const LANGUAGE_CALLS = {
  readMine: { sql: 'SELECT hon.read_my_language_preference($1,$2::uuid) AS data', arity: 2, readOnly: true },
  updateMine: { sql: 'SELECT hon.set_my_language_preference($1,$2::jsonb,$3::uuid,$4::uuid,$5::uuid) AS data', arity: 5, readOnly: false },
  readSchool: { sql: 'SELECT hon.read_school_language_default($1,$2::uuid) AS data', arity: 2, readOnly: true },
  updateSchool: { sql: 'SELECT hon.set_school_language_default($1,$2::uuid,$3::jsonb,$4::uuid,$5::uuid,$6::uuid) AS data', arity: 6, readOnly: false },
} as const;
export type LanguageOperation = keyof typeof LANGUAGE_CALLS;

export type SchoolOwnershipOperation = 'hqRead'|'setPrimary'|'ownerRead';

export type ShopifyOperation = 'read'|'catalog'|'orders'|'start'|'claim'|'record'|'beginSync'|'rotate'|'page'|'finishSync'|'disconnect'
  |'changes'|'propose'|'cancelChange'|'approveChange'|'rotateChange'|'recordChange'|'finance'|'recordFinance'
  |'storefront'|'saveStorefront'|'beginStorefront'|'rotateStorefront'|'finishStorefront';

/** CL5 (0694): the only HQ calling SQL the API may run. */
const HQ_CALLS_CALLS = {
  overview: { sql: 'SELECT hon.read_hq_calling($1) AS data', arity: 1, readOnly: true },
  list: { sql: 'SELECT hon.read_hq_calls($1,$2::jsonb) AS data', arity: 2, readOnly: true },
  settings: { sql: 'SELECT hon.set_hq_calling_settings($1,$2::jsonb) AS data', arity: 2, readOnly: false },
  ringing: { sql: 'SELECT hon.set_my_hq_call_ringing($1,$2::jsonb) AS data', arity: 2, readOnly: false },
  start: { sql: 'SELECT hon.start_hq_call($1,$2::jsonb,$3) AS data', arity: 3, readOnly: false },
  update: { sql: 'SELECT hon.update_hq_call($1,$2::jsonb) AS data', arity: 2, readOnly: false },
  doNotCall: { sql: 'SELECT hon.set_hq_do_not_call($1,$2::jsonb) AS data', arity: 2, readOnly: false },
  recording: { sql: 'SELECT hon.open_hq_call_recording($1,$2::uuid) AS data', arity: 2, readOnly: false },
  phoneToken: { sql: 'SELECT hon.authorize_hq_phone_token($1) AS data', arity: 1, readOnly: false },
} as const;
export type HqCallsOperation = keyof typeof HQ_CALLS_CALLS;

@Injectable()
export class RuntimeDatabaseService implements OnModuleDestroy {
  private pool: Pool | undefined;
  private postureCheck: Promise<void> | undefined;
  private configurationErrorReported = false;

  isConfigured(): boolean {
    return Boolean(process.env.HON_RUNTIME_DATABASE_URL);
  }

  private getPool(): Pool {
    const connectionString = process.env.HON_RUNTIME_DATABASE_URL;
    if (!connectionString) {
      throw new ServiceUnavailableException({
        type: 'https://hon.example/problems/runtime-database-not-configured',
        title: 'HON runtime database is not configured',
        status: 503,
        code: 'PERSISTENCE_NOT_CONFIGURED',
        detail: 'HON refuses to use the privileged migration connection at runtime.',
      });
    }

    if (!this.pool) {
      let options: PoolConfig;
      try {
        options = runtimePoolOptions(connectionString);
      } catch (error) {
        // Logged once per process so a misconfiguration cannot flood (and bill) the log drain.
        if (!this.configurationErrorReported) emitTelemetry('error', 'database.configuration_invalid', { component: 'runtime-database', ...summarizeError(error) });
        this.configurationErrorReported = true;
        throw new ServiceUnavailableException({
          type: 'https://hon.example/problems/runtime-database-not-configured',
          title: 'HON runtime database is not configured',
          status: 503,
          code: 'PERSISTENCE_NOT_CONFIGURED',
          detail: 'HON requires a verified TLS connection to its runtime database.',
        });
      }
      const pool = new Pool(options);
      // An idle client can fail when the database or pooler restarts. Without a listener the pool's
      // 'error' event would crash the process; the pool already discards the broken client.
      pool.on('error', (error) => emitTelemetry('warn', 'database.idle_client_error', { component: 'runtime-database', ...summarizeError(error) }));
      this.pool = pool;
    }
    return this.pool;
  }

  async probe(): Promise<void> {
    await this.assertRuntimePosture();
    await this.getPool().query('SELECT 1');
  }

  async submitKioskHandoff(terminalSession: string, claim: string): Promise<void> {
    await this.assertRuntimePosture();
    const client = await this.getPool().connect();
    try {
      await client.query('BEGIN');
      await client.query("SET LOCAL statement_timeout='5s'; SET LOCAL lock_timeout='3s'; SET LOCAL log_parameter_max_length_on_error=0");
      const logging = await client.query<{ safe: boolean }>("SELECT current_setting('log_parameter_max_length')='0' safe");
      if (logging.rows[0]?.safe !== true) throw new Error('KIOSK_UNAVAILABLE');
      await client.query('SELECT hon.submit_kiosk_handoff($1,$2)', [terminalSession,claim]);
      await client.query('COMMIT');
    } catch {
      await client.query('ROLLBACK').catch(() => {});
      throw new Error('KIOSK_UNAVAILABLE');
    } finally { client.release(); }
  }

  /**
   * 0655: records one native app hand-off code as used. True the first time (app, jti) is seen, false for a replay.
   * A refused code (22023) is false; any other database failure rejects, so the caller issues no session and the app may try again.
   */
  async redeemMobileHandoff(app: 'family' | 'staff', jti: string, expiresAt: Date): Promise<boolean> {
    await this.assertRuntimePosture();
    const client = await this.getPool().connect();
    try {
      await client.query('BEGIN');
      await client.query("SET LOCAL statement_timeout='5s'; SET LOCAL lock_timeout='3s'; SET LOCAL log_parameter_max_length_on_error=0");
      const result = await client.query<{ fresh: boolean }>('SELECT hon.redeem_mobile_handoff($1,$2,$3) AS fresh', [app, jti, expiresAt.toISOString()]);
      await client.query('COMMIT');
      return result.rows[0]?.fresh === true;
    } catch (error) {
      await client.query('ROLLBACK').catch(() => {});
      // 22023: the database refused the code itself (for example it expired in its last second): a definite "no",
      // not an outage, so the app is told to sign in again rather than to retry.
      if ((error as { code?: unknown } | null)?.code === '22023') return false;
      throw error;
    } finally { client.release(); }
  }

  /**
   * One short transaction on its own pooled client, with no tenant settings: begin, the session limits, the work, commit.
   * `afterCommit` checks the answer inside the same guard, so a refused answer still sends ROLLBACK as it always has.
   * Any failure rolls back (a failed rollback never hides the first error), then `onError` may translate it; the client
   * always goes back to the pool. The runtime role check and getting a client stay outside the guard.
   */
  private async shortTransaction<R, T = R>(begin: string, limits: string, work: (client: PoolClient) => Promise<R>,
    options: { afterCommit?: (result: R) => T; onError?: (error: unknown) => T } = {}): Promise<T> {
    await this.assertRuntimePosture();
    const client = await this.getPool().connect();
    try {
      await client.query(begin);
      await client.query(limits);
      const result = await work(client);
      await client.query('COMMIT');
      return options.afterCommit ? options.afterCommit(result) : result as unknown as T;
    } catch (error) {
      await client.query('ROLLBACK').catch(() => undefined);
      if (options.onError) return options.onError(error);
      throw error;
    } finally { client.release(); }
  }

  private async assertRuntimePosture(): Promise<void> {
    this.postureCheck ??= (async () => {
      const result = await this.getPool().query<{ rolsuper: boolean; rolbypassrls: boolean }>(
        `SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = current_user`,
      );
      const role = result.rows[0];
      if (!role || role.rolsuper || role.rolbypassrls) {
        throw new ServiceUnavailableException({
          type: 'https://hon.example/problems/runtime-database-role-unsafe',
          title: 'HON runtime database role is unsafe',
          status: 503,
          code: 'PERSISTENCE_NOT_CONFIGURED',
          detail: 'HON requires a non-superuser PostgreSQL role without BYPASSRLS for runtime data access.',
        });
      }
    })();
    try {
      await this.postureCheck;
    } catch (error) {
      this.postureCheck = undefined;
      throw error;
    }
  }

  /** Dashboard-only default. No selector, principal metadata, or candidate list. */
  async resolveCurrentStaffReportingScope(externalSubject: string): Promise<ResolvedStaffReportingScope | undefined> {
    await this.assertRuntimePosture();
    const result = await this.getPool().query<ResolvedStaffReportingScope>(
      'SELECT organization_id AS "organizationId", school_id AS "schoolId" FROM hon.resolve_current_staff_reporting_scope($1)',
      [externalSubject],
    );
    if (result.rows.length !== 1) return undefined;
    const scope = result.rows[0]!;
    const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
    if (Object.keys(scope).length !== 2 || typeof scope.organizationId !== 'string' || typeof scope.schoolId !== 'string'
      || !uuid.test(scope.organizationId) || !uuid.test(scope.schoolId)) {
      throw new ServiceUnavailableException('Current staff reporting scope is unavailable.');
    }
    return { organizationId: scope.organizationId, schoolId: scope.schoolId };
  }

  /** 0729: the name of the school the 0141 resolver gives this subject, for the home greeting. Null unless it is exactly `scope`. */
  async readCurrentStaffSchoolName(externalSubject: string, scope: ResolvedStaffReportingScope): Promise<string | null> {
    await this.assertRuntimePosture();
    const result = await this.getPool().query<{ organizationId: unknown; schoolId: unknown; schoolName: unknown }>(
      'SELECT organization_id AS "organizationId", school_id AS "schoolId", school_name AS "schoolName" FROM hon.read_current_staff_school_name($1)',
      [externalSubject],
    );
    if (result.rows.length !== 1) return null;
    const row = result.rows[0]!;
    const unsafeName = /[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2060-\u206f\ufeff]/u;
    if (typeof row.organizationId !== 'string' || typeof row.schoolId !== 'string' || typeof row.schoolName !== 'string'
      || row.organizationId.toLowerCase() !== scope.organizationId.toLowerCase() || row.schoolId.toLowerCase() !== scope.schoolId.toLowerCase()
      || !row.schoolName.length || Array.from(row.schoolName).length > 120 || row.schoolName.trim() !== row.schoolName || unsafeName.test(row.schoolName)) return null;
    return row.schoolName;
  }

  /** Dashboard-only subject read. No tenant GUC, caller selector or table query. */
  async readStaffReportingSchools(externalSubject: string): Promise<StaffReportingSchoolChoice[]> {
    await this.assertRuntimePosture();
    const client = await this.getPool().connect();
    try {
      await client.query('BEGIN READ ONLY');
      await client.query("SET LOCAL statement_timeout='5s'; SET LOCAL lock_timeout='3s'; SET LOCAL log_parameter_max_length_on_error=0");
      const posture = await client.query<{ safe: boolean }>(`SELECT current_user = 'hon_runtime'
        AND NOT (rolsuper OR rolbypassrls OR rolcreaterole OR rolcreatedb OR rolinherit OR rolreplication)
        AND NOT EXISTS (SELECT 1 FROM pg_auth_members WHERE member = pg_roles.oid) AS safe
        FROM pg_roles WHERE rolname = current_user`);
      if (posture.rows[0]?.safe !== true) throw new ServiceUnavailableException('Staff reporting schools are unavailable.');
      const result = await client.query<StaffReportingSchoolChoice>(
        'SELECT organization_id AS "organizationId", school_id AS "schoolId", organization_name AS "organizationName", school_name AS "schoolName" FROM hon.read_staff_reporting_schools($1)',
        [externalSubject],
      );
      const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
      const unsafeName = /[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2060-\u206f\ufeff]/u;
      const safeName = (value: unknown): value is string => typeof value === 'string' && value.length > 0
        && Array.from(value).length <= 120 && value.trim() === value && !unsafeName.test(value);
      const seen = new Set<string>();
      if (result.rows.length === 1 || result.rows.length > 20) throw new ServiceUnavailableException('Staff reporting schools are unavailable.');
      const schools = result.rows.map((school) => {
        if (Object.keys(school).length !== 4 || typeof school.organizationId !== 'string' || typeof school.schoolId !== 'string'
          || !uuid.test(school.organizationId) || !uuid.test(school.schoolId)
          || !safeName(school.organizationName) || !safeName(school.schoolName) || seen.has(school.schoolId.toLowerCase())) {
          throw new ServiceUnavailableException('Staff reporting schools are unavailable.');
        }
        seen.add(school.schoolId.toLowerCase());
        return { organizationId: school.organizationId.toLowerCase(), schoolId: school.schoolId.toLowerCase(),
          organizationName: school.organizationName, schoolName: school.schoolName };
      });
      await client.query('COMMIT');
      return schools;
    } catch (error) {
      await client.query('ROLLBACK').catch(() => {});
      throw error;
    } finally { client.release(); }
  }

  async resolveOwnerLaunchScope(externalSubject: string): Promise<ResolvedPrincipalScope | undefined> {
    await this.assertRuntimePosture();
    return (await this.getPool().query<ResolvedPrincipalScope>('SELECT principal_id AS "principalId", organization_id AS "organizationId", school_id AS "schoolId" FROM hon.resolve_owner_launch_scope($1)', [externalSubject])).rows[0];
  }

  async ownerLaunchCommand(context: import('@hon/contracts').OwnerLaunchContext, input?: import('@hon/contracts').RegisterStudentInput): Promise<unknown> {
    return this.withTenantTransaction(context, async client => {
      await client.query("SET LOCAL statement_timeout='5s'; SET LOCAL lock_timeout='3s'; SET LOCAL log_parameter_max_length_on_error=0");
      await client.query("SELECT set_config('app.hon_source',$1,true),set_config('app.hon_external_subject',$2,true),set_config('app.hon_action_request_id',$3,true),set_config('app.hon_delegated_by_principal_id',$4,true)", [context.source, context.externalSubject, context.actionRequestId ?? '', context.delegatedByPrincipalId ?? '']);
      if (!input) return (await client.query<{ data: unknown }>('SELECT hon.read_owner_launch($1) data', [context.externalSubject])).rows[0]!.data;
      return (await client.query<{ data: unknown }>('SELECT hon.register_owner_launch_student($1,$2::jsonb,$3,$4::uuid,$5::uuid) data', [context.externalSubject, JSON.stringify(input), context.idempotencyKey, context.requestId, context.correlationId])).rows[0]!.data;
    });
  }

  /** Fixed selector-free owner receipt confirmation; it never reads a caller-selected student or school. */
  async readOwnerLaunchSavedStudents(context: import('@hon/contracts').OwnerLaunchContext): Promise<unknown> {
    return this.withTenantTransaction(context, async client => {
      await client.query("SET LOCAL statement_timeout='5s'; SET LOCAL lock_timeout='3s'; SET LOCAL log_parameter_max_length_on_error=0");
      await client.query("SELECT set_config('app.hon_source',$1,true),set_config('app.hon_external_subject',$2,true),set_config('app.hon_action_request_id',$3,true),set_config('app.hon_delegated_by_principal_id',$4,true)", [context.source, context.externalSubject, context.actionRequestId ?? '', context.delegatedByPrincipalId ?? '']);
      return (await client.query<{ data: unknown }>('SELECT hon.read_owner_launch_saved_students($1) data', [context.externalSubject])).rows[0]!.data;
    });
  }

  /** Selector-free confirmation. Ordinary transaction supports existing IAM SHARE locks; zero writes. */
  async readOwnerLaunchFirstClassBookingContext(context: import('@hon/contracts').OwnerLaunchContext): Promise<unknown> {
    return this.withTenantTransaction(context, async client => {
      await client.query("SET LOCAL statement_timeout='5s'; SET LOCAL lock_timeout='3s'; SET LOCAL log_parameter_max_length_on_error=0");
      await client.query("SELECT set_config('app.hon_source',$1,true),set_config('app.hon_external_subject',$2,true),set_config('app.hon_action_request_id',$3,true),set_config('app.hon_delegated_by_principal_id',$4,true)", [context.source,context.externalSubject,context.actionRequestId ?? '',context.delegatedByPrincipalId ?? '']);
      return (await client.query<{data:unknown}>('SELECT hon.read_owner_launch_first_class_booking_context($1) data', [context.externalSubject])).rows[0]!.data;
    });
  }

  /** Fixed selector-free current DRAFT confirmation, no table access or command side effect. */
  async readOwnerLaunchMembershipDraft(context: import('@hon/contracts').OwnerLaunchContext): Promise<unknown> {
    return this.withTenantTransaction(context, async client => {
      await client.query("SET LOCAL statement_timeout='5s'; SET LOCAL lock_timeout='3s'; SET LOCAL log_parameter_max_length_on_error=0");
      await client.query("SELECT set_config('app.hon_source',$1,true),set_config('app.hon_external_subject',$2,true),set_config('app.hon_action_request_id',$3,true),set_config('app.hon_delegated_by_principal_id',$4,true)", [context.source,context.externalSubject,context.actionRequestId ?? '',context.delegatedByPrincipalId ?? '']);
      return (await client.query<{data:unknown}>('SELECT hon.read_owner_launch_membership_draft($1) data', [context.externalSubject])).rows[0]!.data;
    });
  }

  /** Fixed receipt-only owner-launch booking wrapper; no client student/class/program/school selector reaches SQL. */
  async bookOwnerLaunchFirstClass(context: import('@hon/contracts').OwnerLaunchContext, input: import('@hon/contracts').BookOwnerLaunchFirstClassInput): Promise<unknown> {
    return this.withTenantTransaction(context, async client => {
      await client.query("SET LOCAL statement_timeout='5s'; SET LOCAL lock_timeout='3s'; SET LOCAL log_parameter_max_length_on_error=0");
      await client.query("SELECT set_config('app.hon_source',$1,true),set_config('app.hon_external_subject',$2,true),set_config('app.hon_action_request_id',$3,true),set_config('app.hon_delegated_by_principal_id',$4,true)", [context.source, context.externalSubject, context.actionRequestId ?? '', context.delegatedByPrincipalId ?? '']);
      return (await client.query<{ data: unknown }>('SELECT hon.book_owner_launch_first_class($1,$2::jsonb,$3,$4::uuid,$5::uuid) data', [context.externalSubject, JSON.stringify(input), context.idempotencyKey, context.requestId, context.correlationId])).rows[0]!.data;
    });
  }

  /** Fixed receipt-only DRAFT command; canonical writes and evidence are wholly database-owned. */
  async draftOwnerLaunchMembership(context: import('@hon/contracts').OwnerLaunchContext, input: import('@hon/contracts').DraftOwnerLaunchMembershipInput): Promise<unknown> {
    return this.withTenantTransaction(context, async client => {
      await client.query("SET LOCAL statement_timeout='5s'; SET LOCAL lock_timeout='3s'; SET LOCAL log_parameter_max_length_on_error=0");
      await client.query("SELECT set_config('app.hon_source',$1,true),set_config('app.hon_external_subject',$2,true),set_config('app.hon_action_request_id',$3,true),set_config('app.hon_delegated_by_principal_id',$4,true)", [context.source,context.externalSubject,context.actionRequestId ?? '',context.delegatedByPrincipalId ?? '']);
      return (await client.query<{data:unknown}>('SELECT hon.draft_owner_launch_membership($1,$2::jsonb,$3,$4::uuid,$5::uuid) data', [context.externalSubject,JSON.stringify(input),context.idempotencyKey,context.requestId,context.correlationId])).rows[0]!.data;
    });
  }

  async ownerLaunchGuardianChildCommand(context: import('@hon/contracts').OwnerLaunchContext, input: import('@hon/contracts').RegisterGuardianChildInput): Promise<unknown> {
    return this.withTenantTransaction(context, async client => {
      await client.query("SET LOCAL statement_timeout='5s'; SET LOCAL lock_timeout='3s'; SET LOCAL log_parameter_max_length_on_error=0");
      await client.query("SELECT set_config('app.hon_source',$1,true),set_config('app.hon_external_subject',$2,true),set_config('app.hon_action_request_id',$3,true),set_config('app.hon_delegated_by_principal_id',$4,true)", [context.source,context.externalSubject,context.actionRequestId ?? '',context.delegatedByPrincipalId ?? '']);
      return (await client.query<{data:unknown}>('SELECT hon.register_owner_launch_guardian_child($1,$2::jsonb,$3,$4::uuid,$5::uuid) data', [context.externalSubject,JSON.stringify(input),context.idempotencyKey,context.requestId,context.correlationId])).rows[0]!.data;
    });
  }

  async resolveAuthorizedScope(
    externalSubject: string,
    schoolId: string,
    permissionCode: string,
  ): Promise<ResolvedPrincipalScope | undefined> {
    await this.assertRuntimePosture();
    const result = await this.getPool().query<ResolvedPrincipalScope>(
      `SELECT
         principal_id AS "principalId",
         organization_id AS "organizationId",
         school_id AS "schoolId"
       FROM hon.resolve_authorized_scope($1, $2::uuid, $3)`,
      [externalSubject, schoolId, permissionCode],
    );
    return result.rows[0];
  }

  /** 0785: a live group owner's scope in one organization, at the oldest active location where their own grants carry the permission. */
  async resolveOrganizationCrmScope(externalSubject: string, organizationId: string, permissionCode: string): Promise<ResolvedPrincipalScope | undefined> {
    await this.assertRuntimePosture();
    const result = await this.getPool().query<ResolvedPrincipalScope>(
      'SELECT principal_id AS "principalId", organization_id AS "organizationId", school_id AS "schoolId" FROM hon.resolve_organization_crm_scope($1, $2::uuid, $3)',
      [externalSubject, organizationId, permissionCode],
    );
    return result.rows[0];
  }

  /** 0785: the organizations this person runs as a live group owner, with their active locations (empty for anyone else). */
  async readMyOrganizations(externalSubject: string): Promise<unknown> {
    await this.assertRuntimePosture();
    return (await this.getPool().query<{ data: unknown }>('SELECT hon.read_my_organizations($1) AS data', [externalSubject])).rows[0]?.data;
  }

  async readA2pPreparationScope(context: ResolvedPrincipalScope & {externalSubject:string;principalType:'HUMAN_USER';requestId:string}): Promise<(ResolvedPrincipalScope & {schoolName:string;canConfirmOwnerFacts:boolean}) | null> {
    return this.withTenantReadOnlyTransaction(context, async client => {
      await client.query("SET LOCAL statement_timeout='3s'; SET LOCAL lock_timeout='1s'; SET LOCAL log_parameter_max_length_on_error=0");
      await client.query("SELECT set_config('app.hon_source','HUMAN_UI',true),set_config('app.hon_external_subject',$1,true),set_config('app.hon_action_request_id','',true),set_config('app.hon_delegated_by_principal_id','',true)",[context.externalSubject]);
      return (await client.query<{data:ResolvedPrincipalScope & {schoolName:string;canConfirmOwnerFacts:boolean}}>('SELECT hon.read_a2p_preparation_scope($1) data',[context.externalSubject])).rows[0]?.data ?? null;
    });
  }

  async resolvePlannedAbsenceReviewScope(externalSubject: string): Promise<ResolvedPrincipalScope | undefined> {
    await this.assertRuntimePosture();
    const result = await this.getPool().query<ResolvedPrincipalScope>(
      'SELECT principal_id AS "principalId", organization_id AS "organizationId", school_id AS "schoolId" FROM hon.resolve_planned_absence_review_scope($1)', [externalSubject],
    );
    if (result.rows.length !== 1) return undefined;
    const scope = result.rows[0]!;
    const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
    if (Object.keys(scope).length !== 3 || ![scope.principalId, scope.organizationId, scope.schoolId].every(value => typeof value === 'string' && uuid.test(value))) throw new ServiceUnavailableException('Planned absence review scope unavailable.');
    return scope;
  }

  async readPlannedAbsenceReviewQueue(context: import('@hon/contracts').PlannedAbsenceReviewContext): Promise<unknown> {
    return this.withTenantReadOnlyTransaction(context, async client => {
      await client.query("SET LOCAL statement_timeout='5s'; SET LOCAL lock_timeout='3s'; SET LOCAL log_parameter_max_length_on_error=0");
      await client.query("SELECT set_config('app.hon_source',$1,true),set_config('app.hon_external_subject',$2,true),set_config('app.hon_action_request_id',$3,true),set_config('app.hon_delegated_by_principal_id',$4,true)", [context.source, context.externalSubject, context.actionRequestId ?? '', context.delegatedByPrincipalId ?? '']);
      const result = await client.query<{ data: unknown }>('SELECT hon.read_staff_planned_absence_review_queue($1) data', [context.externalSubject]);
      if (result.rows.length !== 1) throw new ServiceUnavailableException('Planned absence review queue unavailable.');
      return result.rows[0]!.data;
    });
  }

  async resolvePublicFormScope(externalSubject: string, permission: string): Promise<ResolvedPrincipalScope | undefined> {
    await this.assertRuntimePosture();
    return (await this.getPool().query<ResolvedPrincipalScope>(
      'SELECT principal_id AS "principalId", organization_id AS "organizationId", school_id AS "schoolId" FROM hon.resolve_public_form_scope($1,$2)', [externalSubject, permission],
    )).rows[0];
  }
  async readPublishedLeadForm(publicId: string): Promise<import('@hon/contracts').PublishedLeadForm | null> {
    await this.assertRuntimePosture();
    return (await this.getPool().query<{ data: import('@hon/contracts').PublishedLeadForm | null }>('SELECT hon.read_published_form($1) data', [publicId])).rows[0]!.data;
  }
  /** WB2 (0361): the published copy of one school website, or null. One fixed call, no tenant settings. */
  async readPublishedSchoolWebsite(slug: string): Promise<unknown> {
    await this.assertRuntimePosture();
    return (await this.getPool().query<{ data: unknown }>('SELECT hon.read_published_school_website($1) data', [slug])).rows[0]!.data;
  }
  /** 0733: the three public website chat calls. One short transaction each, no tenant settings; the token is passed only as its hash. */
  private async schoolWebChat(sql: string, args: unknown[]): Promise<unknown> {
    return this.shortTransaction('BEGIN', SHORT_WRITE_LIMITS, (client) => client.query<{ data: unknown }>(sql, args),
      { afterCommit: (result) => result.rows[0]!.data });
  }
  async startSchoolWebChat(slug: string, input: object, tokenHash: Buffer): Promise<unknown> {
    return this.schoolWebChat('SELECT hon.start_school_web_chat($1,$2::jsonb,$3::bytea) data', [slug, JSON.stringify(input), tokenHash]);
  }
  async sendSchoolWebChat(slug: string, tokenHash: Buffer, input: object): Promise<unknown> {
    return this.schoolWebChat('SELECT hon.send_school_web_chat($1,$2::bytea,$3::jsonb) data', [slug, tokenHash, JSON.stringify(input)]);
  }
  async readSchoolWebChat(slug: string, tokenHash: Buffer): Promise<unknown> {
    return this.schoolWebChat('SELECT hon.read_school_web_chat($1,$2::bytea) data', [slug, tokenHash]);
  }
  /** 0781 the chat bubble on a school's own website, by its public code: the same chat calls, plus what it shows first. */
  async readChatWidgetFace(key: string): Promise<unknown> {
    return this.schoolWebChat('SELECT hon.read_chat_widget_face($1) data', [key]);
  }
  async startChatWidgetChat(key: string, input: object, tokenHash: Buffer): Promise<unknown> {
    return this.schoolWebChat('SELECT hon.start_chat_widget_chat($1,$2::jsonb,$3::bytea) data', [key, JSON.stringify(input), tokenHash]);
  }
  async sendChatWidgetChat(key: string, tokenHash: Buffer, input: object): Promise<unknown> {
    return this.schoolWebChat('SELECT hon.send_chat_widget_chat($1,$2::bytea,$3::jsonb) data', [key, tokenHash, JSON.stringify(input)]);
  }
  async readChatWidgetChat(key: string, tokenHash: Buffer): Promise<unknown> {
    return this.schoolWebChat('SELECT hon.read_chat_widget_chat($1,$2::bytea) data', [key, tokenHash]);
  }
  /** 0499: what one membership agreement signing link shows, or null. One fixed call, no tenant settings. */
  async readMembershipAgreementLink(token: string): Promise<unknown> {
    await this.assertRuntimePosture();
    return (await this.getPool().query<{ data: unknown }>('SELECT hon.read_membership_agreement_link($1) data', [token])).rows[0]!.data;
  }
  /** 0499: sign through one link (SIGNED, ALREADY_SIGNED, CHANGED, INVALID or GONE). One short transaction, no tenant settings. */
  async signMembershipAgreementLink(token: string, input: object, requestId: string): Promise<string> {
    await this.assertRuntimePosture();
    const client = await this.getPool().connect();
    try {
      await client.query('BEGIN');
      await client.query("SET LOCAL statement_timeout='5s'; SET LOCAL lock_timeout='3s'; SET LOCAL log_parameter_max_length_on_error=0");
      const result = await client.query<{ result: string }>('SELECT hon.sign_membership_agreement_link($1,$2::jsonb,$3::uuid) result', [token, JSON.stringify(input), requestId]);
      await client.query('COMMIT');
      return result.rows[0]!.result;
    } catch (error) { await client.query('ROLLBACK').catch(() => {}); throw error; }
    finally { client.release(); }
  }
  /**
   * 0788 card-update link (public: the token is the only key). One short transaction per call; the database answers null,
   * a view or an outcome word and never raises for a bad, expired or replaced link.
   */
  async callSchoolPayCardLink(statement: 'read' | 'target' | 'start' | 'setup' | 'finish' | 'credential' | 'rotate_credential', values: unknown[]): Promise<unknown> {
    const sql = {
      read: 'SELECT hon.read_school_pay_card_link($1) data',
      target: 'SELECT hon.read_school_pay_card_link_target($1) data',
      start: 'SELECT hon.start_school_pay_card_link_setup($1,$2::jsonb,$3::uuid) data',
      setup: 'SELECT hon.read_school_pay_card_link_setup($1,$2::uuid) data',
      finish: 'SELECT hon.finish_school_pay_card_link_setup($1,$2::uuid,$3::jsonb,$4::uuid) data',
      // 0816: the sealed Square token of the link's own card-link connection (opened only in the API).
      credential: 'SELECT hon.read_school_pay_card_link_credential($1) data',
      // 0817: an open link stores the renewed token of that connection (audited, never in clear).
      rotate_credential: 'SELECT hon.rotate_school_pay_card_link_credential($1,$2::jsonb) data',
    }[statement];
    await this.assertRuntimePosture();
    const client = await this.getPool().connect();
    try {
      await client.query('BEGIN');
      await client.query("SET LOCAL statement_timeout='5s'; SET LOCAL lock_timeout='3s'; SET LOCAL log_parameter_max_length_on_error=0");
      const result = await client.query<{ data: unknown }>(sql, values);
      await client.query('COMMIT');
      return result.rows[0]!.data;
    } catch (error) { await client.query('ROLLBACK').catch(() => {}); throw error; }
    finally { client.release(); }
  }
  /** TX1 (0727): the submitter's IP address and browser travel only into the text consent proof (owner decision 2026-12-03). */
  /** 0775: a myhonos.com demo request; the database re-checks everything and answers accepted, invalid or rate-limited. */
  async submitHonDemoRequest(input: object, key: string, submitter: { ip: string | null; userAgent: string | null }): Promise<string> {
    await this.assertRuntimePosture();
    const client = await this.getPool().connect();
    try {
      await client.query('BEGIN');
      await client.query("SET LOCAL statement_timeout='5s'; SET LOCAL lock_timeout='3s'; SET LOCAL log_parameter_max_length_on_error=0");
      const result = await client.query<{ result: string }>('SELECT hon.submit_hon_demo_request($1::jsonb,$2,$3,$4) result',
        [JSON.stringify(input), key, submitter.ip, submitter.userAgent]);
      await client.query('COMMIT');
      return result.rows[0]!.result;
    } catch (error) { await client.query('ROLLBACK').catch(() => {}); throw error; }
    finally { client.release(); }
  }
  /** 0775: the founder spots left (capacity and remaining only). */
  async readHonFounderSpots(): Promise<unknown> {
    await this.assertRuntimePosture();
    const client = await this.getPool().connect();
    try {
      await client.query('BEGIN READ ONLY');
      await client.query("SET LOCAL statement_timeout='3s'");
      const result = await client.query<{ spots: unknown }>('SELECT hon.read_hon_founder_spots() spots');
      await client.query('COMMIT');
      return result.rows[0]!.spots;
    } catch (error) { await client.query('ROLLBACK').catch(() => {}); throw error; }
    finally { client.release(); }
  }
  async submitPublishedLeadForm(publicId: string, input: object, key: string, submitter: { ip: string | null; userAgent: string | null } = { ip: null, userAgent: null }): Promise<string> {
    await this.assertRuntimePosture();
    const client = await this.getPool().connect();
    try {
      await client.query('BEGIN');
      await client.query("SET LOCAL statement_timeout='5s'; SET LOCAL lock_timeout='3s'; SET LOCAL log_parameter_max_length_on_error=0");
      const result = await client.query<{ result: string }>('SELECT hon.submit_public_form_with_client($1,$2::jsonb,$3,$4::jsonb) result',
        [publicId, JSON.stringify(input), key, JSON.stringify({ ip: submitter.ip, userAgent: submitter.userAgent })]);
      await client.query('COMMIT');
      return result.rows[0]!.result;
    } catch (error) { await client.query('ROLLBACK').catch(() => {}); throw error; }
    finally { client.release(); }
  }

  /** B-SCH-3 (0261), 0286 and the 0414 walk-in kiosk tablet: the fixed public calls, one short transaction each, no tenant settings. */
  async runPublicEventCall(statement: string, values: unknown[]): Promise<unknown> {
    if (![
      'SELECT hon.read_public_school_event($1) AS data',
      'SELECT hon.book_public_school_event($1,$2::jsonb,$3) AS data',
      'SELECT hon.cancel_public_school_event_booking($1,$2::jsonb) AS data',
      'SELECT hon.read_public_school_booking_type($1) AS data',
      'SELECT hon.book_public_school_booking_type($1,$2::jsonb,$3) AS data',
      'SELECT hon.cancel_public_school_booking_type_booking($1,$2::jsonb) AS data',
      'SELECT hon.read_public_school_booking_type_booking($1,$2::jsonb) AS data',
      'SELECT hon.reschedule_public_school_booking_type_booking($1,$2::jsonb) AS data',
      'SELECT hon.read_walkin_kiosk_terminal($1) AS data',
      'SELECT hon.submit_walkin_visit($1,$2::jsonb,$3) AS data',
      'SELECT hon.read_walkin_card_provider($1) AS data',
      'SELECT hon.open_walkin_card_payment($1,$2) AS data',
      'SELECT hon.settle_walkin_card_payment($1,$2) AS data',
      'SELECT hon.read_public_share_calendar($1) AS data',
      'SELECT hon.read_public_referral($1) AS data',
      'SELECT hon.submit_family_referral($1,$2::jsonb,$3) AS data',
      'SELECT hon.read_public_school_checkout($1) AS data',
      'SELECT hon.open_public_checkout_order($1,$2::jsonb,$3,$4::boolean) AS data',
      'SELECT hon.read_public_checkout_order($1,$2) AS data',
      'SELECT hon.read_public_school_checkout_contact($1,$2) AS data',
      'SELECT hon.open_public_checkout_order_contact($1,$2::jsonb,$3,$4::boolean,$5) AS data',
      'SELECT hon.resolve_school_media_link($1) AS data',
      'SELECT hon.resolve_school_video_poster($1) AS data',
      'SELECT hon.resolve_school_video_page($1) AS data',
      'SELECT hon.resolve_design_tv($1) AS data',
      'SELECT hon.resolve_design_tv_photo($1,$2::uuid) AS data',
    ].includes(statement)) throw new Error('Unknown public event call.');
    await this.assertRuntimePosture();
    const client = await this.getPool().connect();
    try {
      await client.query('BEGIN');
      await client.query("SET LOCAL statement_timeout='5s'; SET LOCAL lock_timeout='3s'; SET LOCAL log_parameter_max_length_on_error=0");
      const result = await client.query<{ data: unknown }>(statement, values);
      await client.query('COMMIT');
      if (result.rows.length !== 1) throw new Error('Unverified public event call.');
      return result.rows[0]!.data;
    } catch (error) { await client.query('ROLLBACK').catch(() => undefined); throw error; }
    finally { client.release(); }
  }

  /**
   * 0768 outside AI assistants: the fixed machine calls (connector session and tool call, OAuth client registration, code
   * exchange, refresh), one short transaction each, no tenant settings. The credential hash is the only scope; the database proves
   * the connection, the connecting owner at the location and the limits, and logs each call.
   */
  async runAssistantCall(statement: string, values: unknown[]): Promise<unknown> {
    if (![
      'SELECT hon.read_assistant_session($1,$2) AS data',
      'SELECT hon.assistant_tool_call($1,$2,$3,$4::jsonb) AS data',
      'SELECT hon.register_assistant_oauth_client($1::jsonb,$2::text[]) AS data',
      'SELECT hon.exchange_assistant_oauth_code($1::jsonb) AS data',
      'SELECT hon.refresh_assistant_oauth_token($1::jsonb) AS data',
    ].includes(statement)) throw new Error('Unknown assistant call.');
    await this.assertRuntimePosture();
    const client = await this.getPool().connect();
    try {
      await client.query('BEGIN');
      await client.query("SET LOCAL statement_timeout='10s'; SET LOCAL lock_timeout='3s'; SET LOCAL log_parameter_max_length_on_error=0");
      const result = await client.query<{ data: unknown }>(statement, values);
      await client.query('COMMIT');
      if (result.rows.length !== 1) throw new Error('Unverified assistant call.');
      return result.rows[0]!.data;
    } catch (error) { await client.query('ROLLBACK').catch(() => undefined); throw error; }
    finally { client.release(); }
  }

  /**
   * 0654 school video copy job: the three fixed calls (claim, finish, fail), one short transaction each, no tenant settings.
   * The lease returned by the claim is the only scope; the database records the work as its code-owned 0654 service.
   */
  async runSchoolVideoCopyCall(statement: string, values: unknown[]): Promise<unknown> {
    if (![
      'SELECT hon.claim_school_video_copy() AS data',
      'SELECT hon.finish_school_video_copy($1::uuid,$2::uuid,$3::jsonb) AS data',
      'SELECT hon.fail_school_video_copy($1::uuid,$2::uuid,$3) AS data',
    ].includes(statement)) throw new Error('Unknown school video copy call.');
    await this.assertRuntimePosture();
    const client = await this.getPool().connect();
    try {
      await client.query('BEGIN');
      await client.query("SET LOCAL statement_timeout='10s'; SET LOCAL lock_timeout='3s'; SET LOCAL log_parameter_max_length_on_error=0");
      const result = await client.query<{ data: unknown }>(statement, values);
      await client.query('COMMIT');
      if (result.rows.length !== 1) throw new Error('Unverified school video copy call.');
      return result.rows[0]!.data;
    } catch (error) { await client.query('ROLLBACK').catch(() => undefined); throw error; }
    finally { client.release(); }
  }

  /**
   * B-TUI-2 0529 shared one-time payment: the API's four fixed calls (read, start, record, list due), one short
   * transaction each, no tenant settings. The payment id is the only scope; opening a payment is never a runtime call.
   */
  async runSchoolPayOnceCall(statement: string, values: unknown[]): Promise<unknown> {
    if (![
      'SELECT hon.read_school_pay_once($1::uuid) AS data',
      'SELECT hon.start_school_pay_once($1::uuid,$2::jsonb) AS data',
      'SELECT hon.record_school_pay_once($1::uuid,$2::jsonb) AS data',
      'SELECT hon.list_due_school_pay_once($1::integer) AS data',
      // 0817: the sealed Square token of an open one-time payment's connection, and its renewal.
      'SELECT hon.read_school_pay_once_credential($1::uuid) AS data',
      'SELECT hon.rotate_school_pay_once_credential($1::uuid,$2::jsonb) AS data',
    ].includes(statement)) throw new Error('Unknown school one-time payment call.');
    await this.assertRuntimePosture();
    const client = await this.getPool().connect();
    try {
      await client.query('BEGIN');
      await client.query("SET LOCAL statement_timeout='5s'; SET LOCAL lock_timeout='3s'; SET LOCAL log_parameter_max_length_on_error=0");
      const result = await client.query<{ data: unknown }>(statement, values);
      await client.query('COMMIT');
      if (result.rows.length !== 1) throw new Error('Unverified school one-time payment call.');
      return result.rows[0]!.data;
    } catch (error) { await client.query('ROLLBACK').catch(() => undefined); throw error; }
    finally { client.release(); }
  }

  /** 0530: the parent invoice payment entry points, a fixed allow-list (the subject comes only from the verified session). */
  async runParentInvoicePayCall(statement: string, values: unknown[]): Promise<unknown> {
    if (![
      'SELECT hon.read_parent_invoice_payments($1::text) AS data',
      'SELECT hon.read_parent_invoice_payment($1::text,$2::uuid) AS data',
      'SELECT hon.open_parent_invoice_payment($1::text,$2::uuid) AS data',
    ].includes(statement)) throw new Error('Unknown parent invoice payment call.');
    await this.assertRuntimePosture();
    const client = await this.getPool().connect();
    try {
      await client.query('BEGIN');
      await client.query("SET LOCAL statement_timeout='5s'; SET LOCAL lock_timeout='3s'; SET LOCAL log_parameter_max_length_on_error=0");
      const result = await client.query<{ data: unknown }>(statement, values);
      await client.query('COMMIT');
      if (result.rows.length !== 1) throw new Error('Unverified parent invoice payment call.');
      return result.rows[0]!.data;
    } catch (error) { await client.query('ROLLBACK').catch(() => undefined); throw error; }
    finally { client.release(); }
  }

  /** 0598: the four fixed family checkout calls, each in its own short transaction (no tenant settings; the definer re-proves scope). */
  async runParentCheckoutCall(statement: string, values: unknown[]): Promise<unknown> {
    if (![
      'SELECT hon.read_parent_checkout_pages($1::text) AS data',
      'SELECT hon.open_parent_checkout_order($1::text,$2::jsonb,$3::text) AS data',
      'SELECT hon.read_parent_checkout_order($1::text,$2::uuid) AS data',
    ].includes(statement)) throw new Error('Unknown parent checkout call.');
    await this.assertRuntimePosture();
    const client = await this.getPool().connect();
    try {
      await client.query('BEGIN');
      await client.query("SET LOCAL statement_timeout='5s'; SET LOCAL lock_timeout='3s'; SET LOCAL log_parameter_max_length_on_error=0");
      const result = await client.query<{ data: unknown }>(statement, values);
      await client.query('COMMIT');
      if (result.rows.length !== 1) throw new Error('Unverified parent checkout call.');
      return result.rows[0]!.data;
    } catch (error) { await client.query('ROLLBACK').catch(() => undefined); throw error; }
    finally { client.release(); }
  }

  async resolveHumanWorkScope(externalSubject: string): Promise<ResolvedPrincipalScope | undefined> {
    await this.assertRuntimePosture();
    return (await this.getPool().query<ResolvedPrincipalScope>(
      'SELECT principal_id AS "principalId", organization_id AS "organizationId", school_id AS "schoolId" FROM hon.resolve_human_work_scope($1)', [externalSubject],
    )).rows[0];
  }
  async resolveFollowUpScope(externalSubject: string): Promise<ResolvedPrincipalScope | undefined> {
    await this.assertRuntimePosture();
    const result = await this.getPool().query<ResolvedPrincipalScope>(
      'SELECT principal_id AS "principalId", organization_id AS "organizationId", school_id AS "schoolId" FROM hon.resolve_follow_up_scope($1)', [externalSubject],
    );
    return result.rows[0];
  }
  async resolveCrmLeadCloseScope(externalSubject: string, schoolId: string): Promise<ResolvedPrincipalScope | undefined> {
    await this.assertRuntimePosture();
    return (await this.getPool().query<ResolvedPrincipalScope>(
      'SELECT principal_id AS "principalId", organization_id AS "organizationId", school_id AS "schoolId" FROM hon.resolve_crm_lead_close_scope($1,$2::uuid)',
      [externalSubject, schoolId],
    )).rows[0];
  }
  async resolveCrmLeadRegistrationScope(externalSubject: string, schoolId: string): Promise<ResolvedPrincipalScope | undefined> {
    await this.assertRuntimePosture();
    return (await this.getPool().query<ResolvedPrincipalScope>(
      'SELECT principal_id AS "principalId", organization_id AS "organizationId", school_id AS "schoolId" FROM hon.resolve_crm_lead_registration_scope($1,$2::uuid)',
      [externalSubject, schoolId],
    )).rows[0];
  }
  async resolveChadFollowUpAssistantScope(externalSubject: string): Promise<ResolvedPrincipalScope | undefined> {
    await this.assertRuntimePosture();
    return (await this.getPool().query<ResolvedPrincipalScope>(
      'SELECT principal_id AS "principalId", organization_id AS "organizationId", school_id AS "schoolId" FROM hon.resolve_chad_follow_up_scope($1)', [externalSubject],
    )).rows[0];
  }
  async resolveMarketplaceScope(externalSubject: string, schoolId: string): Promise<ResolvedPrincipalScope | undefined> {
    await this.assertRuntimePosture();
    return (await this.getPool().query<ResolvedPrincipalScope>(
      'SELECT principal_id AS "principalId", organization_id AS "organizationId", school_id AS "schoolId" FROM hon.resolve_marketplace_scope($1,$2::uuid)', [externalSubject, schoolId],
    )).rows[0];
  }
  async resolveAchievementScope(externalSubject: string, schoolId: string): Promise<ResolvedPrincipalScope | undefined> {
    await this.assertRuntimePosture();
    return (await this.getPool().query<ResolvedPrincipalScope>(
      'SELECT principal_id AS "principalId", organization_id AS "organizationId", school_id AS "schoolId" FROM hon.resolve_achievement_scope($1,$2::uuid)', [externalSubject, schoolId],
    )).rows[0];
  }
  async resolveTeachingStudioScope(externalSubject: string, schoolId: string): Promise<ResolvedPrincipalScope | undefined> {
    await this.assertRuntimePosture();
    return (await this.getPool().query<ResolvedPrincipalScope>(
      'SELECT principal_id AS "principalId", organization_id AS "organizationId", school_id AS "schoolId" FROM hon.resolve_teaching_studio_scope($1,$2::uuid)', [externalSubject, schoolId],
    )).rows[0];
  }
  /** Claire has no client school selector; SQL returns only one live eligible staff scope. */
  async resolveTeachingAssistantScope(externalSubject: string): Promise<ResolvedPrincipalScope | undefined> {
    await this.assertRuntimePosture();
    return (await this.getPool().query<ResolvedPrincipalScope>(
      'SELECT principal_id AS "principalId", organization_id AS "organizationId", school_id AS "schoolId" FROM hon.resolve_teaching_assistant_scope($1)', [externalSubject],
    )).rows[0];
  }
  async resolveRetentionReviewScope(externalSubject: string, schoolId: string): Promise<ResolvedPrincipalScope | undefined> {
    await this.assertRuntimePosture();
    return (await this.getPool().query<ResolvedPrincipalScope>(
      'SELECT principal_id AS "principalId", organization_id AS "organizationId", school_id AS "schoolId" FROM hon.resolve_retention_review_scope($1,$2::uuid)', [externalSubject, schoolId],
    )).rows[0];
  }
  async resolveTestingCertificateScope(externalSubject: string, schoolId: string): Promise<ResolvedPrincipalScope | undefined> {
    await this.assertRuntimePosture();
    return (await this.getPool().query<ResolvedPrincipalScope>(
      'SELECT principal_id AS "principalId", organization_id AS "organizationId", school_id AS "schoolId" FROM hon.resolve_testing_certificate_scope($1,$2::uuid)', [externalSubject, schoolId],
    )).rows[0];
  }
  async resolveTestingScorecardScope(externalSubject: string, schoolId: string): Promise<ResolvedPrincipalScope | undefined> {
    await this.assertRuntimePosture();
    return (await this.getPool().query<ResolvedPrincipalScope>(
      'SELECT principal_id AS "principalId", organization_id AS "organizationId", school_id AS "schoolId" FROM hon.resolve_testing_scorecard_scope($1,$2::uuid)', [externalSubject, schoolId],
    )).rows[0];
  }
  async resolveCommunityScope(externalSubject: string, schoolId: string): Promise<ResolvedPrincipalScope | undefined> {
    await this.assertRuntimePosture();
    return (await this.getPool().query<ResolvedPrincipalScope>(
      'SELECT principal_id AS "principalId", organization_id AS "organizationId", school_id AS "schoolId" FROM hon.resolve_community_scope($1,$2::uuid)', [externalSubject, schoolId],
    )).rows[0];
  }
  async resolveRenewalScope(externalSubject: string): Promise<ResolvedPrincipalScope | undefined> {
    await this.assertRuntimePosture();
    return (await this.getPool().query<ResolvedPrincipalScope>(
      'SELECT principal_id AS "principalId", organization_id AS "organizationId", school_id AS "schoolId" FROM hon.resolve_renewal_scope($1)', [externalSubject],
    )).rows[0];
  }
  async resolveAutomationRuleScope(externalSubject: string, permission: string): Promise<ResolvedPrincipalScope | undefined> {
    await this.assertRuntimePosture();
    return (await this.getPool().query<ResolvedPrincipalScope>(
      'SELECT principal_id AS "principalId", organization_id AS "organizationId", school_id AS "schoolId" FROM hon.resolve_automation_rule_scope($1,$2)', [externalSubject, permission],
    )).rows[0];
  }

  async resolveStaffAvailabilityScope(externalSubject: string, permission: string): Promise<ResolvedPrincipalScope | undefined> {
    await this.assertRuntimePosture();
    return (await this.getPool().query<ResolvedPrincipalScope>(
      'SELECT principal_id AS "principalId", organization_id AS "organizationId", school_id AS "schoolId" FROM hon.resolve_staff_availability_scope($1,$2)',
      [externalSubject, permission],
    )).rows[0];
  }

  /** Fixed direct-human workforce scope; the database rejects ambiguous school scope. */
  async resolveInstructorQualificationScope(externalSubject: string): Promise<ResolvedPrincipalScope | undefined> {
    await this.assertRuntimePosture();
    return (await this.getPool().query<ResolvedPrincipalScope>(
      'SELECT principal_id AS "principalId", organization_id AS "organizationId", school_id AS "schoolId" FROM hon.resolve_instructor_qualification_scope($1)',
      [externalSubject],
    )).rows[0];
  }

  async resolveCampaignScope(externalSubject: string, permission: string): Promise<ResolvedPrincipalScope | undefined> {
    await this.assertRuntimePosture();
    return (await this.getPool().query<ResolvedPrincipalScope>(
      'SELECT principal_id AS "principalId", organization_id AS "organizationId", school_id AS "schoolId" FROM hon.resolve_campaign_scope($1,$2)',
      [externalSubject, permission],
    )).rows[0];
  }
  async resolveLeadImportScope(externalSubject: string, permission: string): Promise<ResolvedPrincipalScope | undefined> {
    await this.assertRuntimePosture();
    return (await this.getPool().query<ResolvedPrincipalScope>(
      'SELECT principal_id AS "principalId", organization_id AS "organizationId", school_id AS "schoolId" FROM hon.resolve_lead_import_scope($1,$2)',
      [externalSubject,permission],
    )).rows[0];
  }

  async readOrganizationOperationsSummary(
    externalSubject: string, organizationId: string, from: string, to: string,
  ): Promise<OrganizationOperationsSummary> {
    await this.assertRuntimePosture();
    // One read-only statement: IAM, entitlement, school set and metrics use the
    // same database snapshot. Never widen school RLS or set an organization GUC.
    const result = await this.getPool().query<{ data: OrganizationOperationsSummary }>(
      'SELECT hon.read_organization_operations_summary($1, $2::uuid, $3::timestamptz, $4::timestamptz) AS data',
      [externalSubject, organizationId, from, to],
    );
    const row = result.rows[0];
    if (!row) throw new Error('HON operations summary projection did not return a result.');
    return row.data;
  }

  async readSchoolCommandCenter(
    externalSubject: string, organizationId: string, schoolId: string,
  ): Promise<SchoolCommandCenterProjection> {
    await this.assertRuntimePosture();
    // The fixed SECURITY DEFINER projection independently resolves the verified
    // human, selected school, exact reporting.view, and live entitlement. Do not
    // establish caller-controlled tenant/principal GUCs for this aggregate read.
    const result = await this.getPool().query<{ data: SchoolCommandCenterProjection }>(
      'SELECT hon.read_school_command_center($1,$2::uuid,$3::uuid) AS data',
      [externalSubject, organizationId, schoolId],
    );
    const row = result.rows[0];
    if (!row) throw new Error('HON Command Center projection did not return a result.');
    return row.data;
  }

  async readSchoolHealthScore(
    externalSubject: string, organizationId: string, schoolId: string,
  ): Promise<SchoolHealthScoreProjection> {
    await this.assertRuntimePosture();
    // This fixed SECURITY DEFINER projection independently resolves verified
    // human/school/reporting/tier authority. Selectors never become caller GUCs.
    const result = await this.getPool().query<{ data: SchoolHealthScoreProjection }>(
      'SELECT hon.read_school_health_score($1,$2::uuid,$3::uuid) AS data',
      [externalSubject, organizationId, schoolId],
    );
    const row = result.rows[0];
    if (!row) throw new Error('HON School Health Score projection did not return a result.');
    return row.data;
  }

  private async retentionAttentionTransaction(context: RetentionReviewSignalsContext, readOnly: boolean, work: (client: PoolClient) => Promise<unknown>): Promise<unknown> {
    const scopedWork = async (client: PoolClient) => {
      await client.query("SELECT set_config('app.hon_source',$1,true),set_config('app.hon_external_subject',$2,true),set_config('app.hon_action_request_id',$3,true),set_config('app.hon_delegated_by_principal_id',$4,true)", [context.source, context.externalSubject, context.actionRequestId ?? '', context.delegatedByPrincipalId ?? '']);
      await client.query("SET LOCAL statement_timeout='5s'; SET LOCAL lock_timeout='3s'");
      return work(client);
    };
    // PostgreSQL must enter READ ONLY before any context-setting statement. The
    // fixed helper establishes tenant GUCs and checks context only after BEGIN
    // READ ONLY; the attention-specific source/subject GUCs follow inside that
    // same transaction. Command paths retain the ordinary write boundary.
    return readOnly
      ? this.withTenantReadOnlyTransaction(context, scopedWork)
      : this.withTenantTransaction(context, scopedWork);
  }
  /** 0407: current-school memberships by participant name for the retention page's member list. */
  async listRetentionReviewMemberships(context: RetentionReviewSignalsContext): Promise<unknown> {
    return this.retentionAttentionTransaction(context, true, async client => (await client.query("SELECT hon.list_retention_review_members($1) AS data", [context.externalSubject])).rows[0]?.data);
  }
  async readRetentionAttentionAlerts(context: RetentionReviewSignalsContext, membershipId: string): Promise<unknown> {
    return this.retentionAttentionTransaction(context, true, async client => (await client.query('SELECT hon.read_retention_attention_alerts($1,$2::uuid) AS data', [context.externalSubject, membershipId])).rows[0]?.data);
  }
  async readRetentionAttentionEvidence(context: RetentionReviewSignalsContext, membershipId: string): Promise<unknown> {
    return this.retentionAttentionTransaction(context, true, async client => (await client.query('SELECT hon.read_retention_attention_evidence($1,$2::uuid) AS data', [context.externalSubject, membershipId])).rows[0]?.data);
  }
  async recordRetentionAttentionAlert(context: RetentionReviewSignalsContext, membershipId: string, input: import('@hon/contracts').RetentionAttentionRecordInput): Promise<unknown> {
    return this.retentionAttentionTransaction(context, false, async client => (await client.query('SELECT hon.record_retention_attention_alert($1,$2::uuid,$3,$4,$5::timestamptz,$6,$7::uuid,$8::uuid,$9::uuid) AS data', [context.externalSubject, membershipId, input.evidenceVersion, input.evidenceFingerprint, input.observedAt, input.evidenceCode, input.idempotencyKey, context.requestId, context.correlationId])).rows[0]?.data);
  }
  async resolveRetentionAttentionAlert(context: RetentionReviewSignalsContext, membershipId: string, input: import('@hon/contracts').RetentionAttentionResolutionInput): Promise<unknown> {
    return this.retentionAttentionTransaction(context, false, async client => (await client.query('SELECT hon.resolve_retention_attention_alert($1,$2::uuid,$3::uuid,$4::integer,$5,$6::uuid,$7::uuid,$8::uuid) AS data', [context.externalSubject, membershipId, input.alertId, input.expectedAlertVersion, input.resolutionReason, input.idempotencyKey, context.requestId, context.correlationId])).rows[0]?.data);
  }

  async readRetentionReviewAcknowledgementEvidence(context: RetentionReviewSignalsContext, membershipId: string): Promise<unknown> {
    return this.withTenantTransaction(context, async client => {
      await client.query("SELECT set_config('app.hon_source',$1,true),set_config('app.hon_external_subject',$2,true),set_config('app.hon_action_request_id',$3,true),set_config('app.hon_delegated_by_principal_id',$4,true)", [context.source, context.externalSubject, context.actionRequestId ?? '', context.delegatedByPrincipalId ?? '']);
      await client.query("SET LOCAL statement_timeout='5s'; SET LOCAL lock_timeout='3s'; SET TRANSACTION READ ONLY");
      return (await client.query('SELECT hon.read_retention_review_acknowledgement_evidence($1,$2::uuid) AS data', [context.externalSubject, membershipId])).rows[0]?.data;
    });
  }
  async acknowledgeRetentionReviewEvidence(context: RetentionReviewSignalsContext, membershipId: string, input: { evidenceVersion: string; evidenceFingerprint: string; observedAt: string; idempotencyKey: string }): Promise<unknown> {
    return this.withTenantTransaction(context, async client => {
      await client.query("SELECT set_config('app.hon_source',$1,true),set_config('app.hon_external_subject',$2,true),set_config('app.hon_action_request_id',$3,true),set_config('app.hon_delegated_by_principal_id',$4,true)", [context.source, context.externalSubject, context.actionRequestId ?? '', context.delegatedByPrincipalId ?? '']);
      await client.query("SET LOCAL statement_timeout='5s'; SET LOCAL lock_timeout='3s'");
      return (await client.query('SELECT hon.acknowledge_retention_review_evidence($1,$2::uuid,$3,$4,$5::timestamptz,$6::uuid,$7::uuid,$8::uuid) AS data', [context.externalSubject, membershipId, input.evidenceVersion, input.evidenceFingerprint, input.observedAt, input.idempotencyKey, context.requestId, context.correlationId])).rows[0]?.data;
    });
  }

  async readRetentionReviewSignals(
    context: RetentionReviewSignalsContext, membershipId: string,
  ): Promise<RetentionReviewSignals> {
    return this.withTenantTransaction(context, async client => {
      await client.query("SELECT set_config('app.hon_source',$1,true),set_config('app.hon_action_request_id','',true),set_config('app.hon_delegated_by_principal_id','',true)", [context.source]);
      await client.query("SET LOCAL statement_timeout='5s'; SET LOCAL lock_timeout='3s'; SET TRANSACTION READ ONLY");
      const result = await client.query<{ data: RetentionReviewSignals }>(
        'SELECT hon.read_retention_review_signals($1,$2::uuid) AS data', [context.externalSubject, membershipId],
      );
      if (!result.rows[0]) throw new Error('HON Retention Review Signals projection did not return a result.');
      return result.rows[0].data;
    });
  }

  async readTestingCertificate(
    context: TestingCertificateRuntimeContext, testingCandidateId: string,
  ): Promise<unknown> {
    return this.withTenantTransaction(context, async client => {
      await client.query("SELECT set_config('app.hon_source',$1,true),set_config('app.hon_action_request_id','',true),set_config('app.hon_delegated_by_principal_id','',true)", [context.source]);
      await client.query("SET LOCAL statement_timeout='5s'; SET LOCAL lock_timeout='3s'");
      const result = await client.query<{ data: unknown }>(
        'SELECT hon.read_testing_certificate($1,$2::uuid) AS data', [context.externalSubject, testingCandidateId],
      );
      if (!result.rows[0]) throw new Error('HON testing certificate projection did not return a result.');
      return result.rows[0].data;
    });
  }

  async issueTestingCertificate(
    context: TestingCertificateRuntimeContext, testingCandidateId: string, input: object,
  ): Promise<unknown> {
    return this.withTenantTransaction(context, async client => {
      await client.query("SELECT set_config('app.hon_source',$1,true),set_config('app.hon_action_request_id','',true),set_config('app.hon_delegated_by_principal_id','',true)", [context.source]);
      await client.query("SET LOCAL statement_timeout='15s'; SET LOCAL lock_timeout='5s'");
      const result = await client.query<{ data: unknown }>(
        'SELECT hon.issue_testing_certificate($1,$2::uuid,$3::jsonb,$4,$5::uuid,$6::uuid) AS data',
        [context.externalSubject, testingCandidateId, JSON.stringify(input), context.idempotencyKey, context.requestId, context.correlationId],
      );
      if (!result.rows[0]) throw new Error('HON testing certificate issue did not return a receipt.');
      return result.rows[0].data;
    });
  }

  async readTestingScorecard(
    context: TestingCertificateRuntimeContext, testingCandidateId: string, testingEventId: string,
  ): Promise<unknown> {
    return this.withTenantTransaction(context, async client => {
      await client.query("SELECT set_config('app.hon_source',$1,true),set_config('app.hon_action_request_id','',true),set_config('app.hon_delegated_by_principal_id','',true)", [context.source]);
      // Not READ ONLY: hon.read_testing_scorecard takes FOR SHARE locks on the organization and school (0103
      // lock_testing_scorecard_actor), which PostgreSQL refuses in a read-only transaction, so every read returned 503.
      await client.query("SET LOCAL statement_timeout='5s'; SET LOCAL lock_timeout='3s'");
      const result = await client.query<{ data: unknown }>(
        'SELECT hon.read_testing_scorecard($1,$2::uuid,$3::uuid) AS data', [context.externalSubject, testingCandidateId, testingEventId],
      );
      if (!result.rows[0]) throw new Error('HON testing scorecard projection did not return a result.');
      return result.rows[0].data;
    });
  }

  async recordTestingScorecardEvaluation(
    context: TestingCertificateRuntimeContext, testingCandidateId: string, testingEventId: string, input: object,
  ): Promise<unknown> {
    return this.withTenantTransaction(context, async client => {
      await client.query("SELECT set_config('app.hon_source',$1,true),set_config('app.hon_action_request_id','',true),set_config('app.hon_delegated_by_principal_id','',true)", [context.source]);
      await client.query("SET LOCAL statement_timeout='15s'; SET LOCAL lock_timeout='5s'");
      const result = await client.query<{ data: unknown }>(
        'SELECT hon.record_testing_scorecard_evaluation($1,$2::uuid,$3::uuid,$4::jsonb,$5,$6::uuid,$7::uuid) AS data',
        [context.externalSubject, testingCandidateId, testingEventId, JSON.stringify(input), context.idempotencyKey, context.requestId, context.correlationId],
      );
      if (!result.rows[0]) throw new Error('HON testing scorecard record did not return a receipt.');
      return result.rows[0].data;
    });
  }

  async readStaffSearch(externalSubject: string, organizationId: string, schoolId: string,
    q: string, types: StaffSearchKind[], entityId?: string): Promise<StaffSearchResponse> {
    await this.assertRuntimePosture();
    const client = await this.getPool().connect();
    try {
      await client.query('BEGIN READ ONLY');
      await client.query("SET LOCAL statement_timeout = '2000ms'");
      const result = await client.query<{ data: StaffSearchResponse }>(
        'SELECT hon.search_school($1,$2::uuid,$3::uuid,$4,$5::text[],$6::uuid) AS data',
        [externalSubject, organizationId, schoolId, q, types, entityId ?? null],
      );
      await client.query('COMMIT');
      if (!result.rows[0]) throw new Error('HON search projection did not return a result.');
      return result.rows[0].data;
    } catch (error) { await client.query('ROLLBACK').catch(() => {}); throw error; }
    finally { client.release(); }
  }

  async resolveHqOperatorScope(
    externalSubject: string,
    permissionCode: string,
  ): Promise<ResolvedHqOperatorScope | undefined> {
    await this.assertRuntimePosture();
    const result = await this.getPool().query<ResolvedHqOperatorScope>(
      `SELECT principal_id AS "principalId", hq_role AS "hqRole"
       FROM hon.resolve_hq_operator_scope($1, $2)`,
      [externalSubject, permissionCode],
    );
    return result.rows[0];
  }

  /**
   * One fixed, selector-free HQ aggregate projection. The database function
   * independently resolves the exact HQ scope; no tenant/principal GUC or
   * caller-provided role is established here. READ ONLY prevents every audit,
   * outbox, work, Action Engine, provider, usage, financial, membership, school,
   * or communication side effect even if a future implementation drifts.
   */
  async readHqPlatformOverview(externalSubject: string): Promise<HqPlatformOverview> {
    await this.assertRuntimePosture();
    const client = await this.getPool().connect();
    try {
      await client.query('BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');
      await client.query("SET LOCAL statement_timeout = '5s'; SET LOCAL lock_timeout = '3s'; SET LOCAL log_parameter_max_length_on_error = 0");
      const result = await client.query<{ data: HqPlatformOverview }>(
        'SELECT hon.read_hq_platform_overview($1) AS data',
        [externalSubject],
      );
      await client.query('COMMIT');
      if (!result.rows[0]) throw new Error('HON HQ overview projection did not return a result.');
      return result.rows[0].data;
    } catch (error) {
      await client.query('ROLLBACK').catch(() => {});
      throw error;
    } finally {
      client.release();
    }
  }

  /**
   * One fixed, selector-free HQ customer-account projection. The database
   * independently resolves live HQ authority; the READ ONLY snapshot makes
   * audit, outbox, work, provider, payment, messaging, and domain effects
   * impossible at this boundary.
   */
  async readHqSchoolDirectory(externalSubject: string): Promise<HqSchoolDirectory> {
    await this.assertRuntimePosture();
    const client = await this.getPool().connect();
    try {
      await client.query('BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');
      await client.query("SET LOCAL statement_timeout = '5s'; SET LOCAL lock_timeout = '3s'; SET LOCAL log_parameter_max_length_on_error = 0");
      const result = await client.query<{ data: HqSchoolDirectory }>(
        'SELECT hon.read_hq_school_directory($1) AS data',
        [externalSubject],
      );
      await client.query('COMMIT');
      if (!result.rows[0]) throw new Error('HON HQ school-directory projection did not return a result.');
      return result.rows[0].data;
    } catch (error) {
      await client.query('ROLLBACK').catch(() => {});
      throw error;
    } finally {
      client.release();
    }
  }

  /** HQ school lifecycle (0675): authority, typed name, status and idempotency are decided in the database. */
  async transitionSchoolLifecycleFromHq(externalSubject: string, schoolId: string, input: HqSchoolLifecycleInput,
    key: string, requestId: string, correlationId: string): Promise<HqSchoolLifecycleReceipt> {
    await this.assertRuntimePosture();
    const client = await this.getPool().connect();
    try {
      await client.query('BEGIN');
      await client.query("SET LOCAL statement_timeout='10s'; SET LOCAL lock_timeout='3s'; SET LOCAL log_parameter_max_length_on_error=0");
      const result = await client.query<{ data: HqSchoolLifecycleReceipt }>(
        'SELECT hon.transition_school_lifecycle_from_hq($1,$2::uuid,$3,$4,$5,$6::uuid,$7::uuid,$8::uuid) AS data',
        [externalSubject, schoolId, input.action, input.expectedStatus, input.confirmName ?? null, key, requestId, correlationId]);
      await client.query('COMMIT');
      if (!result.rows[0]) throw new Error('HQ_SCHOOL_LIFECYCLE_UNAVAILABLE');
      return result.rows[0].data;
    } catch (error) { await client.query('ROLLBACK').catch(() => {}); throw error; }
    finally { client.release(); }
  }

  /** Archived schools with their erase dates; read only, same HQ viewers as the directory. */
  async readHqSchoolArchiveDates(externalSubject: string): Promise<HqSchoolArchiveDates> {
    await this.assertRuntimePosture();
    const client = await this.getPool().connect();
    try {
      await client.query('BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');
      await client.query("SET LOCAL statement_timeout='5s'; SET LOCAL lock_timeout='3s'; SET LOCAL log_parameter_max_length_on_error=0");
      const result = await client.query<{ data: HqSchoolArchiveDates }>('SELECT hon.read_hq_school_archive_dates($1) AS data', [externalSubject]);
      await client.query('COMMIT');
      if (!result.rows[0]) throw new Error('HQ_SCHOOLS_UNAVAILABLE');
      return result.rows[0].data;
    } catch (error) { await client.query('ROLLBACK').catch(() => {}); throw error; }
    finally { client.release(); }
  }

  /** HQ goes inside a school (0696): HQ authority, the 4-hour grant and the logs are decided in the database. */
  async enterSchoolAsHq(externalSubject: string, schoolId: string, reason: string | null, key: string, requestId: string, correlationId: string): Promise<HqSchoolVisitEnterReceipt> {
    return this.hqSchoolVisitCommand<HqSchoolVisitEnterReceipt>('SELECT hon.enter_school_as_hq($1,$2::uuid,$3,$4::uuid,$5::uuid,$6::uuid) AS data',
      [externalSubject, schoolId, reason, key, requestId, correlationId]);
  }

  /** Leave a school HQ went inside; ends the grant at once. */
  async leaveSchoolAsHq(externalSubject: string, schoolId: string, key: string, requestId: string, correlationId: string): Promise<HqSchoolVisitLeaveReceipt> {
    return this.hqSchoolVisitCommand<HqSchoolVisitLeaveReceipt>('SELECT hon.leave_school_as_hq($1,$2::uuid,$3::uuid,$4::uuid,$5::uuid) AS data',
      [externalSubject, schoolId, key, requestId, correlationId]);
  }

  private async hqSchoolVisitCommand<T>(sql: string, params: unknown[]): Promise<T> {
    return this.shortTransaction('BEGIN', LONG_WRITE_LIMITS, (client) => client.query<{ data: T }>(sql, params),
      { afterCommit: (result) => firstData(result, 'HQ_SCHOOL_VISIT_UNAVAILABLE') });
  }

  /** The signed-in person's own live HQ visits; read only. */
  async readMyHqSchoolVisits(externalSubject: string): Promise<HqSchoolVisits> {
    await this.assertRuntimePosture();
    const client = await this.getPool().connect();
    try {
      await client.query('BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');
      await client.query("SET LOCAL statement_timeout='5s'; SET LOCAL lock_timeout='3s'; SET LOCAL log_parameter_max_length_on_error=0");
      const result = await client.query<{ data: HqSchoolVisits }>('SELECT hon.read_my_hq_school_visits($1) AS data', [externalSubject]);
      await client.query('COMMIT');
      if (!result.rows[0]) throw new Error('HQ_SCHOOL_VISIT_UNAVAILABLE');
      return result.rows[0].data;
    } catch (error) { await client.query('ROLLBACK').catch(() => {}); throw error; }
    finally { client.release(); }
  }

  /** Minimal subject-only choices; no tenant GUC, table read, or command effect. */
  async readParentPlannedAbsenceRequestContext(externalSubject: string): Promise<unknown> {
    await this.assertRuntimePosture();
    const client = await this.getPool().connect();
    try {
      await client.query('BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');
      await client.query("SET LOCAL statement_timeout='5s'; SET LOCAL lock_timeout='3s'; SET LOCAL log_parameter_max_length_on_error=0");
      const result = await client.query<{ data: unknown }>('SELECT hon.read_parent_planned_absence_request_context($1) AS data', [externalSubject]);
      if (!result.rows[0]) throw new Error('HON parent absence context unavailable.');
      await client.query('COMMIT');
      return result.rows[0].data;
    } catch (error) { await client.query('ROLLBACK').catch(() => {}); throw error; }
    finally { client.release(); }
  }

  /** 0471: the families this parent is linked to now. Subject only; no tenant setting, read-only. */
  async readParentFamilyChoices(externalSubject: string): Promise<unknown> {
    await this.assertRuntimePosture();
    const client = await this.getPool().connect();
    try {
      await client.query('BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');
      await client.query("SET LOCAL statement_timeout='5s'; SET LOCAL lock_timeout='3s'; SET LOCAL log_parameter_max_length_on_error=0");
      const result = await client.query<{ data: unknown }>('SELECT hon.read_parent_family_choices($1) AS data', [externalSubject]);
      if (result.rows.length !== 1) throw new Error('HON parent family choices unavailable.');
      await client.query('COMMIT');
      return result.rows[0]!.data;
    } catch (error) { await client.query('ROLLBACK').catch(() => {}); throw error; }
    finally { client.release(); }
  }

  /** 0471: choose one of the parent's live families. The database re-proves the choice after its lock and write. */
  async selectParentFamily(externalSubject: string, input: { schoolId: string; familyId: string }, requestId: string): Promise<unknown> {
    await this.assertRuntimePosture();
    const client = await this.getPool().connect();
    try {
      await client.query('BEGIN');
      await client.query("SET LOCAL statement_timeout='10s'; SET LOCAL lock_timeout='5s'; SET LOCAL log_parameter_max_length_on_error=0");
      await client.query("SELECT set_config('app.hon_source','HUMAN_UI',true),set_config('app.hon_external_subject',$1,true),set_config('app.hon_action_request_id','',true),set_config('app.hon_delegated_by_principal_id','',true)", [externalSubject]);
      const result = await client.query<{ data: unknown }>('SELECT hon.select_parent_family($1,$2::jsonb,$3::uuid) AS data', [externalSubject, JSON.stringify(input), requestId]);
      if (result.rows.length !== 1) throw new Error('HON parent family choice unavailable.');
      await client.query('COMMIT');
      return result.rows[0]!.data;
    } catch (error) { await client.query('ROLLBACK').catch(() => {}); throw error; }
    finally { client.release(); }
  }

  async resolveParentJourneyScopes(externalSubject: string): Promise<ResolvedParentFamilyScope[]> {
    await this.assertRuntimePosture();
    const result = await this.getPool().query<ResolvedParentFamilyScope>(
      `SELECT principal_id AS "principalId", organization_id AS "organizationId", school_id AS "schoolId",
              family_id AS "familyId", access_level::text AS "accessLevel"
       FROM hon.resolve_parent_journey_scopes($1)`, [externalSubject],
    );
    return result.rows;
  }

  /**
   * The fixed database projection resolves its own exact current guardian-family
   * scope. A repeatable-read, read-only transaction prevents accidental audit,
   * outbox, provider, or billing mutation effects at this boundary.
   */
  async readParentTestingStatus(externalSubject: string): Promise<unknown> {
    await this.assertRuntimePosture();
    const client = await this.getPool().connect();
    try {
      await client.query('BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');
      await client.query("SET LOCAL statement_timeout = '5s'; SET LOCAL lock_timeout = '3s'");
      const result = await client.query<{ data: unknown }>(
        'SELECT hon.read_parent_testing_status($1) AS data', [externalSubject],
      );
      await client.query('COMMIT');
      if (!result.rows[0]) throw new Error('HON parent testing status projection did not return a result.');
      return result.rows[0].data;
    } catch (error) {
      await client.query('ROLLBACK').catch(() => {});
      throw error;
    } finally {
      client.release();
    }
  }

  /**
   * The fixed database projection resolves its own exact current guardian-family
   * scope. A repeatable-read, read-only transaction prevents audit, outbox,
   * schedule, attendance, provider, or billing mutation effects at this boundary.
   */
  async readParentPlannedAbsenceHistory(externalSubject: string): Promise<unknown> {
    await this.assertRuntimePosture();
    const client = await this.getPool().connect();
    try {
      await client.query('BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');
      await client.query("SET LOCAL statement_timeout = '5s'; SET LOCAL lock_timeout = '3s'");
      const result = await client.query<{ data: unknown }>(
        'SELECT hon.read_parent_planned_absence_history($1) AS data', [externalSubject],
      );
      await client.query('COMMIT');
      if (!result.rows[0]) throw new Error('HON parent planned-absence history projection did not return a result.');
      return result.rows[0].data;
    } catch (error) {
      await client.query('ROLLBACK').catch(() => {});
      throw error;
    } finally {
      client.release();
    }
  }

  /**
   * The fixed projection resolves its own exact current guardian-family scope.
   * Repeatable-read + READ ONLY makes queue, consent, provider, audit, outbox,
   * action, AI, voice, automation, and payment mutation impossible here.
   */
  async readParentMessageHistory(externalSubject: string): Promise<unknown> {
    await this.assertRuntimePosture();
    const client = await this.getPool().connect();
    try {
      await client.query('BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');
      await client.query("SET LOCAL statement_timeout = '5s'; SET LOCAL lock_timeout = '3s'");
      const result = await client.query<{ data: unknown }>(
        'SELECT hon.read_parent_message_history($1) AS data', [externalSubject],
      );
      await client.query('COMMIT');
      if (!result.rows[0]) throw new Error('HON parent message-history projection did not return a result.');
      return result.rows[0].data;
    } catch (error) {
      await client.query('ROLLBACK').catch(() => {});
      throw error;
    } finally {
      client.release();
    }
  }

  /**
   * The fixed database projection resolves its own exact current guardian-family
   * scope. A repeatable-read, read-only transaction prevents accidental audit,
   * outbox, provider, or billing mutation effects at this boundary.
   */
  async readParentBillingView(externalSubject: string): Promise<unknown> {
    await this.assertRuntimePosture();
    const client = await this.getPool().connect();
    try {
      await client.query('BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');
      await client.query("SET LOCAL statement_timeout = '5s'; SET LOCAL lock_timeout = '3s'");
      const result = await client.query<{ data: unknown }>(
        'SELECT hon.read_parent_billing_view($1) AS data', [externalSubject],
      );
      await client.query('COMMIT');
      if (!result.rows[0]) throw new Error('HON parent billing projection did not return a result.');
      return result.rows[0].data;
    } catch (error) {
      await client.query('ROLLBACK').catch(() => {});
      throw error;
    } finally {
      client.release();
    }
  }

  /** Selector-free, independent live guardian resolver; no tenant GUC or raw table query. */
  async readParentClassPassView(externalSubject: string): Promise<unknown> {
    await this.assertRuntimePosture();
    const client = await this.getPool().connect();
    try {
      await client.query('BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');
      await client.query("SET LOCAL statement_timeout = '5s'; SET LOCAL lock_timeout = '3s'");
      const result = await client.query<{ data: unknown }>(
        'SELECT hon.read_parent_classpass_view($1) AS data', [externalSubject],
      );
      await client.query('COMMIT');
      if (!result.rows[0]) throw new Error('HON parent ClassPass projection did not return a result.');
      return result.rows[0].data;
    } catch (error) {
      await client.query('ROLLBACK').catch(() => {});
      throw error;
    } finally {
      client.release();
    }
  }

  async resolveParentFamilyScopes(externalSubject: string, schoolId: string): Promise<ResolvedParentFamilyScope[]> {
    await this.assertRuntimePosture();
    const result = await this.getPool().query<ResolvedParentFamilyScope>(
      `SELECT principal_id AS "principalId", organization_id AS "organizationId", school_id AS "schoolId",
              family_id AS "familyId", access_level::text AS "accessLevel"
       FROM hon.resolve_parent_family_scope($1, $2::uuid)`,
      [externalSubject, schoolId],
    );
    return result.rows;
  }

  async resolveTestingRegistrationReviewScopes(externalSubject: string): Promise<ResolvedPrincipalScope[]> {
    await this.assertRuntimePosture();
    const result = await this.getPool().query<ResolvedPrincipalScope>(
      `SELECT principal_id AS "principalId", organization_id AS "organizationId", school_id AS "schoolId"
       FROM hon.resolve_testing_registration_review_scopes($1)`, [externalSubject],
    );
    return result.rows;
  }

  async provisionSchoolFromHq(command: HqSchoolProvisioningCommand): Promise<HqSchoolProvisioningResult> {
    await this.assertRuntimePosture();
    const result = await this.getPool().query<{ data: HqSchoolProvisioningResult }>(
      `SELECT hon.provision_school_from_hq_human($1, $2::uuid, $3, $4, $5, $6, $7, $8::hon.plan_tier, $9, $10, $11::uuid, $12::uuid) AS data`,
      [
        command.externalSubject,
        command.expectedPrincipalId,
        command.legalName,
        command.displayName,
        command.schoolName,
        command.schoolSlug,
        command.timezone,
        command.initialTier,
        command.idempotencyKey,
        command.requestFingerprint,
        command.requestId,
        command.correlationId,
      ],
    );
    const provisioned = result.rows[0]?.data;
    if (!provisioned) throw new Error('HON HQ tenant provisioning did not return a result.');
    return provisioned;
  }

  /** 0737: add a location to an existing organization. Authority and the expected-principal binding are decided in the database. */
  async addSchoolLocationFromHq(command: { externalSubject: string; expectedPrincipalId: string; organizationId: string;
    input: { schoolName: string; schoolSlug: string; timezone: string }; idempotencyKey: string; requestId: string; correlationId: string }): Promise<unknown> {
    await this.assertRuntimePosture();
    const client = await this.getPool().connect();
    try {
      await client.query('BEGIN');
      await client.query("SET LOCAL statement_timeout='10s'; SET LOCAL lock_timeout='3s'; SET LOCAL log_parameter_max_length_on_error=0");
      const result = await client.query<{ data: unknown }>('SELECT hon.add_school_location_from_hq_human($1,$2::uuid,$3::uuid,$4::jsonb,$5,$6::uuid,$7::uuid) AS data',
        [command.externalSubject, command.expectedPrincipalId, command.organizationId, JSON.stringify(command.input), command.idempotencyKey, command.requestId, command.correlationId]);
      await client.query('COMMIT');
      if (result.rows.length !== 1) throw new Error('HON HQ location did not return a result.');
      return result.rows[0]!.data;
    } catch (error) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw error;
    } finally { client.release(); }
  }

  async readAiControlPlaneFromHq(externalSubject: string): Promise<AiControlPlaneSnapshot> {
    await this.assertRuntimePosture();
    const result = await this.getPool().query<{ data: AiControlPlaneSnapshot }>(
      'SELECT hon.hq_ai_control_plane_read($1) AS data', [externalSubject],
    );
    return result.rows[0]!.data;
  }

  /** Separate HQ path: selectors never become tenant context or actor authority. */
  async transitionOrganizationEntitlementFromHq(externalSubject: string, organizationId: string,
    input: HqEntitlementTransitionInput, key: string, fingerprint: string, requestId: string, correlationId: string): Promise<HqEntitlementTransitionReceipt> {
    await this.assertRuntimePosture();
    const client = await this.getPool().connect();
    try {
      await client.query('BEGIN');
      await client.query("SET LOCAL statement_timeout='10s'; SET LOCAL lock_timeout='3s'");
      const result = await client.query<{ data: HqEntitlementTransitionReceipt }>(
        'SELECT hon.transition_organization_entitlement_from_hq($1,$2::uuid,$3,$4::integer,$5::uuid,$6,$7::uuid,$8::uuid) AS data',
        [externalSubject,organizationId,input.targetTier,input.expectedVersion,key,fingerprint,requestId,correlationId]);
      await client.query('COMMIT');
      if (!result.rows[0]) throw new Error('HQ_ENTITLEMENT_UNAVAILABLE');
      return result.rows[0].data;
    } catch (error) { await client.query('ROLLBACK').catch(() => {}); throw error; }
    finally { client.release(); }
  }

  async writeAiControlPlaneFromHq(externalSubject: string, kind: AiControlPlaneKind, payload: AiProviderConnectionWrite | AiCatalogEntryWrite | AiRoutingPolicyWrite | AiTaskProfileWrite, idempotencyKey: string, requestId: string): Promise<{ recordId: string; version: number; replayed: boolean }> {
    await this.assertRuntimePosture();
    const result = await this.getPool().query<{ data: { recordId: string; version: number; replayed: boolean } }>(
      'SELECT hon.hq_ai_control_plane_write($1, $2, $3::jsonb, $4::uuid, $5::uuid) AS data',
      [externalSubject, kind, JSON.stringify(payload), idempotencyKey, requestId],
    );
    return result.rows[0]!.data;
  }

  async resolveAiRoutingRegistryFromHq(externalSubject: string, policyId: string): Promise<AiRoutingRegistry> {
    await this.assertRuntimePosture();
    const result = await this.getPool().query<{ data: AiRoutingRegistry }>(
      'SELECT hon.hq_ai_routing_registry($1, $2::uuid) AS data', [externalSubject, policyId],
    );
    return result.rows[0]!.data;
  }

  async resolveAiTaskProfileRegistryFromHq(externalSubject: string, profileId: string): Promise<AiTaskProfileRegistry> {
    await this.assertRuntimePosture();
    const result = await this.getPool().query<{ data: AiTaskProfileRegistry }>(
      'SELECT hon.hq_ai_task_profile_registry($1, $2::uuid) AS data', [externalSubject, profileId],
    );
    return result.rows[0]!.data;
  }
  async withTenantTransaction<T>(
    context: TenantTransactionContext,
    work: (client: PoolClient) => Promise<T>,
  ): Promise<T> {
    await this.assertRuntimePosture();
    const client = await this.getPool().connect();
    try {
      return await withTenantTransaction(client, context, work);
    } finally {
      client.release();
    }
  }

  /**
   * Starts read-only before establishing tenant GUCs. PostgreSQL rejects
   * `SET TRANSACTION READ ONLY` after any context-setting query, so read-only
   * staff projections must use this boundary rather than changing transaction
   * mode inside an already initialized tenant transaction.
   */
  async withTenantReadOnlyTransaction<T>(
    context: TenantTransactionContext,
    work: (client: PoolClient) => Promise<T>,
  ): Promise<T> {
    await this.assertRuntimePosture();
    const client = await this.getPool().connect();
    try {
      await client.query('BEGIN READ ONLY');
      await client.query(
        `SELECT
          set_config('app.hon_organization_id', $1, true),
          set_config('app.hon_school_id', $2, true),
          set_config('app.hon_principal_id', $3, true),
          set_config('app.hon_principal_type', $4, true),
          set_config('app.hon_request_id', $5, true)`,
        [context.organizationId, context.schoolId, context.principalId, context.principalType, context.requestId],
      );
      await client.query('SELECT hon.require_tenant_context()');
      const result = await work(client);
      await client.query('COMMIT');
      return result;
    } catch (error) {
      await client.query('ROLLBACK').catch(() => {});
      throw error;
    } finally {
      client.release();
    }
  }

  /**
   * Champions Club: one fixed, subject-only SECURITY DEFINER call per operation. The SQL text
   * comes only from the closed CHAMPIONS_CLUB_CALLS table; no tenant GUC is ever set (the
   * database refuses one), and reads run in a READ ONLY snapshot.
   */
  async callChampionsClub(operation: ChampionsClubOperation, params: readonly (string | null)[]): Promise<unknown> {
    const call = CHAMPIONS_CLUB_CALLS[operation];
    if (!call || params.length !== call.arity) throw new Error('CHAMPIONS_UNAVAILABLE');
    return this.callFixedSubjectFunction(call, params, 'CHAMPIONS_UNAVAILABLE');
  }

  /**
   * B-TUI-2 piece 5b (0758): the two fixed school-payment provider-event calls, no tenant settings. Called only after the
   * API verified the provider signature over the raw body.
   */
  async callSchoolPayProviderEvent(operation: 'readCharge' | 'record', payload: string): Promise<unknown> {
    const calls = {
      readCharge: { sql: 'SELECT hon.read_school_pay_provider_charge($1::jsonb) AS data', readOnly: true },
      record: { sql: 'SELECT hon.record_school_pay_provider_event($1::jsonb) AS data', readOnly: false },
    } as const;
    const call = calls[operation];
    if (!call) throw new Error('SCHOOL_PAY_PROVIDER_EVENT_UNAVAILABLE');
    return this.callFixedSubjectFunction(call, [payload], 'SCHOOL_PAY_PROVIDER_EVENT_UNAVAILABLE');
  }

  /**
   * B-TUI-2 piece 5c-2 (0760): the autopay runner's one context-free read, the schools that may have runner work. Each
   * school is then worked inside its own runner tenant context (SchoolPayAutopayRunner).
   */
  async callSchoolPayRunnerSchools(payload: string): Promise<unknown> {
    await this.assertRuntimePosture();
    const client = await this.getPool().connect();
    try {
      await client.query('BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');
      await client.query("SET LOCAL statement_timeout = '10s'; SET LOCAL lock_timeout = '3s'; SET LOCAL log_parameter_max_length_on_error = 0");
      // The runner principal with no tenant: the database refuses this read for anyone else (0760).
      await client.query("SELECT set_config('app.hon_principal_id',$1,true),set_config('app.hon_principal_type','INTEGRATION',true),set_config('app.hon_source',$2,true),"
        + "set_config('app.hon_external_subject','',true),set_config('app.hon_action_request_id','',true),set_config('app.hon_delegated_by_principal_id','',true)",
        [SCHOOL_PAY_RUNNER_PRINCIPAL_ID, SCHOOL_PAY_RUNNER_SOURCE]);
      const result = await client.query<{ data: unknown }>('SELECT hon.read_school_pay_runner_schools($1::jsonb) AS data', [payload]);
      await client.query('COMMIT');
      if (result.rows.length !== 1) throw new Error('SCHOOL_PAY_RUNNER_UNAVAILABLE');
      return result.rows[0]!.data;
    } catch (error) { await client.query('ROLLBACK').catch(() => {}); throw error; }
    finally { client.release(); }
  }

  /** HON subscription catalog (B1): same fixed, subject-only, context-free call discipline as Champions Club. */
  async callSaasBilling(operation: SaasBillingOperation, params: readonly (string | null)[]): Promise<unknown> {
    const call = SAAS_BILLING_CALLS[operation];
    if (!call || params.length !== call.arity) throw new Error('SAAS_UNAVAILABLE');
    return this.callFixedSubjectFunction(call, params, 'SAAS_UNAVAILABLE');
  }

  async callLanguage(operation: LanguageOperation, params: readonly (string | null)[]): Promise<unknown> {
    const call = LANGUAGE_CALLS[operation];
    if (!call || params.length !== call.arity) throw new Error('LANGUAGE_UNAVAILABLE');
    return this.callFixedSubjectFunction(call, params, 'LANGUAGE_UNAVAILABLE');
  }

  async callSchoolAccount(operation: 'invite'|'revoke'|'accept'|'list', params: readonly (string|null)[]): Promise<unknown> {
    const calls = {
      invite: {sql: "SELECT hon.manage_school_owner_invitation($1,'INVITE',$2::jsonb,$3::uuid) data",arity:3},
      revoke: {sql: "SELECT hon.manage_school_owner_invitation($1,'REVOKE',$2::jsonb,$3::uuid) data",arity:3},
      accept: {sql: 'SELECT hon.accept_school_owner_invitation($1,$2,$3::jsonb,$4::uuid) data',arity:4},
      list: {sql: 'SELECT hon.read_school_owner_invitations($1,$2::uuid) data',arity:2},
    } as const;
    const call=calls[operation];
    if(!call||params.length!==call.arity) throw new Error('ACCOUNT_UNAVAILABLE');
    return this.callFixedSubjectFunction({...call,readOnly:false},params,'ACCOUNT_UNAVAILABLE');
  }

  /** B-ID-4 (0223 proposed): school ownership handoff reads and HQ-owner commands. */
  async callSchoolOwnership(operation: SchoolOwnershipOperation, params: readonly (string|null)[]): Promise<unknown> {
    const calls = {
      hqRead: {sql: 'SELECT hon.read_school_ownership_from_hq($1,$2::uuid) data',arity:2},
      setPrimary: {sql: "SELECT hon.manage_school_ownership($1,'SET_PRIMARY',$2::jsonb,$3::uuid) data",arity:3},
      ownerRead: {sql: 'SELECT hon.read_school_ownership($1,$2::uuid) data',arity:2},
    } as const;
    const call=calls[operation];
    if(!call||params.length!==call.arity) throw new Error('ACCOUNT_UNAVAILABLE');
    return this.callFixedSubjectFunction({...call,readOnly:false},params,'ACCOUNT_UNAVAILABLE');
  }

  async callSchoolStaffAccount(operation: 'invite'|'revoke'|'accept'|'list'|'roles', params: readonly (string|null)[]): Promise<unknown> {
    const calls = {
      invite: {sql: "SELECT hon.manage_school_staff_invitation($1,'INVITE',$2::jsonb,$3::uuid) data",arity:3},
      revoke: {sql: "SELECT hon.manage_school_staff_invitation($1,'REVOKE',$2::jsonb,$3::uuid) data",arity:3},
      accept: {sql: 'SELECT hon.accept_school_staff_invitation($1,$2,$3::jsonb,$4::uuid) data',arity:4},
      list: {sql: 'SELECT hon.read_school_staff_invitations($1,$2::uuid) data',arity:2},
      roles: {sql: 'SELECT hon.read_school_staff_invitation_roles($1,$2::uuid) data',arity:2},
    } as const;
    const call=calls[operation];
    if(!call||params.length!==call.arity) throw new Error('ACCOUNT_UNAVAILABLE');
    return this.callFixedSubjectFunction({...call,readOnly:false},params,'ACCOUNT_UNAVAILABLE');
  }

  async callHonOsSignup(operation: 'register'|'read', params: readonly (string|null)[]): Promise<unknown> {
    const calls = {
      // 0392: sign-up records the school address in the same transaction (wraps the unchanged 0241 function).
      register: {sql: 'SELECT hon.register_hon_os_school_with_location($1,$2,$3::jsonb,$4::uuid) data',arity:4,readOnly:false},
      read: {sql: 'SELECT hon.read_hon_os_registration($1) data',arity:1,readOnly:true},
    } as const;
    const call=calls[operation];
    if(!call||params.length!==call.arity) throw new Error('ACCOUNT_UNAVAILABLE');
    return this.callFixedSubjectFunction({sql:call.sql,readOnly:call.readOnly},params,'ACCOUNT_UNAVAILABLE');
  }

  async callHonOsTrial(operation: 'start'|'read', params: readonly string[]): Promise<unknown> {
    const calls = {
      start: {sql: 'SELECT hon.start_hon_os_trial($1,$2::jsonb,$3::uuid) data',arity:3,readOnly:false},
      read: {sql: 'SELECT hon.read_hon_os_trial($1) data',arity:1,readOnly:true},
    } as const;
    const call=calls[operation];
    if(!call||params.length!==call.arity) throw new Error('ACCOUNT_UNAVAILABLE');
    return this.callFixedSubjectFunction({sql:call.sql,readOnly:call.readOnly},params,'ACCOUNT_UNAVAILABLE');
  }

  /** 0274 admission limits: HQ read, HQ owner change, and the post-refusal cap-hit record (its own transaction). */
  async callHonOsAdmission(operation: 'read'|'set'|'refused'|'programs'|'setPrograms', params: readonly string[]): Promise<unknown> {
    const calls = {
      // 0710: HQ read of the sign-up/trial programs and the HQ-owner open/close switch.
      programs: {sql: 'SELECT hon.read_hon_os_programs($1) data',arity:1,readOnly:true},
      setPrograms: {sql: 'SELECT hon.set_hon_os_programs($1,$2::jsonb,$3::uuid,$4::uuid,$5::uuid) data',arity:5,readOnly:false},
      read: {sql: 'SELECT hon.read_hon_os_admission_status($1) data',arity:1,readOnly:true},
      set: {sql: 'SELECT hon.set_hon_os_admission_limits($1,$2::jsonb,$3::uuid,$4::uuid,$5::uuid) data',arity:5,readOnly:false},
      refused: {sql: 'SELECT hon.record_hon_os_admission_refusal($1) data',arity:1,readOnly:false},
    } as const;
    const call=calls[operation];
    if(!call||params.length!==call.arity) throw new Error('ADMISSION_UNAVAILABLE');
    return this.callFixedSubjectFunction({sql:call.sql,readOnly:call.readOnly},params,'ADMISSION_UNAVAILABLE');
  }

  async callSchoolFamilyAccount(operation: 'invite'|'revoke'|'end'|'accept'|'list'|'email', params: readonly (string|null)[]): Promise<unknown> {
    const calls = {
      invite: {sql: "SELECT hon.manage_school_family_access_invitation($1,'INVITE',$2::jsonb,$3::uuid) data",arity:3},
      revoke: {sql: "SELECT hon.manage_school_family_access_invitation($1,'REVOKE',$2::jsonb,$3::uuid) data",arity:3},
      end: {sql: "SELECT hon.manage_school_family_access_invitation($1,'END',$2::jsonb,$3::uuid) data",arity:3},
      accept: {sql: 'SELECT hon.accept_school_family_access_invitation($1,$2,$3::jsonb,$4::uuid) data',arity:4},
      list: {sql: 'SELECT hon.read_school_family_access_invitations($1,$2::uuid) data',arity:2},
      // 0714: decides whether one invitation email may be sent and records it; returns the only address to send to.
      email: {sql: 'SELECT hon.record_school_family_invitation_email($1,$2::jsonb,$3::uuid) data',arity:3},
    } as const;
    const call=calls[operation];
    if(!call||params.length!==call.arity) throw new Error('ACCOUNT_UNAVAILABLE');
    return this.callFixedSubjectFunction({...call,readOnly:false},params,'ACCOUNT_UNAVAILABLE');
  }

  /** B-CRM-1a person record: the subject is the verified session subject; the database decides school authority. */
  async callSchoolPersonRecord(operation: 'read'|'update'|'birthDate'|'detailsRead'|'details'|'workRead'|'note'|'task'|'assign', params: readonly (string|null)[]): Promise<unknown> {
    const calls = {
      read: {sql: 'SELECT hon.read_school_person($1,$2::uuid,$3::uuid) data',arity:3,readOnly:true},
      // 0656: gender, guardian, notes, contact labels and other phones/emails for the Edit profile pop-up.
      detailsRead: {sql: 'SELECT hon.read_school_person_details($1,$2::uuid,$3::uuid) data',arity:3,readOnly:true},
      details: {sql: 'SELECT hon.update_school_person_details($1,$2::jsonb,$3::uuid) data',arity:3,readOnly:false},
      update: {sql: 'SELECT hon.update_school_person($1,$2::jsonb,$3::uuid) data',arity:3,readOnly:false},
      birthDate: {sql: 'SELECT hon.update_school_student_birth_date($1,$2::jsonb,$3::uuid) data',arity:3,readOnly:false},
      // 0730: notes and follow-up tasks on any contact.
      workRead: {sql: 'SELECT hon.read_school_contact_work($1,$2::uuid,$3::uuid) data',arity:3,readOnly:true},
      note: {sql: 'SELECT hon.change_school_contact_note($1,$2::jsonb,$3::uuid) data',arity:3,readOnly:false},
      task: {sql: 'SELECT hon.change_school_contact_task($1,$2::jsonb,$3::uuid) data',arity:3,readOnly:false},
      // 0769: assign an open task to a staff member (a new assignee gets one task email from the worker).
      assign: {sql: 'SELECT hon.assign_school_contact_task($1,$2::jsonb,$3::uuid) data',arity:3,readOnly:false},
    } as const;
    const call=calls[operation];
    if(!call||params.length!==call.arity) throw new Error('PERSON_UNAVAILABLE');
    return this.callFixedSubjectFunction(call,params,'PERSON_UNAVAILABLE');
  }

  /** 0612 Point of Sale: fixed definer functions; the subject comes only from the signed HON session. */
  async callSchoolPos(operation: 'read'|'sales'|'sale'|'settings'|'item'|'stock'|'record'|'refund'|'shopifyStockBegin'|'shopifyStockRotate'|'shopifyStockFinish'|'shopifyOrderBegin'|'shopifyOrderFinish'|'tuition'|'tuitionPayments'|'tuitionRecord'|'assign', params: readonly (string|null)[]): Promise<unknown> {
    const calls = {
      read: {sql: 'SELECT hon.read_pos($1,$2::uuid) data',arity:2,readOnly:true},
      // 0803: tuition at the register and assigning a contact to a receipt.
      tuition: {sql: 'SELECT hon.read_pos_tuition($1,$2::uuid,$3::uuid) data',arity:3,readOnly:true},
      tuitionPayments: {sql: 'SELECT hon.read_pos_tuition_payments($1,$2::uuid,$3::date,$4::date) data',arity:4,readOnly:true},
      tuitionRecord: {sql: 'SELECT hon.record_pos_tuition_payment($1,$2::jsonb,$3::uuid) data',arity:3,readOnly:false},
      assign: {sql: 'SELECT hon.assign_pos_sale_person($1,$2::jsonb,$3::uuid) data',arity:3,readOnly:false},
      sales: {sql: 'SELECT hon.read_pos_sales($1,$2::uuid,$3::date,$4::date) data',arity:4,readOnly:true},
      sale: {sql: 'SELECT hon.read_pos_sale($1,$2::uuid,$3::uuid) data',arity:3,readOnly:true},
      settings: {sql: 'SELECT hon.save_pos_settings($1,$2::jsonb,$3::uuid) data',arity:3,readOnly:false},
      item: {sql: 'SELECT hon.save_pos_item($1,$2::jsonb,$3::uuid) data',arity:3,readOnly:false},
      stock: {sql: 'SELECT hon.adjust_pos_stock($1,$2::jsonb,$3::uuid) data',arity:3,readOnly:false},
      record: {sql: 'SELECT hon.record_pos_sale($1,$2::jsonb,$3::uuid) data',arity:3,readOnly:false},
      refund: {sql: 'SELECT hon.refund_pos_sale($1,$2::jsonb,$3::uuid) data',arity:3,readOnly:false},
      // 0613: the Shopify stock changes a sale or refund owes the school's store.
      shopifyStockBegin: {sql: 'SELECT hon.begin_pos_shopify_stock($1,$2::jsonb) data',arity:2,readOnly:false},
      shopifyStockRotate: {sql: 'SELECT hon.rotate_pos_shopify_credential($1,$2::jsonb) data',arity:2,readOnly:false},
      shopifyStockFinish: {sql: 'SELECT hon.finish_pos_shopify_stock($1,$2::jsonb) data',arity:2,readOnly:false},
      shopifyOrderBegin: {sql: 'SELECT hon.begin_pos_shopify_order($1,$2::jsonb) data',arity:2,readOnly:false},
      shopifyOrderFinish: {sql: 'SELECT hon.finish_pos_shopify_order($1,$2::jsonb) data',arity:2,readOnly:false},
    } as const;
    const call=calls[operation];
    if(!call||params.length!==call.arity) throw new Error('POS_UNAVAILABLE');
    return this.callFixedSubjectFunction(call,params,'POS_UNAVAILABLE');
  }

  /** 0390 contact photos: three fixed definer functions; the subject comes only from the signed HON session. */
  async callSchoolPersonPhoto(operation: 'read'|'set'|'remove', params: readonly (string|null)[]): Promise<unknown> {
    const calls = {
      read: {sql: 'SELECT hon.read_person_photo($1,$2::uuid,$3::uuid) data',arity:3,readOnly:true},
      set: {sql: 'SELECT hon.set_person_photo($1,$2::jsonb,$3::uuid) data',arity:3,readOnly:false},
      remove: {sql: 'SELECT hon.remove_person_photo($1,$2::jsonb,$3::uuid) data',arity:3,readOnly:false},
    } as const;
    const call=calls[operation];
    if(!call||params.length!==call.arity) throw new Error('PERSON_PHOTO_UNAVAILABLE');
    return this.callFixedSubjectFunction(call,params,'PERSON_PHOTO_UNAVAILABLE');
  }

  /** 0405 Shopify: eleven fixed definer functions, and six more for 0496 product changes; the subject comes only from the signed HON session. */
  async callShopify(operation: ShopifyOperation, params: readonly (string|null)[]): Promise<unknown> {
    const calls = {
      read: {sql: 'SELECT hon.read_shopify($1,$2::uuid) data',arity:2,readOnly:true},
      catalog: {sql: 'SELECT hon.read_shopify_catalog($1,$2::uuid) data',arity:2,readOnly:true},
      orders: {sql: 'SELECT hon.read_shopify_orders($1,$2::uuid) data',arity:2,readOnly:true},
      start: {sql: 'SELECT hon.start_shopify_connect($1,$2::jsonb,$3) data',arity:3,readOnly:false},
      claim: {sql: 'SELECT hon.claim_shopify_connect($1,$2::jsonb) data',arity:2,readOnly:false},
      record: {sql: 'SELECT hon.record_shopify_connection($1,$2::jsonb) data',arity:2,readOnly:false},
      beginSync: {sql: 'SELECT hon.begin_shopify_sync($1,$2::jsonb) data',arity:2,readOnly:false},
      rotate: {sql: 'SELECT hon.rotate_shopify_credential($1,$2::jsonb) data',arity:2,readOnly:false},
      page: {sql: 'SELECT hon.record_shopify_sync_page($1,$2::jsonb) data',arity:2,readOnly:false},
      finishSync: {sql: 'SELECT hon.finish_shopify_sync($1,$2::jsonb) data',arity:2,readOnly:false},
      disconnect: {sql: 'SELECT hon.disconnect_shopify($1,$2::jsonb) data',arity:2,readOnly:false},
      // 0496 product changes with owner approval (SH4a).
      changes: {sql: 'SELECT hon.read_shopify_product_changes($1,$2::uuid) data',arity:2,readOnly:true},
      propose: {sql: 'SELECT hon.propose_shopify_product_change($1,$2::jsonb) data',arity:2,readOnly:false},
      cancelChange: {sql: 'SELECT hon.cancel_shopify_product_change($1,$2::jsonb) data',arity:2,readOnly:false},
      approveChange: {sql: 'SELECT hon.approve_shopify_product_change($1,$2::jsonb) data',arity:2,readOnly:false},
      rotateChange: {sql: 'SELECT hon.rotate_shopify_change_credential($1,$2::jsonb) data',arity:2,readOnly:false},
      recordChange: {sql: 'SELECT hon.record_shopify_product_change_result($1,$2::jsonb) data',arity:2,readOnly:false},
      // 0597 SH-F1 Shopify Payments snapshot.
      finance: {sql: 'SELECT hon.read_shopify_finance($1,$2::uuid) data',arity:2,readOnly:true},
      recordFinance: {sql: 'SELECT hon.record_shopify_finance($1,$2::jsonb) data',arity:2,readOnly:false},
      // 0609 TB2 storefront blocks (HON writes only its own app-data metafield; no theme access).
      storefront: {sql: 'SELECT hon.read_shopify_storefront($1,$2::uuid) data',arity:2,readOnly:true},
      saveStorefront: {sql: 'SELECT hon.save_shopify_storefront($1,$2::jsonb) data',arity:2,readOnly:false},
      beginStorefront: {sql: 'SELECT hon.begin_shopify_storefront_publish($1,$2::jsonb) data',arity:2,readOnly:false},
      rotateStorefront: {sql: 'SELECT hon.rotate_shopify_storefront_credential($1,$2::jsonb) data',arity:2,readOnly:false},
      finishStorefront: {sql: 'SELECT hon.finish_shopify_storefront_publish($1,$2::jsonb) data',arity:2,readOnly:false},
    } as const;
    const call=calls[operation];
    if(!call||params.length!==call.arity) throw new Error('SHOPIFY_UNAVAILABLE');
    return this.callFixedSubjectFunction(call,params,'SHOPIFY_UNAVAILABLE');
  }

  /**
   * CL5 (0694) HQ calling: one fixed, subject-only SECURITY DEFINER call per operation, no tenant settings (the HQ actor
   * check refuses any). Reads that write nothing run READ ONLY; opening a voicemail and the phone token are audited.
   */
  async callHqCalls(operation: HqCallsOperation, params: readonly (string | null)[]): Promise<unknown> {
    const call = HQ_CALLS_CALLS[operation];
    if (!call || params.length !== call.arity) throw new Error('CALLING_UNAVAILABLE');
    return this.callFixedSubjectFunction(call, params, 'CALLING_UNAVAILABLE');
  }

  private async callFixedSubjectFunction(call: { sql: string; readOnly: boolean }, params: readonly (string | null)[], unavailable: string): Promise<unknown> {
    return this.shortTransaction(call.readOnly ? READ_SNAPSHOT : 'BEGIN', SPACED_LONG_LIMITS, (client) => client.query<{ data: unknown }>(call.sql, [...params]),
      { afterCommit: (result) => firstData(result, unavailable) });
  }

  async onModuleDestroy(): Promise<void> {
    await this.pool?.end();
  }
}
