import { BadRequestException, Body, CanActivate, ConflictException, Controller, ExecutionContext, ForbiddenException, Get, Header, Headers, HttpCode, Injectable, Param, ParseUUIDPipe, Post, Req, ServiceUnavailableException, UseGuards } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';
import { raw } from 'express';
import { configuredPublicOrigin } from '@hon/auth';
import { CANVA_COMMANDS, CANVA_IMPORT_TYPES, CANVA_LIMITS, validateCanvaFinish, type CanvaImportType } from '@hon/contracts';
import { HonIdentityGuard } from '../../foundation/hon-identity.guard.js';
import type { HonRequest } from '../../foundation/hon-identity.service.js';
import { RuntimeDatabaseService } from '../../foundation/runtime-database.service.js';
import { MembershipActivationHumanUiGuard } from '../../billing/membership-activation-human-ui.guard.js';
import { CanvaService, type CanvaContext } from './canva.service.js';

@Injectable() export class CanvaReadGuard extends MembershipActivationHumanUiGuard { protected override readonly command: string = CANVA_COMMANDS.read; }
@Injectable() export class CanvaStartGuard extends MembershipActivationHumanUiGuard { protected override readonly command: string = CANVA_COMMANDS.start; }
@Injectable() export class CanvaFinishGuard extends MembershipActivationHumanUiGuard { protected override readonly command: string = CANVA_COMMANDS.finish; }
@Injectable() export class CanvaDisconnectGuard extends MembershipActivationHumanUiGuard { protected override readonly command: string = CANVA_COMMANDS.disconnect; }
@Injectable() export class CanvaExportGuard extends MembershipActivationHumanUiGuard { protected override readonly command: string = CANVA_COMMANDS.export; }

const SEND_PATH = /^\/v1\/organizations\/[0-9a-f-]{36}\/schools\/[0-9a-f-]{36}\/creative-studio\/canva\/designs\/[0-9a-f-]{36}\/send$/i;
const type = (req: { headers: Record<string, unknown> }) => String(req.headers['content-type'] ?? '').split(';')[0]!.trim().toLowerCase();
const refusedHeaders = ['x-hon-source', 'x-hon-action-request-id', 'x-hon-delegated-by-principal-id'];

/** The send body is a file, not JSON: same browser rules (same origin, the send command, a cookie), a PDF or PPTX only. */
@Injectable() export class CanvaSendGuard implements CanActivate {
  canActivate(context: ExecutionContext): boolean {
    const request = context.switchToHttp().getRequest<Request>();
    let origin: string | undefined;
    try { origin = configuredPublicOrigin(process.env); } catch { /* fail closed */ }
    if (!origin) throw new ServiceUnavailableException({ code: 'HUMAN_UI_ORIGIN_NOT_CONFIGURED' });
    if (request.method !== 'POST' || request.headers.origin !== origin || request.headers['x-hon-human-command'] !== CANVA_COMMANDS.send || !request.headers.cookie
      || (request.headers['sec-fetch-site'] !== undefined && request.headers['sec-fetch-site'] !== 'same-origin')
      || refusedHeaders.some(k => request.headers[k] !== undefined) || !(CANVA_IMPORT_TYPES as readonly string[]).includes(type(request))) {
      throw new ForbiddenException({ code: 'HUMAN_UI_REQUIRED' });
    }
    return true;
  }
}

/**
 * The send transport: only POST .../creative-studio/canva/designs/:id/send, a PDF or PPTX body of at most 20 MiB, not
 * compressed, from the configured origin with the send command and a cookie, two in flight per process, and the body must
 * arrive within two minutes. Everything else on that path is refused before the body is read.
 */
