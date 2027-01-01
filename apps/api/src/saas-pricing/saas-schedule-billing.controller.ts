import { Body, Controller, ForbiddenException, Get, Headers, HttpCode, Param, Post, Req, UseGuards } from '@nestjs/common';
import { SAAS_COMMANDS } from '@hon/contracts';
import { HonIdentityGuard } from '../foundation/hon-identity.guard.js';
import type { HonRequest } from '../foundation/hon-identity.service.js';
import { SaasCommandGuard, SaasCommandName, SaasReadGuard } from '../saas-billing/saas-billing.guards.js';
import { SaasScheduleBillingService } from './saas-schedule-billing.service.js';

const subject = (r: HonRequest) => { if (!r.honIdentity) throw new ForbiddenException({ code:'SAAS_FORBIDDEN' }); return r.honIdentity.externalSubject; };

@Controller('schools/:schoolId/hon-os-subscription-schedule-bindings') @UseGuards(HonIdentityGuard)
export class SaasScheduleBindingSchoolController {
  constructor(private readonly schedules: SaasScheduleBillingService) {}
  @Post() @HttpCode(200) @UseGuards(SaasCommandGuard) @SaasCommandName(SAAS_COMMANDS.startScheduleBinding)
  start(@Req() r: HonRequest,@Param('schoolId') school: string,@Body() body: unknown,@Headers('idempotency-key') key: string | undefined) {
    return this.schedules.start(subject(r),school,body,key).then(data => ({data}));
  }
  /** 0783: OFF, TEST or LIVE for a new subscription here; declared before ':bindingId' so the literal path wins. */
  @Get('checkout-mode') @UseGuards(SaasReadGuard)
  checkoutMode(@Req() r: HonRequest,@Param('schoolId') school: string) {
    return this.schedules.readCheckoutMode(subject(r),school).then(data => ({data}));
  }
  /** 0811: locations a new plan covers and each extra location's price; declared before ':bindingId'. */
  @Get('location-pricing') @UseGuards(SaasReadGuard)
  locationPricing(@Req() r: HonRequest,@Param('schoolId') school: string) {
    return this.schedules.readLocationPricing(subject(r),school).then(data => ({data}));
  }
  /** 0812: the organization's locations, the total after one more or one fewer, and recent changes; before ':bindingId'. */
  @Get('locations') @UseGuards(SaasReadGuard)
  locations(@Req() r: HonRequest,@Param('schoolId') school: string) {
    return this.schedules.readLocationChanges(subject(r),school).then(data => ({data}));
  }
  /** 0812: the owner adds or closes a location after confirming the new total. */
  @Post('locations') @HttpCode(200) @UseGuards(SaasCommandGuard) @SaasCommandName(SAAS_COMMANDS.changeLocations)
  changeLocations(@Req() r: HonRequest,@Param('schoolId') school: string,@Body() body: unknown,@Headers('idempotency-key') key: string | undefined) {
    return this.schedules.changeLocations(subject(r),school,body,key).then(data => ({data}));
  }
  /** 0812 "Check again": finish a location change still waiting on the provider (any person allowed to change locations). */
  @Post('locations/:changeId/resume') @HttpCode(200) @UseGuards(SaasCommandGuard) @SaasCommandName(SAAS_COMMANDS.changeLocations)
  resumeLocationChange(@Req() r: HonRequest,@Param('schoolId') school: string,@Param('changeId') change: string) {
    return this.schedules.resumeLocationChange(subject(r),school,change).then(data => ({data}));
  }
  /** 0828: the plan now, the cheaper plans it can move to at the next bill, and recent plan changes; before ':bindingId'. */
  @Get('plan') @UseGuards(SaasReadGuard)
  plan(@Req() r: HonRequest,@Param('schoolId') school: string) {
    return this.schedules.readPlanChanges(subject(r),school).then(data => ({data}));
  }
  /** 0828: the owner moves to a cheaper plan from the next bill after confirming the new total. */
  @Post('plan') @HttpCode(200) @UseGuards(SaasCommandGuard) @SaasCommandName(SAAS_COMMANDS.changePlan)
  changePlan(@Req() r: HonRequest,@Param('schoolId') school: string,@Body() body: unknown,@Headers('idempotency-key') key: string | undefined) {
    return this.schedules.changePlan(subject(r),school,body,key).then(data => ({data}));
  }
  /** 0828 "Check again": finish a plan change still waiting on the provider. */
  @Post('plan/:changeId/resume') @HttpCode(200) @UseGuards(SaasCommandGuard) @SaasCommandName(SAAS_COMMANDS.changePlan)
  resumePlanChange(@Req() r: HonRequest,@Param('schoolId') school: string,@Param('changeId') change: string) {
    return this.schedules.resumePlanChange(subject(r),school,change).then(data => ({data}));
  }
  /** 0709: the switch-to-lifetime quote; declared before ':bindingId' so the literal path wins. */
  @Get('lifetime-switch-quote') @UseGuards(SaasReadGuard)
  lifetimeSwitchQuote(@Req() r: HonRequest,@Param('schoolId') school: string) {
    return this.schedules.lifetimeSwitchQuote(subject(r),school).then(data => ({data}));
  }
  @Post('lifetime-switch') @HttpCode(200) @UseGuards(SaasCommandGuard) @SaasCommandName(SAAS_COMMANDS.startLifetimeSwitch)
  startLifetimeSwitch(@Req() r: HonRequest,@Param('schoolId') school: string,@Body() body: unknown,@Headers('idempotency-key') key: string | undefined) {
    return this.schedules.startLifetimeSwitch(subject(r),school,body,key).then(data => ({data}));
  }
  @Get(':bindingId') @UseGuards(SaasReadGuard)
  read(@Req() r: HonRequest,@Param('schoolId') school: string,@Param('bindingId') binding: string) {
    return this.schedules.read(subject(r),school,binding).then(data => ({data}));
  }
  @Post(':bindingId/cancel') @HttpCode(200) @UseGuards(SaasCommandGuard) @SaasCommandName(SAAS_COMMANDS.cancelScheduleBinding)
  cancel(@Req() r: HonRequest,@Param('schoolId') school: string,@Param('bindingId') binding: string,@Headers('idempotency-key') key: string | undefined) {
    return this.schedules.cancelBeforePayment(subject(r),school,binding,key).then(data => ({data}));
  }
}

