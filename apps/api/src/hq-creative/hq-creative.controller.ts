import { BadRequestException, Body, Controller, ForbiddenException, Get, Headers, HttpCode, Param, Post, Req, Res, UseGuards } from '@nestjs/common';
import { SAAS_COMMANDS } from '@hon/contracts';
import { HonIdentityGuard } from '../foundation/hon-identity.guard.js';
import type { HonRequest } from '../foundation/hon-identity.service.js';
import { SaasCommandGuard, SaasCommandName, SaasReadGuard } from '../saas-billing/saas-billing.guards.js';
import { HqCreativeMediaService } from './hq-creative-media.service.js';
import { HqCreativeService } from './hq-creative.service.js';

function subject(req: HonRequest): string {
  if (!req.honIdentity) throw new ForbiddenException({ code: 'SAAS_FORBIDDEN' });
  return req.honIdentity.externalSubject;
}

/**
 * M2 HQ Creative Studio (0253): HON's own image and video requests for marketing HON OS, paid from the separate HQ credit
 * budget. HQ owner or HQ operator with hq.marketing.manage requests; hq.marketing.read reads; the HQ owner alone sets the
 * monthly cap and resolves held requests. No route chooses a provider, model or price, resends a provider call or touches
 * a school creative wallet.
 */
@Controller('hq/marketing/creative')
@UseGuards(HonIdentityGuard)
export class HqCreativeController {
  constructor(private readonly creative: HqCreativeService, private readonly media: HqCreativeMediaService) {}
  @Get() @UseGuards(SaasReadGuard)
  async studio(@Req() req: HonRequest) { return { data: await this.creative.studio(subject(req)) }; }
  @Get('generations/:generationId') @UseGuards(SaasReadGuard)
  async read(@Req() req: HonRequest, @Param('generationId') id: string) { return { data: await this.creative.read(subject(req), id) }; }
  @Post('generations') @HttpCode(200) @UseGuards(SaasCommandGuard) @SaasCommandName(SAAS_COMMANDS.createHqCreativeGeneration)
  async create(@Req() req: HonRequest, @Body() body: unknown, @Headers('idempotency-key') key: string | undefined) {
    return { data: await this.creative.create(subject(req), body, key) };
  }
  @Post('generations/:generationId/resolution') @HttpCode(200) @UseGuards(SaasCommandGuard) @SaasCommandName(SAAS_COMMANDS.resolveHqCreativeGeneration)
  async resolve(@Req() req: HonRequest, @Param('generationId') id: string, @Body() body: unknown, @Headers('idempotency-key') key: string | undefined) {
    return { data: await this.creative.resolve(subject(req), id, body, key) };
  }
  @Post('budget') @HttpCode(200) @UseGuards(SaasCommandGuard) @SaasCommandName(SAAS_COMMANDS.setHqCreativeBudget)
  async budget(@Req() req: HonRequest, @Body() body: unknown, @Headers('idempotency-key') key: string | undefined) {
    return { data: await this.creative.setBudget(subject(req), body, key) };
  }
  // 0723: HQ avatars (looks and talking videos).
  @Get('avatars') @UseGuards(SaasReadGuard)
  async avatars(@Req() req: HonRequest) { return { data: await this.creative.avatars(subject(req)) }; }
  @Get('avatars/:avatarId') @UseGuards(SaasReadGuard)
  async avatar(@Req() req: HonRequest, @Param('avatarId') id: string) { return { data: await this.creative.readAvatar(subject(req), id) }; }
  @Post('avatars') @HttpCode(200) @UseGuards(SaasCommandGuard) @SaasCommandName(SAAS_COMMANDS.createHqCreativeAvatar)
  async createAvatar(@Req() req: HonRequest, @Body() body: unknown, @Headers('idempotency-key') key: string | undefined) {
    return { data: await this.creative.createAvatar(subject(req), body, key) };
  }
  @Post('avatar-videos') @HttpCode(200) @UseGuards(SaasCommandGuard) @SaasCommandName(SAAS_COMMANDS.createHqCreativeAvatarVideo)
  async createAvatarVideo(@Req() req: HonRequest, @Body() body: unknown, @Headers('idempotency-key') key: string | undefined) {
    return { data: await this.creative.createAvatarVideo(subject(req), body, key) };
  }
  // 0725: digital twins (own photo + own voice with signed consent; only the person reads their media back; delete erases).
  @Get('twins') @UseGuards(SaasReadGuard)
  async twins(@Req() req: HonRequest) { return { data: await this.creative.twins(subject(req)) }; }
  @Get('twins/:twinId/media/:kind') @UseGuards(SaasReadGuard)
  async twinMedia(@Req() req: HonRequest, @Res({ passthrough: true }) res: { setHeader(name: string, value: string): void }, @Param('twinId') id: string, @Param('kind') kind: string) {
    res.setHeader('Cache-Control', 'private, no-store');
    return { data: await this.creative.twinMedia(subject(req), id, kind) };
  }
  @Post('twins') @HttpCode(200) @UseGuards(SaasCommandGuard) @SaasCommandName(SAAS_COMMANDS.saveHqCreativeTwin)
  async saveTwin(@Req() req: HonRequest, @Body() body: unknown, @Headers('idempotency-key') key: string | undefined) {
    return { data: await this.creative.saveTwin(subject(req), body, key) };
  }
  @Post('twins/:twinId/delete') @HttpCode(200) @UseGuards(SaasCommandGuard) @SaasCommandName(SAAS_COMMANDS.deleteHqCreativeTwin)
  async deleteTwin(@Req() req: HonRequest, @Param('twinId') id: string, @Body() body: unknown) {
    if (body === null || typeof body !== 'object' || Array.isArray(body) || Object.keys(body).length) throw new BadRequestException({ code: 'INVALID_SAAS_INPUT' });
    return { data: await this.creative.deleteTwin(subject(req), id) };
  }
  // 0718: stored provider results.
  @Get('assets/:assetId/view') @UseGuards(SaasReadGuard)
  async view(@Req() req: HonRequest, @Res({ passthrough: true }) res: { setHeader(name: string, value: string): void }, @Param('assetId') assetId: string) {
    res.setHeader('Cache-Control', 'private, no-store');
    return { data: await this.media.view(subject(req), assetId) };
  }
  @Post('assets/:assetId/delete') @HttpCode(200) @UseGuards(SaasCommandGuard) @SaasCommandName(SAAS_COMMANDS.deleteHqCreativeAsset)
  async remove(@Req() req: HonRequest, @Param('assetId') assetId: string, @Body() body: unknown) {
    return { data: await this.media.remove(subject(req), assetId, body) };
  }
  @Post('assets/:assetId/review') @HttpCode(200) @UseGuards(SaasCommandGuard) @SaasCommandName(SAAS_COMMANDS.reviewHqCreativeAsset)
  async review(@Req() req: HonRequest, @Param('assetId') assetId: string, @Body() body: unknown) {
    return { data: await this.media.review(subject(req), assetId, body) };
  }
}
