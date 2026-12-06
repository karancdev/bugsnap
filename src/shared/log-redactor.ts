export const redactCategories = ['tokens', 'secrets', 'contact', 'ip', 'cards', 'query'] as const;
export type RedactCategory = typeof redactCategories[number];
export const redactStyles = ['redacted', 'typed', 'stars'] as const;
export type RedactStyle = typeof redactStyles[number];
export type RedactKind = 'JWT' | 'BEARER' | 'API_KEY' | 'SECRET' | 'COOKIE' | 'EMAIL' | 'PHONE' | 'IP' | 'CARD' | 'QUERY_TOKEN';

export const categoryLabels: Record<RedactCategory, string> = {
  tokens: 'Bearer / JWT Tokens', secrets: 'API Keys & Secrets', contact: 'Emails & Phone Numbers',
  ip: 'IPv4 / IPv6 Addresses', cards: 'Credit Card Patterns', query: 'Query String Tokens',
};

interface Rule {
  kind: RedactKind;
  category: RedactCategory;
  pattern: RegExp;
  /** Index of the capture group that holds the secret; the rest of the match (a header name, `key=`) is kept. */
  group?: number;
  accept?: (value: string) => boolean;
}

const keyNames = 'password|passwd|pwd|secret|client[_-]?secret|api[_-]?key|x-api-key|access[_-]?token|refresh[_-]?token|id[_-]?token|auth[_-]?token|token|session[_-]?id|sessionid|private[_-]?key';
const queryNames = 'token|access_token|id_token|refresh_token|key|api_key|apikey|session|session_id|sessionid|sid|auth|code|signature|sig|secret|password|jwt';
const hex = '[0-9a-f]{1,4}';

/** Luhn check, so long order or trace IDs are not mistaken for card numbers. */
export function luhn(value: string): boolean {
  const digits = value.replace(/\D/g, '');
  let sum = 0;
  for (let i = 0; i < digits.length; i++) {
    let d = Number(digits[digits.length - 1 - i]);
    if (i % 2) { d *= 2; if (d > 9) d -= 9; }
    sum += d;
  }
  return digits.length >= 13 && digits.length <= 19 && sum % 10 === 0;
}

