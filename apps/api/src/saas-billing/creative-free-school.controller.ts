import { BadRequestException, Body, Controller, ForbiddenException, Get, Headers, HttpCode, Injectable, Post, Req, UseGuards } from '@nestjs/common';
import { SAAS_COMMANDS, saasUuid, validateCreativeFreeSchoolInput, validateCreativeFreeSchoolList, validateCreativeFreeSchoolReceipt } from '@hon/contracts';
import { HonIdentityGuard } from '../foundation/hon-identity.guard.js';
import type { HonRequest } from '../foundation/hon-identity.service.js';
import { SaasCommandGuard, SaasCommandName, SaasReadGuard } from './saas-billing.guards.js';
import { SaasBillingService } from './saas-billing.service.js';

function subject(req: HonRequest): string {
  if (!req.honIdentity) throw new ForbiddenException({ code: 'SAAS_FORBIDDEN' });
  return req.honIdentity.externalSubject;
}
function parse<T>(work: () => T): T {
  try { return work(); } catch { throw new BadRequestException({ code: 'INVALID_SAAS_INPUT' }); }
}

/**
 * 0726: Creative Studio on a free-access (HQ exception) school. The HQ owner chooses OFF, HQ_CREDITS (spend only credits HQ
 * grants) or HON_OWN (HON's own school, no credit limit). The database alone decides authority and whether the
 * school's exception is live; the browser never names the actor or the organization.
 */
@Injectable()
export class CreativeFreeSchoolService {
  constructor(private readonly billing: SaasBillingService) {}
  async list(subjectId: string) {
    return this.billing.call('readCreativeFreeSchools', [subjectId], validateCreativeFreeSchoolList);
  }
  async command(subjectId: string, body: unknown, key: unknown) {
    const [input, idempotencyKey] = parse(() => [validateCreativeFreeSchoolInput(body), saasUuid(key)] as const);
    return this.billing.call('commandCreativeFreeSchool', [subjectId, JSON.stringify(input), idempotencyKey], (v) => {
      const r = validateCreativeFreeSchoolReceipt(v);
      if (r.schoolId.toLowerCase() !== input.schoolId.toLowerCase() || r.mode !== input.mode) throw new Error('mismatch');
      return r;
    });
  }
}

@Controller('hq/creative/free-schools')
@UseGuards(HonIdentityGuard)
export class CreativeFreeSchoolHqController {
  constructor(private readonly schools: CreativeFreeSchoolService) {}
  @Get() @UseGuards(SaasReadGuard)
  async list(@Req() req: HonRequest) {
    return { data: await this.schools.list(subject(req)) };
  }
  @Post() @HttpCode(200) @UseGuards(SaasCommandGuard) @SaasCommandName(SAAS_COMMANDS.creativeFreeSchool)
  async command(@Req() req: HonRequest, @Body() body: unknown, @Headers('idempotency-key') key: string | undefined) {
    return { data: await this.schools.command(subject(req), body, key) };
  }
}
