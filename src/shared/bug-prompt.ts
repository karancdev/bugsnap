export const promptFormats = ['claude', 'cursor', 'codex', 'github'] as const;
export type PromptFormat = typeof promptFormats[number];

export interface BugFields {
  summary: string;
  url?: string;
  steps?: string;
  expected?: string;
  actual?: string;
  errors?: string;
  environment?: string;
}

const agentStep: Record<Exclude<PromptFormat, 'github'>, string> = {
  claude: '4. Add or update a test that fails without the fix, then run it.',
  cursor: '4. List every file you changed so I can review the diff.',
  codex: '4. Run the existing test suite and report the result.',
};

/** Numbers plain lines so pasted steps read as an ordered list; lines that already have a marker are kept. */
export function formatSteps(steps: string): string {
  const lines = steps.split(/\r?\n/).map(line => line.trim()).filter(Boolean);
  let n = 0;
  return lines.map(line => /^(\d+[.)]|[-*•])\s/.test(line) ? line : `${++n}. ${line}`).join('\n');
}

/** Picks a fence longer than any backtick run inside the text, so pasted stack traces cannot close it early. */
function fenced(text: string): string {
  const longest = Math.max(2, ...[...text.matchAll(/`+/g)].map(match => match[0].length));
  const fence = '`'.repeat(longest + 1);
  return `${fence}text\n${text}\n${fence}`;
}

export function buildPrompt(format: PromptFormat, fields: BugFields): string {
  const clean = (value?: string) => (value ?? '').trim();
  const summary = clean(fields.summary), url = clean(fields.url), environment = clean(fields.environment);
  const steps = formatSteps(clean(fields.steps)), expected = clean(fields.expected), actual = clean(fields.actual);
  const errors = clean(fields.errors);
  if (format === 'github') {
    return [
      '### Bug Description', summary || '...', '',
      `**Page URL:** ${url || 'N/A'}  `, `**Environment:** ${environment || 'N/A'}`, '',
      '### Steps to Reproduce', steps || '1. ...', '',
      '### Expected Behavior', expected || '...', '',
      '### Actual Behavior', actual || '...', '',
      '### Console / Network Logs', fenced(errors || 'None'), '',
    ].join('\n');
  }
  return [
    'Fix the following bug in this codebase.', '',
    '## Bug Summary', summary || 'Not provided', '',
    '## Context', `- **URL:** ${url || 'Not provided'}`, `- **Environment:** ${environment || 'Not provided'}`, '',
    '## Steps to Reproduce', steps || 'Not provided', '',
    '## Expected vs Actual', `- **Expected:** ${expected || 'Not provided'}`, `- **Actual:** ${actual || 'Not provided'}`, '',
    '## Console / Network Errors', fenced(errors || 'None pasted'), '',
    '## Instructions',
    '1. Locate the component, route, or API handler responsible for this behavior.',
    '2. Explain the root cause in 2-3 sentences before editing.',
    '3. Implement the minimal fix and verify edge cases.',
    agentStep[format], '',
  ].join('\n');
}

/** Turns a user agent and viewport into a short line such as "Chrome 131 on macOS, 1440×900 viewport". */
export function describeEnvironment(userAgent: string, width: number, height: number): string {
  const ua = userAgent;
  const version = (pattern: RegExp) => pattern.exec(ua)?.[1]?.split('.')[0] ?? '';
  const browser =
    /Edg(?:e|A|iOS)?\//.test(ua) ? `Edge ${version(/Edg(?:e|A|iOS)?\/([\d.]+)/)}` :
    /OPR\/|Opera/.test(ua) ? `Opera ${version(/OPR\/([\d.]+)/)}` :
    /SamsungBrowser\//.test(ua) ? `Samsung Internet ${version(/SamsungBrowser\/([\d.]+)/)}` :
    /Firefox\/|FxiOS\//.test(ua) ? `Firefox ${version(/(?:Firefox|FxiOS)\/([\d.]+)/)}` :
    /Chrome\/|CriOS\//.test(ua) ? `Chrome ${version(/(?:Chrome|CriOS)\/([\d.]+)/)}` :
    /Safari\//.test(ua) ? `Safari ${version(/Version\/([\d.]+)/)}` : 'Unknown browser';
  const os =
    /iPhone|iPad|iPod/.test(ua) ? 'iOS' :
    /Android/.test(ua) ? 'Android' :
    /CrOS/.test(ua) ? 'ChromeOS' :
    /Windows/.test(ua) ? 'Windows' :
    /Mac OS X|Macintosh/.test(ua) ? 'macOS' :
    /Linux/.test(ua) ? 'Linux' : 'Unknown OS';
  return `${browser.trim()} on ${os}, ${Math.round(width)}×${Math.round(height)} viewport`;
}

export function promptFilename(summary: string): string {
  const slug = summary.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 48).replace(/-+$/, '');
  return `bug-report${slug ? `-${slug}` : ''}.md`;
}
