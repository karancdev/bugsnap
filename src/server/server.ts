import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { join } from 'node:path';
import { maxBodyBytes, type Project, type ProjectView, type Report } from '../shared/model.js';
import type { Storage } from './storage.js';
import { ApiError, object, projectKey, reportInput, reportStatus, string } from './validation.js';
import { deliverWebhook, webhookTarget } from './webhook.js';
import { localDemoMode } from './demo.js';
import { makeSession, matchesPassword, memorySessionRevocations, readSession, sessionSeconds, type SessionRevocations } from './session.js';

type Config = {
  store: Storage; assets: string; publicOrigin?: string; production?: boolean;
  demoMode?: boolean; adminKey?: string; freeCap?: number; ipLimit?: number;
  edge?: boolean; loadAsset?: (file: string) => Promise<Uint8Array>;
  revocations?: SessionRevocations;
};
const assets: Record<string, [string, string]> = {
  '/': ['index.html', 'text/html'], '/dashboard': ['dashboard.html', 'text/html'],
  '/site.css': ['site.css', 'text/css'], '/widget.js': ['widget.js', 'text/javascript'],
  '/dashboard.js': ['dashboard.js', 'text/javascript'],
  '/llms.txt': ['llms.txt', 'text/plain'], '/login.js': ['login.js', 'text/javascript'],
  '/landing.js': ['landing.js', 'text/javascript'], '/login': ['login.html', 'text/html'],
};

function json(res: ServerResponse, status: number, data?: unknown) {
  res.statusCode = status;
  if (data !== undefined) res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.end(data === undefined ? undefined : JSON.stringify(data));
}

async function body(req: IncomingMessage): Promise<unknown> {
  if (req.headers['content-type']?.split(';')[0]?.trim().toLowerCase() !== 'application/json') {
    throw new ApiError(415, 'Send application/json.');
  }
  if (Number(req.headers['content-length']) > maxBodyBytes) throw new ApiError(413, 'Report is too large.');
  // Do not destroy the socket on overflow; send a 413 and close it after the response.
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    size += (chunk as Buffer).length;
    if (size > maxBodyBytes) throw new ApiError(413, 'Report is too large.');
    chunks.push(chunk as Buffer);
  }
  try { return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks))); }
  catch { throw new ApiError(400, 'Invalid JSON.'); }
}

function rateLimiter(limit: number) {
  const windows = new Map<string, number>();
  let minute = -1;
  return (key: string, res: ServerResponse) => {
    const now = Date.now();
    const current = Math.floor(now / 60_000);
    if (current !== minute) { minute = current; windows.clear(); }
    const count = windows.get(key) ?? 0;
    if (count >= limit || (!count && windows.size >= 4096)) {
      res.setHeader('Retry-After', Math.ceil(((current + 1) * 60_000 - now) / 1000));
      throw new ApiError(429, 'Too many requests. Try again shortly.');
    }
    windows.set(key, count + 1);
  };
}

