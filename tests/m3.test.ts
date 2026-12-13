import { once } from 'node:events';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { hashPassword, passwordIterations, verifyPassword } from '../src/server/accounts.js';
import { createBugSnapServer } from '../src/server/server.js';
import { openStorage, type Storage } from '../src/server/storage.js';

const sample = {
  description: 'Example bug', category: 'bug',
  context: { url: 'https://example.test/app', viewport: { width: 800, height: 600 },
    capturedAt: '2026-12-03T00:00:00.000Z', userAgent: 'Test Browser', errors: [] },
};
const servers: ReturnType<typeof createBugSnapServer>[] = [];
afterEach(async () => {
  await Promise.all(servers.splice(0).map(server => new Promise<void>(done => server.close(() => done()))));
});

async function start(options: Partial<Parameters<typeof createBugSnapServer>[0]> = {}) {
  const store: Storage = options.store ?? await openStorage();
  const server = createBugSnapServer({ store, assets: resolve('dist'), adminKey: 'synthetic-owner-key', ...options }).listen(0, '127.0.0.1');
  servers.push(server);
  await once(server, 'listening');
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('No port');
  const base = `http://127.0.0.1:${address.port}`;
  const call = (path: string, { method = 'GET', data, cookie, headers = {}, raw }: {
    method?: string; data?: unknown; cookie?: string; headers?: Record<string, string>; raw?: string;
  } = {}) => fetch(`${base}${path}`, {
    method,
    headers: { ...(data !== undefined && { 'Content-Type': 'application/json' }), ...(cookie && { Cookie: cookie }), ...headers },
    body: raw ?? (data === undefined ? undefined : JSON.stringify(data)),
  });
  const cookieOf = (response: Response) => response.headers.get('set-cookie')!.split(';')[0]!;
  const register = async (email: string, password = 'correct horse battery') => {
    const response = await call('/api/auth/register', { method: 'POST', data: { ageConfirmed: true, email, password } });
    expect(response.status).toBe(201);
    return cookieOf(response);
  };
  return { store, base, call, cookieOf, register };
}