@Controller('hq/saas/subscription-schedule-bindings') @UseGuards(HonIdentityGuard)
export class SaasScheduleBindingHqController {
  constructor(private readonly schedules: SaasScheduleBillingService) {}
  /** 0709: every switch to lifetime, newest first. */
  @Get('lifetime-switches') @UseGuards(SaasReadGuard)
  lifetimeSwitches(@Req() r: HonRequest) { return this.schedules.hqLifetimeSwitches(subject(r)).then(data => ({data})); }
  @Get(':bindingId') @UseGuards(SaasReadGuard)
  read(@Req() r: HonRequest,@Param('bindingId') binding: string) { return this.schedules.readHq(subject(r),binding).then(data => ({data})); }
  @Post(':bindingId/access-retry') @HttpCode(200) @UseGuards(SaasCommandGuard) @SaasCommandName(SAAS_COMMANDS.retryScheduleAccess)
  retryAccess(@Req() r: HonRequest,@Param('bindingId') binding: string,@Body() body: unknown,@Headers('idempotency-key') key: string | undefined) {
    return this.schedules.retryAccess(subject(r),binding,body,key).then(data => ({data}));
  }
  @Post(':bindingId/welcome-credit') @HttpCode(200) @UseGuards(SaasCommandGuard) @SaasCommandName(SAAS_COMMANDS.applyScheduleWelcomeCredit)
  applyWelcomeCredit(@Req() r: HonRequest,@Param('bindingId') binding: string,@Body() body: unknown,@Headers('idempotency-key') key: string | undefined) {
    return this.schedules.applyWelcomeCredit(subject(r),binding,body,key).then(data => ({data}));
  }
}

/** 0783: the HQ owner's switch for real payments on HON OS plans (starts OFF). Reads: owner or billing operator. */
@Controller('hq/saas/live-payments') @UseGuards(HonIdentityGuard)
export class SaasLivePaymentsHqController {
  constructor(private readonly schedules: SaasScheduleBillingService) {}
  @Get() @UseGuards(SaasReadGuard)
  read(@Req() r: HonRequest) { return this.schedules.readLiveProgram(subject(r)).then(data => ({data})); }
  @Post() @HttpCode(200) @UseGuards(SaasCommandGuard) @SaasCommandName(SAAS_COMMANDS.setLivePaymentProgram)
  set(@Req() r: HonRequest,@Body() body: unknown,@Headers('idempotency-key') key: string | undefined) {
    return this.schedules.setLiveProgram(subject(r),body,key).then(data => ({data}));
  }
}
