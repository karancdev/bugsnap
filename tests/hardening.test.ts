import { once } from 'node:events';
import { request as httpRequest } from 'node:http';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { d1Storage } from '../src/server/d1-storage.js';
import { clientNetwork, createBugSnapServer } from '../src/server/server.js';
import { openStorage, type Storage } from '../src/server/storage.js';
import { sqliteD1 } from './sqlite-d1.js';

type Options = Partial<Parameters<typeof createBugSnapServer>[0]>;
type Reply = { status: number; headers: Record<string, string | string[] | undefined>; text: string };
const servers: ReturnType<typeof createBugSnapServer>[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  await Promise.all(servers.splice(0).map(server => new Promise<void>(done => server.close(() => done()))));
});

// Sends raw HTTP so tests can set Host and client-IP headers, which fetch does not allow.
async function start(options: Options & { store: Storage }) {
  const server = createBugSnapServer({ assets: resolve('dist'), adminKey: 'synthetic-owner-key', ...options }).listen(0, '127.0.0.1');
  servers.push(server);
  await once(server, 'listening');
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('No port');
  const host = options.publicOrigin ? new URL(options.publicOrigin).host : `127.0.0.1:${address.port}`;
  return (path: string, { method = 'GET', data, headers = {} }: { method?: string; data?: unknown; headers?: Record<string, string> } = {}) =>
    new Promise<Reply>((done, fail) => {
      const req = httpRequest({ hostname: '127.0.0.1', port: address.port, path, method,
        headers: { Host: host, ...(data !== undefined && { 'Content-Type': 'application/json' }), ...headers } }, res => {
        let text = '';
        res.setEncoding('utf8');
        res.on('data', chunk => { text += chunk; });
        res.on('end', () => done({ status: res.statusCode ?? 0, headers: res.headers, text }));
        res.on('error', fail);
      });
      req.on('error', fail);
      req.end(data === undefined ? undefined : JSON.stringify(data));
    });
}
const cookieOf = (reply: Reply) => String(reply.headers['set-cookie']).split(';')[0]!;
const edge = { edge: true, publicOrigin: 'https://bugsnap.example', sessionSecret: 'synthetic-session-secret' };
const viaWorker = (ip: string) => ({ 'X-BugSnap-Client-IP': ip });