export function canvaSendTransport(env: Record<string, string | undefined> = process.env, bodyMs = 120_000) {
  const parser = raw({ type: () => true, limit: CANVA_LIMITS.fileBytes, inflate: false });
  let inFlight = 0;
  return (req: Request, res: Response, next: NextFunction): void => {
    if (!/\/creative-studio\/canva\/designs\/[^/]+\/send\/?$/i.test(req.path)) { next(); return; }
    res.setHeader('Cache-Control', 'private, no-store');
    const length = Number(req.headers['content-length']);
    if (req.method !== 'POST' || !SEND_PATH.test(req.path) || req.originalUrl.includes('?') || !(CANVA_IMPORT_TYPES as readonly string[]).includes(type(req))
      || req.headers['content-encoding'] !== undefined || req.headers['transfer-encoding'] !== undefined || !Number.isSafeInteger(length) || length < 1) {
      res.status(400).json({ code: 'VALIDATION_FAILED' }); return;
    }
    if (length > CANVA_LIMITS.fileBytes) { res.status(413).json({ code: 'CANVA_FILE_TOO_LARGE', detail: 'A design file can be at most 20 MB.' }); return; }
    let origin: string | undefined;
    try { origin = configuredPublicOrigin(env); } catch { /* fail closed */ }
    if (!origin || req.headers.origin !== origin || req.headers['x-hon-human-command'] !== CANVA_COMMANDS.send || !req.headers.cookie) {
      res.status(403).json({ code: 'HUMAN_UI_REQUIRED' }); return;
    }
    if (inFlight >= CANVA_LIMITS.sendsInFlight) { res.setHeader('Retry-After', '5'); res.status(503).json({ code: 'CANVA_BUSY', detail: 'Other designs are being sent. Try again in a moment.' }); return; }
    inFlight += 1;
    let released = false;
    const deadline = setTimeout(() => { req.destroy(); }, bodyMs);
    deadline.unref?.();
    const release = () => { if (!released) { released = true; inFlight -= 1; clearTimeout(deadline); } };
    res.on('finish', release); res.on('close', release);
    parser(req, res, (error?: unknown) => {
      if (error) {
        const status = (error as { status?: number }).status === 413 ? 413 : 400;
        res.status(status).json({ code: status === 413 ? 'CANVA_FILE_TOO_LARGE' : 'VALIDATION_FAILED' }); return;
      }
      if (!Buffer.isBuffer(req.body) || req.body.length !== length) { res.status(400).json({ code: 'VALIDATION_FAILED' }); return; }
      clearTimeout(deadline);
      next();
    });
  };
}

/** The design name for Canva, percent-encoded in X-HON-Design-Title (at most 50 characters), or "HON design". */
export function canvaTitle(header: unknown): string {
  if (typeof header !== 'string' || header.length > 600) return 'HON design';
  let text: string;
  try { text = decodeURIComponent(header); } catch { return 'HON design'; }
  // eslint-disable-next-line no-control-regex
  const clean = [...text.replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim()].slice(0, CANVA_LIMITS.title).join('').trim();
  return clean || 'HON design';
}

/**
 * Open in Canva (0721, C1a), under Creative Studio. The school in the path is never authority: the scope comes from the
 * verified session (creative.design.manage at this school) and the database re-proves it on every call.
 */
@Controller('organizations/:organizationId/schools/:schoolId/creative-studio/canva')
@UseGuards(HonIdentityGuard)
export class CanvaController {
  constructor(private readonly database: RuntimeDatabaseService, private readonly canva: CanvaService) {}

