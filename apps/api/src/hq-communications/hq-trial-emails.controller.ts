import { Body, Controller, ForbiddenException, Get, Headers, HttpCode, Post, Req, UseGuards } from '@nestjs/common';
import { SAAS_COMMANDS } from '@hon/contracts';
import { HonIdentityGuard } from '../foundation/hon-identity.guard.js';
import type { HonRequest } from '../foundation/hon-identity.service.js';
import { SaasCommandGuard, SaasCommandName, SaasReadGuard } from '../saas-billing/saas-billing.guards.js';
import { HqTrialEmailsService } from './hq-trial-emails.service.js';

function subject(req: HonRequest): string {
  if (!req.honIdentity) throw new ForbiddenException({ code: 'SAAS_FORBIDDEN' });
  return req.honIdentity.externalSubject;
}

/** TE1 (0744) the HQ trial emails switch, previews and recent records. Who may read or switch is decided in the database. */
@Controller('hq/communications/trial-emails')
@UseGuards(HonIdentityGuard)
export class HqTrialEmailsController {
  constructor(private readonly trialEmails: HqTrialEmailsService) {}
  @Get() @UseGuards(SaasReadGuard)
  async read(@Req() req: HonRequest) { return { data: await this.trialEmails.read(subject(req)) }; }
  @Post() @HttpCode(200) @UseGuards(SaasCommandGuard) @SaasCommandName(SAAS_COMMANDS.setHqTrialEmails)
  async set(@Req() req: HonRequest, @Body() body: unknown, @Headers('idempotency-key') key: string | undefined) {
    return { data: await this.trialEmails.set(subject(req), body, key) };
  }
}
