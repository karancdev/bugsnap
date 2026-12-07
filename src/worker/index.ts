import { httpServerHandler } from 'cloudflare:node';
import { d1SessionRevocations, d1Storage, type D1 } from '../server/d1-storage.js';
import { localDemoMode } from '../server/demo.js';
import { createBugSnapServer } from '../server/server.js';

interface Env {
  DB: D1;
  ASSETS: { fetch(request: Request): Promise<Response> };
  BUGSNAP_PUBLIC_ORIGIN: string;
  BUGSNAP_ADMIN_KEY?: string;
  ADMIN_PASSWORD?: string;
  BUGSNAP_DEMO_MODE?: string;
  BUGSNAP_MONTHLY_REPORT_CAP?: string;
  BUGSNAP_MAX_PROJECTS?: string;
  BUGSNAP_REPORTS_PER_MINUTE?: string;
  BUGSNAP_SESSION_SECRET?: string;
  RESEND_API_KEY?: string;
  RESEND_FROM_EMAIL?: string;
  GITHUB_CLIENT_ID?: string;
  GITHUB_CLIENT_SECRET?: string;
}

interface ExecutionContext { waitUntil(task: Promise<unknown>): void }

const handlers = new WeakMap<D1, Promise<ReturnType<typeof httpServerHandler>>>();
// The Node-style server is shared across requests, so background work finds its request's ctx by an id the Worker sets.
const contexts = new Map<string, ExecutionContext>();
export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const origin = new URL(env.BUGSNAP_PUBLIC_ORIGIN).origin;
    if (new URL(request.url).origin !== origin || (request.headers.has('host') && request.headers.get('host') !== new URL(origin).host)) {
      return new Response('Invalid host.', { status: 400 });
    }
    // Serve the video from static assets instead of buffering it through the app server. Pages assets ignore byte ranges, and Safari will not play a video without them, so ranges are answered here.
    const { pathname } = new URL(request.url);
    if (pathname === '/launch.mp4' && (request.method === 'GET' || request.method === 'HEAD')) {
      const asset = await env.ASSETS.fetch(new Request(new URL('/files/launch.mp4', origin), { headers: request.headers }));
      const range = /^bytes=(\d*)-(\d*)$/.exec(request.headers.get('range') ?? '');
      if (asset.status !== 200 || !range || !(range[1] || range[2])) {
        return request.method === 'HEAD' ? new Response(null, asset) : asset;
      }
      const data = new Uint8Array(await asset.arrayBuffer());
      const size = data.length;
      const start = range[1] ? Number(range[1]) : Math.max(0, size - Number(range[2]));
      const end = range[1] && range[2] ? Math.min(Number(range[2]), size - 1) : size - 1;
      const headers = new Headers(asset.headers);
      headers.set('Accept-Ranges', 'bytes');
      if (start > end) {
        headers.delete('Content-Length');
        headers.set('Content-Range', `bytes */${size}`);
        return new Response(null, { status: 416, headers });
      }
      headers.set('Content-Range', `bytes ${start}-${end}/${size}`);
      headers.set('Content-Length', String(end - start + 1));
      return new Response(request.method === 'HEAD' ? null : data.subarray(start, end + 1), { status: 206, headers });
    }
    let handler = handlers.get(env.DB);
    if (!handler) {
      const demoMode = localDemoMode(env.BUGSNAP_DEMO_MODE === 'true', env.BUGSNAP_PUBLIC_ORIGIN);
      handler = (async () => {
        const store = d1Storage(env.DB);
        if (demoMode) await env.DB.prepare('INSERT OR IGNORE INTO projects (key, data) VALUES (?, ?)')
          .bind('demo', JSON.stringify({ projectKey: 'demo', name: 'Demo inbox', hideBadge: false })).run();
        return httpServerHandler(createBugSnapServer({
          store, assets: '', edge: true, publicOrigin: origin,
          revocations: d1SessionRevocations(env.DB),
          adminKey: env.BUGSNAP_ADMIN_KEY || env.ADMIN_PASSWORD, demoMode, sessionSecret: env.BUGSNAP_SESSION_SECRET,
          monthlyReportCap: Number(env.BUGSNAP_MONTHLY_REPORT_CAP ?? 100), maxProjects: Number(env.BUGSNAP_MAX_PROJECTS ?? 5),
          ipLimit: Number(env.BUGSNAP_REPORTS_PER_MINUTE ?? 30),
          resendApiKey: env.RESEND_API_KEY, resendFromEmail: env.RESEND_FROM_EMAIL,
          githubClientId: env.GITHUB_CLIENT_ID, githubClientSecret: env.GITHUB_CLIENT_SECRET,
          background: (task, req) => {
            const id = req.headers['x-bugsnap-request'];
            const context = typeof id === 'string' ? contexts.get(id) : undefined;
            if (context) context.waitUntil(task);
            else void task;
          },
          loadAsset: async file => {
            const response = await env.ASSETS.fetch(new Request(new URL(`/files/${file}`, origin)));
            if (!response.ok) throw new Error('Asset unavailable.');
            return new Uint8Array(await response.arrayBuffer());
          },
        }));
      })().catch(error => { handlers.delete(env.DB); throw error; });
      handlers.set(env.DB, handler);
    }
    const headers = new Headers(request.headers);
    headers.set('host', new URL(origin).host);
    headers.set('x-bugsnap-client-ip', request.headers.get('CF-Connecting-IP') ?? 'unknown');
    const id = crypto.randomUUID();
    headers.set('x-bugsnap-request', id);
    contexts.set(id, ctx);
    try { return await (await handler).fetch(new Request(request, { headers }), env); }
    finally { contexts.delete(id); }
  },
};
