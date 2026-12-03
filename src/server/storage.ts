import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import type { Project, Report, ReportPage, Status, User } from '../shared/model.js';

export const ownerUserId = 'owner';
export const projectOwner = (project: Project) => project.userId ?? ownerUserId;

export interface Storage {
  /** Lists every project, or only those owned by userId (legacy projects belong to the owner). */
  listProjects(userId?: string): Promise<Project[]>;
  getProject(key: string): Promise<Project | undefined>;
  putProject(project: Project): Promise<void>;
  /** Inserts a new project unless its owner already has `limit` projects. */
  addProject(project: Project, limit?: number): Promise<boolean>;
  /** Deletes a project together with its reports and usage counters. */
  deleteProject(key: string): Promise<boolean>;
  listReports(key: string, status?: Status): Promise<Report[]>;
  pageReports(key: string, status: Status | undefined, limit: number, offset: number): Promise<ReportPage>;
  getReport(id: string): Promise<Report | undefined>;
  /**
   * Inserts a report unless the monthly cap is reached. With accountId, the cap counts every report the
   * account filed this month across all its projects, including deleted ones; otherwise it counts the project.
   */
  addReport(report: Report, monthlyCap?: number, accountId?: string): Promise<boolean>;
  setStatus(id: string, status: Status): Promise<Report | undefined>;
  deleteReport(id: string): Promise<boolean>;
  getUser(id: string): Promise<User | undefined>;
  getUserByEmail(email: string): Promise<User | undefined>;
  /** Inserts a user; false when the email is already registered. */
  addUser(user: User): Promise<boolean>;
  /** Reports the account filed in a UTC month (YYYY-MM), including reports of deleted projects. */
  monthlyUsage(accountId: string, month: string): Promise<number>;
  /** Attempts counted for key in the fixed window that starts at windowStart (Unix seconds). */
  attempts(key: string, windowStart: number): Promise<number>;
  /** Counts one attempt for key in that window, returns the new total, and prunes windows expired by now. */
  recordAttempt(key: string, windowStart: number, expiresAt: number, now: number): Promise<number>;
  /** Stores a reset token hash, replacing the user's earlier unused tokens and pruning expired ones. */
  createPasswordReset(reset: { tokenHash: string; userId: string; expiresAt: string; createdAt: string }): Promise<void>;
  /** Marks a reset token used if it is unused and unexpired at now; returns its user, or undefined. */
  consumePasswordReset(tokenHash: string, now: string): Promise<{ userId: string } | undefined>;
  updateUserPassword(userId: string, passwordHash: string): Promise<void>;
}

type Data = {
  projects: Project[]; reports: Report[]; users?: User[];
  usage?: Record<string, number>; accountUsage?: Record<string, number>;
  rateLimits?: Record<string, { windowStart: number; count: number; expiresAt: number }>;
  passwordResets?: Record<string, { userId: string; expiresAt: string; usedAt?: string; createdAt: string }>;
};

