import { Body, Controller, Get, Headers, HttpCode, Injectable, Param, Post, Req, UseGuards, type CanActivate, type ExecutionContext } from '@nestjs/common';
import { POS_HUMAN_COMMAND } from '@hon/contracts';
import { assertSchoolAccountHumanRequest } from '../accounts/school-staff-invitation.controller.js';
import { HonIdentityGuard } from '../foundation/hon-identity.guard.js';
import type { HonRequest } from '../foundation/hon-identity.service.js';
import { SchoolPosService } from './school-pos.service.js';

/** 0612: same-origin human browser requests only, with their own command header for writes; never cached. */
@Injectable()
export class SchoolPosHumanGuard implements CanActivate {
  canActivate(c: ExecutionContext) { return assertSchoolAccountHumanRequest(c, POS_HUMAN_COMMAND); }
}

@Controller() @UseGuards(SchoolPosHumanGuard, HonIdentityGuard)
export class SchoolPosController {
  constructor(private readonly pos: SchoolPosService) {}
  @Get('school/schools/:schoolId/pos')
  read(@Req() r: HonRequest, @Param('schoolId') s: string) { return this.pos.read(r, s).then(data => ({ data })); }
  @Get('school/schools/:schoolId/pos/sales/:from/:to')
  sales(@Req() r: HonRequest, @Param('schoolId') s: string, @Param('from') f: string, @Param('to') t: string) { return this.pos.sales(r, s, f, t).then(data => ({ data })); }
  @Get('school/schools/:schoolId/pos/sale/:saleId')
  sale(@Req() r: HonRequest, @Param('schoolId') s: string, @Param('saleId') id: string) { return this.pos.sale(r, s, id).then(data => ({ data })); }
  @Post('school/pos/settings') @HttpCode(200)
  settings(@Req() r: HonRequest, @Body() b: unknown, @Headers('idempotency-key') k: string) { return this.pos.command(r, 'settings', b, k).then(data => ({ data })); }
  @Post('school/pos/items') @HttpCode(200)
  item(@Req() r: HonRequest, @Body() b: unknown, @Headers('idempotency-key') k: string) { return this.pos.command(r, 'item', b, k).then(data => ({ data })); }
  @Post('school/pos/stock') @HttpCode(200)
  stock(@Req() r: HonRequest, @Body() b: unknown, @Headers('idempotency-key') k: string) { return this.pos.command(r, 'stock', b, k).then(data => ({ data })); }
  @Post('school/pos/sales') @HttpCode(200)
  record(@Req() r: HonRequest, @Body() b: unknown, @Headers('idempotency-key') k: string) { return this.pos.command(r, 'record', b, k).then(data => ({ data })); }
  @Post('school/pos/refunds') @HttpCode(200)
  refund(@Req() r: HonRequest, @Body() b: unknown, @Headers('idempotency-key') k: string) { return this.pos.command(r, 'refund', b, k).then(data => ({ data })); }
  /** 0803: one contact's open bills at the register, and the tuition receipts for a date range. */
  @Get('school/schools/:schoolId/pos/tuition/:personId')
  tuition(@Req() r: HonRequest, @Param('schoolId') s: string, @Param('personId') p: string) { return this.pos.tuition(r, s, p).then(data => ({ data })); }
  @Get('school/schools/:schoolId/pos/tuition-payments/:from/:to')
  tuitionPayments(@Req() r: HonRequest, @Param('schoolId') s: string, @Param('from') f: string, @Param('to') t: string) { return this.pos.tuitionPayments(r, s, f, t).then(data => ({ data })); }
  /** 0803: record tuition taken at the desk against one open bill. */
  @Post('school/pos/tuition-payments') @HttpCode(200)
  recordTuition(@Req() r: HonRequest, @Body() b: unknown, @Headers('idempotency-key') k: string) { return this.pos.recordTuition(r, b, k).then(data => ({ data })); }
  /** 0803: give a receipt that has no contact its contact, once. */
  @Post('school/pos/assign') @HttpCode(200)
  assign(@Req() r: HonRequest, @Body() b: unknown, @Headers('idempotency-key') k: string) { return this.pos.assign(r, b, k).then(data => ({ data })); }
  /** 0613: a manager sends the waiting and failed Shopify stock changes again. */
  @Post('school/pos/shopify-stock') @HttpCode(200)
  shopifyStock(@Req() r: HonRequest, @Body() b: unknown) { return this.pos.resendShopifyStock(r, b).then(data => ({ data })); }
}
