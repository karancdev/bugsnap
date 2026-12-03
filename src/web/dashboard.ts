import type { Me, ProjectView, Report, ReportPage } from '../shared/model.js';
import { aiPrompt, embedSnippet, triggerModes } from '../shared/embed.js';
import type { TriggerMode } from '../widget/trigger.js';
import { markdown, reportMetadata } from './markdown.js';

const get = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const project = get<HTMLSelectElement>('project');
const filter = get<HTMLSelectElement>('filter');
const list = get('reports');
const detail = get('detail');
const status = get('status');
const snippet = get('snippet');
const webhook = get<HTMLFormElement>('webhook');
const github = get<HTMLFormElement>('github');
const addProject = get<HTMLFormElement>('new-project');
const showBadge = get<HTMLInputElement>('show-badge');
const notice = get('notice');
const quickstart = get('quickstart');
const quickstartForm = get<HTMLFormElement>('quickstart-form');
const quickstartCopy = get<HTMLButtonElement>('quickstart-copy');
let quickstartProject: string | undefined;
let quickstartSnippet = '';
let triggerChoice: TriggerMode = 'on-error';
let noticeTimer: number | undefined;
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
  if (status.classList.contains('is-error')) status.textContent = '';
  status.classList.remove('is-error');
  void action().catch(error => {
    status.textContent = error instanceof Error ? error.message : 'Something went wrong.';
    status.classList.add('is-error');
  });
}

/** Like act, but shows the error next to the form that caused it. */
function formAct(form: HTMLFormElement, action: () => Promise<void>) {
  const error = form.querySelector<HTMLElement>('.form-error')!;
  error.hidden = true;
  void action().catch(reason => {
    error.textContent = reason instanceof Error ? reason.message : 'Something went wrong.';
    error.hidden = false;
  });
}

function notify(message: string) {
  notice.textContent = message;
  notice.hidden = false;
  window.clearTimeout(noticeTimer);
  noticeTimer = window.setTimeout(() => { notice.hidden = true; }, 4000);
}

