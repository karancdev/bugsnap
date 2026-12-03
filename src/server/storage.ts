import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import type { Project, Report, ReportPage, Status, User, UserBilling } from '../shared/model.js';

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
  addReport(report: Report, monthlyCap?: number): Promise<boolean>;
  setStatus(id: string, status: Status): Promise<Report | undefined>;
  deleteReport(id: string): Promise<boolean>;
  getUser(id: string): Promise<User | undefined>;
  getUserByEmail(email: string): Promise<User | undefined>;
  getUserByCustomer(customerId: string): Promise<User | undefined>;
  /** Inserts a user; false when the email is already registered. */
  addUser(user: User): Promise<boolean>;
  updateUser(id: string, billing: UserBilling): Promise<User | undefined>;
}

type Data = { projects: Project[]; reports: Report[]; usage?: Record<string, number>; users?: User[] };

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
    addReport(report, monthlyCap) { return write(next => {
      const month = report.createdAt.slice(0, 7);
      const key = `${report.projectKey}:${month}`;
      const usage = next.usage ??= {};
      const count = usage[key] ?? next.reports.filter(r => r.projectKey === report.projectKey && r.createdAt.startsWith(month)).length;
      if (monthlyCap !== undefined && count >= monthlyCap) return false;
      usage[key] = count + 1;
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
    async getUserByCustomer(customerId) { return users().find(u => u.stripeCustomerId === customerId); },
    addUser(user) { return write(next => {
      const list = next.users ??= [];
      if (list.some(u => u.email === user.email || u.id === user.id)) return false;
      list.push(user);
      return true;
    }); },
    updateUser(id, billing) { return write(next => {
      const user = next.users?.find(u => u.id === id);
      if (!user) return undefined;
      user.plan = billing.plan;
      if (billing.stripeCustomerId) user.stripeCustomerId = billing.stripeCustomerId; else delete user.stripeCustomerId;
      if (billing.stripeSubscriptionId) user.stripeSubscriptionId = billing.stripeSubscriptionId; else delete user.stripeSubscriptionId;
      return { ...user };
    }); },
  };
}
