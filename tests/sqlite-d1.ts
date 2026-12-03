import { readFileSync, readdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import type { D1 } from '../src/server/d1-storage.js';

type Value = string | number | null;

/** An in-memory SQLite database with every migration applied, behind the subset of the D1 API BugSnap uses. */
export function sqliteD1(): D1 & { raw: DatabaseSync } {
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
    raw: db,
    prepare: sql => statement(sql),
    batch: async statements => {
      db.exec('BEGIN');
      try {
        const results = statements.map(s => (s as unknown as { execute: () => never }).execute());
        db.exec('COMMIT');
        return results;
      } catch (error) { db.exec('ROLLBACK'); throw error; }
    },
  } as D1 & { raw: DatabaseSync };
}