describe('accounts', () => {
  it('stores PBKDF2-SHA256 hashes with at least 100k iterations and verifies them', async () => {
    const hash = await hashPassword('correct horse battery');
    expect(passwordIterations).toBeGreaterThanOrEqual(100_000);
    expect(hash).toMatch(/^pbkdf2-sha256\$100000\$[A-Za-z0-9+/=]+\$[A-Za-z0-9+/=]+$/);
    expect(await verifyPassword('correct horse battery', hash)).toBe(true);
    expect(await verifyPassword('wrong horse battery', hash)).toBe(false);
    expect(await verifyPassword('correct horse battery', undefined)).toBe(false);
  });

  it('registers an account with a session cookie and rejects weak or duplicate sign-ups', async () => {
    const { call, cookieOf } = await start();
    const response = await call('/api/auth/register', { method: 'POST', data: { ageConfirmed: true, email: 'Ada@Example.test', password: 'correct horse battery' } });
    expect(response.status).toBe(201);
    expect(response.headers.get('set-cookie')).toMatch(/bugsnap_session=.+HttpOnly; SameSite=Strict/);
    const me = await (await call('/api/me', { cookie: cookieOf(response) })).json();
    expect(me).toMatchObject({ email: 'ada@example.test', owner: false, projectCount: 0, projectLimit: 5, reportsThisMonth: 0, monthlyReportLimit: 100 });
    expect((await call('/api/auth/register', { method: 'POST', data: { ageConfirmed: true, email: 'ada@example.test', password: 'another password' } })).status).toBe(409);
    expect((await call('/api/auth/register', { method: 'POST', data: { ageConfirmed: true, email: 'bob@example.test', password: 'short' } })).status).toBe(400);
    expect((await call('/api/auth/register', { method: 'POST', data: { ageConfirmed: true, email: 'not-an-email', password: 'correct horse battery' } })).status).toBe(400);
    expect((await call('/api/me')).status).toBe(401);
  });

  it('requires the age confirmation on email sign-up and creates no account without it', async () => {
    const { call } = await start();
    for (const ageConfirmed of [undefined, false, 'yes']) {
      const underage = await call('/api/auth/register', { method: 'POST', data: { ageConfirmed, email: 'kid@example.test', password: 'correct horse battery' } });
      expect(underage.status).toBe(400);
      expect((await underage.json()).error).toBe('Confirm you are at least 13 years old to create an account.');
    }
    expect((await call('/api/auth/login', { method: 'POST', data: { email: 'kid@example.test', password: 'correct horse battery' } })).status).toBe(401);
    expect((await call('/api/auth/login', { method: 'POST', data: { email: 'kid@example.test', password: 'correct horse battery', ageConfirmed: true } })).status).toBe(400);
  });

  it('signs in with email and password and rejects a wrong password or unknown email', async () => {
    const { call, cookieOf, register } = await start();
    await register('ada@example.test');
    const login = await call('/api/auth/login', { method: 'POST', data: { email: 'ADA@example.test', password: 'correct horse battery' } });
    expect(login.status).toBe(204);
    expect((await call('/api/me', { cookie: cookieOf(login) })).status).toBe(200);
    const wrong = await call('/api/auth/login', { method: 'POST', data: { email: 'ada@example.test', password: 'wrong horse battery' } });
    expect(wrong.status).toBe(401);
    expect(wrong.headers.get('set-cookie')).toBeNull();
    expect((await call('/api/auth/login', { method: 'POST', data: { email: 'nobody@example.test', password: 'correct horse battery' } })).status).toBe(401);
  });

  it('rate-limits registration attempts', async () => {
    const { call } = await start();
    const statuses: number[] = [];
    for (let i = 0; i < 6; i++) statuses.push((await call('/api/auth/register', { method: 'POST', data: { ageConfirmed: true, email: `u${i}@example.test`, password: 'x' } })).status);
    expect(statuses.slice(0, 5).every(status => status === 400)).toBe(true);
    expect(statuses[5]).toBe(429);
  });

  it('keeps owner admin-key sign-in as an unlimited owner account', async () => {
    const { call, cookieOf } = await start();
    const login = await call('/api/session', { method: 'POST', data: { password: 'synthetic-owner-key' } });
    expect(login.status).toBe(204);
    expect(await (await call('/api/me', { cookie: cookieOf(login) })).json())
      .toMatchObject({ owner: true, projectLimit: null, monthlyReportLimit: null });
    expect((await call('/api/session', { method: 'POST', data: { password: 'wrong owner key' } })).status).toBe(401);
  });

  it('serves the sign-up page with the account form and owner key fallback', async () => {
    const { call } = await start();
    for (const path of ['/signup', '/login']) {
      const html = await (await call(path)).text();
      expect(html).toContain('id="account-form"');
      expect(html).toContain('Owner key');
      expect(html).toContain('<label class="age-check" id="age-row" hidden><input type="checkbox" name="ageConfirmed" value="yes"> <span>I confirm I am at least 13 years old</span></label>');
      expect(html).toContain('New account? Tick the age confirmation below, then continue with GitHub.');
    }
  });
});