async function copy(text: string, message: string) {
  try { await navigator.clipboard.writeText(text); }
  catch { throw new Error('Clipboard unavailable. Select the text and copy it manually.'); }
  notify(message);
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
      const resolving = report.status === 'open';
      await api(path, 'PATCH', { status: resolving ? 'resolved' : 'open' });
      notify(resolving ? 'Report marked resolved.' : 'Report reopened.');
      if (project.value === reportProject) await refresh();
    }),
    button('Delete', async () => {
      if (!window.confirm('Delete this report permanently?')) return;
      await api(path, 'DELETE');
      notify('Report deleted.');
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

function renderSnippets() {
  const current = projects.find(entry => entry.projectKey === project.value);
  snippet.textContent = current ? embedSnippet(current.snippet, triggerChoice) : 'Create a project to get its embed snippet.';
  if (quickstartSnippet) get('quickstart-snippet').textContent = embedSnippet(quickstartSnippet, triggerChoice);
  for (const button of document.querySelectorAll<HTMLButtonElement>('.mode-picker [data-mode]')) {
    button.setAttribute('aria-pressed', String(button.dataset.mode === triggerChoice));
  }
  const hint = triggerModes.find(entry => entry.mode === triggerChoice)!.hint;
  for (const node of document.querySelectorAll('.mode-hint')) node.textContent = hint;
}

for (const picker of document.querySelectorAll('.mode-picker')) {
  picker.replaceChildren(...triggerModes.map(({ mode, label }) => {
    const button = element('button', label);
    button.type = 'button';
    button.className = 'secondary compact';
    button.dataset.mode = mode;
    button.onclick = () => { triggerChoice = mode; renderSnippets(); };
    return button;
  }));
}

function showSettings() {
  const current = projects.find(entry => entry.projectKey === project.value);
  get<HTMLButtonElement>('delete-project').disabled = !current;
  renderSnippets();
  for (const id of ['copy-snippet', 'copy-ai-prompt']) get<HTMLButtonElement>(id).disabled = !current;
  get<HTMLButtonElement>('clear-webhook').disabled = !current?.webhookConfigured;
  get<HTMLButtonElement>('disconnect-github').disabled = !current?.githubConnected;
  for (const form of [webhook, github]) form.querySelector<HTMLButtonElement>('button:not([type])')!.disabled = !current;
  const state = (id: string, on: boolean, text: string) => {
    const pill = get(id);
    pill.textContent = current ? text : '';
    pill.className = on ? 'pill tone-open' : 'pill';
  };
  state('webhook-state', Boolean(current?.webhookConfigured), current?.webhookConfigured ? '✓ Active' : 'Not set');
  state('github-state', Boolean(current?.githubConnected), current?.githubConnected ? `✓ Connected to ${current.githubRepo}` : 'Not connected');
  github.reset();
  for (const error of document.querySelectorAll<HTMLElement>('#automation .form-error')) error.hidden = true;
  github.querySelector<HTMLInputElement>('[name=repo]')!.value = current?.githubRepo ?? '';
  github.querySelector<HTMLInputElement>('[name=token]')!.placeholder = current?.githubConnected ? 'Saved · leave blank to keep it' : 'github_pat_…';
  showBadge.disabled = !current;
  showBadge.checked = !current?.hideBadge;
  webhook.reset();
}

function showInbox(visible: boolean) {
  quickstart.hidden = visible;
  get('workspace').hidden = get('settings').hidden = get('automation').hidden = !visible;
  for (const control of document.querySelectorAll<HTMLElement>('.inbox-control')) control.hidden = !visible;
}

function resetQuickstart() {
  quickstartProject = undefined;
  get('step-create').classList.remove('is-done');
  get('step-embed').classList.add('is-waiting');
  quickstartForm.hidden = false;
  quickstartForm.reset();
  get('step-create-hint').textContent = 'Name it after the site or app you want bug reports from.';
  get('step-embed-hint').textContent = 'Your one-line embed tag appears here as soon as the project exists.';
  quickstartSnippet = '';
  get('quickstart-snippet-row').hidden = get('quickstart-done').hidden = get('quickstart-modes').hidden = true;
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
  if (!projects.length) {
    resetQuickstart();
    showInbox(false);
    status.textContent = '';
    return;
  }
  if (quickstartProject) { status.textContent = ''; return; }
  showInbox(true);
  await refresh();
}

function usage(count: number, limit: number | null, noun: string) {
  return limit === null ? `${count} ${noun} · unlimited` : `${count} / ${limit} ${noun}`;
}

async function loadAccount() {
  const me = await api<Me>('/api/me');
  get('account-email').textContent = me.owner ? 'Owner (self-hosted)' : me.email;
  const projectsPill = get('usage-projects');
  const reportsPill = get('usage-reports');
  projectsPill.textContent = usage(me.projectCount, me.projectLimit, 'projects');
  reportsPill.textContent = usage(me.reportsThisMonth, me.monthlyReportLimit, 'reports this month');
  projectsPill.className = me.projectLimit !== null && me.projectCount >= me.projectLimit ? 'pill tone-warn' : 'pill';
  reportsPill.className = me.monthlyReportLimit !== null && me.reportsThisMonth >= me.monthlyReportLimit ? 'pill tone-warn' : 'pill';
  reportsPill.title = me.monthlyReportLimit === null ? '' : 'Fair-use limit on the free hosted service. Self-host for unlimited reports.';
  get('account-bar').hidden = false;
}

async function saveProject(change: { webhookUrl?: string | null; hideBadge?: boolean }, message: string) {
  const key = project.value;
  if (!key) return;
  const updated = await api<ProjectView>(`/api/projects/${encodeURIComponent(key)}`, 'PATCH', change);
  projects = projects.map(entry => entry.projectKey === key ? updated : entry);
  if (project.value === key) showSettings();
  notify(message);
}

async function saveGithub(change: { repo: string | null; token?: string }, message: string) {
  const key = project.value;
  if (!key) return;
  const updated = await api<ProjectView>(`/api/projects/${encodeURIComponent(key)}/github`, 'PATCH', change);
  projects = projects.map(entry => entry.projectKey === key ? updated : entry);
  if (project.value === key) showSettings();
  notify(message);
}

async function createProject(name: FormDataEntryValue | null) {
  const created = await api<ProjectView>('/api/projects', 'POST', { name });
  act(loadAccount);
  return created;
}

project.onchange = () => { selected = undefined; offset = 0; showSettings(); act(refresh); };
filter.onchange = () => { offset = 0; act(refresh); };
previous.onclick = () => { offset = Math.max(0, offset - limit); act(refresh); };
next.onclick = () => { offset += limit; act(refresh); };
get('logout').onclick = () => act(async () => { await api('/api/auth/logout', 'POST'); location.reload(); });
get('refresh').onclick = () => act(async () => { await refresh(); await loadAccount(); });
get('copy-snippet').onclick = () => act(() => copy(snippet.textContent ?? '', 'Embed snippet copied.'));
get('copy-ai-prompt').onclick = () => act(() => copy(aiPrompt(snippet.textContent ?? '', triggerChoice), 'AI prompt copied. Paste it into your AI coding agent.'));
get('clear-webhook').onclick = () => formAct(webhook, () => saveProject({ webhookUrl: null }, 'Webhook removed.'));
get('disconnect-github').onclick = () => formAct(github, () => saveGithub({ repo: null }, 'GitHub disconnected. New reports no longer open issues.'));
github.onsubmit = event => {
  event.preventDefault();
  const values = new FormData(github);
  const repo = String(values.get('repo') ?? '').trim();
  const token = String(values.get('token') ?? '').trim();
  formAct(github, () => saveGithub({ repo, ...(token && { token }) }, `Connected to ${repo}. Each new report opens a GitHub issue.`));
};
showBadge.onchange = () => act(async () => {
  try { await saveProject({ hideBadge: !showBadge.checked }, showBadge.checked ? 'Badge shown in the widget.' : 'Badge hidden from the widget.'); }
  catch (error) { showSettings(); throw error; }
});
webhook.onsubmit = event => {
  event.preventDefault();
  const value = String(new FormData(webhook).get('url') ?? '').trim();
  if (value) formAct(webhook, () => saveProject({ webhookUrl: value }, 'Webhook saved.'));
};
addProject.onsubmit = event => {
  event.preventDefault();
  const values = new FormData(addProject);
  act(async () => {
    const created = await createProject(values.get('name'));
    addProject.reset();
    await loadProjects(created.projectKey);
    notify(`Created "${created.name}".`);
  });
};
quickstartForm.onsubmit = event => {
  event.preventDefault();
  const submit = quickstartForm.querySelector('button')!;
  const name = new FormData(quickstartForm).get('name');
  submit.disabled = true;
  act(async () => {
    try {
      const created = await createProject(name);
      quickstartProject = created.projectKey;
      quickstartForm.hidden = true;
      get('step-create').classList.add('is-done');
      get('step-create-hint').textContent = `"${created.name}" is ready.`;
      get('step-embed').classList.remove('is-waiting');
      get('step-embed-hint').textContent = 'Pick how the widget appears, then copy the tag into your site.';
      quickstartSnippet = created.snippet;
      renderSnippets();
      get('quickstart-snippet-row').hidden = get('quickstart-done').hidden = get('quickstart-modes').hidden = false;
      quickstartCopy.focus();
      await loadProjects(created.projectKey);
    } finally { submit.disabled = false; }
  });
};
quickstartCopy.onclick = () => act(async () => {
  await copy(get('quickstart-snippet').textContent ?? '', 'Embed tag copied. Paste it before </body>.');
  quickstartCopy.textContent = 'Copied!';
  window.setTimeout(() => { quickstartCopy.textContent = 'Copy'; }, 1800);
});
const quickstartAi = get<HTMLButtonElement>('quickstart-ai');
quickstartAi.onclick = () => act(async () => {
  await copy(aiPrompt(get('quickstart-snippet').textContent ?? '', triggerChoice), 'AI prompt copied. Paste it into Cursor, Claude, Droid or Lovable.');
  quickstartAi.textContent = 'Copied!';
  window.setTimeout(() => { quickstartAi.textContent = 'Copy AI prompt'; }, 1800);
});
get('quickstart-open').onclick = () => act(async () => {
  const key = quickstartProject;
  quickstartProject = undefined;
  showInbox(true);
  await Promise.all([loadProjects(key), loadAccount()]);
});
get('delete-project').onclick = () => act(async () => {
  const current = projects.find(entry => entry.projectKey === project.value);
  if (!current || !window.confirm(`Delete "${current.name}" and all of its reports? This cannot be undone.`)) return;
  await api(`/api/projects/${encodeURIComponent(current.projectKey)}`, 'DELETE');
  selected = undefined;
  await loadProjects();
  await loadAccount();
  notify(`Deleted "${current.name}".`);
});
act(loadAccount);
act(() => loadProjects());
