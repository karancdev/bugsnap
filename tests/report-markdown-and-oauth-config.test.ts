import { once } from 'node:events';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createBugSnapServer } from '../src/server/server.js';
import { openStorage } from '../src/server/storage.js';

const sample = {
  description: 'Checkout total is blank', category: 'bug',
  context: { url: 'https://example.test/checkout', viewport: { width: 1280, height: 720 },
    capturedAt: '2026-12-08T00:00:00.000Z', userAgent: 'Test Browser', errors: ["TypeError: Cannot read properties of undefined (reading 'total')"] },
};
const servers: ReturnType<typeof createBugSnapServer>[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  await Promise.all(servers.splice(0).map(server => new Promise<void>(done => server.close(() => done()))));
});

async function start(options: Partial<Parameters<typeof createBugSnapServer>[0]> = {}) {
  const store = await openStorage();
  const server = createBugSnapServer({ store, assets: resolve('dist'), adminKey: 'synthetic-owner-key', ...options }).listen(0, '127.0.0.1');
  servers.push(server);
  await once(server, 'listening');
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('No port');
  const base = `http://127.0.0.1:${address.port}`;
  const call = (path: string, { method = 'GET', data, cookie, headers = {} }: { method?: string; data?: unknown; cookie?: string; headers?: Record<string, string> } = {}) =>
    fetch(`${base}${path}`, { method, headers: { ...(data !== undefined && { 'Content-Type': 'application/json' }), ...(cookie && { Cookie: cookie }), ...headers },
      body: data === undefined ? undefined : JSON.stringify(data) });
  const register = async (email: string) => {
    const response = await call('/api/auth/register', { method: 'POST', data: { ageConfirmed: true, email, password: 'correct horse battery' } });
    expect(response.status).toBe(201);
    return response.headers.get('set-cookie')!.split(';')[0]!;
  };
  return { base, call, register };
}

describe('GET /api/reports/:id/markdown', () => {
  it('returns the owner\'s report as Markdown and hides it from everyone else', async () => {
    const { base, call, register } = await start();
    const ada = await register('ada@example.test');
    const bob = await register('bob@example.test');
    const { projectKey } = await (await call('/api/projects', { method: 'POST', cookie: ada, data: { name: 'Shop' } })).json();
    const report = await (await call('/api/reports', { method: 'POST', data: { ...sample, projectKey } })).json();
    const path = `/api/reports/${report.id}/markdown`;

    const response = await call(path, { cookie: ada });
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toBe('text/markdown; charset=utf-8');
    const body = await response.text();
    expect(body.startsWith('## BugSnap report (bug)\n\n```text\nCheckout total is blank\n')).toBe(true);
    expect(body).toContain('Page: https://example.test/checkout');
    expect(body).toContain('Viewport: 1280 × 720');
    expect(body).toContain('Status: open');
    expect(body).toContain("Console errors:\nTypeError: Cannot read properties of undefined (reading 'total')");
    expect(body.endsWith('\n```\n')).toBe(true);

    expect((await call(path)).status).toBe(401);
    expect((await call(path, { cookie: bob })).status).toBe(404);
    expect((await call('/api/reports/00000000-0000-4000-8000-000000000000/markdown', { cookie: ada })).status).toBe(404);
    expect((await call(path, { cookie: ada, headers: { Origin: 'https://evil.test' } })).status).toBe(403);
    expect((await call(path, { cookie: ada, headers: { Origin: base } })).status).toBe(200);
    for (const method of ['POST', 'PATCH', 'DELETE', 'PUT']) {
      const refused = await call(path, { method, cookie: ada });
      expect(refused.status).toBe(405);
      expect(refused.headers.get('allow')).toBe('GET');
    }
    // The report itself is untouched by the refused writes.
    expect((await (await call(`/api/reports/${report.id}`, { cookie: ada })).json()).status).toBe('open');
  });
});

describe('partial GitHub OAuth config', () => {
  const warningOf = (spy: { mock: { calls: unknown[][] } }) => spy.mock.calls.map(args => String(args[0])).filter(line => line.includes('GITHUB_CLIENT'));

  for (const [label, options] of [
    ['only the client ID', { githubClientId: 'synthetic-client-id' }],
    ['only the client secret', { githubClientSecret: 'synthetic-client-secret' }],
  ] as const) {
    it(`warns once and keeps GitHub off with ${label}`, async () => {
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
      const { call } = await start(options);
      expect(await (await call('/api/auth/providers')).json()).toEqual({ github: false });
      await call('/api/auth/providers');
      const lines = warningOf(warn);
      expect(lines).toHaveLength(1);
      expect(lines[0]).toContain('GITHUB_CLIENT_ID');
      expect(lines[0]).toContain('GITHUB_CLIENT_SECRET');
      expect(JSON.stringify(warn.mock.calls)).not.toMatch(/synthetic-client-(id|secret)/);
    });
  }

  it('stays quiet when both or neither are set', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const neither = await start();
    expect(await (await neither.call('/api/auth/providers')).json()).toEqual({ github: false });
    const both = await start({ githubClientId: 'synthetic-client-id', githubClientSecret: 'synthetic-client-secret' });
    expect(await (await both.call('/api/auth/providers')).json()).toEqual({ github: true });
    expect(warningOf(warn)).toHaveLength(0);
  });
});
