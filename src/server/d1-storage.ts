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
type ProjectRow = { data: string; user_id: string | null; github_repo: string | null; github_token: string | null };
const projectColumns = 'data, user_id, github_repo, github_token';
const decodeProject = ({ data, user_id, github_repo, github_token }: ProjectRow): Project => {
  const { userId: _user, githubRepo: _repo, githubToken: _token, ...project } = JSON.parse(data) as Project;
  return { ...project, ...(user_id ? { userId: user_id } : {}), ...(github_repo ? { githubRepo: github_repo } : {}),
    ...(github_token ? { githubToken: github_token } : {}) };
};
type UserRow = { id: string; email: string; password_hash: string; created_at: string };
const decodeUser = (row: UserRow): User => ({ id: row.id, email: row.email, passwordHash: row.password_hash, createdAt: row.created_at });

export function d1Storage(db: D1): Storage {
  const query = (sql: string, ...values: (string | number | null)[]) => db.prepare(sql).bind(...values);
  const where = (status?: Status) => `WHERE project_key = ?${status ? ' AND status = ?' : ''}`;
  const order = 'ORDER BY created_at DESC, id DESC';
  const owner = `COALESCE(user_id, '${ownerUserId}')`;
  const userColumns = 'id, email, password_hash, created_at';
  const oneUser = async (sql: string, value: string) => {
    const row = await query(`SELECT ${userColumns} FROM users WHERE ${sql} = ?`, value).first<UserRow>();
    return row ? decodeUser(row) : undefined;
  };
  // GitHub settings live in their own columns (migration 0007), so the token never sits in the JSON blob.
  const projectData = ({ userId: _user, githubRepo: _repo, githubToken: _token, ...project }: Project) => JSON.stringify(project);
  return {
    async listProjects(userId) {
      const rows = userId === undefined
        ? await query(`SELECT ${projectColumns} FROM projects ORDER BY key`).all<ProjectRow>()
        : await query(`SELECT ${projectColumns} FROM projects WHERE ${owner} = ? ORDER BY key`, userId).all<ProjectRow>();
      return rows.results.map(decodeProject);
    },
    async getProject(key) {
      const row = await query(`SELECT ${projectColumns} FROM projects WHERE key = ?`, key).first<ProjectRow>();
      return row ? decodeProject(row) : undefined;
    },
    async putProject(project) {
      await query(`INSERT INTO projects (key, data, user_id, github_repo, github_token) VALUES (?, ?, ?, ?, ?)
        ON CONFLICT(key) DO UPDATE SET data = excluded.data, github_repo = excluded.github_repo, github_token = excluded.github_token`,
        project.projectKey, projectData(project), project.userId ?? null, project.githubRepo ?? null, project.githubToken ?? null).run();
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
    async addReport(report, cap, accountId) {
      const { screenshot, ...context } = report.context;
      // Triggers count the insert in usage and account_usage, so the check and the count are one statement.
      const counter = accountId === undefined ? 'usage WHERE project_key = ?' : 'account_usage WHERE user_id = ?';
      const result = await query(
        `INSERT INTO reports (id, project_key, status, created_at, description, category, data, screenshot)
         SELECT ?, ?, ?, ?, ?, ?, ?, ?
         WHERE COALESCE((SELECT count FROM ${counter} AND month = ?), 0) < ?`,
        report.id, report.projectKey, report.status, report.createdAt, report.description, report.category,
        JSON.stringify({ ...report, context }), screenshot ?? null, accountId ?? report.projectKey, report.createdAt.slice(0, 7), cap ?? Number.MAX_SAFE_INTEGER,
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
    async addUser(user) {
      const result = await query(`INSERT OR IGNORE INTO users (${userColumns}) VALUES (?, ?, ?, ?)`,
        user.id, user.email, user.passwordHash, user.createdAt).run();
      return result.meta.changes > 0;
    },
    async monthlyUsage(accountId, month) {
      const row = await query('SELECT count FROM account_usage WHERE user_id = ? AND month = ?', accountId, month).first<{ count: number }>();
      return row?.count ?? 0;
    },
    async attempts(key, windowStart) {
      const row = await query('SELECT count FROM rate_limits WHERE key = ? AND window_start = ?', key, windowStart).first<{ count: number }>();
      return row?.count ?? 0;
    },
    async recordAttempt(key, windowStart, expiresAt, now) {
      const [, counted] = await db.batch<{ count: number }>([
        query('DELETE FROM rate_limits WHERE expires_at <= ?', now),
        query(`INSERT INTO rate_limits (key, window_start, count, expires_at) VALUES (?, ?, 1, ?)
               ON CONFLICT(key) DO UPDATE SET
                 count = CASE WHEN rate_limits.window_start = excluded.window_start THEN rate_limits.count + 1 ELSE 1 END,
                 window_start = excluded.window_start, expires_at = excluded.expires_at
               RETURNING count`, key, windowStart, expiresAt),
      ]);
      return counted?.results[0]?.count ?? 1;
    },
    async createPasswordReset({ tokenHash, userId, expiresAt, createdAt }) {
      await db.batch([
        query('DELETE FROM password_resets WHERE expires_at <= ? OR (user_id = ? AND used_at IS NULL)', createdAt, userId),
        query('INSERT INTO password_resets (token_hash, user_id, expires_at, created_at) VALUES (?, ?, ?, ?)', tokenHash, userId, expiresAt, createdAt),
      ]);
    },
    async consumePasswordReset(tokenHash, now) {
      const row = await query(`UPDATE password_resets SET used_at = ?
        WHERE token_hash = ? AND used_at IS NULL AND expires_at > ? RETURNING user_id`, now, tokenHash, now).first<{ user_id: string }>();
      return row ? { userId: row.user_id } : undefined;
    },
    async updateUserPassword(userId, passwordHash) {
      await query('UPDATE users SET password_hash = ? WHERE id = ?', passwordHash, userId).run();
    },
  };
}
