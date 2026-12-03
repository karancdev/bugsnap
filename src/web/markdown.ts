import type { Report } from '../shared/model.js';

export function reportMetadata({ context, status, email }: Pick<Report, 'context' | 'status' | 'email'>): [string, string][] {
  const { url, viewport, userAgent, capturedAt } = context;
  return [['Page', url], ['Viewport', `${viewport.width} × ${viewport.height}`], ['Browser', userAgent],
    ['Captured', capturedAt], ['Status', status], ...(email ? [['Reporter', email] as [string, string]] : [])];
}

export function markdown(report: Pick<Report, 'description' | 'category' | 'context' | 'status' | 'email'>) {
  const metadata = reportMetadata(report).map(([key, value]) => `${key}: ${value}`).join('\n');
  const content = `${report.description}\n\n${metadata}\n\nConsole errors:\n${report.context.errors.join('\n') || 'None'}`;
  const backticks = Math.max(2, ...[...content.matchAll(/`+/g)].map(match => match[0].length));
  const fence = '`'.repeat(backticks + 1);
  return `## BugSnap report (${report.category})\n\n${fence}text\n${content}\n${fence}\n`;
}
