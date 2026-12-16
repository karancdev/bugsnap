import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { join } from 'node:path';
import { maxBodyBytes, type Me, type Project, type ProjectView, type Report, type User } from '../shared/model.js';
import { markdown } from '../web/markdown.js';
import { accountEmail, hashPassword, newPassword, verifyPassword } from './accounts.js';
import { ownerUserId, projectOwner, type Storage } from './storage.js';
import { ApiError, object, projectKey, reportInput, reportStatus, string } from './validation.js';
import { deliverWebhook, webhookPayload, webhookTarget, webhookUrl } from './webhook.js';
import { createGithubIssue, githubIssueFor, githubRepo, githubToken, type GithubIssue } from './github-issue.js';
import { localDemoMode } from './demo.js';
import { indexNowKey } from '../shared/indexnow.js';
import { githubAccountEmail, githubAuthorizeUrl, githubStateCookie, githubStateSeconds, makeGithubState, readGithubState, safeNext, type GithubFetch } from './github-oauth.js';
import { makeSession, matchesPassword, memorySessionRevocations, readSession, sessionSeconds, type SessionRevocations } from './session.js';

type Config = {
  store: Storage; assets: string; publicOrigin?: string; production?: boolean;
  demoMode?: boolean; adminKey?: string; sessionSecret?: string; monthlyReportCap?: number; maxProjects?: number; ipLimit?: number;
  edge?: boolean; loadAsset?: (file: string) => Promise<Uint8Array>;
  /** Node only: take the client IP from the last X-Forwarded-For entry added by a trusted reverse proxy. */
  trustProxy?: boolean;
  revocations?: SessionRevocations;
  /** Resend API key for password reset emails; without it (or sendResetEmail) reset requests answer 503. */
  resendApiKey?: string;
  resendFromEmail?: string;
  /** Overrides email delivery, mainly for tests. */
  sendResetEmail?: (email: ResetEmail) => Promise<void>;
  /** Keeps work alive after the response; the Worker maps it to ctx.waitUntil. */
  background?: (task: Promise<unknown>, req: IncomingMessage) => void;
  /** GitHub OAuth app credentials; "Continue with GitHub" appears only when both are set. */
  githubClientId?: string;
  githubClientSecret?: string;
  /** Overrides calls to GitHub's OAuth and REST endpoints, mainly for tests. */
  githubFetch?: GithubFetch;
  /** Overrides GitHub issue creation, mainly for tests. */
  dispatchGithubIssue?: (issue: GithubIssue) => Promise<void>;
};
const assets: Record<string, [string, string]> = {
  '/': ['index.html', 'text/html'], '/dashboard': ['dashboard.html', 'text/html'],
  '/site.css': ['site.css', 'text/css'], '/widget.js': ['widget.js', 'text/javascript'],
  '/dashboard.js': ['dashboard.js', 'text/javascript'],
  '/llms.txt': ['llms.txt', 'text/plain'], '/login.js': ['login.js', 'text/javascript'],
  '/landing.js': ['landing.js', 'text/javascript'], '/prompt-tool.js': ['prompt-tool.js', 'text/javascript'],
  '/redactor-tool.js': ['redactor-tool.js', 'text/javascript'],
  '/login': ['login.html', 'text/html'],
  '/signup': ['login.html', 'text/html'], '/reset-password': ['login.html', 'text/html'],
  '/robots.txt': ['robots.txt', 'text/plain'], '/sitemap.xml': ['sitemap.xml', 'application/xml'],
  '/og-image.png': ['og-image.png', 'image/png'],
  '/launch.mp4': ['launch.mp4', 'video/mp4'], '/launch-poster.jpg': ['launch-poster.jpg', 'image/jpeg'],
};
const contentPages: Record<string, string> = {
  '/blog': 'blog.html', '/blog/silent-bugs': 'blog-silent-bugs.html',
  '/blog/bugsnap-vs-marker-jam': 'blog-bugsnap-vs-marker-jam.html',
  '/blog/auto-masking-screenshots': 'blog-auto-masking-screenshots.html',
  '/alternatives/marker-io': 'alternatives-marker-io.html', '/alternatives/jam-dev': 'alternatives-jam-dev.html',
  '/guides/privacy-safe-bug-widget': 'guide-privacy-safe-bug-widget.html',
  '/alternatives/usersnap': 'alternatives-usersnap.html',
  '/alternatives/sentry-user-feedback': 'alternatives-sentry-user-feedback.html',
  '/guides/ai-coding-agent-bug-reports': 'guide-ai-coding-agent-bug-reports.html',
  '/tools/bug-report-prompt-generator': 'tool-bug-report-prompt-generator.html',
  '/guides/nextjs-bug-report-widget': 'guide-nextjs-bug-report-widget.html',
  '/guides/react-vite-bug-report-widget': 'guide-react-vite-bug-report-widget.html',
  '/guides/webflow-bug-report-widget': 'guide-webflow-bug-report-widget.html',
  '/guides/astro-bug-report-widget': 'guide-astro-bug-report-widget.html',
  '/tools/log-privacy-redactor': 'tool-log-privacy-redactor.html',
  '/alternatives/bugherd': 'alternatives-bugherd.html',
  '/alternatives/logrocket': 'alternatives-logrocket.html',
  '/guides/nuxt-vue-bug-report-widget': 'guide-nuxt-vue-bug-report-widget.html',
  '/guides/sveltekit-bug-report-widget': 'guide-sveltekit-bug-report-widget.html',
  '/privacy': 'privacy.html', '/contact': 'contact.html',
};
for (const [path, file] of Object.entries(contentPages)) assets[path] = [file, 'text/html'];
const resetPaths = ['/api/auth/forgot-password', '/api/auth/reset-password'];
export type ResetEmail = { to: string; link: string };

