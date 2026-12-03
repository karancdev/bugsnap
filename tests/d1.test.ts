import { readFileSync, readdirSync } from 'node:fs';
import { once } from 'node:events';
import { resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { expect, it } from 'vitest';
import { d1Storage, type D1 } from '../src/server/d1-storage.js';
import { createBugSnapServer } from '../src/server/server.js';

type Value = string | number | null;
function sqliteD1(): D1 {
  const db = new DatabaseSync(':memory:');
  for (const file of readdirSync('migrations').sort()) db.exec(readFileSync(`migrations/${file}`, 'utf8'));
  const statement = (sql: string, values: Value[] = []) => {
    const reads = /^\s*SELECT|RETURNING/i.test(sql);
    const execute = () => {
      const prepared = db.prepare(sql);
      if (reads) { const results = prepared.all(...values); return { results, meta: { changes: results.length } }; }
      return { results: [], meta: { changes: Number(prepared.run(...values).changes) } };
    };
    return {
      bind: (...next: Value[]) => statement(sql, next),
      first: async <T>() => (execute().results[0] as T | undefined) ?? null,
      all: async () => execute(),
      run: async () => execute(),
      execute,
    };
  };
  return {
    prepare: sql => statement(sql),
    batch: async statements => {
      db.exec('BEGIN');
      try {
        const results = statements.map(s => (s as unknown as { execute: () => never }).execute());
        db.exec('COMMIT');
        return results;
      } catch (error) { db.exec('ROLLBACK'); throw error; }
    },
  } as D1;
}

it('runs accounts, plan limits, isolation, and project deletion on the D1 schema', async () => {
  const db = sqliteD1();
  const store = d1Storage(db);
  // Rows from before migration 0003 have no user_id and stay with the owner.
  await db.prepare('INSERT INTO projects (key, data) VALUES (?, ?)').bind('legacy', JSON.stringify({ projectKey: 'legacy', name: 'Legacy', hideBadge: false })).run();
  const server = createBugSnapServer({ store, assets: resolve('dist'), adminKey: 'synthetic-owner-key' }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('No port');
  const call = (path: string, method = 'GET', data?: unknown, cookie?: string) => fetch(`http://127.0.0.1:${address.port}${path}`, {
    method, headers: { ...(data !== undefined && { 'Content-Type': 'application/json' }), ...(cookie && { Cookie: cookie }) },
    body: data === undefined ? undefined : JSON.stringify(data),
  });
  const cookieOf = (response: Response) => response.headers.get('set-cookie')!.split(';')[0]!;
  try {
    const ada = cookieOf(await call('/api/auth/register', 'POST', { email: 'ada@example.test', password: 'correct horse battery' }));
    const bob = cookieOf(await call('/api/auth/register', 'POST', { email: 'bob@example.test', password: 'correct horse battery' }));
    expect((await call('/api/auth/register', 'POST', { email: 'ada@example.test', password: 'correct horse battery' })).status).toBe(409);
    expect((await call('/api/auth/login', 'POST', { email: 'ada@example.test', password: 'wrong horse battery' })).status).toBe(401);
    const created = await call('/api/projects', 'POST', { name: 'Ada app' }, ada);
    expect(created.status).toBe(201);
    const { projectKey } = await created.json();
    expect((await call('/api/projects', 'POST', { name: 'Second' }, ada)).status).toBe(402);
    expect(await (await call('/api/projects', 'GET', undefined, bob)).json()).toEqual([]);
    expect((await call(`/api/projects/${projectKey}`, 'DELETE', undefined, bob)).status).toBe(404);
    const owner = cookieOf(await call('/api/session', 'POST', { password: 'synthetic-owner-key' }));
    expect((await (await call('/api/projects', 'GET', undefined, owner)).json()).map((p: { projectKey: string }) => p.projectKey)).toEqual(['legacy']);
    const report = await (await call('/api/reports', 'POST', { projectKey, description: 'Example', category: 'bug', context: {
      url: 'https://example.test/', viewport: { width: 800, height: 600 }, capturedAt: '2026-12-03T00:00:00.000Z', userAgent: 'Test', errors: [] } })).json();
    expect((await call(`/api/reports/${report.id}`, 'GET', undefined, bob)).status).toBe(404);
    expect((await call(`/api/projects/${projectKey}`, 'DELETE', undefined, ada)).status).toBe(204);
    expect((await call(`/api/reports/${report.id}`, 'GET', undefined, ada)).status).toBe(404);
    const user = (await store.getUserByEmail('ada@example.test'))!;
    expect(await store.updateUser(user.id, { plan: 'pro', stripeCustomerId: 'cus_1' })).toMatchObject({ plan: 'pro', stripeCustomerId: 'cus_1' });
    expect((await store.getUserByCustomer('cus_1'))?.id).toBe(user.id);
    for (const name of ['One', 'Two']) expect((await call('/api/projects', 'POST', { name }, ada)).status).toBe(201);
  } finally {
    await new Promise<void>(done => server.close(() => done()));
  }
});
