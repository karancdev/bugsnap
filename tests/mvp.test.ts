import { once } from 'node:events';
import { execFileSync } from 'node:child_process';
import { createServer, get as httpGet, request as httpRequest } from 'node:http';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { Script } from 'node:vm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { maxBodyBytes } from '../src/shared/model.js';
import { createBugSnapServer } from '../src/server/server.js';
import { openStorage } from '../src/server/storage.js';
import { reportInput } from '../src/server/validation.js';
import { deliverWebhook, isPublicAddress, webhookPayload, webhookTarget } from '../src/server/webhook.js';
import { errorBuffer } from '../src/widget/errors.js';
import { markdown } from '../src/web/markdown.js';

const sample = {
  projectKey: 'demo', description: '<b>Example bug</b>', category: 'bug',
  context: { url: 'https://example.test/app', viewport: { width: 800, height: 600 },
    capturedAt: '2026-12-03T00:00:00.000Z', userAgent: 'Test Browser', errors: ['Example error'] },
};

it('keeps notes literal inside the Markdown fence and includes browser context', () => {
  const fence = '`'.repeat(4);
  expect(markdown({ ...reportInput(sample), description: '<b>Note</b> ```', status: 'open' })).toBe([
    '## BugSnap report (bug)', '', fence + 'text', '<b>Note</b> ```', '', 'Page: https://example.test/app',
    'Viewport: 800 × 600', 'Browser: Test Browser', 'Captured: 2026-12-03T00:00:00.000Z',
    'Status: open', '', 'Console errors:', 'Example error', fence, '',
  ].join('\n'));
});

it('keeps only the last 20 errors in order and caps each message', () => {
  const buffer = errorBuffer();
  for (let i = 0; i < 25; i++) buffer.add(`${i}: ${'x'.repeat(600)}`);
  const copy = buffer.read();
  expect(copy).toHaveLength(20);
  expect(copy.map(line => Number(line.split(':')[0]))).toEqual(Array.from({ length: 20 }, (_, i) => i + 5));
  expect(copy.every(line => line.length === 500)).toBe(true);
  copy.length = 0;
  expect(buffer.read()).toHaveLength(20);
});

describe('validation', () => {
  it('preserves valid report text for safe presentation', () => expect(reportInput(sample)).toEqual(sample));
  it.each([
    { description: '   ' }, { description: 'x'.repeat(4001) }, { email: 'not-an-email' },
    { category: 'other' }, { admin: true },
    { context: { ...sample.context, url: 'javascript:alert(1)' } },
    { context: { ...sample.context, errors: Array(21).fill('bad') } },
    { context: { ...sample.context, viewport: { width: 0, height: 1 } } },
    { context: { ...sample.context, capturedAt: '2026-12-03' } },
    { context: { ...sample.context, screenshot: 'data:image/svg+xml;base64,AAAA' } },
    { context: { ...sample.context, screenshot: 'data:image/jpeg;base64,AAAA' } },
    { context: { ...sample.context, screenshot: 'x'.repeat(420_001) } },
  ])('rejects invalid report input (case %#)', patch => {
    expect(() => reportInput({ ...sample, ...patch })).toThrow();
  });
});

describe('webhook guard', () => {
  it.each(['127.0.0.1', '10.1.2.3', '169.254.169.254', '172.16.0.1', '192.168.0.2',
    '100.64.0.2', '224.1.2.3', '::1', 'fd00::1', 'fe80::1', '::ffff:127.0.0.1', '2002::1'])(
    'marks %s non-public', address => expect(isPublicAddress(address)).toBe(false),
  );
  it('rejects localhost, private DNS answers, and non-HTTPS URLs in production', async () => {
    const never = async () => { throw new Error('unexpected lookup'); };
    for (const url of ['https://localhost/', 'http://example.test/', 'https://127.0.0.1/', 'https://[::1]/']) {
      await expect(webhookTarget(url, true, never)).rejects.toMatchObject({ status: 400 });
    }
    await expect(webhookTarget('https://example.test/hook', true, async () => [
      { address: '8.8.8.8', family: 4 }, { address: '10.0.0.1', family: 4 },
    ])).rejects.toMatchObject({ status: 400 });
    await expect(webhookTarget('https://example.test/hook', true, async () => [
      { address: '2606:4700::1111', family: 6 },
    ])).resolves.toMatchObject({ address: '2606:4700::1111', family: 6 });
  });
  it('delivers the report with Markdown locally and never follows redirects', async () => {
    const hits: string[] = [];
    let message: unknown;
    const callback = createServer(async (req, res) => {
      hits.push(req.url ?? '');
      const chunks: Buffer[] = [];
      for await (const chunk of req) chunks.push(chunk as Buffer);
      message = JSON.parse(Buffer.concat(chunks).toString());
      if (req.url === '/redirect') res.writeHead(302, { Location: '/followed' });
      else res.writeHead(204);
      res.end();
    }).listen(0, '127.0.0.1');
    await once(callback, 'listening');
    const bound = callback.address();
    if (!bound || typeof bound === 'string') throw new Error('No port');
    const base = `http://127.0.0.1:${bound.port}`;
    const report = { ...reportInput(sample), id: 'test', status: 'open' as const, createdAt: sample.context.capturedAt };
    try {
      const payload = webhookPayload({ projectKey: 'demo', name: 'Demo' }, report);
      await deliverWebhook(`${base}/notify`, payload, false);
      expect(message).toEqual({ event: 'report.created', projectId: 'demo', projectName: 'Demo', report, markdown: markdown(report) });
      await expect(deliverWebhook(`${base}/redirect`, payload, false)).rejects.toThrow();
      await expect(deliverWebhook(`${base}/redirect`, payload, false, true)).rejects.toThrow();
      expect(hits).toEqual(['/notify', '/redirect', '/redirect']);
    } finally {
      await new Promise<void>((done, fail) => callback.close(err => err ? fail(err) : done()));
    }
  });
});

