import type { IncomingMessage, ServerResponse } from 'node:http';
import { app } from '../server.ts';

type VercelIncomingMessage = IncomingMessage & {
  body?: unknown;
  _body?: boolean;
};

/**
 * Vercel Serverless entrypoint wrapping the NINECARGO Express application.
 * Restores original `/api/*` paths when Vercel rewrites `/api/(.*)` -> `/api?__vercel_path=$1`
 * and preserves pre-parsed request bodies if the runtime already consumed the stream.
 */
export default function handler(req: VercelIncomingMessage, res: ServerResponse) {
  const rawUrl = req.url || '/';
  const parsed = new URL(rawUrl, 'http://localhost');
  const vercelPath = parsed.searchParams.get('__vercel_path');

  if (vercelPath !== null) {
    parsed.searchParams.delete('__vercel_path');
    const cleanSubpath = vercelPath.replace(/^\/+/, '');
    const qs = parsed.searchParams.toString();
    req.url = `/api${cleanSubpath ? `/${cleanSubpath}` : ''}${qs ? `?${qs}` : ''}`;
  } else if (parsed.pathname !== '/api' && !parsed.pathname.startsWith('/api/')) {
    const normalized = parsed.pathname.startsWith('/') ? parsed.pathname : `/${parsed.pathname}`;
    const qs = parsed.searchParams.toString();
    req.url = `/api${normalized}${qs ? `?${qs}` : ''}`;
  }

  if (req.body !== undefined && req.readableEnded && req._body === undefined) {
    req._body = true;
  }

  return app(req as Parameters<typeof app>[0], res as Parameters<typeof app>[1]);
}
