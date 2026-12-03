import { once } from 'node:events';
import { execFileSync } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { Script } from 'node:vm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { maxBodyBytes } from '../src/shared/model.js';
import { createBugSnapServer } from '../src/server/server.js';
import { openStorage } from '../src/server/storage.js';
import { reportInput } from '../src/server/validation.js';
import { deliverWebhook, isPublicAddress, webhookTarget } from '../src/server/webhook.js';
import { errorBuffer } from '../src/widget/errors.js';

const sample = {
  projectKey: 'demo', description: '<b>Example bug</b>', category: 'bug',
  context: { url: 'https://example.test/app', viewport: { width: 800, height: 600 },
    capturedAt: '2026-12-03T00:00:00.000Z', userAgent: 'Test Browser', errors: ['Example error'] },
};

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
  it('delivers only an event summary locally and never follows redirects', async () => {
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
      await deliverWebhook(`${base}/notify`, report, false);
      expect(message).toEqual({ event: 'report.created', id: 'test', projectKey: 'demo', category: 'bug' });
      await expect(deliverWebhook(`${base}/redirect`, report, false)).rejects.toThrow();
      expect(hits).toEqual(['/notify', '/redirect']);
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
    server = createBugSnapServer({ store, assets: resolve('dist') }).listen(0, '127.0.0.1');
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
    expect(project.snippet).toContain(`src="${origin}/widget.js" data-project-key="${project.projectKey}" data-hide-badge="true"`);
    expect(await (await request('/api/projects')).json()).toContainEqual(project);
    const key = project.projectKey;
    const get = `/api/reports?projectKey=${key}`;
    const filed = await request('/api/reports', 'POST', { ...sample, projectKey: key });
    expect(filed.status).toBe(201);
    const { id } = await filed.json();
    const path = `/api/reports/${id}`;
    expect(await (await request(`${get}&status=open`)).json()).toMatchObject([{ id, description: sample.description }]);
    expect(await (await request('/api/reports?projectKey=demo')).json()).toEqual([]);
    expect((await request(path, 'PATCH', { status: 'resolved' })).status).toBe(200);
    expect(await (await request(`${get}&status=open`)).json()).toEqual([]);
    expect(await (await request(`${get}&status=resolved`)).json()).toMatchObject([{ id }]);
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
  const html = await readFile('dist/index.html', 'utf8');
  expect(html).toContain('<script src="/widget.js" data-project-key="demo" defer></script>');
});
