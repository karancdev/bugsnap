import { randomBytes, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { join } from 'node:path';
import { maxBodyBytes, type Me, type Plan, type Project, type ProjectView, type Report, type User } from '../shared/model.js';
import { accountEmail, hashPassword, newPassword, verifyPassword } from './accounts.js';
import { applyStripeEvent, stripePost, verifyStripeSignature, type StripeConfig } from './billing.js';
import { ownerUserId, projectOwner, type Storage } from './storage.js';
import { ApiError, object, projectKey, reportInput, reportStatus, string } from './validation.js';
import { deliverWebhook, webhookTarget } from './webhook.js';
import { localDemoMode } from './demo.js';
import { makeSession, matchesPassword, memorySessionRevocations, readSession, sessionSeconds, type SessionRevocations } from './session.js';

type Config = {
  store: Storage; assets: string; publicOrigin?: string; production?: boolean;
  demoMode?: boolean; adminKey?: string; sessionSecret?: string; freeCap?: number; freeProjects?: number; ipLimit?: number;
  edge?: boolean; loadAsset?: (file: string) => Promise<Uint8Array>;
  revocations?: SessionRevocations; stripe?: StripeConfig;
};
const assets: Record<string, [string, string]> = {
  '/': ['index.html', 'text/html'], '/dashboard': ['dashboard.html', 'text/html'],
  '/site.css': ['site.css', 'text/css'], '/widget.js': ['widget.js', 'text/javascript'],
  '/dashboard.js': ['dashboard.js', 'text/javascript'],
  '/llms.txt': ['llms.txt', 'text/plain'], '/login.js': ['login.js', 'text/javascript'],
  '/landing.js': ['landing.js', 'text/javascript'], '/login': ['login.html', 'text/html'],
  '/signup': ['login.html', 'text/html'],
};
const ownerAccount: User = { id: ownerUserId, email: 'owner', passwordHash: '', plan: 'pro', createdAt: '' };

function json(res: ServerResponse, status: number, data?: unknown) {
  res.statusCode = status;
  if (data !== undefined) res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.end(data === undefined ? undefined : JSON.stringify(data));
}

async function rawBody(req: IncomingMessage): Promise<Buffer> {
  if (Number(req.headers['content-length']) > maxBodyBytes) throw new ApiError(413, 'Report is too large.');
  // Do not destroy the socket on overflow; send a 413 and close it after the response.
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    size += (chunk as Buffer).length;
    if (size > maxBodyBytes) throw new ApiError(413, 'Report is too large.');
    chunks.push(chunk as Buffer);
  }
  return Buffer.concat(chunks);
}

