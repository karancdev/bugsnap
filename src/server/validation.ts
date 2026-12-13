import { categories, maxScreenshotChars, statuses, type ReportInput } from '../shared/model.js';
import { redactPath } from '../shared/url-path.js';

export class ApiError extends Error {
  constructor(readonly status: number, message: string) { super(message); }
}

export function object(value: unknown, keys: string[]): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value) ||
      Object.keys(value).some(key => !keys.includes(key))) throw new ApiError(400, 'Unexpected fields or invalid object.');
  return value as Record<string, unknown>;
}

export function string(value: unknown, max: number, field: string, optional = false): string {
  if (typeof value !== 'string' || value.length > max || (!optional && !value.trim())) {
    throw new ApiError(400, `Invalid ${field}.`);
  }
  return value;
}

export function oneOf<T extends string>(value: unknown, choices: readonly T[], field: string): T {
  const match = choices.find(choice => choice === value);
  if (!match) throw new ApiError(400, `Invalid ${field}.`);
  return match;
}

export function projectKey(value: unknown): string {
  const key = string(value, 64, 'project key');
  if (!/^[a-zA-Z0-9_-]+$/.test(key)) throw new ApiError(400, 'Invalid project key.');
  return key;
}

export function webUrl(value: unknown, field: string): URL {
  try {
    const url = new URL(string(value, 2048, field));
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) throw new Error();
    return url;
  } catch { throw new ApiError(400, `Invalid ${field}.`); }
}

function dimension(value: unknown): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 1 || value > 32_768) {
    throw new ApiError(400, 'Invalid viewport.');
  }
  return value;
}

export function reportStatus(value: unknown) { return oneOf(value, statuses, 'status'); }

export function reportInput(value: unknown): ReportInput {
  const data = object(value, ['projectKey', 'description', 'category', 'email', 'context']);
  const ctx = object(data.context, ['url', 'viewport', 'userAgent', 'capturedAt', 'errors', 'screenshot']);
  const viewport = object(ctx.viewport, ['width', 'height']);
  const capturedAt = string(ctx.capturedAt, 24, 'timestamp');
  const date = new Date(capturedAt);
  if (!Number.isFinite(date.getTime()) || date.toISOString() !== capturedAt) throw new ApiError(400, 'Invalid timestamp.');
  if (!Array.isArray(ctx.errors) || ctx.errors.length > 20) throw new ApiError(400, 'Invalid console errors.');
  const errors = ctx.errors.map(error => string(error, 500, 'console error', true));
  const email = data.email === undefined ? undefined : string(data.email, 254, 'email').trim();
  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new ApiError(400, 'Invalid email.');
  const screenshot = ctx.screenshot === undefined ? undefined : string(ctx.screenshot, maxScreenshotChars, 'screenshot');
  if (screenshot) {
    const prefix = 'data:image/jpeg;base64,';
    const encoded = screenshot.slice(prefix.length);
    if (!screenshot.startsWith(prefix) || !encoded.startsWith('/9j/') || encoded.length % 4 !== 0 ||
        !/^[A-Za-z0-9+/]+={0,2}$/.test(encoded) || !Buffer.from(encoded, 'base64').subarray(-2).equals(Buffer.from([255, 217]))) {
      throw new ApiError(400, 'Screenshot must be a JPEG data URL.');
    }
  }
  // Older or modified widgets may send query strings or token paths, so the server strips them as well.
  const page = webUrl(ctx.url, 'page URL');
  return {
    projectKey: projectKey(data.projectKey),
    description: string(data.description, 4000, 'description').trim(),
    category: oneOf(data.category, categories, 'category'),
    ...(email && { email }),
    context: {
      url: `${page.origin}${redactPath(page.pathname)}`,
      viewport: { width: dimension(viewport.width), height: dimension(viewport.height) },
      userAgent: string(ctx.userAgent, 512, 'user agent'),
      capturedAt, errors, ...(screenshot && { screenshot }),
    },
  };
}
