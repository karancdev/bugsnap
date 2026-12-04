import type { Report } from '../shared/model.js';
import { markdown } from '../web/markdown.js';
import { ApiError, string } from './validation.js';

export type GithubIssue = { repo: string; token: string; title: string; body: string; labels: string[] };

const repoPattern = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;

export function githubRepo(value: unknown): string {
  const repo = string(value, 200, 'GitHub repository').trim();
  if (!repoPattern.test(repo) || repo.split('/').some(part => part === '.' || part === '..')) {
    throw new ApiError(400, 'Use the owner/repo format, for example acme/web-app.');
  }
  return repo;
}

export function githubToken(value: unknown): string {
  const token = string(value, 255, 'GitHub token').trim();
  if (!/^[A-Za-z0-9_]{20,255}$/.test(token)) throw new ApiError(400, 'That does not look like a GitHub token.');
  return token;
}

export function firstLine(text: string, max: number): string {
  const line = text.split('\n').map(part => part.trim()).find(Boolean) ?? 'Bug report';
  return line.length > max ? `${line.slice(0, max - 1).trimEnd()}…` : line;
}

export function githubIssueFor(repo: string, token: string, report: Report): GithubIssue {
  return {
    repo, token,
    title: `[BugSnap] ${firstLine(report.description, 80)}`,
    body: `${markdown(report)}\n_Filed automatically by [BugSnap](https://getbugsnap.pages.dev?ref=github-issue) (free 14 KB MIT bug widget) · report \`${report.id}\`_\n`,
    labels: ['bugsnap', report.category],
  };
}

/** Opens the issue through the GitHub REST API. Retries once without labels, since a 422 usually means labels are not allowed. */
export async function createGithubIssue(issue: GithubIssue, fetchImpl: typeof fetch = fetch): Promise<void> {
  const send = (labels?: string[]) => fetchImpl(`https://api.github.com/repos/${issue.repo}/issues`, {
    method: 'POST', redirect: 'manual', signal: AbortSignal.timeout(10_000),
    headers: {
      Authorization: `Bearer ${issue.token}`, Accept: 'application/vnd.github+json',
      'Content-Type': 'application/json', 'User-Agent': 'BugSnap', 'X-GitHub-Api-Version': '2022-11-28',
    },
    body: JSON.stringify({ title: issue.title, body: issue.body, ...(labels && { labels }) }),
  });
  let response = await send(issue.labels);
  if (response.status === 422) {
    await response.body?.cancel();
    response = await send();
  }
  await response.body?.cancel();
  if (!response.ok) throw new Error(`GitHub answered ${response.status}.`);
}
