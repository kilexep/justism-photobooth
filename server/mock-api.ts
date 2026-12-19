import { Readable } from 'node:stream';
import type { ReadableStream as NodeReadableStream } from 'node:stream/web';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { randomBytes, randomUUID } from 'node:crypto';
import type { Plugin } from 'vite';
import { createHandler } from '../supabase/functions/_shared/handler.ts';
import { MockPhotoStore } from './mock-store.ts';

export function mockApi(enablePreview: boolean): Plugin {
  const sessions = new Map<string, number>();
  const store = new MockPhotoStore();
  const operator = randomUUID();
  const handle = createHandler({
    store, secret: randomBytes(32).toString('hex'), cleanupSecret: randomBytes(32).toString('hex'),
    expiresAt: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString(),
    publicBase: '/api/mock', demo: true,
    authenticate: async (token) => (sessions.get(token) ?? 0) > Date.now() ? operator : null,
    clientAddress: () => 'loopback',
  });

  async function middleware(req: IncomingMessage, res: ServerResponse, next: () => void) {
    if (!req.url?.startsWith('/api/mock/')) { next(); return; }
    const address = req.socket.remoteAddress;
    if (address !== '127.0.0.1' && address !== '::1' && address !== '::ffff:127.0.0.1') {
      res.writeHead(403).end(); return;
    }
    try {
      const path = new URL(req.url, 'http://localhost');
      if (req.method === 'POST' && path.pathname === '/api/mock/session') {
        const token = randomBytes(32).toString('hex');
        sessions.set(token, Date.now() + 12 * 60 * 60 * 1000);
        res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
        res.end(JSON.stringify({ token }));
        return;
      }
      if (req.method === 'POST' && path.pathname === '/api/mock/session/end') {
        const token = req.headers.authorization?.match(/^Bearer (.+)$/)?.[1];
        if (token) sessions.delete(token);
        res.writeHead(204, { 'Cache-Control': 'no-store' }).end();
        return;
      }
      const headers = new Headers();
      for (const [key, value] of Object.entries(req.headers)) if (value) headers.set(key, Array.isArray(value) ? value.join(', ') : value);
      const init: RequestInit & { duplex?: 'half' } = { method: req.method, headers };
      if (req.method !== 'GET' && req.method !== 'HEAD') {
        init.body = Readable.toWeb(req) as ReadableStream<Uint8Array<ArrayBuffer>>;
        init.duplex = 'half';
      }
      const response = await handle(new Request(path, init));
      if (res.destroyed) return;
      res.writeHead(response.status, Object.fromEntries(response.headers));
      if (response.body) Readable.fromWeb(response.body as unknown as NodeReadableStream).pipe(res);
      else res.end();
    } catch {
      if (!res.headersSent && !res.destroyed) res.writeHead(503, { 'Cache-Control': 'no-store' }).end();
    }
  }

  function install(server: { middlewares: { use: (handler: typeof middleware) => void }; httpServer?: { once: (event: string, callback: () => void) => unknown } | null }) {
    server.middlewares.use(middleware);
    const timer = setInterval(() => {
      void store.cleanup();
      for (const [token, expiry] of sessions) if (expiry <= Date.now()) sessions.delete(token);
    }, 10 * 60000);
    timer.unref();
    server.httpServer?.once('close', () => clearInterval(timer));
  }

  return {
    name: 'justism-local-api',
    configureServer(server) { install(server); },
    configurePreviewServer(server) { if (enablePreview) install(server); },
  };
}