  @Get() @UseGuards(CanvaReadGuard) @Header('Cache-Control', 'private, no-store') @Header('Referrer-Policy', 'no-referrer')
  async status(@Param('organizationId', new ParseUUIDPipe()) o: string, @Param('schoolId', new ParseUUIDPipe()) s: string, @Headers('idempotency-key') k: string | undefined, @Req() r: HonRequest) {
    if (k !== undefined) throw new ConflictException({ code: 'IDEMPOTENCY_KEY_NOT_ACCEPTED' });
    const query = (r as unknown as Request).query ?? {}, keys = Object.keys(query);
    if (keys.some(key => key !== 'designId') || (keys.length && typeof query.designId !== 'string')) throw new BadRequestException({ code: 'CANVA_INVALID' });
    const context = await this.context(r, o, s);
    return { data: await this.canva.status(context, keys.length ? String(query.designId).toLowerCase() : null), meta: this.meta(context) };
  }
  @Post('connect/start') @HttpCode(200) @UseGuards(CanvaStartGuard) @Header('Cache-Control', 'private, no-store') @Header('Referrer-Policy', 'no-referrer')
  async start(@Param('organizationId', new ParseUUIDPipe()) o: string, @Param('schoolId', new ParseUUIDPipe()) s: string, @Body() input: unknown, @Req() r: HonRequest) {
    this.empty(input);
    const context = await this.context(r, o, s);
    return { data: await this.canva.start(context), meta: this.meta(context) };
  }
  @Post('connect/finish') @HttpCode(200) @UseGuards(CanvaFinishGuard) @Header('Cache-Control', 'private, no-store') @Header('Referrer-Policy', 'no-referrer')
  async finish(@Param('organizationId', new ParseUUIDPipe()) o: string, @Param('schoolId', new ParseUUIDPipe()) s: string, @Body() input: unknown, @Req() r: HonRequest) {
    let callback;
    try { callback = validateCanvaFinish(input); } catch { throw new BadRequestException({ code: 'CANVA_INVALID' }); }
    const context = await this.context(r, o, s);
    return { data: await this.canva.finish(context, callback), meta: this.meta(context) };
  }
  @Post('disconnect') @HttpCode(200) @UseGuards(CanvaDisconnectGuard) @Header('Cache-Control', 'private, no-store')
  async disconnect(@Param('organizationId', new ParseUUIDPipe()) o: string, @Param('schoolId', new ParseUUIDPipe()) s: string, @Body() input: unknown, @Req() r: HonRequest) {
    this.empty(input);
    const context = await this.context(r, o, s);
    return { data: await this.canva.disconnect(context), meta: this.meta(context) };
  }
  @Post('designs/:designId/send') @HttpCode(200) @UseGuards(CanvaSendGuard) @Header('Cache-Control', 'private, no-store') @Header('Referrer-Policy', 'no-referrer')
  async send(@Param('organizationId', new ParseUUIDPipe()) o: string, @Param('schoolId', new ParseUUIDPipe()) s: string, @Param('designId', new ParseUUIDPipe()) designId: string,
    @Headers('x-hon-design-version') version: string | undefined, @Headers('x-hon-design-title') title: string | undefined, @Req() r: HonRequest) {
    const file = (r as unknown as Request).body as unknown;
    if (!Buffer.isBuffer(file) || typeof version !== 'string' || !/^[1-9][0-9]{0,8}$/.test(version)) throw new BadRequestException({ code: 'CANVA_INVALID' });
    const context = await this.context(r, o, s);
    return { data: await this.canva.send(context, { designId: designId.toLowerCase(), designVersion: Number(version), type: type(r as unknown as Request) as CanvaImportType, file, title: canvaTitle(title) }), meta: this.meta(context) };
  }
  @Post('links/:linkId/export') @HttpCode(200) @UseGuards(CanvaExportGuard) @Header('Cache-Control', 'private, no-store') @Header('Referrer-Policy', 'no-referrer')
  async export(@Param('organizationId', new ParseUUIDPipe()) o: string, @Param('schoolId', new ParseUUIDPipe()) s: string, @Param('linkId', new ParseUUIDPipe()) linkId: string,
    @Body() input: unknown, @Req() r: HonRequest) {
    const format = input && typeof input === 'object' && !Array.isArray(input) && Object.keys(input).join(',') === 'format' ? (input as { format: unknown }).format : null;
    if (format !== 'pdf' && format !== 'png') throw new BadRequestException({ code: 'CANVA_INVALID' });
    const context = await this.context(r, o, s);
    return { data: await this.canva.export(context, linkId.toLowerCase(), format), meta: this.meta(context) };
  }

  private empty(input: unknown): void {
    if (input !== undefined && input !== null && !(typeof input === 'object' && !Array.isArray(input) && Object.keys(input).length === 0)) throw new BadRequestException({ code: 'CANVA_INVALID' });
  }
  private meta(context: CanvaContext) { return { requestId: context.requestId, correlationId: context.correlationId }; }
  private async context(request: HonRequest, organizationId: string, schoolId: string): Promise<CanvaContext> {
    if (!request.honIdentity) throw new ForbiddenException({ code: 'IDENTITY_REQUIRED' });
    const scope = await this.database.resolveAuthorizedScope(request.honIdentity.externalSubject, schoolId, 'creative.design.manage');
    if (!scope || scope.organizationId.toLowerCase() !== organizationId.toLowerCase() || scope.schoolId.toLowerCase() !== schoolId.toLowerCase()) {
      throw new ForbiddenException({ code: 'CANVA_SCOPE_DENIED' });
    }
    const requestId = randomUUID();
    return { ...scope, principalType: 'HUMAN_USER', requestId, correlationId: requestId, idempotencyKey: '', source: 'HUMAN_UI', externalSubject: request.honIdentity.externalSubject };
  }
}
