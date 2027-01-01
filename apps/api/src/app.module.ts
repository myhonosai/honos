import { SchoolOwnerInvitationController, SchoolAccountHumanGuard } from './accounts/school-owner-invitation.controller.js';
import { SchoolOwnerInvitationService } from './accounts/school-owner-invitation.service.js';
import { SchoolOwnershipController } from './accounts/school-ownership.controller.js';
import { SchoolOwnershipService } from './accounts/school-ownership.service.js';
import { SchoolStaffInvitationController, SchoolStaffAccountHumanGuard } from './accounts/school-staff-invitation.controller.js';
import { SchoolStaffInvitationService } from './accounts/school-staff-invitation.service.js';
import { HonOsSignupController, HonOsSignupHumanGuard } from './accounts/hon-os-signup.controller.js';
import { HonOsSignupService } from './accounts/hon-os-signup.service.js';
import { HonOsTrialController, HonOsTrialHumanGuard } from './accounts/hon-os-trial.controller.js';
import { HonOsTrialService } from './accounts/hon-os-trial.service.js';
import { HonOsAdmissionHqController, HonOsAdmissionHumanGuard, HonOsProgramsHqController, HonOsProgramsHumanGuard } from './hon-os-admission/hon-os-admission.controller.js';
import { HonOsAdmissionService } from './hon-os-admission/hon-os-admission.service.js';
import { SchoolFamilyAccessInvitationController, SchoolFamilyAccountHumanGuard } from './accounts/school-family-access-invitation.controller.js';
import { SchoolFamilyAccessInvitationService } from './accounts/school-family-access-invitation.service.js';
import { SaasSubscriptionGenerationService } from './saas-pricing/saas-subscription-generation.service.js';
import { SaasSubscriptionGenerationHqController, SaasSubscriptionGenerationSchoolController } from './saas-pricing/saas-subscription-generation.controller.js';
import { SaasScheduleBillingService } from './saas-pricing/saas-schedule-billing.service.js';
import { SaasLivePaymentsHqController, SaasScheduleBindingHqController, SaasScheduleBindingSchoolController } from './saas-pricing/saas-schedule-billing.controller.js';
import { SaasPaidReviewHqController } from './saas-paid-review/saas-paid-review.controller.js';
import { SaasPaidReviewService } from './saas-paid-review/saas-paid-review.service.js';
import { SaasFounderAvailabilitySchoolController, SaasFounderPoolHqController } from './saas-founder/saas-founder.controller.js';
import { SaasFounderService } from './saas-founder/saas-founder.service.js';
import { SaasPriceAcceptanceService } from './saas-pricing/saas-price-acceptance.service.js';
import { SaasPriceScheduleHqController, SaasPriceAcceptanceSchoolController } from './saas-pricing/saas-price-acceptance.controller.js';
import { SaasTrialsService } from './saas-trials/saas-trials.service.js';
import { SaasTrialsHqController } from './saas-trials/saas-trials.controller.js';
import { CrmAdultMembershipDraftController } from './billing/crm-adult-membership-draft.controller.js';
import { CrmAdultMembershipDraftService } from './billing/crm-adult-membership-draft.service.js';
import { CrmAdultMembershipDraftFromPlanController, MembershipPlanController } from './billing/membership-plan.controller.js';
import { MembershipPlanService } from './billing/membership-plan.service.js';
import { GuardianChildEnrollmentController, GuardianChildMembershipDraftController } from './crm/guardian-child-enrollment.controller.js';
import { GuardianChildEnrollmentService } from './crm/guardian-child-enrollment.service.js';
import { CrmGuardianChildAdditionHumanUiGuard, CrmGuardianChildEnrollmentReadHumanUiGuard, CrmGuardianChildMembershipDraftFromPlanHumanUiGuard, CrmGuardianChildPayerDesignationHumanUiGuard } from './crm/guardian-child-enrollment.dto.js';
import { CrmAdultMembershipDraftFromPlanHumanUiGuard, CrmAdultMembershipPlanOptionsHumanUiGuard, MembershipPlanCatalogHumanUiGuard, MembershipPlanCreateHumanUiGuard, MembershipPlanReviseHumanUiGuard, MembershipPlanSetupsHumanUiGuard, MembershipPlanCreateWithOptionsHumanUiGuard, MembershipPlanReviseWithOptionsHumanUiGuard } from './billing/membership-plan.dto.js';
import { CrmAdultMembershipConfirmationHumanUiGuard, CrmAdultMembershipDraftHumanUiGuard, CrmAdultMembershipPreparationHumanUiGuard, CrmAdultMembershipNoStoreGuard } from './billing/crm-adult-membership-draft.dto.js';
import { OwnerLaunchHumanUiGuard, OwnerLaunchGuardianChildHumanUiGuard, OwnerLaunchFirstClassBookingHumanUiGuard, OwnerLaunchMembershipDraftHumanUiGuard } from './owner-launch/owner-launch-human-ui.guard.js';
import { OwnerLaunchController } from './owner-launch/owner-launch.controller.js';
import { OwnerLaunchService } from './owner-launch/owner-launch.service.js';
import { CurriculumLibraryService } from './curriculum/library.service.js';
import { ParentAppCurriculumService } from './curriculum/parent-app-curriculum.service.js';
import { StaffParentAppCurriculumController, ParentCurriculumAppController, ParentAppCurriculumHumanUiGuard } from './curriculum/parent-app-curriculum.controller.js';
import { RankSetupService } from './curriculum/rank-setup.service.js';
import { StaffRankSetupController, RankSetupHumanUiGuard } from './curriculum/rank-setup.controller.js';
import { RankChartDraftService } from './curriculum/rank-chart-draft.service.js';
import { StaffRankChartDraftController, RankChartDraftHumanUiGuard } from './curriculum/rank-chart-draft.controller.js';
import { StaffCurriculumLibraryController, ParentCurriculumLibraryController, CurriculumLibraryHumanUiGuard, ParentCurriculumLibraryReadGuard } from './curriculum/library.controller.js';
import { ParentClassPassViewController, ParentClassPassReadGuard } from './families/parent-classpass-view.controller.js';
import { ParentClassPassViewService } from './families/parent-classpass-view.service.js';
import { ClassPassModule } from './classpass/classpass.module.js';
import { PromotionReadinessController } from './testing/promotion-readiness.controller.js';
import { PromotionReadinessService } from './testing/promotion-readiness.service.js';
import { MarketingAssistantController, MarketingAssistantHumanUiGuard } from './marketing/marketing-assistant.controller.js';
import { MarketingAssistantService } from './marketing/marketing-assistant.service.js';
import { MARKETING_PROVIDER_RUNTIME, OpenRouterRuntime } from './ai/provider-runtime.js';
import { ChadFollowUpAssistantController, ChadFollowUpAssistantHumanUiGuard } from './chad-follow-up-assistant/chad-follow-up-assistant.controller.js';
import { ChadFollowUpAssistantService } from './chad-follow-up-assistant/chad-follow-up-assistant.service.js';
import { CHAD_PROVIDER_RUNTIME, OpenRouterChadRuntime } from './ai/chad-provider-runtime.js';
import { HON_REPLY_PROVIDER_RUNTIME, OpenRouterHonReplyRuntime } from './ai/hon-reply-provider-runtime.js';
import { HonReplyService } from './hon-conversation/hon-reply.service.js';
import { EianController, EianAskGuard, EianReadGuard, EianSpeakGuard } from './eian/eian.controller.js';
import { EianSpeechService, EIAN_SPEECH_COST_DELAYS, DEFAULT_COST_DELAYS_MS } from './eian/eian-speech.service.js';
import { EIAN_SPEECH_RUNTIME, OpenRouterEianSpeechRuntime } from './eian/eian-speech-runtime.js';
import { AgentSpeechController, AgentSpeechReadHumanUiGuard, AgentSpeechSpeakHumanUiGuard } from './agent-speech/agent-speech.controller.js';
import { AgentSpeechService, AGENT_SPEECH_COST_DELAYS, DEFAULT_AGENT_SPEECH_COST_DELAYS_MS } from './agent-speech/agent-speech.service.js';
import { AGENT_SPEECH_RUNTIME, OpenRouterAgentSpeechRuntime } from './agent-speech/agent-speech-runtime.js';
import { AgentLiveController, AgentLiveEndHumanUiGuard, AgentLiveReadHumanUiGuard, AgentLiveRenewHumanUiGuard, AgentLiveStartHumanUiGuard } from './agent-live/agent-live.controller.js';
import { AgentLiveService } from './agent-live/agent-live.service.js';
import { AGENT_LIVE_RUNTIME, GeminiLiveTokenRuntime } from './agent-live/agent-live-runtime.js';
import { EianService } from './eian/eian.service.js';
import { ParentInvoicePayCancelGuard, ParentInvoicePayConfirmGuard, ParentInvoicePayController, ParentInvoicePayStartGuard } from './parent-pay/parent-invoice-pay.controller.js';
import { ParentInvoicePayService } from './parent-pay/parent-invoice-pay.service.js';
import { EIAN_PROVIDER_RUNTIME, OpenRouterEianRuntime } from './eian/eian-provider-runtime.js';
import { CREATIVE_PROVIDER_RUNTIME } from './creative-studio/creative-provider-runtime.js';
import { creativeProviderRuntimeForStore } from './creative-studio/providers/creative-provider-router.js';
import { CREATIVE_MEDIA_INGEST, CREATIVE_MEDIA_STORE, CreativeMediaIngest, SupabaseCreativeMediaStore, type CreativeMediaStore } from './creative-studio/media/creative-media-store.js';
import { CreativeMediaController, CreativeMediaService } from './creative-studio/media/creative-media.controller.js';
import { CreativeStudioService } from './creative-studio/creative-studio.service.js';
import { CreativeStudioController } from './creative-studio/creative-studio.controller.js';
import { CreativeStudioAvatarPhotosController, CreativeStudioAvatarsController, CreativeStudioAvatarVideosController } from './creative-studio/creative-studio-avatars.controller.js';
import { CreativeLimitsHqController, CreativeLimitsService } from './creative-studio/creative-limits.controller.js';
import { CREATIVE_JOB_WORKER_STORE, CreativeJobScheduler, CreativeJobWorker, CreativeJobWorkerDatabase, HQ_CREATIVE_JOB_WORKER_STORE, HqCreativeJobWorkerDatabase } from './creative-studio/creative-job-worker.js';
import { TeachingAssistantController, TeachingAssistantHumanUiGuard } from './teaching-assistant/teaching-assistant.controller.js';
import { TeachingAssistantService } from './teaching-assistant/teaching-assistant.service.js';
import { CLAIRE_PROVIDER_RUNTIME, OpenRouterClaireRuntime } from './ai/claire-provider-runtime.js';
import { AiTeamReadinessController, AiTeamReadinessService } from './ai-team/ai-team-readiness.controller.js';
import { HonConversationController, HonConversationHumanUiGuard, HonConversationService } from './hon-conversation/hon-conversation.controller.js';
import { StaffAlertsController, StaffAlertsHumanUiGuard, StaffAlertsService } from './staff-alerts/staff-alerts.controller.js';
import { MarketplaceController } from './marketplace/marketplace.controller.js';
import { MarketplaceService } from './marketplace/marketplace.service.js';
import { MarketplaceHumanUiGuard } from './marketplace/marketplace.dto.js';
import { VoiceController, VoiceHumanUiGuard } from './voice/voice.controller.js';
import { VoiceService } from './voice/voice.service.js';
import { StaffPublicFormController, PublishedFormController, PublicFormHumanUiGuard } from './marketing/public-form.controller.js';
import { PublicFormService } from './marketing/public-form.service.js';
import { CampaignController } from './marketing/campaign.controller.js';
import { CampaignService } from './marketing/campaign.service.js';
import { CampaignHumanUiGuard } from './marketing/campaign-human-ui.guard.js';
import { RevenuePlanningController } from './planning/revenue-planning.controller.js';
import { RevenuePlanningService } from './planning/revenue-planning.service.js';
import { RevenuePlanningHumanUiGuard } from './planning/revenue-planning-human-ui.guard.js';
import { TestingHumanUiGuard } from './testing/testing-human-ui.guard.js';
import { DocumentController } from './documents/document.controller.js';
import { ParentDocumentController } from './documents/parent-document.controller.js';
import { DocumentService } from './documents/document.service.js';
import { CurriculumProgressController } from './curriculum/curriculum-progress.controller.js';
import { CurriculumProgressService } from './curriculum/curriculum-progress.service.js';
import { CurriculumHumanUiGuard } from './curriculum/curriculum-human-ui.guard.js';
import { DocumentHumanUiGuard } from './documents/document-human-ui.guard.js';
import { Module } from '@nestjs/common';
import { LeadImportController } from './migration/lead-import.controller.js';
import { LeadImportService } from './migration/lead-import.service.js';
import { LeadImportHumanUiGuard } from './migration/lead-import-human-ui.guard.js';
import { FoundationController } from './foundation/foundation.controller.js';
import { HonIdentityGuard } from './foundation/hon-identity.guard.js';
import { HonIdentityService } from './foundation/hon-identity.service.js';
import { RuntimeDatabaseService } from './foundation/runtime-database.service.js';
import { SessionContextController } from './foundation/session-context.controller.js';
import { HealthController } from './health/health.controller.js';
import { ReadinessController } from './health/readiness.controller.js';
import { LeadController } from './crm/lead.controller.js';
import { LeadService } from './crm/lead.service.js';
import { LeadCreateHumanUiGuard } from './crm/lead-create-human-ui.guard.js';
import { StarterPipelineHumanUiGuard, TemplatePipelineHumanUiGuard } from './crm/starter-pipeline-human-ui.guard.js';
import { LeadCloseController } from './crm/lead-close.controller.js';
import { LeadCloseService } from './crm/lead-close.service.js';
import { LeadCloseHumanUiGuard } from './crm/lead-close.dto.js';
import { LeadRegistrationController } from './crm/lead-registration.controller.js';
import { LeadRegistrationService } from './crm/lead-registration.service.js';
import { LeadRegistrationHumanUiGuard } from './crm/lead-registration.dto.js';
import { LeadRegistrationRecoveryController } from './crm/lead-registration-recovery.controller.js';
import { LeadRegistrationRecoveryService } from './crm/lead-registration-recovery.service.js';
import { LeadRegistrationRecoveryHumanUiGuard } from './crm/lead-registration-recovery.dto.js';
import { TrialAppointmentController } from './crm/trial-appointment.controller.js';
import { TrialAppointmentService } from './crm/trial-appointment.service.js';
import { TrialAppointmentOutcomeController } from './crm/trial-appointment-outcome.controller.js';
import { TrialAppointmentReadController } from './crm/trial-appointment-read.controller.js';
import { TrialAppointmentOutcomeService } from './crm/trial-appointment-outcome.service.js';
import { TrialAppointmentPersonController, TrialAppointmentRescheduleController } from './crm/trial-appointment-card.controller.js';
import { TrialAppointmentRescheduleService } from './crm/trial-appointment-reschedule.service.js';
import { ActionEngineService } from './action/action-engine.service.js';
import { InterfaceThemeController } from './preferences/interface-theme.controller.js';
import { InterfaceThemeService } from './preferences/interface-theme.service.js';
import { AgentVoiceController } from './preferences/agent-voice.controller.js';
import { AgentVoiceService } from './preferences/agent-voice.service.js';
import { MembershipController } from './billing/membership.controller.js';
import { MembershipService } from './billing/membership.service.js';
import { CrmLeadMembershipsController } from './billing/crm-lead-memberships.controller.js';
import { CrmLeadMembershipsService } from './billing/crm-lead-memberships.service.js';
import { MembershipDateRevisionController } from './billing/membership-date-revision.controller.js';
import { MembershipDateRevisionService } from './billing/membership-date-revision.service.js';
import { MembershipPauseController } from './billing/membership-pause.controller.js';
import { MembershipPauseService } from './billing/membership-pause.service.js';
import { StudentImportController } from './migration/student-import.controller.js';
import { StudentImportService } from './migration/student-import.service.js';
import { PaperImportController } from './paper-import/paper-import.controller.js';
import { PaperImportService } from './paper-import/paper-import.service.js';
import { PAPER_READER_RUNTIME, SyntheticPaperReader } from './paper-import/paper-reader.js';
import { BillingImportController } from './migration/billing-import.controller.js';
import { BillingImportService } from './migration/billing-import.service.js';
import { HistoryImportController } from './migration/history-import.controller.js';
import { HistoryImportService } from './migration/history-import.service.js';
import { PublishedSchoolWebsiteController, SchoolWebsiteController } from './website/school-website.controller.js';
import { PublicChatWidgetController, PublicSiteChatController, PublicSiteChatService } from './website/public-site-chat.js';
import { ChatWidgetHumanUiGuard, ChatWidgetSettingsController, ChatWidgetSettingsService } from './website/chat-widget-settings.controller.js';
import { SchoolWebsiteService } from './website/school-website.service.js';
import { SchoolWebsiteAiController } from './website/website-ai.controller.js';
import { WebsiteAiService } from './website/website-ai.service.js';
import { WEBSITE_PROVIDER_RUNTIME, OpenRouterWebsiteRuntime } from './ai/website-provider-runtime.js';
import { MerchAiController } from './commerce/shopify/merch-ai.controller.js';
import { MerchAiService } from './commerce/shopify/merch-ai.service.js';
import { COMMERCE_REVIEW_PROVIDER_RUNTIME, COMMERCE_REVIEW_TEXT_PROFILE, MERCH_PROVIDER_RUNTIME, OpenRouterMerchRuntime, RANK_CHART_PROVIDER_RUNTIME, RANK_CHART_TEXT_PROFILE, DESIGN_DRAFT_PROVIDER_RUNTIME, DESIGN_DRAFT_TEXT_PROFILE, EMAIL_DRAFT_PROVIDER_RUNTIME, EMAIL_DRAFT_TEXT_PROFILE, AI_AD_PROVIDER_RUNTIME, AI_AD_TEXT_PROFILE, REVIEW_REPLY_PROVIDER_RUNTIME, REVIEW_REPLY_TEXT_PROFILE } from './commerce/shopify/merch-provider-runtime.js';
import { CommerceReviewController } from './commerce/shopify/commerce-review.controller.js';
import { CommerceReviewService } from './commerce/shopify/commerce-review.service.js';
import { AlexPlanController } from './alex-delegation/alex-plan.controller.js';
import { AlexPlanService } from './alex-delegation/alex-plan.service.js';
import { ALEX_PLAN_PROVIDER_RUNTIME, ALEX_PLAN_TEXT_PROFILE } from './alex-delegation/alex-plan-provider.js';
import { JordanFollowUpController } from './jordan-follow-through/jordan-follow-up.controller.js';
import { JordanFollowUpService } from './jordan-follow-through/jordan-follow-up.service.js';
import { JORDAN_FOLLOW_UP_PROVIDER_RUNTIME, JORDAN_FOLLOW_UP_TEXT_PROFILE } from './jordan-follow-through/jordan-follow-up-provider.js';
import { MarcusReviewController } from './marcus-review/marcus-review.controller.js';
import { MarcusReviewService } from './marcus-review/marcus-review.service.js';
import { MARCUS_REVIEW_PROVIDER_RUNTIME, MARCUS_REVIEW_TEXT_PROFILE } from './marcus-review/marcus-review-provider.js';
import { ClaireKpiController } from './claire-kpi/claire-kpi.controller.js';
import { ClaireKpiService } from './claire-kpi/claire-kpi.service.js';
import { CLAIRE_KPI_PROVIDER_RUNTIME, CLAIRE_KPI_TEXT_PROFILE } from './claire-kpi/claire-kpi-provider.js';
import { MayaRenewalController } from './maya-renewal/maya-renewal.controller.js';
import { MayaRenewalService } from './maya-renewal/maya-renewal.service.js';
import { MAYA_RENEWAL_PROVIDER_RUNTIME, MAYA_RENEWAL_TEXT_PROFILE } from './maya-renewal/maya-renewal-provider.js';
import { ChadLeadPlanController } from './chad-lead-plan/chad-lead-plan.controller.js';
import { ChadLeadPlanService } from './chad-lead-plan/chad-lead-plan.service.js';
import { CHAD_LEAD_PLAN_PROVIDER_RUNTIME, CHAD_LEAD_PLAN_TEXT_PROFILE } from './chad-lead-plan/chad-lead-plan-provider.js';
import { MayaCheckInController } from './maya-check-in/maya-check-in.controller.js';
import { AiAutoSendController } from './ai-auto-send/ai-auto-send.controller.js';
import { AiAutoSendService } from './ai-auto-send/ai-auto-send.service.js';
import { AiAdsController } from './ai-ads/ai-ads.controller.js';
import { AiAdsService } from './ai-ads/ai-ads.service.js';
import { MayaCheckInService } from './maya-check-in/maya-check-in.service.js';
import { MAYA_CHECK_IN_PROVIDER_RUNTIME, MAYA_CHECK_IN_TEXT_PROFILE } from './maya-check-in/maya-check-in-provider.js';
import { PAPER_VISION_RUNTIME, OpenRouterPaperVisionRuntime } from './ai/paper-vision-runtime.js';
import { CONVERSATION_TEST_PROVIDER_RUNTIME, OpenRouterConversationTestRuntime } from './ai/conversation-test-provider-runtime.js';
import { ConversationAiTestService } from './conversations/conversation-ai-test.service.js';
import { SchoolOnboardingController } from './onboarding/school-onboarding.controller.js';
import { SchoolOnboardingService } from './onboarding/school-onboarding.service.js';
import { SchoolSupportController } from './support/school-support.controller.js';
import { AutomationWorkflowController, ContactTagController } from './automations/automation.controller.js';
import { AutomationService } from './automations/automation.service.js';
import { AutomationEngineScheduler, AutomationWorkerDatabase } from './automations/automation-engine.js';
import { AutomationActivateHumanUiGuard, AutomationPauseHumanUiGuard, AutomationArchiveHumanUiGuard, AutomationCreateHumanUiGuard, AutomationReadHumanUiGuard, AutomationRestoreHumanUiGuard, AutomationSaveHumanUiGuard, ContactTagAddHumanUiGuard, ContactTagLookupHumanUiGuard, ContactTagRemoveHumanUiGuard } from './automations/automation.guard.js';
import { SchoolSupportService } from './support/school-support.service.js';
import { CustomToolController } from './custom-tools/custom-tool.controller.js';
import { CustomToolService } from './custom-tools/custom-tool.service.js';
import { SchoolSocialController } from './marketing/social/school-social.controller.js';
import { SchoolSocialService } from './marketing/social/school-social.service.js';
import { SchoolSocialPostsController } from './marketing/social/school-social-posts.controller.js';
import { SchoolSocialPostsService } from './marketing/social/school-social-posts.service.js';
import { SchoolSocialInboxController } from './marketing/social/school-social-inbox.controller.js';
import { SchoolSocialInboxService } from './marketing/social/school-social-inbox.service.js';
import { SchoolReviewsController } from './marketing/social/school-reviews.controller.js';
import { SchoolReviewsService } from './marketing/social/school-reviews.service.js';
import { SchoolReviewRequestsController } from './marketing/social/school-review-requests.controller.js';
import { SchoolReviewRequestsService } from './marketing/social/school-review-requests.service.js';
import { SchoolGoogleLeadsController } from './marketing/social/school-google-leads.controller.js';
import { SchoolGoogleLeadsService } from './marketing/social/school-google-leads.service.js';
import { SchoolSocialAdsController } from './marketing/social/school-social-ads.controller.js';
import { SchoolSocialAdsService } from './marketing/social/school-social-ads.service.js';
import { SocialPostDispatcher } from './marketing/social/social-post-dispatcher.js';
import { HQ_ZERNIO_ADAPTER, hqZernioAdapterFactory, ZERNIO_SOCIAL_ADAPTER, zernioSocialAdapterFactory } from './marketing/social/zernio-social-adapter.js';
import { HqAdConnectionsController } from './hq-ad-connections/hq-ad-connections.controller.js';
import { HqAdConnectionsService } from './hq-ad-connections/hq-ad-connections.service.js';
import { SchoolMembershipListController, SchoolMembershipListHumanUiGuard } from './billing/school-membership-list.controller.js';
import { SchoolMembershipListService } from './billing/school-membership-list.service.js';
import { CrmSchoolClockController, CrmSchoolClockHumanUiGuard, CrmSessionSchoolClockController } from './crm/crm-school-clock.controller.js';
import { CrmSchoolClockService } from './crm/crm-school-clock.service.js';
import { MembershipStatusReportController } from './reports/membership-status-report.controller.js';
import { AttendanceReportController, CampaignRevenueReportController, LeadFunnelReportController, SchoolReportsController, SchoolReportsDashboardController } from './reports/school-reports.controller.js';
import { SchoolContactsController } from './people/school-contacts.controller.js';
import { SchoolContactsService } from './people/school-contacts.service.js';
import { SchoolCheckoutContactLinkGuard, SchoolMergeValuesController, SchoolMergeValuesService } from './people/school-merge-values.controller.js';
import { SchoolContactAdminController } from './people/school-contact-admin.controller.js';
import { SchoolContactAdminService } from './people/school-contact-admin.service.js';
import { SchoolContactFieldsController } from './people/school-contact-fields.controller.js';
import { SchoolContactDuplicatesController } from './people/school-contact-duplicates.controller.js';
import { SchoolContactFieldsService } from './people/school-contact-fields.service.js';
import { PersonMembershipStartController } from './billing/person-membership-start.controller.js';
import { PersonMembershipStartService } from './billing/person-membership-start.service.js';
import { SchoolReportsService } from './reports/school-reports.service.js';
import { MonthlyGoalPlanController } from './planning/monthly-goal-plan.controller.js';
import { MonthlyGoalPlanService } from './planning/monthly-goal-plan.service.js';
import { SchoolMonthlyGoalsController, SchoolMonthlyGoalsReadHumanUiGuard, SchoolMonthlyGoalsSaveHumanUiGuard } from './planning/school-monthly-goals.controller.js';
import { SchoolMonthlyGoalsService } from './planning/school-monthly-goals.service.js';
import { AssistantOwnerController, AssistantConnectionsReadHumanUiGuard, AssistantSecretLinkHumanUiGuard, AssistantManageHumanUiGuard, AssistantConsentReadHumanUiGuard, AssistantConsentApproveHumanUiGuard } from './assistants/assistant-owner.controller.js';
import { AssistantOwnerService } from './assistants/assistant-owner.service.js';
import { InvoiceDeliveryRecordHumanUiGuard, MembershipActivationHumanUiGuard, SimpleInvoiceCreateHumanUiGuard, TuitionPaymentRecordHumanUiGuard, TuitionPaymentVoidHumanUiGuard, TuitionReadHumanUiGuard } from './billing/membership-activation-human-ui.guard.js';
import { TuitionPaymentController } from './billing/tuition-payment.controller.js';
import { SimpleInvoiceController } from './billing/simple-invoice.controller.js';
import { SimpleInvoiceService } from './billing/simple-invoice.service.js';
import { TuitionPaymentService } from './billing/tuition-payment.service.js';
import { SchoolPaymentController } from './school-payments/school-payment.controller.js';
import { SchoolPaymentService } from './school-payments/school-payment.service.js';
import { SCHOOL_PAYMENT_ADAPTERS, schoolPaymentAdaptersFromEnvironment } from './school-payments/school-payment-adapter.js';
import { SCHOOL_PAYMENT_VAULT, schoolPaymentVaultForProcess } from './school-payments/school-payment-vault.js';
import {
  SchoolPayDefaultHumanUiGuard, SchoolPayDisconnectHumanUiGuard, SchoolPayFinishHumanUiGuard, SchoolPayOnboardingLinkHumanUiGuard,
  SchoolPayReadHumanUiGuard, SchoolPayRefreshHumanUiGuard, SchoolPayStartHumanUiGuard,
  SchoolPayExpiringReadHumanUiGuard, SchoolPayMethodDefaultHumanUiGuard, SchoolPayMethodFinishHumanUiGuard, SchoolPayMethodSquareCardHumanUiGuard, SchoolPayMethodRemoveHumanUiGuard,
  SchoolPayMethodSetupHumanUiGuard, SchoolPayMethodsReadHumanUiGuard, SchoolPayCardLinkSendHumanUiGuard, SchoolPayCardLinksReadHumanUiGuard,
  SchoolPayAutopayCancelHumanUiGuard, SchoolPayAutopayCycleHumanUiGuard, SchoolPayAutopayEnrollHumanUiGuard, SchoolPayAutopayMethodHumanUiGuard,
  SchoolPayAutopayReadHumanUiGuard, SchoolPayAutopayStateHumanUiGuard, SchoolPayDiscountReadHumanUiGuard, SchoolPayDiscountSetHumanUiGuard,
} from './school-payments/school-payment-human-ui.guard.js';
import { SchoolPayMethodController } from './school-payments/school-pay-method.controller.js';
import { SchoolPayMethodService } from './school-payments/school-pay-method.service.js';
import { PublicSchoolPayCardLinkController, SchoolPayCardLinkController } from './school-payments/school-pay-card-link.controller.js';
import { SchoolPayCardLinkService } from './school-payments/school-pay-card-link.service.js';
import { SchoolPayAutopayController } from './school-payments/school-pay-autopay.controller.js';
import { SchoolPayAutopayService } from './school-payments/school-pay-autopay.service.js';
import { SchoolPayChargeController } from './school-payments/school-pay-charge.controller.js';
import { SchoolPayChargeService } from './school-payments/school-pay-charge.service.js';
import { SchoolPayWebhookController } from './school-payments/school-pay-webhook.controller.js';
import { SchoolPayWebhookService } from './school-payments/school-pay-webhook.service.js';
import { SchoolPayAutopayRunner, SchoolPayAutopayRunnerScheduler } from './school-payments/school-pay-autopay-runner.js';
import { SCHOOL_PAY_STRIPE_WEBHOOK_SECRET, schoolPayStripeWebhookSecretFromEnvironment } from './school-payments/school-pay-webhook.js';
import { SchoolPayOnceService } from './school-payments/school-pay-once.service.js';
import { SchoolCheckoutController } from './school-checkout/school-checkout.controller.js';
import { PublicSchoolCheckoutController, PublicSchoolCheckoutService } from './school-checkout/public-school-checkout.js';
import { SchoolCheckoutService } from './school-checkout/school-checkout.service.js';
import { ShopifyController, ShopifyHumanGuard } from './commerce/shopify/shopify.controller.js';
import { ShopifyService } from './commerce/shopify/shopify.service.js';
import { SHOPIFY_APP, shopifyAppFromEnvironment } from './commerce/shopify/shopify-adapter.js';
import { ShopifyWebhookController } from './commerce/shopify/shopify-webhook.controller.js';
import { SHOPIFY_WORKER_STORE, ShopifyBackgroundScheduler, ShopifyBackgroundSync, ShopifyWorkerDatabase } from './commerce/shopify/shopify-worker.js';
import { SchoolCheckoutLinksHumanUiGuard, SchoolCheckoutOrdersReadHumanUiGuard, SchoolCheckoutReadHumanUiGuard, SchoolCheckoutSaveHumanUiGuard, SchoolCheckoutSettingsSaveHumanUiGuard } from './school-checkout/school-checkout-human-ui.guard.js';
import { MayaAtRiskController, MayaAtRiskReadHumanUiGuard } from './maya/maya-at-risk.controller.js';
import { MayaAtRiskService } from './maya/maya-at-risk.service.js';
import { FindMoneyController, FindMoneyReadHumanUiGuard } from './find-money/find-money.controller.js';
import { FindMoneyService } from './find-money/find-money.service.js';
import { SchoolBrandingController } from './school-branding/school-branding.controller.js';
import { SchoolBrandingService } from './school-branding/school-branding.service.js';
import { SchoolBrandingReadHumanUiGuard, SchoolBrandingSaveHumanUiGuard } from './school-branding/school-branding-human-ui.guard.js';
import { SchoolLocationController } from './school-location/school-location.controller.js';
import { CrmPipelineBoardController } from './crm-pipeline-board/crm-pipeline-board.controller.js';
import { CrmPipelineBoardService } from './crm-pipeline-board/crm-pipeline-board.service.js';
import { CrmLeadStageMoveHumanUiGuard, CrmPipelineBoardReadHumanUiGuard, CrmPipelineStagesSaveHumanUiGuard } from './crm-pipeline-board/crm-pipeline-board-human-ui.guard.js';
import { SchoolLocationService } from './school-location/school-location.service.js';
import { SchoolLocationReadHumanUiGuard, SchoolLocationSaveHumanUiGuard } from './school-location/school-location-human-ui.guard.js';
import { SchoolDemoDataController } from './school-demo-data/school-demo-data.controller.js';
import { StaffShiftController } from './staff-shifts/staff-shifts.controller.js';
import { KaiJournalController } from './kai-journal/kai-journal.controller.js';
import { KaiJournalService } from './kai-journal/kai-journal.service.js';
import { KaiJournalReadHumanUiGuard, KaiJournalSaveHumanUiGuard } from './kai-journal/kai-journal-human-ui.guard.js';
import { StaffShiftService } from './staff-shifts/staff-shifts.service.js';
import { StaffShiftReadHumanUiGuard, StaffShiftSaveHumanUiGuard } from './staff-shifts/staff-shifts-human-ui.guard.js';
import { StaffTimeController } from './staff-time/staff-time.controller.js';
import { StaffTimeService } from './staff-time/staff-time.service.js';
import { StaffTimeEntrySaveHumanUiGuard, StaffTimePunchHumanUiGuard, StaffTimeReadHumanUiGuard, StaffTimesheetDecideHumanUiGuard } from './staff-time/staff-time-human-ui.guard.js';
import { SchoolBlastController } from './school-blasts/school-blast.controller.js';
import { SchoolBlastService } from './school-blasts/school-blast.service.js';
import { PublicSchoolMediaController, SchoolMediaController } from './school-media/school-media.controller.js';
import { SchoolMediaService } from './school-media/school-media.service.js';
import { SchoolVideoCopyScheduler, SchoolVideoCopyWorker } from './school-media/school-video-copy.js';
import { MediaStorage } from './school-media/media-storage.js';
import { SchoolMediaDeleteHumanUiGuard, SchoolMediaReadHumanUiGuard, SchoolMediaRenameHumanUiGuard, SchoolMediaUploadHumanUiGuard, SchoolMediaVideoBeginHumanUiGuard, SchoolMediaVideoFinishHumanUiGuard } from './school-media/school-media-human-ui.guard.js';
import { SchoolBlastCancelHumanUiGuard, SchoolBlastReadHumanUiGuard, SchoolBlastSaveHumanUiGuard, SchoolBlastSendHumanUiGuard } from './school-blasts/school-blast-human-ui.guard.js';
import { SchoolDemoDataService } from './school-demo-data/school-demo-data.service.js';
import { SchoolDemoDataLoadHumanUiGuard, SchoolDemoDataReadHumanUiGuard, SchoolDemoDataRemoveHumanUiGuard } from './school-demo-data/school-demo-data-human-ui.guard.js';
import { BillingAccountController } from './billing/billing-account.controller.js';
import { BillingAccountService } from './billing/billing-account.service.js';
import { BillingAccountHumanUiGuard } from './billing/billing-account-human-ui.guard.js';
import { InvoiceController } from './billing/invoice.controller.js';
import { InvoiceService } from './billing/invoice.service.js';
import { InvoiceHumanUiGuard } from './billing/invoice-human-ui.guard.js';
import { HqController } from './hq/hq.controller.js';
import { IdentityController } from './foundation/identity.controller.js';
import { MobileSessionController } from './foundation/mobile-session.controller.js';
import { PipelineController } from './crm/pipeline.controller.js';
import { PipelineService } from './crm/pipeline.service.js';
import { HqOnboardingController } from './hq/hq-onboarding.controller.js';
import { HqOnboardingService } from './hq/hq-onboarding.service.js';
import { PersonController } from './people/person.controller.js';
import { SchoolPersonRecordController, SchoolPersonRecordHumanGuard } from './people/school-person-record.controller.js';
import { SchoolPersonRecordService } from './people/school-person-record.service.js';
import { SchoolPersonPhotoController, SchoolPersonPhotoHumanGuard } from './people/school-person-photo.controller.js';
import { SchoolPersonPhotoService } from './people/school-person-photo.service.js';
import { SchoolPosController, SchoolPosHumanGuard } from './pos/school-pos.controller.js';
import { SchoolPosService } from './pos/school-pos.service.js';
import { AttendanceCardsController, AttendanceCardsHumanGuard, AttendanceScanController, AttendanceScanHumanGuard } from './schedule/attendance-cards.controller.js';
import { AttendanceCardsService } from './schedule/attendance-cards.service.js';
import { FaceCheckInController, FaceCheckInHumanGuard, FaceCheckInScanController, FaceCheckInScanHumanGuard, FamilyFaceCheckInController, FamilyFaceCheckInSignGuard, FamilyFaceCheckInWithdrawGuard } from './face-checkin/face-checkin.controller.js';
import { FaceCheckInService } from './face-checkin/face-checkin.service.js';
import { FamilyMembershipAgreementController, FamilyMembershipAgreementSignGuard, FamilyPersonPhotoGuard, MembershipAgreementController, MembershipAgreementHumanGuard, MembershipAgreementLinkController, MembershipAgreementLinkHumanGuard, PublicMembershipAgreementLinkController } from './membership-agreement/membership-agreement.controller.js';
import { MembershipAgreementService } from './membership-agreement/membership-agreement.service.js';
import { PersonService } from './people/person.service.js';
import { ActionReviewController, ActionApprovalWorkbenchController } from './action/action-review.controller.js';
import { FamilyController } from './families/family.controller.js';
import { FamilyService } from './families/family.service.js';
import { FamilyMemberChangeController, FamilyMemberChangeHumanUiGuard } from './families/family-member-change.controller.js';
import { FamilyMemberChangeService } from './families/family-member-change.service.js';
import { ParentStudentJourneyController } from './families/parent-student-journey.controller.js';
import { ParentJourneyViewController, ParentJourneyReadGuard } from './families/parent-journey-view.controller.js';
import { ParentJourneyViewService } from './families/parent-journey-view.service.js';
import { ParentBillingViewController, ParentBillingReadGuard } from './families/parent-billing-view.controller.js';
import { ParentBillingViewService } from './families/parent-billing-view.service.js';
import { ParentStudentJourneyService } from './families/parent-student-journey.service.js';
import { ParentFamilyScheduleController } from './families/parent-family-schedule.controller.js';
import { ParentFamilyScheduleService } from './families/parent-family-schedule.service.js';
import { ParentPlannedAbsenceController } from './families/parent-planned-absence.controller.js';
import { ParentPlannedAbsenceService } from './families/parent-planned-absence.service.js';
import { ParentPlannedAbsenceHistoryController, ParentPlannedAbsenceHistoryReadGuard } from './families/parent-planned-absence-history.controller.js';
import { ParentPlannedAbsenceHistoryService } from './families/parent-planned-absence-history.service.js';
import { ParentPlannedAbsenceRequestController, ParentPlannedAbsenceRequestGuard } from './families/parent-planned-absence-request.controller.js';
import { ParentPlannedAbsenceRequestService } from './families/parent-planned-absence-request.service.js';
import { ParentClassBookingBookGuard, ParentClassBookingCancelGuard, ParentClassBookingController, ParentClassBookingReadGuard } from './families/parent-class-booking.controller.js';
import { ParentClassBookingService } from './families/parent-class-booking.service.js';
import { ParentFamilyPickerController, ParentFamilyPickerReadGuard, ParentFamilyPickerSelectGuard } from './families/parent-family-picker.controller.js';
import { ParentFamilyPickerService } from './families/parent-family-picker.service.js';
import { ParentSchoolBookingBookGuard, ParentSchoolBookingCancelGuard, ParentSchoolBookingController, ParentSchoolBookingReadGuard } from './families/parent-school-bookings.controller.js';
import { ParentSchoolBookingService } from './families/parent-school-bookings.service.js';
import { FamilyMessagesInboxController, FamilyMessagesInboxReadGuard, FamilyMessagesMarkReadGuard, FamilyMessagesReplyGuard, ParentFamilyMessagesController, ParentFamilyMessagesReadGuard, ParentFamilyMessagesSendGuard } from './families/family-messages.controller.js';
import { FamilyMessagesService } from './families/family-messages.service.js';
import { ParentSchoolAnnouncementsController, ParentSchoolAnnouncementsReadGuard, SchoolAnnouncementsController, SchoolAnnouncementsPinGuard, SchoolAnnouncementsPublishGuard, SchoolAnnouncementsReadGuard, SchoolAnnouncementsWithdrawGuard } from './announcements/school-announcements.controller.js';
import { SchoolAnnouncementsService } from './announcements/school-announcements.service.js';
import { ParentAutoAlertsController, ParentAutoAlertsReadGuard, ParentAutoAlertsSetGuard } from './announcements/parent-auto-alerts.controller.js';
import { ParentAutoAlertsService } from './announcements/parent-auto-alerts.service.js';
import { ParentPushController, ParentPushRegisterGuard, ParentPushStatusGuard, ParentPushUnregisterGuard } from './parent-push/parent-push.controller.js';
import { ParentPushService } from './parent-push/parent-push.service.js';
import { EXPO_PUSH_TRANSPORT, ExpoPushClient } from './parent-push/expo-push-client.js';
import { PARENT_PUSH_WORKER_STORE, ParentPushScheduler, ParentPushWorker, ParentPushWorkerDatabase } from './parent-push/parent-push-worker.js';
import { MetaCapiController, MetaCapiReadGuard, MetaCapiSaveGuard } from './marketing/meta-capi/meta-capi.controller.js';
import { MetaCapiService } from './marketing/meta-capi/meta-capi.service.js';
import { META_CAPI_TRANSPORT, MetaCapiClient } from './marketing/meta-capi/meta-capi-transport.js';
import { META_CAPI_WORKER_STORE, MetaCapiScheduler, MetaCapiWorker, MetaCapiWorkerDatabase } from './marketing/meta-capi/meta-capi-worker.js';
import { ParentProShopController, ParentProShopReadGuard } from './pro-shop/parent-pro-shop.controller.js';
import { ParentProShopService } from './pro-shop/parent-pro-shop.service.js';
import { ParentAttendanceStreaksController, ParentAttendanceStreaksReadGuard } from './attendance-streaks/parent-attendance-streaks.controller.js';
import { ParentAttendanceStreaksService } from './attendance-streaks/parent-attendance-streaks.service.js';
import { JourneyRecommendationsController, JourneyRecommendationsReadGuard, JourneyRecommendationsSaveGuard, JourneyRecommendationsStatusGuard, ParentJourneyRecommendationsController, ParentJourneyRecommendationsReadGuard, ParentJourneyRecommendationsRespondGuard } from './journey-recommendations/journey-recommendations.controller.js';
import { JourneyRecommendationsService } from './journey-recommendations/journey-recommendations.service.js';
import { ParentReferralLinkGuard, ParentReferralsController, ParentReferralsReadGuard } from './referrals/parent-referrals.controller.js';
import { ParentReferralsService } from './referrals/parent-referrals.service.js';
import { PublicReferralController, PublicReferralService } from './referrals/public-referral.controller.js';
import { SchoolReferralProgramGuard, SchoolReferralRewardGuard, SchoolReferralsController, SchoolReferralsReadGuard } from './referrals/school-referrals.controller.js';
import { SchoolReferralsService } from './referrals/school-referrals.service.js';
import { ParentCheckoutCancelGuard, ParentCheckoutConfirmGuard, ParentCheckoutController, ParentCheckoutOrderGuard, ParentCheckoutStartGuard } from './family-checkout/parent-checkout.controller.js';
import { ParentCheckoutService } from './family-checkout/parent-checkout.service.js';
import { ChadReplyReadGuard, ChadReplySetGuard, ConversationCreateLeadGuard, ConversationLinkGuard, ConversationMarkReadGuard, ConversationReadGuard, ConversationReplyGuard, ConversationUpdateGuard, SchoolConversationsController } from './conversations/school-conversations.controller.js';
import { SchoolConversationsService } from './conversations/school-conversations.service.js';
import { SchoolCallDoNotCallGuard, SchoolCallReadGuard, SchoolCallRingGuard, SchoolCallSettingsGuard, SchoolCallStartGuard, SchoolCallTokenGuard, SchoolCallUpdateGuard, SchoolCallsController } from './calls/school-calls.controller.js';
import { SchoolCallsService, TWILIO_VOICE_KEY_VAULT } from './calls/school-calls.service.js';
import { SchoolCallRecordingRetentionWorker, SchoolVoiceAppWorker, SchoolVoiceScheduler } from './calls/school-voice-workers.js';
import { SCHOOL_VOICE_TWILIO_CLIENT, TwilioRestVoiceClient } from './calls/twilio-voice-rest.js';
import { SchoolCallWebhooksController } from './calls/school-call-webhooks.controller.js';
import { HqCallWebhooksController } from './calls/hq-call-webhooks.controller.js';
import { HqCallsController } from './calls/hq-calls.controller.js';
import { HqCallsService } from './calls/hq-calls.service.js';
import { twilioVoiceKeyVaultFromEnvironment } from './calls/twilio-voice.js';
import { ContactEmailResendGuard, ContactHistoryReadGuard, ContactMessagesController } from './conversations/contact-messages.controller.js';
import { ContactMessagesService } from './conversations/contact-messages.service.js';
import { SchoolMessageHistoryReadGuard, SchoolMessagesController, SchoolOptedOutReadGuard } from './communication/school-messages.controller.js';
import { SchoolMessagesService } from './communication/school-messages.service.js';
import { SchoolMessageTemplatesController, SchoolTemplateSaveGuard, SchoolTemplateStatusGuard, SchoolTemplatesReadGuard } from './communication/school-message-templates.controller.js';
import { SchoolMessageTemplatesService } from './communication/school-message-templates.service.js';
import { CreativeDesignPhotoGuard, CreativeDesignSaveGuard, CreativeDesignStatusGuard, CreativeDesignsController, CreativeDesignsReadGuard, CreativeDesignTvGuard, PublicDesignTvController } from './creative-studio/creative-designs.controller.js';
import { CreativeDesignsService } from './creative-studio/creative-designs.service.js';
import { DesignDraftController, DesignDraftHumanUiGuard } from './creative-studio/design-draft.controller.js';
import { DesignDraftService } from './creative-studio/design-draft.service.js';
import { EmailDraftController, EmailDraftHumanUiGuard } from './school-blasts/email-draft.controller.js';
import { EmailDraftService } from './school-blasts/email-draft.service.js';
import { CanvaController, CanvaDisconnectGuard, CanvaExportGuard, CanvaFinishGuard, CanvaReadGuard, CanvaSendGuard, CanvaStartGuard } from './creative-studio/canva/canva.controller.js';
import { CanvaService } from './creative-studio/canva/canva.service.js';
import { CANVA_APP, canvaAppFromEnvironment } from './creative-studio/canva/canva-adapter.js';
import { ConversationAiAudiencesGuard, ConversationAiController, ConversationAiFileGuard, ConversationAiItemSaveGuard, ConversationAiItemStatusGuard, ConversationAiKnowledgeGuard, ConversationAiProgramHqController, ConversationAiReadGuard, ConversationAiSettingsGuard, ConversationAiUploadGuard } from './conversations/conversation-ai.controller.js';
import { ConversationAiProgramService, ConversationAiService } from './conversations/conversation-ai.service.js';
import { ParentMessageHistoryController, ParentMessageHistoryReadGuard } from './families/parent-message-history.controller.js';
import { ParentMessageHistoryService } from './families/parent-message-history.service.js';
import { CrmLeadActionTool } from './crm/crm-lead-action.tool.js';
import { CurriculumController } from './curriculum/curriculum.controller.js';
import { CurriculumService } from './curriculum/curriculum.service.js';
import { CurriculumRankService } from './curriculum/curriculum-rank.service.js';
import { TestingEventController } from './testing/testing-event.controller.js';
import { TestingEventService } from './testing/testing-event.service.js';
import { TestingCandidateController } from './testing/testing-candidate.controller.js';
import { TestingCandidateGradeController } from './testing/testing-candidate-grade.controller.js';
import { TestingCandidateService } from './testing/testing-candidate.service.js';
import { PromotionDecisionController } from './testing/promotion-decision.controller.js';
import { PromotionDecisionService } from './testing/promotion-decision.service.js';
import { TestingCertificateController } from './testing/testing-certificate.controller.js';
import { TestingCertificateService } from './testing/testing-certificate.service.js';
import { TestingCertificateHumanUiGuard } from './testing/testing-certificate.dto.js';
import { TestingScorecardController } from './testing/testing-scorecard.controller.js';
import { TestingScorecardService } from './testing/testing-scorecard.service.js';
import { TestingScorecardHumanUiGuard } from './testing/testing-scorecard.dto.js';
import { ParentTestingRegistrationController, StaffTestingRegistrationController } from './testing/testing-registration.controller.js';
import { TestingRegistrationService } from './testing/testing-registration.service.js';
import { TestingRegistrationHumanUiGuard } from './testing/testing-registration-human-ui.guard.js';
import { ParentTestingStatusController, ParentTestingStatusReadGuard } from './testing/parent-testing-status.controller.js';
import { ParentTestingStatusService } from './testing/parent-testing-status.service.js';
import { ProgramController } from './programs/program.controller.js';
import { ProgramService } from './programs/program.service.js';
import { ProgramManagementController } from './programs/program-management.controller.js';
import { ProgramManagementService } from './programs/program-management.service.js';
import { OrganizationAgreementTakeUpdateHumanUiGuard, OrganizationCrmController, OrganizationCrmCommandHumanUiGuard, OrganizationCrmStaffHumanUiGuard, SchoolSopAcknowledgeHumanUiGuard, SchoolSopCommandHumanUiGuard, SchoolSopReadHumanUiGuard, SchoolSopsController, OrganizationCrmReadHumanUiGuard, OrganizationPlanTakeUpdateHumanUiGuard, OrganizationProgramTakeUpdateHumanUiGuard, OrganizationRankChartTakeUpdateHumanUiGuard, OrganizationTemplateTakeUpdateHumanUiGuard, OrganizationDesignTakeUpdateHumanUiGuard, OrganizationAiTakeUpdateHumanUiGuard, SchoolOrganizationAgreementController, SchoolOrganizationMarketingController, SchoolOrganizationAiController, SchoolStudentTransfersController, OrganizationCrmTransferHumanUiGuard, OrganizationCrmStudentSearchHumanUiGuard, OrganizationCrmPeopleSearchHumanUiGuard, OrganizationCrmCalendarHumanUiGuard, SchoolStudentTransfersReadHumanUiGuard, SchoolOrganizationRankChartsController, SchoolOrganizationMembershipPlansController, SchoolOrganizationProgramsController, MyOrganizationsController, MyOrganizationsHumanUiGuard } from './organization-crm/organization-crm.controller.js';
import { OrganizationCrmService } from './organization-crm/organization-crm.service.js';
import { BeltTestCommandHumanUiGuard, BeltTestReadHumanUiGuard, BeltTestsController } from './belt-tests/belt-tests.controller.js';
import { BeltTestsService } from './belt-tests/belt-tests.service.js';
import { ProgramArchiveGuard, ProgramReorderGuard, ProgramRestoreGuard, ProgramUpdateGuard } from './programs/program-human-ui.guard.js';
import { ClassSessionController } from './schedule/class-session.controller.js';
import { ClassSessionHumanUiGuard } from './schedule/class-session-human-ui.guard.js';
import { ClassSessionService } from './schedule/class-session.service.js';
import { ClassSessionsReadController } from './schedule/class-sessions-read.controller.js';
import { ClassSessionsReadHumanUiGuard } from './schedule/class-sessions-read-human-ui.guard.js';
import { ClassSessionsReadService } from './schedule/class-sessions-read.service.js';
import { ClassSessionPagesController, ClassSessionPagesHumanUiGuard } from './schedule/class-session-pages.controller.js';
import { ClassSeriesController } from './schedule/class-series.controller.js';
import { CalendarCardsController } from './schedule/calendar-cards.controller.js';
import { CalendarCardsService } from './schedule/calendar-cards.service.js';
import { CalendarCardCreateHumanUiGuard, CalendarCardMoveHumanUiGuard, CalendarCardsReadHumanUiGuard } from './schedule/calendar-cards-human-ui.guard.js';
import { CalendarSettingsController, PublicShareCalendarController } from './schedule/calendar-settings.controller.js';
import { CalendarSettingsService } from './schedule/calendar-settings.service.js';
import {
  CalendarBlockOutAddHumanUiGuard, CalendarBlockOutRemoveHumanUiGuard, CalendarBlockOutsReadHumanUiGuard, CalendarSettingsReadHumanUiGuard,
  CalendarShareSettingsSaveHumanUiGuard, ShareCalendarDeleteHumanUiGuard, ShareCalendarSaveHumanUiGuard,
} from './schedule/calendar-settings-human-ui.guard.js';
import { ClassSeriesService } from './schedule/class-series.service.js';
import { PublicSchoolEventController, SchoolEventController } from './schedule/school-event.controller.js';
import { SchoolEventService } from './schedule/school-event.service.js';
import { BookingTypeController, PublicBookingTypeController } from './schedule/booking-type.controller.js';
import { BookingTypeService } from './schedule/booking-type.service.js';
import { PublicWalkInKioskController, WalkInKioskController } from './walk-in-kiosk/walk-in-kiosk.controller.js';
import { WalkInKioskService } from './walk-in-kiosk/walk-in-kiosk.service.js';
import { WalkInKioskDeskPaidHumanUiGuard, WalkInKioskDeviceEndHumanUiGuard, WalkInKioskDeviceStartHumanUiGuard, WalkInKioskReadHumanUiGuard, WalkInKioskSettingsHumanUiGuard } from './walk-in-kiosk/walk-in-kiosk-human-ui.guard.js';
import { BookingTypeBookingStatusHumanUiGuard, BookingTypeReadHumanUiGuard, BookingTypeSaveHumanUiGuard, BookingTypeStatusHumanUiGuard } from './schedule/booking-type-human-ui.guard.js';
import { SchoolEventBookingStatusHumanUiGuard, SchoolEventReadHumanUiGuard, SchoolEventSaveHumanUiGuard, SchoolEventStatusHumanUiGuard } from './schedule/school-event-human-ui.guard.js';
import { ClassSeriesCreateHumanUiGuard, ClassSeriesEndHumanUiGuard, ClassSeriesFillHumanUiGuard, ClassSeriesOngoingHumanUiGuard, ClassSeriesReadHumanUiGuard, ClassSeriesReviseHumanUiGuard, ClassSeriesTopUpHumanUiGuard } from './schedule/class-series-human-ui.guard.js';
import { ClassSessionPagesService } from './schedule/class-session-pages.service.js';
import { AttendanceController } from './schedule/attendance.controller.js';
import { AttendanceService } from './schedule/attendance.service.js';
import { ClassSessionRosterController } from './schedule/class-session-roster.controller.js';
import { ClassSessionRosterService } from './schedule/class-session-roster.service.js';
import { AttendancePolicyService } from './schedule/attendance-policy.service.js';
import { AttendancePolicyController } from './schedule/attendance-policy.controller.js';
import { AttendanceHumanUiGuard } from './schedule/attendance-human-ui.guard.js';
import { ClassBookingController } from './schedule/class-booking.controller.js';
import { BookableStudentsController, BookableStudentsService } from './schedule/bookable-students.js';
import { SchoolPickersController, SchoolPickersService } from './school-pickers/school-pickers.js';
import { ClassBookingHumanUiGuard } from './schedule/class-booking-human-ui.guard.js';
import { ClassBookingService } from './schedule/class-booking.service.js';
import { PlannedAbsenceReviewController } from './schedule/planned-absence-review.controller.js';
import { PlannedAbsenceReviewService } from './schedule/planned-absence-review.service.js';
import { PlannedAbsenceReviewQueueController, PlannedAbsenceReviewQueueService } from './schedule/planned-absence-review-queue.controller.js';
import { PlannedAbsenceReviewHumanUiGuard } from './schedule/planned-absence-review-human-ui.guard.js';
import { KnowledgeArticleController } from './knowledge/knowledge-article.controller.js';
import { KnowledgeArticleService } from './knowledge/knowledge-article.service.js';
import { ParentFamilyKnowledgeController } from './knowledge/parent-family-knowledge.controller.js';
import { ParentFamilyKnowledgeService } from './knowledge/parent-family-knowledge.service.js';
import { WorkItemHumanUiGuard } from './work-items/work-item.dto.js';
import { WorkItemController } from './work-items/work-item.controller.js';
import { WorkItemService } from './work-items/work-item.service.js';
import { AiInvocationPlanController } from './ai/ai-invocation-plan.controller.js';
import { AiInvocationPlanService } from './ai/ai-invocation-plan.service.js';
import { AiUsageController } from './ai/ai-usage.controller.js';
import { AiUsageService } from './ai/ai-usage.service.js';
import { AiTeamController } from './ai-team/ai-team.controller.js';
import { AiTeamService } from './ai-team/ai-team.service.js';
import { OperationsReportController } from './reports/operations-report.controller.js';
import { OperationsReportService } from './reports/operations-report.service.js';
import { CurrentStaffReportingSchoolController, CurrentStaffReportingSchoolNoStoreGuard } from './reports/current-staff-reporting-school.controller.js';
import { StaffReportingSchoolsController } from './reports/staff-reporting-schools.controller.js';
import { CommunicationConsentController } from './communication/communication-consent.controller.js';
import { CommunicationConsentService } from './communication/communication-consent.service.js';
import { OperationsSummaryController } from './reports/operations-summary.controller.js';
import { OperationsSummaryService } from './reports/operations-summary.service.js';
import { CommandCenterController } from './reports/command-center.controller.js';
import { CommandCenterService } from './reports/command-center.service.js';
import { HealthScoreController } from './reports/health-score.controller.js';
import { HealthScoreService } from './reports/health-score.service.js';
import { CommunicationMessageController } from './communication/communication-message.controller.js';
import { CommunicationMessageService } from './communication/communication-message.service.js';
import { COMMUNICATION_PROVIDER_ADAPTERS } from './communication/delivery/communication-provider.js';
import { FakeCommunicationProvider } from './communication/delivery/fake-communication-provider.js';
import { COMMUNICATION_WORKER_STORE, CommunicationWorkerDatabase } from './communication/delivery/communication-worker-database.js';
import { CommunicationDispatcher, CommunicationDispatchScheduler } from './communication/delivery/communication-dispatcher.js';
import { SendGridEmailProvider, SendGridEventWebhookVerifier } from './communication/delivery/sendgrid-email-provider.js';
import { CommunicationWebhookController, SENDGRID_EVENT_VERIFIER, TWILIO_WEBHOOK_VERIFIER, ZERNIO_LEAD_VERIFIER } from './communication/delivery/communication-webhook.controller.js';
import { ZernioLeadWebhookVerifier } from './communication/delivery/zernio-lead-webhook.js';
import { TwilioTextProvider, TwilioWebhookVerifier } from './communication/delivery/twilio-text-provider.js';
import { TWILIO_SUBACCOUNT_DIRECTORY, TwilioRestProvisioningClient, twilioSubaccountVaultFromEnvironment, WorkerTwilioSubaccountDirectory, type TwilioSubaccountDirectory } from './communication/delivery/twilio-subaccounts.js';
import { SchoolMissedCallHqController, SchoolMissedCallsController, SchoolTextSenderHqController, ZernioLeadFormHqController } from './communication/delivery/school-text-sender.controller.js';
import { MissedCallTextBackDispatcher } from './communication/delivery/missed-call-text-back.js';
import { SchoolBriefingDispatcher } from './communication/delivery/school-briefing-dispatcher.js';
import { ChadReplyDispatcher } from './communication/delivery/chad-reply-dispatcher.js';
import { ContactTaskEmailDispatcher } from './communication/delivery/contact-task-dispatcher.js';
import { StaffAlertEmailDispatcher } from './communication/delivery/staff-alert-dispatcher.js';
import { StaffAlertTextDispatcher } from './communication/delivery/staff-alert-text-dispatcher.js';
import { AssistantActivityPurge } from './communication/delivery/assistant-activity-purge.js';
import { SchoolNumberController, SchoolNumberOrderHqController } from './communication/delivery/school-number.controller.js';
import {
  SchoolNumberCancelHumanUiGuard, SchoolNumberOrderHumanUiGuard, SchoolNumberReadHumanUiGuard, SchoolNumberTransferCancelHumanUiGuard,
  SchoolNumberTransferFiledHumanUiGuard, SchoolNumberTransferRequestHumanUiGuard,
} from './communication/delivery/school-number.guard.js';
import { SchoolNumberService } from './communication/delivery/school-number.service.js';
import { SCHOOL_NUMBER_PURCHASE_SETUP, SCHOOL_NUMBER_PURCHASE_STORE, SchoolNumberPurchaseScheduler, SchoolNumberPurchaseWorker } from './communication/delivery/school-number-purchase.js';
import { SCHOOL_NUMBER_TRANSFER_STORE, SchoolNumberTransferScheduler, SchoolNumberTransferWorker } from './communication/delivery/school-number-transfer.js';
import { SchoolNumberTransferController, SchoolNumberTransferHqController } from './communication/delivery/school-number-transfer.controller.js';
import { SchoolNumberTransferService } from './communication/delivery/school-number-transfer.service.js';
import { SCHOOL_A2P_SETUP, SCHOOL_A2P_STORE, SchoolA2pScheduler, SchoolA2pWorker, TWILIO_A2P_CLIENT } from './communication/delivery/school-a2p.js';
import { TwilioRestA2pClient } from './communication/delivery/twilio-a2p-rest.js';
import { SchoolA2pCancelHumanUiGuard, SchoolA2pController, SchoolA2pHqController, SchoolA2pReadHumanUiGuard, SchoolA2pRequestHumanUiGuard } from './communication/delivery/school-a2p.controller.js';
import { SchoolA2pService } from './communication/delivery/school-a2p.service.js';
import { TWILIO_NUMBER_CLIENT, TwilioRestNumberClient } from './communication/delivery/twilio-numbers.js';
import { HqAiProviderController } from './hq/hq-ai-provider.controller.js';
import { HqAiProviderService } from './hq/hq-ai-provider.service.js';
import { ZernioIntegrationController, ZernioHumanUiGuard } from './integrations/zernio.controller.js';
import { ZernioIntegrationService } from './integrations/zernio.service.js';
import { ZERNIO_RUNTIME, ZernioCredentialRuntime } from './integrations/zernio-runtime.js';
import { A2pPreparationController, A2pPreparationHumanGuard } from './a2p/a2p-preparation.controller.js';
import { A2pPreparationService } from './a2p/a2p-preparation.service.js';
import { A2P_WEBSITE_INSPECTOR, UnavailableA2pWebsiteInspector } from './a2p/a2p-inspector.js';
import { HqOverviewService } from './hq/hq-overview.service.js';
import { HqEntitlementController } from './hq/hq-entitlement.controller.js';
import { HqEntitlementService } from './hq/hq-entitlement.service.js';
import { HqEntitlementHumanUiGuard } from './hq/hq-entitlement.dto.js';
import { ChampionsHqController, ChampionsSchoolController } from './champions/champions-club.controller.js';
import { ChampionsClubService } from './champions/champions-club.service.js';
import { ChampionsCommandGuard, ChampionsReadGuard } from './champions/champions-club.guards.js';
import { SaasBillingHqController, SaasCreditsSchoolController } from './saas-billing/saas-billing.controller.js';
import { SaasCreativeWalletHqController, SaasCreativeWalletSchoolController } from './saas-billing/saas-creative-wallet.controller.js';
import { SaasCreativeWalletService } from './saas-billing/saas-creative-wallet.service.js';
import { SaasBillingService } from './saas-billing/saas-billing.service.js';
import { SchoolPlanFeatureInterceptor } from './saas-billing/school-plan-feature.interceptor.js';
import { APP_INTERCEPTOR } from '@nestjs/core';
import { SaasOffersHqController, SaasOffersSchoolController, SchoolPlanFeaturesController, SchoolPriceSchedulesController } from './saas-billing/saas-offers.controller.js';
import { PaymentWebhookController, SaasHonOsCheckoutSchoolController, SaasPaymentsHqController, SaasPlanSchoolController } from './payments/saas-payments.controller.js';
import { SaasPaymentsService } from './payments/saas-payments.service.js';
import { AiSpendPauseHqController, AiSpendPauseService } from './ai-spend/ai-spend-pause.controller.js';
import { AiSchoolCostAlertHqController, AiSchoolCostLimitHqController, AiSchoolCostLimitService } from './ai-spend/ai-school-cost-limit.controller.js';
import { AiExceptionAllowanceHqController, AiExceptionAllowanceService } from './ai-spend/ai-exception-allowance.controller.js';
import { CreativeFreeSchoolHqController, CreativeFreeSchoolService } from './saas-billing/creative-free-school.controller.js';
import { AiUnknownResolutionHqController, AiUnknownResolutionService } from './ai-spend/ai-unknown-resolution.controller.js';
import { AiSchoolUsageHqController, AiSchoolUsageService } from './ai-spend/ai-school-usage.controller.js';
import { SaasExceptionPolicyHqController, SaasAccessExceptionCommandsHqController, SaasAccessExceptionsHqController, SaasAccessOverviewHqController, HqSchoolDetailController, HqBusinessNumbersController, HqCaSalesTaxController, SaasAccessReadinessHqController, SaasAccessRetryHqController, SaasOrganizationAccessHqController, SaasSchoolBillingController } from './school-billing/saas-school-billing.controller.js';
import { SaasSchoolBillingService } from './school-billing/saas-school-billing.service.js';
import { HqSupportController } from './hq-support/hq-support.controller.js';
import { HqSupportService } from './hq-support/hq-support.service.js';
import { HqCommunicationsController } from './hq-communications/hq-communications.controller.js';
import { HqCommunicationsService } from './hq-communications/hq-communications.service.js';
import { HqBlastsController } from './hq-communications/hq-blasts.controller.js';
import { HqBlastsService } from './hq-communications/hq-blasts.service.js';
import { HqTrialEmailsController } from './hq-communications/hq-trial-emails.controller.js';
import { HqTrialEmailsService } from './hq-communications/hq-trial-emails.service.js';
import { HqNumberService } from './hq-communications/hq-number.service.js';
import { HqContactController } from './hq-communications/hq-contact.controller.js';
import { HqContactService } from './hq-communications/hq-contact.service.js';
import { HQ_MESSAGE_WORKER_STORE, HqMessageDispatchScheduler, HqMessageDispatcher, HqMessageWorkerDatabase } from './hq-communications/hq-message-dispatcher.js';
import { HqMarketingController } from './hq-marketing/hq-marketing.controller.js';
import { HqMarketingService } from './hq-marketing/hq-marketing.service.js';
import { HqPlanPromotionsController, SchoolPlanPromotionsController } from './hq-plan-promotions/hq-plan-promotions.controller.js';
import { HqPlanPromotionsService } from './hq-plan-promotions/hq-plan-promotions.service.js';
import { HqSchoolPlansController } from './hq-school-plans/hq-school-plans.controller.js';
import { HqSchoolPlansService } from './hq-school-plans/hq-school-plans.service.js';
import { HqProspectsController } from './hq-prospects/hq-prospects.controller.js';
import { HonDemoService, PublicHonDemoController } from './hq-prospects/hon-demo.controller.js';
import { HqProspectsService } from './hq-prospects/hq-prospects.service.js';
import { HqCreativeController } from './hq-creative/hq-creative.controller.js';
import { HqCreativeService } from './hq-creative/hq-creative.service.js';
import { HqCreativeMediaService } from './hq-creative/hq-creative-media.service.js';
import { HqCreativeDesignsController } from './hq-creative/hq-creative-designs.controller.js';
import { HqCreativeDesignsService } from './hq-creative/hq-creative-designs.service.js';
import { HqHonController } from './hq-hon/hq-hon.controller.js';
import { HqHonService } from './hq-hon/hq-hon.service.js';
import { LanguageCommandGuard, LanguagePreferencesService, LanguageReadGuard, MyLanguagePreferenceController, SchoolLanguageDefaultController } from './preferences/language-preferences.controller.js';
import { PAYMENT_PROVIDER_ADAPTER, UnconfiguredPaymentProvider } from './payments/payment-provider.js';
import { SUBSCRIPTION_SCHEDULE_PROVIDER, UnconfiguredSubscriptionScheduleProvider } from './payments/subscription-schedule-provider.js';
import { paymentProviderFromEnvironment } from './payments/stripe-test-mode-adapter.js';
import { scheduleProviderFromEnvironment } from './payments/stripe-schedule-test-adapter.js';
import { SaasCommandGuard, SaasReadGuard } from './saas-billing/saas-billing.guards.js';
import { HqSchoolDirectoryService } from './hq/hq-school-directory.service.js';
import { HqSchoolLifecycleController, HqSchoolLifecycleHumanGuard, HqSchoolLifecycleService } from './hq/hq-school-lifecycle.js';
import { HqSchoolVisitController, HqSchoolVisitHumanGuard, HqSchoolVisitService } from './hq/hq-school-visit.js';
import { StaffRoleController } from './staff-roles/staff-role.controller.js';
import { StaffRoleService } from './staff-roles/staff-role.service.js';
import { StaffRoleHumanUiGuard } from './staff-roles/staff-role-human-ui.guard.js';
import { StaffSearchController } from './search/staff-search.controller.js';
import { StaffSearchService } from './search/staff-search.service.js';