describe('tenants and fair-use limits', () => {
  it('isolates projects and reports between accounts', async () => {
    const { call, register } = await start();
    const ada = await register('ada@example.test');
    const bob = await register('bob@example.test');
    const project = await (await call('/api/projects', { method: 'POST', cookie: ada, data: { name: 'Ada app' } })).json();
    const report = await (await call('/api/reports', { method: 'POST', data: { ...sample, projectKey: project.projectKey } })).json();
    expect(await (await call('/api/projects', { cookie: bob })).json()).toEqual([]);
    expect((await call(`/api/reports?projectKey=${project.projectKey}`, { cookie: bob })).status).toBe(404);
    expect((await call(`/api/reports/${report.id}`, { cookie: bob })).status).toBe(404);
    expect((await call(`/api/reports/${report.id}`, { method: 'PATCH', cookie: bob, data: { status: 'resolved' } })).status).toBe(404);
    expect((await call(`/api/reports/${report.id}`, { method: 'DELETE', cookie: bob })).status).toBe(404);
    expect((await call(`/api/projects/${project.projectKey}`, { method: 'PATCH', cookie: bob, data: { webhookUrl: null } })).status).toBe(404);
    expect((await call(`/api/projects/${project.projectKey}`, { method: 'DELETE', cookie: bob })).status).toBe(404);
    expect((await call(`/api/reports/${report.id}`, { cookie: ada })).status).toBe(200);
    expect((await (await call('/api/projects', { cookie: ada })).json()).map((p: { name: string }) => p.name)).toEqual(['Ada app']);
  });

  it('allows up to five projects per account, frees a slot on delete, and leaves the owner unlimited', async () => {
    const { call, register } = await start();
    const ada = await register('ada@example.test');
    const keys: string[] = [];
    for (let i = 1; i <= 5; i++) {
      const response = await call('/api/projects', { method: 'POST', cookie: ada, data: { name: `P${i}` } });
      expect(response.status).toBe(201);
      keys.push((await response.json()).projectKey);
    }
    const denied = await call('/api/projects', { method: 'POST', cookie: ada, data: { name: 'P6' } });
    expect(denied.status).toBe(403);
    expect((await denied.json()).error).toMatch(/up to 5 projects.*self-host/);
    expect(await (await call('/api/me', { cookie: ada })).json()).toMatchObject({ projectCount: 5, projectLimit: 5 });
    expect((await call(`/api/projects/${keys[0]}`, { method: 'DELETE', cookie: ada })).status).toBe(204);
    expect((await call('/api/projects', { method: 'POST', cookie: ada, data: { name: 'P6' } })).status).toBe(201);
    const owner = await start({ maxProjects: 1 });
    const cookie = owner.cookieOf(await owner.call('/api/session', { method: 'POST', data: { password: 'synthetic-owner-key' } }));
    for (const name of ['A', 'B', 'C']) expect((await owner.call('/api/projects', { method: 'POST', cookie, data: { name } })).status).toBe(201);
  });

  it('lets every account hide the badge on create or later', async () => {
    const { call, register } = await start();
    const ada = await register('ada@example.test');
    const created = await (await call('/api/projects', { method: 'POST', cookie: ada, data: { name: 'One', hideBadge: true } })).json();
    expect(created.hideBadge).toBe(true);
    expect(await (await call(`/api/widget/${created.projectKey}`)).json()).toEqual({ hideBadge: true });
    expect((await call(`/api/projects/${created.projectKey}`, { method: 'PATCH', cookie: ada, data: { hideBadge: false } })).status).toBe(200);
    expect(await (await call(`/api/widget/${created.projectKey}`)).json()).toEqual({ hideBadge: false });
    expect((await call(`/api/projects/${created.projectKey}`, { method: 'PATCH', cookie: ada, data: { hideBadge: 'yes' } })).status).toBe(400);
  });

  it('applies the monthly report cap across all projects of an account', async () => {
    const { call, register } = await start({ monthlyReportCap: 3 });
    const ada = await register('ada@example.test');
    const one = (await (await call('/api/projects', { method: 'POST', cookie: ada, data: { name: 'One' } })).json()).projectKey;
    const two = (await (await call('/api/projects', { method: 'POST', cookie: ada, data: { name: 'Two' } })).json()).projectKey;
    const statuses = [];
    for (const projectKey of [one, two, one, two]) statuses.push((await call('/api/reports', { method: 'POST', data: { ...sample, projectKey } })).status);
    expect(statuses).toEqual([201, 201, 201, 429]);
    expect(await (await call('/api/me', { cookie: ada })).json()).toMatchObject({ reportsThisMonth: 3, monthlyReportLimit: 3 });
  });

  it('deletes a project with its reports', async () => {
    const { call, register } = await start();
    const ada = await register('ada@example.test');
    const { projectKey } = await (await call('/api/projects', { method: 'POST', cookie: ada, data: { name: 'One' } })).json();
    const report = await (await call('/api/reports', { method: 'POST', data: { ...sample, projectKey } })).json();
    expect((await call(`/api/projects/${projectKey}`, { method: 'DELETE', cookie: ada })).status).toBe(204);
    expect((await call(`/api/reports/${report.id}`, { cookie: ada })).status).toBe(404);
    expect((await call(`/api/projects/${projectKey}`, { method: 'DELETE', cookie: ada })).status).toBe(404);
    expect((await call('/api/reports', { method: 'POST', data: { ...sample, projectKey } })).status).toBe(404);
    expect(await (await call('/api/projects', { cookie: ada })).json()).toEqual([]);
    expect((await call('/api/projects', { method: 'POST', cookie: ada, data: { name: 'Again' } })).status).toBe(201);
    expect((await call(`/api/projects/${projectKey}`, { method: 'DELETE' })).status).toBe(401);
  });
});