export async function openStorage(file?: string): Promise<Storage> {
  let data: Data = { projects: [], reports: [] };
  if (file) {
    await mkdir(dirname(file), { recursive: true, mode: 0o700 });
    try { data = JSON.parse(await readFile(file, 'utf8')) as Data; }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
  }
  let pending = Promise.resolve();
  function write<T>(change: (next: Data) => T): Promise<T> {
    const result = pending.then(async () => {
      const next = structuredClone(data);
      const value = change(next);
      if (file) {
        await writeFile(`${file}.tmp`, JSON.stringify(next), { mode: 0o600 });
        await rename(`${file}.tmp`, file);
      }
      data = next;
      return value;
    });
    pending = result.then(() => {}, () => {});
    return result;
  }
  const users = () => data.users ?? [];
  return {
    async listProjects(userId) { return data.projects.filter(p => userId === undefined || projectOwner(p) === userId); },
    async getProject(key) { return data.projects.find(p => p.projectKey === key); },
    putProject(project) { return write(next => {
      const index = next.projects.findIndex(p => p.projectKey === project.projectKey);
      if (index < 0) next.projects.push(project);
      else next.projects[index] = project;
    }); },
    addProject(project, limit) { return write(next => {
      if (next.projects.some(p => p.projectKey === project.projectKey)) return false;
      if (limit !== undefined && next.projects.filter(p => projectOwner(p) === projectOwner(project)).length >= limit) return false;
      next.projects.push(project);
      return true;
    }); },
    deleteProject(key) { return write(next => {
      const before = next.projects.length;
      next.projects = next.projects.filter(p => p.projectKey !== key);
      if (next.projects.length === before) return false;
      next.reports = next.reports.filter(r => r.projectKey !== key);
      for (const usageKey of Object.keys(next.usage ?? {})) if (usageKey.startsWith(`${key}:`)) delete next.usage![usageKey];
      return true;
    }); },
    async listReports(key, status) { return data.reports.filter(r => r.projectKey === key && (!status || r.status === status)).reverse(); },
    async getReport(id) { return data.reports.find(r => r.id === id); },
    async pageReports(key, status, limit, offset) {
      const reports = data.reports.filter(r => r.projectKey === key && (!status || r.status === status)).reverse();
      return { total: reports.length, limit, offset, items: reports.slice(offset, offset + limit).map(
        ({ id, description, category, status, createdAt, context }) => ({ id, description, category, status, createdAt, hasScreenshot: Boolean(context.screenshot) }),
      ) };
    },
    addReport(report, monthlyCap, accountId) { return write(next => {
      const month = report.createdAt.slice(0, 7);
      const usage = next.usage ??= {};
      const projectCount = (projectKey: string) => usage[`${projectKey}:${month}`] ??
        next.reports.filter(r => r.projectKey === projectKey && r.createdAt.startsWith(month)).length;
      const key = `${report.projectKey}:${month}`;
      const count = projectCount(report.projectKey);
      const accountUsage = next.accountUsage ??= {};
      const accountKey = accountId === undefined ? undefined : `${accountId}:${month}`;
      // Data written before account counters existed starts from the account's surviving project counters.
      const accountCount = accountKey === undefined ? 0 : accountUsage[accountKey] ??
        next.projects.filter(p => p.userId === accountId).reduce((sum, p) => sum + projectCount(p.projectKey), 0);
      if (monthlyCap !== undefined && (accountKey === undefined ? count : accountCount) >= monthlyCap) return false;
      usage[key] = count + 1;
      if (accountKey !== undefined) accountUsage[accountKey] = accountCount + 1;
      next.reports.push(report);
      return true;
    }); },
    setStatus(id, status) { return write(next => {
      const report = next.reports.find(r => r.id === id);
      if (report) report.status = status;
      return report;
    }); },
    deleteReport(id) { return write(next => {
      const index = next.reports.findIndex(r => r.id === id);
      if (index < 0) return false;
      next.reports.splice(index, 1);
      return true;
    }); },
    async getUser(id) { return users().find(u => u.id === id); },
    async getUserByEmail(email) { return users().find(u => u.email === email); },
    addUser(user) { return write(next => {
      const list = next.users ??= [];
      if (list.some(u => u.email === user.email || u.id === user.id)) return false;
      list.push(user);
      return true;
    }); },
    async monthlyUsage(accountId, month) {
      return data.accountUsage?.[`${accountId}:${month}`] ?? data.projects.filter(p => p.userId === accountId)
        .reduce((sum, p) => sum + (data.usage?.[`${p.projectKey}:${month}`] ?? 0), 0);
    },
    async attempts(key, windowStart) {
      const entry = data.rateLimits?.[key];
      return entry?.windowStart === windowStart ? entry.count : 0;
    },
    recordAttempt(key, windowStart, expiresAt, now) { return write(next => {
      const limits = next.rateLimits ??= {};
      for (const [name, entry] of Object.entries(limits)) if (entry.expiresAt <= now) delete limits[name];
      const entry = limits[key];
      const count = entry?.windowStart === windowStart ? entry.count + 1 : 1;
      limits[key] = { windowStart, count, expiresAt };
      return count;
    }); },
    createPasswordReset({ tokenHash, userId, expiresAt, createdAt }) { return write(next => {
      const resets = next.passwordResets ??= {};
      for (const [hash, entry] of Object.entries(resets)) {
        if (entry.expiresAt <= createdAt || (entry.userId === userId && !entry.usedAt)) delete resets[hash];
      }
      resets[tokenHash] = { userId, expiresAt, createdAt };
    }); },
    consumePasswordReset(tokenHash, now) { return write(next => {
      const entry = next.passwordResets?.[tokenHash];
      if (!entry || entry.usedAt || entry.expiresAt <= now) return undefined;
      entry.usedAt = now;
      return { userId: entry.userId };
    }); },
    updateUserPassword(userId, passwordHash) { return write(next => {
      const user = next.users?.find(u => u.id === userId);
      if (user) user.passwordHash = passwordHash;
    }); },
  };
}