import { StaffAvailabilityController } from './staff-availability/staff-availability.controller.js';
import { StaffAvailabilityService } from './staff-availability/staff-availability.service.js';
import { StaffAvailabilityHumanUiGuard } from './staff-availability/staff-availability.dto.js';
import { InstructorQualificationsController } from './instructor-qualifications/instructor-qualifications.controller.js';
import { InstructorQualificationsService } from './instructor-qualifications/instructor-qualifications.service.js';
import { InstructorQualificationsHumanUiGuard } from './instructor-qualifications/instructor-qualifications.dto.js';
import { AutomationRuleController } from './automation-rules/automation-rule.controller.js';
import { AutomationRuleService } from './automation-rules/automation-rule.service.js';
import { AutomationRuleHumanUiGuard } from './automation-rules/automation-rule.dto.js';

import { FollowUpController } from './crm/follow-up.controller.js';
import { FollowUpService } from './crm/follow-up.service.js';
import { FollowUpHumanUiGuard } from './crm/follow-up.dto.js';
import { RenewalController } from './billing/renewal.controller.js';
import { RenewalService } from './billing/renewal.service.js';
import { RenewalHumanUiGuard } from './billing/renewal.dto.js';

import { CommunityController } from './community/community.controller.js';
import { CommunityService } from './community/community.service.js';
import { CommunityHumanUiGuard } from './community/community.dto.js';
import { AchievementsController, ParentAchievementsController } from './achievements/achievements.controller.js';
import { AchievementsService } from './achievements/achievements.service.js';
import { AchievementHumanUiGuard } from './achievements/achievements.dto.js';
import { TeachingStudioController } from './teaching-studio/teaching-studio.controller.js';
import { TeachingStudioService } from './teaching-studio/teaching-studio.service.js';
import { TeachingStudioHumanUiGuard } from './teaching-studio/teaching-studio.dto.js';
import { RetentionReviewController } from './retention-review/retention-review.controller.js';
import { RetentionReviewService } from './retention-review/retention-review.service.js';
import { RetentionReviewHumanUiGuard } from './retention-review/retention-review.dto.js';
import { KioskModule } from './kiosk/kiosk.module.js';

