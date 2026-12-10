import type { NextFunction, Request, Response } from 'express';
import { sharedPublicClientLimit, type PublicClientLimit } from '../schedule/public-client-limit.js';

const PATH = /^\/v1\/public\/design-tv\/[A-Za-z0-9_-]{43}(?:\/photos\/[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12})?$/;

/**
 * 0779 strict transport for the public lobby TV read /v1/public/design-tv/<token> (the web serves the page as /tv/<token>)
 * and the deck's photos (<token>/photos/<photoId>): GET only, no query string, no body, a per-client limit and a
 * fixed-memory process cap. A lobby TV asks again every two minutes and fetches only photos it does not have yet, so the
 * larger 'media' window fits several screens behind one address.
 */
export function publicDesignTvTransport(clients: PublicClientLimit = sharedPublicClientLimit()) {
  let start = Date.now(), reads = 0;
  return (req: Request, res: Response, next: NextFunction): void => {
    if (!/^\/v1\/public\/design-tv(?:\/|$)/i.test(req.path)) { next(); return; }
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    if (!['GET', 'HEAD'].includes(req.method) || req.originalUrl.includes('?') || !PATH.test(req.path)
      || req.headers['transfer-encoding'] !== undefined || Number(req.headers['content-length'] ?? 0) !== 0) {
      res.status(400).json({ result: 'INVALID' }); return;
    }
    if (Date.now() - start >= 60000) { start = Date.now(); reads = 0; }
    if (++reads > 6000) { res.setHeader('Retry-After', '60'); res.status(429).json({ result: 'RATE_LIMITED' }); return; }
    const wait = clients.admit('media', req.headers['x-forwarded-for']);
    if (wait) { res.setHeader('Retry-After', String(wait)); res.status(429).json({ result: 'RATE_LIMITED' }); return; }
    next();
  };
}
