import { Body, Controller, Get, Headers, Injectable, Param, Post, Res } from '@nestjs/common';
import { createHash, randomBytes } from 'node:crypto';
import { raw, type NextFunction, type Request, type Response } from 'express';
import { chatWidgetKeyOk, validateWebsiteChatSend, validateWebsiteChatStart, verifyChatWidgetFace, verifyWebsiteChatView, WEBSITE_CHAT_TOKEN, websiteSlugOk, type ChatWidgetFace, type WebsiteChatResult } from '@hon/contracts';
import { parsePublicFormJson } from '../marketing/public-form-transport.js';
import { RuntimeDatabaseService } from '../foundation/runtime-database.service.js';

/**
 * 0733 website chat bubble (docs/architecture/SCHOOL_WEBSITE_CHAT.md). Three public calls, no session, no cookies:
 *   POST /v1/public/site-chat/<slug>/start      {name, email?, mobile?, message, clientMessageId}  -> started + token
 *   POST /v1/public/site-chat/<slug>/messages   {message, clientMessageId}  with X-Hon-Chat-Token
 *   GET  /v1/public/site-chat/<slug>/messages   with X-Hon-Chat-Token
 * The token is 32 random bytes made here; the database keeps only its SHA-256 hash.
 * 0781 the chat bubble on a school's own website, the same calls under its public code, plus what the bubble shows first:
 *   GET  /v1/public/chat-widget/<code>/face     -> school name, heading, greeting (or unavailable)
 *   POST /v1/public/chat-widget/<code>/start, POST|GET /v1/public/chat-widget/<code>/messages
 */
const PATH = /^\/v1\/public\/site-chat\/([a-z0-9][a-z0-9-]{1,46}[a-z0-9])\/(start|messages)$/;
const WIDGET_PATH = /^\/v1\/public\/chat-widget\/([0-9a-f]{48})\/(face|start|messages)$/;
export function publicSiteChatTransport() {
  const parser = raw({ type: () => true, limit: 4096, inflate: false });
  let start = Date.now(), writes = 0, reads = 0;
  return (req: Request, res: Response, next: NextFunction): void => {
    if (!/^\/v1\/public\/(?:site-chat|chat-widget)(?:\/|$)/i.test(req.path)) { next(); return; }
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    const match = PATH.exec(req.path) ?? WIDGET_PATH.exec(req.path);
    if (req.originalUrl.includes('?') || !match) { res.status(400).json({ result: 'invalid' }); return; }
    if (Date.now() - start >= 60000) { start = Date.now(); writes = 0; reads = 0; }
    // Fixed memory, not an IP limiter: the per-school, per-visitor and per-chat limits are enforced in SQL.
    if (req.method === 'GET') {
      if ((match[2] !== 'messages' && match[2] !== 'face') || req.headers['transfer-encoding'] !== undefined || Number(req.headers['content-length'] ?? 0) !== 0) { res.status(400).json({ result: 'invalid' }); return; }
      if (++reads > 6000) { res.setHeader('Retry-After', '60'); res.status(429).json({ result: 'rate-limited' }); return; }
      next(); return;
    }
    if (req.method !== 'POST' || match[2] === 'face') { res.status(400).json({ result: 'invalid' }); return; }
    if (++writes > 600) { res.setHeader('Retry-After', '60'); res.status(429).json({ result: 'rate-limited' }); return; }
    if (!/^application\/json(?:\s*;\s*charset=utf-8)?$/i.test(req.headers['content-type'] ?? '')
      || (req.headers['content-encoding'] !== undefined && req.headers['content-encoding'] !== 'identity')) { res.status(400).json({ result: 'invalid' }); return; }
    parser(req, res, error => {
      if (error) { res.status(400).json({ result: 'invalid' }); return; }
      try { req.body = parsePublicFormJson(req.body as Buffer); }
      catch { res.status(400).json({ result: 'invalid' }); return; }
      next();
    });
  };
}