describe('launch hardening', () => {
  it('keeps the default 100-report monthly cap across project delete and recreate', async () => {
    const { call, register } = await start({ ipLimit: 1000 });
    const ada = await register('ada@example.test');
    const first = await (await call('/api/projects', { method: 'POST', cookie: ada, data: { name: 'One' } })).json();
    for (let i = 0; i < 100; i++) {
      expect((await call('/api/reports', { method: 'POST', data: { ...sample, projectKey: first.projectKey } })).status).toBe(201);
    }
    expect((await call('/api/reports', { method: 'POST', data: { ...sample, projectKey: first.projectKey } })).status).toBe(429);
    expect((await call(`/api/projects/${first.projectKey}`, { method: 'DELETE', cookie: ada })).status).toBe(204);
    const second = await (await call('/api/projects', { method: 'POST', cookie: ada, data: { name: 'Two' } })).json();
    const denied = await call('/api/reports', { method: 'POST', data: { ...sample, projectKey: second.projectKey } });
    expect(denied.status).toBe(429);
    expect(Number(denied.headers.get('retry-after'))).toBeGreaterThan(0);
  });

  it('counts other accounts separately and seeds account usage from older project counters', async () => {
    const store = await openStorage();
    await store.putProject({ projectKey: 'a1', name: 'A1', hideBadge: false, userId: 'u1' });
    await store.putProject({ projectKey: 'b1', name: 'B1', hideBadge: false, userId: 'u2' });
    const report = (projectKey: string, id: string) => ({ ...sample, projectKey, category: 'bug' as const, id, status: 'open' as const, createdAt: '2026-12-03T00:00:00.000Z' });
    expect(await store.addReport(report('a1', 'r1'), undefined)).toBe(true);
    expect(await store.addReport(report('a1', 'r2'), undefined)).toBe(true);
    expect(await store.addReport(report('a1', 'r3'), 3, 'u1')).toBe(true);
    expect(await store.addReport(report('a1', 'r4'), 3, 'u1')).toBe(false);
    expect(await store.addReport(report('b1', 'r5'), 3, 'u2')).toBe(true);
  });

  it('refuses to start on the edge runtime without a session secret', () => {
    expect(() => createBugSnapServer({ store: {} as Storage, assets: '', edge: true, publicOrigin: 'https://bugsnap.example' }))
      .toThrow(/BUGSNAP_SESSION_SECRET/);
    expect(() => createBugSnapServer({ store: {} as Storage, assets: '', edge: true, publicOrigin: 'https://bugsnap.example', sessionSecret: 'synthetic-secret' }).close())
      .not.toThrow();
  });

  it('rate-limits sign-ups and sign-ins in separate buckets', async () => {
    const { call, register } = await start();
    const login = () => call('/api/auth/login', { method: 'POST', data: { email: 'nobody@example.test', password: 'wrong horse battery' } });
    for (let i = 0; i < 8; i++) expect((await login()).status).toBe(401);
    expect((await login()).status).toBe(429);
    await register('ada@example.test');

    const other = await start();
    const badSignup = () => other.call('/api/auth/register', { method: 'POST', data: { ageConfirmed: true, email: 'bad', password: 'x' } });
    for (let i = 0; i < 5; i++) expect((await badSignup()).status).toBe(400);
    expect((await badSignup()).status).toBe(429);
    expect((await other.call('/api/session', { method: 'POST', data: { password: 'synthetic-owner-key' } })).status).toBe(204);
  });
});