/** Sends a reset link through the Resend REST API (free tier); no SDK, just fetch. */
export async function sendWithResend(apiKey: string, from: string, { to, link }: ResetEmail): Promise<void> {
  const response = await fetch('https://api.resend.com/emails', {
    method: 'POST', signal: AbortSignal.timeout(10_000),
    headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      from, to: [to], subject: 'Reset your BugSnap password',
      text: `Someone asked to reset the password for your BugSnap account.\n\nSet a new password here (the link works once and expires in 1 hour):\n${link}\n\nIf this wasn't you, ignore this email. Your password stays the same.`,
      html: `<p>Someone asked to reset the password for your BugSnap account.</p><p><a href="${link}">Set a new password</a>. The link works once and expires in 1 hour.</p><p>If this wasn't you, ignore this email. Your password stays the same.</p>`,
    }),
  });
  if (!response.ok) throw new Error(`Resend answered ${response.status}.`);
}
const ownerAccount: User = { id: ownerUserId, email: 'owner', passwordHash: '', createdAt: '' };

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

/** Groups IPv6 clients by /64, since one host usually controls a whole /64. */
export function clientNetwork(ip: string): string {
  const address = ip.trim().replace(/%.*$/, '').toLowerCase();
  const v4 = /^(?:::ffff:)?(\d{1,3}(?:\.\d{1,3}){3})$/.exec(address);
  if (v4) return v4[1]!;
  if (!address.includes(':')) return address;
  const [head = '', tail] = address.split('::');
  const left = head ? head.split(':') : [];
  const right = tail ? tail.split(':') : [];
  const groups = tail === undefined ? left : [...left, ...Array<string>(Math.max(0, 8 - left.length - right.length)).fill('0'), ...right];
  return `${groups.slice(0, 4).map(group => (parseInt(group, 16) || 0).toString(16)).join(':')}::/64`;
}

