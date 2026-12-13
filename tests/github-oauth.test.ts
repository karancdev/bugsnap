import { once } from 'node:events';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { pickGithubEmail, safeNext, type GithubFetch } from '../src/server/github-oauth.js';
import { createBugSnapServer } from '../src/server/server.js';
import { openStorage } from '../src/server/storage.js';

const servers: ReturnType<typeof createBugSnapServer>[] = [];
afterEach(async () => {
  await Promise.all(servers.splice(0).map(server => new Promise<void>(done => server.close(() => done()))));
});

const credentials = { githubClientId: 'synthetic-client-id', githubClientSecret: 'synthetic-client-secret' };

/** Fakes GitHub's token, user and email endpoints and records each request. */
function fakeGithub({ id = 4242, emails = [{ email: 'Dev@Example.test', primary: true, verified: true }] as unknown, tokenOk = true } = {}) {
  const calls: { url: string; init: RequestInit }[] = [];
  const fetcher: GithubFetch = async (url, init) => {
    calls.push({ url, init });
    if (url === 'https://github.com/login/oauth/access_token') {
      return Response.json(tokenOk ? { access_token: 'synthetic-access-token' } : { error: 'bad_verification_code' });
    }
    if (url === 'https://api.github.com/user') return Response.json({ id, login: 'dev' });
    if (url === 'https://api.github.com/user/emails') return Response.json(emails);
    return new Response('not found', { status: 404 });
  };
  return { calls, fetcher };
}

async function start(options: Partial<Parameters<typeof createBugSnapServer>[0]> = {}) {
  const store = options.store ?? await openStorage();
  const server = createBugSnapServer({ store, assets: resolve('dist'), adminKey: 'synthetic-owner-key', ...options }).listen(0, '127.0.0.1');
  servers.push(server);
  await once(server, 'listening');
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('No port');
  const base = `http://127.0.0.1:${address.port}`;
  const call = (path: string, cookie?: string) => fetch(`${base}${path}`, { redirect: 'manual', headers: cookie ? { Cookie: cookie } : {} });
  /** Starts the flow and returns the state GitHub would echo back plus the state cookie. */
  const begin = async (next?: string, ageConfirmed: string | null = '1') => {
    const query = new URLSearchParams();
    if (next !== undefined) query.set('next', next);
    if (ageConfirmed !== null) query.set('ageConfirmed', ageConfirmed);
    const response = await call(`/api/auth/github${query.size ? `?${query}` : ''}`);
    expect(response.status).toBe(302);
    const location = new URL(response.headers.get('location')!);
    const setCookie = response.headers.get('set-cookie')!;
    return { location, setCookie, state: location.searchParams.get('state')!, cookie: setCookie.split(';')[0]! };
  };
  return { store, base, call, begin };
}