describe('HTTP API', () => {
  let origin: string;
  let server: ReturnType<typeof createBugSnapServer>;
  const request = (path: string, method = 'GET', data?: unknown) => fetch(`${origin}${path}`, {
    method, ...(data !== undefined && { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data) }),
  });
  beforeAll(async () => {
    const store = await openStorage();
    await store.putProject({ projectKey: 'demo', name: 'Demo', hideBadge: false });
    server = createBugSnapServer({ store, assets: resolve('dist'), publicOrigin: 'http://127.0.0.1:3000', demoMode: true, ipLimit: 8 }).listen(0, '127.0.0.1');
    await once(server, 'listening');
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('No port');
    origin = `http://127.0.0.1:${address.port}`;
  });
  afterAll(async () => new Promise<void>((done, fail) => server.close(err => err ? fail(err) : done())));

  it('creates a project, files a report, filters it, reopens it, and deletes it', async () => {
    expect(await (await request('/api/health')).json()).toEqual({ ok: true });
    const create = await request('/api/projects', 'POST', { name: 'Test project', hideBadge: true });
    expect(create.status).toBe(201);
    const project = await create.json();
    expect(project.snippet).toContain(`src="http://127.0.0.1:3000/widget.js" data-project-key="${project.projectKey}" defer`);
    expect(await (await request(`/api/widget/${project.projectKey}`)).json()).toEqual({ hideBadge: true });
    expect(await (await request('/api/projects')).json()).toContainEqual(project);
    const key = project.projectKey;
    const get = `/api/reports?projectKey=${key}`;
    const filed = await request('/api/reports', 'POST', { ...sample, projectKey: key });
    expect(filed.status).toBe(201);
    const { id } = await filed.json();
    const path = `/api/reports/${id}`;
    expect(await (await request(`${get}&status=open`)).json()).toMatchObject({ total: 1, items: [{ id, description: sample.description }] });
    expect(await (await request('/api/reports?projectKey=demo')).json()).toMatchObject({ total: 0, items: [] });
    expect((await request(path, 'PATCH', { status: 'resolved' })).status).toBe(200);
    expect(await (await request(`${get}&status=open`)).json()).toMatchObject({ total: 0 });
    expect(await (await request(`${get}&status=resolved`)).json()).toMatchObject({ total: 1, items: [{ id }] });
    expect((await request(path, 'PATCH', { status: 'open' })).status).toBe(200);
    expect((await request(path, 'DELETE')).status).toBe(204);
    expect((await request(path, 'DELETE')).status).toBe(404);
  });

  it('allows cross-origin submissions but not dashboard reads', async () => {
    const headers = { Origin: 'https://embed.example', 'Content-Type': 'application/json' };
    const preflight = await fetch(`${origin}/api/reports`, { method: 'OPTIONS', headers });
    expect(preflight.status).toBe(204);
    expect(preflight.headers.get('access-control-allow-origin')).toBe('*');
    expect(preflight.headers.get('access-control-allow-methods')).toBe('POST, OPTIONS');
    const response = await fetch(`${origin}/api/reports`, { method: 'POST', headers, body: JSON.stringify(sample) });
    expect(response.status).toBe(201);
    expect(response.headers.get('access-control-allow-origin')).toBe('*');
    const denied = await fetch(`${origin}/api/reports?projectKey=demo`, { headers });
    expect(denied.status).toBe(403);
    expect(denied.headers.get('access-control-allow-origin')).toBeNull();
  });

  it('rejects oversized fixed and streamed bodies as well as unsupported media', async () => {
    const headers = { 'Content-Type': 'application/json' };
    const url = `${origin}/api/reports`;
    expect((await fetch(url, { method: 'POST', headers, body: 'x'.repeat(maxBodyBytes + 1) })).status).toBe(413);
    const stream = new ReadableStream<Uint8Array>({
      start(controller) { controller.enqueue(new Uint8Array(maxBodyBytes)); controller.enqueue(Uint8Array.of(32)); controller.close(); },
    });
    expect((await fetch(url, { method: 'POST', headers, body: stream, duplex: 'half' } as RequestInit)).status).toBe(413);
    expect((await fetch(url, { method: 'POST', body: '{}' })).status).toBe(415);
    expect((await request('/api/reports', 'POST', { ...sample, projectKey: 'missing' })).status).toBe(404);
    expect((await request('/api/projects/demo', 'PATCH', { webhookUrl: 'https://localhost/hook' })).status).toBe(400);
    expect((await request('/api/projects/demo', 'PATCH', { webhookUrl: null })).status).toBe(200);
  });

  it('rejects a foreign Host and returns an Allow header for known paths', async () => {
    const code = await new Promise<number | undefined>((resolve, reject) => {
      httpGet(`${origin}/api/health`, { headers: { Host: 'foreign.example' } }, response => {
        response.resume();
        resolve(response.statusCode);
      }).on('error', reject);
    });
    expect(code).toBe(400);
    const response = await request('/api/health', 'POST');
    expect(response.status).toBe(405);
    expect(response.headers.get('allow')).toBe('GET');
    expect((await request('/api/not-real', 'POST')).status).toBe(404);
  });

  it('paginates summaries without snapshot bytes and loads a valid JPEG on demand', async () => {
    // Single-pixel JPEG fixture.
    const jpeg = '/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////2wBDAf//////////////////////////////////////////////////////////////////////////////////////wAARCAABAAEDASIAAhEBAxEB/8QAFQABAQAAAAAAAAAAAAAAAAAAAAf/xAAUEAEAAAAAAAAAAAAAAAAAAAAA/9oADAMBAAIQAxAAAAF//8QAFBABAAAAAAAAAAAAAAAAAAAAAP/aAAgBAQABBQJ//8QAFBEBAAAAAAAAAAAAAAAAAAAAAP/aAAgBAwEBPwF//8QAFBEBAAAAAAAAAAAAAAAAAAAAAP/aAAgBAgEBPwF//8QAFBABAAAAAAAAAAAAAAAAAAAAAP/aAAgBAQAGPwJ//8QAFBABAAAAAAAAAAAAAAAAAAAAAP/aAAgBAQABPyF//9oADAMBAAIAAwAAABD/xAAUEQEAAAAAAAAAAAAAAAAAAAAA/9oACAEDAQE/EB//xAAUEQEAAAAAAAAAAAAAAAAAAAAA/9oACAECAQE/EB//xAAUEAEAAAAAAAAAAAAAAAAAAAAA/9oACAEBAAE/EB//2Q==';
    const screenshot = `data:image/jpeg;base64,${jpeg}`;
    const filed = await request('/api/reports', 'POST', { ...sample, context: { ...sample.context, screenshot } });
    expect(filed.status).toBe(201);
    const { id } = await filed.json();
    const url = '/api/reports?projectKey=demo&limit=1';
    const page = await (await request(url)).json();
    expect(page).toMatchObject({ total: 2, limit: 1, offset: 0, items: [{ id, hasScreenshot: true }] });
    expect(JSON.stringify(page)).not.toContain(jpeg);
    expect(await (await request(`${url}&offset=1`)).json()).toMatchObject({ total: 2, offset: 1, items: [{ hasScreenshot: false }] });
    expect(await (await request(`/api/reports/${id}`)).json()).toMatchObject({ context: { screenshot } });
    expect((await request('/api/reports?projectKey=demo&limit=101')).status).toBe(400);
  });

  it('returns 429 after the per-IP submission limit', async () => {
    const responses = await Promise.all(Array.from({ length: 9 }, () => request('/api/reports', 'POST', sample)));
    expect(responses.some(response => response.status === 429 && response.headers.has('retry-after'))).toBe(true);
  });

  it('serves product facts as plain UTF-8 text', async () => {
    const response = await request('/llms.txt');
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toBe('text/plain; charset=utf-8');
    expect(await response.text()).toContain('Copy as Markdown');
  });
});