const limitKey = (kind: string, value: string) => `${kind}:${createHash('sha256').update(value).digest('hex').slice(0, 32)}`;
const signInLimit = { attempts: 10, seconds: 15 * 60 };
const signUpLimit = { attempts: 5, seconds: 60 * 60 };
const resetRequestLimit = { attempts: 5, seconds: 60 * 60 };
const resetLimit = { attempts: 10, seconds: 15 * 60 };
const resetTokenSeconds = 60 * 60;
const sha256 = (value: string) => createHash('sha256').update(value).digest('hex');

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
  monthlyReportCap = 100, maxProjects = 5, ipLimit = 30, edge = false, loadAsset = file => readFile(join(assetDir, file)),
  revocations = memorySessionRevocations(), trustProxy = false, resendApiKey, resendFromEmail, sendResetEmail,
  background = task => { void task; }, dispatchGithubIssue = issue => createGithubIssue(issue),
  githubClientId, githubClientSecret, githubFetch = (target, init) => fetch(target, init),
}: Config) {
  const sendEmail = sendResetEmail ?? (resendApiKey
    ? (email: ResetEmail) => sendWithResend(resendApiKey, resendFromEmail || 'BugSnap <onboarding@resend.dev>', email) : undefined);
  const demoMode = localDemoMode(demoRequested, publicOrigin);
  const configuredOrigin = publicOrigin ? new URL(publicOrigin).origin : undefined;
  if (configuredOrigin && !/^https?:\/\//.test(configuredOrigin)) throw new Error('Invalid public origin.');
  for (const limit of [monthlyReportCap, maxProjects, ipLimit]) if (!Number.isSafeInteger(limit) || limit < 1) throw new Error('Invalid limit.');
  // A random per-isolate secret would silently sign users out whenever the Worker moves isolates.
  if (edge && !sessionSecret && !adminKey) throw new Error('BugSnap: set BUGSNAP_SESSION_SECRET (or BUGSNAP_ADMIN_KEY) before starting the Worker.');
  const secret = sessionSecret || adminKey || randomBytes(32).toString('hex');
  if (Boolean(githubClientId) !== Boolean(githubClientSecret)) {
    console.warn('BugSnap: GitHub sign-in is off because only one of GITHUB_CLIENT_ID and GITHUB_CLIENT_SECRET is set. Set both to enable it.');
  }
  const throttleLogin = rateLimiter(8);
  const throttleRegister = rateLimiter(8);
  const throttleIngest = rateLimiter(ipLimit);
  let activeDispatches = 0;
  const checkedWebhook = async (value: unknown) =>
    edge ? webhookUrl(value, production).url.href : (await webhookTarget(value, production)).url.href;

  const userById = async (id: string) => id === ownerUserId ? ownerAccount : await store.getUser(id);
  // Fair-use limits keep the free hosted service sustainable; the owner (self-host admin) is unlimited.
  const limited = (accountId: string) => accountId !== ownerUserId;
  const currentMonth = () => new Date().toISOString().slice(0, 7);
  // Persistent limits live in storage so every Worker isolate shares them.
  const windowOf = (seconds: number) => {
    const now = Math.floor(Date.now() / 1000);
    const start = now - (now % seconds);
    return { now, start, expiresAt: start + seconds, retryAfter: Math.max(1, start + seconds - now) };
  };
  const tooMany = (res: ServerResponse, retryAfter: number, message: string): never => {
    res.setHeader('Retry-After', retryAfter);
    throw new ApiError(429, message);
  };
  const signInBlocked = (minutes: number) => `Too many failed sign-in attempts. Try again in ${minutes} minute${minutes === 1 ? '' : 's'}.`;
  // Checks failed sign-ins before verifying; returns a function that records a failure.
  const guardSignIn = async (keys: string[], res: ServerResponse) => {
    const window = windowOf(signInLimit.seconds);
    const counts = await Promise.all(keys.map(key => store.attempts(key, window.start)));
    if (counts.some(count => count >= signInLimit.attempts)) tooMany(res, window.retryAfter, signInBlocked(Math.ceil(window.retryAfter / 60)));
    return () => Promise.all(keys.map(key => store.recordAttempt(key, window.start, window.expiresAt, window.now)));
  };
  const hstsOn = edge || configuredOrigin?.startsWith('https:') === true;

  const server = createServer(async (req, res) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('Cache-Control', 'no-store');
    if (hstsOn) res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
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
      const githubMatch = /^\/api\/projects\/([\w-]+)\/github$/.exec(path);
      const reportId = /^\/api\/reports\/([a-f0-9-]{36})$/.exec(path)?.[1];
      const reportMarkdownId = /^\/api\/reports\/([a-f0-9-]{36})\/markdown$/.exec(path)?.[1];
      const configMatch = /^\/api\/widget\/([\w-]+)$/.exec(path);
      const authPaths = ['/api/auth/login', '/api/auth/logout', '/api/auth/register'];
      const githubPaths = ['/api/auth/providers', '/api/auth/github', '/api/auth/github/callback'];
      const allow = path === '/api/health' || path === '/api/me' || configMatch || reportMarkdownId || githubPaths.includes(path) ? 'GET' :
        path === '/api/session' ? 'POST, DELETE' : authPaths.includes(path) || resetPaths.includes(path) ? 'POST' :
        path === '/api/projects' ? 'GET, POST' :
        projectMatch ? 'PATCH, DELETE' : githubMatch ? 'PATCH' : path === '/api/reports' ? 'GET, POST, OPTIONS' :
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
      const forwarded = trustProxy && !edge && typeof req.headers['x-forwarded-for'] === 'string'
        ? req.headers['x-forwarded-for'].split(',').at(-1)?.trim() : undefined;
      const ip = (edge && typeof req.headers['x-bugsnap-client-ip'] === 'string' ? req.headers['x-bugsnap-client-ip'] : forwarded || req.socket.remoteAddress) ?? 'unknown';
      const network = clientNetwork(ip);
      const attributes = `Path=/; HttpOnly; SameSite=Strict${origin.startsWith('https:') ? '; Secure' : ''}`;
      const startSession = (userId: string) =>
        res.setHeader('Set-Cookie', `bugsnap_session=${makeSession(secret, userId)}; ${attributes}; Max-Age=${sessionSeconds}`);
      const githubEnabled = Boolean(githubClientId && githubClientSecret);
      if (path === '/api/auth/providers') return json(res, 200, { github: githubEnabled });
      if (path === '/api/auth/github' || path === '/api/auth/github/callback') {
        const stateAttributes = `Path=/api/auth/github; HttpOnly; SameSite=Lax${origin.startsWith('https:') ? '; Secure' : ''}`;
        const redirect = (location: string, cookies: string[] = []) => {
          if (cookies.length) res.setHeader('Set-Cookie', cookies);
          res.setHeader('Location', location);
          res.statusCode = 302;
          res.end();
        };
        if (!githubEnabled) return redirect('/login?error=github_unavailable');
        const publicBase = configuredOrigin ?? origin;
        if (path === '/api/auth/github') {
          const { state, cookie } = makeGithubState(secret, safeNext(url.searchParams.get('next')),
            ['1', 'true'].includes(url.searchParams.get('ageConfirmed') ?? ''));
          return redirect(githubAuthorizeUrl(githubClientId!, publicBase, state),
            [`${githubStateCookie}=${cookie}; ${stateAttributes}; Max-Age=${githubStateSeconds}`]);
        }
        const clearState = `${githubStateCookie}=; ${stateAttributes}; Max-Age=0`;
        throttleLogin(ip, res);
        const githubError = url.searchParams.get('error');
        const checked = readGithubState(req.headers.cookie, url.searchParams.get('state'), secret);
        const code = url.searchParams.get('code');
        if (githubError || !checked || !code || code.length > 512) {
          return redirect(`/login?error=${githubError === 'access_denied' ? 'github_denied' : 'github_failed'}`, [clearState]);
        }
        let account: User | undefined;
        let unconfirmed = false;
        try {
          const email = accountEmail(await githubAccountEmail(githubFetch, githubClientId!, githubClientSecret!, code, publicBase));
          account = await store.getUserByEmail(email);
          // Returning users sign in as before; only a new account needs the 13+ confirmation from the sign-up form.
          if (!account && !checked.ageConfirmed) unconfirmed = true;
          else if (!account) {
            // OAuth-only accounts get an unguessable password; "Forgot password" can set a real one later.
            const created: User = { id: randomUUID(), email, passwordHash: await hashPassword(randomBytes(32).toString('base64url')), createdAt: new Date().toISOString() };
            account = await store.addUser(created) ? created : await store.getUserByEmail(email);
          }
        } catch {
          account = undefined;
        }
        if (unconfirmed) return redirect('/signup?error=github_age', [clearState]);
        if (!account) return redirect('/login?error=github_failed', [clearState]);
        res.setHeader('Set-Cookie', [clearState, `bugsnap_session=${makeSession(secret, account.id)}; ${attributes}; Max-Age=${sessionSeconds}`]);
        // The session cookie is SameSite=Strict, and browsers withhold it on a redirect chain that GitHub started.
        // A same-origin refresh page makes the next navigation same-site, so /dashboard sees the new session.
        const next = checked.next.replace(/&/g, '&amp;');
        res.statusCode = 200;
        res.setHeader('Content-Type', 'text/html; charset=utf-8');
        res.setHeader('Content-Security-Policy', "default-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'");
        return res.end(`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="robots" content="noindex"><meta http-equiv="refresh" content="0;url=${next}"><title>Signing in | BugSnap</title></head><body><p>Signed in with GitHub. <a href="${next}">Continue to BugSnap</a></p></body></html>`);
      }
      if (resetPaths.includes(path)) {
        const now = new Date(Date.now());
        if (path === '/api/auth/forgot-password') {
          if (!sendEmail) throw new ApiError(503, 'Password reset email is not configured yet.');
          const window = windowOf(resetRequestLimit.seconds);
          const overLimit = async (key: string) =>
            await store.recordAttempt(key, window.start, window.expiresAt, window.now) > resetRequestLimit.attempts;
          if (await overLimit(limitKey('forgot-ip', network))) tooMany(res, window.retryAfter, 'Too many reset requests. Try again later.');
          const email = accountEmail(object(await body(req), ['email']).email);
          // Also cap per address, so nobody can flood one inbox from many networks.
          if (await overLimit(limitKey('forgot-email', email))) tooMany(res, window.retryAfter, 'Too many reset requests. Try again later.');
          const account = await store.getUserByEmail(email);
          if (account) {
            const token = randomBytes(32).toString('base64url');
            await store.createPasswordReset({ tokenHash: sha256(token), userId: account.id,
              expiresAt: new Date(now.getTime() + resetTokenSeconds * 1000).toISOString(), createdAt: now.toISOString() });
            try { await sendEmail({ to: account.email, link: `${configuredOrigin ?? origin}/reset-password?token=${token}` }); }
            catch { console.warn('BugSnap could not send a password reset email.'); }
          }
          // Same answer whether or not the account exists, so the endpoint cannot be used to find accounts.
          return json(res, 200, { ok: true, message: 'If an account exists for that email, a reset link has been sent.' });
        }
        const window = windowOf(resetLimit.seconds);
        if (await store.recordAttempt(limitKey('reset-ip', network), window.start, window.expiresAt, window.now) > resetLimit.attempts) {
          tooMany(res, window.retryAfter, 'Too many reset attempts. Try again later.');
        }
        const data = object(await body(req), ['token', 'newPassword']);
        const password = newPassword(data.newPassword);
        const token = typeof data.token === 'string' && /^[\w-]{43}$/.test(data.token) ? data.token : undefined;
        const reset = token && await store.consumePasswordReset(sha256(token), now.toISOString());
        if (!reset) throw new ApiError(400, 'This reset link is invalid, expired, or already used. Request a new one.');
        await store.updateUserPassword(reset.userId, await hashPassword(password));
        return json(res, 200, { ok: true });
      }
      if (path === '/api/session' || authPaths.includes(path)) {
        if (method === 'DELETE' || path === '/api/auth/logout') {
          const session = readSession(req.headers.cookie, secret);
          if (session) await revocations.revoke(session);
          res.setHeader('Set-Cookie', `bugsnap_session=; ${attributes}; Max-Age=0`);
          return json(res, 204);
        }
        (path === '/api/auth/register' ? throttleRegister : throttleLogin)(ip, res);
        if (path === '/api/auth/register') {
          const window = windowOf(signUpLimit.seconds);
          // Count every sign-up attempt first, so parallel requests cannot slip past the limit.
          if (await store.recordAttempt(limitKey('signup-ip', network), window.start, window.expiresAt, window.now) > signUpLimit.attempts) {
            tooMany(res, window.retryAfter, 'Too many sign-ups from this network. Try again later.');
          }
        }
        const register = path === '/api/auth/register';
        const data = object(await body(req), path === '/api/session' ? ['password'] : register ? ['email', 'password', 'ageConfirmed'] : ['email', 'password']);
        if (register) {
          const email = accountEmail(data.email);
          const password = newPassword(data.password);
          if (data.ageConfirmed !== true) throw new ApiError(400, 'Confirm you are at least 13 years old to create an account.');
          const user: User = { id: randomUUID(), email, passwordHash: await hashPassword(password), createdAt: new Date().toISOString() };
          if (!await store.addUser(user)) throw new ApiError(409, 'An account with this email already exists. Sign in instead.');
          startSession(user.id);
          return json(res, 201, { email });
        }
        if (data.email !== undefined) {
          const email = accountEmail(data.email);
          const password = string(data.password, 256, 'password');
          const fail = await guardSignIn([limitKey('signin-ip', network), limitKey('signin-email', email)], res);
          const user = await store.getUserByEmail(email);
          if (!await verifyPassword(password, user?.passwordHash) || !user) {
            await fail();
            throw new ApiError(401, 'Invalid email or password.');
          }
          startSession(user.id);
          return json(res, 204);
        }
        // Password-only sign-in uses the owner admin key.
        const password = string(data.password, 512, 'password');
        const fail = await guardSignIn([limitKey('signin-ip', network)], res);
        if (!adminKey || !matchesPassword(password, adminKey)) {
          await fail();
          throw new ApiError(401, 'Invalid owner password.');
        }
        startSession(ownerUserId);
        return json(res, 204);
      }
      const ownerApi = path === '/api/me' || path === '/api/projects' || projectMatch || githubMatch || reportId || reportMarkdownId || (path === '/api/reports' && method !== 'POST');
      let user: User | undefined;
      if (demoMode) user = ownerAccount;
      else if (ownerApi || path === '/dashboard') {
        const session = readSession(req.headers.cookie, secret);
        if (session && !await revocations.isRevoked(session.sid) && (session.userId !== ownerUserId || adminKey)) {
          user = await userById(session.userId);
        }
      }
      if (ownerApi && !user) throw new ApiError(401, 'Sign in to manage reports and projects.');
      const view = (project: Project): ProjectView => ({
        projectKey: project.projectKey, name: project.name, hideBadge: project.hideBadge,
        webhookConfigured: Boolean(project.webhookUrl),
        ...(project.githubRepo && { githubRepo: project.githubRepo }),
        githubConnected: Boolean(project.githubRepo && project.githubToken),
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
        return json(res, 200, { hideBadge: project.hideBadge });
      }
      if (user && path === '/api/me') {
        const unlimited = !limited(user.id);
        const me: Me = {
          email: user.email, owner: user.id === ownerUserId,
          projectCount: (await store.listProjects(user.id)).length, projectLimit: unlimited ? null : maxProjects,
          reportsThisMonth: await store.monthlyUsage(user.id, currentMonth()), monthlyReportLimit: unlimited ? null : monthlyReportCap,
          webhooksSupported: true,
        };
        return json(res, 200, me);
      }
      if (user && method === 'GET' && path === '/api/projects') {
        const owned = await store.listProjects(user.id);
        return json(res, 200, owned.map(view));
      }
      if (user && method === 'POST' && path === '/api/projects') {
        const data = object(await body(req), ['name', 'hideBadge', 'webhookUrl']);
        if (data.hideBadge !== undefined && typeof data.hideBadge !== 'boolean') throw new ApiError(400, 'Invalid badge setting.');
        const project: Project = { projectKey: randomUUID(), name: string(data.name, 100, 'name').trim(), hideBadge: data.hideBadge === true, userId: user.id };
        if (data.webhookUrl !== undefined) project.webhookUrl = await checkedWebhook(data.webhookUrl);
        if (!await store.addProject(project, limited(user.id) ? maxProjects : undefined)) {
          throw new ApiError(403, `Each account can have up to ${maxProjects} projects. Delete one to add another, or self-host BugSnap for unlimited projects.`);
        }
        return json(res, 201, view(project));
      }
      if (user && method === 'PATCH' && projectMatch) {
        const current = await ownedProject(projectKey(projectMatch[1]));
        const data = object(await body(req), ['webhookUrl', 'hideBadge']);
        const next: Project = { ...current };
        if (data.hideBadge !== undefined) {
          if (typeof data.hideBadge !== 'boolean') throw new ApiError(400, 'Invalid badge setting.');
          next.hideBadge = data.hideBadge;
        }
        if (data.webhookUrl === null) delete next.webhookUrl;
        else if (data.webhookUrl !== undefined) next.webhookUrl = await checkedWebhook(data.webhookUrl);
        await store.putProject(next);
        return json(res, 200, view(next));
      }
      if (user && method === 'PATCH' && githubMatch) {
        const current = await ownedProject(projectKey(githubMatch[1]));
        const data = object(await body(req), ['repo', 'token']);
        const next: Project = { ...current };
        if (data.repo === null) {
          delete next.githubRepo;
          delete next.githubToken;
        } else {
          next.githubRepo = githubRepo(data.repo);
          if (data.token !== undefined) next.githubToken = githubToken(data.token);
          if (!next.githubToken) throw new ApiError(400, 'Add a fine-grained GitHub token with Issues: Read and write.');
        }
        await store.putProject(next);
        return json(res, 200, view(next));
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
        if (!await store.addReport(report, limited(projectOwner(project)) ? monthlyReportCap : undefined, project.userId)) {
          const created = new Date(report.createdAt);
          const reset = Date.UTC(created.getUTCFullYear(), created.getUTCMonth() + 1, 1);
          res.setHeader('Retry-After', Math.max(1, Math.ceil((reset - Date.now()) / 1000)));
          throw new ApiError(429, 'This BugSnap account reached its monthly fair-use report limit.');
        }
        // Runs after the 201 so a slow webhook or GitHub never delays the reporter.
        if ((project.webhookUrl || (project.githubRepo && project.githubToken)) && activeDispatches < 8) {
          activeDispatches++;
          const tasks: Promise<void>[] = [];
          if (project.webhookUrl) tasks.push(deliverWebhook(project.webhookUrl, webhookPayload(project, report), production, edge)
            .catch(() => console.warn('BugSnap webhook delivery failed.')));
          if (project.githubRepo && project.githubToken) tasks.push(dispatchGithubIssue(githubIssueFor(project.githubRepo, project.githubToken, report))
            .catch(() => console.warn('BugSnap could not open a GitHub issue.')));
          background(Promise.all(tasks).finally(() => { activeDispatches--; }), req);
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
      if (user && method === 'GET' && reportMarkdownId) {
        const report = await ownedReport(reportMarkdownId);
        res.statusCode = 200;
        res.setHeader('Content-Type', 'text/markdown; charset=utf-8');
        return res.end(markdown(report));
      }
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
      if ((method === 'GET' || method === 'HEAD') && path === `/${indexNowKey}.txt`) {
        res.setHeader('Content-Type', 'text/plain; charset=utf-8');
        return res.end(method === 'HEAD' ? undefined : indexNowKey);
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
        } else if (path === '/robots.txt' || path === '/sitemap.xml' || Object.hasOwn(contentPages, path)) {
          data = new TextEncoder().encode(new TextDecoder().decode(data).replaceAll('__BUGSNAP_ORIGIN__', publicBase));
        } else if (path === '/signup' || path === '/reset-password') {
          let html = new TextDecoder().decode(data).replace('<title>Sign in | BugSnap</title>',
            `<title>${path === '/signup' ? 'Sign up' : 'Reset password'} | BugSnap</title>`);
          // Reset links carry a one-time token in the query string, which must not reach third-party analytics.
          if (path === '/reset-password') html = html.replace(/\s*<script defer src="https:\/\/static\.cloudflareinsights\.com[^>]*><\/script>/, '');
          data = new TextEncoder().encode(html);
        } else if (path === '/dashboard' && user) {
          let html = new TextDecoder().decode(data);
          if (demoMode) html = html.replace('id="logout"', 'id="logout" hidden');
          data = new TextEncoder().encode(html);
        }
        const binary = type.startsWith('image/') || type.startsWith('video/');
        res.setHeader('Content-Type', binary ? type : `${type}; charset=utf-8`);
        // Safari will not play a video unless the server answers byte-range requests.
        if (type.startsWith('video/')) {
          res.setHeader('Accept-Ranges', 'bytes');
          const range = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range ?? '');
          if (range && (range[1] || range[2])) {
            const size = data.length;
            const start = range[1] ? Number(range[1]) : Math.max(0, size - Number(range[2]));
            const end = range[1] && range[2] ? Math.min(Number(range[2]), size - 1) : size - 1;
            if (start > end) {
              res.statusCode = 416;
              res.setHeader('Content-Range', `bytes */${size}`);
              return res.end();
            }
            res.statusCode = 206;
            res.setHeader('Content-Range', `bytes ${start}-${end}/${size}`);
            data = data.subarray(start, end + 1);
          }
        }
        if (type === 'text/html') res.setHeader('Content-Security-Policy',
          "default-src 'none'; script-src 'self' https://static.cloudflareinsights.com; style-src 'self' 'unsafe-inline'; img-src 'self' data: https://api.producthunt.com; media-src 'self'; connect-src 'self' https://cloudflareinsights.com; base-uri 'none'; form-action 'none'; frame-ancestors 'none'");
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
