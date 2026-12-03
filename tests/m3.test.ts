import { createHmac } from 'node:crypto';
import { once } from 'node:events';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { hashPassword, passwordIterations, verifyPassword } from '../src/server/accounts.js';
import { verifyStripeSignature } from '../src/server/billing.js';
import { createBugSnapServer } from '../src/server/server.js';
import { openStorage, type Storage } from '../src/server/storage.js';

const sample = {
  description: 'Example bug', category: 'bug',
  context: { url: 'https://example.test/app', viewport: { width: 800, height: 600 },
    capturedAt: '2026-12-03T00:00:00.000Z', userAgent: 'Test Browser', errors: [] },
};
const webhookSecret = 'whsec_synthetic';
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
    const response = await call('/api/auth/register', { method: 'POST', data: { email, password } });
    expect(response.status).toBe(201);
    return cookieOf(response);
  };
  return { store, base, call, cookieOf, register };
}

const sign = (body: string, secret = webhookSecret, timestamp = Math.floor(Date.now() / 1000)) =>
  `t=${timestamp},v1=${createHmac('sha256', secret).update(`${timestamp}.${body}`).digest('hex')}`;

describe('accounts', () => {
  it('stores PBKDF2-SHA256 hashes with at least 100k iterations and verifies them', async () => {
    const hash = await hashPassword('correct horse battery');
    expect(passwordIterations).toBeGreaterThanOrEqual(100_000);
    expect(hash).toMatch(/^pbkdf2-sha256\$100000\$[A-Za-z0-9+/=]+\$[A-Za-z0-9+/=]+$/);
    expect(await verifyPassword('correct horse battery', hash)).toBe(true);
    expect(await verifyPassword('wrong horse battery', hash)).toBe(false);
    expect(await verifyPassword('correct horse battery', undefined)).toBe(false);
  });

  it('registers a Free account with a session cookie and rejects weak or duplicate sign-ups', async () => {
    const { call, cookieOf } = await start();
    const response = await call('/api/auth/register', { method: 'POST', data: { email: 'Ada@Example.test', password: 'correct horse battery' } });
    expect(response.status).toBe(201);
    expect(response.headers.get('set-cookie')).toMatch(/bugsnap_session=.+HttpOnly; SameSite=Strict/);
    const me = await (await call('/api/me', { cookie: cookieOf(response) })).json();
    expect(me).toMatchObject({ email: 'ada@example.test', plan: 'free', owner: false, projectLimit: 1, monthlyReportLimit: 25, billingConfigured: false });
    expect((await call('/api/auth/register', { method: 'POST', data: { email: 'ada@example.test', password: 'another password' } })).status).toBe(409);
    expect((await call('/api/auth/register', { method: 'POST', data: { email: 'bob@example.test', password: 'short' } })).status).toBe(400);
    expect((await call('/api/auth/register', { method: 'POST', data: { email: 'not-an-email', password: 'correct horse battery' } })).status).toBe(400);
    expect((await call('/api/me')).status).toBe(401);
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
    for (let i = 0; i < 9; i++) statuses.push((await call('/api/auth/register', { method: 'POST', data: { email: `u${i}@example.test`, password: 'x' } })).status);
    expect(statuses.slice(0, 8).every(status => status === 400)).toBe(true);
    expect(statuses[8]).toBe(429);
  });

  it('keeps owner admin-key sign-in as a Pro owner account', async () => {
    const { call, cookieOf } = await start();
    const login = await call('/api/session', { method: 'POST', data: { password: 'synthetic-owner-key' } });
    expect(login.status).toBe(204);
    expect(await (await call('/api/me', { cookie: cookieOf(login) })).json())
      .toMatchObject({ plan: 'pro', owner: true, projectLimit: null, monthlyReportLimit: null });
    expect((await call('/api/session', { method: 'POST', data: { password: 'wrong owner key' } })).status).toBe(401);
  });

  it('serves the sign-up page with the account form and owner key fallback', async () => {
    const { call } = await start();
    for (const path of ['/signup', '/login']) {
      const html = await (await call(path)).text();
      expect(html).toContain('id="account-form"');
      expect(html).toContain('Owner key');
    }
  });
});

