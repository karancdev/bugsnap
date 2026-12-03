import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { join } from 'node:path';
import { maxBodyBytes, type Project, type ProjectView, type Report } from '../shared/model.js';
import type { Storage } from './storage.js';
import { ApiError, object, projectKey, reportInput, reportStatus, string } from './validation.js';
import { deliverWebhook, webhookTarget } from './webhook.js';

type Config = { store: Storage; assets: string; publicOrigin?: string; production?: boolean };
const assets: Record<string, [string, string]> = {
  '/': ['index.html', 'text/html'], '/dashboard': ['dashboard.html', 'text/html'],
  '/site.css': ['site.css', 'text/css'], '/widget.js': ['widget.js', 'text/javascript'],
  '/dashboard.js': ['dashboard.js', 'text/javascript'],
};

function json(res: ServerResponse, status: number, data?: unknown) {
  res.statusCode = status;
  if (data !== undefined) res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.end(data === undefined ? undefined : JSON.stringify(data));
}

async function body(req: IncomingMessage): Promise<unknown> {
  if (req.headers['content-type']?.split(';')[0]?.trim().toLowerCase() !== 'application/json') {
    throw new ApiError(415, 'Send application/json.');
  }
  if (Number(req.headers['content-length']) > maxBodyBytes) throw new ApiError(413, 'Report is too large.');
  // Do not destroy the socket on overflow; send a 413 and close it after the response.
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    size += (chunk as Buffer).length;
    if (size > maxBodyBytes) throw new ApiError(413, 'Report is too large.');
    chunks.push(chunk as Buffer);
  }
  try { return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks))); }
  catch { throw new ApiError(400, 'Invalid JSON.'); }
}

export function createBugSnapServer({ store, assets: assetDir, publicOrigin, production = true }: Config) {
  const configuredOrigin = publicOrigin ? new URL(publicOrigin).origin : undefined;
  let activeWebhooks = 0;
  const server = createServer(async (req, res) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('Cache-Control', 'no-store');
    try {
      // Parse origin-form only; never let a request path override the configured origin.
      if (!req.url?.startsWith('/') || req.url.startsWith('//')) throw new ApiError(400, 'Invalid URL.');
      const port = req.socket.localPort;
      const localOrigin = `http://127.0.0.1:${port}`;
      const url = new URL(req.url, localOrigin);
      const path = url.pathname;
      const method = req.method;
      if (path === '/api/reports' && (method === 'POST' || method === 'OPTIONS')) {
        res.setHeader('Access-Control-Allow-Origin', '*');
        if (method === 'OPTIONS') {
          res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
          res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
          return json(res, 204);
        }
      } else if (req.headers.origin && ![configuredOrigin, localOrigin, `http://localhost:${port}`].includes(req.headers.origin)) {
        throw new ApiError(403, 'Cross-origin requests are only allowed for report submission.');
      }
      const view = ({ projectKey, name, hideBadge, webhookUrl }: Project): ProjectView => ({
        projectKey, name, hideBadge, webhookConfigured: Boolean(webhookUrl),
        snippet: `<script src="${configuredOrigin ?? localOrigin}/widget.js" data-project-key="${projectKey}"${hideBadge ? ' data-hide-badge="true"' : ''} defer></script>`,
      });
      const findProject = async (key: string) => {
        const project = await store.getProject(key);
        if (!project) throw new ApiError(404, 'Project not found.');
        return project;
      };
      if (method === 'GET' && path === '/api/health') return json(res, 200, { ok: true });
      if (method === 'GET' && path === '/api/projects') return json(res, 200, (await store.listProjects()).map(view));
      if (method === 'POST' && path === '/api/projects') {
        const data = object(await body(req), ['name', 'hideBadge', 'webhookUrl']);
        if (data.hideBadge !== undefined && typeof data.hideBadge !== 'boolean') throw new ApiError(400, 'Invalid badge setting.');
        const project: Project = { projectKey: randomUUID(), name: string(data.name, 100, 'name').trim(), hideBadge: data.hideBadge === true };
        if (data.webhookUrl !== undefined) project.webhookUrl = (await webhookTarget(data.webhookUrl, production)).url.href;
        await store.putProject(project);
        return json(res, 201, view(project));
      }
      const projectMatch = /^\/api\/projects\/([\w-]+)$/.exec(path);
      if (method === 'PATCH' && projectMatch) {
        const current = await findProject(projectKey(projectMatch[1]));
        const data = object(await body(req), ['webhookUrl']);
        const webhookUrl = data.webhookUrl === null ? undefined : (await webhookTarget(data.webhookUrl, production)).url.href;
        await store.putProject({ ...current, webhookUrl });
        return json(res, 200, view({ ...current, webhookUrl }));
      }
      if (method === 'POST' && path === '/api/reports') {
        const input = reportInput(await body(req));
        const project = await findProject(input.projectKey);
        const report: Report = { ...input, id: randomUUID(), status: 'open', createdAt: new Date().toISOString() };
        await store.addReport(report);
        if (project.webhookUrl && activeWebhooks < 4) {
          activeWebhooks++;
          void deliverWebhook(project.webhookUrl, report, production)
            .catch(() => console.warn('BugSnap webhook delivery failed.'))
            .finally(() => { activeWebhooks--; });
        }
        return json(res, 201, { id: report.id, status: report.status });
      }
      if (method === 'GET' && path === '/api/reports') {
        const key = projectKey(url.searchParams.get('projectKey'));
        const status = url.searchParams.get('status');
        await findProject(key);
        return json(res, 200, await store.listReports(key, status === null ? undefined : reportStatus(status)));
      }
      const reportId = /^\/api\/reports\/([a-f0-9-]{36})$/.exec(path)?.[1];
      if (method === 'PATCH' && reportId) {
        const data = object(await body(req), ['status']);
        const report = await store.setStatus(reportId, reportStatus(data.status));
        if (!report) throw new ApiError(404, 'Report not found.');
        return json(res, 200, report);
      }
      if (method === 'DELETE' && reportId) {
        if (!await store.deleteReport(reportId)) throw new ApiError(404, 'Report not found.');
        return json(res, 204);
      }
      const asset = Object.hasOwn(assets, path) ? assets[path] : undefined;
      if ((method === 'GET' || method === 'HEAD') && asset) {
        const [file, type] = asset;
        const data = await readFile(join(assetDir, file));
        res.setHeader('Content-Type', `${type}; charset=utf-8`);
        if (type === 'text/html') res.setHeader('Content-Security-Policy',
          "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'");
        return res.end(method === 'HEAD' ? undefined : data);
      }
      throw new ApiError(404, 'Not found.');
    } catch (error) {
      if (req.aborted || res.destroyed) return;
      if (!req.readableEnded) { res.setHeader('Connection', 'close'); req.resume(); }
      if (error instanceof ApiError) return json(res, error.status, { error: error.message });
      console.error('BugSnap request failed.');
      return json(res, 500, { error: 'Unexpected server error.' });
    }
  });
  server.requestTimeout = 15_000;
  server.headersTimeout = 10_000;
  return server;
}
