import { Body, Controller, Get, Headers, Injectable, Post, Req, Res } from '@nestjs/common';
import type { Response } from 'express';
import { validateHonDemoRequestInput, validateHonFounderSpots } from '@hon/contracts';
import { RuntimeDatabaseService } from '../foundation/runtime-database.service.js';
import { formSubmitter } from '../marketing/public-form.controller.js';

export type HonDemoResult = 'accepted' | 'invalid' | 'rate-limited' | 'unavailable';

/** The one site allowed to read the founder spots from a browser: HON_WEBSITE_ORIGIN, else https://myhonos.com. */
export function honWebsiteOrigin(env: Record<string, string | undefined> = process.env): string {
  const raw = env.HON_WEBSITE_ORIGIN?.trim() ?? '';
  try { const u = new URL(raw); if ((u.protocol === 'https:' || u.hostname === 'localhost') && u.origin === raw) return u.origin; } catch { /* default */ }
  return 'https://myhonos.com';
}

@Injectable()
export class HonDemoService {
  constructor(private readonly database: RuntimeDatabaseService) {}
  async submit(input: unknown, key: unknown, submitter: { ip: string | null; userAgent: string | null }): Promise<HonDemoResult> {
    if (typeof key !== 'string' || !/^[A-Za-z0-9_-]{16,100}$/.test(key)) return 'invalid';
    try { validateHonDemoRequestInput(input); if (Buffer.byteLength(JSON.stringify(input)) > 4096) return 'invalid'; }
    catch { return 'invalid'; }
    try {
      const r = await this.database.submitHonDemoRequest(input as object, key, submitter);
      return r === 'accepted' || r === 'invalid' || r === 'rate-limited' ? r : 'unavailable';
    } catch { return 'unavailable'; } // Never pass PostgreSQL detail or the person's details back.
  }
  async spots() { return validateHonFounderSpots(await this.database.readHonFounderSpots()); }
}

/**
 * 0775 public, no sign-in. POST demo-requests: the myhonos.com book-a-demo form (served by the app at /demo, same origin).
 * GET founder-spots: capacity and spots left, readable by the marketing site only (GET, no credentials), cached one minute.
 */
@Controller('public/hon')
export class PublicHonDemoController {
  constructor(private readonly demo: HonDemoService) {}
  @Post('demo-requests')
  async submit(@Body() input: unknown, @Headers('idempotency-key') key: string, @Req() req: { headers: Record<string, string | string[] | undefined> }, @Res() res: Response) {
    const result = await this.demo.submit(input, key, formSubmitter(req.headers));
    res.setHeader('Cache-Control', 'no-store');
    if (result === 'rate-limited') res.setHeader('Retry-After', '3600');
    return res.status(result === 'accepted' ? 202 : result === 'invalid' ? 400 : result === 'rate-limited' ? 429 : 503).json({ result });
  }
  @Get('founder-spots')
  async spots(@Res() res: Response) {
    res.setHeader('Access-Control-Allow-Origin', honWebsiteOrigin());
    res.setHeader('Vary', 'Origin');
    try {
      const data = await this.demo.spots();
      res.setHeader('Cache-Control', 'public, max-age=60');
      return res.status(200).json({ data });
    } catch {
      res.setHeader('Cache-Control', 'no-store');
      return res.status(503).json({ result: 'unavailable' });
    }
  }
}