describe('tenants and plans', () => {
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

  it('limits Free accounts to one project and badge on, while Pro is unlimited', async () => {
    const { call, store, register } = await start();
    const ada = await register('ada@example.test');
    const first = await call('/api/projects', { method: 'POST', cookie: ada, data: { name: 'One' } });
    expect(first.status).toBe(201);
    const { projectKey } = await first.json();
    expect((await call('/api/projects', { method: 'POST', cookie: ada, data: { name: 'Two' } })).status).toBe(402);
    expect((await call(`/api/projects/${projectKey}`, { method: 'PATCH', cookie: ada, data: { hideBadge: true } })).status).toBe(402);
    expect(await (await call(`/api/widget/${projectKey}`)).json()).toEqual({ hideBadge: false });
    const user = (await store.getUserByEmail('ada@example.test'))!;
    await store.updateUser(user.id, { plan: 'pro' });
    expect((await call('/api/projects', { method: 'POST', cookie: ada, data: { name: 'Two' } })).status).toBe(201);
    expect((await call('/api/projects', { method: 'POST', cookie: ada, data: { name: 'Three' } })).status).toBe(201);
    expect((await call(`/api/projects/${projectKey}`, { method: 'PATCH', cookie: ada, data: { hideBadge: true } })).status).toBe(200);
    expect(await (await call(`/api/widget/${projectKey}`)).json()).toEqual({ hideBadge: true });
  });

  it('applies the Free monthly report cap to account projects', async () => {
    const { call, register } = await start({ freeCap: 2 });
    const ada = await register('ada@example.test');
    const { projectKey } = await (await call('/api/projects', { method: 'POST', cookie: ada, data: { name: 'One' } })).json();
    const statuses = [];
    for (let i = 0; i < 3; i++) statuses.push((await call('/api/reports', { method: 'POST', data: { ...sample, projectKey } })).status);
    expect(statuses).toEqual([201, 201, 429]);
  });

  it('deletes a project with its reports and frees the Free project slot', async () => {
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

describe('billing', () => {
  it('returns 501 for checkout, portal, and webhook when Stripe is not configured', async () => {
    const { call, register } = await start();
    const ada = await register('ada@example.test');
    expect((await call('/api/billing/checkout', { method: 'POST', cookie: ada })).status).toBe(501);
    expect((await call('/api/billing/portal', { method: 'POST', cookie: ada })).status).toBe(501);
    expect((await call('/api/billing/webhook', { method: 'POST', raw: '{}', headers: { 'Stripe-Signature': sign('{}') } })).status).toBe(501);
    expect((await call('/api/billing/checkout', { method: 'POST' })).status).toBe(401);
  });

  it('creates a Stripe Checkout session for the signed-in user', async () => {
    const sent: { url: string; body: URLSearchParams; auth: string | null }[] = [];
    const fakeFetch = (async (url: string, init: RequestInit) => {
      sent.push({ url, body: new URLSearchParams(String(init.body)), auth: new Headers(init.headers).get('authorization') });
      return Response.json({ id: 'cs_test', url: 'https://checkout.stripe.test/cs_test' });
    }) as typeof fetch;
    const { call, store, register } = await start({
      publicOrigin: 'http://127.0.0.1:3000',
      stripe: { secretKey: 'sk_test_synthetic', priceId: 'price_pro', webhookSecret, fetch: fakeFetch },
    });
    const ada = await register('ada@example.test');
    expect(await (await call('/api/me', { cookie: ada })).json()).toMatchObject({ billingConfigured: true, billingPortal: false });
    const response = await call('/api/billing/checkout', { method: 'POST', cookie: ada });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ url: 'https://checkout.stripe.test/cs_test' });
    const user = (await store.getUserByEmail('ada@example.test'))!;
    expect(sent[0]!.url).toBe('https://api.stripe.com/v1/checkout/sessions');
    expect(sent[0]!.auth).toBe('Bearer sk_test_synthetic');
    expect(Object.fromEntries(sent[0]!.body)).toMatchObject({
      mode: 'subscription', 'line_items[0][price]': 'price_pro', client_reference_id: user.id,
      customer_email: 'ada@example.test', success_url: 'http://127.0.0.1:3000/dashboard?billing=success',
    });
  });

  it('verifies webhook signatures and upgrades then downgrades the account', async () => {
    const { call, store, register } = await start({ stripe: { webhookSecret } });
    const ada = await register('ada@example.test');
    const user = (await store.getUserByEmail('ada@example.test'))!;
    const post = (body: string, signature: string) => call('/api/billing/webhook', {
      method: 'POST', raw: body, headers: { 'Content-Type': 'application/json', 'Stripe-Signature': signature, Origin: 'https://stripe.test' },
    });
    const completed = JSON.stringify({ type: 'checkout.session.completed', data: { object: {
      mode: 'subscription', client_reference_id: user.id, customer: 'cus_1', subscription: 'sub_1' } } });
    expect((await post(completed, sign(completed, 'whsec_wrong'))).status).toBe(400);
    expect((await post(completed, sign(completed, webhookSecret, Math.floor(Date.now() / 1000) - 301))).status).toBe(400);
    expect((await post(completed, 't=1,v1=00')).status).toBe(400);
    expect((await post(`${completed} `, sign(completed))).status).toBe(400);
    expect((await store.getUser(user.id))!.plan).toBe('free');
    expect((await post(completed, sign(completed))).status).toBe(200);
    expect(await (await call('/api/me', { cookie: ada })).json()).toMatchObject({ plan: 'pro', projectLimit: null });
    expect((await store.getUser(user.id))).toMatchObject({ stripeCustomerId: 'cus_1', stripeSubscriptionId: 'sub_1' });
    const deleted = JSON.stringify({ type: 'customer.subscription.deleted', data: { object: {
      id: 'sub_1', customer: 'cus_1', status: 'canceled', metadata: {} } } });
    expect((await post(deleted, sign(deleted))).status).toBe(200);
    expect(await (await call('/api/me', { cookie: ada })).json()).toMatchObject({ plan: 'free', projectLimit: 1 });
    const updated = JSON.stringify({ type: 'customer.subscription.updated', data: { object: {
      id: 'sub_2', customer: 'cus_1', status: 'active', metadata: { userId: user.id } } } });
    expect((await post(updated, sign(updated))).status).toBe(200);
    expect((await store.getUser(user.id))!.plan).toBe('pro');
  });

  it('accepts any matching v1 signature and rejects malformed headers', async () => {
    const body = new TextEncoder().encode('{"ok":true}');
    const now = 1_800_000_000;
    const good = sign('{"ok":true}', webhookSecret, now);
    expect(await verifyStripeSignature(body, `${good},v1=deadbeef`, webhookSecret, now)).toBe(true);
    expect(await verifyStripeSignature(body, good, webhookSecret, now + 301)).toBe(false);
    expect(await verifyStripeSignature(body, 'v1=abc', webhookSecret, now)).toBe(false);
    expect(await verifyStripeSignature(body, undefined, webhookSecret, now)).toBe(false);
  });
});
