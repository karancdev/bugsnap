import type { Project, Report, ReportSummary, Status } from '../shared/model.js';
import { sessionTime, type SessionRevocations } from './session.js';
import type { Storage } from './storage.js';

type Result<T> = { results: T[]; meta: { changes: number } };
interface Statement {
  bind(...values: (string | number | null)[]): Statement;
  first<T>(): Promise<T | null>;
  all<T>(): Promise<Result<T>>;
  run(): Promise<Result<unknown>>;
}
export interface D1 {
  prepare(sql: string): Statement;
  batch<T>(statements: Statement[]): Promise<Result<T>[]>;
}

export function d1SessionRevocations(db: D1): SessionRevocations {
  return {
    async revoke({ sid, expiresAt }) {
      const now = sessionTime();
      if (expiresAt <= now) return;
      await db.batch([
        db.prepare('DELETE FROM revoked_sessions WHERE expires_at <= ?').bind(now),
        db.prepare('INSERT OR IGNORE INTO revoked_sessions (sid, expires_at) VALUES (?, ?)').bind(sid, expiresAt),
      ]);
    },
    async isRevoked(sid) {
      const row = await db.prepare('SELECT 1 FROM revoked_sessions WHERE sid = ? AND expires_at > ?')
        .bind(sid, sessionTime()).first();
      return row !== null;
    },
  };
}
type Row = { data: string; status: Status; screenshot: string | null };
const decode = ({ data, status, screenshot }: Row): Report => {
  const report = JSON.parse(data) as Report;
  return { ...report, status, context: { ...report.context, ...(screenshot ? { screenshot } : {}) } };
};

export function d1Storage(db: D1): Storage {
  const query = (sql: string, ...values: (string | number | null)[]) => db.prepare(sql).bind(...values);
  const where = (status?: Status) => `WHERE project_key = ?${status ? ' AND status = ?' : ''}`;
  const order = 'ORDER BY created_at DESC, id DESC';
  return {
    async listProjects() {
      return (await query('SELECT data FROM projects ORDER BY key').all<{ data: string }>()).results.map(row => JSON.parse(row.data) as Project);
    },
    async getProject(key) {
      const row = await query('SELECT data FROM projects WHERE key = ?', key).first<{ data: string }>();
      return row ? JSON.parse(row.data) as Project : undefined;
    },
    async putProject(project) {
      await query('INSERT INTO projects VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET data = excluded.data', project.projectKey, JSON.stringify(project)).run();
    },
    async listReports(key, status) {
      return (await query(`SELECT data, status, screenshot FROM reports ${where(status)} ${order}`, key, ...(status ? [status] : [])).all<Row>()).results.map(decode);
    },
    async pageReports(key, status, limit, offset) {
      const args = [key, ...(status ? [status] : [])];
      type SummaryRow = Omit<ReportSummary, 'hasScreenshot'> & { hasScreenshot: number };
      const [count, page] = await db.batch<{ total: number } | SummaryRow>([
        query(`SELECT count(*) AS total FROM reports ${where(status)}`, ...args),
        query(`SELECT id, description, category, status, created_at AS createdAt, screenshot IS NOT NULL AS hasScreenshot
               FROM reports ${where(status)} ${order} LIMIT ? OFFSET ?`, ...args, limit, offset),
      ]);
      return {
        total: (count?.results[0] as { total: number } | undefined)?.total ?? 0, limit, offset,
        items: (page?.results as SummaryRow[] | undefined ?? []).map(row => ({ ...row, hasScreenshot: Boolean(row.hasScreenshot) })),
      };
    },
    async getReport(id) {
      const row = await query('SELECT data, status, screenshot FROM reports WHERE id = ?', id).first<Row>();
      return row ? decode(row) : undefined;
    },
    async addReport(report, cap) {
      const { screenshot, ...context } = report.context;
      const result = await query(
        `INSERT INTO reports (id, project_key, status, created_at, description, category, data, screenshot)
         SELECT ?, ?, ?, ?, ?, ?, ?, ?
         WHERE COALESCE((SELECT count FROM usage WHERE project_key = ? AND month = ?), 0) < ?`,
        report.id, report.projectKey, report.status, report.createdAt, report.description, report.category,
        JSON.stringify({ ...report, context }), screenshot ?? null, report.projectKey, report.createdAt.slice(0, 7), cap ?? Number.MAX_SAFE_INTEGER,
      ).run();
      return result.meta.changes > 0;
    },
    async setStatus(id, status) {
      const row = await query('UPDATE reports SET status = ? WHERE id = ? RETURNING data, status, screenshot', status, id).first<Row>();
      return row ? decode(row) : undefined;
    },
    async deleteReport(id) {
      return (await query('DELETE FROM reports WHERE id = ?', id).run()).meta.changes > 0;
    },
  };
}
