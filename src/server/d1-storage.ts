import type { Project, Report, ReportSummary, Status, User } from '../shared/model.js';
import { sessionTime, type SessionRevocations } from './session.js';
import { ownerUserId, type Storage } from './storage.js';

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
type ProjectRow = { data: string; user_id: string | null };
const decodeProject = ({ data, user_id }: ProjectRow): Project => {
  const { userId: _ignored, ...project } = JSON.parse(data) as Project;
  return { ...project, ...(user_id ? { userId: user_id } : {}) };
};
type UserRow = {
  id: string; email: string; password_hash: string; plan: User['plan'];
  stripe_customer_id: string | null; stripe_subscription_id: string | null; created_at: string;
};
const decodeUser = (row: UserRow): User => ({
  id: row.id, email: row.email, passwordHash: row.password_hash, plan: row.plan, createdAt: row.created_at,
  ...(row.stripe_customer_id ? { stripeCustomerId: row.stripe_customer_id } : {}),
  ...(row.stripe_subscription_id ? { stripeSubscriptionId: row.stripe_subscription_id } : {}),
});

export function d1Storage(db: D1): Storage {
  const query = (sql: string, ...values: (string | number | null)[]) => db.prepare(sql).bind(...values);
  const where = (status?: Status) => `WHERE project_key = ?${status ? ' AND status = ?' : ''}`;
  const order = 'ORDER BY created_at DESC, id DESC';
  const owner = `COALESCE(user_id, '${ownerUserId}')`;
  const userColumns = 'id, email, password_hash, plan, stripe_customer_id, stripe_subscription_id, created_at';
  const oneUser = async (sql: string, value: string) => {
    const row = await query(`SELECT ${userColumns} FROM users WHERE ${sql} = ?`, value).first<UserRow>();
    return row ? decodeUser(row) : undefined;
  };
  const projectData = ({ userId: _ignored, ...project }: Project) => JSON.stringify(project);
  return {
    async listProjects(userId) {
      const rows = userId === undefined
        ? await query('SELECT data, user_id FROM projects ORDER BY key').all<ProjectRow>()
        : await query(`SELECT data, user_id FROM projects WHERE ${owner} = ? ORDER BY key`, userId).all<ProjectRow>();
      return rows.results.map(decodeProject);
    },
    async getProject(key) {
      const row = await query('SELECT data, user_id FROM projects WHERE key = ?', key).first<ProjectRow>();
      return row ? decodeProject(row) : undefined;
    },
    async putProject(project) {
      await query('INSERT INTO projects (key, data, user_id) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET data = excluded.data',
        project.projectKey, projectData(project), project.userId ?? null).run();
    },
    async addProject(project, limit) {
      const result = await query(
        `INSERT OR IGNORE INTO projects (key, data, user_id) SELECT ?, ?, ?
         WHERE (SELECT count(*) FROM projects WHERE ${owner} = ?) < ?`,
        project.projectKey, projectData(project), project.userId ?? null, project.userId ?? ownerUserId, limit ?? Number.MAX_SAFE_INTEGER,
      ).run();
      return result.meta.changes > 0;
    },
    async deleteProject(key) {
      const [, , removed] = await db.batch([
        query('DELETE FROM reports WHERE project_key = ?', key),
        query('DELETE FROM usage WHERE project_key = ?', key),
        query('DELETE FROM projects WHERE key = ?', key),
      ]);
      return (removed?.meta.changes ?? 0) > 0;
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
    getUser: id => oneUser('id', id),
    getUserByEmail: email => oneUser('email', email),
    getUserByCustomer: customerId => oneUser('stripe_customer_id', customerId),
    async addUser(user) {
      const result = await query(`INSERT OR IGNORE INTO users (${userColumns}) VALUES (?, ?, ?, ?, ?, ?, ?)`,
        user.id, user.email, user.passwordHash, user.plan, user.stripeCustomerId ?? null, user.stripeSubscriptionId ?? null, user.createdAt).run();
      return result.meta.changes > 0;
    },
    async updateUser(id, billing) {
      const row = await query(
        `UPDATE users SET plan = ?, stripe_customer_id = ?, stripe_subscription_id = ? WHERE id = ? RETURNING ${userColumns}`,
        billing.plan, billing.stripeCustomerId ?? null, billing.stripeSubscriptionId ?? null, id,
      ).first<UserRow>();
      return row ? decodeUser(row) : undefined;
    },
  };
}