async function body(req: IncomingMessage): Promise<unknown> {
  if (req.headers['content-type']?.split(';')[0]?.trim().toLowerCase() !== 'application/json') {
    throw new ApiError(415, 'Send application/json.');
  }
  const raw = await rawBody(req);
  try { return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(raw)); }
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
  store, assets: assetDir, publicOrigin, production = true, demoMode: demoRequested = false, adminKey, sessionSecret,
  freeCap = 25, freeProjects = 1, ipLimit = 30, edge = false, loadAsset = file => readFile(join(assetDir, file)),
  revocations = memorySessionRevocations(), stripe = {},
}: Config) {
  const demoMode = localDemoMode(demoRequested, publicOrigin);
  const configuredOrigin = publicOrigin ? new URL(publicOrigin).origin : undefined;
  if (configuredOrigin && !/^https?:\/\//.test(configuredOrigin)) throw new Error('Invalid public origin.');
  for (const limit of [freeCap, freeProjects, ipLimit]) if (!Number.isSafeInteger(limit) || limit < 1) throw new Error('Invalid limit.');
  if (!sessionSecret && !adminKey && edge) console.warn('BugSnap: set BUGSNAP_SESSION_SECRET so account sessions survive Worker restarts.');
  const secret = sessionSecret || adminKey || randomBytes(32).toString('hex');
  const billingConfigured = Boolean(stripe.secretKey && stripe.priceId);
  const throttleLogin = rateLimiter(8);
  const throttleIngest = rateLimiter(ipLimit);
  let activeWebhooks = 0;

  const userById = async (id: string) => id === ownerUserId ? ownerAccount : await store.getUser(id);
  const planOf = async (project: Project): Promise<Plan> => {
    if (project.plan === 'pro') return 'pro';
    // Legacy projects without an owner keep their own plan; owned projects follow the owner's plan.
    if (!project.userId) return 'free';
    return (await userById(project.userId))?.plan ?? 'free';
  };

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
      const authPaths = ['/api/auth/login', '/api/auth/logout', '/api/auth/register'];
      const billingPaths = ['/api/billing/checkout', '/api/billing/portal', '/api/billing/webhook'];
      const allow = path === '/api/health' || path === '/api/me' || configMatch ? 'GET' :
        path === '/api/session' ? 'POST, DELETE' : authPaths.includes(path) || billingPaths.includes(path) ? 'POST' :
        path === '/api/projects' ? 'GET, POST' :
        projectMatch ? 'PATCH, DELETE' : path === '/api/reports' ? 'GET, POST, OPTIONS' :
        reportId ? 'GET, PATCH, DELETE' : Object.hasOwn(assets, path) ? 'GET, HEAD' : undefined;
      if (allow && !allow.split(', ').includes(method ?? '')) {
        res.setHeader('Allow', allow);
        throw new ApiError(405, 'Method not allowed.');
      }
      const stripeWebhook = path === '/api/billing/webhook';
      if (path === '/api/reports' && (method === 'POST' || method === 'OPTIONS')) {
        res.setHeader('Access-Control-Allow-Origin', '*');
        if (method === 'OPTIONS') {
          res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
          res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
          return json(res, 204);
        }
      } else if (!configMatch && !stripeWebhook && req.headers.origin && req.headers.origin !== origin) {
        throw new ApiError(403, 'Cross-origin requests are only allowed for report submission.');
      }
      // Stripe calls this directly: it is authenticated by the signed body, not by a cookie or Origin.
      if (stripeWebhook) {
        if (!stripe.webhookSecret) throw new ApiError(501, 'Stripe webhooks are not configured on this server.');
        const raw = await rawBody(req);
        const header = req.headers['stripe-signature'];
        if (typeof header !== 'string' || !await verifyStripeSignature(raw, header, stripe.webhookSecret)) {
          throw new ApiError(400, 'Invalid Stripe signature.');
        }
        let event: unknown;
        try { event = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(raw)); }
        catch { throw new ApiError(400, 'Invalid JSON.'); }
        await applyStripeEvent(store, event);
        return json(res, 200, { received: true });
      }
      const ip = (edge && typeof req.headers['x-bugsnap-client-ip'] === 'string' ? req.headers['x-bugsnap-client-ip'] : req.socket.remoteAddress) ?? 'unknown';
      const attributes = `Path=/; HttpOnly; SameSite=Strict${origin.startsWith('https:') ? '; Secure' : ''}`;
      const startSession = (userId: string) =>
        res.setHeader('Set-Cookie', `bugsnap_session=${makeSession(secret, userId)}; ${attributes}; Max-Age=${sessionSeconds}`);
      if (path === '/api/session' || authPaths.includes(path)) {
        if (method === 'DELETE' || path === '/api/auth/logout') {
          const session = readSession(req.headers.cookie, secret);
          if (session) await revocations.revoke(session);
          res.setHeader('Set-Cookie', `bugsnap_session=; ${attributes}; Max-Age=0`);
          return json(res, 204);
        }
        throttleLogin(ip, res);
        const data = object(await body(req), path === '/api/session' ? ['password'] : ['email', 'password']);
        if (path === '/api/auth/register') {
          const email = accountEmail(data.email);
          const password = newPassword(data.password);
          const user: User = { id: randomUUID(), email, passwordHash: await hashPassword(password), plan: 'free', createdAt: new Date().toISOString() };
          if (!await store.addUser(user)) throw new ApiError(409, 'An account with this email already exists. Sign in instead.');
          startSession(user.id);
          return json(res, 201, { email, plan: user.plan });
        }
        if (data.email !== undefined) {
          const email = accountEmail(data.email);
          const password = string(data.password, 256, 'password');
          const user = await store.getUserByEmail(email);
          if (!await verifyPassword(password, user?.passwordHash) || !user) throw new ApiError(401, 'Invalid email or password.');
          startSession(user.id);
          return json(res, 204);
        }
        // Password-only sign-in uses the owner admin key.
        if (!adminKey || !matchesPassword(string(data.password, 512, 'password'), adminKey)) throw new ApiError(401, 'Invalid owner password.');
        startSession(ownerUserId);
        return json(res, 204);
      }
      const accountApi = path === '/api/me' || path === '/api/billing/checkout' || path === '/api/billing/portal';
      const ownerApi = accountApi || path === '/api/projects' || projectMatch || reportId || (path === '/api/reports' && method !== 'POST');
      let user: User | undefined;
      if (demoMode) user = ownerAccount;
      else if (ownerApi || path === '/dashboard') {
        const session = readSession(req.headers.cookie, secret);
        if (session && !await revocations.isRevoked(session.sid) && (session.userId !== ownerUserId || adminKey)) {
          user = await userById(session.userId);
        }
      }
      if (ownerApi && !user) throw new ApiError(401, 'Sign in to manage reports and projects.');
      const view = (project: Project, plan: Plan): ProjectView => ({
        projectKey: project.projectKey, name: project.name, plan, hideBadge: plan === 'pro' && project.hideBadge,
        webhookConfigured: Boolean(project.webhookUrl),
        snippet: `<script src="${configuredOrigin ?? origin}/widget.js" data-project-key="${project.projectKey}" defer></script>`,
      });
      const findProject = async (key: string) => {
        const project = await store.getProject(key);
        if (!project) throw new ApiError(404, 'Project not found.');
        return project;
      };
      // Another account's project answers exactly like a missing one.
      const ownedProject = async (key: string) => {
        const project = await store.getProject(key);
        if (!project || projectOwner(project) !== user!.id) throw new ApiError(404, 'Project not found.');
        return project;
      };
      const ownedReport = async (id: string) => {
        const report = await store.getReport(id);
        const project = report && await store.getProject(report.projectKey);
        if (!report || !project || projectOwner(project) !== user!.id) throw new ApiError(404, 'Report not found.');
        return report;
      };
      const publicBase = configuredOrigin ?? origin;
      if (method === 'GET' && path === '/api/health') return json(res, 200, { ok: true });
      if (method === 'GET' && configMatch) {
        res.setHeader('Access-Control-Allow-Origin', '*');
        const project = await findProject(projectKey(configMatch[1]));
        return json(res, 200, { hideBadge: (await planOf(project)) === 'pro' && project.hideBadge });
      }
      if (user && path === '/api/me') {
        const me: Me = {
          email: user.email, plan: user.plan, owner: user.id === ownerUserId,
          projectLimit: user.plan === 'pro' ? null : freeProjects, monthlyReportLimit: user.plan === 'pro' ? null : freeCap,
          billingConfigured, billingPortal: billingConfigured && Boolean(user.stripeCustomerId),
        };
        return json(res, 200, me);
      }
      if (user && path === '/api/billing/checkout') {
        if (!billingConfigured) throw new ApiError(501, 'Pro billing is not configured on this server yet.');
        if (user.id === ownerUserId) throw new ApiError(400, 'The owner account already includes Pro.');
        if (user.plan === 'pro') throw new ApiError(409, 'Your account is already on Pro.');
        const session = await stripePost(stripe, '/v1/checkout/sessions', {
          mode: 'subscription', 'line_items[0][price]': stripe.priceId!, 'line_items[0][quantity]': '1',
          client_reference_id: user.id, 'metadata[userId]': user.id, 'subscription_data[metadata][userId]': user.id,
          success_url: `${publicBase}/dashboard?billing=success`, cancel_url: `${publicBase}/dashboard?billing=cancelled`,
          ...(user.stripeCustomerId ? { customer: user.stripeCustomerId } : { customer_email: user.email }),
        });
        return json(res, 200, { url: session.url });
      }
      if (user && path === '/api/billing/portal') {
        if (!stripe.secretKey) throw new ApiError(501, 'Billing is not configured on this server yet.');
        if (!user.stripeCustomerId) throw new ApiError(400, 'No billing account yet. Upgrade to Pro first.');
        const session = await stripePost(stripe, '/v1/billing_portal/sessions', {
          customer: user.stripeCustomerId, return_url: `${publicBase}/dashboard`,
        });
        return json(res, 200, { url: session.url });
      }
      if (user && method === 'GET' && path === '/api/projects') {
        const owned = await store.listProjects(user.id);
        return json(res, 200, await Promise.all(owned.map(async project => view(project, await planOf(project)))));
      }
      if (user && method === 'POST' && path === '/api/projects') {
        const data = object(await body(req), ['name', 'hideBadge', 'webhookUrl']);
        if (data.hideBadge !== undefined && typeof data.hideBadge !== 'boolean') throw new ApiError(400, 'Invalid badge setting.');
        const project: Project = { projectKey: randomUUID(), name: string(data.name, 100, 'name').trim(), plan: 'free', hideBadge: false, userId: user.id };
        if (edge && data.webhookUrl !== undefined) throw new ApiError(501, 'Webhook delivery is not configured on this runtime.');
        if (data.webhookUrl !== undefined) project.webhookUrl = (await webhookTarget(data.webhookUrl, production)).url.href;
        if (!await store.addProject(project, user.plan === 'pro' ? undefined : freeProjects)) {
          throw new ApiError(402, `The Free plan includes ${freeProjects} project. Upgrade to Pro for unlimited projects.`);
        }
        return json(res, 201, view(project, await planOf(project)));
      }
      if (user && method === 'PATCH' && projectMatch) {
        const current = await ownedProject(projectKey(projectMatch[1]));
        const data = object(await body(req), ['webhookUrl', 'hideBadge']);
        const plan = await planOf(current);
        const next: Project = { ...current };
        if (data.hideBadge !== undefined) {
          if (typeof data.hideBadge !== 'boolean') throw new ApiError(400, 'Invalid badge setting.');
          if (data.hideBadge && plan !== 'pro') throw new ApiError(402, 'Removing the BugSnap badge requires Pro.');
          next.hideBadge = data.hideBadge;
        }
        if (data.webhookUrl === null) delete next.webhookUrl;
        else if (data.webhookUrl !== undefined) {
          if (edge) throw new ApiError(501, 'Webhook delivery is not configured on this runtime.');
          next.webhookUrl = (await webhookTarget(data.webhookUrl, production)).url.href;
        }
        await store.putProject(next);
        return json(res, 200, view(next, plan));
      }
      if (user && method === 'DELETE' && projectMatch) {
        const current = await ownedProject(projectKey(projectMatch[1]));
        if (!await store.deleteProject(current.projectKey)) throw new ApiError(404, 'Project not found.');
        return json(res, 204);
      }
      if (method === 'POST' && path === '/api/reports') {
        throttleIngest(ip, res);
        const input = reportInput(await body(req));
        const project = await findProject(input.projectKey);
        const report: Report = { ...input, id: randomUUID(), status: 'open', createdAt: new Date().toISOString() };
        if (!await store.addReport(report, (await planOf(project)) === 'pro' ? undefined : freeCap)) {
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
      if (user && method === 'GET' && path === '/api/reports') {
        const key = projectKey(url.searchParams.get('projectKey'));
        const status = url.searchParams.get('status');
        await ownedProject(key);
        const integer = (name: string, fallback: number, min: number, max: number) => {
          const value = url.searchParams.get(name);
          if (value === null) return fallback;
          const n = Number(value);
          if (!/^\d+$/.test(value) || !Number.isSafeInteger(n) || n < min || n > max) throw new ApiError(400, `Invalid ${name}.`);
          return n;
        };
        return json(res, 200, await store.pageReports(key, status === null ? undefined : reportStatus(status), integer('limit', 25, 1, 100), integer('offset', 0, 0, Number.MAX_SAFE_INTEGER)));
      }
      if (user && method === 'GET' && reportId) return json(res, 200, await ownedReport(reportId));
      if (user && method === 'PATCH' && reportId) {
        await ownedReport(reportId);
        const data = object(await body(req), ['status']);
        const report = await store.setStatus(reportId, reportStatus(data.status));
        if (!report) throw new ApiError(404, 'Report not found.');
        return json(res, 200, { id: report.id, status: report.status });
      }
      if (user && method === 'DELETE' && reportId) {
        await ownedReport(reportId);
        if (!await store.deleteReport(reportId)) throw new ApiError(404, 'Report not found.');
        return json(res, 204);
      }
      const asset = Object.hasOwn(assets, path) ? assets[path] : undefined;
      if ((method === 'GET' || method === 'HEAD') && asset) {
        const [file, type] = asset;
        let data = await loadAsset(path === '/dashboard' && !user ? 'login.html' : file);
        if (path === '/') {
          let html = new TextDecoder().decode(data);
          if (!demoMode) html = html.replace(/<!-- demo-start -->[\s\S]*?<!-- demo-end -->/g, '');
          html = html.replaceAll('"url":"/"', `"url":${JSON.stringify(`${origin}/`)}`);
          html = html.replaceAll('__BUGSNAP_ORIGIN__', publicBase);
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