it('guards owner routes, signs in with a protected cookie, and clears it on logout', async () => {
  const store = await openStorage();
  const server = createBugSnapServer({ store, assets: resolve('dist'), adminKey: 'synthetic-test-password' }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('No port');
  const request = (path: string, init?: RequestInit) => fetch(`http://127.0.0.1:${address.port}${path}`, init);
  try {
    expect((await request('/api/projects')).status).toBe(401);
    expect((await request('/api/reports?projectKey=demo')).status).toBe(401);
    const login = await request('/api/session', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ password: 'synthetic-test-password' }) });
    expect(login.status).toBe(204);
    expect(login.headers.get('set-cookie')).toMatch(/HttpOnly; SameSite=Strict/);
    const cookie = login.headers.get('set-cookie')!.split(';')[0]!;
    expect((await request('/api/projects', { headers: { Cookie: cookie } })).status).toBe(200);
    expect((await request('/api/projects', { headers: { Cookie: `${cookie}x` } })).status).toBe(401);
    const logout = await request('/api/session', { method: 'DELETE', headers: { Cookie: cookie } });
    expect(logout.headers.get('set-cookie')).toContain('Max-Age=0');
    expect((await request('/api/projects', { headers: { Cookie: cookie } })).status).toBe(401);
    const loginAgain = await request('/api/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ password: 'synthetic-test-password' }) });
    expect(loginAgain.status).toBe(204);
    const secondCookie = loginAgain.headers.get('set-cookie')!.split(';')[0]!;
    expect((await request('/api/projects', { headers: { Cookie: secondCookie } })).status).toBe(200);
    const logoutAgain = await request('/api/auth/logout', { method: 'POST', headers: { Cookie: secondCookie } });
    expect(logoutAgain.status).toBe(204);
    expect((await request('/api/projects', { headers: { Cookie: secondCookie } })).status).toBe(401);
  } finally { await new Promise<void>((done, fail) => server.close(err => err ? fail(err) : done())); }
});

it.each(['http://example.test', 'https://localhost', 'https://127.0.0.1', 'http://localhost.example.test', undefined])(
  'keeps demo off for public origin %s', async publicOrigin => {
    const store = await openStorage();
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    const server = createBugSnapServer({ store, assets: resolve('dist'), publicOrigin, demoMode: true }).listen(0, '127.0.0.1');
    await once(server, 'listening');
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('No port');
    try {
      const base = `http://127.0.0.1:${address.port}`;
      expect((await fetch(`${base}/api/projects`)).status).toBe(401);
      expect(await (await fetch(`${base}/dashboard`)).text()).toContain('Owner key');
      expect(await (await fetch(base)).text()).not.toContain('this demo has no sign-in');
      expect(log).toHaveBeenCalledOnce();
    } finally {
      log.mockRestore();
      await new Promise<void>((done, fail) => server.close(err => err ? fail(err) : done()));
    }
  },
);