describe('persistent auth rate limits', () => {
  it('blocks the 11th failed sign-in from one IP across Worker isolates sharing D1, with Retry-After', async () => {
    const store = d1Storage(sqliteD1());
    const isolates = await Promise.all([start({ store, ...edge }), start({ store, ...edge }), start({ store, ...edge })]);
    const attempt = (i: number) => isolates[i % 3]!('/api/auth/login', { method: 'POST', headers: viaWorker('198.51.100.7'),
      data: { email: `user${i}@example.test`, password: 'wrong horse battery' } });
    for (let i = 0; i < 10; i++) expect((await attempt(i)).status).toBe(401);
    const blocked = await attempt(10);
    expect(blocked.status).toBe(429);
    expect(Number(blocked.headers['retry-after'])).toBeGreaterThan(0);
    expect(Number(blocked.headers['retry-after'])).toBeLessThanOrEqual(900);
    expect(JSON.parse(blocked.text).error).toMatch(/Too many failed sign-in attempts\. Try again in \d+ minutes?\./);
    expect((await isolates[0]!('/api/auth/login', { method: 'POST', headers: viaWorker('198.51.100.8'),
      data: { email: 'fresh@example.test', password: 'wrong horse battery' } })).status).toBe(401);
  });

  it('limits failed sign-ins per email even when each attempt comes from a new IP, and keeps working for others', async () => {
    const store = d1Storage(sqliteD1());
    const call = await start({ store, ...edge });
    const ada = await call('/api/auth/register', { method: 'POST', headers: viaWorker('192.0.2.1'), data: { ageConfirmed: true, email: 'ada@example.test', password: 'correct horse battery' } });
    expect(ada.status).toBe(201);
    for (let i = 0; i < 10; i++) {
      expect((await call('/api/auth/login', { method: 'POST', headers: viaWorker(`203.0.113.${i + 1}`),
        data: { email: 'ADA@example.test', password: 'wrong horse battery' } })).status).toBe(401);
    }
    const blocked = await call('/api/auth/login', { method: 'POST', headers: viaWorker('203.0.113.99'), data: { email: 'ada@example.test', password: 'correct horse battery' } });
    expect(blocked.status).toBe(429);
    expect(blocked.headers['retry-after']).toBeDefined();
    expect((await call('/api/auth/register', { method: 'POST', headers: viaWorker('203.0.113.99'), data: { ageConfirmed: true, email: 'bob@example.test', password: 'correct horse battery' } })).status).toBe(201);
  });

  it('limits failed owner-key sign-ins per IP', async () => {
    const store = d1Storage(sqliteD1());
    const call = await start({ store, ...edge });
    const owner = (ip: string, password: string) => call('/api/session', { method: 'POST', headers: viaWorker(ip), data: { password } });
    for (let i = 0; i < 10; i++) expect((await owner(`2001:db8:1:2::${i + 1}`, 'wrong owner key')).status).toBe(401);
    // Rotating addresses inside one IPv6 /64 does not reset the count.
    const blocked = await owner('2001:db8:1:2:ffff::1', 'synthetic-owner-key');
    expect(blocked.status).toBe(429);
    expect(blocked.headers['retry-after']).toBeDefined();
    expect((await owner('2001:db8:1:3::1', 'synthetic-owner-key')).status).toBe(204);
  });

  it('allows 5 sign-ups per IP per hour across isolates, then answers 429 until the window ends', async () => {
    const db = sqliteD1();
    const store = d1Storage(db);
    const isolates = await Promise.all([start({ store, ...edge }), start({ store, ...edge })]);
    const now = vi.spyOn(Date, 'now').mockReturnValue(Date.UTC(2026, 11, 3, 10, 20, 0));
    const signUp = (i: number) => isolates[i % 2]!('/api/auth/register', { method: 'POST', headers: viaWorker('198.51.100.20'),
      data: { ageConfirmed: true, email: `new${i}@example.test`, password: 'correct horse battery' } });
    for (let i = 0; i < 5; i++) expect((await signUp(i)).status).toBe(201);
    const blocked = await signUp(5);
    expect(blocked.status).toBe(429);
    expect(blocked.headers['retry-after']).toBe(String(40 * 60));
    expect(JSON.parse(blocked.text).error).toBe('Too many sign-ups from this network. Try again later.');
    now.mockReturnValue(Date.UTC(2026, 11, 3, 11, 0, 0));
    expect((await signUp(6)).status).toBe(201);
    // Writing in the new window prunes the expired row, so the table stays small.
    const rows = db.raw.prepare('SELECT key, count FROM rate_limits').all() as { key: string; count: number }[];
    expect(rows).toHaveLength(1);
    expect(rows[0]!.count).toBe(1);
    expect(rows[0]!.key).toMatch(/^signup-ip:[0-9a-f]{32}$/);
    expect(JSON.stringify(rows)).not.toContain('198.51.100.20');
  });

  it('uses the trusted proxy address, limits per email, and lets sign-ins through after 15 minutes on the Node JSON store', async () => {
    const store = await openStorage();
    const call = await start({ store, trustProxy: true });
    const now = vi.spyOn(Date, 'now').mockReturnValue(Date.UTC(2026, 11, 3, 10, 0, 0));
    const attempt = (i: number) => call('/api/auth/login', { method: 'POST', headers: { 'X-Forwarded-For': `192.0.2.50, 198.51.100.${i}` },
      data: { email: 'nobody@example.test', password: 'wrong horse battery' } });
    for (let i = 0; i < 10; i++) expect((await attempt(i)).status).toBe(401);
    expect((await attempt(10)).status).toBe(429);
    now.mockReturnValue(Date.UTC(2026, 11, 3, 10, 15, 0));
    expect((await attempt(11)).status).toBe(401);
  });

  it('ignores X-Forwarded-For unless the proxy is trusted', async () => {
    const store = await openStorage();
    const call = await start({ store });
    const now = vi.spyOn(Date, 'now').mockReturnValue(Date.UTC(2026, 11, 3, 10, 0, 0));
    const owner = (i: number) => call('/api/session', { method: 'POST', headers: { 'X-Forwarded-For': `198.51.100.${i}` }, data: { password: 'nope' } });
    for (let i = 0; i < 8; i++) expect((await owner(i)).status).toBe(401);
    now.mockReturnValue(Date.UTC(2026, 11, 3, 10, 1, 0));
    expect((await owner(8)).status).toBe(401);
    expect((await owner(9)).status).toBe(401);
    expect((await owner(10)).status).toBe(429);
  });

  it('groups IPv6 clients by /64 and leaves IPv4 alone', () => {
    expect(clientNetwork('2001:db8:1:2::1')).toBe('2001:db8:1:2::/64');
    expect(clientNetwork('2001:0DB8:0001:0002:aaaa:bbbb:cccc:dddd')).toBe('2001:db8:1:2::/64');
    expect(clientNetwork('2001:db8::1')).toBe('2001:db8:0:0::/64');
    expect(clientNetwork('fe80::1%en0')).toBe('fe80:0:0:0::/64');
    expect(clientNetwork('::ffff:203.0.113.9')).toBe('203.0.113.9');
    expect(clientNetwork('203.0.113.9')).toBe('203.0.113.9');
  });
});

