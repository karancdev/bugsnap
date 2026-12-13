import { readFileSync, readdirSync } from 'node:fs';
import { once } from 'node:events';
import { resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { expect, it } from 'vitest';
import { d1Storage } from '../src/server/d1-storage.js';
import { createBugSnapServer } from '../src/server/server.js';
import { sqliteD1 } from './sqlite-d1.js';

it('runs accounts, project limits, isolation, and project deletion on the D1 schema', async () => {
  const db = sqliteD1();
  const store = d1Storage(db);
  // Rows from before migration 0003 have no user_id and stay with the owner.
  await db.prepare('INSERT INTO projects (key, data) VALUES (?, ?)').bind('legacy', JSON.stringify({ projectKey: 'legacy', name: 'Legacy', hideBadge: false })).run();
  const server = createBugSnapServer({ store, assets: resolve('dist'), adminKey: 'synthetic-owner-key', maxProjects: 1 }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('No port');
  const call = (path: string, method = 'GET', data?: unknown, cookie?: string) => fetch(`http://127.0.0.1:${address.port}${path}`, {
    method, headers: { ...(data !== undefined && { 'Content-Type': 'application/json' }), ...(cookie && { Cookie: cookie }) },
    body: data === undefined ? undefined : JSON.stringify(data),
  });
  const cookieOf = (response: Response) => response.headers.get('set-cookie')!.split(';')[0]!;
  try {
    const ada = cookieOf(await call('/api/auth/register', 'POST', { ageConfirmed: true, email: 'ada@example.test', password: 'correct horse battery' }));
    const bob = cookieOf(await call('/api/auth/register', 'POST', { ageConfirmed: true, email: 'bob@example.test', password: 'correct horse battery' }));
    expect((await call('/api/auth/register', 'POST', { ageConfirmed: true, email: 'ada@example.test', password: 'correct horse battery' })).status).toBe(409);
    expect((await call('/api/auth/login', 'POST', { email: 'ada@example.test', password: 'wrong horse battery' })).status).toBe(401);
    const created = await call('/api/projects', 'POST', { name: 'Ada app' }, ada);
    expect(created.status).toBe(201);
    const { projectKey } = await created.json();
    expect((await call('/api/projects', 'POST', { name: 'Second' }, ada)).status).toBe(403);
    expect((await call(`/api/projects/${projectKey}`, 'PATCH', { hideBadge: true }, ada)).status).toBe(200);
    expect(await (await call('/api/projects', 'GET', undefined, bob)).json()).toEqual([]);
    expect((await call(`/api/projects/${projectKey}`, 'DELETE', undefined, bob)).status).toBe(404);
    const owner = cookieOf(await call('/api/session', 'POST', { password: 'synthetic-owner-key' }));
    expect((await (await call('/api/projects', 'GET', undefined, owner)).json()).map((p: { projectKey: string }) => p.projectKey)).toEqual(['legacy']);
    const report = await (await call('/api/reports', 'POST', { projectKey, description: 'Example', category: 'bug', context: {
      url: 'https://example.test/', viewport: { width: 800, height: 600 }, capturedAt: '2026-12-03T00:00:00.000Z', userAgent: 'Test', errors: [] } })).json();
    expect((await call(`/api/reports/${report.id}`, 'GET', undefined, bob)).status).toBe(404);
    expect((await call(`/api/projects/${projectKey}`, 'DELETE', undefined, ada)).status).toBe(204);
    expect((await call(`/api/reports/${report.id}`, 'GET', undefined, ada)).status).toBe(404);
    expect((await call('/api/projects', 'POST', { name: 'Again' }, ada)).status).toBe(201);
    for (const name of ['One', 'Two']) expect((await call('/api/projects', 'POST', { name }, owner)).status).toBe(201);
    const user = (await store.getUserByEmail('ada@example.test'))!;
    expect(await store.monthlyUsage(user.id, new Date().toISOString().slice(0, 7))).toBe(1);
  } finally {
    await new Promise<void>(done => server.close(() => done()));
  }
});

it('backfills account usage from existing project counters when migration 0004 runs', () => {
  const files = readdirSync('migrations').sort();
  expect(files).toEqual(['0001_init.sql', '0002_revoked_sessions.sql', '0003_users_and_billing.sql', '0004_account_usage.sql', '0005_rate_limits.sql', '0006_password_resets.sql', '0007_github_automation.sql']);
  const db = new DatabaseSync(':memory:');
  for (const file of files.slice(0, 3)) db.exec(readFileSync(`migrations/${file}`, 'utf8'));
  db.prepare('INSERT INTO projects (key, data, user_id) VALUES (?, ?, ?)').run('p1', '{}', 'u1');
  db.prepare('INSERT INTO projects (key, data, user_id) VALUES (?, ?, ?)').run('p2', '{}', 'u1');
  db.prepare('INSERT INTO projects (key, data) VALUES (?, ?)').run('legacy', '{}');
  for (const [key, count] of [['p1', 4], ['p2', 3], ['legacy', 9]] as const) {
    db.prepare('INSERT INTO usage VALUES (?, ?, ?)').run(key, '2026-12', count);
  }
  db.exec(readFileSync('migrations/0004_account_usage.sql', 'utf8'));
  expect(db.prepare('SELECT user_id, month, count FROM account_usage').all()).toEqual([{ user_id: 'u1', month: '2026-12', count: 7 }]);
});

it('keeps the account monthly cap across project delete and recreate on D1', async () => {
  const store = d1Storage(sqliteD1());
  const server = createBugSnapServer({ store, assets: resolve('dist'), adminKey: 'synthetic-owner-key', monthlyReportCap: 2 }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('No port');
  const call = (path: string, method = 'GET', data?: unknown, cookie?: string) => fetch(`http://127.0.0.1:${address.port}${path}`, {
    method, headers: { ...(data !== undefined && { 'Content-Type': 'application/json' }), ...(cookie && { Cookie: cookie }) },
    body: data === undefined ? undefined : JSON.stringify(data),
  });
  const report = (projectKey: string) => call('/api/reports', 'POST', { projectKey, description: 'Example', category: 'bug', context: {
    url: 'https://example.test/', viewport: { width: 800, height: 600 }, capturedAt: '2026-12-03T00:00:00.000Z', userAgent: 'Test', errors: [] } });
  try {
    const cookie = (await call('/api/auth/register', 'POST', { ageConfirmed: true, email: 'ada@example.test', password: 'correct horse battery' }))
      .headers.get('set-cookie')!.split(';')[0]!;
    const first = (await (await call('/api/projects', 'POST', { name: 'One' }, cookie)).json()).projectKey;
    expect([(await report(first)).status, (await report(first)).status, (await report(first)).status]).toEqual([201, 201, 429]);
    expect((await call(`/api/projects/${first}`, 'DELETE', undefined, cookie)).status).toBe(204);
    const second = (await (await call('/api/projects', 'POST', { name: 'Two' }, cookie)).json()).projectKey;
    expect((await report(second)).status).toBe(429);
  } finally {
    await new Promise<void>(done => server.close(() => done()));
  }
});

it('runs the password reset flow on the D1 schema', async () => {
  const store = d1Storage(sqliteD1());
  const sent: { to: string; link: string }[] = [];
  const server = createBugSnapServer({ store, assets: resolve('dist'), adminKey: 'synthetic-owner-key',
    sendResetEmail: async email => { sent.push(email); } }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('No port');
  const call = (path: string, data: unknown) => fetch(`http://127.0.0.1:${address.port}${path}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data) });
  try {
    expect((await call('/api/auth/register', { ageConfirmed: true, email: 'ada@example.test', password: 'abcdef' })).status).toBe(201);
    expect((await call('/api/auth/forgot-password', { email: 'ada@example.test' })).status).toBe(200);
    expect((await call('/api/auth/forgot-password', { email: 'ada@example.test' })).status).toBe(200);
    const [first, second] = sent.map(email => new URL(email.link).searchParams.get('token'));
    // A newer request replaces older unused links.
    expect((await call('/api/auth/reset-password', { token: first, newPassword: 'fresh1' })).status).toBe(400);
    expect((await call('/api/auth/reset-password', { token: second, newPassword: 'fresh1' })).status).toBe(200);
    expect((await call('/api/auth/reset-password', { token: second, newPassword: 'fresh2' })).status).toBe(400);
    expect((await call('/api/auth/login', { email: 'ada@example.test', password: 'fresh1' })).status).toBe(204);
  } finally {
    await new Promise<void>(done => server.close(() => done()));
  }
});
