import type { NextConfig } from 'next';
import { assertWebStartupConfiguration } from './src/server/web-startup';

/** 0769: the AI assistant consent page (and the /oauth/authorize step before it) can never be shown inside another site's frame. */
export const ASSISTANT_CONSENT_FRAME_HEADERS = [
  { key: 'Content-Security-Policy', value: "frame-ancestors 'none'" },
  { key: 'X-Frame-Options', value: 'DENY' },
];

/**
 * Backlog #4: only the pages made to sit on a school's own website may be framed by other sites: /embed/* (a lead form or
 * the chat bubble, placed by embed.js) and /calendars/* (the class calendar, whose "Copy embed code" in Calendar settings
 * hands out an iframe). Every other page may be framed only by HON itself, so no outside page can overlay the staff app.
 */
export const FRAMEABLE_SOURCES = ['/embed/:path*', '/calendars/:path*'] as const;
export const EMBED_FRAME_HEADERS = [{ key: 'Content-Security-Policy', value: 'frame-ancestors *' }];
export const SAME_ORIGIN_FRAME_HEADERS = [
  { key: 'Content-Security-Policy', value: "frame-ancestors 'self'" },
  { key: 'X-Frame-Options', value: 'SAMEORIGIN' },
];
export const NOT_EMBED_SOURCE = '/((?!embed/|calendars/).*)';

export const nextConfig: NextConfig = {
  transpilePackages: ['@hon/design-system'],
  async headers() {
    return [
      { source: NOT_EMBED_SOURCE, headers: SAME_ORIGIN_FRAME_HEADERS },
      ...FRAMEABLE_SOURCES.map(source => ({ source, headers: EMBED_FRAME_HEADERS })),
      { source: '/staff/settings/ai-assistants/connect', headers: ASSISTANT_CONSENT_FRAME_HEADERS },
      { source: '/oauth/authorize', headers: ASSISTANT_CONSENT_FRAME_HEADERS },
    ];
  },
  async rewrites() {
    const apiBaseUrl = (process.env.HON_API_BASE_URL ?? 'http://127.0.0.1:3001').replace(/\/$/, '');
    return [
      { source: '/api/v1/:path*', destination: `${apiBaseUrl}/v1/:path*` },
      // 0628: the stable picture link used in emails and on the media screen; the API answers with a short-lived redirect.
      { source: '/m/:token', destination: `${apiBaseUrl}/v1/public/media/:token` },
      // 0654: a video's poster picture.
      { source: '/m/:token/poster', destination: `${apiBaseUrl}/v1/public/media/:token/poster` },
      // 0768 outside AI assistants: HON's connector (Claude, ChatGPT, Grok) and its OAuth endpoints. /oauth/authorize is a page here.
      { source: '/mcp', destination: `${apiBaseUrl}/v1/assistant/mcp` },
      { source: '/mcp/s/:secret', destination: `${apiBaseUrl}/v1/assistant/mcp/s/:secret` },
      { source: '/.well-known/oauth-protected-resource', destination: `${apiBaseUrl}/v1/assistant/oauth/protected-resource` },
      { source: '/.well-known/oauth-protected-resource/mcp', destination: `${apiBaseUrl}/v1/assistant/oauth/protected-resource` },
      { source: '/.well-known/oauth-authorization-server', destination: `${apiBaseUrl}/v1/assistant/oauth/authorization-server` },
      { source: '/.well-known/oauth-authorization-server/mcp', destination: `${apiBaseUrl}/v1/assistant/oauth/authorization-server` },
      { source: '/oauth/register', destination: `${apiBaseUrl}/v1/assistant/oauth/register` },
      { source: '/oauth/token', destination: `${apiBaseUrl}/v1/assistant/oauth/token` },
    ];
  },
};

export default function configureNext(phase: string): NextConfig {
  assertWebStartupConfiguration(phase);
  return nextConfig;
}
