import type { ProjectView, Report } from '../shared/model.js';

const get = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const project = get<HTMLSelectElement>('project');
const filter = get<HTMLSelectElement>('filter');
const list = get('reports');
const detail = get('detail');
const status = get('status');
const snippet = get('snippet');
const webhook = get<HTMLFormElement>('webhook');
const addProject = get<HTMLFormElement>('new-project');
let projects: ProjectView[] = [];
let generation = 0;
let selected: string | undefined;

function element<K extends keyof HTMLElementTagNameMap>(tag: K, text?: string) {
  const el = document.createElement(tag);
  if (text !== undefined) el.textContent = text;
  return el;
}

async function api<T>(path: string, method = 'GET', data?: unknown): Promise<T> {
  const res = await fetch(path, { method, ...(data !== undefined && {
    headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data),
  }) });
  if (res.status === 204) return undefined as T;
  const payload = await res.json();
  if (!res.ok) throw new Error(payload.error ?? 'Request failed.');
  return payload as T;
}

function act(action: () => Promise<void>) {
  void action().catch(error => { status.textContent = error instanceof Error ? error.message : 'Something went wrong.'; });
}

async function copy(text: string, message: string) {
  await navigator.clipboard.writeText(text);
  status.textContent = message;
}

function button(label: string, action: () => Promise<void>) {
  const node = element('button', label);
  node.type = 'button';
  node.onclick = () => act(async () => {
    node.disabled = true;
    try { await action(); }
    finally { node.disabled = false; }
  });
  return node;
}

function metadata(report: Report) {
  const { url, viewport, userAgent, capturedAt } = report.context;
  return `Page: ${url}\nViewport: ${viewport.width} × ${viewport.height}\nBrowser: ${userAgent}\nCaptured: ${capturedAt}\nStatus: ${report.status}${report.email ? `\nReporter: ${report.email}` : ''}`;
}

function markdown(report: Report) {
  const content = `${report.description}\n\n${metadata(report)}\n\nConsole errors:\n${report.context.errors.join('\n') || 'None'}`;
  const backticks = Math.max(2, ...[...content.matchAll(/`+/g)].map(match => match[0].length));
  const fence = '`'.repeat(backticks + 1);
  return `## BugSnap report (${report.category})\n\n${fence}text\n${content}\n${fence}\n`;
}

function show(report: Report) {
  selected = report.id;
  for (const row of list.querySelectorAll('button')) row.setAttribute('aria-pressed', String(row.dataset.id === report.id));
  const actions = element('div');
  actions.className = 'actions';
  const path = `/api/reports/${encodeURIComponent(report.id)}`;
  const reportProject = report.projectKey;
  actions.append(button('Copy as Markdown', () => copy(markdown(report), 'Report copied as Markdown.')),
    button(report.status === 'open' ? 'Resolve' : 'Reopen', async () => {
      await api(path, 'PATCH', { status: report.status === 'open' ? 'resolved' : 'open' });
      if (project.value === reportProject) await refresh();
    }),
    button('Delete', async () => {
      if (!window.confirm('Delete this report permanently?')) return;
      await api(path, 'DELETE');
      if (project.value === reportProject) await refresh();
    }));
  detail.replaceChildren(element('h2', 'Report details'), element('p', report.description), actions,
    element('h3', 'Browser details'), element('pre', metadata(report)),
    element('h3', 'Recent errors'), element('pre', report.context.errors.join('\n') || 'No recent errors captured.'),
    element('h3', 'Viewport snapshot'));
  if (report.context.screenshot?.startsWith('data:image/jpeg;base64,')) {
    const image = element('img');
    image.alt = 'Captured viewport snapshot';
    image.src = report.context.screenshot;
    detail.append(image);
  } else detail.append(element('p', 'No snapshot attached.'));
}

async function refresh() {
  const version = ++generation;
  const key = project.value;
  if (!key) return;
  const query = new URLSearchParams({ projectKey: key });
  if (filter.value !== 'all') query.set('status', filter.value);
  status.textContent = 'Loading reports…';
  list.replaceChildren();
  detail.replaceChildren(element('p', 'Loading report details…'));
  const reports = await api<Report[]>(`/api/reports?${query}`);
  if (version !== generation) return;
  for (const report of reports) {
    const entry = element('li');
    const row = button(`${report.category.toUpperCase()} · ${report.description.slice(0, 100)}`, async () => show(report));
    row.dataset.id = report.id;
    entry.append(row);
    list.append(entry);
  }
  const first = reports.find(report => report.id === selected) ?? reports[0];
  if (first) show(first);
  else { selected = undefined; detail.replaceChildren(element('p', 'No reports match this filter.')); }
  status.textContent = `${reports.length} ${reports.length === 1 ? 'report' : 'reports'}.`;
}

function showSettings() {
  const current = projects.find(entry => entry.projectKey === project.value);
  snippet.textContent = current?.snippet ?? '';
  get('webhook-state').textContent = current?.webhookConfigured ? 'Webhook configured.' : 'No webhook configured.';
  webhook.reset();
}

async function loadProjects(key?: string) {
  projects = await api<ProjectView[]>('/api/projects');
  project.replaceChildren(...projects.map(entry => {
    const option = element('option', entry.name);
    option.value = entry.projectKey;
    return option;
  }));
  if (key) project.value = key;
  showSettings();
  await refresh();
}

async function saveWebhook(value: string | null) {
  const key = project.value;
  if (!key) return;
  const updated = await api<ProjectView>(`/api/projects/${encodeURIComponent(key)}`, 'PATCH', { webhookUrl: value });
  projects = projects.map(entry => entry.projectKey === key ? updated : entry);
  if (project.value === key) showSettings();
  status.textContent = value ? 'Webhook saved.' : 'Webhook removed.';
}

project.onchange = () => { selected = undefined; showSettings(); act(refresh); };
filter.onchange = () => act(refresh);
get('refresh').onclick = () => act(refresh);
get('copy-snippet').onclick = () => act(() => copy(snippet.textContent ?? '', 'Embed snippet copied.'));
get('clear-webhook').onclick = () => act(() => saveWebhook(null));
webhook.onsubmit = event => {
  event.preventDefault();
  const value = String(new FormData(webhook).get('url') ?? '').trim();
  if (value) act(() => saveWebhook(value));
};
addProject.onsubmit = event => {
  event.preventDefault();
  const values = new FormData(addProject);
  act(async () => {
    const created = await api<ProjectView>('/api/projects', 'POST', { name: values.get('name'), hideBadge: values.has('hideBadge') });
    addProject.reset();
    await loadProjects(created.projectKey);
  });
};
act(() => loadProjects());