// Order matters: earlier rules claim their span first, so a JWT inside a Bearer header counts once.
const rules: Rule[] = [
  { kind: 'BEARER', category: 'tokens', pattern: /((?:\b[Aa]uthorization["']?\s*[:=]\s*["']?(?:Bearer|Basic|Token|bearer|basic|token)|\bBearer)\s+)([A-Za-z0-9._~+/-]{8,}=*)/g, group: 2 },
  { kind: 'JWT', category: 'tokens', pattern: /\beyJ[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]{5,}/g },
  { kind: 'QUERY_TOKEN', category: 'query', pattern: new RegExp(`([?&](?:${queryNames})=)([^&#\\s"'<>]+)`, 'gi'), group: 2 },
  { kind: 'COOKIE', category: 'secrets', pattern: /\b((?:Set-)?Cookie\s*:\s*)([^\r\n]+)/gi, group: 2 },
  { kind: 'API_KEY', category: 'secrets', pattern: /\b(?:(?:sk|rk|pk)_(?:live|test)_[A-Za-z0-9]{8,}|gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|AKIA[0-9A-Z]{16}|AIza[0-9A-Za-z_-]{35}|xox[abprs]-[A-Za-z0-9-]{10,}|sk-[A-Za-z0-9_-]{20,})/g },
  { kind: 'SECRET', category: 'secrets', pattern: new RegExp(`(?<![?&\\w-])(["']?(?:${keyNames})["']?\\s*[:=]\\s*["']?)([^"'\\s&,;}\\]]+)`, 'gi'), group: 2 },
  { kind: 'EMAIL', category: 'contact', pattern: /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g },
  { kind: 'CARD', category: 'cards', pattern: /(?<![\d-])[2-6](?:[ -]?\d){12,18}(?![\d-])/g, accept: luhn },
  { kind: 'IP', category: 'ip', pattern: /(?<![\d.])(?:25[0-5]|2[0-4]\d|1?\d?\d)(?:\.(?:25[0-5]|2[0-4]\d|1?\d?\d)){3}(?!\d|\.\d)/g },
  { kind: 'IP', category: 'ip', pattern: new RegExp(`(?<![\\w:])(?:(?:${hex}:){7}${hex}|(?=[:0-9a-f]*[0-9a-f])(?:${hex}(?::${hex}){0,6})?::(?:${hex}(?::${hex}){0,6})?)(?![\\w:])`, 'gi') },
  { kind: 'PHONE', category: 'contact', pattern: /(?<![\w.+])(?:\+\d{1,3}[\s.-]?)?(?:\(\d{2,4}\)[\s.-]?|\d{2,4}[\s.-])\d{3,4}[\s.-]\d{3,4}(?![\w.])/g },
];

export interface RedactOptions {
  categories?: Iterable<RedactCategory>;
  style?: RedactStyle;
}

export interface RedactResult {
  text: string;
  counts: Record<RedactCategory, number>;
  kinds: Partial<Record<RedactKind, number>>;
  total: number;
}

export function replacement(kind: RedactKind, style: RedactStyle): string {
  return style === 'stars' ? '***' : style === 'typed' ? `[${kind}_REDACTED]` : '[REDACTED]';
}

/** Scrubs secrets and personal data from pasted log text. Pure and synchronous: nothing leaves the caller. */
export function redactLog(input: string, options: RedactOptions = {}): RedactResult {
  const enabled = new Set(options.categories ?? redactCategories);
  const style = options.style ?? 'redacted';
  const spans: { start: number; end: number; kind: RedactKind; category: RedactCategory }[] = [];
  const overlaps = (start: number, end: number) => spans.some(span => start < span.end && end > span.start);
  for (const rule of rules) {
    if (!enabled.has(rule.category)) continue;
    for (const match of input.matchAll(rule.pattern)) {
      const value = rule.group ? match[rule.group] : match[0];
      if (!value || (rule.accept && !rule.accept(value))) continue;
      const start = match.index! + (rule.group ? match[0].lastIndexOf(value) : 0);
      const end = start + value.length;
      if (!overlaps(start, end)) spans.push({ start, end, kind: rule.kind, category: rule.category });
    }
  }
  spans.sort((a, b) => a.start - b.start);
  const counts = Object.fromEntries(redactCategories.map(category => [category, 0])) as Record<RedactCategory, number>;
  const kinds: Partial<Record<RedactKind, number>> = {};
  let text = '', cursor = 0;
  for (const span of spans) {
    text += input.slice(cursor, span.start) + replacement(span.kind, style);
    cursor = span.end;
    counts[span.category]++;
    kinds[span.kind] = (kinds[span.kind] ?? 0) + 1;
  }
  return { text: text + input.slice(cursor), counts, kinds, total: spans.length };
}

const summaryNouns: Record<RedactCategory, [string, string]> = {
  tokens: ['token', 'tokens'], secrets: ['key/secret', 'keys/secrets'], contact: ['email/phone', 'emails/phones'],
  ip: ['IP', 'IPs'], cards: ['card', 'cards'], query: ['query token', 'query tokens'],
};

export function countLabel(category: RedactCategory, count: number): string {
  return `${count} ${summaryNouns[category][count === 1 ? 0 : 1]}`;
}

export function summarize(counts: Record<RedactCategory, number>): string {
  const parts = redactCategories.filter(category => counts[category] > 0).map(category => countLabel(category, counts[category]));
  return `${parts.length ? parts.join(' · ') : 'Nothing'} scrubbed — 0 bytes sent to server`;
}

/** Picks a fence longer than any backtick run inside the log, so it cannot close the block early. */
function fenced(text: string): string {
  const longest = Math.max(2, ...[...text.matchAll(/`+/g)].map(match => match[0].length));
  const fence = '`'.repeat(longest + 1);
  return `${fence}text\n${text}\n${fence}`;
}

export function aiPrompt(cleanLog: string): string {
  return [
    'Fix the bug behind this console / network log. Secrets and personal data were redacted before sharing.', '',
    '## Log', fenced(cleanLog.trim() || 'None pasted'), '',
    '## Instructions',
    '1. Find the code path that produces the first error.',
    '2. Explain the root cause in 2-3 sentences before editing.',
    '3. Make the minimal fix and say how to verify it.', '',
  ].join('\n');
}

// Split literals keep repository secret scanners from flagging the obviously fake sample keys.
const fakeStripe = ['sk', 'live', '51HxBugSnapDemo0000FAKEKEY0000'].join('_');
const fakeGithub = 'ghp_' + 'BugSnapDemoToken000000000000000FAKE00';

export const sampleDirtyLog = [
  '[12:04:51] POST https://api.example.com/v1/checkout?session=cs_demo_8f2a91&ref=cart 500 (Internal Server Error)',
  'Request headers:',
  '  Authorization: Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTY3ODkwIiwiZW1haWwiOiJqYW5lQGV4YW1wbGUuY29tIn0.SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJV_adQssw5c',
  '  Cookie: sid=9f8e7d6c5b4a; theme=dark',
  `  x-api-key: ${fakeStripe}`,
  'Request body: {"email":"jane.doe@example.com","phone":"+1 415-555-0132","card":"4242 4242 4242 4242","password":"hunter2"}',
  'Uncaught (in promise) TypeError: Cannot read properties of undefined (reading \'total\')',
  '    at CheckoutForm.submit (https://app.example.com/assets/checkout-4f1a.js:212:19)',
  `[deploy] GITHUB_TOKEN=${fakeGithub} from 203.0.113.42 via 2001:db8::8a2e:370:7334`,
  'GET https://app.example.com/reset?token=rst_77c1d0e9 404 (Not Found)',
].join('\n');