describe('password reset', () => {
  const outbox = () => {
    const sent: { to: string; link: string }[] = [];
    return { sent, sendResetEmail: async (email: { to: string; link: string }) => { sent.push(email); } };
  };
  const tokenOf = (link: string) => new URL(link).searchParams.get('token')!;
  const generic = { ok: true, message: 'If an account exists for that email, a reset link has been sent.' };

  it('accepts 6-character passwords and rejects 5-character ones', async () => {
    const { call } = await start();
    expect((await call('/api/auth/register', { method: 'POST', data: { ageConfirmed: true, email: 'six@example.test', password: 'abcdef' } })).status).toBe(201);
    const short = await call('/api/auth/register', { method: 'POST', data: { ageConfirmed: true, email: 'five@example.test', password: 'abcde' } });
    expect(short.status).toBe(400);
    expect((await short.json()).error).toContain('6');
  });

  it('answers 503 when no reset email sender is configured', async () => {
    const { call, register } = await start();
    await register('ada@example.test');
    const response = await call('/api/auth/forgot-password', { method: 'POST', data: { email: 'ada@example.test' } });
    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({ error: 'Password reset email is not configured yet.' });
  });

  it('emails a one-time link that sets a new password', async () => {
    const mail = outbox();
    const { base, call, register } = await start({ sendResetEmail: mail.sendResetEmail });
    await register('ada@example.test');
    const forgot = await call('/api/auth/forgot-password', { method: 'POST', data: { email: 'ADA@example.test' } });
    expect(forgot.status).toBe(200);
    expect(await forgot.json()).toEqual(generic);
    expect(mail.sent).toHaveLength(1);
    expect(mail.sent[0]!.to).toBe('ada@example.test');
    expect(mail.sent[0]!.link).toMatch(new RegExp(`^${base}/reset-password\\?token=[\\w-]{43}$`));
    const token = tokenOf(mail.sent[0]!.link);
    expect((await call('/api/auth/reset-password', { method: 'POST', data: { token, newPassword: 'abcde' } })).status).toBe(400);
    const reset = await call('/api/auth/reset-password', { method: 'POST', data: { token, newPassword: 'fresh1' } });
    expect(reset.status).toBe(200);
    expect(await reset.json()).toEqual({ ok: true });
    expect((await call('/api/auth/login', { method: 'POST', data: { email: 'ada@example.test', password: 'correct horse battery' } })).status).toBe(401);
    expect((await call('/api/auth/login', { method: 'POST', data: { email: 'ada@example.test', password: 'fresh1' } })).status).toBe(204);
    const reused = await call('/api/auth/reset-password', { method: 'POST', data: { token, newPassword: 'another1' } });
    expect(reused.status).toBe(400);
    expect((await reused.json()).error).toMatch(/invalid, expired, or already used/);
    const page = await call('/reset-password?token=abc');
    expect(page.status).toBe(200);
    expect(await page.text()).toContain('<title>Reset password | BugSnap</title>');
  });

  it('rejects invalid and expired tokens', async () => {
    const mail = outbox();
    const { call, register } = await start({ sendResetEmail: mail.sendResetEmail });
    await register('ada@example.test');
    for (const token of ['nope', 'A'.repeat(43), 42]) {
      expect((await call('/api/auth/reset-password', { method: 'POST', data: { token, newPassword: 'fresh1' } })).status).toBe(400);
    }
    await call('/api/auth/forgot-password', { method: 'POST', data: { email: 'ada@example.test' } });
    const token = tokenOf(mail.sent[0]!.link);
    const later = Date.now() + 61 * 60 * 1000;
    const clock = vi.spyOn(Date, 'now').mockReturnValue(later);
    try {
      expect((await call('/api/auth/reset-password', { method: 'POST', data: { token, newPassword: 'fresh1' } })).status).toBe(400);
    } finally { clock.mockRestore(); }
    expect((await call('/api/auth/login', { method: 'POST', data: { email: 'ada@example.test', password: 'correct horse battery' } })).status).toBe(204);
  });

  it('gives the same answer for unknown emails and sends nothing', async () => {
    const mail = outbox();
    const { call } = await start({ sendResetEmail: mail.sendResetEmail });
    const response = await call('/api/auth/forgot-password', { method: 'POST', data: { email: 'nobody@example.test' } });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual(generic);
    expect(mail.sent).toHaveLength(0);
  });

  it('rate-limits reset requests to 5 an hour per network', async () => {
    const mail = outbox();
    const { call } = await start({ sendResetEmail: mail.sendResetEmail });
    const statuses: number[] = [];
    for (let i = 0; i < 6; i++) statuses.push((await call('/api/auth/forgot-password', { method: 'POST', data: { email: `u${i}@example.test` } })).status);
    expect(statuses).toEqual([200, 200, 200, 200, 200, 429]);
  });
});