type DbChat = { result?: unknown; visitorName?: unknown; messages?: unknown };
const STATUS: Record<WebsiteChatResult['result'], number> = { started: 201, ok: 200, invalid: 400, unavailable: 404, gone: 410, 'rate-limited': 429 };

@Injectable()
export class PublicSiteChatService {
  constructor(private readonly database: RuntimeDatabaseService) {}
  private static hash(token: string): Buffer { return createHash('sha256').update(Buffer.from(token, 'base64url')).digest(); }
  private static token(value: unknown): Buffer | null {
    return typeof value === 'string' && WEBSITE_CHAT_TOKEN.test(value) ? PublicSiteChatService.hash(value) : null;
  }
  private static answer(row: DbChat, token?: string): WebsiteChatResult {
    switch (row.result) {
      case 'STARTED': return { result: 'started', token: token!, chat: verifyWebsiteChatView({ visitorName: row.visitorName, messages: row.messages }) };
      case 'OK': case 'RECORDED': case 'REPLAYED': return { result: 'ok', chat: verifyWebsiteChatView({ visitorName: row.visitorName, messages: row.messages }) };
      case 'GONE': return { result: 'gone' };
      case 'RATE_LIMITED': return { result: 'rate-limited' };
      default: return { result: 'unavailable' };
    }
  }
  async start(slug: string, input: unknown): Promise<WebsiteChatResult> {
    if (!websiteSlugOk(slug) || !input || typeof input !== 'object' || Array.isArray(input)) return { result: 'invalid' };
    // A filled-in hidden "website" field is a bot.
    const { website, ...rest } = input as Record<string, unknown>;
    if (website !== undefined && website !== '') return { result: 'invalid' };
    let body;
    try { body = validateWebsiteChatStart(rest); } catch { return { result: 'invalid' }; }
    const token = randomBytes(32).toString('base64url');
    try { return PublicSiteChatService.answer(await this.database.startSchoolWebChat(slug, body, PublicSiteChatService.hash(token)) as DbChat, token); }
    catch { return { result: 'unavailable' }; } // Never pass PostgreSQL details, the message or the token on.
  }
  async send(slug: string, tokenHeader: unknown, input: unknown): Promise<WebsiteChatResult> {
    const hash = PublicSiteChatService.token(tokenHeader);
    if (!websiteSlugOk(slug) || !hash) return { result: 'invalid' };
    let body;
    try { body = validateWebsiteChatSend(input); } catch { return { result: 'invalid' }; }
    try { return PublicSiteChatService.answer(await this.database.sendSchoolWebChat(slug, hash, body) as DbChat); }
    catch { return { result: 'unavailable' }; }
  }
  /** 0781: the school's own-website bubble, by its public code. Same answers and token model as a HON website chat. */
  async widgetFace(key: string): Promise<ChatWidgetFace> {
    if (!chatWidgetKeyOk(key)) return { result: 'invalid' };
    try {
      const row = await this.database.readChatWidgetFace(key) as { result?: unknown; schoolName?: unknown; heading?: unknown; greeting?: unknown };
      return row.result === 'OK' ? verifyChatWidgetFace({ result: 'ok', schoolName: row.schoolName, heading: row.heading, greeting: row.greeting }) : { result: 'unavailable' };
    } catch { return { result: 'unavailable' }; }
  }
  async widgetStart(key: string, input: unknown): Promise<WebsiteChatResult> {
    if (!chatWidgetKeyOk(key) || !input || typeof input !== 'object' || Array.isArray(input)) return { result: 'invalid' };
    const { website, ...rest } = input as Record<string, unknown>;
    if (website !== undefined && website !== '') return { result: 'invalid' };
    let body;
    try { body = validateWebsiteChatStart(rest); } catch { return { result: 'invalid' }; }
    const token = randomBytes(32).toString('base64url');
    try { return PublicSiteChatService.answer(await this.database.startChatWidgetChat(key, body, PublicSiteChatService.hash(token)) as DbChat, token); }
    catch { return { result: 'unavailable' }; }
  }
  async widgetSend(key: string, tokenHeader: unknown, input: unknown): Promise<WebsiteChatResult> {
    const hash = PublicSiteChatService.token(tokenHeader);
    if (!chatWidgetKeyOk(key) || !hash) return { result: 'invalid' };
    let body;
    try { body = validateWebsiteChatSend(input); } catch { return { result: 'invalid' }; }
    try { return PublicSiteChatService.answer(await this.database.sendChatWidgetChat(key, hash, body) as DbChat); }
    catch { return { result: 'unavailable' }; }
  }
  async widgetRead(key: string, tokenHeader: unknown): Promise<WebsiteChatResult> {
    const hash = PublicSiteChatService.token(tokenHeader);
    if (!chatWidgetKeyOk(key) || !hash) return { result: 'invalid' };
    try { return PublicSiteChatService.answer(await this.database.readChatWidgetChat(key, hash) as DbChat); }
    catch { return { result: 'unavailable' }; }
  }
  async read(slug: string, tokenHeader: unknown): Promise<WebsiteChatResult> {
    const hash = PublicSiteChatService.token(tokenHeader);
    if (!websiteSlugOk(slug) || !hash) return { result: 'invalid' };
    try { return PublicSiteChatService.answer(await this.database.readSchoolWebChat(slug, hash) as DbChat); }
    catch { return { result: 'unavailable' }; }
  }
}