export function createBugSnapServer({
  store, assets: assetDir, publicOrigin, production = true, demoMode: demoRequested = false, adminKey,
  freeCap = 25, ipLimit = 30, edge = false, loadAsset = file => readFile(join(assetDir, file)),
  revocations = memorySessionRevocations(),
}: Config) {
  const demoMode = localDemoMode(demoRequested, publicOrigin);
  const configuredOrigin = publicOrigin ? new URL(publicOrigin).origin : undefined;
  if (configuredOrigin && !/^https?:\/\//.test(configuredOrigin)) throw new Error('Invalid public origin.');
  for (const limit of [freeCap, ipLimit]) if (!Number.isSafeInteger(limit) || limit < 1) throw new Error('Invalid limit.');
  const throttleLogin = rateLimiter(8);
  const throttleIngest = rateLimiter(ipLimit);
  let activeWebhooks = 0;
  const server = createServer(async (req, res) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('Cache-Control', 'no-store');
    try {
      // Parse origin-form only; never let a request path override the configured origin.
      if (!req.url?.startsWith('/') || req.url.startsWith('//')) throw new ApiError(400, 'Invalid URL.');
      const port = req.socket.localPort;
      const localOrigin = `http://127.0.0.1:${port}`;
      const origins = edge ? [configuredOrigin] : [configuredOrigin, localOrigin, `http://localhost:${port}`];
      const host = req.headers.host?.toLowerCase();
      const origin = origins.find(candidate => candidate && new URL(candidate).host === host);
      if (!origin) throw new ApiError(400, 'Invalid Host header.');
      const url = new URL(req.url, origin);
      if (url.origin !== origin) throw new ApiError(400, 'Invalid URL.');
      const path = url.pathname;
      const method = req.method;
      const projectMatch = /^\/api\/projects\/([\w-]+)$/.exec(path);
      const reportId = /^\/api\/reports\/([a-f0-9-]{36})$/.exec(path)?.[1];
      const configMatch = /^\/api\/widget\/([\w-]+)$/.exec(path);
      const allow = path === '/api/health' || configMatch ? 'GET' :
        path === '/api/session' ? 'POST, DELETE' : path === '/api/auth/login' || path === '/api/auth/logout' ? 'POST' :
        path === '/api/projects' ? 'GET, POST' :
        projectMatch ? 'PATCH' : path === '/api/reports' ? 'GET, POST, OPTIONS' :
        reportId ? 'GET, PATCH, DELETE' : Object.hasOwn(assets, path) ? 'GET, HEAD' : undefined;
      if (allow && !allow.split(', ').includes(method ?? '')) {
        res.setHeader('Allow', allow);
        throw new ApiError(405, 'Method not allowed.');
      }
      if (path === '/api/reports' && (method === 'POST' || method === 'OPTIONS')) {
        res.setHeader('Access-Control-Allow-Origin', '*');
        if (method === 'OPTIONS') {
          res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
          res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
          return json(res, 204);
        }
      } else if (!configMatch && req.headers.origin && req.headers.origin !== origin) {
        throw new ApiError(403, 'Cross-origin requests are only allowed for report submission.');
      }
      const ip = (edge && typeof req.headers['x-bugsnap-client-ip'] === 'string' ? req.headers['x-bugsnap-client-ip'] : req.socket.remoteAddress) ?? 'unknown';
      if (path === '/api/session' || path === '/api/auth/login' || path === '/api/auth/logout') {
        const attributes = `Path=/; HttpOnly; SameSite=Strict${origin.startsWith('https:') ? '; Secure' : ''}`;
        if (method === 'DELETE' || path === '/api/auth/logout') {
          const session = readSession(req.headers.cookie, adminKey);
          if (session) await revocations.revoke(session);
          res.setHeader('Set-Cookie', `bugsnap_session=; ${attributes}; Max-Age=0`);
          return json(res, 204);
        }
        throttleLogin(ip, res);
        const data = object(await body(req), ['password']);
        if (!adminKey || !matchesPassword(string(data.password, 512, 'password'), adminKey)) throw new ApiError(401, 'Invalid owner password.');
        res.setHeader('Set-Cookie', `bugsnap_session=${makeSession(adminKey)}; ${attributes}; Max-Age=${sessionSeconds}`);
        return json(res, 204);
      }
      const ownerApi = path === '/api/projects' || projectMatch || reportId || (path === '/api/reports' && method !== 'POST');
      const session = !demoMode && (ownerApi || path === '/dashboard') ? readSession(req.headers.cookie, adminKey) : undefined;
      const unlocked = demoMode || (session !== undefined && !await revocations.isRevoked(session.sid));
      if (ownerApi && !unlocked) {
        throw new ApiError(401, 'Sign in to manage reports and projects.');
      }
      const view = ({ projectKey, name, plan, hideBadge, webhookUrl }: Project): ProjectView => ({
        projectKey, name, plan: plan ?? 'free', hideBadge: plan === 'pro' && hideBadge, webhookConfigured: Boolean(webhookUrl),
        snippet: `<script src="${configuredOrigin ?? origin}/widget.js" data-project-key="${projectKey}" defer></script>`,
      });
      const findProject = async (key: string) => {
        const project = await store.getProject(key);
        if (!project) throw new ApiError(404, 'Project not found.');
        return project;
      };
      if (method === 'GET' && path === '/api/health') return json(res, 200, { ok: true });
      if (method === 'GET' && configMatch) {
        res.setHeader('Access-Control-Allow-Origin', '*');
        const project = await findProject(projectKey(configMatch[1]));
        return json(res, 200, { hideBadge: project.plan === 'pro' && project.hideBadge });
      }
      if (method === 'GET' && path === '/api/projects') return json(res, 200, (await store.listProjects()).map(view));
      if (method === 'POST' && path === '/api/projects') {
        const data = object(await body(req), ['name', 'hideBadge', 'webhookUrl']);
        if (data.hideBadge !== undefined && typeof data.hideBadge !== 'boolean') throw new ApiError(400, 'Invalid badge setting.');
        const project: Project = { projectKey: randomUUID(), name: string(data.name, 100, 'name').trim(), plan: 'free', hideBadge: false };
        if (edge && data.webhookUrl !== undefined) throw new ApiError(501, 'Webhook delivery is not configured on this runtime.');
        if (data.webhookUrl !== undefined) project.webhookUrl = (await webhookTarget(data.webhookUrl, production)).url.href;
        await store.putProject(project);
        return json(res, 201, view(project));
      }
      if (method === 'PATCH' && projectMatch) {
        const current = await findProject(projectKey(projectMatch[1]));
        const data = object(await body(req), ['webhookUrl']);
        if (edge && data.webhookUrl !== null) throw new ApiError(501, 'Webhook delivery is not configured on this runtime.');
        const webhookUrl = data.webhookUrl === null ? undefined : (await webhookTarget(data.webhookUrl, production)).url.href;
        await store.putProject({ ...current, webhookUrl });
        return json(res, 200, view({ ...current, webhookUrl }));
      }
      if (method === 'POST' && path === '/api/reports') {
        throttleIngest(ip, res);
        const input = reportInput(await body(req));
        const project = await findProject(input.projectKey);
        const report: Report = { ...input, id: randomUUID(), status: 'open', createdAt: new Date().toISOString() };
        if (!await store.addReport(report, project.plan === 'pro' ? undefined : freeCap)) {
          const created = new Date(report.createdAt);
          const reset = Date.UTC(created.getUTCFullYear(), created.getUTCMonth() + 1, 1);
          res.setHeader('Retry-After', Math.max(1, Math.ceil((reset - Date.now()) / 1000)));
          throw new ApiError(429, 'This project reached its monthly report limit.');
        }
        if (!edge && project.webhookUrl && activeWebhooks < 4) {
          activeWebhooks++;
          void deliverWebhook(project.webhookUrl, report, production)
            .catch(() => console.warn('BugSnap webhook delivery failed.'))
            .finally(() => { activeWebhooks--; });
        }
        return json(res, 201, { id: report.id, status: report.status });
      }
      if (method === 'GET' && path === '/api/reports') {
        const key = projectKey(url.searchParams.get('projectKey'));
        const status = url.searchParams.get('status');
        await findProject(key);
        const integer = (name: string, fallback: number, min: number, max: number) => {
          const value = url.searchParams.get(name);
          if (value === null) return fallback;
          const n = Number(value);
          if (!/^\d+$/.test(value) || !Number.isSafeInteger(n) || n < min || n > max) throw new ApiError(400, `Invalid ${name}.`);
          return n;
        };
        return json(res, 200, await store.pageReports(key, status === null ? undefined : reportStatus(status), integer('limit', 25, 1, 100), integer('offset', 0, 0, Number.MAX_SAFE_INTEGER)));
      }
      if (method === 'GET' && reportId) {
        const report = await store.getReport(reportId);
        if (!report) throw new ApiError(404, 'Report not found.');
        return json(res, 200, report);
      }
      if (method === 'PATCH' && reportId) {
        const data = object(await body(req), ['status']);
        const report = await store.setStatus(reportId, reportStatus(data.status));
        if (!report) throw new ApiError(404, 'Report not found.');
        return json(res, 200, { id: report.id, status: report.status });
      }
      if (method === 'DELETE' && reportId) {
        if (!await store.deleteReport(reportId)) throw new ApiError(404, 'Report not found.');
        return json(res, 204);
      }
      const asset = Object.hasOwn(assets, path) ? assets[path] : undefined;
      if ((method === 'GET' || method === 'HEAD') && asset) {
        const [file, type] = asset;
        let data = await loadAsset(path === '/dashboard' && !unlocked ? 'login.html' : file);
        if (path === '/') {
          let html = new TextDecoder().decode(data);
          if (!demoMode) html = html.replace(/<!-- demo-start -->[\s\S]*?<!-- demo-end -->/g, '');
          const snippetOrigin = configuredOrigin ?? origin;
          html = html.replaceAll('"url":"/"', `"url":${JSON.stringify(`${origin}/`)}`);
          html = html.replaceAll('__BUGSNAP_ORIGIN__', snippetOrigin);
          data = new TextEncoder().encode(html);
        } else if (path === '/dashboard' && demoMode) {
          data = new TextEncoder().encode(new TextDecoder().decode(data).replace('id="logout"', 'id="logout" hidden'));
        }
        res.setHeader('Content-Type', `${type}; charset=utf-8`);
        if (type === 'text/html') res.setHeader('Content-Security-Policy',
          "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'");
        return res.end(method === 'HEAD' ? undefined : data);
      }
      throw new ApiError(404, 'Not found.');
    } catch (error) {
      if (req.aborted || res.destroyed) return;
      if (!req.readableEnded) { res.setHeader('Connection', 'close'); req.resume(); }
      if (error instanceof ApiError) return json(res, error.status, { error: error.message });
      console.error('BugSnap request failed.');
      return json(res, 500, { error: 'Unexpected server error.' });
    }
  });
  server.requestTimeout = 15_000;
  server.headersTimeout = 10_000;
  return server;
}