it('keeps owner login available when the public rate-limit map is full', async () => {
  const store = await openStorage();
  const server = createBugSnapServer({
    store, assets: resolve('dist'), edge: true, publicOrigin: 'http://127.0.0.1', adminKey: 'synthetic-test-password',
  }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('No port');
  const now = vi.spyOn(Date, 'now').mockReturnValue(Date.UTC(2026, 11, 3, 0, 0, 25));
  const post = (path: string, ip: string, data: unknown) => new Promise<{ status?: number; retryAfter?: string }>((done, fail) => {
    const req = httpRequest({ hostname: '127.0.0.1', port: address.port, path, method: 'POST',
      headers: { Host: '127.0.0.1', 'X-BugSnap-Client-IP': ip, 'Content-Type': 'application/json' } }, res => {
      res.resume();
      res.on('end', () => done({ status: res.statusCode, retryAfter: res.headers['retry-after'] }));
      res.on('error', fail);
    });
    req.on('error', fail);
    req.end(JSON.stringify(data));
  });
  try {
    for (let i = 0; i < 4096; i += 64) {
      const batch = await Promise.all(Array.from({ length: 64 }, (_, j) =>
        post('/api/reports', `2001:db8::${(i + j).toString(16)}`, {})));
      expect(batch.every(res => res.status === 400)).toBe(true);
    }
    expect(await post('/api/reports', '2001:db8::1000', {})).toEqual({ status: 429, retryAfter: '35' });
    const password = { password: 'synthetic-test-password' };
    expect(await post('/api/session', '2001:db8::1000', password)).toMatchObject({ status: 204 });
    for (let i = 0; i < 7; i++) expect(await post('/api/auth/login', '2001:db8::1000', password)).toMatchObject({ status: 204 });
    expect(await post('/api/auth/login', '2001:db8::1000', password)).toEqual({ status: 429, retryAfter: '35' });
  } finally {
    now.mockRestore();
    await new Promise<void>((done, fail) => server.close(err => err ? fail(err) : done()));
  }
}, 15_000);

it('returns seconds until the next UTC month when a project hits its quota', async () => {
  const store = await openStorage();
  await store.putProject({ projectKey: 'demo', name: 'Demo', hideBadge: false, userId: 'u1' });
  const server = createBugSnapServer({ store, assets: resolve('dist'), monthlyReportCap: 1 }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('No port');
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-12-31T23:59:55.000Z'));
  try {
    const post = () => fetch(`http://127.0.0.1:${address.port}/api/reports`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(sample),
    });
    expect((await post()).status).toBe(201);
    const denied = await post();
    expect(denied.status).toBe(429);
    expect(denied.headers.get('retry-after')).toBe('5');
  } finally {
    vi.useRealTimers();
    await new Promise<void>((done, fail) => server.close(err => err ? fail(err) : done()));
  }
});

it('enforces monthly limits atomically even if reports are deleted', async () => {
  const store = await openStorage();
  const report = { ...reportInput(sample), id: 'a', status: 'open' as const, createdAt: sample.context.capturedAt };
  expect(await Promise.all([store.addReport(report, 1), store.addReport({ ...report, id: 'b' }, 1)])).toEqual([true, false]);
  await store.deleteReport('a');
  expect(await store.addReport({ ...report, id: 'c' }, 1)).toBe(false);
  expect(await store.addReport({ ...report, id: 'd', createdAt: '2027-01-01T00:00:00.000Z' }, 1)).toBe(true);
});

it('persists concurrent writes and status changes across reopen', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'bugsnap-test-'));
  const file = join(dir, 'store.json');
  try {
    const store = await openStorage(file);
    await Promise.all(Array.from({ length: 8 }, (_, i) => store.addReport({
      ...reportInput(sample), id: String(i), status: 'open', createdAt: sample.context.capturedAt,
    })));
    await store.setStatus('0', 'resolved');
    const reopened = await openStorage(file);
    expect(await reopened.listReports('demo', 'open')).toHaveLength(7);
    expect(await reopened.listReports('demo', 'resolved')).toMatchObject([{ id: '0' }]);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

it('builds a standalone classic script under 20 KB that the landing page actually loads', async () => {
  execFileSync(process.execPath, ['scripts/build.mjs']);
  const widget = await readFile('dist/widget.js', 'utf8');
  expect(Buffer.byteLength(widget)).toBeLessThan(20_000);
  expect(widget).toContain('attachShadow');
  expect(() => new Script(widget)).not.toThrow();
  class FakeScript { dataset = { projectKey: 'demo' }; src = 'https://example.test/widget.js'; }
  const attributes = new Set<string>();
  let mounts = 0;
  let clickWatchers = 0;
  const scope = {
    HTMLScriptElement: FakeScript, URL, location: { href: 'https://example.test/' },
    console: { error() {} }, window: { addEventListener() {} },
    document: { currentScript: new FakeScript(), documentElement: {
      hasAttribute: (name: string) => attributes.has(name), setAttribute: (name: string) => attributes.add(name),
    }, addEventListener: (type: string) => { if (type === 'DOMContentLoaded') mounts++; if (type === 'pointerdown') clickWatchers++; } },
  };
  const script = new Script(widget);
  script.runInNewContext(scope);
  const wrapped = scope.console.error;
  script.runInNewContext(scope);
  expect(mounts).toBe(1);
  expect(clickWatchers).toBe(1);
  expect(scope.console.error).toBe(wrapped);
  const html = await readFile('dist/index.html', 'utf8');
  expect(html).toContain('<script src="/widget.js" data-project-key="demo" defer></script>');
  const schema = JSON.parse(html.match(/<script type="application\/ld\+json">(.+)<\/script>/)?.[1] ?? '');
  expect(schema['@graph'].map((item: { '@type': string }) => item['@type'])).toEqual(['WebSite', 'SoftwareApplication', 'VideoObject', 'SoftwareSourceCode', 'FAQPage']);
  expect(JSON.stringify(schema)).toContain('MIT');
  expect(html).toContain('Free &amp; Open Source');
  expect(html).toContain('https://github.com/karancdev/bugsnap');
  expect(html).not.toMatch(/\$19|Pro plan|Stripe/);
  const llms = await readFile('dist/llms.txt', 'utf8');
  expect(llms).toContain('Copy as Markdown');
  expect(llms).toContain('MIT');
});

it('renders a clickable Powered by BugSnap link in the widget dialog and removes it when hideBadge is on', async () => {
  const widget = await readFile('dist/widget.js', 'utf8');
  class FakeScript { dataset = { projectKey: 'demo' }; src = 'https://example.test/widget.js'; }
  type Fake = Record<string, unknown> & { innerHTML: string; remove: ReturnType<typeof vi.fn>; querySelector: (selector: string) => Fake };
  const fake = (tagName: string): Fake => {
    const found = new Map<string, Fake>();
    return {
      tagName, dataset: {}, style: { setProperty() {} }, hidden: false, innerHTML: '', className: '',
      setAttribute() {}, removeAttribute() {}, addEventListener() {}, append() {}, showModal() {}, close() {}, remove: vi.fn(),
      attachShadow: () => fake('#shadow-root'),
      querySelector(selector: string) {
        if (!found.has(selector)) found.set(selector, fake(selector));
        return found.get(selector)!;
      },
    };
  };
  const mount = async (hideBadge: boolean) => {
    const created: Fake[] = [];
    const settings: string[] = [];
    const scope = {
      HTMLScriptElement: FakeScript, URL, AbortSignal, location: { href: 'https://example.test/' },
      console: { error() {} }, window: { addEventListener() {} },
      fetch: async (url: URL) => { settings.push(String(url)); return { ok: true, json: async () => ({ hideBadge }) }; },
      document: {
        currentScript: new FakeScript(), body: fake('BODY'),
        documentElement: { hasAttribute: () => false, setAttribute() {} }, addEventListener() {},
        createElement: (tag: string) => { const element = fake(tag.toUpperCase()); created.push(element); return element; },
      },
    };
    new Script(widget).runInNewContext(scope);
    await new Promise(done => setTimeout(done, 0));
    const dialog = created.find(element => element.tagName === 'DIALOG')!;
    return { dialog, badge: dialog.querySelector('.badge'), settings };
  };
  const shown = await mount(false);
  expect(shown.settings).toEqual(['https://example.test/api/widget/demo']);
  expect(shown.dialog.innerHTML).toContain('<p class="badge"><a href="https://getbugsnap.pages.dev?ref=widget" target="_blank" rel="noopener noreferrer">Powered by BugSnap</a></p>');
  expect(shown.badge.remove).not.toHaveBeenCalled();
  const hidden = await mount(true);
  expect(hidden.badge.remove).toHaveBeenCalledOnce();
});
it('built widget hides query, hash, credentials, and path tokens in the captured page URL', async () => {
  const widget = await readFile('dist/widget.js', 'utf8');
  class FakeScript { dataset = { projectKey: 'demo' }; src = 'https://example.test/widget.js'; }
  type Fake = Record<string, unknown> & { querySelector: (selector: string) => Fake };
  const fake = (tagName: string): Fake => {
    const found = new Map<string, Fake>();
    return {
      tagName, dataset: {}, style: { setProperty() {} }, hidden: false, innerHTML: '', className: '', open: false,
      setAttribute() {}, removeAttribute() {}, addEventListener() {}, append() {}, showModal() {}, close() {}, reset() {}, remove() {},
      attachShadow: () => fake('#shadow-root'),
      querySelector(selector: string) {
        if (!found.has(selector)) found.set(selector, fake(selector));
        return found.get(selector)!;
      },
    };
  };
  const capture = (href: string) => {
    const created: Fake[] = [];
    const scope: Record<string, unknown> & { window: { addEventListener(): void; BugSnap?: { open(): void } } } = {
      HTMLScriptElement: FakeScript, URL, AbortSignal, location: { href }, innerWidth: 800, innerHeight: 600,
      navigator: { userAgent: 'Test' }, console: { error() {} }, window: { addEventListener() {} },
      fetch: async () => ({ ok: false }),
      document: {
        currentScript: new FakeScript(), body: fake('BODY'),
        documentElement: { hasAttribute: () => false, setAttribute() {} }, addEventListener() {},
        createElement: (tag: string) => { const element = fake(tag.toUpperCase()); created.push(element); return element; },
      },
    };
    new Script(widget).runInNewContext(scope);
    scope.window.BugSnap!.open();
    const dialog = created.find(element => element.tagName === 'DIALOG')!;
    return String(dialog.querySelector('pre').textContent).split('\n')[0];
  };
  expect(capture('https://user:pw@app.example/reset-password/8f3k2j9d1x?email=a@b.co#token')).toBe('https://app.example/reset-password/[redacted]');
  expect(capture('https://app.example/invite/3f2504e0-4f89-11d3-9a0c-0305e82c3301')).toBe('https://app.example/invite/[redacted]');
  expect(capture('https://app.example/blog/my-slug?ref=x')).toBe('https://app.example/blog/my-slug');
});
it('substitutes the public origin into the landing page install snippet', async () => {
  const store = await openStorage();
  const server = createBugSnapServer({ store, assets: resolve('dist'), publicOrigin: 'https://bugsnap.example' }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('No port');
  try {
    const html = await new Promise<string>((done, fail) => {
      const req = httpRequest({ hostname: '127.0.0.1', port: address.port, path: '/', headers: { host: 'bugsnap.example' } }, res => {
        const chunks: Buffer[] = [];
        res.on('data', chunk => chunks.push(chunk as Buffer));
        res.on('end', () => done(Buffer.concat(chunks).toString('utf8')));
        res.on('error', fail);
      });
      req.on('error', fail);
      req.end();
    });
    expect(html).toContain('https://bugsnap.example/widget.js');
    expect(html).not.toContain('__BUGSNAP_ORIGIN__');
  } finally {
    await new Promise<void>((done, fail) => server.close(err => err ? fail(err) : done()));
  }
});

it('serves robots.txt, sitemap.xml, og-image.png, llms.txt, and SEO/AEO tags on the public origin', async () => {
  const store = await openStorage();
  const server = createBugSnapServer({ store, assets: resolve('dist'), publicOrigin: 'https://bugsnap.example' }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('No port');
  const get = (path: string, headers: Record<string, string> = {}) => new Promise<{ status: number; type: string; range?: string; body: Buffer }>((done, fail) => {
    const req = httpRequest({ hostname: '127.0.0.1', port: address.port, path, headers: { host: 'bugsnap.example', ...headers } }, res => {
      const chunks: Buffer[] = [];
      res.on('data', chunk => chunks.push(chunk as Buffer));
      res.on('end', () => done({ status: res.statusCode ?? 0, type: String(res.headers['content-type']), range: res.headers['content-range'], body: Buffer.concat(chunks) }));
      res.on('error', fail);
    });
    req.on('error', fail);
    req.end();
  });
  try {
    const robots = await get('/robots.txt');
    expect([robots.status, robots.type]).toEqual([200, 'text/plain; charset=utf-8']);
    expect(robots.body.toString()).toContain('Sitemap: https://bugsnap.example/sitemap.xml');
    expect(robots.body.toString()).toMatch(/Disallow: \/dashboard[\s\S]*Disallow: \/api\/[\s\S]*User-agent: OAI-SearchBot/);

    const sitemap = await get('/sitemap.xml');
    expect([sitemap.status, sitemap.type]).toEqual([200, 'application/xml; charset=utf-8']);
    expect(sitemap.body.toString()).toContain('<loc>https://bugsnap.example/</loc>');
    expect(sitemap.body.toString()).not.toMatch(/__BUGSNAP_ORIGIN__|\/dashboard|\/login/);

    const og = await get('/og-image.png');
    expect([og.status, og.type]).toEqual([200, 'image/png']);
    expect(og.body.subarray(1, 4).toString()).toBe('PNG');
    expect([og.body.readUInt32BE(16), og.body.readUInt32BE(20)]).toEqual([1200, 630]);

    const video = await get('/launch.mp4');
    expect([video.status, video.type]).toEqual([200, 'video/mp4']);
    expect(video.body.subarray(4, 8).toString()).toBe('ftyp');
    const part = await get('/launch.mp4', { range: 'bytes=0-99' });
    expect([part.status, part.range, part.body.length]).toEqual([206, `bytes 0-99/${video.body.length}`, 100]);
    expect((await get('/launch.mp4', { range: `bytes=${video.body.length}-` })).status).toBe(416);
    expect((await get('/launch-poster.jpg')).type).toBe('image/jpeg');

    const llms = (await get('/llms.txt')).body.toString();
    expect(llms).toMatch(/20 KB[\s\S]*GitHub Issues[\s\S]*webhooks/);
    expect(llms).toContain('XMLHttpRequest');
    expect(llms).not.toMatch(/collect network logs|sync issues/);

    const page = await get('/');
    const html = page.body.toString();
    expect(page.status).toBe(200);
    expect(html).not.toContain('__BUGSNAP_ORIGIN__');
    for (const tag of [
      '<link rel="canonical" href="https://bugsnap.example/">',
      '<meta property="og:image" content="https://bugsnap.example/og-image.png">',
      '<meta property="og:url" content="https://bugsnap.example/">',
      '<meta name="twitter:card" content="summary_large_image">',
      '<meta name="twitter:image" content="https://bugsnap.example/og-image.png">',
    ]) expect(html).toContain(tag);
    expect(html).toContain('<title>BugSnap — Free Open-Source Bug Report Widget for Indie SaaS</title>');
    const schema = JSON.parse(html.match(/<script type="application\/ld\+json">(.+)<\/script>/)?.[1] ?? '');
    const app = schema['@graph'].find((item: { '@type': string }) => item['@type'] === 'SoftwareApplication');
    expect(app).toMatchObject({ url: 'https://bugsnap.example/', offers: { price: '0' }, fileSize: '20KB' });
    const faq = schema['@graph'].find((item: { '@type': string }) => item['@type'] === 'FAQPage');
    expect(faq.mainEntity).toHaveLength(5);
    // Google requires FAQ answers in structured data to match visible page text.
    const visible = html.replace(/<script[\s\S]*?<\/script>/g, '').replace(/<[^>]+>/g, '').replace(/&amp;/g, '&');
    for (const { name, acceptedAnswer } of faq.mainEntity) {
      expect(visible).toContain(name);
      expect(visible).toContain(acceptedAnswer.text);
    }
    expect(html).toMatch(/id="pricing"[\s\S]*id="faq"[\s\S]*Marker\.io[\s\S]*Jam\.dev[\s\S]*Sentry/);
    expect(html).toContain('<p class="mock-title">');
    expect(html).not.toMatch(/h2 class="mock-title"|~9 KB/);
    expect(html).toContain('<b>~20 KB</b> minified');
    expect(html).toContain('<h3>~20 KB, zero deps.</h3>');
    expect(html).toMatch(/<div class="actions">\s*<a class="button" href="\/signup">start free<\/a>\s*<button type="button" class="button secondary" data-simulate-bug>Try live bug demo<\/button>/);
    expect(html).toContain('<a class="video-link" href="#funnel">');
    expect(html).toContain('<a href="/tools/bug-report-prompt-generator">free tools</a>');
    expect(html).toContain('<a class="button compact" href="/signup">Get your live key →</a>');
    expect(html.match(/id="simulate-bug"/g)).toHaveLength(1);
    expect(html.match(/data-simulate-bug/g)).toHaveLength(2);
  } finally {
    await new Promise<void>((done, fail) => server.close(err => err ? fail(err) : done()));
  }
});

it('serves blog, comparison, and guide pages with origin-specific SEO tags, crawler rules, and sitemap entries', async () => {
  const pages: Record<string, { title: string; types: string[] }> = {
    '/blog': { title: 'BugSnap Blog — Bug Reporting for Indie SaaS &amp; AI Coders', types: ['Blog', 'BreadcrumbList'] },
    '/blog/silent-bugs': { title: 'Why Visitors Never Click &quot;Report Bug&quot; | BugSnap Blog', types: ['BlogPosting', 'FAQPage', 'BreadcrumbList'] },
    '/blog/bugsnap-vs-marker-jam': { title: 'BugSnap vs Marker.io vs Jam.dev for Indie Founders', types: ['BlogPosting', 'FAQPage', 'BreadcrumbList'] },
    '/blog/auto-masking-screenshots': { title: 'How BugSnap Auto-Masks Passwords, Cards &amp; Stripe Iframes', types: ['BlogPosting', 'FAQPage', 'BreadcrumbList'] },
    '/alternatives/marker-io': { title: 'BugSnap vs Marker.io — Free Open-Source Alternative (20 KB)', types: ['TechArticle', 'FAQPage', 'BreadcrumbList'] },
    '/alternatives/jam-dev': { title: 'BugSnap vs Jam.dev — 1-Line Widget vs Browser Extension', types: ['TechArticle', 'FAQPage', 'BreadcrumbList'] },
    '/guides/privacy-safe-bug-widget': { title: 'How to Collect Bug Reports Without Leaking User Secrets', types: ['TechArticle', 'FAQPage', 'BreadcrumbList'] },
    '/alternatives/usersnap': { title: 'BugSnap vs Usersnap — Free Open-Source Usersnap Alternative', types: ['TechArticle', 'FAQPage', 'BreadcrumbList'] },
    '/alternatives/sentry-user-feedback': { title: 'BugSnap vs Sentry User Feedback — 20 KB Widget vs Full SDK', types: ['TechArticle', 'FAQPage', 'BreadcrumbList'] },
    '/guides/ai-coding-agent-bug-reports': { title: 'Turn Bug Reports into AI Prompts for Claude Code, Cursor, Codex', types: ['TechArticle', 'FAQPage', 'BreadcrumbList'] },
    '/tools/bug-report-prompt-generator': { title: 'Free Bug Report to AI Prompt Generator (Markdown) | BugSnap', types: ['WebApplication', 'FAQPage', 'BreadcrumbList', 'Organization', 'WebSite'] },
    '/guides/nextjs-bug-report-widget': { title: 'Add a Free Bug Report Widget to Next.js (20 KB) | BugSnap', types: ['TechArticle', 'FAQPage', 'BreadcrumbList', 'Organization', 'WebSite'] },
    '/guides/react-vite-bug-report-widget': { title: 'Free Bug Report Widget for React &amp; Vite (20 KB) | BugSnap', types: ['TechArticle', 'FAQPage', 'BreadcrumbList', 'Organization', 'WebSite'] },
    '/guides/webflow-bug-report-widget': { title: 'Free Bug Report Widget for Webflow (No Per-Seat) | BugSnap', types: ['TechArticle', 'FAQPage', 'BreadcrumbList', 'Organization', 'WebSite'] },
    '/guides/astro-bug-report-widget': { title: 'Add a 20 KB Bug Report Widget to Astro (0 Deps) | BugSnap', types: ['TechArticle', 'FAQPage', 'BreadcrumbList', 'Organization', 'WebSite'] },
    '/tools/log-privacy-redactor': { title: 'Free Console &amp; Network Log Privacy Redactor | BugSnap', types: ['WebApplication', 'FAQPage', 'BreadcrumbList', 'Organization', 'WebSite'] },
    '/alternatives/bugherd': { title: 'Best Free BugHerd Alternative (MIT, 20 KB) | BugSnap', types: ['WebPage', 'FAQPage', 'BreadcrumbList', 'Organization', 'WebSite'] },
    '/alternatives/logrocket': { title: 'LogRocket Alternative for Lightweight Bug Reports | BugSnap', types: ['WebPage', 'FAQPage', 'BreadcrumbList', 'Organization', 'WebSite'] },
    '/guides/nuxt-vue-bug-report-widget': { title: 'Free Bug Report Widget for Vue 3 &amp; Nuxt 3 (20 KB) | BugSnap', types: ['TechArticle', 'FAQPage', 'BreadcrumbList', 'Organization', 'WebSite'] },
    '/guides/sveltekit-bug-report-widget': { title: 'Free Bug Report Widget for SvelteKit (20 KB) | BugSnap', types: ['TechArticle', 'FAQPage', 'BreadcrumbList', 'Organization', 'WebSite'] },
    '/privacy': { title: 'Privacy Policy | BugSnap', types: ['WebPage', 'BreadcrumbList'] },
    '/contact': { title: 'Contact &amp; Maintainer Info | BugSnap', types: ['WebPage', 'BreadcrumbList'] },
  };
  const store = await openStorage();
  const server = createBugSnapServer({ store, assets: resolve('dist'), publicOrigin: 'https://bugsnap.example' }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('No port');
  const get = (path: string) => new Promise<{ status: number; type: string; csp: string; body: string }>((done, fail) => {
    const req = httpRequest({ hostname: '127.0.0.1', port: address.port, path, headers: { host: 'bugsnap.example' } }, res => {
      const chunks: Buffer[] = [];
      res.on('data', chunk => chunks.push(chunk as Buffer));
      res.on('end', () => done({ status: res.statusCode ?? 0, type: String(res.headers['content-type']), csp: String(res.headers['content-security-policy']), body: Buffer.concat(chunks).toString() }));
      res.on('error', fail);
    });
    req.on('error', fail);
    req.end();
  });
  try {
    const robots = (await get('/robots.txt')).body;
    for (const bot of ['GPTBot', 'Google-Extended', 'OAI-SearchBot', 'PerplexityBot', 'ClaudeBot']) expect(robots).toContain(`User-agent: ${bot}\nAllow: /`);
    const sitemap = (await get('/sitemap.xml')).body;
    const homePage = await get('/');
    const home = homePage.body;
    // The Product Hunt badge image is the only third-party image the HTML policy allows.
    expect(homePage.csp).toContain("img-src 'self' data: https://api.producthunt.com;");
    const embed = '<a href="https://www.producthunt.com/products/bugsnap-2?embed=true&amp;utm_source=badge-featured&amp;utm_medium=badge&amp;utm_campaign=badge-bugsnap-2" target="_blank" rel="noopener noreferrer"><img alt="BugSnap - Invisible 20 KB bug widget with auto privacy masking | Product Hunt" width="250" height="54" src="https://api.producthunt.com/widgets/embed-image/v1/featured.svg?post_id=1344264&amp;theme=light&amp;t=1796719471509"></a>';
    // The badge sits in the right hero column directly above the inbox mockup, not between the proof line and the install strip.
    expect(home).toContain(`<div class="hero-visual">\n      <div class="ph-badge">${embed}</div>\n    <figure class="mock" aria-label="BugSnap inbox preview">`);
    expect(home.match(/class="ph-badge"/g)).toHaveLength(1);
    expect(home).toMatch(/<p class="proof-line">[^\n]*<\/p>\n\s*<div class="install-strip">/);
    // The Product Hunt welcome bar ships hidden; landing.js reveals it only for Product Hunt traffic.
    expect(home).toMatch(/<body class="landing">\n<div class="ph-bar" id="ph-bar" role="region" aria-label="Product Hunt welcome" hidden>/);
    expect(home).toContain('<a href="https://www.producthunt.com/products/bugsnap-2?launch=bugsnap-2&amp;utm_source=ph-welcome-bar" target="_blank" rel="noopener noreferrer">support us on Product Hunt →</a>');
    expect(home).toContain('<button type="button" class="ph-bar-close" id="ph-bar-close" aria-label="Dismiss Product Hunt banner">×</button>');
    expect(home).not.toMatch(/upvote/i);
    const llms = (await get('/llms.txt')).body;
    const blog = (await get('/blog')).body;
    for (const [path, { title, types }] of Object.entries(pages)) {
      const page = await get(path);
      expect([path, page.status, page.type]).toEqual([path, 200, 'text/html; charset=utf-8']);
      const html = page.body;
      expect(html).not.toContain('__BUGSNAP_ORIGIN__');
      expect(html).toContain(`<title>${title}</title>`);
      expect(html).toMatch(/<meta name="description" content="[^"]{80,170}">/);
      for (const tag of [
        `<link rel="canonical" href="https://bugsnap.example${path}">`,
        `<meta property="og:url" content="https://bugsnap.example${path}">`,
        '<meta property="og:image" content="https://bugsnap.example/og-image.png">',
        '<meta name="twitter:card" content="summary_large_image">',
        '<link rel="stylesheet" href="/site.css">',
      ]) expect(html).toContain(tag);
      expect(html.match(/<h1>/g)).toHaveLength(1);
      const schema = JSON.parse(html.match(/<script type="application\/ld\+json">(.+)<\/script>/)?.[1] ?? '');
      expect(schema['@graph'].map((item: { '@type': string }) => item['@type'])).toEqual(types);
      expect(JSON.stringify(schema)).toContain(`"https://bugsnap.example${path}"`);
      const faq = schema['@graph'].find((item: { '@type': string }) => item['@type'] === 'FAQPage');
      if (faq) {
        expect(faq.mainEntity.length).toBe(html.match(/class="faq-item card"/g)?.length);
        const visible = html.replace(/<script[\s\S]*?<\/script>/g, '').replace(/<[^>]+>/g, '')
          .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&amp;/g, '&');
        for (const { name, acceptedAnswer } of faq.mainEntity) {
          expect(visible).toContain(name);
          expect(visible).toContain(acceptedAnswer.text);
        }
      }
      expect(sitemap).toContain(`<loc>https://bugsnap.example${path}</loc>`);
      // Every page is reachable from the homepage: directly, or through the blog index for posts.
      expect(path.startsWith('/blog/') ? blog : home).toContain(`href="${path}"`);
      expect(llms).toContain(`https://getbugsnap.pages.dev${path})`);
    }
    expect((await get('/blog/unknown-post')).status).toBe(404);

    const beacon = '<script defer src="https://static.cloudflareinsights.com/beacon.min.js" data-cf-beacon=\'{"token": "75419f0c1b694529bfacfc762364edfc"}\'></script>';
    for (const path of ['/', '/login', '/signup', ...Object.keys(pages)]) {
      const page = await get(path);
      expect([path, page.body.split(beacon).length - 1]).toEqual([path, 1]);
      expect(page.csp).toContain("script-src 'self' https://static.cloudflareinsights.com;");
      expect(page.csp).toContain("connect-src 'self' https://cloudflareinsights.com;");
    }
    // Reset links carry a token in the query string, so that page must not load third-party analytics.
    expect((await get('/reset-password?token=abc')).body).not.toContain('cloudflareinsights');

    expect(sitemap.match(/<loc>/g)).toHaveLength(24);
    const tool = (await get('/tools/bug-report-prompt-generator')).body;
    expect(tool).toContain('<script type="module" src="/prompt-tool.js"></script>');
    for (const id of ['prompt-form', 'prompt-output', 'prompt-copy', 'prompt-download', 'prompt-detect']) expect(tool).toContain(`id="${id}"`);
    for (const href of ['/', '/guides/ai-coding-agent-bug-reports', '/guides/nextjs-bug-report-widget', '/signup']) expect(tool).toContain(`href="${href}"`);
    const toolJs = await get('/prompt-tool.js');
    expect([toolJs.status, toolJs.type]).toEqual([200, 'text/javascript; charset=utf-8']);
    expect(toolJs.body).toContain('Copy Markdown prompt');
    const frameworks = ['/guides/nextjs-bug-report-widget', '/guides/react-vite-bug-report-widget', '/guides/webflow-bug-report-widget', '/guides/astro-bug-report-widget'];
    for (const path of frameworks) {
      const html = (await get(path)).body;
      for (const href of ['/', '/guides/privacy-safe-bug-widget', '/guides/ai-coding-agent-bug-reports', '/tools/bug-report-prompt-generator']) expect([path, html.includes(`href="${href}"`)]).toEqual([path, true]);
      expect([path, frameworks.filter(other => other !== path && html.includes(`href="${other}"`)).length >= 2]).toEqual([path, true]);
      expect(html).toContain('https://bugsnap.example/widget.js');
    }
    expect((await get('/guides/ai-coding-agent-bug-reports')).body).toContain('href="/tools/bug-report-prompt-generator"');
    for (const path of Object.keys(pages)) expect((await get(path)).body).not.toMatch(/fonts\.googleapis|fonts\.gstatic/);

    const redactor = (await get('/tools/log-privacy-redactor')).body;
    expect(redactor).toContain('<script type="module" src="/redactor-tool.js"></script>');
    for (const id of ['redact-form', 'redact-input', 'redact-sample', 'redact-output', 'redact-summary', 'redact-copy', 'redact-copy-prompt', 'redact-open', 'redact-clear']) expect(redactor).toContain(`id="${id}"`);
    for (const value of ['tokens', 'secrets', 'contact', 'ip', 'cards', 'query']) expect(redactor).toContain(`name="category" value="${value}" checked`);
    for (const value of ['redacted', 'typed', 'stars']) expect(redactor).toContain(`name="style" value="${value}"`);
    for (const href of ['/', '/tools/bug-report-prompt-generator', '/guides/privacy-safe-bug-widget', '/signup']) expect(redactor).toContain(`href="${href}"`);
    expect(redactor).not.toContain('aggregateRating');
    const redactorJs = await get('/redactor-tool.js');
    expect([redactorJs.status, redactorJs.type]).toEqual([200, 'text/javascript; charset=utf-8']);
    expect(redactorJs.body).toContain('bugsnap:clean-log');
    expect(redactorJs.body).not.toMatch(/fetch\(|XMLHttpRequest|sendBeacon/);
    expect(tool).toContain('href="/tools/log-privacy-redactor"');
    expect(toolJs.body).toContain('bugsnap:clean-log');
    for (const path of ['/alternatives/bugherd', '/alternatives/logrocket']) {
      const html = (await get(path)).body;
      for (const href of ['/', '/#demo', '/alternatives/marker-io', '/alternatives/jam-dev', '/guides/privacy-safe-bug-widget', '/tools/log-privacy-redactor']) expect([path, href, html.includes(`href="${href}"`)]).toEqual([path, href, true]);
      expect(html).not.toContain('aggregateRating');
    }
    for (const path of ['/guides/nuxt-vue-bug-report-widget', '/guides/sveltekit-bug-report-widget']) {
      const html = (await get(path)).body;
      for (const href of ['/', '/guides/nextjs-bug-report-widget', '/guides/react-vite-bug-report-widget', '/guides/astro-bug-report-widget', '/tools/bug-report-prompt-generator', '/tools/log-privacy-redactor']) expect([path, href, html.includes(`href="${href}"`)]).toEqual([path, href, true]);
      expect(html).toContain('https://bugsnap.example/widget.js');
    }
    expect((await get('/guides/nuxt-vue-bug-report-widget')).body).toContain('nuxt.config.ts');
    expect((await get('/guides/sveltekit-bug-report-widget')).body).toContain('src/app.html');

    const key = (await readFile(resolve('src/shared/indexnow.ts'), 'utf8')).match(/'([0-9a-f]{32})'/)?.[1];
    const keyFile = await get(`/${key}.txt`);
    expect([keyFile.status, keyFile.type, keyFile.body]).toEqual([200, 'text/plain; charset=utf-8', key]);
    expect((await get('/0123456789abcdef0123456789abcdef.txt')).status).toBe(404);
  } finally {
    await new Promise<void>((done, fail) => server.close(err => err ? fail(err) : done()));
  }
});
