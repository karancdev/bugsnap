import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import type { Project, Report, Status } from '../shared/model.js';

export interface Storage {
  listProjects(): Promise<Project[]>;
  getProject(key: string): Promise<Project | undefined>;
  putProject(project: Project): Promise<void>;
  listReports(key: string, status?: Status): Promise<Report[]>;
  addReport(report: Report): Promise<void>;
  setStatus(id: string, status: Status): Promise<Report | undefined>;
  deleteReport(id: string): Promise<boolean>;
}

type Data = { projects: Project[]; reports: Report[] };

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
  return {
    async listProjects() { return [...data.projects]; },
    async getProject(key) { return data.projects.find(p => p.projectKey === key); },
    putProject(project) { return write(next => {
      const index = next.projects.findIndex(p => p.projectKey === project.projectKey);
      if (index < 0) next.projects.push(project);
      else next.projects[index] = project;
    }); },
    async listReports(key, status) { return data.reports.filter(r => r.projectKey === key && (!status || r.status === status)).reverse(); },
    addReport(report) { return write(next => { next.reports.push(report); }); },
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
  };
}