describe('Worker capabilities and headers', () => {
  it('reports webhooks as supported on Workers and shows the webhook form', async () => {
    const store = d1Storage(sqliteD1());
    const call = await start({ store, ...edge });
    const session = await call('/api/auth/register', { method: 'POST', headers: viaWorker('192.0.2.10'), data: { ageConfirmed: true, email: 'ada@example.test', password: 'correct horse battery' } });
    const cookie = cookieOf(session);
    expect(JSON.parse((await call('/api/me', { headers: { Cookie: cookie } })).text)).toMatchObject({ webhooksSupported: true });
    const html = (await call('/dashboard', { headers: { Cookie: cookie } })).text;
    expect(html).toContain('<form id="webhook">');
    expect(html).not.toContain('<form id="webhook" hidden>');
  });

  it('reports webhooks as supported on Node and shows the webhook form', async () => {
    const call = await start({ store: await openStorage() });
    const cookie = cookieOf(await call('/api/session', { method: 'POST', data: { password: 'synthetic-owner-key' } }));
    expect(JSON.parse((await call('/api/me', { headers: { Cookie: cookie } })).text)).toMatchObject({ webhooksSupported: true });
    const html = (await call('/dashboard', { headers: { Cookie: cookie } })).text;
    expect(html).toContain('<form id="webhook">');
    expect(html).toContain('id="automation"');
  });

  it('sends HSTS on Workers and HTTPS origins only', async () => {
    const hsts = 'max-age=31536000; includeSubDomains';
    const worker = await start({ store: d1Storage(sqliteD1()), ...edge });
    for (const path of ['/', '/api/health', '/nope']) expect((await worker(path)).headers['strict-transport-security']).toBe(hsts);
    const https = await start({ store: await openStorage(), publicOrigin: 'https://bugs.example' });
    expect((await https('/api/health')).headers['strict-transport-security']).toBe(hsts);
    const local = await start({ store: await openStorage() });
    expect((await local('/api/health')).headers['strict-transport-security']).toBeUndefined();
  });

  it('titles the sign-up page "Sign up" and the sign-in page "Sign in"', async () => {
    const call = await start({ store: await openStorage() });
    const signup = (await call('/signup')).text;
    expect(signup).toContain('<title>Sign up | BugSnap</title>');
    expect(signup).not.toContain('<title>Sign in | BugSnap</title>');
    expect((await call('/login')).text).toContain('<title>Sign in | BugSnap</title>');
  });
});