@Module({
  imports: [ClassPassModule, KioskModule],
  controllers: [HonOsSignupController,HonOsTrialController,HonOsAdmissionHqController,HonOsProgramsHqController,SchoolOwnerInvitationController,SchoolOwnershipController,SchoolStaffInvitationController,SchoolFamilyAccessInvitationController,OwnerLaunchController,
    CurrentStaffReportingSchoolController,
    StaffCurriculumLibraryController, ParentCurriculumLibraryController, StaffParentAppCurriculumController, ParentCurriculumAppController, StaffRankChartDraftController, StaffRankSetupController,
    AchievementsController, ParentAchievementsController,
    TeachingStudioController,
    RetentionReviewController,
    VoiceController,
    MarketplaceController,
    CommunityController,
    RenewalController,
    FollowUpController,
    AutomationRuleController,
    StaffAvailabilityController,
    InstructorQualificationsController,
    StaffPublicFormController, PublishedFormController,
    CampaignController,
    MarketingAssistantController,
    ChadFollowUpAssistantController,
    TeachingAssistantController,
    RevenuePlanningController,
    StaffSearchController,
    CurriculumProgressController,
    LeadImportController,
    DocumentController, ParentDocumentController,
    StaffRoleController,
    HealthController,
    ReadinessController,
    FoundationController,
    SessionContextController,
    IdentityController,
    MobileSessionController,
    PersonController, SchoolPersonRecordController, SchoolPersonPhotoController, SchoolPosController, AttendanceCardsController, AttendanceScanController, FaceCheckInController, FaceCheckInScanController, FamilyFaceCheckInController, MembershipAgreementController, FamilyMembershipAgreementController, MembershipAgreementLinkController, PublicMembershipAgreementLinkController,
    FamilyController,
    FamilyMemberChangeController,
    ParentJourneyViewController,
    ParentBillingViewController,
    ParentClassPassViewController,
    ParentStudentJourneyController,
    ParentFamilyScheduleController,
    ParentPlannedAbsenceController,
    ParentPlannedAbsenceHistoryController,
    ParentPlannedAbsenceRequestController,
    ParentClassBookingController,
    ParentFamilyPickerController,
    ParentSchoolBookingController,
    ParentFamilyMessagesController,
    EianController,
    ParentInvoicePayController,
    FamilyMessagesInboxController,
    ParentSchoolAnnouncementsController,
    SchoolAnnouncementsController,
    ParentAutoAlertsController,
    MetaCapiController,
    ParentPushController,
    ParentProShopController,
    ParentAttendanceStreaksController,
    ParentJourneyRecommendationsController,
    JourneyRecommendationsController,
    ParentReferralsController, PublicReferralController, SchoolReferralsController,
    ParentCheckoutController,
    SchoolConversationsController,
    SchoolCallsController,
    SchoolCallWebhooksController,
    HqCallsController,
    HqCallWebhooksController,
    ContactMessagesController,
    SchoolMessagesController,
    SchoolMessageTemplatesController,
    CreativeDesignsController,
    PublicDesignTvController,
    DesignDraftController,
    EmailDraftController,
    CanvaController,
    ConversationAiController,
    ConversationAiProgramHqController,
    ParentMessageHistoryController,
    LeadController,
    LeadCloseController,
    LeadRegistrationController,
    LeadRegistrationRecoveryController,
    TrialAppointmentController,
    TrialAppointmentOutcomeController,
    TrialAppointmentReadController,
    TrialAppointmentRescheduleController,
    TrialAppointmentPersonController,
    PipelineController,
    CurriculumController,
    ProgramController,
    SchoolOrganizationProgramsController,
    SchoolOrganizationMembershipPlansController,
    SchoolOrganizationAgreementController,
    SchoolOrganizationRankChartsController,
    SchoolOrganizationMarketingController,
    SchoolOrganizationAiController,
    SchoolStudentTransfersController,
    ProgramManagementController,
    OrganizationCrmController,
    MyOrganizationsController,
    SchoolSopsController,
    BeltTestsController,
    ClassSessionController,
    ClassSessionsReadController,
    ClassSessionPagesController,
    ClassSeriesController,
    CalendarCardsController,
    CalendarSettingsController,
    PublicShareCalendarController,
    SchoolEventController,
    PublicSchoolEventController,
    BookingTypeController,
    PublicBookingTypeController,
    WalkInKioskController,
    PublicWalkInKioskController,
    AttendanceController,
    ClassSessionRosterController,
    AttendancePolicyController,
    ClassBookingController,
    BookableStudentsController,
    SchoolPickersController,
    PlannedAbsenceReviewController,
    PlannedAbsenceReviewQueueController,
    KnowledgeArticleController,
    ParentFamilyKnowledgeController,
    WorkItemController,
    AiUsageController,
    AiInvocationPlanController,
    AiTeamController,
    OperationsReportController,
    StaffReportingSchoolsController,
    OperationsSummaryController,
    CommandCenterController,
    HealthScoreController,
    CommunicationConsentController,
    CommunicationMessageController,
    TestingEventController,
    TestingCandidateController,
    TestingCandidateGradeController,
    PromotionDecisionController,
    TestingCertificateController,
    TestingScorecardController,
    PromotionReadinessController,
    ParentTestingRegistrationController,
    StaffTestingRegistrationController,
    ParentTestingStatusController,
    InterfaceThemeController,
    AgentVoiceController,
    MembershipController,
    CrmLeadMembershipsController,
    MembershipDateRevisionController,
    MembershipPauseController,
    StudentImportController,
    PaperImportController,
    BillingImportController,
    HistoryImportController,
    SchoolWebsiteController,
    SchoolWebsiteAiController,
    MerchAiController,
    CommerceReviewController,
    AlexPlanController,
    JordanFollowUpController,
    MarcusReviewController,
    ClaireKpiController,
    MayaRenewalController,
    AgentSpeechController,
    AgentLiveController,
    ChadLeadPlanController,
    MayaCheckInController,
    AiAutoSendController,
    AiAdsController,
    PublishedSchoolWebsiteController,
    PublicSiteChatController, PublicChatWidgetController, ChatWidgetSettingsController,
    SchoolOnboardingController,
    SchoolSupportController,
    CustomToolController,
    AutomationWorkflowController,
    ContactTagController,
    SchoolSocialController,
    SchoolSocialPostsController,
    SchoolSocialInboxController,
    SchoolReviewsController,
    SchoolReviewRequestsController,
    SchoolGoogleLeadsController,
    SchoolSocialAdsController,
    TuitionPaymentController,
    SimpleInvoiceController,
    SchoolPaymentController,
    SchoolPayMethodController,
    SchoolPayCardLinkController,
    PublicSchoolPayCardLinkController,
    SchoolPayAutopayController,
    SchoolPayChargeController,
    SchoolPayWebhookController,
    SchoolCheckoutController,
    PublicSchoolCheckoutController,
    ShopifyController,
    ShopifyWebhookController,
    MayaAtRiskController,
    FindMoneyController,
    SchoolBrandingController,
    SchoolLocationController,
    SchoolDemoDataController,
    StaffShiftController,
    StaffTimeController,
    SchoolBlastController,
    SchoolMediaController,
    PublicSchoolMediaController,
    KaiJournalController,
    CrmPipelineBoardController,
    SchoolMembershipListController,
    CrmSchoolClockController,
    CrmSessionSchoolClockController,
    MembershipStatusReportController,
    SchoolReportsController,
    SchoolReportsDashboardController,
    AttendanceReportController,
    LeadFunnelReportController,
    CampaignRevenueReportController,
    SchoolContactsController,
    SchoolMergeValuesController,
    SchoolContactAdminController,
    SchoolContactFieldsController,
    SchoolContactDuplicatesController,
    PersonMembershipStartController,
    MonthlyGoalPlanController,
    SchoolMonthlyGoalsController,
    AssistantOwnerController,
    CrmAdultMembershipDraftController,
    CrmAdultMembershipDraftFromPlanController,
    MembershipPlanController,
    GuardianChildEnrollmentController,
    GuardianChildMembershipDraftController,
    BillingAccountController,
    InvoiceController,
    HqController,
    HqOnboardingController,
    HqSchoolLifecycleController,
    HqSchoolVisitController,
    HqAiProviderController,
    ZernioIntegrationController,
    A2pPreparationController,
    HqEntitlementController,
    ChampionsSchoolController, ChampionsHqController,
    SaasSubscriptionGenerationHqController, HqHonController, SaasSubscriptionGenerationSchoolController, SaasScheduleBindingHqController, SaasLivePaymentsHqController, SaasScheduleBindingSchoolController, SaasPaidReviewHqController, SaasFounderPoolHqController, SaasFounderAvailabilitySchoolController, SaasPriceScheduleHqController, SaasPriceAcceptanceSchoolController, SaasTrialsHqController, SaasBillingHqController, SaasOffersHqController, SaasOffersSchoolController, SchoolPlanFeaturesController, SchoolPriceSchedulesController, SaasCreditsSchoolController, SaasCreativeWalletHqController, SaasCreativeWalletSchoolController, CreativeStudioController, CreativeStudioAvatarPhotosController, CreativeStudioAvatarsController, CreativeStudioAvatarVideosController, CreativeLimitsHqController, CreativeMediaController, SaasPlanSchoolController, SaasHonOsCheckoutSchoolController, SaasPaymentsHqController, PaymentWebhookController, CommunicationWebhookController, SchoolTextSenderHqController, SchoolNumberController, SchoolNumberOrderHqController, SchoolNumberTransferController, SchoolNumberTransferHqController, SchoolA2pController, SchoolA2pHqController, SchoolMissedCallHqController, SchoolMissedCallsController, ZernioLeadFormHqController, SaasSchoolBillingController, SaasAccessReadinessHqController, SaasOrganizationAccessHqController, SaasAccessRetryHqController, SaasAccessExceptionsHqController, SaasAccessExceptionCommandsHqController, SaasExceptionPolicyHqController, SaasAccessOverviewHqController, HqSchoolDetailController, HqBusinessNumbersController, HqCaSalesTaxController, HqSupportController, HqMarketingController, HqAdConnectionsController, HqPlanPromotionsController, SchoolPlanPromotionsController, HqSchoolPlansController, HqCreativeController, HqCreativeDesignsController, AiSpendPauseHqController, AiSchoolCostLimitHqController, AiSchoolCostAlertHqController, AiExceptionAllowanceHqController, CreativeFreeSchoolHqController, AiUnknownResolutionHqController, AiSchoolUsageHqController, AiTeamReadinessController, HonConversationController, StaffAlertsController, MyLanguagePreferenceController, SchoolLanguageDefaultController, HqCommunicationsController, HqBlastsController, HqTrialEmailsController, HqContactController, HqProspectsController, PublicHonDemoController,
    ActionReviewController, ActionApprovalWorkbenchController,
  ],
  providers: [BookableStudentsService, SchoolPickersService, HonOsSignupService, HonOsSignupHumanGuard, HonOsTrialService, HonOsTrialHumanGuard, HonOsAdmissionService, HonOsAdmissionHumanGuard, HonOsProgramsHumanGuard, SchoolOwnerInvitationService, SchoolOwnershipService, SchoolAccountHumanGuard, SchoolStaffInvitationService, SchoolStaffAccountHumanGuard, SchoolFamilyAccessInvitationService, SchoolFamilyAccountHumanGuard, SchoolPersonRecordService, SchoolPersonRecordHumanGuard, SchoolPersonPhotoService, SchoolPersonPhotoHumanGuard, SchoolPosService, SchoolPosHumanGuard, AttendanceCardsService, AttendanceCardsHumanGuard, AttendanceScanHumanGuard, FaceCheckInService, FaceCheckInHumanGuard, FaceCheckInScanHumanGuard, FamilyFaceCheckInSignGuard, FamilyFaceCheckInWithdrawGuard, MembershipAgreementService, MembershipAgreementHumanGuard, MembershipAgreementLinkHumanGuard, FamilyMembershipAgreementSignGuard, FamilyPersonPhotoGuard,
    SaasSubscriptionGenerationService, SaasScheduleBillingService, SaasPaidReviewService, SaasFounderService, SaasPriceAcceptanceService, SaasTrialsService, OwnerLaunchService, OwnerLaunchHumanUiGuard, OwnerLaunchGuardianChildHumanUiGuard, OwnerLaunchFirstClassBookingHumanUiGuard, OwnerLaunchMembershipDraftHumanUiGuard,
    CurrentStaffReportingSchoolNoStoreGuard,
    CurriculumLibraryService, CurriculumLibraryHumanUiGuard, ParentCurriculumLibraryReadGuard, ParentAppCurriculumService, ParentAppCurriculumHumanUiGuard, RankSetupService, RankSetupHumanUiGuard, RankChartDraftService, RankChartDraftHumanUiGuard,
    AchievementsService, AchievementHumanUiGuard,
    TeachingStudioService, TeachingStudioHumanUiGuard,
    RetentionReviewService, RetentionReviewHumanUiGuard,
    ParentJourneyViewService, ParentJourneyReadGuard,
    ParentBillingViewService, ParentBillingReadGuard,
    ParentClassPassViewService, ParentClassPassReadGuard,
    VoiceService, VoiceHumanUiGuard,
    MarketplaceService, MarketplaceHumanUiGuard,
    CommunityService, CommunityHumanUiGuard,
    RenewalService, RenewalHumanUiGuard,
    FollowUpService, FollowUpHumanUiGuard,
    AutomationRuleService, AutomationRuleHumanUiGuard,
    StaffAvailabilityService, StaffAvailabilityHumanUiGuard,
    InstructorQualificationsService, InstructorQualificationsHumanUiGuard,
    PublicFormService, PublicFormHumanUiGuard,
    CampaignService,
    MarketingAssistantService,
    MarketingAssistantHumanUiGuard,
    { provide: MARKETING_PROVIDER_RUNTIME, useFactory: () => new OpenRouterRuntime() }, CampaignHumanUiGuard,
    ChadFollowUpAssistantService,
    ChadFollowUpAssistantHumanUiGuard,
    { provide: CHAD_PROVIDER_RUNTIME, useFactory: () => new OpenRouterChadRuntime() },
    { provide: HON_REPLY_PROVIDER_RUNTIME, useFactory: () => new OpenRouterHonReplyRuntime() },
    // E-AI1: Eian family AI. The same OpenRouter rules: off until the key and the paid-call approval flag are both set.
    { provide: EIAN_PROVIDER_RUNTIME, useFactory: () => new OpenRouterEianRuntime() }, EianService, EianAskGuard, EianReadGuard,
    // E-V2: Eian natural voice. Off until the key, the paid-call flag and HON_EIAN_NATURAL_VOICE_APPROVED are all set.
    { provide: EIAN_SPEECH_RUNTIME, useFactory: () => new OpenRouterEianSpeechRuntime() }, { provide: EIAN_SPEECH_COST_DELAYS, useValue: DEFAULT_COST_DELAYS_MS },
    EianSpeechService, EianSpeakGuard,
    // 0652: staff agent natural voices. Off until the key, the paid-call flag and HON_AGENT_NATURAL_VOICE_APPROVED are all set.
    { provide: AGENT_SPEECH_RUNTIME, useFactory: () => new OpenRouterAgentSpeechRuntime() }, { provide: AGENT_SPEECH_COST_DELAYS, useValue: DEFAULT_AGENT_SPEECH_COST_DELAYS_MS },
    AgentSpeechService, AgentSpeechReadHumanUiGuard, AgentSpeechSpeakHumanUiGuard,
    { provide: AGENT_LIVE_RUNTIME, useFactory: () => new GeminiLiveTokenRuntime() },
    AgentLiveService, AgentLiveReadHumanUiGuard, AgentLiveStartHumanUiGuard, AgentLiveRenewHumanUiGuard, AgentLiveEndHumanUiGuard,
    ParentInvoicePayService, ParentInvoicePayStartGuard, ParentInvoicePayConfirmGuard, ParentInvoicePayCancelGuard,
    // Real creative providers (Higgsfield, HeyGen) can run only when HON's private result storage (C3) is switched on and
    // configured; each provider then also needs its own key(s) and switch. Moderation and human approval (C4) are in place.
    // The synthetic runtimes are test-only and never selected here.
    { provide: CREATIVE_PROVIDER_RUNTIME, useFactory: (store: CreativeMediaStore) => creativeProviderRuntimeForStore(store), inject: [CREATIVE_MEDIA_STORE] },
    { provide: CREATIVE_MEDIA_STORE, useFactory: () => new SupabaseCreativeMediaStore() },
    { provide: CREATIVE_MEDIA_INGEST, useFactory: (store: CreativeMediaStore) => new CreativeMediaIngest(store), inject: [CREATIVE_MEDIA_STORE] },
    CreativeMediaService,
    // C1 (0354): the provider job worker (worker login only; the loop is off unless its interval is set).
    CreativeJobWorkerDatabase,
    { provide: CREATIVE_JOB_WORKER_STORE, useExisting: CreativeJobWorkerDatabase },
    // 0718: the same worker login over the HQ job functions.
    HqCreativeJobWorkerDatabase,
    { provide: HQ_CREATIVE_JOB_WORKER_STORE, useExisting: HqCreativeJobWorkerDatabase },
    CreativeJobWorker,
    CreativeJobScheduler,
    TeachingAssistantService,
    TeachingAssistantHumanUiGuard,
    { provide: CLAIRE_PROVIDER_RUNTIME, useFactory: () => new OpenRouterClaireRuntime() },
    RevenuePlanningService, RevenuePlanningHumanUiGuard,
    StaffSearchService,
    CurriculumProgressService, CurriculumHumanUiGuard, TestingHumanUiGuard,
    LeadImportService, LeadImportHumanUiGuard,
    DocumentService, DocumentHumanUiGuard,
    StaffRoleService,
    StaffRoleHumanUiGuard,
    RuntimeDatabaseService,
    HonIdentityService,
    HonIdentityGuard,
    PersonService,
    FamilyService,
    FamilyMemberChangeService,
    FamilyMemberChangeHumanUiGuard,
    ParentStudentJourneyService,
    ParentFamilyScheduleService,
    ParentPlannedAbsenceService,
    ParentPlannedAbsenceHistoryService,
    ParentPlannedAbsenceHistoryReadGuard,
    ParentPlannedAbsenceRequestService,
    ParentClassBookingService,
    ParentSchoolBookingService,
    ParentClassBookingReadGuard,
    ParentSchoolBookingReadGuard,
    ParentSchoolBookingBookGuard,
    ParentSchoolBookingCancelGuard,
    ParentClassBookingBookGuard,
    ParentClassBookingCancelGuard,
    ParentFamilyPickerService,
    ParentFamilyPickerReadGuard,
    ParentFamilyPickerSelectGuard,
    FamilyMessagesService,
    ParentFamilyMessagesReadGuard,
    ParentFamilyMessagesSendGuard,
    FamilyMessagesInboxReadGuard,
    FamilyMessagesMarkReadGuard,
    FamilyMessagesReplyGuard,
    SchoolAnnouncementsService,
    ParentSchoolAnnouncementsReadGuard,
    SchoolAnnouncementsReadGuard,
    SchoolAnnouncementsPublishGuard,
    SchoolAnnouncementsWithdrawGuard,
    SchoolAnnouncementsPinGuard,
    ParentAutoAlertsService,
    ParentAutoAlertsReadGuard,
    ParentAutoAlertsSetGuard,
    ParentPushService,
    ParentPushRegisterGuard,
    ParentPushUnregisterGuard,
    ParentPushStatusGuard,
    ExpoPushClient,
    { provide: EXPO_PUSH_TRANSPORT, useExisting: ExpoPushClient },
    ParentPushWorkerDatabase,
    { provide: PARENT_PUSH_WORKER_STORE, useExisting: ParentPushWorkerDatabase },
    ParentPushWorker,
    ParentPushScheduler,
    MetaCapiService,
    MetaCapiReadGuard,
    MetaCapiSaveGuard,
    MetaCapiClient,
    { provide: META_CAPI_TRANSPORT, useExisting: MetaCapiClient },
    MetaCapiWorkerDatabase,
    { provide: META_CAPI_WORKER_STORE, useExisting: MetaCapiWorkerDatabase },
    MetaCapiWorker,
    MetaCapiScheduler,
    ParentProShopService,
    ParentProShopReadGuard,
    ParentAttendanceStreaksService,
    ParentAttendanceStreaksReadGuard,
    JourneyRecommendationsService,
    ParentJourneyRecommendationsReadGuard,
    ParentJourneyRecommendationsRespondGuard,
    JourneyRecommendationsReadGuard,
    JourneyRecommendationsSaveGuard,
    JourneyRecommendationsStatusGuard,
    ParentReferralsService, ParentReferralsReadGuard, ParentReferralLinkGuard, PublicReferralService,
    SchoolReferralsService, SchoolReferralsReadGuard, SchoolReferralProgramGuard, SchoolReferralRewardGuard,
    ParentCheckoutService, ParentCheckoutOrderGuard, ParentCheckoutStartGuard, ParentCheckoutConfirmGuard, ParentCheckoutCancelGuard,
    SchoolConversationsService,
    SchoolCallsService,
    HqCallsService,
    ContactMessagesService,
    ContactHistoryReadGuard,
    ContactEmailResendGuard,
    SchoolMessagesService,
    SchoolMessageTemplatesService,
    CreativeDesignsService,
    CreativeDesignsReadGuard,
    CreativeDesignSaveGuard,
    CreativeDesignStatusGuard,
    CreativeDesignPhotoGuard,
    CreativeDesignTvGuard,
    DesignDraftService,
    DesignDraftHumanUiGuard,
    EmailDraftService,
    EmailDraftHumanUiGuard,
    SchoolMessageHistoryReadGuard,
    SchoolTemplatesReadGuard,
    SchoolTemplateSaveGuard,
    SchoolTemplateStatusGuard,
    SchoolOptedOutReadGuard,
    ConversationAiService,
    ConversationAiProgramService,
    ConversationAiReadGuard, ConversationAiKnowledgeGuard, ConversationAiFileGuard, ConversationAiSettingsGuard, ConversationAiUploadGuard, ConversationAiItemSaveGuard, ConversationAiItemStatusGuard, ConversationAiAudiencesGuard,
    ConversationReadGuard,
    SchoolCallReadGuard, SchoolCallSettingsGuard, SchoolCallRingGuard, SchoolCallStartGuard, SchoolCallUpdateGuard, SchoolCallDoNotCallGuard, SchoolCallTokenGuard,
    { provide: TWILIO_VOICE_KEY_VAULT, useFactory: () => twilioVoiceKeyVaultFromEnvironment() },
    { provide: SCHOOL_VOICE_TWILIO_CLIENT, useFactory: () => new TwilioRestVoiceClient() },
    SchoolVoiceAppWorker, SchoolCallRecordingRetentionWorker, SchoolVoiceScheduler,
    ConversationReplyGuard,
    ConversationUpdateGuard,
    ConversationMarkReadGuard,
    ConversationLinkGuard,
    ConversationCreateLeadGuard,
    ChadReplyReadGuard,
    ChadReplySetGuard,
    ParentPlannedAbsenceRequestGuard,
    ParentMessageHistoryService,
    ParentMessageHistoryReadGuard,
    LeadService,
    LeadCreateHumanUiGuard,
    StarterPipelineHumanUiGuard,
    TemplatePipelineHumanUiGuard,
    LeadCloseService,
    LeadCloseHumanUiGuard,
    LeadRegistrationService,
    LeadRegistrationHumanUiGuard,
    LeadRegistrationRecoveryService,
    LeadRegistrationRecoveryHumanUiGuard,
    TrialAppointmentService,
    TrialAppointmentOutcomeService,
    TrialAppointmentRescheduleService,
    CrmLeadActionTool,
    PipelineService,
    CurriculumService,
    CurriculumRankService,
    ProgramService,
    ProgramManagementService,
    OrganizationCrmService,
    OrganizationCrmReadHumanUiGuard,
    MyOrganizationsHumanUiGuard,
    OrganizationCrmCommandHumanUiGuard,
    OrganizationProgramTakeUpdateHumanUiGuard,
    OrganizationPlanTakeUpdateHumanUiGuard,
    OrganizationAgreementTakeUpdateHumanUiGuard,
    OrganizationRankChartTakeUpdateHumanUiGuard,
    OrganizationTemplateTakeUpdateHumanUiGuard,
    OrganizationDesignTakeUpdateHumanUiGuard,
    OrganizationAiTakeUpdateHumanUiGuard,
    OrganizationCrmTransferHumanUiGuard,
    OrganizationCrmStudentSearchHumanUiGuard,
    OrganizationCrmPeopleSearchHumanUiGuard,
    OrganizationCrmCalendarHumanUiGuard,
    SchoolStudentTransfersReadHumanUiGuard,
    OrganizationCrmStaffHumanUiGuard,
    SchoolSopReadHumanUiGuard,
    BeltTestReadHumanUiGuard,
    BeltTestCommandHumanUiGuard,
    BeltTestsService,
    SchoolSopCommandHumanUiGuard,
    SchoolSopAcknowledgeHumanUiGuard,
    ProgramUpdateGuard,
    ProgramArchiveGuard,
    ProgramRestoreGuard,
    ProgramReorderGuard,
    ClassSessionService,
    ClassSessionHumanUiGuard,
    ClassSessionsReadService,
    ClassSessionsReadHumanUiGuard,
    ClassSessionPagesService,
    ClassSessionPagesHumanUiGuard,
    AttendanceService,
    ClassSessionRosterService,
    AttendancePolicyService,
    AttendanceHumanUiGuard,
    ClassBookingHumanUiGuard,
    ClassBookingService,
    PlannedAbsenceReviewService,
    PlannedAbsenceReviewQueueService,
    PlannedAbsenceReviewHumanUiGuard,
    KnowledgeArticleService,
    ParentFamilyKnowledgeService,
    WorkItemService, WorkItemHumanUiGuard,
    AiUsageService,
    AiInvocationPlanService,
    AiTeamService,
    OperationsReportService,
    OperationsSummaryService,
    CommandCenterService,
    HealthScoreService,
    CommunicationConsentService,
    CommunicationMessageService,
    CommunicationWorkerDatabase,
    { provide: COMMUNICATION_WORKER_STORE, useExisting: CommunicationWorkerDatabase },
    // Real adapters (SendGrid, Twilio) are listed before the fakes; each is READY only behind its own approval flag.
    // T1 (0351): school subaccounts are looked up through the communication worker login only.
    { provide: TWILIO_SUBACCOUNT_DIRECTORY, useFactory: (worker: CommunicationWorkerDatabase) => new WorkerTwilioSubaccountDirectory(worker), inject: [CommunicationWorkerDatabase] },
    { provide: COMMUNICATION_PROVIDER_ADAPTERS, useFactory: (subaccounts: TwilioSubaccountDirectory) => [new SendGridEmailProvider(),
      new TwilioTextProvider(undefined, undefined, subaccounts), new FakeCommunicationProvider('EMAIL'), new FakeCommunicationProvider('SMS')], inject: [TWILIO_SUBACCOUNT_DIRECTORY] },
    { provide: TWILIO_WEBHOOK_VERIFIER, useFactory: () => new TwilioWebhookVerifier() },
    { provide: ZERNIO_LEAD_VERIFIER, useFactory: () => new ZernioLeadWebhookVerifier() },
    { provide: SENDGRID_EVENT_VERIFIER, useFactory: () => new SendGridEventWebhookVerifier() },
    // T2 (0352): school number search/orders and the HQ-approved purchase worker; every Twilio call is behind
    // HON_TWILIO_PROVISIONING_APPROVED, and the worker loop also needs HON_SCHOOL_NUMBER_PURCHASE_INTERVAL_SECONDS.
    { provide: TWILIO_NUMBER_CLIENT, useFactory: () => new TwilioRestNumberClient() },
    { provide: SCHOOL_NUMBER_PURCHASE_STORE, useExisting: CommunicationWorkerDatabase },
    { provide: SCHOOL_NUMBER_PURCHASE_SETUP, useFactory: () => ({ provisioning: new TwilioRestProvisioningClient(), vault: () => twilioSubaccountVaultFromEnvironment() }) },
    SchoolNumberService,
    SchoolNumberReadHumanUiGuard,
    SchoolNumberOrderHumanUiGuard,
    SchoolNumberCancelHumanUiGuard,
    SchoolNumberPurchaseWorker,
    SchoolNumberPurchaseScheduler,
    // 0743 "bring my number": owner requests, HQ approval, and the transfer worker (same provisioning switch and setup as
    // purchases; it never buys). The worker loop also needs HON_SCHOOL_NUMBER_TRANSFER_INTERVAL_SECONDS.
    { provide: SCHOOL_NUMBER_TRANSFER_STORE, useExisting: CommunicationWorkerDatabase },
    SchoolNumberTransferService,
    SchoolNumberTransferRequestHumanUiGuard,
    SchoolNumberTransferCancelHumanUiGuard,
    SchoolNumberTransferFiledHumanUiGuard,
    SchoolNumberTransferWorker,
    SchoolNumberTransferScheduler,
    // T3a (0553) + T3c: school A2P registrations. The Twilio REST client is READY only with HON_TWILIO_A2P_SUBMIT_APPROVED
    // exactly 'true' plus TWILIO_PRIMARY_CUSTOMER_PROFILE_SID and HON_TWILIO_A2P_NOTIFY_EMAIL; each submission also needs
    // an HQ owner's approval row (SUBMIT_APPROVED). Unset in production until David approves switching it on.
    { provide: TWILIO_A2P_CLIENT, useFactory: () => new TwilioRestA2pClient() },
    { provide: SCHOOL_A2P_STORE, useExisting: CommunicationWorkerDatabase },
    { provide: SCHOOL_A2P_SETUP, useFactory: () => ({ vault: () => twilioSubaccountVaultFromEnvironment() }) },
    SchoolA2pService,
    SchoolA2pReadHumanUiGuard,
    SchoolA2pRequestHumanUiGuard,
    SchoolA2pCancelHumanUiGuard,
    SchoolA2pWorker,
    SchoolA2pScheduler,
    CommunicationDispatcher,
    MissedCallTextBackDispatcher,
    SchoolBriefingDispatcher,
    ChadReplyDispatcher,
    ContactTaskEmailDispatcher,
    StaffAlertEmailDispatcher,
    StaffAlertTextDispatcher,
    AssistantActivityPurge,
    CommunicationDispatchScheduler,
    HqMessageWorkerDatabase,
    { provide: HQ_MESSAGE_WORKER_STORE, useExisting: HqMessageWorkerDatabase },
    HqMessageDispatcher,
    HqMessageDispatchScheduler,
    TestingEventService,
    TestingCandidateService,
    PromotionDecisionService,
    TestingCertificateService,
    TestingCertificateHumanUiGuard,
    TestingScorecardService,
    PromotionReadinessService,
    TestingScorecardHumanUiGuard,
    TestingRegistrationService,
    TestingRegistrationHumanUiGuard,
    ParentTestingStatusService,
    ParentTestingStatusReadGuard,
    ActionEngineService,
    InterfaceThemeService,
    AgentVoiceService,
    MembershipService,
    CrmLeadMembershipsService,
    MembershipDateRevisionService,
    MembershipPauseService,
    StudentImportService,
    PaperImportService,
    // 0388: the stand-in reads only the built-in sample pages. 0594: HON reads real photos on the AI team's route; no call is
    // made until HQ keeps a DOCUMENT_READING profile on an image model and the existing OpenRouter key and approval are set.
    { provide: PAPER_READER_RUNTIME, useFactory: () => new SyntheticPaperReader() },
    { provide: PAPER_VISION_RUNTIME, useFactory: () => new OpenRouterPaperVisionRuntime() },
    BillingImportService,
    HistoryImportService,
    SchoolWebsiteService,
    PublicSiteChatService, ChatWidgetSettingsService, ChatWidgetHumanUiGuard,
    WebsiteAiService,
    { provide: WEBSITE_PROVIDER_RUNTIME, useFactory: () => new OpenRouterWebsiteRuntime() },
    MerchAiService,
    { provide: MERCH_PROVIDER_RUNTIME, useFactory: () => new OpenRouterMerchRuntime() },
    CommerceReviewService,
    AlexPlanService,
    JordanFollowUpService,
    MarcusReviewService,
    ClaireKpiService,
    MayaRenewalService,
    ChadLeadPlanService,
    MayaCheckInService,
    AiAutoSendService,
    AiAdsService,
    { provide: COMMERCE_REVIEW_PROVIDER_RUNTIME, useFactory: () => new OpenRouterMerchRuntime(undefined, undefined, COMMERCE_REVIEW_TEXT_PROFILE) },
    { provide: ALEX_PLAN_PROVIDER_RUNTIME, useFactory: () => new OpenRouterMerchRuntime(undefined, undefined, ALEX_PLAN_TEXT_PROFILE) },
    { provide: JORDAN_FOLLOW_UP_PROVIDER_RUNTIME, useFactory: () => new OpenRouterMerchRuntime(undefined, undefined, JORDAN_FOLLOW_UP_TEXT_PROFILE) },
    { provide: MARCUS_REVIEW_PROVIDER_RUNTIME, useFactory: () => new OpenRouterMerchRuntime(undefined, undefined, MARCUS_REVIEW_TEXT_PROFILE) },
    { provide: CLAIRE_KPI_PROVIDER_RUNTIME, useFactory: () => new OpenRouterMerchRuntime(undefined, undefined, CLAIRE_KPI_TEXT_PROFILE) },
    { provide: MAYA_RENEWAL_PROVIDER_RUNTIME, useFactory: () => new OpenRouterMerchRuntime(undefined, undefined, MAYA_RENEWAL_TEXT_PROFILE) },
    { provide: CHAD_LEAD_PLAN_PROVIDER_RUNTIME, useFactory: () => new OpenRouterMerchRuntime(undefined, undefined, CHAD_LEAD_PLAN_TEXT_PROFILE) },
    { provide: MAYA_CHECK_IN_PROVIDER_RUNTIME, useFactory: () => new OpenRouterMerchRuntime(undefined, undefined, MAYA_CHECK_IN_TEXT_PROFILE) },
    { provide: RANK_CHART_PROVIDER_RUNTIME, useFactory: () => new OpenRouterMerchRuntime(undefined, undefined, RANK_CHART_TEXT_PROFILE) },
    CanvaService, CanvaReadGuard, CanvaStartGuard, CanvaFinishGuard, CanvaDisconnectGuard, CanvaSendGuard, CanvaExportGuard,
    { provide: CANVA_APP, useFactory: () => canvaAppFromEnvironment(process.env, undefined, line => console.log(`[canva] ${line}`)) },
    { provide: DESIGN_DRAFT_PROVIDER_RUNTIME, useFactory: () => new OpenRouterMerchRuntime(undefined, undefined, DESIGN_DRAFT_TEXT_PROFILE) },
    { provide: EMAIL_DRAFT_PROVIDER_RUNTIME, useFactory: () => new OpenRouterMerchRuntime(undefined, undefined, EMAIL_DRAFT_TEXT_PROFILE) },
    { provide: AI_AD_PROVIDER_RUNTIME, useFactory: () => new OpenRouterMerchRuntime(undefined, undefined, AI_AD_TEXT_PROFILE) },
    { provide: REVIEW_REPLY_PROVIDER_RUNTIME, useFactory: () => new OpenRouterMerchRuntime(undefined, undefined, REVIEW_REPLY_TEXT_PROFILE) },
    ConversationAiTestService,
    { provide: CONVERSATION_TEST_PROVIDER_RUNTIME, useFactory: () => new OpenRouterConversationTestRuntime() },
    SchoolOnboardingService,
    SchoolSupportService,
    CustomToolService,
    AutomationService, AutomationWorkerDatabase, AutomationEngineScheduler, AutomationActivateHumanUiGuard, AutomationPauseHumanUiGuard,
    AutomationReadHumanUiGuard, AutomationCreateHumanUiGuard, AutomationSaveHumanUiGuard, AutomationRestoreHumanUiGuard, AutomationArchiveHumanUiGuard,
    ContactTagAddHumanUiGuard, ContactTagRemoveHumanUiGuard, ContactTagLookupHumanUiGuard,
    SchoolSocialService,
    SchoolSocialPostsService,
    SchoolSocialInboxService,
    SchoolReviewsService,
    SchoolReviewRequestsService,
    SchoolGoogleLeadsService,
    SchoolSocialAdsService,
    SocialPostDispatcher,
    ClassSeriesService,
    CalendarCardsService,
    CalendarSettingsService,
    SchoolReportsService,
    SchoolContactsService,
    SchoolMergeValuesService,
    SchoolCheckoutContactLinkGuard,
    SchoolContactAdminService,
    SchoolContactFieldsService,
    PersonMembershipStartService,
    MonthlyGoalPlanService,
    SchoolMonthlyGoalsService,
    SchoolMonthlyGoalsReadHumanUiGuard,
    SchoolMonthlyGoalsSaveHumanUiGuard,
    AssistantOwnerService,
    AssistantConnectionsReadHumanUiGuard,
    AssistantSecretLinkHumanUiGuard,
    AssistantManageHumanUiGuard,
    AssistantConsentReadHumanUiGuard,
    AssistantConsentApproveHumanUiGuard,
    SchoolEventService,
    SchoolEventReadHumanUiGuard,
    SchoolEventSaveHumanUiGuard,
    SchoolEventStatusHumanUiGuard,
    SchoolEventBookingStatusHumanUiGuard,
    BookingTypeService,
    WalkInKioskService,
    WalkInKioskReadHumanUiGuard,
    WalkInKioskSettingsHumanUiGuard,
    WalkInKioskDeviceStartHumanUiGuard,
    WalkInKioskDeviceEndHumanUiGuard,
    WalkInKioskDeskPaidHumanUiGuard,
    BookingTypeReadHumanUiGuard,
    BookingTypeSaveHumanUiGuard,
    BookingTypeStatusHumanUiGuard,
    BookingTypeBookingStatusHumanUiGuard,
    ClassSeriesCreateHumanUiGuard,
    CalendarCardsReadHumanUiGuard,
    CalendarCardCreateHumanUiGuard,
    CalendarCardMoveHumanUiGuard,
    CalendarSettingsReadHumanUiGuard,
    CalendarBlockOutsReadHumanUiGuard,
    CalendarShareSettingsSaveHumanUiGuard,
    CalendarBlockOutAddHumanUiGuard,
    CalendarBlockOutRemoveHumanUiGuard,
    ShareCalendarSaveHumanUiGuard,
    ShareCalendarDeleteHumanUiGuard,
    ClassSeriesReviseHumanUiGuard,
    ClassSeriesOngoingHumanUiGuard,
    ClassSeriesTopUpHumanUiGuard,
    ClassSeriesEndHumanUiGuard,
    ClassSeriesFillHumanUiGuard,
    ClassSeriesReadHumanUiGuard,
    TuitionPaymentService,
    SimpleInvoiceService,
    SchoolPaymentService,
    SchoolPayMethodService,
    SchoolPayCardLinkService,
    SchoolPayAutopayService,
    SchoolPayChargeService,
    SchoolPayWebhookService,
    SchoolPayAutopayRunner,
    SchoolPayAutopayRunnerScheduler,
    { provide: SCHOOL_PAY_STRIPE_WEBHOOK_SECRET, useFactory: () => schoolPayStripeWebhookSecretFromEnvironment() },
    SchoolPayOnceService,
    { provide: SCHOOL_PAYMENT_ADAPTERS, useFactory: () => schoolPaymentAdaptersFromEnvironment() },
    { provide: SCHOOL_PAYMENT_VAULT, useFactory: () => schoolPaymentVaultForProcess() },
    SchoolPayReadHumanUiGuard, SchoolPayStartHumanUiGuard, SchoolPayOnboardingLinkHumanUiGuard, SchoolPayFinishHumanUiGuard,
    SchoolPayRefreshHumanUiGuard, SchoolPayDefaultHumanUiGuard, SchoolPayDisconnectHumanUiGuard,
    SchoolPayMethodsReadHumanUiGuard, SchoolPayCardLinksReadHumanUiGuard, SchoolPayCardLinkSendHumanUiGuard, SchoolPayExpiringReadHumanUiGuard, SchoolPayMethodSetupHumanUiGuard, SchoolPayMethodFinishHumanUiGuard, SchoolPayMethodSquareCardHumanUiGuard,
    SchoolPayMethodDefaultHumanUiGuard, SchoolPayMethodRemoveHumanUiGuard,
    SchoolPayAutopayReadHumanUiGuard, SchoolPayDiscountReadHumanUiGuard, SchoolPayDiscountSetHumanUiGuard, SchoolPayAutopayEnrollHumanUiGuard,
    SchoolPayAutopayMethodHumanUiGuard, SchoolPayAutopayStateHumanUiGuard, SchoolPayAutopayCancelHumanUiGuard, SchoolPayAutopayCycleHumanUiGuard,
    SchoolCheckoutService, PublicSchoolCheckoutService, SchoolCheckoutLinksHumanUiGuard, SchoolCheckoutOrdersReadHumanUiGuard, SchoolCheckoutReadHumanUiGuard, SchoolCheckoutSaveHumanUiGuard, SchoolCheckoutSettingsSaveHumanUiGuard,
    ShopifyService, ShopifyHumanGuard, { provide: SHOPIFY_APP, useFactory: () => shopifyAppFromEnvironment(process.env) },
    ShopifyWorkerDatabase, { provide: SHOPIFY_WORKER_STORE, useExisting: ShopifyWorkerDatabase }, ShopifyBackgroundSync, ShopifyBackgroundScheduler,
    MayaAtRiskService,
    MayaAtRiskReadHumanUiGuard,
    FindMoneyService,
    FindMoneyReadHumanUiGuard,
    SchoolBrandingService, SchoolBrandingReadHumanUiGuard, SchoolBrandingSaveHumanUiGuard,
    SchoolLocationService, SchoolLocationReadHumanUiGuard, SchoolLocationSaveHumanUiGuard,
    SchoolDemoDataService, SchoolDemoDataReadHumanUiGuard, SchoolDemoDataLoadHumanUiGuard, SchoolDemoDataRemoveHumanUiGuard,
    StaffShiftService, StaffShiftReadHumanUiGuard, StaffShiftSaveHumanUiGuard,
    StaffTimeService, StaffTimeReadHumanUiGuard, StaffTimePunchHumanUiGuard, StaffTimeEntrySaveHumanUiGuard, StaffTimesheetDecideHumanUiGuard,
    SchoolMediaService, MediaStorage, SchoolMediaReadHumanUiGuard, SchoolMediaUploadHumanUiGuard, SchoolMediaRenameHumanUiGuard, SchoolMediaDeleteHumanUiGuard,
    SchoolMediaVideoBeginHumanUiGuard, SchoolMediaVideoFinishHumanUiGuard, SchoolVideoCopyWorker, SchoolVideoCopyScheduler,
    SchoolBlastService, SchoolBlastReadHumanUiGuard, SchoolBlastSaveHumanUiGuard, SchoolBlastSendHumanUiGuard, SchoolBlastCancelHumanUiGuard,
    KaiJournalService, KaiJournalReadHumanUiGuard, KaiJournalSaveHumanUiGuard,
    CrmPipelineBoardService, CrmPipelineBoardReadHumanUiGuard, CrmLeadStageMoveHumanUiGuard, CrmPipelineStagesSaveHumanUiGuard,
    SchoolMembershipListService,
    SchoolMembershipListHumanUiGuard,
    CrmSchoolClockService,
    CrmSchoolClockHumanUiGuard,
    CrmAdultMembershipDraftService, CrmAdultMembershipDraftHumanUiGuard, CrmAdultMembershipPreparationHumanUiGuard, CrmAdultMembershipConfirmationHumanUiGuard, CrmAdultMembershipNoStoreGuard,
    MembershipPlanService, MembershipPlanCatalogHumanUiGuard, MembershipPlanCreateHumanUiGuard, MembershipPlanReviseHumanUiGuard, MembershipPlanSetupsHumanUiGuard, MembershipPlanCreateWithOptionsHumanUiGuard, MembershipPlanReviseWithOptionsHumanUiGuard, CrmAdultMembershipPlanOptionsHumanUiGuard, CrmAdultMembershipDraftFromPlanHumanUiGuard,
    GuardianChildEnrollmentService, CrmGuardianChildEnrollmentReadHumanUiGuard, CrmGuardianChildPayerDesignationHumanUiGuard, CrmGuardianChildAdditionHumanUiGuard, CrmGuardianChildMembershipDraftFromPlanHumanUiGuard,
    MembershipActivationHumanUiGuard,
    TuitionPaymentRecordHumanUiGuard,
    SimpleInvoiceCreateHumanUiGuard,
    InvoiceDeliveryRecordHumanUiGuard,
    TuitionPaymentVoidHumanUiGuard,
    TuitionReadHumanUiGuard,
    BillingAccountService,
    BillingAccountHumanUiGuard,
    InvoiceService,
    InvoiceHumanUiGuard,
    HqOnboardingService,
    HqAiProviderService,
    ZernioIntegrationService, ZernioHumanUiGuard,
    { provide: ZERNIO_RUNTIME, useFactory: () => new ZernioCredentialRuntime() },
    { provide: ZERNIO_SOCIAL_ADAPTER, useFactory: () => zernioSocialAdapterFactory() },
    { provide: HQ_ZERNIO_ADAPTER, useFactory: () => hqZernioAdapterFactory() },
    A2pPreparationService, A2pPreparationHumanGuard,
    {provide:A2P_WEBSITE_INSPECTOR,useFactory:()=>new UnavailableA2pWebsiteInspector()},
    HqEntitlementService,
    HqEntitlementHumanUiGuard,
    ChampionsClubService, ChampionsCommandGuard, ChampionsReadGuard,
    // Piece 4 of the HQ plan builder: a feature area the school's plan leaves out answers 403 PLAN_FEATURE_LOCKED.
    { provide: APP_INTERCEPTOR, useClass: SchoolPlanFeatureInterceptor },
    SaasBillingService, SaasCreativeWalletService, CreativeStudioService, CreativeLimitsService, SaasCommandGuard, SaasReadGuard, SaasPaymentsService, SaasSchoolBillingService, HqSupportService, HqMarketingService, HqAdConnectionsService, HqPlanPromotionsService, HqSchoolPlansService, HqCreativeService, HqCreativeMediaService, HqCreativeDesignsService, HqHonService, AiSpendPauseService, AiSchoolCostLimitService, AiExceptionAllowanceService, CreativeFreeSchoolService, AiUnknownResolutionService, AiSchoolUsageService, AiTeamReadinessService, HonConversationService, HonReplyService, HonConversationHumanUiGuard, StaffAlertsService, StaffAlertsHumanUiGuard, LanguagePreferencesService, LanguageReadGuard, LanguageCommandGuard, HqCommunicationsService, HqNumberService, HqBlastsService, HqTrialEmailsService, HqContactService, HqProspectsService, HonDemoService,
    // Real Stripe test mode only when both test credentials are configured; otherwise every call is refused.
    { provide: PAYMENT_PROVIDER_ADAPTER, useFactory: () => paymentProviderFromEnvironment() ?? new UnconfiguredPaymentProvider() },
    // 0230 schedule billing never selects a provider from environment. Only tests may override this deterministic boundary.
    { provide: SUBSCRIPTION_SCHEDULE_PROVIDER, useFactory: () => scheduleProviderFromEnvironment() ?? new UnconfiguredSubscriptionScheduleProvider() },
    HqOverviewService,
    HqSchoolDirectoryService,
    HqSchoolLifecycleService,
    HqSchoolLifecycleHumanGuard,
    HqSchoolVisitService,
    HqSchoolVisitHumanGuard,
  ],
})
export class AppModule {}