describe('GitHub OAuth', () => {
  it('reports the provider as off until both credentials are set', async () => {
    const off = await start();
    expect(await (await off.call('/api/auth/providers')).json()).toEqual({ github: false });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const half = await start({ githubClientId: 'only-id' });
    warn.mockRestore();
    expect(await (await half.call('/api/auth/providers')).json()).toEqual({ github: false });
    const on = await start(credentials);
    expect(await (await on.call('/api/auth/providers')).json()).toEqual({ github: true });
  });

  it('sends visitors back to the login page when GitHub sign-in is not configured', async () => {
    const { call } = await start();
    for (const path of ['/api/auth/github', '/api/auth/github/callback?code=x&state=y']) {
      const response = await call(path);
      expect(response.status).toBe(302);
      expect(response.headers.get('location')).toBe('/login?error=github_unavailable');
    }
  });

  it('redirects to GitHub with a signed, short-lived, HttpOnly state cookie', async () => {
    const { begin, base } = await start({ ...credentials, githubFetch: fakeGithub().fetcher });
    const { location, setCookie, state } = await begin('/dashboard');
    expect(location.origin + location.pathname).toBe('https://github.com/login/oauth/authorize');
    expect(location.searchParams.get('client_id')).toBe('synthetic-client-id');
    expect(location.searchParams.get('redirect_uri')).toBe(`${base}/api/auth/github/callback`);
    expect(location.searchParams.get('scope')).toBe('read:user user:email');
    expect(state).toMatch(/^[\w-]{32}$/);
    expect(setCookie).toMatch(/^bugsnap_github_state=[\w.-]+; Path=\/api\/auth\/github; HttpOnly; SameSite=Lax; Max-Age=600$/);
    expect(setCookie).not.toContain('synthetic-client-secret');
  });

  it('only accepts same-origin relative next paths', () => {
    expect(safeNext('/dashboard?project=abc')).toBe('/dashboard?project=abc');
    for (const bad of ['https://evil.test/', '//evil.test', '/\\evil.test', 'dashboard', '/"><script>', '', null, undefined, `/${'a'.repeat(250)}`]) {
      expect(safeNext(bad)).toBe('/dashboard');
    }
  });

  it('signs up a new GitHub user, sets a session, and lands on the next path', async () => {
    const github = fakeGithub();
    const { begin, call, store } = await start({ ...credentials, githubFetch: github.fetcher });
    const { state, cookie } = await begin('//evil.test/steal');
    const response = await call(`/api/auth/github/callback?code=synthetic-code&state=${state}`, cookie);
    expect(response.status).toBe(200);
    const page = await response.text();
    expect(page).toContain('content="0;url=/dashboard"');
    expect(page).not.toContain('evil.test');
    expect(response.headers.get('content-security-policy')).toContain("default-src 'none'");
    const cookies = response.headers.getSetCookie();
    expect(cookies.some(value => value.startsWith('bugsnap_github_state=;') && value.includes('Max-Age=0'))).toBe(true);
    const session = cookies.find(value => value.startsWith('bugsnap_session='))!.split(';')[0]!;
    const me = await call('/api/me', session);
    expect(me.status).toBe(200);
    expect(await me.json()).toMatchObject({ email: 'dev@example.test', owner: false });
    expect(await store.getUserByEmail('dev@example.test')).toBeTruthy();
    const exchange = github.calls[0]!;
    expect(JSON.parse(String(exchange.init.body))).toMatchObject({ client_id: 'synthetic-client-id', client_secret: 'synthetic-client-secret', code: 'synthetic-code' });
    expect(github.calls.slice(1).every(entry => (entry.init.headers as Record<string, string>)['User-Agent'] === 'BugSnap')).toBe(true);
  });

  it('links to an existing account with the same email instead of creating a duplicate', async () => {
    const { begin, call, store, base } = await start({ ...credentials, githubFetch: fakeGithub({ emails: [{ email: 'owner@example.test', primary: true, verified: true }] }).fetcher });
    const registered = await fetch(`${base}/api/auth/register`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ageConfirmed: true, email: 'owner@example.test', password: 'correct horse battery' }) });
    expect(registered.status).toBe(201);
    const passwordSession = registered.headers.get('set-cookie')!.split(';')[0]!;
    const project = await fetch(`${base}/api/projects`, { method: 'POST', headers: { 'Content-Type': 'application/json', Cookie: passwordSession }, body: JSON.stringify({ name: 'Linked app' }) });
    expect(project.status).toBe(201);
    const existing = await store.getUserByEmail('owner@example.test');
    const { state, cookie } = await begin('/dashboard', null);
    const response = await call(`/api/auth/github/callback?code=c&state=${state}`, cookie);
    expect(response.status).toBe(200);
    const session = response.headers.getSetCookie().find(value => value.startsWith('bugsnap_session='))!.split(';')[0]!;
    expect(await (await call('/api/me', session)).json()).toMatchObject({ email: 'owner@example.test', projectCount: 1 });
    const projects = await (await call('/api/projects', session)).json() as { name: string }[] | { projects: { name: string }[] };
    expect(JSON.stringify(projects)).toContain('Linked app');
    expect((await store.getUserByEmail('owner@example.test'))!.id).toBe(existing!.id);
    // Password sign-in still works for the linked account.
    const login = await fetch(`${base}/api/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email: 'owner@example.test', password: 'correct horse battery' }) });
    expect(login.ok).toBe(true);
  });

  it('does not create a new GitHub account without the age confirmation, and sends the visitor to sign-up', async () => {
    for (const ageConfirmed of [null, '0', 'yes']) {
      const { begin, call, store } = await start({ ...credentials, githubFetch: fakeGithub().fetcher });
      const { state, cookie } = await begin('/dashboard', ageConfirmed);
      const response = await call(`/api/auth/github/callback?code=c&state=${state}`, cookie);
      expect(response.status).toBe(302);
      expect(response.headers.get('location')).toBe('/signup?error=github_age');
      const cookies = response.headers.getSetCookie();
      expect(cookies.some(value => value.startsWith('bugsnap_github_state=;') && value.includes('Max-Age=0'))).toBe(true);
      expect(cookies.some(value => value.startsWith('bugsnap_session='))).toBe(false);
      expect(await store.getUserByEmail('dev@example.test')).toBeFalsy();
    }
  });

  it('creates a new GitHub account when ageConfirmed=1 or true was sent', async () => {
    for (const ageConfirmed of ['1', 'true']) {
      const { begin, call, store } = await start({ ...credentials, githubFetch: fakeGithub().fetcher });
      const { state, cookie } = await begin('/dashboard', ageConfirmed);
      const response = await call(`/api/auth/github/callback?code=c&state=${state}`, cookie);
      expect(response.status).toBe(200);
      const session = response.headers.getSetCookie().find(value => value.startsWith('bugsnap_session='))!.split(';')[0]!;
      expect(await (await call('/api/me', session)).json()).toMatchObject({ email: 'dev@example.test' });
      expect(await store.getUserByEmail('dev@example.test')).toBeTruthy();
    }
  });

  it('signs in a returning GitHub user without the age confirmation', async () => {
    const { begin, call, store } = await start({ ...credentials, githubFetch: fakeGithub().fetcher });
    const first = await begin('/dashboard', '1');
    expect((await call(`/api/auth/github/callback?code=c&state=${first.state}`, first.cookie)).status).toBe(200);
    const existing = await store.getUserByEmail('dev@example.test');
    const again = await begin('/dashboard', null);
    const response = await call(`/api/auth/github/callback?code=c&state=${again.state}`, again.cookie);
    expect(response.status).toBe(200);
    const session = response.headers.getSetCookie().find(value => value.startsWith('bugsnap_session='))!.split(';')[0]!;
    expect(await (await call('/api/me', session)).json()).toMatchObject({ email: 'dev@example.test' });
    expect((await store.getUserByEmail('dev@example.test'))!.id).toBe(existing!.id);
  });

  it('rejects a missing, mismatched or forged state without calling GitHub', async () => {
    const github = fakeGithub();
    const { begin, call } = await start({ ...credentials, githubFetch: github.fetcher });
    const { state, cookie } = await begin('/dashboard');
    const other = await begin('/dashboard');
    const forged = cookie.replace(/.$/, last => last === 'A' ? 'B' : 'A');
    for (const [query, sentCookie] of [
      [`code=c&state=${state}`, undefined],
      [`code=c`, cookie],
      [`code=c&state=${other.state}`, cookie],
      [`code=c&state=${state}`, forged],
      [`state=${state}`, cookie],
    ] as const) {
      const response = await call(`/api/auth/github/callback?${query}`, sentCookie);
      expect(response.status).toBe(302);
      expect(response.headers.get('location')).toBe('/login?error=github_failed');
      expect(response.headers.get('set-cookie')).not.toContain('bugsnap_session=');
    }
    expect(github.calls).toHaveLength(0);
  });

  it('maps a cancelled GitHub prompt and a failed token exchange to friendly login errors', async () => {
    const denied = await start({ ...credentials, githubFetch: fakeGithub().fetcher });
    const first = await denied.begin('/dashboard');
    const cancel = await denied.call(`/api/auth/github/callback?error=access_denied&state=${first.state}`, first.cookie);
    expect(cancel.headers.get('location')).toBe('/login?error=github_denied');
    const failing = await start({ ...credentials, githubFetch: fakeGithub({ tokenOk: false }).fetcher });
    const second = await failing.begin('/dashboard');
    const failed = await failing.call(`/api/auth/github/callback?code=c&state=${second.state}`, second.cookie);
    expect(failed.status).toBe(302);
    expect(failed.headers.get('location')).toBe('/login?error=github_failed');
    expect(await failing.store.getUserByEmail('dev@example.test')).toBeFalsy();
  });

  it('picks the primary verified email, then any verified one, then a GitHub noreply address', () => {
    expect(pickGithubEmail(1, [{ email: 'a@x.test', verified: true }, { email: 'B@x.test', primary: true, verified: true }])).toBe('b@x.test');
    expect(pickGithubEmail(1, [{ email: 'p@x.test', primary: true, verified: false }, { email: 'v@x.test', verified: true }])).toBe('v@x.test');
    expect(pickGithubEmail(77, [{ email: 'p@x.test', primary: true, verified: false }])).toBe('github-77@users.noreply.github.com');
    expect(pickGithubEmail(77, { message: 'Forbidden' })).toBe('github-77@users.noreply.github.com');
  });

  it('shows the GitHub button hooks and error copy on the login page', async () => {
    const { call } = await start(credentials);
    const html = await (await call('/login')).text();
    expect(html).toContain('id="oauth" hidden');
    expect(html).toContain('href="/api/auth/github?next=/dashboard"');
    expect(html).toContain('Continue with GitHub');
    expect(html).toContain('or use email');
    expect(html).not.toMatch(/<script>(?!<\/script>)/);
  });
});
