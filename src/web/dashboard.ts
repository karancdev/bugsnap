import type { Me, ProjectView, Report, ReportPage } from '../shared/model.js';
import { markdown, reportMetadata } from './markdown.js';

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
let detailGeneration = 0;
let offset = 0;
const limit = 25;
const previous = get<HTMLButtonElement>('previous');
const next = get<HTMLButtonElement>('next');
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
  if (res.status === 401) { location.reload(); throw new Error('Sign in again.'); }
  const payload = await res.json();
  if (!res.ok) throw new Error(payload.error ?? 'Request failed.');
  return payload as T;
}

function act(action: () => Promise<void>) {
  status.classList.remove('is-error');
  void action().catch(error => {
    status.textContent = error instanceof Error ? error.message : 'Something went wrong.';
    status.classList.add('is-error');
  });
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

function pill(label: string, active = false) {
  const node = element('span', label);
  node.className = active ? 'pill tone-open' : 'pill';
  return node;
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
  actions.querySelectorAll('button').forEach((node, index) => { if (index) node.classList.add('secondary'); });
  const chips = element('div');
  chips.className = 'chips';
  chips.append(...reportMetadata(report).map(([name, value]) => element('span', `${name}: ${value}`)));
  const errors = element('pre', report.context.errors.join('\n') || 'No recent errors captured.');
  errors.className = 'console';
  detail.replaceChildren(element('h2', 'Report details'), element('p', report.description), actions,
    element('h3', 'Browser details'), chips,
    element('h3', 'Recent errors'), errors,
    element('h3', 'Viewport snapshot'));
  if (report.context.screenshot?.startsWith('data:image/jpeg;base64,')) {
    const image = element('img');
    image.alt = 'Captured viewport snapshot';
    image.src = report.context.screenshot;
    detail.append(image);
  } else detail.append(element('p', 'No snapshot attached.'));
}

async function loadReport(id: string, version: number) {
  const request = ++detailGeneration;
  selected = id;
  detail.replaceChildren(element('p', 'Loading report details…'));
  try {
    const report = await api<Report>(`/api/reports/${encodeURIComponent(id)}`);
    if (version === generation && request === detailGeneration) show(report);
  } catch (error) {
    if (version === generation && request === detailGeneration) {
      detail.replaceChildren(element('p', 'Could not load this report.'));
      throw error;
    }
  }
}

async function refresh(): Promise<void> {
  const version = ++generation;
  const key = project.value;
  if (!key) return;
  const query = new URLSearchParams({ projectKey: key, limit: String(limit), offset: String(offset) });
  previous.disabled = next.disabled = true;
  if (filter.value !== 'all') query.set('status', filter.value);
  status.textContent = 'Loading reports…';
  list.replaceChildren();
  detail.replaceChildren(element('p', 'Loading report details…'));
  const { items: reports, total } = await api<ReportPage>(`/api/reports?${query}`);
  if (version !== generation) return;
  if (offset > 0 && reports.length === 0) { offset = Math.max(0, Math.floor((total - 1) / limit) * limit); return refresh(); }
  for (const report of reports) {
    const entry = element('li');
    const row = button('', () => loadReport(report.id, version));
    const rowMeta = element('span');
    rowMeta.className = 'report-row-meta';
    const time = element('time', new Date(report.createdAt).toLocaleString());
    time.dateTime = report.createdAt;
    rowMeta.append(pill(report.category.toUpperCase()), pill(report.status, report.status === 'open'), time);
    if (report.hasScreenshot) rowMeta.append(pill('Snapshot'));
    row.append(rowMeta, element('span', report.description.length > 100 ? `${report.description.slice(0, 100).trimEnd()}…` : report.description));
    row.setAttribute('aria-pressed', String(report.id === selected));
    row.dataset.id = report.id;
    entry.append(row);
    list.append(entry);
  }
  if (!reports.length) {
    const empty = element('li', filter.value === 'open' ? 'No open reports. Nice.' : 'No reports yet.');
    empty.className = 'muted empty-row';
    list.append(empty);
  }
  previous.disabled = offset === 0;
  next.disabled = offset + reports.length >= total;
  status.textContent = total ? `${offset + 1}–${offset + reports.length} of ${total} reports.` : '0 reports.';
  const current = reports.find(report => report.id === selected);
  if (current) await loadReport(current.id, version);
  else { selected = undefined; detail.replaceChildren(element('p', total ? 'Select a report to see its details.' : 'No reports match this filter.')); }
}

function showSettings() {
  const current = projects.find(entry => entry.projectKey === project.value);
  get<HTMLButtonElement>('delete-project').disabled = !current;
  snippet.textContent = current?.snippet ?? 'Create a project to get its embed snippet.';
  for (const id of ['copy-snippet', 'clear-webhook']) get<HTMLButtonElement>(id).disabled = !current;
  webhook.querySelector<HTMLButtonElement>('button:not([type])')!.disabled = !current;
  get('webhook-state').textContent = !current ? '' : current.webhookConfigured ? 'Webhook configured.' : 'No webhook configured.';
  webhook.reset();
}

async function loadProjects(key?: string) {
  projects = await api<ProjectView[]>('/api/projects');
  project.replaceChildren(...projects.map(entry => {
    const option = element('option', entry.name);
    option.value = entry.projectKey;
    return option;
  }));
  if (key && projects.some(entry => entry.projectKey === key)) project.value = key;
  else if (projects.some(entry => entry.projectKey === 'demo')) project.value = 'demo';
  offset = 0;
  showSettings();
  if (project.value) await refresh();
  else {
    const empty = element('li', 'No projects yet.');
    empty.className = 'muted empty-row';
    list.replaceChildren(empty);
    previous.disabled = next.disabled = true;
    status.textContent = '';
    get<HTMLDetailsElement>('settings').open = true;
    detail.replaceChildren(element('p', 'Create a project in Project settings to start collecting reports.'));
  }
}

async function loadAccount() {
  const me = await api<Me>('/api/me');
  const pro = me.plan === 'pro';
  const badge = get('plan-badge');
  badge.textContent = me.owner ? 'Owner · Pro' : pro ? 'Pro plan' : 'Free plan';
  badge.className = pro ? 'pill tone-open' : 'pill';
  get('account-email').textContent = me.owner ? 'Owner key' : me.email;
  get('plan-limits').textContent = pro ? 'Unlimited projects and reports'
    : `${me.projectLimit} project · ${me.monthlyReportLimit} reports/month`;
  const upgrade = get<HTMLButtonElement>('upgrade');
  const manage = get<HTMLButtonElement>('manage-billing');
  upgrade.hidden = pro;
  upgrade.disabled = !me.billingConfigured;
  upgrade.title = me.billingConfigured ? '' : 'Pro checkout is not available yet.';
  get('billing-soon').hidden = pro || me.billingConfigured;
  manage.hidden = !me.billingPortal;
  get('plan-bar').hidden = false;
}

async function redirectTo(path: string) {
  const { url } = await api<{ url: string }>(path, 'POST');
  location.assign(url);
}

async function saveWebhook(value: string | null) {
  const key = project.value;
  if (!key) return;
  const updated = await api<ProjectView>(`/api/projects/${encodeURIComponent(key)}`, 'PATCH', { webhookUrl: value });
  projects = projects.map(entry => entry.projectKey === key ? updated : entry);
  if (project.value === key) showSettings();
  status.textContent = value ? 'Webhook saved.' : 'Webhook removed.';
}

project.onchange = () => { selected = undefined; offset = 0; showSettings(); act(refresh); };
filter.onchange = () => { offset = 0; act(refresh); };
previous.onclick = () => { offset = Math.max(0, offset - limit); act(refresh); };
next.onclick = () => { offset += limit; act(refresh); };
get('logout').onclick = () => act(async () => { await api('/api/auth/logout', 'POST'); location.reload(); });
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
    const created = await api<ProjectView>('/api/projects', 'POST', { name: values.get('name') });
    addProject.reset();
    await loadProjects(created.projectKey);
  });
};
get('upgrade').onclick = () => act(() => redirectTo('/api/billing/checkout'));
get('manage-billing').onclick = () => act(() => redirectTo('/api/billing/portal'));
get('delete-project').onclick = () => act(async () => {
  const current = projects.find(entry => entry.projectKey === project.value);
  if (!current || !window.confirm(`Delete "${current.name}" and all of its reports? This cannot be undone.`)) return;
  await api(`/api/projects/${encodeURIComponent(current.projectKey)}`, 'DELETE');
  selected = undefined;
  await loadProjects();
  status.textContent = `Deleted "${current.name}".`;
});
const billing = new URLSearchParams(location.search).get('billing');
if (billing) history.replaceState(null, '', '/dashboard');
act(loadAccount);
act(async () => {
  await loadProjects();
  if (billing === 'success') status.textContent = 'Thanks for upgrading. Pro activates as soon as Stripe confirms payment.';
  else if (billing === 'cancelled') status.textContent = 'Checkout cancelled. You are still on the Free plan.';
});
