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
}

const handlers = new WeakMap<D1, Promise<ReturnType<typeof httpServerHandler>>>();
export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const origin = new URL(env.BUGSNAP_PUBLIC_ORIGIN).origin;
    if (new URL(request.url).origin !== origin || (request.headers.has('host') && request.headers.get('host') !== new URL(origin).host)) {
      return new Response('Invalid host.', { status: 400 });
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
    return (await handler).fetch(new Request(request, { headers }), env);
  },
};
