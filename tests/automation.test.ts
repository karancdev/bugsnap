import { once } from 'node:events';
import { readFileSync, readdirSync } from 'node:fs';
import { createServer, request as httpRequest } from 'node:http';
import { resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it } from 'vitest';
import { d1Storage } from '../src/server/d1-storage.js';
import { createGithubIssue, githubIssueFor, type GithubIssue } from '../src/server/github-issue.js';
import { createBugSnapServer } from '../src/server/server.js';
import { openStorage, type Storage } from '../src/server/storage.js';
import { webhookUrl } from '../src/server/webhook.js';
import { markdown } from '../src/web/markdown.js';
import { sqliteD1 } from './sqlite-d1.js';

type Options = Partial<Parameters<typeof createBugSnapServer>[0]>;
type Reply = { status: number; headers: Record<string, string | string[] | undefined>; text: string };
const closers: (() => Promise<void>)[] = [];
afterEach(async () => { await Promise.all(closers.splice(0).map(close => close())); });
const closeServer = (server: ReturnType<typeof createServer>) => () => new Promise<void>(done => server.close(() => done()));

async function start(options: Options & { store: Storage }) {
  const server = createBugSnapServer({ assets: resolve('dist'), adminKey: 'synthetic-owner-key', ...options }).listen(0, '127.0.0.1');
  closers.push(closeServer(server));
  await once(server, 'listening');
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('No port');
  const host = options.publicOrigin ? new URL(options.publicOrigin).host : `127.0.0.1:${address.port}`;
  return (path: string, { method = 'GET', data, headers = {} }: { method?: string; data?: unknown; headers?: Record<string, string> } = {}) =>
    new Promise<Reply>((done, fail) => {
      const req = httpRequest({ hostname: '127.0.0.1', port: address.port, path, method,
        headers: { Host: host, 'X-BugSnap-Client-IP': '192.0.2.44', ...(data !== undefined && { 'Content-Type': 'application/json' }), ...headers } }, res => {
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
const sample = {
  description: 'Checkout button does nothing\nSecond line', category: 'bug',
  context: { url: 'https://shop.example/checkout', viewport: { width: 390, height: 844 },
    capturedAt: '2026-12-03T00:00:00.000Z', userAgent: 'Test Browser', errors: ['TypeError: total is undefined'] },
};
const token = 'github_pat_' + 'A1b2C3d4E5'.repeat(4);

async function signedIn(options: Options & { store: Storage }) {
  const call = await start(options);
  const cookie = cookieOf(await call('/api/auth/register', { method: 'POST', data: { ageConfirmed: true, email: 'ada@example.test', password: 'correct horse battery' } }));
  const project = JSON.parse((await call('/api/projects', { method: 'POST', headers: { Cookie: cookie }, data: { name: 'Shop' } })).text);
  return { call, cookie, project };
}

/** Collects the background tasks a submit starts, so tests can await them deterministically. */
function backgroundQueue() {
  const tasks: Promise<unknown>[] = [];
  return { background: (task: Promise<unknown>) => { tasks.push(task); }, settle: () => Promise.all(tasks.splice(0)) };
}

it('migration 0007 adds github_repo and github_token columns to projects', () => {
  expect(readdirSync('migrations').sort().at(-1)).toBe('0007_github_automation.sql');
  const db = new DatabaseSync(':memory:');
  for (const file of readdirSync('migrations').sort().slice(0, 6)) db.exec(readFileSync(`migrations/${file}`, 'utf8'));
  db.prepare('INSERT INTO projects (key, data) VALUES (?, ?)').run('old', '{"projectKey":"old","name":"Old","hideBadge":false}');
  db.exec(readFileSync('migrations/0007_github_automation.sql', 'utf8'));
  const columns = (db.prepare('PRAGMA table_info(projects)').all() as { name: string }[]).map(column => column.name);
  expect(columns).toEqual(expect.arrayContaining(['github_repo', 'github_token']));
  expect(db.prepare('SELECT github_repo, github_token FROM projects').get()).toEqual({ github_repo: null, github_token: null });
});

describe.each([
  ['JSON storage on Node', async () => ({ store: await openStorage() as Storage, raw: undefined })],
  ['D1 on Workers', async () => { const db = sqliteD1(); return { store: d1Storage(db) as Storage, raw: db.raw, ...edge }; }],
])('GitHub connection (%s)', (_name, setup) => {
  it('validates the repo and token, persists them, and never returns the token', async () => {
    const { raw, ...options } = await setup();
    const { call, cookie, project } = await signedIn(options);
    const path = `/api/projects/${project.projectKey}/github`;
    const patch = (data: unknown) => call(path, { method: 'PATCH', headers: { Cookie: cookie }, data });
    expect(project).toMatchObject({ githubConnected: false });
    for (const repo of ['acme', 'acme/web/app', '../etc', 'acme/..', 'acme/web app', 'https://github.com/acme/web', '']) {
      expect((await patch({ repo, token })).status).toBe(400);
    }
    for (const bad of ['short', 'has spaces in it but long enough', 'x'.repeat(256)]) expect((await patch({ repo: 'acme/web', token: bad })).status).toBe(400);
    expect((await patch({ repo: 'acme/web' })).status).toBe(400);
    expect((await patch({ repo: 'acme/web', token, extra: 1 })).status).toBe(400);
    const saved = await patch({ repo: 'acme/web-app.v2', token });
    expect(saved.status).toBe(200);
    expect(JSON.parse(saved.text)).toMatchObject({ githubRepo: 'acme/web-app.v2', githubConnected: true });
    // Changing only the repo keeps the stored token.
    expect(JSON.parse((await patch({ repo: 'acme/web' })).text)).toMatchObject({ githubRepo: 'acme/web', githubConnected: true });
    const listed = await call('/api/projects', { headers: { Cookie: cookie } });
    for (const reply of [saved, listed]) expect(reply.text).not.toContain(token);
    expect(JSON.parse(listed.text)[0]).not.toHaveProperty('githubToken');
    if (raw) {
      expect(raw.prepare('SELECT github_repo, github_token, data FROM projects WHERE key = ?').get(project.projectKey))
        .toMatchObject({ github_repo: 'acme/web', github_token: token });
      expect(String((raw.prepare('SELECT data FROM projects WHERE key = ?').get(project.projectKey) as { data: string }).data)).not.toContain(token);
    }
    const cleared = await patch({ repo: null });
    expect(JSON.parse(cleared.text)).toMatchObject({ githubConnected: false });
    expect(JSON.parse(cleared.text)).not.toHaveProperty('githubRepo');
    if (raw) expect(raw.prepare('SELECT github_repo, github_token FROM projects WHERE key = ?').get(project.projectKey))
      .toEqual({ github_repo: null, github_token: null });
    // Other accounts cannot see or change the connection.
    const other = cookieOf(await call('/api/auth/register', { method: 'POST', headers: { 'X-BugSnap-Client-IP': '192.0.2.45' }, data: { ageConfirmed: true, email: 'bob@example.test', password: 'correct horse battery' } }));
    expect((await call(path, { method: 'PATCH', headers: { Cookie: other }, data: { repo: 'evil/repo', token } })).status).toBe(404);
    expect((await call(path, { method: 'PATCH', data: { repo: 'evil/repo', token } })).status).toBe(401);
    expect((await call(path, { method: 'GET', headers: { Cookie: cookie } })).status).toBe(405);
  });

  it('opens a GitHub issue in the background after a report is filed', async () => {
    const { raw: _raw, ...options } = await setup();
    const issues: GithubIssue[] = [];
    const queue = backgroundQueue();
    const { call, cookie, project } = await signedIn({ ...options, background: queue.background, dispatchGithubIssue: async issue => { issues.push(issue); } });
    expect((await call(`/api/projects/${project.projectKey}/github`, { method: 'PATCH', headers: { Cookie: cookie }, data: { repo: 'acme/web', token } })).status).toBe(200);
    const filed = await call('/api/reports', { method: 'POST', data: { ...sample, projectKey: project.projectKey } });
    expect(filed.status).toBe(201);
    await queue.settle();
    expect(issues).toHaveLength(1);
    const { id } = JSON.parse(filed.text);
    expect(issues[0]).toMatchObject({ repo: 'acme/web', token, title: '[BugSnap] Checkout button does nothing', labels: ['bugsnap', 'bug'] });
    expect(issues[0]!.body).toContain(markdown({ ...sample, category: 'bug', status: 'open' }));
    expect(issues[0]!.body).toContain(id);
  });
});

describe('GitHub REST call', () => {
  const report = { ...sample, category: 'ui' as const, projectKey: 'p', id: 'r1', status: 'open' as const, createdAt: sample.context.capturedAt };
  it('posts the issue with the token and retries once without labels on 422', async () => {
    const calls: { url: string; init: RequestInit }[] = [];
    const statuses = [422, 201];
    const fake = (async (url: string, init: RequestInit) => {
      calls.push({ url, init });
      return new Response('{}', { status: statuses.shift() });
    }) as unknown as typeof fetch;
    await createGithubIssue(githubIssueFor('acme/web', token, { ...report, description: 'x'.repeat(200) }), fake);
    expect(calls).toHaveLength(2);
    expect(calls[0]!.url).toBe('https://api.github.com/repos/acme/web/issues');
    const headers = calls[0]!.init.headers as Record<string, string>;
    expect(headers).toMatchObject({ Authorization: `Bearer ${token}`, Accept: 'application/vnd.github+json', 'User-Agent': 'BugSnap' });
    expect(calls[0]!.init.redirect).toBe('manual');
    const first = JSON.parse(String(calls[0]!.init.body));
    expect(first.labels).toEqual(['bugsnap', 'ui']);
    expect(first.title).toHaveLength('[BugSnap] '.length + 80);
    expect(first.body).toContain('## BugSnap report (ui)');
    expect(JSON.parse(String(calls[1]!.init.body))).not.toHaveProperty('labels');
  });
  it('ends the issue body with a BugSnap attribution link next to the report ID', () => {
    const { body } = githubIssueFor('acme/web', token, report);
    expect(body.endsWith('\n_Filed automatically by [BugSnap](https://getbugsnap.pages.dev?ref=github-issue) (free 20 KB MIT bug widget) · report `r1`_\n')).toBe(true);
  });
  it('fails on other errors without retrying', async () => {
    let count = 0;
    const fake = (async () => { count++; return new Response('{}', { status: 401 }); }) as unknown as typeof fetch;
    await expect(createGithubIssue(githubIssueFor('acme/web', token, report), fake)).rejects.toThrow('401');
    expect(count).toBe(1);
  });
});

describe('webhooks on Workers', () => {
  it('reports webhooks as supported and shows the webhook form on Workers', async () => {
    const { call, cookie } = await signedIn({ store: d1Storage(sqliteD1()), ...edge });
    expect(JSON.parse((await call('/api/me', { headers: { Cookie: cookie } })).text)).toMatchObject({ webhooksSupported: true });
    const html = (await call('/dashboard', { headers: { Cookie: cookie } })).text;
    expect(html).toContain('<form id="webhook"');
    expect(html).not.toContain('<form id="webhook" hidden');
    expect(html).toContain('id="github"');
  });

  it('rejects unsafe webhook URLs in production', () => {
    for (const url of ['http://hooks.example.com/x', 'https://localhost/x', 'https://app.local/x', 'https://db.internal/x',
      'https://127.0.0.1/x', 'https://[2606:4700::1111]/x', 'https://8.8.8.8/x', 'https://user:pw@hooks.example.com/x',
      'https://hooks.example.com:8443/x', 'https://intranet/x', 'https://hooks.example.com/x#frag']) {
      expect(() => webhookUrl(url, true), url).toThrow();
    }
    expect(webhookUrl('https://hooks.example.com/bugsnap', true).host).toBe('hooks.example.com');
  });

  it.each([['Workers', true], ['Node', false]])('delivers the JSON + Markdown payload on %s in the background', async (_runtime, onEdge) => {
    let received: { headers: Record<string, unknown>; body: Record<string, unknown> } | undefined;
    const hook = createServer(async (req, res) => {
      const chunks: Buffer[] = [];
      for await (const chunk of req) chunks.push(chunk as Buffer);
      received = { headers: req.headers, body: JSON.parse(Buffer.concat(chunks).toString()) };
      res.writeHead(204).end();
    }).listen(0, '127.0.0.1');
    closers.push(closeServer(hook));
    await once(hook, 'listening');
    const port = (hook.address() as { port: number }).port;
    const queue = backgroundQueue();
    const runtime = onEdge ? { store: d1Storage(sqliteD1()) as Storage, ...edge } : { store: await openStorage() as Storage };
    const { call, cookie, project } = await signedIn({ ...runtime, production: false, background: queue.background });
    // Production Workers only accept public HTTPS hostnames.
    expect((await call(`/api/projects/${project.projectKey}`, { method: 'PATCH', headers: { Cookie: cookie }, data: { webhookUrl: `http://127.0.0.1:${port}/hook` } })).status).toBe(200);
    const filed = await call('/api/reports', { method: 'POST', data: { ...sample, projectKey: project.projectKey } });
    expect(filed.status).toBe(201);
    await queue.settle();
    const { id } = JSON.parse(filed.text);
    expect(received?.headers['content-type']).toBe('application/json');
    expect(received?.body).toMatchObject({ event: 'report.created', projectId: project.projectKey, projectName: 'Shop',
      report: { id, description: sample.description, category: 'bug', status: 'open', context: sample.context } });
    expect(received?.body.markdown).toBe(markdown({ ...sample, category: 'bug', status: 'open' }));
  });

  it('rejects private webhook targets on production Workers', async () => {
    const { call, cookie, project } = await signedIn({ store: d1Storage(sqliteD1()), ...edge });
    for (const webhookUrl of ['http://127.0.0.1:9/hook', 'https://169.254.169.254/latest', 'https://metadata.google.internal/x']) {
      expect((await call(`/api/projects/${project.projectKey}`, { method: 'PATCH', headers: { Cookie: cookie }, data: { webhookUrl } })).status).toBe(400);
    }
    const ok = await call(`/api/projects/${project.projectKey}`, { method: 'PATCH', headers: { Cookie: cookie }, data: { webhookUrl: 'https://hooks.example.com/bugsnap' } });
    expect(JSON.parse(ok.text)).toMatchObject({ webhookConfigured: true });
  });
});