@Controller('public/site-chat')
export class PublicSiteChatController {
  constructor(private readonly chats: PublicSiteChatService) {}
  private static reply(res: Response, out: WebsiteChatResult) {
    if (out.result === 'rate-limited') res.setHeader('Retry-After', '60');
    return res.status(STATUS[out.result]).json(out);
  }
  @Post(':slug/start')
  async start(@Param('slug') slug: string, @Body() input: unknown, @Res() res: Response) { return PublicSiteChatController.reply(res, await this.chats.start(slug, input)); }
  @Post(':slug/messages')
  async send(@Param('slug') slug: string, @Headers('x-hon-chat-token') token: unknown, @Body() input: unknown, @Res() res: Response) {
    return PublicSiteChatController.reply(res, await this.chats.send(slug, token, input));
  }
  @Get(':slug/messages')
  async read(@Param('slug') slug: string, @Headers('x-hon-chat-token') token: unknown, @Res() res: Response) {
    return PublicSiteChatController.reply(res, await this.chats.read(slug, token));
  }
}

@Controller('public/chat-widget')
export class PublicChatWidgetController {
  constructor(private readonly chats: PublicSiteChatService) {}
  private static reply(res: Response, out: WebsiteChatResult) {
    if (out.result === 'rate-limited') res.setHeader('Retry-After', '60');
    return res.status(STATUS[out.result]).json(out);
  }
  @Get(':key/face')
  async face(@Param('key') key: string, @Res() res: Response) {
    const out = await this.chats.widgetFace(key);
    return res.status(out.result === 'ok' ? 200 : out.result === 'invalid' ? 400 : 404).json(out);
  }
  @Post(':key/start')
  async start(@Param('key') key: string, @Body() input: unknown, @Res() res: Response) { return PublicChatWidgetController.reply(res, await this.chats.widgetStart(key, input)); }
  @Post(':key/messages')
  async send(@Param('key') key: string, @Headers('x-hon-chat-token') token: unknown, @Body() input: unknown, @Res() res: Response) {
    return PublicChatWidgetController.reply(res, await this.chats.widgetSend(key, token, input));
  }
  @Get(':key/messages')
  async read(@Param('key') key: string, @Headers('x-hon-chat-token') token: unknown, @Res() res: Response) {
    return PublicChatWidgetController.reply(res, await this.chats.widgetRead(key, token));
  }
}
